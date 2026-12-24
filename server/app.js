import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import { DB_PATH, ROOT_DIR, TMP_DIR } from './config.js';
import { getDb } from './db.js';
import { createAuthMiddleware, isDesktopAvailable, requireAuth } from './auth.js';
import { getPoolSummary } from './allocator.js';
import { DesktopSyncEngine } from './syncEngine.js';
import { UploadQueueManager } from './uploadQueue.js';
import { autoSyncUserCatalogIfDue, pushUserCloudSnapshot } from './recovery.js';
import { createAuthRouter } from './routes/auth.js';
import { createSettingsRouter } from './routes/settings.js';
import { createAccountsRouter } from './routes/accounts.js';
import { createDriveRouter } from './routes/drive.js';
import { createSyncRouter } from './routes/sync.js';

function cleanupStaleTempFiles() {
  try {
    if (!fs.existsSync(TMP_DIR)) return;
    for (const entry of fs.readdirSync(TMP_DIR)) {
      if (entry.endsWith('.upload')) {
        fs.unlinkSync(path.join(TMP_DIR, entry));
      }
    }
  } catch {
    // Best-effort temp cleanup on startup
  }
}

export async function createApp(dbArg, dbFilePath = DB_PATH) {
  cleanupStaleTempFiles();
  const db = dbArg || (await getDb());

  const app = express();
  const syncEngine = new DesktopSyncEngine(db);
  const uploadQueue = new UploadQueueManager(db, {
    onBatchIdle: (userId) => pushUserCloudSnapshot(db, userId).catch(() => {}),
  });
  if (isDesktopAvailable()) {
    await syncEngine.start();
  }
  await uploadQueue.start();

  const cloudAutoSyncInterval = setInterval(async () => {
    try {
      const users = await db.all(
        "SELECT DISTINCT user_id FROM accounts WHERE status = 'active' AND provider IN ('telegram', 'google') AND user_id IS NOT NULL"
      );
      for (const row of users) {
        await autoSyncUserCatalogIfDue(db, row.user_id, { minIntervalMs: 110000, pushSnapshot: false }).catch(
          () => {}
        );
      }
    } catch {
      // ignore background auto-sync errors
    }
  }, 120000);
  if (typeof cloudAutoSyncInterval.unref === 'function') cloudAutoSyncInterval.unref();

  app.locals.db = db;
  app.locals.syncEngine = syncEngine;
  app.locals.uploadQueue = uploadQueue;

  app.use(
    cors({
      origin: true,
      credentials: true,
    })
  );
  app.use(express.json({ limit: '2mb' }));
  app.use(createAuthMiddleware(db));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'unidrive-pool',
      dbDialect: db.dialect,
      desktopAvailable: isDesktopAvailable(),
    });
  });

  app.get('/api/overview', requireAuth, async (req, res, next) => {
    try {
      res.json(await getPoolSummary(db, req.user.id));
    } catch (err) {
      next(err);
    }
  });

  app.use('/api/auth', createAuthRouter(db));
  app.use('/api/settings', createSettingsRouter(db, dbFilePath));
  app.use('/api/accounts', createAccountsRouter(db));
  app.use('/api/drive', createDriveRouter(db, uploadQueue));
  app.use('/api/sync', createSyncRouter(db, syncEngine));

  const distDir = path.join(ROOT_DIR, 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.use((err, _req, res, _next) => {
    const status = err.statusCode || err.status || 500;
    res.status(status).json({
      error: err.message || 'Internal server error',
    });
  });

  return app;
}
