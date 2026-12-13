# VoltDM — Master Architecture & Integration Specification (`00_ARCHITECTURE_SPEC.md`)

**Author:** `arch-lead`  
**Target Directory:** `c:\Users\harun\Documents\SecondBrain\projects\siphra`  
**Runtime Environment:** Windows 11, Node.js `v24.11.1` (`C:\Program Files\nodejs\node.exe`), CommonJS (`require` / `module.exports`), Zero External NPM Dependencies.  
**Bridge Port:** `http://127.0.0.1:45780` (HTTP REST + WebSocket `/ws` + SSE `/api/events`)

---

## 1. System Overview & Ownership Matrix

VoltDM is a complete, free, open-source replacement for **Internet Download Manager (IDM)** combined with a **Universal Video & Stream Downloader** (`yt-dlp` + `ffmpeg` + native HLS/HTTP engines), designed specifically for **Zen Browser (Firefox/Gecko)** and **Chromium-based browsers (Chrome, Edge, Brave, Opera)**.

### 1.1 Strict File Ownership Matrix (Zero Collisions)

| Agent | Exclusively Owned Files | Responsibility |
| :--- | :--- | :--- |
| `@arch-lead` | `docs/00_ARCHITECTURE_SPEC.md`, `package.json` | Master architecture, interfaces, contracts |
| `@engine-http` | `src/engine/httpDownloader.js` | IDM Dynamic Multi-Segment HTTP/HTTPS Engine (8–16 parallel connections, in-flight work stealing, pause/resume `.voltdm.part` + `.voltdm.json`, token-bucket speed limiter, SHA-256) |
| `@engine-category` | `src/engine/categorizer.js`, `src/engine/store.js` | IDM Smart Folder Categorizer (`C:\Users\harun\Downloads\<Category>`), 7-step filename & collision resolver, atomic JSON store (`data/downloads.json`, `data/settings.json`), queue scheduler |
| `@engine-media` | `src/engine/mediaEngine.js` | Binary auto-bootstrap (`bin/yt-dlp.exe`, `bin/ffmpeg.exe`), YouTube/Twitch/Kick/X/TikTok/IG/generic probing (`--js-runtimes node`), quality normalization, audio/video muxing, plus built-in native Node.js `.m3u8` HLS downloader |
| `@api-server` | `src/server/index.js`, `VoltDM.bat`, `VoltDM-Baslat.bat`, `VoltDM-Silent.vbs` | Localhost HTTP + WebSocket (`/ws`) + SSE (`/api/events`) bridge server on `127.0.0.1:45780`, CORS + Private Network Access headers, Windows Explorer `/select` & file launcher, static UI serving |
| `@ui-app` | `src/ui/index.html`, `src/ui/styles.css`, `src/ui/app.js` | Modern dark-mode Turkish Desktop UI, IDM Category Tree sidebar, Smart URL/Video Add Modal with Quality Picker, Batch Grabber, Live Parallel Segment Visualizer Drawer |
| `@ext-browser` | `extensions/firefox-zen/*`, `extensions/chromium/*`, `extensions/dist/voltdm-firefox-zen.xpi` *(excluding `content-overlay.js` source)* | Zen Browser (Gecko) & Chromium MV3 extensions: `downloads.onCreated` automatic download interception, `webRequest.onHeadersReceived` stream sniffer (`.m3u8`, `.mpd`, `.mp4`), context menus, Turkish popup UI |
| `@ext-overlay` | `extensions/shared/content-overlay.js` *(and copies into `extensions/firefox-zen/content-overlay.js` & `extensions/chromium/content-overlay.js`)* | IDM-style `"⚡ VoltDM ile İndir ▾"` Shadow DOM floating badge anchored to `<video>` elements on YouTube & any video website |
| `@qa-verifier` | `tests/e2e_verify.js` | Automated E2E verification of multi-segment downloading, work stealing, pause/resume, IDM folder routing, media engine, extensions, and live UI |

---

## 2. Canonical Data Structures

### 2.1 Canonical Categories (Matching `C:\Users\harun\Downloads`)

VoltDM routes all downloads into the exact English subfolder names already used by IDM inside `C:\Users\harun\Downloads` (`path.join(os.homedir(), 'Downloads')`):

| `id` | `folder` / `name` | Turkish UI Label (`label`) | SVG Icon Key (`icon`) | Color | Extensions (lowercase, no leading dot) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `'video'` | `'Video'` | `'Video'` | `'video'` | `'#8B5CF6'` | `mp4, mkv, webm, avi, mov, flv, wmv, m4v, ts, mpeg, mpg, 3gp, ogv, vob, m3u8, mpd` |
| `'compressed'` | `'Compressed'` | `'Sıkıştırılmış (Compressed)'` | `'archive'` | `'#F59E0B'` | `zip, rar, 7z, tar, gz, bz2, xz, iso, dmg, img, cab, tgz, tar.gz, tar.bz2, tar.xz, tar.zst, zst, wim` |
| `'programs'` | `'Programs'` | `'Programlar (Programs)'` | `'terminal'` | `'#3B82F6'` | `exe, msi, msix, appx, bat, cmd, ps1, com, scr, apk, jar, appinstaller, vbs, deb, rpm` |
| `'documents'` | `'Documents'` | `'Belgeler (Documents)'` | `'fileText'` | `'#10B981'` | `pdf, doc, docx, xls, xlsx, ppt, pptx, txt, rtf, csv, epub, mobi, md, odt, ods, odp, json, xml, srt, vtt, ass` |
| `'music'` | `'Music'` | `'Müzik (Music)'` | `'music'` | `'#EC4899'` | `mp3, wav, flac, aac, ogg, m4a, wma, opus, alac, aiff, mid` |
| `'images'` | `'Images'` | `'Görseller (Images)'` | `'image'` | `'#06B6D4'` | `jpg, jpeg, png, gif, webp, svg, bmp, ico, avif, tiff, tif, heic, psd` |
| `'other'` | `'Other'` | `'Diğer (Other)'` | `'box'` | `'#64748B'` | *(catch-all for unrecognized extensions)* |

