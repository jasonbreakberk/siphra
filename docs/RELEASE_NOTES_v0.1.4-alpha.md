# Siphra v0.1.4-alpha (Public Alpha)

This Windows 10/11 x64 release fixes browser pairing after access is revoked, corrects the Resume All count and keeps long filenames within the configured limit.

## Highlights & Fixes

### Browser Extensions & Desktop UI

- **Manual pairing after revocation.** When the desktop app rejects automatic pairing with HTTP 403 after access is revoked, the extension stops retrying and offers manual pairing. Use the code from the desktop app to reconnect.
- **Accurate Resume All count.** The notification uses `queuedCount` so it includes downloads already waiting in the queue, even when no paused downloads were resumed.

### Engine & Test Reliability

- **Long file extensions.** `sanitizeFilename` now limits the entire filename to `maxLength`, even when the extension alone would exceed the limit.
- **Live-server E2E isolation.** Pairing checks read the client records for the server under test. Pending download checks track the test’s own confirmations so unrelated requests do not affect the result.
- **Automated parity checks.** Tests compare Turkish and English UI keys and placeholders, check translation references, validate the site version and GitHub links, and compare shared Chromium and Firefox/Zen files. The extension audit also verifies packaged files against their sources using SHA-256.

## Security & Integrity

- **SSRF guards** block requests to restricted destinations such as loopback and private network addresses.
- **Zip-Slip protection** rejects absolute paths and ZIP entries that would write outside the extraction folder.
- **SHA-256 verification** checks file and media downloads against a supplied digest before publishing the final file.

## Quick Install & Browser Extension Setup

1. Install the x64 .NET 8 Desktop Runtime and Microsoft Edge WebView2 Runtime on Windows 10/11 x64.
2. Download the portable ZIP and matching manifest from [GitHub Releases](https://github.com/jasonbreakberk/siphra/releases). Run `Get-FileHash .\Siphra-Portable-win-x64.zip -Algorithm SHA256` in PowerShell and compare the result with `zipSha256` in the manifest. Stop if they differ.
3. Extract the entire ZIP to a writable folder, launch `Siphra.exe` and choose a download folder. The alpha executable is unsigned, so SmartScreen may display a warning.

For optional browser integration, keep Siphra running and use the files in the extracted folder.

- **Chromium, Edge or Brave** — Open the extensions page, enable **Developer mode**, choose **Load unpacked** and select `extensions/chromium`.
- **Firefox or Zen** — Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and select `extensions/firefox-zen/manifest.json`. Repeat after restarting the browser.

Open the extension popup to check the connection. If prompted, select manual pairing and enter the code from Siphra’s extension settings.

## Release Assets

- `Siphra-Portable-win-x64.zip` — Portable Windows app with both browser extensions
- `Siphra-Portable-win-x64.manifest.json` — Archive checksum and bundled file metadata
- `siphra-chromium.zip` — Chromium Manifest V3 extension, v0.1.4
- `siphra-firefox-zen.xpi` — Firefox and Zen Manifest V2 extension, v0.1.4
