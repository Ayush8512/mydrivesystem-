import fs from 'node:fs';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { TelegramClient, Api } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { decryptJson, encryptJson } from '../crypto.js';
import { getOAuthSettings } from '../db.js';

const TG_FOLDER_TITLE = 'UniDrive';
const TG_ROOT_CHANNEL_TITLE = 'UniDrive - Root';
const FREE_LIMIT_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
const PREMIUM_LIMIT_BYTES = 4 * 1024 * 1024 * 1024; // 4 GiB

const pendingLogins = new Map();
const clientPool = new Map();

function prunePendingLogins() {
  const now = Date.now();
  for (const [token, entry] of pendingLogins.entries()) {
    if (entry.expiresAt < now) {
      entry.client.disconnect().catch(() => {});
      pendingLogins.delete(token);
    }
  }
}

async function getTelegramAppCredentials(db) {
  const settings = await getOAuthSettings(db);
  const apiId = Number(settings.telegramApiId);
  const apiHash = settings.telegramApiHash;
  if (!apiId || !apiHash) {
    throw new Error('Telegram API ID and API Hash are not configured. Set them in Settings first.');
  }
  return { apiId, apiHash };
}

function toPeerChannelId(chat) {
  const rawId = chat.id.toString();
  return rawId.startsWith('-100') ? rawId : `-100${rawId}`;
}

function getFilterTitleText(filter) {
  if (!filter?.title) return '';
  if (typeof filter.title === 'string') return filter.title;
  return filter.title.text || '';
}

function makeFilterTitle(text) {
  return new Api.TextWithEntities({ text, entities: [] });
}

async function addChannelToUniDriveFolder(client, channelPeerId) {
  const inputPeer = await client.getInputEntity(channelPeerId);
  const res = await client.invoke(new Api.messages.GetDialogFilters());
  const filters = Array.isArray(res) ? res : res?.filters || [];

  const existing = filters.find(
    (f) =>
      (f instanceof Api.DialogFilter || f?.className === 'DialogFilter') &&
      getFilterTitleText(f) === TG_FOLDER_TITLE
  );

  if (existing) {
    const alreadyIncluded = (existing.includePeers || []).some(
      (p) =>
        p.channelId &&
        inputPeer.channelId &&
        p.channelId.toString() === inputPeer.channelId.toString()
    );
    if (alreadyIncluded) return { folderId: existing.id, folderWarning: null };

    const updated = new Api.DialogFilter({
      ...existing,
      title: existing.title || makeFilterTitle(TG_FOLDER_TITLE),
      includePeers: [...(existing.includePeers || []), inputPeer],
      pinnedPeers: existing.pinnedPeers || [],
      excludePeers: existing.excludePeers || [],
    });
    await client.invoke(
      new Api.messages.UpdateDialogFilter({
        id: existing.id,
        filter: updated,
      })
    );
    return { folderId: existing.id, folderWarning: null };
  }

  // Pick a free filter ID >= 2 (IDs 0 and 1 are reserved by Telegram)
  const usedIds = new Set(filters.map((f) => f.id).filter((id) => typeof id === 'number'));
  let nextId = 2;
  while (usedIds.has(nextId)) nextId++;

  const newFilter = new Api.DialogFilter({
    id: nextId,
    title: makeFilterTitle(TG_FOLDER_TITLE),
    emoticon: '📁',
    pinnedPeers: [],
    includePeers: [inputPeer],
    excludePeers: [],
  });

  try {
    await client.invoke(
      new Api.messages.UpdateDialogFilter({
        id: nextId,
        filter: newFilter,
      })
    );
    return { folderId: nextId, folderWarning: null };
  } catch (err) {
    const msg = `${err?.errorMessage || ''} ${err?.message || ''}`;
    if (msg.includes('DIALOG_FILTERS_TOO_MUCH')) {
      return {
        folderId: null,
        folderWarning:
          'Your Telegram account already has the maximum number of Chat Folders (10 on free accounts). Storage still works using Private Channels; delete 1 unused folder in Telegram if you want the "UniDrive" sidebar folder.',
      };
    }
    throw err;
  }
}

async function createPrivateStorageChannel(client, title, about = 'UniDrive Cloud Storage Folder') {
  const result = await client.invoke(
    new Api.channels.CreateChannel({
      title,
      about,
      broadcast: true,
    })
  );
  const chat = result.chats?.[0];
  if (!chat) {
    throw new Error(`Telegram did not return channel info for "${title}"`);
  }
  const peerId = toPeerChannelId(chat);
  const folderResult = await addChannelToUniDriveFolder(client, peerId);
  return { channelId: peerId, folderWarning: folderResult.folderWarning };
}

