import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { SIM_DIR } from '../config.js';

export const DEFAULT_SIM_QUOTA_BYTES = 15 * 1024 * 1024 * 1024; // 15 GiB

function getAccountDir(accountId) {
  const dir = path.join(SIM_DIR, accountId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export async function uploadToLocalSim(db, account, { tempFilePath }) {
  const dir = getAccountDir(account.id);
  const remoteFileId = crypto.randomUUID();
  const destPath = path.join(dir, remoteFileId);

  await pipeline(fs.createReadStream(tempFilePath), fs.createWriteStream(destPath));
  const stat = fs.statSync(destPath);

  return {
    remoteFileId,
    size: stat.size,
  };
}

export function getLocalSimDownloadStream(account, remoteFileId) {
  const filePath = path.join(SIM_DIR, account.id, path.basename(remoteFileId));
  if (!fs.existsSync(filePath)) {
    throw new Error(`Simulated file missing on node ${account.email}`);
  }
  return fs.createReadStream(filePath);
}

export function deleteFromLocalSim(account, remoteFileId) {
  const filePath = path.join(SIM_DIR, account.id, path.basename(remoteFileId));
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
}

export async function syncLocalSimQuota(db, account) {
  const row = await db.get(
    'SELECT COALESCE(SUM(size), 0) AS used FROM files WHERE account_id = ?',
    [account.id]
  );
  const used = Number(row?.used || 0);
  const total = Number(account.quota_total || DEFAULT_SIM_QUOTA_BYTES);
  const free = Math.max(0, total - used);
  const now = new Date().toISOString();

  await db.run(
    `UPDATE accounts
     SET quota_used = ?, quota_free = ?, status = 'active', last_error = NULL, last_synced_at = ?
     WHERE id = ?`,
    [used, free, now, account.id]
  );

  return { total, used, free };
}

export function removeLocalSimDir(accountId) {
  const dir = path.join(SIM_DIR, accountId);
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
