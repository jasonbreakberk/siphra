# Siphra v0.1.1-alpha (Public Alpha)

Lightweight Windows 10/11 x64 multi-segment download manager & browser video sniffer (WebView2 + zero-dependency Node.js 24.x engine + bundled `yt-dlp` 2026.12.12 & `ffmpeg`, ~45.5 MB idle RAM, 0.0% idle CPU).

## Highlights & Fixes

### Media Engine & YouTube Reliability
- **YouTube `goodbyedpi` / 5-hop GGC TLS fix:** Resolves `ERR_SSL_INVALID_SESSION_ID` / `curl (35) Recv failure: Connection was reset` hangs on ISP-local Google Global Cache nodes by reading `fvip=` and routing to regional `mn=` `*.googlevideo.com` mirrors first (strictly allowlisted to `*.googlevideo.com`).
- **Fast-fail on HTTP 401/403/404/410 & hang elimination:** Parallel range workers and mirror fallback fail fast on rejected/expired stream URLs instead of retrying dead edges, and settle cleanly on premature socket closes or work-steal aborts.
- **SSRF-guarded extraction & HLS fixes:** Routes `yt-dlp --dump-single-json` through the local SSRF-enforcing relay (`_openYtDlpRelay()`), drains buffered/throttled bytes cleanly on upstream close, fixes live HLS master playlist `isLive` detection, and supports resolutionless `variant_N` / `variantUrl` selection.

### Browser Extensions (Chromium MV3 + Firefox/Zen MV2 — 100% Parity)
- **Instagram Reels, Posts, Stories & Meta CDN detection fixed:** Restored non-YouTube default quick presets, added Instagram permalink extraction (`/reel/`, `/p/`, `/tv/`, `/stories/`) on feeds, normalized `cdninstagram.com`/`fbcdn.net` extensionless and MSE `?bytestart=&byteend=` byte-range streams using Meta `efg=` tags, excluded photos, and retained preloaded streams across Instagram SPA scrolls.
- **Platform & Popup fixes:** Added TikTok `/@user/video/<id>` feed permalink extraction, guarded multi-video `blob:` feeds against cross-wiring, added Reddit `shreddit-player` shadow-DOM scanning, preserved `tabId`/`frameId` auth headers on popup downloads, and branched `runtime.sendMessage` cleanly for Firefox/Zen Promise APIs.

### Desktop UI & Productivity Features
- **Newest-first default list & 6 clickable sortable columns:** Newly added downloads always appear at the top by default; click or press `Enter`/`Space` on `FILE NAME`, `SIZE`, `STATUS & PROGRESS`, `SPEED`, `ETA`, or `CATEGORY` for 3-state sorting (`desc`/`asc`/reset, unknowns pinned to bottom, `aria-sort` + subtle `▲`/`▼` indicators).
- **Power-user workflow:** Bandwidth scheduler, queue completion actions, `Ctrl+K` command palette, drag-and-drop URL dropzone, live speed sparkline, JSON queue export/import, clipboard monitor, and Windows tray Pause/Resume All.

## Verification & Checksums

- **Portable Archive:** `Siphra-Portable-win-x64.zip` (`131.02 MB`)
- **SHA-256:** `6a5651e62f6b4f0d76dd6bf9bef89794164c78eb0ee6c68f505d376abac0c935`
- **Bundled Runtime:** Node.js `v24.22.3`, `yt-dlp` `2026.12.12`, `ffmpeg`
- **Release Assets:**
  - `Siphra-Portable-win-x64.zip`
  - `Siphra-Portable-win-x64.manifest.json`
  - `siphra-chromium.zip` (Chromium / Edge / Brave MV3 v0.1.1)
  - `siphra-firefox-zen.xpi` (Zen Browser / Firefox MV2 v0.1.1)

> **Note:** The alpha executable is unsigned, so Windows SmartScreen may show a warning on first launch. Verify the SHA-256 checksum above before running.
