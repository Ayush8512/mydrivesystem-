import crypto from 'node:crypto';
import express from 'express';
import {
  clearSessionCookie,
  hashPassword,
  isDesktopAvailable,
  setSessionCookie,
  signSession,
  verifyPassword,
} from '../auth.js';

export function createAuthRouter(db) {
  const router = express.Router();

  router.get('/me', async (req, res, next) => {
    try {
      const countRow = await db.get('SELECT COUNT(*) AS count FROM users');
      const userCount = Number(countRow?.count || 0);

      res.json({
        user: req.user || null,
        hasAnyUser: userCount > 0,
        desktopAvailable: isDesktopAvailable(),
        dbDialect: db.dialect,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/register', async (req, res, next) => {
    try {
      const email = String(req.body?.email || '')
        .trim()
        .toLowerCase();
      const name = String(req.body?.name || '').trim();
      const password = String(req.body?.password || '');

      if (!email || !email.includes('@')) {
        return res.status(400).json({ error: 'Valid email is required.' });
      }
      if (!name) {
        return res.status(400).json({ error: 'Display name is required.' });
      }
      if (password.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters.' });
      }

      const existing = await db.get('SELECT id FROM users WHERE email = ?', [email]);
      if (existing) {
        return res.status(409).json({ error: 'An account with this email already exists.' });
      }

      const countRow = await db.get('SELECT COUNT(*) AS count FROM users');
      const isFirstUser = Number(countRow?.count || 0) === 0;
      const role = isFirstUser ? 'admin' : 'user';
      const id = crypto.randomUUID();
      const now = new Date().toISOString();

      await db.run(
        `INSERT INTO users (id, email, name, password_hash, role, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [id, email, name, hashPassword(password), role, now]
      );

      // Claim any legacy single-user rows when the very first admin account is created
      if (isFirstUser) {
        await db.run('UPDATE accounts SET user_id = ? WHERE user_id IS NULL', [id]);
        await db.run('UPDATE folders SET user_id = ? WHERE user_id IS NULL', [id]);
        await db.run('UPDATE files SET user_id = ? WHERE user_id IS NULL', [id]);
        await db.run('UPDATE sync_state SET user_id = ? WHERE user_id IS NULL', [id]);
      }

      const user = await db.get(
        'SELECT id, email, name, role, created_at FROM users WHERE id = ?',
        [id]
      );
      setSessionCookie(res, signSession(user.id));

      res.status(201).json({
        user,
        desktopAvailable: isDesktopAvailable(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', async (req, res, next) => {
    try {
      const email = String(req.body?.email || '')
        .trim()
        .toLowerCase();
      const password = String(req.body?.password || '');

      const userRow = await db.get('SELECT * FROM users WHERE email = ?', [email]);
      if (!userRow || !verifyPassword(password, userRow.password_hash)) {
        return res.status(401).json({ error: 'Invalid email or password.' });
      }

      setSessionCookie(res, signSession(userRow.id));
      res.json({
        user: {
          id: userRow.id,
          email: userRow.email,
          name: userRow.name,
          role: userRow.role,
          created_at: userRow.created_at,
        },
        desktopAvailable: isDesktopAvailable(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', (_req, res) => {
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  router.post('/desktop-auto', async (_req, res, next) => {
    try {
      if (!isDesktopAvailable()) {
        return res.status(403).json({ error: 'Desktop auto-login is disabled in cloud mode.' });
      }

      let user = await db.get(
        "SELECT id, email, name, role, created_at FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1"
      );
      if (!user) {
        user = await db.get(
          'SELECT id, email, name, role, created_at FROM users ORDER BY created_at ASC LIMIT 1'
        );
        if (user && user.role !== 'admin') {
          await db.run("UPDATE users SET role = 'admin' WHERE id = ?", [user.id]);
          user = { ...user, role: 'admin' };
        }
      }

      if (!user) {
        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        const randomSecret = crypto.randomBytes(24).toString('hex');
        await db.run(
          `INSERT INTO users (id, email, name, password_hash, role, created_at)
           VALUES (?, ?, ?, ?, 'admin', ?)`,
          [id, 'local@unidrive.app', 'My UniDrive', hashPassword(randomSecret), now]
        );
        await db.run('UPDATE accounts SET user_id = ? WHERE user_id IS NULL', [id]);
        await db.run('UPDATE folders SET user_id = ? WHERE user_id IS NULL', [id]);
        await db.run('UPDATE files SET user_id = ? WHERE user_id IS NULL', [id]);
        await db.run('UPDATE sync_state SET user_id = ? WHERE user_id IS NULL', [id]);
        user = await db.get(
          'SELECT id, email, name, role, created_at FROM users WHERE id = ?',
          [id]
        );
      }

      setSessionCookie(res, signSession(user.id));
      res.json({
        user,
        desktopAvailable: true,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