async function ensureTelegramPoolWorkspace(client) {
  const dialogs = await client.getDialogs({ limit: 100 });
  const existingRoot = dialogs.find(
    (d) => d.isChannel && d.title === TG_ROOT_CHANNEL_TITLE
  );

  if (existingRoot) {
    const peerId = toPeerChannelId(existingRoot.entity);
    const folderResult = await addChannelToUniDriveFolder(client, peerId);
    return { channelId: peerId, folderWarning: folderResult.folderWarning };
  }

  return createPrivateStorageChannel(
    client,
    TG_ROOT_CHANNEL_TITLE,
    'UniDrive Unified Cloud Storage Root'
  );
}

export async function startTelegramLogin(db, { userId, phoneNumber }) {
  prunePendingLogins();
  const cleanPhone = String(phoneNumber || '').trim();
  if (!cleanPhone) {
    throw new Error('Phone number (with country code, e.g. +91...) is required.');
  }

  const { apiId, apiHash } = await getTelegramAppCredentials(db);
  const client = new TelegramClient(new StringSession(''), apiId, apiHash, {
    connectionRetries: 5,
  });
  await client.connect();

  const { phoneCodeHash } = await client.sendCode({ apiId, apiHash }, cleanPhone);
  const loginToken = crypto.randomUUID();
  pendingLogins.set(loginToken, {
    client,
    apiId,
    apiHash,
    userId,
    phoneNumber: cleanPhone,
    phoneCodeHash,
    expiresAt: Date.now() + 10 * 60 * 1000,
  });

  return { loginToken };
}

export async function verifyTelegramLogin(db, { loginToken, phoneCode, password }) {
  const pending = pendingLogins.get(loginToken);
  if (!pending || pending.expiresAt < Date.now()) {
    throw new Error('Telegram login session expired. Please request a new OTP.');
  }

  const { client, apiId, apiHash, phoneNumber, phoneCodeHash, userId } = pending;

  try {
    if (phoneCode && !password) {
      try {
        await client.invoke(
          new Api.auth.SignIn({
            phoneNumber,
            phoneCodeHash,
            phoneCode: String(phoneCode).trim(),
          })
        );
      } catch (err) {
        if (err?.errorMessage === 'SESSION_PASSWORD_NEEDED' || String(err?.message).includes('SESSION_PASSWORD_NEEDED')) {
          return { needsPassword: true };
        }
        throw err;
      }
    } else if (password) {
      await client.signInWithPassword(
        { apiId, apiHash },
        {
          password: async () => String(password),
          onError: (err) => {
            throw err;
          },
        }
      );
    } else {
      throw new Error('OTP code is required.');
    }

    const me = await client.getMe();
    const isPremium = Boolean(me?.premium);
    const maxFileBytes = isPremium ? PREMIUM_LIMIT_BYTES : FREE_LIMIT_BYTES;
    const sessionStr = client.session.save();

    // 1st-time setup: create "UniDrive" Chat Folder + "UniDrive - Root" Private Channel
    const workspace = await ensureTelegramPoolWorkspace(client);
    const rootChannelId = workspace.channelId;
    pendingLogins.delete(loginToken);

    const handle = me?.username ? `@${me.username}` : phoneNumber;
    const displayName =
      [me?.firstName, me?.lastName].filter(Boolean).join(' ') || `Telegram (${handle})`;
    const now = new Date().toISOString();

    const existing = await db.get(
      "SELECT * FROM accounts WHERE user_id = ? AND provider = 'telegram' AND email = ?",
      [userId, handle]
    );

    let accountId;
    if (existing) {
      accountId = existing.id;
      await db.run(
        `UPDATE accounts
         SET display_name = ?, tokens_enc = ?, drive_folder_id = ?, quota_total = 0, quota_free = ?,
             status = 'active', last_error = NULL, last_synced_at = ?
         WHERE id = ?`,
        [
          displayName,
          encryptJson({ session: sessionStr, isPremium }),
          rootChannelId,
          maxFileBytes,
          now,
          accountId,
        ]
      );
    } else {
      accountId = crypto.randomUUID();
      await db.run(
        `INSERT INTO accounts (id, user_id, provider, email, display_name, tokens_enc, drive_folder_id, quota_total, quota_used, quota_free, status, last_synced_at, created_at)
         VALUES (?, ?, 'telegram', ?, ?, ?, ?, 0, 0, ?, 'active', ?, ?)`,
        [
          accountId,
          userId,
          handle,
          displayName,
          encryptJson({ session: sessionStr, isPremium }),
          rootChannelId,
          maxFileBytes,
          now,
          now,
        ]
      );
    }

    clientPool.set(accountId, client);
    return {
      ok: true,
      accountId,
      handle,
      displayName,
      rootChannelId,
      folderWarning: workspace.folderWarning,
    };
  } catch (err) {
    if (!String(err?.message).includes('SESSION_PASSWORD_NEEDED')) {
      // Keep pending login on wrong code/password until expiry so user can retry
    }
    throw err;
  }
}

