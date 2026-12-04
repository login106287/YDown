# YDown — YouTube HQ Downloader

![Chrome Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-06B6D4?style=flat-square&logo=googlechrome&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-18%2B%20Zero%20Deps-10B981?style=flat-square&logo=nodedotjs&logoColor=white)
![Engine](https://img.shields.io/badge/Engine-yt--dlp%20%2B%20ffmpeg-0F172A?style=flat-square)
![License](https://img.shields.io/badge/License-MIT-334155?style=flat-square)

**YDown** is a clean, lightweight, developer-oriented Chrome Extension paired with a zero-dependency local companion engine for downloading high-quality YouTube videos (`1080p60`, `2K`, `4K HDR`, or `MP3`/`M4A` audio) quickly and reliably — with zero ads, zero third-party web proxies, and zero telemetry.

---

## Highlights

- **Native YouTube Integration (Watch & Shorts):** Injects a compact `YDown | ⚡ Best` split-pill button directly into YouTube's action bar, matching YouTube's exact button height and dynamically adapting to Light & Dark mode.
- **True High-Quality Streams:** Resolves real available DASH streams (`2160p60`, `1440p60`, `1080p60`, `720p`, `480p`, `360p`) with codec badges (`AV1`, `VP9`, `H.264`, `HDR`) and estimated combined file sizes, then automatically muxes video + audio losslessly via `ffmpeg`.
- **1-Click Instant Download:** Hit `⚡ Best` right on YouTube (or enable global 1-Click mode in Settings) to start downloading your default quality preset immediately.
- **Real-Time Progress & Queue Dashboard:** Live Server-Sent Events (SSE) progress tracking with speed (`MB/s`), `ETA`, multi-job concurrency, instant cancellation, desktop notifications, and 1-click **Reveal in Explorer**.
- **Privacy-First Local Engine:** Runs strictly on `127.0.0.1:3845` using pure built-in Node.js modules (zero `npm` runtime dependencies).
- **1-Click Maintenance:** Pick your download directory with the native Windows folder dialog and self-update `yt-dlp` directly inside the extension popup.

---

## Architecture

YouTube serves high-resolution video (`≥ 1080p`) and audio as separate adaptive streams. YDown combines a Manifest V3 extension with a lightweight local companion server so downloads run at full bandwidth and merge cleanly on disk:

```mermaid
flowchart LR
    YT["YouTube Page\n(Content Script: Split Pill & Quick Panel)"] --> BG["MV3 Service Worker\n(CSP Relay, Badge & Notifications)"]
    POP["Extension Popup\n(Dashboard, Queue & Settings)"] --> BG
    POP -. "SSE /api/events" .-> SRV
    BG -- "HTTP 127.0.0.1:3845" --> SRV["Local Companion Server\n(Zero-Dep Node.js)"]
    SRV --> YTDLP["yt-dlp\n(Format Resolver & Multi-Fragment DL)"]
    YTDLP --> FFMPEG["ffmpeg\n(Lossless Stream Muxing)"]
    FFMPEG --> DISK["Local Downloads Folder"]
```

---

## Prerequisites

- **OS:** Windows 10 / 11
- **Browser:** Google Chrome (or Chromium-based browsers such as Edge / Brave)
- **Runtime:** [Node.js 18+](https://nodejs.org/) (recommended: Node.js 20+ / 24+)

---

## Quick Start

### 1. Clone the Repository

```bash
git clone https://github.com/login106287/YDown.git
cd YDown
```

### 2. Install Media Engines (`yt-dlp` & `ffmpeg`)

Run the setup script to download the latest `yt-dlp.exe`, `ffmpeg.exe`, and `ffprobe.exe` locally into `server/bin/` (without modifying your system `PATH`):

```powershell
cd server
npm run setup
```

*(Alternatively, run `powershell -ExecutionPolicy Bypass -File server\scripts\setup-bins.ps1`.)*

### 3. Start the Local Companion Server

- **Silent background launch (recommended, no terminal window):**
  Double-click `server\scripts\start-ydown.vbs`, or run:
  ```powershell
  wscript.exe server\scripts\start-ydown.vbs
  ```
- **Foreground launch (with live console logs):**
  ```powershell
  cd server
  npm start
  ```
- **Optional — Auto-Start with Windows:**
  ```powershell
  powershell -ExecutionPolicy Bypass -File server\scripts\install-autostart.ps1
  ```
  To disable auto-start later:
  ```powershell
  powershell -ExecutionPolicy Bypass -File server\scripts\install-autostart.ps1 -Uninstall
  ```
- **Stop the Background Server:**
  ```powershell
  powershell -ExecutionPolicy Bypass -File server\scripts\stop-ydown.ps1
  ```

### 4. Load the Extension into Chrome

1. Open Chrome and navigate to `chrome://extensions`.
2. Toggle **Developer mode** ON in the top-right corner.
3. Click **Load unpacked** and select the `extension/` folder inside this repository.
4. *(Recommended)* Pin **YDown** to the Chrome toolbar to monitor downloads and access settings quickly.

---

## Usage Guide

### On YouTube (Videos & Shorts)
1. Open any YouTube watch page or Shorts video.
2. Locate the **`YDown | ⚡ Best`** button next to the Share button (or bottom-right on Shorts):
   - Click **`YDown`** to open the quality picker with real formats (`4K`, `2K`, `1080p60`, `720p`, `Audio MP3`, `Audio M4A`), codec info, and estimated sizes.
   - Click **`⚡ Best`** to immediately queue a download using your default preset.
3. Track progress via the compact bottom-right toast (`%`, speed, `ETA`, `Cancel`, and `Open Folder` upon completion).

### In the Extension Popup
- **Downloads Tab:**
  - Shows real-time engine status (`Online · yt-dlp <version>`).
  - Auto-detects the active YouTube tab with quick preset chips (`⚡ Best HQ`, `1080p MP4`, `MP3 320k`).
  - Paste any YouTube link (`watch`, `shorts`, `youtu.be`, `live`) into the input bar and hit **Fetch**.
  - Manage active downloads and history (`Open`, `Cancel`, `Remove`, `Clear history`).
- **Settings Tab:**
  - **Default Download Folder:** Defaults to `%USERPROFILE%\Downloads\YDown`; click **Browse...** to choose any folder via the native Windows picker.
  - **Quick / 1-Click Quality & Container:** Choose default resolution/audio preset and preferred container (`MP4` or `MKV`).
  - **Concurrent Jobs:** Run `1` to `4` downloads in parallel.
  - **Browser Cookies:** Optionally pass cookies from Chrome/Edge/Brave for age-restricted or member-only videos.
  - **Toggles:** 1-Click mode, desktop notifications, embedded subtitles (`en`), and video metadata tags.
  - **Update yt-dlp:** One-click engine update directly from GitHub releases.

---

## Local HTTP & SSE API Reference

The companion server binds exclusively to `http://127.0.0.1:3845`:

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Server uptime, active/queued counts, `yt-dlp` & `ffmpeg` versions |
| `GET` | `/api/info?url=<url>` | Inspect video metadata & available quality options (cached 5m) |
| `GET` | `/api/jobs` | List active, queued, and recent download jobs |
| `GET` | `/api/events` | Real-time Server-Sent Events (SSE) progress stream |
| `POST` | `/api/download` | Enqueue a video or audio download job |
| `POST` | `/api/cancel/:id` | Cancel a queued or active job (terminates process tree) |
| `DELETE` | `/api/jobs/:id` | Remove a job from history |
| `POST` | `/api/jobs/clear` | Clear completed, cancelled, and failed jobs |
| `GET` / `PUT` | `/api/settings` | Read or update persistent server settings |
| `POST` | `/api/open-folder` | Open downloads folder or highlight a file in Windows Explorer |
| `POST` | `/api/pick-folder` | Open native Windows folder selection dialog |
| `POST` | `/api/update-engine` | Run `yt-dlp -U` to update the local downloader binary |

---

## Project Structure

```text
YDown/
├── extension/                    # Chrome Extension (Manifest V3)
│   ├── manifest.json             # MV3 config, permissions & content script rules
│   ├── assets/                   # Crisp PNG icons (16 / 48 / 128px)
│   └── src/
│       ├── background.js         # Service worker: CSP relay, badge & notifications
│       ├── content.js            # YouTube SPA observer, split pill, popover & toast
│       ├── content.css           # Light/Dark adaptive YouTube UI styles
│       ├── popup.html            # Popup dashboard & settings layout
│       ├── popup.css             # Dark IT-style design tokens & custom toggles
│       └── popup.js              # SSE client, queue controls & settings bindings
└── server/                       # Local Companion Server (Node.js ESM)
    ├── package.json
    ├── bin/                      # yt-dlp.exe, ffmpeg.exe, ffprobe.exe (gitignored)
    ├── scripts/
    │   ├── setup-bins.ps1        # Downloads latest yt-dlp & FFmpeg builds
    │   ├── start-ydown.vbs       # Silent background launcher (no console window)
    │   ├── stop-ydown.ps1        # Stops server listening on port 3845
    │   └── install-autostart.ps1 # Registers/removes Windows Startup shortcut
    └── src/
        ├── server.mjs            # Zero-dependency HTTP & SSE API server
        ├── downloader.mjs        # Format parser, queue manager & progress streamer
        ├── binaries.mjs          # Binary resolver, version checker & self-updater
        └── config.mjs            # Persistent configuration loader/saver
```

---

## Troubleshooting

- **Extension shows `Offline (127.0.0.1:3845)`:**
  Run `server\scripts\start-ydown.vbs` (or `npm start` inside `server/`) and click the refresh icon in the popup.
- **YouTube download fails after a site change:**
  Open the YDown popup → **Settings** → click **Update yt-dlp**, then retry.
- **Age-restricted or private videos:**
  In **Settings**, select your browser under **Browser Cookies** (`Chrome`, `Edge`, or `Brave`) and save.

---

## Disclaimer & License

This tool is intended for **personal archival and educational use only**. Please respect copyright laws and YouTube's Terms of Service when downloading content.

Released under the [MIT License](LICENSE).
