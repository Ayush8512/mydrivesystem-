import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import Busboy from 'busboy';
import { QUEUE_DIR, THUMBS_DIR, TMP_DIR } from '../config.js';
import { getOAuthSettings } from '../db.js';
import { requireAuth } from '../auth.js';
import { adjustAccountQuotaOptimistic, selectTargetAccount } from '../allocator.js';
import {
  deleteFromGoogleDrive,
  getGoogleDownloadStream,
  uploadToGoogleDrive,
} from '../providers/googleDrive.js';
import {
  createTelegramFolderChannel,
  deleteFromTelegram,
  deleteFromTelegramBatch,
  deleteTelegramFolderChannel,
  getTelegramDownloadStream,
  getTelegramThumbnailBuffer,
  uploadToTelegram,
} from '../providers/telegramDrive.js';
import {
  deleteFromLocalSim,
  getLocalSimDownloadStream,
  uploadToLocalSim,
} from '../providers/localSim.js';

async function getBreadcrumbs(db, userId, folderId) {
  const trail = [];
  let cursor = folderId || null;
  const seen = new Set();

  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const folder = await db.get(
      'SELECT id, parent_id, name FROM folders WHERE id = ? AND user_id = ? AND trashed_at IS NULL',
      [cursor, userId]
    );
    if (!folder) break;
    trail.unshift({ id: folder.id, name: folder.name });
    cursor = folder.parent_id;
  }
  return trail;
}

async function isDescendantFolder(db, userId, candidateParentId, folderId) {
  let cursor = candidateParentId;
  const seen = new Set();
  while (cursor && !seen.has(cursor)) {
    if (cursor === folderId) return true;
    seen.add(cursor);
    const row = await db.get('SELECT parent_id FROM folders WHERE id = ? AND user_id = ?', [
      cursor,
      userId,
    ]);
    cursor = row?.parent_id || null;
  }
  return false;
}

async function collectDescendantTree(db, userId, rootFolderId) {
  const folderIds = [rootFolderId];
  const queue = [rootFolderId];

  while (queue.length > 0) {
    const current = queue.shift();
    const children = await db.all(
      'SELECT id FROM folders WHERE parent_id = ? AND user_id = ?',
      [current, userId]
    );
    for (const child of children) {
      folderIds.push(child.id);
      queue.push(child.id);
    }
  }

  const placeholders = folderIds.map(() => '?').join(',');
  const folderRows = await db.all(
    `SELECT telegram_channel_id FROM folders WHERE user_id = ? AND id IN (${placeholders}) AND telegram_channel_id IS NOT NULL`,
    [userId, ...folderIds]
  );
  const channelIds = Array.from(
    new Set(folderRows.map((r) => r.telegram_channel_id).filter(Boolean))
  );
  const files = await db.all(
    `SELECT f.*, a.provider AS account_provider, a.email AS account_email, a.tokens_enc, a.drive_folder_id
     FROM files f
     JOIN accounts a ON a.id = f.account_id
     WHERE f.user_id = ? AND f.folder_id IN (${placeholders})`,
    [userId, ...folderIds]
  );

  return { folderIds, files, channelIds };
}

async function ensureNestedFolder(db, userId, baseFolderId, nestedSegments) {
  let currentParent = baseFolderId || null;
  for (const rawName of nestedSegments) {
    const name = rawName.trim();
    if (!name) continue;

    const existing = currentParent
      ? await db.get(
          'SELECT id FROM folders WHERE user_id = ? AND parent_id = ? AND lower(name) = lower(?) AND trashed_at IS NULL',
          [userId, currentParent, name]
        )
      : await db.get(
          'SELECT id FROM folders WHERE user_id = ? AND parent_id IS NULL AND lower(name) = lower(?) AND trashed_at IS NULL',
          [userId, name]
        );

    if (existing) {
      currentParent = existing.id;
    } else {
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      await db.run(
        'INSERT INTO folders (id, user_id, parent_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [id, userId, currentParent, name, now, now]
      );
      currentParent = id;
    }
  }
  return currentParent;
}

async function resolveFolderTelegramMeta(db, userId, folderId) {
  let cursor = folderId || null;
  const seen = new Set();
  const names = [];
  let channelId = null;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const folder = await db.get(
      'SELECT name, parent_id, telegram_channel_id FROM folders WHERE id = ? AND user_id = ? AND trashed_at IS NULL',
      [cursor, userId]
    );
    if (!folder) break;
    names.unshift(folder.name);
    if (!channelId && folder.telegram_channel_id) channelId = folder.telegram_channel_id;
    cursor = folder.parent_id;
  }
  return { channelId, folderPath: names.join('/') };
}

async function deleteRemoteFile(db, fileWithAccount) {
  return deleteRemoteFilesBatch(db, fileWithAccount.user_id, [fileWithAccount]);
}

