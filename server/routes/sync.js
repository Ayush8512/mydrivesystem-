import fs from 'node:fs';
import express from 'express';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getSyncSettings, saveSyncSettings } from '../db.js';
import { isDesktopAvailable, requireAuth } from '../auth.js';
import { mountWindowsDrive, unmountWindowsDrive } from '../syncEngine.js';

const execFileAsync = promisify(execFile);

async function applyWindowsAutoStart(enabled) {
  if (process.platform !== 'win32') return;
  const exePath = process.env.UNIDRIVE_EXE_PATH;
  if (!exePath) return;

  const runKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
  if (enabled) {
    await execFileAsync('reg', [
      'add',
      runKey,
      '/v',
      'UniDrive',
      '/t',
      'REG_SZ',
      '/d',
      `"${exePath}" --hidden`,
      '/f',
    ]).catch(() => {});
  } else {
    await execFileAsync('reg', ['delete', runKey, '/v', 'UniDrive', '/f']).catch(() => {});
  }
}

export function createSyncRouter(db, syncEngine) {
  const router = express.Router();
  router.use(requireAuth);

  router.use((_req, res, next) => {
    if (!isDesktopAvailable()) {
      return res.status(400).json({
        error: 'Desktop Sync and Windows Drive mounting are only available when running UniDrive locally on your PC.',
      });
    }
    next();
  });

  router.get('/status', async (_req, res, next) => {
    try {
      res.json(await syncEngine.getStatus());
    } catch (err) {
      next(err);
    }
  });

  router.put('/settings', async (req, res, next) => {
    try {
      const { enabled, autoMount, autoStart, folderPath, driveLetter, intervalSec } = req.body || {};
      await saveSyncSettings(db, {
        enabled,
        autoMount,
        autoStart,
        folderPath,
        driveLetter,
        intervalSec,
        userId: req.user.id,
      });

      const updated = await getSyncSettings(db);
      fs.mkdirSync(updated.folderPath, { recursive: true });
      if (typeof autoStart === 'boolean') {
        await applyWindowsAutoStart(autoStart);
      }

      if (updated.enabled) {
        await syncEngine.start();
      } else {
        syncEngine.stop();
      }

      res.json(await syncEngine.getStatus());
    } catch (err) {
      next(err);
    }
  });

  router.post('/run', async (req, res, next) => {
    try {
      await saveSyncSettings(db, { userId: req.user.id });
      await syncEngine.syncOnce(req.user.id);
      res.json(await syncEngine.getStatus());
    } catch (err) {
      next(err);
    }
  });

  router.post('/mount', async (req, res, next) => {
    try {
      await saveSyncSettings(db, { autoMount: true, userId: req.user.id });
      const settings = await getSyncSettings(db);
      await mountWindowsDrive(settings.driveLetter, settings.folderPath);
      res.json(await syncEngine.getStatus());
    } catch (err) {
      next(err);
    }
  });

  router.post('/unmount', async (_req, res, next) => {
    try {
      await saveSyncSettings(db, { autoMount: false });
      const settings = await getSyncSettings(db);
      await unmountWindowsDrive(settings.driveLetter);
      res.json(await syncEngine.getStatus());
    } catch (err) {
      next(err);
    }
  });

  router.post('/open-folder', async (_req, res, next) => {
    try {
      const status = await syncEngine.getStatus();
      fs.mkdirSync(status.folderPath, { recursive: true });
      const target = status.isMounted ? `${status.driveLetter}\\` : status.folderPath;
      if (process.platform === 'win32') {
        execFile('explorer.exe', [target], () => {});
      }
      res.json({ opened: target });
    } catch (err) {
      next(err);
    }
  });

  router.get('/launcher', (_req, res) => {
    const cmdContent = `@echo off
title UniDrive Desktop
start "" "msedge" --app=http://localhost:4000 2>nul || start "" "chrome" --app=http://localhost:4000 2>nul || start "" "http://localhost:4000"
`;
    res.setHeader('Content-Type', 'text/plain');
    res.setHeader('Content-Disposition', 'attachment; filename="UniDrive-Desktop.cmd"');
    res.send(cmdContent);
  });

  return router;
}
