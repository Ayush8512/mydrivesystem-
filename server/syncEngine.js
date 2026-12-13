import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { ROOT_DIR } from './config.js';
import { getOAuthSettings, getSyncSettings } from './db.js';
import { adjustAccountQuotaOptimistic, selectTargetAccount } from './allocator.js';
import {
  deleteFromGoogleDrive,
  getGoogleDownloadStream,
  uploadToGoogleDrive,
} from './providers/googleDrive.js';
import {
  deleteFromTelegram,
  getTelegramDownloadStream,
  uploadToTelegram,
} from './providers/telegramDrive.js';
import {
  deleteFromLocalSim,
  getLocalSimDownloadStream,
  uploadToLocalSim,
} from './providers/localSim.js';

const execFileAsync = promisify(execFile);

const IGNORED_NAMES = new Set(['desktop.ini', 'thumbs.db', '.ds_store']);

function shouldIgnoreEntry(name) {
  const lower = name.toLowerCase();
  return (
    lower.startsWith('.') ||
    lower.startsWith('~$') ||
    lower.endsWith('.tmp') ||
    IGNORED_NAMES.has(lower)
  );
}

function guessMimeType(fileName) {
  const ext = path.extname(fileName).toLowerCase();
  const map = {
    '.txt': 'text/plain',
    '.md': 'text/markdown',
    '.json': 'application/json',
    '.pdf': 'application/pdf',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.zip': 'application/zip',
    '.csv': 'text/csv',
    '.html': 'text/html',
    '.css': 'text/css',
    '.js': 'application/javascript',
  };
  return map[ext] || 'application/octet-stream';
}

async function computeSha256(filePath) {
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  return hash.digest('hex');
}

function walkLocalDir(rootDir, currentRel = '', result = { folders: new Map(), files: new Map() }) {
  if (!fs.existsSync(rootDir)) return result;
  const fullDir = currentRel ? path.join(rootDir, currentRel) : rootDir;
  const entries = fs.readdirSync(fullDir, { withFileTypes: true });

  for (const entry of entries) {
    if (shouldIgnoreEntry(entry.name)) continue;
    const relPosix = currentRel ? `${currentRel}/${entry.name}` : entry.name;
    const fullPath = path.join(fullDir, entry.name);

    if (entry.isDirectory()) {
      result.folders.set(relPosix, { fullPath, name: entry.name });
      walkLocalDir(rootDir, relPosix, result);
    } else if (entry.isFile()) {
      const stat = fs.statSync(fullPath);
      result.files.set(relPosix, {
        fullPath,
        name: entry.name,
        size: stat.size,
        mtimeMs: Math.round(stat.mtimeMs),
      });
    }
  }
  return result;
}

async function buildCloudSnapshot(db, userId) {
  const folders = await db.all(
    'SELECT * FROM folders WHERE user_id = ? AND trashed_at IS NULL',
    [userId]
  );
  const files = await db.all(
    `SELECT f.*, a.provider AS account_provider, a.email AS account_email, a.tokens_enc, a.drive_folder_id
     FROM files f
     JOIN accounts a ON a.id = f.account_id
     WHERE f.user_id = ? AND f.trashed_at IS NULL`,
    [userId]
  );

  const folderById = new Map(folders.map((f) => [f.id, f]));
  const folderPathCache = new Map();

  function resolveFolderPath(folderId) {
    if (!folderId) return '';
    if (folderPathCache.has(folderId)) return folderPathCache.get(folderId);
    const parts = [];
    let cursor = folderId;
    const seen = new Set();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const row = folderById.get(cursor);
      if (!row) return null;
      parts.unshift(row.name);
      cursor = row.parent_id;
    }
    const rel = parts.join('/');
    folderPathCache.set(folderId, rel);
    return rel;
  }

  const cloudFolders = new Map();
  for (const folder of folders) {
    const rel = resolveFolderPath(folder.id);
    if (rel) cloudFolders.set(rel, folder);
  }

  const cloudFiles = new Map();
  for (const file of files) {
    const parentRel = file.folder_id ? resolveFolderPath(file.folder_id) : '';
    if (parentRel === null) continue;
    const rel = parentRel ? `${parentRel}/${file.name}` : file.name;
    cloudFiles.set(rel, file);
  }

  return { cloudFolders, cloudFiles };
}

