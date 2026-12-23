# Siphra Roadmap

Release milestones and verified delivery status for Siphra on Windows 10/11 x64. Scope stays intentionally focused so every milestone ships concrete, verified user value without bloat.

---

## `v0.1.2-alpha` — Stability & Self-Maintenance (Shipped)
**Goal:** Eliminate early alpha edge-case bugs and keep Siphra working when video sites change.

- [x] **Engine & Backend Reliability:** Closed incomplete-to-complete race paths, enforced pre-move media checksum verification, and ensured YouTube mirror fallback attempts the original host before failing.
- [x] **Extension & Desktop UI Sync:** Live stream-removal push on tab close, unique row selection when URLs collide, proper unknown-ETA sorting, persistent extension popup status polling, and normalized Firefox/Zen popup Promise APIs.
- [x] **Self-Maintenance:** One-click `yt-dlp` updater in Settings and non-intrusive GitHub Releases update checker.

---

## `v0.1.3-alpha` — Media & Playlist Power (Shipped in `v0.2.0-beta`)
**Goal:** Deliver daily-driver media features that classic download managers struggle with.

- [x] **Playlist & Multi-Video Picker:** Detect playlist and mixed watch+list URLs, probe via SSRF-guarded `/api/media/probe-playlist`, search/select entries with checkboxes, and queue in a chosen quality (`best`, `2160p`, `1080p`, `720p`, `audio-mp3`, `audio-m4a`).
- [x] **Subtitles & Audio Metadata:** Subtitle language selection for videos plus automatic MP3/M4A metadata and cover art embedding (with metadata-preserving fallback if thumbnail conversion fails).
- [x] **IDM-Style Download Confirmation Dialog:** Intercepted browser downloads present URL, detected size, category selector, editable save path/filename, and **Start Now / Download Later / Cancel** controls.
- [x] **Nested Custom Folder Rules & Expired Link Refresh:** Domain/extension-to-subfolder routing (`ruleFolder.js`) with path-traversal/reserved-name guards, plus hardened expired-link refresh with overlap verification and concurrency protection.

---

## `v0.2.0-beta` — Public Beta & Daily-Driver Polish (Current Release)
**Goal:** Move from developer-oriented alpha to a polished, low-footprint public beta for everyday Windows users.

- [x] **Windows Installer (`Siphra-Setup-win-x64.exe`) + Portable ZIP:** Inno Setup 6 per-user TR/EN wizard (no UAC), `.NET 8 Desktop Runtime` check, Start Menu & optional Desktop shortcuts, and clean uninstaller alongside the zero-install portable archive.
- [x] **Standalone Floating Mini Confirm Popup (`ConfirmPopupForm`):** Browser-intercepted downloads open a compact, topmost, DPI-aware floating WebView2 dialog (`500x445`) with synced dark/light titlebar instead of bringing the minimized or tray main window to the front.
- [x] **Active Download Duration Tracking & Average Speed:** Active-only transfer timer (`elapsedMs` excluding pause intervals) displayed in the Time/ETA column for completed downloads and paired with Average Speed in the Inspector Drawer.
- [x] **Smart Bandwidth / Speed Limiter:** Instant presets (**Unlimited**, **5 MB/s**, **2 MB/s**, **500 KB/s**) plus **Custom KB/s** wired across HTTP token-bucket lanes and `yt-dlp --limit-rate`.
- [x] **One-Click Redacted Diagnostics Export:** Admin-only `/api/diagnostics` JSON bundle (`siphra-diagnostics-v0.2.0-beta.json`) stripping auth tokens, cookies, proxy passwords, signed cloud URL parameters, and OS home paths (`<USER_HOME>`).
- [ ] **AMO-Signed Firefox / Zen Extension (`.xpi`):** Currently distributed as an unsigned `.xpi` (`v0.2.0`) alongside unpacked `extensions/firefox-zen`; AMO signing for permanent install across restarts moves to the next milestone.

---

## Next Up — Post-Beta & `v1.0.0` Readiness
- **AMO-Signed Zen / Firefox `.xpi` & Chrome Web Store Listing:** Permanent browser extension installation without `about:debugging` reload or Developer mode.
- **Code-Signed Windows Binaries:** Eliminate Windows SmartScreen unknown-publisher prompts for both `Siphra-Setup-win-x64.exe` and `Siphra.exe`.
- **Automated Release Verification & GitHub Pages Site:** Continuous verification pipeline and hosted documentation/download site from `docs/site/`.
