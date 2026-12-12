import React, { useState } from 'react';
import { Cloud, Lock, Mail, User } from 'lucide-react';

export function AuthScreen({ hasAnyUser, desktopAvailable, onAuthenticated }) {
  const [mode, setMode] = useState(hasAnyUser ? 'login' : 'register');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await onAuthenticated(mode, { name, email, password });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <div className="brand" style={{ justifyContent: 'center', padding: 0 }}>
          <div className="brand-icon">
            <Cloud size={22} />
          </div>
          <div>
            <div className="brand-name">UniDrive</div>
            <div className="brand-sub">Unified Google Drive Storage Pool</div>
          </div>
        </div>

        <div className="auth-head">
          <h2>
            {!hasAnyUser
              ? 'Create Your Admin Account'
              : mode === 'login'
                ? 'Sign in to your Drive Pool'
                : 'Create your Drive Pool'}
          </h2>
          <p className="muted-sm">
            {!hasAnyUser
              ? 'First account becomes workspace admin and owns any existing local drives.'
              : 'Each user gets a private, isolated pool of merged Google Drive accounts.'}
          </p>
        </div>

        {hasAnyUser && (
          <div className="auth-tabs">
            <button
              type="button"
              className={`auth-tab ${mode === 'login' ? 'active' : ''}`}
              onClick={() => {
                setMode('login');
                setError('');
              }}
            >
              Sign In
            </button>
            <button
              type="button"
              className={`auth-tab ${mode === 'register' ? 'active' : ''}`}
              onClick={() => {
                setMode('register');
                setError('');
              }}
            >
              Create Account
            </button>
          </div>
        )}

        <form onSubmit={handleSubmit} className="settings-form">
          {mode === 'register' && (
            <div className="form-group">
              <label className="field-label">Your Name</label>
              <div className="input-icon-wrap">
                <User size={16} />
                <input
                  className="input"
                  placeholder="Ayush"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </div>
            </div>
          )}

          <div className="form-group">
            <label className="field-label">Email</label>
            <div className="input-icon-wrap">
              <Mail size={16} />
              <input
                type="email"
                className="input"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
          </div>

          <div className="form-group">
            <label className="field-label">Password</label>
            <div className="input-icon-wrap">
              <Lock size={16} />
              <input
                type="password"
                className="input"
                placeholder="At least 6 characters"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                minLength={6}
                required
              />
            </div>
          </div>

          {error && <div className="node-error">{error}</div>}

          <button type="submit" className="btn btn-primary" disabled={busy} style={{ width: '100%' }}>
            {busy
              ? 'Please wait...'
              : mode === 'login'
                ? 'Sign In'
                : !hasAnyUser
                  ? 'Create Admin Account'
                  : 'Create Account'}
          </button>
        </form>

        <div className="muted-xs" style={{ textAlign: 'center' }}>
          {desktopAvailable
            ? 'Running in Local + Desktop Mode (U:\\ drive mount available)'
            : 'Running in Multi-User Cloud Mode'}
        </div>
      </div>
    </div>
  );
}
