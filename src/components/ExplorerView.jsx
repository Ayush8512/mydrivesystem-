import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  CheckSquare,
  ChevronRight,
  ClipboardPaste,
  Download,
  Eye,
  File,
  FileAudio,
  FileCode,
  FileImage,
  FileText,
  FileVideo,
  Folder,
  FolderInput,
  FolderPlus,
  FolderUp,
  HardDrive,
  Info,
  LayoutGrid,
  List,
  MoreVertical,
  Pencil,
  RotateCcw,
  Scissors,
  Search,
  Square,
  Star,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { formatBytes, formatDate, getPreviewKind } from '../utils/format.js';
import { ContextMenu } from './ContextMenu.jsx';

const INTERNAL_DRAG_TYPE = 'application/x-unidrive-ids';

function FileIcon({ mimeType = '', name = '', size = 20 }) {
  const kind = getPreviewKind(mimeType, name);
  if (kind === 'image') return <FileImage size={size} className="icon-image" />;
  if (kind === 'video') return <FileVideo size={size} className="icon-video" />;
  if (kind === 'audio') return <FileAudio size={size} className="icon-audio" />;
  if (kind === 'text') return <FileCode size={size} className="icon-code" />;
  if (kind === 'pdf') return <FileText size={size} className="icon-pdf" />;
  return <File size={size} className="icon-file" />;
}

function FileThumbnail({ file, mode = 'grid' }) {
  const [failed, setFailed] = useState(false);
  const isImage = getPreviewKind(file.mime_type, file.name) === 'image';

  if (mode === 'list') {
    if (isImage && !failed) {
      return (
        <img
          src={`/api/drive/files/${file.id}/thumbnail`}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          className="list-thumb"
          onError={() => setFailed(true)}
        />
      );
    }
    return <FileIcon mimeType={file.mime_type} name={file.name} size={20} />;
  }

  return (
    <div className="grid-thumb-box">
      {isImage && !failed ? (
        <img
          src={`/api/drive/files/${file.id}/thumbnail`}
          alt={file.name}
          loading="lazy"
          decoding="async"
          draggable={false}
          className="grid-thumb-img"
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="grid-thumb-fallback">
          <FileIcon mimeType={file.mime_type} name={file.name} size={36} />
        </div>
      )}
    </div>
  );
}

async function readAllDroppedEntries(dataTransferItems) {
  const collected = [];

  async function walkEntry(entry, prefix = '') {
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      const relativePath = prefix ? `${prefix}/${file.name}` : file.name;
      collected.push({ file, relativePath });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      while (true) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch || batch.length === 0) break;
        for (const child of batch) {
          await walkEntry(child, nextPrefix);
        }
      }
    }
  }

  const items = Array.from(dataTransferItems || []);
  const entries = items
    .map((item) => (typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null))
    .filter(Boolean);

  if (entries.length > 0) {
    for (const entry of entries) {
      await walkEntry(entry);
    }
  }
  return collected;
}

