# Siphra v0.2.0-beta — Release Notes

**Release:** `v0.2.0-beta` (Public Beta · Windows 10/11 x64)  
**Build Timestamp:** `2026-12-23T18:12:22Z`  
**Bundled Runtime:** Node.js `v24.22.3` + `yt-dlp` `2026.12.12` + `ffmpeg` `9.0.2-essentials_build-www.gyan.dev` + Native `.NET 8` / WebView2 Shell (`Siphra.exe`)

---

## New Features (since `v0.1.2-alpha`)

- **Standalone Floating Mini Confirm Popup (`ConfirmPopupForm`):** Browser-intercepted downloads now open a compact, topmost, DPI-aware floating WebView2 dialog (`/?popup=confirm`, `500x445`) with synced dark/light titlebar instead of dragging a minimized or tray-resident main window to the front. Includes strict loopback navigation/message allowlisting, session cookie reuse, and race-free Escape/cancel/queue-advance guards.
- **Active Download Duration Tracking & Average Speed:** Tracks active-only transfer time (`startedAt`, `activeStartedAt`, `elapsedMs`, `durationMs` — paused intervals excluded, crash-recovery capped at `updatedAt`, reset cleanly on retry). Completed rows display localized duration in the Time/ETA column (sortable alongside active ETAs), and the Inspector Drawer switches to **Download Time** / **Avg. Speed** (TR: *İndirme Süresi* / *Ort. Hız*).
- **One-Click Redacted Diagnostics Export (`GET /api/diagnostics`, `/api/diagnostics/export`):** Download an admin-only `siphra-diagnostics-v0.2.0-beta.json` report from **Settings -> Media & System** containing OS/runtime versions, Node/`yt-dlp`/FFmpeg versions, engine RSS memory, paired extension summary, sanitized settings, queue counts, and a 200-entry ring log. Automatically redacts `Bearer`/`Basic`/`Digest` auth, `Cookie`/`Set-Cookie`, `X-Siphra-Token`/`X-VoltDM-Token`, proxy passwords (including quoted strings), signed cloud URL parameters (AWS/GCS/`token`/`sig`/`api_key`), secret keys, circular references, and OS home paths (`<USER_HOME>`).
- **Smart Bandwidth / Speed Limiter:** Instant presets (**Unlimited**, **5 MB/s**, **2 MB/s**, **500 KB/s**) plus **Custom KB/s** in both the sidebar quick selector and Settings chips, wired directly into multi-segment HTTP token-bucket throttling and `yt-dlp --limit-rate`. Validates both `globalSpeedLimitKbps` and `speedLimitBps` (`400` on invalid input without clobbering the active limit) and preserves focused custom input across UI re-renders.
- **IDM-Style Pre-Download Confirmation Dialog (default on):** Inspect source URL and detected file size, edit filename/category/destination folder, and choose **Start Now**, **Download Later**, or **Cancel**. Pending previews redact secrets behind admin-only `/api/pending-downloads` endpoints, and browser extensions cancel the native browser download only after Siphra confirms handoff.
- **YouTube Playlist & Multi-Video Picker:** Detects playlist and mixed `watch+list` URLs, probes items via SSRF-guarded, disconnect-abortable `/api/media/probe-playlist`, lets you search/select entries, pick output quality (`best`, `2160p`, `1080p`, `720p`, `audio-mp3`, `audio-m4a`), and toggle video-only subtitles.
- **MP3/M4A Cover Art & Metadata Embedding:** Embeds title/artist/album metadata plus video thumbnail cover art via `yt-dlp` + FFmpeg, with an automatic single retry without cover art if thumbnail conversion fails while preserving audio metadata.
- **Nested Custom Folder Rules (`ruleFolder.js`):** Route downloads by domain and/or file extension into nested subfolders (e.g., `ISOs/Linux`) while rejecting traversal (`..`), absolute/UNC paths, control/bidi characters, and Windows reserved device names. Custom rules override default media categories while explicit user category selection wins.
- **Inno Setup 6 Windows Installer (`Siphra-Setup-win-x64.exe`):** Per-user TR/EN setup wizard (no UAC elevation required) with `.NET 8 Desktop Runtime` check, Start Menu and optional Desktop shortcuts, and clean uninstaller.

---

## Bug Fixes & Security Hardening (since `v0.1.2-alpha`)

- **Revoked Extension Re-Pairing Hardening:** Revoked client pairings return `403` with `autoPairDisabled: true, revoked: true`, stopping automatic retry loops and requiring explicit manual pairing code entry from Extension Settings.
- **Resume All Toast Accuracy:** Uses `Math.max(resumedCount, queuedCount ?? startedCount)` so already-queued downloads are accurately reflected in the summary toast.
- **Long Filename Extension Clamping:** `sanitizeFilename` strictly enforces `maxLength` even when encountering unusually long file extensions.
- **Directory Traversal Guard:** `assertSafeDirectoryNoSymlinkSync` blocks sibling directory escape (`ERR_PATH_ESCAPE`) while continuing to allow legitimate `..`-prefixed filenames.
- **URL Refresh Identity & Concurrency Hardening:** Rejects weak ETags (`W/...`) and unverified client `verifiedOverlap` claims (resetting progress and clearing stale SHA-256 / `fileIdentity`), returns `409` on concurrent refresh attempts, scopes auth headers across redirects during overlap checks, releases stopped HTTP jobs cleanly so resume uses refreshed URL/headers, destroys agents on `expired_url`, and honors pause before start.
- **Media & `yt-dlp` Staging Robustness:** `_findVerifiedOutputInStaging` rejects fragment/temp/auxiliary files even when printed as destination, escapes `%` in output templates, adds `--ignore-config` and `--abort-on-unavailable-fragments`, uses direct `spawn` streaming with a 64 KB line-buffer cap, propagates errors when fallback yields no output, and aborts probes cleanly when `res` closes.
- **Version & Extension UI Parity:** Unified `0.2.0-beta` / `0.2.0` versioning across `package.json`, `Siphra.Desktop.csproj`, `siphra-installer.iss`, both Chromium and Firefox/Zen extensions (fixing stale `v0.1.3 Alpha` labels in `popup.html`), and the promo site.

