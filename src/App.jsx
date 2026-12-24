import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Cloud,
  FolderOpen,
  HardDrive,
  Laptop,
  LogOut,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Server,
  Settings,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { api } from './api/client.js';
import { formatBytes, formatDuration, formatSpeed } from './utils/format.js';
import { AuthScreen } from './components/AuthScreen.jsx';
import { ExplorerView } from './components/ExplorerView.jsx';
import { NodesView } from './components/NodesView.jsx';
import { SettingsView } from './components/SettingsView.jsx';
import { DesktopSyncView } from './components/DesktopSyncView.jsx';
import {
  FileDetailsModal,
  MoveModal,
  PreviewModal,
  PromptModal,
  TelegramLoginModal,
} from './components/Modals.jsx';

export function App() {
  const [authState, setAuthState] = useState({
    loading: true,
    user: null,
    hasAnyUser: true,
    desktopAvailable: true,
    dbDialect: 'sqlite',
  });
  const [tab, setTab] = useState('files');
  const [pool, setPool] = useState({
    totalBytes: 0,
    usedBytes: 0,
    freeBytes: 0,
    accountCount: 0,
    googleCount: 0,
    simCount: 0,
    fileCount: 0,
    trashedCount: 0,
    accounts: [],
  });
  const [settings, setSettings] = useState(null);
  const [syncStatus, setSyncStatus] = useState(null);
  const [items, setItems] = useState({ currentFolder: null, breadcrumbs: [], folders: [], files: [] });
  const [folderTree, setFolderTree] = useState([]);
  const [folderId, setFolderId] = useState(null);
  const [search, setSearch] = useState('');
  const [accountFilter, setAccountFilter] = useState('');
  const [loadingItems, setLoadingItems] = useState(false);

  const [uploads, setUploads] = useState([]);
  const [queueJobs, setQueueJobs] = useState([]);
  const [queueSummary, setQueueSummary] = useState(null);
  const [uploadTrayCollapsed, setUploadTrayCollapsed] = useState(false);
  const [toasts, setToasts] = useState([]);
  const seenDoneJobsRef = useRef(new Set());

  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState(null);
  const [moveTarget, setMoveTarget] = useState(null);
  const [previewState, setPreviewState] = useState(null);
  const [detailsFile, setDetailsFile] = useState(null);
  const [telegramModalOpen, setTelegramModalOpen] = useState(false);
  const sidebarFileRef = useRef(null);
  const xhrMapRef = useRef(new Map());

  const isExplorerTab = tab === 'files' || tab === 'recent' || tab === 'starred' || tab === 'trash';
  const explorerView =
    tab === 'recent' ? 'recent' : tab === 'starred' ? 'starred' : tab === 'trash' ? 'trash' : 'pool';

  const notify = useCallback((message, type = 'info') => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const checkSession = useCallback(async () => {
    try {
      const me = await api.getMe();
      if (me.desktopAvailable && (!me.user || me.user.role !== 'admin')) {
        const auto = await api.desktopAutoLogin();
        setAuthState({
          loading: false,
          user: auto.user,
          hasAnyUser: true,
          desktopAvailable: auto.desktopAvailable,
          dbDialect: me.dbDialect || 'sqlite',
        });
        return;
      }
      setAuthState({
        loading: false,
        user: me.user,
        hasAnyUser: me.hasAnyUser,
        desktopAvailable: me.desktopAvailable,
        dbDialect: me.dbDialect || 'sqlite',
      });
    } catch {
      setAuthState((prev) => ({ ...prev, loading: false }));
    }
  }, []);

  useEffect(() => {
    checkSession();
  }, [checkSession]);

  const refreshOverview = useCallback(async () => {
    if (!authState.user) return;
    const data = await api.getOverview();
    setPool(data);
  }, [authState.user]);

  const refreshSettings = useCallback(async () => {
    if (!authState.user) return;
    const data = await api.getSettings();
    setSettings(data);
  }, [authState.user]);

  const refreshSyncStatus = useCallback(async () => {
    if (!authState.user || !authState.desktopAvailable) return;
    const data = await api.getSyncStatus();
    setSyncStatus(data);
  }, [authState.user, authState.desktopAvailable]);

  const refreshItems = useCallback(async () => {
    if (!authState.user || !isExplorerTab) return;
    setLoadingItems(true);
    try {
      const data = await api.getItems({
        view: explorerView,
        folderId: explorerView !== 'pool' || search || accountFilter ? null : folderId,
        search: explorerView === 'pool' ? search : '',
        accountId: explorerView === 'pool' ? accountFilter : '',
      });
      setItems(data);
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setLoadingItems(false);
    }
  }, [authState.user, isExplorerTab, explorerView, folderId, search, accountFilter, notify]);

  const refreshUploadQueue = useCallback(async () => {
    if (!authState.user) return;
    const { summary = null, jobs = [] } = await api.getUploadQueue();
    let newlyCompleted = false;
    for (const job of jobs) {
      if (job.status === 'done' && !seenDoneJobsRef.current.has(job.id)) {
        seenDoneJobsRef.current.add(job.id);
        newlyCompleted = true;
      }
    }
    setQueueSummary(summary);
    setQueueJobs(jobs);
    if (newlyCompleted) {
      refreshOverview().catch(() => {});
      refreshItems();
    }
  }, [authState.user, refreshOverview, refreshItems]);

  useEffect(() => {
    if (!authState.user) return;
    refreshOverview().catch((e) => notify(e.message, 'error'));
    refreshSettings().catch((e) => notify(e.message, 'error'));
    refreshSyncStatus().catch(() => {});
    api.getUploadQueue()
      .then(({ summary = null, jobs = [] }) => {
        for (const j of jobs) {
          if (j.status === 'done') seenDoneJobsRef.current.add(j.id);
        }
        setQueueSummary(summary);
        setQueueJobs(jobs);
      })
      .catch(() => {});

    const runQuietAutoSync = () => {
      api.autoSyncCatalog()
        .then((res) => {
          if (
            res &&
            !res.skipped &&
            (res.recoveredFiles > 0 || res.recoveredFolders > 0 || res.removedFiles > 0)
          ) {
            if (res.pool) setPool(res.pool);
            refreshItems();
          }
        })
        .catch(() => {});
    };
    runQuietAutoSync();
    const autoSyncTimer = setInterval(runQuietAutoSync, 90000);
    return () => clearInterval(autoSyncTimer);
  }, [authState.user, refreshOverview, refreshSettings, refreshSyncStatus, refreshItems, notify]);

  const hasActiveQueueJobs =
    (queueSummary && (queueSummary.uploadingCount > 0 || queueSummary.queuedCount > 0)) ||
    queueJobs.some((j) => j.status === 'queued' || j.status === 'uploading');

  useEffect(() => {
    if (!authState.user || !hasActiveQueueJobs) return;
    const timer = setInterval(() => {
      refreshUploadQueue().catch(() => {});
    }, 800);
    return () => clearInterval(timer);
  }, [authState.user, hasActiveQueueJobs, refreshUploadQueue]);

  useEffect(() => {
    refreshItems();
  }, [refreshItems]);

  useEffect(() => {
    if (!authState.user || !authState.desktopAvailable) return;
    if (tab !== 'sync' && !syncStatus?.enabled) return;
    const timer = setInterval(() => {
      refreshSyncStatus().catch(() => {});
    }, 4000);
    return () => clearInterval(timer);
  }, [authState.user, authState.desktopAvailable, tab, syncStatus?.enabled, refreshSyncStatus]);

  useEffect(() => {
    function onDownloadEvent(event) {
      const { fileName, state } = event.detail || {};
      if (!fileName) return;
      if (state === 'started') {
        notify(`Downloading "${fileName}" to Downloads...`, 'info');
      } else if (state === 'completed') {
        notify(`Saved "${fileName}" to Downloads folder`, 'success');
      } else if (state === 'interrupted') {
        notify(`Download interrupted for "${fileName}"`, 'error');
      }
    }
    window.addEventListener('unidrive-download', onDownloadEvent);
    return () => window.removeEventListener('unidrive-download', onDownloadEvent);
  }, [notify]);

  useEffect(() => {
    function onOAuthMessage(event) {
      if (event.data?.type !== 'unidrive-oauth') return;
      if (event.data.success) {
        notify(event.data.message || 'Google Drive connected!', 'success');
        refreshOverview();
        refreshItems();
      } else {
        notify(event.data.message || 'Google Drive connection failed.', 'error');
      }
    }
    window.addEventListener('message', onOAuthMessage);
    return () => window.removeEventListener('message', onOAuthMessage);
  }, [notify, refreshOverview, refreshItems]);

  async function handleAuth(mode, payload) {
    const res = mode === 'login' ? await api.login(payload) : await api.register(payload);
    setAuthState((prev) => ({
      ...prev,
      loading: false,
      user: res.user,
      hasAnyUser: true,
      desktopAvailable: res.desktopAvailable,
    }));
    setTab('files');
    setFolderId(null);
  }

  async function handleLogout() {
    await api.logout();
    setAuthState((prev) => ({ ...prev, user: null }));
    setPool({
      totalBytes: 0,
      usedBytes: 0,
      freeBytes: 0,
      accountCount: 0,
      googleCount: 0,
      simCount: 0,
      fileCount: 0,
      trashedCount: 0,
      accounts: [],
    });
    setItems({ currentFolder: null, breadcrumbs: [], folders: [], files: [] });
  }

  async function handleConnectGoogle() {
    if (!settings?.isConfigured) {
      setTab('settings');
      notify(
        settings?.isAdmin === false
          ? 'Ask the workspace admin to configure Google OAuth first.'
          : 'Save your Google OAuth Client ID & Secret first.',
        'info'
      );
      return;
    }
    try {
      const { url } = await api.getGoogleAuthUrl();
      window.open(url, 'unidrive_oauth', 'width=540,height=680');
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function handleAddSimNodes(count) {
    try {
      const res = await api.createSimNodes(count, 15);
      setPool(res.pool);
      notify(`Added ${count} × 15 GB local test node(s).`, 'success');
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function handleSyncAll() {
    try {
      const res = await api.syncAllAccounts();
      setPool(res.pool);
      const failed = res.results.filter((r) => !r.ok);
      if (failed.length > 0) {
        notify(`Synced with ${failed.length} error(s). Check drive cards.`, 'error');
      } else {
        notify('All drive quotas synced.', 'success');
      }
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function handleSyncOne(id) {
    try {
      const res = await api.syncAccount(id);
      setPool(res.pool);
      notify('Drive quota synced.', 'success');
    } catch (err) {
      notify(err.message, 'error');
      refreshOverview();
    }
  }

  async function handleDeleteAccount(acc) {
    try {
      const res = await api.deleteAccount(acc.id, false);
      setPool(res.pool);
      if (accountFilter === acc.id) setAccountFilter('');
      notify(`Disconnected ${acc.email}`, 'success');
    } catch (err) {
      if (err.status === 409) {
        const confirmed = window.confirm(
          `${err.message}\n\nClick OK to disconnect this drive and clear its file references from the pool.`
        );
        if (confirmed) {
          const res = await api.deleteAccount(acc.id, true);
          setPool(res.pool);
          if (accountFilter === acc.id) setAccountFilter('');
          await refreshItems();
          notify(`Disconnected ${acc.email}`, 'success');
        }
      } else {
        notify(err.message, 'error');
      }
    }
  }

  async function handleUploadFiles(entries) {
    const maxBytes = settings?.maxFileSizeBytes || 5 * 1024 * 1024 * 1024;
    const maxGb = settings?.maxFileSizeGb || 5;

    for (const entry of entries) {
      const file = entry.file || entry;
      const relativePath = entry.relativePath || '';

      if (file.size > maxBytes) {
        notify(
          `"${file.name}" (${formatBytes(file.size)}) exceeds the ${maxGb} GB max file limit.`,
          'error'
        );
        continue;
      }

      const jobId = `${Date.now()}-${Math.random()}`;
      setUploads((prev) => [
        ...prev,
        {
          id: jobId,
          name: relativePath || file.name,
          progress: 0,
          loaded: 0,
          total: file.size,
          status: 'uploading',
          nodeEmail: null,
        },
      ]);

      try {
        const res = await api.uploadFile(
          file,
          folderId,
          (info) => {
            const pct = typeof info === 'number' ? info : info.percent;
            const loaded = typeof info === 'object' ? info.loaded : 0;
            const total = typeof info === 'object' ? info.total : file.size;
            setUploads((prev) =>
              prev.map((u) => (u.id === jobId ? { ...u, progress: pct, loaded, total } : u))
            );
          },
          (xhr) => {
            xhrMapRef.current.set(jobId, xhr);
          },
          relativePath
        );
        xhrMapRef.current.delete(jobId);
        // Remove temporary staging indicator once handed off to persistent server queue
        setUploads((prev) => prev.filter((u) => u.id !== jobId));
        if (res.job) {
          refreshUploadQueue().catch(() => {});
        } else if (res.file) {
          notify(`Uploaded "${file.name}" → ${res.file.account_email}`, 'success');
          refreshOverview();
          refreshItems();
        }
      } catch (err) {
        xhrMapRef.current.delete(jobId);
        setUploads((prev) =>
          prev.map((u) =>
            u.id === jobId ? { ...u, status: 'error', error: err.message } : u
          )
        );
        notify(err.message, 'error');
      }
    }
  }

  function handleCancelUpload(jobId) {
    const xhr = xhrMapRef.current.get(jobId);
    if (xhr) {
      xhr.abort();
      xhrMapRef.current.delete(jobId);
    }
  }

  async function openMoveModal(item, kind) {
    try {
      const { folders } = await api.getFolderTree();
      setFolderTree(folders);
      setMoveTarget({
        kind,
        id: item.id,
        name: item.name,
        currentParentId: kind === 'folder' ? item.parent_id : item.folder_id,
        excludeFolderId: kind === 'folder' ? item.id : null,
      });
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function openBulkMoveModal(fileIds, onDone) {
    try {
      const { folders } = await api.getFolderTree();
      setFolderTree(folders);
      setMoveTarget({
        kind: 'bulk-files',
        ids: fileIds,
        name: `${fileIds.length} selected file(s)`,
        currentParentId: folderId || '',
        excludeFolderId: null,
        onDone,
      });
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function handleMoveFilesToFolder(fileIds, targetFolderId, onDone) {
    try {
      for (const id of fileIds) {
        await api.updateFile(id, { folderId: targetFolderId || null });
      }
      if (onDone) onDone();
      notify(`Moved ${fileIds.length} file(s)`, 'success');
      refreshItems();
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function handleBulkTrashFiles(fileIds, onDone) {
    try {
      await api.bulkDeleteFiles(fileIds, false);
      notify(`Moved ${fileIds.length} file(s) to Trash`, 'success');
      if (onDone) onDone();
      refreshOverview();
      refreshItems();
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function handleBulkDeletePermanent(fileIds, onDone) {
    if (
      !window.confirm(
        `Permanently delete ${fileIds.length} selected file(s) from UniDrive AND Telegram / Google Drive? This cannot be undone.`
      )
    ) {
      return;
    }
    try {
      const res = await api.bulkDeleteFiles(fileIds, true);
      const count = res?.deletedCount ?? fileIds.length;
      notify(`Deleted ${count} file(s) permanently from UniDrive & Cloud`, 'success');
      if (onDone) onDone();
      refreshOverview();
      refreshItems();
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function handleDeleteFolder(folder, permanent = false) {
    if (
      permanent &&
      !window.confirm(
        `Permanently delete "${folder.name}" and ALL files inside from UniDrive AND Telegram / Google Drive?`
      )
    ) {
      return;
    }
    try {
      const res = await api.deleteFolder(folder.id, permanent);
      notify(
        permanent
          ? `Deleted "${folder.name}" & ${res?.deletedFilesCount || 0} file(s) from UniDrive & Cloud`
          : `Moved "${folder.name}" to Trash`,
        'success'
      );
      refreshOverview();
      refreshItems();
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function handleDeleteFile(file, permanent = false) {
    if (
      permanent &&
      !window.confirm(
        `Permanently delete "${file.name}" from UniDrive AND ${file.account_email || 'cloud'}?`
      )
    ) {
      return;
    }
    try {
      await api.deleteFile(file.id, permanent);
      notify(
        permanent ? `Deleted "${file.name}" from UniDrive & Cloud` : `Moved "${file.name}" to Trash`,
        'success'
      );
      refreshOverview();
      refreshItems();
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  if (authState.loading) {
    return (
      <div className="auth-shell">
        <p className="muted">Loading UniDrive...</p>
      </div>
    );
  }

  if (!authState.user) {
    return (
      <AuthScreen
        hasAnyUser={authState.hasAnyUser}
        desktopAvailable={authState.desktopAvailable}
        onAuthenticated={handleAuth}
      />
    );
  }

  const usedPct =
    pool.totalBytes > 0 ? Math.min(100, (pool.usedBytes / pool.totalBytes) * 100) : 0;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">
            <Cloud size={21} />
          </div>
          <div>
            <div className="brand-name">UniDrive</div>
            <div className="brand-sub">Unified Cloud Pool</div>
          </div>
        </div>

        <button
          className="new-cta-btn"
          onClick={() => {
            if (pool.accountCount === 0) {
              setTab('nodes');
              notify('Connect a Google Drive account first.', 'info');
            } else {
              setTab('files');
              sidebarFileRef.current?.click();
            }
          }}
        >
          <Plus size={19} />
          <span>New Upload</span>
        </button>
        <input
          ref={sidebarFileRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const picked = Array.from(e.target.files || []);
            if (picked.length > 0) {
              handleUploadFiles(picked.map((file) => ({ file, relativePath: '' })));
            }
            e.target.value = '';
          }}
        />

        <nav className="nav-list">
          <button
            className={`nav-item ${tab === 'files' ? 'active' : ''}`}
            onClick={() => setTab('files')}
          >
            <FolderOpen size={18} />
            <span>My Drive Pool</span>
          </button>
          <button
            className={`nav-item ${tab === 'recent' ? 'active' : ''}`}
            onClick={() => setTab('recent')}
          >
            <Clock size={18} />
            <span>Recent</span>
          </button>
          <button
            className={`nav-item ${tab === 'starred' ? 'active' : ''}`}
            onClick={() => setTab('starred')}
          >
            <Star size={18} />
            <span>Starred</span>
          </button>
          <button
            className={`nav-item ${tab === 'trash' ? 'active' : ''}`}
            onClick={() => setTab('trash')}
          >
            <Trash2 size={18} />
            <span>Trash</span>
            {pool.trashedCount > 0 && <span className="nav-badge">{pool.trashedCount}</span>}
          </button>

          <div className="nav-divider" />

          {authState.desktopAvailable && (
            <button
              className={`nav-item ${tab === 'sync' ? 'active' : ''}`}
              onClick={() => setTab('sync')}
            >
              <Laptop size={18} />
              <span>Desktop Sync</span>
              {syncStatus?.isMounted && (
                <span className="nav-badge">{syncStatus.driveLetter}</span>
              )}
            </button>
          )}
          <button
            className={`nav-item ${tab === 'nodes' ? 'active' : ''}`}
            onClick={() => setTab('nodes')}
          >
            <Server size={18} />
            <span>Connected Drives</span>
            <span className="nav-badge">{pool.accountCount}</span>
          </button>
          <button
            className={`nav-item ${tab === 'settings' ? 'active' : ''}`}
            onClick={() => setTab('settings')}
          >
            <Settings size={18} />
            <span>OAuth Setup</span>
          </button>
        </nav>

        <div className="sidebar-storage">
          <div className="storage-head">
            <HardDrive size={15} />
            <span>Storage</span>
          </div>
          <div className="meter-track">
            <div
              className="meter-fill"
              style={{ width: pool.hasUnlimitedTelegram ? '35%' : `${usedPct}%` }}
            />
          </div>
          <div className="storage-figures">
            <strong>{formatBytes(pool.usedBytes)}</strong> used
            {pool.hasUnlimitedTelegram
              ? ' (Unlimited Telegram)'
              : ` of ${formatBytes(pool.totalBytes)}`}
          </div>
          <div className="muted-sm">
            {pool.accountCount} account{pool.accountCount === 1 ? '' : 's'} connected
          </div>
          <button
            className="sidebar-cta-link"
            onClick={() => setTelegramModalOpen(true)}
          >
            + Connect Telegram
          </button>
          <button
            className="sidebar-cta-link"
            style={{ marginTop: 6 }}
            onClick={handleConnectGoogle}
          >
            + Connect Google Drive
          </button>
        </div>

        <div className="user-pill-footer">
          <div style={{ minWidth: 0 }}>
            <div className="truncate" style={{ fontWeight: 600, fontSize: '0.84rem' }}>
              {authState.user.name}
            </div>
            <div className="truncate muted-xs">
              {authState.desktopAvailable ? 'Telegram & Drive Workspace' : authState.user.email}
            </div>
          </div>
          {!authState.desktopAvailable && (
            <button className="icon-btn" title="Sign out" onClick={handleLogout}>
              <LogOut size={16} />
            </button>
          )}
        </div>
      </aside>

      <main className="main-content">
        <div className="workspace-sheet">
          <header className="top-bar">
            <div>
              <h1>
                {tab === 'files' && 'My Drive Pool'}
                {tab === 'recent' && 'Recent Files'}
                {tab === 'starred' && 'Starred'}
                {tab === 'trash' && 'Trash'}
                {tab === 'sync' && 'Drive for Desktop (Mirror & Mount)'}
                {tab === 'nodes' && 'Connected Drives & Partitions'}
                {tab === 'settings' && 'Google OAuth & Settings'}
              </h1>
              <p className="muted-sm">
                {tab === 'files' &&
                  `${pool.fileCount} files across ${pool.accountCount} Google Drive pool (${formatBytes(
                    pool.totalBytes
                  )} total)`}
                {tab === 'recent' && 'Most recently uploaded or modified files across all drives'}
                {tab === 'starred' && 'Quick access to your starred files and folders'}
                {tab === 'trash' && 'Restore deleted items or permanently free up Google Drive space'}
                {tab === 'sync' &&
                  'Sync a Windows folder & mount your pool as a real drive letter (e.g. U:\\) in File Explorer'}
                {tab === 'nodes' &&
                  'Connect multiple 15 GB Gmail accounts to merge them into one storage pool'}
                {tab === 'settings' &&
                  'Configure Google OAuth credentials, 5 GB upload cap, and database backups'}
              </p>
            </div>
          </header>

          {isExplorerTab && (
            <ExplorerView
              view={explorerView}
              items={items}
              accounts={pool.accounts}
              folderId={folderId}
              search={search}
              accountFilter={accountFilter}
              maxFileSizeGb={settings?.maxFileSizeGb || 5}
              loading={loadingItems}
              onNavigateFolder={(id) => {
                setSearch('');
                setTab('files');
                setFolderId(id);
              }}
              onSearchChange={setSearch}
              onAccountFilterChange={setAccountFilter}
              onUploadFiles={handleUploadFiles}
              onOpenNewFolder={() => setNewFolderOpen(true)}
              onRenameFolder={(folder) =>
                setRenameTarget({ kind: 'folder', id: folder.id, name: folder.name })
              }
              onMoveFolder={(folder) => openMoveModal(folder, 'folder')}
              onToggleStarFolder={async (folder) => {
                await api.updateFolder(folder.id, { starred: !folder.starred });
                refreshItems();
              }}
              onRestoreFolder={async (folder) => {
                await api.restoreFolder(folder.id);
                notify(`Restored "${folder.name}"`, 'success');
                refreshOverview();
                refreshItems();
              }}
              onDeleteFolder={handleDeleteFolder}
              onPreviewFile={(file, list = []) => setPreviewState({ file, files: list })}
              onInspectFile={setDetailsFile}
              onRenameFile={(file) =>
                setRenameTarget({ kind: 'file', id: file.id, name: file.name })
              }
              onMoveFile={(file) => openMoveModal(file, 'file')}
              onBulkMoveFiles={openBulkMoveModal}
              onMoveFilesToFolder={handleMoveFilesToFolder}
              onBulkTrashFiles={handleBulkTrashFiles}
              onBulkDeleteFiles={handleBulkDeletePermanent}
              onCopyText={(txt) => {
                navigator.clipboard.writeText(txt);
                notify(`Copied "${txt}"`, 'success');
              }}
              onToggleStarFile={async (file) => {
                await api.updateFile(file.id, { starred: !file.starred });
                refreshItems();
              }}
              onRestoreFile={async (file) => {
                await api.restoreFile(file.id);
                notify(`Restored "${file.name}"`, 'success');
                refreshOverview();
                refreshItems();
              }}
              onDeleteFile={handleDeleteFile}
              onEmptyTrash={async () => {
                if (
                  !window.confirm(
                    'Permanently delete everything in Trash from UniDrive AND Telegram / Google Drive?'
                  )
                ) {
                  return;
                }
                const res = await api.emptyTrash();
                notify(
                  `Emptied Trash (${res.emptiedFilesCount} file(s) deleted from UniDrive & Cloud)`,
                  'success'
                );
                refreshOverview();
                refreshItems();
              }}
              onGoToNodes={() => setTab('nodes')}
            />
          )}

          {tab === 'sync' && authState.desktopAvailable && (
            <DesktopSyncView
              syncStatus={syncStatus}
              onSaveSyncSettings={async (payload) => {
                const updated = await api.saveSyncSettings(payload);
                setSyncStatus(updated);
                notify('Desktop sync settings updated.', 'success');
              }}
              onRunSyncNow={async () => {
                try {
                  const updated = await api.runSyncNow();
                  setSyncStatus(updated);
                  refreshOverview();
                  refreshItems();
                  notify('Desktop sync completed.', 'success');
                } catch (err) {
                  notify(err.message, 'error');
                  refreshSyncStatus();
                }
              }}
              onMountDrive={async () => {
                try {
                  const updated = await api.mountDrive();
                  setSyncStatus(updated);
                  notify(`Mounted ${updated.driveLetter}\\ in Windows File Explorer!`, 'success');
                } catch (err) {
                  notify(err.message, 'error');
                }
              }}
              onUnmountDrive={async () => {
                try {
                  const updated = await api.unmountDrive();
                  setSyncStatus(updated);
                  notify('Unmounted Windows drive letter.', 'success');
                } catch (err) {
                  notify(err.message, 'error');
                }
              }}
              onOpenFolder={async () => {
                await api.openSyncFolder();
              }}
            />
          )}

          {tab === 'nodes' && (
            <NodesView
              pool={pool}
              oauthConfigured={Boolean(settings?.isConfigured)}
              telegramConfigured={Boolean(settings?.isTelegramConfigured)}
              onConnectGoogle={handleConnectGoogle}
              onConnectTelegram={() => setTelegramModalOpen(true)}
              onSyncAll={handleSyncAll}
              onBackupToCloud={async () => {
                try {
                  const res = await api.backupToCloud();
                  notify(
                    `Backed up ${res.foldersCount} folder(s) & ${res.filesCount} file(s) to ${res.savedTo.join(', ')}`,
                    'success'
                  );
                } catch (err) {
                  notify(err.message, 'error');
                }
              }}
              onSyncCatalog={async () => {
                try {
                  notify('Syncing cloud & mobile catalog...', 'info');
                  const res = await api.syncCatalog();
                  setPool(res.pool);
                  await refreshItems();
                  notify(
                    `Synced! +${res.recoveredFolders} folder(s) & +${res.recoveredFiles} file(s) imported, catalog saved to ${res.savedTo.join(', ')}`,
                    'success'
                  );
                } catch (err) {
                  notify(err.message, 'error');
                }
              }}
              onRecoverAccount={async (acc) => {
                try {
                  notify(`Scanning ${acc.email} for existing UniDrive files...`, 'info');
                  const res = await api.recoverAccount(acc.id);
                  setPool(res.pool);
                  await refreshItems();
                  notify(
                    `Recovered ${res.recoveredFolders} folder(s) & ${res.recoveredFiles} file(s) from ${acc.email}!`,
                    'success'
                  );
                } catch (err) {
                  notify(err.message, 'error');
                }
              }}
              onSyncOne={handleSyncOne}
              onDeleteAccount={handleDeleteAccount}
              onViewNodeFiles={(id) => {
                setAccountFilter(id);
                setTab('files');
              }}
              onGoToSettings={() => setTab('settings')}
            />
          )}

          {tab === 'settings' && (
            <SettingsView
              settings={settings}
              dbDialect={authState.dbDialect}
              onAddSimNode={handleAddSimNodes}
              onSave={async (payload) => {
                const updated = await api.saveSettings(payload);
                setSettings(updated);
                notify('Settings saved!', 'success');
              }}
            />
          )}
        </div>
      </main>

      {(uploads.length > 0 || queueJobs.length > 0) && (() => {
        const s = queueSummary || {
          totalCount: queueJobs.length,
          doneCount: queueJobs.filter((j) => j.status === 'done').length,
          uploadingCount: queueJobs.filter((j) => j.status === 'uploading').length,
          pausedCount: queueJobs.filter((j) => j.status === 'paused').length,
          queuedCount: queueJobs.filter((j) => j.status === 'queued').length,
          failedCount: queueJobs.filter((j) => j.status === 'failed').length,
          remainingCount: queueJobs.filter((j) => j.status === 'uploading' || j.status === 'queued' || j.status === 'paused').length,
          isPaused: queueJobs.some((j) => j.status === 'paused') && !queueJobs.some((j) => j.status === 'uploading' || j.status === 'queued'),
          totalBytes: queueJobs.reduce((a, j) => a + Number(j.size || 0), 0),
          uploadedBytes: queueJobs.reduce((a, j) => a + (j.status === 'done' ? Number(j.size || 0) : Number(j.uploadedBytes || 0)), 0),
          remainingBytes: 0,
          overallPct: 0,
          speedBps: 0,
          etaSec: 0,
          rateLimitWaitSec: 0,
        };
        const totalFiles = s.totalCount + uploads.filter((u) => u.status === 'uploading').length;
        const doneFiles = s.doneCount;
        const activeUploadFiles = s.uploadingCount + s.queuedCount + uploads.filter((u) => u.status === 'uploading').length;
        const pausedFiles = Number(s.pausedCount || 0);
        const leftFiles = s.remainingCount + uploads.filter((u) => u.status === 'uploading').length;
        return (
          <div className="upload-tray">
            <div className="upload-tray-head">
              <div>
                <div>
                  {activeUploadFiles > 0
                    ? `Uploading (${doneFiles}/${totalFiles} done · ${leftFiles} left)`
                    : pausedFiles > 0
                      ? `Paused (${doneFiles}/${totalFiles} done · ${pausedFiles} paused)`
                      : `Uploads (${doneFiles}/${totalFiles} done)`}
                </div>
                {s.totalBytes > 0 && (
                  <div className="muted-xs" style={{ fontWeight: 400, marginTop: 2 }}>
                    {formatBytes(s.uploadedBytes)} / {formatBytes(s.totalBytes)}
                    {s.remainingBytes > 0 ? ` · ${formatBytes(s.remainingBytes)} left` : ''}
                    {s.speedBps > 0 ? ` · ${formatSpeed(s.speedBps)}` : ''}
                    {s.etaSec > 0 ? ` · ETA ${formatDuration(s.etaSec)}` : ''}
                  </div>
                )}
              </div>
              <div className="row-gap">
                {(s.uploadingCount > 0 || s.queuedCount > 0) && (
                  <button
                    className="icon-btn"
                    title="Pause uploads"
                    onClick={() =>
                      api.pauseAllUploads().then(() => refreshUploadQueue()).catch((e) => notify(e.message, 'error'))
                    }
                  >
                    <Pause size={14} />
                  </button>
                )}
                {pausedFiles > 0 && (
                  <button
                    className="icon-btn"
                    title="Start / Resume paused uploads"
                    onClick={() =>
                      api.resumeAllUploads().then(() => refreshUploadQueue()).catch((e) => notify(e.message, 'error'))
                    }
                  >
                    <Play size={14} />
                  </button>
                )}
                {s.failedCount > 0 && (
                  <button
                    className="icon-btn"
                    title={`Retry ${s.failedCount} failed`}
                    onClick={() =>
                      api.retryFailedUploads().then(() => refreshUploadQueue()).catch((e) => notify(e.message, 'error'))
                    }
                  >
                    <RotateCcw size={14} />
                  </button>
                )}
                <button
                  className="icon-btn"
                  onClick={() => setUploadTrayCollapsed((c) => !c)}
                  title={uploadTrayCollapsed ? 'Expand' : 'Minimize'}
                >
                  {uploadTrayCollapsed ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                </button>
                <button
                  className="icon-btn"
                  onClick={async () => {
                    if (s.remainingCount > 0) {
                      await api.cancelPendingUploads().catch(() => {});
                    }
                    setUploads([]);
                    await api.clearUploadQueue().catch(() => {});
                    refreshUploadQueue().catch(() => {});
                  }}
                  title={s.remainingCount > 0 ? 'Cancel remaining & clear' : 'Clear finished'}
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            {s.totalBytes > 0 && (
              <div className="meter-track thin">
                <div
                  className={`meter-fill ${s.rateLimitWaitSec > 0 ? 'warn' : ''}`}
                  style={{ width: `${s.overallPct}%` }}
                />
              </div>
            )}

            {s.rateLimitWaitSec > 0 && (
              <div className="upload-cooldown-banner">
                <AlertTriangle size={14} />
                <span>
                  Telegram limit cooldown ({s.rateLimitWaitSec}s) — auto-resuming safely
                </span>
              </div>
            )}

            {!uploadTrayCollapsed && (
              <div className="upload-tray-list">
                {uploads.slice(-3).map((u) => (
                  <div key={u.id} className="upload-row">
                    <div className="upload-row-top">
                      <span className="truncate">{u.name}</span>
                      <div className="row-gap">
                        <span className="muted-sm">
                          {u.status === 'error'
                            ? 'Failed'
                            : `Staging ${u.progress}% (${formatBytes(u.loaded)}/${formatBytes(u.total)})`}
                        </span>
                        {u.status === 'uploading' && (
                          <button
                            className="icon-btn"
                            style={{ width: 22, height: 22 }}
                            title="Cancel"
                            onClick={() => handleCancelUpload(u.id)}
                          >
                            <X size={13} />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="meter-track thin">
                      <div
                        className={`meter-fill ${u.status === 'error' ? 'err' : ''}`}
                        style={{ width: `${u.progress}%` }}
                      />
                    </div>
                    {u.error && <div className="err-xs">{u.error}</div>}
                  </div>
                ))}

                {queueJobs.slice(0, 25).map((job) => {
                  const pct =
                    job.status === 'done'
                      ? 100
                      : job.status === 'queued'
                        ? 0
                        : Number(job.progress || 0);
                  return (
                    <div key={job.id} className="upload-row">
                      <div className="upload-row-top">
                        <span className="truncate" title={job.relative_path || job.file_name}>
                          {job.relative_path || job.file_name}
                        </span>
                        <div className="row-gap">
                          <span className="muted-sm" style={{ whiteSpace: 'nowrap' }}>
                            {job.status === 'done'
                              ? `Done (${formatBytes(job.size)})`
                              : job.status === 'failed'
                                ? 'Failed'
                                : job.status === 'cancelled'
                                  ? 'Cancelled'
                                  : job.status === 'paused'
                                    ? `Paused (${formatBytes(job.size)})`
                                    : job.status === 'queued'
                                      ? `Queued (${formatBytes(job.size)})`
                                      : `${pct}%`}
                          </span>
                          {job.status === 'paused' && (
                            <button
                              className="icon-btn"
                              style={{ width: 22, height: 22 }}
                              title="Start / Resume upload"
                              onClick={() =>
                                api.resumeUploadJob(job.id).then(() => refreshUploadQueue()).catch((e) => notify(e.message, 'error'))
                              }
                            >
                              <Play size={13} />
                            </button>
                          )}
                          {(job.status === 'queued' || job.status === 'uploading') && (
                            <button
                              className="icon-btn"
                              style={{ width: 22, height: 22 }}
                              title="Pause upload"
                              onClick={() =>
                                api.pauseUploadJob(job.id).then(() => refreshUploadQueue()).catch((e) => notify(e.message, 'error'))
                              }
                            >
                              <Pause size={13} />
                            </button>
                          )}
                          {job.status === 'failed' && (
                            <button
                              className="icon-btn"
                              style={{ width: 22, height: 22 }}
                              title="Retry upload"
                              onClick={() =>
                                api.retryUploadJob(job.id).then(() => refreshUploadQueue()).catch((e) => notify(e.message, 'error'))
                              }
                            >
                              <RotateCcw size={13} />
                            </button>
                          )}
                          {(job.status === 'queued' || job.status === 'uploading' || job.status === 'paused') && (
                            <button
                              className="icon-btn"
                              style={{ width: 22, height: 22 }}
                              title="Cancel job"
                              onClick={() =>
                                api.cancelUploadJob(job.id).then(() => refreshUploadQueue()).catch(() => {})
                              }
                            >
                              <X size={13} />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="meter-track thin">
                        <div
                          className={`meter-fill ${
                            job.status === 'failed' ? 'err' : job.rateLimitSec > 0 ? 'warn' : ''
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="muted-xs">
                        {job.status === 'uploading'
                          ? `${job.phase || 'Uploading'}${
                              job.account_email ? ` (${job.account_email})` : ''
                            } · ${formatBytes(job.uploadedBytes)} / ${formatBytes(job.size)}${
                              job.speedBps > 0 ? ` · ${formatSpeed(job.speedBps)}` : ''
                            }${job.etaSec > 0 ? ` · ${formatDuration(job.etaSec)} left` : ''}`
                          : job.status === 'paused'
                            ? 'Paused — click Start to resume'
                            : job.account_email
                              ? `Saved to ${job.account_email}`
                              : job.status === 'queued'
                                ? 'Waiting in queue (auto-paced for Telegram limits)'
                                : ''}
                      </div>
                      {job.error && <div className="err-xs">{job.error}</div>}
                    </div>
                  );
                })}
                {queueSummary && queueSummary.totalCount > 25 && (
                  <div className="muted-xs" style={{ textAlign: 'center', paddingTop: 2 }}>
                    Showing 25 of {queueSummary.totalCount} jobs ({queueSummary.remainingCount} remaining)
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })()}

      <div className="toast-stack">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.type}`}>
            {t.type === 'error' ? <AlertTriangle size={16} /> : <CheckCircle2 size={16} />}
            <span>{t.message}</span>
          </div>
        ))}
      </div>

      {newFolderOpen && (
        <PromptModal
          title="New Folder"
          placeholder="e.g. Movies, College Docs, Backups"
          confirmLabel="Create"
          extraCheckboxLabel={
            pool.telegramCount > 0 && !folderId
              ? 'Also create a Private Channel in my Telegram UniDrive folder'
              : ''
          }
          initialChecked={pool.telegramCount > 0 && !folderId}
          onClose={() => setNewFolderOpen(false)}
          onConfirm={async (name, createTgChannel) => {
            await api.createFolder(name, folderId, createTgChannel);
            notify(
              createTgChannel
                ? `Created folder "${name}" & linked Telegram Private Channel`
                : `Created folder "${name}"`,
              'success'
            );
            refreshItems();
          }}
        />
      )}

      {renameTarget && (
        <PromptModal
          title={`Rename ${renameTarget.kind === 'folder' ? 'Folder' : 'File'}`}
          initialValue={renameTarget.name}
          confirmLabel="Rename"
          onClose={() => setRenameTarget(null)}
          onConfirm={async (name) => {
            if (renameTarget.kind === 'folder') {
              await api.updateFolder(renameTarget.id, { name });
            } else {
              await api.updateFile(renameTarget.id, { name });
            }
            notify(`Renamed to "${name}"`, 'success');
            refreshItems();
          }}
        />
      )}

      {moveTarget && (
        <MoveModal
          item={moveTarget}
          folders={folderTree}
          onClose={() => setMoveTarget(null)}
          onMove={async (targetFolderId) => {
            if (moveTarget.kind === 'bulk-files') {
              for (const id of moveTarget.ids) {
                await api.updateFile(id, { folderId: targetFolderId });
              }
              if (moveTarget.onDone) moveTarget.onDone();
              notify(`Moved ${moveTarget.ids.length} file(s)`, 'success');
            } else if (moveTarget.kind === 'folder') {
              await api.updateFolder(moveTarget.id, { parentId: targetFolderId });
              notify(`Moved "${moveTarget.name}"`, 'success');
            } else {
              await api.updateFile(moveTarget.id, { folderId: targetFolderId });
              notify(`Moved "${moveTarget.name}"`, 'success');
            }
            refreshItems();
          }}
        />
      )}

      {previewState && (
        <PreviewModal
          file={previewState.file}
          files={previewState.files}
          onSelectFile={(nextFile) =>
            setPreviewState((prev) => (prev ? { ...prev, file: nextFile } : null))
          }
          onClose={() => setPreviewState(null)}
        />
      )}
      {detailsFile && <FileDetailsModal file={detailsFile} onClose={() => setDetailsFile(null)} />}
      {telegramModalOpen && (
        <TelegramLoginModal
          telegramConfigured={Boolean(settings?.isTelegramConfigured)}
          isAdmin={authState.user?.role === 'admin'}
          onSaveApiCreds={async (creds) => {
            const updated = await api.saveSettings(creds);
            setSettings(updated);
          }}
          onClose={() => setTelegramModalOpen(false)}
          onSendCode={(phone) => api.sendTelegramCode(phone)}
          onVerify={async (payload) => {
            const res = await api.verifyTelegramLogin(payload);
            if (!res.needsPassword && res.pool) {
              setPool(res.pool);
              const recoveredCount = (res.recoveredFiles || 0) + (res.recoveredFolders || 0);
              if (recoveredCount > 0) {
                await refreshItems();
                notify(
                  `Connected ${res.handle} & auto-recovered ${res.recoveredFolders} folder(s) and ${res.recoveredFiles} file(s)!`,
                  'success'
                );
              } else if (res.folderWarning) {
                notify(`Connected ${res.handle}! (${res.folderWarning})`, 'info');
              } else {
                notify(
                  `Connected ${res.handle} & created "UniDrive" Chat Folder in Telegram!`,
                  'success'
                );
              }
            }
            return res;
          }}
        />
      )}
    </div>
  );
}
export default App;
