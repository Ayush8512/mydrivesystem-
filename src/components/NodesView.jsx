import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CloudDownload,
  CloudUpload,
  FolderOpen,
  HardDrive,
  Plus,
  RefreshCw,
  Send,
  Settings,
  Trash2,
} from 'lucide-react';
import { formatBytes, formatDate } from '../utils/format.js';

const SLICE_COLORS = ['#1a73e8', '#34a853', '#fbbc04', '#ea4335', '#9334e6', '#00acc1'];

export function NodesView({
  pool,
  oauthConfigured,
  telegramConfigured,
  onConnectGoogle,
  onConnectTelegram,
  onSyncAll,
  onBackupToCloud,
  onSyncCatalog,
  onRecoverAccount,
  onSyncOne,
  onDeleteAccount,
  onViewNodeFiles,
  onGoToSettings,
}) {
  const usedPercent =
    pool.totalBytes > 0 ? Math.min(100, (pool.usedBytes / pool.totalBytes) * 100) : 0;

  return (
    <div className="nodes-page">
      {!oauthConfigured && !telegramConfigured && (
        <div className="setup-callout">
          <div>
            <h4>Configure Telegram API or Google OAuth once</h4>
            <p>
              Set your Telegram API ID/Hash (takes 1 min at my.telegram.org) for unlimited storage,
              or add Google Cloud OAuth credentials for 15 GB Gmail pooling.
            </p>
          </div>
          <button className="btn btn-primary" onClick={onGoToSettings}>
            <Settings size={16} />
            Open API Setup
          </button>
        </div>
      )}

      <div className="stats-grid">
        <div className="stat-card">
          <span className="stat-label">Total Capacity</span>
          <strong className="stat-value">
            {pool.hasUnlimitedTelegram
              ? pool.totalBytes > 0
                ? `Unlimited + ${formatBytes(pool.totalBytes)}`
                : 'Unlimited'
              : formatBytes(pool.totalBytes)}
          </strong>
          <span className="muted-sm">
            {pool.telegramCount} Telegram • {pool.googleCount} Google Drive
          </span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Available Space</span>
          <strong className="stat-value text-emerald">
            {pool.hasUnlimitedTelegram ? 'Unlimited' : formatBytes(pool.freeBytes)}
          </strong>
          <span className="muted-sm">
            {pool.hasUnlimitedTelegram
              ? 'Up to 2 GB/file on Telegram (4 GB Premium)'
              : `${(100 - usedPercent).toFixed(1)}% free`}
          </span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Used Space</span>
          <strong className="stat-value">{formatBytes(pool.usedBytes)}</strong>
          <span className="muted-sm">{pool.fileCount} files stored</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Allocation Policy</span>
          <strong className="stat-value">Smart Pool</strong>
          <span className="muted-sm">Telegram Channels + Drive MFS</span>
        </div>
      </div>

      {pool.accounts.some((a) => a.provider !== 'telegram') && pool.totalBytes > 0 && (
        <div className="partition-map">
          <div className="partition-map-head">
            <span>Google Drive Partition Map ({formatBytes(pool.totalBytes)})</span>
            <span className="muted-sm">
              {pool.accounts.filter((a) => a.provider !== 'telegram').length} finite partition(s)
            </span>
          </div>
          <div className="partition-strip">
            {pool.accounts
              .filter((a) => a.provider !== 'telegram')
              .map((acc, idx) => {
                const share = (acc.quota_total / pool.totalBytes) * 100;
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
        <div className="row-gap" style={{ flexWrap: 'wrap' }}>
          <button
            className="btn btn-primary"
            onClick={onConnectTelegram}
          >
            <Send size={15} />
            Connect Telegram (Unlimited)
          </button>

          <button
            className="btn btn-secondary"
            onClick={oauthConfigured ? onConnectGoogle : onGoToSettings}
          >
            <Plus size={16} />
            {oauthConfigured ? 'Connect Google Drive (15 GB)' : 'Set Up Google OAuth'}
          </button>

          <button
            className="btn btn-secondary"
            onClick={onSyncAll}
            disabled={pool.accountCount === 0}
          >
            <RefreshCw size={15} />
            Sync Quotas
          </button>

          <button
            className="btn btn-secondary"
            onClick={onSyncCatalog}
            disabled={pool.telegramCount + pool.googleCount === 0}
            title="Pull files/folders uploaded from Mobile & push latest index snapshot to Cloud"
          >
            <CloudDownload size={15} />
            Sync Mobile &amp; Cloud Catalog
          </button>

          <button
            className="btn btn-secondary"
            onClick={onBackupToCloud}
            disabled={pool.telegramCount + pool.googleCount === 0}
            title="Save your folder tree & file catalog directly inside Telegram / Google Drive so uninstalling never loses your index"
          >
            <CloudUpload size={15} />
            Backup Catalog to Cloud
          </button>
        </div>
      </div>

      {pool.accounts.length === 0 ? (
        <div className="empty-state">
          <HardDrive size={44} className="empty-icon" />
          <h3>No storage accounts connected yet</h3>
          <p>
            Connect a <strong>Telegram</strong> account for unlimited storage (auto-creates a{' '}
            <code>UniDrive</code> Chat Folder &amp; Private Channels) or merge multiple 15 GB{' '}
            <strong>Google Drive</strong> accounts.
          </p>
          <div className="row-gap" style={{ flexWrap: 'wrap', justifyContent: 'center' }}>
            <button
              className="btn btn-primary"
              onClick={onConnectTelegram}
            >
              <Send size={15} />
              Connect Telegram Storage
            </button>
            <button
              className="btn btn-secondary"
              onClick={oauthConfigured ? onConnectGoogle : onGoToSettings}
            >
              <Plus size={16} />
              Connect Google Drive
            </button>
          </div>
        </div>
      ) : (
        <div className="nodes-grid">
          {pool.accounts.map((acc, index) => {
            const isTelegram = acc.provider === 'telegram';
            const pct =
              !isTelegram && acc.quota_total > 0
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
                        {isTelegram ? <Send size={17} /> : <HardDrive size={18} />}
                      </div>
                    )}
                    <div>
                      <div className="node-title-row">
                        <span className="node-index">Node #{index + 1}</span>
                        <span
                          className={`provider-badge ${
                            isTelegram ? 'telegram' : acc.provider === 'google' ? 'google' : 'sim'
                          }`}
                        >
                          {isTelegram
                            ? 'Telegram Cloud'
                            : acc.provider === 'google'
                              ? 'Google Drive'
                              : 'Local Dev Node'}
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

                {isTelegram ? (
                  <div className="node-meter">
                    <div className="meter-track">
                      <div className="meter-fill" style={{ width: '100%', background: '#0088cc' }} />
                    </div>
                    <div className="meter-labels">
                      <span>
                        <strong>{formatBytes(acc.quota_used)}</strong> stored
                      </span>
                      <span className="text-emerald">
                        Unlimited ({formatBytes(acc.quota_free)}/file)
                      </span>
                    </div>
                  </div>
                ) : (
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
                      <span className="text-emerald">{formatBytes(acc.quota_free)} free</span>
                    </div>
                  </div>
                )}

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
                      title="View files on this node"
                      onClick={() => onViewNodeFiles(acc.id)}
                    >
                      <FolderOpen size={15} />
                    </button>
                    {acc.provider !== 'local_sim' && (
                      <button
                        className="icon-btn"
                        title="Scan & recover existing UniDrive files/folders from this account"
                        onClick={() => onRecoverAccount(acc)}
                      >
                        <CloudDownload size={15} />
                      </button>
                    )}
                    <button
                      className="icon-btn"
                      title="Sync quota"
                      onClick={() => onSyncOne(acc.id)}
                    >
                      <RefreshCw size={15} />
                    </button>
                    <button
                      className="icon-btn danger"
                      title="Disconnect"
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
