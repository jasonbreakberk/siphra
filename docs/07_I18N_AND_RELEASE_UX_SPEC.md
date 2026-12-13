# VoltDM — TR/EN i18n & Release Features UX Specification

> **Document Owner:** `res-ux`
> **Implementers:** `@ui-app`, `@ext-browser`, `@api-server`
> **Design Gate:** Strictly adheres to `docs/05_COMMERCIAL_UI_DESIGN_SYSTEM.md` (Zero emojis, 1.5px stroke SVGs, Obsidian/Zinc `#09090B`/`#141417` tokens, `tabular-nums`).

---

## 1. Full Bilingual Architecture (`TR` / `EN`)

### 1.1 Storage, Sync & Instant Boot
- **Setting key:** `settings.language` (`'tr'` | `'en'`, default `'tr'`).
- **Zero-flash persistence:** Mirror in `localStorage.getItem('voltdm_lang')` so `init()` applies the saved language immediately on `DOMContentLoaded` before `/api/settings` resolves, then reconciles with `state.settings.language`.
- **Two-way sync:** Switching language via topbar `#btn-lang-toggle` OR Settings `#set-language` immediately calls `applyLanguage(lang)` AND persists via `POST /api/settings` (`{ language: lang }`).

### 1.2 UI Controls
1. **Topbar Quick Switcher (`#btn-lang-toggle`):**
   - Placed in `.topbar-right` immediately left of `#btn-settings`.
   - Compact `28px` height segmented/pill button (`TR | EN` with active segment highlighted in `var(--bg-active)` and `#F4F4F5` text, inactive in `var(--text-muted)`), zero emojis.
2. **Settings Tab 1 (`#set-language`):**
   - `<select id="set-language">` with `<option value="tr">Türkçe (TR)</option>` and `<option value="en">English (EN)</option>`.

### 1.3 Translation Engine Pattern (`src/ui/app.js`)
- Define `const I18N = { tr: { ... }, en: { ... } };`.
- Helper `t(key, vars = {})`:
  - Looks up `I18N[state.lang]?.[key] ?? I18N.tr[key] ?? key`.
  - Replaces `{varName}` tokens cleanly.
- `applyLanguage(lang)`:
  - Sets `state.lang = lang === 'en' ? 'en' : 'tr'`, `document.documentElement.lang = state.lang`, `localStorage.setItem('voltdm_lang', state.lang)`.
  - Updates all `[data-i18n]` (`textContent`), `[data-i18n-placeholder]` (`placeholder`), `[data-i18n-title]` (`title`), and updates `#btn-lang-toggle` / `#set-language`.
  - Calls `renderAll()` so dynamic status pills, category labels, drawer labels, empty states, and tooltips re-render in the active language immediately.

### 1.4 Canonical `TR / EN` Key Dictionary

