# VoltDM — Cross-Browser Extension & Desktop Bridge Architecture (Zen Browser / Firefox + Chromium)

> **Owner:** `res-zen`  
> **Scope:** Cross-browser WebExtension architecture for **Zen Browser (Firefox / Gecko)** and **Chromium-based browsers (Chrome, Edge, Brave, Opera)**, network media stream sniffing, Shadow DOM floating video overlay (`Bu Videoyu İndir`), and the zero-friction `127.0.0.1:45780` HTTP + WebSocket desktop bridge.

---

## 1. Extension Layout & Cross-Browser Manifest Strategy

### 1.1 Why Separate `manifest.json` Files Are Required
Although Firefox/Zen and Chromium both use Manifest V3 (`manifest_version: 3`), their background execution models are **mutually incompatible at manifest parse time**:
- **Chromium MV3** requires `"background": { "service_worker": "background.js" }` (optionally `"type": "module"`) and **rejects** `"background.scripts"` with a load-time manifest error (`'background.scripts' requires manifest version of 2 or lower`).
- **Zen Browser / Firefox MV3** uses non-persistent Event Pages via `"background": { "scripts": ["background.js"] }` and rejects or warns when `"service_worker"` is used without `"scripts"`.

### 1.2 Repository vs. Unpacked Runtime Packaging
Browsers **cannot load scripts from `../shared/` outside an extension's root directory** when loaded via `about:debugging` or `chrome://extensions`. Therefore:
- Keep canonical shared source modules in `extensions/shared/` (e.g., `content-overlay.js`, `sniffer-rules.js`, `bridge-client.js`, `popup.html`, `popup.js`, `popup.css`).
- Keep browser-specific `manifest.json` (and any thin shims) in `extensions/firefox-zen/` and `extensions/chromium/`.
- Provide a zero-dependency Node build/sync script (e.g., `npm run build:ext`) that copies `extensions/shared/*` into `extensions/firefox-zen/shared/` and `extensions/chromium/shared/` (and zips `extensions/firefox-zen/` into a `.xpi` and `extensions/chromium/` into a `.zip`) so both directories are **immediately loadable unpacked** out-of-the-box.

```text
extensions/
├── shared/
│   ├── bridge-client.js      # HTTP/WS client for 127.0.0.1:45780 + MV3 storage helpers
│   ├── sniffer-rules.js      # MIME/extension matching, HLS/DASH & yt-dlp site classifiers
│   ├── background-core.js    # Shared webRequest, downloads.onCreated, contextMenus, tabs logic
│   ├── content-overlay.js    # Shadow DOM "Bu Videoyu İndir" floating badge
│   ├── popup.html            # Extension toolbar popup (detected videos + bridge status + toggles)
│   ├── popup.css
│   └── popup.js
├── firefox-zen/
│   ├── manifest.json         # Gecko MV3 (background.scripts + browser_specific_settings.gecko)
│   ├── background.js         # Imports/initializes background-core.js
│   └── shared/               # Synced copy of extensions/shared/ for direct unpacked loading
└── chromium/
    ├── manifest.json         # Chromium MV3 (background.service_worker)
    ├── background.js         # importScripts('./shared/...') or ES module import
    └── shared/               # Synced copy of extensions/shared/ for direct unpacked loading
```

---

## 2. Zen Browser (Firefox / Gecko WebExtensions) Compatibility

### 2.1 Observed Local Zen Browser Environment
On this Windows workstation, Zen Browser is installed at:
- **Install directory:** `C:\Program Files\Zen Browser`
- **User profile root:** `C:\Users\harun\AppData\Roaming\zen`
- **Local cache root:** `C:\Users\harun\AppData\Local\zen`

Because Zen Browser is built on Mozilla Firefox (Gecko), it enforces Firefox's WebExtension security model, including add-on signature verification on release builds.

### 2.2 Zen / Firefox `manifest.json` Specification (`extensions/firefox-zen/manifest.json`)
```json
{
  "manifest_version": 3,
  "name": "VoltDM Integration",
  "version": "1.0.0",
  "description": "IDM-grade download interception & universal video downloader bridge for VoltDM.",
  "browser_specific_settings": {
    "gecko": {
      "id": "voltdm@voltdm.local",
      "strict_min_version": "115.0"
    }
  },
  "permissions": [
    "downloads",
    "webRequest",
    "cookies",
    "storage",
    "tabs",
    "contextMenus",
    "activeTab",
    "scripting"
  ],
  "host_permissions": [
    "<all_urls>",
    "http://127.0.0.1/*",
    "http://localhost/*"
  ],
  "background": {
    "scripts": [
      "shared/sniffer-rules.js",
      "shared/bridge-client.js",
      "shared/background-core.js",
      "background.js"
    ]
  },
  "content_scripts": [
    {
      "matches": ["<all_urls>"],
      "js": ["shared/sniffer-rules.js", "shared/content-overlay.js"],
      "run_at": "document_idle",
      "all_frames": true
    }
  ],
  "action": {
    "default_popup": "shared/popup.html",
    "default_title": "VoltDM"
  }
}
```