export function ExplorerView({
  view = 'pool',
  items,
  accounts,
  folderId,
  search,
  accountFilter,
  maxFileSizeGb = 5,
  loading,
  onNavigateFolder,
  onSearchChange,
  onAccountFilterChange,
  onUploadFiles,
  onOpenNewFolder,
  onRenameFolder,
  onMoveFolder,
  onToggleStarFolder,
  onRestoreFolder,
  onDeleteFolder,
  onPreviewFile,
  onInspectFile,
  onRenameFile,
  onMoveFile,
  onBulkMoveFiles,
  onMoveFilesToFolder,
  onBulkTrashFiles,
  onBulkDeleteFiles,
  onToggleStarFile,
  onRestoreFile,
  onDeleteFile,
  onEmptyTrash,
  onCopyText,
  onGoToNodes,
}) {
  const [viewMode, setViewMode] = useState('grid');
  const [sortBy, setSortBy] = useState('name');
  const [sortDir, setSortDir] = useState('asc');
  const [dragActive, setDragActive] = useState(false);
  const [dropTargetKey, setDropTargetKey] = useState(null);
  const [selectedIds, setSelectedIds] = useState([]);
  const [lastSelectedId, setLastSelectedId] = useState(null);
  const [cutClipboardIds, setCutClipboardIds] = useState([]);
  const [contextMenu, setContextMenu] = useState(null);
  const [marquee, setMarquee] = useState(null);

  const fileInputRef = useRef(null);
  const folderInputRef = useRef(null);
  const stageRef = useRef(null);
  const marqueeStartRef = useRef(null);

  const hasAccounts = accounts.length > 0;
  const isTrash = view === 'trash';
  const isPool = view === 'pool';

  function toggleSort(column) {
    if (sortBy === column) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(column);
      setSortDir(column === 'name' ? 'asc' : 'desc');
    }
  }

  const sortedFolders = useMemo(() => {
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...items.folders].sort((a, b) => {
      if (sortBy === 'updated_at') {
        return a.updated_at.localeCompare(b.updated_at) * dir;
      }
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) * dir;
    });
  }, [items.folders, sortBy, sortDir]);

  const sortedFiles = useMemo(() => {
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...items.files].sort((a, b) => {
      if (sortBy === 'size') {
        return (Number(a.size) - Number(b.size)) * dir;
      }
      if (sortBy === 'updated_at') {
        return a.updated_at.localeCompare(b.updated_at) * dir;
      }
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) * dir;
    });
  }, [items.files, sortBy, sortDir]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedFiles = useMemo(
    () => sortedFiles.filter((f) => selectedSet.has(f.id)),
    [sortedFiles, selectedSet]
  );
  const selectedFileIds = useMemo(() => selectedFiles.map((f) => f.id), [selectedFiles]);

  // Clear invalid selections when folder changes
  useEffect(() => {
    setSelectedIds([]);
    setLastSelectedId(null);
    setContextMenu(null);
  }, [folderId, view]);

  // Keyboard shortcuts (Ctrl+A, Ctrl+X, Ctrl+V, Delete, F2, Escape)
  useEffect(() => {
    function onKeyDown(e) {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setSelectedIds(sortedFiles.map((f) => f.id));
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'x' && selectedFileIds.length > 0 && !isTrash) {
        e.preventDefault();
        setCutClipboardIds(selectedFileIds);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && cutClipboardIds.length > 0 && isPool) {
        e.preventDefault();
        onMoveFilesToFolder(cutClipboardIds, folderId || null, () => {
          setCutClipboardIds([]);
          setSelectedIds([]);
        });
        return;
      }
      if (e.key === 'Delete' && selectedFileIds.length > 0 && !isTrash) {
        e.preventDefault();
        if (e.shiftKey && onBulkDeleteFiles) {
          onBulkDeleteFiles(selectedFileIds, () => setSelectedIds([]));
        } else {
          onBulkTrashFiles(selectedFileIds, () => setSelectedIds([]));
        }
        return;
      }
      if (e.key === 'F2' && selectedFiles.length === 1 && !isTrash) {
        e.preventDefault();
        onRenameFile(selectedFiles[0]);
        return;
      }
      if (e.key === 'Escape') {
        setSelectedIds([]);
        setContextMenu(null);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    sortedFiles,
    selectedFileIds,
    selectedFiles,
    cutClipboardIds,
    isTrash,
    isPool,
    folderId,
    onMoveFilesToFolder,
    onBulkTrashFiles,
    onBulkDeleteFiles,
    onRenameFile,
  ]);

  function handleFileClick(file, e) {
    e.stopPropagation();
    setContextMenu(null);

    if (e.shiftKey && lastSelectedId) {
      const idx1 = sortedFiles.findIndex((f) => f.id === lastSelectedId);
      const idx2 = sortedFiles.findIndex((f) => f.id === file.id);
      if (idx1 !== -1 && idx2 !== -1) {
        const [start, end] = idx1 < idx2 ? [idx1, idx2] : [idx2, idx1];
        const rangeIds = sortedFiles.slice(start, end + 1).map((f) => f.id);
        setSelectedIds((prev) => Array.from(new Set([...prev, ...rangeIds])));
        return;
      }
    }

    if (e.ctrlKey || e.metaKey) {
      setSelectedIds((prev) =>
        prev.includes(file.id) ? prev.filter((id) => id !== file.id) : [...prev, file.id]
      );
      setLastSelectedId(file.id);
      return;
    }

    setSelectedIds([file.id]);
    setLastSelectedId(file.id);
  }

  function toggleCheckbox(fileId, e) {
    e.stopPropagation();
    setSelectedIds((prev) =>
      prev.includes(fileId) ? prev.filter((id) => id !== fileId) : [...prev, fileId]
    );
    setLastSelectedId(fileId);
  }

  // Marquee / Lasso drag selection on empty canvas
  function handleStageMouseDown(e) {
    if (e.button !== 0 || isTrash) return;
    if (e.target.closest('[data-item-interactive="true"], button, input, select, a')) {
      return;
    }
    setContextMenu(null);
    const stage = stageRef.current;
    if (!stage) return;

    const stageRect = stage.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const baseSelection = e.ctrlKey || e.metaKey ? [...selectedIds] : [];
    if (!e.ctrlKey && !e.metaKey) {
      setSelectedIds([]);
    }

    marqueeStartRef.current = { startX, startY, stageRect, baseSelection };

    function onMouseMove(ev) {
      const st = marqueeStartRef.current;
      if (!st) return;
      const dx = ev.clientX - st.startX;
      const dy = ev.clientY - st.startY;
      if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return;

      const left = Math.min(st.startX, ev.clientX);
      const top = Math.min(st.startY, ev.clientY);
      const right = Math.max(st.startX, ev.clientX);
      const bottom = Math.max(st.startY, ev.clientY);

      setMarquee({
        left: left - st.stageRect.left,
        top: top - st.stageRect.top,
        width: right - left,
        height: bottom - top,
      });

      const hits = [];
      const nodes = stage.querySelectorAll('[data-file-id]');
      for (const node of nodes) {
        const r = node.getBoundingClientRect();
        if (r.left < right && r.right > left && r.top < bottom && r.bottom > top) {
          const id = node.getAttribute('data-file-id');
          if (id) hits.push(id);
        }
      }
      setSelectedIds(Array.from(new Set([...st.baseSelection, ...hits])));
    }

    function onMouseUp() {
      marqueeStartRef.current = null;
      setMarquee(null);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    }

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }

  // Internal Drag-and-Drop onto Folders / Breadcrumbs
  function handleInternalFileDragStart(file, e) {
    if (isTrash) {
      e.preventDefault();
      return;
    }
    const ids = selectedSet.has(file.id) ? selectedFileIds : [file.id];
    if (!selectedSet.has(file.id)) {
      setSelectedIds([file.id]);
      setLastSelectedId(file.id);
    }
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(INTERNAL_DRAG_TYPE, JSON.stringify(ids));
  }

  function handleFolderDragOver(key, e) {
    if (!e.dataTransfer.types.includes(INTERNAL_DRAG_TYPE)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (dropTargetKey !== key) setDropTargetKey(key);
  }

  function handleFolderDrop(targetFolderId, e) {
    if (!e.dataTransfer.types.includes(INTERNAL_DRAG_TYPE)) return;
    e.preventDefault();
    e.stopPropagation();
    setDropTargetKey(null);
    try {
      const raw = e.dataTransfer.getData(INTERNAL_DRAG_TYPE);
      const ids = JSON.parse(raw || '[]');
      if (Array.isArray(ids) && ids.length > 0) {
        onMoveFilesToFolder(ids, targetFolderId, () => setSelectedIds([]));
      }
    } catch {
      // ignore malformed drag payload
    }
  }

  async function handleOsDrop(e) {
    if (e.dataTransfer?.types?.includes(INTERNAL_DRAG_TYPE)) {
      setDragActive(false);
      setDropTargetKey(null);
      return;
    }
    e.preventDefault();
    setDragActive(false);
    if (!isPool || !hasAccounts) return;

    const traversed = await readAllDroppedEntries(e.dataTransfer?.items);
    if (traversed.length > 0) {
      onUploadFiles(traversed);
      return;
    }

    const dropped = Array.from(e.dataTransfer?.files || []);
    if (dropped.length > 0) {
      onUploadFiles(dropped.map((file) => ({ file, relativePath: '' })));
    }
  }

  function openFileContextMenu(file, e) {
    e.preventDefault();
    e.stopPropagation();
    let filesForMenu = [file];
    if (selectedSet.has(file.id) && selectedFiles.length > 1) {
      filesForMenu = selectedFiles;
    } else if (!selectedSet.has(file.id)) {
      setSelectedIds([file.id]);
      setLastSelectedId(file.id);
    }
    setContextMenu({
      kind: 'file',
      x: e.clientX,
      y: e.clientY,
      files: filesForMenu,
    });
  }

  function openFolderContextMenu(folder, e) {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      kind: 'folder',
      x: e.clientX,
      y: e.clientY,
      folder,
    });
  }

  function openBackgroundContextMenu(e) {
    if (!isPool || isTrash) return;
    if (e.target.closest('[data-item-interactive="true"]')) return;
    e.preventDefault();
    setContextMenu({
      kind: 'background',
      x: e.clientX,
      y: e.clientY,
    });
  }

  return (
    <div
      className={`explorer-wrap ${dragActive ? 'drag-over' : ''}`}
      onDragOver={(e) => {
        if (!isPool) return;
        if (e.dataTransfer?.types?.includes(INTERNAL_DRAG_TYPE)) return;
        e.preventDefault();
        if (!dragActive) setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget)) return;
        setDragActive(false);
      }}
      onDrop={handleOsDrop}
    >
      <div className="toolbar">
        {isPool && (
          <>
            <div className="search-box">
              <Search size={16} />
              <input
                type="text"
                placeholder="Search across all merged drives & Telegram..."
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
              />
            </div>

            <select
              className="select-filter"
              value={accountFilter}
              onChange={(e) => onAccountFilterChange(e.target.value)}
              title="Filter by storage node"
            >
              <option value="">All Nodes ({accounts.length})</option>
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.email} (
                  {acc.provider === 'telegram'
                    ? 'Unlimited'
                    : `${formatBytes(acc.quota_free)} free`}
                  )
                </option>
              ))}
            </select>
          </>
        )}

        <div className="view-toggle" style={{ marginLeft: isPool ? 0 : 'auto' }}>
          <button
            className={`icon-btn ${viewMode === 'list' ? 'active' : ''}`}
            onClick={() => setViewMode('list')}
            title="List view"
          >
            <List size={17} />
          </button>
          <button
            className={`icon-btn ${viewMode === 'grid' ? 'active' : ''}`}
            onClick={() => setViewMode('grid')}
            title="Grid view (with photo thumbnails)"
          >
            <LayoutGrid size={17} />
          </button>
        </div>

        {isTrash ? (
          <button
            className="btn btn-secondary"
            onClick={onEmptyTrash}
            disabled={items.folders.length === 0 && items.files.length === 0}
          >
            <Trash2 size={15} />
            Empty Trash
          </button>
        ) : (
          isPool && (
            <>
              <button className="btn btn-secondary" onClick={onOpenNewFolder}>
                <FolderPlus size={16} />
                New Folder
              </button>

              <button
                className="btn btn-secondary"
                onClick={() => folderInputRef.current?.click()}
                disabled={!hasAccounts}
                title="Upload an entire folder preserving subfolders"
              >
                <FolderUp size={16} />
                Upload Folder
              </button>
              <input
                ref={folderInputRef}
                type="file"
                webkitdirectory=""
                directory=""
                multiple
                hidden
                onChange={(e) => {
                  const picked = Array.from(e.target.files || []);
                  if (picked.length > 0) {
                    onUploadFiles(
                      picked.map((file) => ({
                        file,
                        relativePath: file.webkitRelativePath || file.name,
                      }))
                    );
                  }
                  e.target.value = '';
                }}
              />

              <button
                className="btn btn-primary"
                onClick={() => fileInputRef.current?.click()}
                disabled={!hasAccounts}
                title={
                  hasAccounts
                    ? `Upload files to pool (max ${maxFileSizeGb} GB per file)`
                    : 'Connect a storage account first'
                }
              >
                <UploadCloud size={16} />
                Upload (Max {maxFileSizeGb} GB)
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  const picked = Array.from(e.target.files || []);
                  if (picked.length > 0) {
                    onUploadFiles(picked.map((file) => ({ file, relativePath: '' })));
                  }
                  e.target.value = '';
                }}
              />
            </>
          )
        )}
      </div>

      {isPool && (
        <div className="breadcrumbs">
          <button
            className={`crumb ${!folderId && !accountFilter ? 'active' : ''} ${
              dropTargetKey === 'root' ? 'drop-folder-highlight' : ''
            }`}
            onClick={() => {
              setSelectedIds([]);
              onAccountFilterChange('');
              onNavigateFolder(null);
            }}
            onDragOver={(e) => handleFolderDragOver('root', e)}
            onDragLeave={() => setDropTargetKey(null)}
            onDrop={(e) => handleFolderDrop(null, e)}
          >
            <HardDrive size={15} />
            My Pool
          </button>
          {items.breadcrumbs.map((b, i) => (
            <React.Fragment key={b.id}>
              <ChevronRight size={15} className="crumb-sep" />
              <button
                className={`crumb ${i === items.breadcrumbs.length - 1 ? 'active' : ''} ${
                  dropTargetKey === b.id ? 'drop-folder-highlight' : ''
                }`}
                onClick={() => {
                  setSelectedIds([]);
                  onNavigateFolder(b.id);
                }}
                onDragOver={(e) => handleFolderDragOver(b.id, e)}
                onDragLeave={() => setDropTargetKey(null)}
                onDrop={(e) => handleFolderDrop(b.id, e)}
              >
                {b.name}
              </button>
            </React.Fragment>
          ))}
          {accountFilter && (
            <>
              <ChevronRight size={15} className="crumb-sep" />
              <span className="crumb active">Filtered by node</span>
            </>
          )}
        </div>
      )}

      {(selectedFileIds.length > 0 || cutClipboardIds.length > 0) && !isTrash && (
        <div className="selection-bar">
          <div className="row-gap" style={{ flexWrap: 'wrap' }}>
            {selectedFileIds.length > 0 && (
              <span>
                <strong>{selectedFileIds.length}</strong> selected
              </span>
            )}
            {cutClipboardIds.length > 0 && (
              <span className="node-pill virtual">
                <Scissors size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                {cutClipboardIds.length} item(s) cut — open a folder &amp; Paste
              </span>
            )}
          </div>
          <div className="row-gap" style={{ flexWrap: 'wrap' }}>
            {sortedFiles.length > 0 && (
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  if (selectedFileIds.length === sortedFiles.length) {
                    setSelectedIds([]);
                  } else {
                    setSelectedIds(sortedFiles.map((f) => f.id));
                  }
                }}
              >
                {selectedFileIds.length === sortedFiles.length ? 'Deselect All' : 'Select All'}
              </button>
            )}
            {selectedFileIds.length > 0 && (
              <>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => setCutClipboardIds(selectedFileIds)}
                >
                  <Scissors size={14} />
                  Cut
                </button>
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => onBulkMoveFiles(selectedFileIds, () => setSelectedIds([]))}
                >
                  <FolderInput size={14} />
                  Move to Folder
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => onBulkTrashFiles(selectedFileIds, () => setSelectedIds([]))}
                >
                  <Trash2 size={14} />
                  Trash
                </button>
                {onBulkDeleteFiles && (
                  <button
                    className="btn btn-danger btn-sm"
                    title="Delete permanently from UniDrive, Telegram, and Google Drive"
                    onClick={() => onBulkDeleteFiles(selectedFileIds, () => setSelectedIds([]))}
                  >
                    <Trash2 size={14} />
                    Delete Forever
                  </button>
                )}
              </>
            )}
            {cutClipboardIds.length > 0 && isPool && (
              <button
                className="btn btn-primary btn-sm"
                onClick={() =>
                  onMoveFilesToFolder(cutClipboardIds, folderId || null, () => {
                    setCutClipboardIds([]);
                    setSelectedIds([]);
                  })
                }
              >
                <ClipboardPaste size={14} />
                Paste Here ({cutClipboardIds.length})
              </button>
            )}
            <button
              className="icon-btn"
              onClick={() => {
                setSelectedIds([]);
                setCutClipboardIds([]);
              }}
              title="Clear selection & clipboard"
            >
              <X size={15} />
            </button>
          </div>
        </div>
      )}

      <div
        ref={stageRef}
        className="explorer-items-stage"
        onMouseDown={handleStageMouseDown}
        onContextMenu={openBackgroundContextMenu}
      >
        {!hasAccounts && isPool ? (
          <div className="empty-state">
            <HardDrive size={44} className="empty-icon" />
            <h3>Your storage pool has no accounts yet</h3>
            <p>
              Connect your <strong>Telegram</strong> account for unlimited storage or merge multiple
              15 GB <strong>Google Drive</strong> accounts.
            </p>
            <button className="btn btn-primary" onClick={onGoToNodes}>
              Connect Storage Accounts
            </button>
          </div>
        ) : loading ? (
          <div className="empty-state">
            <p className="muted">Loading items...</p>
          </div>
        ) : sortedFolders.length === 0 && sortedFiles.length === 0 ? (
          <div className="empty-state">
            <UploadCloud size={44} className="empty-icon" />
            <h3>
              {isTrash
                ? 'Trash is empty'
                : view === 'starred'
                  ? 'No starred files or folders'
                  : view === 'recent'
                    ? 'No recent files yet'
                    : search
                      ? 'No matching files or folders'
                      : 'This folder is empty'}
            </h3>
            <p>
              {isTrash
                ? 'Deleted items appear here so you can restore them anytime.'
                : isPool
                  ? 'Right-click anywhere for New Folder / Upload / Paste, or drag files and folders right here.'
                  : 'Files you interact with will show up here.'}
            </p>
          </div>
        ) : viewMode === 'list' ? (
          <div className="table-wrap">
            <table className="drive-table">
              <thead>
                <tr>
                  {!isTrash && <th style={{ width: 34 }} />}
                  <th>
                    <button className="sort-btn" onClick={() => toggleSort('name')}>
                      Name <ArrowUpDown size={12} />
                    </button>
                  </th>
                  <th>
                    <button className="sort-btn" onClick={() => toggleSort('size')}>
                      Size <ArrowUpDown size={12} />
                    </button>
                  </th>
                  <th>Hosted On (Node)</th>
                  <th>
                    <button className="sort-btn" onClick={() => toggleSort('updated_at')}>
                      {isTrash ? 'Trashed' : 'Modified'} <ArrowUpDown size={12} />
                    </button>
                  </th>
                  <th className="align-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {sortedFolders.map((folder) => (
                  <tr
                    key={folder.id}
                    data-item-interactive="true"
                    className={`row-hover ${
                      dropTargetKey === folder.id ? 'drop-folder-highlight' : ''
                    }`}
                    onContextMenu={(e) => openFolderContextMenu(folder, e)}
                    onDragOver={(e) => handleFolderDragOver(folder.id, e)}
                    onDragLeave={() => setDropTargetKey(null)}
                    onDrop={(e) => handleFolderDrop(folder.id, e)}
                  >
                    {!isTrash && <td />}
                    <td>
                      <button
                        className="item-link"
                        onClick={() => !isTrash && onNavigateFolder(folder.id)}
                      >
                        <Folder size={20} className="icon-folder" />
                        <span>{folder.name}</span>
                      </button>
                    </td>
                    <td className="muted">—</td>
                    <td>
                      <span className="node-pill virtual">
                        {folder.telegram_channel_id ? 'TG Channel Folder' : 'Virtual Folder'}
                      </span>
                    </td>
                    <td className="muted">
                      {formatDate(isTrash ? folder.trashed_at : folder.updated_at)}
                    </td>
                    <td className="align-right actions-cell">
                      {isTrash ? (
                        <>
                          <button
                            className="icon-btn"
                            title="Restore folder"
                            onClick={() => onRestoreFolder(folder)}
                          >
                            <RotateCcw size={15} />
                          </button>
                          <button
                            className="icon-btn danger"
                            title="Delete permanently"
                            onClick={() => onDeleteFolder(folder, true)}
                          >
                            <Trash2 size={15} />
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            className="icon-btn"
                            title={folder.starred ? 'Remove star' : 'Add star'}
                            onClick={() => onToggleStarFolder(folder)}
                          >
                            <Star size={15} className={folder.starred ? 'star-filled' : ''} />
                          </button>
                          <button
                            className="icon-btn"
                            title="More options"
                            onClick={(e) => openFolderContextMenu(folder, e)}
                          >
                            <MoreVertical size={15} />
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {sortedFiles.map((file) => {
                  const isSelected = selectedSet.has(file.id);
                  const isCut = cutClipboardIds.includes(file.id);
                  return (
                    <tr
                      key={file.id}
                      data-file-id={file.id}
                      data-item-interactive="true"
                      draggable={!isTrash}
                      onDragStart={(e) => handleInternalFileDragStart(file, e)}
                      onClick={(e) => !isTrash && handleFileClick(file, e)}
                      onDoubleClick={() => !isTrash && onPreviewFile(file, sortedFiles)}
                      onContextMenu={(e) => openFileContextMenu(file, e)}
                      className={`row-hover ${isSelected ? 'row-selected' : ''} ${
                        isCut ? 'item-cut' : ''
                      }`}
                    >
                      {!isTrash && (
                        <td>
                          <button
                            className="icon-btn"
                            onClick={(e) => toggleCheckbox(file.id, e)}
                            title="Select file"
                          >
                            {isSelected ? (
                              <CheckSquare size={16} className="text-blue" />
                            ) : (
                              <Square size={16} />
                            )}
                          </button>
                        </td>
                      )}
                      <td>
                        <div className="item-link">
                          <FileThumbnail file={file} mode="list" />
                          <span>{file.name}</span>
                        </div>
                      </td>
                      <td className="muted">{formatBytes(file.size)}</td>
                      <td>
                        <span
                          className={`node-pill ${
                            file.account_provider === 'google'
                              ? 'google'
                              : file.account_provider === 'telegram'
                                ? 'telegram'
                                : 'sim'
                          }`}
                          title={file.account_display_name}
                        >
                          {file.account_email}
                        </span>
                      </td>
                      <td className="muted">
                        {formatDate(isTrash ? file.trashed_at : file.updated_at)}
                      </td>
                      <td className="align-right actions-cell" onClick={(e) => e.stopPropagation()}>
                        {isTrash ? (
                          <>
                            <button
                              className="icon-btn"
                              title="Restore file"
                              onClick={() => onRestoreFile(file)}
                            >
                              <RotateCcw size={15} />
                            </button>
                            <button
                              className="icon-btn danger"
                              title="Delete permanently"
                              onClick={() => onDeleteFile(file, true)}
                            >
                              <Trash2 size={15} />
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              className="icon-btn"
                              title="Preview"
                              onClick={() => onPreviewFile(file, sortedFiles)}
                            >
                              <Eye size={15} />
                            </button>
                            <a
                              className="icon-btn"
                              title="Download"
                              href={`/api/drive/files/${file.id}/download`}
                              download={file.name}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <Download size={15} />
                            </a>
                            <button
                              className="icon-btn"
                              title="More options (Right-click)"
                              onClick={(e) => openFileContextMenu(file, e)}
                            >
                              <MoreVertical size={15} />
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="grid-sections">
            {sortedFolders.length > 0 && (
              <div className="grid-section">
                <div className="grid-section-title">
                  Folders ({sortedFolders.length}) — drag files onto a folder to move
                </div>
                <div className="grid-folders">
                  {sortedFolders.map((folder) => (
                    <div
                      key={folder.id}
                      data-item-interactive="true"
                      className={`folder-chip-card ${
                        dropTargetKey === folder.id ? 'drop-folder-highlight' : ''
                      }`}
                      onContextMenu={(e) => openFolderContextMenu(folder, e)}
                      onDragOver={(e) => handleFolderDragOver(folder.id, e)}
                      onDragLeave={() => setDropTargetKey(null)}
                      onDrop={(e) => handleFolderDrop(folder.id, e)}
                    >
                      <div
                        className="folder-chip-main"
                        onClick={() => !isTrash && onNavigateFolder(folder.id)}
                      >
                        <Folder size={22} className="icon-folder" />
                        <div style={{ minWidth: 0 }}>
                          <div className="item-card-title" title={folder.name}>
                            {folder.name}
                          </div>
                          <div className="muted-xs">
                            {folder.telegram_channel_id ? 'Telegram Channel' : 'Folder'}
                          </div>
                        </div>
                      </div>
                      <div className="row-gap">
                        {isTrash ? (
                          <>
                            <button
                              className="icon-btn"
                              onClick={() => onRestoreFolder(folder)}
                              title="Restore"
                            >
                              <RotateCcw size={14} />
                            </button>
                            <button
                              className="icon-btn danger"
                              onClick={() => onDeleteFolder(folder, true)}
                              title="Delete permanently"
                            >
                              <Trash2 size={14} />
                            </button>
                          </>
                        ) : (
                          <button
                            className="icon-btn"
                            onClick={(e) => openFolderContextMenu(folder, e)}
                            title="Folder options"
                          >
                            <MoreVertical size={15} />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {sortedFiles.length > 0 && (
              <div className="grid-section">
                <div className="grid-section-title">
                  Files ({sortedFiles.length}) — drag box to multi-select, double-click to open,
                  right-click for options
                </div>
                <div className="grid-items">
                  {sortedFiles.map((file) => {
                    const isSelected = selectedSet.has(file.id);
                    const isCut = cutClipboardIds.includes(file.id);
                    return (
                      <div
                        key={file.id}
                        data-file-id={file.id}
                        data-item-interactive="true"
                        draggable={!isTrash}
                        onDragStart={(e) => handleInternalFileDragStart(file, e)}
                        onClick={(e) => !isTrash && handleFileClick(file, e)}
                        onDoubleClick={() => !isTrash && onPreviewFile(file, sortedFiles)}
                        onContextMenu={(e) => openFileContextMenu(file, e)}
                        className={`item-card compact ${isSelected ? 'selected' : ''} ${
                          isCut ? 'item-cut' : ''
                        }`}
                      >
                        {!isTrash && (
                          <div className="item-card-overlay-controls">
                            <button
                              className="thumb-select-btn"
                              onClick={(e) => toggleCheckbox(file.id, e)}
                              title="Select"
                            >
                              {isSelected ? (
                                <CheckSquare size={16} className="text-blue" />
                              ) : (
                                <Square size={16} />
                              )}
                            </button>
                            <button
                              className="thumb-select-btn"
                              onClick={(e) => openFileContextMenu(file, e)}
                              title="More options"
                            >
                              <MoreVertical size={15} />
                            </button>
                          </div>
                        )}

                        <FileThumbnail file={file} mode="grid" />

                        <div className="item-card-footer">
                          <div className="item-card-title" title={file.name}>
                            {file.starred ? '★ ' : ''}
                            {file.name}
                          </div>
                          <div className="item-card-meta">
                            <span className="muted-xs">{formatBytes(file.size)}</span>
                            <span
                              className={`node-pill compact ${
                                file.account_provider === 'google'
                                  ? 'google'
                                  : file.account_provider === 'telegram'
                                    ? 'telegram'
                                    : 'sim'
                              }`}
                            >
                              {file.account_email}
                            </span>
                          </div>
                        </div>

                        {isTrash && (
                          <div className="item-card-actions">
                            <button
                              className="icon-btn"
                              onClick={() => onRestoreFile(file)}
                              title="Restore"
                            >
                              <RotateCcw size={14} />
                            </button>
                            <button
                              className="icon-btn danger"
                              onClick={() => onDeleteFile(file, true)}
                              title="Delete permanently"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {marquee && (
          <div
            className="marquee-box"
            style={{
              left: marquee.left,
              top: marquee.top,
              width: marquee.width,
              height: marquee.height,
            }}
          />
        )}
      </div>

      {contextMenu && (
        <ContextMenu
          menu={contextMenu}
          clipboardCount={cutClipboardIds.length}
          isTrash={isTrash}
          onClose={() => setContextMenu(null)}
          onOpenFolder={(id) => onNavigateFolder(id)}
          onPreviewFile={(file) => onPreviewFile(file, sortedFiles)}
          onDownloadFile={(file) => {
            const a = document.createElement('a');
            a.href = `/api/drive/files/${file.id}/download`;
            a.download = file.name;
            a.style.display = 'none';
            document.body.appendChild(a);
            a.click();
            a.remove();
          }}
          onRenameItem={({ kind, item }) =>
            kind === 'folder' ? onRenameFolder(item) : onRenameFile(item)
          }
          onMoveItems={({ kind, item, ids }) =>
            kind === 'folder'
              ? onMoveFolder(item)
              : onBulkMoveFiles(ids, () => setSelectedIds([]))
          }
          onCutItems={(ids) => setCutClipboardIds(ids)}
          onPasteHere={(targetFolderId) => {
            const dest = targetFolderId !== undefined && targetFolderId !== null ? targetFolderId : folderId || null;
            onMoveFilesToFolder(cutClipboardIds, dest, () => {
              setCutClipboardIds([]);
              setSelectedIds([]);
            });
          }}
          onToggleStar={({ kind, item }) =>
            kind === 'folder' ? onToggleStarFolder(item) : onToggleStarFile(item)
          }
          onInspectFile={(file) => onInspectFile(file)}
          onCopyName={(text) => onCopyText(text)}
          onRestoreItem={({ kind, item }) =>
            kind === 'folder' ? onRestoreFolder(item) : onRestoreFile(item)
          }
          onTrashItems={({ kind, item, ids }) =>
            kind === 'folder'
              ? onDeleteFolder(item, false)
              : onBulkTrashFiles(ids, () => setSelectedIds([]))
          }
          onDeletePermanent={({ kind, item, ids }) => {
            if (kind === 'folder') return onDeleteFolder(item, true);
            if (kind === 'files' && ids) {
              return onBulkDeleteFiles
                ? onBulkDeleteFiles(ids, () => setSelectedIds([]))
                : undefined;
            }
            return onDeleteFile(item, true);
          }}
          onNewFolder={onOpenNewFolder}
          onUploadFilesClick={() => fileInputRef.current?.click()}
          onUploadFolderClick={() => folderInputRef.current?.click()}
          onSelectAll={() => setSelectedIds(sortedFiles.map((f) => f.id))}
        />
      )}

      {dragActive && (
        <div className="drop-overlay">
          <UploadCloud size={48} />
          <h3>Drop files or folders to upload to UniDrive Pool</h3>
          <p>Subfolders are preserved and routed across your Telegram &amp; Google Drive pool</p>
        </div>
      )}
    </div>
  );
}
