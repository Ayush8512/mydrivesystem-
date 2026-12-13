import crypto from 'node:crypto';
import express from 'express';
import { encryptJson } from '../crypto.js';
import { requireAuth } from '../auth.js';
import { getPoolSummary } from '../allocator.js';
import {
  buildAuthUrl,
  ensurePoolFolder,
  exchangeCodeForProfileAndQuota,
  listGooglePoolFiles,
  loadGoogleIndexSnapshot,
  saveGoogleIndexSnapshot,
  syncGoogleQuota,
} from '../providers/googleDrive.js';
import {
  disconnectTelegramClient,
  saveTelegramIndexSnapshot,
  scanTelegramPoolAccount,
  startTelegramLogin,
  syncTelegramAccount,
  verifyTelegramLogin,
} from '../providers/telegramDrive.js';
import {
  DEFAULT_SIM_QUOTA_BYTES,
  removeLocalSimDir,
  syncLocalSimQuota,
} from '../providers/localSim.js';

const pendingStates = new Map();

function pruneExpiredStates() {
  const now = Date.now();
  for (const [key, item] of pendingStates.entries()) {
    if (item.expiresAt < now) {
      pendingStates.delete(key);
    }
  }
}

export function createAccountsRouter(db) {
  const router = express.Router();

  router.get('/', requireAuth, async (req, res, next) => {
    try {
      res.json(await getPoolSummary(db, req.user.id));
    } catch (err) {
      next(err);
    }
  });

  router.get('/google/auth-url', requireAuth, async (req, res, next) => {
    try {
      pruneExpiredStates();
      const state = crypto.randomBytes(24).toString('hex');
      pendingStates.set(state, {
        userId: req.user.id,
        expiresAt: Date.now() + 10 * 60 * 1000,
      });
      const url = await buildAuthUrl(db, state);
      res.json({ url });
    } catch (err) {
      next(err);
    }
  });

  router.get('/google/callback', async (req, res) => {
    const { code, state, error } = req.query;

    if (error) {
      return res.status(400).send(renderCallbackHtml(false, `Google OAuth denied: ${error}`));
    }
    const pending = state ? pendingStates.get(String(state)) : null;
    if (!code || !pending || pending.expiresAt < Date.now()) {
      return res
        .status(400)
        .send(renderCallbackHtml(false, 'Invalid or expired OAuth state. Please try again.'));
    }
    pendingStates.delete(String(state));

    try {
      const profile = await exchangeCodeForProfileAndQuota(db, String(code));
      const now = new Date().toISOString();

      const existing = await db.get(
        "SELECT * FROM accounts WHERE user_id = ? AND provider = 'google' AND email = ?",
        [pending.userId, profile.email]
      );

      let accountId;
      if (existing) {
        accountId = existing.id;
        await db.run(
          `UPDATE accounts
           SET display_name = ?, avatar_url = ?, tokens_enc = ?, quota_total = ?, quota_used = ?, quota_free = ?,
               status = 'active', last_error = NULL, last_synced_at = ?
           WHERE id = ?`,
          [
            profile.displayName,
            profile.avatarUrl,
            encryptJson(profile.tokens),
            profile.quota.total,
            profile.quota.used,
            profile.quota.free,
            now,
            accountId,
          ]
        );
      } else {
        accountId = crypto.randomUUID();
        await db.run(
          `INSERT INTO accounts (id, user_id, provider, email, display_name, avatar_url, tokens_enc, quota_total, quota_used, quota_free, status, last_synced_at, created_at)
           VALUES (?, ?, 'google', ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
          [
            accountId,
            pending.userId,
            profile.email,
            profile.displayName,
            profile.avatarUrl,
            encryptJson(profile.tokens),
            profile.quota.total,
            profile.quota.used,
            profile.quota.free,
            now,
            now,
          ]
        );
      }

      const acc = await db.get('SELECT * FROM accounts WHERE id = ?', [accountId]);
      await ensurePoolFolder(db, acc);

      return res.send(renderCallbackHtml(true, `Connected ${profile.email} to UniDrive Pool!`));
    } catch (err) {
      return res.status(500).send(renderCallbackHtml(false, err.message || 'OAuth callback failed.'));
    }
  });

  router.post('/telegram/send-code', requireAuth, async (req, res, next) => {
    try {
      const { phoneNumber } = req.body || {};
      const result = await startTelegramLogin(db, {
        userId: req.user.id,
        phoneNumber,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/telegram/verify', requireAuth, async (req, res, next) => {
    try {
      const { loginToken, phoneCode, password } = req.body || {};
      const result = await verifyTelegramLogin(db, { loginToken, phoneCode, password });
      if (result.needsPassword) {
        return res.json({ needsPassword: true });
      }
      res.json({ ...result, pool: await getPoolSummary(db, req.user.id) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/sim', requireAuth, async (req, res, next) => {
    try {
      const count = Math.min(20, Math.max(1, Number(req.body?.count || 1)));
      const quotaGb = Math.min(100, Math.max(1, Number(req.body?.quotaGb || 15)));
      const quotaBytes = quotaGb * 1024 * 1024 * 1024;
      const now = new Date().toISOString();

      const countRow = await db.get(
        "SELECT COUNT(*) AS c FROM accounts WHERE user_id = ? AND provider = 'local_sim'",
        [req.user.id]
      );
      const existingCount = Number(countRow?.c || 0);

      const created = [];
      for (let i = 1; i <= count; i++) {
        const idx = existingCount + i;
        const num = String(idx).padStart(2, '0');
        const id = crypto.randomUUID();
        const email = `drive-node-${num}@sandbox.local`;
        const displayName = `Local Dev Node #${num} (${quotaGb} GB)`;
        await db.run(
          `INSERT INTO accounts (id, user_id, provider, email, display_name, quota_total, quota_used, quota_free, status, last_synced_at, created_at)
           VALUES (?, ?, 'local_sim', ?, ?, ?, 0, ?, 'active', ?, ?)`,
          [
            id,
            req.user.id,
            email,
            displayName,
            quotaBytes || DEFAULT_SIM_QUOTA_BYTES,
            quotaBytes,
            now,
            now,
          ]
        );
        created.push({ id, email, displayName });
      }

      res.status(201).json({ created, pool: await getPoolSummary(db, req.user.id) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/sync-all', requireAuth, async (req, res, next) => {
    try {
      const accounts = await db.all('SELECT * FROM accounts WHERE user_id = ?', [req.user.id]);
      const results = [];

      for (const acc of accounts) {
        try {
          if (acc.provider === 'google') {
            await syncGoogleQuota(db, acc);
          } else if (acc.provider === 'telegram') {
            await syncTelegramAccount(db, acc);
          } else {
            await syncLocalSimQuota(db, acc);
          }
          results.push({ id: acc.id, email: acc.email, ok: true });
        } catch (err) {
          await db.run("UPDATE accounts SET status = 'error', last_error = ? WHERE id = ?", [
            err.message,
            acc.id,
          ]);
          results.push({ id: acc.id, email: acc.email, ok: false, error: err.message });
        }
      }

      res.json({ results, pool: await getPoolSummary(db, req.user.id) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/sync', requireAuth, async (req, res, next) => {
    try {
      const acc = await db.get('SELECT * FROM accounts WHERE id = ? AND user_id = ?', [
        req.params.id,
        req.user.id,
      ]);
      if (!acc) return res.status(404).json({ error: 'Account not found' });

      if (acc.provider === 'google') {
        await syncGoogleQuota(db, acc);
      } else if (acc.provider === 'telegram') {
        await syncTelegramAccount(db, acc);
      } else {
        await syncLocalSimQuota(db, acc);
      }
      res.json({ pool: await getPoolSummary(db, req.user.id) });
    } catch (err) {
      await db.run("UPDATE accounts SET status = 'error', last_error = ? WHERE id = ?", [
        err.message,
        req.params.id,
      ]);
      next(err);
    }
  });

  router.post('/backup-cloud', requireAuth, async (req, res, next) => {
    try {
      const userId = req.user.id;
      const folders = await db.all('SELECT * FROM folders WHERE user_id = ?', [userId]);
      const files = await db.all(
        `SELECT f.*, a.provider AS account_provider, a.email AS account_email
         FROM files f
         JOIN accounts a ON a.id = f.account_id
         WHERE f.user_id = ?`,
        [userId]
      );

      const snapshot = {
        version: 1,
        exportedAt: new Date().toISOString(),
        folders: folders.map((fl) => ({
          id: fl.id,
          parent_id: fl.parent_id,
          name: fl.name,
          telegram_channel_id: fl.telegram_channel_id,
          starred: fl.starred,
          trashed_at: fl.trashed_at,
          created_at: fl.created_at,
          updated_at: fl.updated_at,
        })),
        files: files.map((f) => ({
          id: f.id,
          folder_id: f.folder_id,
          name: f.name,
          mime_type: f.mime_type,
          size: f.size,
          account_provider: f.account_provider,
          account_email: f.account_email,
          remote_file_id: f.remote_file_id,
          checksum_sha256: f.checksum_sha256,
          starred: f.starred,
          trashed_at: f.trashed_at,
          created_at: f.created_at,
          updated_at: f.updated_at,
        })),
      };

      const json = JSON.stringify(snapshot);
      const targets = await db.all(
        "SELECT * FROM accounts WHERE user_id = ? AND status = 'active' AND provider IN ('telegram', 'google')",
        [userId]
      );

      if (targets.length === 0) {
        return res
          .status(400)
          .json({ error: 'Connect a Telegram or Google Drive account first to store cloud backups.' });
      }

      const savedTo = [];
      for (const acc of targets) {
        if (acc.provider === 'telegram') {
          await saveTelegramIndexSnapshot(db, acc, json);
          savedTo.push(acc.email);
        } else if (acc.provider === 'google') {
          await saveGoogleIndexSnapshot(db, acc, json);
          savedTo.push(acc.email);
        }
      }

      res.json({ ok: true, savedTo, foldersCount: folders.length, filesCount: files.length });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/recover', requireAuth, async (req, res, next) => {
    try {
      const userId = req.user.id;
      const acc = await db.get('SELECT * FROM accounts WHERE id = ? AND user_id = ?', [
        req.params.id,
        userId,
      ]);
      if (!acc) return res.status(404).json({ error: 'Account not found' });

      let snapshot = null;
      let recoveredFolders = 0;
      let recoveredFiles = 0;

      const existingFilesRows = await db.all(
        'SELECT remote_file_id FROM files WHERE user_id = ? AND account_id = ?',
        [userId, acc.id]
      );
      const knownRemoteIds = new Set(existingFilesRows.map((r) => r.remote_file_id));

      const existingFoldersRows = await db.all('SELECT * FROM folders WHERE user_id = ?', [userId]);
      const knownFolderIds = new Set(existingFoldersRows.map((r) => r.id));

      async function applySnapshot(snap) {
        if (!snap) return;
        // Restore folders top-down
        const pending = [...(snap.folders || [])];
        let progress = true;
        while (pending.length > 0 && progress) {
          progress = false;
          for (let i = pending.length - 1; i >= 0; i--) {
            const fl = pending[i];
            if (!fl.parent_id || knownFolderIds.has(fl.parent_id)) {
              if (!knownFolderIds.has(fl.id)) {
                await db.run(
                  `INSERT INTO folders (id, user_id, parent_id, name, telegram_channel_id, starred, trashed_at, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                  [
                    fl.id,
                    userId,
                    fl.parent_id || null,
                    fl.name,
                    fl.telegram_channel_id || null,
                    fl.starred ? 1 : 0,
                    fl.trashed_at || null,
                    fl.created_at || new Date().toISOString(),
                    fl.updated_at || new Date().toISOString(),
                  ]
                );
                knownFolderIds.add(fl.id);
                recoveredFolders++;
              }
              pending.splice(i, 1);
              progress = true;
            }
          }
        }

        // Restore files matching this account
        for (const f of snap.files || []) {
          if (
            f.account_provider === acc.provider &&
            f.account_email === acc.email &&
            !knownRemoteIds.has(f.remote_file_id)
          ) {
            const folderId = f.folder_id && knownFolderIds.has(f.folder_id) ? f.folder_id : null;
            await db.run(
              `INSERT INTO files (id, user_id, folder_id, name, mime_type, size, account_id, remote_file_id, checksum_sha256, starred, trashed_at, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                crypto.randomUUID(),
                userId,
                folderId,
                f.name,
                f.mime_type || 'application/octet-stream',
                Number(f.size || 0),
                acc.id,
                f.remote_file_id,
                f.checksum_sha256 || null,
                f.starred ? 1 : 0,
                f.trashed_at || null,
                f.created_at || new Date().toISOString(),
                f.updated_at || new Date().toISOString(),
              ]
            );
            knownRemoteIds.add(f.remote_file_id);
            recoveredFiles++;
          }
        }
      }

      if (acc.provider === 'telegram') {
        const scan = await scanTelegramPoolAccount(db, acc);
        snapshot = scan.latestSnapshot;
        await applySnapshot(snapshot);

        // Also import any channel folders/files not covered by snapshot
        const channelToFolderId = new Map();
        const refreshedFolders = await db.all('SELECT * FROM folders WHERE user_id = ?', [userId]);
        for (const f of refreshedFolders) {
          if (f.telegram_channel_id) channelToFolderId.set(f.telegram_channel_id, f.id);
        }

        for (const ch of scan.discoveredChannels) {
          if (!channelToFolderId.has(ch.channelPeerId)) {
            const id = crypto.randomUUID();
            const now = new Date().toISOString();
            await db.run(
              `INSERT INTO folders (id, user_id, parent_id, name, telegram_channel_id, created_at, updated_at)
               VALUES (?, ?, NULL, ?, ?, ?, ?)`,
              [id, userId, ch.folderName, ch.channelPeerId, now, now]
            );
            channelToFolderId.set(ch.channelPeerId, id);
            recoveredFolders++;
          }
        }

        for (const df of scan.discoveredFiles) {
          if (knownRemoteIds.has(df.remoteFileId)) continue;
          const folderId = channelToFolderId.get(df.channelPeerId) || null;
          await db.run(
            `INSERT INTO files (id, user_id, folder_id, name, mime_type, size, account_id, remote_file_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              crypto.randomUUID(),
              userId,
              folderId,
              df.name,
              df.mimeType,
              df.size,
              acc.id,
              df.remoteFileId,
              df.createdAt,
              df.createdAt,
            ]
          );
          knownRemoteIds.add(df.remoteFileId);
          recoveredFiles++;
        }

        await syncTelegramAccount(db, acc);
      } else if (acc.provider === 'google') {
        snapshot = await loadGoogleIndexSnapshot(db, acc).catch(() => null);
        await applySnapshot(snapshot);

        const remoteFiles = await listGooglePoolFiles(db, acc);
        for (const rf of remoteFiles) {
          if (knownRemoteIds.has(rf.remoteFileId)) continue;
          await db.run(
            `INSERT INTO files (id, user_id, folder_id, name, mime_type, size, account_id, remote_file_id, created_at, updated_at)
             VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
            [
              crypto.randomUUID(),
              userId,
              rf.name,
              rf.mimeType,
              rf.size,
              acc.id,
              rf.remoteFileId,
              rf.createdAt,
              rf.createdAt,
            ]
          );
          knownRemoteIds.add(rf.remoteFileId);
          recoveredFiles++;
        }
        await syncGoogleQuota(db, acc);
      } else {
        return res.status(400).json({ error: 'Recovery is only for Google Drive and Telegram nodes.' });
      }

      res.json({
        ok: true,
        recoveredFolders,
        recoveredFiles,
        usedSnapshot: Boolean(snapshot),
        pool: await getPoolSummary(db, userId),
      });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', requireAuth, async (req, res, next) => {
    try {
      const acc = await db.get('SELECT * FROM accounts WHERE id = ? AND user_id = ?', [
        req.params.id,
        req.user.id,
      ]);
      if (!acc) return res.status(404).json({ error: 'Account not found' });

      const fileRow = await db.get(
        'SELECT COUNT(*) AS count FROM files WHERE account_id = ? AND user_id = ?',
        [acc.id, req.user.id]
      );
      const fileCount = Number(fileRow?.count || 0);
      const force = req.query.force === 'true';

      if (fileCount > 0 && !force) {
        return res.status(409).json({
          error: `This drive currently holds ${fileCount} file(s). Delete those files first or pass force=true to disconnect and clear their pool entries.`,
          fileCount,
        });
      }

      if (fileCount > 0 && force) {
        await db.run('DELETE FROM files WHERE account_id = ? AND user_id = ?', [
          acc.id,
          req.user.id,
        ]);
      }
      if (acc.provider === 'telegram') {
        await disconnectTelegramClient(acc.id);
      } else if (acc.provider === 'local_sim') {
        removeLocalSimDir(acc.id);
      }
      await db.run('DELETE FROM accounts WHERE id = ? AND user_id = ?', [acc.id, req.user.id]);

      res.json({ removed: acc.id, pool: await getPoolSummary(db, req.user.id) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function renderCallbackHtml(success, message) {
  const safeMsg = escapeHtml(message);
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>UniDrive OAuth</title>
    <style>
      body { font-family: system-ui, sans-serif; background: #f8fafd; color: #1f1f1f; display: grid; place-items: center; min-height: 100vh; margin: 0; }
      .card { background: #ffffff; border: 1px solid #e1e6ef; border-radius: 20px; padding: 32px; max-width: 420px; text-align: center; box-shadow: 0 8px 24px rgba(0,0,0,0.08); }
      .badge { display: inline-block; padding: 6px 14px; border-radius: 999px; font-weight: 600; margin-bottom: 12px; background: ${success ? '#e6f4ea' : '#fce8e6'}; color: ${success ? '#137333' : '#c5221f'}; }
      button { margin-top: 16px; padding: 10px 20px; border-radius: 999px; border: 0; background: #1a73e8; color: white; font-weight: 600; cursor: pointer; }
    </style>
  </head>
  <body>
    <div class="card">
      <div class="badge">${success ? 'Connected' : 'Error'}</div>
      <p>${safeMsg}</p>
      <button onclick="finish()">Return to UniDrive</button>
    </div>
    <script>
      function finish() {
        if (window.opener) {
          window.opener.postMessage({ type: 'unidrive-oauth', success: ${Boolean(success)}, message: ${JSON.stringify(message)} }, '*');
          window.close();
        } else {
          window.location.href = '/';
        }
      }
      if (${Boolean(success)} && window.opener) {
        setTimeout(finish, 900);
      }
    </script>
  </body>
</html>`;
}
