import fs from 'node:fs';
import { decryptJson, encryptJson } from '../crypto.js';
import { getOAuthSettings } from '../db.js';

let _googlePromise = null;
async function getGoogle() {
  if (!_googlePromise) {
    _googlePromise = import('googleapis').then((m) => m.google);
  }
  return _googlePromise;
}

const POOL_FOLDER_NAME = 'UniDrive_Pool';

function getScopes(scopeMode) {
  const driveScope =
    scopeMode === 'drive'
      ? 'https://www.googleapis.com/auth/drive'
      : 'https://www.googleapis.com/auth/drive.file';

  return [
    driveScope,
    'https://www.googleapis.com/auth/userinfo.email',
    'https://www.googleapis.com/auth/userinfo.profile',
  ];
}

export async function createOAuthClient(db) {
  const settings = await getOAuthSettings(db);
  if (!settings.clientId || !settings.clientSecret) {
    throw new Error('Google OAuth Client ID and Client Secret are not configured.');
  }
  const google = await getGoogle();
  return new google.auth.OAuth2(
    settings.clientId,
    settings.clientSecret,
    settings.redirectUri
  );
}

export async function buildAuthUrl(db, state) {
  const settings = await getOAuthSettings(db);
  const client = await createOAuthClient(db);
  return client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: getScopes(settings.scopeMode),
    state,
    include_granted_scopes: true,
  });
}

export async function exchangeCodeForProfileAndQuota(db, code) {
  const google = await getGoogle();
  const client = await createOAuthClient(db);
  const { tokens } = await client.getToken(code);
  client.setCredentials(tokens);

  const oauth2 = google.oauth2({ version: 'v2', auth: client });
  const { data: userInfo } = await oauth2.userinfo.get();

  const drive = google.drive({ version: 'v3', auth: client });
  const { data: about } = await drive.about.get({
    fields: 'storageQuota,user',
  });

  const quota = parseQuota(about.storageQuota);

  return {
    email: userInfo.email,
    displayName: userInfo.name || userInfo.email,
    avatarUrl: userInfo.picture || null,
    tokens,
    quota,
  };
}

export function parseQuota(storageQuota = {}) {
  const total = Number(storageQuota.limit || 15 * 1024 * 1024 * 1024);
  const used = Number(storageQuota.usage || 0);
  const free = Math.max(0, total - used);
  return { total, used, free };
}

async function getAuthenticatedDrive(db, account) {
  const client = await createOAuthClient(db);
  const currentTokens = decryptJson(account.tokens_enc);
  if (!currentTokens) {
    throw new Error(`Missing OAuth tokens for account ${account.email}`);
  }
  client.setCredentials(currentTokens);

  client.on('tokens', (newTokens) => {
    const merged = {
      ...currentTokens,
      ...newTokens,
      refresh_token: newTokens.refresh_token || currentTokens.refresh_token,
    };
    db.run('UPDATE accounts SET tokens_enc = ? WHERE id = ?', [
      encryptJson(merged),
      account.id,
    ]).catch(() => {});
  });

  const google = await getGoogle();
  return google.drive({ version: 'v3', auth: client });
}