> **Normalization Rule:** All functions accepting a `category` parameter MUST accept either the lowercase `id` (`'video'`, `'compressed'`) or the folder name (`'Video'`, `'Compressed'`) case-insensitively. On `DownloadTask` records, `task.category` is always stored as the canonical folder name (`'Video'`, `'Compressed'`, `'Programs'`, `'Documents'`, `'Music'`, `'Images'`, `'Other'`) and `task.categoryId` as the lowercase ID (`'video'`, `'compressed'`, etc.).

### 2.2 `DownloadTask` Object Schema (Stored in `store.js` & Sent to UI)

```js
{
  id: "dl_1763218800000_a1b2c3",       // Unique string ID
  url: "https://example.com/file.zip", // Original requested URL
  finalUrl: "https://cdn.example.com/file.zip", // Post-redirect URL
  pageUrl: "https://example.com/download",      // Referer / originating page URL
  filename: "file.zip",                // Sanitized & deduplicated filename
  extension: "zip",                    // Lowercase extension without dot
  category: "Compressed",              // Canonical folder name ('Video', 'Compressed', 'Programs', 'Documents', 'Music', 'Images', 'Other')
  categoryId: "compressed",            // Lowercase category ID
  dirPath: "C:\\Users\\harun\\Downloads\\Compressed",
  savePath: "C:\\Users\\harun\\Downloads\\Compressed\\file.zip", // Full target file path on disk
  tempPath: "C:\\Users\\harun\\Downloads\\Compressed\\file.zip.voltdm.part",
  mimeType: "application/zip",
  
  // Engine & Type
  type: "http",                        // 'http' (httpDownloader.js) | 'media' (mediaEngine.js)
  isMedia: false,                      // true if YouTube / HLS / DASH / mediaEngine job
  quality: null,                       // e.g. '1080p', '2160p', 'best', 'audio-mp3'
  formatId: null,                      // yt-dlp format selector or variant ID
  audioOnly: false,                    // true if MP3/M4A extraction
  
  // Progress & Telemetry
  status: "downloading",               // 'queued' | 'probing' | 'downloading' | 'muxing' | 'verifying' | 'paused' | 'completed' | 'failed' | 'canceled' | 'expired_url'
  statusText: "İndiriliyor",           // Optional human-readable Turkish status label
  totalBytes: 104857600,               // Number (bytes) or null if unknown
  downloadedBytes: 52428800,           // Number (bytes)
  progress: 50.0,                      // Number (0 to 100, 1 decimal place)
  speedBps: 12582912,                  // Current download speed in bytes/sec
  etaSeconds: 4,                       // Estimated seconds remaining (null if idle/unknown)
  
  // IDM Multi-Segment & Resume Metadata
  resumable: true,                     // true if server supports Range / yt-dlp --continue
  supportsRanges: true,                // alias for resumable
  connections: 8,                      // Configured max parallel connections (1..16)
  activeConnections: 8,                // Currently active workers
  workStealCount: 2,                   // Number of dynamic in-flight chunk splits performed
  etag: "\"abc123\"",                  // Strong ETag if available
  lastModified: null,
  sha256: null,                        // Populated on completion for HTTP downloads
  
  // Live Segments Array (1..16+ items, used by UI Live Segment Visualizer)
  segments: [
    {
      id: 1,
      startByte: 0,
      currentByte: 6553600,
      endByte: 6553599,
      downloadedBytes: 6553600,
      totalBytes: 6553600,
      progress: 100,
      speedBps: 0,
      status: "completed",             // 'pending' | 'downloading' | 'completed' | 'paused' | 'error'
      stolenFrom: null                 // Segment ID this was split from (if work-stolen)
    }
  ],
  
  // Request Context (preserved for Pause/Resume & Expired URL Refresh)
  headers: {
    referer: "https://example.com/",
    cookie: "",
    userAgent: "Mozilla/5.0 ...",
    origin: "https://example.com",
    authorization: ""
  },
  
  // Media Metadata (if type === 'media')
  mediaInfo: {
    title: "Video Title",
    thumbnail: "https://...",
    duration: 320,
    uploader: "Channel",
    extractor: "youtube"
  },
  
  source: "ui",                        // 'ui' | 'browser-intercept' | 'extension-overlay' | 'extension-popup' | 'batch'
  error: null,                         // Error string if status === 'failed'
  createdAt: 1763218800000,
  updatedAt: 1763218805000,
  completedAt: null
}
```

---

## 3. Module Interfaces & Method Signatures