### 2.3 Chromium `manifest.json` Specification (`extensions/chromium/manifest.json`)
```json
{
  "manifest_version": 3,
  "name": "VoltDM Integration",
  "version": "1.0.0",
  "description": "IDM-grade download interception & universal video downloader bridge for VoltDM.",
  "permissions": [
    "downloads",
    "webRequest",
    "cookies",
    "storage",
    "tabs",
    "contextMenus",
    "activeTab",
    "scripting"
  ],
  "host_permissions": [
    "<all_urls>",
    "http://127.0.0.1/*",
    "http://localhost/*"
  ],
  "background": {
    "service_worker": "background.js"
  },
  "content_scripts": [
    {
      "matches": ["<all_urls>"],
      "js": ["shared/sniffer-rules.js", "shared/content-overlay.js"],
      "run_at": "document_idle",
      "all_frames": true
    }
  ],
  "action": {
    "default_popup": "shared/popup.html",
    "default_title": "VoltDM"
  }
}
```
*(In `extensions/chromium/background.js`, use `importScripts('./shared/sniffer-rules.js', './shared/bridge-client.js', './shared/background-core.js');` or `"type": "module"` with ES `import`.)*

### 2.4 Loading & Distributing in Zen Browser (3 Paths)
1. **Instant Dev / Testing (`about:debugging`)**:
   - Open `about:debugging#/runtime/this-firefox` in Zen Browser.
   - Click **Load Temporary Add-on...** and select `extensions/firefox-zen/manifest.json`.
   - *Limitation:* Temporary add-ons unload when Zen Browser restarts.
