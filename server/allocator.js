/**
 * Selects the best active storage account belonging to `userId` for a file of `fileSize` bytes
 * using a Most-Free-Space (MFS) policy.
 */
export async function selectTargetAccount(db, userId, fileSize, { reserveBytes = 0 } = {}) {
  const activeAccounts = await db.all(
    `SELECT * FROM accounts
     WHERE user_id = ? AND status = 'active'
     ORDER BY
       CASE WHEN provider = 'google' THEN 0 ELSE 1 END ASC,
       quota_free DESC`,
    [userId]
  );

  if (activeAccounts.length === 0) {
    const err = new Error(
      'No active storage drives connected. Connect a Google Drive account first.'
    );
    err.statusCode = 400;
    throw err;
  }

  const googleAccounts = activeAccounts.filter((a) => a.provider === 'google');
  const candidates = googleAccounts.length > 0 ? googleAccounts : activeAccounts;

  const sorted = [...candidates].sort((a, b) => Number(b.quota_free) - Number(a.quota_free));
  const needed = Number(fileSize) + Number(reserveBytes);
  const chosen = sorted.find((acc) => Number(acc.quota_free) >= needed);

  if (!chosen) {
    const maxFree = Number(sorted[0]?.quota_free || 0);
    const err = new Error(
      `Insufficient space on any single node for this file (${formatBytesSimple(
        fileSize
      )}). Largest free space on one node is ${formatBytesSimple(maxFree)}.`
    );
    err.statusCode = 507;
    throw err;
  }

  return chosen;
}

/**
 * Adjusts cached account quota locally immediately after upload/delete.
 */
export async function adjustAccountQuotaOptimistic(db, accountId, deltaUsedBytes) {
  const acc = await db.get('SELECT quota_total, quota_used FROM accounts WHERE id = ?', [
    accountId,
  ]);
  if (!acc) return;

  const newUsed = Math.max(0, Number(acc.quota_used) + Number(deltaUsedBytes));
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

  const totalBytes = accounts.reduce((sum, a) => sum + Number(a.quota_total || 0), 0);
  const usedBytes = accounts.reduce((sum, a) => sum + Number(a.quota_used || 0), 0);
  const freeBytes = accounts.reduce((sum, a) => sum + Number(a.quota_free || 0), 0);

  return {
    totalBytes,
    usedBytes,
    freeBytes,
    accountCount: accounts.length,
    activeCount: accounts.filter((a) => a.status === 'active').length,
    googleCount: accounts.filter((a) => a.provider === 'google').length,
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
