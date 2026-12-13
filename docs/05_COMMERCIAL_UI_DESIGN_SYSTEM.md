# VoltDM — Commercial Desktop UI/UX Design System (Zero-Emoji Linear / Raycast / Geist Standard)

> **Document Owner:** `res-ux`
> **Project:** VoltDM (`c:\Users\harun\Documents\SecondBrain\projects\siphra`)
> **Implementers:** `@ui-app`, `@ext-browser`, `@ext-overlay`, `@qa-verifier`
> **Directive Reference:** Swarm Board `#51` — Ground-Up Commercial Redesign (Zero "AI Slop", Zero Emojis, Native Desktop Aesthetic)

---

## 1. Anti-Slop Rules & Commercial Design Principles

VoltDM is a **precision Windows desktop engineering utility** (on par with **Linear, Raycast, Vercel Geist, Zed, Arc, and Motrix**). Every pixel across the main desktop app (`src/ui/`), extension popups (`extensions/*/popup.*`), and in-page video overlay (`extensions/shared/content-overlay.js`) must obey these non-negotiable rules:

1. **ZERO EMOJIS ANYWHERE (Hard Gate):**
   - **Forbidden:** All Unicode pictographs, dingbats, and emojis (`⚡ 🎬 🗜️ 💿 📄 🎵 🖼️ 📦 🚀 📁 🗑️ 🔥 📺 📡 ⚙️ 🔍 💣 🕒 🦊 🌐 💾 💡 🔌 ⬇️ ⬆️ ✅ ❌ ⚠️ ⏸️ ▶️ 🧹 ℹ️ ⏳ ✕ ✖`).
   - Do **not** use emojis in HTML text, JS template literals, `<option>` labels, `title` attributes, toast notifications, status pills, or Shadow DOM overlays.
   - Replace **every single icon** with a crisp **1.5px stroke monochrome/tinted inline SVG** (Lucide/Radix geometry) or a clean typographical badge (`4K`, `MP4`, `ZIP`).
   - **Verification Gate (`@qa-verifier`):** Must pass with **0 matches**:
     ```powershell
     node -e "const fs=require('fs'); for(const f of ['src/ui/index.html','src/ui/app.js','extensions/firefox-zen/popup.html','extensions/firefox-zen/popup.js','extensions/chromium/popup.html','extensions/chromium/popup.js','extensions/shared/content-overlay.js']){const m=[...fs.readFileSync(f,'utf8').matchAll(/[\p{Extended_Pictographic}\u{2600}-\u{27BF}]/gu)]; console.log(f, m.length); if(m.length) process.exitCode=1;}"
     ```
2. **NO Cheesy Neon Gradients or Boxy "AI Cards":**
   - No cyan-to-purple rainbow gradients, no glowing neon box-shadows, no oversized `16px+` rounded cards with bloated padding.
   - Depth is created solely via **surface luminance stepping** (`#09090B` → `#0E0E11` → `#141417` → `#1C1C21`) and **1px hairline borders** (`rgba(255, 255, 255, 0.07)`).
3. **Desktop-First High Information Density:**
   - Table rows are **42px** tall; sidebar nav items are **30px** tall; header command bar is **48px** tall.
   - Controls like row action buttons and category "open folder" icons stay cleanly muted or reveal on hover without causing layout shift.
4. **Strict Tabular Telemetry:**
   - All speeds, byte counts, progress percentages, ETAs, and thread ranges MUST use `font-variant-numeric: tabular-nums` and monospace font so live updates never cause horizontal text jitter.

---

## 2. Color Tokens & Visual System

Copy these exact CSS custom properties into `src/ui/styles.css` and mirror the core tokens in `extensions/*/popup.css` and `extensions/shared/content-overlay.js`:

