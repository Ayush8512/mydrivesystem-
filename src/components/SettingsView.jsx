import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  DatabaseBackup,
  ExternalLink,
  HardDrive,
  KeyRound,
  Save,
  Send,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { api } from '../api/client.js';

export function SettingsView({ settings, dbDialect, onSave, onAddSimNode }) {
  const isAdmin = settings?.isAdmin !== false;
  const [clientId, setClientId] = useState(settings?.clientId || '');
  const [clientSecret, setClientSecret] = useState('');
  const [redirectUri, setRedirectUri] = useState(
    settings?.redirectUri || 'http://localhost:4000/api/accounts/google/callback'
  );
  const [scopeMode, setScopeMode] = useState(settings?.scopeMode || 'drive.file');
  const [telegramApiId, setTelegramApiId] = useState(settings?.telegramApiId || '');
  const [telegramApiHash, setTelegramApiHash] = useState('');
  const [preferredStorage, setPreferredStorage] = useState(settings?.preferredStorage || 'auto');
  const [maxFileSizeGb, setMaxFileSizeGb] = useState(settings?.maxFileSizeGb || 5);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pairInfo, setPairInfo] = useState(null);
  const [pairBusy, setPairBusy] = useState(false);

  useEffect(() => {
    if (settings) {
      setClientId(settings.clientId || '');
      setRedirectUri(
        settings.redirectUri || 'http://localhost:4000/api/accounts/google/callback'
      );
      setScopeMode(settings.scopeMode || 'drive.file');
      setTelegramApiId(settings.telegramApiId || '');
      setPreferredStorage(settings.preferredStorage || 'auto');
      setMaxFileSizeGb(settings.maxFileSizeGb || 5);
    }
  }, [settings]);

  async function handleSubmit(e) {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave({
        clientId,
        clientSecret: clientSecret || undefined,
        redirectUri,
        scopeMode,
        telegramApiId,
        telegramApiHash: telegramApiHash || undefined,
        preferredStorage,
        maxFileSizeGb: Number(maxFileSizeGb),
      });
      setClientSecret('');
      setTelegramApiHash('');
    } finally {
      setSaving(false);
    }
  }

  function copyRedirect() {
    navigator.clipboard.writeText(redirectUri);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  if (!isAdmin) {
    return (
      <div className="settings-page">
        <div className="settings-card">
          <div className="settings-header">
            <ShieldCheck size={22} className="text-blue" />
            <div>
              <h2>API Credentials Managed by Workspace Admin</h2>
              <p className="muted-sm">
                Telegram API: {settings?.isTelegramConfigured ? 'Ready' : 'Not configured'} •
                Google OAuth: {settings?.isConfigured ? 'Ready' : 'Not configured'}. Go to{' '}
                <strong>Connected Drives</strong> to link your accounts!
              </p>
            </div>
          </div>
          <div className="muted-sm">
            Current max single-file upload limit: <strong>{settings?.maxFileSizeGb || 5} GB</strong>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="settings-page">
      <form onSubmit={handleSubmit} className="settings-form" style={{ gap: 18 }}>
        <div className="settings-card">
          <div className="settings-header">
            <Send size={22} className="text-blue" />
            <div style={{ flex: 1 }}>
              <h2>Telegram MTProto API (Unlimited Storage)</h2>
              <p className="muted-sm">
                Get free credentials in 1 minute from{' '}
                <a href="https://my.telegram.org/apps" target="_blank" rel="noreferrer">
                  my.telegram.org/apps <ExternalLink size={12} />
                </a>{' '}
                — works for unlimited users without 7-day token expiry or 15 GB caps.
              </p>
            </div>
            {settings?.isTelegramConfigured && (
              <span className="provider-badge telegram">
                <ShieldCheck size={14} /> Ready
              </span>
            )}
          </div>

          <div className="row-gap" style={{ flexWrap: 'wrap' }}>
            <div className="form-group" style={{ flex: 1, minWidth: 200 }}>
              <label className="field-label">Telegram API ID</label>
              <input
                className="input"
                placeholder="e.g. 24681012"
                value={telegramApiId}
                onChange={(e) => setTelegramApiId(e.target.value)}
              />
            </div>

            <div className="form-group" style={{ flex: 1, minWidth: 220 }}>
              <label className="field-label">
                Telegram API Hash{' '}
                {settings?.hasTelegramApiHash && (
                  <span className="muted-sm">(saved — leave blank to keep)</span>
                )}
              </label>
              <input
                type="password"
                className="input"
                placeholder={settings?.hasTelegramApiHash ? '••••••••••••••••' : '0123456789abcdef...'}
                value={telegramApiHash}
                onChange={(e) => setTelegramApiHash(e.target.value)}
              />
            </div>
          </div>

          <div className="row-gap" style={{ flexWrap: 'wrap' }}>
            <div className="form-group" style={{ flex: 1, minWidth: 220 }}>
              <label className="field-label">Default Upload Target</label>
              <select
                className="input"
                value={preferredStorage}
                onChange={(e) => setPreferredStorage(e.target.value)}
              >
                <option value="auto">Auto (Smart Pool across Telegram &amp; Google Drive)</option>
                <option value="telegram">Telegram First (Unlimited, up to 2 GB/file)</option>
                <option value="google">Google Drive First (15 GB pooled per Gmail)</option>
              </select>
            </div>

            <div className="form-group" style={{ flex: 1, minWidth: 220 }}>
              <label className="field-label">Max Single-File Upload Limit (GB)</label>
              <select
                className="input"
                value={maxFileSizeGb}
                onChange={(e) => setMaxFileSizeGb(Number(e.target.value))}
              >
                <option value={2}>2 GB (Matches Free Telegram limit)</option>
                <option value={5}>5 GB (Recommended for Google Drive)</option>
                <option value={10}>10 GB</option>
                <option value={14}>14 GB (Max safe for 15 GB Drive)</option>
              </select>
            </div>
          </div>
        </div>

        <div className="settings-card">
          <div className="settings-header">
            <KeyRound size={22} className="text-blue" />
            <div style={{ flex: 1 }}>
              <h2>Google Cloud OAuth Credentials (Optional)</h2>
              <p className="muted-sm">
                Configure once if you also want to merge 15 GB Google Drive accounts.
              </p>
            </div>
            {settings?.isConfigured && (
              <span className="provider-badge google">
                <ShieldCheck size={14} /> Ready
              </span>
            )}
          </div>

          <div className="form-group">
            <label className="field-label">Google OAuth Client ID</label>
            <input
              className="input"
              placeholder="1234567890-abcdef.apps.googleusercontent.com"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="field-label">
              Google OAuth Client Secret{' '}
              {settings?.hasClientSecret && (
                <span className="muted-sm">(saved — leave blank to keep existing)</span>
              )}
            </label>
            <input
              type="password"
              className="input"
              placeholder={settings?.hasClientSecret ? '••••••••••••••••' : 'GOCSPX-...'}
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="field-label">Authorized Redirect URI</label>
            <div className="row-gap">
              <input
                className="input"
                value={redirectUri}
                onChange={(e) => setRedirectUri(e.target.value)}
              />
              <button type="button" className="btn btn-secondary" onClick={copyRedirect}>
                {copied ? <Check size={15} /> : <Copy size={15} />}
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>

          <div className="form-group">
            <label className="field-label">Drive Access Scope</label>
            <select
              className="input"
              value={scopeMode}
              onChange={(e) => setScopeMode(e.target.value)}
            >
              <option value="drive.file">
                drive.file (Recommended — isolates pool files inside UniDrive_Pool)
              </option>
              <option value="drive">drive (Full Drive access)</option>
            </select>
          </div>

          <div className="row-gap">
            <button type="submit" className="btn btn-primary" disabled={saving}>
              <Save size={16} />
              {saving ? 'Saving...' : 'Save Settings'}
            </button>
            {dbDialect !== 'postgres' && (
              <a className="btn btn-secondary" href="/api/settings/backup" download>
                <DatabaseBackup size={16} />
                Download DB Backup
              </a>
            )}
          </div>
        </div>
      </form>

      <div className="settings-card">
        <div className="settings-header">
          <Smartphone size={22} className="text-blue" />
          <div style={{ flex: 1 }}>
            <h2>Flutter Mobile App (Android &amp; iOS Companion)</h2>
            <p className="muted-sm">
              Connect your phone app to this PC over Wi-Fi (or your Render/cloud URL) using a
              1-time 6-digit pairing code.
            </p>
          </div>
        </div>
        {settings?.lanUrls?.length > 0 && (
          <div className="form-group">
            <label className="field-label">Your PC Wi-Fi Server URL (enter in Phone App)</label>
            <div className="row-gap" style={{ flexWrap: 'wrap' }}>
              {settings.lanUrls.map((url) => (
                <button
                  key={url}
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => navigator.clipboard.writeText(url)}
                  title="Copy Wi-Fi URL"
                >
                  <Copy size={13} />
                  {url}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="row-gap" style={{ flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={pairBusy}
            onClick={async () => {
              setPairBusy(true);
              try {
                setPairInfo(await api.createPairCode());
              } finally {
                setPairBusy(false);
              }
            }}
          >
            <Smartphone size={16} />
            {pairBusy ? 'Generating...' : 'Generate 6-Digit Phone Pairing Code'}
          </button>
          {pairInfo?.code && (
            <span
              className="node-pill"
              style={{ fontSize: '1.1rem', fontWeight: 700, letterSpacing: '0.18em', padding: '6px 14px' }}
            >
              {pairInfo.code}
            </span>
          )}
        </div>
        {pairInfo?.code && (
          <p className="muted-xs">
            Enter <strong>{pairInfo.code}</strong> in the UniDrive Flutter app (valid for 5
            minutes).
          </p>
        )}
      </div>

      <div className="settings-card">
        <h3>Telegram Setup (1 Minute — Easiest!)</h3>
        <ol className="guide-list">
          <li>
            Visit{' '}
            <a href="https://my.telegram.org/apps" target="_blank" rel="noreferrer">
              my.telegram.org/apps <ExternalLink size={12} />
            </a>{' '}
            and sign in with your phone number.
          </li>
          <li>
            Open <strong>API development tools</strong> → create any app (e.g. <code>UniDrive</code>).
          </li>
          <li>
            Copy <strong>App api_id</strong> and <strong>App api_hash</strong> above and click{' '}
            <strong>Save Settings</strong>.
          </li>
          <li>
            Go to <strong>Connected Drives → Connect Telegram (Unlimited)</strong>. UniDrive will
            automatically create a <strong>UniDrive</strong> Chat Folder &amp; Private Channels in
            your Telegram!
          </li>
        </ol>

        <div className="dev-box">
          <div>
            <strong>Developer Testing Mode</strong>
            <div className="muted-sm">
              Want to test file routing locally without API credentials?
            </div>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => onAddSimNode(1)}
          >
            <HardDrive size={14} />
            Add 15 GB Local Test Node
          </button>
        </div>
      </div>
    </div>
  );
}