### 3.1 `src/engine/categorizer.js` (Owner: `@engine-category`)

Must export:
```js
module.exports = {
  DEFAULT_CATEGORIES,          // Array of category definitions ({ id, name, folder, label, icon, color, extensions, enabled })
  CATEGORY_MAP,                // Object keyed by both lowercase id ('video') and folder name ('Video')
  MIME_TO_EXT,                 // Map of MIME types to lowercase extensions
  getDefaultDownloadsDir,      // () => string (returns 'C:\\Users\\harun\\Downloads' via os.homedir() + 'Downloads')
  ensureCategoryDirs,          // (baseDir = getDefaultDownloadsDir()) => Object { Video: 'C:\\...\\Video', Compressed: ... }
  parseContentDisposition,     // (headerValue) => string | null (handles RFC 5987 filename*=UTF-8'' and filename="...", path-traversal safe)
  inferExtensionFromMime,      // (contentType) => string | null (lowercase ext without dot)
  sanitizeFilename,            // (rawName, maxLength = 200) => string (Windows NTFS safe, preserves Turkish UTF-8 chars)
  detectCategory,              // (filename, mimeType = '', overrideCategory = null, audioOnly = false) => { id, name, folder, label, icon, color }
  resolveTargetPath            // (options) => { filename, extension, category, categoryId, categoryMeta, dirPath, fullPath, savePath, collisionApplied }
};
```
- **`resolveTargetPath(options)` parameters**:
  - `options`: `{ url, finalUrl, headers, contentDisposition, contentType, explicitFilename, mediaTitle, defaultExt, overrideCategory, audioOnly, baseDownloadDir, savePath, collisionPolicy = 'rename', reservedPaths = new Set() }`
  - Automatically creates `dirPath` (`fs.mkdirSync(dirPath, { recursive: true })`).
  - Checks both `fs.existsSync(candidate)` (and `candidate + '.voltdm.part'`) AND `reservedPaths.has(candidate)`. If collision exists and `collisionPolicy === 'rename'`, appends ` (1)`, ` (2)`, etc. before the extension (preserving compound extensions like `.tar.gz`).
  - If `audioOnly === true` (or extension is `mp3`, `m4a`, `flac`, `wav`, `opus`, `ogg`, `aac`), routes to `Music` (`C:\Users\harun\Downloads\Music`).

---

### 3.2 `src/engine/store.js` (Owner: `@engine-category`)

Must export `DownloadStore` class AND a singleton `store` instance (plus `createStore(customDataDir)` for isolated testing):
```js
module.exports = {
  DownloadStore,
  store,        // Default singleton using path.join(__dirname, '../../data')
  createStore   // (dataDir) => new DownloadStore(dataDir)
};
```
**Required Methods on `DownloadStore` / `store` (extends `EventEmitter`):**
- `init()`: Loads `data/downloads.json` and `data/settings.json`, ensures category folders exist in `Downloads`, transitions any stale `'downloading' | 'probing' | 'muxing'` tasks from a previous crash to `'paused'` so they can be resumed.
- `getSettings()` / `updateSettings(patch)`:
  - Default settings:
    ```js
    {
      baseDownloadDir: getDefaultDownloadsDir(), // C:\Users\harun\Downloads
      maxConcurrentDownloads: 3,
      defaultConnections: 8,
      maxConnectionsPerTask: 16,
      speedLimitBps: 0,           // 0 = unlimited
      autoCapture: true,          // Browser extension auto-interception toggle
      collisionPolicy: 'rename',  // 'rename' | 'overwrite'
      minSplitBytes: 524288,      // 512 KB minimum remaining chunk size for work-stealing split
      categories: DEFAULT_CATEGORIES
    }
    ```
- `getAllDownloads(filter = {})`: Supports optional `{ category, status, search }`, sorted newest first (`createdAt DESC`).
- `getDownload(id)`: Returns task by ID or `null`.
- `createDownload(taskInit)`: Creates a new `DownloadTask` with defaults, persists immediately, emits `'download:created'`, and returns the task.
- `updateDownload(id, patch, options = { immediate: false })`: Merges `patch` into the task, updates `updatedAt`, debounces disk write (`250ms`) on progress updates or writes immediately (`options.immediate = true`) on status changes, emits `'download:updated'`, and returns the updated task.
- `removeDownload(id, { deleteFile = false } = {})`: Removes task from store, optionally deletes `savePath`, `tempPath`, and `.voltdm.json` sidecar if `deleteFile === true`, emits `'download:removed'`.
- `clearCompleted()`: Removes all tasks with `status === 'completed'` from the list (keeping files on disk!), emits `'downloads:cleared'`.
- `getReservedPaths(excludeId = null)`: Returns a `Set` of `savePath` strings for all non-removed downloads (excluding `excludeId`).
- `getCategoryStats()`: Returns category summary with item counts and exact disk folder paths (`C:\Users\harun\Downloads\Video`, etc.) plus status counts (`{ all, active, queued, paused, completed, failed }`) and `globalSpeedBps` / `totalActiveConnections`.
- `addSniffedStream(stream)` / `getSniffedStreams(filter = {})` / `clearSniffedStreams(tabId = null)`:
  - Manages browser-sniffed media streams (`{ id, url, pageUrl, pageTitle, tabId, mimeType, streamType, size, qualityHint, headers, detectedAt }`), deduplicating by `url`.
