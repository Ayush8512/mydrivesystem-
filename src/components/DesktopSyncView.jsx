import React, { useEffect, useState } from 'react';
import {
  Download,
  FolderOpen,
  HardDrive,
  Monitor,
  Pause,
  Play,
  RefreshCw,
  Save,
  Unplug,
} from 'lucide-react';
import { formatDate } from '../utils/format.js';

export function DesktopSyncView({
  syncStatus,
  onSaveSyncSettings,
  onRunSyncNow,
  onMountDrive,
  onUnmountDrive,
  onOpenFolder,
}) {
  const [folderPath, setFolderPath] = useState(syncStatus?.folderPath || '');
  const [driveLetter, setDriveLetter] = useState(syncStatus?.driveLetter || 'U:');
  const [intervalSec, setIntervalSec] = useState(syncStatus?.intervalSec || 6);
  const [autoMount, setAutoMount] = useState(Boolean(syncStatus?.autoMount));
  const [autoStart, setAutoStart] = useState(Boolean(syncStatus?.autoStart));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (syncStatus) {
      setFolderPath(syncStatus.folderPath || '');
      setDriveLetter(syncStatus.driveLetter || 'U:');
      setIntervalSec(syncStatus.intervalSec || 6);
      setAutoMount(Boolean(syncStatus.autoMount));
      setAutoStart(Boolean(syncStatus.autoStart));
    }
  }, [syncStatus]);

  async function handleSave(e) {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveSyncSettings({
        folderPath,
        driveLetter,
        intervalSec: Number(intervalSec),
        autoMount,
        autoStart,
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="nodes-page">
      <div className="stats-grid">
        <div className="stat-card">
          <span className="stat-label">Auto-Sync Status</span>
          <strong className="stat-value">
            {syncStatus?.syncing
              ? 'Syncing...'
              : syncStatus?.enabled
                ? 'Active'
                : 'Paused'}
          </strong>
          <span className="muted-sm">
            {syncStatus?.lastSyncAt
              ? `Last synced ${new Date(syncStatus.lastSyncAt).toLocaleTimeString()}`
              : 'Not synced yet'}
          </span>
        </div>

        <div className="stat-card">
          <span className="stat-label">Windows Drive Mount</span>
          <strong className="stat-value">
            {syncStatus?.isMounted ? `${syncStatus.driveLetter}\\ Mounted` : 'Not Mounted'}
          </strong>
          <span className="muted-sm">
            {syncStatus?.isMounted
              ? 'Visible in Windows File Explorer → This PC'
              : `Mount as ${driveLetter}\\ for Explorer access`}
          </span>
        </div>

        <div className="stat-card">
          <span className="stat-label">Sync Mode</span>
          <strong className="stat-value">2-Way Mirror</strong>
          <span className="muted-sm">Local folder ↔ 150–300 GB Google Pool</span>
        </div>
      </div>

      <div className="nodes-actions-bar">
        <div className="row-gap" style={{ flexWrap: 'wrap' }}>
          <button
            className={`btn ${syncStatus?.enabled ? 'btn-secondary' : 'btn-primary'}`}
            onClick={() => onSaveSyncSettings({ enabled: !syncStatus?.enabled })}
          >
            {syncStatus?.enabled ? <Pause size={15} /> : <Play size={15} />}
            {syncStatus?.enabled ? 'Pause Auto-Sync' : 'Enable Auto-Sync'}
          </button>

          <button
            className="btn btn-secondary"
            onClick={onRunSyncNow}
            disabled={syncStatus?.syncing}
          >
            <RefreshCw size={15} />
            {syncStatus?.syncing ? 'Syncing...' : 'Sync Now'}
          </button>

          {syncStatus?.isMounted ? (
            <button className="btn btn-secondary" onClick={onUnmountDrive}>
              <Unplug size={15} />
              Unmount {syncStatus.driveLetter}
            </button>
          ) : (
            <button className="btn btn-primary" onClick={onMountDrive}>
              <HardDrive size={15} />
              Mount as {driveLetter}\ Drive
            </button>
          )}

          <button className="btn btn-secondary" onClick={onOpenFolder}>
            <FolderOpen size={15} />
            Open Sync Folder
          </button>
        </div>

        <a className="btn btn-secondary" href="/api/sync/launcher" download="UniDrive-Desktop.cmd">
          <Monitor size={15} />
          Desktop App Shortcut
        </a>
      </div>

      {syncStatus?.lastError && <div className="node-error">{syncStatus.lastError}</div>}

      <div className="settings-card">
        <h3>Sync Folder &amp; Drive Letter Settings</h3>
        <form onSubmit={handleSave} className="settings-form">
          <div className="form-group">
            <label className="field-label">Local Mirror Folder Path</label>
            <input
              className="input"
              value={folderPath}
              onChange={(e) => setFolderPath(e.target.value)}
              placeholder="d:\newone\data\UniDrive_Sync"
              required
            />
            <span className="muted-xs">
              Any file or folder you drop here (or in {driveLetter}\) automatically syncs across
              your connected Google Drive accounts.
            </span>
          </div>

          <div className="row-gap" style={{ flexWrap: 'wrap' }}>
            <div className="form-group" style={{ flex: 1, minWidth: 160 }}>
              <label className="field-label">Windows Drive Letter</label>
              <select
                className="input"
                value={driveLetter}
                onChange={(e) => setDriveLetter(e.target.value)}
              >
                {['U:', 'V:', 'W:', 'X:', 'Y:', 'Z:'].map((d) => (
                  <option key={d} value={d}>
                    {d}\ (UniDrive)
                  </option>
                ))}
              </select>
            </div>

            <div className="form-group" style={{ flex: 1, minWidth: 160 }}>
              <label className="field-label">Sync Interval (seconds)</label>
              <select
                className="input"
                value={intervalSec}
                onChange={(e) => setIntervalSec(Number(e.target.value))}
              >
                <option value={3}>Every 3s (Fast)</option>
                <option value={6}>Every 6s (Balanced)</option>
                <option value={15}>Every 15s</option>
                <option value={60}>Every 60s</option>
              </select>
            </div>
          </div>

          <div className="form-group" style={{ gap: 6 }}>
            <label className="checkbox-row" style={{ marginTop: 0 }}>
              <input
                type="checkbox"
                checked={autoMount}
                onChange={(e) => setAutoMount(e.target.checked)}
              />
              <span>Auto-mount {driveLetter}\ in This PC whenever UniDrive starts</span>
            </label>
            <label className="checkbox-row" style={{ marginTop: 0 }}>
              <input
                type="checkbox"
                checked={autoStart}
                onChange={(e) => setAutoStart(e.target.checked)}
              />
              <span>
                Start UniDrive automatically on Windows login (resumes pending uploads after reboot)
              </span>
            </label>
          </div>

          <div className="row-gap">
            <button type="submit" className="btn btn-primary" disabled={saving}>
              <Save size={15} />
              {saving ? 'Saving...' : 'Save Sync Config'}
            </button>
          </div>
        </form>
      </div>

      <div className="settings-card">
        <div className="modal-header">
          <h3>Recent Desktop Sync Activity</h3>
          <span className="muted-sm">
            {syncStatus?.logs?.length || 0} recent event(s)
          </span>
        </div>

        {!syncStatus?.logs?.length ? (
          <p className="muted-sm" style={{ margin: 0 }}>
            No sync activity yet. Drop a file in your sync folder or click <strong>Sync Now</strong>.
          </p>
        ) : (
          <div className="table-wrap">
            <table className="drive-table">
              <thead>
                <tr>
                  <th>Action</th>
                  <th>Path</th>
                  <th>Detail</th>
                  <th>Time</th>
                </tr>
              </thead>
              <tbody>
                {syncStatus.logs.slice(0, 20).map((log) => (
                  <tr key={log.id}>
                    <td>
                      <span className="node-pill virtual">{log.action}</span>
                    </td>
                    <td>{log.relPath || '—'}</td>
                    <td className="muted-sm">{log.detail}</td>
                    <td className="muted-sm">{formatDate(log.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