export async function getTelegramClient(db, account) {
  const cached = clientPool.get(account.id);
  if (cached && cached.connected) {
    return cached;
  }

  const { apiId, apiHash } = await getTelegramAppCredentials(db);
  const data = decryptJson(account.tokens_enc);
  if (!data?.session) {
    throw new Error(`Missing Telegram session for ${account.email}`);
  }

  const client = new TelegramClient(new StringSession(data.session), apiId, apiHash, {
    connectionRetries: 5,
  });
  await client.connect();
  // Warm up entity cache for channels
  await client.getDialogs({ limit: 100 });
  clientPool.set(account.id, client);
  return client;
}

export async function disconnectTelegramClient(accountId) {
  const client = clientPool.get(accountId);
  if (client) {
    clientPool.delete(accountId);
    await client.disconnect().catch(() => {});
  }
}

export async function createTelegramFolderChannel(db, account, folderName) {
  const client = await getTelegramClient(db, account);
  const title = `UniDrive - ${folderName}`.slice(0, 128);
  const { channelId } = await createPrivateStorageChannel(client, title);
  return channelId;
}

export async function syncTelegramAccount(db, account) {
  const client = await getTelegramClient(db, account);
  const me = await client.getMe();
  const isPremium = Boolean(me?.premium);
  const maxFileBytes = isPremium ? PREMIUM_LIMIT_BYTES : FREE_LIMIT_BYTES;

  const usedRow = await db.get(
    'SELECT COALESCE(SUM(size), 0) AS used FROM files WHERE account_id = ?',
    [account.id]
  );
  const used = Number(usedRow?.used || 0);
  const now = new Date().toISOString();

  await db.run(
    `UPDATE accounts
     SET quota_total = 0, quota_used = ?, quota_free = ?, status = 'active', last_error = NULL, last_synced_at = ?
     WHERE id = ?`,
    [used, maxFileBytes, now, account.id]
  );

  return { total: 0, used, free: maxFileBytes };
}

export async function uploadToTelegram(
  db,
  account,
  { tempFilePath, fileName, channelId = null, onProgress = null }
) {
  const client = await getTelegramClient(db, account);
  const targetChannelId =
    channelId ||
    account.drive_folder_id ||
    (await ensureTelegramPoolWorkspace(client)).channelId;

  const peer = await client.getInputEntity(targetChannelId);
  const msg = await client.sendFile(peer, {
    file: tempFilePath,
    forceDocument: true,
    caption: fileName,
    workers: 4,
    progressCallback: onProgress ? (p) => onProgress(Math.round(Number(p || 0) * 100)) : undefined,
    attributes: [new Api.DocumentAttributeFilename({ fileName })],
  });

  const stat = fs.statSync(tempFilePath);
  return {
    remoteFileId: `${targetChannelId}:${msg.id}`,
    size: stat.size,
  };
}

function parseRemoteId(remoteFileId, fallbackChannelId) {
  const str = String(remoteFileId || '');
  const idx = str.lastIndexOf(':');
  if (idx === -1) {
    return { channelId: fallbackChannelId, messageId: Number(str) };
  }
  return {
    channelId: str.slice(0, idx),
    messageId: Number(str.slice(idx + 1)),
  };
}

export async function getTelegramDownloadStream(db, account, remoteFileId) {
  const client = await getTelegramClient(db, account);
  const { channelId, messageId } = parseRemoteId(remoteFileId, account.drive_folder_id);
  const peer = await client.getInputEntity(channelId);
  const messages = await client.getMessages(peer, { ids: [messageId] });
  const msg = messages?.[0];
  if (!msg || !msg.media) {
    throw new Error('File message not found in Telegram channel.');
  }

  const iter = client.iterDownload({
    file: msg.media,
    requestSize: 512 * 1024,
  });

  return Readable.from(iter);
}

