# VoltDM — IDM Categories, Smart File Routing & Modern UI/UX Specification

> **Document Owner:** `res-ux`
> **Project:** VoltDM (`c:\Users\harun\Documents\SecondBrain\projects\siphra`)
> **Target Audience:** `@arch-lead`, `@engine-category`, `@api-server`, `@ui-app`
> **Status:** Complete Research & Engineering Specification

---

## 1. Local Environment Audit: `C:\Users\harun\Downloads`

A read-only inspection of the user's Windows downloads directory (`C:\Users\harun\Downloads`, localized in Windows Explorer as **İndirilenler**) was conducted to ensure VoltDM integrates seamlessly with the existing IDM folder layout without creating duplicate or conflicting folders.

### 1.1 Observed Folder Structure on Disk

Inside `C:\Users\harun\Downloads`, IDM currently maintains the following **5 standard English category subdirectories** alongside non-IDM browser downloads and custom user folders:

| Subdirectory Path | Origin | Observed Extensions / Contents on Disk |
| :--- | :--- | :--- |
| `C:\Users\harun\Downloads\Video` | **IDM Category** | `.mp4` (53), `.mov` (1), `.m3u8` (1), `.gif` (1), `.mp3` (1) |
| `C:\Users\harun\Downloads\Compressed` | **IDM Category** | `.zip` (2), `.rar` (1), plus extracted archive contents (`.dll`, `.exe`) |
| `C:\Users\harun\Downloads\Programs` | **IDM Category** | `.exe` (23), `.msi` (1), `.winmd` (1) |
| `C:\Users\harun\Downloads\Documents` | **IDM Category** | `.pdf` (4) |
| `C:\Users\harun\Downloads\Music` | **IDM Category** | `.mp3` (13) |
| `C:\Users\harun\Downloads\` (root) | Browser / Manual | `.jpg`, `.jpeg`, `.png`, `.gif`, `.pdf`, `.msi`, `.appinstaller`, custom project/game folders (`AnkerGames`, `Telegram Desktop`, etc.) |

### 1.2 Observed Real-World Filename & Collision Patterns

Inspection of actual files in the user's IDM subfolders revealed critical edge cases VoltDM must handle cleanly:
1. **Turkish & Extended Unicode Filenames:** Files frequently contain Turkish diacritics (`İ`, `ı`, `Ş`, `ş`, `Ğ`, `ğ`, `Ü`, `ü`, `Ö`, `ö`, `Ç`, `ç`), mathematical Unicode symbols (`𝚕𝚎𝚝 𝚒𝚝 𝚑𝚊𝚙𝚙𝚎𝚗 ... .mp3`), hashtags (`#SıfırBir`), and emojis (`🐈_⬛.jpg`). UTF-8 preservation end-to-end is mandatory.
2. **Social Media / Video Stream Titles:** Files captured from X/Twitter, TikTok, and YouTube often arrive as `Anasayfa - X.mp4`, `videoplayback.mp4`, or long title strings containing special characters (`?`, `:`, `/`, `|`) that require Windows-safe sanitization.
3. **Browser-Leftover Root Files:** Images (`.jpg`, `.png`, `.gif`) and occasional `.pdf`/`.msi` files downloaded directly by the browser ended up cluttering the `Downloads` root instead of being categorized. Adding an optional/configurable `Images` category (and `Other` catch-all) solves this cleanly while keeping the 5 core IDM folders exact.
4. **Collision Suffixes:** Both IDM's classic `_2` / `_3` (e.g., `Anasayfa - X_2.mp4`, `Anasayfa - X_3.mp4`) and standard Windows/browser `(1)` / `(2)` (e.g., `TYT KİMYA PROGRAMI (1).png`) exist on disk.

### 1.3 Root Directory Resolution Strategy

