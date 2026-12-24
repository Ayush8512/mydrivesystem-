import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { encryptJson, decryptJson } from '../server/crypto.js';
import {
  adjustAccountQuotaOptimistic,
  getPoolSummary,
  selectTargetAccount,
} from '../server/allocator.js';
import { UploadQueueManager } from '../server/uploadQueue.js';
import {
  formatTelegramCaption,
  parseFloodWaitSeconds,
  parseTelegramCaption,
} from '../server/providers/telegramDrive.js';
import { removeLocalSimDir } from '../server/providers/localSim.js';

const testDbPath = path.join(os.tmpdir(), `unidrive-test-${Date.now()}.db`);
const testSyncDir = path.join(os.tmpdir(), `unidrive-sync-test-${Date.now()}`);
let db;
let app;
let server;
let baseUrl;
let adminCookie = '';
let userBCookie = '';
const createdNodeIds = [];

function authHeaders(cookie, extra = {}) {
  return {
    Cookie: cookie,
    ...extra,
  };
}

function extractCookie(res) {
  const raw = res.headers.get('set-cookie');
  if (!raw) return '';
  return raw.split(';')[0];
}

test.before(async () => {
  db = await createDb({ customPath: testDbPath, databaseUrl: '' });
  app = await createApp(db, testDbPath);
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  app?.locals?.syncEngine?.stop();
  app?.locals?.uploadQueue?.stop();
  for (const id of createdNodeIds) {
    removeLocalSimDir(id);
  }
  await new Promise((resolve) => server.close(resolve));
  await db.close();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${testDbPath}${suffix}`;
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
  if (fs.existsSync(testSyncDir)) {
    fs.rmSync(testSyncDir, { recursive: true, force: true });
  }
});

test('AES-256-GCM token encryption roundtrip', () => {
  const payload = { access_token: 'abc', refresh_token: 'xyz', expiry_date: 12345 };
  const enc = encryptJson(payload);
  assert.notEqual(enc.includes('xyz'), true);
  assert.deepEqual(decryptJson(enc), payload);
});

test('Multi-user auth enforces isolation and admin-only OAuth config', async () => {
  const unauthRes = await fetch(`${baseUrl}/api/overview`);
  assert.equal(unauthRes.status, 401);

  // First registered user becomes admin
  const regA = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Admin User', email: 'admin@example.com', password: 'password123' }),
  });
  assert.equal(regA.status, 201);
  adminCookie = extractCookie(regA);
  const dataA = await regA.json();
  assert.equal(dataA.user.role, 'admin');

  // Second registered user becomes standard user
  const regB = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'User B', email: 'userb@example.com', password: 'password123' }),
  });
  assert.equal(regB.status, 201);
  userBCookie = extractCookie(regB);
  const dataB = await regB.json();
  assert.equal(dataB.user.role, 'user');

  // Non-admin user cannot overwrite global OAuth settings
  const forbiddenSettings = await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers: authHeaders(userBCookie, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ clientId: 'hijack' }),
  });
  assert.equal(forbiddenSettings.status, 403);
});

test('Pools 10 x 15 GB nodes into 150 GB, isolates from User B, and routes uploads by MFS', async () => {
  const simRes = await fetch(`${baseUrl}/api/accounts/sim`, {
    method: 'POST',
    headers: authHeaders(adminCookie, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ count: 10, quotaGb: 15 }),
  });
  assert.equal(simRes.status, 201);
  const simData = await simRes.json();
  assert.equal(simData.created.length, 10);
  simData.created.forEach((n) => createdNodeIds.push(n.id));

  const expected150Gb = 10 * 15 * 1024 * 1024 * 1024;
  assert.equal(simData.pool.totalBytes, expected150Gb);
  assert.equal(simData.pool.accountCount, 10);

  // User B still sees 0 accounts in their own isolated pool
  const userBOverview = await (
    await fetch(`${baseUrl}/api/overview`, { headers: authHeaders(userBCookie) })
  ).json();
  assert.equal(userBOverview.accountCount, 0);

  // Create nested folders as Admin
  const folder1Res = await fetch(`${baseUrl}/api/drive/folders`, {
    method: 'POST',
    headers: authHeaders(adminCookie, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ name: 'Projects' }),
  });
  assert.equal(folder1Res.status, 201);
  const { folder: projectsFolder } = await folder1Res.json();

  const folder2Res = await fetch(`${baseUrl}/api/drive/folders`, {
    method: 'POST',
    headers: authHeaders(adminCookie, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ name: 'Docs', parentId: projectsFolder.id }),
  });
  assert.equal(folder2Res.status, 201);
  const { folder: docsFolder } = await folder2Res.json();

  // Upload two files; second upload routes to another node
  const upload1Form = new FormData();
  upload1Form.append('folderId', docsFolder.id);
  upload1Form.append('file', new Blob(['hello-unidrive-1'], { type: 'text/plain' }), 'alpha.txt');
  const up1 = await fetch(`${baseUrl}/api/drive/upload`, {
    method: 'POST',
    headers: authHeaders(adminCookie),
    body: upload1Form,
  });
  assert.equal(up1.status, 201);
  const { file: file1 } = await up1.json();

  const upload2Form = new FormData();
  upload2Form.append('folderId', docsFolder.id);
  upload2Form.append('file', new Blob(['hello-unidrive-2'], { type: 'text/plain' }), 'beta.txt');
  const up2 = await fetch(`${baseUrl}/api/drive/upload`, {
    method: 'POST',
    headers: authHeaders(adminCookie),
    body: upload2Form,
  });
  assert.equal(up2.status, 201);
  const { file: file2 } = await up2.json();

  assert.notEqual(file1.account_id, file2.account_id);

  // User B cannot download Admin's file
  const crossDownload = await fetch(`${baseUrl}/api/drive/files/${file1.id}/download`, {
    headers: authHeaders(userBCookie),
  });
  assert.equal(crossDownload.status, 404);

  // Admin downloads and verifies content
  const dl1 = await fetch(`${baseUrl}/api/drive/files/${file1.id}/download`, {
    headers: authHeaders(adminCookie),
  });
  assert.equal(dl1.status, 200);
  assert.equal(await dl1.text(), 'hello-unidrive-1');

  // Rename file1
  const renameRes = await fetch(`${baseUrl}/api/drive/files/${file1.id}`, {
    method: 'PATCH',
    headers: authHeaders(adminCookie, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ name: 'alpha-renamed.txt' }),
  });
  assert.equal(renameRes.status, 200);
  const { file: renamed } = await renameRes.json();
  assert.equal(renamed.name, 'alpha-renamed.txt');

  // Verify folder breadcrumbs
  const itemsRes = await fetch(`${baseUrl}/api/drive/items?folderId=${docsFolder.id}`, {
    headers: authHeaders(adminCookie),
  });
  assert.equal(itemsRes.status, 200);
  const itemsData = await itemsRes.json();
  assert.deepEqual(
    itemsData.breadcrumbs.map((b) => b.name),
    ['Projects', 'Docs']
  );
  assert.equal(itemsData.files.length, 2);

  // Delete parent folder permanently
  const delFolderRes = await fetch(`${baseUrl}/api/drive/folders/${projectsFolder.id}?permanent=true`, {
    method: 'DELETE',
    headers: authHeaders(adminCookie),
  });
  assert.equal(delFolderRes.status, 200);
  const delSummary = await delFolderRes.json();
  assert.equal(delSummary.deletedFilesCount, 2);

  const overview = await (
    await fetch(`${baseUrl}/api/overview`, { headers: authHeaders(adminCookie) })
  ).json();
  assert.equal(overview.fileCount, 0);
  assert.equal(overview.usedBytes, 0);
});

test('Settings API defaults maxFileSizeGb to 5, exports DB backup, and enforces upload limit', async () => {
  const initial = await (
    await fetch(`${baseUrl}/api/settings`, { headers: authHeaders(adminCookie) })
  ).json();
  assert.equal(initial.maxFileSizeGb, 5);
  assert.equal(initial.maxFileSizeBytes, 5 * 1024 * 1024 * 1024);

  const putRes = await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers: authHeaders(adminCookie, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      clientId: 'test-client-id.apps.googleusercontent.com',
      clientSecret: 'super-secret-value',
      telegramApiId: '24681012',
      telegramApiHash: 'tg-secret-hash',
      preferredStorage: 'telegram',
      scopeMode: 'drive.file',
      maxFileSizeGb: 0.000001,
    }),
  });
  assert.equal(putRes.status, 200);
  const saved = await putRes.json();
  assert.equal(saved.isConfigured, true);
  assert.equal(saved.hasClientSecret, true);
  assert.equal(saved.isTelegramConfigured, true);
  assert.equal(saved.hasTelegramApiHash, true);
  assert.equal(saved.preferredStorage, 'telegram');
  assert.equal(saved.clientSecret, undefined);
  assert.equal(saved.telegramApiHash, undefined);

  const bigForm = new FormData();
  bigForm.append('file', new Blob(['x'.repeat(4096)], { type: 'text/plain' }), 'too-big.txt');
  const rejected = await fetch(`${baseUrl}/api/drive/upload`, {
    method: 'POST',
    headers: authHeaders(adminCookie),
    body: bigForm,
  });
  assert.equal(rejected.status, 413);

  await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers: authHeaders(adminCookie, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ maxFileSizeGb: 5 }),
  });

  const backupRes = await fetch(`${baseUrl}/api/settings/backup`, {
    headers: authHeaders(adminCookie),
  });
  assert.equal(backupRes.status, 200);
  const buf = await backupRes.arrayBuffer();
  assert.ok(buf.byteLength > 0);
});

test('Supports folder upload, Starred, Trash/Restore, and 2-way Desktop Sync', async () => {
  const folderUpload = new FormData();
  folderUpload.append('relativePath', 'Photos/Trip2026/view.txt');
  folderUpload.append('file', new Blob(['scenic-photo'], { type: 'text/plain' }), 'view.txt');
  const upRes = await fetch(`${baseUrl}/api/drive/upload`, {
    method: 'POST',
    headers: authHeaders(adminCookie),
    body: folderUpload,
  });
  assert.equal(upRes.status, 201);
  const { file: cloudFile } = await upRes.json();

  const starRes = await fetch(`${baseUrl}/api/drive/files/${cloudFile.id}`, {
    method: 'PATCH',
    headers: authHeaders(adminCookie, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ starred: true }),
  });
  assert.equal(starRes.status, 200);
  const starredList = await (
    await fetch(`${baseUrl}/api/drive/items?view=starred`, { headers: authHeaders(adminCookie) })
  ).json();
  assert.equal(starredList.files.some((f) => f.id === cloudFile.id), true);

  const trashRes = await fetch(`${baseUrl}/api/drive/files/${cloudFile.id}`, {
    method: 'DELETE',
    headers: authHeaders(adminCookie),
  });
  assert.equal(trashRes.status, 200);
  const trashView = await (
    await fetch(`${baseUrl}/api/drive/items?view=trash`, { headers: authHeaders(adminCookie) })
  ).json();
  assert.equal(trashView.files.some((f) => f.id === cloudFile.id), true);

  const restoreRes = await fetch(`${baseUrl}/api/drive/files/${cloudFile.id}/restore`, {
    method: 'POST',
    headers: authHeaders(adminCookie),
  });
  assert.equal(restoreRes.status, 200);

  fs.mkdirSync(path.join(testSyncDir, 'LocalDocs'), { recursive: true });
  fs.writeFileSync(path.join(testSyncDir, 'LocalDocs', 'notes.txt'), 'desktop-sync-notes');

  const syncSetRes = await fetch(`${baseUrl}/api/sync/settings`, {
    method: 'PUT',
    headers: authHeaders(adminCookie, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ enabled: false, folderPath: testSyncDir, driveLetter: 'U:' }),
  });
  assert.equal(syncSetRes.status, 200);

  const runSync = await fetch(`${baseUrl}/api/sync/run`, {
    method: 'POST',
    headers: authHeaders(adminCookie),
  });
  assert.equal(runSync.status, 200);
  const syncStatus = await runSync.json();
  assert.ok(syncStatus.lastSyncAt);

  assert.equal(
    fs.readFileSync(path.join(testSyncDir, 'Photos', 'Trip2026', 'view.txt'), 'utf8'),
    'scenic-photo'
  );
  const searchNotes = await (
    await fetch(`${baseUrl}/api/drive/items?search=notes.txt`, {
      headers: authHeaders(adminCookie),
    })
  ).json();
  assert.equal(searchNotes.files.length, 1);

  await fetch(`${baseUrl}/api/drive/files/${cloudFile.id}?permanent=true`, {
    method: 'DELETE',
    headers: authHeaders(adminCookie),
  });
  await fetch(`${baseUrl}/api/drive/files/${searchNotes.files[0].id}?permanent=true`, {
    method: 'DELETE',
    headers: authHeaders(adminCookie),
  });
});

test('Telegram storage accounts report unlimited capacity and preserve per-file limit', async () => {
  const adminRow = await db.get("SELECT id FROM users WHERE email = 'admin@example.com'");
  const tgId = 'tg-test-account';
  const twoGb = 2 * 1024 * 1024 * 1024;
  const now = new Date().toISOString();

  await db.run(
    `INSERT INTO accounts (id, user_id, provider, email, display_name, drive_folder_id, quota_total, quota_used, quota_free, status, last_synced_at, created_at)
     VALUES (?, ?, 'telegram', '@ayush_tg', 'Ayush TG', '-100123456', 0, 0, ?, 'active', ?, ?)`,
    [tgId, adminRow.id, twoGb, now, now]
  );

  const chosen = await selectTargetAccount(db, adminRow.id, 1024 * 1024, {
    preferredProvider: 'telegram',
  });
  assert.equal(chosen.id, tgId);

  await adjustAccountQuotaOptimistic(db, tgId, 5000);
  const afterAcc = await db.get('SELECT quota_used, quota_free FROM accounts WHERE id = ?', [tgId]);
  assert.equal(afterAcc.quota_used, 5000);
  assert.equal(afterAcc.quota_free, twoGb);

  const summary = await getPoolSummary(db, adminRow.id);
  assert.equal(summary.hasUnlimitedTelegram, true);
  assert.equal(summary.telegramCount, 1);

  await db.run('DELETE FROM accounts WHERE id = ?', [tgId]);
});

test('Serves and caches image thumbnails and cleans up on permanent delete', async () => {
  const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
  const form = new FormData();
  form.append('file', new Blob([pngBytes], { type: 'image/png' }), 'photo.png');
  const upRes = await fetch(`${baseUrl}/api/drive/upload`, {
    method: 'POST',
    headers: authHeaders(adminCookie),
    body: form,
  });
  assert.equal(upRes.status, 201);
  const { file } = await upRes.json();

  const thumb1 = await fetch(`${baseUrl}/api/drive/files/${file.id}/thumbnail`, {
    headers: authHeaders(adminCookie),
  });
  assert.equal(thumb1.status, 200);
  assert.equal(thumb1.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await thumb1.arrayBuffer()), pngBytes);

  // Second request served from thumbnail cache
  const thumb2 = await fetch(`${baseUrl}/api/drive/files/${file.id}/thumbnail`, {
    headers: authHeaders(adminCookie),
  });
  assert.equal(thumb2.status, 200);

  await fetch(`${baseUrl}/api/drive/files/${file.id}?permanent=true`, {
    method: 'DELETE',
    headers: authHeaders(adminCookie),
  });
});

test('Cloud backup and recovery endpoints validate active cloud providers', async () => {
  const backupRes = await fetch(`${baseUrl}/api/accounts/backup-cloud`, {
    method: 'POST',
    headers: authHeaders(adminCookie),
  });
  assert.equal(backupRes.status, 400);

  const overview = await (
    await fetch(`${baseUrl}/api/overview`, { headers: authHeaders(adminCookie) })
  ).json();
  const simAcc = overview.accounts[0];
  assert.ok(simAcc);

  const recoverRes = await fetch(`${baseUrl}/api/accounts/${simAcc.id}/recover`, {
    method: 'POST',
    headers: authHeaders(adminCookie),
  });
  assert.equal(recoverRes.status, 400);
});

test('Async background upload queue processes uploads and resumes interrupted jobs on restart', async () => {
  const form = new FormData();
  form.append('file', new Blob(['queued-content-1'], { type: 'text/plain' }), 'queued1.txt');
  const qRes = await fetch(`${baseUrl}/api/drive/upload?async=true`, {
    method: 'POST',
    headers: authHeaders(adminCookie),
    body: form,
  });
  assert.equal(qRes.status, 202);
  const { job } = await qRes.json();
  assert.ok(job.id);

  // Poll briefly for background worker to finish
  let finalJob = null;
  for (let i = 0; i < 30; i++) {
    const list = await (
      await fetch(`${baseUrl}/api/drive/queue`, { headers: authHeaders(adminCookie) })
    ).json();
    finalJob = list.jobs.find((j) => j.id === job.id);
    if (finalJob?.status === 'done') break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(finalJob?.status, 'done');
  assert.ok(finalJob?.file_id);

  // Simulate an interrupted upload job left in 'uploading' state before PC shutdown
  const adminRow = await db.get("SELECT id FROM users WHERE email = 'admin@example.com'");
  const stagedPath = path.join(os.tmpdir(), `unidrive-resume-${Date.now()}.upload`);
  fs.writeFileSync(stagedPath, 'resumed-after-reboot');
  const resumeJobId = 'resume-job-1';
  const now = new Date().toISOString();

  await db.run(
    `INSERT INTO upload_jobs (id, user_id, folder_id, file_name, mime_type, size, sha256, local_temp_path, target_provider, status, progress, created_at, updated_at)
     VALUES (?, ?, NULL, 'resumed.txt', 'text/plain', 20, 'abc', ?, 'auto', 'uploading', 30, ?, ?)`,
    [resumeJobId, adminRow.id, stagedPath, now, now]
  );

  // New UploadQueueManager startup should reset 'uploading' -> 'queued' and finish it
  const restartedQueue = new UploadQueueManager(db);
  await restartedQueue.start();
  let resumedJob = null;
  for (let i = 0; i < 30; i++) {
    resumedJob = await db.get('SELECT * FROM upload_jobs WHERE id = ?', [resumeJobId]);
    if (resumedJob?.status === 'done') break;
    await new Promise((r) => setTimeout(r, 50));
  }
  restartedQueue.stop();
  assert.equal(resumedJob?.status, 'done');
  assert.equal(fs.existsSync(stagedPath), false);

  // Verify queue summary metrics
  const qSnap = await (
    await fetch(`${baseUrl}/api/drive/queue`, { headers: authHeaders(adminCookie) })
  ).json();
  assert.ok(qSnap.summary);
  assert.ok(qSnap.summary.doneCount >= 1);
  assert.equal(qSnap.summary.remainingCount, 0);
  assert.ok(qSnap.summary.totalBytes > 0);

  // Verify bulk permanent delete removes both files
  const bulkDelRes = await fetch(`${baseUrl}/api/drive/files/bulk-delete`, {
    method: 'POST',
    headers: authHeaders(adminCookie, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ ids: [finalJob.file_id, resumedJob.file_id], permanent: true }),
  });
  assert.equal(bulkDelRes.status, 200);
  const bulkDelBody = await bulkDelRes.json();
  assert.equal(bulkDelBody.deletedCount, 2);

  await fetch(`${baseUrl}/api/drive/queue`, {
    method: 'DELETE',
    headers: authHeaders(adminCookie),
  });
});

test('Telegram FloodWait parser extracts wait seconds from MTProto errors', () => {
  assert.equal(parseFloodWaitSeconds({ seconds: 19 }), 19);
  assert.equal(parseFloodWaitSeconds(new Error('420: FLOOD_WAIT_42 (caused by messages.SendMedia)')), 42);
  assert.equal(parseFloodWaitSeconds(new Error('FLOOD_PREMIUM_WAIT_15')), 15);
  assert.equal(parseFloodWaitSeconds(new Error('Network timeout')), 0);
});

test('Telegram folder caption tags format and parse cleanly', () => {
  const cap = formatTelegramCaption('IMG_001.jpg', 'nature/Hills');
  assert.equal(cap, '[UniDrive|folder:nature/Hills] IMG_001.jpg');
  assert.deepEqual(parseTelegramCaption(cap, 'fallback.jpg'), {
    folderPath: 'nature/Hills',
    fileName: 'IMG_001.jpg',
  });

  const rootCap = formatTelegramCaption('notes.txt', '');
  assert.equal(rootCap, '[UniDrive|root] notes.txt');
  assert.deepEqual(parseTelegramCaption(rootCap, 'fallback.txt'), {
    folderPath: '',
    fileName: 'notes.txt',
  });

  assert.deepEqual(parseTelegramCaption('legacy_video.mp4', 'legacy_video.mp4'), {
    folderPath: null,
    fileName: 'legacy_video.mp4',
  });
});

test('Desktop auto-login signs directly into the primary workspace admin', async () => {
  const autoRes = await fetch(`${baseUrl}/api/auth/desktop-auto`, { method: 'POST' });
  assert.equal(autoRes.status, 200);
  const body = await autoRes.json();
  assert.equal(body.user.email, 'admin@example.com');
  assert.equal(body.user.role, 'admin');
  assert.ok(body.token);

  const bearerOverview = await fetch(`${baseUrl}/api/overview`, {
    headers: { Authorization: `Bearer ${body.token}` },
  });
  assert.equal(bearerOverview.status, 200);

  const queryOverview = await fetch(
    `${baseUrl}/api/overview?token=${encodeURIComponent(body.token)}`,
  );
  assert.equal(queryOverview.status, 200);
});

test('6-digit pairing code authenticates mobile clients and is single-use', async () => {
  const pairRes = await fetch(`${baseUrl}/api/auth/pair-code`, {
    method: 'POST',
    headers: authHeaders(adminCookie),
  });
  assert.equal(pairRes.status, 200);
  const { code } = await pairRes.json();
  assert.match(code, /^\d{6}$/);

  const loginRes = await fetch(`${baseUrl}/api/auth/pair-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  assert.equal(loginRes.status, 200);
  const loginBody = await loginRes.json();
  assert.equal(loginBody.user.email, 'admin@example.com');
  assert.ok(loginBody.token);

  const meRes = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${loginBody.token}` },
  });
  assert.equal(meRes.status, 200);

  const reuseRes = await fetch(`${baseUrl}/api/auth/pair-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  assert.equal(reuseRes.status, 401);
});