- `setTaskRunner(runnerFn)` & `scheduleQueue()`:
  - Checks active download count (`status === 'downloading' || status === 'probing' || status === 'muxing'`). While `activeCount < settings.maxConcurrentDownloads`, finds the oldest task with `status === 'queued'` and invokes `runnerFn(task)`.

---

### 3.3 `src/engine/httpDownloader.js` (Owner: `@engine-http`)

Must export:
```js
module.exports = {
  probeUrl,             // async (url, options = {}) => ProbeResult
  HttpDownloadJob,      // Class extending EventEmitter for a single download task
  HttpDownloader,       // Manager class managing active HttpDownloadJob instances + global speed limiter
  httpDownloader        // Default singleton instance of HttpDownloader
};
```

#### 1. `probeUrl(url, options = { headers: {}, timeoutMs: 10000 })`
- Normalizes `options.headers` (forwarding `Referer`, `Cookie`, `User-Agent`, `Origin`, `Authorization` if present, always setting `Accept-Encoding: identity`).
- Sends `GET` with `Range: bytes=0-0` (following up to 10 HTTP `301/302/303/307/308` redirects). If status is `405` or `416` (without `*/0`), falls back to a plain `GET` or `HEAD`.
- Immediately destroys/aborts the probe response stream once status and headers are read so bytes are not wasted.
- Parses total size from `Content-Range: bytes 0-0/<total>` on `206 Partial Content` (never using `Content-Length: 1` from a `0-0` range response as `totalBytes`!) or `Content-Length` on `200 OK`.
- Returns:
  ```js
  {
    ok: true,
    type: 'file',
    url,
    finalUrl,
    statusCode,
    supportsRanges: Boolean,
    resumable: Boolean,          // same as supportsRanges
    totalBytes: Number | null,
    contentType: String,
    contentDisposition: String,
    suggestedFilename: String,   // extracted via Content-Disposition or finalUrl pathname
    etag: String | null,         // strong ETag only (not starting with W/)
    lastModified: String | null,
    headers: Object
  }
  ```

#### 2. `HttpDownloadJob` & `httpDownloader`
- **Multi-Segment Parallelism (1 to 16 connections)**:
  - Uses dedicated HTTP/1.1 connections (`new http.Agent({ keepAlive: true, maxSockets: 32 })` / `https.Agent`) so each segment gets its own independent TCP socket.
  - Writes directly to `<savePath>.voltdm.part` using positional random-access writes (`fileHandle.write(chunk, 0, chunk.length, writeOffset)`).
  - Maintains sidecar state file `<savePath>.voltdm.json` containing `{ id, url, finalUrl, totalBytes, supportsRanges, etag, lastModified, workStealCount, segments }`.
- **True IDM In-Flight Dynamic Chunk Splitting (Work Stealing)**:
  - Whenever a segment worker finishes (`currentByte > endByte`):
    - First checks if any segment is in `'pending'` state and starts it.
    - Otherwise, scans all currently `'downloading'` segments and finds `targetSeg` with the maximum remaining bytes (`remaining = targetSeg.endByte - targetSeg.currentByte + 1`).
    - If `remaining >= minSplitBytes * 2` (default `minSplitBytes = 512 * 1024`, i.e., splits whenever remaining `>= 1 MB`; configurable via `task.minSplitBytes` or `options.minSplitBytes`):
      - Computes `midpoint = targetSeg.currentByte + Math.floor(remaining / 2)`.
      - Atomically shrinks `targetSeg.endByte = midpoint - 1`!
      - **Crucial Boundary Guard:** Inside every worker's `res.on('data', chunk)` handler, always clamp `maxBytesToWrite = Math.max(0, seg.endByte - seg.currentByte + 1)`. If `chunk.length > maxBytesToWrite`, write only `chunk.subarray(0, maxBytesToWrite)`, mark `seg` as `'completed'`, and destroy the socket so it never overwrites the stolen second half!
      - Increments `job.workStealCount++`.
      - Appends a new segment `{ id: segments.length + 1, startByte: midpoint, currentByte: midpoint, endByte: oldEndByte, status: 'downloading', speedBps: 0, stolenFrom: targetSeg.id }` and immediately starts a new `Range: bytes=${midpoint}-${oldEndByte}` request on the freed worker slot!
- **Pause / Resume / Crash Recovery**:
  - `job.pause()`: Aborts active sockets, flushes open write buffers to `.voltdm.part`, saves exact `currentByte` offsets to `.voltdm.json`, closes file handle, emits `'paused'`.
  - `job.resume()` / starting with existing `.voltdm.json`: Reads `.voltdm.json`, resets incomplete segments to `'pending'`, and resumes from `seg.currentByte` to `seg.endByte`!
- **Speed Limiter & SHA-256 Verification**:
  - Supports global and per-job token-bucket rate limiting (`httpDownloader.setGlobalSpeedLimit(bps)` / `job.setSpeedLimit(bps)` via `stream.pause()` / `setTimeout` backpressure).
  - On all segments completing: flushes and closes `.voltdm.part`, computes SHA-256 hex digest (`sha256`), renames `<savePath>.voltdm.part` -> `<savePath>`, deletes `<savePath>.voltdm.json`, and emits `'completed'` with `{ savePath, totalBytes, sha256, workStealCount }`.

