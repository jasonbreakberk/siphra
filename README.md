# Siphra

**v0.2.0-beta | Public Beta | Windows 10/11 x64**

Siphra is a lightweight Windows download manager and universal media grabber that keeps files, videos, and audio in one queue. Paste a link or intercept downloads from Zen, Firefox, or Chromium. Accelerate large HTTP downloads across up to 16 work-stealing connections, throttle bandwidth live across HTTP and `yt-dlp`, pick individual videos from playlists, and export redacted diagnostics in one click.

Both the Windows installer and the portable ZIP bundle Node.js `v24.22.3`, `yt-dlp`, `ffmpeg`, and both browser extensions. The desktop shell uses native `.NET 8` + WebView2, and the engine has zero external npm dependencies.

[Beta release](https://github.com/jasonbreakberk/siphra/releases/tag/v0.2.0-beta) | [Release notes](release/RELEASE_NOTES.md) | [Roadmap](ROADMAP.md) | [Contributing](CONTRIBUTING.md) | [MIT license](LICENSE)

## Install or run portable

1. Ensure the **x64 .NET 8 Desktop Runtime** and **Microsoft Edge WebView2 Runtime** are installed on Windows 10/11 x64.
2. Choose either package from the [v0.2.0-beta release page](https://github.com/jasonbreakberk/siphra/releases/tag/v0.2.0-beta):
   - **Windows Installer (Recommended):** Download [`Siphra-Setup-win-x64.exe`](https://github.com/jasonbreakberk/siphra/releases/download/v0.2.0-beta/Siphra-Setup-win-x64.exe) for a per-user TR/EN setup wizard (no UAC required) with Start Menu and optional Desktop shortcuts plus a clean uninstaller.
   - **Portable ZIP:** Download [`Siphra-Portable-win-x64.zip`](https://github.com/jasonbreakberk/siphra/releases/download/v0.2.0-beta/Siphra-Portable-win-x64.zip), extract it to a writable folder, and launch `Siphra.exe`.
3. Pick a download folder during setup and add a URL. Browser integration is optional.

This public beta executable is unsigned, so Windows SmartScreen may show a warning on first launch. Verify the published SHA-256 checksums in [Release notes](release/RELEASE_NOTES.md) before running it.

## Connect a browser

Start Siphra first, then load the extension from your extracted folder or the release assets.

| Browser | Installation |
| --- | --- |
| Zen Browser or Firefox (Manifest V2) | Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `extensions/firefox-zen/manifest.json` (or `siphra-firefox-zen.xpi` from the release assets). Unsigned add-ons must be reloaded after a browser restart unless your build permits unsigned `.xpi` installs. |
| Chromium (Manifest V3) | Open `chrome://extensions` or `edge://extensions`, enable **Developer mode**, choose **Load unpacked**, and select `extensions/chromium` (or extract `siphra-chromium.zip`). |

Open the extension popup to verify the connection. The extension pairs automatically with the local loopback bridge at `127.0.0.1:45780` by default. Each browser client receives its own token so you can revoke a single pairing without disconnecting other browsers.

After revocation, the bridge returns `403` and the extension stops auto-retrying. To reconnect, switch to manual pairing in the extension popup and enter the pairing code from Siphra’s Extension Settings.

The **Standalone Floating Mini Confirm Popup** (IDM-style confirmation dialog, enabled by default) opens as a compact, topmost floating window whenever a browser download is intercepted — keeping a minimized or tray-resident Siphra main window out of your way. Review the URL and detected size, edit the filename, category, or folder, and choose **Start Now**, **Download Later**, or **Cancel**. During automatic handoff, the browser cancels its own download only after Siphra confirms the job is saved.

## Download and verify files

- **16-lane HTTP accelerator.** When a server supports byte ranges, up to 16 parallel connections fetch different segments of the file. In-flight work-stealing lets fast workers split remaining ranges from slower lanes. Speed gains depend on the server and your connection.
- **Active Download Duration & Average Speed.** Tracks active transfer duration (excluding paused time), displays localized completion time in the Time/ETA column (sortable alongside active ETAs), and shows Download Time and Average Speed in the Inspector Drawer.
- **Nested Custom Folder Rules.** Match a domain, a file extension, or both to route downloads into nested subfolders (for example, sending `.iso` files from a Linux mirror into `ISOs/Linux`) while blocking traversal (`..`), absolute/UNC paths, and Windows reserved device names.
- **SHA-256 verification.** Supply an expected SHA-256 digest and Siphra verifies the completed download before moving it to its final destination. A mismatch blocks the move.
- **Disk space and ZIP safety.** A disk-full error (`ENOSPC`) stops the affected job safely. Zip-Slip and symlink/reparse checks reject archive entries or paths that attempt to escape the target directory.

## Universal Video Grabber

Paste a YouTube or other supported video URL, or use the browser extension to detect HLS (`.m3u8`) and DASH (`.mpd`) streams on the page via an isolated Shadow DOM download button. Siphra uses `yt-dlp` and FFmpeg for media processing and supports parallel HLS segment downloads.

| To save | How it works |
| --- | --- |
| Selected videos | Open **Playlist Picker**, search and select the items you want, and choose a video quality or audio format before queuing them together. |
| A clip | Set exact start and end times in **Video Clipper** to save only that interval. |
| A video without sponsor segments | Enable **SponsorBlock** to skip community-marked sponsor and self-promotion segments where available. |
| Subtitles | Pick available subtitle languages (including auto-captions where offered) and save alongside or embed in compatible video outputs. |
| MP3 or M4A audio | Select audio-only output. Siphra embeds available metadata and video thumbnail cover art (automatically retrying metadata-only if thumbnail conversion fails). |

Some sites require a signed-in session. DRM-protected streams are intentionally unsupported. Only download content you have permission to save.

## Control the queue & diagnostics

| Control | What it does |
| --- | --- |
| Smart Bandwidth / Speed Limiter | Switch live between **Unlimited**, **5 MB/s**, **2 MB/s**, **500 KB/s**, or a **Custom KB/s** cap across both HTTP token-bucket lanes and `yt-dlp --limit-rate`. |
| One-Click Redacted Diagnostics | Export `siphra-diagnostics-v0.2.0-beta.json` from **Settings -> Media & System** via admin-only `/api/diagnostics`. Automatically strips auth tokens, cookies, proxy passwords, signed cloud URL parameters, and OS home paths (`<USER_HOME>`). |
| Command Palette (`Ctrl+K`) | Search and execute actions directly from the keyboard. |
| Bandwidth Scheduler | Configure separate speed limits inside and outside a daily time window (including overnight windows crossing midnight). |
| Proxy support | Route downloads through an HTTP or SOCKS5 proxy configured in Network settings. |
| QR Wi-Fi Share | Share a single finished file over local Wi-Fi via a 10-minute expiring QR link. |
| Post-Download Queue Actions | Notify, sleep, or shut down Windows when the queue finishes, with a 30-second cancel countdown. |
| Smart Clipboard URL Monitor | Opt in via Settings to surface copied HTTP/HTTPS links for review before adding. |
| Windows tray | Reopen Siphra, add a download, toggle launch at sign-in, or exit cleanly with minimal idle footprint. |

## Build and test

From the repository root in PowerShell, run `npm start` to launch the engine or `npm run dev` to open the web UI as well. No `npm install` step is required.

For a full Windows build, follow the [build prerequisites](CONTRIBUTING.md#build-the-portable-package) first. Exit Siphra and stop any running development server before packaging.

```powershell
npm run package            # Build Siphra.exe, both extensions, portable ZIP & manifest
npm run package:installer  # Build Inno Setup 6 installer (Siphra-Setup-win-x64.exe)
npm run verify             # Verify portable package integrity & idle footprint
node --test test/*.test.js # Run Node.js unit & feature test suites
npm test                   # Run end-to-end verification against built artifacts
```

See [Contributing](CONTRIBUTING.md) for the desktop-only build, C# test suite, verification steps, and bug report checklist.
