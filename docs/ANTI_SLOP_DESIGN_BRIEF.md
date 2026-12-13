# Siphra Anti-Slop Design Brief & Three.js Direction (2026-12-11)

**Release Label Policy:** Publish honestly as **`v0.9.0-beta` (Beta)** — NOT `v1.0.0` and NOT `v4`.

## 0. Unify Brand Identity Across ALL Surfaces
Currently Siphra has 4 conflicting logos and 3 conflicting accent colors. Unify everything to:
- **Canonical Logo:** Siphra double-chevron geometric SVG (`<svg viewBox="0 0 24 24" fill="none" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path stroke="#ECEEF3" d="M4 6.5l8 5.5 8-5.5"/><path stroke="#8FD3E8" d="M4 12.5l8 5.5 8-5.5"/></svg>`).
- **Canonical Palette:** Deep Obsidian `#08090D` / `#0E1017` / `#141720`, Hairline Borders `rgba(255,255,255,0.08)`, Primary Ink `#ECEEF3`, Muted `#8B92A5`, Primary Accent `#8FD3E8` (Ice Cyan), Status Emerald `#10B981`, Amber `#F59E0B`, Rose `#EF4444`.
- **ZERO AI Slop:** No rainbow aurora bars, no dual radial neon blobs, no `Math.random()` fake loops, no emojis, no unstyled white Windows `<select>` dropdowns.

## 1. Floating Video Button (`extensions/shared/content-overlay.js`, synced to `chromium` & `firefox-zen`)
- Replace legacy VoltDM lightning bolt (`createBrandBoltSvg`) and `voltdm`/`vdm` branding leftovers with Siphra double-chevron SVG.
- Compact idle state: sleek `28px` frosted obsidian pill (`Siphra` + format dot/chevron) that subtly reveals drag grip & dismiss `X` only on hover (remove `#3B82F6` neon top-inset glow).
- Fix DOM flicker: diff/patch dropdown rows in-place instead of `dropdown.textContent = ''`.
- Fix size updates: remove `if (!instantData)` blocker so real `yt-dlp` probed sizes overwrite rough YouTube estimates.
- Fix site presets: only show YouTube 4K/MP3 fallback presets on YouTube/yt-dlp hosts, not arbitrary sites like Twitch/Kick.
- Fix `.is-left-aligned` dropdown clipping for downward-opening menus; add `ArrowUp`/`ArrowDown`/`Enter`/`Escape` keyboard nav.

## 2. Extension Popup (`extensions/chromium/popup.{html,css,js}` & `extensions/firefox-zen/popup.{html,css,js}`)
- Remove `.siphra-aurora-bar` animated rainbow strip, radial background blobs, and excessive `backdrop-filter`.
- Clean `#0B0D12` obsidian surface, 1px hairline borders, unified `#8FD3E8` accent.
- Eliminate duplicate `"Otomatik Bağlı"` status pills (single header status pill; tuck manual pairing into compact footer link).
- Replace native white-on-Windows `<select id="quality-select">` with an accessible custom dark listbox/segmented selector; remove dead `.icon-btn` CSS.
- Ensure 100% parity between `extensions/chromium` and `extensions/firefox-zen`.

## 3. Onboarding, Startup & Main App (`src/ui/*`, `native/Siphra.Desktop/MainForm.cs`)
- Match `MainForm.cs` `BackColor` / `DefaultBackgroundColor` to the persisted theme (`#08090D` dark / `#F6F7FB` light) and fade `#app` in smoothly (`opacity 0->1`, 140ms) on `NavigationCompleted` — zero startup flash/color snap.
- Replace `"v4 · 16-CH"` and `"v1.0"` mismatches with honest **`v0.9.0-beta`** (`Beta`).
- Declutter topbar (move `Kurulum Turu` and `?` out of the permanent topbar into Settings / Help menu or `Ctrl+K` palette so 1024px doesn't wrap awkwardly).
- Upgrade Onboarding Step 1: replace chaotic infinite `Math.random()` loop with a clean, deterministic, interactive 16-lane work-stealing showcase (with subtle Three.js 16-filament canvas that disposes immediately on close).

## 4. Landing Site (`docs/site/*`) & Tasteful Three.js Integration
- Replace `.hero-grid` + `rotateX(2.5deg)` faux window + `"simülasyon"` pill + static gradient video box with authentic **Beta** framing and a **Three.js 16-lane parallel byte-stream shader / instanced particle flow** (`#8FD3E8` on `#08090D`, `dpr <= 2`, paused via `IntersectionObserver`, disabled on `prefers-reduced-motion`).
- Bundle or load Three.js cleanly (lightweight module / local vendor or CDN with clean WebGL fallback so offline/headless never breaks).
- In Desktop `#empty-state` & Onboarding Step 1: mount minimal Three.js 16-filament stream canvas ONLY while visible, and immediately call `renderer.dispose()` + `forceContextLoss()` + remove canvas when downloads exist, onboarding closes, or `document.hidden` fires — keeping idle engine RAM at `~48.5 MB`.
