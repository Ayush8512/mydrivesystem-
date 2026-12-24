import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { DB_PATH, DEFAULT_REDIRECT_URI, DEFAULT_SYNC_DIR } from './config.js';

// Parse Postgres BIGINT (OID 20) as JS Number so byte quotas & sizes remain numeric
pg.types.setTypeParser(20, (val) => (val === null ? null : Number(val)));

let defaultDbPromise = null;

function toPgPlaceholders(sql) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

async function migrateAccountsProviderSqlite(rawDb) {
  const row = rawDb
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'accounts'")
    .get();
  if (!row || row.sql.includes("'telegram'")) return;

  rawDb.exec('PRAGMA foreign_keys = OFF;');
  rawDb.exec(`
    BEGIN;
    CREATE TABLE accounts_new (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL CHECK(provider IN ('google', 'telegram', 'local_sim')),
      email TEXT NOT NULL,
      display_name TEXT NOT NULL,
      avatar_url TEXT,
      tokens_enc TEXT,
      drive_folder_id TEXT,
      quota_total BIGINT NOT NULL DEFAULT 0,
      quota_used BIGINT NOT NULL DEFAULT 0,
      quota_free BIGINT NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'error', 'disconnected')),
      last_error TEXT,
      last_synced_at TEXT,
      created_at TEXT NOT NULL
    );
    INSERT INTO accounts_new SELECT * FROM accounts;
    DROP TABLE accounts;
    ALTER TABLE accounts_new RENAME TO accounts;
    COMMIT;
  `);
  rawDb.exec('PRAGMA foreign_keys = ON;');
}

async function migrateUploadJobsPausedSqlite(rawDb) {
  const row = rawDb
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'upload_jobs'")
    .get();
  if (!row || row.sql.includes("'paused'")) return;

  rawDb.exec('PRAGMA foreign_keys = OFF;');
  rawDb.exec(`
    BEGIN;
    CREATE TABLE upload_jobs_new (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      folder_id TEXT,
      relative_path TEXT,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size BIGINT NOT NULL,
      sha256 TEXT,
      local_temp_path TEXT,
      target_provider TEXT NOT NULL DEFAULT 'auto',
      status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued', 'uploading', 'paused', 'done', 'failed', 'cancelled')),
      progress INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      account_email TEXT,
      file_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO upload_jobs_new SELECT * FROM upload_jobs;
    DROP TABLE upload_jobs;
    ALTER TABLE upload_jobs_new RENAME TO upload_jobs;
    COMMIT;
  `);
  rawDb.exec('PRAGMA foreign_keys = ON;');
}

