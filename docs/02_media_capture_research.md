# VoltDM Media Capture & Universal Video Downloader Research (`02_media_capture_research.md`)

**Author:** `res-media`  
**Target Project:** VoltDM (`c:\Users\harun\Documents\SecondBrain\projects\siphra`)  
**Scope:** Local toolchain inspection, YouTube & universal site capture via `yt-dlp` + `ffmpeg`, fast metadata/format extraction, non-YouTube HLS/DASH/direct stream sniffing & header forwarding, and self-healing `yt-dlp`/`ffmpeg` provisioning and auto-update.

---

## 1. Local System Inspection Report (Windows Host)

Inspected on `2026-11-15` via PowerShell (`Get-Command`, version checks, and common installation directory scans).

### 1.1 Installed & Missing Runtimes

| Tool | Status | Version | Exact Location on This Machine | Role in VoltDM |
| :--- | :--- | :--- | :--- | :--- |
| `node` | **FOUND** | `v24.11.1` | `C:\Program Files\nodejs\node.exe` | VoltDM backend runtime + **`yt-dlp` EJS JS runtime** |
| `npm` | **FOUND** | `11.6.2` | `C:\Program Files\nodejs\npm.ps1` | Package management |
| `python` | **FOUND** | `Python 3.13.9` | `C:\Users\harun\AppData\Local\Programs\Python\Python313\python.exe` | Optional fallback / helper |
| `py` | **FOUND** | `Python 3.13.9` | `C:\Users\harun\AppData\Local\Programs\Python\Launcher\py.exe` | Python launcher |
| `pip` | **FOUND** | (Python 3.13) | `C:\Users\harun\AppData\Local\Programs\Python\Python313\Scripts\pip.exe` | `yt-dlp` not installed in pip |
| `winget` | **FOUND** | `v1.29.380` | `C:\Users\harun\AppData\Local\Microsoft\WindowsApps\winget.exe` | Optional Windows package bootstrap |
| `cargo` | **FOUND** | `1.92.0` (`2025-10-21`) | `C:\Users\harun\.cargo\bin\cargo.exe` | Available if native helpers ever needed |
| `rustc` | **FOUND** | `1.92.0` (`2025-12-08`) | `C:\Users\harun\.cargo\bin\rustc.exe` | Available |
| `git` | **FOUND** | — | `C:\Program Files\Git\cmd\git.exe` | Source control |
| `curl` | **FOUND** | (Windows built-in) | System32 | HTTP testing |
| `yt-dlp` | **NOT FOUND** | — | Not in `PATH` or `pip` | **Must be auto-provisioned by VoltDM** |
| `ffmpeg` | **NOT FOUND** | — | Not in `PATH` *(note: app-private `Dikte\bin\ffmpeg.exe` & Electron `ffmpeg.dll`s exist, do not depend on them)* | **Must be auto-provisioned by VoltDM** |
| `ffprobe` | **NOT FOUND** | — | Not in `PATH` | **Must be auto-provisioned with FFmpeg** |
| `deno` | **NOT FOUND** | — | Not in `PATH` | Optional; **Node.js `v24.11.1` already satisfies EJS** |

