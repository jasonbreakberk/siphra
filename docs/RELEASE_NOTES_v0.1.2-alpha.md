# Siphra v0.1.2-alpha (Public Alpha)

Stability, reliability, and self-maintenance update for Siphra (Windows 10/11 x64 — WebView2 + zero-dependency Node.js 24.x engine + bundled `yt-dlp` 2026.12.12 & `ffmpeg`, ~45.2 MB idle RAM, 0.0% idle CPU).

## Highlights & Fixes

### Engine & Download Reliability
- **Incomplete download protection:** Closed code paths in both HTTP and media engines that could publish or mark a truncated/uncommitted file as `completed`.
- **Enforced media SHA-256 verification:** Media downloads now verify user-supplied `checksum` / `expectedSha256` digests before publishing final output.
- **YouTube `goodbyedpi` & Windows stability:**
  - Mirror fallback loops now always attempt the original host before giving up.
  - Direct DASH MP4 streams are prioritized over `m3u8` HLS streams to avoid `[SSL: INVALID_SESSION_ID]` and `.ytdl` lock contention on Windows.
  - Added `--file-access-retries 5`, safer fragment concurrency (`4`), and a dedicated writable `yt-dlp` temp directory (`data/pyi-tmp`) to eliminate PyInstaller `[PYI-*:ERROR] Could not create temporary directory!` failures.
  - Fixed Windows `EPERM` cross-device/overwrite rename failures on existing target files.
  - Aligned extension format size estimates with actual downloaded MP4/direct stream selection.

### Browser Extensions & Desktop UI Sync
- **Live tab-close cleanup:** Closing a browser tab now broadcasts `sniffed:cleared` so captured streams disappear immediately in the desktop UI without refreshing.
- **Selection & sorting fixes:** Download row selection is strictly `id`-scoped (same-URL downloads no longer steal selection), and unknown ETAs always sort to the bottom in both directions.
- **Popup auto-recovery & Firefox/Zen API parity:** Both Chromium and Firefox/Zen popups keep polling after an offline response and recover automatically when Siphra starts; Firefox/Zen Promise/callback calls are unified.

### In-App Self-Maintenance
- **In-app Update Checker:** Admin-authenticated `GET /api/app/check-update` (15-min cache, prerelease-aware SemVer) with Settings button and a non-intrusive sidebar badge when a newer GitHub release is available.
- **Always-visible version badge:** Settings footer now displays the live running version (`Siphra v0.1.2-alpha`) across every tab.
- **Roadmap:** Added [ROADMAP.md](../ROADMAP.md) covering the next planned milestones (`v0.1.2-alpha`, `v0.1.3-alpha`, `v0.2.0-beta`).

## Verification & Checksums

- **Windows Installer:** `Siphra-Setup-win-x64.exe` (`102.83 MB`, SHA-256: `3c1dbd43231ccfa3b086f3400f9f93c941d9f29ab490cef160f0f35b92f027aa`) — TR/EN wizard, per-user `%LOCALAPPDATA%\Programs\Siphra` install (no admin UAC required), Start Menu & Desktop shortcuts, clean uninstaller.
- **Portable Archive:** `Siphra-Portable-win-x64.zip` (`131.03 MB`, SHA-256: `812872994e457360bc891854d3b49907c96a105ab32ba7a35fc3790841b06c71`)
- **Bundled Runtime:** Node.js `v24.22.3`, `yt-dlp` `2026.12.12`, `ffmpeg`
- **Release Assets:**
  - `Siphra-Setup-win-x64.exe` (Recommended one-click Windows installer)
  - `Siphra-Portable-win-x64.zip`
  - `Siphra-Portable-win-x64.manifest.json`
  - `siphra-chromium.zip` (Chromium / Edge / Brave MV3 v0.1.2)
  - `siphra-firefox-zen.xpi` (Zen Browser / Firefox MV2 v0.1.2)

> **Note:** The alpha executable is unsigned, so Windows SmartScreen may show a warning on first launch. Verify the SHA-256 checksum above before running.
