import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FolderOpen,
  HardDrive,
  Plus,
  RefreshCw,
  Settings,
  Trash2,
} from 'lucide-react';
import { formatBytes, formatDate } from '../utils/format.js';

const SLICE_COLORS = ['#1a73e8', '#34a853', '#fbbc04', '#ea4335', '#9334e6', '#00acc1'];

export function NodesView({
  pool,
  oauthConfigured,
  onConnectGoogle,
  onSyncAll,
  onSyncOne,
  onDeleteAccount,
  onViewNodeFiles,
  onGoToSettings,
}) {
  const usedPercent =
    pool.totalBytes > 0 ? Math.min(100, (pool.usedBytes / pool.totalBytes) * 100) : 0;

  return (
    <div className="nodes-page">
      {!oauthConfigured && (
        <div className="setup-callout">
          <div>
            <h4>One-time Google Cloud OAuth setup required</h4>
            <p>
              Google requires a Client ID &amp; Secret once for this app. After saving it once, you
              can sign in and merge 10–20+ Gmail drives with one click each.
            </p>
          </div>
          <button className="btn btn-primary" onClick={onGoToSettings}>
            <Settings size={16} />
            Set Up Google OAuth
          </button>
        </div>
      )}

      <div className="stats-grid">
        <div className="stat-card">
          <span className="stat-label">Total Pooled Capacity</span>
          <strong className="stat-value">{formatBytes(pool.totalBytes)}</strong>
          <span className="muted-sm">
            {pool.accountCount} merged drive{pool.accountCount === 1 ? '' : 's'}
          </span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Available Space</span>
          <strong className="stat-value text-emerald">{formatBytes(pool.freeBytes)}</strong>
          <span className="muted-sm">{(100 - usedPercent).toFixed(1)}% free</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Used Space</span>
          <strong className="stat-value">{formatBytes(pool.usedBytes)}</strong>
          <span className="muted-sm">{pool.fileCount} files stored</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Allocation Policy</span>
          <strong className="stat-value">Most Free Space</strong>
          <span className="muted-sm">Auto-balances across partitions</span>
        </div>
      </div>

      {pool.accounts.length > 0 && (
        <div className="partition-map">
          <div className="partition-map-head">
            <span>Unified Pool Partition Map ({formatBytes(pool.totalBytes)})</span>
            <span className="muted-sm">{pool.accounts.length} partitions</span>
          </div>
          <div className="partition-strip">
            {pool.accounts.map((acc, idx) => {
              const share =
                pool.totalBytes > 0 ? (acc.quota_total / pool.totalBytes) * 100 : 100 / pool.accounts.length;
              return (
                <div
                  key={acc.id}
                  className="partition-slice"
                  style={{
                    width: `${share}%`,
                    background: SLICE_COLORS[idx % SLICE_COLORS.length],
                  }}
                  title={`${acc.email}: ${formatBytes(acc.quota_free)} free of ${formatBytes(
                    acc.quota_total
                  )}`}
                />
              );
            })}
          </div>
        </div>
      )}

      <div className="nodes-actions-bar">
        <div className="row-gap">
          <button
            className="btn btn-primary"
            onClick={oauthConfigured ? onConnectGoogle : onGoToSettings}
          >
            <Plus size={16} />
            {oauthConfigured ? 'Connect Google Account' : 'Configure OAuth to Connect'}
          </button>

          <button
            className="btn btn-secondary"
            onClick={onSyncAll}
            disabled={pool.accountCount === 0}
          >
            <RefreshCw size={15} />
            Sync Quotas
          </button>
        </div>

        <span className="muted-sm">
          Each connected Gmail account adds its 15 GB quota into your unified pool.
        </span>
      </div>

      {pool.accounts.length === 0 ? (
        <div className="empty-state">
          <HardDrive size={44} className="empty-icon" />
          <h3>No Google Drive accounts connected yet</h3>
          <p>
            {oauthConfigured
              ? 'Click "Connect Google Account" above and sign in with each Gmail account you want to merge into your cloud pool.'
              : 'Add your Google Cloud OAuth Client ID once in OAuth Setup, then link as many Gmail accounts as you like.'}
          </p>
          <button
            className="btn btn-primary"
            onClick={oauthConfigured ? onConnectGoogle : onGoToSettings}
          >
            <Plus size={16} />
            {oauthConfigured ? 'Connect First Google Account' : 'Open OAuth Setup'}
          </button>
        </div>
      ) : (
        <div className="nodes-grid">
          {pool.accounts.map((acc, index) => {
            const pct =
              acc.quota_total > 0
                ? Math.min(100, (acc.quota_used / acc.quota_total) * 100)
                : 0;
            return (
              <div key={acc.id} className="node-card">
                <div className="node-card-head">
                  <div className="node-identity">
                    {acc.avatar_url ? (
                      <img src={acc.avatar_url} alt="" className="node-avatar" />
                    ) : (
                      <div className="node-avatar-fallback">
                        <HardDrive size={18} />
                      </div>
                    )}
                    <div>
                      <div className="node-title-row">
                        <span className="node-index">Drive #{index + 1}</span>
                        <span
                          className={`provider-badge ${
                            acc.provider === 'google' ? 'google' : 'sim'
                          }`}
                        >
                          {acc.provider === 'google' ? 'Google Drive' : 'Local Dev Node'}
                        </span>
                      </div>
                      <div className="node-email" title={acc.email}>
                        {acc.email}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`status-dot ${acc.status === 'active' ? 'ok' : 'err'}`}
                    title={acc.last_error || acc.status}
                  >
                    {acc.status === 'active' ? (
                      <CheckCircle2 size={16} />
                    ) : (
                      <AlertCircle size={16} />
                    )}
                  </span>
                </div>

                <div className="node-meter">
                  <div className="meter-track">
                    <div
                      className={`meter-fill ${pct > 85 ? 'warn' : ''}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="meter-labels">
                    <span>
                      <strong>{formatBytes(acc.quota_used)}</strong> used of{' '}
                      {formatBytes(acc.quota_total)}
                    </span>
                    <span className="text-emerald">
                      {formatBytes(acc.quota_free)} free
                    </span>
                  </div>
                </div>

                {acc.last_error && <div className="node-error">{acc.last_error}</div>}

                <div className="node-card-foot">
                  <span className="muted-sm">Synced {formatDate(acc.last_synced_at)}</span>
                  <div className="row-gap">
                    {acc.status === 'error' && acc.provider === 'google' && (
                      <button
                        className="btn btn-primary btn-sm"
                        onClick={onConnectGoogle}
                        title="Re-authorize this Google account"
                      >
                        Reconnect
                      </button>
                    )}
                    <button
                      className="icon-btn"
                      title="View files on this drive"
                      onClick={() => onViewNodeFiles(acc.id)}
                    >
                      <FolderOpen size={15} />
                    </button>
                    <button
                      className="icon-btn"
                      title="Sync quota"
                      onClick={() => onSyncOne(acc.id)}
                    >
                      <RefreshCw size={15} />
                    </button>
                    <button
                      className="icon-btn danger"
                      title="Disconnect drive"
                      onClick={() => onDeleteAccount(acc)}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