| Key | `tr` | `en` |
| :--- | :--- | :--- |
| `status.online` | `Bağlı` | `Connected` |
| `status.connecting` | `Bağlanıyor` | `Connecting` |
| `status.offline` | `Çevrimdışı` | `Offline` |
| `nav.newDownload` | `Yeni İndirme` | `New Download` |
| `nav.batch` | `Toplu` | `Batch` |
| `nav.resumeAll` | `Tümünü Başlat` | `Resume All` |
| `nav.pauseAll` | `Tümünü Duraklat` | `Pause All` |
| `nav.clear` | `Temizle` | `Clear` |
| `nav.searchPlaceholder` | `Ara...` | `Search...` |
| `nav.settings` | `Ayarlar` | `Settings` |
| `sidebar.status` | `DURUM` | `STATUS` |
| `sidebar.all` | `Tüm İndirmeler` | `All Downloads` |
| `sidebar.active` | `Aktif` | `Active` |
| `sidebar.paused` | `Duraklatıldı` | `Paused` |
| `sidebar.completed` | `Tamamlananlar` | `Completed` |
| `sidebar.failed` | `Hatalı / İptal` | `Failed / Canceled` |
| `sidebar.folders` | `KLASÖRLER` | `FOLDERS` |
| `sidebar.browser` | `TARAYICI` | `BROWSER` |
| `sidebar.sniffed` | `Yakalanan Medyalar` | `Captured Media` |
| `sidebar.netSpeed` | `AĞ HIZI` | `NETWORK` |
| `sidebar.connections` | `{count} Bağlantı` | `{count} Conn.` |
| `sidebar.limit` | `Limit` | `Limit` |
| `sidebar.unlimited` | `Limitsiz` | `Unlimited` |
| `cat.Video` | `Video` | `Video` |
| `cat.Compressed` | `Sıkıştırılmış` | `Compressed` |
| `cat.Programs` | `Programlar` | `Programs` |
| `cat.Documents` | `Belgeler` | `Documents` |
| `cat.Music` | `Müzik` | `Music` |
| `cat.Images` | `Görseller` | `Images` |
| `cat.Other` | `Diğer` | `Other` |
| `table.name` | `Dosya Adı` | `File Name` |
| `table.size` | `Boyut` | `Size` |
| `table.progress` | `Durum & İlerleme` | `Status & Progress` |
| `table.speed` | `Hız` | `Speed` |
| `table.eta` | `Kalan Süre` | `ETA` |
| `table.category` | `Kategori` | `Category` |
| `table.actions` | `İşlemler` | `Actions` |
| `table.unknownSize` | `Bilinmiyor` | `Unknown` |
| `table.itemsCount` | `{count} öğe` | `{count} items` |
| `state.downloading` | `İndiriliyor` | `Downloading` |
| `state.probing` | `Analiz` | `Probing` |
| `state.muxing` | `FFmpeg` | `Muxing` |
| `state.verifying` | `Doğrulama` | `Verifying` |
| `state.paused` | `Duraklatıldı` | `Paused` |
| `state.queued` | `Sırada` | `Queued` |
| `state.completed` | `Tamamlandı` | `Completed` |
| `state.failed` | `Hata` | `Failed` |
| `state.canceled` | `İptal` | `Canceled` |
| `state.expired_url` | `URL Süresi Doldu` | `URL Expired` |
| `act.pause` | `Duraklat` | `Pause` |
| `act.resume` | `Devam Et` | `Resume` |
| `act.retry` | `Yeniden Dene` | `Retry` |
| `act.openFile` | `Dosyayı Aç` | `Open File` |
| `act.openFolder` | `Klasörde Göster` | `Show in Folder` |
| `act.extract` | `Klasöre Çıkar` | `Extract Here` |
| `act.refreshUrl` | `URL Yenile` | `Refresh URL` |
| `act.copyUrl` | `Bağlantıyı Kopyala` | `Copy Link` |
| `act.details` | `Parça Detayları` | `Segment Details` |
| `act.remove` | `Listeden Kaldır` | `Remove from List` |
| `act.deleteFile` | `Diskten Sil` | `Delete from Disk` |
| `clip.detected` | `Panoda bağlantı algılandı:` | `Clipboard link detected:` |
| `clip.probe` | `Analiz Et` | `Probe` |
| `clip.download` | `İndir` | `Download` |
| `settings.language` | `Arayüz Dili` | `Interface Language` |
| `settings.proxy` | `Proxy Adresi (HTTP / SOCKS5)` | `Proxy URL (HTTP / SOCKS5)` |
| `settings.clipboard` | `Pano İzleme (Clipboard Monitor)` | `Clipboard Monitor` |
| `settings.autoExtract` | `ZIP Arşivlerini Otomatik Çıkar` | `Auto-Extract ZIP Archives` |
| `settings.soundNotify` | `İndirme Bitince Ses Çal` | `Play Sound on Completion` |
| `settings.desktopNotify` | `Masaüstü Bildirimi Göster` | `Show Desktop Notification` |

*(Plus matching keys for Add Modal, Batch Modal, Drawer telemetry/legend/stages, Settings Tabs 2 & 3, and all Toast/Confirm messages.)*

---

## 2. New Release Features UX Spec

### 2.1 Clipboard Monitor Banner (`#clipboard-banner`)
- **Placement:** Directly below `.content-header` inside `.main-panel`, hidden by default (`.hidden`).
- **Styling:** `height: 36px`, `padding: 0 16px`, `background: rgba(59, 130, 246, 0.08)`, `border-bottom: 1px solid rgba(59, 130, 246, 0.22)`, `display: flex; align-items: center; justify-content: space-between; gap: 12px`. Zero emojis — uses 14px `link` SVG (`#60A5FA`).
- **Behavior:**
  - Enabled when `state.settings.clipboardMonitor !== false`.
  - Triggered on `window` `focus` event (debounced `400ms`), calling `navigator.clipboard.readText()` safely inside `try/catch`.
  - Matches `^https?:\/\/[^\s]+$` and ignores URLs already matching `lastPromptedClipboardUrl` or active download URLs.
  - Buttons: `#btn-clip-probe` (opens `#modal-add` prefilled & probes), `#btn-clip-download` (starts download immediately via `POST /api/downloads`), `#btn-clip-dismiss` (`x` SVG, saves URL to `lastPromptedClipboardUrl` so it never re-appears for the same copied link).