VoltDM must resolve the base downloads path dynamically on startup and store it in configuration so it works both on this PC (`C:\Users\harun\Downloads`) and any Windows machine:
1. Check user-configured `baseDownloadDir` in `data/settings.json`.
2. If unset, query Windows Shell User Folder registry (`HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders` key `{374DE290-123F-4565-9164-39C4925E467B}`) to support relocated Windows Downloads folders.
3. Fallback to `path.join(os.homedir(), 'Downloads')` (resolves to `C:\Users\harun\Downloads`).
4. **Folder Naming Rule:** Use the exact existing IDM folder names (`Video`, `Compressed`, `Programs`, `Documents`, `Music`)—never localized folder names like `Videolar` or `Belgeler`—so existing and new downloads stay unified in the same folders.

---

## 2. Automatic Category Rules & Smart File Routing

Every download entering VoltDM—whether HTTP/HTTPS direct file, browser-intercepted download, or `yt-dlp`/`ffmpeg` media capture—passes through the **Categorizer & File Router** (`src/engine/categorizer.js`) before writing to disk.

### 2.1 Default Category-to-Extension Mapping Table

Extensions are normalized to **lowercase without a leading dot** before matching. Compound extensions (e.g., `.tar.gz`, `.tar.bz2`, `.tar.xz`, `.tar.zst`) are checked first before single extensions.

| Category ID | Target Folder (Relative to `Downloads`) | Color Token (UI) | Exact Extension List |
| :--- | :--- | :--- | :--- |
| `video` | `Video` | `#8B5CF6` (Violet) | `mp4`, `mkv`, `webm`, `avi`, `mov`, `flv`, `wmv`, `m4v`, `ts`, `mpg`, `mpeg`, `3gp`, `ogv`, `vob`, `m3u8`, `mpd` |
| `compressed` | `Compressed` | `#F59E0B` (Amber) | `zip`, `rar`, `7z`, `tar`, `gz`, `bz2`, `xz`, `iso`, `dmg`, `cab`, `tgz`, `tar.gz`, `tar.bz2`, `tar.xz`, `tar.zst`, `zst`, `wim` |
| `programs` | `Programs` | `#3B82F6` (Blue) | `exe`, `msi`, `msix`, `appx`, `bat`, `cmd`, `ps1`, `deb`, `rpm`, `apk`, `appinstaller`, `jar`, `vbs` |
| `documents` | `Documents` | `#10B981` (Emerald) | `pdf`, `doc`, `docx`, `xls`, `xlsx`, `ppt`, `pptx`, `txt`, `rtf`, `csv`, `epub`, `mobi`, `md`, `odt`, `ods`, `odp`, `json`, `xml`, `srt`, `vtt`, `ass` |
| `music` | `Music` | `#EC4899` (Pink) | `mp3`, `wav`, `flac`, `aac`, `ogg`, `m4a`, `wma`, `opus`, `alac`, `aiff`, `mid` |
| `images` *(Configurable, default ON)* | `Images` | `#06B6D4` (Cyan) | `jpg`, `jpeg`, `png`, `gif`, `webp`, `svg`, `bmp`, `ico`, `tiff`, `tif`, `avif`, `heic`, `psd` |
| `other` *(Configurable catch-all)* | `Other` *(or `Downloads` root if disabled)* | `#64748B` (Slate) | Any unrecognized or missing extension |

### 2.2 Special Smart Routing Rules

1. **Media Engine Audio-Only Override:** If a user chooses an **Audio Only (`MP3` / `M4A` / `OPUS`)** format from a YouTube/video page via `yt-dlp`, the output extension is `.mp3`/`.m4a`/`.opus`, which automatically routes to `Downloads\Music` (not `Video`).
2. **Stream Playlist Routing:** `.m3u8` / `.mpd` streams muxed via `ffmpeg` into `.mp4` or `.mkv` route to `Downloads\Video`.
3. **Subfolder Auto-Creation:** Before starting any download, ensure the resolved target category directory (`fs.mkdirSync(targetDir, { recursive: true })`) exists.
4. **Custom User Rules:** Users can add custom categories, edit extension lists, disable `Images` or `Other` subfolders (routing `Other` to root `Downloads` if disabled), or override the category per-download in the Add Download modal.
5. **Domain / URL Pattern Overrides (Optional Power Rule):** Allow matching rules like `site:github.com` + `.zip` -> `Programs` or custom folder, evaluated before extension defaults if configured.

