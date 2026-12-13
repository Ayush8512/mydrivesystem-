import fs from 'node:fs';
import crypto from 'node:crypto';
import { getOAuthSettings } from './db.js';
import { adjustAccountQuotaOptimistic, selectTargetAccount } from './allocator.js';
import { uploadToGoogleDrive } from './providers/googleDrive.js';
import { uploadToTelegram } from './providers/telegramDrive.js';
import { uploadToLocalSim } from './providers/localSim.js';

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

async function resolveFolderTelegramChannelId(db, userId, folderId) {
  let cursor = folderId || null;
  const seen = new Set();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const folder = await db.get(
      'SELECT parent_id, telegram_channel_id FROM folders WHERE id = ? AND user_id = ? AND trashed_at IS NULL',
      [cursor, userId]
    );
    if (!folder) break;
    if (folder.telegram_channel_id) return folder.telegram_channel_id;
    cursor = folder.parent_id;
  }
  return null;
}

function removeFileQuietly(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore cleanup errors
  }
}

export class UploadQueueManager {
  constructor(db, { concurrency = 2 } = {}) {
    this.db = db;
    this.concurrency = concurrency;
    this.activeCount = 0;
    this.stopped = false;
    this.cancelledIds = new Set();
  }

  async start() {
    this.stopped = false;
    // Resume any interrupted uploads from before PC shutdown / app restart
    await this.db.run(
      "UPDATE upload_jobs SET status = 'queued', error = NULL, updated_at = ? WHERE status = 'uploading'",
      [new Date().toISOString()]
    );
    this.pump();
  }

  stop() {
    this.stopped = true;
  }

  async enqueue({
    id = crypto.randomUUID(),
    userId,
    folderId = null,
    relativePath = '',
    fileName,
    mimeType,
    size,
    sha256,
    localTempPath,
    targetProvider = 'auto',
  }) {
    const now = new Date().toISOString();
    await this.db.run(
      `INSERT INTO upload_jobs (id, user_id, folder_id, relative_path, file_name, mime_type, size, sha256, local_temp_path, target_provider, status, progress, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, ?, ?)`,
      [
        id,
        userId,
        folderId,
        relativePath || null,
        fileName,
        mimeType,
        size,
        sha256,
        localTempPath,
        targetProvider,
        now,
        now,
      ]
    );
    const job = await this.db.get('SELECT * FROM upload_jobs WHERE id = ?', [id]);
    this.pump();
    return job;
  }

  async listJobs(userId) {
    return this.db.all(
      `SELECT id, user_id, folder_id, relative_path, file_name, mime_type, size, status, progress, error, account_email, file_id, created_at, updated_at
       FROM upload_jobs
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT 50`,
      [userId]
    );
  }

  async retryJob(userId, jobId) {
    const job = await this.db.get(
      'SELECT * FROM upload_jobs WHERE id = ? AND user_id = ?',
      [jobId, userId]
    );
    if (!job) return null;
    if (!job.local_temp_path || !fs.existsSync(job.local_temp_path)) {
      throw new Error('Staged local file is no longer available to retry.');
    }
    this.cancelledIds.delete(jobId);
    await this.db.run(
      "UPDATE upload_jobs SET status = 'queued', progress = 0, error = NULL, updated_at = ? WHERE id = ?",
      [new Date().toISOString(), jobId]
    );
    this.pump();
    return this.db.get('SELECT * FROM upload_jobs WHERE id = ?', [jobId]);
  }

  async cancelJob(userId, jobId) {
    const job = await this.db.get(
      'SELECT * FROM upload_jobs WHERE id = ? AND user_id = ?',
      [jobId, userId]
    );
    if (!job) return null;
    this.cancelledIds.add(jobId);
    await this.db.run(
      "UPDATE upload_jobs SET status = 'cancelled', updated_at = ? WHERE id = ?",
      [new Date().toISOString(), jobId]
    );
    if (job.status !== 'uploading') {
      removeFileQuietly(job.local_temp_path);
    }
    return true;
  }

  async clearFinished(userId) {
    const rows = await this.db.all(
      "SELECT local_temp_path FROM upload_jobs WHERE user_id = ? AND status IN ('done', 'failed', 'cancelled')",
      [userId]
    );
    for (const r of rows) removeFileQuietly(r.local_temp_path);
    await this.db.run(
      "DELETE FROM upload_jobs WHERE user_id = ? AND status IN ('done', 'failed', 'cancelled')",
      [userId]
    );
  }

