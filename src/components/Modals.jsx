import React, { useEffect, useState } from 'react';
import { X, Folder, Download, ShieldCheck } from 'lucide-react';
import { formatBytes, formatDate, getPreviewKind } from '../utils/format.js';

export function PromptModal({ title, initialValue = '', placeholder, confirmLabel = 'Save', onClose, onConfirm }) {
  const [value, setValue] = useState(initialValue);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    if (!value.trim()) return;
    setBusy(true);
    try {
      await onConfirm(value.trim());
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <input
            autoFocus
            className="input"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={placeholder}
          />
          <div className="modal-actions">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy || !value.trim()}>
              {busy ? 'Saving...' : confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function MoveModal({ item, folders, onClose, onMove }) {
  const [targetId, setTargetId] = useState(item.currentParentId || '');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await onMove(targetId || null);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Move "{item.name}"</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <label className="field-label">Destination Folder</label>
          <select
            className="input"
            value={targetId}
            onChange={(e) => setTargetId(e.target.value)}
          >
            <option value="">My Pool (Root)</option>
            {folders
              .filter((f) => f.id !== item.excludeFolderId)
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
          </select>
          <div className="modal-actions">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              <Folder size={16} />
              {busy ? 'Moving...' : 'Move Here'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function PreviewModal({ file, onClose }) {
  const kind = getPreviewKind(file.mime_type, file.name);
  const previewUrl = `/api/drive/files/${file.id}/preview`;
  const downloadUrl = `/api/drive/files/${file.id}/download`;
  const [textContent, setTextContent] = useState(null);

  useEffect(() => {
    if (kind !== 'text') return;
    let cancelled = false;
    fetch(previewUrl)
      .then((r) => r.text())
      .then((txt) => {
        if (!cancelled) setTextContent(txt.slice(0, 100000));
      })
      .catch(() => {
        if (!cancelled) setTextContent('Unable to load text preview.');
      });
    return () => {
      cancelled = true;
    };
  }, [kind, previewUrl]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-preview" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h3>{file.name}</h3>
            <span className="muted-sm">
              {formatBytes(file.size)} • Stored on {file.account_email}
            </span>
          </div>
          <div className="row-gap">
            <a className="btn btn-primary btn-sm" href={downloadUrl} download>
              <Download size={15} />
              Download
            </a>
            <button className="icon-btn" onClick={onClose} aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>
        <div className="preview-body">
          {kind === 'image' && <img src={previewUrl} alt={file.name} className="preview-media" />}
          {kind === 'video' && <video src={previewUrl} controls className="preview-media" />}
          {kind === 'audio' && <audio src={previewUrl} controls style={{ width: '100%' }} />}
          {kind === 'pdf' && <iframe src={previewUrl} title={file.name} className="preview-frame" />}
          {kind === 'text' && <pre className="preview-text">{textContent ?? 'Loading...'}</pre>}
          {!kind && (
            <div className="preview-unsupported">
              <p>Inline preview isn't available for this file type ({file.mime_type}).</p>
              <a className="btn btn-primary" href={downloadUrl} download>
                <Download size={16} />
                Download File
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function FileDetailsModal({ file, onClose }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>File Details</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="details-grid">
          <div className="detail-row">
            <span className="muted-sm">File Name</span>
            <strong>{file.name}</strong>
          </div>
          <div className="detail-row">
            <span className="muted-sm">Size</span>
            <span>{formatBytes(file.size)} ({Number(file.size).toLocaleString()} bytes)</span>
          </div>
          <div className="detail-row">
            <span className="muted-sm">Type</span>
            <span>{file.mime_type}</span>
          </div>
          <div className="detail-row">
            <span className="muted-sm">Stored On Node</span>
            <span className={`node-pill ${file.account_provider === 'google' ? 'google' : 'sim'}`}>
              {file.account_email}
            </span>
          </div>
          <div className="detail-row">
            <span className="muted-sm">Remote Drive ID</span>
            <code className="detail-code">{file.remote_file_id}</code>
          </div>
          {file.checksum_sha256 && (
            <div className="detail-row">
              <span className="muted-sm">
                <ShieldCheck size={13} style={{ verticalAlign: 'middle' }} /> SHA-256 Checksum
              </span>
              <code className="detail-code">{file.checksum_sha256}</code>
            </div>
          )}
          <div className="detail-row">
            <span className="muted-sm">Uploaded</span>
            <span>{formatDate(file.created_at)}</span>
          </div>
        </div>
        <div className="modal-actions">
          <a className="btn btn-primary" href={`/api/drive/files/${file.id}/download`} download>
            <Download size={15} />
            Download
          </a>
          <button className="btn btn-ghost" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
