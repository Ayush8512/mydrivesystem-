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
    if (!channelId && folder.telegram_channel_id) {
      channelId = folder.telegram_channel_id;
    }
    cursor = folder.parent_id;
  }
  return { channelId, folderPath: names.join('/') };
}

function removeFileQuietly(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore cleanup errors
  }
}

function createUploadPausedError() {
  const err = new Error('Upload paused');
  err.code = 'UPLOAD_PAUSED';
  return err;
}

export class UploadQueueManager {
  constructor(db, { concurrency = 2, telegramGapMs = 350, onBatchIdle = null } = {}) {
    this.db = db;
    this.concurrency = concurrency;
    this.telegramGapMs = telegramGapMs;
    this.onBatchIdle = onBatchIdle;
    this.activeCount = 0;
    this.stopped = false;
    this.cancelledIds = new Set();
    this.pausedIds = new Set();
    this.pausedUsers = new Set();
    this.pauseAborts = new Map();
    this.liveState = new Map();
    this.accountQueues = new Map();
    this.folderLocks = new Map();
    this.batchIdleTimers = new Map();
  }

  scheduleBatchIdle(userId) {
    if (!this.onBatchIdle || this.stopped) return;
    const prev = this.batchIdleTimers.get(userId);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(async () => {
      this.batchIdleTimers.delete(userId);
      if (this.stopped) return;
      try {
        const rem = await this.db.get(
          "SELECT COUNT(*) AS c FROM upload_jobs WHERE user_id = ? AND status IN ('queued', 'uploading')",
          [userId]
        );
        if (Number(rem?.c || 0) === 0) {
          await this.onBatchIdle(userId);
        }
      } catch {
        // non-fatal background snapshot push
      }
    }, 2500);
    if (typeof timer.unref === 'function') timer.unref();
    this.batchIdleTimers.set(userId, timer);
  }

  isJobPausedOrStopped(jobId, userId) {
    return (
      this.stopped ||
      this.cancelledIds.has(jobId) ||
      this.pausedIds.has(jobId) ||
      this.pausedUsers.has(userId)
    );
  }

  withKeyLock(map, key, fn) {
    const prev = map.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const tail = next.catch(() => {});
    map.set(key, tail);
    return next;
  }

  setLive(jobId, patch) {
    const prev = this.liveState.get(jobId) || {};
    this.liveState.set(jobId, { ...prev, ...patch });
  }

