import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const ROOT_DIR = process.env.UNIDRIVE_ROOT_DIR || process.cwd();
export const DATA_DIR = process.env.UNIDRIVE_DATA_DIR || path.join(ROOT_DIR, 'data');
export const TMP_DIR = path.join(DATA_DIR, 'tmp');
export const QUEUE_DIR = path.join(DATA_DIR, 'queue');
export const THUMBS_DIR = path.join(DATA_DIR, 'thumbs');
export const SIM_DIR = path.join(DATA_DIR, 'sim-nodes');
export const DEFAULT_SYNC_DIR = path.join(DATA_DIR, 'UniDrive_Sync');
export const DB_PATH = path.join(DATA_DIR, 'unidrive.db');
const MASTER_KEY_PATH = path.join(DATA_DIR, '.master.key');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });
fs.mkdirSync(QUEUE_DIR, { recursive: true });
fs.mkdirSync(THUMBS_DIR, { recursive: true });
fs.mkdirSync(SIM_DIR, { recursive: true });
fs.mkdirSync(DEFAULT_SYNC_DIR, { recursive: true });

export const PORT = Number(process.env.PORT || 4000);
export const DEFAULT_REDIRECT_URI =
  process.env.GOOGLE_REDIRECT_URI || `http://localhost:${PORT}/api/accounts/google/callback`;

/**
 * Returns a 32-byte Buffer key used for AES-256-GCM token encryption.
 */
export function getMasterKey() {
  if (process.env.ENCRYPTION_KEY) {
    const raw = process.env.ENCRYPTION_KEY.trim();
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
    return crypto.createHash('sha256').update(raw).digest();
  }

  if (fs.existsSync(MASTER_KEY_PATH)) {
    const hex = fs.readFileSync(MASTER_KEY_PATH, 'utf8').trim();
    if (/^[0-9a-fA-F]{64}$/.test(hex)) {
      return Buffer.from(hex, 'hex');
    }
  }

  const generated = crypto.randomBytes(32);
  fs.writeFileSync(MASTER_KEY_PATH, generated.toString('hex'), { mode: 0o600 });
  return generated;
}