async function ensureCloudFolderPath(db, userId, relPath, cloudFolders) {
  if (!relPath) return null;
  if (cloudFolders.has(relPath)) return cloudFolders.get(relPath).id;

  const parts = relPath.split('/');
  let parentId = null;
  let runningRel = '';

  for (const part of parts) {
    runningRel = runningRel ? `${runningRel}/${part}` : part;
    if (cloudFolders.has(runningRel)) {
      parentId = cloudFolders.get(runningRel).id;
      continue;
    }
    const existing = parentId
      ? await db.get(
          'SELECT * FROM folders WHERE user_id = ? AND parent_id = ? AND lower(name) = lower(?) AND trashed_at IS NULL',
          [userId, parentId, part]
        )
      : await db.get(
          'SELECT * FROM folders WHERE user_id = ? AND parent_id IS NULL AND lower(name) = lower(?) AND trashed_at IS NULL',
          [userId, part]
        );

    if (existing) {
      cloudFolders.set(runningRel, existing);
      parentId = existing.id;
    } else {
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      await db.run(
        'INSERT INTO folders (id, user_id, parent_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [id, userId, parentId, part, now, now]
      );
      const created = await db.get('SELECT * FROM folders WHERE id = ?', [id]);
      cloudFolders.set(runningRel, created);
      parentId = id;
    }
  }
  return parentId;
}

export async function getSubstMounts() {
  if (process.platform !== 'win32') return {};
  try {
    const { stdout } = await execFileAsync('subst', []);
    const mounts = {};
    for (const line of stdout.split(/\r?\n/)) {
      const match = line.trim().match(/^([A-Z]:)\\:\s*=>\s*(.+)$/i);
      if (match) {
        mounts[match[1].toUpperCase()] = match[2].trim();
      }
    }
    return mounts;
  } catch {
    return {};
  }
}

async function applyDriveBranding(cleanDrive) {
  if (process.platform !== 'win32') return;
  const letter = cleanDrive.replace(':', '').toUpperCase();
  const regKey = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\DriveIcons\\${letter}`;
  const icoPath = path.join(ROOT_DIR, 'build', 'icon.ico');

  try {
    await execFileAsync('reg', ['add', `${regKey}\\DefaultLabel`, '/ve', '/d', 'UniDrive', '/f']);
    if (fs.existsSync(icoPath)) {
      await execFileAsync('reg', [
        'add',
        `${regKey}\\DefaultIcon`,
        '/ve',
        '/d',
        `${icoPath},0`,
        '/f',
      ]);
    }
    // Notify Windows Explorer to refresh This PC drive icon & label immediately
    await execFileAsync('powershell', [
      '-NoProfile',
      '-Command',
      'Add-Type -Namespace Win32 -Name Shell -MemberDefinition "[System.Runtime.InteropServices.DllImport(\\"shell32.dll\\")] public static extern void SHChangeNotify(int wEventId, int uFlags, IntPtr dwItem1, IntPtr dwItem2);"; [Win32.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)',
    ]).catch(() => {});
  } catch {
    // Non-fatal if registry branding cannot be applied
  }
}

async function clearDriveBranding(cleanDrive) {
  if (process.platform !== 'win32') return;
  const letter = cleanDrive.replace(':', '').toUpperCase();
  const regKey = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\DriveIcons\\${letter}`;
  await execFileAsync('reg', ['delete', regKey, '/f']).catch(() => {});
}

export async function mountWindowsDrive(driveLetter, folderPath) {
  if (process.platform !== 'win32') {
    throw new Error('Windows drive mounting is only supported on Windows.');
  }
  const cleanDrive = driveLetter.trim().toUpperCase();
  if (!/^[D-Z]:$/.test(cleanDrive)) {
    throw new Error('Choose a drive letter between D: and Z:');
  }
  fs.mkdirSync(folderPath, { recursive: true });

  const mounts = await getSubstMounts();
  if (mounts[cleanDrive]) {
    if (path.resolve(mounts[cleanDrive]) === path.resolve(folderPath)) {
      await applyDriveBranding(cleanDrive);
      return { driveLetter: cleanDrive, folderPath };
    }
    await execFileAsync('subst', [cleanDrive, '/D']);
  } else if (fs.existsSync(`${cleanDrive}\\`)) {
    throw new Error(`Drive ${cleanDrive} is already in use by Windows. Pick another letter.`);
  }

  await execFileAsync('subst', [cleanDrive, folderPath]);
  await applyDriveBranding(cleanDrive);
  return { driveLetter: cleanDrive, folderPath };
}

