# VoltDM — End-to-End (E2E) QA & Open-Source Release Verification Report

**QA Engineer:** `qa-verifier`  
**Date:** `2026-11-16`  
**Test Suite:** `c:\Users\harun\Documents\SecondBrain\projects\siphra\tests\e2e_verify.js`  
**Execution Target:** Live Rebuilt `VoltDM.exe` -> `node.exe` Desktop Bridge (`http://127.0.0.1:45780`, Interactive Desktop `SessionId=1`, Integrity `0x2000` Medium)  
**Result:** **26 / 26 Checks Passed (100%)**

---

## 0. 5-Tab Settings Center, Personal-Path Scrub (#114) & Release Summary (#98, #101, #102)
1. **Personal-Path Scrub, Dynamic Extension Paths & 5-Tab Settings Center (#114) — VERIFIED:**
   - **Personal-Path Scrub:** Verified `0` hardcoded `harun`/`SecondBrain` matches across `README.md`, `CONTRIBUTING.md`, `src/ui/*`, `src/server/*`, and `src/engine/*`.
   - **Dynamic Project Paths & Guarded System Explorer (`GET /api/health`, `GET /api/paths`, `POST /api/system/open-path`):** Verified dynamic path resolution for `signedXpiPath`, `chromiumDir`, `extensionsDir`, `releaseDir`, `baseDownloadDir`, and `403` rejection on external paths (`C:\Windows\System32`).
   - **5-Tab Settings Center & Layout Fix:** Verified `.ext-guide-grid` uses `minmax(0, 1fr)` (no right-edge clipping on Chrome/Edge/Brave card), Zen card leads with signed `.xpi` drag-and-drop permanent install, all 5 settings tabs (`general`, `network`, `categories`, `media`, `extensions`) switch cleanly (`verifiedSelectors=307`, `0` console errors), and `POST /api/settings` persists `connectTimeoutSec`, `maxRetries`, `defaultMediaQuality`, `defaultSponsorBlock`, and editable `categories`.
2. **Open-Source Release & Portable Packaging (`native/package-release.ps1`) — VERIFIED:**
   - Verified `README.md`, `LICENSE` (MIT License), `CONTRIBUTING.md`, bundled portable `node.exe` lookup in `EngineManager.cs`, rebuilt `VoltDM.exe` (`982,864 bytes`, Medium integrity `0x2000`), and generated clean `release/VoltDM-Portable-win-x64.zip` (`129.14 MB`, zero personal logs/history).
2. **Security Lock (`X-VoltDM-Token` & Strict CORS Origin Lock) — VERIFIED:**
   - `GET /api/health` stays public (`authRequired: true`, `language: "tr"`).
   - Unauthenticated `GET /api/downloads` rejected with **`401`**.
   - Untrusted web `Origin: https://evil.example.com` rejected with **`403`** on `/api/auth/token` and `OPTIONS` CORS preflight.
   - WebSocket `/ws` without `?token=` rejected with **`401`**, `/ws?token=...` upgrades cleanly (`101`) and emits `init`.
3. **Zero-Dependency HTTP/SOCKS5 Proxy + Zip-Slip Safe Extraction + Wi-Fi QR LAN Share — VERIFIED:**
   - Authenticated local HTTP proxy download completed with `proxyHits=2` and valid ZIP payload; invalid `ftp://` proxy rejected with `400`.
   - `POST /api/downloads/:id/extract` safely extracted `voltdm_e2e_archive.zip` (`hello/merhaba.txt` Turkish UTF-8 preserved); `categorizer.extractArchiveSafe()` blocked `../../evil.txt` traversal with `ERR_ZIP_SLIP`.
   - `POST /api/downloads/:id/share` spawned ephemeral isolated LAN server (`lanSharePort=52342`), served `206 Partial Content` + `Content-Disposition: attachment` on `Range: bytes=0-15`, and cleaned up on `DELETE .../share`.
4. **Unique Feature: Precision Video Clipper + SponsorBlock (`clipStart`, `clipEnd`, `sponsorBlock`) — VERIFIED:**
   - Clipped YouTube `jNQXAC9IVRw` (`00:04`–`00:09`) via VoltDM's local HTTP Range-relay + `ffmpeg` without downloading the full video stream -> `Me at the zoo [00m04s-00m09s].mp4` (`306,121 bytes`, `ffprobe` verified **`5.00s`** exact duration).
5. **Full `TR / EN` i18n, Clipboard Monitor, Notifications & Extension UX — VERIFIED:**
   - Interactive UI VM suite verified `282` selectors, `rowButtonDispatched=true`, `#add-clip-section`, `#modal-share` / `#share-qr-wrap`, `#clipboard-banner`, live `#btn-lang-toggle` `TR <-> EN` toggle (`New Download` -> TR restored), `0` console errors.
   - Extension overlay & popup verified for `X-VoltDM-Token` auto-auth, `TR/EN` i18n, draggable per-site position (`VOLTDM_GET_OVERLAY_PREFS`, `VOLTDM_SAVE_SITE_POSITION`), site exclusion (`VOLTDM_SET_SITE_EXCLUDED` / `VOLTDM_SET_SITE_EXCLUDE`), `voltdm-firefox-zen.xpi` (`48,146 B`), and `voltdm-chromium.zip` (`48,096 B`).

---

## 1–8. Core Engine, Server, Categorizer, Media & Extension Checks
- **Syntax & Hard Gates:** `13/13` JS modules `node --check`, `0` emojis across 15 UI/Engine/Extension files, `VoltDM.exe` + `WebView2 NavigationCompleted: IsSuccess=True`.
- **Core IDM HTTP Engine:** 4 MB dynamic work-stealing (`workStealCount=3`, SHA-256 match), mid-flight Pause/Resume (`cca7fa6a35df2080...`), `503` proxy step-down (`1,572,864 B`, SHA-256 match).
- **Categorization & Explorer:** 5/5 category folders (`Video`, `Compressed`, `Programs`, `Documents`, `Music`), Explorer `open-folder` on `Türkçe Dosya (1).zip` navigated to `file:///C:/Users/harun/Downloads/Compressed`.
- **Media Engine:** `yt-dlp 2026.10.26` + `ffmpeg.exe`, Master HLS `.m3u8`, disguised `.txt` HLS (`hls-native`), YouTube warm cache (`warmHttpMs=2ms`, `directCacheMs=0.78ms`, `warmStartMs=27ms`, `744,412 B`).
- **Hygiene:** Zero test dummy files left in `C:\Users\harun\Downloads\*`; all 8 user downloads untouched; all 7 Downloads category folders preserved.
