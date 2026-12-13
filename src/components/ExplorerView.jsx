import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  ChevronRight,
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
  Pencil,
  RotateCcw,
  Search,
  Star,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { formatBytes, formatDate, getPreviewKind } from '../utils/format.js';

function FileIcon({ mimeType = '', name = '' }) {
  const kind = getPreviewKind(mimeType, name);
  if (kind === 'image') return <FileImage size={20} className="icon-image" />;
  if (kind === 'video') return <FileVideo size={20} className="icon-video" />;
  if (kind === 'audio') return <FileAudio size={20} className="icon-audio" />;
  if (kind === 'text') return <FileCode size={20} className="icon-code" />;
  if (kind === 'pdf') return <FileText size={20} className="icon-pdf" />;
  return <File size={20} className="icon-file" />;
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
  onToggleStarFile,
  onRestoreFile,
  onDeleteFile,
  onEmptyTrash,
  onGoToNodes,
}) {
  const [viewMode, setViewMode] = useState('list');
  const [sortBy, setSortBy] = useState('name');
  const [sortDir, setSortDir] = useState('asc');
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef(null);
  const folderInputRef = useRef(null);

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

  async function handleDrop(e) {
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

  return (
    <div
      className={`explorer-wrap ${dragActive ? 'drag-over' : ''}`}
      onDragOver={(e) => {
        if (!isPool) return;
        e.preventDefault();
        if (!dragActive) setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget)) return;
        setDragActive(false);
      }}
      onDrop={handleDrop}
    >
      <div className="toolbar">
        {isPool && (
          <>
            <div className="search-box">
              <Search size={16} />
              <input
                type="text"
                placeholder="Search across all merged Google Drives..."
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
                  {acc.email} ({formatBytes(acc.quota_free)} free)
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
            title="Grid view"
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
                    : 'Connect a Google Drive account first'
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
            className={`crumb ${!folderId && !accountFilter ? 'active' : ''}`}
            onClick={() => {
              onAccountFilterChange('');
              onNavigateFolder(null);
            }}
          >
            <HardDrive size={15} />
            My Pool
          </button>
          {items.breadcrumbs.map((b, i) => (
            <React.Fragment key={b.id}>
              <ChevronRight size={15} className="crumb-sep" />
              <button
                className={`crumb ${i === items.breadcrumbs.length - 1 ? 'active' : ''}`}
                onClick={() => onNavigateFolder(b.id)}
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

      {!hasAccounts && isPool ? (
        <div className="empty-state">
          <HardDrive size={44} className="empty-icon" />
          <h3>Your storage pool has no drives yet</h3>
          <p>
            Connect your Google Drive accounts (15 GB each) to merge them into one unified cloud
            drive with 150–300+ GB of storage.
          </p>
          <button className="btn btn-primary" onClick={onGoToNodes}>
            Connect Google Drives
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
                ? 'Drag and drop files or entire folders here — UniDrive automatically routes each file to the Drive account with the most free space.'
                : 'Files you interact with will show up here.'}
          </p>
        </div>
      ) : viewMode === 'list' ? (
        <div className="table-wrap">
          <table className="drive-table">
            <thead>
              <tr>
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
                <tr key={folder.id} className="row-hover">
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
                          <Star
                            size={15}
                            className={folder.starred ? 'star-filled' : ''}
                          />
                        </button>
                        <button
                          className="icon-btn"
                          title="Rename"
                          onClick={() => onRenameFolder(folder)}
                        >
                          <Pencil size={15} />
                        </button>
                        <button
                          className="icon-btn"
                          title="Move"
                          onClick={() => onMoveFolder(folder)}
                        >
                          <FolderInput size={15} />
                        </button>
                        <button
                          className="icon-btn danger"
                          title="Move folder to Trash"
                          onClick={() => onDeleteFolder(folder, false)}
                        >
                          <Trash2 size={15} />
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {sortedFiles.map((file) => (
                <tr key={file.id} className="row-hover">
                  <td>
                    <button
                      className="item-link"
                      onClick={() => !isTrash && onPreviewFile(file)}
                    >
                      <FileIcon mimeType={file.mime_type} name={file.name} />
                      <span>{file.name}</span>
                    </button>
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
                  <td className="align-right actions-cell">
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
                          title={file.starred ? 'Remove star' : 'Add star'}
                          onClick={() => onToggleStarFile(file)}
                        >
                          <Star
                            size={15}
                            className={file.starred ? 'star-filled' : ''}
                          />
                        </button>
                        <button
                          className="icon-btn"
                          title="Preview"
                          onClick={() => onPreviewFile(file)}
                        >
                          <Eye size={15} />
                        </button>
                        <button
                          className="icon-btn"
                          title="File details & SHA-256"
                          onClick={() => onInspectFile(file)}
                        >
                          <Info size={15} />
                        </button>
                        <a
                          className="icon-btn"
                          title="Download"
                          href={`/api/drive/files/${file.id}/download`}
                          download
                        >
                          <Download size={15} />
                        </a>
                        <button
                          className="icon-btn"
                          title="Rename"
                          onClick={() => onRenameFile(file)}
                        >
                          <Pencil size={15} />
                        </button>
                        <button
                          className="icon-btn"
                          title="Move"
                          onClick={() => onMoveFile(file)}
                        >
                          <FolderInput size={15} />
                        </button>
                        <button
                          className="icon-btn danger"
                          title="Move to Trash"
                          onClick={() => onDeleteFile(file, false)}
                        >
                          <Trash2 size={15} />
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid-items">
          {sortedFolders.map((folder) => (
            <div key={folder.id} className="item-card">
              <div
                className="item-card-top"
                onClick={() => !isTrash && onNavigateFolder(folder.id)}
              >
                <Folder size={34} className="icon-folder" />
                <div className="item-card-title" title={folder.name}>
                  {folder.name}
                </div>
                <div className="muted-sm">Virtual Folder</div>
              </div>
              <div className="item-card-actions">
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
                  <>
                    <button
                      className="icon-btn"
                      onClick={() => onToggleStarFolder(folder)}
                      title="Star"
                    >
                      <Star size={14} className={folder.starred ? 'star-filled' : ''} />
                    </button>
                    <button
                      className="icon-btn"
                      onClick={() => onRenameFolder(folder)}
                      title="Rename"
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      className="icon-btn"
                      onClick={() => onMoveFolder(folder)}
                      title="Move"
                    >
                      <FolderInput size={14} />
                    </button>
                    <button
                      className="icon-btn danger"
                      onClick={() => onDeleteFolder(folder, false)}
                      title="Move to Trash"
                    >
                      <Trash2 size={14} />
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
          {sortedFiles.map((file) => (
            <div key={file.id} className="item-card">
              <div
                className="item-card-top"
                onClick={() => !isTrash && onPreviewFile(file)}
              >
                <FileIcon mimeType={file.mime_type} name={file.name} />
                <div className="item-card-title" title={file.name}>
                  {file.name}
                </div>
                <div className="muted-sm">{formatBytes(file.size)}</div>
                <span
                  className={`node-pill ${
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
              <div className="item-card-actions">
                {isTrash ? (
                  <>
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
                  </>
                ) : (
                  <>
                    <button
                      className="icon-btn"
                      onClick={() => onToggleStarFile(file)}
                      title="Star"
                    >
                      <Star size={14} className={file.starred ? 'star-filled' : ''} />
                    </button>
                    <a
                      className="icon-btn"
                      href={`/api/drive/files/${file.id}/download`}
                      download
                      title="Download"
                    >
                      <Download size={14} />
                    </a>
                    <button
                      className="icon-btn"
                      onClick={() => onRenameFile(file)}
                      title="Rename"
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      className="icon-btn"
                      onClick={() => onMoveFile(file)}
                      title="Move"
                    >
                      <FolderInput size={14} />
                    </button>
                    <button
                      className="icon-btn danger"
                      onClick={() => onDeleteFile(file, false)}
                      title="Move to Trash"
                    >
                      <Trash2 size={14} />
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {dragActive && (
        <div className="drop-overlay">
          <UploadCloud size={48} />
          <h3>Drop files or folders to upload to UniDrive Pool</h3>
          <p>Subfolders are preserved and routed across your Google Drive pool</p>
        </div>
      )}
    </div>
  );
}
