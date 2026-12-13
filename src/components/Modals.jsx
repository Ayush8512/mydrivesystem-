import React, { useEffect, useState } from 'react';
import { X, Folder, Download, ShieldCheck, Send, ChevronLeft, ChevronRight } from 'lucide-react';
import { formatBytes, formatDate, getPreviewKind } from '../utils/format.js';

export function PromptModal({
  title,
  initialValue = '',
  placeholder,
  confirmLabel = 'Save',
  extraCheckboxLabel = '',
  initialChecked = false,
  onClose,
  onConfirm,
}) {
  const [value, setValue] = useState(initialValue);
  const [checked, setChecked] = useState(initialChecked);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    if (!value.trim()) return;
    setBusy(true);
    try {
      await onConfirm(value.trim(), checked);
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
          {extraCheckboxLabel && (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={checked}
                onChange={(e) => setChecked(e.target.checked)}
              />
              <span>{extraCheckboxLabel}</span>
            </label>
          )}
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

export function PreviewModal({ file, files = [], onSelectFile, onClose }) {
  const kind = getPreviewKind(file.mime_type, file.name);
  const previewUrl = `/api/drive/files/${file.id}/preview`;
  const downloadUrl = `/api/drive/files/${file.id}/download`;
  const [textContent, setTextContent] = useState(null);

  const currentIdx = files.findIndex((f) => f.id === file.id);
  const hasPrev = currentIdx > 0;
  const hasNext = currentIdx >= 0 && currentIdx < files.length - 1;

  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft' && hasPrev && onSelectFile) {
        onSelectFile(files[currentIdx - 1]);
      }
      if (e.key === 'ArrowRight' && hasNext && onSelectFile) {
        onSelectFile(files[currentIdx + 1]);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentIdx, hasPrev, hasNext, files, onSelectFile, onClose]);

  useEffect(() => {
    if (kind !== 'text') return;
    let cancelled = false;
    setTextContent(null);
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
          <div style={{ minWidth: 0 }}>
            <h3 className="truncate">{file.name}</h3>
            <span className="muted-sm">
              {formatBytes(file.size)} • Stored on {file.account_email}
              {currentIdx >= 0 && files.length > 1 ? ` • ${currentIdx + 1} / ${files.length}` : ''}
            </span>
          </div>
          <div className="row-gap">
            {hasPrev && onSelectFile && (
              <button
                className="icon-btn"
                title="Previous (Left Arrow)"
                onClick={() => onSelectFile(files[currentIdx - 1])}
              >
                <ChevronLeft size={18} />
              </button>
            )}
            {hasNext && onSelectFile && (
              <button
                className="icon-btn"
                title="Next (Right Arrow)"
                onClick={() => onSelectFile(files[currentIdx + 1])}
              >
                <ChevronRight size={18} />
              </button>
            )}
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

export function TelegramLoginModal({
  telegramConfigured = true,
  isAdmin = true,
  onSaveApiCreds,
  onClose,
  onSendCode,
  onVerify,
}) {
  const [step, setStep] = useState(telegramConfigured ? 'phone' : 'api'); // 'api' | 'phone' | 'code' | 'password'
  const [apiId, setApiId] = useState('');
  const [apiHash, setApiHash] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [loginToken, setLoginToken] = useState('');
  const [phoneCode, setPhoneCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function handleSaveApi(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await onSaveApiCreds({ telegramApiId: apiId.trim(), telegramApiHash: apiHash.trim() });
      setStep('phone');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSendCode(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await onSendCode(phoneNumber);
      setLoginToken(res.loginToken);
      setStep('code');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyCode(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await onVerify({
        loginToken,
        phoneCode: step === 'code' ? phoneCode : undefined,
        password: step === 'password' ? password : undefined,
      });
      if (res.needsPassword) {
        setStep('password');
      } else {
        onClose();
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="row-gap">
            <Send size={18} className="text-blue" />
            <h3>Connect Telegram Storage</h3>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <p className="muted-sm" style={{ margin: 0 }}>
          First login automatically creates a <strong>UniDrive</strong> Chat Folder and{' '}
          <strong>UniDrive - Root</strong> Private Channel in your Telegram sidebar for unlimited
          cloud storage (up to 2 GB/file, 4 GB on Premium).
        </p>

        {step === 'api' && (
          <form onSubmit={handleSaveApi} className="settings-form">
            <div className="muted-xs" style={{ lineHeight: 1.5 }}>
              Step 1 (one-time): Enter your Telegram <strong>api_id</strong> and{' '}
              <strong>api_hash</strong> from{' '}
              <a href="https://my.telegram.org/apps" target="_blank" rel="noreferrer">
                my.telegram.org/apps
              </a>{' '}
              (or ask the workspace owner).
            </div>
            <div className="form-group">
              <label className="field-label">Telegram App api_id</label>
              <input
                autoFocus
                className="input"
                placeholder="e.g. 24198765"
                value={apiId}
                onChange={(e) => setApiId(e.target.value)}
                disabled={!isAdmin}
                required
              />
            </div>
            <div className="form-group">
              <label className="field-label">Telegram App api_hash</label>
              <input
                className="input"
                placeholder="32-character hex string"
                value={apiHash}
                onChange={(e) => setApiHash(e.target.value)}
                disabled={!isAdmin}
                required
              />
            </div>
            {!isAdmin && (
              <div className="node-error">
                Only the workspace Admin can save Telegram API credentials.
              </div>
            )}
            {error && <div className="node-error">{error}</div>}
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy || !isAdmin || !apiId.trim() || !apiHash.trim()}
              >
                {busy ? 'Saving...' : 'Save API & Continue'}
              </button>
            </div>
          </form>
        )}

        {step === 'phone' && (
          <form onSubmit={handleSendCode} className="settings-form">
            <div className="form-group">
              <label className="field-label">Phone Number (with country code)</label>
              <input
                autoFocus
                className="input"
                placeholder="+919876543210"
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value)}
                required
              />
            </div>
            {isAdmin && (
              <div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ paddingLeft: 0 }}
                  onClick={() => setStep('api')}
                >
                  Update Telegram API ID / Hash
                </button>
              </div>
            )}
            {error && <div className="node-error">{error}</div>}
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy || !phoneNumber.trim()}>
                {busy ? 'Sending OTP...' : 'Send Telegram OTP'}
              </button>
            </div>
          </form>
        )}

        {(step === 'code' || step === 'password') && (
          <form onSubmit={handleVerifyCode} className="settings-form">
            {step === 'code' ? (
              <div className="form-group">
                <label className="field-label">OTP Code (from Telegram app)</label>
                <input
                  autoFocus
                  className="input"
                  placeholder="12345"
                  value={phoneCode}
                  onChange={(e) => setPhoneCode(e.target.value)}
                  required
                />
              </div>
            ) : (
              <div className="form-group">
                <label className="field-label">Telegram 2-Step Verification Password</label>
                <input
                  autoFocus
                  type="password"
                  className="input"
                  placeholder="Your 2FA cloud password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>
            )}
            {error && <div className="node-error">{error}</div>}
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? 'Verifying...' : 'Verify & Setup Folder'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
