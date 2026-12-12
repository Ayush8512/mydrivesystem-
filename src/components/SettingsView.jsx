import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  DatabaseBackup,
  ExternalLink,
  HardDrive,
  KeyRound,
  Save,
  ShieldCheck,
} from 'lucide-react';

export function SettingsView({ settings, dbDialect, onSave, onAddSimNode }) {
  const isAdmin = settings?.isAdmin !== false;
  const [clientId, setClientId] = useState(settings?.clientId || '');
  const [clientSecret, setClientSecret] = useState('');
  const [redirectUri, setRedirectUri] = useState(
    settings?.redirectUri || 'http://localhost:4000/api/accounts/google/callback'
  );
  const [scopeMode, setScopeMode] = useState(settings?.scopeMode || 'drive.file');
  const [maxFileSizeGb, setMaxFileSizeGb] = useState(settings?.maxFileSizeGb || 5);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (settings) {
      setClientId(settings.clientId || '');
      setRedirectUri(
        settings.redirectUri || 'http://localhost:4000/api/accounts/google/callback'
      );
      setScopeMode(settings.scopeMode || 'drive.file');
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
        maxFileSizeGb: Number(maxFileSizeGb),
      });
      setClientSecret('');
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
              <h2>Google OAuth Managed by Workspace Admin</h2>
              <p className="muted-sm">
                {settings?.isConfigured
                  ? 'Google Sign-In is ready! Go to Connected Drives to link your 15 GB Gmail accounts.'
                  : 'The workspace admin has not configured Google Cloud OAuth credentials yet.'}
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
      <div className="settings-card">
        <div className="settings-header">
          <KeyRound size={22} className="text-blue" />
          <div style={{ flex: 1 }}>
            <h2>Google Cloud OAuth Credentials</h2>
            <p className="muted-sm">
              Set this up once to enable Google Sign-In for all your Gmail accounts. Your OAuth
              refresh tokens are encrypted locally with AES-256-GCM.
            </p>
          </div>
          {settings?.isConfigured && (
            <span className="provider-badge google">
              <ShieldCheck size={14} /> Ready
            </span>
          )}
        </div>

        <form onSubmit={handleSubmit} className="settings-form">
          <div className="form-group">
            <label className="field-label">Google OAuth Client ID</label>
            <input
              className="input"
              placeholder="1234567890-abcdef.apps.googleusercontent.com"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              required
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
              required={!settings?.hasClientSecret}
            />
          </div>

          <div className="form-group">
            <label className="field-label">Authorized Redirect URI</label>
            <div className="row-gap">
              <input
                className="input"
                value={redirectUri}
                onChange={(e) => setRedirectUri(e.target.value)}
                required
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
              <option value="drive">
                drive (Full Drive access)
              </option>
            </select>
          </div>

          <div className="form-group">
            <label className="field-label">Max Single-File Upload Limit (GB)</label>
            <select
              className="input"
              value={maxFileSizeGb}
              onChange={(e) => setMaxFileSizeGb(Number(e.target.value))}
            >
              <option value={2}>2 GB</option>
              <option value={5}>5 GB (Recommended — fast &amp; leaves headroom per 15 GB drive)</option>
              <option value={10}>10 GB</option>
              <option value={14}>14 GB (Max safe for 15 GB free account)</option>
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
        </form>
      </div>

      <div className="settings-card">
        <h3>How to Get Your Google OAuth Client ID (Once)</h3>
        <ol className="guide-list">
          <li>
            Open{' '}
            <a
              href="https://console.cloud.google.com/apis/library/drive.googleapis.com"
              target="_blank"
              rel="noreferrer"
            >
              Google Cloud Console <ExternalLink size={12} />
            </a>
            , create a project, and enable <strong>Google Drive API</strong>.
          </li>
          <li>
            Open <strong>Google Auth Platform → Audience</strong> (or OAuth Consent Screen), pick{' '}
            <strong>External</strong> (Testing mode), and add all 10–20 of your Gmail addresses
            under <strong>Test users</strong>.
          </li>
          <li>
            Go to <strong>Clients → Create Client → Web application</strong> and add{' '}
            <code>{redirectUri}</code> under <strong>Authorized redirect URIs</strong>.
          </li>
          <li>
            Paste the <strong>Client ID</strong> and <strong>Client Secret</strong> above and click{' '}
            <strong>Save Credentials</strong>. Then connect any Gmail account from{' '}
            <strong>Connected Drives</strong>.
          </li>
        </ol>

        <div className="dev-box">
          <div>
            <strong>Developer Testing Mode</strong>
            <div className="muted-sm">
              Want to test file routing locally without Google credentials?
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
