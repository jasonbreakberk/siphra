(() => {
  'use strict';

  // Prevent double injection across dynamic reloads
  if (globalThis.__SIPHRA_OVERLAY_LOADED__) return;
  globalThis.__SIPHRA_OVERLAY_LOADED__ = true;

  // Only operate on HTTP/HTTPS pages and never inside Siphra's own dashboard
  const proto = location.protocol;
  if (proto !== 'http:' && proto !== 'https:') return;
  if (
    (location.hostname === '127.0.0.1' || location.hostname === 'localhost') &&
    (location.port === '45780' || location.port === '45781')
  ) {
    return;
  }

  const api = globalThis.browser ?? globalThis.chrome;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const MIN_WIDTH = 200;
  const MIN_HEIGHT = 120;
  const IDLE_HIDE_MS = 4500;
  const HOVER_LEAVE_MS = 1800;
  const PROBE_CACHE_TTL_MS = 60000;
  const SIPHRA_UI_BASE = 'http://127.0.0.1:45780';

  const SUPPORTED_MEDIA_HOSTS = [
    'youtube.com',
    'youtu.be',
    'music.youtube.com',
    'twitch.tv',
    'kick.com',
    'tiktok.com',
    'instagram.com',
    'x.com',
    'twitter.com',
    'reddit.com',
    'vimeo.com',
    'dailymotion.com',
    'bilibili.com',
    'rumble.com',
    'facebook.com',
    'fb.watch',
    'streamable.com',
    'vk.com',
    'ok.ru',
    'soundcloud.com',
    'bandcamp.com',
    'ted.com'
  ];

  // State
  let lastKnownUrl = location.href;
  let dismissedVideos = new WeakSet();
  const trackedVideos = new Map(); // HTMLVideoElement -> entry
  const MAX_CACHE_ENTRIES = 50;
  const probeCache = new Map(); // url -> { ts, data }
  const instantProbeCache = new Map(); // url -> data
  const inflightProbes = new Map(); // url -> Promise
  const prefetchedVideos = new WeakSet(); // video elements already prefetched
  const prefetchTimers = new WeakMap(); // video -> timer id
  let pendingMutations = [];
  let mutationFlushRaf = null;

  function pruneAndSetProbeCache(url, data) {
    const now = Date.now();
    for (const [k, v] of probeCache) {
      if (!v || now - v.ts >= PROBE_CACHE_TTL_MS) probeCache.delete(k);
    }
    if (probeCache.has(url)) probeCache.delete(url);
    while (probeCache.size >= MAX_CACHE_ENTRIES) {
      const oldest = probeCache.keys().next().value;
      if (oldest === undefined) break;
      probeCache.delete(oldest);
    }
    probeCache.set(url, { ts: now, data });
  }

  function setInstantProbeCache(url, data) {
    if (instantProbeCache.has(url)) instantProbeCache.delete(url);
    while (instantProbeCache.size >= MAX_CACHE_ENTRIES) {
      const oldest = instantProbeCache.keys().next().value;
      if (oldest === undefined) break;
      instantProbeCache.delete(oldest);
    }
    instantProbeCache.set(url, data);
  }
  let hostEl = null;
  let shadowRoot = null;
  let overlayLayer = null;
  let toastContainer = null;
  let resizeObserver = null;
  let mutationObserver = null;
  let openDropdownVideo = null;
  let scanScheduled = false;
  let scanTimer = null;
  let positionRaf = null;
  let pointerRaf = null;
  let cachedTabStreams = [];
  let pointerX = -9999;
  let pointerY = -9999;
  let lastPointerMoveTs = 0;

  const CURRENT_HOST = (location.hostname || '').toLowerCase().replace(/^www\./, '');
  let currentLang = 'tr';
  let overlayEnabled = true;
  let siteExcluded = false;
  let sitePosition = null; // { rx, ry } | null
  let suppressClickUntil = 0;

  const I18N = {
    tr: {
      pillLabel: 'Siphra',
      dragTitle: 'Konumu sürükle (çift tıkla: sıfırla)',
      closeTitle: 'Bu sayfada gizle',
      closeAria: 'Kapat',
      probing: 'Taranıyor',
      offline: 'Kapalı',
      ready: 'Hazır',
      secQuality: 'Kalite Seçimi',
      secQuick: 'Kalite tercihleri',
      secStreams: 'Algılanan Video Akışları',
      download: 'İndir',
      auto: 'Oto',
      pageFallback: 'Sayfa Videosunu İndir (yt-dlp)',
      openApp: 'Siphra’da aç',
      excludeSite: 'Bu sitede gizle',
      excludedToast: (h) => `${h} hariç tutuldu. Eklenti penceresinden yeniden açabilirsiniz.`,
      posResetToast: 'Buton konumu varsayılana sıfırlandı.',
      offlineNote: 'Biçimleri ve varsa dosya boyutlarını görmek için Siphra’yı aç.',
      startingToast: 'İndirme isteği Siphra’ya gönderiliyor…',
      sendFailToast: (err) => `Siphra'ya gönderilemedi (${err}). Masaüstü uygulamasının açık olduğundan emin olun.`,
      bestQuality: 'En Yüksek Kalite (Otomatik)',
      audioMp3: 'Sadece Ses (MP3 - 320kbps)',
      audioM4a: 'Sadece Ses (M4A)',
      errConn: 'Sunucuya bağlanılamadı',
      errExt: 'Siphra eklenti bağlantısı kullanılamıyor.',
      errEmpty: 'Boş yanıt',
      errRuntime: 'Runtime hatası',
      errNoUrl: 'URL bulunamadı'
    },
    en: {
      pillLabel: 'Siphra',
      dragTitle: 'Drag to reposition (double-click: reset)',
      closeTitle: 'Hide on this page',
      closeAria: 'Close',
      probing: 'Probing',
      offline: 'Offline',
      ready: 'Ready',
      secQuality: 'Select Quality',
      secQuick: 'Quality preferences',
      secStreams: 'Detected Video Streams',
      download: 'Download',
      auto: 'Auto',
      pageFallback: 'Download Page Video (yt-dlp)',
      openApp: 'Open in Siphra',
      excludeSite: 'Hide on this site',
      excludedToast: (h) => `${h} excluded. You can re-enable it from the extension popup.`,
      posResetToast: 'Overlay position reset to default.',
      offlineNote: 'Open Siphra to check available formats and file sizes.',
      startingToast: 'Sending download request to Siphra…',
      sendFailToast: (err) => `Failed to send to Siphra (${err}). Make sure the desktop app is running.`,
      bestQuality: 'Best Quality (Auto)',
      audioMp3: 'Audio Only (MP3 - 320kbps)',
      audioM4a: 'Audio Only (M4A)',
      errConn: 'Could not connect to server',
      errExt: 'Siphra extension runtime unavailable.',
      errEmpty: 'Empty response',
      errRuntime: 'Runtime error',
      errNoUrl: 'URL not found'
    }
  };

  function t(key, ...args) {
    const dict = I18N[currentLang] || I18N.tr;
    const val = dict[key] ?? I18N.tr[key] ?? key;
    return typeof val === 'function' ? val(...args) : val;
  }

  function localizeQualityLabel(label, id) {
    const clean = stripEmojis(label || id);
    if (currentLang !== 'en') return clean;
    if (id === 'best' || /En Yüksek Kalite/i.test(clean)) return t('bestQuality');
    if (id === 'audio-mp3' || /Sadece Ses \(MP3/i.test(clean)) return t('audioMp3');
    if (id === 'audio-m4a' || /Sadece Ses \(M4A/i.test(clean)) return t('audioM4a');
    return clean;
  }

  // ---------------------------------------------------------------------------
  // Trusted-Types-Safe SVG Factory (Zero innerHTML, Zero Emojis)
  // ---------------------------------------------------------------------------
  function svgEl(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, String(v));
    }
    return node;
  }

  function createBrandSvg(size = 17) {
    const svg = svgEl('svg', {
      viewBox: '0 0 24 24', width: size, height: size, fill: 'none',
      'stroke-width': 2.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true'
    });
    svg.appendChild(svgEl('path', { stroke: '#ECEEF3', d: 'M4 6.5l8 5.5 8-5.5' }));
    svg.appendChild(svgEl('path', { stroke: '#8FD3E8', d: 'M4 12.5l8 5.5 8-5.5' }));
    return svg;
  }

  function createIconSvg(name, size = 14) {
    const svg = svgEl('svg', {
      viewBox: '0 0 24 24',
      width: size,
      height: size,
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.5',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true'
    });

    if (name === 'chevronDown') {
      svg.appendChild(svgEl('path', { d: 'm6 9 6 6 6-6' }));
    } else if (name === 'x') {
      svg.appendChild(svgEl('path', { d: 'M18 6 6 18' }));
      svg.appendChild(svgEl('path', { d: 'm6 6 12 12' }));
    } else if (name === 'download') {
      svg.appendChild(svgEl('path', { d: 'M12 3v12' }));
      svg.appendChild(svgEl('path', { d: 'm7 10 5 5 5-5' }));
      svg.appendChild(svgEl('path', { d: 'M5 21h14' }));
    } else if (name === 'external') {
      svg.appendChild(svgEl('path', { d: 'M15 3h6v6' }));
      svg.appendChild(svgEl('path', { d: 'M10 14 21 3' }));
      svg.appendChild(svgEl('path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }));
    } else if (name === 'check') {
      svg.appendChild(svgEl('path', { d: 'M20 6 9 17l-5-5' }));
    } else if (name === 'alert') {
      svg.appendChild(
        svgEl('path', {
          d: 'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z'
        })
      );
      svg.appendChild(svgEl('path', { d: 'M12 9v4' }));
      svg.appendChild(svgEl('path', { d: 'M12 17h.01' }));
    } else if (name === 'globe') {
      svg.appendChild(svgEl('circle', { cx: '12', cy: '12', r: '9' }));
      svg.appendChild(svgEl('path', { d: 'M3.6 9h16.8M3.6 15h16.8' }));
      svg.appendChild(svgEl('path', { d: 'M12 3a14 14 0 0 0 0 18M12 3a14 14 0 0 1 0 18' }));
    } else if (name === 'grip') {
      for (const cy of [6, 12, 18]) {
        for (const cx of [9, 15]) {
          svg.appendChild(svgEl('circle', { cx, cy, r: '1.1', fill: 'currentColor', stroke: 'none' }));
        }
      }
    } else if (name === 'eyeOff') {
      svg.appendChild(svgEl('path', { d: 'M9.88 9.88a3 3 0 1 0 4.24 4.24' }));
      svg.appendChild(svgEl('path', { d: 'M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68' }));
      svg.appendChild(svgEl('path', { d: 'M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61' }));
      svg.appendChild(svgEl('path', { d: 'M2 2l20 20' }));
    }

    return svg;
  }

  // ---------------------------------------------------------------------------
  // Cross-Browser Messaging Helper (Never fetch 127.0.0.1 directly from page)
  // ---------------------------------------------------------------------------
  function sendRuntimeMessage(payload) {
    return new Promise((resolve) => {
      try {
        if (!api || !api.runtime || typeof api.runtime.sendMessage !== 'function') {
          resolve({ ok: false, error: 'Siphra eklenti bağlantısı kullanılamıyor.' });
          return;
        }

        if (
          globalThis.browser &&
          globalThis.browser.runtime &&
          api.runtime.sendMessage === globalThis.browser.runtime.sendMessage
        ) {
          api.runtime
            .sendMessage(payload)
            .then((res) => resolve(res || { ok: false, error: 'Boş yanıt' }))
            .catch((err) => resolve({ ok: false, error: err?.message || String(err) }));
          return;
        }

        let settled = false;
        const finish = (res) => {
          if (settled) return;
          settled = true;
          resolve(res);
        };

        const maybePromise = api.runtime.sendMessage(payload, (res) => {
          const lastErr = api.runtime.lastError;
          if (lastErr) {
            finish({ ok: false, error: lastErr.message || 'Runtime hatası' });
          } else {
            finish(res || { ok: false, error: 'Boş yanıt' });
          }
        });

        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(
            (res) => finish(res || { ok: false, error: 'Boş yanıt' }),
            (err) => finish({ ok: false, error: err?.message || String(err) })
          );
        }
      } catch (err) {
        resolve({ ok: false, error: err?.message || String(err) });
      }
    });
  }

  // ---------------------------------------------------------------------------
  // URL, Host & Formatting Utilities
  // ---------------------------------------------------------------------------
  function isSupportedMediaSite(urlStr) {
    try {
      const host = new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
      return SUPPORTED_MEDIA_HOSTS.some((h) => host === h || host.endsWith('.' + h));
    } catch {
      return false;
    }
  }

  function isYouTubeUrl(urlStr) {
    try {
      const host = new URL(urlStr).hostname.toLowerCase();
      return host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be' || host.endsWith('.youtu.be');
    } catch {
      return false;
    }
  }

  function isYouTubeVideoRoute(urlStr) {
    try {
      const u = new URL(urlStr);
      const host = u.hostname.toLowerCase();
      if (host === 'youtu.be' || host.endsWith('.youtu.be')) {
        return u.pathname.length > 1;
      }
      if (!host.includes('youtube.com')) return false;
      const p = u.pathname.toLowerCase();
      return (
        p === '/watch' ||
        p.startsWith('/watch/') ||
        p.startsWith('/shorts/') ||
        p.startsWith('/live/') ||
        p.startsWith('/embed/') ||
        p.startsWith('/clip/')
      );
    } catch {
      return false;
    }
  }

  function isSignificantUrlChange(prevUrl, nextUrl) {
    if (prevUrl === nextUrl) return false;
    try {
      const u1 = new URL(prevUrl);
      const u2 = new URL(nextUrl);
      u1.hash = '';
      u2.hash = '';
      u1.searchParams.delete('t');
      u2.searchParams.delete('t');
      u1.searchParams.delete('time_continue');
      u2.searchParams.delete('time_continue');
      return u1.origin !== u2.origin || u1.pathname !== u2.pathname || u1.search !== u2.search;
    } catch {
      return prevUrl !== nextUrl;
    }
  }

  function isTwitterUrl(urlStr) {
    try {
      const host = new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
      return host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com' || host.endsWith('.twitter.com');
    } catch {
      return false;
    }
  }

  function isRedditUrl(urlStr) {
    try {
      const host = new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
      return host === 'reddit.com' || host.endsWith('.reddit.com');
    } catch {
      return false;
    }
  }

  function isInstagramUrl(urlStr) {
    try {
      const host = new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
      return host === 'instagram.com' || host.endsWith('.instagram.com');
    } catch {
      return false;
    }
  }

  function isTikTokUrl(urlStr) {
    try {
      const host = new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
      return host === 'tiktok.com' || host.endsWith('.tiktok.com');
    } catch {
      return false;
    }
  }

  function isInstagramMediaRoute(urlStr) {
    try {
      const u = new URL(urlStr, location.origin);
      if (!isInstagramUrl(u.href)) return false;
      const p = u.pathname;
      return (
        /^\/(?:reel|reels|p|tv)\/[^/?#]+\/?$/i.test(p) ||
        /^\/stories\/[^/?#]+\/\d+\/?$/i.test(p)
      );
    } catch {
      return false;
    }
  }

  function normalizeInstagramMediaUrl(urlStr) {
    try {
      const u = new URL(urlStr, location.origin);
      u.hash = '';
      if (/^\/(?:reel|reels|p|tv)\/[^/?#]+\/?$/i.test(u.pathname)) {
        u.search = '';
      }
      return u.toString();
    } catch {
      return urlStr;
    }
  }

  function resolveEffectiveVideoPageUrl(video) {
    if (isYouTubeUrl(location.href) && !isYouTubeVideoRoute(location.href)) {
      try {
        const container = video?.closest?.(
          'ytd-video-preview, ytd-miniplayer, ytd-rich-item-renderer, ytd-video-renderer, ytd-grid-video-renderer, ytd-compact-video-renderer, ytd-playlist-video-renderer, a[href*="/watch"], a[href*="/shorts/"]'
        );
        if (container) {
          if (container.tagName === 'A' && container.href) return container.href;
          const link = container.querySelector('a[href*="/watch"], a[href*="/shorts/"]');
          if (link && link.href) return link.href;
        }
        const preview = video?.closest?.('#inline-preview-player, .ytp-inline-preview-ui');
        if (preview) {
          const previewHost = document.querySelector('ytd-video-preview a[href*="/watch"], ytd-video-preview a[href*="/shorts/"]');
          if (previewHost && previewHost.href) return previewHost.href;
          const hovered = document.querySelector('ytd-rich-item-renderer:hover a[href*="/watch"], ytd-video-renderer:hover a[href*="/watch"], ytd-grid-video-renderer:hover a[href*="/watch"]');
          if (hovered && hovered.href) return hovered.href;
        }
      } catch {
        // ignore
      }
    }
    if (isInstagramUrl(location.href)) {
      if (isInstagramMediaRoute(location.href)) {
        return normalizeInstagramMediaUrl(location.href);
      }
      try {
        const linkSelector = 'a[href*="/reel/"], a[href*="/reels/"], a[href*="/p/"], a[href*="/tv/"], a[href*="/stories/"]';
        const container = video?.closest?.('article, [role="dialog"], section');
        if (container && typeof container.querySelectorAll === 'function') {
          for (const a of container.querySelectorAll(linkSelector)) {
            const href = a?.href || a?.getAttribute?.('href') || '';
            if (href && isInstagramMediaRoute(href)) {
              return normalizeInstagramMediaUrl(href);
            }
          }
        }
        let node = video?.parentElement || null;
        for (let depth = 0; node && depth < 8; depth++, node = node.parentElement) {
          if (typeof node.querySelectorAll === 'function') {
            for (const a of node.querySelectorAll(linkSelector)) {
              const href = a?.href || a?.getAttribute?.('href') || '';
              if (href && isInstagramMediaRoute(href)) {
                return normalizeInstagramMediaUrl(href);
              }
            }
          }
        }
      } catch {
        // ignore
      }
    }
    if (isTikTokUrl(location.href) && !/\/@[^/?#]+\/video\/\d+/i.test(location.pathname)) {
      try {
        const ttSelector = 'a[href*="/video/"]';
        const container = video?.closest?.('article, [data-e2e="recommend-list-item-container"], [data-e2e="user-post-item"], div[class*="DivItemContainer"]');
        if (container && typeof container.querySelector === 'function') {
          const link = container.querySelector(ttSelector);
          if (link && link.href && /\/video\/\d+/i.test(link.href)) return link.href;
        }
        let node = video?.parentElement || null;
        for (let depth = 0; node && depth < 8; depth++, node = node.parentElement) {
          if (typeof node.querySelector === 'function') {
            const link = node.querySelector(ttSelector);
            if (link && link.href && /\/video\/\d+/i.test(link.href)) return link.href;
          }
        }
      } catch {
        // ignore
      }
    }
    if (isTwitterUrl(location.href) && !/\/status\/\d+/i.test(location.pathname)) {
      try {
        const article = video?.closest?.('article');
        const statusLink = article?.querySelector?.('a[href*="/status/"]');
        if (statusLink && statusLink.href) return statusLink.href;
      } catch {
        // ignore
      }
    }
    if (isRedditUrl(location.href) && !/\/comments\//i.test(location.pathname)) {
      try {
        const rootHost = video?.getRootNode?.()?.host || null;
        const post = video?.closest?.('shreddit-post, [data-permalink], article') || rootHost?.closest?.('shreddit-post, [data-permalink], article');
        const permalink = post?.getAttribute?.('permalink') || post?.getAttribute?.('data-permalink');
        if (permalink) return new URL(permalink, location.origin).toString();
        const link = post?.querySelector?.('a[href*="/comments/"]');
        if (link && link.href) return link.href;
      } catch {
        // ignore
      }
    }
    return location.href;
  }

  function getYouTubeVideoId(urlStr) {
    try {
      const u = new URL(urlStr);
      const host = u.hostname.toLowerCase();
      if (host === 'youtu.be' || host.endsWith('.youtu.be')) {
        return u.pathname.split('/').filter(Boolean)[0] || null;
      }
      if (!host.includes('youtube.com')) return null;
      const p = u.pathname;
      if (p === '/watch' || p.startsWith('/watch/')) {
        return u.searchParams.get('v') || null;
      }
      const parts = p.split('/').filter(Boolean);
      if (parts.length >= 2 && ['shorts', 'live', 'embed', 'clip'].includes(parts[0].toLowerCase())) {
        return parts[1];
      }
      return null;
    } catch {
      return null;
    }
  }

  function extractBalancedJsonObject(str, startBraceIdx) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = startBraceIdx; i < str.length; i++) {
      const ch = str[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          return str.slice(startBraceIdx, i + 1);
        }
      }
    }
    return null;
  }

  function buildQualitiesFromYtPlayerResponse(pr, pageUrl) {
    const streaming = pr?.streamingData;
    const details = pr?.videoDetails;
    if (!streaming || !details) return null;

    const duration = Number(details.lengthSeconds || 0);
    const title = stripEmojis(details.title || '') || cleanDocumentTitle();
    const progFormats = Array.isArray(streaming.formats) ? streaming.formats : [];
    const adaptiveFormats = Array.isArray(streaming.adaptiveFormats) ? streaming.adaptiveFormats : [];

    if (!progFormats.length && !adaptiveFormats.length) return null;

    let bestAudioBytes = 0;
    let bestM4aBytes = 0;
    for (const f of adaptiveFormats) {
      const mime = String(f.mimeType || '').toLowerCase();
      if (!mime.startsWith('audio/')) continue;
      const bytes =
        Number(f.contentLength || 0) ||
        (duration > 0 && (f.averageBitrate || f.bitrate)
          ? Math.round((Number(f.averageBitrate || f.bitrate) / 8) * duration)
          : 0);
      if (bytes > bestAudioBytes) bestAudioBytes = bytes;
      if (mime.includes('audio/mp4') && bytes > bestM4aBytes) bestM4aBytes = bytes;
    }
    const mp3EstBytes = duration > 0 ? Math.round((320000 / 8) * duration) : bestAudioBytes;

    const tiers = new Map(); // height -> { height, fps, ext, estimatedSize, isProg }
    const considerFormat = (f, isProg) => {
      const mime = String(f.mimeType || '').toLowerCase();
      const h = Number(f.height || 0);
      if (h <= 0 || mime.startsWith('audio/')) return;

      let tierH = 0;
      if (h >= 2160) tierH = 2160;
      else if (h >= 1440) tierH = 1440;
      else if (h >= 1080) tierH = 1080;
      else if (h >= 720) tierH = 720;
      else if (h >= 480) tierH = 480;
      else if (h >= 360) tierH = 360;
      else if (h >= 240) tierH = 240;
      else return;

      const rawSize =
        Number(f.contentLength || 0) ||
        (duration > 0 && (f.averageBitrate || f.bitrate)
          ? Math.round((Number(f.averageBitrate || f.bitrate) / 8) * duration)
          : 0);
      const totalEst = rawSize > 0 ? rawSize + (isProg ? 0 : bestAudioBytes) : 0;
      const fps = Number(f.fps || 30);
      const isMp4 = mime.includes('mp4');

      const prev = tiers.get(tierH);
      if (
        !prev ||
        (isMp4 && !prev.isMp4) ||
        (isMp4 === prev.isMp4 && fps > prev.fps) ||
        (isMp4 === prev.isMp4 && fps === prev.fps && totalEst > prev.estimatedSize)
      ) {
        tiers.set(tierH, {
          height: tierH,
          fps,
          ext: 'mp4',
          isMp4,
          estimatedSize: totalEst
        });
      }
    };

    for (const f of progFormats) considerFormat(f, true);
    for (const f of adaptiveFormats) considerFormat(f, false);

    if (!tiers.size) return null;

    const orderedHeights = [2160, 1440, 1080, 720, 480, 360, 240].filter((h) => tiers.has(h));
    const topTier = tiers.get(orderedHeights[0]);
    const labelByHeight = {
      2160: '2160p 4K Ultra HD (MP4)',
      1440: '1440p 2K QHD (MP4)',
      1080: '1080p Full HD (MP4)',
      720: '720p HD (MP4)',
      480: '480p SD (MP4)',
      360: '360p (MP4)',
      240: '240p (MP4)'
    };

    const qualities = [
      {
        id: 'best',
        formatId: 'best',
        label: 'En Yüksek Kalite (Otomatik)',
        height: topTier.height,
        fps: topTier.fps,
        ext: 'mp4',
        estimatedSize: topTier.estimatedSize,
        audioOnly: false,
        needsMux: true
      }
    ];

    for (const h of orderedHeights) {
      const t = tiers.get(h);
      qualities.push({
        id: `${h}p`,
        formatId: `${h}p`,
        label: labelByHeight[h] || `${h}p (MP4)`,
        height: h,
        fps: t.fps,
        ext: 'mp4',
        estimatedSize: t.estimatedSize,
        audioOnly: false,
        needsMux: h >= 1080
      });
    }

    qualities.push({
      id: 'audio-mp3',
      formatId: 'audio-mp3',
      label: 'Sadece Ses (MP3 - 320kbps)',
      ext: 'mp3',
      estimatedSize: mp3EstBytes,
      audioOnly: true,
      needsMux: false
    });

    qualities.push({
      id: 'audio-m4a',
      formatId: 'audio-m4a',
      label: 'Sadece Ses (M4A)',
      ext: 'm4a',
      estimatedSize: bestM4aBytes || bestAudioBytes,
      audioOnly: true,
      needsMux: false
    });

    return {
      ok: true,
      type: 'media',
      isMedia: true,
      url: pageUrl,
      webpageUrl: pageUrl,
      title,
      duration,
      extractor: 'youtube',
      category: 'Video',
      qualities,
      formats: qualities,
      source: 'instant-dom'
    };
  }

  function extractYouTubeInstantProbe(pageUrl) {
    if (!isYouTubeUrl(pageUrl)) return null;
    const expectedId = getYouTubeVideoId(pageUrl);
    if (!expectedId) return null;

    const cached = instantProbeCache.get(pageUrl);
    if (cached) return cached;

    try {
      const scripts = document.querySelectorAll('script:not([src])');
      const markerRe = /(?:var\s+|window\s*\[\s*['"]|window\.)?ytInitialPlayerResponse\s*(?:['"]\s*\])?\s*=\s*\{/;
      for (const s of scripts) {
        const text = s.textContent;
        if (!text || text.indexOf('ytInitialPlayerResponse') === -1) continue;
        const m = markerRe.exec(text);
        if (!m) continue;
        const braceIdx = m.index + m[0].length - 1;
        const jsonStr = extractBalancedJsonObject(text, braceIdx);
        if (!jsonStr) continue;
        const parsed = JSON.parse(jsonStr);
        if (parsed?.videoDetails?.videoId !== expectedId) continue;
        const built = buildQualitiesFromYtPlayerResponse(parsed, pageUrl);
        if (built) {
          setInstantProbeCache(pageUrl, built);
          return built;
        }
      }
    } catch {
      // ignore DOM parse issues; background probe handles fallback
    }
    return null;
  }

  function cleanDocumentTitle() {
    let title = (document.title || '').trim();
    if (isYouTubeUrl(location.href)) {
      title = title.replace(/\s*-\s*YouTube$/i, '').replace(/^\(\d+\)\s*/, '').trim();
    }
    return title || 'Siphra Video';
  }

  function formatBytes(bytes) {
    if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let val = bytes;
    let idx = 0;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
  }

  function formatDuration(seconds) {
    if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '';
    const s = Math.floor(seconds);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h > 0) {
      return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
    }
    return `${m}:${String(sec).padStart(2, '0')}`;
  }

  function extractExtFromUrl(urlStr) {
    try {
      const p = new URL(urlStr).pathname.toLowerCase();
      const match = p.match(/\.([a-z0-9]{2,5})$/);
      return match ? match[1] : '';
    } catch {
      return '';
    }
  }

  function truncateMiddle(str, maxLen = 32) {
    if (!str || str.length <= maxLen) return str || '';
    const half = Math.floor((maxLen - 3) / 2);
    return str.slice(0, half) + '...' + str.slice(str.length - half);
  }

  function isDirectHttpUrl(urlStr) {
    return typeof urlStr === 'string' && /^https?:\/\//i.test(urlStr);
  }

  function isPrivateIpv4(host) {
    const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return false;
    const a = Number(m[1]);
    const b = Number(m[2]);
    const c = Number(m[3]);
    const d = Number(m[4]);
    if (a > 255 || b > 255 || c > 255 || d > 255) return false;
    if (a === 127) return true;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 0) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  function isPrivateOrLocalHostUrl(urlStr) {
    if (!urlStr || typeof urlStr !== 'string') return true;
    try {
      const u = new URL(urlStr, location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return true;
      const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
      if (!host) return true;
      if (
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        host.endsWith('.localdomain')
      ) {
        return true;
      }
      if (isPrivateIpv4(host)) return true;
      if (/^(0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(host)) return true;
      if (host.includes(':')) {
        if (host === '::1' || host === '::' || host === '0:0:0:0:0:0:0:1' || host === '0:0:0:0:0:0:0:0') {
          return true;
        }
        const v4Mapped = host.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i);
        if (v4Mapped && isPrivateIpv4(v4Mapped[1])) return true;
        const v4MappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
        if (v4MappedHex) {
          const hi = parseInt(v4MappedHex[1], 16);
          const lo = parseInt(v4MappedHex[2], 16);
          const ip = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          if (isPrivateIpv4(ip)) return true;
        }
        if (/^f[cd][0-9a-f]{0,2}:/i.test(host)) return true;
        if (/^fe[89ab][0-9a-f]?:/i.test(host)) return true;
      }
      return false;
    } catch {
      return true;
    }
  }

  function normalizeMediaUrl(urlStr) {
    try {
      const u = new URL(urlStr, location.href);
      u.hash = '';
      return u.toString();
    } catch {
      return String(urlStr || '');
    }
  }

  function getVideoDirectSources(video) {
    const urls = [];
    const seen = new Set();
    const pushUrl = (u) => {
      if (!isDirectHttpUrl(u)) return;
      const abs = normalizeMediaUrl(u);
      if (seen.has(abs)) return;
      seen.add(abs);
      urls.push(abs);
    };
    pushUrl(video.currentSrc);
    pushUrl(video.src);
    try {
      const sources = video.querySelectorAll('source');
      for (const srcEl of sources) {
        pushUrl(srcEl.src || srcEl.getAttribute('src'));
      }
    } catch {
      // ignore
    }
    return urls;
  }

  function collectOtherVideoDirectUrls(targetVideo) {
    const otherUrls = new Set();
    const allVideos = collectDocumentVideos();
    for (const v of allVideos) {
      if (v === targetVideo) continue;
      for (const src of getVideoDirectSources(v)) {
        otherUrls.add(normalizeMediaUrl(src));
      }
    }
    return otherUrls;
  }

  function selectStreamsForVideo(video, allStreams) {
    const streams = Array.isArray(allStreams) ? allStreams : [];
    const directSources = getVideoDirectSources(video);
    const directNormSet = new Set(directSources.map(normalizeMediaUrl));
    const otherVideoUrls = collectOtherVideoDirectUrls(video);
    const videoMediaId = video?.dataset?.streamId || video?.dataset?.mediaId || video?.id || '';

    const exactMatched = [];
    const unclaimed = [];
    for (const st of streams) {
      if (!st || !st.url) continue;
      const norm = normalizeMediaUrl(st.url);
      if (directNormSet.has(norm) || (videoMediaId && st.mediaId && st.mediaId === videoMediaId)) {
        exactMatched.push(st);
      } else if (!otherVideoUrls.has(norm)) {
        unclaimed.push(st);
      }
    }

    const prioritizedUnclaimed = [
      ...unclaimed.filter((st) => st.streamType !== 'audio'),
      ...unclaimed.filter((st) => st.streamType === 'audio')
    ];
    const orderedStreams = directSources.length > 0 ? exactMatched : prioritizedUnclaimed;
    const primaryStream = orderedStreams[0] || null;
    const primaryUrl = primaryStream?.url || directSources[0] || '';
    return {
      directSources,
      exactMatched,
      unclaimed,
      orderedStreams,
      primaryStream,
      primaryUrl
    };
  }

  function stripEmojis(text) {
    if (!text) return '';
    return String(text)
      .replace(/[\p{Extended_Pictographic}\u{2600}-\u{27BF}\uFE0F]/gu, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  function qualityTierBadge(q) {
    const id = String(q.id || q.quality || '').toLowerCase();
    const h = Number(q.height || 0);
    if (q.audioOnly || id.includes('mp3')) return { tag: 'MP3', cls: 'audio' };
    if (id.includes('m4a')) return { tag: 'M4A', cls: 'audio' };
    if (h >= 2160 || id.includes('2160')) return { tag: '4K', cls: 'ultra' };
    if (h >= 1440 || id.includes('1440')) return { tag: '2K', cls: 'ultra' };
    if (h >= 720 || id.includes('1080') || id.includes('720')) return { tag: 'HD', cls: 'hd' };
    if (h > 0 || id.includes('480') || id.includes('360')) return { tag: 'SD', cls: 'sd' };
    if (id === 'best') return { tag: 'MAX', cls: 'ultra' };
    return { tag: (q.ext || 'MP4').toUpperCase().slice(0, 4), cls: 'hd' };
  }

  // ---------------------------------------------------------------------------
  // Shadow DOM Root & Commercial Obsidian/Zinc Styles
  // ---------------------------------------------------------------------------
  const OVERLAY_CSS = `
    :host {
      all: initial;
      font-family: "Segoe UI Variable", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    }

    *, *::before, *::after {
      box-sizing: border-box;
      font-family: "Segoe UI Variable", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    }

    .siphra-layer {
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 2147483647;
    }

    .siphra-widget {
      position: fixed;
      pointer-events: auto;
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      transition: opacity 140ms cubic-bezier(0.16, 1, 0.3, 1), transform 140ms cubic-bezier(0.16, 1, 0.3, 1);
      opacity: 0;
      transform: translateY(-3px);
      user-select: none;
    }

    .siphra-widget.is-visible {
      opacity: 1;
      transform: translateY(0);
    }

    .siphra-widget.is-hidden-idle {
      opacity: 0;
      pointer-events: none;
      transform: translateY(-3px);
    }

    .siphra-widget.is-dragging {
      transition: none;
    }

    .siphra-pill {
      display: flex;
      align-items: center;
      height: 28px;
      padding: 0 3px;
      border-radius: 14px;
      border: 1px solid rgba(255,255,255,0.08);
      background: rgba(8,9,13,.88);
      backdrop-filter: blur(10px);
      box-shadow: 0 2px 10px #0004;
      touch-action: none;
    }
    .siphra-pill button {
      background: transparent;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 0;
      height: 24px;
      border: none;
      color: #ECEEF3;
      cursor: pointer;
      border-radius: 12px;
    }
    .siphra-pill .siphra-main-btn { gap: 5px; font-size: 12px; font-weight: 600; }
    .siphra-pill .siphra-grip-btn, .siphra-pill .siphra-close-btn {
      width: 18px;
      opacity: 0;
      pointer-events: none;
      transition: opacity 120ms;
    }
    .siphra-pill .siphra-grip-btn { cursor: grab; }
    .siphra-widget:is(:hover,:focus-within,.is-open,.is-dragging) .siphra-pill button {
      opacity: 1;
      pointer-events: auto;
    }
    .siphra-pill button:hover { color: #8FD3E8; }
    .siphra-mark, .siphra-caret { display: flex; }
    .siphra-caret { color: #8FD3E8; }
    .is-open .siphra-caret { transform: rotate(180deg); }
    button:focus-visible { outline: 1px solid #8FD3E8; outline-offset: -1px; }
    .siphra-dropdown > * { flex-shrink: 0; }

    .siphra-dropdown {
      position: absolute;
      right: 0;
      top: calc(100% + 6px);
      width: 264px;
      max-width: calc(100vw - 16px);
      max-height: min(380px, calc(100vh - 64px));
      overflow-y: auto;
      border-radius: 8px;
      background: #0E1017;
      border: 1px solid rgba(255,255,255,0.08);
      box-shadow: 0 16px 40px rgba(0, 0, 0, 0.65);
      color: #ECEEF3;
      padding: 6px;
      display: none;
      flex-direction: column;
      gap: 2px;
    }

    .siphra-dropdown.is-open {
      display: flex;
      animation: siphra-drop-in 120ms cubic-bezier(0.16, 1, 0.3, 1);
    }

    .siphra-dropdown.is-above {
      top: auto;
      bottom: calc(100% + 6px);
      right: 0;
      margin-top: 0;
    }

    .siphra-dropdown.is-left-aligned {
      right: auto;
      left: 0;
    }

    @keyframes siphra-drop-in {
      from { opacity: 0; transform: translateY(-4px) scale(0.985); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }

    .siphra-dropdown::-webkit-scrollbar {
      width: 5px;
    }
    .siphra-dropdown::-webkit-scrollbar-thumb {
      background: rgba(255, 255, 255, 0.14);
      border-radius: 99px;
    }

    .siphra-drop-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 4px 6px 6px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.07);
      margin-bottom: 3px;
    }

    .siphra-drop-title {
      font-size: 11.5px;
      font-weight: 500;
      color: #ECEEF3;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      flex: 1;
    }

    .siphra-drop-duration {
      font-family: "Cascadia Mono", "JetBrains Mono", Consolas, ui-monospace, monospace;
      font-variant-numeric: tabular-nums;
      font-size: 10.5px;
      color: #8B92A5;
      flex-shrink: 0;
    }

    .siphra-status-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 10.5px;
      font-weight: 500;
      color: #8B92A5;
      white-space: nowrap;
      flex-shrink: 0;
    }

    .siphra-status-dot {
      width: 6px;
      height: 6px;
      border-radius: 999px;
      flex-shrink: 0;
    }

    .siphra-status-pill.is-online .siphra-status-dot { background: #10B981; }
    .siphra-status-pill.is-online { color: #10B981; }

    .siphra-status-pill.is-offline .siphra-status-dot { background: #F59E0B; }
    .siphra-status-pill.is-offline { color: #F59E0B; }

    .siphra-status-pill.is-probing .siphra-status-dot { background: #8FD3E8; }
    .siphra-status-pill.is-probing { color: #8FD3E8; }

    .siphra-section-label {
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #8B92A5;
      padding: 4px 6px 2px;
    }

    .siphra-item-btn {
      appearance: none;
      width: 100%;
      border: 1px solid transparent;
      background: transparent;
      color: #ECEEF3;
      border-radius: 6px;
      padding: 6px 7px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      cursor: pointer;
      text-align: left;
      transition: background 120ms ease, border-color 120ms ease;
    }

    .siphra-item-btn:hover {
      background: #141720;
      border-color: rgba(255, 255, 255, 0.08);
    }

    .siphra-item-btn.is-primary {
      background: rgba(143, 211, 232, 0.12);
      border-color: rgba(143, 211, 232, 0.25);
    }

    .siphra-item-btn.is-primary:hover {
      background: rgba(143, 211, 232, 0.2);
      border-color: rgba(143, 211, 232, 0.45);
    }

    .siphra-widget.is-starting .siphra-pill {
      border-color: rgba(16, 185, 129, 0.55);
      box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.18), 0 8px 24px rgba(0, 0, 0, 0.52);
    }

    .siphra-item-left {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
      flex: 1;
    }

    .siphra-item-label {
      font-size: 12px;
      font-weight: 500;
      color: #ECEEF3;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .siphra-item-sub {
      font-family: "Cascadia Mono", "JetBrains Mono", Consolas, ui-monospace, monospace;
      font-variant-numeric: tabular-nums;
      font-size: 10.5px;
      color: #8B92A5;
      white-space: nowrap;
      flex-shrink: 0;
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }

    .siphra-badge-tag {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 34px;
      height: 18px;
      padding: 0 5px;
      border-radius: 4px;
      font-family: "Cascadia Mono", "JetBrains Mono", Consolas, ui-monospace, monospace;
      font-size: 9.5px;
      font-weight: 600;
      letter-spacing: 0.02em;
      text-transform: uppercase;
      flex-shrink: 0;
      background: #141720;
      color: #8FD3E8;
      border: 1px solid rgba(255,255,255,0.08);
    }

    .siphra-footer-sep {
      height: 1px;
      background: rgba(255, 255, 255, 0.07);
      margin: 4px 2px 2px;
    }

    .siphra-footer-btn {
      appearance: none;
      width: 100%;
      border: 1px solid rgba(255,255,255,0.08);
      background: #08090D;
      color: #8B92A5;
      border-radius: 6px;
      padding: 6px 8px;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
    }

    .siphra-footer-btn:hover {
      background: #141720;
      color: #ECEEF3;
      border-color: rgba(255, 255, 255, 0.16);
    }

    .siphra-footer-actions {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .siphra-exclude-btn {
      appearance: none;
      width: 100%;
      border: 1px solid transparent;
      background: transparent;
      color: #8B92A5;
      border-radius: 6px;
      padding: 5px 8px;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
    }

    .siphra-exclude-btn:hover {
      background: rgba(239, 68, 68, 0.1);
      color: #FCA5A5;
      border-color: rgba(239, 68, 68, 0.25);
    }

    .siphra-note {
      font-size: 10.5px;
      color: #8B92A5;
      padding: 5px 6px 2px;
      line-height: 1.35;
    }

    .siphra-toast-wrap {
      position: fixed;
      top: 16px;
      right: 16px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      pointer-events: none;
      z-index: 2147483647;
    }

    .siphra-toast {
      pointer-events: auto;
      max-width: 360px;
      padding: 10px 12px;
      border-radius: 8px;
      background: #0E1017;
      border: 1px solid rgba(255,255,255,0.08);
      box-shadow: 0 14px 34px rgba(0, 0, 0, 0.6);
      color: #ECEEF3;
      font-size: 12px;
      font-weight: 500;
      line-height: 1.4;
      display: flex;
      align-items: flex-start;
      gap: 8px;
      animation: siphra-toast-in 140ms cubic-bezier(0.16, 1, 0.3, 1);
    }

    .siphra-toast-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      margin-top: 1px;
      flex-shrink: 0;
      color: #10B981;
    }

    .siphra-toast.is-error {
      border-color: rgba(245, 158, 11, 0.4);
    }

    .siphra-toast.is-error .siphra-toast-icon {
      color: #F59E0B;
    }

    @keyframes siphra-toast-in {
      from { opacity: 0; transform: translateY(-6px) scale(0.98); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }
  `;

  function ensureShadowHost() {
    if (hostEl && hostEl.isConnected && shadowRoot) return true;
    const mountParent = document.documentElement || document.body;
    if (!mountParent) return false;

    const existing = document.getElementById('siphra-overlay-root');
    if (existing && existing !== hostEl) {
      existing.remove();
    }

    hostEl = document.createElement('div');
    hostEl.id = 'siphra-overlay-root';
    hostEl.style.setProperty('position', 'fixed', 'important');
    hostEl.style.setProperty('top', '0', 'important');
    hostEl.style.setProperty('left', '0', 'important');
    hostEl.style.setProperty('width', '0', 'important');
    hostEl.style.setProperty('height', '0', 'important');
    hostEl.style.setProperty('z-index', '2147483647', 'important');
    hostEl.style.setProperty('pointer-events', 'none', 'important');
    hostEl.style.setProperty('display', 'block', 'important');
    hostEl.style.setProperty('overflow', 'visible', 'important');

    shadowRoot = hostEl.attachShadow({ mode: 'closed' });

    const styleEl = document.createElement('style');
    styleEl.textContent = OVERLAY_CSS;
    shadowRoot.appendChild(styleEl);

    overlayLayer = document.createElement('div');
    overlayLayer.className = 'siphra-layer';
    if (isPageFullscreen()) overlayLayer.style.display = 'none';
    shadowRoot.appendChild(overlayLayer);

    toastContainer = document.createElement('div');
    toastContainer.className = 'siphra-toast-wrap';
    shadowRoot.appendChild(toastContainer);

    mountParent.appendChild(hostEl);
    return true;
  }

  function showToast(message, isError = false) {
    if (!ensureShadowHost()) return;
    const toast = document.createElement('div');
    toast.className = 'siphra-toast' + (isError ? ' is-error' : '');

    const iconWrap = document.createElement('span');
    iconWrap.className = 'siphra-toast-icon';
    iconWrap.appendChild(createIconSvg(isError ? 'alert' : 'check', 15));

    const msgSpan = document.createElement('span');
    msgSpan.textContent = stripEmojis(message);

    toast.appendChild(iconWrap);
    toast.appendChild(msgSpan);
    toastContainer.appendChild(toast);

    setTimeout(() => {
      toast.style.transition = 'opacity 180ms ease, transform 180ms ease';
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(-4px)';
      setTimeout(() => toast.remove(), 200);
    }, 4200);
  }

  // ---------------------------------------------------------------------------
  // Video Visibility & Geometry Checks
  // ---------------------------------------------------------------------------
  function isPageFullscreen() {
    return Boolean(
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement
    );
  }

  function isVideoEligible(video, precomputedRect = null) {
    if (!overlayEnabled || siteExcluded) return false;
    if (!video || !video.isConnected) return false;
    if (dismissedVideos.has(video)) return false;
    if (isPageFullscreen()) return false;

    // Ignore inactive Shorts renderers; allow inline hover previews when they resolve to a real watch/shorts URL
    if (isYouTubeUrl(location.href)) {
      try {
        if (video.closest('ytd-reel-video-renderer:not([is-active])')) {
          return false;
        }
      } catch {
        // ignore
      }
    }

    const rect = precomputedRect || video.getBoundingClientRect();
    if (rect.width < MIN_WIDTH || rect.height < MIN_HEIGHT) return false;

    const visLeft = Math.max(0, rect.left);
    const visRight = Math.min(window.innerWidth, rect.right);
    const visTop = Math.max(0, rect.top);
    const visBottom = Math.min(window.innerHeight, rect.bottom);
    if (visRight - visLeft < 120 || visBottom - visTop < 80) {
      return false;
    }

    if (typeof video.checkVisibility === 'function') {
      try {
        if (!video.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
          return false;
        }
      } catch {
        // ignore
      }
    }

    let style;
    try {
      style = getComputedStyle(video);
    } catch {
      return false;
    }
    if (
      style.visibility === 'hidden' ||
      style.display === 'none' ||
      parseFloat(style.opacity || '1') <= 0.02
    ) {
      return false;
    }

    if (isYouTubeUrl(location.href)) {
      return isYouTubeVideoRoute(resolveEffectiveVideoPageUrl(video));
    }

    return (
      video.readyState >= 1 ||
      Boolean(video.currentSrc) ||
      Boolean(video.src) ||
      Boolean(video.srcObject) ||
      isSupportedMediaSite(location.href)
    );
  }

  function isPointOverRect(x, y, rect, margin = 12) {
    return (
      x >= rect.left - margin &&
      x <= rect.right + margin &&
      y >= rect.top - margin &&
      y <= rect.bottom + margin
    );
  }

  // ---------------------------------------------------------------------------
  // Widget Creation, Quality Picker Dropdown & Actions
  // ---------------------------------------------------------------------------
  function buildDefaultYouTubePresets() {
    return [
      { id: '1080p', quality: '1080p', formatId: '1080p', label: '1080p Full HD (MP4)', badge: 'HD', badgeCls: 'hd', audioOnly: false, primary: true },
      { id: '720p', quality: '720p', formatId: '720p', label: '720p HD (MP4)', badge: 'HD', badgeCls: 'hd', audioOnly: false },
      { id: '2160p', quality: '2160p', formatId: '2160p', label: '4K 2160p Ultra HD (MP4)', badge: '4K', badgeCls: 'ultra', audioOnly: false },
      { id: '480p', quality: '480p', formatId: '480p', label: '480p SD (MP4)', badge: 'SD', badgeCls: 'sd', audioOnly: false },
      { id: 'audio-mp3', quality: 'audio-mp3', formatId: 'audio-mp3', label: t('audioMp3'), badge: 'MP3', badgeCls: 'audio', audioOnly: true }
    ];
  }

  function buildDefaultSitePresets() {
    return [
      { id: 'best', quality: 'best', formatId: 'best', label: t('bestQuality'), badge: 'HD', badgeCls: 'hd', audioOnly: false, primary: true },
      { id: 'audio-mp3', quality: 'audio-mp3', formatId: 'audio-mp3', label: t('audioMp3'), badge: 'MP3', badgeCls: 'audio', audioOnly: true }
    ];
  }

  function normalizeProbedQualities(probeRes) {
    const raw = Array.isArray(probeRes?.qualities)
      ? probeRes.qualities
      : Array.isArray(probeRes?.formats)
        ? probeRes.formats
        : [];
    if (!raw.length) return [];

    const has1080 = raw.some((q) => (q.id || q.formatId) === '1080p');
    const hasBest = raw.some((q) => (q.id || q.formatId) === 'best');

    return raw.map((q, idx) => {
      const id = q.id || q.formatId || 'best';
      const sizeBytes = q.filesize || q.estimatedSize || 0;
      const sizeText = sizeBytes ? (q.filesize ? '' : '~') + formatBytes(sizeBytes) : '';
      const fpsText = q.fps && q.fps >= 50 ? `${q.fps}fps` : '';
      const tier = qualityTierBadge(q);
      const cleanLabel = localizeQualityLabel(q.label || id, id);
      const isPrimary = has1080 ? id === '1080p' : (hasBest ? id === 'best' : idx === 0);

      return {
        id,
        quality: id,
        formatId: q.formatId || id,
        label: cleanLabel || id,
        badge: tier.tag,
        badgeCls: tier.cls,
        sizeText,
        fpsText,
        audioOnly: Boolean(q.audioOnly),
        primary: isPrimary
      };
    });
  }

  async function triggerDownload(opts) {
    checkUrlChange();
    const isAudio = Boolean(opts.audioOnly);
    const category = opts.category || (isAudio ? 'Music' : 'Video');
    const activeEntry = openDropdownVideo ? trackedVideos.get(openDropdownVideo) : null;

    // 0ms instant menu response & active downloading visual pulse
    closeDropdown();
    showToast(t('startingToast'));
    if (activeEntry && activeEntry.widget) {
      activeEntry.widget.classList.add('is-starting');
      setTimeout(() => activeEntry.widget.classList.remove('is-starting'), 1200);
    }

    const payload = {
      type: 'SIPHRA_DOWNLOAD',
      url: opts.url,
      pageUrl: opts.pageUrl || location.href,
      title: opts.title || cleanDocumentTitle(),
      filename: opts.filename || undefined,
      quality: opts.quality || undefined,
      formatId: opts.formatId || undefined,
      capturedStreamUrl: opts.capturedStreamUrl || undefined,
      audioOnly: isAudio,
      category,
      headers: opts.headers || undefined,
      userInitiated: true,
      source: 'extension-overlay'
    };

    const res = await sendRuntimeMessage(payload);
    if (!res || !res.ok) {
      const errText = stripEmojis(res?.error || t('errConn'));
      showToast(t('sendFailToast', errText), true);
    }
  }

  function openInSiphraApp(targetUrl) {
    const dest = `${SIPHRA_UI_BASE}/?add=${encodeURIComponent(targetUrl)}`;
    closeDropdown();
    if (api?.runtime?.sendMessage) {
      sendRuntimeMessage({ type: 'SIPHRA_OPEN_APP', addUrl: targetUrl, url: dest }).then((res) => {
        if (!res || !res.ok) {
          window.open(dest, '_blank', 'noopener');
        }
      });
    } else {
      window.open(dest, '_blank', 'noopener');
    }
  }

  function qualityRow(entry, item, onClick) {
    const key = item.tooltip || item.id || item.formatId;
    let btn = entry.rows.get(key);
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      const left = document.createElement('span');
      left.className = 'siphra-item-left';
      const label = document.createElement('span');
      label.className = 'siphra-item-label';
      left.append(document.createElement('span'), label);
      const sub = document.createElement('span');
      sub.className = 'siphra-item-sub';
      btn.append(left, sub);
      entry.rows.set(key, btn);
    }
    const [left, sub] = btn.children;
    const [tag, label] = left.children;
    btn.className = 'siphra-item-btn' + (item.primary ? ' is-primary' : '');
    tag.className = 'siphra-badge-tag ' + (item.badgeCls || 'hd');
    tag.textContent = item.badge || 'MP4';
    label.textContent = item.label;
    label.title = item.tooltip || '';
    sub.textContent = [item.fpsText, item.sizeText].filter(Boolean).join(' ');
    btn.onclick = (event) => {
      event.stopPropagation();
      onClick();
    };
    return btn;
  }

  function renderDropdownContent(entry, state) {
    entry.lastDropdownState = state;
    const next = [];
    const add = node => {
      if (!next.includes(node)) next.push(node);
    };

    const effectivePageUrl = resolveEffectiveVideoPageUrl(entry.video);
    const isSupportedSite = isSupportedMediaSite(effectivePageUrl);
    const titleText = stripEmojis(state.probeData?.title || cleanDocumentTitle());
    const durationText = state.probeData?.duration ? formatDuration(state.probeData.duration) : '';

    // Header
    const header = document.createElement('div');
    header.className = 'siphra-drop-header';

    const titleEl = document.createElement('div');
    titleEl.className = 'siphra-drop-title';
    titleEl.textContent = titleText;
    titleEl.title = titleText;
    header.appendChild(titleEl);

    if (durationText) {
      const durEl = document.createElement('span');
      durEl.className = 'siphra-drop-duration';
      durEl.textContent = durationText;
      header.appendChild(durEl);
    }

    const statusPill = document.createElement('span');
    const statusDot = document.createElement('span');
    statusDot.className = 'siphra-status-dot';
    const statusLabel = document.createElement('span');

    if (state.loading) {
      statusPill.className = 'siphra-status-pill is-probing';
      statusLabel.textContent = t('probing');
    } else if (state.online === false) {
      statusPill.className = 'siphra-status-pill is-offline';
      statusLabel.textContent = t('offline');
    } else {
      statusPill.className = 'siphra-status-pill is-online';
      statusLabel.textContent = t('ready');
    }

    statusPill.appendChild(statusDot);
    statusPill.appendChild(statusLabel);
    header.appendChild(statusPill);
    add(header);

    const probedList =
      state.probeData && state.probeData.isMedia !== false
        ? normalizeProbedQualities(state.probeData)
        : [];

    // 1. YouTube / Supported Video Sites (Instagram, Twitch, Kick, X/Twitter, Reddit, TikTok, etc.)
    if (isSupportedSite) {
      const sec = document.createElement('div');
      sec.className = 'siphra-section-label';
      sec.textContent = probedList.length ? t('secQuality') : t('secQuick');
      add(sec);

      const items = probedList.length
        ? probedList
        : (isYouTubeUrl(effectivePageUrl) ? buildDefaultYouTubePresets() : buildDefaultSitePresets());
      const capturedSel = !isYouTubeUrl(effectivePageUrl) && Array.isArray(state.streams) && state.streams.length > 0
        ? selectStreamsForVideo(entry.video, state.streams)
        : null;
      const isAmbiguousBlobFeed = Boolean(
        capturedSel &&
        capturedSel.directSources.length === 0 &&
        collectDocumentVideos().size > 1
      );
      const primaryCaptured = isAmbiguousBlobFeed ? null : (capturedSel?.primaryStream || null);
      for (const item of items) {
        add(
          qualityRow(entry, item, () => {
            triggerDownload({
              url: effectivePageUrl,
              pageUrl: effectivePageUrl,
              title: state.probeData?.title || cleanDocumentTitle(),
              quality: item.quality,
              formatId: item.formatId,
              audioOnly: item.audioOnly,
              capturedStreamUrl: !item.audioOnly ? primaryCaptured?.url : undefined,
              headers: primaryCaptured?.headers || undefined
            });
          })
        );
      }

      // On Twitch, Kick, X/Twitter, etc., also expose captured live .m3u8/.mp4 streams for 1-click direct parallel HLS download
      if (!isYouTubeUrl(effectivePageUrl) && Array.isArray(state.streams) && state.streams.length > 0) {
        const selection = selectStreamsForVideo(entry.video, state.streams);
        const capturedStreams = selection.orderedStreams.length > 0 ? selection.orderedStreams : state.streams;
        const seenSupported = new Set();
        const extraRows = [];
        for (const st of capturedStreams) {
          if (!st?.url) continue;
          const normUrl = normalizeMediaUrl(st.url);
          if (seenSupported.has(normUrl)) continue;
          seenSupported.add(normUrl);
          if (extraRows.length >= 4) break;
          const rawKind = (st.streamType || extractExtFromUrl(st.url) || 'MP4').toUpperCase();
          const badge = rawKind === 'M3U8' ? 'HLS' : rawKind === 'MPD' ? 'DASH' : rawKind.slice(0, 4);
          const badgeCls = badge === 'HLS' ? 'hls' : badge === 'DASH' ? 'dash' : 'mp4';
          const fileTail = st.url.split('/').pop()?.split('?')[0] || st.url;
          const label = st.qualityHint
            ? `${st.qualityHint} · ${truncateMiddle(fileTail, 18)}`
            : truncateMiddle(fileTail, 26);
          extraRows.push({ st, badge, badgeCls, label });
        }
        if (extraRows.length > 0) {
          const streamSec = document.createElement('div');
          streamSec.className = 'siphra-section-label';
          streamSec.textContent = t('secStreams');
          add(streamSec);
          for (const row of extraRows) {
            add(
              qualityRow(entry,
                {
                  badge: row.badge,
                  badgeCls: row.badgeCls,
                  label: row.label,
                  tooltip: row.st.url,
                  sizeText: row.st.size ? formatBytes(row.st.size) : t('download')
                },
                () => {
                  triggerDownload({
                    url: row.st.url,
                    pageUrl: effectivePageUrl,
                    title: row.st.pageTitle || cleanDocumentTitle(),
                    headers: row.st.headers,
                    category: 'Video'
                  });
                }
              )
            );
          }
        }
      }
    } else {
      // 2. Generic / Third-Party Video Sites: Video-Matched Sniffed Streams + Direct <video src> + Page Probe
      const selection = selectStreamsForVideo(entry.video, state.streams);
      const sniffed = selection.orderedStreams;
      const directSources = selection.directSources;
      const seenUrls = new Set();

      if (probedList.length) {
        const sec = document.createElement('div');
        sec.className = 'siphra-section-label';
        sec.textContent = t('secQuality');
        add(sec);

        for (const item of probedList) {
          add(
            qualityRow(entry, item, () => {
              const targetUrl = state.probeTargetUrl || selection.primaryUrl || effectivePageUrl;
              const matchedStream = selection.orderedStreams.find((s) => s && s.url === targetUrl) || selection.primaryStream;
              triggerDownload({
                url: targetUrl,
                pageUrl: effectivePageUrl,
                title: state.probeData?.title || cleanDocumentTitle(),
                quality: item.quality,
                formatId: item.formatId,
                audioOnly: item.audioOnly,
                capturedStreamUrl: matchedStream?.url || undefined,
                headers: matchedStream?.headers || undefined
              });
            })
          );
        }
      }

      if (sniffed.length > 0 || directSources.length > 0) {
        const sec = document.createElement('div');
        sec.className = 'siphra-section-label';
        sec.textContent = t('secStreams');
        add(sec);

        for (const st of sniffed) {
          const normUrl = normalizeMediaUrl(st?.url);
          if (!st?.url || seenUrls.has(normUrl)) continue;
          seenUrls.add(normUrl);

          const rawKind = (st.streamType || extractExtFromUrl(st.url) || 'MP4').toUpperCase();
          const badge = rawKind === 'M3U8' ? 'HLS' : rawKind === 'MPD' ? 'DASH' : rawKind.slice(0, 4);
          const badgeCls = badge === 'HLS' ? 'hls' : badge === 'DASH' ? 'dash' : 'mp4';
          const fileTail = st.url.split('/').pop()?.split('?')[0] || st.url;
          const label = st.qualityHint
            ? `${st.qualityHint} · ${truncateMiddle(fileTail, 20)}`
            : truncateMiddle(fileTail, 28);

          add(
            qualityRow(entry,
              {
                badge,
                badgeCls,
                label,
                tooltip: st.url,
                sizeText: st.size ? formatBytes(st.size) : t('download'),
                primary: seenUrls.size === 1
              },
              () => {
                triggerDownload({
                  url: st.url,
                  pageUrl: resolveEffectiveVideoPageUrl(entry.video),
                  title: st.pageTitle || cleanDocumentTitle(),
                  headers: st.headers,
                  category: 'Video'
                });
              }
            )
          );
        }

        for (const srcUrl of directSources) {
          const normSrc = normalizeMediaUrl(srcUrl);
          if (seenUrls.has(normSrc)) continue;
          seenUrls.add(normSrc);

          const ext = (extractExtFromUrl(srcUrl) || 'MP4').toUpperCase().slice(0, 4);
          const fileTail = srcUrl.split('/').pop()?.split('?')[0] || 'video';

          add(
            qualityRow(entry,
              {
                badge: ext,
                badgeCls: 'mp4',
                label: truncateMiddle(fileTail, 28),
                tooltip: srcUrl,
                sizeText: state.probeData?.totalBytes ? formatBytes(state.probeData.totalBytes) : t('download'),
                primary: seenUrls.size === 1
              },
              () => {
                triggerDownload({
                  url: srcUrl,
                  pageUrl: resolveEffectiveVideoPageUrl(entry.video),
                  title: cleanDocumentTitle(),
                  category: 'Video'
                });
              }
            )
          );
        }
      }

      // Page URL fallback for yt-dlp / embedded players
      add(qualityRow(entry, {
        id: 'page-fallback', badge: 'WEB', label: t('pageFallback'), sizeText: t('auto')
      }, () => triggerDownload({
        url: effectivePageUrl,
        pageUrl: effectivePageUrl,
        title: cleanDocumentTitle(),
        quality: 'best',
        category: 'Video'
      })));
    }

    // Footer actions: Open in Desktop App + Exclude this site
    const sep = document.createElement('div');
    sep.className = 'siphra-footer-sep';
    add(sep);

    if (!entry.footer) {
      entry.footer = document.createElement('div');
      entry.footer.className = 'siphra-footer-actions';
      const action = (cls, icon, click) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = cls;
        const text = document.createElement('span');
        button.append(createIconSvg(icon, 13), text);
        button.onclick = event => {
          event.stopPropagation();
          click();
        };
        entry.footer.appendChild(button);
        return text;
      };
      entry.openLabel = action('siphra-footer-btn', 'external', () => {
        const current = entry.lastDropdownState;
        const url = resolveEffectiveVideoPageUrl(entry.video);
        const selection = selectStreamsForVideo(entry.video, current.streams);
        openInSiphraApp(isSupportedMediaSite(url) ? url : (selection.primaryUrl || current.probeTargetUrl || url));
      });
      if (CURRENT_HOST) entry.excludeLabel = action('siphra-exclude-btn', 'eyeOff', excludeCurrentSite);
    }
    entry.openLabel.textContent = t('openApp');
    if (entry.excludeLabel) entry.excludeLabel.textContent = t('excludeSite') + ' (' + CURRENT_HOST + ')';
    add(entry.footer);

    if (state.online === false) {
      const note = document.createElement('div');
      note.className = 'siphra-note';
      note.textContent = t('offlineNote');
      add(note);
    }

    const menu = entry.dropdown;
    const active = shadowRoot.activeElement;
    const buttons = [...menu.querySelectorAll('button')];
    const index = buttons.indexOf(active);
    const scroll = menu.scrollTop;
    const keep = new Set(next);
    for (const node of [...menu.children]) if (!keep.has(node)) node.remove();
    for (const [key, row] of entry.rows) if (!keep.has(row)) entry.rows.delete(key);
    next.forEach((node, i) => {
      if (menu.children[i] !== node) menu.insertBefore(node, menu.children[i] || null);
    });
    if (index >= 0) {
      const updated = menu.querySelectorAll('button');
      const target = menu.contains(active) ? active : updated[Math.min(index, updated.length - 1)];
      target?.focus({ preventScroll: true });
    }
    menu.scrollTop = scroll;
  }

  function runDeduplicatedProbe(targetUrl, pageUrl, headers, opts = {}) {
    if (!targetUrl) return Promise.resolve({ ok: false, error: 'URL bulunamadı' });
    const userInitiated = Boolean(opts.userInitiated);
    if (!userInitiated && isPrivateOrLocalHostUrl(targetUrl)) {
      return Promise.resolve({ ok: false, blocked: true, error: 'Özel ağ adresleri için otomatik analiz engellendi' });
    }

    const cached = probeCache.get(targetUrl);
    if (cached && Date.now() - cached.ts < PROBE_CACHE_TTL_MS) {
      return Promise.resolve(cached.data);
    }

    const existing = inflightProbes.get(targetUrl);
    if (existing) return existing;

    const promise = sendRuntimeMessage({
      type: 'SIPHRA_PROBE',
      url: targetUrl,
      pageUrl: pageUrl || location.href,
      headers: headers || undefined,
      userInitiated
    })
      .then((res) => {
        if (res && res.ok) {
          pruneAndSetProbeCache(targetUrl, res);
        }
        return res;
      })
      .finally(() => {
        inflightProbes.delete(targetUrl);
      });

    inflightProbes.set(targetUrl, promise);
    return promise;
  }

  function prewarmVideoProbe(video, opts = {}) {
    if (!video || !overlayEnabled || siteExcluded) return;
    const effectivePageUrl = resolveEffectiveVideoPageUrl(video);
    if (!effectivePageUrl || isPrivateOrLocalHostUrl(effectivePageUrl)) return;

    const isSupported = isSupportedMediaSite(effectivePageUrl);
    if (isYouTubeUrl(effectivePageUrl) && isYouTubeVideoRoute(effectivePageUrl)) {
      extractYouTubeInstantProbe(effectivePageUrl);
    }

    const selection = selectStreamsForVideo(video, cachedTabStreams);
    const targetUrl = isSupported ? effectivePageUrl : selection.primaryUrl;
    if (!targetUrl || isPrivateOrLocalHostUrl(targetUrl)) return;

    const headers = !isSupported && targetUrl === selection.primaryStream?.url
      ? selection.primaryStream?.headers
      : undefined;

    runDeduplicatedProbe(targetUrl, effectivePageUrl, headers, {
      userInitiated: Boolean(opts.userInitiated)
    }).catch(() => {});
  }

  function schedulePrefetchProbe(video) {
    if (document.hidden) return;
    // Perform 0ms synchronous in-DOM extraction (YouTube) and safe public-only background pre-warm; NEVER auto-probe private/LAN URLs
    if (!video || !overlayEnabled || siteExcluded) return;
    const effectivePageUrl = resolveEffectiveVideoPageUrl(video);
    if (!effectivePageUrl || isPrivateOrLocalHostUrl(effectivePageUrl)) return;
    if (isYouTubeUrl(effectivePageUrl) && isYouTubeVideoRoute(effectivePageUrl)) {
      extractYouTubeInstantProbe(effectivePageUrl);
    }
    if (prefetchedVideos.has(video)) return;

    const isSupported = isSupportedMediaSite(effectivePageUrl);
    const selection = selectStreamsForVideo(video, cachedTabStreams);
    const targetUrl = isSupported ? effectivePageUrl : selection.primaryUrl;
    if (!targetUrl || isPrivateOrLocalHostUrl(targetUrl)) return;

    prefetchedVideos.add(video);
    if (prefetchTimers.has(video)) {
      clearTimeout(prefetchTimers.get(video));
    }
    const timerId = setTimeout(() => {
      prefetchTimers.delete(video);
      if (document.hidden || !video.isConnected || siteExcluded || !overlayEnabled) {
        prefetchedVideos.delete(video);
        return;
      }
      prewarmVideoProbe(video, { userInitiated: false });
    }, 20);
    prefetchTimers.set(video, timerId);
  }

  async function openDropdown(entry) {
    checkUrlChange();
    if (openDropdownVideo && openDropdownVideo !== entry.video) {
      closeDropdown();
    }

    openDropdownVideo = entry.video;
    entry.mainBtn.setAttribute('aria-expanded', 'true');
    entry.widget.classList.add('is-open');
    entry.dropdown.classList.add('is-open');
    updateEntryVisibility(entry);
    positionEntry(entry);

    const effectivePageUrl = resolveEffectiveVideoPageUrl(entry.video);
    const isSupportedSite = isSupportedMediaSite(effectivePageUrl);
    const directSources = getVideoDirectSources(entry.video);
    const probeTargetUrl = isSupportedSite ? effectivePageUrl : (directSources[0] || effectivePageUrl);

    const cachedServer = probeCache.get(probeTargetUrl);
    const serverFresh = cachedServer && Date.now() - cachedServer.ts < PROBE_CACHE_TTL_MS
      ? cachedServer.data
      : null;
    const instantData = !serverFresh && isYouTubeUrl(effectivePageUrl)
      ? extractYouTubeInstantProbe(effectivePageUrl)
      : null;

    // 0ms non-blocking state: instant presets + already-captured streams are immediately actionable
    const state = {
      loading: !serverFresh,
      online: serverFresh ? true : null,
      streams: cachedTabStreams.slice(),
      probeData: serverFresh || instantData || null,
      probeTargetUrl
    };

    // 0ms immediate paint (show instant presets + cached streams + direct sources right away)
    renderDropdownContent(entry, state);
    positionEntry(entry);

    const sniffRes = await sendRuntimeMessage({
      type: 'SIPHRA_GET_SNIFFED',
      pageUrl: effectivePageUrl,
      pageTitle: document.title
    });

    if (openDropdownVideo !== entry.video || entry.lastDropdownState !== state) return;

    if (Array.isArray(sniffRes?.streams)) {
      cachedTabStreams = sniffRes.streams;
      state.streams = sniffRes.streams;
    }
    state.loading = false;
    state.online = sniffRes?.online !== undefined ? sniffRes.online : null;
    if (sniffRes?.language === 'en' || sniffRes?.language === 'tr') {
      if (sniffRes.language !== currentLang) {
        currentLang = sniffRes.language;
        applyLanguageToWidgets();
      }
    }

    const selection = selectStreamsForVideo(entry.video, state.streams);
    const primaryStream = selection.primaryStream;
    const bestProbeUrl = isSupportedSite
      ? effectivePageUrl
      : (selection.primaryUrl || effectivePageUrl);
    state.probeTargetUrl = bestProbeUrl;

    const cachedBest = probeCache.get(bestProbeUrl);
    if (cachedBest && Date.now() - cachedBest.ts < PROBE_CACHE_TTL_MS) {
      state.probeData = cachedBest.data;
      state.loading = false;
      renderDropdownContent(entry, state);
      positionEntry(entry);
      return;
    }

    renderDropdownContent(entry, state);
    positionEntry(entry);

    // Enrich exact file sizes/formats asynchronously in the background (never blocks menu, never probes private/LAN URLs)
    if (state.online !== false && !isPrivateOrLocalHostUrl(bestProbeUrl)) {
      runDeduplicatedProbe(
        bestProbeUrl,
        effectivePageUrl,
        bestProbeUrl === primaryStream?.url ? primaryStream?.headers : undefined,
        { userInitiated: true }
      ).then((probeRes) => {
        if (openDropdownVideo !== entry.video || entry.lastDropdownState !== state) return;
        if (probeRes && probeRes.ok) {
          state.online = true;
          state.probeData = probeRes;
          renderDropdownContent(entry, state);
          positionEntry(entry);

        } else if (probeRes && /bağlan|network|fetch|offline|çevrimdışı|ECONNREFUSED|timeout/i.test(probeRes.error || '')) {
          state.online = false;
          renderDropdownContent(entry, state);
          positionEntry(entry);
        }
      }).catch(() => {});
    }
  }

  function closeDropdown() {
    if (!openDropdownVideo) return;
    const entry = trackedVideos.get(openDropdownVideo);
    openDropdownVideo = null;
    if (entry) {
      entry.mainBtn.setAttribute('aria-expanded', 'false');
      entry.widget.classList.remove('is-open');
      entry.dropdown.classList.remove('is-open');
      updateEntryVisibility(entry);
    }
  }

  async function excludeCurrentSite() {
    if (!CURRENT_HOST) return;
    siteExcluded = true;
    closeDropdown();
    removeAllTrackedVideos();
    showToast(t('excludedToast', CURRENT_HOST));
    await sendRuntimeMessage({
      type: 'SIPHRA_SET_SITE_EXCLUDED',
      host: CURRENT_HOST,
      excluded: true
    });
  }

  function removeAllTrackedVideos() {
    for (const video of Array.from(trackedVideos.keys())) {
      removeTrackedVideo(video);
    }
  }

  function applyLanguageToWidgets() {
    for (const entry of trackedVideos.values()) {
      if (entry.pillTextEl) entry.pillTextEl.textContent = t('pillLabel');
      if (entry.gripBtn) entry.gripBtn.title = t('dragTitle');
      if (entry.closeBtn) {
        entry.closeBtn.title = t('closeTitle');
        entry.closeBtn.setAttribute('aria-label', t('closeAria'));
      }
      if (openDropdownVideo === entry.video && entry.lastDropdownState) {
        renderDropdownContent(entry, entry.lastDropdownState);
      }
      positionEntry(entry);
    }
  }

  async function refreshOverlayPrefs() {
    try {
      const res = await sendRuntimeMessage({
        type: 'SIPHRA_GET_OVERLAY_PREFS',
        host: CURRENT_HOST
      });
      if (res && res.ok) {
        const nextLang = res.language === 'en' ? 'en' : (res.language === 'tr' ? 'tr' : currentLang);
        const langChanged = nextLang !== currentLang;
        currentLang = nextLang;

        const nextExcluded = Boolean(res.excluded);
        const nextOverlayEnabled = res.showOverlay !== false;
        const excludedChanged = nextExcluded !== siteExcluded || nextOverlayEnabled !== overlayEnabled;
        siteExcluded = nextExcluded;
        overlayEnabled = nextOverlayEnabled;

        if (
          res.position &&
          typeof res.position.rx === 'number' &&
          typeof res.position.ry === 'number'
        ) {
          sitePosition = {
            rx: Math.max(0, Math.min(1, res.position.rx)),
            ry: Math.max(0, Math.min(1, res.position.ry))
          };
        } else if (res.position === null) {
          sitePosition = null;
        }

        if (siteExcluded || !overlayEnabled) {
          closeDropdown();
          removeAllTrackedVideos();
        } else if (excludedChanged) {
          scheduleScan();
        }

        if (langChanged) {
          applyLanguageToWidgets();
        } else {
          for (const entry of trackedVideos.values()) {
            positionEntry(entry);
          }
        }
      }
    } catch {
      // ignore
    }
  }

  function createWidgetEntry(video) {
    ensureShadowHost();

    const widget = document.createElement('div');
    widget.className = 'siphra-widget';

    const pill = document.createElement('div');
    pill.className = 'siphra-pill';

    const gripBtn = document.createElement('button');
    gripBtn.type = 'button';
    gripBtn.className = 'siphra-grip-btn';
    gripBtn.title = t('dragTitle');
    gripBtn.setAttribute('aria-label', t('dragTitle'));
    gripBtn.appendChild(createIconSvg('grip', 12));

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'siphra-main-btn';

    const mark = document.createElement('span');
    mark.className = 'siphra-mark';
    mark.appendChild(createBrandSvg());

    const text = document.createElement('span');
    text.textContent = t('pillLabel');

    const caret = document.createElement('span');
    caret.className = 'siphra-caret';
    caret.appendChild(createIconSvg('chevronDown', 13));

    mainBtn.appendChild(mark);
    mainBtn.appendChild(text);
    mainBtn.appendChild(caret);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'siphra-close-btn';
    closeBtn.title = t('closeTitle');
    closeBtn.setAttribute('aria-label', t('closeAria'));
    closeBtn.appendChild(createIconSvg('x', 13));

    pill.appendChild(gripBtn);
    pill.appendChild(mainBtn);

    pill.appendChild(closeBtn);

    const dropdown = document.createElement('div');
    dropdown.className = 'siphra-dropdown';

    widget.appendChild(pill);
    widget.appendChild(dropdown);
    overlayLayer.appendChild(widget);

    const entry = {
      video,
      widget,
      pill,
      dropdown,
      mainBtn,
      rows: new Map(),
      gripBtn,
      pillTextEl: text,
      closeBtn,
      lastDropdownState: null,
      hoveredSelf: false,
      isDragging: false,
      activeUntil: Date.now() + IDLE_HIDE_MS,
      idleTimer: null
    };

    mainBtn.setAttribute('aria-expanded', 'false');
    widget.addEventListener('focusin', () => updateEntryVisibility(entry));
    widget.addEventListener('keydown', event => {
      const down = event.key === 'ArrowDown';
      if (!down && event.key !== 'ArrowUp' && event.key !== 'Enter') return;
      if (event.key === 'Enter' && event.target !== mainBtn && !dropdown.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Enter' && event.target !== mainBtn) {
        event.target.click();
        return;
      }
      if (openDropdownVideo !== video) openDropdown(entry);
      const buttons = [...dropdown.querySelectorAll('button:not(:disabled)')];
      const index = buttons.indexOf(event.target);
      const next = index < 0 ? (down || event.key === 'Enter' ? 0 : buttons.length - 1)
        : (index + (down ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    });

    // Double-click grip to reset per-site position back to top-right default
    gripBtn.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      sitePosition = null;
      positionEntry(entry);
      sendRuntimeMessage({
        type: 'SIPHRA_SAVE_SITE_POSITION',
        host: CURRENT_HOST,
        position: null
      });
      showToast(t('posResetToast'));
    });

    // Edge-constrained dragging along the video player bounds
    pill.addEventListener('pointerdown', (e) => {
      if (document.hidden || e.button !== 0 || e.isPrimary === false || entry.cancelDrag) return;
      if (e.target === closeBtn || closeBtn.contains(e.target)) return;

      const startX = e.clientX;
      const startY = e.clientY;
      const origLeft = parseFloat(widget.style.left) || 0;
      const origTop = parseFloat(widget.style.top) || 0;
      const pillWidth = pill.offsetWidth || 176;
      const pillHeight = pill.offsetHeight || 30;
      let dragging = false;

      const onMove = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!dragging) {
          if (Math.hypot(dx, dy) <= 5) return;
          dragging = true;
          entry.isDragging = true;
          widget.classList.add('is-dragging');
          if (openDropdownVideo === video) closeDropdown();
          try {
            pill.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
        }

        const rect = video.getBoundingClientRect();
        const { minLeft, maxLeft, minTop, maxTop } = pillBounds(rect, pillWidth, pillHeight);

        let nextLeft = Math.max(minLeft, Math.min(maxLeft, origLeft + dx));
        let nextTop = Math.max(minTop, Math.min(maxTop, origTop + dy));

        // Subtle 10px edge snap for clean corner alignment
        if (Math.abs(nextLeft - (rect.left + 12)) < 10) nextLeft = Math.max(minLeft, rect.left + 12);
        else if (Math.abs(nextLeft - (rect.right - pillWidth - 12)) < 10) nextLeft = Math.min(maxLeft, rect.right - pillWidth - 12);

        if (Math.abs(nextTop - (rect.top + 12)) < 10) nextTop = Math.max(minTop, rect.top + 12);
        else if (Math.abs(nextTop - (rect.bottom - pillHeight - 12)) < 10) nextTop = Math.min(maxTop, rect.bottom - pillHeight - 12);

        widget.style.left = `${Math.round(Math.min(maxLeft, Math.max(minLeft, nextLeft)))}px`;
        widget.style.top = `${Math.round(Math.min(maxTop, Math.max(minTop, nextTop)))}px`;
      };

      const onUp = (ev) => {
        if (!entry.cancelDrag || (ev && ev.pointerId !== e.pointerId)) return;
        entry.cancelDrag = null;
        window.removeEventListener('blur', cancelDrag);
        window.removeEventListener('resize', cancelDrag);
        pill.removeEventListener('lostpointercapture', onUp);
        document.removeEventListener('pointermove', onMove, true);
        document.removeEventListener('pointerup', onUp, true);
        window.removeEventListener('pointercancel', onUp, true);

        if (!dragging) return;
        suppressClickUntil = Date.now() + 260;
        entry.isDragging = false;
        widget.classList.remove('is-dragging');
        try {
          if (pill.hasPointerCapture?.(e.pointerId)) {
            pill.releasePointerCapture(e.pointerId);
          }
        } catch {
          // ignore
        }

        if (ev?.type !== 'pointerup') {
          // Keep the last saved position. Clamp even if the player is now hidden.
          const bounds = pillBounds(video.getBoundingClientRect(), pill.offsetWidth || pillWidth, pill.offsetHeight || pillHeight);
          const x = parseFloat(widget.style.left) || 0;
          const y = parseFloat(widget.style.top) || 0;
          widget.style.left = Math.round(Math.max(bounds.minLeft, Math.min(bounds.maxLeft, x))) + 'px';
          widget.style.top = Math.round(Math.max(bounds.minTop, Math.min(bounds.maxTop, y))) + 'px';
          if (!document.hidden) positionEntry(entry);
          return;
        }
        const rect = video.getBoundingClientRect();
        const curLeft = parseFloat(widget.style.left) || 0;
        const curTop = parseFloat(widget.style.top) || 0;
        const availW = Math.max(1, rect.width - pillWidth - 24);
        const availH = Math.max(1, rect.height - pillHeight - 24);
        let rx = (curLeft - (rect.left + 12)) / availW;
        let ry = (curTop - (rect.top + 12)) / availH;
        rx = Math.max(0, Math.min(1, Math.round(rx * 1000) / 1000));
        ry = Math.max(0, Math.min(1, Math.round(ry * 1000) / 1000));

        sitePosition = { rx, ry };
        positionEntry(entry);
        if (CURRENT_HOST) {
          sendRuntimeMessage({
            type: 'SIPHRA_SAVE_SITE_POSITION',
            host: CURRENT_HOST,
            position: sitePosition
          });
        }
      };

      const cancelDrag = () => onUp();
      entry.cancelDrag = cancelDrag;
      document.addEventListener('pointermove', onMove, true);
      window.addEventListener('blur', cancelDrag);
      window.addEventListener('resize', cancelDrag);
      pill.addEventListener('lostpointercapture', onUp);
      document.addEventListener('pointerup', onUp, true);
      window.addEventListener('pointercancel', onUp, true);
    });

    mainBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (Date.now() < suppressClickUntil) return;
      if (openDropdownVideo === video) {
        closeDropdown();
      } else {
        openDropdown(entry);
      }
    });

    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      dismissedVideos.add(video);
      if (openDropdownVideo === video) closeDropdown();
      removeTrackedVideo(video);
    });

    widget.addEventListener('pointerenter', () => {
      entry.hoveredSelf = true;
      entry.activeUntil = Date.now() + IDLE_HIDE_MS;
      updateEntryVisibility(entry);
      // Pre-warm server probe & sniffed streams on badge hover so clicking Download is instantaneous
      prewarmVideoProbe(video, { userInitiated: false });
      const effectivePageUrl = resolveEffectiveVideoPageUrl(video);
      if (!isPrivateOrLocalHostUrl(effectivePageUrl)) {
        sendRuntimeMessage({
          type: 'SIPHRA_GET_SNIFFED',
          pageUrl: effectivePageUrl,
          pageTitle: document.title
        }).then((sniffRes) => {
          if (Array.isArray(sniffRes?.streams)) {
            cachedTabStreams = sniffRes.streams;
          }
        }).catch(() => {});
      }
    });

    widget.addEventListener('pointerleave', () => {
      entry.hoveredSelf = false;
      entry.activeUntil = Date.now() + HOVER_LEAVE_MS;
      scheduleIdleCheck(entry, HOVER_LEAVE_MS + 40);
    });

    if (resizeObserver) {
      try {
        resizeObserver.observe(video);
      } catch {
        // ignore
      }
    }

    scheduleIdleCheck(entry, IDLE_HIDE_MS + 50);
    return entry;
  }

  function scheduleIdleCheck(entry, delayMs) {
    if (document.hidden) return;
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = null;
      updateEntryVisibility(entry);
    }, delayMs);
  }

  function updateEntryVisibility(entry, precomputedRect = null) {
    if (!entry || !entry.widget.isConnected) return;
    const rect = precomputedRect || entry.video.getBoundingClientRect();
    if (!isVideoEligible(entry.video, rect)) {
      entry.widget.classList.remove('is-visible');
      entry.widget.classList.add('is-hidden-idle');
      return;
    }

    const pointerRecentlyMoved = Date.now() - lastPointerMoveTs < 6000;
    const pointerOnVideo = pointerRecentlyMoved && isPointOverRect(pointerX, pointerY, rect, 16);
    const isDropdownOpen = openDropdownVideo === entry.video;
    const isWithinInitialGrace = Date.now() < entry.activeUntil;

    const shouldShow = entry.isDragging || entry.widget.matches?.(':focus-within') || entry.hoveredSelf || isDropdownOpen || pointerOnVideo || isWithinInitialGrace;

    if (shouldShow) {
      entry.widget.classList.add('is-visible');
      entry.widget.classList.remove('is-hidden-idle');
    } else {
      entry.widget.classList.remove('is-visible');
      entry.widget.classList.add('is-hidden-idle');
    }
  }

  function pillBounds(rect, pillWidth, pillHeight) {
    const guard = isYouTubeUrl(location.href) && rect.top < 56 && rect.bottom > 110 ? 64 : 8;
    const right = Math.max(0, window.innerWidth - pillWidth);
    const bottom = Math.max(0, window.innerHeight - pillHeight);
    const minLeft = Math.min(right, Math.max(8, rect.left + 8));
    const minTop = Math.min(bottom, Math.max(guard, rect.top + 8));
    return {
      minLeft, minTop,
      maxLeft: Math.max(minLeft, Math.min(right - 8, rect.right - pillWidth - 8)),
      maxTop: Math.max(minTop, Math.min(bottom - 8, rect.bottom - pillHeight - 8))
    };
  }

  function positionEntry(entry) {
    if (!entry || !entry.widget.isConnected) return;
    if (entry.isDragging) return;
    const rect = entry.video.getBoundingClientRect();
    if (!isVideoEligible(entry.video, rect)) {
      updateEntryVisibility(entry, rect);
      return;
    }

    const pillWidth = entry.pill.offsetWidth || 176;
    const pillHeight = entry.pill.offsetHeight || 30;

    const { minLeft, maxLeft, minTop, maxTop } = pillBounds(rect, pillWidth, pillHeight);

    const rx = sitePosition ? sitePosition.rx : 1;
    const ry = sitePosition ? sitePosition.ry : 0;
    const availW = Math.max(0, rect.width - pillWidth - 24);
    const availH = Math.max(0, rect.height - pillHeight - 24);

    const desiredLeft = rect.left + 12 + rx * availW;
    const desiredTop = rect.top + 12 + ry * availH;

    const left = Math.max(minLeft, Math.min(maxLeft, desiredLeft));
    const top = Math.max(minTop, Math.min(maxTop, desiredTop));

    entry.widget.style.top = `${Math.round(top)}px`;
    entry.widget.style.left = `${Math.round(left)}px`;
    entry.widget.style.width = `${Math.round(pillWidth)}px`;

    if (entry.dropdown.classList.contains('is-open')) {
      const spaceBelow = window.innerHeight - (top + pillHeight + 14);
      const spaceAbove = top - 14;
      const openAbove = spaceBelow < 210 && spaceAbove > spaceBelow;
      entry.dropdown.classList.toggle('is-above', openAbove);

      const availableSpace = openAbove ? spaceAbove : spaceBelow;
      const maxH = Math.max(0, Math.min(380, availableSpace));
      entry.dropdown.style.maxHeight = `${Math.round(maxH)}px`;

      const dropWidth = Math.min(264, window.innerWidth - 16);
      entry.dropdown.style.width = `${Math.round(dropWidth)}px`;
      const rightPos = left + pillWidth;
      const leftAligned = rightPos < dropWidth + 8 || (sitePosition && sitePosition.rx < 0.35 && left + dropWidth <= window.innerWidth - 8);
      entry.dropdown.classList.toggle('is-left-aligned', leftAligned);
      const anchor = leftAligned ? left : rightPos - dropWidth;
      const clamped = Math.max(8, Math.min(anchor, window.innerWidth - dropWidth - 8));
      entry.dropdown.style.marginLeft = leftAligned ? (clamped - anchor) + 'px' : '';
      entry.dropdown.style.marginRight = leftAligned ? '' : (anchor - clamped) + 'px';
    }

    updateEntryVisibility(entry, rect);
  }

  function handleFullscreenChange() {
    const fs = isPageFullscreen();
    if (fs) {
      closeDropdown();
    }
    if (overlayLayer) {
      overlayLayer.style.display = fs ? 'none' : '';
    }
    if (!fs) {
      scheduleReposition();
    }
  }

  function removeTrackedVideo(video) {
    const entry = trackedVideos.get(video);
    if (!entry) return;
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    if (prefetchTimers.has(video)) {
      clearTimeout(prefetchTimers.get(video));
      prefetchTimers.delete(video);
    }
    if (resizeObserver) {
      try {
        resizeObserver.unobserve(video);
      } catch {
        // ignore
      }
    }
    entry.cancelDrag?.();
    entry.widget.remove();
    trackedVideos.delete(video);
    if (openDropdownVideo === video) {
      openDropdownVideo = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Video Discovery & Tracking Loop
  // ---------------------------------------------------------------------------
  function collectDocumentVideos() {
    const found = new Set();
    const list = document.querySelectorAll('video');
    for (const v of list) found.add(v);
    // Shallow open-Shadow-DOM check for known web-component players (e.g. Reddit shreddit-player)
    if (isRedditUrl(location.href)) {
      try {
        const players = document.querySelectorAll('shreddit-player, shreddit-player-2');
        for (const host of players) {
          const sr = host.shadowRoot;
          if (!sr) continue;
          for (const v of sr.querySelectorAll('video')) found.add(v);
        }
      } catch {
        // ignore
      }
    }
    for (const v of trackedVideos.keys()) {
      if (v.isConnected) found.add(v);
    }
    return found;
  }

  function mutationTouchesVideo(mutations) {
    if (location.href !== lastKnownUrl) return true;
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      if (m.type === 'attributes') {
        const tn = m.target?.nodeName;
        if (tn === 'VIDEO' || tn === 'SOURCE') return true;
        continue;
      }
      if (m.addedNodes && m.addedNodes.length) {
        for (let j = 0; j < m.addedNodes.length; j++) {
          const n = m.addedNodes[j];
          if (!n || n.nodeType !== 1) continue;
          const nn = n.nodeName;
          if (nn === 'VIDEO' || nn === 'SOURCE' || nn === 'SHREDDIT-PLAYER' || nn === 'SHREDDIT-PLAYER-2') return true;
          if (n.childElementCount > 0 && n.querySelector('video')) return true;
        }
      }
      if (trackedVideos.size > 0 && m.removedNodes && m.removedNodes.length) {
        for (const v of trackedVideos.keys()) {
          if (!v.isConnected) return true;
        }
      }
    }
    return false;
  }

  function scanVideos() {
    scanScheduled = false;
    if (document.hidden) return;
    checkUrlChange();
    if (!overlayEnabled || siteExcluded || isPageFullscreen()) return;

    if (hostEl && !hostEl.isConnected && trackedVideos.size > 0) {
      if (ensureShadowHost() && overlayLayer) {
        for (const entry of trackedVideos.values()) {
          if (entry.widget && !entry.widget.isConnected) {
            overlayLayer.appendChild(entry.widget);
          }
        }
      }
    }

    const videos = collectDocumentVideos();

    for (const [video] of trackedVideos) {
      if (!video.isConnected || dismissedVideos.has(video)) {
        removeTrackedVideo(video);
      }
    }

    for (const video of videos) {
      const rect = video.getBoundingClientRect();
      if (!isVideoEligible(video, rect)) {
        const existing = trackedVideos.get(video);
        if (existing) updateEntryVisibility(existing, rect);
        continue;
      }

      if (!trackedVideos.has(video)) {
        const entry = createWidgetEntry(video);
        trackedVideos.set(video, entry);
        positionEntry(entry);
        schedulePrefetchProbe(video);
      } else {
        positionEntry(trackedVideos.get(video));
        if (!prefetchedVideos.has(video)) schedulePrefetchProbe(video);
      }
    }
  }

  function scheduleScan(delayMs = 110) {
    if (document.hidden || scanScheduled) return;
    scanScheduled = true;
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanVideos();
    }, delayMs);
  }

  function scheduleReposition() {
    if (document.hidden || positionRaf !== null || trackedVideos.size === 0) return;
    positionRaf = requestAnimationFrame(() => {
      positionRaf = null;
      if (document.hidden) return;
      for (const entry of trackedVideos.values()) {
        positionEntry(entry);
      }
    });
  }

  function handleVideoActivity(video) {
    if (document.hidden) return;
    checkUrlChange();
    if (!overlayEnabled || siteExcluded || isPageFullscreen()) return;
    if (!video || video.nodeName !== 'VIDEO') return;
    if (dismissedVideos.has(video)) return;

    if (!trackedVideos.has(video) && isVideoEligible(video)) {
      const entry = createWidgetEntry(video);
      trackedVideos.set(video, entry);
      positionEntry(entry);
    }

    const entry = trackedVideos.get(video);
    if (entry) {
      entry.activeUntil = Date.now() + IDLE_HIDE_MS;
      updateEntryVisibility(entry);
      positionEntry(entry);
      scheduleIdleCheck(entry, IDLE_HIDE_MS + 50);
      schedulePrefetchProbe(video);
    }
  }

  // ---------------------------------------------------------------------------
  // SPA Navigation (YouTube yt-navigate-finish, Twitch/Kick/X History API)
  // ---------------------------------------------------------------------------
  function checkUrlChange() {
    if (document.hidden || location.href === lastKnownUrl) return;
    const prevUrl = lastKnownUrl;
    const significant = isSignificantUrlChange(prevUrl, location.href);
    lastKnownUrl = location.href;
    if (!significant) return;
    if (!(isInstagramUrl(prevUrl) && isInstagramUrl(location.href))) {
      cachedTabStreams = [];
    }
    dismissedVideos = new WeakSet();
    closeDropdown();
    for (const entry of trackedVideos.values()) {
      entry.lastDropdownState = null;
      entry.activeUntil = Date.now() + IDLE_HIDE_MS;
      updateEntryVisibility(entry);
      scheduleIdleCheck(entry, IDLE_HIDE_MS + 50);
      schedulePrefetchProbe(entry.video);
    }
    scheduleScan(45);
  }

  // ---------------------------------------------------------------------------
  // Event Listeners & Observers
  // ---------------------------------------------------------------------------
  function init() {
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => scheduleReposition());
    }

    if (typeof MutationObserver === 'function' && document.documentElement) {
      mutationObserver = new MutationObserver((mutations) => {
        if (document.hidden || !overlayEnabled || siteExcluded || scanScheduled) return;
        for (let i = 0; i < mutations.length; i++) pendingMutations.push(mutations[i]);
        if (mutationFlushRaf !== null) return;
        mutationFlushRaf = requestAnimationFrame(() => {
          mutationFlushRaf = null;
          const batch = pendingMutations;
          pendingMutations = [];
          if (document.hidden || !overlayEnabled || siteExcluded || scanScheduled || batch.length === 0) return;
          if (mutationTouchesVideo(batch)) {
            scheduleScan(110);
          }
        });
      });
    }

    for (const evtName of ['loadstart', 'loadedmetadata', 'loadeddata', 'durationchange', 'canplay', 'play', 'playing']) {
      document.addEventListener(
        evtName,
        (e) => {
          if (document.hidden) return;
          const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
          for (const node of path) {
            if (node && node.nodeName === 'VIDEO') {
              handleVideoActivity(node);
              break;
            }
          }
        },
        true
      );
    }

    document.addEventListener(
      'pointermove',
      (e) => {
        pointerX = e.clientX;
        pointerY = e.clientY;
        lastPointerMoveTs = Date.now();
        if (document.hidden || pointerRaf !== null || trackedVideos.size === 0 || isPageFullscreen()) return;
        pointerRaf = requestAnimationFrame(() => {
          pointerRaf = null;
          if (document.hidden) return;
          for (const entry of trackedVideos.values()) {
            updateEntryVisibility(entry);
          }
        });
      },
      { passive: true }
    );

    document.addEventListener(
      'pointerdown',
      (e) => {
        if (e.isTrusted && e.shiftKey) {
          sendRuntimeMessage({ type: 'SIPHRA_SHIFT_STATE', pressed: true });
        }
        if (!openDropdownVideo) return;
        const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
        if (e.target === hostEl || (hostEl && path.includes(hostEl))) return;
        closeDropdown();
      },
      true
    );

    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && openDropdownVideo) {
          const entry = trackedVideos.get(openDropdownVideo);
          if (entry?.widget.contains(shadowRoot.activeElement)) {
            e.preventDefault();
            e.stopPropagation();
            entry.mainBtn.focus({ preventScroll: true });
          }
          closeDropdown();
        }
      },
      true
    );

    window.addEventListener('scroll', scheduleReposition, { passive: true, capture: true });
    window.addEventListener('resize', scheduleReposition, { passive: true });
    window.addEventListener('yt-navigate-start', closeDropdown);
    window.addEventListener('yt-navigate-finish', checkUrlChange);
    document.addEventListener('yt-page-data-updated', checkUrlChange);
    window.addEventListener('popstate', checkUrlChange);
    window.addEventListener('hashchange', checkUrlChange);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
    document.addEventListener('mozfullscreenchange', handleFullscreenChange);

    if (api?.storage?.onChanged) {
      try {
        api.storage.onChanged.addListener((changes, areaName) => {
          if (areaName && areaName !== 'local') return;
          if (changes.siphraSettings) {

            refreshOverlayPrefs();
          }
        });
      } catch {
        // ignore
      }
    }

    if (api?.runtime?.onMessage) {
      try {
        api.runtime.onMessage.addListener((msg) => {
          if (!msg || typeof msg !== 'object') return;
          if (msg.type === 'SIPHRA_STREAM_DETECTED') {
            if (Array.isArray(msg.streams)) {
              cachedTabStreams = msg.streams;
            }
            if (!siteExcluded) scheduleScan();
            if (openDropdownVideo) {
              const entry = trackedVideos.get(openDropdownVideo);
              if (entry && entry.lastDropdownState) {
                const nextStreams = Array.isArray(msg.streams) ? msg.streams : entry.lastDropdownState.streams;
                entry.lastDropdownState.streams = nextStreams;
                if (nextStreams.length > 0) {
                  entry.lastDropdownState.loading = false;
                }
                renderDropdownContent(entry, entry.lastDropdownState);
                positionEntry(entry);
              }
            }
          } else if (msg.type === 'SIPHRA_PREFS_UPDATED') {
            refreshOverlayPrefs();
          }
        });
      } catch {
        // ignore
      }
    }

    if (!siteExcluded) scheduleScan(0);
    refreshOverlayPrefs().then(() => {
      if (!siteExcluded) scheduleScan(0);
    });
    let scanInterval = null;
    function resumeScanning() {
      if (document.hidden || scanInterval !== null) return;
      for (const video of trackedVideos.keys()) resizeObserver?.observe(video);
      mutationObserver?.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src']
      });
      scanInterval = setInterval(() => {
        if (document.hidden) return;
        checkUrlChange();
        if (
          !siteExcluded &&
          (trackedVideos.size > 0 ||
            document.querySelector('video') ||
            (isRedditUrl(location.href) && document.querySelector('shreddit-player, shreddit-player-2')))
        ) {
          scheduleScan();
        }
      }, 1500);
    }

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        resumeScanning();
        for (const entry of trackedVideos.values()) {
          scheduleIdleCheck(entry, Math.max(0, entry.activeUntil - Date.now()) + 50);
        }
        scheduleScan(0);
        return;
      }
      // One fresh scan on return replaces all mutations while hidden.
      mutationObserver?.disconnect?.();
      resizeObserver?.disconnect?.();
      pendingMutations = [];
      clearInterval(scanInterval);
      scanInterval = null;
      clearTimeout(scanTimer);
      scanTimer = null;
      scanScheduled = false;
      for (const frame of [mutationFlushRaf, positionRaf, pointerRaf]) {
        if (frame !== null) cancelAnimationFrame(frame);
      }
      mutationFlushRaf = positionRaf = pointerRaf = null;
      for (const [video, entry] of trackedVideos) {
        entry.cancelDrag?.();
        clearTimeout(entry.idleTimer);
        entry.idleTimer = null;
        if (prefetchTimers.has(video)) {
          clearTimeout(prefetchTimers.get(video));
          prefetchTimers.delete(video);
          prefetchedVideos.delete(video);
        }
      }
    });
    resumeScanning();
  }

  init();
})();
