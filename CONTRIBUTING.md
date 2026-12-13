# Contributing to Siphra

The current release is **v0.1.0-alpha.1 (Public Alpha)**. Keep changes focused on one behavior and include a way to reproduce the result.

## Run from source

Use Windows 10 or 11 x64 and PowerShell. From a checkout of the repository, open the folder containing `package.json`. The engine declares Node.js 18 or later. For release work, use Node.js 24.x starting at 24.12.0.

```powershell
node --version
npm run dev
```

This starts the local engine and opens the web UI. Use `npm start` for the engine alone. The default address is `http://127.0.0.1:45780`. Stop the server with `Ctrl+C` before running end-to-end tests.

The JavaScript code uses zero external npm dependencies. You can work on the HTTP engine and web UI without building the Windows host. For media work, provide `bin/yt-dlp.exe` and `bin/ffmpeg.exe`.

## Find the code

| Area | Start here |
| --- | --- |
| HTTP ranges, work stealing and SHA-256 verification | `src/engine/httpDownloader.js` |
| HLS, clipping and SponsorBlock | `src/engine/mediaEngine.js` |
| Folder rules and Zip-Slip checks | `src/engine/categorizer.js` |
| Queue state and bandwidth profiles | `src/engine/store.js` |
| Pairing, per-client access and queue completion actions | `src/server/index.js` |
| Command Palette and clipboard suggestions | `src/ui/` |
| WebView2 host and Windows tray | `native/Siphra.Desktop/` |
| Browser integration | `extensions/firefox-zen/` (MV2) and `extensions/chromium/` (MV3) |

For overlay changes, edit `extensions/shared/content-overlay.js` first. Copy it unchanged to both browser folders before packaging. The packager checks that all three copies match. Reload both extensions using the [browser setup instructions](README.md#connect-a-browser) and check the popup, handoff and keyboard navigation.

## Build the portable package

Install the .NET 8 SDK and WebView2 Runtime. The desktop app targets the x64 .NET 8 Desktop Runtime. Finish active transfers and exit Siphra first. The build script stops running Siphra processes.

For a desktop-only build, run `npm run build:exe`. It publishes `Siphra.exe` at the repository root and places `WebView2Loader.dll` in `bin/`.

For the full package, check these inputs first.

- Provide a Windows x64 Node.js 24.x executable at version 24.12.0 or later in that series. The packager checks `node/node.exe` before installed copies. An older local copy can cause a failure even when `node --version` looks correct.
- Place trusted Windows builds of `yt-dlp.exe` and `ffmpeg.exe` in `bin/`. Review other executables and DLLs in that folder because the packager includes them too.

```powershell
npm run package
```

This builds the desktop host, rebuilds the extension archives in `extensions/dist/`, bundles the runtime and verifies the portable package. It produces two files under `release/`.

- `Siphra-Portable-win-x64.zip`
- `Siphra-Portable-win-x64.manifest.json`

Run `npm run verify` to check the existing ZIP against its SHA-256 manifest and the current source tree. Repackage after changing bundled files.

## Test a change

Run the following from the repository root with a current portable build. Some tests inspect release artifacts, so a fresh checkout alone is insufficient.

```powershell
node --test
npm test
```

- `node --test` uses Node's test runner to discover suites under `test/`. For a focused run, pass a test file, for example `node --test test/desktop_release_verify.test.js`.
- `npm test` runs `tests/e2e_verify.js`. It checks the desktop executable, portable ZIP, public documentation and download behavior against local fixtures.

Add a regression test for bug fixes. For example, a checksum mismatch should leave no completed file at the destination. For sleep or shutdown changes, use a stub for the power action and test cancellation before the countdown expires.

## Submit a change or report a bug

- Describe the problem, expected behavior, actual result and shortest reproduction. Include the Siphra version, Windows version and, where relevant, browser and extension versions.
- For pull requests, list the commands you ran, their results and any checks you skipped. Include a screenshot for visible changes and check both English and Turkish layouts.
- Keep the engine free of external npm dependencies. Use the existing SVG icons and design tokens. Keep public docs and UI text free of emoji and personal paths.
- Share only sanitized log excerpts. Remove usernames, local paths, cookies, pairing tokens and private or signed URLs. Exclude local state and unrelated build outputs from the diff.
