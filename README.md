# Siphra — Public Alpha (`v0.1.0-alpha.1`)

**A lightweight Windows download manager and universal video grabber.**  
Built around a zero-dependency Node.js 16-channel HTTP Range engine, a native C# WebView2 desktop shell (no Electron), and matching browser extensions for **Zen Browser / Firefox** and **Chromium** browsers.

> **Status: Public Alpha (`v0.1.0-alpha.1`)**  
> Siphra is functional and tested locally across 46 automated test suites, but it is an early alpha release. Expect rough edges, untested edge cases on specific hosts, and unsigned Windows/Firefox binaries. Please report bugs in [Issues](https://github.com/jasonbreakberk/siphra/issues).

---

## Launch Preview

https://github.com/jasonbreakberk/siphra/releases/download/v0.1.0-alpha.1/Siphra_Alpha_Launch_1080p60.mp4

*(If your browser does not inline-play the video above, [download / watch `Siphra_Alpha_Launch_1080p60.mp4`](https://github.com/jasonbreakberk/siphra/releases/download/v0.1.0-alpha.1/Siphra_Alpha_Launch_1080p60.mp4) directly from the release assets.)*

---

## What's Inside

- **16-Channel HTTP Range Engine & Work Stealing (`src/engine/httpDownloader.js`)**  
  Splits supported downloads across up to 16 parallel connections. When a lane finishes early, it splits the largest remaining active lane mid-flight and takes half. Includes atomic publish guards, SHA-256 verification, pause/resume crash recovery, and token-bucket speed limiting.
- **Native Windows WebView2 Shell (`native/Siphra.Desktop`)**  
  No Electron bundle. Closing the window leaves only the lightweight local engine running in the tray.
- **Universal Media & Stream Capture (`src/engine/mediaEngine.js`)**  
  Integrates `yt-dlp` and `ffmpeg` for 1000+ video sites (4K/1080p60/MP3), plus a built-in parallel `.m3u8` (HLS) downloader, Video Clipper + SponsorBlock, and local Wi-Fi QR phone transfer.
- **Zen Browser / Firefox & Chromium Extensions (`extensions/`)**  
  100% shared codebase across Chromium (MV3) and Firefox/Zen (MV2): automatic browser download handoff (only cancels the browser download after Siphra confirms durable persistence), network stream sniffer, and a minimal `28px` Shadow DOM floating video button with keyboard-accessible dark quality menu.
- **Automatic Folder Categorization (`src/engine/categorizer.js`)**  
  Routes files automatically into `Video`, `Compressed`, `Programs`, `Documents`, `Music`, `Images`, and `Other` inside your Downloads folder, with custom rule support.

---

## Quick Start (Windows x64 Portable)

1. Download **`Siphra-Portable-win-x64.zip`** from the [v0.1.0-alpha.1 Release](https://github.com/jasonbreakberk/siphra/releases/tag/v0.1.0-alpha.1).
2. Extract to any folder (e.g., `C:\Apps\Siphra`) and run **`Siphra.exe`**.
3. Follow the 4-step first-run onboarding wizard (Engine profile, Folders, Browser extension, Review).

### Browser Extension Setup

- **Chromium (Chrome / Edge / Brave / Opera):**  
  Download `siphra-chromium.zip` (or use `extensions/chromium` inside the portable folder) → open `chrome://extensions` → enable **Developer mode** → **Load unpacked**.
- **Zen Browser / Firefox:**  
  Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on...** → select `extensions/firefox-zen/manifest.json` (or `siphra-firefox-zen.xpi`).

---

## Known Alpha Limitations

- **Unsigned binaries & add-ons:** `Siphra.exe` is not code-signed yet (Windows SmartScreen may show a warning on first launch), and the Firefox/Zen `.xpi` is not AMO-signed yet (requires temporary load in release builds).
- **Windows-first:** The native desktop shell targets Windows 10/11 x64 (`net8.0-windows` + WebView2).
- **Throughput depends on your connection & host:** Multi-channel acceleration only helps on servers supporting `206 Partial Content` without per-IP rate caps.

---

## Building & Testing From Source

```powershell
# Run all automated Node.js & C# verification suites (46 tests)
node --test test/*.test.js

# Build native Siphra.exe (requires .NET 8 SDK)
npm run build:exe

# Package portable release & verify SHA-256 manifest
npm run package
```

## License

MIT — see [LICENSE](./LICENSE).
