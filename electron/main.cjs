const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, Menu, Tray, dialog, nativeImage, shell } = require('electron');

// Avoid disk shader cache lock warnings while keeping full GPU 60fps UI acceleration
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

const APP_ROOT = path.resolve(__dirname, '..');
let mainWindow = null;
let tray = null;
let httpServer = null;
let expressApp = null;
let serverPort = Number(process.env.PORT || 4000);
let isQuitting = false;

const SPLASH_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>UniDrive — Starting...</title><style>body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#f5f7fb;font-family:Segoe UI,system-ui,sans-serif;color:#1e293b}.spinner{width:40px;height:40px;border:3px solid #cbd5e1;border-top-color:#1a73e8;border-radius:50%;animation:s .8s linear infinite;margin-bottom:16px}@keyframes s{to{transform:rotate(360deg)}}h2{margin:0 0 6px;font-size:18px;font-weight:600}p{margin:0;font-size:13px;color:#64748b}</style></head><body><div class="spinner"></div><h2>Starting UniDrive Pool...</h2><p>Loading your connected drives & local sync engine</p></body></html>`;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.exit(0);
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    createWindow();
    createTray();
    try {
      await startBackend();
      if (mainWindow && !mainWindow.isDestroyed()) {
        await loadAppUrl();
      }
    } catch (err) {
      dialog.showErrorBox(
        'UniDrive Startup Error',
        err?.stack || err?.message || 'Failed to start UniDrive backend.'
      );
      app.exit(1);
    }
  });
}

async function startBackend() {
  // Store SQLite DB, .master.key, and sync state inside user's AppData when packaged
  process.env.UNIDRIVE_ROOT_DIR = APP_ROOT;
  process.env.UNIDRIVE_DATA_DIR = path.join(app.getPath('userData'), 'data');
  if (app.isPackaged) {
    process.env.UNIDRIVE_EXE_PATH = process.execPath;
  }

  const appModuleUrl = pathToFileURL(path.join(APP_ROOT, 'server', 'app.js')).href;
  const { createApp } = await import(appModuleUrl);
  expressApp = await createApp();

  await new Promise((resolve) => {
    httpServer = expressApp.listen(serverPort, '127.0.0.1', () => {
      serverPort = httpServer.address().port;
      resolve();
    });
    httpServer.on('error', () => {
      // Fallback to random available port if 4000 is already occupied
      httpServer = expressApp.listen(0, '127.0.0.1', () => {
        serverPort = httpServer.address().port;
        resolve();
      });
    });
  });
}

async function loadAppUrl() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  let targetUrl = `http://localhost:${serverPort}`;
  try {
    const res = await fetch(`${targetUrl}/api/health`, {
      signal: AbortSignal.timeout(250),
    });
    if (!res.ok) targetUrl = `http://127.0.0.1:${serverPort}`;
  } catch {
    targetUrl = `http://127.0.0.1:${serverPort}`;
  }
  await mainWindow.loadURL(targetUrl);
}

function createWindow() {
  const startHidden = process.argv.includes('--hidden');
  const iconPath = path.join(APP_ROOT, 'build', 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 920,
    minHeight: 620,
    show: !startHidden,
    backgroundColor: '#f5f7fb',
    title: 'UniDrive — Unified Google Drive Pool',
    icon: iconPath,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  let retried127 = false;
  mainWindow.webContents.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL) => {
    if (errorCode === -3) return; // ERR_ABORTED
    if (!retried127 && validatedURL.includes('://localhost:')) {
      retried127 = true;
      mainWindow.loadURL(`http://127.0.0.1:${serverPort}`);
      return;
    }
    mainWindow.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(
        `<body style="font-family:Segoe UI,sans-serif;padding:32px;background:#f5f7fb"><h2>UniDrive failed to load</h2><p>${errorCode}: ${errorDescription}</p><button onclick="location.href='http://127.0.0.1:${serverPort}'">Retry</button></body>`
      )}`
    );
  });

  mainWindow.webContents.on('render-process-gone', () => {
    if (mainWindow && !mainWindow.isDestroyed() && httpServer) {
      loadAppUrl().catch(() => {});
    }
  });

  mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(SPLASH_HTML)}`);

  const notifyRendererDownload = (detail) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents
      .executeJavaScript(
        `window.dispatchEvent(new CustomEvent('unidrive-download', { detail: ${JSON.stringify(detail)} }))`
      )
      .catch(() => {});
  };

  mainWindow.webContents.session.on('will-download', (_event, item) => {
    const rawName = path.basename(item.getFilename() || 'download');
    const downloadsDir = app.getPath('downloads');
    fs.mkdirSync(downloadsDir, { recursive: true });
    const ext = path.extname(rawName);
    const stem = ext ? rawName.slice(0, -ext.length) : rawName;
    let candidate = path.join(downloadsDir, rawName);
    let idx = 1;
    while (fs.existsSync(candidate)) {
      candidate = path.join(downloadsDir, `${stem} (${idx++})${ext}`);
    }
    item.setSavePath(candidate);
    notifyRendererDownload({ fileName: path.basename(candidate), state: 'started', savePath: candidate });

    item.once('done', (_e, state) => {
      notifyRendererDownload({
        fileName: path.basename(candidate),
        state,
        savePath: candidate,
      });
    });
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Allow Google OAuth popup inside Electron so postMessage to window.opener works smoothly
    if (
      url.startsWith('https://accounts.google.com') ||
      url.startsWith(`http://localhost:${serverPort}`) ||
      url.startsWith(`http://127.0.0.1:${serverPort}`)
    ) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 540,
          height: 680,
          autoHideMenuBar: true,
        },
      };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('close', (e) => {
    if (!isQuitting && tray) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
}

function createTray() {
  const iconPath = path.join(APP_ROOT, 'build', 'icon.png');
  const icon = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip('UniDrive — Unified Google Drive Pool');

  const menu = Menu.buildFromTemplate([
    {
      label: 'Open UniDrive',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: 'Open Drive in File Explorer',
      click: async () => {
        try {
          const status = await expressApp?.locals?.syncEngine?.getStatus();
          const target = status?.isMounted ? `${status.driveLetter}\\` : status?.folderPath;
          if (target) shell.openPath(target);
        } catch {
          // ignore
        }
      },
    },
    {
      label: 'Sync Now',
      click: () => {
        expressApp?.locals?.syncEngine?.syncOnce().catch(() => {});
      },
    },
    { type: 'separator' },
    {
      label: 'Quit UniDrive',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

app.on('before-quit', async () => {
  isQuitting = true;
  expressApp?.locals?.syncEngine?.stop();
  expressApp?.locals?.uploadQueue?.stop();
  if (httpServer) {
    httpServer.close();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !tray) {
    app.quit();
  }
});
