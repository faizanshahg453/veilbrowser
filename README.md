<div align="center">
  <img src="assets/icon.png" alt="VeilBrowser Logo" width="96" height="96" />
  <h1>VeilBrowser</h1>
  <p>
    <strong>Multi-profile Anti-Detect Browser for isolated browser sessions, social automation &amp; MCP AI agents.</strong>
  </p>
  <p>
    <a href="https://github.com/faizanshahg453/veilbrowser/releases/latest">
      <img src="https://img.shields.io/github/v/release/faizanshahg453/veilbrowser?style=flat-square&logo=github&color=6366f1" alt="Latest Release" />
    </a>
    <a href="https://github.com/faizanshahg453/veilbrowser/actions/workflows/release.yml">
      <img src="https://img.shields.io/github/actions/workflow/status/faizanshahg453/veilbrowser/release.yml?branch=main&style=flat-square&logo=githubactions&label=CI%20%2F%20Build" alt="Build Status" />
    </a>
    <img src="https://img.shields.io/badge/Electron-35-47848F?style=flat-square&logo=electron" alt="Electron 35" />
    <img src="https://img.shields.io/badge/Platform-Windows%20x64-0078D6?style=flat-square&logo=windows" alt="Windows x64" />
    <img src="https://img.shields.io/badge/MCP-35%20Tools-10b981?style=flat-square" alt="35 MCP Tools" />
    <img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="MIT License" />
  </p>
  <p>
    <a href="#-download--install">Download</a> •
    <a href="#-key-features">Features</a> •
    <a href="#-mcp-server-for-ai-agents">MCP Server</a> •
    <a href="#-local-rest-api">REST API</a> •
    <a href="#-development--testing">Development</a> •
    <a href="#-building--releases">Building</a>
  </p>
</div>

---

**VeilBrowser** is an Electron + Chromium desktop anti-detect browser built to manage **1,000+ isolated browser profiles** with coherent hardware/OS fingerprints, zero-leak local proxy & DoH DNS routing, per-profile taskbar identity badges, encrypted 2FA & cloud backup, social automation workflows, and native **Model Context Protocol (MCP)** integration for AI agents.

---

## 📦 Download & Install