---

## 3. Filename Resolution, Sanitization & Collision Pipeline

VoltDM resolves the final safe disk path using a deterministic **7-step pipeline** so downloads never fail on Windows paths, never overwrite existing files silently, and never write outside the destination directory.

### 3.1 Step-by-Step Resolution Order

```
[1. Explicit User Name] ──(if set)──▶ [5. MIME Ext Check] ──▶ [6. Sanitize] ──▶ [7. Deduplicate]
         │ (unset)
         ▼
[2. Content-Disposition] ──(if missing)──▶ [3. Media Title] ──(if missing)──▶ [4. URL Path Fallback]
```

#### Step 1: Explicit Override
If the user edited the filename in the Add Download dialog or API request (`options.filename`), use it directly as the candidate name (still passing through sanitization and collision checks).

#### Step 2: `Content-Disposition` Header Parsing (RFC 6266 & RFC 5987)
Parse the `Content-Disposition` response header in strict priority order:
1. **Extended parameter (`filename*`) — Highest Priority:**
   - Regex: `/filename\*\s*=\s*(?:([^']*)'[^']*'([^;\r\n]+))/i`
   - Example: `attachment; filename*=UTF-8''2026%20Ders%20Program%C4%B1.pdf`
   - Decode the value with `decodeURIComponent()` wrapped in `try/catch` (fallback to raw string if malformed `%` encoding).
2. **Standard parameter (`filename`) — Fallback:**
   - Quoted: `/filename\s*=\s*"([^"]+)"/i`
   - Unquoted: `/filename\s*=\s*([^;\r\n]+)/i`
   - Strip surrounding quotes and whitespace.
   - Handle RFC 2047 encoded words (`=?UTF-8?B?...?=` or `=?UTF-8?Q?...?=`) if encountered.
   - **Mojibake guard:** If a server sends raw UTF-8 bytes interpreted as Latin-1 in a quoted header, detect and re-decode `Buffer.from(str, 'latin1').toString('utf8')` when valid UTF-8 multi-byte sequences are present and replacement chars (`\uFFFD`) do not appear.
