<div align="center">

# OmniDrive Pool (UniDrive)

**Unified Multi-Cloud Storage & Google Photos Pool — Merge Telegram (Unlimited) & Google Drive (15 GB × N) Across Windows Desktop & Android Mobile**

[![Website](https://img.shields.io/badge/Website-omnidrive--pool.vercel.app-B9FF66?style=flat&logo=vercel&logoColor=191A23)](https://omnidrive-pool.vercel.app)
[![CI](https://github.com/Ayush8512/mydrivesystem-/actions/workflows/ci.yml/badge.svg)](https://github.com/Ayush8512/mydrivesystem-/actions/workflows/ci.yml)
[![Release](https://github.com/Ayush8512/mydrivesystem-/actions/workflows/release.yml/badge.svg)](https://github.com/Ayush8512/mydrivesystem-/actions/workflows/release.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js 24](https://img.shields.io/badge/Node.js-24+-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Electron](https://img.shields.io/badge/Desktop-Windows%20%7C%20Electron-47848F?logo=electron&logoColor=white)](https://github.com/Ayush8512/mydrivesystem-/releases/latest)
[![Android](https://img.shields.io/badge/Mobile-Android%20%7C%20Flutter-02569B?logo=flutter&logoColor=white)](https://github.com/Ayush8512/mydrivesystem-/releases/latest)

[Live Website (Vercel)](https://omnidrive-pool.vercel.app) · [Download Windows & Android](https://github.com/Ayush8512/mydrivesystem-/releases/latest) · [Features](#features) · [Architecture](#architecture) · [Quick Start](#quick-start) · [Backup & Recovery](#backup--uninstall-safety) · [Cloud Deploy](#cloud-deployment-free-tier)

</div>

---

## Overview

**UniDrive** turns your existing **Telegram account** (unlimited cloud storage, up to 2 GB/file free or 4 GB Premium) and multiple **Google Drive accounts** (15 GB each × 10–20+ accounts = 150–300+ GB) into a single unified cloud drive with a Google Drive–style interface, Windows File Explorer integration (`U:\`), and multi-user isolation.

---

## Features

- **Telegram MTProto Unlimited Storage (`GramJS`):**
  - Connect with Phone + OTP (+ 2FA if enabled).
  - Automatically creates a **`UniDrive`** Chat Folder and **`UniDrive - Root`** Private Channel in your Telegram sidebar on first login (gracefully falls back if Telegram's 10-folder limit is full).
  - Optionally link top-level UniDrive folders to dedicated Private Channels (`UniDrive - <Folder>`).
- **Google Drive Multi-Account Pooling:**
  - Connect unlimited 15 GB Gmail accounts via OAuth 2.0 (`drive.file` least-privilege scope inside `UniDrive_Pool`).
  - Automatic **Most-Free-Space (MFS)** routing places each upload on whichever node has the most headroom.
- **Rich File Explorer & Media Experience:**
  - **Cached Real Photo Thumbnails** (`GET /api/drive/files/:id/thumbnail`) using Telegram's lightweight built-in thumbnails.
  - **Photo Lightbox** with keyboard (`←` / `→`) navigation, plus inline preview for PDF, video, audio, and code/text.
  - **Bulk Select & Move**, **Folder Upload** (preserves nested directory trees), **Starred**, **Recent**, and **Trash** (Restore / Empty Trash).
  - **Configurable Max File Guard** (defaults to `5 GB` per file, adjustable up to `14 GB`).
- **Drive for Desktop (Windows):**
  - Mount your pool as a real drive letter (`U:\` – `Z:\`) in **This PC** with a custom **UniDrive** icon & label, 2-way folder mirror sync, and System Tray controls.
- **Multi-User Auth & Dual Database:**
  - Salted `scrypt` authentication + HMAC-SHA256 `HttpOnly` session cookies with per-user isolation (`user_id`).
  - Zero-config **SQLite** locally (`node:sqlite`), or **PostgreSQL** (`DATABASE_URL`) for cloud hosting.
- **Cloud Backup & Recovery:**
  - **Backup Catalog to Cloud** saves your folder tree & file index into Telegram (`#UNIDRIVE_INDEX_V1`) and Google Drive (`.unidrive-index.json`).
  - **Scan & Recover** rebuilds your folders and files directly from Telegram channels or Google Drive `UniDrive_Pool` even on a brand-new PC.

---

## Architecture

```text
┌───────────────────────────┐
│   React + Vite Frontend   │  Grid/List Explorer, Thumbnails, Lightbox, Nodes, Sync
└─────────────┬─────────────┘
              │ HTTP / Multipart Streaming / Auth Cookies
┌─────────────▼─────────────┐
│   Express API (Node 24)   │  Auth, MFS Allocator, Thumbnail Cache, Sync Engine
├─────────────┬─────────────┤
│  AES-256-GCM Token Vault  │  SQLite (local)  <──or──>  PostgreSQL (cloud)
└──────┬──────────────┬─────┘
       │              │
┌──────▼──────┐ ┌─────▼────────────────┐
│ Google Drive│ │ Telegram MTProto     │
│ API v3      │ │ (UniDrive Channels)  │
└─────────────┘ └──────────────────────┘
```

---

## Quick Start

### Option 1: Official Website / Prebuilt Installers (`.exe` & `.apk`)
- **Website:** Visit [omnidrive-pool.vercel.app](https://omnidrive-pool.vercel.app) for one-click downloads of both Windows Desktop and Android Mobile.
- **Windows Desktop:** Download `UniDrive.Setup.x.x.x.exe` (or `.appx`) from [GitHub Releases](https://github.com/Ayush8512/mydrivesystem-/releases/latest) *(free code signing for open-source Windows builds uses [SignPath Foundation](https://signpath.org/) — until signing is active, click **More info → Run anyway** if SmartScreen prompts)*.
- **Android Mobile:** Download `OmniDrive-Mobile.apk` from [GitHub Releases](https://github.com/Ayush8512/mydrivesystem-/releases/latest) — works standalone directly with Telegram channels and syncs automatically with your Desktop pool.

### Option 2: Run from Source (Windows / macOS / Linux)
Requires **Node.js 24+**.

```powershell
git clone https://github.com/Ayush8512/mydrivesystem-.git
cd mydrivesystem-
npm install
npm run build
npm start
```

Open `http://localhost:4000`, or launch the Electron desktop window directly:

```powershell
npm run desktop
```

---

## Connecting Storage Providers

### Telegram (Fastest — 1 Minute)
1. Sign in at [my.telegram.org/apps](https://my.telegram.org/apps) and create an app under **API development tools**.
2. Open **UniDrive → OAuth Setup**, enter your `api_id` and `api_hash`, and click **Save Settings**.
3. Go to **Connected Drives → Connect Telegram (Unlimited)** and verify with OTP.

### Google Drive (Optional — 15 GB per Gmail)
1. In [Google Cloud Console](https://console.cloud.google.com/apis/library/drive.googleapis.com), create a project and enable **Google Drive API**.
2. Configure **OAuth Consent Screen** (**External → Testing**) and add your Gmail accounts under **Test users**.
3. Create an **OAuth Client ID** (**Web application**) with Redirect URI `http://localhost:4000/api/accounts/google/callback`.
4. Save the `Client ID` and `Client Secret` in **UniDrive → OAuth Setup**, then connect each Gmail from **Connected Drives**.

---

## Backup & Uninstall Safety

- **Your files never live inside the app:** Photos, videos, and documents live safely in your **Telegram Private Channels** and **Google Drive (`UniDrive_Pool`)**.
- **Uninstalling preserves local data:** The Windows installer sets `deleteAppDataOnUninstall: false`, keeping `%APPDATA%\UniDrive\data` intact across uninstalls/upgrades.
- **Switching PCs or formatting Windows:**
  1. Click **Backup Catalog to Cloud** in **Connected Drives** (or download a local `.db` backup in **OAuth Setup**).
  2. On your new PC, reconnect your Telegram / Google account and click the **Scan & Recover** (cloud download) icon on the node card — UniDrive restores your folder tree and file catalog automatically.

---

## Cloud Deployment (Free Tier)

Deploy as a multi-user web app on **Render** + **Neon / Supabase PostgreSQL** using [`render.yaml`](render.yaml):

1. Create a free PostgreSQL database on [Neon](https://neon.tech) or [Supabase](https://supabase.com) and copy its `DATABASE_URL`.
2. Create a new **Blueprint** or **Web Service** on [Render](https://render.com) connected to this repository.
3. Set environment variables:
   - `DATABASE_URL` = your Postgres connection string
   - `DISABLE_DESKTOP_SYNC` = `true`
   - `TELEGRAM_API_ID` & `TELEGRAM_API_HASH` (and/or `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`)

---

## Development & Tests

```powershell
# Run automated test suite (auth, isolation, MFS pooling, limits, sync, thumbnails)
npm test

# Run dev servers (Express API :4000 + Vite HMR :5173)
npm run dev

# Package Windows NSIS installer into release/
npm run dist:win
```

---

## License & Acknowledgments

- Licensed under the [MIT License](LICENSE) — Copyright © 2026 Ayush Pandey.
- See [PRIVACY.md](PRIVACY.md) for our privacy policy.
- Free code signing for Windows open-source releases is provided/applied via [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).