```css
:root {
  /* Surface Hierarchy (Obsidian / Zinc Neutral) */
  --bg-base: #09090B;          /* Root window canvas */
  --bg-sidebar: #0E0E11;       /* Left sidebar, top header, drawer header */
  --bg-elevated: #141417;      /* Table header, modals, inspector surface, cards */
  --bg-hover: #1C1C21;         /* Row hover, ghost button hover */
  --bg-active: #23232A;        /* Selected row, active nav item */
  --bg-input: #0B0B0E;         /* Text inputs, search, code boxes */

  /* Hairline Borders */
  --border-hairline: rgba(255, 255, 255, 0.07);
  --border-subtle: rgba(255, 255, 255, 0.11);
  --border-strong: rgba(255, 255, 255, 0.18);
  --border-focus: #3B82F6;

  /* Ink / Typography */
  --text-primary: #F4F4F5;     /* Filenames, headings, primary values */
  --text-secondary: #A1A1AA;   /* Labels, column headers, inactive nav */
  --text-muted: #71717A;       /* URLs, secondary metadata, timestamps */
  --text-faint: #52525B;       /* Disabled states, placeholders */

  /* Commercial Semantic Accents */
  --accent-primary: #3B82F6;       /* Cobalt Blue (Primary CTA, Active progress) */
  --accent-primary-hover: #2563EB;
  --accent-primary-soft: rgba(59, 130, 246, 0.12);

  --status-success: #10B981;       /* Emerald (Completed, Online, Verified) */
  --status-success-soft: rgba(16, 185, 129, 0.12);

  --status-warning: #F59E0B;       /* Amber (Paused, Retrying, Queued) */
  --status-warning-soft: rgba(245, 158, 11, 0.12);

  --status-danger: #EF4444;        /* Rose/Red (Failed, Delete, Cancel) */
  --status-danger-soft: rgba(239, 68, 68, 0.12);

  --status-steal: #8B5CF6;         /* Violet (Work-Steal / FFmpeg Muxing) */
  --status-steal-soft: rgba(139, 92, 246, 0.14);

  /* Category Micro-Tints (6px indicator dots & format badges only) */
  --cat-video: #8B5CF6;
  --cat-compressed: #F59E0B;
  --cat-programs: #3B82F6;
  --cat-documents: #10B981;
  --cat-music: #EC4899;
  --cat-images: #06B6D4;
  --cat-other: #71717A;

  /* Typography & Radii */
  --font-sans: "Segoe UI Variable", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  --font-mono: "Cascadia Mono", "JetBrains Mono", "Consolas", ui-monospace, monospace;
  --radius-xs: 4px;
  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 10px;
  --ease-fast: 120ms cubic-bezier(0.16, 1, 0.3, 1);
}
```

---

## 3. Custom 1.5px Stroke SVG Icon System

All icons MUST use `viewBox="0 0 24 24"`, `fill="none"`, `stroke="currentColor"`, `stroke-width="1.5"`, `stroke-linecap="round"`, `stroke-linejoin="round"` (except the geometric VoltDM brand mark).

### 3.1 Brand Mark (Monochrome / Cobalt Squircle)

```html
<!-- 22x22 Brand Icon -->
<svg class="brand-svg" viewBox="0 0 24 24" width="20" height="20" fill="none">
  <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="#141417" stroke="rgba(255,255,255,0.14)" stroke-width="1.25"/>
  <path d="M13.2 5.5L7.5 13h4.3l-1 5.5L16.5 11h-4.3l1-5.5z" fill="#3B82F6"/>
</svg>
```

### 3.2 Canonical UI & Category Icon Library

`@ui-app`, `@ext-browser`, and `@ext-overlay` should include a tiny `ICONS` helper map returning inline `<svg>` strings (`14px`, `15px`, or `16px` as needed):

