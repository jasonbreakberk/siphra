# Siphra v0.1.0-alpha.1 (Public Alpha)

Siphra is a portable download manager for Windows 10 and 11 x64. This first public alpha is for testing file transfers, media downloads and browser handoff.

## Highlights

- **Multi-segment HTTP** uses up to 16 connections on servers that support byte ranges. With work-stealing, a free connection takes over part of a slower connection's remaining range.
- **Media engine** bundles `yt-dlp` and `ffmpeg`. Download supported HLS playlists in parallel or set start and end times in Video Clipper.
- **Bandwidth Scheduler** applies separate speed limits inside and outside a daily time window, including overnight windows.
- **Post-Download Actions** can send a notification, put Windows to sleep or shut it down when the queue finishes. You have 30 seconds to cancel either power action.
- **Command Palette** opens with `Ctrl+K`. Search for a command, select it with the arrow keys and press Enter.
- **Drag-and-drop and batch import** let you drop a URL into Siphra or add multiple links at once.
- **Clipboard Monitor** is off by default. Enable it in Settings to review copied HTTP and HTTPS links before adding them.
- **Zen, Firefox and Chromium extensions** send downloads to the desktop queue and list media detected on supported pages.
- **Windows tray controls** let you pause or resume the queue, add a download and reopen Siphra.
- **Footprint** measured about 47 MB of RAM at idle in a test run. The Node.js engine has 0 external npm dependencies. Memory use varies with workload and system configuration.

## Included Artifacts

| Asset | Contents |
| --- | --- |
| `Siphra-Portable-win-x64.zip` | Windows app, Node.js, media tools and both browser extensions |
| `siphra-chromium.zip` | Standalone Chromium extension for unpacked installation |
| `siphra-firefox-zen.xpi` | Standalone unsigned Firefox and Zen extension |

**SHA-256** (`Siphra-Portable-win-x64.zip`) — `b450191e6c95dcf24597542cadae6bbb9e2c8cd203ac212e026686cf81ba7105`

## Quick Start

1. On Windows 10 or 11 x64, check that the x64 .NET 8 Desktop Runtime and Microsoft Edge WebView2 Runtime are installed.
2. Download `Siphra-Portable-win-x64.zip`. In PowerShell, run `Get-FileHash .\Siphra-Portable-win-x64.zip -Algorithm SHA256` and compare the result with the published digest.
3. Extract the entire archive to a writable folder. Run `Siphra.exe`, select a download folder and try a small file you can download again.
4. Optionally, keep Siphra running and load an extension from the extracted folder. Open its popup to check the connection.
   - **Chromium** — Enable developer mode at `chrome://extensions` or `edge://extensions`. Choose **Load unpacked** and select `extensions/chromium`.
   - **Firefox or Zen** — Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and select `extensions/firefox-zen/manifest.json`.

## Known Alpha Limitations

- The Windows executable is unsigned. SmartScreen may show a warning. Verify the download source before running it.
- The unsigned Firefox and Zen extension must be loaded again after each browser restart.
- Servers may ignore range requests or enforce a shared bandwidth cap. More connections do not guarantee higher throughput.
- Media detection and download support vary by site, login state and playlist format. DRM-protected streams are unsupported.
- A full disk stops the affected transfer. Free up space before retrying.

## Verification Summary

| Suite | Reported passing tests |
| --- | ---: |
| Node.js | 67/67 |
| End-to-end (E2E) | 31/31 |
| C# | 12/12 |

These results cover the tested build. Browser versions, media providers and Windows configurations can affect behavior. When reporting an issue, include the app version, Windows build, browser version if relevant and steps to reproduce. Remove private links and credentials from logs.