3. **Path Traversal Guard (Critical Security Check):**
   - Immediately normalize `\` to `/` and run `path.posix.basename(candidate)` so headers like `filename="../../Windows/System32/evil.exe"` strip down to `evil.exe`.

#### Step 3: Media Metadata Title (Video/Stream Captures)
When downloading via `yt-dlp` or from generic video URLs (e.g., YouTube's `videoplayback` endpoint that lacks a clean filename), use `<video_title>.<target_ext>` from `yt-dlp` JSON metadata.

#### Step 4: URL Path Fallback
If neither `Content-Disposition` nor media title provides a name:
1. Parse `new URL(finalUrl).pathname` (after following all HTTP `301/302/307/308` redirects!).
2. Extract the last non-empty path segment and safely `decodeURIComponent()` it.
3. If the pathname ends in `/` or yields a generic server script name without a real file extension (e.g., `download`, `get`, `stream`, `file.php`), synthesize a base name from hostname or timestamp (e.g., `download-20261115-172500`) and rely on Step 5 for the extension.

#### Step 5: MIME-Type Extension Inference (`Content-Type`)
Strip parameters from `Content-Type` (`contentType.split(';')[0].trim().toLowerCase()`).
- **When to infer:**
  - The candidate filename has **no extension** (`path.extname(name) === ''`), OR
  - The candidate filename ends in a dynamic server script extension (`.php`, `.asp`, `.aspx`, `.jsp`, `.cgi`, `.do`, `.ashx`) while `Content-Type` is a concrete file MIME (not `text/html`).
- **Ignore generic binary MIMEs** (`application/octet-stream`, `binary/octet-stream`) if the filename already has a valid extension; only append `.bin` if both filename and MIME yield no extension.
- **Core `MIME_TO_EXT` Map:**
  - Video: `video/mp4` → `mp4`, `video/x-matroska` → `mkv`, `video/webm` → `webm`, `video/quicktime` → `mov`, `video/x-msvideo` → `avi`, `video/x-flv` → `flv`, `video/mp2t` → `ts`, `application/vnd.apple.mpegurl` / `application/x-mpegurl` → `m3u8`, `application/dash+xml` → `mpd`
  - Compressed: `application/zip` / `application/x-zip-compressed` → `zip`, `application/vnd.rar` / `application/x-rar-compressed` → `rar`, `application/x-7z-compressed` → `7z`, `application/x-tar` → `tar`, `application/gzip` → `gz`, `application/x-bzip2` → `bz2`, `application/x-xz` → `xz`, `application/x-iso9660-image` → `iso`
  - Programs: `application/x-msdownload` / `application/vnd.microsoft.portable-executable` → `exe`, `application/x-msi` → `msi`, `application/vnd.android.package-archive` → `apk`, `application/x-debian-package` → `deb`, `application/x-rpm` → `rpm`
  - Documents: `application/pdf` → `pdf`, `application/msword` → `doc`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document` → `docx`, `application/vnd.ms-excel` → `xls`, `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` → `xlsx`, `application/vnd.ms-powerpoint` → `ppt`, `application/vnd.openxmlformats-officedocument.presentationml.presentation` → `pptx`, `text/plain` → `txt`, `text/csv` → `csv`, `application/epub+zip` → `epub`, `application/json` → `json`
  - Music: `audio/mpeg` → `mp3`, `audio/wav` / `audio/x-wav` → `wav`, `audio/flac` → `flac`, `audio/aac` → `aac`, `audio/ogg` → `ogg`, `audio/mp4` → `m4a`, `audio/opus` → `opus`, `audio/x-ms-wma` → `wma`
  - Images: `image/jpeg` → `jpg`, `image/png` → `png`, `image/gif` → `gif`, `image/webp` → `webp`, `image/svg+xml` → `svg`, `image/avif` → `avif`

#### Step 6: Windows Illegal Character Sanitization & Path Guards
Apply strict Windows NTFS filename safety rules:
1. Replace control characters (`[\x00-\x1f\x7f]`) and Windows illegal characters (`[<>:"/\\|?*]`) with `_` (or space/dash for `:` in titles like `Video: Part 1` → `Video - Part 1` for cleaner readability).
2. Collapse consecutive spaces (`\s+` → `' '`) and trim leading/trailing whitespace.
3. Strip trailing dots and spaces from the final filename (`name.replace(/[. ]+$/, '')`), because Windows NTFS silently drops them and breaks exact path lookups.
4. **Windows Reserved Device Names:** If the base name (without extension) matches `^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$` case-insensitively, prefix with `_` (e.g., `CON.txt` → `_CON.txt`).
5. **Empty Name Fallback:** If sanitization leaves an empty base name, fallback to `download_<timestamp>`.
6. **Windows `MAX_PATH` Safety Guard:** If `path.join(targetDir, filename).length > 240` (leaving headroom for `.part` / `.voltdm.json` sidecars under the 260-char Win32 limit), truncate the base name cleanly using `Array.from(baseName)` (code-point aware so emojis/surrogate pairs are never corrupted) while preserving the full extension.

#### Step 7: Collision Handling (`file (1).ext`)
Check **both**:
1. Disk existence: `fs.existsSync(candidatePath)` OR `fs.existsSync(candidatePath + '.part')` / `candidatePath + '.voltdm.json'`.
2. In-memory active/queued downloads in `store.js` (`reservedPaths` set) so two concurrent downloads with identical filenames never collide on the same target path.

**Deduplication Algorithm:**
- Preserve compound extensions (`.tar.gz`, `.tar.bz2`, `.tar.xz`, `.tar.zst`) as a single extension unit when splitting `stem` and `ext`.
- Configurable `collisionPolicy` in Settings:
  - `'rename'` *(Default)*: Append ` (1)`, ` (2)`, ` (3)` before extension (`file (1).ext`). Optionally support IDM-style `_2`, `_3` if toggled in Settings.
  - `'overwrite'`: Replace existing file when explicitly chosen by user in confirmation dialog.
  - `'skip'`: Do not start if file already exists on disk.

