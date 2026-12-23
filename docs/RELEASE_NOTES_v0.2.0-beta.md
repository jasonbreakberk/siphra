# Siphra v0.2.0-beta (Public Beta)

This Windows 10/11 x64 Public Beta release adds One-Click Redacted Diagnostics Export, a Smart Bandwidth / Speed Limiter wired across both HTTP and `yt-dlp` engines, and full version/i18n parity across desktop, extensions, and site.

## Highlights

### One-Click Redacted Diagnostics Export
- **Settings -> Media & System -> Export Diagnostics** downloads a clean `siphra-diagnostics-v0.2.0-beta.json` report via the admin-only `/api/diagnostics` endpoint.
- Includes OS summary, Node.js / WebView2 / `yt-dlp` / FFmpeg versions, engine RSS memory, paired extension summary, sanitized settings, queue counts, and recent engine logs.
- **Strict Redaction:** Automatically strips auth tokens (`apiToken`, `extensionToken`, `tokenHash`, `Bearer`/`Basic`, `X-Siphra-Token`), cookies, proxy passwords, sensitive headers/query params, and OS user profile paths (`<USER_HOME>`).

### Smart Bandwidth / Speed Limiter
- Instant presets (**Unlimited**, **5 MB/s**, **2 MB/s**, **500 KB/s**) plus **Custom KB/s** accessible from both the sidebar quick limiter and Settings.
- Wired cleanly into HTTP multi-segment token-bucket throttling and `yt-dlp --limit-rate` (with dynamic relay throttling for live adjustments).
- Full Turkish and English localization with accurate KB/s and MB/s feedback.

### v0.2.0-beta Release Parity & Integrity
- Unified `0.2.0-beta` version across engine (`package.json`), native desktop app (`Siphra.Desktop.csproj`), Chromium (`0.2.0`) & Firefox/Zen (`0.2.0`) extensions, installer script, and `docs/site/index.html`.
- Expanded unit & regression suite covering diagnostics redaction, speed limiting, and release parity while keeping idle engine RAM `< 50 MB` RSS and `0%` CPU.

## Release Assets
- `Siphra-Portable-win-x64.zip` — Portable Windows x64 package with bundled Node.js 24.x, `yt-dlp`, FFmpeg, and both browser extensions
- `Siphra-Portable-win-x64.manifest.json` — SHA-256 checksum manifest
- `siphra-chromium.zip` — Chromium Manifest V3 extension, v0.2.0
- `siphra-firefox-zen.xpi` — Firefox and Zen Manifest V2 extension, v0.2.0