export async function getTelegramThumbnailBuffer(db, account, remoteFileId, maxFallbackBytes = 15 * 1024 * 1024) {
  const client = await getTelegramClient(db, account);
  const { channelId, messageId } = parseRemoteId(remoteFileId, account.drive_folder_id);
  const peer = await client.getInputEntity(channelId);
  const messages = await client.getMessages(peer, { ids: [messageId] });
  const msg = messages?.[0];
  if (!msg || !msg.media) return null;

  const thumbs = msg.media?.document?.thumbs || msg.media?.photo?.sizes || [];
  if (Array.isArray(thumbs) && thumbs.length > 0) {
    // Prefer a full PhotoSize thumbnail (skip tiny PhotoStrippedSize if a better one exists)
    let bestIdx = thumbs.length - 1;
    for (let i = thumbs.length - 1; i >= 0; i--) {
      if (thumbs[i]?.className === 'PhotoSize' || thumbs[i]?.className === 'PhotoSizeProgressive') {
        bestIdx = i;
        break;
      }
    }
    const thumbBuf = await client.downloadMedia(msg, { thumb: bestIdx });
    if (Buffer.isBuffer(thumbBuf) && thumbBuf.length > 0) {
      return { buffer: thumbBuf, contentType: 'image/jpeg' };
    }
  }

  const docSize = Number(msg.media?.document?.size || 0);
  if (docSize > 0 && docSize <= maxFallbackBytes) {
    const fullBuf = await client.downloadMedia(msg);
    if (Buffer.isBuffer(fullBuf) && fullBuf.length > 0) {
      return { buffer: fullBuf, contentType: null };
    }
  }
  return null;
}

export async function deleteFromTelegram(db, account, remoteFileId) {
  const client = await getTelegramClient(db, account);
  const { channelId, messageId } = parseRemoteId(remoteFileId, account.drive_folder_id);
  if (!messageId) return;
  try {
    const peer = await client.getInputEntity(channelId);
    await client.deleteMessages(peer, [messageId], { revoke: true });
  } catch {
    // Ignore if already deleted on Telegram
  }
}

export async function saveTelegramIndexSnapshot(db, account, jsonString) {
  const client = await getTelegramClient(db, account);
  const targetChannelId =
    account.drive_folder_id || (await ensureTelegramPoolWorkspace(client)).channelId;
  const peer = await client.getInputEntity(targetChannelId);
  const buf = Buffer.from(jsonString, 'utf8');
  buf.name = 'unidrive-index.json';

  const msg = await client.sendFile(peer, {
    file: buf,
    forceDocument: true,
    caption: '#UNIDRIVE_INDEX_V1',
    attributes: [new Api.DocumentAttributeFilename({ fileName: 'unidrive-index.json' })],
  });
  return `${targetChannelId}:${msg.id}`;
}

export async function scanTelegramPoolAccount(db, account) {
  const client = await getTelegramClient(db, account);
  const dialogs = await client.getDialogs({ limit: 200 });
  const poolChannels = dialogs.filter(
    (d) =>
      d.isChannel &&
      (d.title === TG_ROOT_CHANNEL_TITLE || d.title?.startsWith('UniDrive - '))
  );

  let latestSnapshot = null;
  let latestSnapshotDate = 0;
  const discoveredChannels = [];
  const discoveredFiles = [];

  for (const dialog of poolChannels) {
    const channelPeerId = toPeerChannelId(dialog.entity);
    const isRoot = dialog.title === TG_ROOT_CHANNEL_TITLE;
    const folderName = isRoot ? null : dialog.title.replace(/^UniDrive - /, '').trim();

    if (!isRoot && folderName) {
      discoveredChannels.push({ channelPeerId, folderName });
    }

    const peer = await client.getInputEntity(channelPeerId);
    for await (const msg of client.iterMessages(peer, { limit: 1000 })) {
      if (!msg?.media?.document) continue;
      const doc = msg.media.document;
      const nameAttr = (doc.attributes || []).find(
        (a) => a.className === 'DocumentAttributeFilename'
      );
      const fileName = nameAttr?.fileName || msg.message || `telegram-file-${msg.id}`;

      if (msg.message === '#UNIDRIVE_INDEX_V1' || fileName === 'unidrive-index.json') {
        if (msg.date >= latestSnapshotDate) {
          try {
            const buf = await client.downloadMedia(msg);
            if (Buffer.isBuffer(buf)) {
              latestSnapshot = JSON.parse(buf.toString('utf8'));
              latestSnapshotDate = msg.date;
            }
          } catch {
            // Ignore malformed snapshot
          }
        }
        continue;
      }

      discoveredFiles.push({
        remoteFileId: `${channelPeerId}:${msg.id}`,
        channelPeerId,
        folderName,
        name: fileName,
        mimeType: doc.mimeType || 'application/octet-stream',
        size: Number(doc.size || 0),
        createdAt: msg.date ? new Date(msg.date * 1000).toISOString() : new Date().toISOString(),
      });
    }
  }

  return { latestSnapshot, discoveredChannels, discoveredFiles };
}