---

## 4. Modern UI/UX Specification for VoltDM

VoltDM's UI combines **IDM's beloved power-user ergonomics** (category tree, dense status table, live parallel segment visualization, batch grabber, instant folder/file launch) with a **modern, distraction-free dark desktop aesthetic** (inspired by Linear, Raycast, and Windows 11 Mica).

### 4.1 Visual Design System & Tokens

- **Theme:** Deep Slate Dark Mode (default) with subtle glass/surface layering and crisp `1px` borders.
- **Typography:** `'Inter', 'Segoe UI', system-ui, sans-serif` for UI; `'JetBrains Mono', 'Cascadia Code', monospace` with `font-variant-numeric: tabular-nums` for speeds, byte offsets, percentages, and ETAs (prevents jittery column shifting during rapid updates!).
- **Recommended CSS Tokens (`src/ui/styles.css`):**
  - `--bg-app`: `#0B0E14` (root canvas)
  - `--bg-sidebar`: `#10141D`
  - `--bg-surface`: `#151A25` (cards, table rows, modals)
  - `--bg-surface-hover`: `#1C2230`
  - `--bg-surface-active`: `#22293A`
  - `--border-subtle`: `rgba(255, 255, 255, 0.08)`
  - `--border-strong`: `rgba(255, 255, 255, 0.15)`
  - `--text-primary`: `#F1F5F9`
  - `--text-secondary`: `#94A3B8`
  - `--text-muted`: `#64748B`
  - `--accent-primary`: `#3B82F6` (Volt Electric Blue)
  - `--accent-bolt`: `#F59E0B` (Volt Amber for lightning/turbo accents)
  - `--status-downloading`: `#3B82F6`
  - `--status-completed`: `#10B981`
  - `--status-paused`: `#F59E0B`
  - `--status-error`: `#EF4444`
  - `--status-muxing`: `#8B5CF6`

### 4.2 Application Shell & Layout Wireframe

```
+-----------------------------------------------------------------------------------+
| [⚡ VoltDM]  [+ URL Ekle] [Toplu/Grabber] | [▶ Devam] [⏸ Duraklat] [🗑 Sil] | [🔍 Ara...] | ↓ 42.8 MB/s |
+--------------------+--------------------------------------------------------------+
| KATEGORİLER        | Dosya Adı              | Boyut   | Durum     | Hız      | ETA   | Kat. | İşlem |
| ▸ Tüm İndirmeler 98|--------------------------------------------------------------|
|   ● Aktif (2)      | [🎬] game_trailer.mp4 | 1.42 GB | ████░░ 64% | 24.5MB/s | 00:21 | Video| ⏸ 📁 |
|   ⏸ Duraklatıldı(1)| [📦] sdk_bundle.zip    | 480 MB  | ███░░░ 41% | 18.3MB/s | 00:15 | Comp.| ⏸ 📁 |
|   ✓ Tamamlandı(95) | [⚙] Setup-x64.exe      | 112 MB  | ✓ Tamam    | —        | —     | Prog.| ▶ 📁 |
|   ! Hatalı (0)     | [📄] Fizik_Notu.pdf    | 8.4 MB  | ✓ Tamam    | —        | —     | Docs | ▶ 📁 |
|                    +--------------------------------------------------------------+
| KLASÖRLER          | CANLI SEGMENT İZLEME — game_trailer.mp4 (16 Paralel Bağlantı) |
|  🎬 Video      (57)| [███▓░░|███▓░░|██████|███▓░░|██▓░░░|███▓░░|██████|██▓░░░]     |
|  📦 Compressed  (3)|  • Bağlantı #1: 0–88 MB (88/88 MB) ✓ Tamamlandı               |
|  ⚙  Programs   (25)|  • Bağlantı #2: 88–176 MB (54/88 MB) ↓ 3.2 MB/s               |
|  📄 Documents   (4)|  • Bağlantı #3: 176–220 MB (Work-Stolen ⚡ #1'den devralındı) |
|  🎵 Music      (13)|  Kayıt Yeri: C:\Users\harun\Downloads\Video\game_trailer.mp4   |
|  🖼 Images      (0)|  [📁 Klasörü Aç]  [▶ Dosyayı Çalıştır]  [🔄 URL Yenile]      |
+--------------------+--------------------------------------------------------------+
| Motor: ● yt-dlp (2026.x)  ● ffmpeg  ● Zen/Chrome Eklentisi Bağlı | Limit: Limitsiz|
+-----------------------------------------------------------------------------------+
```