export async function unmountWindowsDrive(driveLetter) {
  if (process.platform !== 'win32') return;
  const cleanDrive = driveLetter.trim().toUpperCase();
  const mounts = await getSubstMounts();
  if (mounts[cleanDrive]) {
    await execFileAsync('subst', [cleanDrive, '/D']);
  }
  await clearDriveBranding(cleanDrive);
}

export class DesktopSyncEngine {
  constructor(db) {
    this.db = db;
    this.syncing = false;
    this.lastSyncAt = null;
    this.lastError = null;
    this.logs = [];
    this.timer = null;
  }

  addLog(action, relPath, detail = '') {
    this.logs.unshift({
      id: `${Date.now()}-${Math.random()}`,
      at: new Date().toISOString(),
      action,
      relPath,
      detail,
    });
    if (this.logs.length > 50) this.logs.length = 50;
  }

  async start() {
    this.stop();
    const settings = await getSyncSettings(this.db);
    if (settings.autoMount && process.platform === 'win32') {
      mountWindowsDrive(settings.driveLetter, settings.folderPath).catch(() => {});
    }
    if (!settings.enabled) return;

    this.timer = setInterval(() => {
      this.syncOnce(settings.userId).catch(() => {});
    }, settings.intervalSec * 1000);
    setTimeout(() => {
      this.syncOnce(settings.userId).catch(() => {});
    }, 500);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async getStatus() {
    const settings = await getSyncSettings(this.db);
    const mounts = await getSubstMounts();
    const mountedTarget = mounts[settings.driveLetter] || null;
    const isMounted = Boolean(
      mountedTarget && path.resolve(mountedTarget) === path.resolve(settings.folderPath)
    );

    return {
      ...settings,
      syncing: this.syncing,
      lastSyncAt: this.lastSyncAt,
      lastError: this.lastError,
      isMounted,
      mountedTarget,
      allSubstMounts: mounts,
      logs: this.logs,
    };
  }

  async syncOnce(explicitUserId = null) {
    if (this.syncing) return { skipped: true };
    this.syncing = true;
    this.lastError = null;

    try {
      const syncSettings = await getSyncSettings(this.db);
      let userId = explicitUserId || syncSettings.userId;
      if (!userId) {
        const firstUser = await this.db.get("SELECT id FROM users ORDER BY created_at ASC LIMIT 1");
        userId = firstUser?.id || null;
      }
      if (!userId) {
        return { skipped: true };
      }

      const oauthSettings = await getOAuthSettings(this.db);
      fs.mkdirSync(syncSettings.folderPath, { recursive: true });

      const countRow = await this.db.get(
        "SELECT COUNT(*) AS c FROM accounts WHERE user_id = ? AND status = 'active'",
        [userId]
      );
      const activeAccounts = Number(countRow?.c || 0);

      const { cloudFolders, cloudFiles } = await buildCloudSnapshot(this.db, userId);
      const local = walkLocalDir(syncSettings.folderPath);
      const prevRows = await this.db.all('SELECT * FROM sync_state WHERE user_id = ?', [userId]);
      const prevState = new Map(prevRows.map((r) => [r.rel_path, r]));

      const upsertSql = `
        INSERT INTO sync_state (rel_path, user_id, entity_type, entity_id, size, mtime_ms, sha256, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(rel_path) DO UPDATE SET
          user_id = excluded.user_id,
          entity_type = excluded.entity_type,
          entity_id = excluded.entity_id,
          size = excluded.size,
          mtime_ms = excluded.mtime_ms,
          sha256 = excluded.sha256,
          updated_at = excluded.updated_at
      `;

      // 1. Sync folders
      const allFolderPaths = Array.from(
        new Set([...cloudFolders.keys(), ...local.folders.keys()])
      ).sort((a, b) => a.split('/').length - b.split('/').length);

      for (const relPath of allFolderPaths) {
        const cf = cloudFolders.get(relPath);
        const lf = local.folders.get(relPath);
        const prev = prevState.get(relPath);
        const fullLocalPath = path.join(syncSettings.folderPath, ...relPath.split('/'));

        if (cf && !lf) {
          if (prev) {
            await this.db.run('UPDATE folders SET trashed_at = ? WHERE id = ? AND user_id = ?', [
              new Date().toISOString(),
              cf.id,
              userId,
            ]);
            await this.db.run('DELETE FROM sync_state WHERE rel_path = ?', [relPath]);
            cloudFolders.delete(relPath);
            this.addLog('trash', relPath, 'Folder removed locally → moved to Trash');
          } else {
            fs.mkdirSync(fullLocalPath, { recursive: true });
            await this.db.run(upsertSql, [
              relPath,
              userId,
              'folder',
              cf.id,
              0,
              0,
              null,
              new Date().toISOString(),
            ]);
            local.folders.set(relPath, { fullPath: fullLocalPath, name: cf.name });
            this.addLog('mkdir', relPath, 'Synced folder from cloud');
          }
        } else if (lf && !cf) {
          if (prev) {
            fs.rmSync(fullLocalPath, { recursive: true, force: true });
            await this.db.run('DELETE FROM sync_state WHERE rel_path = ?', [relPath]);
            local.folders.delete(relPath);
            this.addLog('remove-local', relPath, 'Folder removed in cloud');
          } else {
            const folderId = await ensureCloudFolderPath(this.db, userId, relPath, cloudFolders);
            await this.db.run(upsertSql, [
              relPath,
              userId,
              'folder',
              folderId,
              0,
              0,
              null,
              new Date().toISOString(),
            ]);
            this.addLog('create-cloud', relPath, 'Created folder in cloud pool');
          }
        } else if (cf && lf) {
          await this.db.run(upsertSql, [
            relPath,
            userId,
            'folder',
            cf.id,
            0,
            0,
            null,
            new Date().toISOString(),
          ]);
        }
      }

      // 2. Sync files
      const allFilePaths = Array.from(new Set([...cloudFiles.keys(), ...local.files.keys()]));

      for (const relPath of allFilePaths) {
        const cf = cloudFiles.get(relPath);
        const lf = local.files.get(relPath);
        const prev = prevState.get(relPath);
        const fullLocalPath = path.join(syncSettings.folderPath, ...relPath.split('/'));

        if (cf && !lf) {
          if (prev) {
            await this.db.run('UPDATE files SET trashed_at = ? WHERE id = ? AND user_id = ?', [
              new Date().toISOString(),
              cf.id,
              userId,
            ]);
            await this.db.run('DELETE FROM sync_state WHERE rel_path = ?', [relPath]);
            this.addLog('trash', relPath, 'Deleted locally → moved to Trash');
          } else {
            await this.downloadCloudFileToLocal(cf, fullLocalPath);
            const stat = fs.statSync(fullLocalPath);
            await this.db.run(upsertSql, [
              relPath,
              userId,
              'file',
              cf.id,
              stat.size,
              Math.round(stat.mtimeMs),
              cf.checksum_sha256 || null,
              new Date().toISOString(),
            ]);
            this.addLog('download', relPath, `Downloaded from ${cf.account_email}`);
          }
        } else if (lf && !cf) {
          if (prev) {
            if (fs.existsSync(fullLocalPath)) fs.unlinkSync(fullLocalPath);
            await this.db.run('DELETE FROM sync_state WHERE rel_path = ?', [relPath]);
            this.addLog('remove-local', relPath, 'Removed locally (deleted/trashed in cloud)');
          } else if (activeAccounts > 0) {
            if (lf.size > oauthSettings.maxFileSizeBytes) {
              this.addLog(
                'skip',
                relPath,
                `Skipped (exceeds ${oauthSettings.maxFileSizeGb} GB max file limit)`
              );
              continue;
            }
            const uploaded = await this.uploadLocalFileToCloud(
              userId,
              relPath,
              lf,
              cloudFolders
            );
            await this.db.run(upsertSql, [
              relPath,
              userId,
              'file',
              uploaded.id,
              lf.size,
              lf.mtimeMs,
              uploaded.checksum_sha256,
              new Date().toISOString(),
            ]);
            this.addLog('upload', relPath, `Uploaded → ${uploaded.account_email}`);
          }
        } else if (cf && lf) {
          const changedLocally =
            prev &&
            (Number(prev.size) !== lf.size || Math.abs(Number(prev.mtime_ms || 0) - lf.mtimeMs) > 1500);

          if (changedLocally && activeAccounts > 0) {
            const newHash = await computeSha256(lf.fullPath);
            if (newHash !== cf.checksum_sha256) {
              await this.replaceCloudFileFromLocal(userId, cf, lf, newHash);
              await this.db.run(upsertSql, [
                relPath,
                userId,
                'file',
                cf.id,
                lf.size,
                lf.mtimeMs,
                newHash,
                new Date().toISOString(),
              ]);
              this.addLog('update', relPath, `Updated cloud copy on ${cf.account_email}`);
              continue;
            }
          }
          await this.db.run(upsertSql, [
            relPath,
            userId,
            'file',
            cf.id,
            lf.size,
            lf.mtimeMs,
            cf.checksum_sha256 || null,
            new Date().toISOString(),
          ]);
        }
      }

      this.lastSyncAt = new Date().toISOString();
      return { ok: true, lastSyncAt: this.lastSyncAt };
    } catch (err) {
      this.lastError = err.message;
      this.addLog('error', '', err.message);
      throw err;
    } finally {
      this.syncing = false;
    }
  }

  async downloadCloudFileToLocal(cf, destPath) {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmpDest = `${destPath}.unidrive.tmp`;
    const account = {
      id: cf.account_id,
      provider: cf.account_provider,
      email: cf.account_email,
      tokens_enc: cf.tokens_enc,
      drive_folder_id: cf.drive_folder_id,
    };

    const stream =
      account.provider === 'google'
        ? await getGoogleDownloadStream(this.db, account, cf.remote_file_id)
        : account.provider === 'telegram'
          ? await getTelegramDownloadStream(this.db, account, cf.remote_file_id)
          : getLocalSimDownloadStream(account, cf.remote_file_id);

    await pipeline(stream, fs.createWriteStream(tmpDest));
    fs.renameSync(tmpDest, destPath);
  }

  async uploadLocalFileToCloud(userId, relPath, lf, cloudFolders) {
    const parts = relPath.split('/');
    const fileName = parts.pop();
    const parentRel = parts.join('/');
    const folderId = parentRel
      ? await ensureCloudFolderPath(this.db, userId, parentRel, cloudFolders)
      : null;

    const sha256 = await computeSha256(lf.fullPath);
    const mimeType = guessMimeType(fileName);
    const targetAccount = await selectTargetAccount(this.db, userId, lf.size);

    const uploadRes =
      targetAccount.provider === 'google'
        ? await uploadToGoogleDrive(this.db, targetAccount, {
            tempFilePath: lf.fullPath,
            fileName,
            mimeType,
          })
        : targetAccount.provider === 'telegram'
          ? await uploadToTelegram(this.db, targetAccount, {
              tempFilePath: lf.fullPath,
              fileName,
              folderPath: parentRel,
            })
          : await uploadToLocalSim(this.db, targetAccount, {
              tempFilePath: lf.fullPath,
            });

    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    await this.db.run(
      `INSERT INTO files (id, user_id, folder_id, name, mime_type, size, account_id, remote_file_id, checksum_sha256, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        userId,
        folderId,
        fileName,
        mimeType,
        uploadRes.size,
        targetAccount.id,
        uploadRes.remoteFileId,
        sha256,
        now,
        now,
      ]
    );

    await adjustAccountQuotaOptimistic(this.db, targetAccount.id, uploadRes.size);
    return { id, checksum_sha256: sha256, account_email: targetAccount.email };
  }

  async replaceCloudFileFromLocal(userId, cf, lf, newHash) {
    const account = {
      id: cf.account_id,
      provider: cf.account_provider,
      email: cf.account_email,
      tokens_enc: cf.tokens_enc,
      drive_folder_id: cf.drive_folder_id,
    };

    const targetAccount = await selectTargetAccount(this.db, userId, lf.size);
    const uploadRes =
      targetAccount.provider === 'google'
        ? await uploadToGoogleDrive(this.db, targetAccount, {
            tempFilePath: lf.fullPath,
            fileName: cf.name,
            mimeType: cf.mime_type,
          })
        : targetAccount.provider === 'telegram'
          ? await uploadToTelegram(this.db, targetAccount, {
              tempFilePath: lf.fullPath,
              fileName: cf.name,
              folderPath: '',
            })
          : await uploadToLocalSim(this.db, targetAccount, {
              tempFilePath: lf.fullPath,
            });

    if (account.provider === 'google') {
      await deleteFromGoogleDrive(this.db, account, cf.remote_file_id);
    } else if (account.provider === 'telegram') {
      await deleteFromTelegram(this.db, account, cf.remote_file_id);
    } else {
      deleteFromLocalSim(account, cf.remote_file_id);
    }
    await adjustAccountQuotaOptimistic(this.db, account.id, -Number(cf.size));
    await adjustAccountQuotaOptimistic(this.db, targetAccount.id, uploadRes.size);

    const now = new Date().toISOString();
    await this.db.run(
      `UPDATE files
       SET account_id = ?, remote_file_id = ?, size = ?, checksum_sha256 = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
      [targetAccount.id, uploadRes.remoteFileId, uploadRes.size, newHash, now, cf.id, userId]
    );
  }
}