### 2.2 Proxy URL Configuration (`#set-proxy-url`)
- **Placement:** Settings Tab 1 (`Motor & Klasör` / `Engine & Folders`), full-width input below the 3-column engine settings row.
- **Control:** `<input id="set-proxy-url" type="text" placeholder="http://127.0.0.1:8080 | socks5://127.0.0.1:1080" />`.
- **Validation:** Empty string clears proxy. Non-empty value must match `/^(https?|socks5h?):\/\/.+$/i`; invalid format shows error toast instead of saving.

### 2.3 Auto-Extract Archives & `"Klasöre Çıkar"` (`Extract to Folder`)
- **Setting (`#set-auto-extract`):** Toggle card in Settings Tab 1 (`autoExtractArchives: boolean`, default `false`).
- **Manual Extract Button (`data-act="extract"`, `data-ctx="extract"`, `#btn-drawer-extract`):**
  - Visible/enabled ONLY when `task.status === 'completed'` and `['zip'].includes(ext)` (or archive formats supported by `extractArchiveSafe`).
  - Uses crisp 13px `archive` / `folderOpen` SVG icon — **no emojis**.
  - Clicking calls `POST /api/downloads/${id}/extract` and displays toast `t('toast.extracted', { path })`.

### 2.4 Completion Sound & Desktop Notifications
- **Settings (`#set-sound-notify`, `#set-desktop-notify`):** Toggle controls in Settings Tab 1 (`soundOnComplete: true`, `desktopNotify: true` defaults).
- **Zero-Asset Web Audio Chime (`playCompletionChime()`):**
  - Uses browser `AudioContext` / `webkitAudioContext` to synthesize a subtle commercial desktop chime (two soft sine tones: `587.33 Hz` D5 for 90ms → `880 Hz` A5 for 160ms, peak gain `0.05` with exponential fade-out). Requires zero external audio files and works offline in WebView2.
- **Desktop Notification:**
  - Fires on `download:completed` event when `state.settings.desktopNotify !== false` and `'Notification' in window`. If `Notification.permission === 'default'` when user enables the toggle in Settings, calls `Notification.requestPermission()`.

### 2.5 Security Token (`X-VoltDM-Token`) Compliance
- All `apiFetch()` calls in `src/ui/app.js` attach `X-VoltDM-Token` header automatically (read from server-injected `<meta name="voltdm-token">` or bootstrap `GET /api/auth/session` / `GET /api/health` contract defined by `@api-server`), and `connectLiveStream()` passes `?token=...` on WebSocket/EventSource if required by `@api-server`.

---

## 3. UI/UX & i18n Spec for Approved Unique Features (`#102`)

### 3.1 Precision Video Clipper + SponsorBlock Auto-Cut (`#add-clip-section`)
- **Placement:** Inside `#modal-add` directly below `#add-quality-section`, toggled visible ONLY when `isMedia` is true (`$('#add-clip-section').classList.toggle('hidden', !isMedia)`).
- **Layout:** Clean `--bg-input` container (`padding: 10px 12px`, `border: 1px solid var(--border-hairline)`, `border-radius: var(--radius-md)`):
  - **Row 1 (Time Range):**
    - `#add-clip-start` (`type="text"`, `class="tabular"`, `placeholder="00:00"`, `maxlength="8"`) — Label: `Başlangıç` / `Start`
    - `#add-clip-end` (`type="text"`, `class="tabular"`, `placeholder="Bitiş / End"`, `maxlength="8"`) — Label: `Bitiş` / `End`
    - Validation: Empty allowed (full video). Accepts `SS`, `MM:SS`, or `HH:MM:SS` (`/^(?:(\d{1,2}):)?([0-5]?\d):([0-5]?\d)$|^\d+$/`). Also verify `end > start` when both are provided.
  - **Row 2 (SponsorBlock):**
    - Checkbox `#add-sponsorblock` (`Sponsorları Otomatik Kes (SponsorBlock)` / `Auto-cut sponsors (SponsorBlock)`).
    - Inline badge `#add-sponsor-badge` (`hidden` unless `res.sponsorSegments?.length > 0`): displays `{count} sponsor bölümü` / `{count} sponsor segments` in subtle amber/violet tint (`var(--status-steal-soft)`).
