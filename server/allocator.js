/**
 * Selects the best active storage account belonging to `userId` for a file of `fileSize` bytes.
 * Supports Google Drive (15 GB pooled), Telegram (Unlimited total, 2 GB / 4 GB per-file limit),
 * and Local Dev Nodes.
 */
export async function selectTargetAccount(
  db,
  userId,
  fileSize,
  { reserveBytes = 0, preferredProvider = 'auto' } = {}
) {
  const activeAccounts = await db.all(
    `SELECT * FROM accounts
     WHERE user_id = ? AND status = 'active'
     ORDER BY quota_free DESC`,
    [userId]
  );

  if (activeAccounts.length === 0) {
    const err = new Error(
      'No active storage drives connected. Connect a Telegram or Google Drive account first.'
    );
    err.statusCode = 400;
    throw err;
  }

  const needed = Number(fileSize) + Number(reserveBytes);
  const telegramAccounts = activeAccounts.filter((a) => a.provider === 'telegram');
  const googleAccounts = activeAccounts.filter((a) => a.provider === 'google');
  const simAccounts = activeAccounts.filter((a) => a.provider === 'local_sim');

  let orderedGroups;
  if (preferredProvider === 'telegram') {
    orderedGroups = [telegramAccounts, googleAccounts, simAccounts];
  } else if (preferredProvider === 'google') {
    orderedGroups = [googleAccounts, telegramAccounts, simAccounts];
  } else {
    // 'auto': prefer Google & Telegram real providers over local_sim, choosing whichever fits
    // (if Telegram fits <= 2 GB and user connected Telegram, or Google has more room, pick cleanly)
    const realAccounts = [...telegramAccounts, ...googleAccounts];
    orderedGroups = realAccounts.length > 0 ? [realAccounts, simAccounts] : [simAccounts];
  }

  for (const group of orderedGroups) {
    const sorted = [...group].sort((a, b) => Number(b.quota_free) - Number(a.quota_free));
    const match = sorted.find((acc) => Number(acc.quota_free) >= needed);
    if (match) return match;
  }

  const maxFree = Math.max(...activeAccounts.map((a) => Number(a.quota_free || 0)));
  const err = new Error(
    `No connected node can hold this file (${formatBytesSimple(
      fileSize
    )}). Largest single-file capacity available is ${formatBytesSimple(maxFree)}.`
  );
  err.statusCode = 507;
  throw err;
}

/**
 * Adjusts cached account quota locally immediately after upload/delete.
 * For Telegram (unlimited pool), tracks `quota_used` while keeping per-file limit in `quota_free`.
 */
export async function adjustAccountQuotaOptimistic(db, accountId, deltaUsedBytes) {
  const acc = await db.get('SELECT provider, quota_total, quota_used FROM accounts WHERE id = ?', [
    accountId,
  ]);
  if (!acc) return;

  const newUsed = Math.max(0, Number(acc.quota_used) + Number(deltaUsedBytes));
  if (acc.provider === 'telegram') {
    await db.run('UPDATE accounts SET quota_used = ? WHERE id = ?', [newUsed, accountId]);
    return;
  }

  const newFree = Math.max(0, Number(acc.quota_total) - newUsed);
  await db.run('UPDATE accounts SET quota_used = ?, quota_free = ? WHERE id = ?', [
    newUsed,
    newFree,
    accountId,
  ]);
}

/**
 * Computes aggregated pool statistics scoped to `userId`.
 */
export async function getPoolSummary(db, userId) {
  const accounts = await db.all(
    `SELECT id, provider, email, display_name, avatar_url, quota_total, quota_used, quota_free, status, last_error, last_synced_at, created_at
     FROM accounts
     WHERE user_id = ?
     ORDER BY created_at ASC`,
    [userId]
  );

  const fileStats = await db.get(
    `SELECT
       SUM(CASE WHEN trashed_at IS NULL THEN 1 ELSE 0 END) AS filecount,
       SUM(CASE WHEN trashed_at IS NOT NULL THEN 1 ELSE 0 END) AS trashedcount,
       COALESCE(SUM(size), 0) AS poolfilessize
     FROM files
     WHERE user_id = ?`,
    [userId]
  );
  const folderStats = await db.get(
    'SELECT COUNT(*) AS foldercount FROM folders WHERE user_id = ? AND trashed_at IS NULL',
    [userId]
  );

  const finiteAccounts = accounts.filter((a) => a.provider !== 'telegram');
  const telegramAccounts = accounts.filter((a) => a.provider === 'telegram');

  const totalBytes = finiteAccounts.reduce((sum, a) => sum + Number(a.quota_total || 0), 0);
  const usedBytes = accounts.reduce((sum, a) => sum + Number(a.quota_used || 0), 0);
  const freeBytes = finiteAccounts.reduce((sum, a) => sum + Number(a.quota_free || 0), 0);

  return {
    totalBytes,
    usedBytes,
    freeBytes,
    hasUnlimitedTelegram: telegramAccounts.length > 0,
    accountCount: accounts.length,
    activeCount: accounts.filter((a) => a.status === 'active').length,
    googleCount: accounts.filter((a) => a.provider === 'google').length,
    telegramCount: telegramAccounts.length,
    simCount: accounts.filter((a) => a.provider === 'local_sim').length,
    fileCount: Number(fileStats?.filecount ?? fileStats?.fileCount ?? 0),
    trashedCount: Number(fileStats?.trashedcount ?? fileStats?.trashedCount ?? 0),
    folderCount: Number(folderStats?.foldercount ?? folderStats?.folderCount ?? 0),
    poolFilesSize: Number(fileStats?.poolfilessize ?? fileStats?.poolFilesSize ?? 0),
    accounts,
  };
}

function formatBytesSimple(bytes) {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / 1024 ** i).toFixed(2)} ${units[i]}`;
}