### 1.2 Architectural Consequence of Local Inspection
1. **Never assume `yt-dlp.exe` or `ffmpeg.exe` are on `PATH`.** On this target Windows PC, neither is installed globally.
2. **Managed Binary Directory (`bin/`)**: VoltDM should resolve media binaries in this order:
   1. User-configured explicit path in VoltDM settings (`settings.ytDlpPath`, `settings.ffmpegPath`).
   2. VoltDM-managed directory: `<project>/bin/` (or `%LOCALAPPDATA%\VoltDM\bin\` for packaged runs) containing `yt-dlp.exe`, `ffmpeg.exe`, and `ffprobe.exe`.
   3. System `PATH` lookup (`where.exe yt-dlp`, `where.exe ffmpeg`).
3. **Zero-Friction Node.js EJS Pairing**: Because `C:\Program Files\nodejs\node.exe` (`v24.11.1`) is already present and is VoltDM's own runtime (`process.execPath`), VoltDM can pass `--js-runtimes "node:${process.execPath}"` directly to `yt-dlp.exe` without forcing the user to install Deno separately.

---

## 2. Why Classic IDM Fails on Modern YouTube & How `yt-dlp` + `ffmpeg` Solves It

### 2.1 Root Causes of Classic IDM Failures on YouTube
1. **DASH Split Streams (Separate Video + Audio)**:
   - Modern YouTube serves progressive (muxed audio+video) MP4 streams only at low resolutions (typically `360p` / `itag 18`).
   - All HD/UHD resolutions (`480p`, `720p`, `1080p`, `1440p`, `2160p/4K`, `60fps`, `HDR`) are delivered exclusively as **separate adaptive streams**: video-only (`av01`, `vp9`, `avc1`) and audio-only (`opus` WebM, `mp4a` M4A).
   - A pure HTTP range downloader like classic IDM can only fetch individual URLs—leaving either a silent video file or an audio-only file unless it knows how to pair and mux both streams.
2. **Dynamic Player Signatures (`sig` / `nsig`) & EJS (External JavaScript Solver)**:
   - YouTube obfuscates stream URLs (`s` parameter) and throttling parameters (`n` parameter) inside rotating player JavaScript (`base.js`).
   - Without solving the `n`-challenge (`nsig`), `googlevideo.com` throttles downloads to ~50–80 KB/s or returns `403 Forbidden`.
   - Modern `yt-dlp` replaced legacy Python JS interpreters with **EJS (`yt-dlp-ejs`)**, executing challenge code inside a real JS engine (**Deno** by default, or **Node.js** when `--js-runtimes node` is passed, alongside `--remote-components ejs:github`).
3. **SABR (Server-side Adaptive Bitrate) & PoTokens (Proof of Origin)**:
   - YouTube increasingly uses **SABR** streaming and **PoTokens** on web clients, fragmenting delivery and gating high-bitrate formats behind client-specific session rules.
   - `yt-dlp` continuously tracks YouTube's player/client changes (`web`, `web_safari`, `tv`, `android_vr`, `ios`, etc.) and handles SABR / multi-client fallback automatically.
4. **Ephemeral, IP/Session-Bound URLs**:
   - `googlevideo.com` URLs expire (~6 hours) and bind to client IP/headers. Classic IDM's raw URL pause/resume fails after expiry, whereas `yt-dlp` re-extracts fresh stream URLs from the canonical page URL (`https://www.youtube.com/watch?v=...`).

### 2.2 Universal Site Coverage (`yt-dlp` + `ffmpeg`)
Using `yt-dlp` as the extractor/stream-orchestrator + `ffmpeg` as the muxer/transcoder gives VoltDM out-of-the-box support for **1,000+ platforms** with one unified pipeline:
- **YouTube** (4K/8K, 60fps, HDR, Shorts, Live/DVR, Playlists, Audio extraction)
- **Twitch & Kick** (VODs, Clips, live HLS streams)
- **X / Twitter, Instagram, TikTok, Reddit** (including Reddit's separate DASH video + `DASH_audio.mp4` streams that classic downloaders capture without sound)
- **Vimeo, Dailymotion, Facebook, SoundCloud, Bilibili**, and generic HTML5/HLS/DASH pages.

### 2.3 Authenticated / Age-Restricted / Member-Only Media (Cookies)
- **Problem on Windows Chromium (Chrome/Edge/Brave)**: Chrome v127+ uses **App-Bound Encryption (ABE)** on Windows (`Local State` DPAPI + elevated service), which often blocks external tools from decrypting Chrome's SQLite cookie DB directly via `--cookies-from-browser chrome`.
- **VoltDM Solution (Better than `--cookies-from-browser`)**:
  1. **Extension Cookie Bridge (Primary)**: Because VoltDM already has a browser extension installed in **Zen Browser (Firefox)** and **Chromium**, the extension can call `chrome.cookies.getAll({ url })` / `browser.cookies.getAll({ url })` on demand and send the relevant cookies to the VoltDM local server (`127.0.0.1:45780`), which writes a temporary **Netscape-format `cookies.txt`** (`# Netscape HTTP Cookie File`) for that job (`--cookies <temp_cookie_file>`) and deletes it immediately after download!
  2. **Zen / Firefox Fallback**: Gecko/Zen Browser does not use Windows ABE, so `--cookies-from-browser firefox:<profile_path>` also works when the user opts in.

---

## 3. Fast Metadata Querying & UI Format Selection

### 3.1 Metadata Extraction Command
When the user pastes a video URL (or clicks the browser extension's "Download Video" overlay), VoltDM runs a fast non-downloading JSON probe:

```js
// Spawn yt-dlp.exe with shell: false (no cmd.exe quoting issues)
const args = [
  '--dump-single-json',
  '--no-playlist',
  '--no-warnings',
  '--skip-download',
  '--no-check-certificates', // optional configurable toggle
  '--js-runtimes', `node:${process.execPath}`,
  '--remote-components', 'ejs:github',
  // Optional if cookies are available from extension:
  // '--cookies', tempCookiePath,
  url
];
```

**Important Flags Explained:**
- `--dump-single-json`: Guarantees a single valid JSON object on `stdout` (even if a URL resolves to a playlist/wrapper, though `--no-playlist` keeps single-video probes fast—typically 1.2s–2.5s).
- `--flat-playlist`: Use **only** when the user explicitly requests a playlist/channel import (returns all entry titles/URLs in ~1s without probing every single video's formats upfront).
- `--js-runtimes "node:..."` + `--remote-components ejs:github`: Ensures YouTube formats (especially 1080p/1440p/4K) are not missing or throttled due to missing EJS solver.

### 3.2 Parsing `info.formats` into Clean UI Options
`yt-dlp` returns `info.formats[]` containing 20–50 raw streams (`itag`s). VoltDM's `mediaEngine.js` should normalize these into clean, IDM-like user choices:

#### Classification Rules per Format Object `f`
- **Video-only (DASH)**: `f.vcodec && f.vcodec !== 'none' && (!f.acodec || f.acodec === 'none')`
- **Audio-only**: `f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none')`
- **Progressive (Muxed)**: `f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none'`

#### Best-Audio Pairing & File Size Estimation
1. Identify the best compatible audio tracks:
   - `bestM4a`: highest `abr`/`tbr` where `f.ext === 'm4a'` or `f.acodec?.startsWith('mp4a')` (muxes cleanly into `.mp4` with `-c copy`!).
   - `bestAudioAny`: highest `abr`/`tbr` overall (often `opus` in `webm`, muxes cleanly into `.mkv` or `.webm`, or transcoded to AAC for `.mp4`).
2. Compute each stream's byte size (`estimateBytes(f, duration)`):
   ```js
   function estimateBytes(f, durationSec) {
     if (typeof f.filesize === 'number' && f.filesize > 0) return { bytes: f.filesize, exact: true };
     if (typeof f.filesize_approx === 'number' && f.filesize_approx > 0) return { bytes: f.filesize_approx, exact: false };
     if (typeof f.tbr === 'number' && typeof durationSec === 'number' && durationSec > 0) {
       // tbr is in kbps (kilobits/sec)
       return { bytes: Math.round((f.tbr * 1000 / 8) * durationSec), exact: false };
     }
     return { bytes: null, exact: false };
   }
   ```
3. For each resolution tier (`2160p / 4K`, `1440p`, `1080p60`, `1080p`, `720p60`, `720p`, `480p`, `360p`), pick the best video stream:
   - Prefer `avc1` (H.264) or `vp9` / `av01` depending on container preference:
     - For `.mp4` compatibility (Windows Media Player, Premiere, mobile): prefer `avc1` + `m4a` when available (note: YouTube 1440p/4K is `vp9`/`av01` only; `.mp4` container supports `vp9`/`av01` + `m4a`/`aac` or `.mkv` supports `vp9`/`av01` + `opus` losslessly without re-encoding!).
   - Total displayed size = `videoBytes + bestAudioBytes`.

#### UI Preset Table Returned by `mediaEngine.probe(url)`

| UI Label | Height / Filter | Preferred `yt-dlp` Selector | Output Container | Muxing Strategy |
| :--- | :--- | :--- | :--- | :--- |
| **4K Ultra HD (2160p)** | `height == 2160` | `<fmt_id>+ba[ext=m4a]/<fmt_id>+ba/bv*[height<=2160]+ba` | `.mp4` or `.mkv` | Stream copy (`ffmpeg` mux, 0% quality loss) |
| **2K QHD (1440p)** | `height == 1440` | `<fmt_id>+ba[ext=m4a]/<fmt_id>+ba/bv*[height<=1440]+ba` | `.mp4` or `.mkv` | Stream copy |
| **Full HD (1080p60 / 1080p)** | `height == 1080` | `<fmt_id>+ba[ext=m4a]/bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba` | `.mp4` | Stream copy (H.264+AAC preferred) |
| **HD (720p)** | `height == 720` | `<fmt_id>+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720]` | `.mp4` | Stream copy |
| **SD (480p / 360p)** | `height <= 480` | `<fmt_id>+ba[ext=m4a]/bv*[height<=480]+ba/b[height<=480]` | `.mp4` | Stream copy or progressive |
| **Audio Only (MP3 320k)** | Audio only | `ba/b` | `.mp3` | `-x --audio-format mp3 --audio-quality 0` |
| **Audio Only (M4A / Best)** | Audio only | `ba[ext=m4a]/ba` | `.m4a` | `-x --audio-format m4a` (or native stream copy) |

### 3.3 Download Invocation & Real-Time Structured Progress Parsing
VoltDM should spawn `yt-dlp.exe` with JSON progress lines so the UI gets exact percentage, download speed, ETA, downloaded bytes, and post-processing status (`Merger` / `ExtractAudio`):

```js
const args = [
  '--newline',
  '--no-playlist',
  '--no-colors',
  '--js-runtimes', `node:${process.execPath}`,
  '--remote-components', 'ejs:github',
  '--ffmpeg-location', ffmpegDir,
  '--concurrent-fragments', '4',
  '--progress-template', 'download:VOLTDM_PROG:%(progress)j',
  '--progress-template', 'postprocess:VOLTDM_POST:%(progress)j',
  '-f', formatSelector,
  '--merge-output-format', container, // 'mp4' or 'mkv'
  '-o', path.join(outputDir, '%(title).180B.%(ext)s'),
  '--restrict-filenames', // optional or custom sanitized title passed directly
  url
];
```

**Note on Windows Filename Sanitization:** Rather than relying solely on `--restrict-filenames` (which replaces spaces with `_`), VoltDM can sanitize `info.title` in JS (stripping `<>:"/\|?*`, trailing dots/spaces, and resolving collisions like `Video (1).mp4`) and pass the exact `-o "C:\Users\harun\Downloads\Video\<sanitized_title>.%(ext)s"` path!

**Parsing `stdout` in Node.js:**
- Line starts with `VOLTDM_PROG:`: `JSON.parse(line.slice(12))` yields:
  - `status`: `'downloading' | 'finished' | 'error'`
  - `downloaded_bytes`, `total_bytes` or `total_bytes_estimate`
  - `speed` (bytes/sec), `eta` (seconds)
  - `fragment_index`, `fragment_count` (great for HLS/DASH segment progress!)
- Line starts with `VOLTDM_POST:`: indicates FFmpeg muxing/transcoding phase (`status: 'started' | 'processing' | 'finished'`).
- Line matches `[Merger] Merging formats into "..."` or `[ExtractAudio] Destination: ...`: captures final output file path.

---

## 4. Handling Non-YouTube Arbitrary Video Websites (Browser Sniffing)

Many streaming/course/anime/news sites do not have a dedicated `yt-dlp` site extractor; instead, the page loads a hidden player that fetches `.m3u8` (HLS), `.mpd` (DASH), or direct `.mp4`/`.webm` media URLs guarded by **anti-hotlinking headers**.

### 4.1 What the Browser Extension Must Capture & Forward
Whenever the extension's `webRequest` / `declarativeNetRequest` / network observer detects a media request or response, it must attach **request context** to the payload sent to `POST http://127.0.0.1:45780/api/downloads`:

```json
{
  "url": "https://cdn.example.com/hls/1080p/index.m3u8?token=xyz",
  "pageUrl": "https://watch.example.com/episode-1",
  "pageTitle": "Episode 1 - Example Stream",
  "mimeType": "application/vnd.apple.mpegurl",
  "streamType": "hls",
  "headers": {
    "Referer": "https://watch.example.com/",
    "Origin": "https://watch.example.com",
    "User-Agent": "Mozilla/5.0 ...",
    "Cookie": "cf_clearance=...; session=...",
    "Authorization": "Bearer ..."
  }
}
```

### 4.2 Routing Decision Matrix in `mediaEngine.js`

| Sniffed Resource | Detection Signature | Engine Used | How Headers Are Passed |
| :--- | :--- | :--- | :--- |
| **Supported Video Page** (YouTube, Twitch, Kick, X, IG, TikTok, Reddit, Vimeo) | Domain match or user pasted page URL | `yt-dlp` + `ffmpeg` | `--add-header` / `--cookies <cookies.txt>` / `--user-agent` |
| **Direct Media File** (`.mp4`, `.webm`, `.mkv`, `.mp3`, `.m4a` with `Content-Type: video/*` or `audio/*` and NOT `.ts`/`.m4s` segment) | Extension or MIME + `Accept-Ranges` | **VoltDM Native Multi-Connection HTTP Engine** (`httpDownloader.js`) | Passed directly in Node `http`/`https`/`fetch` request headers (`Referer`, `Origin`, `Cookie`, `User-Agent`) |
| **HLS Playlist** (`.m3u8`, `application/vnd.apple.mpegurl`, `application/x-mpegurl`) | `.m3u8` URL or `mpegurl` MIME | **1. `yt-dlp` (Primary)**<br>**2. Native HLS / `ffmpeg` (Fallback)** | See Section 4.3 & 4.4 below |
| **DASH Manifest** (`.mpd`, `application/dash+xml`) | `.mpd` URL or `dash+xml` MIME | **`yt-dlp` + `ffmpeg`** | `--add-header` for each captured header + `-N 8` |

> **Extension Sniffer Filter Tip:** Ignore individual HLS/DASH media chunks (`.ts`, `.m4s`, `seg-*.mp4`, `range=` query fragments) in the "Download this video" popup—or deduplicate them—so the user sees the clean `.m3u8` / `.mpd` master playlist rather than 400 tiny `.ts` segment entries.

### 4.3 Handling `.m3u8` Master vs. Media Playlists
1. **Master Playlist (`#EXT-X-STREAM-INF`)**:
   - Contains multiple variant streams (e.g., `RESOLUTION=1920x1080,BANDWIDTH=5500000` -> `1080p/prog.m3u8`) and possibly `#EXT-X-MEDIA:TYPE=AUDIO` (separate audio playlist).
   - VoltDM can either:
     - Run `yt-dlp --dump-single-json --add-header ... <master.m3u8>` (which natively parses HLS variants and returns clean `formats[]` for the UI!), **OR**
     - Fetch and parse the `#EXT-X-STREAM-INF` lines directly in Node.js (using the captured headers) so the quality picker appears in `< 200ms`.
2. **Media Playlist (`#EXTINF`) & Encryption (`#EXT-X-KEY`)**:
   - Sites using `METHOD=AES-128` require fetching the key URI with the **exact same `Cookie` / `Referer` / `User-Agent` headers**.
   - **Why `yt-dlp` is preferred over raw `ffmpeg` for `.m3u8`:** Raw `ffmpeg` can sometimes drop custom `-headers` across HTTP redirects or sub-playlists, whereas `yt-dlp` maintains headers consistently across master -> variant -> key -> `.ts` segments, supports `--concurrent-fragments 8` (`-N 8`) for IDM-like parallel segment speed, and handles AES-128 decryption seamlessly.

### 4.4 Exact Header-Forwarding Patterns (`yt-dlp` & `ffmpeg`)

#### Pattern A: `yt-dlp` CLI (Recommended Primary for `.m3u8` / `.mpd`)
```js
const args = [
  '--newline',
  '--no-colors',
  '--ffmpeg-location', ffmpegDir,
  '--concurrent-fragments', '8',
  '--progress-template', 'download:VOLTDM_PROG:%(progress)j',
  '--merge-output-format', 'mp4',
  '-o', outputTemplate
];

if (headers['User-Agent']) args.push('--user-agent', headers['User-Agent']);
if (headers['Referer'])    args.push('--add-header', `Referer:${headers['Referer']}`);
if (headers['Origin'])     args.push('--add-header', `Origin:${headers['Origin']}`);
if (headers['Cookie'])     args.push('--add-header', `Cookie:${headers['Cookie']}`);
if (headers['Authorization']) args.push('--add-header', `Authorization:${headers['Authorization']}`);
if (selectedFormatId)      args.push('-f', selectedFormatId);

args.push(streamUrl);
```

#### Pattern B: Raw `ffmpeg` Fallback (Direct Remux)
Critical `ffmpeg` rules on Windows:
1. `-headers` **MUST** appear **before** `-i`.
2. Every header line **MUST** end with `\r\n` (CRLF), including the trailing line.
3. Include `-protocol_whitelist file,http,https,tcp,tls,crypto` so encrypted or HTTPS HLS segments are permitted.
4. Add `-bsf:a aac_adtstoasc` when remuxing MPEG-TS (`.ts`) HLS AAC audio into an `.mp4` container (`-c copy`).

```js
const headerLines = [];
if (headers['User-Agent']) headerLines.push(`User-Agent: ${headers['User-Agent']}`);
if (headers['Referer'])    headerLines.push(`Referer: ${headers['Referer']}`);
if (headers['Origin'])     headerLines.push(`Origin: ${headers['Origin']}`);
if (headers['Cookie'])     headerLines.push(`Cookie: ${headers['Cookie']}`);

const ffmpegArgs = ['-y'];
if (headerLines.length > 0) {
  ffmpegArgs.push('-headers', headerLines.join('\r\n') + '\r\n');
}
ffmpegArgs.push(
  '-protocol_whitelist', 'file,http,https,tcp,tls,crypto',
  '-i', m3u8Url,
  '-c', 'copy',
  '-bsf:a', 'aac_adtstoasc',
  '-movflags', '+faststart',
  outputMp4Path
);
```

---

## 5. Self-Provisioning & Auto-Updating `yt-dlp` and `ffmpeg`

Because this machine currently has neither `yt-dlp` nor `ffmpeg` in `PATH`, VoltDM must include an automatic **Binary Manager** (`src/engine/binaryManager.js` or inside `mediaEngine.js`) so YouTube/HLS downloads work out-of-the-box and stay working as YouTube changes its API.

### 5.1 Initial Bootstrap (Zero Manual Setup)
- **Target Directory:** `c:\Users\harun\Documents\SecondBrain\projects\siphra\bin\`
- **`yt-dlp.exe` Provisioning:**
  - Download official standalone Windows x64 binary directly from GitHub Releases:
    `https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe`
    (or `https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download/yt-dlp.exe` for nightly).
  - Verify against `SHA2-256SUMS` from the same release before renaming `.tmp` -> `yt-dlp.exe`.
- **`ffmpeg.exe` & `ffprobe.exe` Provisioning (Two Options):**
  1. **Option 1 (Direct Portable Extraction - Zero UAC, Self-Contained):** Download `https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip` (or `BtbN/FFmpeg-Builds` `ffmpeg-master-latest-win64-gpl.zip`), extract `ffmpeg.exe` and `ffprobe.exe` using PowerShell `Expand-Archive` (built into Windows) into `bin/`, and clean up the zip.
  2. **Option 2 (`winget` System Install):** Run `winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements` (detected `winget v1.29.380` on this PC). *Note: Option 1 is faster to detect inside VoltDM because it places binaries directly in `bin/` without requiring a PATH refresh.*

### 5.2 Auto-Update Strategy for `yt-dlp` (So YouTube Never Stays Broken)
1. **Background Check on Startup (Non-blocking, max once per 24h)**:
   - Compare local `yt-dlp.exe --version` (cached in settings/state) against GitHub Releases API (`https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest`, `tag_name`) or run `yt-dlp.exe --update-to stable`.
2. **Self-Healing "Reactive Update" on YouTube Failure**:
   - If a YouTube probe or download fails with classic breakage signatures (`Sign in to confirm you’re not a bot`, `Unable to extract uploader id`, `n challenge solving failed`, `HTTP Error 403: Forbidden` after retry, or `Requested format is not available` across all formats):
     - VoltDM prompts or automatically runs `yt-dlp.exe --update-to nightly` (nightly builds typically fix YouTube player breakages within hours of a change) and retries once.
3. **Windows File-Lock Safety**:
   - Windows locks `.exe` files while a child process is executing them (`EBUSY` / `EACCES`).
   - **Rule:** Never run `yt-dlp --update-to` or overwrite `bin/yt-dlp.exe` while `activeYtDlpProcesses.size > 0`.
   - Set an `updatePending` flag; as soon as all active `yt-dlp` processes exit, acquire an update lock (delaying new `yt-dlp` spawns for ~3–5 seconds), download to `yt-dlp.exe.new`, verify, atomically replace `yt-dlp.exe`, and resume queued jobs.

---

## 6. Summary of Recommended Integration Interfaces for `@arch-lead`

To keep `mediaEngine.js` cleanly decoupled from `httpDownloader.js` and `server/index.js`:
- `ensureBinaries({ autoInstall?: boolean, onProgress?: fn })` -> `{ ytDlpPath, ffmpegPath, ffprobePath, nodeRuntimePath, versions }`
- `updateYtDlp({ channel: 'stable' | 'nightly' })` -> waits for active jobs, updates binary safely, returns `{ updated, oldVersion, newVersion }`
- `probeMedia(url, { headers?, cookies? })` -> runs `yt-dlp --dump-single-json --no-playlist` (or parses `.m3u8` / `.mpd`) and returns normalized `{ title, duration, thumbnail, isPlaylist, formats: [{ id, label, height, fps, ext, vcodec, acodec, estimatedBytes, exactSize, isAudioOnly, selector }] }`
- `downloadMedia(jobConfig, callbacks)` -> spawns `yt-dlp` (or `ffmpeg` fallback) with `--progress-template`, emits `{ percent, speedBps, etaSec, downloadedBytes, totalBytes, phase: 'downloading' | 'muxing' }`, supports `pause()`/`cancel()` via child process tree termination (`taskkill /PID <pid> /T /F` on Windows).