Grab the latest Windows (`x64`) release directly from [**GitHub Releases**](https://github.com/faizanshahg453/veilbrowser/releases/latest):

| Package | Description | Download |
| --- | --- | --- |
| **Setup Installer** | NSIS installer with Start Menu/Desktop shortcuts & auto-update support (`latest.yml`) | [`VeilBrowser-Setup-1.0.1.exe`](https://github.com/faizanshahg453/veilbrowser/releases/download/v1.0.1/VeilBrowser-Setup-1.0.1.exe) |
| **Portable Build** | Standalone single-file executable — run directly without installation | [`VeilBrowser-Portable-1.0.1.exe`](https://github.com/faizanshahg453/veilbrowser/releases/download/v1.0.1/VeilBrowser-Portable-1.0.1.exe) |

> **Tip:** Unsigned public builds may trigger a Windows SmartScreen prompt on first launch (*More info → Run anyway*). See [BUILD_AND_SIGN.md](BUILD_AND_SIGN.md) for EV/OV code-signing instructions.

---

## ✨ Key Features

### 🛡️ Coherent Fingerprint & Anti-Detect Engine
- **6 OS & Device Presets:** Generate internally consistent profiles for `windows11`, `windows10`, `macos_arm`, `macos_intel`, `linux`, and `android_mobile` (with device-aligned GPU vendors/renderers, DPR, screen/taskbar geometry, and Chromium Client Hints).
- **MAIN-World & Worker Isolation:** Masks `navigator.webdriver` (`false`), spoofs `Canvas` / `WebGL` / `AudioContext` deterministically per profile seed, enforces custom OS font sets, blocks WebRTC local IP leaks, and aligns `Sec-CH-UA-*` HTTP headers via MV3 DeclarativeNetRequest (`src/main/extensionBuilder.js`).
- **DST-Aware Timezone Matching:** Automatically aligns `Intl.DateTimeFormat`, `Date.prototype.getTimezoneOffset`, `Date.prototype.toString`, and `Date.prototype.toLocaleTimeString` to your proxy's geo timezone — or locks to a global/per-profile override in **Settings → Default Timezone**.

### 🌐 Low-Latency Proxy Bridge & DNS Leak Prevention
- **Universal Proxy Support:** Supports `HTTP`, `HTTPS`, `SOCKS4`, `SOCKS4a`, and authenticated `SOCKS5` proxies (`src/main/proxyBridge.js`) without Chrome proxy auth popups.
- **Zero DNS Leaks:** Routes target hostname resolution through exit-tunneled DNS-over-HTTPS (DoH) instead of falling back to local ISP DNS.
- **High-Speed Connection Pooling:** Warm `SOCKS5` pre-auth connection pool and endpoint cache keep multi-tab browsing snappy.
- **Named Proxy Pool Manager:** Store labeled proxies (preserving distinct labels sharing an IP/port), batch-check latency/IP/geo, detect failed proxies, and rotate unused proxies across profiles.

### 🗂️ 1,000+ Profile Scale, Low RAM & Taskbar Badges
- **WAL-Backed Storage:** Fast JSON index + Write-Ahead Log (`src/main/profileStore.js`) with lazy-loaded fingerprints, folders, tags, notes, bulk updates, cloning, and Recycle Bin restore.
- **Storage & Memory Optimization:** Built-in cache pruning (`pruneInactiveCaches`) removes Chromium component/model bloat while preserving cookies and logins, paired with configurable Low-RAM concurrent launch caps.
- **GoLogin-Style Taskbar Badges:** Each launched profile window displays a unique color-coded, multi-line badge icon via a compiled native helper (`src/main/taskbarIcon.js`, `src/main/VeliIconHelper.cs`).
- **Multi-Engine Support:** Auto-detects Chrome, Chrome for Testing (with built-in one-click installer), Microsoft Edge, Brave, Firefox, and Camoufox (`src/main/browserManager.js`).

### 🔐 Vault, Sync, Teams & Built-In Automation
- **Encrypted 2FA & Account Vault:** AES-256-GCM encryption (`src/main/vaultCrypto.js`) for stored credentials, TOTP secrets (`src/main/totp.js`), and bulk account imports (`Cookie + 2FA`, `OAuth2`, JSON/Netscape).
- **Encrypted S3 / R2 Cloud Sync:** Compresses and AES-256-GCM encrypts profile sessions (`Cookies`, `Local Storage`, `IndexedDB`, `Preferences`, `Login Data`) for push/pull sync (`src/main/cloudSync.js`).
- **37 Platform Presets & Social Automation:** Ready-to-use warm-up (`warmupRunner.js`), batch auto-login (`autoLoginRunner.js`), carousel/video publishing (`autoPublisher.js`), and deduplicated engagement Auto-DM (`autoDmRunner.js`), with remote hot-reloadable selectors (`selectorRegistry.js`).
- **Team RBAC & Job Queue:** Profile locking, audit logs, role-based access control (`teamManager.js`), and prioritized retryable background tasks (`jobQueue.js`).

---

## 🤖 MCP Server for AI Agents

VeilBrowser includes a standalone **Model Context Protocol (MCP)** server exposing **35 tools** over Chrome DevTools Protocol (CDP) for Claude Desktop, Cursor, Antigravity, VS Code Copilot, and Windsurf (`src/mcp/server.js`).

- **GUI Sync Mode (Auto):** Automatically connects to the running desktop app's `LocalApiServer` (`http://127.0.0.1:45777`) so agent actions mirror in the UI.
- **Standalone Mode (Auto):** Automatically reads/writes `data/` and drives Chrome via CDP even when the GUI app is closed.

Add to your AI client's MCP config (`claude_desktop_config.json`, `.cursor/mcp.json`, or `mcp_config.json`):

```json
{
  "mcpServers": {
    "veilbrowser": {
      "command": "node",
      "args": ["C:/path/to/veilbrowser/src/mcp/server.js"]
    }
  }
}
```

See [**src/mcp/README.md**](src/mcp/README.md) for the complete 35-tool reference (`list_profiles`, `launch_profile`, `get_cookies`, `browser_navigate`, `browser_click`, `browser_type`, `browser_upload_files`, `publish_post`, `run_auto_dm`, etc.) and environment variables (`ADB_DATA_DIR`, `ADB_API_URL`, `ADB_API_TOKEN`).

---

## 🔌 Local REST API

When running, VeilBrowser exposes a localhost-only REST API at `http://127.0.0.1:45777` authenticated with a Bearer token stored in `data/settings.json`:

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Health check & server status |
| `GET` / `POST` | `/api/profiles` | List paginated profiles or create a profile |
| `POST` | `/api/profiles/:id/start` | Launch profile with proxy bridge & CDP port |
| `POST` | `/api/profiles/:id/stop` | Gracefully stop a running profile |
| `GET` / `POST` | `/api/profiles/:id/cookies` | Export or inject cookies via CDP |
| `GET` | `/api/profiles/:id/totp` | Generate live 2FA code from encrypted vault |
| `GET` / `POST` | `/api/proxies` | List or add named proxies (`HTTP`/`SOCKS4`/`SOCKS5`) |
| `POST` | `/api/proxies/check` | Verify proxy IP, geolocation & latency |
| `POST` | `/api/publish` / `/api/autodm` / `/api/warmup` | Trigger headless automation runners |
| `POST` | `/api/system/prune-cache` | Clean Chromium cache bloat across inactive profiles |

---

## 💻 Development & Testing

### Prerequisites
- **Node.js** `20+`
- **Windows 10/11** (`x64`) with Chromium / Google Chrome / Chrome for Testing / Edge installed for real-browser CDP e2e tests

### Run From Source
```powershell
git clone https://github.com/faizanshahg453/veilbrowser.git
cd veilbrowser
npm install
npm test
npm start
```
Or double-click `Launch Anti Detect Browser.bat` on Windows after `npm install`.

### Test Suite
```powershell
npm test
```
Runs `node --test` across `tests/core.test.js`, `tests/mcp.test.js`, `tests/autologin.test.js`, and `tests/e2e.test.js` (**53 automated tests**, including real Chromium CDP anti-detect verification, TOTP login, cookie export/import, S3/R2 encrypted cloud sync, proxy bridge relay, and MCP protocol verification).

---

## 🏗️ Project Architecture

```text
veilbrowser/
├── src/
│   ├── main/                    # Electron main process, browser & network core
│   │   ├── main.js              # App lifecycle, IPC handlers, auto-updater wiring
│   │   ├── browserLauncher.js   # Profile launch, CDP port allocation, cache cleanup
│   │   ├── browserManager.js    # Engine detection, Chrome for Testing download & ACLs
│   │   ├── fingerprintGenerator.js # 6 OS presets, 37 platforms, geo/timezone alignment
│   │   ├── extensionBuilder.js  # MV3 anti-detect injector, Worker & DNR Sec-CH-UA rules
│   │   ├── proxyBridge.js       # Local HTTP/SOCKS proxy bridge, DoH DNS, pre-auth pool
│   │   ├── profileStore.js      # WAL-backed 1,000+ profile DB, proxy pool, recycle bin
│   │   ├── localApiServer.js    # Authenticated localhost REST API (127.0.0.1:45777)
│   │   ├── cloudSync.js         # S3/R2 SigV4 AES-256-GCM encrypted session sync
│   │   ├── zipUtil.js           # Pure-Node cross-platform PKZIP archive utility
│   │   ├── taskbarIcon.js       # GoLogin-style taskbar badge icon generator & helper
│   │   └── ...                  # Vault crypto, TOTP, warm-up, auto-login, publish, DM
│   ├── renderer/                # Electron desktop UI (profiles, proxies, automation, settings)
│   └── mcp/                     # Standalone MCP server, CDP & Backend clients
├── tests/                       # 53 unit, integration & live Chromium CDP e2e tests
├── scripts/                     # Local code-signing certificate helper
├── assets/                      # App icons (icon.ico, icon.png)
├── .github/workflows/release.yml# Automated Windows CI test + NSIS/Portable release
├── BUILD_AND_SIGN.md            # Code signing, auto-updates & remote selector guide
└── package.json                 # Electron 35 & electron-builder configuration
```

---

## 🚀 Building & Releases

### Local Build
```powershell
npm run pack        # Build both NSIS Setup + Portable .exe into dist-release/
npm run pack:setup  # Build NSIS Setup installer only
```

### Automated GitHub Releases
Pushing any version tag matching `v*` (e.g. `v1.0.2`) triggers [`.github/workflows/release.yml`](.github/workflows/release.yml):
1. Installs dependencies (`npm ci`) on `windows-latest`
2. Runs the full **53-test** suite (`npm test`)
3. Packages `VeilBrowser-Setup-<version>.exe`, `VeilBrowser-Portable-<version>.exe`, `.blockmap`, and `latest.yml` via `electron-builder`
4. Publishes all release artifacts automatically to GitHub Releases

---

## 🔒 Security & Privacy Notes

- **Local-First Profile Data:** Browser user-data directories, SQLite cookies, and `data/settings.json` stay strictly on your machine (`data/` is excluded from git via `.gitignore`).
- **Encrypted Secrets:** 2FA/TOTP credentials (`vaultCrypto.js`) and Cloud Sync archives (`cloudSync.js`) use AES-256-GCM authenticated encryption with scrypt key derivation.

---

## 📄 License

Released under the [MIT License](package.json).