export async function ensurePoolFolder(db, account) {
  const drive = await getAuthenticatedDrive(db, account);

  if (account.drive_folder_id) {
    try {
      const existing = await drive.files.get({
        fileId: account.drive_folder_id,
        fields: 'id, trashed',
      });
      if (existing.data?.id && !existing.data.trashed) {
        return existing.data.id;
      }
    } catch {
      // Recreate if missing
    }
  }

  const listRes = await drive.files.list({
    q: `name = '${POOL_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    fields: 'files(id, name)',
    pageSize: 1,
  });

  let folderId = listRes.data.files?.[0]?.id;
  if (!folderId) {
    const created = await drive.files.create({
      requestBody: {
        name: POOL_FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder',
      },
      fields: 'id',
    });
    folderId = created.data.id;
  }

  await db.run('UPDATE accounts SET drive_folder_id = ? WHERE id = ?', [folderId, account.id]);
  return folderId;
}

export async function syncGoogleQuota(db, account) {
  const drive = await getAuthenticatedDrive(db, account);
  const { data } = await drive.about.get({ fields: 'storageQuota,user' });
  const quota = parseQuota(data.storageQuota);
  const now = new Date().toISOString();

  await db.run(
    `UPDATE accounts
     SET quota_total = ?, quota_used = ?, quota_free = ?, status = 'active', last_error = NULL, last_synced_at = ?
     WHERE id = ?`,
    [quota.total, quota.used, quota.free, now, account.id]
  );

  return quota;
}

export async function uploadToGoogleDrive(db, account, { tempFilePath, fileName, mimeType }) {
  const drive = await getAuthenticatedDrive(db, account);
  const folderId = await ensurePoolFolder(db, account);

  const response = await drive.files.create({
    requestBody: {
      name: fileName,
      parents: folderId ? [folderId] : undefined,
    },
    media: {
      mimeType: mimeType || 'application/octet-stream',
      body: fs.createReadStream(tempFilePath),
    },
    fields: 'id, name, size, mimeType',
  });

  return {
    remoteFileId: response.data.id,
    size: Number(response.data.size || fs.statSync(tempFilePath).size),
  };
}

export async function getGoogleDownloadStream(db, account, remoteFileId) {
  const drive = await getAuthenticatedDrive(db, account);
  const res = await drive.files.get(
    { fileId: remoteFileId, alt: 'media' },
    { responseType: 'stream' }
  );
  return res.data;
}

export async function deleteFromGoogleDrive(db, account, remoteFileId) {
  const drive = await getAuthenticatedDrive(db, account);
  try {
    await drive.files.delete({ fileId: remoteFileId });
  } catch (err) {
    if (err?.code === 404 || err?.status === 404) {
      return;
    }
    throw err;
  }
}

export async function listGooglePoolFiles(db, account) {
  const drive = await getAuthenticatedDrive(db, account);
  const folderId = await ensurePoolFolder(db, account);
  const items = [];
  let pageToken = undefined;

  do {
    const res = await drive.files.list({
      q: `'${folderId}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`,
      fields: 'nextPageToken, files(id, name, mimeType, size, createdTime, modifiedTime)',
      pageSize: 200,
      pageToken,
    });
    for (const f of res.data.files || []) {
      if (f.name === '.unidrive-index.json') continue;
      items.push({
        remoteFileId: f.id,
        name: f.name,
        mimeType: f.mimeType || 'application/octet-stream',
        size: Number(f.size || 0),
        createdAt: f.createdTime || new Date().toISOString(),
      });
    }
    pageToken = res.data.nextPageToken || undefined;
  } while (pageToken);

  return items;
}

export async function saveGoogleIndexSnapshot(db, account, jsonString) {
  const drive = await getAuthenticatedDrive(db, account);
  const folderId = await ensurePoolFolder(db, account);

  const existing = await drive.files.list({
    q: `'${folderId}' in parents and name = '.unidrive-index.json' and trashed = false`,
    fields: 'files(id)',
    pageSize: 1,
  });

  const existingId = existing.data.files?.[0]?.id;
  if (existingId) {
    await drive.files.update({
      fileId: existingId,
      media: {
        mimeType: 'application/json',
        body: jsonString,
      },
    });
    return existingId;
  }

  const created = await drive.files.create({
    requestBody: {
      name: '.unidrive-index.json',
      parents: [folderId],
    },
    media: {
      mimeType: 'application/json',
      body: jsonString,
    },
    fields: 'id',
  });
  return created.data.id;
}

export async function loadGoogleIndexSnapshot(db, account) {
  const drive = await getAuthenticatedDrive(db, account);
  const folderId = await ensurePoolFolder(db, account);

  const existing = await drive.files.list({
    q: `'${folderId}' in parents and name = '.unidrive-index.json' and trashed = false`,
    fields: 'files(id)',
    pageSize: 1,
  });
  const fileId = existing.data.files?.[0]?.id;
  if (!fileId) return null;

  const res = await drive.files.get({ fileId, alt: 'media' }, { responseType: 'text' });
  return typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
}
