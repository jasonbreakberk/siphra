# Siphra

**v0.1.2-alpha | Public Alpha | Windows 10/11 x64**

Siphra manages file and media downloads in a single queue. Paste a URL, send a download from your browser, or select a time range to save part of a video.

The lightweight Windows desktop app uses WebView2. The portable ZIP includes Node.js 24.x, `yt-dlp`, `ffmpeg`, and both browser extensions. The engine has zero external npm dependencies.

[Alpha release](../../releases/tag/v0.1.2-alpha) | [Launch preview](../../releases/download/v0.1.0-alpha.1/Siphra_Alpha_Launch_1080p60.mp4) | [Contributing](CONTRIBUTING.md) | [MIT license](LICENSE)

## Run the portable build

1. Check that the x64 .NET 8 Desktop Runtime and Microsoft Edge WebView2 Runtime are installed.
2. Download `Siphra-Portable-win-x64.zip` from the [release page](../../releases/tag/v0.1.2-alpha). Extract the entire ZIP to a writable folder.
3. Run `Siphra.exe`, choose a download folder in setup, and add a file URL. You can skip browser integration.

The alpha executable is unsigned. Windows SmartScreen may display a warning. Check the source of the download before running it.

## Connect a browser

Start Siphra first. Use the extension files in the extracted folder.

| Browser | Installation |
| --- | --- |
| Zen Browser or Firefox (Manifest V2) | Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `extensions/firefox-zen/manifest.json`. The unsigned add-on must be loaded again after a browser restart. |
| Chromium (Manifest V3) | Open `chrome://extensions` or `edge://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the `extensions/chromium` folder. |

Open the extension popup to check the connection. The extension pairs automatically with the local bridge at `127.0.0.1:45780` by default. Each client gets its own token, so you can revoke one pairing without disconnecting the others.

The extension can hand off browser downloads and show a quality menu on supported videos. During automatic handoff, the browser download is canceled only after Siphra confirms it saved the job.

## Download files and media

- **Multi-segment HTTP.** On servers that support byte ranges, Siphra uses up to 16 parallel connections. In-flight work stealing lets an idle connection take part of a slower connection's remaining range. Hosts that ignore ranges or cap bandwidth may see little or no speedup.
- **Integrity and disk space.** Supply an expected SHA-256 digest to verify a file before it appears at its final destination. A disk-full error (`ENOSPC`) stops the affected transfer. Free space before retrying.
- **ZIP extraction.** Zip-Slip checks reject absolute paths and entries that would escape the extraction folder. Folder rules can sort downloads by file type.
- **Media.** Siphra uses `yt-dlp` and `ffmpeg` to fetch and process media. Its HLS downloader fetches segments from supported `.m3u8` playlists in parallel. Use **Video Clipper** to select start and end times or enable **SponsorBlock** to skip marked segments.

Media support varies by site and playlist. A detected stream may require authentication or use DRM. SponsorBlock depends on available community submissions.

## Control the queue

| Control | What it does |
| --- | --- |
| Command Palette (`Ctrl+K`) | Find and run commands from the keyboard. |
| Bandwidth Scheduler | Set separate speed limits inside and outside a daily time window. For a night profile, choose a window that crosses midnight. |
| Post-Download Queue Actions | Get a notification, put Windows to sleep, or shut down when the queue finishes. You have 30 seconds to cancel sleep or shutdown. |
| Smart Clipboard URL Monitor | Opt in through Settings to see suggestions for copied HTTP or HTTPS links. Review the link before adding it. |
| Windows tray | Reopen Siphra, add a download, toggle launch at sign-in, or exit. |

## Build and test

From the repository root in PowerShell, run `npm start` to start the engine or `npm run dev` to open the web UI as well. No `npm install` step is required.

For a full Windows build, follow the [build prerequisites](CONTRIBUTING.md#build-the-portable-package) first. Exit Siphra and stop the development server before running these commands.

```powershell
npm run package  # Build the desktop app, package both extensions and verify the ZIP
node --test      # Run the Node.js test suites
npm test         # Run end-to-end checks against the built artifacts
```

See [Contributing](CONTRIBUTING.md) for the desktop-only build, verification steps and bug report checklist.