---

## Verification & Footprint Summary

All automated test suites and package checks passed against the freshly built `v0.2.0-beta` artifacts:

- **Node Unit & Feature Tests (`node --test test/*.test.js`, 15 files):** `206 passed, 0 failed` (8 suites)
- **End-to-End Verification (`npm test`):** `31 passed, 0 failed` (`0` console errors, `633` UI selectors verified)
- **C# Desktop Tests (`Siphra.Desktop.Tests`):** `20 passed, 0 failed`
- **Portable Package Verification (`npm run verify`):** `PASS` (`50/50` files matched workspace & manifest SHA-256; Node `v24.22.3` verified)
- **Total Automated Checks:** **257/257 PASS**
- **Idle Engine Footprint (Node `v24.22.3`):** Working Set **48.81 MB** (Private **29.95 MB**), Idle CPU **0.00%**

---

## Release Assets & SHA-256 Checksums

| Asset | Exact Bytes | Size | SHA-256 (lowercase) |
| --- | ---: | ---: | --- |
| [`Siphra-Setup-win-x64.exe`](https://github.com/jasonbreakberk/siphra/releases/download/v0.2.0-beta/Siphra-Setup-win-x64.exe) | `107,840,791` | `102.84 MB` | `576ac156e58569e80d996f13dc26ef10dd338f4b853253a56eb3a15bc39796f1` |
| [`Siphra-Portable-win-x64.zip`](https://github.com/jasonbreakberk/siphra/releases/download/v0.2.0-beta/Siphra-Portable-win-x64.zip) | `137,416,697` | `131.05 MB` | `af432576568a36a4b2a32f848b4c8570143baeee26fab72f45dc4fa3d8f4309f` |
| [`Siphra-Portable-win-x64.manifest.json`](https://github.com/jasonbreakberk/siphra/releases/download/v0.2.0-beta/Siphra-Portable-win-x64.manifest.json) | `16,156` | `15.78 KB` | `9c680dd73085857799bed43dd149197e274c0f1dede4374488bfe1a5080a2a0c` |
| [`siphra-chromium.zip`](https://github.com/jasonbreakberk/siphra/releases/download/v0.2.0-beta/siphra-chromium.zip) | `63,899` | `62.40 KB` | `cdf4b0eee8fa11c6f72fdd0eae2a7723b9f99d88c07e2f02d7b1e65095e0e0d3` |
| [`siphra-firefox-zen.xpi`](https://github.com/jasonbreakberk/siphra/releases/download/v0.2.0-beta/siphra-firefox-zen.xpi) | `63,947` | `62.45 KB` | `0e8ba4f801a4ea296e468fac329474ed6e0038a7ed23797556f963654a9c206d` |

**Internal Portable Manifest Digests (`50` files):**
- **`manifestSha256`:** `56dd1b218c10c658c780084d6712f131900c849d455df798a04ebf5d00ddd837`
- **`Siphra.exe` (`1,155,367` bytes) SHA-256:** `57aae53b9e7e2da9ef52ef1aeb9d8b30f0b91eee8094477f7d59f67b32656beb`
- **`node/node.exe` (`v24.22.3`) SHA-256:** `86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6`

Verify any downloaded file in Windows PowerShell:

```powershell
Get-FileHash .\Siphra-Setup-win-x64.exe -Algorithm SHA256
```

---

## Installation

1. **Prerequisites:** Windows 10/11 x64 with **.NET 8 Desktop Runtime (x64)** and **Microsoft Edge WebView2 Runtime**.
2. **Choose your package:**
   - **Windows Installer (Recommended):** Run `Siphra-Setup-win-x64.exe` (per-user install, no UAC prompt, Start Menu/Desktop shortcuts, clean uninstaller).
   - **Portable Archive:** Extract `Siphra-Portable-win-x64.zip` to a writable folder and launch `Siphra.exe`.
   - *Note:* This public beta binary is unsigned, so Windows SmartScreen may display a prompt on first launch. Verify the SHA-256 checksum above before proceeding.
3. **Browser Extensions *(optional, keep Siphra running)*:**
   - **Zen Browser / Firefox (MV2):** Open `about:debugging#/runtime/this-firefox` -> **Load Temporary Add-on** -> select `extensions/firefox-zen/manifest.json` (or install `siphra-firefox-zen.xpi` on builds allowing unsigned `.xpi` packages).
   - **Chrome / Edge / Brave (MV3):** Open `chrome://extensions` -> enable **Developer mode** -> **Load unpacked** -> select `extensions/chromium` (or extract `siphra-chromium.zip`).