---

### 3.4 `src/engine/mediaEngine.js` (Owner: `@engine-media`)

Must export:
```js
module.exports = {
  isMediaSiteOrStream,  // (url, contentType = '') => boolean
  getBinaryStatus,      // () => { ytDlpReady, ytDlpPath, ytDlpVersion, ffmpegReady, ffmpegPath, nodePath }
  ensureBinaries,       // async (options = {}) => BinaryStatus (auto-downloads yt-dlp.exe to bin/yt-dlp.exe if missing)
  updateYtDlp,          // async () => { ok, updated, version, message }
  probeMediaUrl,        // async (url, headers = {}) => MediaProbeResult
  probeMedia: probeMediaUrl, // alias
  startMediaDownload,   // (task, callbacks = {}) => MediaDownloadJob ({ pause, resume, cancel })
  MediaDownloadJob      // Class extending EventEmitter
};
```

#### Key Requirements for `mediaEngine.js`:
1. **Binary Discovery & Self-Bootstrap (`projects/siphra/bin/`)**:
   - Checks `projects/siphra/bin/yt-dlp.exe` first, then system `PATH`. If missing, automatically downloads `https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe` (following GitHub redirects) into `projects/siphra/bin/yt-dlp.exe`!
   - Checks `projects/siphra/bin/ffmpeg.exe` and system `PATH` (and checks if any existing valid `ffmpeg.exe` exists on the machine or downloads a portable build if needed).
   - Always passes `--js-runtimes "node:${process.execPath}"` to `yt-dlp.exe` so Node.js `v24.11.1` solves YouTube EJS signature challenges natively.
2. **Built-in Native Node.js HLS (`.m3u8`) Multi-Segment Engine + `yt-dlp` Engine**:
   - For `.m3u8` URLs (especially local/custom streaming sites or when `yt-dlp` is not needed): includes a fast native Node.js HLS parser & downloader that:
     - Fetches the `.m3u8` playlist with custom headers (`Referer`, `Cookie`, `User-Agent`, `Origin`).
     - If it is a Master Playlist (`#EXT-X-STREAM-INF`), parses `RESOLUTION`, `BANDWIDTH`, and `NAME` attributes into clean quality options (`1080p`, `720p`, `480p`, etc.) for `probeMediaUrl`, and resolves the chosen media playlist URL.
     - Downloads all `#EXTINF` media segments (`.ts` / `.m4s` / `.mp4`) using 8 parallel workers with custom headers, updates `task.segments` and real-time progress, and concatenates/remuxes (via `ffmpeg -c copy -bsf:a aac_adtstoasc` if `ffmpeg` is available, or clean binary stream assembly) into the target `.mp4` / `.ts` file inside `C:\Users\harun\Downloads\Video`!
   - For **YouTube, Twitch, Kick, TikTok, Instagram, X/Twitter, Reddit, Vimeo, Dailymotion**, etc.:
     - `probeMediaUrl(url, headers)` executes `yt-dlp.exe --dump-single-json --no-playlist --no-warnings --skip-download --js-runtimes "node:${process.execPath}"` (forwarding headers/cookies) and normalizes formats into clean presets:
       - `qualities` (and `formats` alias, **ZERO EMOJIS in labels** per `docs/05_COMMERCIAL_UI_DESIGN_SYSTEM.md`):
         - `best`: `En Yüksek Kalite (Otomatik)`
         - `2160p`: `2160p 4K Ultra HD (MP4)` (if available)
         - `1440p`: `1440p 2K QHD (MP4)` (if available)
         - `1080p`: `1080p Full HD (MP4)`
         - `720p`: `720p HD (MP4)`
         - `480p`: `480p SD (MP4)`
         - `360p`: `360p (MP4)`
         - `audio-mp3`: `Sadece Ses (MP3 - 320kbps)` (`audioOnly: true`, `ext: 'mp3'`)
         - `audio-m4a`: `Sadece Ses (M4A)` (`audioOnly: true`, `ext: 'm4a'`)
       - Each item in `qualities` / `formats` has: `{ id, formatId, label, resolution, height, fps, ext, filesize, estimatedSize, audioOnly, needsMux }`.

---

## 4. Localhost Bridge Server & REST / WebSocket API (`127.0.0.1:45780`)

**Owner:** `@api-server` (`src/server/index.js`, `VoltDM.bat`, `VoltDM-Baslat.bat`, `VoltDM-Silent.vbs`)

### 4.1 Binding, CORS & Private Network Access (PNA) Headers
- Bind strictly to `127.0.0.1` on port `45780` (configurable via `process.env.VOLTDM_PORT || 45780`).
- Apply on **EVERY** HTTP response and `OPTIONS` preflight (`204 No Content`):
  ```js
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-VoltDM-Client, Access-Control-Request-Private-Network');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  ```
- Export `{ createVoltServer, startServer }` from `src/server/index.js` AND auto-start when `require.main === module` so both `VoltDM.bat` and `tests/e2e_verify.js` can start/stop the server cleanly!

### 4.2 Complete REST API Specification

