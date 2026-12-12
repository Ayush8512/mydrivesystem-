# UniDrive — Unified Google Drive Storage Pool (Desktop + Multi-User Cloud)

Merge multiple 15 GB Google Drive accounts (10–20+ accounts = **150–300+ GB**) into one unified cloud drive. Runs as a **Windows Desktop App (Electron + System Tray + `U:\` drive mount)** or as a **Multi-User Cloud Web App**.

## Features
- **Multi-User Isolation:** Built-in Sign Up / Sign In with salted `scrypt` passwords and signed HTTP-only session cookies (`unidrive_session`).
- **Most-Free-Space (MFS) Routing:** Automatically places uploads on whichever connected Google Drive has the most free space.
- **5 GB Max Single-File Guard:** Configurable per-file upload limit (defaults to 5 GB) with streaming multipart uploads and live cancellation.
- **Google Drive Web Features:** Unified Pool, Recent, Starred, Trash (Restore & Empty Trash), Folder Upload (preserving subfolders), Inline Preview, and SHA-256 File Details.
- **Drive for Desktop (Local Windows Mode):** 2-way folder mirror sync, System Tray integration, and 1-click **`U:\` drive letter mount** in Windows File Explorer.
- **Dual Database Support:** Zero-config local **SQLite** (`data/unidrive.db`) OR **PostgreSQL** (`DATABASE_URL` for Neon, Supabase, or Render).

## Run Locally (Web Server)

```powershell
npm install
npm run build
npm start
```

Open `http://localhost:4000` and create your first account (automatically becomes Workspace Admin).

## Run / Build Windows Desktop App (Electron)

```powershell
# Launch desktop app window with System Tray
npm run desktop

# Build Windows NSIS installer into release/
npm run dist:win
```

## Automated Releases & Free Code Signing (GitHub Actions + SignPath)
- `.github/workflows/ci.yml` runs `npm test` and `npm run build` on every push.
- `.github/workflows/release.yml` builds the Windows NSIS installer when you push a version tag:
  ```powershell
  git tag v1.0.0
  git push origin v1.0.0
  ```
- To remove Windows SmartScreen warnings for open-source releases, connect this public MIT-licensed repo to **[SignPath Foundation](https://about.signpath.io/product/open-source)** and trigger the GitHub Actions workflow artifact signing.

## Deploy Free in the Cloud (Render + Neon / Supabase Postgres)
1. Create a free PostgreSQL database on [Neon](https://neon.tech) or [Supabase](https://supabase.com) and copy its `DATABASE_URL`.
2. Deploy this repo to [Render](https://render.com) using `render.yaml` (Free plan).
3. Set environment variables on Render:
   - `DATABASE_URL`, `DISABLE_DESKTOP_SYNC=true`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI=https://<your-app>.onrender.com/api/accounts/google/callback`.
4. Add that Redirect URI to your Google Cloud Console OAuth Client.

## License
[MIT](LICENSE)
