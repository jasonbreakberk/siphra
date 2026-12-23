/* Siphra Cross-Browser Background Core (Zen Browser / Firefox & Chromium MV3) */
(() => {
  'use strict';

  const api = globalThis.browser ?? globalThis.chrome;
  const actionApi = api.action || api.browserAction;
  const DEFAULT_SERVER_URL = 'http://127.0.0.1:45780';

  const DEFAULT_SETTINGS = {
    autoCapture: true,
    language: 'tr',
    minSizeKb: 100,
    showOverlay: true,
    serverUrl: DEFAULT_SERVER_URL,
    ignoredHosts: [],
    overlayPositions: {}
  };

  const INTERCEPT_EXTENSIONS = new Set([
    'zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'zst', 'tgz', 'iso', 'dmg', 'img', 'wim', 'cab',
    'exe', 'msi', 'msix', 'appx', 'apk', 'deb', 'rpm', 'jar', 'bat', 'ps1', 'vbs', 'com',
    'mp4', 'mkv', 'webm', 'avi', 'mov', 'flv', 'wmv', 'm4v', 'mpeg', 'mpg', '3gp',
    'mp3', 'flac', 'wav', 'aac', 'm4a', 'ogg', 'opus', 'wma', 'alac',
    'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'epub', 'mobi', 'csv', 'rtf', 'txt', 'bin'
  ]);

  const PLAYLIST_EXTENSIONS = new Set(['m3u8', 'mpd']);
  const DIRECT_MEDIA_EXTENSIONS = new Set([
    'mp4', 'webm', 'mkv', 'mov', 'avi', 'flv', 'm4v',
    'mp3', 'm4a', 'aac', 'opus', 'flac', 'ogg', 'wav'
  ]);
  const SEGMENT_BLACKLIST = new Set([
    'ts', 'm4s', 'cmfv', 'cmfa', 'vtt', 'srt', 'ass', 'key',
    'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'css', 'js', 'woff', 'woff2'
  ]);

  const YTDLP_HOSTS = [
    'youtube.com', 'youtu.be', 'twitch.tv', 'kick.com', 'tiktok.com',
    'instagram.com', 'x.com', 'twitter.com', 'reddit.com', 'vimeo.com', 'dailymotion.com'
  ];

  // Bounded in-memory caches ONLY (never persisted to storage.session)
  const HEADER_CACHE_TTL_MS = 60000;
  const PROBE_CACHE_TTL_MS = 60000;
  const requestMetaById = new Map();
  const lastHeadersByContext = new Map();
  const lastResMetaByUrl = new Map();
  const tabStreams = new Map();
  const tabUrlTrack = new Map();
  const tabCookieStoreMap = new Map();
  const bypassUrls = new Set();
  const handledDownloadIds = new Set();
  const inflightProbes = new Map();
  const probeCache = new Map();
  let shiftBypassUntil = 0;
  let hydrated = false;
  let settingsCache = { ...DEFAULT_SETTINGS };
  let autoCaptureDirty = false;
  let languageDirty = false;
  let extensionTokenCache = '';
  let clientInstanceIdCache = '';
  let clientIdCache = '';
  let autoPairPromise = null;
  let autoPairCooldownUntil = 0;
  let autoPairDisabledCache = false;
  let heartbeatPromise = null;
  let lastHeartbeatTs = 0;
  let contextMenusPromise = null;
  let healthCache = { ts: 0, online: null, data: null, summary: null };
  const HEALTH_CACHE_TTL_MS = 12000;
  const OFFLINE_FAST_BYPASS_MS = 4000;
  const HEARTBEAT_ALARM_NAME = 'siphra-heartbeat';
  const HEARTBEAT_MIN_GAP_MS = 15000;

  function callApi(obj, method, ...args) {
    return new Promise((resolve, reject) => {
      try {
        const fn = obj && obj[method];
        if (typeof fn !== 'function') return resolve(undefined);
        if (globalThis.browser) {
          Promise.resolve(fn.apply(obj, args)).then(resolve, reject);
          return;
        }
        const ret = fn.apply(obj, args);
        if (ret && typeof ret.then === 'function') {
          ret.then(resolve, reject);
        } else {
          resolve(ret);
        }
      } catch (err) {
        reject(err);
      }
    });
  }

  function normalizeUrl(rawUrl) {
    try {
      const u = new URL(rawUrl);
      u.hash = '';
      return u.toString();
    } catch {
      return String(rawUrl || '');
    }
  }

  function safeOrigin(rawUrl) {
    try {
      const origin = new URL(rawUrl).origin;
      return origin && origin !== 'null' ? origin : '';
    } catch {
      return '';
    }
  }

  function safePathname(rawUrl) {
    try {
      return new URL(rawUrl).pathname || '/';
    } catch {
      return '/';
    }
  }

  function isSignificantUrlChange(prevUrl, nextUrl) {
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

  function getUrlExtension(rawUrl) {
    try {
      const pathname = new URL(rawUrl).pathname.toLowerCase();
      const base = pathname.split('/').pop() || '';
      const dot = base.lastIndexOf('.');
      if (dot <= 0) return '';
      return base.slice(dot + 1);
    } catch {
      return '';
    }
  }

  function isPrivateIpv4(host) {
    const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return false;
    const a = Number(m[1]);
    const b = Number(m[2]);
    const c = Number(m[3]);
    const d = Number(m[4]);
    if (a > 255 || b > 255 || c > 255 || d > 255) return false;
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 10) return true; // 10.0.0.0/8 RFC1918
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    return false;
  }

  function isPrivateOrLocalHostUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return true;
    try {
      const u = new URL(rawUrl);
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

      // Numeric / hex / octal single-number IPv4 forms like http://2130706433/ or 0x7f000001
      if (/^(0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(host)) {
        return true;
      }

      // IPv6 loopback, link-local, unique-local, IPv4-mapped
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
        if (/^f[cd][0-9a-f]{0,2}:/i.test(host)) return true; // fc00::/7
        if (/^fe[89ab][0-9a-f]?:/i.test(host)) return true; // fe80::/10
      }
      return false;
    } catch {
      return true;
    }
  }

  function isLocalOrSpecialUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return true;
    const lower = rawUrl.toLowerCase();
    if (
      lower.startsWith('blob:') ||
      lower.startsWith('data:') ||
      lower.startsWith('filesystem:') ||
      lower.startsWith('about:') ||
      lower.startsWith('chrome:') ||
      lower.startsWith('chrome-extension:') ||
      lower.startsWith('moz-extension:') ||
      lower.startsWith('extension:')
    ) {
      return true;
    }
    try {
      const u = new URL(rawUrl);
      if ((u.hostname === '127.0.0.1' || u.hostname === 'localhost') && u.port === '45780') {
        return true;
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return true;
    } catch {
      return true;
    }
    return false;
  }

  function isYtdlpHost(rawUrl) {
    try {
      const host = new URL(rawUrl).hostname.toLowerCase();
      return YTDLP_HOSTS.some((h) => host === h || host.endsWith('.' + h));
    } catch {
      return false;
    }
  }

  function isInstagramHost(rawUrl) {
    try {
      const host = new URL(rawUrl).hostname.toLowerCase();
      return host === 'instagram.com' || host.endsWith('.instagram.com');
    } catch {
      return false;
    }
  }

  function isInstagramMetaCdnUrl(rawUrl) {
    try {
      const u = new URL(rawUrl);
      const host = u.hostname.toLowerCase();
      if (host.startsWith('static.') || host.startsWith('graph.') || host.startsWith('lookaside.')) return false;
      return (
        host === 'cdninstagram.com' ||
        host.endsWith('.cdninstagram.com') ||
        host === 'fbcdn.net' ||
        host.endsWith('.fbcdn.net')
      );
    } catch {
      return false;
    }
  }

  function hasMetaByteRangeParams(rawUrl) {
    try {
      const sp = new URL(rawUrl).searchParams;
      return sp.has('bytestart') || sp.has('byteend');
    } catch {
      return false;
    }
  }

  function stripMetaByteRangeParams(rawUrl) {
    try {
      const u = new URL(rawUrl);
      if (!u.searchParams.has('bytestart') && !u.searchParams.has('byteend')) return rawUrl;
      u.searchParams.delete('bytestart');
      u.searchParams.delete('byteend');
      return u.toString();
    } catch {
      return rawUrl;
    }
  }

  function decodeBase64UrlSafe(input) {
    if (!input || typeof input !== 'string' || input.length > 2048) return '';
    try {
      const b64 = input.replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      if (typeof atob === 'function') return atob(padded);
      if (typeof Buffer === 'function') return Buffer.from(padded, 'base64').toString('utf8');
    } catch {}
    return '';
  }

  function parseMetaEfgHint(rawUrl) {
    try {
      const u = new URL(rawUrl);
      const efg = u.searchParams.get('efg');
      if (!efg) return null;
      const decoded = decodeBase64UrlSafe(efg);
      if (!decoded || !decoded.startsWith('{')) return null;
      const parsed = JSON.parse(decoded);
      const tag = String(parsed?.vencode_tag || parsed?.encode_tag || '').toLowerCase();
      if (!tag) return null;
      const isAudio = /(?:^|[_.-])(audio|heaac|aac|opus)(?:[_.-]|$)/i.test(tag);
      const isVideo = !isAudio && /(?:dash|xpv|progressive|h264|vp9|av1|hevc|video|baseline|high|gen\d|sv1|\d{3,4}p)/i.test(tag);
      let qualityHint = '';
      if (isAudio) qualityHint = 'Ses';
      else if (/2160p|4k/i.test(tag)) qualityHint = '4K (2160p)';
      else if (/1440p|2k/i.test(tag)) qualityHint = '2K (1440p)';
      else if (/1080p|_1080/i.test(tag)) qualityHint = '1080p';
      else if (/720p|_720/i.test(tag)) qualityHint = '720p';
      else if (/540p|_540/i.test(tag)) qualityHint = '540p';
      else if (/480p|_480/i.test(tag)) qualityHint = '480p';
      else if (/360p|_360/i.test(tag)) qualityHint = '360p';
      return { tag, isAudio, isVideo, qualityHint };
    } catch {
      return null;
    }
  }

  function isMetaVideoPath(pathname) {
    return /\/(?:o1\/v\/t\d+|v\/t(?:42|50|16|2|66)\b)/i.test(pathname || '');
  }

  function isSuppressedMediaChunk(rawUrl, contentType) {
    const lowerUrl = (rawUrl || '').toLowerCase();
    if (lowerUrl.includes('googlevideo.com/videoplayback')) return true;
    if (lowerUrl.includes('ttvnw.net') && lowerUrl.includes('.ts')) return true;
    const ext = getUrlExtension(rawUrl);
    if (SEGMENT_BLACKLIST.has(ext)) return true;
    if (contentType === 'video/mp2t' || contentType === 'video/iso.segment') return true;
    return false;
  }

  function extractQualityHint(rawUrl, streamType) {
    const u = String(rawUrl || '');
    if (/2160p|4k/i.test(u)) return '4K (2160p)';
    if (/1440p|2k/i.test(u)) return '2K (1440p)';
    if (/1080p|1080/i.test(u)) return '1080p';
    if (/720p|720/i.test(u)) return '720p';
    if (/480p|480/i.test(u)) return '480p';
    if (/360p|360/i.test(u)) return '360p';
    if (/master|playlist|index/i.test(u) && streamType === 'hls') return 'Master HLS';
    if (streamType === 'audio') return 'Ses';
    return streamType.toUpperCase();
  }

  function generateClientInstanceId() {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID().replace(/[^a-z0-9-]/gi, '').toLowerCase();
    }
    return `ext_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  }

  function getExtensionMetadata() {
    let manifest = {};
    try {
      manifest = api.runtime?.getManifest?.() || {};
    } catch {}
    const ua = String(globalThis.navigator?.userAgent || '');
    const isGecko = Boolean(
      globalThis.browser?.runtime?.getBrowserInfo ||
      manifest?.browser_specific_settings?.gecko ||
      (/Gecko\/\d+/i.test(ua) && /Firefox/i.test(ua))
    );
    let browserLabel = isGecko ? 'Zen / Firefox' : 'Chromium';
    if (isGecko) {
      browserLabel = /Zen\//i.test(ua) ? 'Zen Browser' : 'Firefox / Zen';
    } else if (/Edg\//i.test(ua)) {
      browserLabel = 'Microsoft Edge';
    } else if (/OPR\//i.test(ua)) {
      browserLabel = 'Opera';
    } else if (globalThis.navigator?.brave) {
      browserLabel = 'Brave';
    } else if (/Vivaldi\//i.test(ua)) {
      browserLabel = 'Vivaldi';
    } else if (/Chrome\//i.test(ua)) {
      browserLabel = 'Chrome';
    }
    const verMatch = isGecko
      ? (ua.match(/Zen\/([\d.]+)/i) || ua.match(/Firefox\/([\d.]+)/i))
      : (ua.match(/Edg\/([\d.]+)/i) || ua.match(/OPR\/([\d.]+)/i) || ua.match(/Chrome\/([\d.]+)/i));
    const version = String(manifest.version || '0.1.0.1').trim().slice(0, 32);
    return {
      browser: isGecko ? 'firefox-zen' : 'chromium',
      browserLabel,
      browserVersion: verMatch ? verMatch[1] : '',
      extensionName: `Siphra (${browserLabel})`.slice(0, 80),
      extensionVersion: /^\d+\.\d+(?:\.\d+)*$/.test(version) ? version : '0.1.0.1',
      manifestVersion: Number(manifest.manifest_version || (isGecko ? 2 : 3))
    };
  }

  async function getExtensionMetadataAsync() {
    const meta = getExtensionMetadata();
    try {
      if (globalThis.browser?.runtime?.getBrowserInfo) {
        const info = await globalThis.browser.runtime.getBrowserInfo();
        if (info && info.name) {
          const nameStr = String(info.name).trim();
          const vendorStr = String(info.vendor || '').trim();
          const verStr = String(info.version || '').trim();
          const isZen = /zen/i.test(nameStr) || /zen/i.test(vendorStr);
          meta.browser = 'firefox-zen';
          meta.browserLabel = isZen ? 'Zen Browser' : (nameStr || 'Firefox / Zen');
          if (verStr) meta.browserVersion = verStr;
          meta.extensionName = `Siphra (${meta.browserLabel})`.slice(0, 80);
        }
      }
    } catch {}
    return meta;
  }

  // Share one restore across wake events. A failed read is not an empty profile.
  let settingsReadyPromise = null;
  function ensureSettingsReady() {
    if (!settingsReadyPromise) {
      settingsReadyPromise = loadSettings().catch((error) => {
        settingsReadyPromise = null;
        throw error;
      });
    }
    return settingsReadyPromise;
  }

  async function loadSettings() {
    for (let attempt = 0; ; attempt++) {
      try {
        const stored = await callApi(api.storage.local, 'get', [
          'siphraSettings', 'voltdmSettings',
          'voltdmAutoCaptureDirty',
          'voltdmLanguageDirty',
          'voltdmExtensionToken',
          'voltdmApiToken',
          'voltdmClientInstanceId',
          'voltdmClientId'
        ]);
        if (!stored || typeof stored !== 'object') throw new Error('Storage unavailable');
        if (typeof stored?.voltdmClientInstanceId === 'string' && stored.voltdmClientInstanceId.length >= 8) {
          clientInstanceIdCache = stored.voltdmClientInstanceId;
        } else {
          clientInstanceIdCache ||= generateClientInstanceId();
          await callApi(api.storage.local, 'set', { voltdmClientInstanceId: clientInstanceIdCache });
        }
        const saved = stored?.siphraSettings ?? stored?.voltdmSettings;
        if (saved) {
          settingsCache = {
            ...DEFAULT_SETTINGS,
            ...saved,
            ignoredHosts: Array.isArray(saved.ignoredHosts) ? saved.ignoredHosts : [],
            overlayPositions: (saved.overlayPositions && typeof saved.overlayPositions === 'object')
              ? saved.overlayPositions
              : {}
          };
        }
        if (typeof stored?.voltdmAutoCaptureDirty === 'boolean') {
          autoCaptureDirty = stored.voltdmAutoCaptureDirty;
        }
        if (typeof stored?.voltdmLanguageDirty === 'boolean') {
          languageDirty = stored.voltdmLanguageDirty;
        }
        // An explicitly cleared token must not revive an older legacy token.
        const token = stored.voltdmExtensionToken ?? stored.voltdmApiToken;
        extensionTokenCache = typeof token === 'string' ? token : '';
        clientIdCache = typeof stored.voltdmClientId === 'string' ? stored.voltdmClientId : '';
        return settingsCache;
      } catch (error) {
        if (attempt >= 2) throw error;
        await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
      }
    }
  }

  let hydrateSessionPromise = null;

  async function saveSettings(patch, dirtyFlags = {}) {
    await ensureSettingsReady();
    settingsCache = { ...settingsCache, ...patch };
    if (typeof dirtyFlags.autoCaptureDirty === 'boolean') {
      autoCaptureDirty = dirtyFlags.autoCaptureDirty;
    }
    if (typeof dirtyFlags.languageDirty === 'boolean') {
      languageDirty = dirtyFlags.languageDirty;
    }
    try {
      await callApi(api.storage.local, 'set', {
        siphraSettings: settingsCache,
        voltdmAutoCaptureDirty: autoCaptureDirty,
        voltdmLanguageDirty: languageDirty
      });
    } catch {}
    return settingsCache;
  }

  let pairingWrite = Promise.resolve();
  async function saveExtensionToken(token, clientId = undefined) {
    extensionTokenCache = String(token || '');
    const payload = {
      voltdmExtensionToken: extensionTokenCache,
      voltdmApiToken: extensionTokenCache
    };
    if (clientId !== undefined) {
      clientIdCache = String(clientId || '');
      payload.voltdmClientId = clientIdCache;
    }
    // Serialize rotations so a delayed retry cannot overwrite a newer pairing.
    pairingWrite = pairingWrite.then(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await callApi(api.storage.local, 'set', payload);
          return;
        } catch {
          if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
        }
      }
    });
    await pairingWrite;
  }

  function extractHost(rawUrlOrHost) {
    if (!rawUrlOrHost) return '';
    const str = String(rawUrlOrHost).trim().toLowerCase();
    if (!str) return '';
    if (!str.includes('://') && !str.includes('/')) return str;
    try {
      return new URL(str).hostname.toLowerCase();
    } catch {
      return '';
    }
  }

  function isHostExcluded(host) {
    const h = extractHost(host);
    if (!h) return false;
    return (settingsCache.ignoredHosts || []).some((entry) => {
      const e = String(entry || '').toLowerCase();
      return e && (h === e || h.endsWith('.' + e));
    });
  }

  // Closed tabs and pages without a content script are expected.
  async function sendTabMessage(tabId, message) {
    try {
      if (globalThis.browser) {
        await api.tabs.sendMessage(tabId, message);
      } else {
        await new Promise((resolve, reject) => {
          const result = api.tabs.sendMessage(tabId, message, () => {
            void api.runtime.lastError;
            resolve();
          });
          // Some Chromium wrappers return a Promise even with a callback.
          result?.then?.(resolve, reject);
        });
      }
    } catch {}
  }

  async function broadcastPrefsToTabs(extra = {}) {
    if (!api.tabs?.query || !api.tabs?.sendMessage) return;
    try {
      const tabs = await callApi(api.tabs, 'query', {});
      if (!Array.isArray(tabs)) return;
      for (const tab of tabs) {
        if (!tab || typeof tab.id !== 'number' || !tab.url || isLocalOrSpecialUrl(tab.url)) continue;
        const tabHost = extractHost(tab.url);
        void sendTabMessage(tab.id, {
          type: 'SIPHRA_PREFS_UPDATED',
          language: settingsCache.language || 'tr',
          excluded: isHostExcluded(tabHost),
          host: tabHost,
          ...extra
        });
      }
    } catch {}
  }

  function sanitizeStreamForSession(entry) {
    if (!entry || typeof entry !== 'object') return entry;
    const h = entry.headers && typeof entry.headers === 'object' ? entry.headers : {};
    return {
      ...entry,
      headers: {
        referer: h.referer || '',
        origin: h.origin || '',
        userAgent: h.userAgent || ''
      }
    };
  }

  async function hydrateSession() {
    await ensureSettingsReady();
    if (hydrateSessionPromise) return hydrateSessionPromise;
    hydrateSessionPromise = (async () => {
      if (api.storage?.session) {
        // Finding #1: Always purge any raw captured headers from storage.session
        try {
          await callApi(api.storage.session, 'remove', ['capturedHeaders', 'lastHeadersArr']);
        } catch {}
        try {
          const data = await callApi(api.storage.session, 'get', ['tabStreamsObj', 'siphraLastHeartbeatTs']);
          if (data?.tabStreamsObj && typeof data.tabStreamsObj === 'object') {
            for (const [k, v] of Object.entries(data.tabStreamsObj)) {
              const tid = Number(k);
              if (!Number.isNaN(tid) && Array.isArray(v)) {
                tabStreams.set(tid, v.map(sanitizeStreamForSession));
              }
            }
          }
          if (typeof data?.siphraLastHeartbeatTs === 'number' && data.siphraLastHeartbeatTs > 0) {
            lastHeartbeatTs = data.siphraLastHeartbeatTs;
          }
        } catch {}
      }
      hydrated = true;
    })();
    return hydrateSessionPromise;
  }

  function markHeartbeatTs(ts = Date.now()) {
    lastHeartbeatTs = ts;
    if (api.storage?.session) {
      callApi(api.storage.session, 'set', { siphraLastHeartbeatTs: ts }).catch(() => {});
    }
  }

  async function persistSessionStreams() {
    if (!api.storage?.session) return;
    try {
      const tabStreamsObj = {};
      for (const [tid, list] of tabStreams.entries()) {
        tabStreamsObj[String(tid)] = Array.isArray(list) ? list.map(sanitizeStreamForSession) : [];
      }
      await callApi(api.storage.session, 'set', { tabStreamsObj });
    } catch {}
  }

  function setBoundedMap(map, key, value, maxSize) {
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    while (map.size > maxSize) {
      const oldestKey = map.keys().next().value;
      map.delete(oldestKey);
    }
  }

  function addBoundedSet(set, value, maxSize = 300) {
    if (set.has(value)) set.delete(value);
    set.add(value);
    while (set.size > maxSize) {
      const oldest = set.values().next().value;
      set.delete(oldest);
    }
  }

  function createClientJobId() {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
      return `cj_${globalThis.crypto.randomUUID()}`;
    }
    return `cj_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }

  async function rawFetchJson(path, method = 'GET', body = null, timeoutMs = 2500, token = '') {
    const base = settingsCache.serverUrl || DEFAULT_SERVER_URL;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = {
        'X-Siphra-Client': 'siphra-extension',
        'X-VoltDM-Client': 'voltdm-extension'
      };
      if (body !== null && method !== 'GET') {
        headers['Content-Type'] = 'application/json';
      }
      if (clientInstanceIdCache) {
        headers['X-Siphra-Client-Instance'] = clientInstanceIdCache;
        headers['X-VoltDM-Client-Instance'] = clientInstanceIdCache;
      }
      if (token) {
        headers['X-Siphra-Token'] = token;
        headers['X-VoltDM-Token'] = token;
      }
      const init = {
        method,
        headers,
        signal: controller.signal
      };
      if (body !== null && method !== 'GET') {
        init.body = JSON.stringify(body);
      }
      const res = await fetch(base + path, init);
      let data = null;
      try {
        data = await res.json();
      } catch {
        return { ok: false, status: res.status, error: 'Geçersiz JSON yanıtı' };
      }
      if (!data || typeof data !== 'object') {
        return { ok: false, status: res.status, error: 'Geçersiz JSON yanıtı' };
      }
      if (!res.ok) {
        return { ok: false, status: res.status, error: data.error || `HTTP ${res.status}`, ...data };
      }
      return { ok: true, ...data };
    } catch (err) {
      const isTimeout = err?.name === 'AbortError';
      return {
        ok: false,
        offline: !isTimeout,
        timedOut: isTimeout,
        error: isTimeout ? 'Siphra sunucusu zaman aşımına uğradı' : 'Siphra masaüstü uygulaması çevrimdışı'
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function ensureExtensionToken() {
    await ensureSettingsReady();
    return extensionTokenCache || '';
  }

  async function autoPairExtension(force = false) {
    await ensureSettingsReady();
    if (!force && extensionTokenCache) {
      return { ok: true, paired: true, clientId: clientIdCache };
    }
    if (!force && Date.now() < autoPairCooldownUntil) {
      return { ok: false, autoPairDisabled: autoPairDisabledCache, error: 'Otomatik eşleştirme beklemede' };
    }
    if (autoPairPromise) return autoPairPromise;

    autoPairPromise = (async () => {
      const meta = await getExtensionMetadataAsync();
      const res = await rawFetchJson('/api/pair/auto', 'POST', meta, 2500, '');
      const tok = res?.token || res?.extensionToken || '';
      if (res && res.ok && tok) {
        autoPairDisabledCache = false;
        autoPairCooldownUntil = 0;
        await saveExtensionToken(tok, res.clientId || clientIdCache);
        healthCache = { ts: Date.now(), online: true, data: healthCache.data, summary: healthCache.summary };
        markHeartbeatTs();
        return {
          ok: true,
          paired: true,
          autoPaired: true,
          clientId: res.clientId || clientIdCache,
          browser: res.browser || meta.browser
        };
      }
      if (res?.autoPairDisabled) {
        autoPairDisabledCache = true;
        autoPairCooldownUntil = Date.now() + 30000;
      } else if (res?.offline || res?.timedOut) {
        healthCache = { ts: Date.now(), online: false, data: null, summary: null };
        autoPairCooldownUntil = Date.now() + 3000;
      } else {
        autoPairCooldownUntil = Date.now() + 3000;
      }
      return res || { ok: false, error: 'Otomatik eşleştirme başarısız' };
    })().finally(() => {
      autoPairPromise = null;
    });

    return autoPairPromise;
  }

  async function pairWithCode(pairingCode) {
    await ensureSettingsReady();
    const code = String(pairingCode || '').trim();
    if (!code) return { ok: false, error: 'Eşleştirme kodu boş olamaz' };
    const meta = await getExtensionMetadataAsync();
    const res = await rawFetchJson('/api/bridge/pair', 'POST', {
      pairingCode: code,
      clientInstanceId: clientInstanceIdCache,
      ...meta
    }, 3000, '');
    const tok = res?.token || res?.extensionToken || '';
    if (res && res.ok && tok) {
      autoPairDisabledCache = false;
      autoPairCooldownUntil = 0;
      await saveExtensionToken(tok, res.clientId || clientIdCache);
      healthCache = { ts: Date.now(), online: true, data: healthCache.data, summary: healthCache.summary };
      markHeartbeatTs();
      return {
        ok: true,
        paired: true,
        clientId: res.clientId || clientIdCache,
        browser: res.browser || meta.browser
      };
    }
    return res || { ok: false, error: 'Eşleştirme başarısız' };
  }

  async function fetchBridge(path, method = 'GET', body = null, timeoutMs = 2500) {
    const isPublic =
      path === '/api/health' ||
      path === '/api/bridge/pair' ||
      path === '/api/pair/auto' ||
      path === '/api/bridge/pair/auto';
    if (isPublic) {
      const pubRes = await rawFetchJson(path, method, body, timeoutMs, '');
      if (path === '/api/health') {
        healthCache = {
          ts: Date.now(),
          online: Boolean(pubRes?.ok),
          data: pubRes?.ok ? pubRes : null,
          summary: pubRes?.ok ? healthCache.summary : null
        };
      }
      return pubRes;
    }

    let token = await ensureExtensionToken();
    if (!token) {
      const paired = await autoPairExtension(false);
      if (paired && paired.ok) {
        token = extensionTokenCache;
      }
    }

    let res = await rawFetchJson(path, method, body, timeoutMs, token);
    if (res.ok) {
      healthCache = {
        ts: Date.now(),
        online: true,
        data: healthCache.data,
        summary: path === '/api/stats/summary' ? res : healthCache.summary
      };
      markHeartbeatTs();
      return res;
    }
    if (res.offline || res.timedOut) {
      healthCache = { ts: Date.now(), online: false, data: null, summary: null };
      return res;
    }
    if (res.status === 401) {
      // If another concurrent request already rotated the token, retry directly with the fresh token
      if (token && extensionTokenCache && extensionTokenCache !== token) {
        res = await rawFetchJson(path, method, body, timeoutMs, extensionTokenCache);
        if (res.ok) {
          healthCache = {
            ts: Date.now(),
            online: true,
            data: healthCache.data,
            summary: path === '/api/stats/summary' ? res : healthCache.summary
          };
          markHeartbeatTs();
          return res;
        }
      }
      // Compare-and-swap clear so we never wipe a newer token issued by a concurrent auto-pair
      if (extensionTokenCache && extensionTokenCache === token && !autoPairPromise) {
        await saveExtensionToken('');
      }
      const rePaired = await autoPairExtension(true);
      if (rePaired && rePaired.ok && extensionTokenCache) {
        res = await rawFetchJson(path, method, body, timeoutMs, extensionTokenCache);
        if (res.ok) {
          healthCache = {
            ts: Date.now(),
            online: true,
            data: healthCache.data,
            summary: path === '/api/stats/summary' ? res : healthCache.summary
          };
          markHeartbeatTs();
          return res;
        }
      }
      return { ...res, pairingRequired: true, autoPairDisabled: autoPairDisabledCache };
    }
    return res;
  }

  /**
   * Verifies server reachability + live token validity and updates lastSeenAt on the desktop bridge.
   * Automatically refreshes token via POST /api/pair/auto if the server restarted or invalidated the token.
   */
  async function heartbeatAndVerifyToken({ force = false, allowPair = true, timeoutMs = 1500 } = {}) {
    await ensureSettingsReady();
    if (!force && heartbeatPromise) return heartbeatPromise;

    const task = (async () => {
      const token = await ensureExtensionToken();
      if (token) {
        const sumRes = await rawFetchJson('/api/stats/summary', 'GET', null, timeoutMs, token);
        if (sumRes && sumRes.ok) {
          healthCache = { ts: Date.now(), online: true, data: healthCache.data, summary: sumRes };
          markHeartbeatTs();
          return { ok: true, online: true, paired: true, summary: sumRes };
        }
        if (sumRes && (sumRes.offline || sumRes.timedOut)) {
          healthCache = { ts: Date.now(), online: false, data: null, summary: null };
          return { ok: false, online: false, paired: Boolean(extensionTokenCache), summary: null };
        }
        if (sumRes && sumRes.status === 401) {
          if (extensionTokenCache === token && !autoPairPromise) {
            await saveExtensionToken('');
          }
          if (allowPair) {
            const rePaired = await autoPairExtension(true);
            if (rePaired && rePaired.ok && extensionTokenCache) {
              const refreshedSum = await rawFetchJson('/api/stats/summary', 'GET', null, timeoutMs, extensionTokenCache);
              const summary = refreshedSum?.ok ? refreshedSum : null;
              healthCache = { ts: Date.now(), online: true, data: healthCache.data, summary };
              markHeartbeatTs();
              return { ok: true, online: true, paired: true, refreshed: true, summary };
            }
          }
          healthCache = { ts: Date.now(), online: true, data: healthCache.data, summary: null };
          return {
            ok: false,
            online: true,
            paired: false,
            pairingRequired: true,
            autoPairDisabled: autoPairDisabledCache,
            summary: null
          };
        }
      }

      // Unpaired: probe public /api/health first, then auto-pair if server is reachable
      const health = await rawFetchJson('/api/health', 'GET', null, timeoutMs, '');
      if (!health || !health.ok) {
        healthCache = { ts: Date.now(), online: false, data: null, summary: null };
        return { ok: false, online: false, paired: false, summary: null };
      }
      healthCache = { ts: Date.now(), online: true, data: health, summary: null };
      if (allowPair) {
        const paired = await autoPairExtension(force);
        if (paired && paired.ok && extensionTokenCache) {
          const sumRes = await rawFetchJson('/api/stats/summary', 'GET', null, timeoutMs, extensionTokenCache);
          const summary = sumRes?.ok ? sumRes : null;
          healthCache = { ts: Date.now(), online: true, data: health, summary };
          markHeartbeatTs();
          return { ok: true, online: true, paired: true, autoPaired: true, summary, health };
        }
      }
      return {
        ok: true,
        online: true,
        paired: Boolean(extensionTokenCache),
        autoPairDisabled: autoPairDisabledCache,
        summary: null,
        health
      };
    })();

    let wrapped;
    wrapped = task.finally(() => {
      if (heartbeatPromise === wrapped) heartbeatPromise = null;
    });
    heartbeatPromise = wrapped;
    return heartbeatPromise;
  }

  function ensureHeartbeatAlarm() {
    if (!api.alarms?.create) return;
    try {
      callApi(api.alarms, 'create', HEARTBEAT_ALARM_NAME, { periodInMinutes: 1 }).catch(() => {});
    } catch {}
  }

  if (api.alarms?.onAlarm) {
    api.alarms.onAlarm.addListener((alarm) => {
      if (alarm && alarm.name === HEARTBEAT_ALARM_NAME) {
        hydrateSession()
          .then(() => heartbeatAndVerifyToken({ force: false, allowPair: true, timeoutMs: 1500 }))
          .catch(() => {});
      }
    });
  }

  async function getTabSafe(tabId) {
    if (typeof tabId !== 'number' || tabId < 0) return null;
    try {
      return await callApi(api.tabs, 'get', tabId);
    } catch {
      return null;
    }
  }

  async function resolveTabCookieStoreId(tabId, tab = null, explicitStoreId = '') {
    if (explicitStoreId) {
      if (typeof tabId === 'number' && tabId >= 0) {
        tabCookieStoreMap.set(tabId, explicitStoreId);
      }
      return explicitStoreId;
    }
    if (tab?.cookieStoreId) {
      if (typeof tabId === 'number' && tabId >= 0) {
        tabCookieStoreMap.set(tabId, tab.cookieStoreId);
      }
      return tab.cookieStoreId;
    }
    if (typeof tabId === 'number' && tabId >= 0 && api.cookies?.getAllCookieStores) {
      try {
        const stores = await callApi(api.cookies, 'getAllCookieStores');
        if (Array.isArray(stores)) {
          for (const store of stores) {
            if (Array.isArray(store.tabIds) && store.tabIds.includes(tabId) && store.id) {
              tabCookieStoreMap.set(tabId, store.id);
              return store.id;
            }
          }
        }
      } catch {}
    }
    if (typeof tabId === 'number' && tabId >= 0 && tabCookieStoreMap.has(tabId)) {
      return tabCookieStoreMap.get(tabId);
    }
    return tab?.incognito ? 'incognito' : 'default';
  }

  function makeHeaderCacheKey(tabId, frameId, cookieStoreId, url) {
    const tid = typeof tabId === 'number' ? tabId : -1;
    const fid = typeof frameId === 'number' ? frameId : 0;
    const store = cookieStoreId || 'default';
    const origin = safeOrigin(url);
    const pathname = safePathname(url);
    return `${tid}|${fid}|${store}|${origin}|${pathname}`;
  }

  function pruneExpiredHeaderCache(now = Date.now()) {
    for (const [k, entry] of lastHeadersByContext.entries()) {
      if (!entry || now - entry.ts > HEADER_CACHE_TTL_MS) {
        lastHeadersByContext.delete(k);
      }
    }
    for (const [k, meta] of requestMetaById.entries()) {
      if (!meta || now - meta.ts > HEADER_CACHE_TTL_MS) {
        requestMetaById.delete(k);
      }
    }
  }

  function lookupCachedHeaders({ tabId, frameId, cookieStoreId, targetUrl }) {
    if (typeof tabId !== 'number' || tabId < 0) return null;
    const targetOrigin = safeOrigin(targetUrl);
    const targetPathname = safePathname(targetUrl);
    if (!targetOrigin) return null;
    const now = Date.now();
    const store = cookieStoreId || 'default';

    if (typeof frameId === 'number') {
      const exactKey = makeHeaderCacheKey(tabId, frameId, store, targetUrl);
      const exact = lastHeadersByContext.get(exactKey);
      if (exact) {
        if (now - exact.ts <= HEADER_CACHE_TTL_MS &&
            exact.tabId === tabId &&
            exact.cookieStoreId === store &&
            exact.origin === targetOrigin &&
            exact.pathname === targetPathname) {
          return exact.headers;
        }
        lastHeadersByContext.delete(exactKey);
      }
      return null;
    }

    // When caller does not have frameId (e.g. downloads.onCreated), match only exact tabId + cookieStoreId + origin + pathname
    for (const [k, entry] of lastHeadersByContext.entries()) {
      if (!entry || now - entry.ts > HEADER_CACHE_TTL_MS) {
        lastHeadersByContext.delete(k);
        continue;
      }
      if (
        entry.tabId === tabId &&
        entry.cookieStoreId === store &&
        entry.origin === targetOrigin &&
        entry.pathname === targetPathname
      ) {
        return entry.headers;
      }
    }
    return null;
  }

  async function getCookiesString(targetUrl, tab, resolvedStoreId = '', isCrossOrigin = false) {
    if (!targetUrl || !api.cookies?.getAll) return '';
    try {
      const query = { url: targetUrl };
      let storeId = tab?.cookieStoreId || '';
      if (!storeId && resolvedStoreId && resolvedStoreId !== 'default' && resolvedStoreId !== 'incognito') {
        storeId = resolvedStoreId;
      }
      if (!storeId && typeof tab?.id === 'number' && tab.id >= 0 && api.cookies?.getAllCookieStores) {
        const stores = await callApi(api.cookies, 'getAllCookieStores');
        if (Array.isArray(stores)) {
          const match = stores.find((s) => Array.isArray(s.tabIds) && s.tabIds.includes(tab.id));
          if (match?.id) storeId = match.id;
        }
      }
      // Never mix incognito or unknown tab context into default profile cookie store
      if (!storeId && tab?.incognito) {
        return '';
      }
      if (storeId) {
        query.storeId = storeId;
      } else if (!tab) {
        return '';
      }
      const list = await callApi(api.cookies, 'getAll', query);
      if (!Array.isArray(list) || list.length === 0) return '';
      const filtered = isCrossOrigin
        ? list.filter((c) => {
            const ss = String(c?.sameSite || '').toLowerCase();
            return ss !== 'strict' && ss !== 'lax';
          })
        : list;
      if (filtered.length === 0) return '';
      return filtered.map((c) => `${c.name}=${c.value}`).join('; ');
    } catch {
      return '';
    }
  }

  function isCrossOriginRequest(targetUrl, contextUrl) {
    if (!targetUrl || !contextUrl) return false;
    try {
      return new URL(targetUrl).origin !== new URL(contextUrl).origin;
    } catch {
      return true;
    }
  }

  async function buildRequestHeaders(targetUrl, pageUrl, tabId, explicitHeaders = {}, preloadedTab = undefined, frameId = 0, explicitStoreId = '') {
    const targetOrigin = safeOrigin(targetUrl);
    const tab = preloadedTab !== undefined ? preloadedTab : await getTabSafe(tabId);
    const cookieStoreId = await resolveTabCookieStoreId(tabId, tab, explicitStoreId);

    // Strictly scoped to exact tabId + frameId + cookieStoreId + origin + pathname; NEVER falls back to pageUrl
    const cached = lookupCachedHeaders({
      tabId,
      frameId,
      cookieStoreId,
      targetUrl
    }) || {};

    // Explicit headers from a captured request/stream are only trusted for Cookie/Authorization if origin/context matches
    const explicitOriginOk = !explicitHeaders._origin || explicitHeaders._origin === targetOrigin;
    const explicitTabOk = explicitHeaders._tabId === undefined || explicitHeaders._tabId === tabId;
    const explicitStoreOk = !explicitHeaders._cookieStoreId || explicitHeaders._cookieStoreId === cookieStoreId;
    const allowExplicitSecrets = explicitOriginOk && explicitTabOk && explicitStoreOk;

    let cookie = (allowExplicitSecrets && explicitHeaders.cookie) ? explicitHeaders.cookie : (cached.cookie || '');
    const contextUrl = tab?.url || pageUrl || '';
    if (!cookie && targetUrl && /^https?:\/\//i.test(targetUrl)) {
      const crossOrigin = isCrossOriginRequest(targetUrl, contextUrl);
      cookie = await getCookiesString(targetUrl, tab, cookieStoreId, crossOrigin);
    }

    const authorization = (allowExplicitSecrets && explicitHeaders.authorization)
      ? explicitHeaders.authorization
      : (cached.authorization || '');

    return {
      referer: explicitHeaders.referer || cached.referer || pageUrl || '',
      cookie,
      userAgent: explicitHeaders.userAgent || cached.userAgent || navigator.userAgent || '',
      origin: explicitHeaders.origin || cached.origin || (pageUrl ? safeOrigin(pageUrl) : ''),
      authorization
    };
  }

  async function updateBadge(tabId) {
    if (!actionApi || typeof tabId !== 'number' || tabId < 0) return;
    const list = tabStreams.get(tabId) || [];
    const text = list.length > 0 ? String(list.length) : '';
    try {
      await callApi(actionApi, 'setBadgeText', { tabId, text });
      if (list.length > 0) {
        if (typeof actionApi.setBadgeBackgroundColor === 'function') {
          await callApi(actionApi, 'setBadgeBackgroundColor', { tabId, color: '#8FD3E8' });
        }
        if (typeof actionApi.setBadgeTextColor === 'function') {
          await callApi(actionApi, 'setBadgeTextColor', { tabId, color: '#08090D' });
        }
      }
    } catch {}
  }

  async function flashBadge(tabId, text, color, durationMs = 1800) {
    if (!actionApi || typeof tabId !== 'number' || tabId < 0) return;
    try {
      await callApi(actionApi, 'setBadgeText', { tabId, text });
      if (typeof actionApi.setBadgeBackgroundColor === 'function') {
        await callApi(actionApi, 'setBadgeBackgroundColor', { tabId, color });
      }
      if (typeof actionApi.setBadgeTextColor === 'function') {
        await callApi(actionApi, 'setBadgeTextColor', { tabId, color: '#08090D' });
      }
      setTimeout(() => {
        updateBadge(tabId);
      }, durationMs);
    } catch {}
  }

  function parseHeaderMap(headersArr) {
    const out = {};
    if (!Array.isArray(headersArr)) return out;
    for (const h of headersArr) {
      if (!h || !h.name) continue;
      out[h.name.toLowerCase()] = h.value || '';
    }
    return out;
  }

  function parseResponseSize(resHeaders) {
    const cr = resHeaders['content-range'];
    if (cr) {
      const m = cr.match(/\/(\d+)\s*$/);
      if (m) return Number(m[1]);
    }
    const cl = resHeaders['content-length'];
    if (cl && /^\d+$/.test(cl.trim())) {
      return Number(cl.trim());
    }
    return 0;
  }

  function parseDispositionFilename(headerVal) {
    if (!headerVal) return '';
    const mStar = headerVal.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')?([^;\r\n]+)/i);
    if (mStar && mStar[1]) {
      try {
        return decodeURIComponent(mStar[1].trim().replace(/^["']|["']$/g, ''));
      } catch {
        return mStar[1].trim().replace(/^["']|["']$/g, '');
      }
    }
    const mBasic = headerVal.match(/filename\s*=\s*"((?:[^"\\]|\\.)*)"|filename\s*=\s*([^;\r\n]+)/i);
    if (mBasic) {
      const raw = mBasic[1] !== undefined ? mBasic[1].replace(/\\(.)/g, '$1') : (mBasic[2] || '');
      return raw.trim().replace(/^["']|["']$/g, '');
    }
    return '';
  }

  function classifyMediaResponse(url, resHeaders) {
    const rawCt = (resHeaders['content-type'] || '').split(';')[0].trim().toLowerCase();
    const ext = getUrlExtension(url);
    if (isSuppressedMediaChunk(url, rawCt)) return null;

    let streamType = null;
    let isPlaylist = false;
    const lowerUrl = String(url || '').toLowerCase();
    let pathname = '';
    try {
      pathname = new URL(url).pathname.toLowerCase();
    } catch {}

    const isMetaCdn = isInstagramMetaCdnUrl(url);
    const isMetaRange = isMetaCdn && hasMetaByteRangeParams(url);
    const metaEfg = isMetaCdn ? parseMetaEfgHint(url) : null;

    if (
      ext === 'm3u8' ||
      rawCt === 'application/vnd.apple.mpegurl' ||
      rawCt === 'application/x-mpegurl' ||
      rawCt === 'audio/mpegurl' ||
      rawCt === 'audio/x-mpegurl' ||
      ((rawCt === 'text/plain' || rawCt === 'application/octet-stream') &&
        (/\.m3u8(\?|$)/i.test(lowerUrl) || /(hls|playlist|master|sublist).*\.txt$/i.test(pathname)))
    ) {
      streamType = 'hls';
      isPlaylist = true;
    } else if (ext === 'mpd' || rawCt === 'application/dash+xml' || (rawCt === 'text/plain' && /\.mpd(\?|$)/i.test(lowerUrl))) {
      streamType = 'dash';
      isPlaylist = true;
    } else if (rawCt.startsWith('video/')) {
      streamType = metaEfg?.isAudio ? 'audio' : 'video';
    } else if (rawCt.startsWith('audio/')) {
      streamType = 'audio';
    } else if ((!rawCt || rawCt === 'application/octet-stream' || rawCt === 'binary/octet-stream') && DIRECT_MEDIA_EXTENSIONS.has(ext)) {
      streamType = metaEfg?.isAudio || ['mp3', 'm4a', 'aac', 'opus', 'flac', 'ogg', 'wav'].includes(ext) ? 'audio' : 'video';
    } else if (
      isMetaCdn &&
      (!rawCt || rawCt === 'application/octet-stream' || rawCt === 'binary/octet-stream') &&
      (isMetaRange || metaEfg?.isVideo || metaEfg?.isAudio || isMetaVideoPath(pathname))
    ) {
      streamType = metaEfg?.isAudio ? 'audio' : 'video';
    } else if (PLAYLIST_EXTENSIONS.has(ext)) {
      streamType = ext === 'm3u8' ? 'hls' : 'dash';
      isPlaylist = true;
    }

    if (!streamType) return null;

    const hasContentRangeTotal = Boolean((resHeaders['content-range'] || '').match(/\/(\d+)\s*$/));
    const size = parseResponseSize(resHeaders);
    const minBytes = (settingsCache.minSizeKb || 100) * 1024;
    // Meta/Instagram MSE players fetch small byte-range chunks (?bytestart=...&byteend=...)
    // whose Content-Length is only the chunk size, not the full media file size.
    if (!isPlaylist && !isMetaRange && size > 0 && size < minBytes) {
      return null;
    }

    const canonicalUrl = isMetaRange ? stripMetaByteRangeParams(url) : url;
    const reportedSize = isMetaRange && !hasContentRangeTotal ? null : (size > 0 ? size : null);

    return {
      streamType,
      isPlaylist,
      canonicalUrl,
      mimeType: rawCt && !rawCt.endsWith('octet-stream')
        ? rawCt
        : (streamType === 'hls' ? 'application/vnd.apple.mpegurl' : streamType === 'audio' ? 'audio/mp4' : 'video/mp4'),
      size: reportedSize,
      qualityHint: metaEfg?.qualityHint || extractQualityHint(canonicalUrl, streamType)
    };
  }

  // --- webRequest Listeners (Feature-Detected extraHeaders) ---
  function registerWebRequestListeners() {
    if (!api.webRequest) return;

    const onBeforeSendHeadersHandler = (details) => {
      if (!details || isLocalOrSpecialUrl(details.url)) return;
      const h = parseHeaderMap(details.requestHeaders);
      const frameId = typeof details.frameId === 'number' ? details.frameId : 0;
      const cookieStoreId = details.cookieStoreId || tabCookieStoreMap.get(details.tabId) || 'default';
      const origin = safeOrigin(details.url);
      const pathname = safePathname(details.url);
      const now = Date.now();
      const capturedHeaders = {
        referer: h['referer'] || details.originUrl || details.documentUrl || '',
        cookie: h['cookie'] || '',
        origin: h['origin'] || '',
        userAgent: h['user-agent'] || '',
        authorization: h['authorization'] || ''
      };
      const meta = {
        url: details.url,
        origin,
        pathname,
        tabId: details.tabId,
        frameId,
        cookieStoreId,
        initiator: details.initiator || details.originUrl || details.documentUrl || '',
        headers: {
          ...capturedHeaders,
          _origin: origin,
          _tabId: details.tabId,
          _cookieStoreId: cookieStoreId
        },
        ts: now
      };
      setBoundedMap(requestMetaById, details.requestId, meta, 1000);
      if (typeof details.tabId === 'number' && details.tabId >= 0 && origin) {
        const ctxKey = makeHeaderCacheKey(details.tabId, frameId, cookieStoreId, details.url);
        setBoundedMap(lastHeadersByContext, ctxKey, {
          tabId: details.tabId,
          frameId,
          cookieStoreId,
          origin,
          pathname,
          headers: capturedHeaders,
          ts: now
        }, 500);
      }
      if (lastHeadersByContext.size > 400) {
        pruneExpiredHeaderCache(now);
      }
    };

    const onHeadersReceivedHandler = async (details) => {
      try {
        await hydrateSession();
        if (!details || details.tabId < 0) return;
        if (details.statusCode < 200 || details.statusCode >= 400) return;
        if (isLocalOrSpecialUrl(details.url)) return;

        const resHeaders = parseHeaderMap(details.responseHeaders);

        // Cache Content-Disposition / Content-Length metadata for extensionless/CDN download interception
        const disp = resHeaders['content-disposition'] || '';
        const dispName = parseDispositionFilename(disp);
        const isAttachment = /\battachment\b/i.test(disp) || Boolean(dispName);
        const contentLength = parseResponseSize(resHeaders);
        const rawCt = (resHeaders['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (isAttachment || contentLength > 102400) {
          setBoundedMap(lastResMetaByUrl, normalizeUrl(details.url), {
            filenameFromDisposition: dispName,
            contentLength: contentLength > 0 ? contentLength : null,
            contentType: rawCt,
            isAttachment
          }, 400);
        }

        // Finding #4: Do NOT auto-capture or probe private/loopback/local network media streams
        if (isPrivateOrLocalHostUrl(details.url)) return;

        const media = classifyMediaResponse(details.url, resHeaders);
        if (!media) return;

        const tab = await getTabSafe(details.tabId);
        const frameId = typeof details.frameId === 'number' ? details.frameId : 0;
        const cookieStoreId = await resolveTabCookieStoreId(details.tabId, tab, details.cookieStoreId || '');
        const pageUrl = tab?.url || details.originUrl || details.documentUrl || '';
        const pageTitle = tab?.title || '';
        const reqMeta = requestMetaById.get(details.requestId);
        const headers = await buildRequestHeaders(
          details.url,
          pageUrl,
          details.tabId,
          reqMeta?.headers || {},
          tab,
          frameId,
          cookieStoreId
        );

        const captureUrl = media.canonicalUrl || details.url;
        const normUrl = normalizeUrl(captureUrl);
        const list = tabStreams.get(details.tabId) || [];
        const existingIdx = list.findIndex((s) => normalizeUrl(s.url) === normUrl && (s.frameId ?? 0) === frameId);

        const streamEntry = {
          id: existingIdx >= 0 ? list[existingIdx].id : `st_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          url: captureUrl,
          origin: safeOrigin(captureUrl),
          pageUrl,
          pageTitle,
          tabId: details.tabId,
          frameId,
          cookieStoreId,
          mimeType: media.mimeType,
          streamType: media.streamType,
          size: media.size ?? (existingIdx >= 0 ? list[existingIdx].size : null),
          qualityHint: media.qualityHint,
          headers,
          detectedAt: Date.now()
        };

        if (existingIdx >= 0) {
          list[existingIdx] = streamEntry;
        } else if (streamEntry.streamType === 'audio') {
          // Keep video/HLS/DASH tracks ahead of audio-only DASH chunks in the tab list
          const firstAudioIdx = list.findIndex((s) => s.streamType === 'audio');
          if (firstAudioIdx >= 0) {
            list.splice(firstAudioIdx, 0, streamEntry);
          } else {
            list.push(streamEntry);
          }
          if (list.length > 30) list.length = 30;
        } else {
          list.unshift(streamEntry);
          if (list.length > 30) list.length = 30;
        }
        tabStreams.set(details.tabId, list);

        // Notify content script & open popup immediately (strip raw cookie/auth from broadcast)
        const streamBroadcast = {
          type: 'SIPHRA_STREAM_DETECTED',
          stream: sanitizeStreamForSession(streamEntry),
          streams: list.map(sanitizeStreamForSession)
        };
        if (api.tabs?.sendMessage && details.tabId >= 0) {
          void sendTabMessage(details.tabId, streamBroadcast);
        }
        if (api.runtime?.sendMessage) {
          try {
            if (globalThis.browser) {
              Promise.resolve(api.runtime.sendMessage(streamBroadcast)).catch(() => {});
            } else {
              const ret = api.runtime.sendMessage(streamBroadcast, () => {
                void api.runtime?.lastError;
              });
              ret?.catch?.(() => {});
            }
          } catch {}
        }

        await persistSessionStreams();
        await updateBadge(details.tabId);

        // Report to Siphra Desktop (best-effort)
        fetchBridge('/api/ext/sniffed', 'POST', streamEntry, 1200).catch(() => {});
      } catch {}
    };

    const reqSpec = ['requestHeaders'];
    if (api.webRequest.OnBeforeSendHeadersOptions?.EXTRA_HEADERS) {
      reqSpec.push('extraHeaders');
    }
    const resSpec = ['responseHeaders'];
    if (api.webRequest.OnHeadersReceivedOptions?.EXTRA_HEADERS) {
      resSpec.push('extraHeaders');
    }

    try {
      api.webRequest.onBeforeSendHeaders.addListener(
        onBeforeSendHeadersHandler,
        { urls: ['<all_urls>'] },
        reqSpec
      );
    } catch {
      api.webRequest.onBeforeSendHeaders.addListener(
        onBeforeSendHeadersHandler,
        { urls: ['<all_urls>'] },
        ['requestHeaders']
      );
    }

    try {
      api.webRequest.onHeadersReceived.addListener(
        onHeadersReceivedHandler,
        { urls: ['<all_urls>'] },
        resSpec
      );
    } catch {
      api.webRequest.onHeadersReceived.addListener(
        onHeadersReceivedHandler,
        { urls: ['<all_urls>'] },
        ['responseHeaders']
      );
    }
  }

  function clearTabCaches(tabId) {
    const prefix = `${tabId}|`;
    for (const k of lastHeadersByContext.keys()) {
      if (k.startsWith(prefix)) lastHeadersByContext.delete(k);
    }
    for (const k of probeCache.keys()) {
      if (k.startsWith(prefix)) probeCache.delete(k);
    }
  }

  // --- Tab Lifecycle Cleanup ---
  if (api.tabs?.onRemoved) {
    api.tabs.onRemoved.addListener(async (tabId) => {
      try { await hydrateSession(); } catch { return; }
      tabStreams.delete(tabId);
      tabUrlTrack.delete(tabId);
      tabCookieStoreMap.delete(tabId);
      clearTabCaches(tabId);
      await persistSessionStreams();
      fetchBridge(`/api/ext/sniffed?tabId=${encodeURIComponent(tabId)}`, 'DELETE', null, 800).catch(() => {});
    });
  }

  if (api.tabs?.onUpdated) {
    api.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
      if (tab?.cookieStoreId) {
        tabCookieStoreMap.set(tabId, tab.cookieStoreId);
      }
      if (!changeInfo.url) return;
      try { await hydrateSession(); } catch { return; }
      const prev = tabUrlTrack.get(tabId) || tabStreams.get(tabId)?.[0]?.pageUrl || '';
      tabUrlTrack.set(tabId, changeInfo.url);
      if (prev && isSignificantUrlChange(prev, changeInfo.url)) {
        if (isInstagramHost(prev) && isInstagramHost(changeInfo.url)) {
          // Instagram Reels/Feed preloads the next video into MSE before history.pushState updates the URL;
          // retain recently buffered streams for this tab instead of wiping them on SPA scroll.
          const cutoff = Date.now() - 30000;
          const kept = (tabStreams.get(tabId) || [])
            .filter((s) => s && typeof s.detectedAt === 'number' && s.detectedAt >= cutoff)
            .slice(0, 12);
          if (kept.length > 0) {
            tabStreams.set(tabId, kept);
          } else {
            tabStreams.delete(tabId);
          }
          await persistSessionStreams();
          await updateBadge(tabId);
        } else {
          tabStreams.delete(tabId);
          clearTabCaches(tabId);
          await persistSessionStreams();
          await updateBadge(tabId);
          fetchBridge(`/api/ext/sniffed?tabId=${encodeURIComponent(tabId)}`, 'DELETE', null, 800).catch(() => {});
        }
      }
    });
  }

  const INTERCEPT_MIME_SET = new Set([
    'application/zip',
    'application/x-zip-compressed',
    'application/x-rar-compressed',
    'application/vnd.rar',
    'application/x-7z-compressed',
    'application/gzip',
    'application/x-gzip',
    'application/x-tar',
    'application/x-bzip2',
    'application/x-xz',
    'application/x-iso9660-image',
    'application/x-msdownload',
    'application/vnd.microsoft.portable-executable',
    'application/x-msi',
    'application/vnd.android.package-archive',
    'application/x-apple-diskimage',
    'application/pdf',
    'application/octet-stream',
    'binary/octet-stream'
  ]);

  // --- Automatic Download Interception (downloads.onCreated + Chromium onDeterminingFilename) ---
  function shouldInterceptDownload(item) {
    if (!item || !item.url) return false;
    if (item.byExtensionId) return false;
    if (handledDownloadIds.has(item.id)) return false;
    if (Date.now() < shiftBypassUntil) return false;
    const targetUrl = item.finalUrl || item.url;
    if (isLocalOrSpecialUrl(targetUrl)) return false;

    const norm = normalizeUrl(targetUrl);
    if (bypassUrls.has(norm)) {
      bypassUrls.delete(norm);
      return false;
    }

    try {
      const host = new URL(targetUrl).hostname.toLowerCase();
      if ((settingsCache.ignoredHosts || []).some((h) => host === h || host.endsWith('.' + h))) {
        return false;
      }
    } catch {}

    const cachedRes = lastResMetaByUrl.get(norm) || lastResMetaByUrl.get(normalizeUrl(item.url));
    const extFromUrl = getUrlExtension(targetUrl);
    const extFromName = item.filename ? getUrlExtension('https://x/' + item.filename.replace(/\\/g, '/')) : '';
    const extFromCached = cachedRes?.filenameFromDisposition ? getUrlExtension('https://x/' + cachedRes.filenameFromDisposition) : '';
    const ext = extFromName || extFromCached || extFromUrl;
    if (ext && INTERCEPT_EXTENSIONS.has(ext)) return true;

    const effectiveSize = (typeof item.fileSize === 'number' && item.fileSize > 0)
      ? item.fileSize
      : (item.totalBytes > 0 ? item.totalBytes : cachedRes?.contentLength || 0);
    if (effectiveSize > 102400) return true;
    if (cachedRes?.isAttachment) return true;

    const mime = (item.mime || cachedRes?.contentType || '').split(';')[0].trim().toLowerCase();
    if (mime.startsWith('video/') || mime.startsWith('audio/') || INTERCEPT_MIME_SET.has(mime)) {
      return true;
    }

    return false;
  }

  function extractBasename(filepath) {
    if (!filepath) return '';
    const parts = String(filepath).replace(/\\/g, '/').split('/');
    return parts[parts.length - 1] || '';
  }

  function hasAcceptedHandoff(response) {
    if (response?.ok === true && response.pending === true &&
        typeof response.pendingId === 'string' && response.pendingId.trim()) return true;
    const id = response?.download?.id;
    return response?.ok === true && (
      (typeof id === 'string' && id.trim().length > 0) ||
      (Number.isSafeInteger(id) && id > 0)
    );
  }

  async function cancelAndEraseBrowserDownload(downloadId) {
    try {
      await callApi(api.downloads, 'cancel', downloadId);
    } catch {}
    try {
      await callApi(api.downloads, 'erase', { id: downloadId });
    } catch {}
  }

  async function interceptBrowserDownload(item, explicitFilename = '') {
    if (!item || typeof item.id !== 'number') return false;
    if (handledDownloadIds.has(item.id)) return false;
    if (item.state && item.state !== 'in_progress') return false;
    addBoundedSet(handledDownloadIds, item.id);

    const targetUrl = item.finalUrl || item.url;
    const norm = normalizeUrl(targetUrl);
    const cachedRes = lastResMetaByUrl.get(norm) || lastResMetaByUrl.get(normalizeUrl(item.url));

    // Zero-lag offline bypass: if Siphra was just confirmed unreachable, never pause or touch the browser download
    if (healthCache.online === false && Date.now() - healthCache.ts < OFFLINE_FAST_BYPASS_MS) {
      return false;
    }

    // Check desktop bridge reachability BEFORE pausing the browser download so non-resumable URLs are never broken when Siphra is offline
    const health = await fetchBridge('/api/health', 'GET', null, 450);
    if (!health || !health.ok || health.autoCapture === false) {
      return false;
    }

    let didPause = false;
    try {
      await callApi(api.downloads, 'pause', item.id);
      didPause = true;
    } catch {}

    const safeResume = async () => {
      if (!didPause) return;
      try {
        await callApi(api.downloads, 'resume', item.id);
      } catch {}
    };

    try {
      const tabId = typeof item.tabId === 'number' ? item.tabId : -1;
      const preloadedTab = tabId >= 0 ? await getTabSafe(tabId) : (item.incognito ? { incognito: true } : null);
      const headers = await buildRequestHeaders(
        targetUrl,
        item.referrer || '',
        tabId,
        {},
        preloadedTab,
        null
      );
      const resolvedName = extractBasename(explicitFilename || item.filename || cachedRes?.filenameFromDisposition || '');
      const effectiveSize = item.fileSize > 0 ? item.fileSize : (item.totalBytes > 0 ? item.totalBytes : cachedRes?.contentLength || undefined);
      const clientJobId = createClientJobId();
      const payload = {
        clientJobId,
        url: targetUrl,
        pageUrl: item.referrer || headers.referer || '',
        filename: resolvedName || undefined,
        mimeType: item.mime || cachedRes?.contentType || undefined,
        fileSize: effectiveSize,
        referer: headers.referer,
        cookie: headers.cookie,
        userAgent: headers.userAgent,
        origin: headers.origin,
        headers,
        source: 'browser-intercept',
        userInitiated: true,
        autoStart: true
      };

      const res = await fetchBridge('/api/downloads', 'POST', payload, 10000);
      if (hasAcceptedHandoff(res)) {
        await cancelAndEraseBrowserDownload(item.id);
        return true;
      }

      // Finding #28: On timeout or uncertain server error, verify /api/bridge/job/:clientJobId before resuming
      if (res && (res.timedOut || (typeof res.status === 'number' && res.status >= 500))) {
        const jobCheck = await fetchBridge(`/api/bridge/job/${encodeURIComponent(clientJobId)}`, 'GET', null, 1500);
        if (hasAcceptedHandoff(jobCheck)) {
          await cancelAndEraseBrowserDownload(item.id);
          return true;
        }
        if (res.timedOut) {
          fetchBridge(`/api/bridge/job/${encodeURIComponent(clientJobId)}`, 'DELETE', null, 800).catch(() => {});
        }
      }

      await safeResume();
      return false;
    } catch {
      await safeResume();
      return false;
    }
  }

  // Firefox has no filename event. Use the initial filename and response metadata here.
  // Firefox/Zen only exposes onCreated. Both Chromium events share the same
  // eligibility checks and interceptBrowserDownload claims the ID before I/O.
  async function handleDownload(item) {
    try {
      await hydrateSession();
      if (settingsCache.autoCapture && shouldInterceptDownload(item)) {
        await interceptBrowserDownload(item, item.filename);
      }
    } catch {
      // Leave the native download alone when settings are unavailable.
    }
  }

  api.downloads?.onCreated?.addListener(handleDownload);
  api.downloads?.onDeterminingFilename?.addListener?.((item, suggest) => {
    // Never block Chromium's filename suggestion on bridge I/O.
    try { suggest(); } catch {}
    void handleDownload(item);
  });

  // --- Right-Click Context Menus ---
  function ensureContextMenus() {
    if (!api.contextMenus) return Promise.resolve();
    if (contextMenusPromise) return contextMenusPromise;
    contextMenusPromise = (async () => {
      try {
        await callApi(api.contextMenus, 'removeAll');
      } catch {}
      const swallow = () => { void api.runtime?.lastError; };
      try {
        if (globalThis.browser) {
          api.contextMenus.create({
            id: 'siphra-download-link',
            title: 'Siphra ile İndir (Paralel Hızlandırıcı)',
            contexts: ['link', 'video', 'audio', 'image']
          });
          api.contextMenus.create({
            id: 'siphra-download-page-video',
            title: 'Bu Sayfadaki Videoyu Siphra ile İndir',
            contexts: ['page', 'video']
          });
        } else {
          api.contextMenus.create({
            id: 'siphra-download-link',
            title: 'Siphra ile İndir (Paralel Hızlandırıcı)',
            contexts: ['link', 'video', 'audio', 'image']
          }, swallow);
          api.contextMenus.create({
            id: 'siphra-download-page-video',
            title: 'Bu Sayfadaki Videoyu Siphra ile İndir',
            contexts: ['page', 'video']
          }, swallow);
        }
      } catch {}
    })().finally(() => {
      contextMenusPromise = null;
    });
    return contextMenusPromise;
  }

  if (api.runtime?.onInstalled) {
    api.runtime.onInstalled.addListener(() => {
      ensureContextMenus();
      ensureHeartbeatAlarm();
      heartbeatAndVerifyToken({ force: true, allowPair: true }).catch(() => {});
    });
  }
  if (api.runtime?.onStartup) {
    api.runtime.onStartup.addListener(() => {
      ensureContextMenus();
      ensureHeartbeatAlarm();
      heartbeatAndVerifyToken({ force: false, allowPair: true }).catch(() => {});
    });
  }

  if (api.contextMenus?.onClicked) {
    api.contextMenus.onClicked.addListener(async (info, tab) => {
      try { await hydrateSession(); } catch { return; }
      const tabId = tab?.id ?? -1;
      const frameId = typeof info.frameId === 'number' ? info.frameId : 0;
      const pageUrl = info.pageUrl || tab?.url || '';
      if (info.menuItemId === 'siphra-download-link') {
        const targetUrl = info.linkUrl || info.srcUrl || pageUrl;
        if (!targetUrl || isLocalOrSpecialUrl(targetUrl)) return;
        const headers = await buildRequestHeaders(targetUrl, pageUrl, tabId, {}, tab, frameId, tab?.cookieStoreId || '');
        const res = await fetchBridge('/api/downloads', 'POST', {
          url: targetUrl,
          pageUrl,
          referer: headers.referer,
          cookie: headers.cookie,
          userAgent: headers.userAgent,
          origin: headers.origin,
          headers,
          source: 'context-menu',
          userInitiated: true,
          allowPrivateNetwork: isPrivateOrLocalHostUrl(targetUrl) ? true : undefined,
          autoStart: true
        }, 6000);
        if (tabId >= 0) {
          flashBadge(tabId, res.ok ? 'OK' : '!', res.ok ? '#10B981' : '#EF4444');
        }
      } else if (info.menuItemId === 'siphra-download-page-video') {
        if (!pageUrl || isLocalOrSpecialUrl(pageUrl)) return;
        const headers = await buildRequestHeaders(pageUrl, pageUrl, tabId, {}, tab, frameId, tab?.cookieStoreId || '');
        const res = await fetchBridge('/api/downloads', 'POST', {
          url: pageUrl,
          pageUrl,
          title: tab?.title || undefined,
          quality: 'best',
          referer: headers.referer,
          cookie: headers.cookie,
          userAgent: headers.userAgent,
          origin: headers.origin,
          headers,
          source: 'context-menu',
          userInitiated: true,
          allowPrivateNetwork: isPrivateOrLocalHostUrl(pageUrl) ? true : undefined,
          autoStart: true
        }, 6000);
        if (tabId >= 0) {
          flashBadge(tabId, res.ok ? 'OK' : '!', res.ok ? '#10B981' : '#EF4444');
        }
      }
    });
  }

  // --- Internal Messaging Contract (content-overlay.js & popup.js) ---
  async function handleMessage(msg, sender) {
    await hydrateSession();
    if (!msg || typeof msg !== 'object') return { ok: false, error: 'Geçersiz mesaj' };

    // Accept messages from tabs injected before an extension update.
    const type = String(msg.type || msg.action || '').replace(/^VOLTDM_/, 'SIPHRA_');
    const senderTabId = sender?.tab?.id ?? -1;
    const tabId = typeof msg.tabId === 'number' ? msg.tabId : senderTabId;
    const frameId = typeof msg.frameId === 'number' ? msg.frameId : (typeof sender?.frameId === 'number' ? sender.frameId : 0);

    switch (type) {
      case 'SIPHRA_PAIR_EXTENSION': {
        return await pairWithCode(msg.pairingCode || msg.code);
      }

      case 'SIPHRA_AUTO_PAIR': {
        return await autoPairExtension(Boolean(msg.force));
      }

      case 'SIPHRA_GET_SUMMARY': {
        const res = await fetchBridge('/api/stats/summary', 'GET', null, 1500);
        if (res && res.ok) {
          return { ok: true, online: true, paired: true, summary: res };
        }
        return {
          ok: false,
          online: !(res?.offline || res?.timedOut),
          offline: Boolean(res?.offline || res?.timedOut),
          pairingRequired: Boolean(res?.pairingRequired),
          autoPairDisabled: Boolean(res?.autoPairDisabled ?? autoPairDisabledCache),
          error: res?.error || 'Özet alınamadı'
        };
      }

      case 'SIPHRA_STATUS':
      case 'status': {
        const [hb, meta] = await Promise.all([
          heartbeatAndVerifyToken({ force: false, allowPair: true, timeoutMs: 1500 }),
          getExtensionMetadataAsync()
        ]);
        const health = hb.health || healthCache.data;
        if (hb.online && health) {
          if (!autoCaptureDirty && typeof health.autoCapture === 'boolean' && health.autoCapture !== settingsCache.autoCapture) {
            await saveSettings({ autoCapture: health.autoCapture }, {});
          }
          if (!languageDirty && (health.language === 'tr' || health.language === 'en') && health.language !== settingsCache.language) {
            await saveSettings({ language: health.language }, {});
          }
        }
        return {
          ok: true,
          online: Boolean(hb.online),
          paired: Boolean(hb.paired && extensionTokenCache),
          clientId: clientIdCache || null,
          browser: meta.browser,
          browserLabel: meta.browserLabel,
          extensionVersion: meta.extensionVersion,
          autoPairDisabled: Boolean(hb.autoPairDisabled ?? autoPairDisabledCache),
          autoCapture: Boolean(settingsCache.autoCapture),
          language: settingsCache.language || 'tr',
          summary: hb.summary || null,
          health: hb.online ? health : null
        };
      }

      case 'SIPHRA_SET_AUTOCAPTURE': {
        const enabled = Boolean(msg.enabled);
        // Finding #44: Extension role must not call /api/settings; keep extension autoCapture preference local
        await saveSettings({ autoCapture: enabled }, { autoCaptureDirty: false });
        return { ok: true, autoCapture: enabled };
      }

      case 'SIPHRA_SET_LANGUAGE': {
        const lang = msg.language === 'en' ? 'en' : 'tr';
        await saveSettings({ language: lang }, { languageDirty: false });
        broadcastPrefsToTabs({ language: lang });
        return { ok: true, language: lang };
      }

      case 'SIPHRA_GET_OVERLAY_PREFS':
      case 'SIPHRA_GET_SITE_PREFS': {
        const host = extractHost(msg.host || msg.hostname || msg.url || sender?.tab?.url || '');
        const excluded = isHostExcluded(host);
        const position = (host && settingsCache.overlayPositions && settingsCache.overlayPositions[host]) || null;
        return {
          ok: true,
          host,
          hostname: host,
          language: settingsCache.language || 'tr',
          showOverlay: settingsCache.showOverlay !== false,
          excluded,
          position
        };
      }

      case 'SIPHRA_SAVE_SITE_POSITION':
      case 'SIPHRA_SET_OVERLAY_POS': {
        const host = extractHost(msg.host || msg.hostname || msg.url || sender?.tab?.url || '');
        if (!host) return { ok: false, error: 'Alan adı bilgisi yok' };
        const nextPositions = { ...(settingsCache.overlayPositions || {}) };
        if (msg.position && typeof msg.position === 'object') {
          nextPositions[host] = msg.position;
        } else {
          delete nextPositions[host];
        }
        await saveSettings({ overlayPositions: nextPositions });
        return { ok: true, host, position: nextPositions[host] || null };
      }

      case 'SIPHRA_SET_SITE_EXCLUDED':
      case 'SIPHRA_SET_SITE_EXCLUDE': {
        const host = extractHost(msg.host || msg.hostname || msg.url || sender?.tab?.url || '');
        if (!host) return { ok: false, error: 'Alan adı bilgisi yok' };
        const excluded = Boolean(msg.excluded);
        const set = new Set((settingsCache.ignoredHosts || []).map((h) => String(h).toLowerCase()).filter(Boolean));
        if (excluded) {
          set.add(host);
        } else {
          set.delete(host);
        }
        const ignoredHosts = Array.from(set);
        await saveSettings({ ignoredHosts });
        broadcastPrefsToTabs({ host, excluded });
        return { ok: true, host, excluded, ignoredHosts };
      }

      case 'SIPHRA_PROBE':
      case 'SIPHRA_PROBE_MEDIA':
      case 'probe': {
        const targetUrl = msg.url || msg.pageUrl || sender?.tab?.url || '';
        const pageUrl = msg.pageUrl || sender?.tab?.url || targetUrl;
        if (!targetUrl) return { ok: false, error: 'URL bulunamadı' };

        const userInitiated = Boolean(msg.userInitiated);
        if (!userInitiated && isPrivateOrLocalHostUrl(targetUrl)) {
          return { ok: false, blocked: true, error: 'Özel ağ adresleri için otomatik analiz engellendi' };
        }

        const tab = sender?.tab || await getTabSafe(tabId);
        const cookieStoreId = await resolveTabCookieStoreId(tabId, tab, tab?.cookieStoreId || '');
        // Finding #35: Include tabId, frameId, and cookieStoreId in probe cache & dedup keys
        const cacheKey = `${tabId}|${frameId}|${cookieStoreId}|${normalizeUrl(targetUrl)}`;

        if (!msg.forceRefresh) {
          const cached = probeCache.get(cacheKey);
          if (cached && Date.now() - cached.ts < PROBE_CACHE_TTL_MS) {
            return cached.data;
          }
          if (inflightProbes.has(cacheKey)) {
            return await inflightProbes.get(cacheKey);
          }
        }
        const probePromise = (async () => {
          const headers = await buildRequestHeaders(
            targetUrl,
            pageUrl,
            tabId,
            msg.headers || {},
            tab,
            frameId,
            cookieStoreId
          );
          const res = await fetchBridge('/api/probe', 'POST', {
            url: targetUrl,
            pageUrl,
            tabId,
            frameId,
            cookieStoreId,
            referer: headers.referer,
            cookie: headers.cookie,
            userAgent: headers.userAgent,
            headers,
            autoProbe: !userInitiated,
            userInitiated,
            allowPrivateNetwork: userInitiated && isPrivateOrLocalHostUrl(targetUrl) ? true : undefined
          }, 15000);
          if (res && res.ok) {
            setBoundedMap(probeCache, cacheKey, { ts: Date.now(), data: res }, 50);
          }
          return res;
        })().finally(() => {
          inflightProbes.delete(cacheKey);
        });
        inflightProbes.set(cacheKey, probePromise);
        return await probePromise;
      }

      case 'SIPHRA_DOWNLOAD':
      case 'SIPHRA_START_MEDIA_DOWNLOAD':
      case 'download': {
        const item = msg.item || msg;
        const targetUrl = item.url || msg.url || msg.pageUrl || sender?.tab?.url || '';
        const pageUrl = item.pageUrl || msg.pageUrl || sender?.tab?.url || targetUrl;
        if (!targetUrl) return { ok: false, error: "İndirme URL'si boş" };

        const userInitiated = Boolean(msg.userInitiated ?? item.userInitiated ?? true);
        if (!userInitiated && isPrivateOrLocalHostUrl(targetUrl)) {
          return { ok: false, blocked: true, error: 'Özel ağ adresleri için kullanıcı onayı gereklidir' };
        }

        const tab = sender?.tab || await getTabSafe(tabId);
        const cookieStoreId = await resolveTabCookieStoreId(tabId, tab, tab?.cookieStoreId || '');
        const rawExplicit = {
          ...(msg.headers || {}),
          ...(item.headers || {})
        };
        const headers = await buildRequestHeaders(
          targetUrl,
          pageUrl,
          tabId,
          rawExplicit,
          tab,
          frameId,
          cookieStoreId
        );
        const payload = {
          url: targetUrl,
          pageUrl,
          filename: item.filename || msg.filename,
          title: item.title || msg.title || sender?.tab?.title,
          category: item.category || msg.category,
          connections: item.connections || msg.connections,
          quality: item.quality || msg.quality || item.formatId || msg.formatId,
          formatId: item.formatId || msg.formatId,
          capturedStreamUrl: item.capturedStreamUrl || msg.capturedStreamUrl || undefined,
          audioOnly: Boolean(item.audioOnly ?? msg.audioOnly ?? ((item.quality || msg.quality) === 'audio-mp3')),
          referer: headers.referer,
          cookie: headers.cookie,
          userAgent: headers.userAgent,
          origin: headers.origin,
          headers,
          source: msg.source || (sender?.tab ? 'extension-overlay' : 'extension-popup'),
          userInitiated,
          allowPrivateNetwork: userInitiated && isPrivateOrLocalHostUrl(targetUrl) ? true : undefined,
          autoStart: true
        };
        return await fetchBridge('/api/downloads', 'POST', payload, 10000);
      }

      case 'SIPHRA_GET_SNIFFED':
      case 'SIPHRA_GET_TAB_MEDIA':
      case 'getSniffed': {
        let activeTabId = tabId;
        let pageUrl = msg.pageUrl || sender?.tab?.url || '';
        if (activeTabId < 0 && api.tabs?.query) {
          const tabs = await callApi(api.tabs, 'query', { active: true, currentWindow: true });
          if (tabs && tabs[0]) {
            activeTabId = tabs[0].id;
            if (!pageUrl) pageUrl = tabs[0].url || '';
          }
        }
        const rawStreams = activeTabId >= 0 ? (tabStreams.get(activeTabId) || []) : [];
        const streams = rawStreams.map(sanitizeStreamForSession);
        // Non-blocking health/token check: return cached status in 0ms and refresh in background if stale
        const cacheFresh = Date.now() - healthCache.ts < HEALTH_CACHE_TTL_MS;
        if (!cacheFresh) {
          heartbeatAndVerifyToken({ force: false, allowPair: true, timeoutMs: 800 }).catch(() => {});
        }
        return {
          ok: true,
          online: cacheFresh ? healthCache.online : null,
          paired: Boolean(extensionTokenCache),
          language: settingsCache.language || 'tr',
          tabId: activeTabId,
          pageUrl,
          isYtdlpSite: isYtdlpHost(pageUrl),
          streams
        };
      }

      case 'SIPHRA_CLEAR_SNIFFED': {
        const targetTabId = typeof msg.tabId === 'number' ? msg.tabId : tabId;
        if (targetTabId >= 0) {
          tabStreams.delete(targetTabId);
          await persistSessionStreams();
          await updateBadge(targetTabId);
          fetchBridge(`/api/ext/sniffed?tabId=${encodeURIComponent(targetTabId)}`, 'DELETE', null, 1000).catch(() => {});
        }
        return { ok: true };
      }

      case 'SIPHRA_OPEN_APP': {
        const base = settingsCache.serverUrl || DEFAULT_SERVER_URL;
        const destUrl = msg.url || (msg.addUrl ? `${base}/?add=${encodeURIComponent(msg.addUrl)}` : base);
        const hasAdd = Boolean(msg.url || msg.addUrl);
        try {
          const tabs = await callApi(api.tabs, 'query', { url: base + '/*' });
          if (tabs && tabs[0]) {
            const updateProps = hasAdd ? { active: true, url: destUrl } : { active: true };
            await callApi(api.tabs, 'update', tabs[0].id, updateProps);
            if (typeof tabs[0].windowId === 'number' && api.windows?.update) {
              await callApi(api.windows, 'update', tabs[0].windowId, { focused: true });
            }
            return { ok: true };
          }
        } catch {}
        await callApi(api.tabs, 'create', { url: destUrl });
        return { ok: true };
      }

      case 'SIPHRA_SHIFT_STATE': {
        shiftBypassUntil = msg.pressed ? Date.now() + 2500 : 0;
        return { ok: true };
      }

      case 'SIPHRA_BYPASS_URL': {
        if (msg.url) bypassUrls.add(normalizeUrl(msg.url));
        return { ok: true };
      }

      default:
        return { ok: false, error: `Bilinmeyen mesaj tipi: ${String(type)}` };
    }
  }

  if (api.runtime?.onMessage) {
    api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      handleMessage(msg, sender)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'Beklenmeyen hata' }));
      return true;
    });
  }

  // Initialize
  ensureHeartbeatAlarm();
  hydrateSession().then(() => {
    const shouldCheckNow = !extensionTokenCache || (Date.now() - lastHeartbeatTs >= HEARTBEAT_MIN_GAP_MS);
    if (shouldCheckNow) {
      heartbeatAndVerifyToken({ force: false, allowPair: true, timeoutMs: 1500 }).catch(() => {});
    }
  }).catch(() => {});
  registerWebRequestListeners();
  if (globalThis.browser) {
    ensureContextMenus();
  }
})();