### 4.3 Detailed Component & Interaction Specifications

#### 1. Top Command Toolbar
- **Primary Actions:**
  - `+ URL Ekle` (`Ctrl+N`): Opens the Add Download modal (auto-reads clipboard if it contains an HTTP/HTTPS URL!).
  - `Toplu İndirme (Grabber)` (`Ctrl+B`): Opens Batch URL & Wildcard Generator modal.
- **Selection / Queue Controls:**
  - `Devam Et` (`F9`), `Duraklat` (`F10`), `Tümünü Duraklat`, `Sil` (`Del` — prompts *"Yalnızca listeden kaldır"* vs *"Diskteki dosyayı da sil"*).
- **Live Telemetry & Search:**
  - Instant filter search bar (`Ctrl+F`) matching filename, URL, or category.
  - Global Speed Pill showing aggregate speed (`↓ XX.X MB/s`), active count, and quick-click speed limiter dropdown (`Limitsiz`, `1 MB/s`, `5 MB/s`, `10 MB/s`, `Özel...`).
  - Settings gear icon (`⚙`).

#### 2. Left Category Tree Sidebar (240px width, collapsible)
- **Status Filters:** `Tüm İndirmeler`, `Aktif / İndiriliyor`, `Kuyrukta / Duraklatıldı`, `Tamamlandı`, `Hatalı`.
- **Category Tree (Direct Mirror of `C:\Users\harun\Downloads`):**
  - Clicking a category filters the center table instantly.
  - Hovering or right-clicking a category offers **"Klasörü Explorer'da Aç"** (`C:\Users\harun\Downloads\<Category>`).
  - Each row displays its icon, exact folder name (`Video`, `Compressed`, `Programs`, `Documents`, `Music`, `Images`, `Other`), and live item count badge.
- **Footer Health Bar:**
  - Live indicators for `yt-dlp`, `ffmpeg`, and Browser Extension WebSocket/API heartbeat, plus a button to trigger `yt-dlp` self-update.

#### 3. Center Download Table (Power Grid)
- **Columns:**
  1. **Seçim (Checkbox)** — multi-select (`Shift+Click`, `Ctrl+A`) for batch pause/resume/delete.
  2. **Dosya Adı** — crisp category/file-type icon, primary filename (with tooltip for full path), and subtle muted source domain (`github.com`, `youtube.com`) underneath.
  3. **Boyut** — `downloaded / total` while active (e.g., `412 MB / 1.42 GB`), or total size when complete (`1.42 GB`). Shows `Bilinmiyor` gracefully for chunked/no-`Content-Length` streams.
  4. **Durum & İlerleme** — animated progress bar + exact percentage (`64.2%`), or clear state badge (`Tamamlandı`, `Duraklatıldı`, `Birleştiriliyor (ffmpeg)`, `Doğrulanıyor`, `Hata`).
  5. **Hız** — tabular monospace (`18.4 MB/s`, `—` when idle).
  6. **Kalan Süre (ETA)** — `00:21` or `1s 14dk`, `—` when idle.
  7. **Kategori** — color-coded pill (`Video`, `Compressed`, `Programs`, etc.).
  8. **Hızlı İşlem Butonları (Inline Row Actions):**
     - While active: `⏸ Duraklat`
     - While paused/error: `▶ Devam Et`
     - While completed: **`▶ Dosyayı Çalıştır`** (Play/Launch) + **`📁 Klasörü Aç`** (Open in Explorer & select file!)
