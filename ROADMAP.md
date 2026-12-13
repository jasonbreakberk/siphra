# Siphra Roadmap

Planned milestones following `v0.1.1-alpha`. Scope is intentionally capped to the next 3 releases so every version ships concrete, verified user value without bloat.

---

## `v0.1.2-alpha` — Stability & Self-Maintenance
**Goal:** Eliminate early alpha edge-case bugs and keep Siphra working when video sites change.

- **Engine & Backend Reliability**
  - Close code paths that can mark an incomplete download as `complete`.
  - Enforce media checksum verification before publishing final files.
  - Ensure YouTube mirror fallback always attempts the original host before failing.
- **Extension & Desktop UI Sync**
  - Push live stream-removal events to the desktop UI when a browser tab closes.
  - Fix row selection collision when multiple downloads share the same URL.
  - Fix unknown ETA values sorting as `0`.
  - Fix extension popup stopping status polling after a single offline check.
  - Normalize Firefox/Zen popup API usage (no mixed callback/Promise calls).
- **Self-Maintenance Features**
  - **One-click `yt-dlp` updater** in Settings so users can fix site extractor breakages without waiting for a new Siphra build.
  - **In-app Update Checker** querying GitHub Releases with a non-intrusive badge and direct release link.

**Exit Criteria:** All existing + new regression tests pass, idle engine RAM stays `< 50 MB` WorkingSet / `0%` CPU, clean portable ZIP build verified.

---

## `v0.1.3-alpha` — Media & Playlist Power
**Goal:** Deliver daily-driver media features that classic download managers struggle with.

- **Playlist & Multi-Video Picker:** Detect playlist or multi-item URLs, present a selectable list with checkboxes, and queue selected items in a chosen quality (`1080p`, `4K`, `MP3`, etc.) in one click.
- **Subtitles & Audio Metadata:** Optional subtitle download (TR/EN) for videos and automatic cover art + ID3/tag embedding for `MP3`/`M4A` audio downloads.
- **IDM-Style Download Confirmation Dialog ("Dosya İndirme Bilgisi"):** When a browser download is intercepted (optional toggle, on by default), pop up a focused compact dialog showing URL, detected file size, category selector, editable save path/filename, and **Start Download / Download Later / Cancel** buttons.
- **Custom Folder Rules & Expired Link Refresh:** Allow users to define custom extension/domain-to-folder routing rules and streamline the right-click **Refresh Link** flow for expired downloads.

**Exit Criteria:** Playlist queueing, metadata/subtitle embedding, and custom routing rules verified end-to-end with TR/EN i18n coverage intact.

---

## `v0.2.0-beta` — Frictionless Setup & Public Beta
**Goal:** Move from developer-oriented alpha to a 10-second install experience for everyday Windows users.

- **Signed Firefox / Zen Extension (`.xpi`):** Distribute an AMO-signed (unlisted or listed) `.xpi` so Zen/Firefox users can install permanently without reloading via `about:debugging` on every restart.
- **Windows Installer (`Siphra-Setup-win-x64.exe`) + Portable:** Shipped early in `v0.1.2-alpha` (Inno Setup 6 per-user installer with Start Menu & optional Desktop shortcuts, TR/EN wizard, .NET 8 Desktop Runtime check, and clean uninstaller).
- **Diagnostics Export:** One-click redacted diagnostic bundle (logs + OS/WebView2/`yt-dlp` versions, zero tokens/cookies) in Settings for fast GitHub issue triage.

**Exit Criteria:** Fresh Windows 10/11 install and uninstall verified, signed `.xpi` persists across Zen/Firefox restarts, full release checklist green.