| Key | Usage | SVG Inner Paths (`viewBox="0 0 24 24"`) |
| :--- | :--- | :--- |
| `plus` | Add URL / Download | `<path d="M12 5v14M5 12h14"/>` |
| `layers` | Batch / Grabber | `<path d="m12 2 10 5-10 5L2 7l10-5Z"/><path d="m2 12 10 5 10-5"/><path d="m2 17 10 5 10-5"/>` |
| `play` | Resume / Start / Launch | `<polygon points="6 4 20 12 6 20 6 4"/>` |
| `pause` | Pause | `<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>` |
| `trash` | Remove / Delete | `<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6"/>` |
| `folder` | Category / Directory | `<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>` |
| `folderOpen` | Klasörde Göster | `<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>` |
| `external` | Dosyayı Aç / Open App | `<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>` |
| `refresh` | Refresh URL / Reload | `<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>` |
| `copy` | Copy URL / Path | `<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>` |
| `search` | Search / Probe | `<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>` |
| `settings` | Ayarlar | `<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>` |
| `download` | Download Arrow | `<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>` |
| `radio` | Sniffed Streams | `<circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14"/>` |
| `check` | Completed / Verified | `<path d="M20 6 9 17l-5-5"/>` |
| `alert` | Failed / Warning | `<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>` |
| `x` | Close / Cancel | `<path d="M18 6 6 18"/><path d="m6 6 12 12"/>` |
| `split` | Work-Steal Segment | `<path d="M16 3h5v5"/><path d="M8 3H3v5"/><path d="M12 22v-8.3a4 4 0 0 0-1.17-2.83L3 3"/><path d="m15 9 6-6"/>` |
| `sidebar` | Toggle Sidebar | `<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/>` |
| `broom` | Clear Completed | `<path d="M3 6h18"/><path d="M7 12h10"/><path d="M11 18h2"/>` |
| `video` | Category: Video | `<rect x="2" y="6" width="15" height="12" rx="2"/><path d="m17 10 5-3v10l-5-3Z"/>` |
| `archive` | Category: Compressed | `<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>` |
| `terminal` | Category: Programs | `<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3"/><path d="M13 15h4"/>` |
| `fileText` | Category: Documents | `<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M8 13h8"/><path d="M8 17h5"/>` |
| `music` | Category: Music | `<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>` |
| `image` | Category: Images | `<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>` |
| `box` | Category: Other | `<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>` |

### 3.3 File-Format Micro Badges (Table Row Icons)

Instead of emojis next to filenames in `#downloads-tbody`, render a crisp `28×28` rounded-square (`border-radius: 6px`) vector badge showing the uppercase extension (`MP4`, `ZIP`, `EXE`, `PDF`, `MP3`, `PNG`, `FILE`) in `9px` bold `Cascadia Mono`, styled with subtle 10% category tint background and `1px` category border (`rgba(..., 0.25)`).

---

## 4. Desktop Layout & Component Architecture (`src/ui/`)

### 4.1 Top Command Header (`48px` height)

- Background: `var(--bg-sidebar)`, `border-bottom: 1px solid var(--border-hairline)`.
- **Left Cluster:**
  - `#btn-toggle-sidebar` (`28×28` icon button)
  - Brand Lockup: `20px` VoltDM SVG + `VoltDM` (`14px`, `font-weight: 600`, `letter-spacing: -0.02em`) + `#server-status-badge` (compact pill: `6px` status dot + `Bağlı` / `Çevrimdışı` in `11px` muted text).
- **Center Action Cluster:**
  - `#btn-add-url`: Primary solid button (`background: var(--accent-primary)`, `#fff`, `height: 28px`, `padding: 0 11px`, `font-size: 12px`, `font-weight: 500`, `border-radius: 6px`) with `plus` SVG + `Yeni İndirme`.
  - `#btn-batch-modal`: Secondary outline button (`height: 28px`, `--bg-elevated`, `1px solid var(--border-subtle)`) with `layers` SVG + `Toplu`.
  - Hairline `1px × 16px` vertical divider.
  - Queue icon/text controls (`#btn-resume-all`, `#btn-pause-all`, `#btn-clear-completed`): `height: 28px`, ghost style (`transparent`, hover `--bg-hover`), crisp `14px` SVG + short label.
- **Right Telemetry & Search Cluster:**
  - Search Box (`#search-input`): `220px` wide, `height: 28px`, `--bg-input`, `1px solid var(--border-hairline)`, `search` SVG on left, subtle `Ctrl+F` kbd hint on right.
  - `#btn-settings`: `height: 28px` secondary button with `settings` SVG + `Ayarlar`.

### 4.2 Left Sidebar (`216px` width)