| Method & Path | Request Body / Query | Response (`200 OK` / `201 Created`) | Description |
| :--- | :--- | :--- | :--- |
| `GET /api/health` | — | `{ ok: true, status: "online", app: "VoltDM", version: "1.0.0", activeCount, queuedCount, totalCount, ytDlpAvailable, ffmpegAvailable, engines, baseDownloadDir, autoCapture }` | Server & binary readiness check used by UI & Browser Extensions |
| `GET /api/downloads` | `?category=&status=&search=` | `{ ok: true, downloads: [...], categories: [...], stats: {...}, settings: {...}, baseDownloadDir }` | Lists all downloads + category counts & folder paths |
| `GET /api/downloads/:id` | — | `{ ok: true, download: {...} }` | Single download detail + live `segments` array |
| `POST /api/probe`<br>*(alias: `POST /api/media/probe`)* | `{ url, pageUrl?, headers?, referer?, cookie?, userAgent? }` | **If Direct File:** `{ ok: true, type: "file", isMedia: false, url, finalUrl, filename, totalBytes, supportsRanges, resumable, contentType, category, categoryId, dirPath, savePathPreview }`<br>**If Video/Media:** `{ ok: true, type: "media", isMedia: true, url, webpageUrl, title, thumbnail, duration, uploader, extractor, category: "Video", dirPath, qualities: [...], formats: [...] }` | Universal Smart URL Prober (auto-detects direct file vs YouTube/Twitch/HLS/DASH media) |
| `POST /api/downloads`<br>*(alias: `POST /api/media/download`)* | `{ url, pageUrl?, filename?, title?, category?, connections?, quality?, formatId?, audioOnly?, headers?, referer?, cookie?, userAgent?, origin?, savePath?, autoStart?, source?, minSplitBytes? }` | `{ ok: true, download: <DownloadTask> }` | Starts or queues a file or video/stream download into `C:\Users\harun\Downloads\<Category>` |
| `POST /api/downloads/batch` | `{ urls?: string[], pattern?: string, category?, connections?, headers?, autoStart? }` | `{ ok: true, count: N, downloads: [...] }` | IDM Batch / Wildcard Grabber (expands patterns like `file-[01-05].zip` and queues all URLs) |
| `POST /api/downloads/:id/pause` | — | `{ ok: true, download: <DownloadTask> }` | Pauses active HTTP or media download |
| `POST /api/downloads/:id/resume` | `{ newUrl?, headers? }` *(optional)* | `{ ok: true, download: <DownloadTask> }` | Resumes paused/failed/expired download from saved byte offsets |
| `POST /api/downloads/:id/refresh-url` | `{ newUrl, headers? }` | `{ ok: true, download: <DownloadTask> }` | Updates expired URL (`403`/`410`) and resumes seamlessly |
| `POST /api/downloads/:id/cancel` | — | `{ ok: true, download: <DownloadTask> }` | Cancels download and deletes `.voltdm.part` |
| `POST /api/downloads/:id/retry` | — | `{ ok: true, download: <DownloadTask> }` | Restarts a failed or canceled download |
| `DELETE /api/downloads/:id` | `?deleteFile=true` or `{ deleteFile }` | `{ ok: true, id, deletedFile: boolean }` | Removes download from list (and deletes disk file if requested) |
| `POST /api/downloads/pause-all` | — | `{ ok: true, pausedCount }` | Pauses all active downloads |
| `POST /api/downloads/resume-all` | — | `{ ok: true, resumedCount }` | Resumes all paused/queued downloads |
| `POST /api/downloads/clear-completed` | — | `{ ok: true, clearedCount }` | Clears completed items from list (keeps files in `Downloads`) |
| `POST /api/downloads/:id/open-folder` | — | `{ ok: true, path }` | Runs `explorer.exe /select,"<savePath>"` on Windows |
| `POST /api/downloads/:id/open-file` | — | `{ ok: true, path }` | Opens/executes the completed file via Windows shell |
| `POST /api/categories/:cat/open-folder` | — | `{ ok: true, dirPath }` | Opens `C:\Users\harun\Downloads\<Category>` in Windows Explorer |
| `POST /api/ext/sniffed` | `{ url, pageUrl?, pageTitle?, tabId?, mimeType?, streamType?, size?, qualityHint?, headers? }` | `{ ok: true, stream, totalSniffed }` | Receives sniffed `.m3u8`/`.mpd`/`.mp4` stream from Zen/Chromium extension |
| `GET /api/ext/sniffed` | `?tabId=&pageUrl=` | `{ ok: true, streams: [...] }` | Lists sniffed streams for UI and extension popup/overlay |
| `DELETE /api/ext/sniffed` | `?tabId=` | `{ ok: true }` | Clears sniffed streams |
| `GET /api/settings` | — | `{ ok: true, settings: {...}, categories: [...] }` | Returns current settings |
| `POST /api/settings`<br>*(alias: `PUT /api/settings`)* | `{ speedLimitBps?, maxConcurrentDownloads?, defaultConnections?, autoCapture?, collisionPolicy?, ... }` | `{ ok: true, settings: {...} }` | Updates settings and applies live speed limit / concurrency changes |
| `POST /api/engine/update-ytdlp` | — | `{ ok: true, updated, version, message }` | Updates `bin/yt-dlp.exe` (or bootstraps if missing) |

### 4.3 Real-Time WebSocket (`ws://127.0.0.1:45780/ws`) & SSE (`GET /api/events`)