  clearLive(jobId) {
    this.liveState.delete(jobId);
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
    for (const t of this.batchIdleTimers.values()) {
      clearTimeout(t);
    }
    this.batchIdleTimers.clear();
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
    const initialStatus = this.pausedUsers.has(userId) ? 'paused' : 'queued';
    const now = new Date().toISOString();
    await this.db.run(
      `INSERT INTO upload_jobs (id, user_id, folder_id, relative_path, file_name, mime_type, size, sha256, local_temp_path, target_provider, status, progress, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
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
        initialStatus,
        now,
        now,
      ]
    );
    const job = await this.db.get('SELECT * FROM upload_jobs WHERE id = ?', [id]);
    if (initialStatus === 'queued') {
      this.pump();
    }
    return job;
  }

  enrichJob(job) {
    const live = this.liveState.get(job.id);
    const size = Number(job.size || 0);
    if (job.status === 'done') {
      return {
        ...job,
        uploadedBytes: size,
        speedBps: 0,
        etaSec: 0,
        phase: 'Completed',
        rateLimitSec: 0,
      };
    }
    if (job.status === 'uploading' && live) {
      const rateLimitSec =
        live.rateLimitUntil && live.rateLimitUntil > Date.now()
          ? Math.ceil((live.rateLimitUntil - Date.now()) / 1000)
          : 0;
      return {
        ...job,
        account_email: job.account_email || live.accountEmail || null,
        uploadedBytes: Math.min(size, Number(live.uploadedBytes || 0)),
        speedBps: rateLimitSec > 0 ? 0 : Number(live.speedBps || 0),
        etaSec: rateLimitSec > 0 ? rateLimitSec : Number(live.etaSec || 0),
        phase: rateLimitSec > 0 ? `Telegram limit cooldown (${rateLimitSec}s)` : live.phase || 'Uploading',
        rateLimitSec,
      };
    }
    return {
      ...job,
      uploadedBytes: 0,
      speedBps: 0,
      etaSec: 0,
      phase:
        job.status === 'queued'
          ? 'Queued'
          : job.status === 'paused'
            ? 'Paused'
            : job.status === 'failed'
              ? 'Failed'
              : job.status === 'cancelled'
                ? 'Cancelled'
                : job.status,
      rateLimitSec: 0,
    };
  }

  async listJobs(userId) {
    const snap = await this.getSnapshot(userId);
    return snap.jobs;
  }

  async getSnapshot(userId) {
    const allRows = await this.db.all(
      `SELECT id, user_id, folder_id, relative_path, file_name, mime_type, size, status, progress, error, account_email, file_id, created_at, updated_at
       FROM upload_jobs
       WHERE user_id = ?
       ORDER BY created_at ASC`,
      [userId]
    );

    const uploading = [];
    const paused = [];
    const failed = [];
    const queued = [];
    const finished = [];

    let doneCount = 0;
    let pausedCount = 0;
    let failedCount = 0;
    let cancelledCount = 0;
    let totalBytes = 0;
    let uploadedBytes = 0;
    let totalSpeedBps = 0;
    let maxRateLimitSec = 0;
    let rateLimitAccount = null;

    for (const raw of allRows) {
      const job = this.enrichJob(raw);
      const size = Number(job.size || 0);
      totalBytes += size;

      if (job.status === 'uploading') {
        uploading.push(job);
        uploadedBytes += job.uploadedBytes;
        totalSpeedBps += job.speedBps;
        if (job.rateLimitSec > maxRateLimitSec) {
          maxRateLimitSec = job.rateLimitSec;
          rateLimitAccount = job.account_email || null;
        }
      } else if (job.status === 'paused') {
        paused.push(job);
        pausedCount++;
      } else if (job.status === 'queued') {
        queued.push(job);
      } else if (job.status === 'failed') {
        failed.push(job);
        failedCount++;
      } else if (job.status === 'done') {
        finished.push(job);
        doneCount++;
        uploadedBytes += size;
      } else {
        finished.push(job);
        cancelledCount++;
      }
    }

    finished.reverse();
    failed.reverse();

    const remainingCount = uploading.length + queued.length + pausedCount;
    const activeTotalBytes = totalBytes - cancelledCount * 0;
    const remainingBytes = Math.max(
      0,
      uploading.reduce((s, j) => s + Math.max(0, Number(j.size || 0) - j.uploadedBytes), 0) +
        queued.reduce((s, j) => s + Number(j.size || 0), 0) +
        paused.reduce((s, j) => s + Number(j.size || 0), 0)
    );
    const completedPlusActiveBytes = activeTotalBytes - remainingBytes;
    const overallPct =
      totalBytes > 0 ? Math.min(100, Math.round((completedPlusActiveBytes / totalBytes) * 100)) : 0;
    const etaSec =
      totalSpeedBps > 0 && remainingBytes > 0 ? Math.ceil(remainingBytes / totalSpeedBps) : 0;

    const orderedJobs = [...uploading, ...paused, ...failed, ...queued, ...finished].slice(0, 80);

    return {
      summary: {
        totalCount: allRows.length,
        doneCount,
        uploadingCount: uploading.length,
        pausedCount,
        queuedCount: queued.length,
        failedCount,
        cancelledCount,
        remainingCount,
        isPaused: this.pausedUsers.has(userId) || (pausedCount > 0 && uploading.length === 0 && queued.length === 0),
        totalBytes,
        uploadedBytes,
        remainingBytes,
        overallPct,
        speedBps: Math.round(totalSpeedBps),
        etaSec,
        rateLimitWaitSec: maxRateLimitSec,
        rateLimitAccount,
      },
      jobs: orderedJobs,
    };
  }

  async pauseJob(userId, jobId) {
    const job = await this.db.get(
      'SELECT * FROM upload_jobs WHERE id = ? AND user_id = ?',
      [jobId, userId]
    );
    if (!job) return null;
    if (!['queued', 'uploading', 'paused'].includes(job.status)) {
      return job;
    }
    this.pausedIds.add(jobId);
    this.clearLive(jobId);
    this.pauseAborts.get(jobId)?.();
    await this.db.run(
      "UPDATE upload_jobs SET status = 'paused', error = NULL, updated_at = ? WHERE id = ?",
      [new Date().toISOString(), jobId]
    );
    return this.db.get('SELECT * FROM upload_jobs WHERE id = ?', [jobId]);
  }

  async resumeJob(userId, jobId) {
    const job = await this.db.get(
      'SELECT * FROM upload_jobs WHERE id = ? AND user_id = ?',
      [jobId, userId]
    );
    if (!job) return null;
    if (!job.local_temp_path || !fs.existsSync(job.local_temp_path)) {
      throw new Error('Staged local file is no longer available to resume.');
    }
    this.pausedUsers.delete(userId);
    this.pausedIds.delete(jobId);
    this.cancelledIds.delete(jobId);
    this.clearLive(jobId);
    await this.db.run(
      "UPDATE upload_jobs SET status = 'queued', progress = 0, error = NULL, updated_at = ? WHERE id = ?",
      [new Date().toISOString(), jobId]
    );
    this.pump();
    return this.db.get('SELECT * FROM upload_jobs WHERE id = ?', [jobId]);
  }

  async pauseAll(userId) {
    this.pausedUsers.add(userId);
    const rows = await this.db.all(
      "SELECT id, status FROM upload_jobs WHERE user_id = ? AND status IN ('queued', 'uploading')",
      [userId]
    );
    const now = new Date().toISOString();
    for (const r of rows) {
      this.pausedIds.add(r.id);
      this.clearLive(r.id);
      this.pauseAborts.get(r.id)?.();
      await this.db.run(
        "UPDATE upload_jobs SET status = 'paused', error = NULL, updated_at = ? WHERE id = ?",
        [now, r.id]
      );
    }
    return rows.length;
  }

  async resumeAll(userId) {
    this.pausedUsers.delete(userId);
    const rows = await this.db.all(
      "SELECT id, local_temp_path FROM upload_jobs WHERE user_id = ? AND status = 'paused'",
      [userId]
    );
    let resumed = 0;
    const now = new Date().toISOString();
    for (const r of rows) {
      if (!r.local_temp_path || !fs.existsSync(r.local_temp_path)) continue;
      this.pausedIds.delete(r.id);
      this.cancelledIds.delete(r.id);
      this.clearLive(r.id);
      await this.db.run(
        "UPDATE upload_jobs SET status = 'queued', error = NULL, updated_at = ? WHERE id = ?",
        [now, r.id]
      );
      resumed++;
    }
    if (resumed > 0) this.pump();
    return resumed;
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
    this.clearLive(jobId);
    await this.db.run(
      "UPDATE upload_jobs SET status = 'queued', progress = 0, error = NULL, updated_at = ? WHERE id = ?",
      [new Date().toISOString(), jobId]
    );
    this.pump();
    return this.db.get('SELECT * FROM upload_jobs WHERE id = ?', [jobId]);
  }

  async retryAllFailed(userId) {
    const rows = await this.db.all(
      "SELECT id, local_temp_path FROM upload_jobs WHERE user_id = ? AND status = 'failed'",
      [userId]
    );
    let retried = 0;
    const now = new Date().toISOString();
    for (const r of rows) {
      if (!r.local_temp_path || !fs.existsSync(r.local_temp_path)) continue;
      this.cancelledIds.delete(r.id);
      this.clearLive(r.id);
      await this.db.run(
        "UPDATE upload_jobs SET status = 'queued', progress = 0, error = NULL, updated_at = ? WHERE id = ?",
        [now, r.id]
      );
      retried++;
    }
    if (retried > 0) this.pump();
    return retried;
  }

  async cancelAllPending(userId) {
    this.pausedUsers.delete(userId);
    const rows = await this.db.all(
      "SELECT id, status, local_temp_path FROM upload_jobs WHERE user_id = ? AND status IN ('queued', 'uploading', 'paused')",
      [userId]
    );
    const now = new Date().toISOString();
    for (const r of rows) {
      this.pausedIds.delete(r.id);
      this.cancelledIds.add(r.id);
      this.clearLive(r.id);
      this.pauseAborts.get(r.id)?.();
      await this.db.run(
        "UPDATE upload_jobs SET status = 'cancelled', updated_at = ? WHERE id = ?",
        [now, r.id]
      );
      if (r.status !== 'uploading') removeFileQuietly(r.local_temp_path);
    }
    return rows.length;
  }

  async cancelJob(userId, jobId) {
    const job = await this.db.get(
      'SELECT * FROM upload_jobs WHERE id = ? AND user_id = ?',
      [jobId, userId]
    );
    if (!job) return null;
    this.pausedIds.delete(jobId);
    this.cancelledIds.add(jobId);
    this.clearLive(jobId);
    this.pauseAborts.get(jobId)?.();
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
      "SELECT id, local_temp_path FROM upload_jobs WHERE user_id = ? AND status IN ('done', 'failed', 'cancelled')",
      [userId]
    );
    for (const r of rows) {
      this.clearLive(r.id);
      removeFileQuietly(r.local_temp_path);
    }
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

    if (this.pausedUsers.has(job.user_id) || this.pausedIds.has(job.id)) {
      await this.db.run(
        "UPDATE upload_jobs SET status = 'paused', updated_at = ? WHERE id = ? AND status = 'queued'",
        [new Date().toISOString(), job.id]
      );
      return this.runNext();
    }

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

    const pauseRacePromise = new Promise((_, reject) => {
      this.pauseAborts.set(job.id, () => reject(createUploadPausedError()));
    });

    try {
      if (this.cancelledIds.has(job.id)) {
        removeFileQuietly(job.local_temp_path);
        return;
      }
      if (this.pausedIds.has(job.id) || this.pausedUsers.has(job.user_id)) {
        throw createUploadPausedError();
      }
      if (!job.local_temp_path || !fs.existsSync(job.local_temp_path)) {
        throw new Error('Staged upload file missing from disk.');
      }

      this.setLive(job.id, {
        uploadedBytes: 0,
        totalBytes: Number(job.size || 0),
        speedBps: 0,
        etaSec: 0,
        phase: 'Preparing upload',
        rateLimitUntil: 0,
      });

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
          folderId = await this.withKeyLock(this.folderLocks, job.user_id, () =>
            ensureNestedFolder(this.db, job.user_id, folderId, parts)
          );
        }
      }

      const targetAccount = await selectTargetAccount(this.db, job.user_id, job.size, {
        preferredProvider: job.target_provider || settings.preferredStorage || 'auto',
      });

      this.setLive(job.id, { accountEmail: targetAccount.email });

      let lastReportedPct = -1;
      let lastSampleAt = Date.now();
      let lastSampleBytes = 0;
      let ewmaSpeed = 0;

      const handleProgress = (payload) => {
        const total = Number(payload?.totalBytes || job.size || 0);
        const rawPct = typeof payload === 'number' ? payload : Number(payload?.percent || 0);
        const uploaded =
          typeof payload === 'object' && payload !== null && payload.uploadedBytes !== undefined
            ? Number(payload.uploadedBytes)
            : Math.round((total * rawPct) / 100);
        const clampedPct = Math.min(99, Math.max(0, Math.round(rawPct)));

        const nowMs = Date.now();
        const dt = (nowMs - lastSampleAt) / 1000;
        if (dt >= 0.35 && uploaded >= lastSampleBytes) {
          const instSpeed = (uploaded - lastSampleBytes) / dt;
          ewmaSpeed = ewmaSpeed > 0 ? ewmaSpeed * 0.65 + instSpeed * 0.35 : instSpeed;
          lastSampleAt = nowMs;
          lastSampleBytes = uploaded;
        }
        const remaining = Math.max(0, total - uploaded);
        const etaSec = ewmaSpeed > 0 && remaining > 0 ? Math.ceil(remaining / ewmaSpeed) : 0;

        this.setLive(job.id, {
          uploadedBytes: uploaded,
          speedBps: Math.round(ewmaSpeed),
          etaSec,
          phase:
            targetAccount.provider === 'telegram'
              ? 'Uploading to Telegram'
              : targetAccount.provider === 'google'
                ? 'Uploading to Google Drive'
                : 'Storing on node',
          rateLimitUntil: 0,
        });

        if (clampedPct - lastReportedPct >= 5) {
          lastReportedPct = clampedPct;
          this.db
            .run('UPDATE upload_jobs SET progress = ?, updated_at = ? WHERE id = ?', [
              clampedPct,
              new Date().toISOString(),
              job.id,
            ])
            .catch(() => {});
        }
      };

      let uploadResult;
      const runProviderUpload = async () => {
        if (targetAccount.provider === 'google') {
          this.setLive(job.id, { phase: 'Uploading to Google Drive' });
          return uploadToGoogleDrive(this.db, targetAccount, {
            tempFilePath: job.local_temp_path,
            fileName: job.file_name,
            mimeType: job.mime_type,
          });
        }
        if (targetAccount.provider === 'telegram') {
          // Serialize Telegram uploads per account with brief pacing to avoid FLOOD_WAIT
          this.setLive(job.id, { phase: 'Waiting for Telegram slot' });
          return this.withKeyLock(this.accountQueues, targetAccount.id, async () => {
            if (this.cancelledIds.has(job.id)) {
              throw new Error('Upload cancelled');
            }
            if (this.pausedIds.has(job.id) || this.pausedUsers.has(job.user_id)) {
              throw createUploadPausedError();
            }
            this.setLive(job.id, { phase: 'Connecting to Telegram' });
            const { channelId, folderPath } = await resolveFolderTelegramMeta(
              this.db,
              job.user_id,
              folderId
            );
            lastSampleAt = Date.now();
            const res = await uploadToTelegram(this.db, targetAccount, {
              tempFilePath: job.local_temp_path,
              fileName: job.file_name,
              channelId,
              folderPath,
              shouldStop: () =>
                this.pausedIds.has(job.id) ||
                this.pausedUsers.has(job.user_id) ||
                this.cancelledIds.has(job.id),
              onProgress: handleProgress,
              onCooldown: (waitSec) => {
                this.setLive(job.id, {
                  phase: `Telegram limit cooldown (${waitSec}s)`,
                  rateLimitUntil: Date.now() + waitSec * 1000,
                  speedBps: 0,
                  etaSec: waitSec,
                });
              },
            });
            if (this.telegramGapMs > 0 && !this.stopped) {
              await new Promise((r) => setTimeout(r, this.telegramGapMs));
            }
            return res;
          });
        }
        this.setLive(job.id, { phase: 'Saving to local node' });
        return uploadToLocalSim(this.db, targetAccount, {
          tempFilePath: job.local_temp_path,
        });
      };

      const providerPromise = runProviderUpload();
      // Attach catch so aborted race losers never trigger unhandled rejection
      providerPromise.catch(() => {});
      uploadResult = await Promise.race([providerPromise, pauseRacePromise]);

      if (this.cancelledIds.has(job.id)) {
        removeFileQuietly(job.local_temp_path);
        return;
      }
      if (this.pausedIds.has(job.id) || this.pausedUsers.has(job.user_id)) {
        throw createUploadPausedError();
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
      this.clearLive(job.id);
      removeFileQuietly(job.local_temp_path);
      if (targetAccount.provider === 'telegram' || targetAccount.provider === 'google') {
        this.scheduleBatchIdle(job.user_id);
      }
    } catch (err) {
      this.clearLive(job.id);
      if (this.cancelledIds.has(job.id)) {
        removeFileQuietly(job.local_temp_path);
      } else if (
        err?.code === 'UPLOAD_PAUSED' ||
        this.pausedIds.has(job.id) ||
        this.pausedUsers.has(job.user_id)
      ) {
        await this.db.run(
          "UPDATE upload_jobs SET status = 'paused', error = NULL, updated_at = ? WHERE id = ?",
          [new Date().toISOString(), job.id]
        );
      } else {
        await this.db.run(
          "UPDATE upload_jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?",
          [err.message || 'Upload failed', new Date().toISOString(), job.id]
        );
      }
    } finally {
      this.pauseAborts.delete(job.id);
      if (!this.stopped) {
        await this.runNext();
      }
    }
  }
}
