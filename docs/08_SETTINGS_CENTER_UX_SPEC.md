# VoltDM — 5-Tab Settings Center & Privacy/Path Scrub UX Specification

> **Document Owner:** `res-ux`
> **Implementers:** `@ui-app`, `@api-server`, `@engine-category`, `@qa-verifier`
> **Directive Reference:** Swarm Board `#114`

---

## 1. Root Cause Fix for Extension Tab Clipping & Personal Path Scrub

### 1.1 Why the `Chrome / Edge / Brave` Card Clipped on the Right
In `src/ui/styles.css:1754`:
- `.ext-guide-grid` uses `grid-template-columns: 1fr 1fr;` (`minmax(auto, 1fr)`), and `.guide-card` / `.copy-path-box` lack `min-width: 0;`. Long filesystem paths inside `<code>` force the left track wider than 50%, pushing the second column outside `.modal-body`.
- **Exact CSS Fix:**
  ```css
  .modal-xl { max-width: 900px; }
  .ext-guide-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 12px;
  }
  .guide-card {
    min-width: 0;
    overflow: hidden;
  }
  .copy-path-box {
    min-width: 0;
    width: 100%;
  }
  .copy-path-box code {
    min-width: 0;
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  ```

### 1.2 Personal Path Scrub (Zero Hardcoded Usernames Anywhere in `src/ui/`)
Remove all 8 hardcoded `harun` / `C:\Users\harun\...` literals from `src/ui/`:
- `src/ui/index.html`:
  - `#drawer-path`: initial placeholder text `Downloads\Compressed\dosya.zip`
  - `#add-path-preview`: initial text `Downloads\Other\`
  - `#set-base-dir`: `placeholder="Downloads"` (runtime value populated from `state.settings.baseDownloadDir`)
  - `#path-zen-ext`, `#path-zen-xpi`, `#path-chrome-ext`, `#path-chrome-zip`: initial neutral placeholders (`extensions\dist\voltdm-firefox-zen.xpi`, `extensions\chromium`) populated dynamically from `health.paths` (`GET /api/health`)!
- `src/ui/app.js`:
  - Replace fallback `'C:\\Users\\harun\\Downloads'` in `state.settings.baseDownloadDir`, `updateAddPathPreview()`, and `openSettingsModal()` with `''` / `'Downloads'` (relying on live `/api/health` + `/api/settings` which compute `os.homedir()` dynamically).

---

## 2. Dynamic Extension Paths & Official Signed `.xpi` Drag-and-Drop UX

### 2.1 Backend Contract (`@api-server`)
- `GET /api/health` includes:
  ```json
  "paths": {
    "projectRoot": "...",
    "extensionsDir": "...",
    "distDir": "...",
    "signedXpiPath": "...",
    "firefoxZenDir": "...",
    "chromiumDir": "...",
    "chromiumZipPath": "..."
  }
  ```
- `POST /api/system/open-path` (`X-VoltDM-Token` protected) accepts `{ target: "extensions" | "dist" | "chromium" | "downloads" }` (allowlist-only, zero arbitrary path traversal) and opens it in Windows Explorer (`explorer.exe`).

### 2.2 Zen Browser / Firefox Card UX (Primary Method = Official Signed `.xpi`)
- **Badge:** `Zen Browser / Firefox` + `İmzalı .XPI` / `Signed .XPI` (emerald `#10B981` subtle badge).
- **Primary Steps (Zero `about:debugging` temporary warning):**
  1. `extensions\dist` klasörünü açın (aşağıdaki **Klasörü Aç** butonuyla) veya `.xpi` yolunu kopyalayın.
  2. `voltdm-firefox-zen.xpi` dosyasını açık Zen Browser / Firefox penceresinin üzerine **sürükleyip bırakın** (veya `about:addons` → dişli simgesi → *Dosyadan Eklenti Yükle*).
  3. Açılan pencerede **Ekle (Add)** butonuna tıklayın — eklenti kalıcı olarak kurulur.
- **Buttons:**
  - `#btn-open-dist-folder` (`folderOpen` 13px SVG + `Klasörü Aç` / `Open Folder`, calls `POST /api/system/open-path` `{ target: 'dist' }`)
  - `.copy-btn[data-copy-target="path-zen-xpi"]` (`copy` 13px SVG + `Kopyala` / `Copy`)
  - Compact `<details>` fallback note for developer `about:debugging` unpacked folder (`#path-zen-ext`) if testing local edits.

### 2.3 Chrome / Edge / Brave Card UX (MV3)
- **Steps:**
  1. `chrome://extensions` (veya `edge://extensions`) adresini açıp sağ üstten **Geliştirici Modu**'nu açın.
  2. **Paketlenmemiş öğe yükle (Load unpacked)** ile `#path-chrome-ext` klasörünü seçin (veya **Klasörü Aç** ile doğrudan açın).
- **Buttons:** `#btn-open-chromium-folder` (`target: 'chromium'`) + `.copy-btn[data-copy-target="path-chrome-ext"]`.