To remain 100% zero-dependency, `src/server/index.js` implements:
1. **Standard RFC 6455 WebSocket upgrade** on `server.on('upgrade')` (for `/ws` or `/`) using Node's built-in `crypto.createHash('sha1').update(secWebSocketKey + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')` and framing helper for server-to-client JSON text frames (`0x81`).
2. **Server-Sent Events (`GET /api/events`)** broadcasting the exact same JSON payloads as `data: <json>\n\n`.

**Broadcast Event Payloads:**
```json
{
  "event": "init | download:created | download:updated | download:progress | download:completed | download:failed | download:removed | downloads:cleared | sniffed:new | settings:updated",
  "timestamp": 1763218805000,
  "data": { ... }
}
```
- On initial connection (`init`), send `{ event: "init", data: { downloads, stats, settings, sniffedStreams, engines } }`.
- On progress ticks (`download:progress` / `download:updated`), `data` is the updated `DownloadTask` (including `segments[]`, `speedBps`, `progress`, `workStealCount`) plus `{ globalSpeedBps, activeCount }`.

---

## 5. Browser Extensions & On-Page Video Overlay Specification

### 5.1 Directory Structure & Manifest Alignment (`@ext-browser` & `@ext-overlay`)

1. **`extensions/shared/content-overlay.js`** (Owned by `@ext-overlay`):
   - Self-contained IIFE content script that injects the floating **"⚡ VoltDM ile İndir ▾"** badge inside an isolated **Shadow DOM** host (`mode: 'open'` or `'closed'`) anchored to the top-right corner of active `<video>` elements (`>= 200x120px`) on YouTube and any third-party video website.
   - When `@ext-overlay` finishes writing `extensions/shared/content-overlay.js`, it copies the file into:
     - `extensions/firefox-zen/content-overlay.js`
     - `extensions/chromium/content-overlay.js`
2. **`extensions/firefox-zen/manifest.json`** (Owned by `@ext-browser`):
   - Uses `browser_specific_settings.gecko.id: "siphra@harun.local"` and `strict_min_version: "109.0"`.
   - Uses `"background": { "scripts": ["background.js"] }` (compatible with Zen Browser / Firefox!).
   - Uses `"content_scripts": [{ "matches": ["<all_urls>"], "js": ["content-overlay.js"], "run_at": "document_idle", "all_frames": true }]`.
   - Packaged as a valid `.xpi` archive at `extensions/dist/voltdm-firefox-zen.xpi` (with `manifest.json` at the root of the zip).
3. **`extensions/chromium/manifest.json`** (Owned by `@ext-browser`):
   - Uses Manifest V3 `"background": { "service_worker": "background.js" }`.
   - Uses `"content_scripts": [{ "matches": ["<all_urls>"], "js": ["content-overlay.js"], "run_at": "document_idle", "all_frames": true }]`.

### 5.2 Extension Internal Messaging Contract (`content-overlay.js` / `popup.js` ↔ `background.js`)

Because strict Content-Security-Policy (CSP) headers on sites like YouTube block direct `fetch('http://127.0.0.1:45780/...')` from content scripts, `content-overlay.js` communicates with `background.js` via `runtime.sendMessage(payload)`.

`background.js` MUST handle all of the following message types (checking `const type = msg.type || msg.action`):

| `msg.type` (or `msg.action`) | Payload Sent by `content-overlay.js` or `popup.js` | Action Performed by `background.js` | Response Returned to Caller |
| :--- | :--- | :--- | :--- |
| `'VOLTDM_PROBE'`<br>*(aliases: `'VOLTDM_PROBE_MEDIA'`, `'probe'`)* | `{ type: 'VOLTDM_PROBE', url, pageUrl }` | Gathers cookies (`cookies.getAll`) + cached headers for `url`/`pageUrl`, calls `POST http://127.0.0.1:45780/api/probe` | `{ ok: true, ...probeResponse }` or `{ ok: false, error }` |
| `'VOLTDM_DOWNLOAD'`<br>*(aliases: `'VOLTDM_START_MEDIA_DOWNLOAD'`, `'download'`)* | `{ type: 'VOLTDM_DOWNLOAD', url, pageUrl, filename, title, quality, formatId, audioOnly, category, headers }` | Gathers cookies (`cookies.getAll`) + Referer/User-Agent, calls `POST http://127.0.0.1:45780/api/downloads` | `{ ok: true, download }` or `{ ok: false, error }` |
| `'VOLTDM_GET_SNIFFED'`<br>*(aliases: `'VOLTDM_GET_TAB_MEDIA'`, `'getSniffed'`)* | `{ type: 'VOLTDM_GET_SNIFFED', tabId?, pageUrl? }` | Returns streams sniffed by `webRequest.onHeadersReceived` for `sender.tab.id` (or `msg.tabId`) + server online state | `{ ok: true, online: true, streams: [...] }` |
| `'VOLTDM_STATUS'`<br>*(alias: `'status'`)* | `{ type: 'VOLTDM_STATUS' }` | Checks `GET http://127.0.0.1:45780/api/health` and local extension storage settings | `{ ok: true, online: boolean, autoCapture: boolean, health: {...} }` |
| `'VOLTDM_SET_AUTOCAPTURE'` | `{ type: 'VOLTDM_SET_AUTOCAPTURE', enabled: boolean }` | Updates `autoCapture` in `storage.local` and syncs to `POST /api/settings` | `{ ok: true, autoCapture: boolean }` |

