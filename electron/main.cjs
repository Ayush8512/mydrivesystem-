const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, Menu, Tray, nativeImage, shell } = require('electron');

const APP_ROOT = path.resolve(__dirname, '..');
let mainWindow = null;
let tray = null;
let httpServer = null;
let expressApp = null;
let serverPort = Number(process.env.PORT || 4000);
let isQuitting = false;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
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

function createWindow() {
  const startHidden = process.argv.includes('--hidden');
  const iconPath = path.join(APP_ROOT, 'build', 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 920,
    minHeight: 620,
    show: !startHidden,
    title: 'UniDrive — Unified Google Drive Pool',
    icon: iconPath,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadURL(`http://localhost:${serverPort}`);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Allow Google OAuth popup inside Electron so postMessage to window.opener works smoothly
    if (
      url.startsWith('https://accounts.google.com') ||
      url.startsWith(`http://localhost:${serverPort}`)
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

app.whenReady().then(async () => {
  await startBackend();
  createWindow();
  createTray();
});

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