async function deleteRemoteFilesBatch(db, userId, files, channelIds = []) {
  const tgGroups = new Map();
  let tgDeletedCount = 0;
  let remoteDeletedCount = 0;

  for (const f of files || []) {
    if (f.account_provider === 'telegram') {
      if (!tgGroups.has(f.account_id)) {
        tgGroups.set(f.account_id, {
          account: {
            id: f.account_id,
            provider: f.account_provider,
            email: f.account_email,
            tokens_enc: f.tokens_enc,
            drive_folder_id: f.drive_folder_id,
          },
          files: [],
        });
      }
      tgGroups.get(f.account_id).files.push(f);
    } else if (f.account_provider === 'google') {
      const account = {
        id: f.account_id,
        provider: f.account_provider,
        email: f.account_email,
        tokens_enc: f.tokens_enc,
        drive_folder_id: f.drive_folder_id,
      };
      await deleteFromGoogleDrive(db, account, f.remote_file_id);
      remoteDeletedCount++;
      await adjustAccountQuotaOptimistic(db, account.id, -Number(f.size));
    } else {
      const account = {
        id: f.account_id,
        provider: f.account_provider,
        email: f.account_email,
        tokens_enc: f.tokens_enc,
        drive_folder_id: f.drive_folder_id,
      };
      deleteFromLocalSim(account, f.remote_file_id);
      remoteDeletedCount++;
      await adjustAccountQuotaOptimistic(db, account.id, -Number(f.size));
    }

    const thumbFile = path.join(THUMBS_DIR, path.basename(f.id));
    if (fs.existsSync(thumbFile)) {
      fs.unlinkSync(thumbFile);
    }
  }

  for (const group of tgGroups.values()) {
    const deleted = await deleteFromTelegramBatch(
      db,
      group.account,
      group.files.map((x) => x.remote_file_id)
    );
    tgDeletedCount += deleted;
    remoteDeletedCount += deleted;
    const totalRemovedBytes = group.files.reduce((acc, x) => acc + Number(x.size || 0), 0);
    await adjustAccountQuotaOptimistic(db, group.account.id, -totalRemovedBytes);
  }

  if (channelIds && channelIds.length > 0 && userId) {
    const tgAcc = await db.get(
      "SELECT * FROM accounts WHERE user_id = ? AND provider = 'telegram' AND status = 'active' ORDER BY created_at ASC LIMIT 1",
      [userId]
    );
    if (tgAcc) {
      for (const chId of channelIds) {
        await deleteTelegramFolderChannel(db, tgAcc, chId).catch(() => {});
      }
    }
  }

  return { remoteDeletedCount, tgDeletedCount };
}