- **Context Menu (Right-Click on Row):**
  - `▶ Devam Et` / `⏸ Duraklat`
  - `📁 Klasörü Aç` (Windows Explorer `/select`)
  - `🚀 Dosyayı Çalıştır`
  - `🔄 İndirme Adresini Yenile (URL Refresh)` — prompts for fresh URL/headers when an old download link expired (`403`/`410`), resuming seamlessly from saved `.part` byte offsets!
  - `📋 Bağlantıyı Kopyala`
  - `🔍 Segment Detaylarını Göster`
  - `🗑 Listeden Kaldır` / `💣 Dosyayı Diskten Sil`

#### 4. Live Per-Segment Progress Drawer (Signature IDM Experience)
Pinned at the bottom of the workspace (collapsible/resizable, auto-opens when selecting an active download or clicking `Segment Detayı`):
- **Header Strip:** Filename, total downloaded vs total size, active connection count (`8 / 8` or `16 / 16`), `Resume Desteği: Var (Accept-Ranges)` badge, and `Work Stealing` counter (`⚡ 3 Parça Paylaşıldı`).
- **Visual Chunk Map (Real-Time Segmented Progress Bar):**
  - A proportional horizontal track spanning `0%` to `100%` of the file's `Content-Length`.
  - Divided into vertical slices matching each segment (`segment.startByte` to `segment.endByte`).
  - Within each slice, the filled percentage updates live (`currentByte - startByte`) via WebSocket updates (~100–250ms throttled ticks):
    - **Blue (`#3B82F6`):** Actively downloading segment
    - **Emerald (`#10B981`):** Completed segment
    - **Amber (`#F59E0B`):** Paused / retrying segment
    - **Violet Flash (`#8B5CF6`):** Newly split segment via IDM Work Stealing!
- **Per-Connection Live Table:**
  - Compact scrollable grid inside the drawer showing every connection slot:
    `#` | `Aralık (Start – End)` | `İndirilen` | `İlerleme %` | `Hız` | `Durum` (`İndiriliyor`, `Tamamlandı`, `Bölündü → #9`, `Yeniden Bağlanıyor (2/5)`).
- **For `yt-dlp` / HLS Media Downloads:**
  - Shows stage-aware progress in the same drawer: `[1/3] Video Akışı (2160p)`, `[2/3] Ses Akışı (opus)`, `[3/3] FFmpeg Birleştirme (Muxing)`, with live speed & ETA.

#### 5. Modals & Power Tools
1. **Add URL / Download Confirmation Modal:**
   - **URL Input** + `Bilgileri Getir (Probe)` button (auto-probes on paste/open).
   - **Metadata Preview:** Detected Filename (editable), Size, Server Resume Support (`Evet / Hayır`), Final Resolved Host.
   - **YouTube / Video Format Selector (shown automatically for video pages):**
     - Clean radio cards: `4K (2160p MP4)`, `2K (1440p)`, `1080p 60fps`, `720p`, `480p`, `Sadece Ses (MP3 320kbps)`, `Sadece Ses (M4A)`, showing estimated file size per option.
   - **Category & Save Path Row:**
     - **Kategori:** Dropdown (`Video`, `Compressed`, `Programs`, `Documents`, `Music`, `Images`, `Other`) — auto-selected by Categorizer; changing it dynamically updates the folder path preview!
     - **Kayıt Yolu:** Live preview `C:\Users\harun\Downloads\Video\filename.mp4` with custom folder override input.
   - **Connection Count:** Slider/select `1, 4, 8 (Önerilen), 16`.
   - **Buttons:** `Daha Sonra (Kuyruğa Ekle)` | `⚡ İndirmeyi Başlat`.
2. **Batch Download / Grabber Modal:**
   - **Multi-URL Paste Tab:** Paste newline-separated URLs.
   - **Pattern Wildcard Tab:** IDM-style range generator, e.g., `https://cdn.example.com/part-[01-12].rar` or `[a-z]`.
   - **Preview Grid:** Auto-resolves each URL's filename & category (`Video`, `Compressed`, etc.), lets the user filter by extension checkboxes (`.mp4`, `.zip`, `.pdf`), and start all into queue.