- Background: `var(--bg-sidebar)`, `border-right: 1px solid var(--border-hairline)`.
- **Nav Groups:**
  - Section Titles: `10.5px`, `font-weight: 600`, `letter-spacing: 0.06em`, `color: var(--text-muted)`, `padding: 12px 12px 6px`.
  - Nav Items (`30px` height, `border-radius: 6px`, `padding: 0 8px`, `gap: 8px`, `font-size: 12.5px`):
    - Inactive: `color: var(--text-secondary)`, hover `background: var(--bg-hover); color: var(--text-primary)`.
    - Active: `background: var(--bg-active); color: var(--text-primary); font-weight: 500`.
    - Count Badges: Right-aligned `11px` tabular monospace (`color: var(--text-muted)`). Active downloads badge uses subtle cobalt pill (`rgba(59,130,246,0.16)`, `#60A5FA`).
  - Category Rows (`.cat-row`):
    - Keep exact IDM folder mapping (`Video`, `Compressed`, `Programs`, `Documents`, `Music`, `Images`, `Other`).
    - Show category SVG icon (`14px`) tinted softly with its category color + clean label (`Video`, `Sıkıştırılmış`, `Programlar`, `Belgeler`, `Müzik`, `Görseller`, `Diğer`).
    - `.cat-open-btn` (`folderOpen` SVG) stays `opacity: 0` until `.cat-row:hover` (`opacity: 0.75`, hover `1`), keeping the sidebar ultra-clean.
- **Compact Bottom Telemetry Dock (`.sidebar-footer`):**
  - Top line: `AĞ HIZI` (`10px` muted uppercase) + `#global-conn-count` (`0 Bağlantı`).
  - Speed readout: `#global-speed-text` in `17px` `font-weight: 600` `Cascadia Mono` (`tabular-nums`).
  - Mini SVG Area Sparkline (`height: 24px`) showing recent global throughput + `#global-speed-bar` subtle `2px` bottom progress line.
  - Speed Cap row: `Limit` label + `#quick-speed-limit` compact `<select>` (`24px` height).
  - Engine Health Strip: 3 minimal `11px` status indicators (`yt-dlp`, `ffmpeg`, `Canlı`) with `6px` colored dots (`#10B981` ready / `#F59E0B` updating / `#71717A` offline).

### 4.3 Center Workspace & Segmented Filter Bar

- **Content Subheader (`42px` height):**
  - Left: `#current-view-title` (`14px` semibold) + `#current-view-subtitle` (`12px` muted).
  - Right: Bulk actions bar (`#bulk-actions-bar`, visible when rows selected) with `#bulk-selected-count` and crisp `26px` SVG buttons (`Başlat`, `Duraklat`, `Sil`).
- **High-Density Data Table (`#downloads-view`):**
  - Sticky `<thead>` (`32px` height, `--bg-elevated`, `border-bottom: 1px solid var(--border-hairline)`, `11px` uppercase `0.05em` `--text-muted`).
  - Rows (`42px` height, `border-bottom: 1px solid var(--border-hairline)`):
    - Hover: `background: var(--bg-hover)`.
    - Selected (`.selected`): `background: rgba(59, 130, 246, 0.08)` with `inset 2px 0 0 #3B82F6` left accent hairline!
  - **Progress Cell (`.col-progress`):**
    - Top line: Status label (`İndiriliyor`, `Tamamlandı`, `Duraklatıldı`, `FFmpeg Birleştirme`, `Hata`) + right-aligned tabular percentage (`64.2%`).
    - Bottom line: Sleek **`3px` height** linear bar (`background: rgba(255,255,255,0.08); border-radius: 99px`), fill colored by status (`#3B82F6`, `#10B981`, `#F59E0B`, `#EF4444`).
  - **Inline Row Actions (`.col-actions`):**
    - Compact `26×26px` icon-only SVG buttons (`Pause/Play`, `FolderOpen`, `ExternalLink` for launch file) with clear `title` tooltips. Muted `#71717A` at rest, crisp `#F4F4F5` on hover.

### 4.4 Precision Engineering Inspector Drawer (`#segment-drawer`)

Docked at the bottom of `<main>` (`border-top: 1px solid var(--border-subtle)`, `--bg-sidebar`):

1. **Drawer Header (`46px`):**
   - Left: File-format badge + `#drawer-filename` (`13.5px` semibold) + `#drawer-status-pill` + `#drawer-range-badge` + `#drawer-steal-badge` (with `split` SVG, no emoji) + `#drawer-path` + `#btn-drawer-copy-path` (`copy` SVG).
   - Right: `#btn-drawer-toggle`, `#btn-drawer-open-folder`, `#btn-drawer-open-file`, `#btn-drawer-refresh-url`, `#btn-drawer-cancel`, `#btn-drawer-close` — all `26px` crisp buttons with 14px SVGs.
2. **Telemetry Row & Live Sparkline:**
   - 5 compact readouts (`#drawer-bytes`, `#drawer-speed`, `#drawer-eta`, `#drawer-connections`, `#drawer-sha`) in `12.5px` `Cascadia Mono` `tabular-nums`, paired with `#speed-sparkline` SVG chart (`height: 44px`, `#3B82F6` `1.5px` stroke).
