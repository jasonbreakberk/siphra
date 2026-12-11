# Contributing to Siphra

Thank you for your interest in contributing to **Siphra**. Siphra is a zero-dependency Node.js + native Windows WebView2 download manager and video sniffer built for **Zen Browser (Firefox/Gecko)** and **Chromium-based browsers**.

---

## Development Setup

### Prerequisites
- **Windows 10 / 11 (x64)**
- **Node.js 18+** (`v24.22.3` bundled in portable builds — zero external npm dependencies required)
- **.NET 8 SDK** (only needed when modifying or rebuilding `native/Siphra.Desktop`)
- **WebView2 Runtime** (pre-installed on Windows 11)

### Running the Engine & Web UI Locally
```powershell
git clone https://github.com/<owner>/siphra.git
cd siphra
npm start
```
The local HTTP/WebSocket bridge starts on `http://127.0.0.1:45780`.

### Building the Native Windows Executable (`Siphra.exe`)
```powershell
npm run build:exe
# or directly:
powershell -NoProfile -ExecutionPolicy Bypass -File native/build.ps1
```
This publishes `Siphra.exe`, copies `WebView2Loader.dll` into `bin/`, and sets Medium Mandatory Integrity Level on binaries. Pass `-DesktopShortcut` if you also want a Desktop shortcut (`Siphra.lnk`).

### Packaging a Portable Release
To build and SHA-256 verify `release/Siphra-Portable-win-x64.zip` + `release/Siphra-Portable-win-x64.manifest.json` (including `Siphra.exe`, bundled `node/node.exe`, `yt-dlp.exe`, `ffmpeg.exe`, and both browser extensions):
```powershell
npm run package
# or directly:
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/package-portable.ps1
```

---

## Project Architecture

```text
siphra/
├── src/
│   ├── engine/
│   │   ├── httpDownloader.js   # 1-16 segment HTTP/HTTPS downloader + work-stealing + proxy
│   │   ├── mediaEngine.js      # yt-dlp + ffmpeg + native parallel HLS (.m3u8) engine
│   │   ├── categorizer.js      # Folder routing & RFC 5987 filename/collision resolver
│   │   └── store.js            # Atomic JSON state store & queue concurrency scheduler
│   ├── server/
│   │   └── index.js            # 127.0.0.1:45780 REST + RFC 6455 WebSocket + SSE bridge
│   └── ui/
│       ├── index.html          # Dark-mode desktop UI (TR / EN)
│       ├── styles.css          # Obsidian/Zinc design tokens
│       └── app.js              # Client state, WebSocket sync, 64-block segment inspector
├── native/
│   ├── Siphra.Desktop/         # .NET 8 WinForms + WebView2 host (outputs Siphra.exe)
│   ├── Siphra.Desktop.Tests/   # Native runtime & security verification tests
│   └── build.ps1               # Build & integrity script
├── extensions/
│   ├── shared/                 # Canonical Shadow DOM overlay (content-overlay.js)
│   ├── firefox-zen/            # Zen Browser / Firefox extension
│   ├── chromium/               # Chrome / Edge / Brave / Opera MV3 extension
│   └── dist/                   # Packaged siphra-firefox-zen.xpi & siphra-chromium.zip
├── scripts/
│   ├── package-portable.ps1    # Single-source portable release packager
│   └── verify-portable.ps1     # SHA-256 & runtime integrity verifier
├── test/                       # Unit, audit & desktop release verification suites
└── tests/
    └── e2e_verify.js           # Full end-to-end verification suite
```

---

## Verification & Code Standards

Before opening a Pull Request, please verify:

1. **Syntax check all JS files:**
   ```powershell
   Get-ChildItem src, extensions -Recurse -Filter *.js | ForEach-Object { node --check $_.FullName }
   ```
2. **Zero-Emoji UI Gate:** UI and extension files (`src/ui/`, `extensions/*/popup.*`, `extensions/shared/content-overlay.js`) use `1.5px` stroke inline SVGs instead of emojis.
3. **Run the verification suites:**
   ```powershell
   npm test
   node test/desktop_release_verify.test.js
   ```
4. **Sync extension copies:** If you edit `extensions/shared/content-overlay.js`, copy it to both `extensions/firefox-zen/content-overlay.js` and `extensions/chromium/content-overlay.js`, then run `npm run package` to rebuild `extensions/dist/`.

---

## Reporting Bugs & Suggesting Features

Open an issue describing:
- Windows & browser version (e.g., Zen Browser, Chrome, Edge, Brave)
- Steps to reproduce
- Relevant excerpts from `data/voltdm-engine.log` or `data/voltdm-ui.log` (sanitize personal URLs and tokens first)