### 2.4 Extension Security & Capture Controls (Below the 2 Cards)
- `autoCapture` toggle (`#set-ext-auto-capture` synced with `#set-auto-capture` or unified in this tab per `#114`!).
- **API Token Strip (`X-VoltDM-Token`):** Masked token readout (`#ext-api-token-preview`, toggle show/hide + copy button + `#btn-rotate-token` `"Token Yenile"` / `"Rotate Token"`).
- **Bridge Test Bar:** `#btn-test-bridge` (`Bağlantıyı Test Et` / `Test Connection`) + live `#ext-bridge-test-result`.

---

## 3. Comprehensive 5-Tab Settings Center (`#modal-settings`)

Top tab strip (`data-settings-tab`):
1. `general` — **Genel & Motor** / **General & Engine**
2. `network` — **Ağ & Proxy** / **Network & Proxy**
3. `categories` — **Kategoriler & Uzantılar** / **Categories & File Types**
4. `extensions` — **Tarayıcı Eklentisi** / **Browser Extension**
5. `media` — **Medya & yt-dlp** / **Media & yt-dlp**

*(Keep a single persistent footer or per-modal Save button `#btn-save-settings` visible across all Save-applicable tabs—General, Network, Categories, Media—so the user never wonders whether changes in Tab 2/3/5 were saved! Placing a sticky modal footer at the bottom of `#modal-settings` with `Kapat` / `Close` and `Ayarları Kaydet` / `Save Settings` is cleaner and more native than hiding Save inside Tab 1 only.)*

### Tab 1: Genel & Motor (`#settings-pane-general`)
- `#set-language` (`tr` | `en`)
- `#set-base-dir` (Ana İndirme Klasörü + `#btn-open-base-dir` `Klasörü Aç` via `target: 'downloads'`)
- `#set-collision` (`rename` | `overwrite`)
- `#set-default-conn` (`1..16`), `#set-max-concurrent` (`1..10`), `#set-speed-limit` (`KB/s`, synced with `globalSpeedLimitKbps` / `speedLimitBps`)
- 4 compact toggle cards (2×2 grid):
  - `#set-clipboard-monitor` (`Pano İzleme` / `Clipboard Monitor`)
  - `#set-auto-extract` (`ZIP Otomatik Çıkar` / `Auto-Extract ZIP`)
  - `#set-sound-notify` (`Sesli Uyarı` / `Completion Sound`)
  - `#set-desktop-notify` (`Masaüstü Bildirimi` / `Desktop Notification`)

### Tab 2: Ağ & Proxy (`#settings-pane-network`)
- `#set-proxy-url` (`HTTP / HTTPS / SOCKS5 Proxy`, placeholder `http://127.0.0.1:8080 | socks5://127.0.0.1:1080`)
- 2-column numeric row:
  - `#set-connect-timeout` (`Bağlantı Zaman Aşımı (sn)` / `Connect Timeout (s)`, `5..120`, default `15`)
  - `#set-max-retries` (`Maks. Yeniden Deneme` / `Max Retries`, `0..10`, default `4`)
- `#set-user-agent` (`Özel User-Agent` / `Custom User-Agent`, placeholder `Varsayılan tarayıcı / Default`)

### Tab 3: Kategoriler & Uzantılar (`#settings-pane-categories`)
- Renders all 7 categories (`Video`, `Compressed`, `Programs`, `Documents`, `Music`, `Images`, `Other`) in a clean, compact table/list (`#settings-categories-list`), each row having:
  1. **Color dot + Category Label** (`Video`, `Sıkıştırılmış`, etc.)
  2. **Enabled Toggle** (`<input type="checkbox" class="cat-enabled-input" data-cat-id="...">`)
  3. **Target Subfolder Input** (`<input type="text" class="cat-folder-input" value="Video">` — disabled/readonly hint or editable folder name inside `Downloads`)
  4. **Comma-Separated Extensions Input** (`<input type="text" class="cat-exts-input mono-small" value="mp4, mkv, webm, ...">` — disabled/wildcard note for `Other` catch-all)
- Plus a `"Varsayılanlara Sıfırla"` (`Reset Defaults`) subtle ghost button.

### Tab 4: Tarayıcı Eklentisi (`#settings-pane-extensions`)
- Fixed 2-column `.ext-guide-grid` (`minmax(0, 1fr)`), dynamic paths from `/api/health`, primary signed `.xpi` drag-and-drop instructions for Zen Browser/Firefox, Chromium Load Unpacked instructions, `#set-auto-capture` toggle, masked `X-VoltDM-Token` viewer/copy/rotate, and `#btn-test-bridge`.

### Tab 5: Medya & `yt-dlp` (`#settings-pane-media`)
- Top 2-column preferences card:
  - `#set-default-media-quality` (`best`, `2160p`, `1440p`, `1080p`, `720p`, `480p`, `audio-mp3`)
  - `#set-default-sponsorblock` toggle (`Varsayılan SponsorBlock` / `Default SponsorBlock Auto-Cut`)
- Middle 2-column binary status cards:
  - `yt-dlp` status + `#btn-update-ytdlp`
  - `FFmpeg` status + description
- Bottom compact About strip (`#about-voltdm-strip`):
  - `VoltDM v1.0.0` · `MIT License` · `Node.js + WebView2 + yt-dlp + FFmpeg` (zero emojis).