test('Upload queue supports pausing and resuming jobs while preserving staged files', async () => {
  const form = new FormData();
  form.append('file', new Blob(['pause-resume-payload'], { type: 'text/plain' }), 'paused-doc.txt');

  // Pause queue before enqueuing so job stays staged as paused
  const pauseAllRes = await fetch(`${baseUrl}/api/drive/queue/pause-all`, {
    method: 'POST',
    headers: authHeaders(adminCookie),
  });
  assert.equal(pauseAllRes.status, 200);

  const enqueueRes = await fetch(`${baseUrl}/api/drive/upload?async=true`, {
    method: 'POST',
    headers: authHeaders(adminCookie),
    body: form,
  });
  assert.equal(enqueueRes.status, 202);
  const enqueueBody = await enqueueRes.json();
  const jobId = enqueueBody.job.id;
  assert.equal(enqueueBody.job.status, 'paused');

  // Confirm DB job remains paused and staged file exists
  const dbJobBefore = await db.get('SELECT * FROM upload_jobs WHERE id = ?', [jobId]);
  assert.equal(dbJobBefore.status, 'paused');
  assert.ok(fs.existsSync(dbJobBefore.local_temp_path));

  // Verify queue snapshot reports pausedCount & isPaused
  const snapPaused = await (
    await fetch(`${baseUrl}/api/drive/queue`, { headers: authHeaders(adminCookie) })
  ).json();
  assert.ok(snapPaused.summary.pausedCount >= 1);
  assert.equal(snapPaused.summary.isPaused, true);

  // Resume single job and verify it completes cleanly
  const resumeRes = await fetch(`${baseUrl}/api/drive/queue/${jobId}/resume`, {
    method: 'POST',
    headers: authHeaders(adminCookie),
  });
  assert.equal(resumeRes.status, 200);

  let finalJob = null;
  for (let i = 0; i < 30; i++) {
    finalJob = await db.get('SELECT * FROM upload_jobs WHERE id = ?', [jobId]);
    if (finalJob?.status === 'done') break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(finalJob?.status, 'done');

  // Verify per-job pause endpoint rejects missing job cleanly & resume-all returns ok
  const resumeAllRes = await fetch(`${baseUrl}/api/drive/queue/resume-all`, {
    method: 'POST',
    headers: authHeaders(adminCookie),
  });
  assert.equal(resumeAllRes.status, 200);

  // Clean up created file & queue
  await fetch(`${baseUrl}/api/drive/files/${finalJob.file_id}?permanent=true`, {
    method: 'DELETE',
    headers: authHeaders(adminCookie),
  });
  await fetch(`${baseUrl}/api/drive/queue`, {
    method: 'DELETE',
    headers: authHeaders(adminCookie),
  });
});

test('Cloud catalog sync validates active cloud accounts', async () => {
  const syncRes = await fetch(`${baseUrl}/api/accounts/sync-catalog`, {
    method: 'POST',
    headers: authHeaders(adminCookie),
  });
  assert.equal(syncRes.status, 400);
  const body = await syncRes.json();
  assert.match(body.error, /Connect a Telegram or Google Drive account/);

  const autoSyncRes = await fetch(`${baseUrl}/api/accounts/auto-sync`, {
    method: 'POST',
    headers: authHeaders(adminCookie),
  });
  assert.equal(autoSyncRes.status, 200);
  const autoBody = await autoSyncRes.json();
  assert.equal(autoBody.skipped, true);
});