3. **64-Block Segment Allocation Grid + Proportional Map (`#chunk-map-track`):**
   - Render a **64-block visual allocation matrix** (`grid-template-columns: repeat(64, 1fr); gap: 2px; height: 14px;` on wide screens, wrapping cleanly to `32×2` on narrow widths) OR proportional chunk track paired with 64 discrete byte-bucket cells representing `0% → 100%` of the file:
     - Unfetched: `#1C1C21`
     - Active Downloading: `#3B82F6` (subtle pulse)
     - Completed: `#10B981`
     - Paused / Retrying: `#F59E0B`
     - Work-Steal Split: `#8B5CF6`
   - Directly below, `#segments-visual-grid` renders a **compact Thread Inspector Grid** (`Thread #01`..`#16`): each thread item is a sleek `1px`-bordered mini row/card showing `T#01`, byte range (`0.0 – 16.0 MB`), `3px` progress bar, percentage, speed (`3.4 MB/s`), and status dot (`Aktif` / `Tamam` / `Bölündü`).
4. **Media Pipeline Stepper (`#media-stage-box`):**
   - Horizontal 4-step indicator (`1. Analiz` → `2. Akış İndirme` → `3. FFmpeg Birleştirme` → `4. Hazır`) using `check` / `circle` SVGs instead of emojis.

---

## 5. Browser Extension Popups & In-Page Overlay Spec

### 5.1 Extension Popups (`extensions/{firefox-zen,chromium}/popup.{html,css,js}`)

- Width: `360px`, background: `#09090B`, card background: `#141417`, border: `1px solid rgba(255,255,255,0.08)`, `border-radius: 8px`.
- **Header (`48px`):** `18px` VoltDM SVG + `VoltDM` (`13.5px` semibold) + status pill (`Bağlı` / `Çevrimdışı` with `6px` dot) + `#btn-open-app` (`external` SVG).
- **Zero-Emoji Quality `<select>` (`#quality-select`):**
  - `En Yüksek Kalite (4K / 2K)`
  - `4K Ultra HD (2160p)`
  - `2K QHD (1440p)`
  - `1080p Full HD (MP4)`
  - `720p HD (MP4)`
  - `480p SD`
  - `Sadece Ses (MP3)`
- **Buttons & Stream Cards:**
  - `#btn-probe-page`: `search` SVG + `Kaliteleri Tara`
  - `#btn-download-page`: Solid cobalt `#3B82F6` button (`download` SVG + `Bu Sayfadaki Videoyu İndir`)
  - `#streams-list`: Clean rows with format pill (`HLS`, `DASH`, `MP4`), host/title, and `26px` `download` SVG button.
  - All dynamic status/toast messages in `popup.js` must use SVG icon elements or plain text — **zero emojis** (`⬇`, `✅`, `⚠️`, `⏸`, `🔍`, `ℹ️`, `🧹` removed).

### 5.2 In-Page Floating Video Overlay (`extensions/shared/content-overlay.js`)

Inside Shadow DOM over detected `<video>` elements:
- **Floating Pill:** `background: rgba(20, 20, 23, 0.92); backdrop-filter: blur(12px); border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 7px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45); height: 30px; font-family: "Segoe UI Variable", Inter, system-ui, sans-serif;`
- **Pill Contents:** `14px` VoltDM SVG bolt mark (`#3B82F6`) + `VoltDM ile İndir` (`12px`, `font-weight: 500`, `#F4F4F5`) + `1px` vertical hairline + `chevron-down` SVG (`26px` dropdown trigger).
- **Quality Dropdown (`248px` wide):** `--bg-elevated` `#141417`, `1px solid rgba(255,255,255,0.12)`, `border-radius: 8px`. Each row shows a clean typographic format badge (`4K`, `2K`, `HD`, `SD`, `MP3`) + quality label + right-aligned tabular estimated size (`~124 MB`). Zero emojis in dropdown items and zero emojis in toast banners!

---

## 6. Preserved DOM IDs & Behavioral Contract

To guarantee zero regressions with `tests/e2e_verify.js` and existing backend/WebSocket integration, `@ui-app` MUST preserve all functional element IDs and `data-*` attributes from `src/ui/index.html`:

- **Toolbar & Navigation:** `#btn-toggle-sidebar`, `#server-status-badge`, `#server-status-text`, `#btn-add-url`, `#btn-batch-modal`, `#btn-resume-all`, `#btn-pause-all`, `#btn-clear-completed`, `#search-input`, `#btn-settings`, `#sidebar`, `#status-filter-list`, `#category-filter-list`, `#btn-view-sniffed`, `#quick-speed-limit`, `#global-speed-text`, `#global-conn-count`, `#global-speed-bar`, `#pill-ytdlp`, `#pill-ffmpeg`, `#pill-ws`, `#count-status-all`, `#count-status-active`, `#count-status-paused`, `#count-status-completed`, `#count-status-failed`, `#count-cat-Video`, `#count-cat-Compressed`, `#count-cat-Programs`, `#count-cat-Documents`, `#count-cat-Music`, `#count-cat-Images`, `#count-cat-Other`, `#count-sniffed`, `#base-dir-hint`.
- **Main Views & Table:** `#current-view-title`, `#current-view-subtitle`, `#bulk-actions-bar`, `#bulk-selected-count`, `#btn-bulk-resume`, `#btn-bulk-pause`, `#btn-bulk-delete`, `#downloads-view`, `#select-all-checkbox`, `#downloads-tbody`, `#empty-state`, `#btn-empty-add`, `#btn-empty-ext`, `#sniffed-view`, `#btn-refresh-sniffed`, `#btn-clear-sniffed`, `#sniffed-list`, `#sniffed-empty`, `#btn-sniffed-setup`, `#context-menu`, `#toast-container`.
- **Inspector Drawer:** `#segment-drawer`, `#drawer-filename`, `#drawer-status-pill`, `#drawer-range-badge`, `#drawer-steal-badge`, `#drawer-path`, `#btn-drawer-copy-path`, `#btn-drawer-toggle`, `#btn-drawer-open-folder`, `#btn-drawer-open-file`, `#btn-drawer-refresh-url`, `#btn-drawer-cancel`, `#btn-drawer-close`, `#drawer-bytes`, `#drawer-speed`, `#drawer-eta`, `#drawer-connections`, `#drawer-sha`, `#drawer-peak-speed`, `#speed-sparkline`, `#spark-area`, `#spark-line`, `#chunk-map-track`, `#media-stage-box`, `#stage-probe`, `#stage-download`, `#stage-mux`, `#stage-done`, `#drawer-segment-summary`, `#segments-visual-grid`.
- **Modals:** `#modal-add` (`#form-add-download`, `#add-url-input`, `#btn-probe-url`, `#probe-status-bar`, `#probe-status-text`, `#add-media-preview`, `#add-media-thumb`, `#add-media-extractor`, `#add-media-duration`, `#add-media-title`, `#add-media-uploader`, `#add-quality-section`, `#add-quality-grid`, `#add-file-info`, `#add-probe-size`, `#add-probe-range`, `#add-probe-mime`, `#add-filename-input`, `#add-category-select`, `#add-path-preview`, `#add-connections-group`, `#add-connections-slider`, `#add-connections-val`, `#add-referer-input`, `#add-ua-input`, `#add-cookie-input`, `#btn-add-queue`, `#btn-add-start`), `#modal-batch` (`#batch-urls-text`, `#batch-pattern-input`, `#btn-expand-pattern`, `#pattern-count`, `#pattern-preview-list`, `#batch-category-select`, `#batch-connections-input`, `#btn-submit-batch`), `#modal-settings` (`#set-base-dir`, `#set-collision`, `#set-default-conn`, `#set-max-concurrent`, `#set-speed-limit`, `#set-auto-capture`, `#btn-save-settings`, `#path-zen-ext`, `#path-zen-xpi`, `#path-chrome-ext`, `#ext-bridge-test-result`, `#btn-test-bridge`, `#media-ytdlp-info`, `#btn-update-ytdlp`, `#media-ffmpeg-info`), `#modal-confirm` (`#confirm-title`, `#confirm-message`, `#confirm-input-wrap`, `#confirm-url-input`, `#confirm-footer`).

---

*End of Commercial UI/UX Design System — Ready for `@ui-app`, `@ext-browser`, and `@ext-overlay`.*
