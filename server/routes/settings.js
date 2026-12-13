import fs from 'node:fs';
import express from 'express';
import { DB_PATH } from '../config.js';
import { getOAuthSettings, saveOAuthSettings } from '../db.js';
import { requireAdmin, requireAuth } from '../auth.js';

function serializeSettings(settings, isAdmin) {
  return {
    clientId: isAdmin ? settings.clientId : '',
    hasClientSecret: Boolean(settings.clientSecret),
    redirectUri: settings.redirectUri,
    scopeMode: settings.scopeMode,
    telegramApiId: isAdmin ? settings.telegramApiId : '',
    hasTelegramApiHash: Boolean(settings.telegramApiHash),
    isTelegramConfigured: Boolean(settings.telegramApiId && settings.telegramApiHash),
    preferredStorage: settings.preferredStorage,
    maxFileSizeGb: settings.maxFileSizeGb,
    maxFileSizeBytes: settings.maxFileSizeBytes,
    isConfigured: Boolean(settings.clientId && settings.clientSecret),
    isAdmin,
  };
}

export function createSettingsRouter(db, dbFilePath = DB_PATH) {
  const router = express.Router();

  router.get('/', requireAuth, async (req, res, next) => {
    try {
      const settings = await getOAuthSettings(db);
      res.json(serializeSettings(settings, req.user.role === 'admin'));
    } catch (err) {
      next(err);
    }
  });

  router.put('/', requireAdmin, async (req, res, next) => {
    try {
      const {
        clientId,
        clientSecret,
        redirectUri,
        scopeMode,
        telegramApiId,
        telegramApiHash,
        preferredStorage,
        maxFileSizeGb,
      } = req.body || {};

      await saveOAuthSettings(db, {
        clientId,
        clientSecret,
        redirectUri,
        scopeMode,
        telegramApiId,
        telegramApiHash,
        preferredStorage,
        maxFileSizeGb,
      });
      const updated = await getOAuthSettings(db);
      res.json(serializeSettings(updated, true));
    } catch (err) {
      next(err);
    }
  });

  router.get('/backup', requireAdmin, async (_req, res, next) => {
    try {
      if (db.dialect !== 'sqlite') {
        return res.status(400).json({
          error:
            'SQLite file backup is only for local SQLite mode. Use pg_dump or your cloud provider backups for PostgreSQL.',
        });
      }
      await db.checkpointForBackup();
      if (!fs.existsSync(dbFilePath)) {
        return res.status(404).json({ error: 'Database file not found' });
      }
      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="unidrive-backup-${stamp}.db"`
      );
      const stream = fs.createReadStream(dbFilePath);
      stream.on('error', next);
      stream.pipe(res);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