  pump() {
    if (this.stopped) return;
    while (this.activeCount < this.concurrency) {
      this.activeCount++;
      this.runNext()
        .catch(() => {})
        .finally(() => {
          this.activeCount--;
        });
      // Break out if runNext didn't synchronously claim work? runNext claims asynchronously;
      // guard with a small queue check inside runNext and only spawn up to concurrency workers.
      break;
    }
  }

  async runNext() {
    if (this.stopped) return;
    const job = await this.db.get(
      "SELECT * FROM upload_jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1"
    );
    if (!job) return;

    // Claim atomically
    const claimed = await this.db.run(
      "UPDATE upload_jobs SET status = 'uploading', updated_at = ? WHERE id = ? AND status = 'queued'",
      [new Date().toISOString(), job.id]
    );
    if (!claimed.changes) {
      return this.runNext();
    }

    // If more jobs are waiting and we have capacity, spin up another worker
    if (this.activeCount < this.concurrency) {
      this.pump();
    }

    try {
      if (this.cancelledIds.has(job.id)) {
        removeFileQuietly(job.local_temp_path);
        return;
      }
      if (!job.local_temp_path || !fs.existsSync(job.local_temp_path)) {
        throw new Error('Staged upload file missing from disk.');
      }

      const settings = await getOAuthSettings(this.db);
      let folderId = job.folder_id || null;
      if (folderId) {
        const folder = await this.db.get(
          'SELECT id FROM folders WHERE id = ? AND user_id = ? AND trashed_at IS NULL',
          [folderId, job.user_id]
        );
        if (!folder) folderId = null;
      }

      if (job.relative_path) {
        const parts = String(job.relative_path).split('/').filter(Boolean);
        if (parts.length > 1) {
          parts.pop();
          folderId = await ensureNestedFolder(this.db, job.user_id, folderId, parts);
        }
      }

      const targetAccount = await selectTargetAccount(this.db, job.user_id, job.size, {
        preferredProvider: job.target_provider || settings.preferredStorage || 'auto',
      });

      let lastReportedPct = -1;
      const updateProgress = (pct) => {
        const clamped = Math.min(99, Math.max(0, Number(pct || 0)));
        if (clamped - lastReportedPct >= 5) {
          lastReportedPct = clamped;
          this.db
            .run('UPDATE upload_jobs SET progress = ?, updated_at = ? WHERE id = ?', [
              clamped,
              new Date().toISOString(),
              job.id,
            ])
            .catch(() => {});
        }
      };

      let uploadResult;
      if (targetAccount.provider === 'google') {
        uploadResult = await uploadToGoogleDrive(this.db, targetAccount, {
          tempFilePath: job.local_temp_path,
          fileName: job.file_name,
          mimeType: job.mime_type,
        });
      } else if (targetAccount.provider === 'telegram') {
        const channelId = await resolveFolderTelegramChannelId(this.db, job.user_id, folderId);
        uploadResult = await uploadToTelegram(this.db, targetAccount, {
          tempFilePath: job.local_temp_path,
          fileName: job.file_name,
          channelId,
          onProgress: updateProgress,
        });
      } else {
        uploadResult = await uploadToLocalSim(this.db, targetAccount, {
          tempFilePath: job.local_temp_path,
        });
      }

      if (this.cancelledIds.has(job.id)) {
        removeFileQuietly(job.local_temp_path);
        return;
      }

      const now = new Date().toISOString();
      const fileId = crypto.randomUUID();
      await this.db.run(
        `INSERT INTO files (id, user_id, folder_id, name, mime_type, size, account_id, remote_file_id, checksum_sha256, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          fileId,
          job.user_id,
          folderId,
          job.file_name,
          job.mime_type,
          uploadResult.size,
          targetAccount.id,
          uploadResult.remoteFileId,
          job.sha256,
          now,
          now,
        ]
      );

      await adjustAccountQuotaOptimistic(this.db, targetAccount.id, uploadResult.size);
      await this.db.run(
        `UPDATE upload_jobs
         SET status = 'done', progress = 100, account_email = ?, file_id = ?, error = NULL, updated_at = ?
         WHERE id = ?`,
        [targetAccount.email, fileId, now, job.id]
      );
      removeFileQuietly(job.local_temp_path);
    } catch (err) {
      if (!this.cancelledIds.has(job.id)) {
        await this.db.run(
          "UPDATE upload_jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?",
          [err.message || 'Upload failed', new Date().toISOString(), job.id]
        );
      }
    } finally {
      if (!this.stopped) {
        await this.runNext();
      }
    }
  }
}