- **i18n Keys:**
  - `clip.sectionTitle`: `Kesit İndirme & SponsorBlock` / `Clip Range & SponsorBlock`
  - `clip.start`: `Başlangıç (Örn: 01:15)` / `Start (e.g. 01:15)`
  - `clip.end`: `Bitiş (Örn: 02:30)` / `End (e.g. 02:30)`
  - `clip.sponsorBlock`: `Sponsor bölümlerini otomatik kes (SponsorBlock)` / `Auto-remove sponsor segments (SponsorBlock)`
  - `clip.sponsorsDetected`: `{count} sponsor bölümü tespit edildi` / `{count} sponsor segment(s) detected`
  - `clip.invalidRange`: `Bitiş zamanı başlangıçtan büyük olmalıdır` / `End time must be greater than start time`

### 3.2 Instant Wi-Fi Phone Transfer via Local QR Code (`#modal-share`)
- **Triggers (Zero-Emoji 1.5px Stroke `qrCode` SVG):**
  - Inspector Drawer button `#btn-drawer-share` (enabled only when `task.status === 'completed'`).
  - Context menu item `[data-ctx="share"]` (disabled when `task.status !== 'completed'`).
  - Optional `qrCode` SVG (`<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3z"/><path d="M17 17h4v4h-4z"/><path d="M14 20h3"/>`).
- **Share Modal (`#modal-share`, `modal-sm`):**
  - **QR Canvas Frame (`#share-qr-wrap`):** **CRITICAL SCANNABILITY RULE** — Smartphone cameras require high-contrast dark modules on a **pure `#FFFFFF` background with a `12px–16px` quiet zone** (`background: #FFFFFF; padding: 14px; border-radius: 8px; width: 220px; height: 220px; margin: 0 auto;`). Render `#09090B` `<rect>` SVG modules on `#FFFFFF` so iOS Camera & Android Lens scan reliably in <0.5s!
  - **Pure-JS QR Encoder (`encodeQrSvg(text)`):** Implement ISO/IEC 18004 Byte-mode QR Code v1–v6 (Error Correction Level M or L, supporting up to ~106–154 ASCII URL bytes cleanly — e.g. `http://192.168.1.42:54321/share/a1b2c3d4.../file.mp4` is ~65–95 bytes, fitting easily in Version 4–5!). Include GF(256) Reed-Solomon parity, finder/alignment/timing patterns, and 8-mask penalty selection so every generated QR is 100% standard-compliant with zero external libraries.
  - **Controls inside `#modal-share`:**
    - `#share-filename` (`13px` semibold) + `#share-filesize` (`tabular-nums` muted)
    - `#share-url-code` + `#btn-copy-share-url` (`copy` SVG)
    - Live countdown `#share-countdown` (`09:58`, ticking every `1s`, auto-closing/updating to `"Süresi Doldu"` at `00:00`)
    - `#btn-stop-share` (`Paylaşımı Durdur` / `Stop Sharing`, calls `DELETE /api/downloads/${id}/share` and closes modal).
- **i18n Keys:**
  - `act.sharePhone`: `Telefona Gönder (QR)` / `Send to Phone (QR)`
  - `share.title`: `Wi-Fi ile Telefona Gönder` / `Send to Phone over Wi-Fi`
  - `share.hint`: `Telefonunuz aynı Wi-Fi ağındayken kamerayla okutun. Bağlantı yalnızca bu dosya için geçerlidir.` / `Scan with your phone camera on the same Wi-Fi network. Link is scoped to this file only.`
  - `share.expiresIn`: `Kalan süre:` / `Expires in:`
  - `share.stop`: `Paylaşımı Durdur` / `Stop Sharing`
  - `share.stopped`: `Yerel paylaşım durduruldu` / `Local share stopped`
  - `share.expired`: `Paylaşım süresi doldu` / `Share link expired`