2. **Permanent Local Install via Enterprise Policy (`policies.json`)**:
   - Release builds of Firefox/Zen ignore `xpinstall.signatures.required = false` in `about:config` and reject unsigned drag-and-drop `.xpi` files with *"This add-on could not be installed because it appears to be corrupt"*.
   - **Local Deployment Option:** Package `extensions/firefox-zen/` as a `.zip` renamed to `voltdm.xpi` (ensuring `manifest.json` is at archive root and `gecko.id` is `"voltdm@voltdm.local"`), and place a `policies.json` file in `C:\Program Files\Zen Browser\distribution\policies.json`:
     ```json
     {
       "policies": {
         "ExtensionSettings": {
           "voltdm@voltdm.local": {
             "installation_mode": "force_installed",
             "install_url": "file:///C:/Users/harun/Documents/SecondBrain/projects/siphra/dist/voltdm.xpi"
           }
         }
       }
     }
     ```
   - Provide a helper PowerShell script (run as Administrator if writing to `C:\Program Files\Zen Browser\distribution\`) to install this policy automatically if the user wants permanent local loading without an AMO account.
3. **Permanent Signed `.xpi` (Recommended for Public Distribution)**:
   - Submit `voltdm.xpi` to Mozilla Add-ons Developer Hub as **Unlisted** (self-distribution). Mozilla's automated signer returns a cryptographically signed `.xpi` in minutes that installs permanently in Zen Browser via drag-and-drop with zero policy files.

### 2.5 Critical Firefox/Zen MV3 Permission Gotcha
Unlike Chrome, **Firefox MV3 does not always auto-grant `host_permissions` (`<all_urls>`)** at install time; users may need to toggle *"Access your data for all websites"* in `about:addons` -> VoltDM -> Permissions.
- **Required UX Mitigation in `popup.js`**:
  On popup open, call:
  ```js
  const hasAllUrls = await api.permissions.contains({ origins: ["<all_urls>"] });
  ```
  If `false`, display a prominent warning banner in the popup with a **"Site İzinlerini Etkinleştir" (Enable Site Permissions)** button whose click handler calls:
  ```js
  await api.permissions.request({ origins: ["<all_urls>"] });
  ```
  *(Must be called directly inside a user gesture handler.)*

---

## 3. Cross-Browser API Compatibility Layer & Download Interception

### 3.1 Zero-Dependency API Shim (`browser.*` vs `chrome.*`)
Both Firefox and modern Chromium MV3 support Promise-returning methods on `browser.*` (Firefox) and `chrome.*` (Chromium 100+). Use a unified namespace reference:
```js
const api = globalThis.browser ?? globalThis.chrome;
```
For the handful of cases where a user runs an older Chromium derivative or callback-only API, wrap `downloads.cancel`, `downloads.pause`, `downloads.resume`, `downloads.erase`, `cookies.getAll`, and `storage.session` in a tiny `promisify(fn, ...args)` helper that handles both Promise returns and `chrome.runtime.lastError`.

### 3.2 `webRequest` Feature Detection (`extraHeaders` Crash Prevention)
- **Chromium** strips sensitive headers (`Cookie`, `Referer`, `Origin`, `Authorization`, `Set-Cookie`) from `webRequest` callbacks unless `"extraHeaders"` is included in `opt_extraInfoSpec`.
- **Firefox / Zen** natively exposes `Cookie`, `Referer`, and `Origin` in `webRequest` (when `<all_urls>` host permission is granted) and **throws `TypeError: Error processing extraInfoSpec: Invalid enumeration value "extraHeaders"`** if `"extraHeaders"` is passed!

**Cross-Browser Listener Registration Pattern:**
```js
const reqSpec = ["requestHeaders"];
if (api.webRequest?.OnBeforeSendHeadersOptions?.EXTRA_HEADERS) {
  reqSpec.push("extraHeaders");
}

const resSpec = ["responseHeaders"];
if (api.webRequest?.OnHeadersReceivedOptions?.EXTRA_HEADERS) {
  resSpec.push("extraHeaders");
}

api.webRequest.onBeforeSendHeaders.addListener(handleBeforeSendHeaders, { urls: ["<all_urls>"] }, reqSpec);
api.webRequest.onHeadersReceived.addListener(handleHeadersReceived, { urls: ["<all_urls>"] }, resSpec);
```
*(Fallback guard: wrap `addListener` in `try/catch` and retry without `"extraHeaders"` if an engine throws.)*

### 3.3 Capturing Auth Headers (`Cookie`, `Referer`, `Origin`, `User-Agent`)
Many CDNs and video hosts return `403 Forbidden` unless the downloader sends the exact `Cookie`, `Referer`, `Origin`, and `User-Agent` from the browser session:
1. **Primary Source (`webRequest.onBeforeSendHeaders`)**:
   - Store a bounded LRU cache (`requestMetaById`, max 1,000 entries, TTL 5 min) mapping `details.requestId` -> `{ url, tabId, initiator: details.initiator || details.originUrl || details.documentUrl, requestHeaders }`.
   - Extract case-insensitively: `cookie`, `referer`, `origin`, `user-agent`, `authorization`.
   - Also keep a secondary lookup `lastHeadersByUrl` (`Map<normalizedUrl, headers>`) for `downloads.onCreated` correlation, because `downloads.onCreated` does not expose `requestId`.
2. **Secondary Source (`api.cookies.getAll`)**:
   - When handing off a page URL (e.g., YouTube, Twitch, Kick) or a download URL where `onBeforeSendHeaders` did not capture a `Cookie` header (for instance, Service Worker startup missed the initial request), query:
     ```js
     const cookies = await api.cookies.getAll({ url: targetUrl });
     const cookieHeader = cookies.map(c => `${c.name}=${c.value}`).join("; ");
     ```
   - **Zen/Firefox Container Tabs (`cookieStoreId`)**: In Firefox/Zen, users often use Multi-Account Containers or Zen Workspaces (`tab.cookieStoreId`). Always pass `storeId: tab.cookieStoreId` when calling `api.cookies.getAll({ url: targetUrl, storeId: tab.cookieStoreId })` if `tab?.cookieStoreId` is defined so container-isolated login cookies are preserved!

### 3.4 Ephemeral MV3 Background Lifecycle (`storage.session` Backing)
Chromium MV3 Service Workers and Firefox MV3 Event Pages suspend after ~30 seconds of inactivity:
- Persist **settings** (`enabled`, `interceptDownloads`, `minSizeKb`, `serverUrl`, `ignoredHosts`, `showOverlay`) in `api.storage.local`.
- Persist **per-tab detected media lists** (`tabMedia:<tabId>`) and **recent request headers** in `api.storage.session` (supported in Chrome 102+ and Firefox 115+), hydrated lazily on wake, so clicking the toolbar badge or floating overlay after 2 minutes of watching a video still has all sniffed URLs and headers intact.

### 3.5 Browser Download Interception (`downloads.onCreated` Hand-Off)
When the user clicks a regular download link (`.zip`, `.exe`, `.iso`, `.pdf`, `.mp4`, etc.):
1. **Fast-Path Exclusions (Never Intercept)**:
   - Global toggle `interceptDownloads === false`.
   - `url` starts with `blob:`, `data:`, `filesystem:`, `about:`, `moz-extension:`, `chrome-extension:`.
   - `url` targets `http://127.0.0.1:45780` or `http://localhost:45780` (prevents recursive loops).
   - `url` is in a short-lived `bypassUrls` set (used when the user explicitly chooses *"Tarayıcı ile İndir / Bypass VoltDM"* or when VoltDM rejects a handoff).
   - `downloadItem.byExtensionId` is set (download initiated programmatically by an extension).
   - Host is in user's `ignoredHosts` list.
2. **Pause → Probe Bridge → Cancel/Erase or Resume Flow**:
   - Resolve `const targetUrl = downloadItem.finalUrl || downloadItem.url;` (Chromium may populate `finalUrl` after redirects; Firefox exposes `url`).
   - Immediately attempt `await api.downloads.pause(downloadItem.id)` (inside `try/catch` in case tiny files already completed).
   - Check if VoltDM Desktop is alive & accepts the download (`POST http://127.0.0.1:45780/api/downloads` with `AbortSignal.timeout(500)`), attaching:
     - `url: targetUrl`
     - `filename: basename(downloadItem.filename)` (if known)
     - `referer: downloadItem.referrer || cachedHeaders?.referer`
     - `cookie: cachedHeaders?.cookie || (await getCookieString(targetUrl))`
     - `userAgent: cachedHeaders?.userAgent || navigator.userAgent`
     - `mime: downloadItem.mime`
     - `fileSize: downloadItem.fileSize > 0 ? downloadItem.fileSize : null`
     - `source: "browser-intercept"`
   - **If VoltDM responds `200/201 OK`**:
     - `await api.downloads.cancel(downloadItem.id);`
     - `await api.downloads.erase({ id: downloadItem.id });` (removes the canceled entry from Chrome's download tray / Firefox's download list).
   - **If VoltDM is offline / timeout / error**:
     - `await api.downloads.resume(downloadItem.id);` (graceful fallback: browser downloads normally without breaking the user's workflow!).
3. **Context Menu Fallback**:
   - Register right-click context menus (`api.contextMenus`):
     - `"VoltDM ile İndir"` (`contexts: ["link", "video", "audio", "image"]`)
     - `"Bu Sayfadaki Videoyu VoltDM ile İndir"` (`contexts: ["page", "video"]`)

---

## 4. Network Media Stream Sniffing (`webRequest.onHeadersReceived`)

### 4.1 Detection Rules (`extensions/shared/sniffer-rules.js`)
Inspect `webRequest.onHeadersReceived` responses where `statusCode >= 200 && statusCode < 400` and `tabId >= 0`:

1. **Content-Type Classification** (strip `;.*` parameters, lowercase):
   - **Video:** `video/mp4`, `video/webm`, `video/x-matroska`, `video/quicktime`, `video/x-flv`, `video/x-msvideo`, `video/mpeg`, `video/3gpp` (and any `video/*` **except** `video/mp2t` / `video/iso.segment` which are raw segments)
   - **Audio:** `audio/mpeg`, `audio/mp4`, `audio/aac`, `audio/ogg`, `audio/webm`, `audio/flac`, `audio/wav`, `audio/opus`
   - **HLS Playlist:** `application/vnd.apple.mpegurl`, `application/x-mpegurl`, `audio/mpegurl`, `audio/x-mpegurl`
   - **DASH Manifest:** `application/dash+xml`
   - **Binary Fallback (`application/octet-stream` or missing `Content-Type`):** Accept ONLY if the URL pathname ends with a known media/playlist extension.

2. **URL Path Extension Classification** (parse `new URL(url).pathname`, lowercase):
   - **Playlists (`isPlaylist: true`):** `.m3u8`, `.mpd`
   - **Direct Media (`isDirectMedia: true`):** `.mp4`, `.webm`, `.mkv`, `.mov`, `.avi`, `.flv`, `.m4v`, `.m4a`, `.aac`, `.mp3`, `.opus`, `.flac`, `.ogg`, `.wav`
   - **Segment Blacklist (`isSegment: true` — MUST IGNORE):** `.ts`, `.m4s`, `.cmfv`, `.cmfa`, `.vtt`, `.srt`, `.key`, `.png`, `.jpg`, `.webp`

### 4.2 Noise, Chunk, and YouTube Segment Filtering
Without strict filtering, modern players flood the sniffer with hundreds of tiny fragments:
1. **Minimum Size Threshold**:
   - Parse `Content-Length` header, or parse total size from `Content-Range: bytes <start>-<end>/<total>`.
   - If `isPlaylist === true` (`.m3u8` / `.mpd`), **bypass** the minimum size check (manifests are typically 500 B – 50 KB).
   - For direct media (`video/*`, `audio/*`), drop responses where a known `totalSize > 0` is `< 102400` bytes (100 KB, configurable in settings) to eliminate 1x1 tracking beacons and tiny preview sprites.
2. **HLS / DASH Segment Suppression**:
   - Always drop URLs matching segment extensions (`.ts`, `.m4s`, `.cmfv`, `.cmfa`) and `Content-Type: video/mp2t` / `video/iso.segment`.
   - Maintain per-tab `hasPlaylist` state: when an `.m3u8` or `.mpd` is detected on a tab, prefer displaying the master/media playlist(s) cleanly labeled `[HLS Stream]` / `[DASH Stream]`.
   - If multiple `.m3u8` files are seen (master playlist + variant playlists like `1080p.m3u8`, `720p.m3u8`, `audio.m3u8`), preserve both the master and labeled variants (or parse quality hints from URL like `1080`, `720`, `master`, `index`) while deduplicating exact URLs.
3. **YouTube / `yt-dlp`-Native Sites Handling**:
   - Sites like `youtube.com`, `youtu.be`, `twitch.tv`, `kick.com`, `tiktok.com`, `instagram.com`, `x.com`, `twitter.com`, `reddit.com`, `vimeo.com`, `dailymotion.com` stream via encrypted/chunked DASH/SABR (`googlevideo.com/videoplayback?...&range=...`). Raw `googlevideo.com` URLs are **unplayable/throttled/audio-less** if downloaded directly.
   - **Rule:** Suppress `googlevideo.com/videoplayback` (and `ttvnw.net` raw `.ts` chunks) from the raw HTTP sniffer list. Instead, for tabs matching `YTDLP_SUPPORTED_HOSTS`, automatically register a synthetic top-level **Page Stream Entry** (`type: "ytdlp-page"`, `url: tab.url`, `title: tab.title`) so both the popup and the floating `"Bu Videoyu İndir"` badge trigger VoltDM's `yt-dlp` pipeline (`/api/media/probe` & `/api/media/download`) with full format/resolution selection (4K, 1440p, 1080p60, 720p, MP3/M4A)!

### 4.3 Per-Tab Stream Store & Badge Counter
- Store up to 30 deduplicated media items per `tabId` (keyed by normalized URL; merge `requestHeaders` from `onBeforeSendHeaders` using `requestId`).
- Update extension toolbar badge:
  ```js
  api.action.setBadgeText({ tabId, text: count > 0 ? String(count) : "" });
  api.action.setBadgeBackgroundColor({ tabId, color: "#6366f1" });
  ```
- Clean up tab entries on `api.tabs.onRemoved` and on top-level navigation (`api.tabs.onUpdated` when `changeInfo.url` changes origin or path on non-SPA navigation, or `webNavigation` if added; for SPAs like YouTube `yt-navigate-finish` / `tabs.onUpdated` URL change, update the `ytdlp-page` entry with the new `tab.url` and clear stale raw media from the previous video!).

---

## 5. Floating On-Page "Bu Videoyu İndir" Badge (`extensions/shared/content-overlay.js`)

### 5.1 Architecture & CSP Safety
- **Never call `fetch("http://127.0.0.1:45780/...")` from a content script.** Strict Content-Security-Policy headers (`connect-src`) on YouTube and streaming sites block direct `127.0.0.1` fetches from page/content-script origins.
- All communication from `content-overlay.js` goes through `api.runtime.sendMessage(...)` to the extension's background script, which performs the `127.0.0.1:45780` HTTP/WS requests unhindered.

### 5.2 Video Element Discovery & Visibility Rules
1. **Initial Scan + `MutationObserver`**:
   - Scan `document.querySelectorAll("video")` on load.
   - Observe `document.documentElement` with `MutationObserver({ childList: true, subtree: true })` to detect dynamically mounted `<video>` elements in SPAs (YouTube, Twitch, React/Vue players).
   - Listen on `document` in **capture phase** (`true`) for `play`, `playing`, and `loadedmetadata` events (`media` events do not bubble) so lazy `<video>` elements inside custom web components or shadow trees (when accessible) are also caught.
2. **Minimum Visual Threshold (Avoid Decorative UI Videos)**:
   - Show the badge only when the `<video>` bounding box satisfies:
     - `rect.width >= 200 && rect.height >= 120`
     - `rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth`
     - `style.visibility !== "hidden" && style.display !== "none" && parseFloat(style.opacity) > 0`
     - `video.readyState >= 1 || video.currentSrc || isYtdlpSite(location.href)`

### 5.3 Positioning, Fullscreen & Auto-Hide UX
- Attach a single root host element `<div id="voltdm-overlay-root">` directly under `document.documentElement` (or `document.body` fallback) with `position: fixed; top: 0; left: 0; width: 0; height: 0; z-index: 2147483647; pointer-events: none;`.
- Inside `host.attachShadow({ mode: "closed" })`, render floating badge pill(s) with `pointer-events: auto; position: fixed;`.
- **Tracking Loop**:
  - Use `ResizeObserver` on each tracked `<video>` + `requestAnimationFrame`-throttled `scroll` / `resize` listeners to position the badge at:
    - `top = Math.max(8, rect.top + 12)`
    - `left = Math.min(window.innerWidth - badgeWidth - 12, rect.right - badgeWidth - 12)`
  - Hide badge automatically when:
    - `document.fullscreenElement` is active (so it never intrudes on fullscreen viewing; optionally re-anchor to `fullscreenElement` only if hovered, or keep hidden in fullscreen).
    - User clicks the small `×` dismiss icon on the badge for that video element (`WeakSet` of dismissed `<video>` elements).
  - **Hover / Quiet State**: Display at subtle translucency (`opacity: 0.85`) when the pointer is over the `<video>` or for 4 seconds after playback starts, dimming or tucking cleanly when idle so it feels non-intrusive like modern IDM.

### 5.4 Shadow DOM Style Isolation & Interactive Quality Dropdown
- Prefix root container with `:host { all: initial; }` so page CSS resets, fonts, `line-height`, and `box-sizing` cannot leak into the Shadow DOM.
- **Badge UI (`Bu Videoyu İndir`)**:
  - Sleek dark glassmorphic pill (`rgba(15, 23, 42, 0.88)`, `backdrop-filter: blur(10px)`, `1px solid rgba(99, 102, 241, 0.45)`, download icon + `"Bu Videoyu İndir"` + chevron `▾` + dismiss `×`).
- **Click Behavior**:
  1. Send `{ type: "VOLTDM_GET_TAB_MEDIA", pageUrl: location.href, pageTitle: document.title }` to background script.
  2. **On `yt-dlp` sites (YouTube, Twitch, Kick, TikTok, etc.)**:
     - Clicking the button requests `{ type: "VOLTDM_PROBE_MEDIA", pageUrl: location.href }` (which calls `POST /api/media/probe` on `127.0.0.1:45780` with cookies/UA) and opens a compact dropdown right under the badge showing available formats (`2160p 4K`, `1080p60`, `720p`, `480p`, `Sadece Ses MP3`) with estimated sizes — OR if VoltDM desktop is offline, shows a crisp inline status toast `"VoltDM masaüstü uygulaması açık değil"`.
  3. **On arbitrary video sites (`.mp4`, `.m3u8`, `.mpd`)**:
     - If 1 stream is sniffed (or `<video src>` is a direct non-`blob:` HTTP URL): either show the 1-click download / stream list dropdown (`[HLS] master.m3u8`, `[MP4 1080p] video.mp4`) and on selection dispatch `{ type: "VOLTDM_START_MEDIA_DOWNLOAD", item }` -> `POST /api/media/download` or `/api/downloads` with the sniffed `Cookie`, `Referer`, `Origin`, and `User-Agent`.
     - If `<video src>` is `blob:` (MediaSource Extensions) and no `.m3u8`/`.mpd` was sniffed yet, query background for any sniffed streams on the tab, and also include a fallback `"Sayfayı yt-dlp ile Tara"` action.

---

## 6. Zero-Friction Desktop Bridge (`http://127.0.0.1:45780` + WebSocket)

### 6.1 Why Local HTTP + WebSocket Replaces Windows NativeMessaging
| Aspect | NativeMessaging (Classic IDM) | Local HTTP + WS (`127.0.0.1:45780`) |
| :--- | :--- | :--- |
| Windows Registry keys (`HKCU\Software\...`) | Required per browser (Chrome, Edge, Brave, Opera, Firefox/Zen) | **None** |
| Hardcoded Extension IDs (`allowed_origins`) | Breaks on unpacked dev loads / dynamic IDs | **Works immediately** for unpacked, `about:debugging`, and signed `.xpi` |
| Process spawning | Launches new binary per host session | Single persistent VoltDM daemon / desktop app |
| Cross-browser support | Separate manifest formats for Gecko vs Chromium | **Identical JSON protocol** for Zen & Chromium |

### 6.2 Loopback Server Security, CORS & Private Network Access (PNA)
Because modern Chromium enforces **Private Network Access (PNA)** and browsers enforce **CORS** on requests from `moz-extension://` and `chrome-extension://` origins to `127.0.0.1`:

1. **Bind Address**: Bind **strictly** to `127.0.0.1` port `45780` (never `0.0.0.0`, preventing LAN exposure).
2. **Origin Allowlist Validation**:
   - On every incoming HTTP request and WebSocket upgrade, inspect `req.headers.origin`:
   - **Allow** only if `origin` is absent (non-browser / local curl / desktop app) OR matches:
     - `/^moz-extension:\/\/[a-z0-9-]+$/i` (Zen Browser / Firefox)
     - `/^chrome-extension:\/\/[a-p]{32}$/i` (Chrome / Brave / Opera)
     - `/^extension:\/\/[a-p]{32}$/i` (Edge)
     - `http://127.0.0.1:45780` or `http://localhost:45780` (VoltDM UI)
   - **Reject** any `http(s)://` public website origin with `403 Forbidden` (blocks malicious websites from triggering CSRF downloads on the user's PC).
3. **CORS & PNA Response Headers (Required on ALL responses + `OPTIONS` preflight)**:
   ```http
   Access-Control-Allow-Origin: <validated req.headers.origin>
   Vary: Origin
   Access-Control-Allow-Methods: GET, POST, PATCH, DELETE, OPTIONS
   Access-Control-Allow-Headers: Content-Type, X-VoltDM-Client, Access-Control-Request-Private-Network
   ```
   **Critical Chromium PNA Header:**
   ```js
   if (req.headers["access-control-request-private-network"] === "true") {
     res.setHeader("Access-Control-Allow-Private-Network", "true");
   }
   ```
   Respond to `OPTIONS` preflight with HTTP `204 No Content`.

### 6.3 Hybrid HTTP + WebSocket Protocol Specification
Because MV3 Service Workers / Event Pages suspend when idle, the bridge uses a **stateless-first HTTP design** paired with an **optional WebSocket** for real-time UI/badge updates:
- **HTTP (`http://127.0.0.1:45780`)** — primary transport for all extension actions (zero reconnect latency after Service Worker wake):
  - `GET /api/health` → `200 OK`
    ```json
    { "ok": true, "app": "VoltDM", "version": "1.0.0", "activeCount": 1, "ytDlpAvailable": true }
    ```
  - `POST /api/downloads` → queues an HTTP/HTTPS file download (from `downloads.onCreated` or context menu)
    ```json
    {
      "url": "https://cdn.example.com/archive.zip",
      "filename": "archive.zip",
      "referer": "https://example.com/downloads",
      "cookie": "session=abc123",
      "userAgent": "Mozilla/5.0 ...",
      "origin": "https://example.com",
      "mime": "application/zip",
      "fileSize": 52428800,
      "source": "browser-intercept"
    }
    ```
  - `POST /api/media/probe` → runs `yt-dlp --dump-single-json` or parses `.m3u8`/`.mpd` variants and returns clean UI quality options
    ```json
    {
      "url": "https://www.youtube.com/watch?v=...",
      "pageUrl": "https://www.youtube.com/watch?v=...",
      "cookie": "...",
      "referer": "https://www.youtube.com/",
      "userAgent": "..."
    }
    ```
    *Response:*
    ```json
    {
      "ok": true,
      "title": "Video Title",
      "duration": 612,
      "thumbnail": "https://...",
      "extractor": "youtube",
      "formats": [
        { "id": "2160p", "label": "4K (2160p)", "ext": "mp4", "height": 2160, "fps": 60, "estimatedSize": 845123000, "needsMux": true },
        { "id": "1080p", "label": "1080p60", "ext": "mp4", "height": 1080, "fps": 60, "estimatedSize": 215400000, "needsMux": true },
        { "id": "audio-mp3", "label": "Audio Only (MP3)", "ext": "mp3", "audioOnly": true, "estimatedSize": 9800000 }
      ]
    }
    ```
  - `POST /api/media/download` → starts video/audio/HLS/DASH download via `mediaEngine` (`yt-dlp` / `ffmpeg` / multi-segment downloader)
    ```json
    {
      "url": "https://www.youtube.com/watch?v=...",
      "pageUrl": "https://www.youtube.com/watch?v=...",
      "formatId": "1080p",
      "title": "Video Title",
      "cookie": "...",
      "referer": "...",
      "origin": "...",
      "userAgent": "..."
    }
    ```
- **WebSocket (`ws://127.0.0.1:45780/ws`)** — used by:
  1. The VoltDM Web/Desktop UI (`src/ui/`) for live per-segment progress bars, speed, ETA, and status transitions (`queued`, `downloading`, `muxing`, `completed`, `error`).
  2. The Extension Popup (`shared/popup.js`) while open, and optionally by the background script (with exponential backoff reconnect when active, never spinning tight loops) to receive `bridge:status` / `download:progress` / `download:completed` events.

---

## 7. Implementation Checklist for `@arch-lead`, `@api-server`, `@ext-browser`, and `@ext-overlay`

1. **`@api-server` (`src/server/index.js`)**:
   - Bind strictly to `127.0.0.1:45780`.
   - Implement Origin allowlist (`moz-extension://`, `chrome-extension://`, `extension://`, `127.0.0.1:45780`, `localhost:45780`), `OPTIONS` preflight, and `Access-Control-Allow-Private-Network: true`.
   - Expose `/api/health`, `/api/downloads`, `/api/media/probe`, `/api/media/download`, and `/ws`.
2. **`@ext-browser` (`extensions/firefox-zen/`, `extensions/chromium/`, `extensions/shared/`)**:
   - Separate `manifest.json` files (`scripts` + `browser_specific_settings.gecko` for Zen; `service_worker` for Chromium).
   - Synced `shared/` copy inside both extension directories (plus a script to keep them in sync) so both Zen `about:debugging` and Chrome `Load unpacked` work immediately with zero build tools required.
   - Feature-detect `extraHeaders` before passing it to `webRequest`.
   - Include `<all_urls>` runtime permission check + prompt button in `popup.html`/`popup.js` for Zen Browser.
   - Implement `downloads.onCreated` pause → `POST /api/downloads` → cancel+erase (on 200) / resume (on offline) flow.
   - Implement `cookies.getAll` with `storeId: tab.cookieStoreId` support for Zen Containers.
3. **`@ext-overlay` (`extensions/shared/content-overlay.js`)**:
   - Closed Shadow DOM (`all: initial`) with `MutationObserver` + `ResizeObserver` + capture-phase `play`/`playing` listeners.
   - Minimum video size filter (`>= 200x120`), fullscreen suppression, dismiss `×` button, and hover/quiet fade.
   - Route **all** `127.0.0.1:45780` calls through `api.runtime.sendMessage(...)` to avoid page CSP blocks.

---

## 8. Release Hardening: `X-VoltDM-Token` Security, `TR/EN` i18n & Draggable Per-Site Overlay

### 8.1 `X-VoltDM-Token` Auth & Origin Lock (`@api-server` + `@ext-browser`)
- **Problem**: Permitting `Access-Control-Allow-Origin: *` without a token allows arbitrary public websites (`https://evil.com`) to query `/api/downloads` or trigger downloads via CSRF on `127.0.0.1:45780`.
- **Origin Allowlist (`src/server/index.js`)**:
  - Reflect `Access-Control-Allow-Origin` **only** for `moz-extension://*`, `chrome-extension://*`, `extension://*`, and `http://127.0.0.1:45780` / `http://localhost:45780`. Reject untrusted HTTP(S) `Origin` headers with `403 Forbidden`.
  - Add `X-VoltDM-Token` to `Access-Control-Allow-Headers`.
- **Zero-Friction Token Handshake**:
  - `store.js` persists a random 48-hex-char `apiToken` in settings.
  - `GET /api/health` remains public (non-sensitive status + `language` + `autoCapture`).
  - `GET /api/auth/token` returns `{ ok: true, token }` **only** to trusted loopback/extension origins (blocked for any external `http(s)://` `Origin` and `Sec-Fetch-Site: cross-site`).
  - All mutating/data routes (`/api/downloads*`, `/api/probe`, `/api/media/*`, `/api/settings`, `/api/ext/sniffed`, `/api/ytdlp/*`) require `X-VoltDM-Token` (constant-time `crypto.timingSafeEqual`), and `/ws` accepts `?token=...` query param.
  - `background.js` auto-fetches `/api/auth/token`, caches it in memory/`storage.session`, attaches `X-VoltDM-Token` to every bridge request, and transparently refreshes once on `401`.

### 8.2 `TR / EN` i18n Synchronization (`@ext-browser` + `@ext-overlay`)
- `popup.html` includes a compact `TR | EN` language switcher in the header; `background.js` keeps `settingsCache.language` (`'tr' | 'en'`) synced with `GET /api/health` (`health.language`) and `POST /api/settings`.
- `content-overlay.js` reads `language` via `VOLTDM_GET_OVERLAY_PREFS` / `VOLTDM_STATUS` so `"VoltDM ile İndir"` / `"Download with VoltDM"`, dropdown headers, and toasts render in the active language.

### 8.3 Draggable, Per-Site Positioned & Site-Excludable Video Overlay (`@ext-overlay` + `@ext-browser`)
- **Drag Handle + Threshold**: Dragging `.vdm-pill` (`> 5px` pointer delta using `setPointerCapture`) repositions the widget within the `<video>` bounding box, snapping softly within `12px` of video edges.
- **Per-Site Position Persistence**: Save normalized video-relative coordinates `{ rx, ry }` keyed by `location.hostname` in `api.storage.local` (`VOLTDM_SAVE_SITE_POSITION`) so YouTube Theater/Default resizing and cross-session reloads preserve the user's preferred corner.
- **Per-Site Exclusion**: Dropdown footer includes `"Bu sitede gizle"` / `"Hide on this site"` (`VOLTDM_EXCLUDE_SITE`), persisted in `excludedOverlayHosts` (`api.storage.local`), with a 1-click re-enable button in `popup.js` whenever the active tab's host is excluded.

