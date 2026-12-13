import crypto from 'node:crypto';
import {
  listGooglePoolFiles,
  loadGoogleIndexSnapshot,
  syncGoogleQuota,
} from './providers/googleDrive.js';
import {
  scanTelegramPoolAccount,
  syncTelegramAccount,
} from './providers/telegramDrive.js';

/**
 * Scans a connected Telegram or Google Drive account for any existing
 * UniDrive index snapshot and/or uploaded files & channels, and imports
 * missing folders and files into `userId`'s pool without duplicating.
 */
export async function recoverAccountCatalog(db, userId, acc) {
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

    const pathToFolderId = new Map();
    for (const f of refreshedFolders) {
      if (!f.parent_id) {
        pathToFolderId.set(f.name.toLowerCase(), f.id);
      }
    }

    async function ensureRecoveryFolderPath(folderPathStr) {
      const clean = String(folderPathStr || '').trim();
      if (!clean) return null;
      const parts = clean.split('/').map((s) => s.trim()).filter(Boolean);
      let parentId = null;
      let keyAcc = '';
      for (const part of parts) {
        keyAcc = keyAcc ? `${keyAcc}/${part.toLowerCase()}` : part.toLowerCase();
        if (pathToFolderId.has(keyAcc)) {
          parentId = pathToFolderId.get(keyAcc);
          continue;
        }
        const existing = parentId
          ? await db.get(
              'SELECT id FROM folders WHERE user_id = ? AND parent_id = ? AND lower(name) = lower(?) AND trashed_at IS NULL',
              [userId, parentId, part]
            )
          : await db.get(
              'SELECT id FROM folders WHERE user_id = ? AND parent_id IS NULL AND lower(name) = lower(?) AND trashed_at IS NULL',
              [userId, part]
            );
        if (existing) {
          pathToFolderId.set(keyAcc, existing.id);
          parentId = existing.id;
        } else {
          const id = crypto.randomUUID();
          const now = new Date().toISOString();
          await db.run(
            'INSERT INTO folders (id, user_id, parent_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
            [id, userId, parentId, part, now, now]
          );
          pathToFolderId.set(keyAcc, id);
          parentId = id;
          recoveredFolders++;
        }
      }
      return parentId;
    }

    for (const df of scan.discoveredFiles) {
      if (knownRemoteIds.has(df.remoteFileId)) continue;
      let folderId = channelToFolderId.get(df.channelPeerId) || null;
      if (df.folderPath) {
        folderId = (await ensureRecoveryFolderPath(df.folderPath)) || folderId;
      }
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
    const err = new Error('Recovery is only for Google Drive and Telegram nodes.');
    err.statusCode = 400;
    throw err;
  }

  return {
    recoveredFolders,
    recoveredFiles,
    usedSnapshot: Boolean(snapshot),
  };
}