3. **Settings Modal:**
   - **Klasörler & Kategoriler:** Root `Downloads` path, per-category subfolder mapping, custom extensions editor, toggle `Images` / `Other` subfolder creation.
   - **Motor & Bağlantı:** Default connections (`8`), max concurrent downloads (`3`), global speed limit, collision mode (`dosya (1).uzantı` vs `dosya_2.uzantı` vs `Üzerine Yaz`).
   - **Medya & Tarayıcı:** `yt-dlp` current version + `Şimdi Güncelle` button, Zen Browser & Chrome extension installation instructions and connection test.

---

## 5. Desktop Action Integration (`Klasörü Aç` & `Dosyayı Çalıştır`)

Because VoltDM runs a local Node.js backend (`127.0.0.1:45780`) serving the web/desktop UI, native Windows shell actions must execute via the local API server (`src/server/index.js`) with strict path validation:

1. **`Klasörü Aç` (`POST /api/downloads/:id/open-folder`):**
   - Verify the resolved `savePath` belongs to a known download record.
   - If the file exists on disk (`fs.existsSync(savePath)`):
     - Spawn `explorer.exe` with `['/select,' + path.normalize(savePath)]` (note: Windows `explorer.exe` expects `/select,"C:\path\to\file.ext"`—using `spawn('explorer.exe', ['/select,' + winPath], { detached: true, windowsVerbatimArguments: false })` or `execFile` appropriately so Windows Explorer opens directly to `C:\Users\harun\Downloads\Video` with that exact file highlighted!).
   - If the file was moved/deleted, fallback to opening the parent category folder `explorer.exe "<categoryDir>"`.

2. **`Dosyayı Çalıştır` (`POST /api/downloads/:id/open-file`):**
   - Only allowed when `download.status === 'completed'` and `fs.existsSync(savePath)`.
   - **UI Safety Guard:** Before sending the request for potentially executable extensions (`.exe`, `.msi`, `.msix`, `.bat`, `.cmd`, `.ps1`, `.vbs`, `.appinstaller`), the UI presents a crisp 1-click confirmation modal: *"Bu bir çalıştırılabilir program dosyasıdır (`Programs\Setup.exe`). Çalıştırmak istediğinize emin misiniz?"*
   - Backend execution on Windows:
     - `spawn('cmd.exe', ['/c', 'start', '""', path.normalize(savePath)], { detached: true, stdio: 'ignore' }).unref()`.

---

## 6. Recommended Contract for `@arch-lead` & Implementation Team

To ensure zero interface mismatches between `@engine-category`, `@api-server`, and `@ui-app`:

1. **`src/engine/categorizer.js` Exports:**
   - `DEFAULT_CATEGORIES`: Canonical array/map of `{ id, name, folder, color, extensions, enabled }`.
   - `getDefaultDownloadsDir()`: Resolves Windows Shell Downloads folder (`C:\Users\harun\Downloads`).
   - `parseContentDisposition(headerValue)`: Returns sanitized filename or `null`.
   - `inferExtensionFromMime(contentType)`: Returns extension without dot or `null`.
   - `sanitizeFilename(rawName, maxPathHeadroom)`: Windows-safe UTF-8 filename sanitizer.
   - `detectCategory(filename, mimeType, overrideCategory)`: Returns `{ id, name, folder, color }`.
   - `resolveTargetPath({ url, finalUrl, headers, explicitFilename, overrideCategory, settings, reservedPaths })`: Full 7-step resolver returning `{ filename, extension, category, dirPath, fullPath, collisionApplied }`.
2. **Download Record Fields Required by UI:**
   - Every download object streamed over REST/WebSocket should include:
     `id, url, finalUrl, filename, savePath, category, extension, mimeType, totalBytes, downloadedBytes, speedBps, etaSeconds, progress, status, resumable, connections, workStealCount, segments: [{ id, startByte, currentByte, endByte, status, speedBps, downloadedBytes }], mediaInfo, error, createdAt, completedAt`.

---

*End of Specification — Ready for `@arch-lead`.*