### 5.3 Cross-Browser `webRequest` & Download Interception Rules (`background.js`)
1. **Safe `webRequest` Registration (Zen/Firefox vs Chromium)**:
   - Never pass `"extraHeaders"` unconditionally (Firefox/Zen throws if `"extraHeaders"` is passed). Use feature detection:
     ```js
     const reqExtra = ['requestHeaders'];
     if (api.webRequest?.OnBeforeSendHeadersOptions?.EXTRA_HEADERS) reqExtra.push('extraHeaders');
     const resExtra = ['responseHeaders'];
     if (api.webRequest?.OnHeadersReceivedOptions?.EXTRA_HEADERS) resExtra.push('extraHeaders');
     ```
2. **Automatic Download Interception (`downloads.onCreated`)**:
   - Ignore `blob:`, `data:`, `chrome-extension:`, `moz-extension:`, `127.0.0.1:45780`, `localhost:45780`, or when `autoCapture === false`.
   - For downloadable file extensions (`zip, rar, 7z, exe, msi, iso, mp4, mkv, mp3, pdf, docx, xlsx, pptx, dmg, apk, tar, gz`, etc.) or `downloadItem.fileSize > 1024 * 100`:
     - Immediately pause browser download (`api.downloads.pause(item.id)`), fetch cookies & cached `Referer`/`User-Agent`, send `POST http://127.0.0.1:45780/api/downloads` with a `1000ms` timeout.
     - If VoltDM responds `ok: true`, cancel & erase the browser download (`api.downloads.cancel(item.id)`, `api.downloads.erase({ id: item.id })`).
     - If VoltDM is offline or times out, resume the native browser download (`api.downloads.resume(item.id)`) so the user's download never fails!
3. **Stream Sniffer (`webRequest.onHeadersReceived`)**:
   - Captures `.m3u8` (HLS), `.mpd` (DASH), and direct `.mp4`, `.webm`, `.mkv`, `.mp3`, `.m4a`, `.aac` media responses (`> 100 KB` for direct media; any size for `.m3u8`/`.mpd`).
   - Ignores raw `.ts` / `.m4s` segments and `googlevideo.com/videoplayback` raw chunks.
   - Updates badge text with detected stream count on that tab and posts to `POST http://127.0.0.1:45780/api/ext/sniffed`.

---

## 6. Desktop UI (`src/ui/`) Specification (Owner: `@ui-app`)

- Served statically by `src/server/index.js` at `http://127.0.0.1:45780/` (`index.html`, `styles.css`, `app.js`).
- Connects to `ws://127.0.0.1:45780/ws` (with automatic fallback to `EventSource('/api/events')` and polling `/api/downloads` if needed).
- **Required Turkish UI Features**:
  1. **Left Sidebar**:
     - Status filters: `Tüm İndirmeler`, `İndiriliyor (Aktif)`, `Sırada / Duraklatıldı`, `Tamamlananlar`.
     - **IDM Klasör Kategorileri**: `🎬 Video`, `🗜️ Sıkıştırılmış`, `💿 Programlar`, `📄 Belgeler`, `🎵 Müzik`, `🖼️ Görseller`, `📦 Diğer` — each with item count badge and a `📁` button calling `POST /api/categories/:cat/open-folder` to open `C:\Users\harun\Downloads\<Category>` in Windows Explorer!
     - **Tarayıcıdan Yakalanan Medyalar (Sniffed Streams)** filter/panel showing live streams reported to `/api/ext/sniffed` with 1-click download.
     - Live global speed gauge (`↓ MB/s`), active connections count, and speed limiter selector at the bottom.
  2. **Top Toolbar**:
     - `+ URL / Video Ekle` modal (auto-probes via `POST /api/probe`; displays file size, resume support, category selector, `C:\Users\harun\Downloads\<Category>\<filename>` path preview, connection count `1..16`, OR video thumbnail + duration + **Quality Picker** `4K`, `1080p`, `720p`, `MP3 Sadece Ses`).
     - `📦 Toplu İndir (Batch / Grabber)` modal (`POST /api/downloads/batch` supporting multi-line URLs and `[01-10]` wildcard patterns).
     - `⏸️ Tümünü Duraklat`, `▶️ Tümünü Başlat`, `🧹 Tamamlananları Temizle`, `⚙️ Ayarlar & Eklenti Kurulum Rehberi` (with instructions & copyable paths for **Zen Browser** and **Chrome/Edge**).
  3. **Main Download Table + Live Parallel Segment Visualizer Drawer**:
     - Selecting any download opens the bottom **IDM Paralel Parça (Segment) Görselleştirici** drawer showing:
       - 8–16 visual segment progress bars (`segments[]`) filling in real time and flashing when **Work Stealing (`workStealCount`)** splits a slow chunk!
       - Per-segment connection table (`#`, `Byte Aralığı`, `İndirilen`, `Hız`, `Durum`).
       - Action buttons: `Duraklat / Devam Et`, `Klasörde Göster` (`POST /api/downloads/:id/open-folder`), `Dosyayı Aç` (`POST /api/downloads/:id/open-file`), `URL Yenile`, `İptal / Sil`.
