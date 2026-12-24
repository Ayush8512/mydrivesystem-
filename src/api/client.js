async function request(url, options = {}) {
  const res = await fetch(url, {
    headers: {
      ...(options.body && !(options.body instanceof FormData)
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...options.headers,
    },
    ...options,
  });

  const isJson = res.headers.get('content-type')?.includes('application/json');
  const data = isJson ? await res.json() : null;

  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }

  return data;
}

export const api = {
  getMe: () => request('/api/auth/me'),
  login: (payload) =>
    request('/api/auth/login', { method: 'POST', body: JSON.stringify(payload) }),
  register: (payload) =>
    request('/api/auth/register', { method: 'POST', body: JSON.stringify(payload) }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  desktopAutoLogin: () => request('/api/auth/desktop-auto', { method: 'POST' }),
  createPairCode: () => request('/api/auth/pair-code', { method: 'POST' }),

  getOverview: () => request('/api/overview'),
  getSettings: () => request('/api/settings'),
  saveSettings: (payload) =>
    request('/api/settings', { method: 'PUT', body: JSON.stringify(payload) }),
  getGoogleAuthUrl: () => request('/api/accounts/google/auth-url'),
  sendTelegramCode: (phoneNumber) =>
    request('/api/accounts/telegram/send-code', {
      method: 'POST',
      body: JSON.stringify({ phoneNumber }),
    }),
  verifyTelegramLogin: (payload) =>
    request('/api/accounts/telegram/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  createSimNodes: (count = 1, quotaGb = 15) =>
    request('/api/accounts/sim', {
      method: 'POST',
      body: JSON.stringify({ count, quotaGb }),
    }),
  syncAllAccounts: () => request('/api/accounts/sync-all', { method: 'POST' }),
  syncAccount: (id) => request(`/api/accounts/${id}/sync`, { method: 'POST' }),
  backupToCloud: () => request('/api/accounts/backup-cloud', { method: 'POST' }),
  syncCatalog: () => request('/api/accounts/sync-catalog', { method: 'POST' }),
  autoSyncCatalog: () => request('/api/accounts/auto-sync', { method: 'POST' }),
  recoverAccount: (id) => request(`/api/accounts/${id}/recover`, { method: 'POST' }),
  deleteAccount: (id, force = false) =>
    request(`/api/accounts/${id}${force ? '?force=true' : ''}`, { method: 'DELETE' }),

  getItems: ({ folderId, search, accountId, view } = {}) => {
    const params = new URLSearchParams();
    if (view) params.set('view', view);
    if (folderId) params.set('folderId', folderId);
    if (search) params.set('search', search);
    if (accountId) params.set('accountId', accountId);
    const qs = params.toString();
    return request(`/api/drive/items${qs ? `?${qs}` : ''}`);
  },
  getFolderTree: () => request('/api/drive/folders/tree'),
  createFolder: (name, parentId = null, createTelegramChannel = false) =>
    request('/api/drive/folders', {
      method: 'POST',
      body: JSON.stringify({ name, parentId, createTelegramChannel }),
    }),
  updateFolder: (id, updates) =>
    request(`/api/drive/folders/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    }),
  restoreFolder: (id) => request(`/api/drive/folders/${id}/restore`, { method: 'POST' }),
  deleteFolder: (id, permanent = false) =>
    request(`/api/drive/folders/${id}${permanent ? '?permanent=true' : ''}`, {
      method: 'DELETE',
    }),
  updateFile: (id, updates) =>
    request(`/api/drive/files/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    }),
  restoreFile: (id) => request(`/api/drive/files/${id}/restore`, { method: 'POST' }),
  deleteFile: (id, permanent = false) =>
    request(`/api/drive/files/${id}${permanent ? '?permanent=true' : ''}`, {
      method: 'DELETE',
    }),
  bulkDeleteFiles: (ids, permanent = false) =>
    request('/api/drive/files/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ ids, permanent }),
    }),
  emptyTrash: () => request('/api/drive/trash', { method: 'DELETE' }),

  uploadFile: (file, folderId, onProgress, onXhr, relativePath = '') =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      if (onXhr) onXhr(xhr);
      const formData = new FormData();
      if (folderId) formData.append('folderId', folderId);
      if (relativePath) formData.append('relativePath', relativePath);
      formData.append('file', file);

      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) {
          onProgress({
            percent: Math.round((e.loaded / e.total) * 100),
            loaded: e.loaded,
            total: e.total,
          });
        }
      };
      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(data);
          } else {
            reject(new Error(data.error || `Upload failed (${xhr.status})`));
          }
        } catch {
          reject(new Error(`Upload failed (${xhr.status})`));
        }
      };
      xhr.onabort = () => reject(new Error('Upload cancelled'));
      xhr.onerror = () => reject(new Error('Network error during upload'));
      xhr.open('POST', '/api/drive/upload?async=true');
      xhr.send(formData);
    }),

  getUploadQueue: () => request('/api/drive/queue'),
  pauseUploadJob: (id) => request(`/api/drive/queue/${id}/pause`, { method: 'POST' }),
  resumeUploadJob: (id) => request(`/api/drive/queue/${id}/resume`, { method: 'POST' }),
  pauseAllUploads: () => request('/api/drive/queue/pause-all', { method: 'POST' }),
  resumeAllUploads: () => request('/api/drive/queue/resume-all', { method: 'POST' }),
  retryUploadJob: (id) => request(`/api/drive/queue/${id}/retry`, { method: 'POST' }),
  retryFailedUploads: () => request('/api/drive/queue/retry-failed', { method: 'POST' }),
  cancelUploadJob: (id) => request(`/api/drive/queue/${id}`, { method: 'DELETE' }),
  cancelPendingUploads: () => request('/api/drive/queue/cancel-pending', { method: 'POST' }),
  clearUploadQueue: () => request('/api/drive/queue', { method: 'DELETE' }),

  getSyncStatus: () => request('/api/sync/status'),
  saveSyncSettings: (payload) =>
    request('/api/sync/settings', { method: 'PUT', body: JSON.stringify(payload) }),
  runSyncNow: () => request('/api/sync/run', { method: 'POST' }),
  mountDrive: () => request('/api/sync/mount', { method: 'POST' }),
  unmountDrive: () => request('/api/sync/unmount', { method: 'POST' }),
  openSyncFolder: () => request('/api/sync/open-folder', { method: 'POST' }),
};
