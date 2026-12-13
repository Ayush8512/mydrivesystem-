import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  CheckSquare,
  ClipboardPaste,
  Copy,
  Download,
  Eye,
  FolderInput,
  FolderOpen,
  FolderPlus,
  FolderUp,
  Info,
  Pencil,
  RotateCcw,
  Scissors,
  Star,
  Trash2,
  UploadCloud,
} from 'lucide-react';

export function ContextMenu({
  menu,
  clipboardCount = 0,
  isTrash = false,
  onClose,
  onOpenFolder,
  onPreviewFile,
  onDownloadFile,
  onRenameItem,
  onMoveItems,
  onCutItems,
  onPasteHere,
  onToggleStar,
  onInspectFile,
  onCopyName,
  onRestoreItem,
  onTrashItems,
  onDeletePermanent,
  onNewFolder,
  onUploadFilesClick,
  onUploadFolderClick,
  onSelectAll,
}) {
  const menuRef = useRef(null);
  const [pos, setPos] = useState({ left: menu.x, top: menu.y });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const maxX = window.innerWidth - rect.width - 12;
    const maxY = window.innerHeight - rect.height - 12;
    setPos({
      left: Math.max(8, Math.min(menu.x, maxX)),
      top: Math.max(8, Math.min(menu.y, maxY)),
    });
  }, [menu.x, menu.y]);

  useEffect(() => {
    function handleDown(e) {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        onClose();
      }
    }
    function handleKey(e) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('mousedown', handleDown);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('mousedown', handleDown);
      window.removeEventListener('keydown', handleKey);
    };
  }, [onClose]);

  const isBackground = menu.kind === 'background';
  const isFolder = menu.kind === 'folder';
  const isFile = menu.kind === 'file';
  const isMulti = isFile && menu.files.length > 1;
  const primaryFile = isFile ? menu.files[0] : null;
  const folder = isFolder ? menu.folder : null;

  return (
    <div
      ref={menuRef}
      className="ctx-menu"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {!isBackground && !isTrash && (
        <div className="ctx-quick-bar">
          {isFile && (
            <button
              className="ctx-quick-btn"
              title="Cut (Ctrl+X)"
              onClick={() => {
                onCutItems(menu.files.map((f) => f.id));
                onClose();
              }}
            >
              <Scissors size={16} />
              <span>Cut</span>
            </button>
          )}
          {!isMulti && (
            <button
              className="ctx-quick-btn"
              title="Rename (F2)"
              onClick={() => {
                onRenameItem(isFolder ? { kind: 'folder', item: folder } : { kind: 'file', item: primaryFile });
                onClose();
              }}
            >
              <Pencil size={16} />
              <span>Rename</span>
            </button>
          )}
          {isFile && !isMulti && (
            <button
              className="ctx-quick-btn"
              title="Download"
              onClick={() => {
                onDownloadFile(primaryFile);
                onClose();
              }}
            >
              <Download size={16} />
              <span>Download</span>
            </button>
          )}
          {!isMulti && (
            <button
              className="ctx-quick-btn"
              title="Star / Favorite"
              onClick={() => {
                onToggleStar(isFolder ? { kind: 'folder', item: folder } : { kind: 'file', item: primaryFile });
                onClose();
              }}
            >
              <Star
                size={16}
                className={(isFolder ? folder.starred : primaryFile.starred) ? 'star-filled' : ''}
              />
              <span>Star</span>
            </button>
          )}
          <button
            className="ctx-quick-btn danger"
            title="Move to Trash (Del)"
            onClick={() => {
              onTrashItems(
                isFolder
                  ? { kind: 'folder', item: folder }
                  : { kind: 'files', ids: menu.files.map((f) => f.id) }
              );
              onClose();
            }}
          >
            <Trash2 size={16} />
            <span>Delete</span>
          </button>
        </div>
      )}

      <div className="ctx-list">
        {isBackground && (
          <>
            <button
              className="ctx-item"
              onClick={() => {
                onNewFolder();
                onClose();
              }}
            >
              <FolderPlus size={15} />
              <span>New Folder</span>
            </button>
            <button
              className="ctx-item"
              onClick={() => {
                onUploadFilesClick();
                onClose();
              }}
            >
              <UploadCloud size={15} />
              <span>Upload Files</span>
            </button>
            <button
              className="ctx-item"
              onClick={() => {
                onUploadFolderClick();
                onClose();
              }}
            >
              <FolderUp size={15} />
              <span>Upload Folder</span>
            </button>
            {clipboardCount > 0 && (
              <button
                className="ctx-item"
                onClick={() => {
                  onPasteHere(null);
                  onClose();
                }}
              >
                <ClipboardPaste size={15} />
                <span>Paste {clipboardCount} item(s) here</span>
                <span className="ctx-shortcut">Ctrl+V</span>
              </button>
            )}
            <div className="ctx-sep" />
            <button
              className="ctx-item"
              onClick={() => {
                onSelectAll();
                onClose();
              }}
            >
              <CheckSquare size={15} />
              <span>Select All Files</span>
              <span className="ctx-shortcut">Ctrl+A</span>
            </button>
          </>
        )}

        {isFolder && !isTrash && (
          <>
            <button
              className="ctx-item"
              onClick={() => {
                onOpenFolder(folder.id);
                onClose();
              }}
            >
              <FolderOpen size={15} />
              <span>Open Folder</span>
              <span className="ctx-shortcut">Enter</span>
            </button>
            {clipboardCount > 0 && (
              <button
                className="ctx-item"
                onClick={() => {
                  onPasteHere(folder.id);
                  onClose();
                }}
              >
                <ClipboardPaste size={15} />
                <span>Paste {clipboardCount} item(s) into "{folder.name}"</span>
              </button>
            )}
            <button
              className="ctx-item"
              onClick={() => {
                onMoveItems({ kind: 'folder', item: folder });
                onClose();
              }}
            >
              <FolderInput size={15} />
              <span>Move to Folder...</span>
            </button>
            <button
              className="ctx-item"
              onClick={() => {
                onRenameItem({ kind: 'folder', item: folder });
                onClose();
              }}
            >
              <Pencil size={15} />
              <span>Rename</span>
              <span className="ctx-shortcut">F2</span>
            </button>
            <div className="ctx-sep" />
            <button
              className="ctx-item danger"
              onClick={() => {
                onTrashItems({ kind: 'folder', item: folder });
                onClose();
              }}
            >
              <Trash2 size={15} />
              <span>Move to Trash</span>
            </button>
            <button
              className="ctx-item danger"
              onClick={() => {
                onDeletePermanent({ kind: 'folder', item: folder });
                onClose();
              }}
            >
              <Trash2 size={15} />
              <span>Delete Forever (Cloud too)</span>
            </button>
          </>
        )}

        {isFile && !isTrash && (
          <>
            {!isMulti && (
              <button
                className="ctx-item"
                onClick={() => {
                  onPreviewFile(primaryFile);
                  onClose();
                }}
              >
                <Eye size={15} />
                <span>Open / Preview</span>
                <span className="ctx-shortcut">Dbl-Click</span>
              </button>
            )}
            <button
              className="ctx-item"
              onClick={() => {
                onMoveItems({ kind: 'files', ids: menu.files.map((f) => f.id) });
                onClose();
              }}
            >
              <FolderInput size={15} />
              <span>
                Move {isMulti ? `${menu.files.length} files` : 'to Folder'}...
              </span>
            </button>
            <button
              className="ctx-item"
              onClick={() => {
                onCutItems(menu.files.map((f) => f.id));
                onClose();
              }}
            >
              <Scissors size={15} />
              <span>Cut {isMulti ? `(${menu.files.length})` : ''}</span>
              <span className="ctx-shortcut">Ctrl+X</span>
            </button>
            {!isMulti && (
              <>
                <button
                  className="ctx-item"
                  onClick={() => {
                    onDownloadFile(primaryFile);
                    onClose();
                  }}
                >
                  <Download size={15} />
                  <span>Download</span>
                </button>
                <button
                  className="ctx-item"
                  onClick={() => {
                    onCopyName(primaryFile.name);
                    onClose();
                  }}
                >
                  <Copy size={15} />
                  <span>Copy File Name</span>
                </button>
                <button
                  className="ctx-item"
                  onClick={() => {
                    onInspectFile(primaryFile);
                    onClose();
                  }}
                >
                  <Info size={15} />
                  <span>Properties &amp; SHA-256</span>
                </button>
              </>
            )}
            <div className="ctx-sep" />
            <button
              className="ctx-item danger"
              onClick={() => {
                onTrashItems({ kind: 'files', ids: menu.files.map((f) => f.id) });
                onClose();
              }}
            >
              <Trash2 size={15} />
              <span>
                Move {isMulti ? `${menu.files.length} files ` : ''}to Trash
              </span>
              <span className="ctx-shortcut">Del</span>
            </button>
            <button
              className="ctx-item danger"
              onClick={() => {
                onDeletePermanent({ kind: 'files', ids: menu.files.map((f) => f.id) });
                onClose();
              }}
            >
              <Trash2 size={15} />
              <span>
                Delete Forever {isMulti ? `(${menu.files.length})` : '(Cloud too)'}
              </span>
              <span className="ctx-shortcut">Shift+Del</span>
            </button>
          </>
        )}

        {isTrash && !isBackground && (
          <>
            <button
              className="ctx-item"
              onClick={() => {
                onRestoreItem(
                  isFolder ? { kind: 'folder', item: folder } : { kind: 'file', item: primaryFile }
                );
                onClose();
              }}
            >
              <RotateCcw size={15} />
              <span>Restore</span>
            </button>
            <button
              className="ctx-item danger"
              onClick={() => {
                onDeletePermanent(
                  isFolder ? { kind: 'folder', item: folder } : { kind: 'file', item: primaryFile }
                );
                onClose();
              }}
            >
              <Trash2 size={15} />
              <span>Delete Permanently</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