async function ensureColumnSqlite(rawDb, table, column, definition) {
  const cols = rawDb.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    rawDb.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function wrapSqlite(rawDb) {
  return {
    dialect: 'sqlite',
    raw: rawDb,
    async get(sql, params = []) {
      return rawDb.prepare(sql).get(...params);
    },
    async all(sql, params = []) {
      return rawDb.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      return rawDb.prepare(sql).run(...params);
    },
    async exec(sql) {
      return rawDb.exec(sql);
    },
    async checkpointForBackup() {
      rawDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    },
    async close() {
      rawDb.close();
    },
  };
}

function wrapPostgres(pool) {
  return {
    dialect: 'postgres',
    raw: pool,
    async get(sql, params = []) {
      const res = await pool.query(toPgPlaceholders(sql), params);
      return res.rows[0] || undefined;
    },
    async all(sql, params = []) {
      const res = await pool.query(toPgPlaceholders(sql), params);
      return res.rows;
    },
    async run(sql, params = []) {
      const res = await pool.query(toPgPlaceholders(sql), params);
      return { changes: res.rowCount };
    },
    async exec(sql) {
      await pool.query(sql);
    },
    async checkpointForBackup() {
      // Not applicable for Postgres
    },
    async close() {
      await pool.end();
    },
  };
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL CHECK(provider IN ('google', 'telegram', 'local_sim')),
    email TEXT NOT NULL,
    display_name TEXT NOT NULL,
    avatar_url TEXT,
    tokens_enc TEXT,
    drive_folder_id TEXT,
    quota_total BIGINT NOT NULL DEFAULT 0,
    quota_used BIGINT NOT NULL DEFAULT 0,
    quota_free BIGINT NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'error', 'disconnected')),
    last_error TEXT,
    last_synced_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    telegram_channel_id TEXT,
    starred INTEGER NOT NULL DEFAULT 0,
    trashed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_folders_parent ON folders(parent_id);

  CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    folder_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size BIGINT NOT NULL,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
    remote_file_id TEXT NOT NULL,
    checksum_sha256 TEXT,
    starred INTEGER NOT NULL DEFAULT 0,
    trashed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_files_folder ON files(folder_id);
  CREATE INDEX IF NOT EXISTS idx_files_account ON files(account_id);

  CREATE TABLE IF NOT EXISTS sync_state (
    rel_path TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    entity_type TEXT NOT NULL CHECK(entity_type IN ('file', 'folder')),
    entity_id TEXT NOT NULL,
    size BIGINT,
    mtime_ms BIGINT,
    sha256 TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS upload_jobs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    folder_id TEXT,
    relative_path TEXT,
    file_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size BIGINT NOT NULL,
    sha256 TEXT,
    local_temp_path TEXT,
    target_provider TEXT NOT NULL DEFAULT 'auto',
    status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued', 'uploading', 'paused', 'done', 'failed', 'cancelled')),
    progress INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    account_email TEXT,
    file_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`;

const INDEXES_SQL = `
  CREATE INDEX IF NOT EXISTS idx_accounts_user ON accounts(user_id);
  CREATE INDEX IF NOT EXISTS idx_folders_user ON folders(user_id);
  CREATE INDEX IF NOT EXISTS idx_files_user ON files(user_id);
  CREATE INDEX IF NOT EXISTS idx_upload_jobs_user ON upload_jobs(user_id);
`;

export async function createDb({ customPath = DB_PATH, databaseUrl = process.env.DATABASE_URL } = {}) {
  if (databaseUrl && customPath === DB_PATH) {
    const useSsl =
      databaseUrl.includes('sslmode=require') ||
      (!databaseUrl.includes('localhost') && !databaseUrl.includes('127.0.0.1'));
    const pool = new pg.Pool({
      connectionString: databaseUrl,
      ssl: useSsl ? { rejectUnauthorized: false } : false,
    });
    const db = wrapPostgres(pool);
    await db.exec(SCHEMA_SQL);
    await db.exec(`
      ALTER TABLE upload_jobs DROP CONSTRAINT IF EXISTS upload_jobs_status_check;
      ALTER TABLE upload_jobs ADD CONSTRAINT upload_jobs_status_check
        CHECK(status IN ('queued', 'uploading', 'paused', 'done', 'failed', 'cancelled'));
    `).catch(() => {});
    await db.exec(INDEXES_SQL);
    return db;
  }

  const rawDb = new DatabaseSync(customPath);
  rawDb.exec('PRAGMA journal_mode = WAL;');
  rawDb.exec('PRAGMA foreign_keys = ON;');
  rawDb.exec(SCHEMA_SQL);

  await ensureColumnSqlite(rawDb, 'accounts', 'user_id', 'TEXT REFERENCES users(id) ON DELETE CASCADE');
  await migrateAccountsProviderSqlite(rawDb);
  await migrateUploadJobsPausedSqlite(rawDb);
  await ensureColumnSqlite(rawDb, 'folders', 'user_id', 'TEXT REFERENCES users(id) ON DELETE CASCADE');
  await ensureColumnSqlite(rawDb, 'folders', 'telegram_channel_id', 'TEXT');
  await ensureColumnSqlite(rawDb, 'folders', 'starred', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumnSqlite(rawDb, 'folders', 'trashed_at', 'TEXT');
  await ensureColumnSqlite(rawDb, 'files', 'user_id', 'TEXT REFERENCES users(id) ON DELETE CASCADE');
  await ensureColumnSqlite(rawDb, 'files', 'starred', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumnSqlite(rawDb, 'files', 'trashed_at', 'TEXT');
  await ensureColumnSqlite(rawDb, 'sync_state', 'user_id', 'TEXT REFERENCES users(id) ON DELETE CASCADE');

  rawDb.exec(INDEXES_SQL);

  return wrapSqlite(rawDb);
}

export async function getDb() {
  if (!defaultDbPromise) {
    defaultDbPromise = createDb();
  }
  return defaultDbPromise;
}

export async function getOAuthSettings(db) {
  const rows = await db.all('SELECT key, value FROM settings');
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const rawMaxGb = Number(map.max_file_size_gb || process.env.MAX_FILE_SIZE_GB || 5);
  const maxFileSizeGb = Number.isFinite(rawMaxGb) && rawMaxGb > 0 ? Math.min(15, rawMaxGb) : 5;

  return {
    clientId: map.google_client_id || process.env.GOOGLE_CLIENT_ID || '',
    clientSecret: map.google_client_secret || process.env.GOOGLE_CLIENT_SECRET || '',
    redirectUri: map.google_redirect_uri || DEFAULT_REDIRECT_URI,
    scopeMode: map.google_scope_mode || 'drive.file',
    telegramApiId: map.telegram_api_id || process.env.TELEGRAM_API_ID || '',
    telegramApiHash: map.telegram_api_hash || process.env.TELEGRAM_API_HASH || '',
    preferredStorage: map.preferred_storage || 'auto',
    maxFileSizeGb,
    maxFileSizeBytes: Math.round(maxFileSizeGb * 1024 * 1024 * 1024),
  };
}

export async function saveOAuthSettings(db, updates) {
  const upsertSql = `
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `;

  if (typeof updates.clientId === 'string') {
    await db.run(upsertSql, ['google_client_id', updates.clientId.trim()]);
  }
  if (typeof updates.clientSecret === 'string' && updates.clientSecret.trim() !== '') {
    await db.run(upsertSql, ['google_client_secret', updates.clientSecret.trim()]);
  }
  if (typeof updates.redirectUri === 'string' && updates.redirectUri.trim() !== '') {
    await db.run(upsertSql, ['google_redirect_uri', updates.redirectUri.trim()]);
  }
  if (updates.scopeMode === 'drive.file' || updates.scopeMode === 'drive') {
    await db.run(upsertSql, ['google_scope_mode', updates.scopeMode]);
  }
  if (typeof updates.telegramApiId === 'string') {
    await db.run(upsertSql, ['telegram_api_id', updates.telegramApiId.trim()]);
  }
  if (typeof updates.telegramApiHash === 'string' && updates.telegramApiHash.trim() !== '') {
    await db.run(upsertSql, ['telegram_api_hash', updates.telegramApiHash.trim()]);
  }
  if (
    updates.preferredStorage === 'auto' ||
    updates.preferredStorage === 'telegram' ||
    updates.preferredStorage === 'google'
  ) {
    await db.run(upsertSql, ['preferred_storage', updates.preferredStorage]);
  }
  if (updates.maxFileSizeGb !== undefined) {
    const val = Number(updates.maxFileSizeGb);
    if (Number.isFinite(val) && val > 0 && val <= 15) {
      await db.run(upsertSql, ['max_file_size_gb', String(val)]);
    }
  }
}

export async function getSyncSettings(db) {
  const rows = await db.all('SELECT key, value FROM settings');
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));

  return {
    enabled: map.sync_enabled === 'true',
    autoMount: map.sync_auto_mount === 'true',
    autoStart: map.sync_auto_start === 'true',
    folderPath: map.sync_folder_path || DEFAULT_SYNC_DIR,
    driveLetter: map.sync_drive_letter || 'U:',
    intervalSec: Math.max(3, Number(map.sync_interval_sec || 6)),
    userId: map.sync_user_id || null,
  };
}

export async function saveSyncSettings(db, updates) {
  const upsertSql = `
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `;

  if (typeof updates.enabled === 'boolean') {
    await db.run(upsertSql, ['sync_enabled', String(updates.enabled)]);
  }
  if (typeof updates.autoMount === 'boolean') {
    await db.run(upsertSql, ['sync_auto_mount', String(updates.autoMount)]);
  }
  if (typeof updates.autoStart === 'boolean') {
    await db.run(upsertSql, ['sync_auto_start', String(updates.autoStart)]);
  }
  if (typeof updates.folderPath === 'string' && updates.folderPath.trim() !== '') {
    await db.run(upsertSql, ['sync_folder_path', updates.folderPath.trim()]);
  }
  if (typeof updates.driveLetter === 'string' && /^[A-Z]:$/i.test(updates.driveLetter.trim())) {
    await db.run(upsertSql, ['sync_drive_letter', updates.driveLetter.trim().toUpperCase()]);
  }
  if (updates.intervalSec !== undefined) {
    const val = Math.min(300, Math.max(3, Number(updates.intervalSec)));
    if (Number.isFinite(val)) {
      await db.run(upsertSql, ['sync_interval_sec', String(val)]);
    }
  }
  if (typeof updates.userId === 'string' && updates.userId.trim() !== '') {
    await db.run(upsertSql, ['sync_user_id', updates.userId.trim()]);
  }
}