export function createDriveRouter(db, uploadQueue = null) {
  const router = express.Router();
  router.use(requireAuth);

  router.get('/queue', async (req, res, next) => {
    try {
      if (!uploadQueue) return res.json({ summary: null, jobs: [] });
      res.json(await uploadQueue.getSnapshot(req.user.id));
    } catch (err) {
      next(err);
    }
  });

  router.post('/queue/retry-failed', async (req, res, next) => {
    try {
      if (!uploadQueue) return res.status(404).json({ error: 'Queue unavailable' });
      const retried = await uploadQueue.retryAllFailed(req.user.id);
      res.json({ retried });
    } catch (err) {
      next(err);
    }
  });

  router.post('/queue/cancel-pending', async (req, res, next) => {
    try {
      if (!uploadQueue) return res.status(404).json({ error: 'Queue unavailable' });
      const cancelled = await uploadQueue.cancelAllPending(req.user.id);
      res.json({ cancelled });
    } catch (err) {
      next(err);
    }
  });

  router.post('/queue/pause-all', async (req, res, next) => {
    try {
      if (!uploadQueue) return res.status(404).json({ error: 'Queue unavailable' });
      const paused = await uploadQueue.pauseAll(req.user.id);
      res.json({ paused });
    } catch (err) {
      next(err);
    }
  });

  router.post('/queue/resume-all', async (req, res, next) => {
    try {
      if (!uploadQueue) return res.status(404).json({ error: 'Queue unavailable' });
      const resumed = await uploadQueue.resumeAll(req.user.id);
      res.json({ resumed });
    } catch (err) {
      next(err);
    }
  });

  router.post('/queue/:id/pause', async (req, res, next) => {
    try {
      if (!uploadQueue) return res.status(404).json({ error: 'Queue unavailable' });
      const job = await uploadQueue.pauseJob(req.user.id, req.params.id);
      if (!job) return res.status(404).json({ error: 'Upload job not found' });
      res.json({ job });
    } catch (err) {
      next(err);
    }
  });

  router.post('/queue/:id/resume', async (req, res, next) => {
    try {
      if (!uploadQueue) return res.status(404).json({ error: 'Queue unavailable' });
      const job = await uploadQueue.resumeJob(req.user.id, req.params.id);
      if (!job) return res.status(404).json({ error: 'Upload job not found' });
      res.json({ job });
    } catch (err) {
      next(err);
    }
  });

  router.post('/queue/:id/retry', async (req, res, next) => {
    try {
      if (!uploadQueue) return res.status(404).json({ error: 'Queue unavailable' });
      const job = await uploadQueue.retryJob(req.user.id, req.params.id);
      if (!job) return res.status(404).json({ error: 'Upload job not found' });
      res.json({ job });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/queue/:id', async (req, res, next) => {
    try {
      if (!uploadQueue) return res.status(404).json({ error: 'Queue unavailable' });
      const ok = await uploadQueue.cancelJob(req.user.id, req.params.id);
      if (!ok) return res.status(404).json({ error: 'Upload job not found' });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/queue', async (req, res, next) => {
    try {
      if (uploadQueue) await uploadQueue.clearFinished(req.user.id);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.get('/items', async (req, res, next) => {
    try {
      const userId = req.user.id;
      const folderId = req.query.folderId ? String(req.query.folderId) : null;
      const search = req.query.search ? String(req.query.search).trim() : '';
      const accountId = req.query.accountId ? String(req.query.accountId) : null;
      const view = req.query.view ? String(req.query.view) : 'pool';

      const fileBaseQuery = `
        SELECT f.*, a.email AS account_email, a.display_name AS account_display_name, a.provider AS account_provider
        FROM files f
        JOIN accounts a ON a.id = f.account_id
      `;

      if (view === 'trash') {
        const folders = await db.all(
          'SELECT * FROM folders WHERE user_id = ? AND trashed_at IS NOT NULL ORDER BY trashed_at DESC',
          [userId]
        );
        const files = await db.all(
          `${fileBaseQuery} WHERE f.user_id = ? AND f.trashed_at IS NOT NULL ORDER BY f.trashed_at DESC`,
          [userId]
        );
        return res.json({ currentFolder: null, breadcrumbs: [], folders, files });
      }

      if (view === 'starred') {
        const folders = await db.all(
          'SELECT * FROM folders WHERE user_id = ? AND starred = 1 AND trashed_at IS NULL ORDER BY lower(name) ASC',
          [userId]
        );
        const files = await db.all(
          `${fileBaseQuery} WHERE f.user_id = ? AND f.starred = 1 AND f.trashed_at IS NULL ORDER BY f.updated_at DESC`,
          [userId]
        );
        return res.json({ currentFolder: null, breadcrumbs: [], folders, files });
      }

      if (view === 'recent') {
        const files = await db.all(
          `${fileBaseQuery} WHERE f.user_id = ? AND f.trashed_at IS NULL ORDER BY f.updated_at DESC LIMIT 100`,
          [userId]
        );
        return res.json({ currentFolder: null, breadcrumbs: [], folders: [], files });
      }

      if (view === 'photos') {
        let query = `${fileBaseQuery} WHERE f.user_id = ? AND f.trashed_at IS NULL AND (f.mime_type LIKE 'image/%' OR f.mime_type LIKE 'video/%')`;
        const params = [userId];
        if (search) {
          query += ' AND lower(f.name) LIKE ?';
          params.push(`%${search.toLowerCase()}%`);
        }
        query += ' ORDER BY COALESCE(f.updated_at, f.created_at) DESC LIMIT 1000';
        const files = await db.all(query, params);
        return res.json({ currentFolder: null, breadcrumbs: [], folders: [], files });
      }

      let currentFolder = null;
      if (folderId) {
        currentFolder = await db.get(
          'SELECT * FROM folders WHERE id = ? AND user_id = ? AND trashed_at IS NULL',
          [folderId, userId]
        );
        if (!currentFolder) {
          return res.status(404).json({ error: 'Folder not found' });
        }
      }

      let folders;
      if (search) {
        folders = await db.all(
          'SELECT * FROM folders WHERE user_id = ? AND trashed_at IS NULL AND lower(name) LIKE lower(?) ORDER BY lower(name) ASC',
          [userId, `%${search}%`]
        );
      } else if (accountId) {
        folders = [];
      } else if (folderId) {
        folders = await db.all(
          'SELECT * FROM folders WHERE user_id = ? AND trashed_at IS NULL AND parent_id = ? ORDER BY lower(name) ASC',
          [userId, folderId]
        );
      } else {
        folders = await db.all(
          'SELECT * FROM folders WHERE user_id = ? AND trashed_at IS NULL AND parent_id IS NULL ORDER BY lower(name) ASC',
          [userId]
        );
      }

      let files;
      if (search && accountId) {
        files = await db.all(
          `${fileBaseQuery} WHERE f.user_id = ? AND f.trashed_at IS NULL AND lower(f.name) LIKE lower(?) AND f.account_id = ? ORDER BY f.created_at DESC`,
          [userId, `%${search}%`, accountId]
        );
      } else if (search) {
        files = await db.all(
          `${fileBaseQuery} WHERE f.user_id = ? AND f.trashed_at IS NULL AND lower(f.name) LIKE lower(?) ORDER BY f.created_at DESC`,
          [userId, `%${search}%`]
        );
      } else if (accountId) {
        files = await db.all(
          `${fileBaseQuery} WHERE f.user_id = ? AND f.trashed_at IS NULL AND f.account_id = ? ORDER BY f.created_at DESC`,
          [userId, accountId]
        );
      } else if (folderId) {
        files = await db.all(
          `${fileBaseQuery} WHERE f.user_id = ? AND f.trashed_at IS NULL AND f.folder_id = ? ORDER BY lower(f.name) ASC`,
          [userId, folderId]
        );
      } else {
        files = await db.all(
          `${fileBaseQuery} WHERE f.user_id = ? AND f.trashed_at IS NULL AND f.folder_id IS NULL ORDER BY lower(f.name) ASC`,
          [userId]
        );
      }

      res.json({
        currentFolder,
        breadcrumbs: folderId ? await getBreadcrumbs(db, userId, folderId) : [],
        folders,
        files,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/folders/tree', async (req, res, next) => {
    try {
      const folders = await db.all(
        'SELECT id, parent_id, name FROM folders WHERE user_id = ? AND trashed_at IS NULL ORDER BY lower(name) ASC',
        [req.user.id]
      );
      res.json({ folders });
    } catch (err) {
      next(err);
    }
  });

  router.post('/folders', async (req, res, next) => {
    try {
      const userId = req.user.id;
      const name = String(req.body?.name || '').trim();
      const parentId = req.body?.parentId ? String(req.body.parentId) : null;

      if (!name) {
        return res.status(400).json({ error: 'Folder name is required' });
      }
      if (parentId) {
        const parent = await db.get(
          'SELECT id FROM folders WHERE id = ? AND user_id = ? AND trashed_at IS NULL',
          [parentId, userId]
        );
        if (!parent) return res.status(404).json({ error: 'Parent folder not found' });
      }

      const duplicate = parentId
        ? await db.get(
            'SELECT id FROM folders WHERE user_id = ? AND parent_id = ? AND lower(name) = lower(?) AND trashed_at IS NULL',
            [userId, parentId, name]
          )
        : await db.get(
            'SELECT id FROM folders WHERE user_id = ? AND parent_id IS NULL AND lower(name) = lower(?) AND trashed_at IS NULL',
            [userId, name]
          );

      if (duplicate) {
        return res.status(409).json({ error: `A folder named "${name}" already exists here.` });
      }

      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      let telegramChannelId = null;

      if (req.body?.createTelegramChannel === true) {
        const tgAcc = await db.get(
          "SELECT * FROM accounts WHERE user_id = ? AND provider = 'telegram' AND status = 'active' ORDER BY created_at ASC LIMIT 1",
          [userId]
        );
        if (tgAcc) {
          telegramChannelId = await createTelegramFolderChannel(db, tgAcc, name);
        }
      }

      await db.run(
        'INSERT INTO folders (id, user_id, parent_id, name, telegram_channel_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [id, userId, parentId, name, telegramChannelId, now, now]
      );

      const folder = await db.get('SELECT * FROM folders WHERE id = ?', [id]);
      res.status(201).json({ folder });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/folders/:id', async (req, res, next) => {
    try {
      const userId = req.user.id;
      const folder = await db.get('SELECT * FROM folders WHERE id = ? AND user_id = ?', [
        req.params.id,
        userId,
      ]);
      if (!folder) return res.status(404).json({ error: 'Folder not found' });

      const nextName =
        typeof req.body?.name === 'string' && req.body.name.trim() !== ''
          ? req.body.name.trim()
          : folder.name;
      const nextParentId =
        req.body?.parentId !== undefined
          ? req.body.parentId
            ? String(req.body.parentId)
            : null
          : folder.parent_id;
      const nextStarred =
        typeof req.body?.starred === 'boolean' ? (req.body.starred ? 1 : 0) : folder.starred;

      if (nextParentId && (await isDescendantFolder(db, userId, nextParentId, folder.id))) {
        return res
          .status(400)
          .json({ error: 'Cannot move a folder into itself or its subfolder.' });
      }

      const now = new Date().toISOString();
      await db.run(
        'UPDATE folders SET name = ?, parent_id = ?, starred = ?, updated_at = ? WHERE id = ? AND user_id = ?',
        [nextName, nextParentId, nextStarred, now, folder.id, userId]
      );

      res.json({ folder: await db.get('SELECT * FROM folders WHERE id = ?', [folder.id]) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/folders/:id/restore', async (req, res, next) => {
    try {
      const userId = req.user.id;
      const folder = await db.get('SELECT * FROM folders WHERE id = ? AND user_id = ?', [
        req.params.id,
        userId,
      ]);
      if (!folder) return res.status(404).json({ error: 'Folder not found' });

      const { folderIds } = await collectDescendantTree(db, userId, folder.id);
      const placeholders = folderIds.map(() => '?').join(',');
      const parentAlive = folder.parent_id
        ? await db.get(
            'SELECT id FROM folders WHERE id = ? AND user_id = ? AND trashed_at IS NULL',
            [folder.parent_id, userId]
          )
        : true;

      await db.run(
        `UPDATE folders SET trashed_at = NULL WHERE user_id = ? AND id IN (${placeholders})`,
        [userId, ...folderIds]
      );
      if (!parentAlive) {
        await db.run('UPDATE folders SET parent_id = NULL WHERE id = ? AND user_id = ?', [
          folder.id,
          userId,
        ]);
      }
      await db.run(
        `UPDATE files SET trashed_at = NULL WHERE user_id = ? AND folder_id IN (${placeholders})`,
        [userId, ...folderIds]
      );

      res.json({ restoredFolderId: folder.id });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/folders/:id', async (req, res, next) => {
    try {
      const userId = req.user.id;
      const folder = await db.get('SELECT * FROM folders WHERE id = ? AND user_id = ?', [
        req.params.id,
        userId,
      ]);
      if (!folder) return res.status(404).json({ error: 'Folder not found' });

      const permanent = req.query.permanent === 'true' || Boolean(folder.trashed_at);
      const { folderIds, files, channelIds } = await collectDescendantTree(db, userId, folder.id);

      if (!permanent) {
        const now = new Date().toISOString();
        const placeholders = folderIds.map(() => '?').join(',');
        await db.run(
          `UPDATE folders SET trashed_at = ? WHERE user_id = ? AND id IN (${placeholders})`,
          [now, userId, ...folderIds]
        );
        await db.run(
          `UPDATE files SET trashed_at = ? WHERE user_id = ? AND folder_id IN (${placeholders})`,
          [now, userId, ...folderIds]
        );
        return res.json({ trashedFolderId: folder.id, trashedFilesCount: files.length });
      }

      const { remoteDeletedCount, tgDeletedCount } = await deleteRemoteFilesBatch(
        db,
        userId,
        files,
        channelIds
      );

      await db.run('DELETE FROM folders WHERE id = ? AND user_id = ?', [folder.id, userId]);
      res.json({
        deletedFolderId: folder.id,
        deletedFilesCount: files.length,
        remoteDeletedCount,
        tgDeletedCount,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/upload', async (req, res, next) => {
    try {
      const userId = req.user.id;
      const isAsyncQueue = req.query.async === 'true' && Boolean(uploadQueue);
      const settings = await getOAuthSettings(db);
      const busboy = Busboy({
        headers: req.headers,
        limits: {
          fileSize: settings.maxFileSizeBytes,
        },
      });
      const tempFiles = [];
      const fields = {};
      let fileWritePromise = null;
      let fileMeta = null;
      let sizeLimitExceeded = false;
      let queuedSuccessfully = false;

      req.on('aborted', () => {
        if (!queuedSuccessfully) cleanupTemp(tempFiles);
      });

      busboy.on('field', (name, val) => {
        fields[name] = val;
      });

      busboy.on('file', (fieldname, fileStream, info) => {
        if (fieldname !== 'file' || fileMeta) {
          fileStream.resume();
          return;
        }

        const rawName = info.filename || 'untitled';
        const safeName = path.basename(rawName);
        const mimeType = info.mimeType || 'application/octet-stream';
        const jobUuid = crypto.randomUUID();
        const destDir = isAsyncQueue ? QUEUE_DIR : TMP_DIR;
        fs.mkdirSync(destDir, { recursive: true });
        const tempPath = path.join(destDir, `${jobUuid}.upload`);
        tempFiles.push(tempPath);

        const hash = crypto.createHash('sha256');
        const writeStream = fs.createWriteStream(tempPath);
        let byteCount = 0;

        fileStream.on('data', (chunk) => {
          byteCount += chunk.length;
          hash.update(chunk);
        });

        fileStream.on('limit', () => {
          sizeLimitExceeded = true;
          fileStream.unpipe(writeStream);
          writeStream.destroy();
          fileStream.resume();
        });

        fileMeta = { jobUuid, name: safeName, mimeType, tempPath };
        fileWritePromise = new Promise((resolve, reject) => {
          fileStream.pipe(writeStream);
          writeStream.on('finish', () => {
            resolve({ size: byteCount, sha256: hash.digest('hex') });
          });
          writeStream.on('close', () => {
            if (sizeLimitExceeded) {
              resolve({ size: byteCount, sha256: null, limitExceeded: true });
            }
          });
          writeStream.on('error', (err) => {
            if (sizeLimitExceeded) {
              resolve({ size: byteCount, sha256: null, limitExceeded: true });
            } else {
              reject(err);
            }
          });
          fileStream.on('error', reject);
        });
      });

      busboy.on('error', (err) => {
        cleanupTemp(tempFiles);
        next(err);
      });

      busboy.on('finish', async () => {
        try {
          if (sizeLimitExceeded) {
            return res.status(413).json({
              error: `File exceeds the ${settings.maxFileSizeGb} GB max single-file size limit.`,
            });
          }
          if (!fileMeta || !fileWritePromise) {
            return res.status(400).json({ error: 'No file field received in upload request.' });
          }

          const uploadInfo = await fileWritePromise;
          if (uploadInfo.limitExceeded || sizeLimitExceeded) {
            return res.status(413).json({
              error: `File exceeds the ${settings.maxFileSizeGb} GB max single-file size limit.`,
            });
          }

          const { size, sha256 } = uploadInfo;
          let folderId = fields.folderId ? String(fields.folderId) : null;
          if (folderId) {
            const folder = await db.get(
              'SELECT id FROM folders WHERE id = ? AND user_id = ? AND trashed_at IS NULL',
              [folderId, userId]
            );
            if (!folder) {
              return res.status(404).json({ error: 'Target folder does not exist.' });
            }
          }

          // Validate an eligible account exists right away
          const targetProvider = fields.targetProvider || settings.preferredStorage || 'auto';
          const targetAccount = await selectTargetAccount(db, userId, size, {
            preferredProvider: targetProvider,
          });

          if (isAsyncQueue) {
            const job = await uploadQueue.enqueue({
              id: fileMeta.jobUuid,
              userId,
              folderId,
              relativePath: fields.relativePath ? String(fields.relativePath) : '',
              fileName: fileMeta.name,
              mimeType: fileMeta.mimeType,
              size,
              sha256,
              localTempPath: fileMeta.tempPath,
              targetProvider,
            });
            queuedSuccessfully = true;
            return res.status(202).json({ job });
          }

          if (fields.relativePath) {
            const parts = String(fields.relativePath).split('/').filter(Boolean);
            if (parts.length > 1) {
              parts.pop();
              folderId = await ensureNestedFolder(db, userId, folderId, parts);
            }
          }

          let uploadResult;
          if (targetAccount.provider === 'google') {
            uploadResult = await uploadToGoogleDrive(db, targetAccount, {
              tempFilePath: fileMeta.tempPath,
              fileName: fileMeta.name,
              mimeType: fileMeta.mimeType,
            });
          } else if (targetAccount.provider === 'telegram') {
            const { channelId, folderPath } = await resolveFolderTelegramMeta(db, userId, folderId);
            uploadResult = await uploadToTelegram(db, targetAccount, {
              tempFilePath: fileMeta.tempPath,
              fileName: fileMeta.name,
              channelId,
              folderPath,
            });
          } else {
            uploadResult = await uploadToLocalSim(db, targetAccount, {
              tempFilePath: fileMeta.tempPath,
            });
          }

          const now = new Date().toISOString();
          const fileId = crypto.randomUUID();
          await db.run(
            `INSERT INTO files (id, user_id, folder_id, name, mime_type, size, account_id, remote_file_id, checksum_sha256, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              fileId,
              userId,
              folderId,
              fileMeta.name,
              fileMeta.mimeType,
              uploadResult.size,
              targetAccount.id,
              uploadResult.remoteFileId,
              sha256,
              now,
              now,
            ]
          );

          await adjustAccountQuotaOptimistic(db, targetAccount.id, uploadResult.size);

          const createdFile = await db.get(
            `SELECT f.*, a.email AS account_email, a.display_name AS account_display_name, a.provider AS account_provider
             FROM files f
             JOIN accounts a ON a.id = f.account_id
             WHERE f.id = ?`,
            [fileId]
          );

          res.status(201).json({ file: createdFile });
        } catch (err) {
          next(err);
        } finally {
          if (!queuedSuccessfully) cleanupTemp(tempFiles);
        }
      });

      req.pipe(busboy);
    } catch (err) {
      next(err);
    }
  });

  async function streamFileResponse(req, res, next, disposition) {
    try {
      const row = await db.get(
        `SELECT f.*, a.provider AS account_provider, a.email AS account_email, a.tokens_enc, a.drive_folder_id
         FROM files f
         JOIN accounts a ON a.id = f.account_id
         WHERE f.id = ? AND f.user_id = ?`,
        [req.params.id, req.user.id]
      );

      if (!row) return res.status(404).json({ error: 'File not found' });

      const account = {
        id: row.account_id,
        provider: row.account_provider,
        email: row.account_email,
        tokens_enc: row.tokens_enc,
        drive_folder_id: row.drive_folder_id,
      };

      const stream =
        account.provider === 'google'
          ? await getGoogleDownloadStream(db, account, row.remote_file_id)
          : account.provider === 'telegram'
            ? await getTelegramDownloadStream(db, account, row.remote_file_id)
            : getLocalSimDownloadStream(account, row.remote_file_id);

      const asciiFallback = String(row.name || 'download')
        .replace(/[^\x20-\x7E]/g, '_')
        .replace(/["\\]/g, '_');
      res.setHeader('Content-Type', row.mime_type || 'application/octet-stream');
      if (Number(row.size) > 0) {
        res.setHeader('Content-Length', String(row.size));
      }
      res.setHeader(
        'Content-Disposition',
        `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(row.name)}`
      );

      res.on('close', () => {
        if (typeof stream.destroy === 'function') stream.destroy();
      });
      stream.on('error', (err) => {
        if (!res.headersSent) next(err);
        else res.destroy(err);
      });
      stream.pipe(res);
    } catch (err) {
      next(err);
    }
  }

  router.get('/files/:id/download', (req, res, next) =>
    streamFileResponse(req, res, next, 'attachment')
  );

  router.get('/files/:id/preview', (req, res, next) =>
    streamFileResponse(req, res, next, 'inline')
  );

  const inFlightThumbs = new Map();
  let activeThumbJobs = 0;
  const thumbQueue = [];

  function runWithThumbLimit(fn) {
    return new Promise((resolve, reject) => {
      const execute = () => {
        activeThumbJobs++;
        Promise.resolve()
          .then(fn)
          .then(resolve, reject)
          .finally(() => {
            activeThumbJobs--;
            const nextJob = thumbQueue.shift();
            if (nextJob) nextJob();
          });
      };
      if (activeThumbJobs < 4) execute();
      else thumbQueue.push(execute);
    });
  }

  function isImageRow(row) {
    return (
      String(row.mime_type || '').startsWith('image/') ||
      /\.(jpg|jpeg|png|gif|webp|bmp)$/i.test(row.name || '')
    );
  }

  async function streamToBuffer(stream, maxBytes = 15 * 1024 * 1024) {
    const chunks = [];
    let total = 0;
    for await (const chunk of stream) {
      total += chunk.length;
      if (total > maxBytes) {
        stream.destroy?.();
        return null;
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  router.get('/files/:id/thumbnail', async (req, res, next) => {
    try {
      const row = await db.get(
        `SELECT f.*, a.provider AS account_provider, a.email AS account_email, a.tokens_enc, a.drive_folder_id
         FROM files f
         JOIN accounts a ON a.id = f.account_id
         WHERE f.id = ? AND f.user_id = ?`,
        [req.params.id, req.user.id]
      );
      if (!row) return res.status(404).json({ error: 'File not found' });
      const isImg = isImageRow(row);
      const isVid =
        String(row.mime_type || '').startsWith('video/') ||
        /\.(mp4|mkv|mov|webm|m4v|avi|3gp)$/i.test(row.name || '');
      if (!isImg && !(row.account_provider === 'telegram' && isVid)) {
        return res.status(404).json({ error: 'No thumbnail for this file type' });
      }

      const thumbPath = path.join(THUMBS_DIR, path.basename(row.id));
      if (fs.existsSync(thumbPath)) {
        res.setHeader('Content-Type', row.mime_type?.startsWith('image/') ? row.mime_type : 'image/jpeg');
        res.setHeader('Cache-Control', 'private, max-age=31536000');
        return fs.createReadStream(thumbPath).pipe(res);
      }

      if (!inFlightThumbs.has(row.id)) {
        inFlightThumbs.set(
          row.id,
          runWithThumbLimit(async () => {
            const account = {
              id: row.account_id,
              provider: row.account_provider,
              email: row.account_email,
              tokens_enc: row.tokens_enc,
              drive_folder_id: row.drive_folder_id,
            };

            let buf = null;
            let contentType = row.mime_type?.startsWith('image/') ? row.mime_type : 'image/jpeg';

            if (account.provider === 'telegram') {
              const tgThumb = await getTelegramThumbnailBuffer(
                db,
                account,
                row.remote_file_id,
                isImg ? 15 * 1024 * 1024 : 0
              );
              if (tgThumb) {
                buf = tgThumb.buffer;
                if (tgThumb.contentType) contentType = tgThumb.contentType;
              }
            } else if (account.provider === 'google') {
              const stream = await getGoogleDownloadStream(db, account, row.remote_file_id);
              buf = await streamToBuffer(stream);
            } else {
              const stream = getLocalSimDownloadStream(account, row.remote_file_id);
              buf = await streamToBuffer(stream);
            }

            if (buf && buf.length > 0) {
              fs.mkdirSync(THUMBS_DIR, { recursive: true });
              fs.writeFileSync(thumbPath, buf);
            }
            return { buf, contentType };
          }).finally(() => {
            inFlightThumbs.delete(row.id);
          })
        );
      }

      const result = await inFlightThumbs.get(row.id);
      if (!result?.buf) {
        return res.status(404).json({ error: 'Thumbnail unavailable' });
      }

      res.setHeader('Content-Type', result.contentType);
      res.setHeader('Cache-Control', 'private, max-age=31536000');
      res.send(result.buf);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/files/:id', async (req, res, next) => {
    try {
      const userId = req.user.id;
      const file = await db.get('SELECT * FROM files WHERE id = ? AND user_id = ?', [
        req.params.id,
        userId,
      ]);
      if (!file) return res.status(404).json({ error: 'File not found' });

      const nextName =
        typeof req.body?.name === 'string' && req.body.name.trim() !== ''
          ? req.body.name.trim()
          : file.name;
      const nextFolderId =
        req.body?.folderId !== undefined
          ? req.body.folderId
            ? String(req.body.folderId)
            : null
          : file.folder_id;
      const nextStarred =
        typeof req.body?.starred === 'boolean' ? (req.body.starred ? 1 : 0) : file.starred;

      if (nextFolderId) {
        const folder = await db.get(
          'SELECT id FROM folders WHERE id = ? AND user_id = ? AND trashed_at IS NULL',
          [nextFolderId, userId]
        );
        if (!folder) return res.status(404).json({ error: 'Destination folder not found' });
      }

      const now = new Date().toISOString();
      await db.run(
        'UPDATE files SET name = ?, folder_id = ?, starred = ?, updated_at = ? WHERE id = ? AND user_id = ?',
        [nextName, nextFolderId, nextStarred, now, file.id, userId]
      );

      const updated = await db.get(
        `SELECT f.*, a.email AS account_email, a.display_name AS account_display_name, a.provider AS account_provider
         FROM files f
         JOIN accounts a ON a.id = f.account_id
         WHERE f.id = ?`,
        [file.id]
      );

      res.json({ file: updated });
    } catch (err) {
      next(err);
    }
  });

  router.post('/files/:id/restore', async (req, res, next) => {
    try {
      const userId = req.user.id;
      const file = await db.get('SELECT * FROM files WHERE id = ? AND user_id = ?', [
        req.params.id,
        userId,
      ]);
      if (!file) return res.status(404).json({ error: 'File not found' });

      const folderAlive = file.folder_id
        ? await db.get(
            'SELECT id FROM folders WHERE id = ? AND user_id = ? AND trashed_at IS NULL',
            [file.folder_id, userId]
          )
        : true;

      await db.run('UPDATE files SET trashed_at = NULL, folder_id = ? WHERE id = ? AND user_id = ?', [
        folderAlive ? file.folder_id : null,
        file.id,
        userId,
      ]);

      res.json({ restoredFileId: file.id });
    } catch (err) {
      next(err);
    }
  });

  router.post('/files/bulk-delete', async (req, res, next) => {
    try {
      const userId = req.user.id;
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).filter(Boolean) : [];
      const permanent = Boolean(req.body?.permanent);
      if (ids.length === 0) return res.status(400).json({ error: 'No file IDs provided' });

      const placeholders = ids.map(() => '?').join(',');
      const rows = await db.all(
        `SELECT f.*, a.provider AS account_provider, a.email AS account_email, a.tokens_enc, a.drive_folder_id
         FROM files f
         JOIN accounts a ON a.id = f.account_id
         WHERE f.user_id = ? AND f.id IN (${placeholders})`,
        [userId, ...ids]
      );
      if (rows.length === 0) {
        return res.json({ count: 0, remoteDeletedCount: 0, tgDeletedCount: 0 });
      }

      const foundIds = rows.map((r) => r.id);
      const foundPh = foundIds.map(() => '?').join(',');

      if (!permanent) {
        const now = new Date().toISOString();
        await db.run(
          `UPDATE files SET trashed_at = ? WHERE user_id = ? AND id IN (${foundPh})`,
          [now, userId, ...foundIds]
        );
        return res.json({ trashedCount: rows.length });
      }

      const { remoteDeletedCount, tgDeletedCount } = await deleteRemoteFilesBatch(db, userId, rows);
      await db.run(
        `DELETE FROM files WHERE user_id = ? AND id IN (${foundPh})`,
        [userId, ...foundIds]
      );
      res.json({
        deletedCount: rows.length,
        remoteDeletedCount,
        tgDeletedCount,
      });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/files/:id', async (req, res, next) => {
    try {
      const userId = req.user.id;
      const row = await db.get(
        `SELECT f.*, a.provider AS account_provider, a.email AS account_email, a.tokens_enc, a.drive_folder_id
         FROM files f
         JOIN accounts a ON a.id = f.account_id
         WHERE f.id = ? AND f.user_id = ?`,
        [req.params.id, userId]
      );

      if (!row) return res.status(404).json({ error: 'File not found' });

      const permanent = req.query.permanent === 'true' || Boolean(row.trashed_at);
      if (!permanent) {
        const now = new Date().toISOString();
        await db.run('UPDATE files SET trashed_at = ? WHERE id = ? AND user_id = ?', [
          now,
          row.id,
          userId,
        ]);
        return res.json({ trashedFileId: row.id });
      }

      const { remoteDeletedCount, tgDeletedCount } = await deleteRemoteFile(db, row);
      await db.run('DELETE FROM files WHERE id = ? AND user_id = ?', [row.id, userId]);

      res.json({ deletedFileId: row.id, remoteDeletedCount, tgDeletedCount });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/trash', async (req, res, next) => {
    try {
      const userId = req.user.id;
      const trashedFiles = await db.all(
        `SELECT f.*, a.provider AS account_provider, a.email AS account_email, a.tokens_enc, a.drive_folder_id
         FROM files f
         JOIN accounts a ON a.id = f.account_id
         WHERE f.user_id = ? AND f.trashed_at IS NOT NULL`,
        [userId]
      );
      const trashedFolders = await db.all(
        'SELECT telegram_channel_id FROM folders WHERE user_id = ? AND trashed_at IS NOT NULL AND telegram_channel_id IS NOT NULL',
        [userId]
      );
      const channelIds = Array.from(
        new Set(trashedFolders.map((f) => f.telegram_channel_id).filter(Boolean))
      );

      const { remoteDeletedCount, tgDeletedCount } = await deleteRemoteFilesBatch(
        db,
        userId,
        trashedFiles,
        channelIds
      );

      await db.run('DELETE FROM files WHERE user_id = ? AND trashed_at IS NOT NULL', [userId]);
      await db.run('DELETE FROM folders WHERE user_id = ? AND trashed_at IS NOT NULL', [userId]);

      res.json({
        emptiedFilesCount: trashedFiles.length,
        remoteDeletedCount,
        tgDeletedCount,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

function cleanupTemp(paths) {
  for (const p of paths) {
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch {
      // Ignore temp cleanup errors
    }
  }
}
