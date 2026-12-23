'use strict';

const fs = require('fs');
const { isDiskFull, normalizeDiskError } = require('./categorizer');
const path = require('path');
const os = require('os');
const net = require('net');
const tls = require('tls');
const dns = require('dns');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const EventEmitter = require('events');
const { pipeline } = require('stream');
const { spawn, execFile, execFileSync } = require('child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const BIN_DIR = path.join(PROJECT_ROOT, 'bin');
const YT_DLP_FILENAME = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
const YT_DLP_ZIPAPP_FILENAME = 'yt-dlp';
const FFMPEG_FILENAME = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
const FFPROBE_FILENAME = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';

const YT_DLP_RELEASE_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
const YT_DLP_ZIPAPP_RELEASE_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';
const YT_DLP_SHA256SUMS_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS';
const YT_DLP_RELEASES_API_URL = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest';

const YT_DLP_NIGHTLY_URL = 'https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download/yt-dlp.exe';
const YT_DLP_ZIPAPP_NIGHTLY_URL = 'https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download/yt-dlp';
const YT_DLP_NIGHTLY_SHA256SUMS_URL = 'https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download/SHA2-256SUMS';
const YT_DLP_NIGHTLY_API_URL = 'https://api.github.com/repos/yt-dlp/yt-dlp-nightly-builds/releases/latest';

const FFMPEG_ESSENTIALS_ZIP_URL = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip';
const FFMPEG_ESSENTIALS_SHA256_URL = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip.sha256';
const FFMPEG_CODEX_API_URL = 'https://api.github.com/repos/GyanD/codexffmpeg/releases/latest';

const YT_DLP_ALLOWED_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com'
]);

const FFMPEG_ALLOWED_HOSTS = new Set([
  'www.gyan.dev',
  'gyan.dev',
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com'
]);

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MEDIA_SITE_HOSTS = [
  'youtube.com',
  'youtu.be',
  'youtube-nocookie.com',
  'twitch.tv',
  'kick.com',
  'tiktok.com',
  'instagram.com',
  'twitter.com',
  'x.com',
  'reddit.com',
  'v.redd.it',
  'vimeo.com',
  'dailymotion.com',
  'dai.ly',
  'facebook.com',
  'fb.watch',
  'soundcloud.com',
  'bilibili.com',
  'rumble.com',
  'odysee.com',
  'streamable.com',
  'loom.com',
  'vk.com',
  'ok.ru'
];

const DIRECT_FILE_EXTENSIONS = new Set([
  'mp4', 'mkv', 'webm', 'avi', 'mov', 'flv', 'wmv', 'm4v', 'mp3', 'm4a', 'flac', 'wav',
  'ogg', 'opus', 'aac', 'zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'dmg',
  'exe', 'msi', 'apk', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv',
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'svg'
]);

const COOKIE_TMP_PREFIX = 'siphra_cookies_';
const LEGACY_COOKIE_TMP_PREFIX = 'voltdm_cookies_';
const activeYtDlpProcesses = new Set();
const _activeMediaJobs = new Set();
const _ytInfoCache = new Map();
const _hlsProbeCache = new Map();
const _inflightProbes = new Map();
const YT_INFO_CACHE_TTL_MS = 3 * 60 * 1000;
const YT_INFO_CACHE_MAX = 100;
const HLS_PROBE_CACHE_MAX = 64;
let _bootstrapPromise = null;
let _ffmpegBootstrapPromise = null;
let _activeYtDlpUpdatePromise = null;
let _cachedVersions = {
  ytDlpPath: null,
  ytDlpCmd: null,
  ytDlpPrefixArgs: [],
  ytDlpMode: null,
  ytDlpVersion: null,
  ffmpegPath: null,
  ffmpegRunnable: false,
  ffprobePath: null
};

class TokenBucket {
  constructor(rateBps = 0) {
    this.rateBps = 0;
    this.capacity = 0;
    this.tokens = 0;
    this.lastRefill = Date.now();
    this.setRate(rateBps);
  }

  setRate(rateBps) {
    const cleanRate = Number(rateBps) || 0;
    this.rateBps = cleanRate > 0 ? cleanRate : 0;
    if (this.rateBps > 0) {
      this.capacity = Math.max(4 * 1024, Math.min(512 * 1024, Math.floor(this.rateBps * 0.2)));
      this.tokens = Math.min(this.tokens, this.capacity);
      this.lastRefill = Date.now();
    } else {
      this.capacity = 0;
      this.tokens = 0;
    }
  }

  getRate() {
    return this.rateBps;
  }

  _refill() {
    if (this.rateBps <= 0) return;
    const now = Date.now();
    const elapsedSec = Math.max(0, (now - this.lastRefill) / 1000);
    if (elapsedSec > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + elapsedSec * this.rateBps);
      this.lastRefill = now;
    }
  }

  async acquire(bytes, shouldAbort = null) {
    if (this.rateBps <= 0 || bytes <= 0) return;
    let remaining = bytes;
    while (remaining > 0) {
      if (typeof shouldAbort === 'function' && shouldAbort()) return;
      if (this.rateBps <= 0) return;

      this._refill();
      if (this.tokens >= 1) {
        const take = Math.min(remaining, Math.floor(this.tokens));
        this.tokens -= take;
        remaining -= take;
        if (remaining <= 0) break;
      }

      const needed = Math.min(remaining, Math.max(1024, Math.floor(this.rateBps * 0.04)));
      const deficit = Math.max(0, needed - this.tokens);
      const waitMs = Math.min(40, Math.max(5, Math.ceil((deficit / Math.max(1, this.rateBps)) * 1000)));
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}

let _globalMediaBucket = new TokenBucket(0);

class RollingSpeedMeter {
  constructor(windowMs = 1500) {
    this.windowMs = windowMs;
    this.samples = [];
    this.startedAt = 0;
  }

  record(bytes, now = Date.now()) {
    if (bytes <= 0) return;
    if (!this.startedAt) this.startedAt = now;
    const last = this.samples.at(-1);
    if (last && now >= last.t && now - last.t < 10) last.b += bytes;
    else this.samples.push({ t: now, b: bytes });
    if (this.samples.length > 256) this.samples.shift();
    this._prune(now);
  }

  _prune(now) {
    const cutoff = now - this.windowMs;
    while (this.samples.length > 0 && this.samples[0].t < cutoff) {
      this.samples.shift();
    }
  }

  getSpeedBps(now = Date.now()) {
    this._prune(now);
    if (this.samples.length === 0) return 0;
    let sum = 0;
    for (let i = 0; i < this.samples.length; i += 1) {
      sum += this.samples[i].b;
    }
    const oldest = this.samples[0].t;
    const spanMs = Math.max(100, now - Math.min(oldest, this.startedAt || oldest));
    return Math.round((sum * 1000) / Math.min(this.windowMs, spanMs));
  }

  reset() {
    this.samples = [];
    this.startedAt = 0;
  }
}

function setGlobalSpeedLimit(bps) {
  const num = Number(bps);
  const clean = Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
  _globalMediaBucket.setRate(clean);
  return _globalMediaBucket.getRate();
}

function getGlobalSpeedLimit() {
  return _globalMediaBucket.getRate();
}

function formatYtDlpLimitRate(bps) {
  const num = Number(bps);
  if (!Number.isFinite(num) || num <= 0) return null;
  const clean = Math.floor(num);
  if (clean <= 0) return null;
  if (clean % (1024 * 1024) === 0) return `${clean / (1024 * 1024)}M`;
  if (clean % 1024 === 0) return `${clean / 1024}K`;
  return String(clean);
}

function buildYtDlpRateLimitArgs(bps) {
  const formatted = formatYtDlpLimitRate(bps);
  return formatted ? ['--limit-rate', formatted] : [];
}

function setGlobalBucket(bucket) {
  if (bucket && typeof bucket.acquire === 'function' && typeof bucket.getRate === 'function') {
    _globalMediaBucket = bucket;
  }
}

function ensureYtDlpTempDir() {
  const candidates = [
    path.join(BIN_DIR, '..', 'data', 'pyi-tmp'),
    path.join(os.tmpdir(), 'siphra-pyi'),
    os.tmpdir()
  ];
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      return dir;
    } catch {}
  }
  return os.tmpdir();
}

function ytDlpSpawnEnv(extra = null) {
  const clean = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || v === null) continue;
    const upper = k.toUpperCase();
    if (upper === 'TEMP' || upper === 'TMP' || upper === 'TMPDIR') continue;
    if (upper === 'NO_PROXY' && extra && Object.prototype.hasOwnProperty.call(extra, 'NO_PROXY') && extra.NO_PROXY === '') continue;
    if (extra && Object.keys(extra).some((ek) => ek.toUpperCase() === upper)) continue;
    clean[k] = v;
  }
  const tmpDir = ensureYtDlpTempDir();
  clean.TEMP = tmpDir;
  clean.TMP = tmpDir;
  clean.PYTHONIOENCODING = 'utf-8';
  clean.PYTHONUTF8 = '1';
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v === undefined || v === null) continue;
      if (k.toUpperCase() === 'NO_PROXY' && v === '') continue;
      clean[k] = v;
    }
  }
  return clean;
}

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function cleanupStaleTempCookieFiles() {
  let removed = 0;
  try {
    const tmpDir = os.tmpdir();
    const entries = fs.readdirSync(tmpDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const name = entry.name;
      if ((!name.startsWith(COOKIE_TMP_PREFIX) && !name.startsWith(LEGACY_COOKIE_TMP_PREFIX)) || !name.endsWith('.txt')) continue;
      const pidMatch = name.match(/^(?:siphra|voltdm)_cookies_(\d+)_[a-f0-9]+\.txt$/i);
      if (pidMatch) {
        const ownerPid = parseInt(pidMatch[1], 10);
        if (ownerPid !== process.pid && isPidAlive(ownerPid)) {
          continue;
        }
      }
      try {
        fs.unlinkSync(path.join(tmpDir, name));
        removed += 1;
      } catch {}
    }
  } catch {}
  return removed;
}

cleanupStaleTempCookieFiles();

function buildHeadersDigest(headers = {}) {
  const sigObj = {
    cookie: headers.Cookie || '',
    authorization: headers.Authorization || '',
    proxyAuthorization: headers['Proxy-Authorization'] || '',
    origin: headers.Origin || '',
    referer: headers.Referer || '',
    userAgent: headers['User-Agent'] || ''
  };
  const hasAny = Object.values(sigObj).some(Boolean);
  if (!hasAny) return 'anon';
  return crypto.createHash('sha256').update(JSON.stringify(sigObj)).digest('hex').slice(0, 16);
}

function buildCookiesDigest(cookiesArr = []) {
  if (!Array.isArray(cookiesArr) || cookiesArr.length === 0) return '0';
  const normalized = cookiesArr
    .map((c) => `${c?.domain || ''}|${c?.path || ''}|${c?.name || ''}=${c?.value || ''}`)
    .sort()
    .join(';');
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

function buildInfoCacheKey(rawUrl, cookiesCount = 0, proxyUrl = '', options = {}) {
  let canonical = String(rawUrl || '').trim();
  try {
    const u = new URL(canonical);
    if (/(?:youtube\.com|youtu\.be)$/i.test(u.hostname.replace(/^www\./, ''))) {
      const vid = u.searchParams.get('v') || (u.hostname.includes('youtu.be') ? u.pathname.slice(1) : '');
      if (vid) canonical = `yt:${vid}`;
    }
  } catch {}
  const proxyTag = proxyUrl ? crypto.createHash('sha256').update(String(proxyUrl)).digest('hex').slice(0, 8) : 'direct';
  const hdrTag = buildHeadersDigest(options.headers || {});
  const cookieTag = options.cookiesDigest || (cookiesCount > 0 ? `c${cookiesCount}` : '0');
  const privTag = options.allowPrivate ? 'priv1' : 'priv0';
  return `${canonical}::c${cookieTag}::p${proxyTag}::h${hdrTag}::${privTag}`;
}

function getCachedYtInfo(rawUrl, cookiesCount = 0, proxyUrl = '', options = {}) {
  const key = buildInfoCacheKey(rawUrl, cookiesCount, proxyUrl, options);
  let entry = _ytInfoCache.get(key);
  let hitKey = key;
  // Fallback lookup for unauthenticated probes (e.g. UI probed without User-Agent/Referer, then download clicked)
  if (!entry && cookiesCount === 0) {
    const hdrs = options.headers || {};
    const hasAuth = Boolean(hdrs.Cookie || hdrs.Authorization || hdrs['Proxy-Authorization']);
    if (!hasAuth) {
      const anonKey = buildInfoCacheKey(rawUrl, 0, proxyUrl, {
        headers: {},
        cookiesDigest: '0',
        allowPrivate: options.allowPrivate
      });
      entry = _ytInfoCache.get(anonKey);
      hitKey = anonKey;
      if (!entry && options.allowPrivate) {
        // Also reuse safe public-network probe cache for an admin download of the same public URL
        const publicAnonKey = buildInfoCacheKey(rawUrl, 0, proxyUrl, {
          headers: {},
          cookiesDigest: '0',
          allowPrivate: false
        });
        entry = _ytInfoCache.get(publicAnonKey);
        hitKey = publicAnonKey;
      }
    }
  }
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > YT_INFO_CACHE_TTL_MS) {
    _ytInfoCache.delete(hitKey);
    return null;
  }
  // True LRU: refresh recency on cache hit
  _ytInfoCache.delete(hitKey);
  _ytInfoCache.set(hitKey, entry);
  return entry.info;
}

function setCachedYtInfo(rawUrl, cookiesCount, info, proxyUrl = '', options = {}) {
  if (!info || typeof info !== 'object') return;
  const key = buildInfoCacheKey(rawUrl, cookiesCount, proxyUrl, options);
  if (_ytInfoCache.has(key)) {
    _ytInfoCache.delete(key);
  } else if (_ytInfoCache.size >= YT_INFO_CACHE_MAX) {
    const oldestKey = _ytInfoCache.keys().next().value;
    if (oldestKey) _ytInfoCache.delete(oldestKey);
  }
  _ytInfoCache.set(key, { info, cachedAt: Date.now() });
  // Also populate normalized unauthenticated key when no sensitive headers/cookies were used
  const hdrs = options.headers || {};
  if (cookiesCount === 0 && !hdrs.Cookie && !hdrs.Authorization && !hdrs['Proxy-Authorization']) {
    const anonKey = buildInfoCacheKey(rawUrl, 0, proxyUrl, {
      headers: {},
      cookiesDigest: '0',
      allowPrivate: options.allowPrivate
    });
    if (anonKey !== key) {
      if (_ytInfoCache.has(anonKey)) {
        _ytInfoCache.delete(anonKey);
      } else if (_ytInfoCache.size >= YT_INFO_CACHE_MAX) {
        const oldestKey = _ytInfoCache.keys().next().value;
        if (oldestKey) _ytInfoCache.delete(oldestKey);
      }
      _ytInfoCache.set(anonKey, { info, cachedAt: Date.now() });
    }
  }
}

function getCachedHlsProbe(rawUrl, cookiesCount = 0, proxyUrl = '', options = {}) {
  const key = buildInfoCacheKey(rawUrl, cookiesCount, proxyUrl, options);
  const entry = _hlsProbeCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > YT_INFO_CACHE_TTL_MS) {
    _hlsProbeCache.delete(key);
    return null;
  }
  _hlsProbeCache.delete(key);
  _hlsProbeCache.set(key, entry);
  return entry.result;
}

function setCachedHlsProbe(rawUrl, cookiesCount, result, proxyUrl = '', options = {}) {
  if (!result || typeof result !== 'object') return;
  const key = buildInfoCacheKey(rawUrl, cookiesCount, proxyUrl, options);
  if (_hlsProbeCache.has(key)) {
    _hlsProbeCache.delete(key);
  } else if (_hlsProbeCache.size >= HLS_PROBE_CACHE_MAX) {
    const oldestKey = _hlsProbeCache.keys().next().value;
    if (oldestKey) _hlsProbeCache.delete(oldestKey);
  }
  _hlsProbeCache.set(key, { result, cachedAt: Date.now() });
}

function unlinkFileWithRetry(filePath, attempt = 0) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (err) {
    if (attempt < 4 && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES')) {
      setTimeout(() => unlinkFileWithRetry(filePath, attempt + 1), 150 * (attempt + 1)).unref();
    }
  }
}

// ---------------------------------------------------------------------------
// Helpers: Origin Scoping, SSRF Protection, Paths, Headers & Filenames
// ---------------------------------------------------------------------------

const SENSITIVE_HEADER_NAMES = new Set(['cookie', 'authorization', 'proxy-authorization']);

function getNormalizedOrigin(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const u = new URL(rawUrl);
    const proto = u.protocol.toLowerCase();
    if (proto !== 'http:' && proto !== 'https:') return null;
    const host = u.hostname.toLowerCase();
    if (!host) return null;
    const port = u.port || (proto === 'https:' ? '443' : '80');
    return `${proto}//${host}:${port}`;
  } catch {
    return null;
  }
}

function stripSensitiveHeaders(headers = {}) {
  const out = {};
  if (!headers || typeof headers !== 'object') return out;
  for (const [k, v] of Object.entries(headers)) {
    if (SENSITIVE_HEADER_NAMES.has(k.toLowerCase())) continue;
    out[k] = v;
  }
  return out;
}

function scopeHeadersForOrigin(headers = {}, initialOrigin = null, targetUrl = '') {
  if (!headers || typeof headers !== 'object') return {};
  if (!initialOrigin) return stripSensitiveHeaders(headers);
  const targetOrigin = getNormalizedOrigin(targetUrl);
  if (!targetOrigin || targetOrigin !== initialOrigin) {
    return stripSensitiveHeaders(headers);
  }
  return { ...headers };
}

function parseIpv4Bytes(ip) {
  if (typeof ip !== 'string' || !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) return null;
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts;
}

function isPrivateIpv4Bytes(bytes) {
  if (!bytes || bytes.length !== 4) return true;
  const [a, b, c] = bytes;
  // Documentation and benchmarking networks are not public destinations.
  if (a === 192 && b === 0 && c === 2) return true;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a >= 224) return true; // Multicast & reserved/broadcast
  return false;
}

function parseIpv6Bytes(ip) {
  if (typeof ip !== 'string') return null;
  let clean = ip.trim().replace(/^\[|\]$/g, '');
  const zoneIdx = clean.indexOf('%');
  if (zoneIdx !== -1) clean = clean.slice(0, zoneIdx);
  if (!clean.includes(':')) return null;

  const halves = clean.split('::');
  if (halves.length > 2) return null;

  const expandPart = (partStr) => {
    if (!partStr) return [];
    const tokens = partStr.split(':');
    const groups = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (!tok) return null;
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4Bytes(tok);
        if (!v4) return null;
        groups.push(((v4[0] << 8) | v4[1]) & 0xffff);
        groups.push(((v4[2] << 8) | v4[3]) & 0xffff);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) return null;
        groups.push(parseInt(tok, 16));
      }
    }
    return groups;
  };

  const left = expandPart(halves[0]);
  if (!left) return null;
  let full;
  if (halves.length === 1) {
    if (left.length !== 8) return null;
    full = left;
  } else {
    const right = expandPart(halves[1]);
    if (!right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    full = [...left, ...new Array(missing).fill(0), ...right];
  }

  const buf = Buffer.alloc(16);
  for (let i = 0; i < 8; i += 1) {
    buf.writeUInt16BE(full[i], i * 2);
  }
  return buf;
}

function isPrivateOrReservedIp(ip) {
  if (!ip || typeof ip !== 'string') return true;
  const clean = ip.trim().replace(/^\[|\]$/g, '').split('%')[0];
  const v4 = parseIpv4Bytes(clean);
  if (v4) return isPrivateIpv4Bytes(v4);

  const v6 = parseIpv6Bytes(clean);
  if (!v6) return true;
  if (v6[0] === 0x20 && v6[1] === 1 && v6[2] === 0x0d && v6[3] === 0xb8) return true;

  // Unspecified :: or loopback ::1
  let zeroPrefix = true;
  for (let i = 0; i < 15; i += 1) {
    if (v6[i] !== 0) {
      zeroPrefix = false;
      break;
    }
  }
  if (zeroPrefix && (v6[15] === 0 || v6[15] === 1)) return true;

  // IPv4-mapped ::ffff:a.b.c.d
  let mappedPrefix = true;
  for (let i = 0; i < 10; i += 1) {
    if (v6[i] !== 0) {
      mappedPrefix = false;
      break;
    }
  }
  if (mappedPrefix && v6[10] === 0xff && v6[11] === 0xff) {
    return isPrivateIpv4Bytes([v6[12], v6[13], v6[14], v6[15]]);
  }

  // IPv4-compatible ::a.b.c.d
  let compatPrefix = true;
  for (let i = 0; i < 12; i += 1) {
    if (v6[i] !== 0) {
      compatPrefix = false;
      break;
    }
  }
  if (compatPrefix) {
    return isPrivateIpv4Bytes([v6[12], v6[13], v6[14], v6[15]]);
  }

  // fc00::/7 (Unique Local Addresses)
  if ((v6[0] & 0xfe) === 0xfc) return true;
  // fe80::/10 (Link-Local)
  if (v6[0] === 0xfe && (v6[1] & 0xc0) === 0x80) return true;
  // fec0::/10 (Deprecated Site-Local)
  if (v6[0] === 0xfe && (v6[1] & 0xc0) === 0xc0) return true;
  // ff00::/8 (Multicast)
  if (v6[0] === 0xff) return true;

  return false;
}

function isPrivateHostnameLabel(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!h) return true;
  return (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.home.arpa')
  );
}

function makeSsrfError(message) {
  const err = new Error(message);
  err.code = 'ERR_SSRF_BLOCKED';
  err.statusCode = 403;
  err.isSsrfBlocked = true;
  return err;
}

function shouldAllowPrivateNetwork(options = {}) {
  if (options.isAutoProbe === true || options.autoProbe === true) return false;
  return options.allowPrivateNetwork === true;
}

async function assertPublicHttpTarget(rawUrl, options = {}) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Geçersiz URL: ${rawUrl}`);
  }
  const proto = parsed.protocol.toLowerCase();
  if (proto !== 'http:' && proto !== 'https:') {
    throw makeSsrfError(`Desteklenmeyen URL protokolü engellendi: ${proto}`);
  }
  if (shouldAllowPrivateNetwork(options)) {
    return { parsed, allowPrivate: true };
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (isPrivateHostnameLabel(host)) {
    throw makeSsrfError(`Özel ağ/yerel alan adı hedefi engellendi: ${host}`);
  }
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw makeSsrfError(`Özel ağ/loopback/link-local IP hedefi engellendi: ${host}`);
    }
    return { parsed, allowPrivate: false, addresses: [{ address: host, family: net.isIP(host) }] };
  }

  const lookupFn = options.dnsLookup || dns.promises.lookup;
  let validatedAddresses = null;
  try {
    const resolved = await lookupFn(host, { all: true });
    const list = Array.isArray(resolved) ? resolved : (resolved ? [resolved] : []);
    const normalizedAddrs = [];
    for (const entry of list) {
      const addr = typeof entry === 'string' ? entry : entry?.address;
      if (addr && isPrivateOrReservedIp(addr)) {
        throw makeSsrfError(`DNS çözümlemesi özel ağ/yerel IP döndürdü (${host} -> ${addr}); erişim engellendi.`);
      }
      if (addr) {
        normalizedAddrs.push({
          address: addr,
          family: (typeof entry === 'object' && entry?.family) || net.isIP(addr) || 4
        });
      }
    }
    if (normalizedAddrs.length > 0) {
      validatedAddresses = normalizedAddrs;
    }
  } catch (err) {
    if (err && err.isSsrfBlocked) throw err;
    if (options.requireResolvedIp) {
      throw makeSsrfError(`Proxy hedefi için DNS doğrulaması başarısız oldu (${host}): erişim engellendi.`);
    }
    // Allow connection phase (and its guarded socket lookup) to handle resolution errors or mocked transports
  }

  if (options.requireResolvedIp && (!validatedAddresses || validatedAddresses.length === 0)) {
    throw makeSsrfError(`Proxy hedefi için geçerli genel IP çözümlenemedi (${host}): erişim engellendi.`);
  }

  return { parsed, allowPrivate: false, addresses: validatedAddresses };
}

function createGuardedDnsLookup(options = {}) {
  if (shouldAllowPrivateNetwork(options)) return undefined;
  const baseLookup = options.dnsLookupCb || dns.lookup;
  return (hostname, lookupOpts, callback) => {
    let opts = lookupOpts;
    let cb = callback;
    if (typeof opts === 'function') {
      cb = opts;
      opts = {};
    }
    const cleanHost = String(hostname || '').replace(/^\[|\]$/g, '');
    if (isPrivateHostnameLabel(cleanHost)) {
      return cb(makeSsrfError(`Özel ağ/yerel alan adı hedefi engellendi: ${cleanHost}`));
    }
    if (net.isIP(cleanHost)) {
      if (isPrivateOrReservedIp(cleanHost)) {
        return cb(makeSsrfError(`Özel ağ/loopback/link-local IP hedefi engellendi: ${cleanHost}`));
      }
      const fam = net.isIP(cleanHost);
      if (opts && opts.all) {
        return cb(null, [{ address: cleanHost, family: fam }]);
      }
      return cb(null, cleanHost, fam);
    }
    baseLookup(hostname, opts, (err, address, family) => {
      if (err) return cb(err);
      if (Array.isArray(address)) {
        for (const item of address) {
          if (item?.address && isPrivateOrReservedIp(item.address)) {
            return cb(makeSsrfError(`DNS çözümlemesi özel ağ IP döndürdü (${hostname} -> ${item.address})`));
          }
        }
        return cb(null, address);
      }
      if (address && isPrivateOrReservedIp(address)) {
        return cb(makeSsrfError(`DNS çözümlemesi özel ağ IP döndürdü (${hostname} -> ${address})`));
      }
      return cb(null, address, family);
    });
  };
}

function ensureDirSync(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function getDownloadsRoot() {
  return path.join(os.homedir(), 'Downloads');
}

function sanitizeFilename(rawName, maxLength = 180) {
  let name = String(rawName || 'video')
    .replace(/[<>:"/\\|?*\x00-\x1F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  name = name.replace(/[. ]+$/, '');
  if (!name) name = 'video';
  if (name.length > maxLength) {
    name = name.slice(0, maxLength).trim().replace(/[. ]+$/, '');
  }
  return name || 'video';
}

function resolveUniqueFilePath(dirPath, baseName, ext) {
  ensureDirSync(dirPath);
  const cleanExt = ext.startsWith('.') ? ext : `.${ext}`;
  const cleanBase = sanitizeFilename(baseName);
  let candidate = path.join(dirPath, `${cleanBase}${cleanExt}`);
  let idx = 1;
  while (fs.existsSync(candidate) || fs.existsSync(`${candidate}.voltdm.part`)) {
    candidate = path.join(dirPath, `${cleanBase} (${idx})${cleanExt}`);
    idx += 1;
  }
  return candidate;
}

function assertSafeHeaderValue(name, val) {
  if (Array.isArray(val) || (val !== null && typeof val === 'object')) {
    throw new Error(`Geçersiz ${name} başlık biçimi (dize olmalıdır)`);
  }
  const str = String(val);
  if (/[\r\n\0]/.test(str)) {
    throw new Error(`Geçersiz ${name} başlığı: satır sonu veya kontrol karakteri içeriyor`);
  }
  return str;
}

function normalizeHeaders(input = {}) {
  const src = input && typeof input === 'object' ? (input.headers || input) : {};
  const out = {};
  const referer = src.referer ?? src.Referer;
  const cookie = src.cookie ?? src.Cookie;
  const userAgent = src.userAgent ?? src['user-agent'] ?? src['User-Agent'];
  const origin = src.origin ?? src.Origin;
  const authorization = src.authorization ?? src.Authorization;
  const proxyAuth = src['proxy-authorization'] ?? src['Proxy-Authorization'];

  if (referer !== undefined && referer !== null && referer !== '') out.Referer = assertSafeHeaderValue('Referer', referer);
  if (cookie !== undefined && cookie !== null && cookie !== '') out.Cookie = assertSafeHeaderValue('Cookie', cookie);
  if (userAgent !== undefined && userAgent !== null && userAgent !== '') out['User-Agent'] = assertSafeHeaderValue('User-Agent', userAgent);
  if (origin !== undefined && origin !== null && origin !== '') out.Origin = assertSafeHeaderValue('Origin', origin);
  if (authorization !== undefined && authorization !== null && authorization !== '') out.Authorization = assertSafeHeaderValue('Authorization', authorization);
  if (proxyAuth !== undefined && proxyAuth !== null && proxyAuth !== '') out['Proxy-Authorization'] = assertSafeHeaderValue('Proxy-Authorization', proxyAuth);

  return out;
}

function extractCookiesArray(input = {}) {
  if (input && Array.isArray(input.cookies)) return input.cookies;
  if (input && input.headers && Array.isArray(input.headers.cookies)) return input.headers.cookies;
  return null;
}

function isMediaSiteOrStream(rawUrl, contentType = '') {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const ct = String(contentType || '').toLowerCase();
  if (
    ct.includes('application/vnd.apple.mpegurl') ||
    ct.includes('application/x-mpegurl') ||
    ct.includes('audio/mpegurl') ||
    ct.includes('application/dash+xml')
  ) {
    return true;
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  const pathname = parsed.pathname.toLowerCase();
  if (pathname.endsWith('.m3u8') || pathname.endsWith('.mpd') || /\/hls\//i.test(pathname)) {
    return true;
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const matchesMediaHost = MEDIA_SITE_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
  if (matchesMediaHost) {
    // Allow direct static download files on CDN subdomains unless it's a media watch/stream page
    const extMatch = pathname.match(/\.([a-z0-9]{2,5})$/);
    if (extMatch && DIRECT_FILE_EXTENSIONS.has(extMatch[1]) && host !== 'v.redd.it') {
      // Wait: some YouTube/TikTok/X URLs never end in .mp4; if a CDN explicitly ends in .mp4/.zip, let httpDownloader take it unless it's v.redd.it
      return false;
    }
    return true;
  }

  return false;
}

function isKnownMediaHost(rawUrl) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    return MEDIA_SITE_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

/**
 * Shared persistent keep-alive HTTP/HTTPS agents for direct media downloads & HLS workers.
 * Uses LIFO socket reuse + SSL_OP_NO_TICKET hardening against Windows OpenSSL TLS 1.3 EPROTO issues.
 */
const SHARED_MEDIA_HTTP_AGENT = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 64,
  maxFreeSockets: 16,
  scheduling: 'lifo',
  timeout: 30000
});

const SHARED_MEDIA_HTTPS_AGENT = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 64,
  maxFreeSockets: 16,
  scheduling: 'lifo',
  timeout: 30000,
  maxCachedSessions: 0,
  secureOptions: crypto.constants.SSL_OP_NO_TICKET
});

const SHARED_MEDIA_HTTPS_TLS12_AGENT = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 64,
  maxFreeSockets: 16,
  scheduling: 'lifo',
  timeout: 30000,
  maxCachedSessions: 0,
  secureOptions: crypto.constants.SSL_OP_NO_TICKET,
  minVersion: 'TLSv1.2',
  maxVersion: 'TLSv1.2'
});

// Isolated public-only keep-alive pools (SSRF-guarded lookup) so private sockets can never be reused by guarded requests
const GUARDED_MEDIA_PUBLIC_LOOKUP = createGuardedDnsLookup({ allowPrivateNetwork: false });

const SHARED_PUBLIC_MEDIA_HTTP_AGENT = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 64,
  maxFreeSockets: 16,
  scheduling: 'lifo',
  timeout: 30000,
  lookup: GUARDED_MEDIA_PUBLIC_LOOKUP
});

const SHARED_PUBLIC_MEDIA_HTTPS_AGENT = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 64,
  maxFreeSockets: 16,
  scheduling: 'lifo',
  timeout: 30000,
  maxCachedSessions: 0,
  secureOptions: crypto.constants.SSL_OP_NO_TICKET,
  lookup: GUARDED_MEDIA_PUBLIC_LOOKUP
});

const SHARED_PUBLIC_MEDIA_HTTPS_TLS12_AGENT = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 64,
  maxFreeSockets: 16,
  scheduling: 'lifo',
  timeout: 30000,
  maxCachedSessions: 0,
  secureOptions: crypto.constants.SSL_OP_NO_TICKET,
  minVersion: 'TLSv1.2',
  maxVersion: 'TLSv1.2',
  lookup: GUARDED_MEDIA_PUBLIC_LOOKUP
});

function createHardenedHttpsAgent(forceTls12 = false) {
  const opts = {
    keepAlive: true,
    keepAliveMsecs: 15000,
    maxSockets: 32,
    maxFreeSockets: 16,
    scheduling: 'lifo',
    timeout: 30000,
    maxCachedSessions: 0,
    secureOptions: crypto.constants.SSL_OP_NO_TICKET
  };
  if (forceTls12) {
    opts.minVersion = 'TLSv1.2';
    opts.maxVersion = 'TLSv1.2';
  }
  return new https.Agent(opts);
}

function isTlsHandshakeError(err) {
  const msg = `${err?.code || ''} ${err?.message || ''}`;
  return /EPROTO|INVALID_SESSION_ID|invalid session id|SSL|TLS|ERR_SSL|ECONNRESET|socket hang up/i.test(msg);
}

function resolveEffectiveProxyUrl(explicitProxyUrl) {
  if (explicitProxyUrl !== undefined) {
    return String(explicitProxyUrl || '').trim();
  }
  try {
    const settingsPath = path.join(PROJECT_ROOT, 'data', 'settings.json');
    if (fs.existsSync(settingsPath)) {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      if (parsed && typeof parsed.proxyUrl === 'string') {
        return parsed.proxyUrl.trim();
      }
    }
  } catch {}
  return '';
}

function makeProxyValidationError(message) {
  const err = new Error(message);
  err.code = 'ERR_INVALID_PROXY';
  err.statusCode = 400;
  err.isProxyError = true;
  return err;
}

function parseProxyUrl(rawProxyUrl) {
  if (rawProxyUrl === undefined || rawProxyUrl === null) return null;
  const trimmed = String(rawProxyUrl).trim();
  if (!trimmed) return null;
  const normalized = /^[a-z0-9+.-]+:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let u;
  try {
    u = new URL(normalized);
  } catch {
    throw makeProxyValidationError(`Geçersiz proxy URL: ${trimmed}`);
  }
  const proto = u.protocol.toLowerCase();
  const SUPPORTED = new Set(['http:', 'https:', 'socks4:', 'socks4a:', 'socks5:', 'socks5h:', 'socks:']);
  if (!SUPPORTED.has(proto)) {
    throw makeProxyValidationError(
      `Desteklenmeyen proxy protokolü (${proto}). Desteklenen şemalar: http, https, socks4, socks4a, socks5, socks5h.`
    );
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host) {
    throw makeProxyValidationError(`Geçersiz proxy sunucu adı: ${trimmed}`);
  }
  const isSocks4 = proto === 'socks4:' || proto === 'socks4a:';
  const isSocks5 = proto === 'socks5:' || proto === 'socks5h:' || proto === 'socks:';
  const isSocks = isSocks4 || isSocks5;
  const isHttpsProxy = proto === 'https:';
  const defaultPort = isSocks ? 1080 : (isHttpsProxy ? 443 : 8080);
  const port = u.port ? parseInt(u.port, 10) : defaultPort;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw makeProxyValidationError(`Geçersiz proxy portu: ${u.port}`);
  }
  const type = isSocks4 ? 'socks4' : (isSocks5 ? 'socks5' : (isHttpsProxy ? 'https' : 'http'));
  return {
    raw: normalized,
    protocol: proto,
    type,
    host,
    port,
    username: decodeURIComponent(u.username || ''),
    password: decodeURIComponent(u.password || ''),
    isSocks,
    isSocks4,
    isSocks5,
    remoteDns: proto === 'socks5h:' || proto === 'socks4a:',
    isHttpsProxy
  };
}

function parseProxyConfig(rawProxyUrl) {
  return parseProxyUrl(rawProxyUrl);
}

function openProxyTunnelSocket(proxyCfg, targetHost, targetPort, connectTimeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch {}
      reject(err);
    };
    const finishOk = (socket, leftover = null) => {
      if (settled) return;
      settled = true;
      socket.setTimeout(0);
      socket.removeAllListeners('error');
      socket.removeAllListeners('timeout');
      if (leftover && leftover.length > 0) {
        socket.unshift(leftover);
      }
      resolve(socket);
    };

    const sock = proxyCfg.isHttpsProxy
      ? tls.connect({
          host: proxyCfg.host,
          port: proxyCfg.port,
          servername: net.isIP(proxyCfg.host) ? undefined : proxyCfg.host,
          maxCachedSessions: 0,
          secureOptions: crypto.constants.SSL_OP_NO_TICKET
        })
      : net.connect({ host: proxyCfg.host, port: proxyCfg.port });

    sock.setTimeout(connectTimeoutMs);
    sock.on('timeout', () => finishErr(new Error(`Proxy bağlantı zaman aşımı (${proxyCfg.host}:${proxyCfg.port})`)));
    sock.on('error', (err) => finishErr(new Error(`Proxy bağlantı hatası (${proxyCfg.host}:${proxyCfg.port}): ${err.message}`)));

    const connectEvt = proxyCfg.isHttpsProxy ? 'secureConnect' : 'connect';
    sock.once(connectEvt, () => {
      if (proxyCfg.isSocks4) {
        const cleanTarget = String(targetHost || '').replace(/^\[|\]$/g, '');
        if (net.isIPv6(cleanTarget)) {
          return finishErr(new Error('SOCKS4 proxy IPv6 hedeflerini desteklemez; SOCKS5 kullanın.'));
        }
        const sendSocks4Request = (ipv4Bytes, domainSuffix = null) => {
          const userBuf = Buffer.from(proxyCfg.username || '', 'utf8');
          const portBuf = Buffer.alloc(2);
          portBuf.writeUInt16BE(targetPort, 0);
          const parts = [
            Buffer.from([0x04, 0x01]),
            portBuf,
            Buffer.from(ipv4Bytes),
            userBuf,
            Buffer.from([0x00])
          ];
          if (domainSuffix) {
            parts.push(Buffer.from(domainSuffix, 'utf8'), Buffer.from([0x00]));
          }
          let buf = Buffer.alloc(0);
          const onSocks4Data = (chunk) => {
            buf = Buffer.concat([buf, chunk]);
            if (buf.length < 8) return;
            sock.removeListener('data', onSocks4Data);
            const cd = buf[1];
            const leftover = buf.subarray(8);
            if (cd !== 0x5a) {
              return finishErr(new Error(`SOCKS4 CONNECT reddedildi (kod: 0x${cd.toString(16)})`));
            }
            finishOk(sock, leftover);
          };
          sock.on('data', onSocks4Data);
          sock.write(Buffer.concat(parts));
        };

        const v4 = parseIpv4Bytes(cleanTarget);
        if (v4) {
          sendSocks4Request(v4, null);
        } else if (proxyCfg.remoteDns) {
          sendSocks4Request([0x00, 0x00, 0x00, 0x01], cleanTarget);
        } else {
          dns.lookup(cleanTarget, { family: 4 }, (dnsErr, addr) => {
            if (settled) return;
            if (dnsErr || !addr) {
              return finishErr(new Error(`SOCKS4 hedef IPv4 çözümlenemedi (${cleanTarget}): ${dnsErr?.message || 'bilinmeyen hata'}`));
            }
            const resolvedV4 = parseIpv4Bytes(addr);
            if (!resolvedV4) {
              return finishErr(new Error(`SOCKS4 geçersiz IPv4 adresi: ${addr}`));
            }
            sendSocks4Request(resolvedV4, null);
          });
        }
        return;
      }

      if (proxyCfg.isSocks5) {
        const hasAuth = Boolean(proxyCfg.username || proxyCfg.password);
        const greeting = hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]);
        let stage = 'greeting';
        let buf = Buffer.alloc(0);

        const sendConnect = () => {
          const cleanTarget = String(targetHost || '').replace(/^\[|\]$/g, '');
          let atyp = 0x03;
          let addrPayload;
          const v4 = parseIpv4Bytes(cleanTarget);
          const v6 = v4 ? null : parseIpv6Bytes(cleanTarget);
          if (v4) {
            atyp = 0x01;
            addrPayload = Buffer.from(v4);
          } else if (v6) {
            atyp = 0x04;
            addrPayload = v6;
          } else {
            const hostBuf = Buffer.from(cleanTarget, 'utf8');
            if (hostBuf.length > 255) {
              return finishErr(new Error('SOCKS5 hedef alan adı çok uzun'));
            }
            atyp = 0x03;
            addrPayload = Buffer.concat([Buffer.from([hostBuf.length]), hostBuf]);
          }
          const portBuf = Buffer.alloc(2);
          portBuf.writeUInt16BE(targetPort, 0);
          stage = 'connect';
          sock.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, atyp]), addrPayload, portBuf]));
        };

        const onData = (chunk) => {
          buf = Buffer.concat([buf, chunk]);
          while (!settled) {
            if (stage === 'greeting') {
              if (buf.length < 2) return;
              const ver = buf[0];
              const method = buf[1];
              buf = buf.subarray(2);
              if (ver !== 0x05 || method === 0xff) {
                return finishErr(new Error('SOCKS5 kimlik doğrulama yöntemi reddedildi'));
              }
              if (method === 0x02) {
                const uBuf = Buffer.from(proxyCfg.username, 'utf8');
                const pBuf = Buffer.from(proxyCfg.password, 'utf8');
                const authPkt = Buffer.alloc(3 + uBuf.length + pBuf.length);
                authPkt[0] = 0x01;
                authPkt[1] = uBuf.length;
                uBuf.copy(authPkt, 2);
                authPkt[2 + uBuf.length] = pBuf.length;
                pBuf.copy(authPkt, 3 + uBuf.length);
                stage = 'auth';
                sock.write(authPkt);
                continue;
              }
              sendConnect();
              continue;
            }
            if (stage === 'auth') {
              if (buf.length < 2) return;
              const status = buf[1];
              buf = buf.subarray(2);
              if (status !== 0x00) {
                return finishErr(new Error('SOCKS5 kullanıcı adı/şifre doğrulaması başarısız'));
              }
              sendConnect();
              continue;
            }
            if (stage === 'connect') {
              if (buf.length < 4) return;
              if (buf[0] !== 0x05 || buf[1] !== 0x00) {
                return finishErr(new Error(`SOCKS5 CONNECT hatası (kod: ${buf[1]})`));
              }
              const atyp = buf[3];
              let headerLen = 0;
              if (atyp === 0x01) headerLen = 4 + 4 + 2;
              else if (atyp === 0x04) headerLen = 4 + 16 + 2;
              else if (atyp === 0x03) {
                if (buf.length < 5) return;
                headerLen = 4 + 1 + buf[4] + 2;
              } else {
                return finishErr(new Error(`Bilinmeyen SOCKS5 ATYP: ${atyp}`));
              }
              if (buf.length < headerLen) return;
              const leftover = buf.subarray(headerLen);
              sock.removeListener('data', onData);
              return finishOk(sock, leftover);
            }
          }
        };

        sock.on('data', onData);
        sock.write(greeting);
        return;
      }

      // HTTP / HTTPS CONNECT tunnel
      const cleanHost = String(targetHost || '').replace(/^\[|\]$/g, '');
      const authorityHost = cleanHost.includes(':') ? `[${cleanHost}]` : cleanHost;
      const headersLines = [
        `CONNECT ${authorityHost}:${targetPort} HTTP/1.1`,
        `Host: ${authorityHost}:${targetPort}`,
        'Proxy-Connection: Keep-Alive'
      ];
      if (proxyCfg.username || proxyCfg.password) {
        const token = Buffer.from(`${proxyCfg.username}:${proxyCfg.password}`).toString('base64');
        headersLines.push(`Proxy-Authorization: Basic ${token}`);
      }
      let buf = Buffer.alloc(0);
      const onHttpData = (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) {
          if (buf.length > 16384) finishErr(new Error('Proxy CONNECT yanıtı çok büyük'));
          return;
        }
        const headStr = buf.subarray(0, idx).toString('latin1');
        const leftover = buf.subarray(idx + 4);
        const firstLine = headStr.split('\r\n')[0] || '';
        const statusMatch = firstLine.match(/^HTTP\/\d\.\d\s+(\d{3})/i);
        const code = statusMatch ? parseInt(statusMatch[1], 10) : 0;
        sock.removeListener('data', onHttpData);
        if (code < 200 || code >= 300) {
          return finishErr(new Error(`Proxy CONNECT reddedildi (${firstLine || code})`));
        }
        finishOk(sock, leftover);
      };
      sock.on('data', onHttpData);
      sock.write(`${headersLines.join('\r\n')}\r\n\r\n`);
    });
  });
}

function createProxiedAgent(proxyCfg, targetParsed, forceTls12 = false, pinnedIp = null) {
  const isHttpsTarget = targetParsed.protocol === 'https:';
  const targetPort = parseInt(targetParsed.port, 10) || (isHttpsTarget ? 443 : 80);
  const AgentCtor = isHttpsTarget ? https.Agent : http.Agent;
  const agent = new AgentCtor({
    keepAlive: false,
    ...(isHttpsTarget ? { maxCachedSessions: 0, secureOptions: crypto.constants.SSL_OP_NO_TICKET } : {})
  });
  agent.createConnection = (opts, cb) => {
    const cleanTargetHost = targetParsed.hostname.replace(/^\[|\]$/g, '');
    const connectTarget = pinnedIp || cleanTargetHost;
    openProxyTunnelSocket(proxyCfg, connectTarget, targetPort, 6000)
      .then((tunnelSock) => {
        try { tunnelSock.setNoDelay(true); } catch {}
        if (!isHttpsTarget) {
          return cb(null, tunnelSock);
        }
        const tlsOpts = {
          socket: tunnelSock,
          servername: net.isIP(cleanTargetHost) ? undefined : cleanTargetHost,
          maxCachedSessions: 0,
          secureOptions: crypto.constants.SSL_OP_NO_TICKET
        };
        if (forceTls12) {
          tlsOpts.minVersion = 'TLSv1.2';
          tlsOpts.maxVersion = 'TLSv1.2';
        }
        const tlsSock = tls.connect(tlsOpts);
        cb(null, tlsSock);
      })
      .catch((err) => cb(err));
  };
  return agent;
}

function issueHttpRequest(parsed, rawUrl, baseReqOpts, proxyCfg, forceTls12, onResponse) {
  const isHttps = parsed.protocol === 'https:';
  let ephemeralAgent = null;
  let req;
  const pinnedIp = baseReqOpts._pinnedIp || null;

  if (proxyCfg && !isHttps && !proxyCfg.isSocks) {
    // Plain HTTP target via HTTP/HTTPS forward proxy: use transport matching proxy scheme
    const proxyHeaders = { ...baseReqOpts.headers, Host: parsed.host };
    if (proxyCfg.username || proxyCfg.password) {
      const token = Buffer.from(`${proxyCfg.username}:${proxyCfg.password}`).toString('base64');
      proxyHeaders['Proxy-Authorization'] = `Basic ${token}`;
    }
    const client = proxyCfg.isHttpsProxy ? https : http;
    let forwardPath = rawUrl;
    if (pinnedIp) {
      try {
        const pinnedUrl = new URL(rawUrl);
        pinnedUrl.hostname = pinnedIp.includes(':') ? `[${pinnedIp}]` : pinnedIp;
        forwardPath = pinnedUrl.toString();
      } catch {}
    }
    const reqOpts = {
      protocol: proxyCfg.isHttpsProxy ? 'https:' : 'http:',
      hostname: proxyCfg.host,
      port: proxyCfg.port,
      path: forwardPath,
      method: baseReqOpts.method || 'GET',
      timeout: baseReqOpts.timeout,
      headers: proxyHeaders
    };
    if (proxyCfg.isHttpsProxy) {
      ephemeralAgent = createHardenedHttpsAgent(forceTls12);
      reqOpts.agent = ephemeralAgent;
      if (!net.isIP(proxyCfg.host)) {
        reqOpts.servername = proxyCfg.host;
      }
    }
    req = client.request(reqOpts, onResponse);
  } else {
    const client = isHttps ? https : http;
    const reqOpts = { ...baseReqOpts };
    const usePublicPool = Boolean(reqOpts._publicOnly || reqOpts.lookup);
    delete reqOpts._pinnedIp;
    delete reqOpts._publicOnly;
    if (proxyCfg) {
      ephemeralAgent = createProxiedAgent(proxyCfg, parsed, forceTls12, pinnedIp);
      reqOpts.agent = ephemeralAgent;
      delete reqOpts.family;
      delete reqOpts.lookup;
    } else if (!reqOpts.agent) {
      if (isHttps) {
        reqOpts.agent = usePublicPool
          ? (forceTls12 ? SHARED_PUBLIC_MEDIA_HTTPS_TLS12_AGENT : SHARED_PUBLIC_MEDIA_HTTPS_AGENT)
          : (forceTls12 ? SHARED_MEDIA_HTTPS_TLS12_AGENT : SHARED_MEDIA_HTTPS_AGENT);
      } else {
        reqOpts.agent = usePublicPool ? SHARED_PUBLIC_MEDIA_HTTP_AGENT : SHARED_MEDIA_HTTP_AGENT;
      }
    }
    req = client.request(parsed, reqOpts, onResponse);
  }

  try { req.setNoDelay(true); } catch {}
  req.on('socket', (sock) => {
    try { if (typeof sock.setNoDelay === 'function') sock.setNoDelay(true); } catch {}
  });

  if (ephemeralAgent) {
    const destroyAgent = () => {
      try { ephemeralAgent.destroy(); } catch {}
    };
    req.once('close', destroyAgent);
  }
  return req;
}

function formatDeadEdgeDiagnostic(err, triedHosts = [], proxyUrl = '') {
  const rawMsg = String(err?.message || err || 'Bilinmeyen ağ hatası');
  const uniqueHosts = [...new Set((triedHosts || []).filter(Boolean))];
  const hasGoogleEdge = uniqueHosts.some((h) => /googlevideo\.com$/i.test(h));
  const looksLikeDeadEdge = isTlsHandshakeError(err) || /Timeout connecting|timed out|Giving up after/i.test(rawMsg);
  if (hasGoogleEdge && looksLikeDeadEdge) {
    const hostsLabel = uniqueHosts.slice(0, 3).join(', ');
    if (proxyUrl) {
      return new Error(`Proxy üzerinden CDN düğümüne (${hostsLabel}) bağlanılamadı: ${rawMsg}`);
    }
    return new Error(
      `İSS CDN düğümü (${hostsLabel}) TLS/bağlantı hatası nedeniyle yanıt vermiyor (${rawMsg}). Ayarlardan bir HTTP/SOCKS5 Proxy tanımlayıp tekrar deneyebilirsiniz.`
    );
  }
  return err instanceof Error ? err : new Error(rawMsg);
}

// ---------------------------------------------------------------------------
// Precision Video Clipper & SponsorBlock Helpers
// ---------------------------------------------------------------------------

function parseTimecodeToSeconds(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  const str = String(val).trim();
  if (!str) return null;
  if (/^\d+(?:\.\d+)?$/.test(str)) {
    const num = parseFloat(str);
    return Number.isFinite(num) && num >= 0 ? num : null;
  }
  const parts = str.split(':').map((p) => p.trim());
  if (parts.length < 2 || parts.length > 3) return null;
  if (parts.some((p) => !/^\d+(?:\.\d+)?$/.test(p))) return null;
  let total = 0;
  for (const p of parts) {
    total = total * 60 + parseFloat(p);
  }
  return Number.isFinite(total) && total >= 0 ? total : null;
}

function formatTimecodeTag(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}h${pad(m)}m${pad(r)}s` : `${pad(m)}m${pad(r)}s`;
}

function formatYtDlpSectionTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = (s % 60).toFixed(2).replace(/\.00$/, '');
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${Number(r) < 10 ? '0' : ''}${r}`;
}

function extractYouTubeVideoId(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtu.be') {
      return u.pathname.split('/').filter(Boolean)[0] || null;
    }
    if (host.endsWith('youtube.com') || host.endsWith('youtube-nocookie.com')) {
      if (u.searchParams.get('v')) return u.searchParams.get('v');
      const m = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{6,})/);
      if (m) return m[1];
    }
  } catch {}
  return null;
}

async function fetchSponsorBlockSegmentsDetailed(videoId, proxyUrl = '', timeoutMs = 800, options = {}) {
  if (!videoId) {
    return { status: 'not_found', statusCode: 404, segments: [], error: null };
  }
  const cats = encodeURIComponent(JSON.stringify(['sponsor', 'selfpromo']));
  const apiUrl = `https://sponsor.ajay.app/api/skipSegments?videoID=${encodeURIComponent(videoId)}&categories=${cats}`;
  try {
    const res = await requestBuffer(apiUrl, {
      timeoutMs,
      proxyUrl,
      maxRedirects: 2,
      isAutoProbe: options.isAutoProbe,
      allowPrivateNetwork: options.allowPrivateNetwork
    });
    const arr = JSON.parse(res.buffer.toString('utf8'));
    if (!Array.isArray(arr)) {
      return { status: 'error', statusCode: res.statusCode || 200, segments: [], error: 'SponsorBlock geçersiz yanıt biçimi' };
    }
    const segments = arr
      .filter((item) => Array.isArray(item.segment) && item.segment.length >= 2)
      .map((item) => ({
        start: Number(item.segment[0]),
        end: Number(item.segment[1]),
        category: String(item.category || 'sponsor')
      }))
      .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
      .sort((a, b) => a.start - b.start);
    return { status: 'ok', statusCode: res.statusCode || 200, segments, error: null };
  } catch (err) {
    if (err && err.statusCode === 404) {
      return { status: 'not_found', statusCode: 404, segments: [], error: null };
    }
    return {
      status: 'error',
      statusCode: err?.statusCode || 0,
      segments: [],
      error: err?.message || String(err || 'SponsorBlock isteği başarısız')
    };
  }
}

async function fetchSponsorBlockSegments(videoId, proxyUrl = '', timeoutMs = 800, options = {}) {
  const detail = await fetchSponsorBlockSegmentsDetailed(videoId, proxyUrl, timeoutMs, options);
  if (detail.status === 'error') {
    if (options.throwOnError === false) return [];
    const err = new Error(detail.error || 'SponsorBlock sorgusu başarısız oldu');
    if (detail.statusCode) err.statusCode = detail.statusCode;
    throw err;
  }
  return detail.segments;
}

function computeKeepIntervals(totalDuration, clipStartSec, clipEndSec, sponsorSegments = []) {
  const start = clipStartSec !== null && clipStartSec >= 0 ? clipStartSec : 0;
  const hasDuration = typeof totalDuration === 'number' && Number.isFinite(totalDuration) && totalDuration > 0;
  const end = clipEndSec !== null && clipEndSec > start
    ? (hasDuration ? Math.min(clipEndSec, totalDuration) : clipEndSec)
    : (hasDuration ? totalDuration : null);

  if (end !== null && end <= start) {
    return [];
  }

  if (!sponsorSegments || sponsorSegments.length === 0) {
    return [{ start, end }];
  }
  if (end === null) {
    throw new Error('SponsorBlock kesimi için toplam video süresi doğrulanamadı.');
  }

  // Merge overlapping sponsor intervals inside [start, end]
  const sorted = sponsorSegments
    .map((s) => ({ start: Math.max(start, s.start), end: Math.min(end, s.end) }))
    .filter((s) => s.end - s.start >= 0.3)
    .sort((a, b) => a.start - b.start);

  const merged = [];
  for (const seg of sorted) {
    if (merged.length === 0 || seg.start > merged[merged.length - 1].end) {
      merged.push({ ...seg });
    } else {
      merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, seg.end);
    }
  }

  const keeps = [];
  let cursor = start;
  for (const sp of merged) {
    if (sp.start - cursor >= 0.4) {
      keeps.push({ start: cursor, end: sp.start });
    }
    cursor = Math.max(cursor, sp.end);
  }
  if (end - cursor >= 0.4) {
    keeps.push({ start: cursor, end });
  }
  return keeps;
}

function isHlsUrl(rawUrl, contentType = '') {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('mpegurl')) return true;
  try {
    const parsed = new URL(rawUrl);
    return parsed.pathname.toLowerCase().endsWith('.m3u8') || /\.m3u8(\?|$|#)/i.test(rawUrl);
  } catch {
    return /\.m3u8(\?|$|#)/i.test(String(rawUrl || ''));
  }
}

function isDashUrl(rawUrl, contentType = '') {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('dash+xml')) return true;
  try {
    const parsed = new URL(rawUrl);
    return parsed.pathname.toLowerCase().endsWith('.mpd') || /\.mpd(\?|$|#)/i.test(rawUrl);
  } catch {
    return /\.mpd(\?|$|#)/i.test(String(rawUrl || ''));
  }
}

function requestBuffer(targetUrl, options = {}) {
  const {
    method = 'GET',
    body = null,
    headers = {},
    timeoutMs = 15000,
    maxRedirects = 10,
    signal = null,
    forceTls12 = false,
    proxyUrl = '',
    initialOrigin = null,
    isAutoProbe = false,
    allowPrivateNetwork = false,
    throttleFn = null,
    onChunk = null,
    dnsLookup = null,
    dnsLookupCb = null
  } = options;

  let proxyCfg = null;
  try {
    proxyCfg = parseProxyUrl(proxyUrl);
  } catch (proxyErr) {
    return Promise.reject(proxyErr);
  }

  const originAnchor = initialOrigin || getNormalizedOrigin(targetUrl);
  const ssrfOpts = { isAutoProbe, allowPrivateNetwork, dnsLookup, dnsLookupCb };

  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      return reject(new Error('Request aborted'));
    }

    let currentUrl = targetUrl;
    let currentMethod = method;
    let currentBody = body;
    let redirects = 0;
    let settled = false;
    let activeReq = null;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const succeed = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const doRequest = async () => {
      if (settled) return;
      if (signal && signal.aborted) {
        return fail(new Error('Request aborted'));
      }

      let ssrfCheck;
      try {
        ssrfCheck = await assertPublicHttpTarget(currentUrl, {
          ...ssrfOpts,
          requireResolvedIp: Boolean(proxyCfg && !shouldAllowPrivateNetwork(ssrfOpts))
        });
      } catch (ssrfErr) {
        return fail(ssrfErr);
      }
      if (settled) return;
      if (signal && signal.aborted) {
        return fail(new Error('Request aborted'));
      }

      let parsed;
      try {
        parsed = new URL(currentUrl);
      } catch (err) {
        return fail(err);
      }

      const isHttps = parsed.protocol === 'https:';
      const scopedCallerHeaders = scopeHeadersForOrigin(headers, originAnchor, currentUrl);
      const reqHeaders = {
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: '*/*',
        ...scopedCallerHeaders
      };

      const reqOpts = {
        method: currentMethod,
        headers: reqHeaders,
        timeout: timeoutMs,
        _publicOnly: !shouldAllowPrivateNetwork(ssrfOpts)
      };
      if (proxyCfg && !shouldAllowPrivateNetwork(ssrfOpts) && Array.isArray(ssrfCheck?.addresses) && ssrfCheck.addresses.length > 0) {
        reqOpts._pinnedIp = ssrfCheck.addresses[0].address;
      }
      const guardedLookup = createGuardedDnsLookup(ssrfOpts);
      if (guardedLookup && !proxyCfg) {
        reqOpts.lookup = guardedLookup;
      }

      const req = issueHttpRequest(
        parsed,
        currentUrl,
        reqOpts,
        proxyCfg,
        forceTls12,
        (res) => {
          const status = res.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
            res.resume();
            if (redirects >= maxRedirects) {
              return fail(new Error(`Too many redirects (${maxRedirects})`));
            }
            redirects += 1;
            if (status === 303 && currentMethod !== 'GET' && currentMethod !== 'HEAD') {
              currentMethod = 'GET';
              currentBody = null;
            }
            try {
              currentUrl = new URL(res.headers.location, currentUrl).toString();
            } catch (urlErr) {
              return fail(urlErr);
            }
            doRequest();
            return;
          }

          if (status < 200 || status >= 300) {
            res.resume();
            const httpErr = new Error(`HTTP ${status} while fetching ${currentUrl}`);
            httpErr.statusCode = status;
            return fail(httpErr);
          }

          const chunks = [];
          let throttleChain = Promise.resolve();
          res.on('data', (chunk) => {
            if (settled) return;
            chunks.push(chunk);
            if (typeof onChunk === 'function') {
              try { onChunk(chunk.length); } catch {}
            }
            if (typeof throttleFn === 'function') {
              res.pause();
              throttleChain = throttleChain.then(async () => {
                if (settled || (signal && signal.aborted)) return;
                await throttleFn(chunk.length, signal);
                if (!settled && !res.destroyed && !(signal && signal.aborted)) {
                  res.resume();
                }
              });
            }
          });
          res.on('end', () => {
            throttleChain.then(
              () => {
                if (signal && signal.aborted) {
                  return fail(new Error('Request aborted'));
                }
                succeed({
                  buffer: Buffer.concat(chunks),
                  statusCode: status,
                  headers: res.headers,
                  finalUrl: currentUrl
                });
              },
              fail
            );
          });
          res.on('error', fail);
        }
      );
      activeReq = req;

      if (signal) {
        const onAbort = () => {
          try { req.destroy(new Error('Request aborted')); } catch {}
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
        req.on('close', () => signal.removeEventListener('abort', onAbort));
      }

      req.on('timeout', () => {
        req.destroy(new Error(`Request timeout (${timeoutMs}ms) for ${currentUrl}`));
      });
      req.on('error', (err) => {
        if (!forceTls12 && isHttps && isTlsHandshakeError(err) && !(signal && signal.aborted) && !err.isSsrfBlocked) {
          requestBuffer(currentUrl, {
            ...options,
            headers: scopedCallerHeaders,
            initialOrigin: originAnchor,
            method: currentMethod,
            body: currentBody,
            forceTls12: true
          }).then(succeed, fail);
          return;
        }
        fail(err);
      });
      if (currentBody !== null && currentBody !== undefined) {
        req.end(currentBody);
      } else {
        req.end();
      }
    };

    doRequest();
  });
}

async function peekHlsSignature(rawUrl, headers = {}, proxyUrl = '', options = {}) {
  if (isHlsUrl(rawUrl)) return true;
  if (isKnownMediaHost(rawUrl)) return false;

  const proxyCfg = parseProxyUrl(proxyUrl);
  const signal = options.signal || null;
  if (signal && signal.aborted) return false;
  const ssrfOpts = {
    isAutoProbe: options.isAutoProbe,
    allowPrivateNetwork: options.allowPrivateNetwork,
    dnsLookup: options.dnsLookup,
    dnsLookupCb: options.dnsLookupCb
  };
  const originAnchor = getNormalizedOrigin(rawUrl);

  const peekWithTls = async (targetUrl, redirectCount, forceTls12) => {
    if (signal && signal.aborted) return false;
    const ssrfCheck = await assertPublicHttpTarget(targetUrl, {
      ...ssrfOpts,
      requireResolvedIp: Boolean(proxyCfg && !shouldAllowPrivateNetwork(ssrfOpts))
    });
    if (signal && signal.aborted) return false;
    return new Promise((resolve, reject) => {
      let parsed;
      try {
        parsed = new URL(targetUrl);
      } catch {
        return resolve(false);
      }

      const isHttps = parsed.protocol === 'https:';
      let settled = false;
      const finish = (val) => {
        if (!settled) {
          settled = true;
          resolve(val);
        }
      };

      const scopedHeaders = scopeHeadersForOrigin(headers, originAnchor, targetUrl);
      const reqOpts = {
        method: 'GET',
        timeout: 6000,
        _publicOnly: !shouldAllowPrivateNetwork(ssrfOpts),
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: '*/*',
          Range: 'bytes=0-1023',
          ...scopedHeaders
        }
      };
      if (proxyCfg && !shouldAllowPrivateNetwork(ssrfOpts) && Array.isArray(ssrfCheck?.addresses) && ssrfCheck.addresses.length > 0) {
        reqOpts._pinnedIp = ssrfCheck.addresses[0].address;
      }
      const guardedLookup = createGuardedDnsLookup(ssrfOpts);
      if (guardedLookup && !proxyCfg) {
        reqOpts.lookup = guardedLookup;
      }

      const req = issueHttpRequest(parsed, targetUrl, reqOpts, proxyCfg, forceTls12, (res) => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirectCount < 5) {
          res.resume();
          let nextUrl;
          try {
            nextUrl = new URL(res.headers.location, targetUrl).toString();
          } catch {
            return finish(false);
          }
          peekWithTls(nextUrl, redirectCount + 1, false).then(resolve, reject);
          return;
        }

        const ct = String(res.headers['content-type'] || '').toLowerCase();
        if (ct.includes('mpegurl')) {
          res.destroy();
          return finish(true);
        }
        if (status >= 400) {
          res.resume();
          return finish(false);
        }
        const chunks = [];
        let bytes = 0;
        res.on('data', (c) => {
          chunks.push(c);
          bytes += c.length;
          if (bytes >= 64) {
            const text = Buffer.concat(chunks).toString('utf8').trimStart();
            res.destroy();
            finish(text.startsWith('#EXTM3U'));
          }
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8').trimStart();
          finish(text.startsWith('#EXTM3U'));
        });
        res.on('error', () => finish(false));
      });

      req.on('timeout', () => { req.destroy(); finish(false); });
      if (signal) {
        const onAbort = () => {
          try { req.destroy(); } catch {}
          finish(false);
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
        req.on('close', () => signal.removeEventListener('abort', onAbort));
      }
      req.on('error', (err) => {
        if (err && (err.isSsrfBlocked || err.isProxyError)) {
          if (!settled) {
            settled = true;
            reject(err);
          }
          return;
        }
        if (!forceTls12 && isHttps && isTlsHandshakeError(err)) {
          peekWithTls(targetUrl, redirectCount, true).then(finish, reject);
        } else {
          finish(false);
        }
      });
      req.end();
    });
  };

  return peekWithTls(rawUrl, 0, false);
}

function isAllowedBinaryUrl(rawUrl, allowedHosts = YT_DLP_ALLOWED_HOSTS) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol.toLowerCase() !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  return allowedHosts.has(host);
}

function parseSha256Manifest(manifestText, assetName = '') {
  if (!manifestText || typeof manifestText !== 'string') return null;
  const trimmed = manifestText.trim();
  if (!trimmed) return null;

  // 1. Single-hash file (e.g. gyan.dev .sha256)
  const singleMatch = trimmed.match(/^([a-fA-F0-9]{64})$/);
  if (singleMatch) {
    return singleMatch[1].toLowerCase();
  }

  // 2. JSON GitHub Release API payload
  if (trimmed.startsWith('{')) {
    try {
      const json = JSON.parse(trimmed);
      if (json && Array.isArray(json.assets)) {
        const asset = assetName
          ? json.assets.find((a) => a && a.name === assetName)
          : json.assets[0];
        if (asset && typeof asset.digest === 'string') {
          const m = asset.digest.match(/^sha256:([a-fA-F0-9]{64})$/i);
          if (m) return m[1].toLowerCase();
        }
      }
    } catch {}
  }

  // 3. sha256sum / SHA2-256SUMS multi-line format: "<hash>  <filename>" or "<hash> *<filename>"
  const targetLower = String(assetName || '').trim().toLowerCase();
  const lines = trimmed.split(/\r?\n/);
  let fallbackSingle = null;
  let hashLineCount = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([a-fA-F0-9]{64})(?:\s+\*?(.+))?$/);
    if (!m) continue;
    hashLineCount += 1;
    const hash = m[1].toLowerCase();
    const fileField = (m[2] || '').trim();
    if (!fileField) {
      fallbackSingle = hash;
      continue;
    }
    const base = path.posix.basename(fileField.replace(/\\/g, '/')).toLowerCase();
    if (targetLower && (base === targetLower || fileField.toLowerCase() === targetLower)) {
      return hash;
    }
    if (!targetLower) {
      fallbackSingle = hash;
    }
  }
  if (!targetLower && hashLineCount === 1) return fallbackSingle;
  if (targetLower && hashLineCount === 1 && fallbackSingle) return fallbackSingle;
  return null;
}

function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
    stream.on('error', reject);
  });
}

function atomicReplaceFile(stagingPath, destPath) {
  ensureDirSync(path.dirname(destPath));
  const backupPath = `${destPath}.bak_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
  let backedUp = false;
  try {
    if (fs.existsSync(destPath)) {
      fs.renameSync(destPath, backupPath);
      backedUp = true;
    }
    fs.renameSync(stagingPath, destPath);
    if (backedUp && fs.existsSync(backupPath)) {
      try { fs.unlinkSync(backupPath); } catch {}
    }
  } catch (err) {
    if (backedUp && fs.existsSync(backupPath) && !fs.existsSync(destPath)) {
      try { fs.renameSync(backupPath, destPath); } catch {}
    }
    throw err;
  }
}

function requestHttpsAllowlisted(targetUrl, allowedHosts, options = {}) {
  const {
    headers = {},
    timeoutMs = 120000,
    maxRedirects = 8,
    destPath = null,
    onProgress = null
  } = options;

  return new Promise((resolve, reject) => {
    let currentUrl = targetUrl;
    let redirects = 0;

    const step = () => {
      if (!isAllowedBinaryUrl(currentUrl, allowedHosts)) {
        const secErr = new Error(`İzinli resmi HTTPS kaynağı dışındaki URL reddedildi: ${currentUrl}`);
        secErr.code = 'ERR_BINARY_ORIGIN_REJECTED';
        return reject(secErr);
      }
      const parsed = new URL(currentUrl);
      const reqHeaders = {
        'User-Agent': 'Siphra/1.0',
        Accept: '*/*',
        ...headers
      };
      const req = https.request(
        parsed,
        {
          method: 'GET',
          headers: reqHeaders,
          timeout: timeoutMs
        },
        (res) => {
          const status = res.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
            res.resume();
            if (redirects >= maxRedirects) {
              return reject(new Error(`Çok fazla yönlendirme (${maxRedirects})`));
            }
            let nextUrl;
            try {
              nextUrl = new URL(res.headers.location, currentUrl).toString();
            } catch (err) {
              return reject(err);
            }
            if (!isAllowedBinaryUrl(nextUrl, allowedHosts)) {
              const secErr = new Error(`Güvensiz veya izin dışı yönlendirme hedefi reddedildi: ${nextUrl}`);
              secErr.code = 'ERR_BINARY_ORIGIN_REJECTED';
              return reject(secErr);
            }
            redirects += 1;
            currentUrl = nextUrl;
            return step();
          }

          if (status < 200 || status >= 300) {
            res.resume();
            const httpErr = new Error(`HTTP ${status} downloading ${currentUrl}`);
            httpErr.statusCode = status;
            return reject(httpErr);
          }

          if (!destPath) {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              resolve({
                buffer: Buffer.concat(chunks),
                finalUrl: currentUrl,
                statusCode: status
              });
            });
            res.on('error', reject);
            return;
          }

          const totalBytes = parseInt(res.headers['content-length'] || '0', 10) || 0;
          let downloadedBytes = 0;
          ensureDirSync(path.dirname(destPath));
          const hash = crypto.createHash('sha256');
          const fileStream = fs.createWriteStream(destPath, { mode: 0o755 });
          let settled = false;

          const cleanupErr = (err) => {
            if (settled) return;
            settled = true;
            try { fileStream.destroy(); } catch {}
            try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch {}
            reject(err);
          };

          res.on('data', (chunk) => {
            hash.update(chunk);
            downloadedBytes += chunk.length;
            if (typeof onProgress === 'function') {
              onProgress({ downloadedBytes, totalBytes });
            }
          });
          res.pipe(fileStream);

          fileStream.on('finish', () => {
            fileStream.close(() => {
              if (settled) return;
              settled = true;
              resolve({
                path: destPath,
                bytes: downloadedBytes,
                sha256: hash.digest('hex').toLowerCase(),
                finalUrl: currentUrl
              });
            });
          });

          res.on('error', cleanupErr);
          fileStream.on('error', cleanupErr);
        }
      );

      req.on('timeout', () => {
        req.destroy(new Error(`Download timeout (${timeoutMs}ms) for ${currentUrl}`));
      });
      req.on('error', reject);
      req.end();
    };

    step();
  });
}

async function resolveExpectedBinaryDigestAndUrl({
  binaryUrl,
  manifestUrl = null,
  releaseApiUrl = null,
  assetName = '',
  allowedHosts = YT_DLP_ALLOWED_HOSTS,
  expectedSha256 = null
}) {
  if (expectedSha256 && /^[a-fA-F0-9]{64}$/.test(String(expectedSha256).trim())) {
    return {
      expectedSha256: String(expectedSha256).trim().toLowerCase(),
      downloadUrl: binaryUrl
    };
  }

  let resolvedUrl = binaryUrl;
  let digest = null;

  if (releaseApiUrl) {
    try {
      const apiRes = await requestHttpsAllowlisted(releaseApiUrl, allowedHosts, {
        timeoutMs: 15000,
        headers: { Accept: 'application/vnd.github+json' }
      });
      const json = JSON.parse(apiRes.buffer.toString('utf8'));
      if (json && Array.isArray(json.assets)) {
        const matchAsset = assetName
          ? json.assets.find((a) => a && a.name === assetName)
          : json.assets.find((a) => a && /essentials.*\.zip$/i.test(a.name || ''));
        if (matchAsset) {
          if (matchAsset.browser_download_url && isAllowedBinaryUrl(matchAsset.browser_download_url, allowedHosts)) {
            resolvedUrl = matchAsset.browser_download_url;
          }
          if (typeof matchAsset.digest === 'string') {
            const m = matchAsset.digest.match(/^sha256:([a-fA-F0-9]{64})$/i);
            if (m) digest = m[1].toLowerCase();
          }
        }
        if (!digest) {
          const sumsAsset = json.assets.find((a) => a && a.name === 'SHA2-256SUMS');
          if (sumsAsset && sumsAsset.browser_download_url && isAllowedBinaryUrl(sumsAsset.browser_download_url, allowedHosts)) {
            const sumsRes = await requestHttpsAllowlisted(sumsAsset.browser_download_url, allowedHosts, { timeoutMs: 15000 });
            digest = parseSha256Manifest(sumsRes.buffer.toString('utf8'), assetName || matchAsset?.name || '');
          }
        }
      }
    } catch (apiErr) {
      if (apiErr && apiErr.code === 'ERR_BINARY_ORIGIN_REJECTED') throw apiErr;
    }
  }

  if (!digest && manifestUrl) {
    const manRes = await requestHttpsAllowlisted(manifestUrl, allowedHosts, { timeoutMs: 15000 });
    digest = parseSha256Manifest(manRes.buffer.toString('utf8'), assetName);
  }

  if (!digest || !/^[a-f0-9]{64}$/.test(digest)) {
    const err = new Error(`İkili SHA-256 özeti resmi manifestten doğrulanamadı (${assetName || binaryUrl}).`);
    err.code = 'ERR_BINARY_VERIFICATION';
    throw err;
  }

  return { expectedSha256: digest, downloadUrl: resolvedUrl };
}

async function downloadVerifiedBinary(targetUrl, destPath, options = {}) {
  const {
    allowedHosts = YT_DLP_ALLOWED_HOSTS,
    manifestUrl = null,
    releaseApiUrl = null,
    assetName = path.basename(destPath),
    expectedSha256 = null,
    timeoutMs = 120000,
    onProgress = null,
    keepStagingOnly = false
  } = options;

  if (!isAllowedBinaryUrl(targetUrl, allowedHosts)) {
    const err = new Error(`Güvensiz veya izin dışı ikili indirme URL'si reddedildi: ${targetUrl}`);
    err.code = 'ERR_BINARY_ORIGIN_REJECTED';
    throw err;
  }

  const { expectedSha256: trustedSha256, downloadUrl } = await resolveExpectedBinaryDigestAndUrl({
    binaryUrl: targetUrl,
    manifestUrl,
    releaseApiUrl,
    assetName,
    allowedHosts,
    expectedSha256
  });

  if (!isAllowedBinaryUrl(downloadUrl, allowedHosts)) {
    const err = new Error(`Güvensiz veya izin dışı ikili indirme URL'si reddedildi: ${downloadUrl}`);
    err.code = 'ERR_BINARY_ORIGIN_REJECTED';
    throw err;
  }

  const destDir = path.dirname(destPath);
  ensureDirSync(destDir);
  const stagingPath = path.join(
    destDir,
    `.${path.basename(destPath)}.staging.${process.pid}.${crypto.randomBytes(6).toString('hex')}`
  );

  try {
    const dlRes = await requestHttpsAllowlisted(downloadUrl, allowedHosts, {
      timeoutMs,
      destPath: stagingPath,
      onProgress
    });

    const computedSha256 = dlRes.sha256 || (await computeFileSha256(stagingPath));
    if (computedSha256 !== trustedSha256.toLowerCase()) {
      try { if (fs.existsSync(stagingPath)) fs.unlinkSync(stagingPath); } catch {}
      const hashErr = new Error(
        `SHA-256 doğrulama hatası (${assetName}): beklenen=${trustedSha256}, hesaplanan=${computedSha256}`
      );
      hashErr.code = 'ERR_BINARY_VERIFICATION';
      throw hashErr;
    }

    if (keepStagingOnly) {
      return {
        path: stagingPath,
        bytes: dlRes.bytes,
        sha256: computedSha256,
        expectedSha256: trustedSha256
      };
    }

    if (process.platform !== 'win32') {
      try { fs.chmodSync(stagingPath, 0o755); } catch {}
    }
    atomicReplaceFile(stagingPath, destPath);
    return {
      path: destPath,
      bytes: dlRes.bytes,
      sha256: computedSha256,
      expectedSha256: trustedSha256
    };
  } catch (err) {
    try { if (fs.existsSync(stagingPath)) fs.unlinkSync(stagingPath); } catch {}
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Binary Discovery, Auto-Bootstrap & Auto-Update
// ---------------------------------------------------------------------------

function findExecutableInPath(binaryName) {
  // 1. Project bin/ directory
  const localCandidate = path.join(BIN_DIR, binaryName);
  if (fs.existsSync(localCandidate)) return localCandidate;

  // 2. System PATH
  const pathEnv = process.env.PATH || process.env.Path || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir.trim(), binaryName);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore inaccessible PATH entries
    }
  }

  // 3. WinGet Links & Packages on Windows
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const wingetLink = path.join(localAppData, 'Microsoft', 'WinGet', 'Links', binaryName);
    if (fs.existsSync(wingetLink)) return wingetLink;

    const wingetPkgs = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
    if (fs.existsSync(wingetPkgs)) {
      try {
        const pkgs = fs.readdirSync(wingetPkgs, { withFileTypes: true });
        for (const pkg of pkgs) {
          if (!pkg.isDirectory()) continue;
          const lower = pkg.name.toLowerCase();
          if (
            (binaryName.startsWith('yt-dlp') && lower.includes('yt-dlp')) ||
            ((binaryName.startsWith('ffmpeg') || binaryName.startsWith('ffprobe')) && lower.includes('ffmpeg'))
          ) {
            const found = findFileShallow(path.join(wingetPkgs, pkg.name), binaryName, 4);
            if (found) return found;
          }
        }
      } catch {
        // ignore
      }
    }
  }

  return null;
}

function findFileShallow(rootDir, targetFilename, maxDepth = 3, depth = 0) {
  if (depth > maxDepth) return null;
  try {
    const entries = fs.readdirSync(rootDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(rootDir, entry.name);
      if (entry.isFile() && entry.name.toLowerCase() === targetFilename.toLowerCase()) {
        return fullPath;
      }
      if (entry.isDirectory()) {
        const nested = findFileShallow(fullPath, targetFilename, maxDepth, depth + 1);
        if (nested) return nested;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function findPythonExecutable() {
  const candidates = process.platform === 'win32' ? ['python.exe', 'python3.exe'] : ['python3', 'python'];
  for (const name of candidates) {
    const found = findExecutableInPath(name);
    if (found) return found;
  }
  if (process.platform === 'win32') {
    const localPy = path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Python');
    const found = findFileShallow(localPy, 'python.exe', 2);
    if (found) return found;
  }
  return null;
}

function probeBinaryVersionSync(binPath, args = ['--version']) {
  if (!binPath || !fs.existsSync(binPath)) return null;
  try {
    const out = execFileSync(binPath, args, {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true
    });
    const firstLine = String(out || '').trim().split(/\r?\n/)[0];
    return firstLine || null;
  } catch {
    return null;
  }
}

function probeBinaryVersion(binPath, args = ['--version']) {
  return new Promise((resolve) => {
    if (!binPath || !fs.existsSync(binPath)) return resolve(null);
    try {
      execFile(
        binPath,
        args,
        {
          encoding: 'utf8',
          timeout: 8000,
          windowsHide: true
        },
        (err, stdout) => {
          if (err) return resolve(null);
          const firstLine = String(stdout || '').trim().split(/\r?\n/)[0];
          resolve(firstLine || null);
        }
      );
    } catch {
      resolve(null);
    }
  });
}

function probeBinaryVersionAsync(binPath, args, onResult) {
  probeBinaryVersion(binPath, args).then((ver) => {
    if (typeof onResult === 'function') onResult(ver);
  });
}

async function awaitPendingYtDlpUpdate() {
  while (_activeYtDlpUpdatePromise) {
    try {
      await _activeYtDlpUpdatePromise;
    } catch {
      // Errors are surfaced to updateYtDlp callers; queued jobs continue with existing binary
    }
  }
}

function resolveYtDlpRunner(forceRefresh = false) {
  const ytDlpExePath = findExecutableInPath(YT_DLP_FILENAME);
  const ytDlpZipappPath = path.join(BIN_DIR, YT_DLP_ZIPAPP_FILENAME);
  const hasZipapp = fs.existsSync(ytDlpZipappPath);

  if (forceRefresh) {
    _cachedVersions.ytDlpVersion = null;
  }

  if (!forceRefresh && _cachedVersions.ytDlpCmd && fs.existsSync(_cachedVersions.ytDlpCmd)) {
    return {
      cmd: _cachedVersions.ytDlpCmd,
      prefixArgs: _cachedVersions.ytDlpPrefixArgs || [],
      mode: _cachedVersions.ytDlpMode,
      version: _cachedVersions.ytDlpVersion,
      exePath: ytDlpExePath || ytDlpZipappPath
    };
  }

  if (ytDlpExePath) {
    _cachedVersions.ytDlpCmd = ytDlpExePath;
    _cachedVersions.ytDlpPrefixArgs = [];
    _cachedVersions.ytDlpMode = 'exe';
    if (!_cachedVersions.ytDlpVersion || forceRefresh) {
      probeBinaryVersionAsync(ytDlpExePath, ['--version'], (ver) => {
        if (ver) {
          _cachedVersions.ytDlpVersion = ver;
        } else if (_cachedVersions.ytDlpCmd === ytDlpExePath) {
          _cachedVersions.ytDlpCmd = null;
          _cachedVersions.ytDlpMode = null;
        }
      });
    }
    return {
      cmd: ytDlpExePath,
      prefixArgs: [],
      mode: 'exe',
      version: _cachedVersions.ytDlpVersion || 'ready',
      exePath: ytDlpExePath
    };
  }

  if (hasZipapp) {
    const pyPath = findPythonExecutable();
    if (pyPath) {
      const ver = probeBinaryVersionSync(pyPath, [ytDlpZipappPath, '--version']);
      if (ver) {
        _cachedVersions.ytDlpCmd = pyPath;
        _cachedVersions.ytDlpPrefixArgs = [ytDlpZipappPath];
        _cachedVersions.ytDlpMode = 'python-zipapp';
        _cachedVersions.ytDlpVersion = ver;
        return {
          cmd: pyPath,
          prefixArgs: [ytDlpZipappPath],
          mode: 'python-zipapp',
          version: ver,
          exePath: ytDlpExePath || ytDlpZipappPath
        };
      }
    }
  }

  _cachedVersions.ytDlpCmd = null;
  _cachedVersions.ytDlpPrefixArgs = [];
  _cachedVersions.ytDlpMode = null;
  _cachedVersions.ytDlpVersion = null;
  return { cmd: null, prefixArgs: [], mode: null, version: null, exePath: ytDlpExePath || null };
}

function getBinaryStatus(options = {}) {
  const refresh = Boolean(options.refresh);

  const runner = resolveYtDlpRunner(refresh);
  const ffmpegPath = findExecutableInPath(FFMPEG_FILENAME);
  const ffprobePath = findExecutableInPath(FFPROBE_FILENAME);

  if (refresh || (_cachedVersions.ffmpegPath !== ffmpegPath)) {
    _cachedVersions.ffmpegPath = ffmpegPath;
    _cachedVersions.ffmpegRunnable = Boolean(ffmpegPath);
    if (ffmpegPath) {
      probeBinaryVersionAsync(ffmpegPath, ['-version'], (ver) => {
        if (_cachedVersions.ffmpegPath === ffmpegPath) {
          _cachedVersions.ffmpegRunnable = Boolean(ver);
        }
      });
    }
  }
  _cachedVersions.ffprobePath = ffprobePath;
  const ffmpegReady = Boolean(ffmpegPath && _cachedVersions.ffmpegRunnable);

  return {
    ytDlpReady: Boolean(runner.cmd),
    ytDlpAvailable: Boolean(runner.cmd),
    ytDlpPath: runner.exePath || runner.cmd,
    ytDlpCmd: runner.cmd,
    ytDlpPrefixArgs: runner.prefixArgs,
    ytDlpMode: runner.mode,
    ytDlpVersion: runner.version,
    ffmpegReady,
    ffmpegAvailable: ffmpegReady,
    ffmpegPath: ffmpegReady ? ffmpegPath : null,
    ffprobePath: ffmpegReady ? ffprobePath : null,
    nodePath: process.execPath,
    binDir: BIN_DIR
  };
}

function parseYtdlpVersion(version) {
  if (typeof version !== 'string') return null;
  const match = /^(\d{4})\.(\d{2})\.(\d{2})(?:\.(\d+))?$/.exec(version);
  if (!match) return null;
  const [, year, month, day, patch = '0'] = match;
  const date = new Date(Date.UTC(+year, +month - 1, +day));
  if (date.getUTCFullYear() !== +year || date.getUTCMonth() !== +month - 1 ||
      date.getUTCDate() !== +day || !Number.isSafeInteger(+patch)) return null;
  return [+year, +month, +day, +patch];
}

// Negative means an update is available. Unknown versions must never imply equality.
function compareYtdlpVersions(current, latest) {
  const a = parseYtdlpVersion(current);
  const b = parseYtdlpVersion(latest);
  if (!a || !b) return null;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return Math.sign(a[i] - b[i]);
  }
  return 0;
}

// Cache only release metadata so a local installation immediately changes the comparison.
const ytdlpReleases = new WeakMap();

async function checkYtdlpUpdate({ force = false, fetcher = globalThis.fetch, getStatus = getBinaryStatus } = {}) {
  let currentVersion = null;
  try {
    const status = getStatus({ refresh: force });
    currentVersion = status.ytDlpVersion;
    if (!currentVersion || currentVersion === 'ready') {
      currentVersion = await probeBinaryVersion(status.ytDlpCmd, [...(status.ytDlpPrefixArgs || []), '--version']);
    }
    if (!parseYtdlpVersion(currentVersion)) {
      return { ok: false, currentVersion, error: 'YTDLP_VERSION_UNKNOWN' };
    }

    let release = ytdlpReleases.get(fetcher);
    if (force || !release || Date.now() - release.checkedAt >= 15 * 60 * 1000) {
      const response = await fetcher('https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest', {
        headers: { 'User-Agent': 'Siphra' },
        signal: AbortSignal.timeout(8000),
        redirect: 'error'
      });
      if (!response.ok) return { ok: false, currentVersion, error: 'YTDLP_RELEASE_UNAVAILABLE' };
      const latestVersion = (await response.json())?.tag_name;
      if (!parseYtdlpVersion(latestVersion)) {
        return { ok: false, currentVersion, error: 'YTDLP_INVALID_RELEASE' };
      }
      release = {
        latestVersion,
        releaseUrl: 'https://github.com/yt-dlp/yt-dlp/releases/tag/' + latestVersion,
        checkedAt: Date.now()
      };
      ytdlpReleases.set(fetcher, release);
    }
    return { ok: true, currentVersion, ...release,
      updateAvailable: compareYtdlpVersions(currentVersion, release.latestVersion) < 0 };
  } catch {
    return { ok: false, currentVersion, error: 'YTDLP_CHECK_FAILED' };
  }
}

async function ensureFfmpegBinary(options = {}) {
  const existing = findExecutableInPath(FFMPEG_FILENAME);
  if (existing && !options.force) return existing;
  if (_ffmpegBootstrapPromise) return _ffmpegBootstrapPromise;

  _ffmpegBootstrapPromise = (async () => {
    ensureDirSync(BIN_DIR);
    const zipTargetHint = path.join(BIN_DIR, 'ffmpeg-release-essentials.zip');
    const extractDir = path.join(BIN_DIR, `_ffmpeg_extract_${process.pid}_${crypto.randomBytes(4).toString('hex')}`);
    let stagedZipPath = null;
    try {
      const verified = await downloadVerifiedBinary(FFMPEG_ESSENTIALS_ZIP_URL, zipTargetHint, {
        allowedHosts: FFMPEG_ALLOWED_HOSTS,
        manifestUrl: FFMPEG_ESSENTIALS_SHA256_URL,
        releaseApiUrl: FFMPEG_CODEX_API_URL,
        assetName: 'ffmpeg-release-essentials.zip',
        expectedSha256: options.expectedSha256 || null,
        timeoutMs: 300000,
        onProgress: options.onProgress,
        keepStagingOnly: true
      });
      stagedZipPath = verified.path;

      ensureDirSync(extractDir);
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          `Expand-Archive -LiteralPath '${stagedZipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`
        ],
        { windowsHide: true, timeout: 120000 }
      );
      const ffmpegExe = findFileShallow(extractDir, FFMPEG_FILENAME, 4);
      const ffprobeExe = findFileShallow(extractDir, FFPROBE_FILENAME, 4);
      if (!ffmpegExe) {
        throw new Error('Doğrulanmış FFmpeg arşivinden ffmpeg ikilisi çıkarılamadı.');
      }

      const stageFfmpeg = path.join(BIN_DIR, `.${FFMPEG_FILENAME}.staging.${process.pid}.${crypto.randomBytes(4).toString('hex')}`);
      fs.copyFileSync(ffmpegExe, stageFfmpeg);
      if (process.platform !== 'win32') {
        try { fs.chmodSync(stageFfmpeg, 0o755); } catch {}
      }
      atomicReplaceFile(stageFfmpeg, path.join(BIN_DIR, FFMPEG_FILENAME));

      if (ffprobeExe) {
        const stageFfprobe = path.join(BIN_DIR, `.${FFPROBE_FILENAME}.staging.${process.pid}.${crypto.randomBytes(4).toString('hex')}`);
        fs.copyFileSync(ffprobeExe, stageFfprobe);
        if (process.platform !== 'win32') {
          try { fs.chmodSync(stageFfprobe, 0o755); } catch {}
        }
        atomicReplaceFile(stageFfprobe, path.join(BIN_DIR, FFPROBE_FILENAME));
      }

      _cachedVersions.ffmpegPath = null;
      _cachedVersions.ffprobePath = null;
      return findExecutableInPath(FFMPEG_FILENAME);
    } finally {
      try { if (stagedZipPath && fs.existsSync(stagedZipPath)) fs.unlinkSync(stagedZipPath); } catch {}
      try { if (fs.existsSync(extractDir)) fs.rmSync(extractDir, { recursive: true, force: true }); } catch {}
      _ffmpegBootstrapPromise = null;
    }
  })();

  return _ffmpegBootstrapPromise;
}

async function _ensureBinariesInternal(options = {}) {
  const autoInstall = options.autoInstall !== false;
  const installFfmpeg = Boolean(options.installFfmpeg);

  let status = getBinaryStatus();
  if (status.ytDlpReady && (!installFfmpeg || status.ffmpegReady)) {
    return status;
  }

  if (!autoInstall) {
    return status;
  }

  if (!status.ytDlpReady) {
    if (!_bootstrapPromise) {
      _bootstrapPromise = (async () => {
        try {
          ensureDirSync(BIN_DIR);
          const exePath = path.join(BIN_DIR, YT_DLP_FILENAME);
          if (!fs.existsSync(exePath)) {
            await downloadVerifiedBinary(YT_DLP_RELEASE_URL, exePath, {
              allowedHosts: YT_DLP_ALLOWED_HOSTS,
              manifestUrl: YT_DLP_SHA256SUMS_URL,
              releaseApiUrl: YT_DLP_RELEASES_API_URL,
              assetName: YT_DLP_FILENAME,
              expectedSha256: options.expectedSha256 || null,
              timeoutMs: 120000,
              onProgress: options.onProgress
            });
          }

          // Only execute after SHA-256 verification and atomic placement
          const exeVer = await probeBinaryVersion(exePath, ['--version']);
          if (!exeVer) {
            const pyPath = findPythonExecutable();
            const zipappPath = path.join(BIN_DIR, YT_DLP_ZIPAPP_FILENAME);
            if (pyPath && !fs.existsSync(zipappPath)) {
              await downloadVerifiedBinary(YT_DLP_ZIPAPP_RELEASE_URL, zipappPath, {
                allowedHosts: YT_DLP_ALLOWED_HOSTS,
                manifestUrl: YT_DLP_SHA256SUMS_URL,
                releaseApiUrl: YT_DLP_RELEASES_API_URL,
                assetName: YT_DLP_ZIPAPP_FILENAME,
                timeoutMs: 120000,
                onProgress: options.onProgress
              });
            }
          }
        } finally {
          _bootstrapPromise = null;
        }
      })();
    }
    await _bootstrapPromise;
  }

  if (installFfmpeg && !findExecutableInPath(FFMPEG_FILENAME)) {
    try {
      await ensureFfmpegBinary(options);
    } catch {
      // Non-fatal here; callers requiring ffmpeg (audio/clip/TS->MP4) enforce ffmpegReady explicitly
    }
  }

  const nextStatus = getBinaryStatus({ refresh: true });
  if (nextStatus.ytDlpCmd) {
    const verArgs = [...(nextStatus.ytDlpPrefixArgs || []), '--version'];
    const realVer = await probeBinaryVersion(nextStatus.ytDlpCmd, verArgs);
    if (realVer) {
      _cachedVersions.ytDlpVersion = realVer;
      nextStatus.ytDlpVersion = realVer;
    }
  }
  return nextStatus;
}

async function ensureBinaries(options = {}) {
  if (!options.skipUpdateWait) {
    await awaitPendingYtDlpUpdate();
  }
  return _ensureBinariesInternal(options);
}

async function updateYtDlp(options = {}) {
  if (_activeYtDlpUpdatePromise) {
    return _activeYtDlpUpdatePromise;
  }

  const runUpdate = async () => {
    const channel = options.channel === 'nightly' ? 'nightly' : 'stable';
    let status = getBinaryStatus({ refresh: true });
    if (status.ytDlpCmd) {
      const initialVer = await probeBinaryVersion(status.ytDlpCmd, [...(status.ytDlpPrefixArgs || []), '--version']);
      if (initialVer) {
        _cachedVersions.ytDlpVersion = initialVer;
        status.ytDlpVersion = initialVer;
      }
    }

    if (!status.ytDlpReady) {
      status = await _ensureBinariesInternal({ autoInstall: true, skipUpdateWait: true, ...options });
      return {
        ok: status.ytDlpReady,
        updated: status.ytDlpReady,
        version: status.ytDlpVersion,
        oldVersion: null,
        newVersion: status.ytDlpVersion,
        message: status.ytDlpReady
          ? `yt-dlp indirildi (${status.ytDlpVersion || 'hazır'})`
          : 'yt-dlp indirilemedi'
      };
    }

    if (activeYtDlpProcesses.size > 0) {
      return {
        ok: false,
        updated: false,
        version: status.ytDlpVersion,
        oldVersion: status.ytDlpVersion,
        newVersion: status.ytDlpVersion,
        message: 'Aktif video indirmesi devam ederken yt-dlp güncellenemez. Lütfen indirmeleri duraklatın.'
      };
    }

    const oldVersion = status.ytDlpVersion;

    // Security policy: ALWAYS verify via Siphra's HTTPS allowlist + SHA-256 manifest updater first.
    // Never execute unverified upstream self-update (`yt-dlp -U` / `--update-to`) before Siphra verification.
    const isZipapp = status.ytDlpMode === 'python-zipapp';
    const assetName = isZipapp ? YT_DLP_ZIPAPP_FILENAME : YT_DLP_FILENAME;
    ensureDirSync(BIN_DIR);
    const localTarget = path.join(BIN_DIR, assetName);

    try {
      const dlUrl = isZipapp
        ? (channel === 'nightly' ? YT_DLP_ZIPAPP_NIGHTLY_URL : YT_DLP_ZIPAPP_RELEASE_URL)
        : (channel === 'nightly' ? YT_DLP_NIGHTLY_URL : YT_DLP_RELEASE_URL);
      const manifestUrl = channel === 'nightly' ? YT_DLP_NIGHTLY_SHA256SUMS_URL : YT_DLP_SHA256SUMS_URL;
      const releaseApiUrl = channel === 'nightly' ? YT_DLP_NIGHTLY_API_URL : YT_DLP_RELEASES_API_URL;
      await downloadVerifiedBinary(dlUrl, localTarget, {
        allowedHosts: YT_DLP_ALLOWED_HOSTS,
        manifestUrl,
        releaseApiUrl,
        assetName,
        expectedSha256: options.expectedSha256 || null,
        timeoutMs: 120000
      });
    } catch (dlErr) {
      return {
        ok: false,
        updated: false,
        version: oldVersion,
        oldVersion,
        newVersion: oldVersion,
        message: `Güncelleme doğrulama hatası: ${dlErr.message}`
      };
    }

    // Clear stale cache and probe the real version of the verified newly activated binary
    _cachedVersions.ytDlpCmd = null;
    _cachedVersions.ytDlpPrefixArgs = [];
    _cachedVersions.ytDlpMode = null;
    _cachedVersions.ytDlpVersion = null;

    const afterStatus = getBinaryStatus({ refresh: true });
    let newVersion = null;
    if (afterStatus.ytDlpCmd) {
      newVersion = await probeBinaryVersion(afterStatus.ytDlpCmd, [...(afterStatus.ytDlpPrefixArgs || []), '--version']);
    }
    if (newVersion) {
      _cachedVersions.ytDlpVersion = newVersion;
    } else {
      newVersion = afterStatus.ytDlpVersion || oldVersion;
    }

    const updated = Boolean(oldVersion && newVersion && oldVersion !== newVersion);

    return {
      ok: true,
      updated,
      version: newVersion,
      oldVersion,
      newVersion,
      message: updated
        ? `yt-dlp güncellendi: ${oldVersion || '?'} -> ${newVersion || '?'}`
        : `yt-dlp zaten güncel (${newVersion || oldVersion || 'bilinmiyor'})`
    };
  };

  _activeYtDlpUpdatePromise = runUpdate().finally(() => {
    _activeYtDlpUpdatePromise = null;
  });
  return _activeYtDlpUpdatePromise;
}

// ---------------------------------------------------------------------------
// Temp Netscape Cookie File Builder (for yt-dlp authenticated extraction)
// ---------------------------------------------------------------------------

function isValidCookieDomainForHost(cookieDomain, targetHost) {
  if (!cookieDomain || typeof cookieDomain !== 'string') return false;
  const cd = cookieDomain.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const th = targetHost.toLowerCase().replace(/^\[|\]$/g, '');
  if (!cd || !th || /[\r\n\t\0\s]/.test(cd)) return false;
  if (!cd.startsWith('.')) {
    return cd === th;
  }
  const bare = cd.slice(1);
  // Prevent public-suffix / single-label wildcard widening (e.g., .com, .co.uk)
  const bareLabels = bare.split('.').filter(Boolean);
  if (bareLabels.length < 2) return false;
  if (bareLabels.length === 2 && /^(co|com|org|net|gov|edu|ac)\.[a-z]{2}$/i.test(bare)) return false;
  return th === bare || th.endsWith(`.${bare}`);
}

function writeTempCookieFile(rawCookies, targetUrl, cookieHeaderString = '') {
  if (!rawCookies && !cookieHeaderString) return null;

  if (cookieHeaderString !== undefined && cookieHeaderString !== null && cookieHeaderString !== '') {
    if (typeof cookieHeaderString !== 'string') {
      throw new Error('Geçersiz Cookie başlığı: dize olmalıdır.');
    }
    if (/[\r\n\0]/.test(cookieHeaderString)) {
      throw new Error('Geçersiz Cookie başlığı: satır sonu veya kontrol karakteri içeriyor.');
    }
  }

  let parsedTarget;
  try {
    parsedTarget = new URL(targetUrl);
  } catch {
    throw new Error('Çerez dosyası oluşturmak için geçersiz hedef URL.');
  }
  const targetProto = parsedTarget.protocol.toLowerCase();
  if (targetProto !== 'http:' && targetProto !== 'https:') {
    throw new Error(`Çerez dosyası için desteklenmeyen URL şeması: ${targetProto}`);
  }
  const targetHost = parsedTarget.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!targetHost) {
    throw new Error('Çerez dosyası için hedef host bulunamadı.');
  }
  const targetSecureFlag = targetProto === 'https:' ? 'TRUE' : 'FALSE';

  const lines = ['# Netscape HTTP Cookie File', '# Generated by Siphra'];

  if (Array.isArray(rawCookies) && rawCookies.length > 0) {
    for (const c of rawCookies) {
      if (!c || typeof c !== 'object') {
        throw new Error('Geçersiz çerez nesnesi.');
      }
      const name = c.name !== undefined && c.name !== null ? String(c.name) : '';
      const value = c.value !== undefined && c.value !== null ? String(c.value) : '';
      const domain = c.domain ? String(c.domain).trim().toLowerCase() : targetHost;
      const pathStr = c.path ? String(c.path) : '/';
      if (
        !name ||
        /[\r\n\t\0]/.test(name) ||
        /[\r\n\t\0]/.test(value) ||
        /[\r\n\t\0]/.test(domain) ||
        /[\r\n\t\0]/.test(pathStr)
      ) {
        throw new Error('Geçersiz çerez alanı: kontrol veya satır sonu karakteri içeriyor.');
      }
      if (!isValidCookieDomainForHost(domain, targetHost)) {
        continue;
      }
      const includeSubdomains = domain.startsWith('.') ? 'TRUE' : 'FALSE';
      const secure = c.secure ? 'TRUE' : 'FALSE';
      const expiry = c.expirationDate ? Math.floor(c.expirationDate) : Math.floor(Date.now() / 1000) + 86400;
      lines.push(`${domain}\t${includeSubdomains}\t${pathStr}\t${secure}\t${expiry}\t${name}\t${value}`);
    }
  } else if (cookieHeaderString && typeof cookieHeaderString === 'string') {
    const expiry = Math.floor(Date.now() / 1000) + 86400;
    const rawPairs = cookieHeaderString.split(';');
    for (let i = 0; i < rawPairs.length; i += 1) {
      const pair = rawPairs[i];
      if (!pair.trim()) continue;
      const eqIdx = pair.indexOf('=');
      if (eqIdx <= 0) {
        throw new Error('Geçersiz Cookie çifti biçimi (ad=değer bekleniyor).');
      }
      const name = pair.slice(0, eqIdx).trim();
      const value = pair.slice(eqIdx + 1).trim();
      if (
        !name ||
        !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name) ||
        /[\r\n\t\0]/.test(value)
      ) {
        throw new Error(`Geçersiz çerez adı veya değeri (${name || '?'})`);
      }
      lines.push(`${targetHost}\tFALSE\t/\t${targetSecureFlag}\t${expiry}\t${name}\t${value}`);
    }
  } else {
    return null;
  }

  if (lines.length <= 2) return null;
  const tmpFile = path.join(
    os.tmpdir(),
    `${COOKIE_TMP_PREFIX}${process.pid}_${crypto.randomBytes(12).toString('hex')}.txt`
  );
  fs.writeFileSync(tmpFile, lines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  try {
    fs.chmodSync(tmpFile, 0o600);
  } catch {}
  return tmpFile;
}

function appendHeaderArgs(args, headers, tempCookieFile) {
  if (headers['User-Agent']) {
    args.push('--user-agent', headers['User-Agent']);
  }
  if (headers.Referer) {
    args.push('--add-header', `Referer:${headers.Referer}`);
  }
  if (headers.Origin) {
    args.push('--add-header', `Origin:${headers.Origin}`);
  }
  // Security policy: NEVER pass Authorization / Proxy-Authorization globally via --add-header to yt-dlp,
  // because yt-dlp forwards --add-header to cross-origin redirects, CDN subrequests, and manifests.
  // Cookies are safely domain-scoped via the Netscape cookie jar file (--cookies).
  if (tempCookieFile) {
    args.push('--cookies', tempCookieFile);
  }
}

// ---------------------------------------------------------------------------
// Native HLS (.m3u8) Parser & Prober
// ---------------------------------------------------------------------------

function parseM3u8Attributes(attrString) {
  const attrs = {};
  const regex = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/gi;
  let match;
  while ((match = regex.exec(attrString)) !== null) {
    const key = match[1].toUpperCase();
    const val = match[3] !== undefined ? match[3] : match[2];
    attrs[key] = val.trim();
  }
  return attrs;
}

function parseHlsPlaylist(content, baseUrl) {
  const lines = String(content || '').split(/\r?\n/);
  const variants = [];
  const segments = [];
  const mediaUris = [];
  let isMaster = false;
  let endList = false;
  let mediaSequenceBig = 0n;
  let targetDuration = null;
  let totalDuration = 0;
  let currentKey = null;
  let initMap = null;
  let pendingInf = null;
  let pendingStreamInf = null;
  let hasSeparateAudio = false;
  let hasSegmentByteRange = false;
  let hasUnsupportedKey = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith('#EXT-X-MEDIA:')) {
      const attrs = parseM3u8Attributes(line.slice('#EXT-X-MEDIA:'.length));
      if (attrs.URI) {
        const resolvedMediaUri = new URL(attrs.URI, baseUrl).toString();
        mediaUris.push(resolvedMediaUri);
        if (attrs.TYPE === 'AUDIO') {
          hasSeparateAudio = true;
        }
      }
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      hasSegmentByteRange = true;
    } else if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      const td = parseFloat(line.slice('#EXT-X-TARGETDURATION:'.length));
      if (Number.isFinite(td) && td >= 0) targetDuration = td;
    } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
      isMaster = true;
      pendingStreamInf = parseM3u8Attributes(line.slice('#EXT-X-STREAM-INF:'.length));
    } else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      const rawSeq = line.slice('#EXT-X-MEDIA-SEQUENCE:'.length).trim();
      if (/^\d+$/.test(rawSeq)) {
        mediaSequenceBig = BigInt(rawSeq);
      } else {
        const parsedSeq = parseInt(rawSeq, 10) || 0;
        mediaSequenceBig = BigInt(Math.max(0, parsedSeq));
      }
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseM3u8Attributes(line.slice('#EXT-X-KEY:'.length));
      const method = (attrs.METHOD || 'NONE').toUpperCase();
      if (method === 'NONE') {
        currentKey = null;
      } else {
        if (method !== 'AES-128') {
          hasUnsupportedKey = true;
        }
        currentKey = {
          method,
          uri: attrs.URI ? new URL(attrs.URI, baseUrl).toString() : null,
          iv: attrs.IV || null
        };
      }
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseM3u8Attributes(line.slice('#EXT-X-MAP:'.length));
      if (attrs.URI) {
        initMap = {
          uri: new URL(attrs.URI, baseUrl).toString(),
          byteRange: attrs.BYTERANGE || null
        };
      }
    } else if (line.startsWith('#EXTINF:')) {
      const durPart = line.slice('#EXTINF:'.length).split(',')[0];
      pendingInf = parseFloat(durPart) || 0;
    } else if (line === '#EXT-X-ENDLIST') {
      endList = true;
    } else if (!line.startsWith('#')) {
      const resolved = new URL(line, baseUrl).toString();
      if (pendingStreamInf) {
        const resStr = pendingStreamInf.RESOLUTION || '';
        const resMatch = resStr.match(/(\d+)x(\d+)/);
        const width = resMatch ? parseInt(resMatch[1], 10) : null;
        const height = resMatch ? parseInt(resMatch[2], 10) : null;
        const bandwidth = parseInt(pendingStreamInf.BANDWIDTH || pendingStreamInf['AVERAGE-BANDWIDTH'] || '0', 10) || 0;
        const fps = pendingStreamInf['FRAME-RATE'] ? Math.round(parseFloat(pendingStreamInf['FRAME-RATE'])) : null;
        variants.push({
          url: resolved,
          width,
          height,
          resolution: resStr || (height ? `${height}p` : 'Otomatik'),
          bandwidth,
          fps,
          codecs: pendingStreamInf.CODECS || null,
          name: pendingStreamInf.NAME || (height ? `${height}p` : null)
        });
        pendingStreamInf = null;
      } else if (pendingInf !== null) {
        totalDuration += pendingInf;
        const seqBig = mediaSequenceBig + BigInt(segments.length);
        segments.push({
          index: segments.length,
          sequence: seqBig <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(seqBig) : seqBig,
          sequenceId: seqBig.toString(),
          duration: pendingInf,
          url: resolved,
          key: currentKey ? { ...currentKey } : null,
          initMap: initMap ? { ...initMap } : null
        });
        pendingInf = null;
      }
    }
  }

  return {
    isMaster,
    endList,
    hasSeparateAudio,
    hasByteRange: hasSegmentByteRange,
    hasUnsupportedKey,
    mediaSequence: mediaSequenceBig <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(mediaSequenceBig) : mediaSequenceBig.toString(),
    mediaSequenceId: mediaSequenceBig.toString(),
    targetDuration,
    totalDuration,
    mediaUris,
    variants,
    segments
  };
}

async function validateHlsPlaylistUrls(parsedPlaylist, ssrfOptions = {}) {
  if (!parsedPlaylist) return;
  const urlsToCheck = new Set();
  for (const v of parsedPlaylist.variants || []) {
    if (v?.url) urlsToCheck.add(v.url);
  }
  for (const u of parsedPlaylist.mediaUris || []) {
    if (u) urlsToCheck.add(u);
  }
  for (const seg of parsedPlaylist.segments || []) {
    if (seg?.url) urlsToCheck.add(seg.url);
    if (seg?.key?.uri) urlsToCheck.add(seg.key.uri);
    if (seg?.initMap?.uri) urlsToCheck.add(seg.initMap.uri);
  }

  const checkedHosts = new Set();
  for (const targetUrl of urlsToCheck) {
    let hostKey = targetUrl;
    try {
      const u = new URL(targetUrl);
      const proto = u.protocol.toLowerCase();
      if (proto !== 'http:' && proto !== 'https:') {
        throw makeSsrfError(`HLS içinde desteklenmeyen URL protokolü engellendi: ${proto}`);
      }
      hostKey = `${proto}//${u.hostname.toLowerCase()}`;
    } catch (err) {
      if (err?.isSsrfBlocked) throw err;
    }
    if (checkedHosts.has(hostKey)) continue;
    checkedHosts.add(hostKey);
    await assertPublicHttpTarget(targetUrl, ssrfOptions);
  }
}

async function validateYtDlpExtractedUrls(info, ssrfOptions = {}) {
  if (!info || typeof info !== 'object' || shouldAllowPrivateNetwork(ssrfOptions)) return;
  const urls = new Set();
  for (const field of ['url', 'webpage_url', 'manifest_url']) {
    if (typeof info[field] === 'string' && /^https?:/i.test(info[field])) {
      urls.add(info[field]);
    }
  }
  for (const list of [info.formats, info.requested_formats]) {
    if (!Array.isArray(list)) continue;
    for (const f of list) {
      if (!f || typeof f !== 'object') continue;
      if (typeof f.url === 'string' && /^https?:/i.test(f.url)) urls.add(f.url);
      if (typeof f.manifest_url === 'string' && /^https?:/i.test(f.manifest_url)) urls.add(f.manifest_url);
    }
  }
  const checkedHosts = new Set();
  for (const uStr of urls) {
    let hostKey = uStr;
    try {
      const u = new URL(uStr);
      hostKey = `${u.protocol.toLowerCase()}//${u.hostname.toLowerCase()}`;
    } catch {}
    if (checkedHosts.has(hostKey)) continue;
    checkedHosts.add(hostKey);
    await assertPublicHttpTarget(uStr, ssrfOptions);
  }
}

function deriveTitleFromUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const parts = parsed.pathname.split('/').filter(Boolean);
    const last = parts[parts.length - 1] || parsed.hostname;
    const stripped = last.replace(/\.(m3u8|mpd)$/i, '');
    if (stripped && !/^(index|master|playlist|manifest)$/i.test(stripped)) {
      return decodeURIComponent(stripped);
    }
    if (parts.length >= 2) {
      return decodeURIComponent(parts[parts.length - 2]);
    }
    return `HLS Video (${parsed.hostname})`;
  } catch {
    return 'HLS Video';
  }
}

function qualityBadgeForHeight(height, fps) {
  const fpsTag = fps && fps >= 50 ? `${fps}` : '';
  if (height >= 2160) return `2160p${fpsTag} 4K Ultra HD (MP4)`;
  if (height >= 1440) return `1440p${fpsTag} 2K QHD (MP4)`;
  if (height >= 1080) return `1080p${fpsTag} Full HD (MP4)`;
  if (height >= 720) return `720p${fpsTag} HD (MP4)`;
  if (height >= 480) return `480p SD (MP4)`;
  if (height >= 360) return `360p (MP4)`;
  return `${height}p (MP4)`;
}

async function probeHlsUrl(url, headers = {}, proxyUrl = '', options = {}) {
  const initialOrigin = getNormalizedOrigin(url);
  const signal = options.signal || null;
  const ssrfOpts = {
    isAutoProbe: options.isAutoProbe,
    allowPrivateNetwork: options.allowPrivateNetwork,
    dnsLookup: options.dnsLookup,
    dnsLookupCb: options.dnsLookupCb
  };

  const res = await requestBuffer(url, {
    headers,
    timeoutMs: 12000,
    proxyUrl,
    initialOrigin,
    signal,
    ...ssrfOpts
  });
  const text = res.buffer.toString('utf8');
  if (!text.includes('#EXTM3U')) {
    throw new Error('Geçerli M3U8 oynatma listesi değil');
  }

  const parsed = parseHlsPlaylist(text, res.finalUrl);
  await validateHlsPlaylistUrls(parsed, ssrfOpts);

  let duration = parsed.totalDuration > 0 ? Math.round(parsed.totalDuration) : null;
  let masterSubEndList = null;
  const qualities = [];

  if (parsed.isMaster && parsed.variants.length > 0) {
    const sorted = [...parsed.variants].sort((a, b) => (b.height || 0) - (a.height || 0) || b.bandwidth - a.bandwidth);

    // Quick sample of top variant to get duration, live status & validate nested sub-playlist URLs
    if (!duration || !shouldAllowPrivateNetwork(ssrfOpts)) {
      try {
        const subUrl = sorted[0].url;
        const sub = await requestBuffer(subUrl, {
          headers: scopeHeadersForOrigin(headers, initialOrigin, subUrl),
          timeoutMs: 6000,
          proxyUrl,
          initialOrigin,
          signal,
          ...ssrfOpts
        });
        const subParsed = parseHlsPlaylist(sub.buffer.toString('utf8'), sub.finalUrl);
        await validateHlsPlaylistUrls(subParsed, ssrfOpts);
        masterSubEndList = Boolean(subParsed.endList);
        if (!duration && subParsed.totalDuration > 0) {
          duration = Math.round(subParsed.totalDuration);
        }
      } catch (subErr) {
        if (subErr && (subErr.isSsrfBlocked || subErr.isProxyError)) {
          throw subErr;
        }
        // ignore non-security duration probe error
      }
    }

    qualities.push({
      id: 'best',
      formatId: 'best',
      label: 'En Yüksek Kalite (Otomatik)',
      resolution: sorted[0].height ? `${sorted[0].height}p` : 'Otomatik',
      height: sorted[0].height || null,
      fps: sorted[0].fps || null,
      ext: 'mp4',
      vcodec: sorted[0].codecs || 'h264',
      acodec: 'aac',
      filesize: duration && sorted[0].bandwidth ? Math.round((sorted[0].bandwidth / 8) * duration) : null,
      estimatedSize: duration && sorted[0].bandwidth ? Math.round((sorted[0].bandwidth / 8) * duration) : null,
      audioOnly: false,
      isAudioOnly: false,
      needsMux: false,
      variantUrl: sorted[0].url
    });

    const seenHeights = new Set();
    for (const v of sorted) {
      const h = v.height || 0;
      const key = h ? `${h}p` : v.url;
      if (seenHeights.has(key)) continue;
      seenHeights.add(key);

      const estBytes = duration && v.bandwidth ? Math.round((v.bandwidth / 8) * duration) : null;
      qualities.push({
        id: h ? `${h}p` : `variant_${qualities.length}`,
        formatId: h ? `${h}p` : `variant_${qualities.length}`,
        label: h ? qualityBadgeForHeight(h, v.fps) : (v.name || 'Akış'),
        resolution: v.resolution,
        height: h || null,
        fps: v.fps || null,
        ext: 'mp4',
        vcodec: v.codecs || 'h264',
        acodec: 'aac',
        filesize: estBytes,
        estimatedSize: estBytes,
        audioOnly: false,
        isAudioOnly: false,
        needsMux: false,
        variantUrl: v.url
      });
    }
  } else {
    qualities.push({
      id: 'best',
      formatId: 'best',
      label: 'En Yüksek Kalite (Otomatik)',
      resolution: 'Otomatik',
      height: null,
      fps: null,
      ext: 'mp4',
      vcodec: 'h264',
      acodec: 'aac',
      filesize: null,
      estimatedSize: null,
      audioOnly: false,
      isAudioOnly: false,
      needsMux: false,
      variantUrl: res.finalUrl
    });
  }

  qualities.push(
    {
      id: 'audio-mp3',
      formatId: 'audio-mp3',
      label: 'Sadece Ses (MP3 - 320kbps)',
      resolution: 'Audio',
      height: null,
      fps: null,
      ext: 'mp3',
      vcodec: 'none',
      acodec: 'mp3',
      filesize: duration ? Math.round((320 * 1000 / 8) * duration) : null,
      estimatedSize: duration ? Math.round((320 * 1000 / 8) * duration) : null,
      audioOnly: true,
      isAudioOnly: true,
      needsMux: true
    },
    {
      id: 'audio-m4a',
      formatId: 'audio-m4a',
      label: 'Sadece Ses (M4A)',
      resolution: 'Audio',
      height: null,
      fps: null,
      ext: 'm4a',
      vcodec: 'none',
      acodec: 'aac',
      filesize: duration ? Math.round((128 * 1000 / 8) * duration) : null,
      estimatedSize: duration ? Math.round((128 * 1000 / 8) * duration) : null,
      audioOnly: true,
      isAudioOnly: true,
      needsMux: true
    }
  );

  return {
    ok: true,
    type: 'media',
    isMedia: true,
    url,
    webpageUrl: headers.Referer || url,
    title: deriveTitleFromUrl(url),
    thumbnail: null,
    duration,
    uploader: new URL(url).hostname,
    extractor: 'hls-native',
    isLive: parsed.isMaster ? (masterSubEndList === false) : !parsed.endList,
    isPlaylist: false,
    category: 'Video',
    categoryId: 'video',
    qualities,
    formats: qualities
  };
}

// ---------------------------------------------------------------------------
// Format Normalization for yt-dlp JSON
// ---------------------------------------------------------------------------

function estimateFormatBytes(f, durationSec) {
  if (!f) return { bytes: null, exact: false };
  if (typeof f.filesize === 'number' && f.filesize > 0) {
    return { bytes: f.filesize, exact: true };
  }
  if (typeof f.filesize_approx === 'number' && f.filesize_approx > 0) {
    return { bytes: f.filesize_approx, exact: false };
  }
  if (typeof f.tbr === 'number' && f.tbr > 0 && typeof durationSec === 'number' && durationSec > 0) {
    return { bytes: Math.round((f.tbr * 1000 / 8) * durationSec), exact: false };
  }
  return { bytes: null, exact: false };
}

function normalizeYtDlpFormats(info) {
  const rawFormats = Array.isArray(info.formats) ? info.formats : [];
  const duration = typeof info.duration === 'number' ? info.duration : null;

  const videoOnly = [];
  const audioOnly = [];
  const progressive = [];

  for (const f of rawFormats) {
    if (!f || !f.format_id) continue;
    const hasVideo = f.vcodec && f.vcodec !== 'none';
    const hasAudio = f.acodec && f.acodec !== 'none';
    if (hasVideo && !hasAudio) videoOnly.push(f);
    else if (!hasVideo && hasAudio) audioOnly.push(f);
    else if (hasVideo && hasAudio) progressive.push(f);
  }

  const sortAudio = (a, b) => {
    const aDirect = !/m3u8/i.test(a.protocol || '') ? 1 : 0;
    const bDirect = !/m3u8/i.test(b.protocol || '') ? 1 : 0;
    if (aDirect !== bDirect) return bDirect - aDirect;
    return (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0);
  };
  const m4aAudios = audioOnly.filter((a) => a.ext === 'm4a' || String(a.acodec || '').startsWith('mp4a')).sort(sortAudio);
  const anyAudios = [...audioOnly].sort(sortAudio);
  const bestM4a = m4aAudios[0] || null;
  const bestAudio = bestM4a || anyAudios[0] || null;
  const bestAudioBytes = bestAudio ? estimateFormatBytes(bestAudio, duration).bytes : null;

  const allVideo = [...videoOnly, ...progressive];
  const compareVideoLikeDownload = (a, b, includeHeight = false) => {
    const aDirect = !/m3u8/i.test(a.protocol || '') ? 1 : 0;
    const bDirect = !/m3u8/i.test(b.protocol || '') ? 1 : 0;
    if (aDirect !== bDirect) return bDirect - aDirect;
    if (includeHeight && (b.height || 0) !== (a.height || 0)) return (b.height || 0) - (a.height || 0);
    const aMp4 = a.ext === 'mp4' ? 1 : 0;
    const bMp4 = b.ext === 'mp4' ? 1 : 0;
    if (aMp4 !== bMp4) return bMp4 - aMp4;
    if ((b.fps || 0) !== (a.fps || 0)) return (b.fps || 0) - (a.fps || 0);
    return (b.tbr || b.vbr || 0) - (a.tbr || a.vbr || 0);
  };
  const tiers = [
    { id: '2160p', minH: 2000, maxH: 2500 },
    { id: '1440p', minH: 1300, maxH: 1999 },
    { id: '1080p', minH: 1000, maxH: 1299 },
    { id: '720p', minH: 680, maxH: 999 },
    { id: '480p', minH: 440, maxH: 679 },
    { id: '360p', minH: 300, maxH: 439 },
    { id: '240p', minH: 180, maxH: 299 }
  ];

  const pickBestForTier = (minH, maxH) => {
    const candidates = allVideo.filter((f) => {
      const h = Number(f.height || 0);
      return h >= minH && h <= maxH;
    });
    if (candidates.length === 0) return null;

    candidates.sort((a, b) => compareVideoLikeDownload(a, b, false));
    return candidates[0];
  };

  const qualities = [];

  // Determine highest available for "best" estimate (matching actual download format preference)
  const highestVideo = [...allVideo].sort((a, b) => compareVideoLikeDownload(a, b, true))[0] || null;
  const highestVideoBytes = highestVideo ? estimateFormatBytes(highestVideo, duration).bytes : null;
  const highestIsProgressive = highestVideo && highestVideo.acodec && highestVideo.acodec !== 'none';
  const bestTotalBytes = highestVideoBytes
    ? highestVideoBytes + (!highestIsProgressive && bestAudioBytes ? bestAudioBytes : 0)
    : null;

  qualities.push({
    id: 'best',
    formatId: 'best',
    label: 'En Yüksek Kalite (Otomatik)',
    resolution: highestVideo?.height ? `${highestVideo.height}p` : 'Otomatik',
    height: highestVideo?.height || null,
    fps: highestVideo?.fps ? Math.round(highestVideo.fps) : null,
    ext: 'mp4',
    vcodec: highestVideo?.vcodec || null,
    acodec: bestAudio?.acodec || highestVideo?.acodec || null,
    filesize: bestTotalBytes,
    estimatedSize: bestTotalBytes,
    audioOnly: false,
    isAudioOnly: false,
    needsMux: !highestIsProgressive,
    selector: 'bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b/best'
  });

  for (const tier of tiers) {
    const picked = pickBestForTier(tier.minH, tier.maxH);
    if (!picked) continue;
    const isProg = picked.acodec && picked.acodec !== 'none';
    const vBytes = estimateFormatBytes(picked, duration).bytes;
    const totalBytes = vBytes
      ? vBytes + (!isProg && bestAudioBytes ? bestAudioBytes : 0)
      : null;

    const h = picked.height || parseInt(tier.id, 10);
    const fps = picked.fps ? Math.round(picked.fps) : null;
    qualities.push({
      id: tier.id,
      formatId: picked.format_id,
      label: qualityBadgeForHeight(h, fps),
      resolution: `${h}p`,
      height: h,
      fps,
      ext: 'mp4',
      vcodec: picked.vcodec || null,
      acodec: isProg ? picked.acodec : (bestAudio?.acodec || 'aac'),
      filesize: totalBytes,
      estimatedSize: totalBytes,
      audioOnly: false,
      isAudioOnly: false,
      needsMux: !isProg,
      selector: isProg
        ? `${picked.format_id}`
        : `${picked.format_id}+${bestM4a ? bestM4a.format_id : 'ba[ext=m4a]'}/${picked.format_id}+ba/bv*[height<=${h}]+ba`
    });
  }

  // Audio-only presets
  const mp3Est = duration ? Math.round((320 * 1000 / 8) * duration) : null;
  const m4aEst = bestM4a ? estimateFormatBytes(bestM4a, duration).bytes : (duration ? Math.round((128 * 1000 / 8) * duration) : null);

  qualities.push(
    {
      id: 'audio-mp3',
      formatId: 'audio-mp3',
      label: 'Sadece Ses (MP3 - 320kbps)',
      resolution: 'Audio',
      height: null,
      fps: null,
      ext: 'mp3',
      vcodec: 'none',
      acodec: 'mp3',
      filesize: mp3Est,
      estimatedSize: mp3Est,
      audioOnly: true,
      isAudioOnly: true,
      needsMux: true,
      selector: 'ba/b'
    },
    {
      id: 'audio-m4a',
      formatId: 'audio-m4a',
      label: 'Sadece Ses (M4A)',
      resolution: 'Audio',
      height: null,
      fps: null,
      ext: 'm4a',
      vcodec: 'none',
      acodec: 'aac',
      filesize: m4aEst,
      estimatedSize: m4aEst,
      audioOnly: true,
      isAudioOnly: true,
      needsMux: true,
      selector: 'ba[ext=m4a]/ba/b'
    }
  );

  return qualities;
}

// ---------------------------------------------------------------------------
// Public Probe API
// ---------------------------------------------------------------------------

function buildProbeResponseFromInfo(url, info) {
  const qualities = normalizeYtDlpFormats(info);
  const hasDirectFastPath = Array.isArray(info?.formats) && info.formats.some(
    (f) => f && f.url && /^https?:/i.test(f.url) && !/m3u8/i.test(f.protocol || '')
  );
  return {
    ok: true,
    type: 'media',
    isMedia: true,
    url,
    webpageUrl: info.webpage_url || url,
    title: info.title || deriveTitleFromUrl(url),
    thumbnail: info.thumbnail || (Array.isArray(info.thumbnails) && info.thumbnails.length
      ? info.thumbnails[info.thumbnails.length - 1].url
      : null),
    duration: typeof info.duration === 'number' ? Math.round(info.duration) : null,
    uploader: info.uploader || info.channel || info.uploader_id || null,
    extractor: info.extractor_key || info.extractor || 'yt-dlp',
    isLive: Boolean(info.is_live),
    isPlaylist: info._type === 'playlist',
    hasDirectFastPath,
    category: 'Video',
    categoryId: 'video',
    sponsorSegments: Array.isArray(info._sponsorSegments) ? info._sponsorSegments : [],
    qualities,
    formats: qualities
  };
}

/**
 * Lightweight background prewarmer for media URLs:
 * warms DNS, keep-alive TLS sockets, and the LRU probe/stream-URL cache before the user clicks 'İndir'.
 */
function prewarmMediaUrl(url, options = {}) {
  if (!url || typeof url !== 'string') return Promise.resolve({ ok: false });
  return probeMediaUrl(url, {
    ...options,
    isAutoProbe: options.isAutoProbe !== undefined ? options.isAutoProbe : false
  }).catch(() => ({ ok: false }));
}

function hasDirectMediaExtension(rawUrl) {
  try {
    const pathname = new URL(rawUrl).pathname.toLowerCase();
    return /\.(mp4|mkv|webm|mov|avi|flv|m4v|mp3|m4a|aac|opus|flac|ogg|wav)$/i.test(pathname);
  } catch {
    return false;
  }
}

async function fastProbeYouTube(rawUrl, proxyUrl = '', timeoutMs = 3500, ssrfOptions = {}) {
  const videoId = extractYouTubeVideoId(rawUrl);
  if (!videoId) return null;

  const clientProfiles = [
    {
      ua: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
      clientNameHeader: '5',
      clientVersionHeader: '20.10.4',
      body: {
        videoId,
        context: {
          client: {
            clientName: 'IOS',
            clientVersion: '20.10.4',
            deviceMake: 'Apple',
            deviceModel: 'iPhone16,2',
            osName: 'iPhone',
            osVersion: '18.3.2.22D82',
            hl: 'en',
            gl: 'US'
          }
        },
        contentCheckOk: true,
        racyCheckOk: true
      }
    },
    {
      ua: 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 14; en_US; Quest 3; Build/UP1A.231005.007) gzip',
      clientNameHeader: '28',
      clientVersionHeader: '1.60.19',
      body: {
        videoId,
        context: {
          client: {
            clientName: 'ANDROID_VR',
            clientVersion: '1.60.19',
            androidSdkVersion: 34,
            hl: 'en',
            gl: 'US'
          }
        },
        contentCheckOk: true,
        racyCheckOk: true
      }
    }
  ];

  for (const profile of clientProfiles) {
    try {
      const res = await requestBuffer('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
        method: 'POST',
        timeoutMs,
        proxyUrl,
        signal: ssrfOptions.signal || null,
        isAutoProbe: ssrfOptions.isAutoProbe,
        allowPrivateNetwork: ssrfOptions.allowPrivateNetwork,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': profile.ua,
          'X-YouTube-Client-Name': profile.clientNameHeader,
          'X-YouTube-Client-Version': profile.clientVersionHeader,
          'Accept-Encoding': 'identity'
        },
        body: JSON.stringify(profile.body)
      });

      const data = JSON.parse(res.buffer.toString('utf8'));
      if (data?.playabilityStatus?.status !== 'OK') continue;

      const details = data.videoDetails || {};
      const streaming = data.streamingData || {};
      const rawList = [
        ...(Array.isArray(streaming.formats) ? streaming.formats.map((f) => ({ ...f, _isProg: true })) : []),
        ...(Array.isArray(streaming.adaptiveFormats) ? streaming.adaptiveFormats.map((f) => ({ ...f, _isProg: false })) : [])
      ];
      if (rawList.length === 0) continue;

      const durationSec = Number(details.lengthSeconds || 0) || null;
      const formats = [];
      for (const f of rawList) {
        if (!f || !f.url || !f.itag) continue;
        const mimeRaw = String(f.mimeType || '');
        const [mimeBase, codecPart] = mimeRaw.split(';');
        const mimeLower = (mimeBase || '').trim().toLowerCase();
        const codecsMatch = codecPart && codecPart.match(/codecs="([^"]+)"/i);
        const codecs = codecsMatch ? codecsMatch[1].split(',').map((s) => s.trim()) : [];

        const isAudioOnly = mimeLower.startsWith('audio/');
        const isVideoOnly = !f._isProg && mimeLower.startsWith('video/');
        let ext = 'mp4';
        if (mimeLower.includes('webm')) ext = 'webm';
        else if (mimeLower === 'audio/mp4') ext = 'm4a';

        let vcodec = 'none';
        let acodec = 'none';
        if (isAudioOnly) {
          acodec = codecs[0] || (ext === 'm4a' ? 'mp4a.40.2' : 'opus');
        } else if (isVideoOnly) {
          vcodec = codecs[0] || (ext === 'mp4' ? 'avc1' : 'vp9');
        } else {
          vcodec = codecs[0] || 'avc1';
          acodec = codecs[1] || 'mp4a.40.2';
        }

        const contentLength = Number(f.contentLength || 0) || null;
        const bitrateBps = Number(f.averageBitrate || f.bitrate || 0) || null;
        const tbr = bitrateBps ? Math.round(bitrateBps / 1000) : null;

        formats.push({
          format_id: String(f.itag),
          url: f.url,
          ext,
          vcodec,
          acodec,
          height: f.height ? Number(f.height) : null,
          width: f.width ? Number(f.width) : null,
          fps: f.fps ? Number(f.fps) : null,
          tbr,
          abr: isAudioOnly ? tbr : null,
          vbr: !isAudioOnly ? tbr : null,
          filesize: contentLength,
          filesize_approx: !contentLength && tbr && durationSec ? Math.round((tbr * 1000 / 8) * durationSec) : null,
          http_headers: {
            'User-Agent': profile.ua
          }
        });
      }

      if (formats.length === 0) continue;

      const thumbs = Array.isArray(details.thumbnail?.thumbnails) ? details.thumbnail.thumbnails : [];
      return {
        id: details.videoId || videoId,
        webpage_url: `https://www.youtube.com/watch?v=${videoId}`,
        title: details.title || null,
        duration: durationSec,
        uploader: details.author || null,
        thumbnail: thumbs.length ? thumbs[thumbs.length - 1].url : null,
        thumbnails: thumbs,
        extractor: 'youtube',
        extractor_key: 'Youtube',
        is_live: Boolean(details.isLiveContent && !durationSec),
        _type: 'video',
        _isFastProbe: true,
        formats
      };
    } catch {
      // Try next Innertube profile
    }
  }
  return null;
}

async function probeMediaUrl(url, headersOrOptions = {}) {
  if (!url || typeof url !== 'string') {
    throw new Error('Geçersiz medya URL');
  }

  const opts = headersOrOptions && typeof headersOrOptions === 'object' ? headersOrOptions : {};
  const headers = normalizeHeaders(opts);
  const cookiesArr = extractCookiesArray(opts) || [];
  const cookiesCount = cookiesArr.length;
  const proxyUrl = resolveEffectiveProxyUrl(opts.proxyUrl !== undefined ? opts.proxyUrl : undefined);
  if (proxyUrl) {
    parseProxyUrl(proxyUrl);
  }

  const isAutoProbe = Boolean(opts.isAutoProbe || opts.autoProbe);
  const allowPrivateNetwork = shouldAllowPrivateNetwork(opts);
  const ssrfOpts = {
    isAutoProbe,
    allowPrivateNetwork,
    dnsLookup: opts.dnsLookup,
    dnsLookupCb: opts.dnsLookupCb
  };
  const cacheOpts = {
    headers,
    cookiesDigest: buildCookiesDigest(cookiesArr),
    allowPrivate: allowPrivateNetwork
  };

  // Synchronous literal/label SSRF check before touching any cache
  let parsedInitial;
  try {
    parsedInitial = new URL(url);
  } catch {
    throw new Error(`Geçersiz medya URL: ${url}`);
  }
  const initProto = parsedInitial.protocol.toLowerCase();
  if (initProto !== 'http:' && initProto !== 'https:') {
    throw makeSsrfError(`Desteklenmeyen medya URL protokolü engellendi: ${initProto}`);
  }
  if (!allowPrivateNetwork) {
    const cleanHost = parsedInitial.hostname.replace(/^\[|\]$/g, '');
    if (isPrivateHostnameLabel(cleanHost)) {
      throw makeSsrfError(`Özel ağ/yerel alan adı hedefi engellendi: ${cleanHost}`);
    }
    if (net.isIP(cleanHost) && isPrivateOrReservedIp(cleanHost)) {
      throw makeSsrfError(`Özel ağ/loopback/link-local IP hedefi engellendi: ${cleanHost}`);
    }
  }

  // Fast path: return LRU-cached probe info in <5ms without spawning yt-dlp or network calls
  if (!opts.bypassCache) {
    const cachedInfo = getCachedYtInfo(url, cookiesCount, proxyUrl, cacheOpts);
    if (cachedInfo) {
      return buildProbeResponseFromInfo(url, cachedInfo);
    }
    const cachedHls = getCachedHlsProbe(url, cookiesCount, proxyUrl, cacheOpts);
    if (cachedHls) {
      return { ...cachedHls };
    }
  }

  if (opts.signal && opts.signal.aborted) {
    throw new Error('Medya analizi iptal edildi.');
  }

  // Deduplicate concurrent probes with refcounted AbortController so one caller aborting
  // never kills another concurrent caller's in-flight probe.
  const inflightKey = buildInfoCacheKey(url, cookiesCount, proxyUrl, cacheOpts);
  let entry = !opts.bypassCache ? _inflightProbes.get(inflightKey) : null;

  if (!entry) {
    const internalAc = new AbortController();
    const internalSignal = internalAc.signal;
    const waiters = new Set();

    const executeProbe = async () => {
      if (internalSignal.aborted) {
        throw new Error('Medya analizi iptal edildi.');
      }
      await assertPublicHttpTarget(url, ssrfOpts);
      if (internalSignal.aborted) {
        throw new Error('Medya analizi iptal edildi.');
      }

      const probeOptsWithSignal = { ...ssrfOpts, signal: internalSignal };

      // Fast path: Native HLS (.m3u8 or disguised #EXTM3U playlists like /hls/.../sublist.txt)
      // Skip extra HTTP peek round-trip for known video hosting platforms (YouTube/TikTok/etc.)
      if (isHlsUrl(url) || (!isKnownMediaHost(url) && !hasDirectMediaExtension(url) && await peekHlsSignature(url, headers, proxyUrl, probeOptsWithSignal))) {
        if (internalSignal.aborted) {
          throw new Error('Medya analizi iptal edildi.');
        }
        try {
          const hlsResult = await probeHlsUrl(url, headers, proxyUrl, probeOptsWithSignal);
          if (hlsResult && typeof hlsResult === 'object') {
            setCachedHlsProbe(url, cookiesCount, hlsResult, proxyUrl, cacheOpts);
          }
          return hlsResult;
        } catch (hlsErr) {
          if (internalSignal.aborted || (hlsErr && (hlsErr.isSsrfBlocked || hlsErr.isProxyError))) {
            throw hlsErr;
          }
          // Fall through to yt-dlp only if native HLS fetch/parse hit an exotic non-SSRF wrapper
        }
      }

      const isYouTube = /(?:youtube\.com|youtu\.be)/i.test(url);
      const ytVideoId = isYouTube ? extractYouTubeVideoId(url) : null;
      const sponsorPromise = ytVideoId
        ? fetchSponsorBlockSegmentsDetailed(ytVideoId, proxyUrl, 500, ssrfOpts)
        : Promise.resolve({ status: 'not_found', segments: [] });

      // Ultra-fast YouTube Innertube probe (~250-400ms vs 4-5s yt-dlp.exe cold start)
      if (isYouTube && ytVideoId) {
        const fastInfo = await fastProbeYouTube(url, proxyUrl, 3500, probeOptsWithSignal);
        if (internalSignal.aborted) {
          throw new Error('Medya analizi iptal edildi.');
        }
        if (fastInfo && !fastInfo.is_live) {
          const sponsorRace = await Promise.race([
            sponsorPromise,
            new Promise((r) => setTimeout(() => r({ status: 'timeout', segments: [] }), 250))
          ]);
          fastInfo._sponsorStatus = sponsorRace.status;
          fastInfo._sponsorSegments = Array.isArray(sponsorRace.segments) ? sponsorRace.segments : [];
          setCachedYtInfo(url, cookiesCount, fastInfo, proxyUrl, cacheOpts);
          // Background pre-warm TCP+TLS keep-alive socket to the resolved googlevideo.com edge host
          // so clicking "İndir" skips DNS+TCP+TLS handshake (~150ms instant TTFB win).
          try {
            const warmHosts = new Set();
            for (const fmt of fastInfo.formats || []) {
              if (!fmt || typeof fmt.url !== 'string') continue;
              const h = new URL(fmt.url).origin;
              if (warmHosts.has(h)) continue;
              warmHosts.add(h);
              requestBuffer(fmt.url, {
                headers: { ...(fmt.http_headers || {}), Range: 'bytes=0-0' },
                timeoutMs: 2500,
                maxBytes: 64,
                proxyUrl,
                ...ssrfOpts
              }).catch(() => {});
              if (warmHosts.size >= 2) break;
            }
          } catch {}
          return buildProbeResponseFromInfo(url, fastInfo);
        }
      }

      await awaitPendingYtDlpUpdate();
      if (internalSignal.aborted) {
        throw new Error('Medya analizi iptal edildi.');
      }

      const binStatus = await ensureBinaries({ autoInstall: true });
      if (internalSignal.aborted) {
        throw new Error('Medya analizi iptal edildi.');
      }
      if (!binStatus.ytDlpReady) {
        throw new Error('yt-dlp.exe bulunamadı veya indirilemedi.');
      }

      const tempCookieFile = writeTempCookieFile(cookiesArr, url, headers.Cookie || '');

      const runProbeAttempt = (extraArgs = [], useCookies = true, includeEjsRemote = false) => new Promise((resolve, reject) => {
        if (internalSignal.aborted) {
          return reject(new Error('Medya analizi iptal edildi.'));
        }
        const args = [
          '--dump-single-json',
          '--no-playlist',
          '--no-warnings',
          '--skip-download',
          '--no-colors',
          '--no-cache-dir',
          '--socket-timeout', '8',
          '--retries', '1',
          '--extractor-retries', '1',
          '--legacy-server-connect',
          '--force-ipv4',
          '--js-runtimes', `node:${process.execPath}`,
          ...(proxyUrl ? ['--proxy', proxyUrl] : []),
          ...(includeEjsRemote ? ['--remote-components', 'ejs:github'] : []),
          ...extraArgs
        ];
        appendHeaderArgs(args, useCookies ? headers : {}, useCookies ? tempCookieFile : null);
        args.push(url);

        const spawnArgs = [...(binStatus.ytDlpPrefixArgs || []), ...args];
        const proc = spawn(binStatus.ytDlpCmd, spawnArgs, {
          shell: false,
          windowsHide: true,
          env: ytDlpSpawnEnv()
        });
        activeYtDlpProcesses.add(proc);

        let stdout = '';
        let stderr = '';
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          internalSignal.removeEventListener('abort', onAbort);
          killProcessTree(proc);
          reject(new Error('Medya analizi zaman aşımına uğradı (20s).'));
        }, 20000);

        const onAbort = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          killProcessTree(proc);
          reject(new Error('Medya analizi iptal edildi.'));
        };
        internalSignal.addEventListener('abort', onAbort, { once: true });

        proc.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
        proc.stderr.on('data', (chunk) => { stderr = (stderr + chunk.toString('utf8')).slice(-8192); });
        proc.on('error', (err) => {
          clearTimeout(timer);
          internalSignal.removeEventListener('abort', onAbort);
          activeYtDlpProcesses.delete(proc);
          if (settled) return;
          settled = true;
          reject(err);
        });
        proc.on('close', (code) => {
          clearTimeout(timer);
          internalSignal.removeEventListener('abort', onAbort);
          activeYtDlpProcesses.delete(proc);
          if (settled) return;
          settled = true;
          if (code !== 0) {
            return reject(new Error(stderr.trim() || `yt-dlp exit code ${code}`));
          }
          resolve(stdout.trim());
        });
      });

      try {
        let output;
        if (isYouTube) {
          try {
            output = await runProbeAttempt(['--extractor-args', 'youtube:player_client=web_embedded,android_vr'], false, false);
          } catch (ytErr) {
            if (internalSignal.aborted) throw ytErr;
            output = await runProbeAttempt([], cookiesCount > 0, true);
          }
        } else {
          try {
            output = await runProbeAttempt([], true, true);
          } catch (probeErr) {
            if (internalSignal.aborted) throw probeErr;
            if (tempCookieFile || headers.Cookie || headers['User-Agent']) {
              output = await runProbeAttempt([], false, true);
            } else {
              throw probeErr;
            }
          }
        }

        const jsonLine = output.split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));
        if (!jsonLine) {
          throw new Error('yt-dlp geçerli JSON çıktısı döndürmedi.');
        }

        const info = JSON.parse(jsonLine);
        await validateYtDlpExtractedUrls(info, ssrfOpts);
        const spRes = await sponsorPromise;
        info._sponsorStatus = spRes.status;
        info._sponsorSegments = Array.isArray(spRes.segments) ? spRes.segments : [];
        setCachedYtInfo(url, cookiesCount, info, proxyUrl, cacheOpts);
        return buildProbeResponseFromInfo(url, info);
      } finally {
        if (tempCookieFile) {
          try {
            if (fs.existsSync(tempCookieFile)) fs.unlinkSync(tempCookieFile);
          } catch {
            unlinkFileWithRetry(tempCookieFile);
          }
        }
      }
    };

    const promise = executeProbe().finally(() => {
      if (_inflightProbes.get(inflightKey) === entry) {
        _inflightProbes.delete(inflightKey);
      }
    });
    promise.catch(() => {});
    entry = { promise, controller: internalAc, waiters };
    if (!opts.bypassCache) {
      _inflightProbes.set(inflightKey, entry);
    }
  }

  const waiterToken = Symbol('mediaProbeWaiter');
  entry.waiters.add(waiterToken);
  const callerSignal = opts.signal || null;

  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      entry.waiters.delete(waiterToken);
      if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
    };
    const onCallerAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (entry.waiters.size === 0 && !entry.controller.signal.aborted) {
        try { entry.controller.abort(new Error('Medya analizi iptal edildi.')); } catch {}
      }
      reject(new Error('Medya analizi iptal edildi.'));
    };
    if (callerSignal) {
      if (callerSignal.aborted) {
        onCallerAbort();
        return;
      }
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
    entry.promise.then(
      (res) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(res && typeof res === 'object' ? { ...res } : res);
      },
      (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      }
    );
  });
}

// ---------------------------------------------------------------------------
// Process Kill Helper (Windows Safe)
// ---------------------------------------------------------------------------

function killProcessTree(proc) {
  if (!proc || !proc.pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore'
      });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {
    try { proc.kill('SIGKILL'); } catch {}
  }
}

function buildAes128Iv(ivStr, sequenceNum) {
  if (ivStr) {
    const cleanHex = String(ivStr).replace(/^0x/i, '').padStart(32, '0').slice(-32);
    if (!/^[0-9a-f]{32}$/i.test(cleanHex)) {
      throw new Error(`Geçersiz HLS AES-128 IV değeri: ${ivStr}`);
    }
    return Buffer.from(cleanHex, 'hex');
  }
  let seqBig;
  if (typeof sequenceNum === 'bigint') {
    seqBig = sequenceNum;
  } else if (typeof sequenceNum === 'string' && /^\d+$/.test(sequenceNum.trim())) {
    seqBig = BigInt(sequenceNum.trim());
  } else {
    const num = Number(sequenceNum);
    if (!Number.isFinite(num) || num < 0) {
      throw new Error(`Geçersiz HLS medya sıra numarası: ${sequenceNum}`);
    }
    seqBig = BigInt(Math.trunc(num));
  }
  if (seqBig < 0n) {
    throw new Error(`Negatif HLS medya sıra numarası desteklenmez: ${seqBig.toString()}`);
  }
  const ivBuf = Buffer.alloc(16, 0);
  const mask64 = 0xffffffffffffffffn;
  ivBuf.writeBigUInt64BE((seqBig >> 64n) & mask64, 0);
  ivBuf.writeBigUInt64BE(seqBig & mask64, 8);
  return ivBuf;
}

function decryptHlsSegmentAes128(buf, keyBuf, ivStr, sequenceNum) {
  if (!Buffer.isBuffer(keyBuf) || keyBuf.length !== 16) {
    throw new Error(`Geçersiz HLS AES-128 anahtar boyutu: ${keyBuf ? keyBuf.length : 0} bayt`);
  }
  const ivBuf = buildAes128Iv(ivStr, sequenceNum);
  const decipher = crypto.createDecipheriv('aes-128-cbc', keyBuf, ivBuf);
  return Buffer.concat([decipher.update(buf), decipher.final()]);
}

function parseHlsByteRangeHeader(byteRangeStr) {
  if (!byteRangeStr || typeof byteRangeStr !== 'string') return null;
  const m = byteRangeStr.trim().match(/^(\d+)(?:@(\d+))?$/);
  if (!m) return null;
  const length = parseInt(m[1], 10);
  const offset = m[2] !== undefined ? parseInt(m[2], 10) : 0;
  if (!Number.isFinite(length) || length <= 0 || !Number.isFinite(offset) || offset < 0) return null;
  return { length, offset, end: offset + length - 1 };
}

function isPathInsideDir(targetPath, dirPath) {
  const rel = path.relative(path.resolve(dirPath), path.resolve(targetPath));
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

function moveFileSyncCrossDevice(srcPath, destPath) {
  ensureDirSync(path.dirname(destPath));
  try {
    fs.renameSync(srcPath, destPath);
  } catch (err) {
    if (err && err.code === 'EXDEV') {
      const tmpDest = `${destPath}.move_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
      fs.copyFileSync(srcPath, tmpDest);
      try {
        fs.renameSync(tmpDest, destPath);
      } catch (renameErr) {
        if (renameErr && (renameErr.code === 'EPERM' || renameErr.code === 'EACCES')) {
          fs.copyFileSync(tmpDest, destPath);
          try { fs.unlinkSync(tmpDest); } catch {}
        } else {
          try { fs.unlinkSync(tmpDest); } catch {}
          throw renameErr;
        }
      }
      try { fs.unlinkSync(srcPath); } catch {}
    } else if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
      fs.copyFileSync(srcPath, destPath);
      try { fs.unlinkSync(srcPath); } catch {}
    } else {
      throw err;
    }
  }
}

function probeDurationWithFfprobe(ffprobePath, inputTarget, timeoutMs = 15000) {
  return new Promise((resolve) => {
    if (!ffprobePath || !fs.existsSync(ffprobePath)) return resolve(null);
    execFile(
      ffprobePath,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', inputTarget],
      { encoding: 'utf8', timeout: timeoutMs, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve(null);
        const dur = parseFloat(String(stdout || '').trim());
        resolve(Number.isFinite(dur) && dur > 0 ? dur : null);
      }
    );
  });
}

function persistHlsStateAtomic(statePath, stateObj) {
  const tmpPath = `${statePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(stateObj, null, 2), 'utf8');
  if (fs.existsSync(statePath)) {
    try { fs.unlinkSync(statePath); } catch {}
  }
  fs.renameSync(tmpPath, statePath);
}

function abortableSleep(ms, signal) {
  if (!ms || ms <= 0) return Promise.resolve();
  if (signal && signal.aborted) return Promise.reject(new Error('Aborted'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (timer.unref) timer.unref();
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function playlistHttpUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return null;
  try {
    const parsed = new URL(value);
    return parsed.username || parsed.password ? null : parsed.href;
  } catch { return null; }
}

async function probePlaylist(url, options = {}) {
  const target = playlistHttpUrl(url);
  if (!target) throw Object.assign(new Error('Invalid playlist URL'), { statusCode: 400 });
  await assertPublicHttpTarget(target, {
    isAutoProbe: true, requireResolvedIp: true, dnsLookup: options.dnsLookup
  });
  const runner = options.runner || require('node:util').promisify(execFile);
  const bin = options.runner ? { ytDlpCmd: YT_DLP_FILENAME } : getBinaryStatus();
  if (!bin.ytDlpCmd) throw Object.assign(new Error('yt-dlp unavailable'), { statusCode: 503 });

  // Check every outbound hop, including extractor requests and redirects.
  const job = new MediaDownloadJob({ url: target, isAutoProbe: true }, { dnsLookup: options.dnsLookup });
  const relay = await job._openYtDlpRelay();
  try {
    const args = [...(bin.ytDlpPrefixArgs || []), '--ignore-config', '--flat-playlist',
      '--dump-single-json', '--playlist-end', '100', '--skip-download', '--no-cache-dir',
      '--proxy', relay.url, '--', target];
    const result = await runner(bin.ytDlpCmd, args, {
      shell: false, windowsHide: true, signal: options.signal, timeout: 20000, maxBuffer: 16 * 1024 * 1024,
      env: ytDlpSpawnEnv({ NO_PROXY: '' })
    });
    const raw = result.stdout ?? result;
    const data = typeof raw === 'string' || Buffer.isBuffer(raw) ? JSON.parse(raw) : raw;
    if (!Array.isArray(data.entries)) throw new Error('Invalid playlist');
    // Validate each distinct host once per playlist, including DNS aliases.
    const hosts = new Map();
    async function publicLink(link) {
      if (!link) return null;
      const host = new URL(link).hostname;
      if (!hosts.has(host)) {
        hosts.set(host, assertPublicHttpTarget(link, {
          isAutoProbe: true, requireResolvedIp: true, dnsLookup: options.dnsLookup
        }).then(() => true, () => false));
      }
      return await hosts.get(host) ? link : null;
    }
    const entries = await Promise.all(data.entries.slice(0, 100).map(async (entry, i) => {
      const link = playlistHttpUrl(entry?.webpage_url) || playlistHttpUrl(entry?.url);
      if (!await publicLink(link)) return null;
      return {
        id: String(entry.id ?? ''), index: i + 1, title: String(entry.title || ''), url: link,
        duration: Number.isFinite(entry.duration) && entry.duration >= 0 ? entry.duration : null,
        thumbnail: await publicLink(playlistHttpUrl(entry.thumbnail) || playlistHttpUrl(entry.thumbnails?.at?.(-1)?.url))
      };
    }));
    const safeEntries = entries.filter(Boolean);
    return { ok: true, title: String(data.title || ''), uploader: String(data.uploader || data.channel || ''),
      count: safeEntries.length, limitReached: data.entries.length >= 100, entries: safeEntries };
  } catch (err) {
    // execFile errors can include the entire command and proxy credentials.
    throw Object.assign(new Error('Playlist probe failed'), { statusCode: err.killed ? 504 : 502 });
  } finally {
    relay.close();
  }
}

function normalizeMediaLanguages({ subtitleLangs = [], embedSubtitles = false, audioLang = null }) {
  const valid = lang => typeof lang === 'string' && /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,4})?$/.test(lang);
  if (!Array.isArray(subtitleLangs) || !subtitleLangs.every(lang => valid(lang) && lang.toLowerCase() !== 'all') ||
      typeof embedSubtitles !== 'boolean' ||
      (audioLang !== null && audioLang !== 'original' && !valid(audioLang))) {
    throw Object.assign(new Error('Invalid media language options'), { statusCode: 400 });
  }
  return { subtitleLangs: [...new Set(subtitleLangs)].slice(0, 5), embedSubtitles, audioLang };
}

function audioTagArgs(target, ffmpegReady, cover = true) {
  if (!target.audioOnly || !ffmpegReady || !['mp3', 'm4a'].includes(target.ext)) return [];
  const args = ['--embed-metadata'];
  if (cover) args.push('--embed-thumbnail', '--convert-thumbnails', 'jpg');
  return args;
}

function audioMetadataArgs(task, info = {}) {
  const args = [];
  for (const key of ['title', 'artist', 'album']) {
    const value = info[key] || task.mediaInfo?.[key] || task[key];
    if (typeof value !== 'string') continue;
    const text = value.replace(/\0/g, '').trim().slice(0, 1024);
    if (text) args.push('-metadata', key + '=' + text);
  }
  return args;
}

function isCoverFailure(error, processor) {
  if (isDiskFull(error)) return false;
  const message = String(error.message || '').split(/\r?\n/).filter(Boolean);
  const failure = message.filter(line => /^ERROR:/i.test(line)).pop() || message.at(-1) || '';
  return /thumbnail|cover art|attached pic|\bAPIC\b|\bcovr\b|\.webp\b/i.test(failure) ||
    /thumbnail/i.test(processor);
}

function appendLanguageArgs(args, options, ffmpegReady) {
  const { subtitleLangs, embedSubtitles, audioLang } = normalizeMediaLanguages(options);
  if (subtitleLangs.length || embedSubtitles) {
    args.push('--write-subs', '--write-auto-subs');
    if (subtitleLangs.length) args.push('--sub-langs', subtitleLangs.join(','));
    if (ffmpegReady && embedSubtitles) args.push('--embed-subs');
  }
  if (audioLang === 'original') args.push('-S', 'lang');
  else if (audioLang) {
    const pos = args.indexOf('-f') + 1;
    const selector = args[pos];
    const preferred = selector.split('/').map(format => format
      .replace(/^bv\*/, 'bv')
      .replace(/(^|\+)(ba|best|b)(?=\[|$)/, '$1$2[language=' + audioLang + ']'))
      .filter(format => format.includes('[language='));
    args[pos] = [...preferred, selector].join('/');
  }
  return args;
}

const subtitleExtension = /\.(vtt|srt|ass|ssa|ttml|srv[123]|json3|lrc)$/i;

class MediaDownloadJob extends EventEmitter {
  constructor(task, callbacks = {}) {
    super();
    this.task = { ...task, ...normalizeMediaLanguages(task) };
    this._selectLanguages = Boolean(this.task.subtitleLangs.length || this.task.embedSubtitles || this.task.audioLang);
    this.callbacks = typeof callbacks === 'function' ? { onProgress: callbacks } : (callbacks || {});
    this.status = 'probing';
    this._paused = false;
    this._canceled = false;
    this._proc = null;
    this._abortControllers = new Set();
    this._tempCookieFile = null;
    this._stagingDirs = new Set();
    this._ownedTempFiles = new Set();
    this._hlsWorkDir = null;
    this._activeWorkers = 0;
    this._resumedFromPause = false;
    this._localRelayServer = null;
    this._activeRunPromise = null;
    this._pausePromise = null;
    this._cancelPromise = null;
    this._proxyUrl = resolveEffectiveProxyUrl(
      this.task.proxyUrl !== undefined ? this.task.proxyUrl : this.callbacks.proxyUrl
    );
    this._isAutoProbe = Boolean(
      this.task.isAutoProbe || this.task.autoProbe || this.callbacks.isAutoProbe || this.callbacks.autoProbe
    );
    this._allowPrivateNetwork = !this._isAutoProbe && (
      this.task.allowPrivateNetwork === true || this.callbacks.allowPrivateNetwork === true
    );
    this._globalBucket = this.callbacks.globalBucket || this.task.globalBucket || _globalMediaBucket;
    const jobRate = Number(
      this.task.speedLimitBytesPerSec || this.task.speedLimitBps ||
      this.callbacks.speedLimitBytesPerSec || this.callbacks.speedLimitBps || 0
    );
    this._jobBucket = new TokenBucket(jobRate > 0 ? jobRate : 0);
    this._clipStart = parseTimecodeToSeconds(this.task.clipStart);
    this._clipEnd = parseTimecodeToSeconds(this.task.clipEnd);
    this._sponsorBlock = Boolean(this.task.sponsorBlock);
  }

  _getSsrfOptions() {
    return {
      isAutoProbe: this._isAutoProbe,
      allowPrivateNetwork: this._allowPrivateNetwork,
      dnsLookup: this.callbacks.dnsLookup || this.task.dnsLookup,
      dnsLookupCb: this.callbacks.dnsLookupCb || this.task.dnsLookupCb
    };
  }

  setSpeedLimit(bps) {
    const num = Number(bps);
    this._jobBucket.setRate(Number.isFinite(num) && num > 0 ? Math.floor(num) : 0);
  }

  getSpeedLimit() {
    return this._jobBucket.getRate();
  }

  _getEffectiveSpeedLimitBps() {
    const candidates = [
      this._globalBucket && typeof this._globalBucket.getRate === 'function' ? this._globalBucket.getRate() : 0,
      _globalMediaBucket.getRate(),
      this._jobBucket.getRate()
    ].filter((r) => Number.isFinite(r) && r > 0);
    return candidates.length > 0 ? Math.min(...candidates) : 0;
  }

  async _throttleBytes(byteCount, signal = null) {
    if (!byteCount || byteCount <= 0) return;
    const shouldAbort = () => this._paused || this._canceled || Boolean(signal && signal.aborted);
    if (shouldAbort()) return;
    const activeBuckets = [];
    if (this._globalBucket && typeof this._globalBucket.acquire === 'function' && this._globalBucket.getRate() > 0) {
      activeBuckets.push(this._globalBucket);
    }
    if (this._globalBucket !== _globalMediaBucket && _globalMediaBucket.getRate() > 0) {
      activeBuckets.push(_globalMediaBucket);
    }
    if (this._jobBucket.getRate() > 0) {
      activeBuckets.push(this._jobBucket);
    }
    for (const bucket of activeBuckets) {
      if (shouldAbort()) return;
      await bucket.acquire(byteCount, shouldAbort);
    }
  }

  // Keep yt-dlp's own format selection, resume and muxing. Meter the response
  // streams (including opaque TLS tunnels) even when the job starts unlimited.
  async _openYtDlpRelay() {
    const proxy = parseProxyUrl(this._proxyUrl);
    const credentials = 'siphra:' + crypto.randomBytes(24).toString('hex');
    const authorization = 'Basic ' + Buffer.from(credentials).toString('base64');
    const sockets = new Set();
    const server = http.createServer();
    server.on('connection', socket => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
    const target = async raw => {
      const { parsed, addresses } = await assertPublicHttpTarget(raw, {
        ...this._getSsrfOptions(), requireResolvedIp: true
      });
      const ip = addresses?.find(a => a.family === 4)?.address || addresses?.[0]?.address;
      return { parsed, ip: ip || parsed.hostname.replace(/^\[|\]$/g, '') };
    };
    const meter = (source, dest) => {
      const job = this;
      pipeline(source, async function* (chunks, { signal }) {
        for await (const chunk of chunks) {
          if (signal.aborted || job._paused || job._canceled) return;
          const rate = job._getEffectiveSpeedLimitBps();
          if (!rate) {
            yield chunk;
            continue;
          }
          for (let pos = 0; pos < chunk.length;) {
            const curRate = job._getEffectiveSpeedLimitBps();
            if (!curRate) {
              yield Buffer.from(chunk.subarray(pos));
              break;
            }
            const size = Math.max(256, Math.floor(curRate / 10));
            const part = Buffer.from(chunk.subarray(pos, pos + size));
            await job._throttleBytes(part.length, signal);
            if (signal.aborted || job._paused || job._canceled) return;
            yield part;
            pos += part.length;
          }
        }
      }, dest, () => {
        try { source.destroy(); } catch {}
      });
    };
    server.on('connect', async (req, client, head) => {
      if (req.headers['proxy-authorization'] !== authorization ||
          !/^(?:\[[\da-f:]+\]|[\w.-]+):\d{1,5}$/i.test(req.url)) return client.destroy();
      client.on('error', () => client.destroy());
      try {
        const { parsed, ip } = await target('https://' + req.url);
        if (client.destroyed) return;
        const port = Number(parsed.port || 443);
        const upstream = proxy
          ? await openProxyTunnelSocket(proxy, ip, port)
          : await new Promise((resolve, reject) => {
              const s = net.connect(port, ip);
              s.setTimeout(15000);
              const onErr = (err) => { s.destroy(); reject(err); };
              s.once('error', onErr);
              s.once('timeout', () => onErr(new Error('Upstream connect timeout')));
              s.once('connect', () => {
                s.setTimeout(0);
                s.removeListener('error', onErr);
                resolve(s);
              });
            });
        if (client.destroyed) return upstream.destroy();
        upstream.on('error', () => client.destroy());
        client.once('close', () => upstream.destroy());
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length) upstream.write(head);
        meter(upstream, client);
        client.pipe(upstream);
      } catch { client.destroy(); }
    });
    server.on('request', async (req, res) => {
      if (req.headers['proxy-authorization'] !== authorization || !/^http:\/\//i.test(req.url)) {
        return res.writeHead(403).end();
      }
      try {
        const { parsed, ip } = await target(req.url);
        if (res.destroyed) return;
        const headers = { ...req.headers, host: parsed.host, connection: 'close' };
        delete headers['proxy-authorization'];
        delete headers['proxy-connection'];
        const upstream = issueHttpRequest(parsed, req.url, {
          headers, method: req.method, hostname: ip, _pinnedIp: ip, agent: false
        }, proxy, false, response => {
          res.writeHead(response.statusCode, response.headers);
          meter(response, res);
        });
        upstream.on('error', () => res.destroy());
        res.once('close', () => upstream.destroy());
        req.pipe(upstream);
      } catch { res.destroy(); }
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    return {
      url: 'http://' + credentials + '@127.0.0.1:' + server.address().port,
      close() {
        server.close();
        for (const socket of sockets) socket.destroy();
      }
    };
  }

  _writeOwnerMarker(dirPath) {
    if (!dirPath) return;
    try {
      const markerPath = path.join(dirPath, '.siphra.owner.json');
      fs.writeFileSync(
        markerPath,
        JSON.stringify({
          taskId: String(this.task.id || ''),
          pid: process.pid,
          createdAt: Date.now()
        }),
        'utf8'
      );
    } catch {}
  }

  _isDirOwnedByThisJob(dirPath) {
    if (!dirPath || !fs.existsSync(dirPath)) return false;
    const markerPath = path.join(dirPath, '.siphra.owner.json');
    try {
      if (fs.existsSync(markerPath)) {
        const data = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
        if (data && typeof data.taskId === 'string') {
          return data.taskId === String(this.task.id || '');
        }
      }
    } catch {}
    return false;
  }

  _createTaskStagingDir(baseDir) {
    ensureDirSync(baseDir);
    const taskSafeId = sanitizeFilename(String(this.task.id || 'job'), 40);
    const dir = path.join(baseDir, `.voltdm-staging-${taskSafeId}-${crypto.randomBytes(4).toString('hex')}`);
    ensureDirSync(dir);
    this._writeOwnerMarker(dir);
    this._stagingDirs.add(dir);
    return dir;
  }

  _cleanupStagingDir(dir) {
    if (!dir) return;
    this._stagingDirs.delete(dir);
    try {
      if (fs.existsSync(dir) && this._isDirOwnedByThisJob(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch {}
  }

  async _publishMediaOutput(srcPath, target, overrideDestPath = null) {
    if (this._paused || this._canceled) return null;
    const expected = this.task.expectedSha256 || this.task.expectedHash || this.task.checksum;
    if (expected) {
      const actual = await computeFileSha256(srcPath);
      if (actual !== String(expected).trim().toLowerCase()) {
        throw new Error(`SHA-256 checksum mismatch: expected ${expected}, got ${actual}`);
      }
    }
    return this._publishOutputSafely(srcPath, target, overrideDestPath);
  }

  /**
   * Atomically publishes a staged output file to target.savePath while respecting
   * cancellation/pause state and collisionPolicy ('rename' default vs 'overwrite').
   * Returns the published path, or null if the job was paused/canceled before publish.
   */
  _publishOutputSafely(srcPath, target, overrideDestPath = null) {
    if (this._paused || this._canceled) {
      return null;
    }
    if (!srcPath || !fs.existsSync(srcPath)) {
      throw new Error('Yayınlanacak geçici çıktı dosyası bulunamadı.');
    }
    const desiredPath = overrideDestPath || target.savePath;
    const targetDir = path.dirname(desiredPath);
    ensureDirSync(targetDir);

    const collisionPolicy = String(this.task.collisionPolicy || 'rename').toLowerCase() === 'overwrite'
      ? 'overwrite'
      : 'rename';

    if (collisionPolicy === 'overwrite') {
      try {
        const lst = fs.lstatSync(desiredPath);
        if (lst.isSymbolicLink() || lst.isDirectory()) {
          throw new Error(`Symlink veya dizin üzerine yazılamaz: ${desiredPath}`);
        }
      } catch (err) {
        if (err && err.code !== 'ENOENT') throw err;
      }
      if (this._paused || this._canceled) return null;
      moveFileSyncCrossDevice(srcPath, desiredPath);
      return desiredPath;
    }

    const parsed = path.parse(desiredPath);
    const stem = parsed.name;
    const ext = parsed.ext;

    for (let attempt = 0; attempt < 1000; attempt += 1) {
      if (this._paused || this._canceled) return null;
      const candidate = attempt === 0
        ? desiredPath
        : path.join(targetDir, `${stem} (${attempt})${ext}`);

      try {
        // Atomic hardlink fails with EEXIST if another file already occupies candidate
        fs.linkSync(srcPath, candidate);
        try { fs.unlinkSync(srcPath); } catch { unlinkFileWithRetry(srcPath); }
        return candidate;
      } catch (linkErr) {
        if (linkErr && linkErr.code === 'EEXIST') {
          continue;
        }
        if (linkErr && (linkErr.code === 'EXDEV' || linkErr.code === 'EPERM' || linkErr.code === 'ENOTSUP')) {
          // Non-hardlink disk: atomically reserve candidate with O_CREAT | O_EXCL ('wx')
          let dstFd = null;
          try {
            dstFd = fs.openSync(candidate, 'wx');
          } catch (openErr) {
            if (openErr && openErr.code === 'EEXIST') {
              continue;
            }
            throw openErr;
          }
          try {
            const srcFd = fs.openSync(srcPath, 'r');
            try {
              const buf = Buffer.allocUnsafe(256 * 1024);
              let pos = 0;
              while (true) {
                if (this._paused || this._canceled) {
                  throw new Error('Yayınlama iptal edildi.');
                }
                const bytesRead = fs.readSync(srcFd, buf, 0, buf.length, pos);
                if (bytesRead <= 0) break;
                let written = 0;
                while (written < bytesRead) {
                  const w = fs.writeSync(dstFd, buf, written, bytesRead - written, pos + written);
                  if (w <= 0) throw new Error('Dosya yazma hatası');
                  written += w;
                }
                pos += bytesRead;
              }
            } finally {
              fs.closeSync(srcFd);
            }
            try { fs.fsyncSync(dstFd); } catch {}
            fs.closeSync(dstFd);
            dstFd = null;
            try { fs.unlinkSync(srcPath); } catch { unlinkFileWithRetry(srcPath); }
            return candidate;
          } catch (copyErr) {
            if (dstFd !== null) {
              try { fs.closeSync(dstFd); } catch {}
            }
            try { if (fs.existsSync(candidate)) fs.unlinkSync(candidate); } catch {}
            if (this._paused || this._canceled) return null;
            throw copyErr;
          }
        }
        throw linkErr;
      }
    }
    throw new Error(`Çakışmasız hedef dosya adı ayrılamadı: ${desiredPath}`);
  }

  whenSettled() {
    return this._activeRunPromise || Promise.resolve();
  }

  _emitProgress(patch) {
    Object.assign(this.task, patch, { updatedAt: Date.now() });
    this.emit('progress', this.task);
    if (typeof this.callbacks.onProgress === 'function') {
      try { this.callbacks.onProgress(this.task); } catch {}
    }
  }

  _emitStatus(status, extra = {}) {
    this.status = status;
    Object.assign(this.task, { status, updatedAt: Date.now(), ...extra });
    this.emit('status', this.task);
    this.emit(status, this.task);
    if (typeof this.callbacks.onStatus === 'function') {
      try { this.callbacks.onStatus(this.task); } catch {}
    }
    if (status === 'completed' && typeof this.callbacks.onComplete === 'function') {
      try { this.callbacks.onComplete(this.task); } catch {}
    }
    if (status === 'failed' && typeof this.callbacks.onError === 'function') {
      try { this.callbacks.onError(Object.assign(new Error(this.task.error || 'Media download failed'), { code: this.task.errorCode }), this.task); } catch {}
    }
  }

  start() {
    if (this._activeRunPromise) return this;
    this._paused = false;
    this._canceled = false;
    _activeMediaJobs.add(this);
    this._activeRunPromise = new Promise((resolve) => {
      setImmediate(() => {
        if (this._paused || this._canceled) {
          _activeMediaJobs.delete(this);
          this._activeRunPromise = null;
          resolve();
          return;
        }
        this._run()
          .catch((err) => {
            if (this._paused || this._canceled) return;
            err = normalizeDiskError(err);
            this._emitStatus('failed', { error: err.message, errorCode: err.code || null, statusText: 'Hata' });
          })
          .finally(() => {
            this._abortControllers.clear();
            this._runAbortController = null;
            _activeMediaJobs.delete(this);
            this._activeRunPromise = null;
            resolve();
          });
      });
    });
    return this;
  }

  async pause() {
    if (this.status === 'completed' || this.status === 'canceled') return this.task;
    if (this._pausePromise) return this._pausePromise;
    this._paused = true;
    this._pausePromise = (async () => {
      for (const ac of this._abortControllers) {
        try { ac.abort(new Error('Paused')); } catch {}
      }
      this._abortControllers.clear();
      if (this._localRelayServer) {
        try { this._localRelayServer.close(); } catch {}
        this._localRelayServer = null;
      }
      if (this._proc) {
        killProcessTree(this._proc);
        this._proc = null;
      }
      if (this._activeRunPromise) {
        await Promise.race([
          this._activeRunPromise,
          new Promise((r) => setTimeout(r, 8000))
        ]);
      }
      this._emitStatus('paused', { speedBps: 0, activeConnections: 0, statusText: 'Duraklatıldı' });
      this._pausePromise = null;
      return this.task;
    })();
    return this._pausePromise;
  }

  async resume() {
    if (this.status === 'completed' || this.status === 'canceled') return this;
    if (this._pausePromise) {
      await this._pausePromise;
    }
    if (this.status === 'downloading' || this.status === 'probing' || this._activeRunPromise) return this;
    this._paused = false;
    this._resumedFromPause = true;
    return this.start();
  }

  async cancel() {
    if (this._cancelPromise) return this._cancelPromise;
    this._canceled = true;
    this._cancelPromise = (async () => {
      for (const ac of this._abortControllers) {
        try { ac.abort(new Error('Canceled')); } catch {}
      }
      this._abortControllers.clear();
      if (this._localRelayServer) {
        try { this._localRelayServer.close(); } catch {}
        this._localRelayServer = null;
      }
      if (this._proc) {
        killProcessTree(this._proc);
        this._proc = null;
      }
      if (this._activeRunPromise) {
        await Promise.race([
          this._activeRunPromise,
          new Promise((r) => setTimeout(r, 8000))
        ]);
      }
      this._cleanupTempFiles();
      setTimeout(() => this._cleanupTempFiles(), 350).unref();
      this._emitStatus('canceled', { speedBps: 0, activeConnections: 0, statusText: 'İptal Edildi' });
      this._cancelPromise = null;
      return this.task;
    })();
    return this._cancelPromise;
  }

  _cleanupTempFiles() {
    if (this._tempCookieFile) {
      try {
        if (fs.existsSync(this._tempCookieFile)) fs.unlinkSync(this._tempCookieFile);
      } catch {
        unlinkFileWithRetry(this._tempCookieFile);
      }
      this._tempCookieFile = null;
    }
    for (const sDir of Array.from(this._stagingDirs)) {
      this._cleanupStagingDir(sDir);
    }
    for (const ownedFile of Array.from(this._ownedTempFiles)) {
      this._ownedTempFiles.delete(ownedFile);
      unlinkFileWithRetry(ownedFile);
    }
    if (this._hlsWorkDir && fs.existsSync(this._hlsWorkDir)) {
      if (this._isDirOwnedByThisJob(this._hlsWorkDir)) {
        try { fs.rmSync(this._hlsWorkDir, { recursive: true, force: true }); } catch {}
      }
    }
    const savePath = this.task.savePath;
    if (savePath) {
      const safeTaskId = this.task.id ? sanitizeFilename(String(this.task.id), 32) : '';
      const taskScopedHlsDir = safeTaskId ? `${savePath}.${safeTaskId}.voltdm.hls` : null;
      if (taskScopedHlsDir && fs.existsSync(taskScopedHlsDir) && this._isDirOwnedByThisJob(taskScopedHlsDir)) {
        try { fs.rmSync(taskScopedHlsDir, { recursive: true, force: true }); } catch {}
      }
      // Only remove legacy unsuffixed .voltdm.hls if its owner marker verifies this exact job
      const legacyHlsDir = `${savePath}.voltdm.hls`;
      if (fs.existsSync(legacyHlsDir) && this._isDirOwnedByThisJob(legacyHlsDir)) {
        try { fs.rmSync(legacyHlsDir, { recursive: true, force: true }); } catch {}
      }
      // Only delete job-owned part files matching this task's ID (never unowned neighbor files)
      if (safeTaskId) {
        unlinkFileWithRetry(`${savePath}.${safeTaskId}.voltdm.part`);
        unlinkFileWithRetry(`${savePath}.part.${safeTaskId}.voltdm`);
      }
    }
  }

  _runFfmpegAsync(ffmpegPath, ffArgs, timeoutMs = 180000) {
    return new Promise((resolve, reject) => {
      if (this._paused || this._canceled) return resolve();
      const proc = spawn(ffmpegPath, ffArgs, {
        shell: false,
        windowsHide: true
      });
      this._proc = proc;
      activeYtDlpProcesses.add(proc);
      let stderrTail = '';
      const timer = setTimeout(() => {
        killProcessTree(proc);
        reject(new Error('ffmpeg işlemi zaman aşımına uğradı.'));
      }, timeoutMs);

      proc.stderr.on('data', (d) => {
        stderrTail = (stderrTail + d.toString('utf8')).slice(-1200);
      });
      proc.on('error', (err) => {
        clearTimeout(timer);
        activeYtDlpProcesses.delete(proc);
        if (this._proc === proc) this._proc = null;
        if (this._paused || this._canceled) return resolve();
        reject(err);
      });
      proc.on('close', (code) => {
        clearTimeout(timer);
        activeYtDlpProcesses.delete(proc);
        if (this._proc === proc) this._proc = null;
        if (this._paused || this._canceled) return resolve();
        if (code !== 0) {
          const err = new Error(stderrTail.trim() || `ffmpeg hata kodu: ${code}`);
          err.isFatalMediaError = true;
          return reject(err);
        }
        resolve();
      });
    });
  }

  _getClipTag() {
    if (this._clipStart !== null || this._clipEnd !== null) {
      const sTag = formatTimecodeTag(this._clipStart !== null ? this._clipStart : 0);
      const eTag = this._clipEnd !== null ? formatTimecodeTag(this._clipEnd) : 'son';
      return ` [${sTag}-${eTag}]`;
    }
    if (this._sponsorBlock) {
      return ' [SponsorCut]';
    }
    return '';
  }

  _resolveTargetOutput() {
    const audioOnly = Boolean(
      this.task.audioOnly ||
      this.task.quality === 'audio-mp3' ||
      this.task.quality === 'audio-m4a' ||
      this.task.formatId === 'audio-mp3' ||
      this.task.formatId === 'audio-m4a'
    );
    const targetExt = this.task.quality === 'audio-mp3' || this.task.formatId === 'audio-mp3'
      ? 'mp3'
      : (this.task.quality === 'audio-m4a' || this.task.formatId === 'audio-m4a' ? 'm4a' : audioOnly ? 'mp3' : 'mp4');
    const clipTag = this._getClipTag();

    if (this.task.savePath) {
      const dir = path.dirname(this.task.savePath);
      ensureDirSync(dir);
      const parsed = path.parse(this.task.savePath);
      let baseName = parsed.name;
      if (clipTag && !baseName.includes(clipTag.trim())) {
        const taggedPath = resolveUniqueFilePath(dir, `${baseName}${clipTag}`, targetExt);
        return {
          dirPath: dir,
          savePath: taggedPath,
          baseName: path.parse(taggedPath).name,
          ext: targetExt,
          audioOnly
        };
      }
      const finalSavePath = audioOnly && parsed.ext.toLowerCase() !== `.${targetExt}`
        ? path.join(dir, `${parsed.name}.${targetExt}`)
        : this.task.savePath;
      return {
        dirPath: dir,
        savePath: finalSavePath,
        baseName: path.parse(finalSavePath).name,
        ext: targetExt,
        audioOnly
      };
    }

    const folder = audioOnly ? 'Music' : 'Video';
    const dirPath = path.join(getDownloadsRoot(), folder);
    const rawTitle = this.task.mediaInfo?.title || this.task.title || this.task.filename || deriveTitleFromUrl(this.task.url);
    const baseName = sanitizeFilename(rawTitle.replace(/\.[^.]+$/, '')) + clipTag;
    const savePath = resolveUniqueFilePath(dirPath, baseName, targetExt);
    return {
      dirPath,
      savePath,
      baseName: path.parse(savePath).name,
      ext: targetExt,
      audioOnly
    };
  }

  async _run() {
    if (this._clipStart !== null && this._clipEnd !== null && this._clipEnd <= this._clipStart) {
      throw new Error('Kesit bitiş süresi başlangıç süresinden büyük olmalıdır.');
    }

    if (this._proxyUrl) {
      parseProxyUrl(this._proxyUrl);
    }

    const url = this.task.url || this.task.initialUrl;
    const runAc = new AbortController();
    this._runAbortController = runAc;
    this._abortControllers.add(runAc);
    const ssrfOpts = this._getSsrfOptions();
    await assertPublicHttpTarget(url, ssrfOpts);
    if (this._paused || this._canceled) return;

    const headers = normalizeHeaders(this.task.headers || {});
    const target = this._resolveTargetOutput();

    this.task.dirPath = target.dirPath;
    this.task.savePath = target.savePath;
    this.task.filename = path.basename(target.savePath);
    this.task.audioOnly = target.audioOnly;
    this.task.category = target.audioOnly ? 'Music' : 'Video';
    this.task.categoryId = target.audioOnly ? 'music' : 'video';

    this._emitStatus('probing', { statusText: 'Medya Analiz Ediliyor...' });

    if (this._selectLanguages) return this._runYtDlp(url, headers, target);

    const isHlsDetected = Boolean(
      isHlsUrl(url) ||
      (!isKnownMediaHost(url) && !hasDirectMediaExtension(url) && await peekHlsSignature(url, headers, this._proxyUrl, { ...ssrfOpts, signal: runAc.signal }))
    );

    if (isHlsDetected) {
      if (this._paused || this._canceled) return;
      const handled = await this._tryNativeHls(url, headers, target, runAc.signal);
      if (handled || this._paused || this._canceled) return;
      // Public HLS streams unsupported by native HLS (live, separate audio, byte-range)
      // fall through to _runYtDlp(), which enforces SSRF protection via _openYtDlpRelay().
    }

    if (this._paused || this._canceled) return;
    await this._runYtDlp(url, headers, target);
  }

  async _tryNativeHls(url, headers, target, runSignal = null) {
    const initialOrigin = getNormalizedOrigin(url);
    const ssrfOpts = this._getSsrfOptions();

    if (this._paused || this._canceled) return false;
    let playlistRes;
    try {
      playlistRes = await requestBuffer(url, {
        headers,
        timeoutMs: 12000,
        proxyUrl: this._proxyUrl,
        initialOrigin,
        signal: runSignal,
        ...ssrfOpts
      });
    } catch (err) {
      if (this._paused || this._canceled) return false;
      if (err && (err.isSsrfBlocked || err.isProxyError)) throw err;
      return false;
    }
    if (this._paused || this._canceled) return false;

    const text = playlistRes.buffer.toString('utf8');
    if (!text.includes('#EXTM3U')) return false;

    let parsed = parseHlsPlaylist(text, playlistRes.finalUrl);
    await validateHlsPlaylistUrls(parsed, ssrfOpts);
    if (this._paused || this._canceled) return false;

    if (parsed.hasSeparateAudio || parsed.hasByteRange || parsed.hasUnsupportedKey) {
      return false;
    }

    let mediaUrl = playlistRes.finalUrl;
    if (parsed.isMaster && parsed.variants.length > 0) {
      const sorted = [...parsed.variants].sort((a, b) => (b.height || 0) - (a.height || 0) || b.bandwidth - a.bandwidth);
      let chosen = sorted[0];
      const rawQuality = String(this.task.quality || this.task.formatId || '').trim();
      const variantUrlMatch = this.task.variantUrl
        ? sorted.find((v) => v.url === this.task.variantUrl)
        : null;
      if (variantUrlMatch) {
        chosen = variantUrlMatch;
      } else {
        const variantIdxMatch = rawQuality.match(/^variant_(\d+)$/i);
        if (variantIdxMatch) {
          const seenKeys = new Set();
          const deduped = [];
          for (const v of sorted) {
            const key = v.height ? `${v.height}p` : v.url;
            if (seenKeys.has(key)) continue;
            seenKeys.add(key);
            deduped.push(v);
          }
          const idx = parseInt(variantIdxMatch[1], 10) - 1;
          if (idx >= 0 && idx < deduped.length) {
            chosen = deduped[idx];
          }
        } else {
          const heightMatch = rawQuality.match(/^(\d{3,4})p?$/i);
          const wantedHeight = heightMatch ? parseInt(heightMatch[1], 10) : 0;
          if (wantedHeight > 0) {
            const match = sorted.find((v) => v.height && v.height <= wantedHeight);
            if (match) chosen = match;
          }
        }
      }
      mediaUrl = chosen.url;
      try {
        const subRes = await requestBuffer(mediaUrl, {
          headers: scopeHeadersForOrigin(headers, initialOrigin, mediaUrl),
          timeoutMs: 12000,
          proxyUrl: this._proxyUrl,
          initialOrigin,
          signal: runSignal,
          ...ssrfOpts
        });
        if (this._paused || this._canceled) return false;
        parsed = parseHlsPlaylist(subRes.buffer.toString('utf8'), subRes.finalUrl);
        await validateHlsPlaylistUrls(parsed, ssrfOpts);
        if (this._paused || this._canceled) return false;
        mediaUrl = subRes.finalUrl;
      } catch (err) {
        if (this._paused || this._canceled) return false;
        if (err && (err.isSsrfBlocked || err.isProxyError)) throw err;
        return false;
      }
    }

    if (!parsed.endList || parsed.hasByteRange || parsed.hasUnsupportedKey || parsed.segments.length === 0) {
      return false;
    }

    const hlsWorkDir = this.task.id
      ? `${target.savePath}.${sanitizeFilename(String(this.task.id), 32)}.voltdm.hls`
      : `${target.savePath}.voltdm.hls`;
    this._hlsWorkDir = hlsWorkDir;
    ensureDirSync(hlsWorkDir);
    this._writeOwnerMarker(hlsWorkDir);

    // Clean leftover temporary segment files from aborted/crashed runs
    try {
      for (const entry of fs.readdirSync(hlsWorkDir)) {
        if (entry.endsWith('.tmp') || entry.startsWith('muxed_') || entry.startsWith('group_')) {
          try { fs.unlinkSync(path.join(hlsWorkDir, entry)); } catch {}
        }
      }
    } catch {}

    const totalSegments = parsed.segments.length;
    const rawConn = Number(this.task.connections);
    const concurrency = Number.isFinite(rawConn) && rawConn > 0
      ? Math.max(1, Math.min(16, rawConn >= 8 ? Math.min(12, Math.max(10, rawConn)) : rawConn))
      : 10;
    const keyCache = new Map();
    const keyInFlight = new Map();
    const initMapCache = new Map();

    const getInitMapKey = (initMap) => (initMap && initMap.uri ? `${initMap.uri}::${initMap.byteRange || ''}` : null);

    const attemptId = crypto.randomBytes(4).toString('hex');
    const batchAc = new AbortController();
    this._abortControllers.add(batchAc);
    let fatalError = null;

    const abortAllWorkers = (err) => {
      if (!fatalError && err) {
        fatalError = err;
      }
      if (!batchAc.signal.aborted) {
        try { batchAc.abort(fatalError || new Error('HLS batch aborted')); } catch {}
      }
    };

    const throttleFn = (bytes, sig) => this._throttleBytes(bytes, sig);

    const fetchKey = async (keyUri, sig) => {
      if (keyCache.has(keyUri)) return keyCache.get(keyUri);
      if (keyInFlight.has(keyUri)) return keyInFlight.get(keyUri);
      const p = (async () => {
        const res = await requestBuffer(keyUri, {
          headers: scopeHeadersForOrigin(headers, initialOrigin, keyUri),
          timeoutMs: 12000,
          proxyUrl: this._proxyUrl,
          initialOrigin,
          signal: sig,
          throttleFn,
          ...ssrfOpts
        });
        if (!res.buffer || res.buffer.length !== 16) {
          throw new Error(`Geçersiz HLS AES-128 anahtarı alındı (${res.buffer ? res.buffer.length : 0} bayt): ${keyUri}`);
        }
        const entry = {
          buffer: res.buffer,
          sha256: crypto.createHash('sha256').update(res.buffer).digest('hex').toLowerCase()
        };
        keyCache.set(keyUri, entry);
        return entry;
      })().finally(() => {
        keyInFlight.delete(keyUri);
      });
      keyInFlight.set(keyUri, p);
      return p;
    };

    // Fetch all unique #EXT-X-MAP init segments up-front; failure MUST abort the job
    const uniqueInitMaps = [];
    for (const seg of parsed.segments) {
      const mKey = getInitMapKey(seg.initMap);
      if (mKey && !initMapCache.has(mKey)) {
        initMapCache.set(mKey, null);
        uniqueInitMaps.push({ key: mKey, initMap: seg.initMap, idx: uniqueInitMaps.length });
      }
    }

    // Fetch unique #EXT-X-MAP init segments in parallel (bounded concurrency 4) with async disk writes
    if (uniqueInitMaps.length > 0) {
      let nextInitIdx = 0;
      const initWorker = async () => {
        while (!this._paused && !this._canceled && !batchAc.signal.aborted) {
          const i = nextInitIdx;
          nextInitIdx += 1;
          if (i >= uniqueInitMaps.length) break;
          const item = uniqueInitMaps[i];
          const br = parseHlsByteRangeHeader(item.initMap.byteRange);
          const mapReqHeaders = scopeHeadersForOrigin(headers, initialOrigin, item.initMap.uri);
          if (br) {
            mapReqHeaders.Range = `bytes=${br.offset}-${br.end}`;
          }
          const mapRes = await requestBuffer(item.initMap.uri, {
            headers: mapReqHeaders,
            timeoutMs: 15000,
            proxyUrl: this._proxyUrl,
            initialOrigin,
            signal: batchAc.signal,
            throttleFn,
            ...ssrfOpts
          });
          let initBuf = mapRes.buffer;
          if (br && mapRes.statusCode === 200 && initBuf.length > br.length) {
            initBuf = initBuf.subarray(br.offset, br.offset + br.length);
          }
          if (br && initBuf.length !== br.length) throw new Error('Eksik HLS başlangıç segmenti');
          if (!initBuf || initBuf.length === 0) {
            throw new Error(`EXT-X-MAP başlangıç segmenti boş geldi: ${item.initMap.uri}`);
          }
          const initFile = `init_${item.idx}.mp4`;
          const initTmp = path.join(hlsWorkDir, `${initFile}.${attemptId}.tmp`);
          const initPath = path.join(hlsWorkDir, initFile);
          await fs.promises.writeFile(initTmp, initBuf);
          await fs.promises.rename(initTmp, initPath);
          const initSha = crypto.createHash('sha256').update(initBuf).digest('hex').toLowerCase();
          initMapCache.set(item.key, {
            key: item.key,
            uri: item.initMap.uri,
            byteRange: item.initMap.byteRange || null,
            file: initFile,
            path: initPath,
            buffer: initBuf,
            size: initBuf.length,
            sha256: initSha
          });
        }
      };
      const initWorkers = [];
      const initWorkerCount = Math.min(4, uniqueInitMaps.length);
      for (let w = 0; w < initWorkerCount; w += 1) {
        initWorkers.push(initWorker());
      }
      try {
        await Promise.all(initWorkers);
      } catch (initErr) {
        abortAllWorkers(initErr);
        await Promise.allSettled(initWorkers);
        this._abortControllers.delete(batchAc);
        throw initErr;
      }
    }

    if (this._paused || this._canceled) {
      this._abortControllers.delete(batchAc);
      return true;
    }

    // Resume identity validation against .hls-state.json (Bulgu #12)
    const statePath = path.join(hlsWorkDir, '.hls-state.json');
    let previousState = null;
    let playlistIdentityMatched = false;
    if (fs.existsSync(statePath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        if (
          raw &&
          raw.version === 1 &&
          (!this.task.id || !raw.taskId || raw.taskId === this.task.id) &&
          raw.resolvedVariantUrl === mediaUrl &&
          String(raw.mediaSequenceId ?? raw.mediaSequence ?? '0') === String(parsed.mediaSequenceId) &&
          (raw.targetDuration ?? null) === (parsed.targetDuration ?? null)
        ) {
          previousState = raw;
          playlistIdentityMatched = true;
        }
      } catch {
        previousState = null;
        playlistIdentityMatched = false;
      }
    }

    if (!playlistIdentityMatched) {
      // Discard all old segment files from mismatched/missing playlist state
      try {
        for (const entry of fs.readdirSync(hlsWorkDir)) {
          if (/^seg_\d+\.ts$/i.test(entry) || entry === '.hls-state.json') {
            try { fs.unlinkSync(path.join(hlsWorkDir, entry)); } catch {}
          }
        }
      } catch {}
    }

    // Pre-fetch AES-128 keys needed by potentially resumable segments so key rotation is detected before trusting disk cache
    if (playlistIdentityMatched && previousState?.segments) {
      const keysToVerify = new Set();
      for (let i = 0; i < totalSegments; i += 1) {
        const seg = parsed.segments[i];
        const prevSeg = previousState.segments[String(i)];
        if (prevSeg && seg.key && seg.key.method === 'AES-128' && seg.key.uri && prevSeg.key?.uri === seg.key.uri) {
          keysToVerify.add(seg.key.uri);
        }
      }
      for (const kUri of keysToVerify) {
        await fetchKey(kUri, batchAc.signal);
      }
    }

    const initMapsState = {};
    for (const [k, v] of initMapCache.entries()) {
      if (v) {
        initMapsState[k] = {
          uri: v.uri,
          byteRange: v.byteRange,
          file: v.file,
          size: v.size,
          sha256: v.sha256
        };
      }
    }

    const hlsState = {
      version: 1,
      taskId: this.task.id || null,
      sourceUrl: url,
      resolvedVariantUrl: mediaUrl,
      mediaSequence: parsed.mediaSequence,
      mediaSequenceId: parsed.mediaSequenceId,
      targetDuration: parsed.targetDuration ?? null,
      segmentCount: totalSegments,
      initMaps: initMapsState,
      segments: {}
    };

    const segStates = parsed.segments.map((s, i) => ({
      id: i + 1,
      startByte: 0,
      currentByte: 0,
      endByte: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      progress: 0,
      speedBps: 0,
      status: 'pending',
      stolenFrom: null
    }));

    const buildUiSegments = () => {
      const bucketCount = Math.min(16, totalSegments);
      const perBucket = Math.ceil(totalSegments / bucketCount);
      const uiSegs = [];
      for (let b = 0; b < bucketCount; b += 1) {
        const slice = segStates.slice(b * perBucket, (b + 1) * perBucket);
        const doneCount = slice.filter((x) => x.status === 'completed').length;
        const activeCount = slice.filter((x) => x.status === 'downloading').length;
        const bytes = slice.reduce((acc, x) => acc + x.downloadedBytes, 0);
        const pct = slice.length ? Math.round((doneCount / slice.length) * 100) : 0;
        uiSegs.push({
          id: b + 1,
          startByte: b * perBucket,
          currentByte: b * perBucket + doneCount,
          endByte: Math.min(totalSegments, (b + 1) * perBucket) - 1,
          downloadedBytes: bytes,
          totalBytes: bytes || 1,
          progress: pct,
          speedBps: slice.reduce((acc, x) => acc + (x.speedBps || 0), 0),
          status: doneCount === slice.length ? 'completed' : (activeCount > 0 ? 'downloading' : 'pending'),
          stolenFrom: null
        });
      }
      return uiSegs;
    };

    let completedSegments = 0;
    let downloadedTotalBytes = 0;

    for (let i = 0; i < totalSegments; i += 1) {
      const seg = parsed.segments[i];
      const segFilename = `seg_${String(i).padStart(6, '0')}.ts`;
      const segPath = path.join(hlsWorkDir, segFilename);
      const savedSeg = playlistIdentityMatched && previousState?.segments ? previousState.segments[String(i)] : null;
      const segInitKey = getInitMapKey(seg.initMap);
      const keyObj = seg.key;
      const activeKeySha = keyObj?.uri && keyCache.has(keyObj.uri) ? keyCache.get(keyObj.uri).sha256 : null;

      let validResume = false;
      if (savedSeg && fs.existsSync(segPath)) {
        try {
          const stat = fs.statSync(segPath);
          const sameIdentity =
            savedSeg.uri === seg.url &&
            String(savedSeg.sequenceId ?? savedSeg.sequence) === String(seg.sequenceId) &&
            (savedSeg.initMapKey || null) === (segInitKey || null) &&
            (savedSeg.key?.method || null) === (keyObj?.method || null) &&
            (savedSeg.key?.uri || null) === (keyObj?.uri || null) &&
            (savedSeg.key?.iv || null) === (keyObj?.iv || null) &&
            (!keyObj || keyObj.method !== 'AES-128' || (savedSeg.key?.keySha256 && savedSeg.key.keySha256 === activeKeySha));

          if (sameIdentity && stat.isFile() && stat.size > 0 && stat.size === savedSeg.size) {
            const diskSha = await computeFileSha256(segPath);
            if (diskSha === savedSeg.sha256) {
              validResume = true;
              segStates[i].status = 'completed';
              segStates[i].downloadedBytes = stat.size;
              segStates[i].totalBytes = stat.size;
              segStates[i].progress = 100;
              completedSegments += 1;
              downloadedTotalBytes += stat.size;
              hlsState.segments[String(i)] = { ...savedSeg };
            }
          }
        } catch {
          validResume = false;
        }
      }

      if (!validResume && fs.existsSync(segPath)) {
        try { fs.unlinkSync(segPath); } catch {}
      }
    }

    persistHlsStateAtomic(statePath, hlsState);

    this._emitStatus('downloading', {
      resumable: true,
      supportsRanges: true,
      activeConnections: concurrency,
      statusText: 'HLS Parçaları İndiriliyor...'
    });

    const startTime = Date.now();
    const hlsSpeedMeter = new RollingSpeedMeter(1500);
    let inFlightTotalBytes = 0;
    let emittedFirstHlsByte = false;
    let lastEmitAt = 0;
    let lastStatePersistAt = Date.now();
    let stateDirty = false;
    let nextIdx = 0;

    const emitLiveHlsProgress = (force = false) => {
      const now = Date.now();
      const liveBytes = downloadedTotalBytes + inFlightTotalBytes;
      if (!force && emittedFirstHlsByte && now - lastEmitAt < 100) return;
      if (liveBytes > 0) emittedFirstHlsByte = true;
      lastEmitAt = now;

      const meterSpeed = hlsSpeedMeter.getSpeedBps(now);
      const elapsedSec = Math.max(0.05, (now - startTime) / 1000);
      const speedBps = meterSpeed > 0 ? meterSpeed : Math.round(liveBytes / elapsedSec);
      const avgSegSize = completedSegments > 0
        ? downloadedTotalBytes / completedSegments
        : (liveBytes > 0 ? Math.max(liveBytes, 64 * 1024) : 0);
      const estimatedTotal = avgSegSize > 0
        ? Math.max(liveBytes, Math.round(avgSegSize * totalSegments))
        : null;
      let progress;
      if (completedSegments === totalSegments) {
        progress = 99.5;
      } else if (estimatedTotal && estimatedTotal > 0) {
        progress = Math.min(99.5, Number(((liveBytes / estimatedTotal) * 100).toFixed(1)));
      } else {
        progress = Math.min(99.5, Number(((completedSegments / totalSegments) * 100).toFixed(1)));
      }
      const remainingBytes = estimatedTotal ? Math.max(0, estimatedTotal - liveBytes) : 0;
      const etaSeconds = estimatedTotal && speedBps > 0 ? Math.round(remainingBytes / speedBps) : null;

      this._emitProgress({
        downloadedBytes: liveBytes,
        totalBytes: estimatedTotal,
        progress,
        speedBps,
        etaSeconds,
        activeConnections: concurrency,
        segments: buildUiSegments()
      });
    };

    const worker = async () => {
      while (!this._paused && !this._canceled && !batchAc.signal.aborted && !fatalError) {
        const idx = nextIdx;
        nextIdx += 1;
        if (idx >= totalSegments) break;

        if (segStates[idx].status === 'completed') continue;

        const seg = parsed.segments[idx];
        const segFilename = `seg_${String(idx).padStart(6, '0')}.ts`;
        const segPath = path.join(hlsWorkDir, segFilename);
        const tmpSeg = `${segPath}.${attemptId}.tmp`;
        segStates[idx].status = 'downloading';

        let segAttemptInFlight = 0;
        try {
          const t0 = Date.now();
          let res;
          let lastSegErr = null;
          for (let retry = 0; retry < 3; retry += 1) {
            if (this._paused || this._canceled || batchAc.signal.aborted) return;
            if (segAttemptInFlight > 0) {
              inFlightTotalBytes = Math.max(0, inFlightTotalBytes - segAttemptInFlight);
              segAttemptInFlight = 0;
            }
            try {
              res = await requestBuffer(seg.url, {
                headers: scopeHeadersForOrigin(headers, initialOrigin, seg.url),
                timeoutMs: 25000,
                signal: batchAc.signal,
                proxyUrl: this._proxyUrl,
                initialOrigin,
                throttleFn,
                onChunk: (chunkBytes) => {
                  if (chunkBytes <= 0) return;
                  segAttemptInFlight += chunkBytes;
                  inFlightTotalBytes += chunkBytes;
                  segStates[idx].downloadedBytes = segAttemptInFlight;
                  hlsSpeedMeter.record(chunkBytes);
                  emitLiveHlsProgress(!emittedFirstHlsByte);
                },
                ...ssrfOpts
              });
              lastSegErr = null;
              break;
            } catch (segErr) {
              if (isDiskFull(segErr)) throw normalizeDiskError(segErr);
              lastSegErr = segErr;
              if (segErr && (segErr.isSsrfBlocked || segErr.isProxyError)) break;
              if (this._paused || this._canceled || batchAc.signal.aborted || retry >= 2) break;
              try {
                await abortableSleep(250 * (retry + 1), batchAc.signal);
              } catch {
                return;
              }
            }
          }
          if (lastSegErr) throw lastSegErr;
          if (this._paused || this._canceled || batchAc.signal.aborted) return;

          let dataBuf = res.buffer;
          let keySha256 = null;
          if (seg.key && seg.key.method === 'AES-128' && seg.key.uri) {
            const keyEntry = await fetchKey(seg.key.uri, batchAc.signal);
            keySha256 = keyEntry.sha256;
            dataBuf = decryptHlsSegmentAes128(dataBuf, keyEntry.buffer, seg.key.iv, seg.sequenceId ?? seg.sequence);
          }

          if (this._paused || this._canceled || batchAc.signal.aborted) return;
          if (!dataBuf.length) throw new Error(`Boş HLS segmenti: ${idx}`);
          await fs.promises.writeFile(tmpSeg, dataBuf);
          if (this._paused || this._canceled || batchAc.signal.aborted) {
            await fs.promises.unlink(tmpSeg).catch(() => {});
            return;
          }
          await fs.promises.rename(tmpSeg, segPath);

          const segSha = crypto.createHash('sha256').update(dataBuf).digest('hex').toLowerCase();
          hlsState.segments[String(idx)] = {
            index: idx,
            sequence: seg.sequence,
            sequenceId: seg.sequenceId,
            uri: seg.url,
            initMapKey: getInitMapKey(seg.initMap),
            key: seg.key
              ? {
                  method: seg.key.method,
                  uri: seg.key.uri || null,
                  iv: seg.key.iv || null,
                  keySha256
                }
              : null,
            file: segFilename,
            size: dataBuf.length,
            sha256: segSha,
            completedAt: Date.now()
          };
          stateDirty = true;
          const nowPersist = Date.now();
          if (nowPersist - lastStatePersistAt >= 1500) {
            lastStatePersistAt = nowPersist;
            stateDirty = false;
            persistHlsStateAtomic(statePath, hlsState);
          }

          const dtSec = Math.max(0.05, (Date.now() - t0) / 1000);
          segStates[idx].status = 'completed';
          segStates[idx].downloadedBytes = dataBuf.length;
          segStates[idx].totalBytes = dataBuf.length;
          segStates[idx].progress = 100;
          segStates[idx].speedBps = Math.round(dataBuf.length / dtSec);

          if (segAttemptInFlight > 0) {
            inFlightTotalBytes = Math.max(0, inFlightTotalBytes - segAttemptInFlight);
            segAttemptInFlight = 0;
          }
          completedSegments += 1;
          downloadedTotalBytes += dataBuf.length;

          emitLiveHlsProgress(completedSegments === totalSegments);
        } catch (err) {
          if (segAttemptInFlight > 0) {
            inFlightTotalBytes = Math.max(0, inFlightTotalBytes - segAttemptInFlight);
            segAttemptInFlight = 0;
          }
          if (this._paused || this._canceled || batchAc.signal.aborted || fatalError) {
            return;
          }
          segStates[idx].status = 'error';
          abortAllWorkers(err);
          return;
        } finally {
          if (segAttemptInFlight > 0) {
            inFlightTotalBytes = Math.max(0, inFlightTotalBytes - segAttemptInFlight);
            segAttemptInFlight = 0;
          }
          await fs.promises.unlink(tmpSeg).catch(() => {});
        }
      }
    };

    const workers = [];
    const workerCount = Math.min(concurrency, totalSegments);
    for (let w = 0; w < workerCount; w += 1) {
      workers.push(worker());
    }

    const workerResults = await Promise.allSettled(workers);
    this._abortControllers.delete(batchAc);

    if (stateDirty) {
      stateDirty = false;
      try { persistHlsStateAtomic(statePath, hlsState); } catch {}
    }

    if (this._paused || this._canceled) return true;
    if (fatalError) throw fatalError;
    for (const r of workerResults) {
      if (r.status === 'rejected') throw r.reason;
    }

    if (segStates.some((seg) => seg.status !== 'completed')) {
      throw new Error('Eksik HLS segmentleri var.');
    }

    // Assembly / Muxing Phase
    this._emitStatus('muxing', {
      progress: 99.5,
      speedBps: 0,
      activeConnections: 0,
      statusText: 'Video Birleştiriliyor...'
    });

    const binStatus = getBinaryStatus();
    const firstSegPath = path.join(hlsWorkDir, `seg_${String(0).padStart(6, '0')}.ts`);
    const firstBytes = fs.existsSync(firstSegPath) ? fs.readFileSync(firstSegPath).subarray(0, 4) : Buffer.alloc(0);
    const isMpegTs = firstBytes[0] === 0x47;
    const hasClip = this._clipStart !== null || this._clipEnd !== null || this._sponsorBlock;
    const requiresFfmpeg = target.audioOnly || hasClip || (target.ext === 'mp4' && isMpegTs);

    const stagedFinalOut = path.join(hlsWorkDir, `muxed_${attemptId}.${target.ext}`);

    if (requiresFfmpeg) {
      if (!binStatus.ffmpegReady || !binStatus.ffmpegPath) {
        const missingErr = new Error('Zorunlu HLS dönüştürme/birleştirme işlemi için ffmpeg gereklidir.');
        missingErr.isFatalMediaError = true;
        throw missingErr;
      }

      const concatEntries = [];
      if (initMapCache.size > 0) {
        // Group consecutive segments sharing each init map into self-contained fMP4 inputs
        let groupIdx = 0;
        let currentKey = '__UNSET__';
        let currentStream = null;
        let currentPath = null;

        const closeGroup = async () => {
          if (!currentStream) return;
          await currentStream.close();
          concatEntries.push(currentPath);
          currentStream = null;
          currentPath = null;
        };

        try {
          for (let i = 0; i < totalSegments; i += 1) {
            const seg = parsed.segments[i];
            const mKey = getInitMapKey(seg.initMap);
            if (mKey !== currentKey) {
              await closeGroup();
              currentKey = mKey;
              currentPath = path.join(hlsWorkDir, `group_${groupIdx}_${attemptId}.mp4`);
              groupIdx += 1;
              currentStream = await fs.promises.open(currentPath, 'w');
              if (mKey && initMapCache.get(mKey)?.buffer) {
                await currentStream.writeFile(initMapCache.get(mKey).buffer);
              }
            }
            const segmentPath = path.join(hlsWorkDir, `seg_${String(i).padStart(6, '0')}.ts`);
            await currentStream.writeFile(await fs.promises.readFile(segmentPath));
          }
          await closeGroup();
        } catch (groupErr) {
          await currentStream?.close().catch(() => {});
          throw groupErr;
        }
      } else {
        for (let i = 0; i < totalSegments; i += 1) {
          concatEntries.push(path.join(hlsWorkDir, `seg_${String(i).padStart(6, '0')}.ts`));
        }
      }

      const concatListPath = path.join(hlsWorkDir, 'concat.txt');
      const listLines = concatEntries.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`);
      fs.writeFileSync(concatListPath, listLines.join('\n'), 'utf8');

      // SponsorBlock support if requested on HLS YouTube / stream
      let keepIntervals = null;
      if (this._sponsorBlock) {
        const vid = extractYouTubeVideoId(this.task.url || url);
        let sponsorSegments = [];
        if (vid) {
          const spDetail = await fetchSponsorBlockSegmentsDetailed(vid, this._proxyUrl, 5000, ssrfOpts);
          if (spDetail.status === 'error') {
            const spErr = new Error(`SponsorBlock sorgusu başarısız oldu: ${spDetail.error}`);
            spErr.isSponsorBlockError = true;
            spErr.isFatalMediaError = true;
            throw spErr;
          }
          sponsorSegments = spDetail.segments;
        }
        let verifiedDur = parsed.totalDuration > 0 ? parsed.totalDuration : null;
        if ((!verifiedDur || verifiedDur <= 0) && (sponsorSegments.length > 0 || (this._clipStart !== null && this._clipEnd === null))) {
          verifiedDur = await probeDurationWithFfprobe(binStatus.ffprobePath, concatEntries[0]);
        }
        if (sponsorSegments.length > 0) {
          keepIntervals = computeKeepIntervals(verifiedDur, this._clipStart, this._clipEnd, sponsorSegments);
          if (keepIntervals.length === 0) {
            const emptyErr = new Error('Tüm video aralığı SponsorBlock bölümleri tarafından kapsandığı için çıktı üretilemedi.');
            emptyErr.isSponsorBlockError = true;
            emptyErr.isFatalMediaError = true;
            throw emptyErr;
          }
        }
      }

      if (keepIntervals && keepIntervals.length > 1) {
        const partClips = [];
        for (let idx = 0; idx < keepIntervals.length; idx += 1) {
          const iv = keepIntervals[idx];
          const partClipPath = path.join(hlsWorkDir, `clip_part_${idx}_${attemptId}.${target.ext}`);
          partClips.push(partClipPath);
          const partArgs = ['-y', '-f', 'concat', '-safe', '0', '-i', concatListPath];
          if (iv.start > 0) partArgs.push('-ss', String(iv.start));
          if (iv.end !== null) partArgs.push('-to', String(iv.end));
          if (target.audioOnly) {
            partArgs.push('-vn', target.ext === 'mp3' ? '-acodec' : '-c:a', target.ext === 'mp3' ? 'libmp3lame' : 'aac', '-b:a', target.ext === 'mp3' ? '320k' : '192k');
          } else {
            partArgs.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-c:a', 'aac', '-movflags', '+faststart');
          }
          partArgs.push(partClipPath);
          await this._runFfmpegAsync(binStatus.ffmpegPath, partArgs, 180000);
          if (this._paused || this._canceled) return true;
        }
        const clipConcatPath = path.join(hlsWorkDir, `clip_concat_${attemptId}.txt`);
        fs.writeFileSync(clipConcatPath, partClips.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'), 'utf8');
        await this._runFfmpegAsync(
          binStatus.ffmpegPath,
          ['-y', '-f', 'concat', '-safe', '0', '-i', clipConcatPath, '-c', 'copy',
            ...(target.audioOnly ? audioMetadataArgs(this.task) : []), stagedFinalOut],
          180000
        );
      } else {
        const ffArgs = ['-y', '-f', 'concat', '-safe', '0', '-i', concatListPath];
        const iv = keepIntervals && keepIntervals.length === 1
          ? keepIntervals[0]
          : { start: this._clipStart, end: this._clipEnd };
        if (iv.start !== null && iv.start > 0) {
          ffArgs.push('-ss', String(iv.start));
        }
        if (iv.end !== null) {
          ffArgs.push('-to', String(iv.end));
        }
        if (target.audioOnly) {
          ffArgs.push(...audioMetadataArgs(this.task));
          if (target.ext === 'mp3') {
            ffArgs.push('-vn', '-acodec', 'libmp3lame', '-b:a', '320k', stagedFinalOut);
          } else {
            ffArgs.push('-vn', '-c:a', 'aac', '-b:a', '192k', stagedFinalOut);
          }
        } else if (hasClip) {
          ffArgs.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-c:a', 'aac', '-movflags', '+faststart', stagedFinalOut);
        } else {
          ffArgs.push('-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart', stagedFinalOut);
        }
        // IMPORTANT (Bulgu #43): Never catch FFmpeg failure and fall back to raw TS output!
        await this._runFfmpegAsync(binStatus.ffmpegPath, ffArgs, 180000);
      }
      if (this._paused || this._canceled) return true;

      if (!fs.existsSync(stagedFinalOut) || fs.statSync(stagedFinalOut).size <= 0) {
        throw new Error('FFmpeg birleştirme çıktısı oluşturulamadı veya boş kaldı.');
      }
      const publishedPath = await this._publishMediaOutput(stagedFinalOut, target);
      if (!publishedPath) return true;
      target.savePath = publishedPath;
      this.task.savePath = publishedPath;
      this.task.filename = path.basename(publishedPath);
    } else {
      const publishedPath = await this._concatSegmentsRaw(hlsWorkDir, parsed.segments, initMapCache, target);
      if (!publishedPath) return true;
      target.savePath = publishedPath;
      this.task.savePath = publishedPath;
      this.task.filename = path.basename(publishedPath);
    }

    if (this._paused || this._canceled) return true;
    const finalStat = fs.statSync(target.savePath);
    if (finalStat.size <= 0) {
      throw new Error('HLS çıktı dosyası boş.');
    }
    this._hlsWorkDir = null;
    try { fs.rmSync(hlsWorkDir, { recursive: true, force: true }); } catch {}

    this._emitStatus('completed', {
      savePath: target.savePath,
      filename: path.basename(target.savePath),
      fileCreatedByTask: true,
      totalBytes: finalStat.size,
      downloadedBytes: finalStat.size,
      progress: 100,
      speedBps: 0,
      etaSeconds: 0,
      activeConnections: 0,
      completedAt: Date.now(),
      statusText: 'Tamamlandı',
      segments: buildUiSegments()
    });

    return true;
  }

  async _concatSegmentsRaw(hlsWorkDir, segmentsOrCount, initMapOrBuffer, targetOrDestPath) {
    const tmpOut = path.join(hlsWorkDir, `raw_out_${process.pid}_${crypto.randomBytes(4).toString('hex')}.tmp`);
    // One awaited write at a time provides backpressure and propagates disk errors.
    const output = await fs.promises.open(tmpOut, 'wx');
    const targetObj = typeof targetOrDestPath === 'string'
      ? { savePath: targetOrDestPath }
      : targetOrDestPath;
    try {
      if (this._paused || this._canceled) {
        await output.close();
        try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {}
        return null;
      }
      if (typeof segmentsOrCount === 'number') {
        if (initMapOrBuffer && Buffer.isBuffer(initMapOrBuffer)) {
          await output.writeFile(initMapOrBuffer);
        }
        for (let i = 0; i < segmentsOrCount; i += 1) {
          if (this._paused || this._canceled) {
            await output.close();
            try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {}
            return null;
          }
          const segPath = path.join(hlsWorkDir, `seg_${String(i).padStart(6, '0')}.ts`);
          await output.writeFile(await fs.promises.readFile(segPath));
        }
      } else {
        const segments = segmentsOrCount || [];
        let activeInitKey = null;
        for (let i = 0; i < segments.length; i += 1) {
          if (this._paused || this._canceled) {
            await output.close();
            try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {}
            return null;
          }
          const seg = segments[i];
          const initKey = seg?.initMap?.uri ? `${seg.initMap.uri}::${seg.initMap.byteRange || ''}` : null;
          if (initKey && initKey !== activeInitKey) {
            const initEntry = initMapOrBuffer instanceof Map ? initMapOrBuffer.get(initKey) : null;
            if (initEntry && initEntry.buffer) {
              await output.writeFile(initEntry.buffer);
            }
            activeInitKey = initKey;
          }
          const segPath = path.join(hlsWorkDir, `seg_${String(i).padStart(6, '0')}.ts`);
          await output.writeFile(await fs.promises.readFile(segPath));
        }
      }
      await output.close();
      if (this._paused || this._canceled) {
        try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {}
        return null;
      }
      const publishedPath = await this._publishMediaOutput(tmpOut, targetObj);
      if (!publishedPath) {
        try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {}
        return null;
      }
      return publishedPath;
    } catch (err) {
      await output.close().catch(() => {});
      try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {}
      throw err;
    }
  }

  _findVerifiedOutputInStaging(stagingDir, detectedFinalPath, preferredExt) {
    // A printed destination must pass the same checks as a scanned file.
    const isAuxiliary = file => subtitleExtension.test(file) ||
      !/\.(?:mp[234]|m4[av]|webm|mkv|mov|avi|flv|ogg|oga|ogv|opus|aac|flac|wav|ts|m2ts|3gp|wm[av]|mka|asf|mpg|mpeg)$/i.test(file) ||
      /\.(?:part_\d+|seg_\d+|part_audio|temp|part|f\d+)\.[^.]+$/i.test(file);

    if (!fs.existsSync(stagingDir)) return null;
    const candidates = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!entry.isFile() || isAuxiliary(entry.name)) continue;
        const lower = entry.name.toLowerCase();

        try {
          const st = fs.statSync(full);
          if (st.size > 0) {
            candidates.push({ path: full, size: st.size, mtimeMs: st.mtimeMs, ext: path.extname(lower).slice(1) });
          }
        } catch {}
      }
    };
    walk(stagingDir);
    if (candidates.length === 0) return null;
    const printed = detectedFinalPath && candidates.find(c => path.resolve(c.path) === path.resolve(detectedFinalPath));
    if (printed) return printed.path;

    candidates.sort((a, b) => {
      const aMatch = preferredExt && a.ext === preferredExt.toLowerCase() ? 1 : 0;
      const bMatch = preferredExt && b.ext === preferredExt.toLowerCase() ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
      if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
      return b.size - a.size;
    });
    return candidates[0].path;
  }

  async _runYtDlp(url, headers, target) {
    if (this._paused || this._canceled) return;
    await awaitPendingYtDlpUpdate();
    if (this._paused || this._canceled) return;

    const ssrfOpts = this._getSsrfOptions();
    await assertPublicHttpTarget(url, ssrfOpts);
    if (this._paused || this._canceled) return;

    const cookiesArrPre = extractCookiesArray(this.task.headers || {});
    const cookiesCountPre = Array.isArray(cookiesArrPre) ? cookiesArrPre.length : 0;
    const isYouTubePre = /(?:youtube\.com|youtu\.be)/i.test(url);
    const warmCachedPre = getCachedYtInfo(url, cookiesCountPre, this._proxyUrl, {
      headers,
      cookiesDigest: buildCookiesDigest(cookiesArrPre || []),
      allowPrivate: this._allowPrivateNetwork
    });
    const quickBin = getBinaryStatus();
    const binStatus = !this._selectLanguages && (!target.audioOnly || quickBin.ytDlpReady) && (warmCachedPre || isYouTubePre) && quickBin.ffmpegReady
      ? quickBin
      : await ensureBinaries({ autoInstall: true, installFfmpeg: true });
    if (this._paused || this._canceled) return;
    if (!binStatus.ytDlpReady && (this._selectLanguages || (!warmCachedPre && !isYouTubePre))) {
      throw new Error('yt-dlp.exe bulunamadı veya indirilemedi.');
    }

    const isYouTube = /(?:youtube\.com|youtu\.be)/i.test(url);
    const ytVid = isYouTube ? extractYouTubeVideoId(url) : null;
    if (this._sponsorBlock && ytVid) {
      const spCheck = await fetchSponsorBlockSegmentsDetailed(ytVid, this._proxyUrl, 5000, ssrfOpts);
      if (this._paused || this._canceled) return;
      if (spCheck.status === 'error') {
        const spErr = new Error(`SponsorBlock sorgusu başarısız oldu: ${spCheck.error}`);
        spErr.isSponsorBlockError = true;
        throw spErr;
      }
    }

    const cookiesArr = extractCookiesArray(this.task.headers || {});
    this._tempCookieFile = writeTempCookieFile(cookiesArr, url, headers.Cookie || '');

    const stagingDir = this._createTaskStagingDir(target.dirPath);
    const stagingBaseName = sanitizeFilename(target.baseName || 'video', 140);
    const outTemplate = `${stagingBaseName.replaceAll('%', '%%')}.%(ext)s`;
    const args = [
      '--newline',
      '--no-playlist',
      '--no-colors',
      '--ignore-config',
      '--abort-on-unavailable-fragments',
      '--no-mtime',
      '--no-simulate',
      '--legacy-server-connect',
      '--force-ipv4',
      '--retries', '2',
      '--fragment-retries', '2',
      '--file-access-retries', '5',
      '--socket-timeout', '10',
      '--buffer-size', '64K',
      '--http-chunk-size', '10M',
      '--concurrent-fragments', String(Math.max(2, Math.min(4, Number(this.task.connections) || 4))),
      '--js-runtimes', `node:${process.execPath}`,
      '--paths', `home:${stagingDir}`,
      '--paths', `temp:${stagingDir}`,
      '--progress-template', 'download:VOLTDM_PROG:%(progress)j',
      '--progress-template', 'postprocess:VOLTDM_POST:%(progress)j',
      '--print', 'after_move:VOLTDM_FILE:%(filepath)s',
      '-o', outTemplate
    ];

    if (binStatus.ffmpegReady && binStatus.ffmpegPath) {
      args.push('--ffmpeg-location', path.dirname(binStatus.ffmpegPath));
    }

    if (this._clipStart !== null || this._clipEnd !== null) {
      const startExpr = this._clipStart !== null ? formatYtDlpSectionTime(this._clipStart) : '00:00:00';
      const endExpr = this._clipEnd !== null ? formatYtDlpSectionTime(this._clipEnd) : 'inf';
      args.push('--download-sections', `*${startExpr}-${endExpr}`, '--force-keyframes-at-cuts');
    }

    if (this._sponsorBlock) {
      args.push('--sponsorblock-remove', 'sponsor,selfpromo');
    }

    const q = String(this.task.quality || this.task.formatId || 'best');
    if (target.audioOnly) {
      if (binStatus.ffmpegReady) {
        if (target.ext === 'mp3') {
          args.push('-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0');
        } else {
          args.push('-f', 'ba[ext=m4a]/ba/b', '-x', '--audio-format', 'm4a');
        }
      } else {
        args.push('-f', target.ext === 'm4a' ? 'ba[ext=m4a]/ba/b' : 'ba/b');
      }
    } else if (binStatus.ffmpegReady) {
      const presetMap = {
        best: 'bv*[ext=mp4][protocol!*=m3u8]+ba[ext=m4a][protocol!*=m3u8]/bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b/best',
        '2160p': 'bv*[height<=2160][ext=mp4][protocol!*=m3u8]+ba[ext=m4a][protocol!*=m3u8]/bv*[height<=2160][ext=mp4]+ba[ext=m4a]/bv*[height<=2160]+ba/b[height<=2160]/best',
        '1440p': 'bv*[height<=1440][ext=mp4][protocol!*=m3u8]+ba[ext=m4a][protocol!*=m3u8]/bv*[height<=1440][ext=mp4]+ba[ext=m4a]/bv*[height<=1440]+ba/b[height<=1440]/best',
        '1080p': 'bv*[height<=1080][ext=mp4][protocol!*=m3u8]+ba[ext=m4a][protocol!*=m3u8]/bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/best',
        '720p': 'bv*[height<=720][ext=mp4][protocol!*=m3u8]+ba[ext=m4a][protocol!*=m3u8]/bv*[height<=720][ext=mp4]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720]/best',
        '480p': 'bv*[height<=480][ext=mp4]+ba[ext=m4a]/bv*[height<=480]+ba/b[height<=480]/best',
        '360p': 'bv*[height<=360][ext=mp4]+ba[ext=m4a]/bv*[height<=360]+ba/b[height<=360]/best',
        '240p': 'bv*[height<=240][ext=mp4]+ba[ext=m4a]/bv*[height<=240]+ba/b[height<=240]/best'
      };
      const selector = presetMap[q] || `${q}+ba[ext=m4a]/${q}+ba/${q}/best`;
      args.push('-f', selector, '--merge-output-format', 'mp4');
    } else {
      const progMap = {
        best: 'b[ext=mp4]/b/best',
        '2160p': 'b[height<=2160][ext=mp4]/b[ext=mp4]/b/best',
        '1440p': 'b[height<=1440][ext=mp4]/b[ext=mp4]/b/best',
        '1080p': 'b[height<=1080][ext=mp4]/b[ext=mp4]/b/best',
        '720p': 'b[height<=720][ext=mp4]/b[ext=mp4]/b/best',
        '480p': 'b[height<=480][ext=mp4]/b[ext=mp4]/b/best',
        '360p': 'b[height<=360][ext=mp4]/b[ext=mp4]/b/best',
        '240p': 'b[height<=240][ext=mp4]/b[ext=mp4]/b/best'
      };
      const selector = progMap[q] || `b[ext=mp4]/b/best`;
      args.push('-f', selector);
    }

    if (this._selectLanguages) {
      args.push('--progress-delta', '0.5');
      appendLanguageArgs(args, this.task, binStatus.ffmpegReady);
    }
    let detectedFinalPath = null;
    let stderrTail = '';

    let cover = audioTagArgs(target, binStatus.ffmpegReady).includes('--embed-thumbnail');
    let processor = '';
    const runAttempt = async (extraFlags = [], useHeaders = true) => {
      const relay = await this._openYtDlpRelay();
      try {
        const flags = [...extraFlags, '--proxy', relay.url];
        try {
          await spawnAttempt(flags, useHeaders);
        } catch (err) {
          if (!cover || this._paused || this._canceled || !isCoverFailure(err, processor)) throw err;
          cover = false;
          detectedFinalPath = null;
          // Keep partial cover-processing output separate from the clean retry.
          args[args.indexOf('-o') + 1] = 'audio-retry.%(ext)s';
          await spawnAttempt(flags, useHeaders);
        }
      } finally {
        relay.close();
      }
    };
    const spawnAttempt = (extraFlags, useHeaders) => new Promise((resolve, reject) => {
      if (this._paused || this._canceled) {
        return resolve();
      }
      this._emitStatus('downloading', {
        resumable: true,
        supportsRanges: true,
        activeConnections: Number(this.task.connections) || 8,
        statusText: 'Video İndiriliyor...'
      });
      stderrTail = '';
      processor = '';
      const rateLimitArgs = buildYtDlpRateLimitArgs(this._getEffectiveSpeedLimitBps());
      const fullArgs = [...args, ...rateLimitArgs, ...audioTagArgs(target, binStatus.ffmpegReady, cover), ...extraFlags];
      if (useHeaders) {
        appendHeaderArgs(fullArgs, headers, this._tempCookieFile);
      }
      fullArgs.push(url);
      const spawnArgs = [...(binStatus.ytDlpPrefixArgs || []), ...fullArgs];
      const proc = spawn(binStatus.ytDlpCmd, spawnArgs, {
        shell: false,
        windowsHide: true,
        cwd: stagingDir,
        env: ytDlpSpawnEnv({ NO_PROXY: '' })
      });
      this._proc = proc;
      activeYtDlpProcesses.add(proc);
      this._emitProgress({
        downloadedBytes: 0,
        progress: 0,
        speedBps: 0,
        activeConnections: Math.max(8, Math.min(16, Number(this.task.connections) || 8))
      });

      let lineBuffer = '';
      const handleLine = (rawLine) => {
        const line = rawLine.trim();
        if (!line) return;

        if (line.startsWith('VOLTDM_PROG:')) {
          try {
            const p = JSON.parse(line.slice('VOLTDM_PROG:'.length));
            const downloaded = Number(p.downloaded_bytes || 0);
            const total = Number(p.total_bytes || p.total_bytes_estimate || 0) || null;
            const speed = Number(p.speed || 0) || 0;
            const eta = typeof p.eta === 'number' ? Math.round(p.eta) : null;
            let pct = 0;
            if (total && total > 0) {
              pct = Math.min(99.5, Number(((downloaded / total) * 100).toFixed(1)));
            } else if (p.fragment_index && p.fragment_count) {
              pct = Math.min(99.5, Number(((p.fragment_index / p.fragment_count) * 100).toFixed(1)));
            }

            const segments = [];
            if (p.fragment_count && p.fragment_count > 1) {
              const segCount = Math.min(8, p.fragment_count);
              const doneRatio = p.fragment_index / p.fragment_count;
              for (let s = 0; s < segCount; s += 1) {
                const segProg = Math.max(0, Math.min(100, Math.round((doneRatio * segCount - s) * 100)));
                segments.push({
                  id: s + 1,
                  startByte: 0,
                  currentByte: segProg,
                  endByte: 100,
                  downloadedBytes: Math.round(downloaded / segCount),
                  totalBytes: total ? Math.round(total / segCount) : 0,
                  progress: segProg,
                  speedBps: segProg > 0 && segProg < 100 ? Math.round(speed / segCount) : 0,
                  status: segProg >= 100 ? 'completed' : (segProg > 0 ? 'downloading' : 'pending'),
                  stolenFrom: null
                });
              }
            }

            this._emitProgress({
              downloadedBytes: downloaded,
              totalBytes: total,
              progress: pct,
              speedBps: Math.round(speed),
              etaSeconds: eta,
              segments: segments.length ? segments : this.task.segments
            });
          } catch {
            // ignore malformed JSON line
          }
        } else if (line.startsWith('VOLTDM_POST:')) {
          try {
            const post = JSON.parse(line.slice('VOLTDM_POST:'.length));
            processor = post.status === 'finished' ? '' : post.postprocessor || '';
          } catch { processor = ''; }
          this._emitStatus('muxing', {
            progress: 99.5,
            speedBps: 0,
            statusText: target.audioOnly ? 'Ses Dönüştürülüyor...' : 'Ses ve Görüntü Birleştiriliyor...'
          });
        } else if (line.startsWith('VOLTDM_FILE:')) {
          const fp = line.slice('VOLTDM_FILE:'.length).trim();
          if (fp) detectedFinalPath = path.isAbsolute(fp) ? fp : path.resolve(stagingDir, fp);
        } else {
          const mergeMatch = line.match(/^\[Merger\] Merging formats into "(.+)"$/);
          const extractMatch = line.match(/^\[ExtractAudio\] Destination: (.+)$/);
          const destMatch = line.match(/^\[download\] Destination: (.+)$/);
          const alreadyMatch = line.match(/^\[download\] (.+) has already been downloaded$/);
          const candidateRaw = mergeMatch?.[1] || extractMatch?.[1] || (!detectedFinalPath && destMatch?.[1]) || alreadyMatch?.[1] || null;
          if (candidateRaw) {
            detectedFinalPath = path.isAbsolute(candidateRaw) ? candidateRaw : path.resolve(stagingDir, candidateRaw);
          }
        }
      };

      proc.stdout.on('data', (chunk) => {
        lineBuffer += chunk.toString('utf8');
        const parts = lineBuffer.split(/\r?\n/);
        lineBuffer = (parts.pop() || '').slice(-65536);
        for (const part of parts) handleLine(part);
      });

      proc.stderr.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1500);
      });

      proc.on('error', (err) => {
        activeYtDlpProcesses.delete(proc);
        this._proc = null;
        reject(err);
      });

      proc.on('close', (code) => {
        if (lineBuffer) handleLine(lineBuffer);
        activeYtDlpProcesses.delete(proc);
        this._proc = null;
        if (this._paused || this._canceled) {
          return resolve();
        }
        if (code !== 0) {
          return reject(new Error(stderrTail.trim() || `yt-dlp hata kodu: ${code}`));
        }
        resolve();
      });
    });

    const cookiesCount = Array.isArray(cookiesArr) ? cookiesArr.length : 0;
    const selectorArgIdx = args.indexOf('-f');
    const activeSelector = selectorArgIdx !== -1 ? args[selectorArgIdx + 1] : 'b[ext=mp4]/b/best';
    const warmCachedInfo = getCachedYtInfo(url, cookiesCount, this._proxyUrl, {
      headers,
      cookiesDigest: buildCookiesDigest(cookiesArr || []),
      allowPrivate: this._allowPrivateNetwork
    });

    try {
      // Prefer yt-dlp for audio so warm probes also get embedded artwork.
      if (!this._selectLanguages && !cover && (isYouTube || (warmCachedInfo && !warmCachedInfo.is_live))) {
        const directRes = await this._fallbackDirectStreamDownload(
          url,
          headers,
          target,
          activeSelector,
          binStatus,
          cookiesCount,
          stagingDir
        );
        if (directRes === '__USE_YTDLP__') {
          await runAttempt();
        } else if (directRes) {
          detectedFinalPath = directRes;
        }
      } else {
        try {
          await runAttempt([], true);
        } catch (firstErr) {
          if (isDiskFull(firstErr)) throw normalizeDiskError(firstErr);
          if (this._paused || this._canceled) return;
          const hadBrowserHeaders = Boolean(
            this._tempCookieFile || headers.Cookie || headers['User-Agent'] || headers.Referer || headers.Origin
          );
          let activeErr = firstErr;
          if (hadBrowserHeaders) {
            try {
              await runAttempt([], false);
              activeErr = null;
            } catch (cleanErr) {
              if (this._paused || this._canceled) return;
              if (isDiskFull(cleanErr)) throw normalizeDiskError(cleanErr);
              activeErr = cleanErr;
            }
          }
          if (activeErr) {
            const msg = String(activeErr?.message || '');
            const isTlsOrEdgeError = /INVALID_SESSION_ID|SSL:|TLS|CERTIFICATE_VERIFY_FAILED|ECONNRESET|EPROTO|Giving up after|timed out/i.test(msg);
            if (this._selectLanguages || !isTlsOrEdgeError) {
              throw activeErr;
            }
            const fallbackPath = await this._fallbackDirectStreamDownload(
              url,
              headers,
              target,
              activeSelector,
              binStatus,
              cookiesCount,
              stagingDir
            );
            if (!fallbackPath || fallbackPath === '__USE_YTDLP__') throw activeErr;
            detectedFinalPath = fallbackPath;
          }
        }
      }

      if (this._paused || this._canceled) return;

      // Verify ownership strictly inside task-isolated stagingDir (Bulgu #13)
      const stagedOutput = this._findVerifiedOutputInStaging(stagingDir, detectedFinalPath, target.ext);
      if (!stagedOutput) {
        throw new Error('yt-dlp indirmesi hazırlık dizininde geçerli (boyutu > 0) bir çıktı dosyası üretmedi.');
      }

      const actualExt = path.extname(stagedOutput) || `.${target.ext}`;
      const desiredBase = path.parse(target.savePath).name;
      const desiredDest = path.join(target.dirPath, `${desiredBase}${actualExt}`);

      const finalDest = await this._publishMediaOutput(stagedOutput, target, desiredDest);
      if (!finalDest) return;
      if (this.task.subtitleLangs.length || this.task.embedSubtitles) {
        for (const file of fs.readdirSync(stagingDir, { withFileTypes: true })) {
          if (!file.isFile() || !file.name.startsWith(stagingBaseName + '.')) continue;
          const suffix = file.name.slice(stagingBaseName.length);
          if (!/^\.[\w-]+\.\w+$/.test(suffix) || !subtitleExtension.test(suffix)) continue;
          const dest = path.join(target.dirPath, path.parse(finalDest).name + suffix);
          this._publishOutputSafely(path.join(stagingDir, file.name), target, dest);
        }
      }
      target.savePath = finalDest;
      this.task.savePath = finalDest;
      this.task.filename = path.basename(finalDest);

      const finalStat = fs.statSync(finalDest);
      if (!finalStat.isFile() || finalStat.size <= 0) {
        throw new Error('Taşınan çıktı dosyası doğrulanamadı.');
      }

      this._emitStatus('completed', {
        savePath: finalDest,
        filename: path.basename(finalDest),
        fileCreatedByTask: true,
        totalBytes: finalStat.size,
        downloadedBytes: finalStat.size,
        progress: 100,
        speedBps: 0,
        etaSeconds: 0,
        activeConnections: 0,
        completedAt: Date.now(),
        statusText: 'Tamamlandı'
      });
    } finally {
      if (this._tempCookieFile) {
        try {
          if (fs.existsSync(this._tempCookieFile)) fs.unlinkSync(this._tempCookieFile);
        } catch {
          unlinkFileWithRetry(this._tempCookieFile);
        }
        this._tempCookieFile = null;
      }
      this._cleanupStagingDir(stagingDir);
    }
  }

  _expandMirrorUrls(rawUrl) {
    const candidates = [rawUrl];
    const seen = new Set([rawUrl]);
    try {
      const parsed = new URL(rawUrl);
      // Restrict mirror host rewriting strictly to YouTube's googlevideo.com CDN
      if (!/(?:^|\.)googlevideo\.com$/i.test(parsed.hostname)) {
        return candidates;
      }
      const mnParam = parsed.searchParams.get('mn') || '';
      const nodes = mnParam.split(',').map((s) => s.trim()).filter((s) => /^[a-z0-9-]+$/i.test(s));
      const fvipRaw = (parsed.searchParams.get('fvip') || '').trim();
      const fvip = /^\d{1,2}$/.test(fvipRaw) ? fvipRaw : null;
      const rrMatch = parsed.hostname.match(/^rr(\d+)(---|\.)/i);
      if (nodes.length > 1 && parsed.hostname.includes(nodes[0])) {
        for (let i = 1; i < nodes.length; i += 1) {
          const targetNode = nodes[i];
          if (rrMatch) {
            const origRr = rrMatch[1];
            const sep = rrMatch[2];
            const vipOrder = [];
            for (const v of [fvip, origRr, '1', '2', '3', '4', '5']) {
              if (v && !vipOrder.includes(v)) vipOrder.push(v);
              if (vipOrder.length >= 4) break;
            }
            for (const vip of vipOrder) {
              const cloned = new URL(rawUrl);
              cloned.hostname = parsed.hostname
                .replace(/^rr\d+(---|\.)/i, `rr${vip}${sep}`)
                .replace(nodes[0], targetNode);
              if (!/(?:^|\.)googlevideo\.com$/i.test(cloned.hostname)) continue;
              const href = cloned.toString();
              if (!seen.has(href)) {
                seen.add(href);
                candidates.push(href);
              }
            }
          } else {
            const cloned = new URL(rawUrl);
            cloned.hostname = parsed.hostname.replace(nodes[0], targetNode);
            if (!/(?:^|\.)googlevideo\.com$/i.test(cloned.hostname)) continue;
            const href = cloned.toString();
            if (!seen.has(href)) {
              seen.add(href);
              candidates.push(href);
            }
          }
        }
      }
    } catch {
      // ignore invalid URL
    }
    return candidates;
  }

  _pickFormatsFromInfo(info, target, binStatus) {
    if (!info || info.is_live || !Array.isArray(info.formats)) return null;
    const directFormats = info.formats.filter(
      (f) => f && f.url && /^https?:/i.test(f.url) && !/m3u8/i.test(f.protocol || '')
    );
    if (directFormats.length === 0) return null;

    const audioFormats = directFormats
      .filter((f) => f.vcodec === 'none' && f.acodec && f.acodec !== 'none')
      .sort((a, b) => {
        const aM4a = a.ext === 'm4a' || (a.acodec || '').includes('mp4a') ? 1 : 0;
        const bM4a = b.ext === 'm4a' || (b.acodec || '').includes('mp4a') ? 1 : 0;
        if (aM4a !== bM4a) return bM4a - aM4a;
        return (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0);
      });

    if (target.audioOnly) {
      if (audioFormats.length > 0) return [audioFormats[0]];
      const anyProg = directFormats.find((f) => f.acodec && f.acodec !== 'none');
      return anyProg ? [anyProg] : null;
    }

    const q = String(this.task.quality || this.task.formatId || 'best');
    const explicitIds = q.split('+').map((s) => s.trim()).filter(Boolean);
    if (explicitIds.length > 0 && !['best', '2160p', '1440p', '1080p', '720p', '480p', '360p', '240p'].includes(q)) {
      const explicitMatches = explicitIds
        .map((fid) => directFormats.find((f) => String(f.format_id) === fid))
        .filter(Boolean);
      if (explicitMatches.length === explicitIds.length) {
        if (explicitMatches.length === 1 && explicitMatches[0].acodec === 'none' && binStatus.ffmpegReady && audioFormats[0]) {
          return [explicitMatches[0], audioFormats[0]];
        }
        if (explicitMatches.length === 1 && explicitMatches[0].acodec !== 'none') {
          return explicitMatches;
        }
        if (explicitMatches.length >= 2 && binStatus.ffmpegReady) {
          return explicitMatches.slice(0, 2);
        }
      }
    }

    const heightMatch = q.match(/^(\d{3,4})p$/i);
    const maxHeight = heightMatch ? parseInt(heightMatch[1], 10) : Infinity;

    const progFormats = directFormats
      .filter((f) => f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none' && (f.height || 0) <= maxHeight)
      .sort((a, b) => {
        if ((b.height || 0) !== (a.height || 0)) return (b.height || 0) - (a.height || 0);
        const aMp4 = a.ext === 'mp4' ? 1 : 0;
        const bMp4 = b.ext === 'mp4' ? 1 : 0;
        if (aMp4 !== bMp4) return bMp4 - aMp4;
        return (b.tbr || 0) - (a.tbr || 0);
      });

    if (binStatus.ffmpegReady && audioFormats.length > 0) {
      const videoOnly = directFormats
        .filter((f) => f.vcodec && f.vcodec !== 'none' && (!f.acodec || f.acodec === 'none') && (f.height || 0) <= maxHeight)
        .sort((a, b) => {
          if ((b.height || 0) !== (a.height || 0)) return (b.height || 0) - (a.height || 0);
          const aMp4 = a.ext === 'mp4' ? 1 : 0;
          const bMp4 = b.ext === 'mp4' ? 1 : 0;
          if (aMp4 !== bMp4) return bMp4 - aMp4;
          if ((b.fps || 0) !== (a.fps || 0)) return (b.fps || 0) - (a.fps || 0);
          return (b.tbr || 0) - (a.tbr || 0);
        });

      const bestV = videoOnly[0];
      const bestP = progFormats[0];
      if (bestV && (!bestP || (bestV.height || 0) > (bestP.height || 0) || bestV.ext === 'mp4')) {
        return [bestV, audioFormats[0]];
      }
      if (bestP) return [bestP];
    }

    return progFormats[0] ? [progFormats[0]] : null;
  }

  _maybeApplyInfoToTarget(info, target) {
    if (!info || !info.title || !target || !target.savePath) return;
    const currentBase = path.basename(target.savePath, path.extname(target.savePath));
    const clipTag = this._getClipTag();
    const strippedBase = clipTag && currentBase.endsWith(clipTag)
      ? currentBase.slice(0, -clipTag.length).trim()
      : currentBase;
    const isPlaceholder = /^(watch|video|videoplayback|stream|media|embed|index|[a-z0-9-]+-\d{8}-\d{6})(\s*\(\d+\))?$/i.test(strippedBase);
    if (!isPlaceholder) return;

    const cleanTitle = sanitizeFilename(String(info.title).replace(/\.[^.]+$/, '')) + clipTag;
    if (!cleanTitle) return;
    const nextSavePath = resolveUniqueFilePath(target.dirPath, cleanTitle, target.ext);
    target.savePath = nextSavePath;
    target.baseName = path.parse(nextSavePath).name;
    this.task.title = info.title;
    this.task.savePath = nextSavePath;
    this.task.filename = path.basename(nextSavePath);
  }

  /**
   * Probes Range support & exact totalBytes via a 1-byte Range request (bytes=0-0),
   * following redirects with full SSRF & origin-scoped header enforcement.
   */
  _probeDirectStreamRange(rawUrl, streamHeaders, options = {}) {
    const {
      proxyCfg = null,
      forceTls12 = false,
      initialOrigin = getNormalizedOrigin(rawUrl),
      redirectDepth = 0,
      ssrfOpts = this._getSsrfOptions()
    } = options;

    if (redirectDepth > 6) {
      return Promise.resolve({ ok: false, supportsRange: false });
    }

    return new Promise((resolve, reject) => {
      const run = async () => {
        if (this._paused || this._canceled) {
          return resolve({ ok: false, aborted: true, supportsRange: false });
        }
        const ssrfCheck = await assertPublicHttpTarget(rawUrl, {
          ...ssrfOpts,
          requireResolvedIp: Boolean(proxyCfg && !shouldAllowPrivateNetwork(ssrfOpts))
        });
        const parsed = new URL(rawUrl);
        const scopedHeaders = scopeHeadersForOrigin(streamHeaders, initialOrigin, rawUrl);
        const reqHeaders = {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: '*/*',
          ...scopedHeaders,
          Range: 'bytes=0-0'
        };
        const reqOpts = {
          method: 'GET',
          family: 4,
          timeout: proxyCfg ? 8000 : 4000,
          _publicOnly: !shouldAllowPrivateNetwork(ssrfOpts),
          headers: reqHeaders
        };
        if (proxyCfg && !shouldAllowPrivateNetwork(ssrfOpts) && Array.isArray(ssrfCheck?.addresses) && ssrfCheck.addresses.length > 0) {
          reqOpts._pinnedIp = ssrfCheck.addresses[0].address;
        }
        const guardedLookup = createGuardedDnsLookup(ssrfOpts);
        if (guardedLookup && !proxyCfg) {
          reqOpts.lookup = guardedLookup;
        }

        const ac = new AbortController();
        this._abortControllers.add(ac);
        let settled = false;
        const finish = (val) => {
          if (settled) return;
          settled = true;
          this._abortControllers.delete(ac);
          resolve(val);
        };
        const fail = (err) => {
          if (settled) return;
          settled = true;
          this._abortControllers.delete(ac);
          if (err && (err.isSsrfBlocked || err.isProxyError)) return reject(err);
          resolve({ ok: false, supportsRange: false });
        };

        const req = issueHttpRequest(parsed, rawUrl, reqOpts, proxyCfg, forceTls12, (res) => {
          const status = res.statusCode || 0;
          res.resume();
          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
            this._abortControllers.delete(ac);
            settled = true;
            let redirUrl;
            try {
              redirUrl = new URL(res.headers.location, rawUrl).toString();
            } catch {
              return resolve({ ok: false, supportsRange: false });
            }
            return this._probeDirectStreamRange(redirUrl, streamHeaders, {
              proxyCfg,
              forceTls12,
              initialOrigin,
              redirectDepth: redirectDepth + 1,
              ssrfOpts
            }).then(resolve, reject);
          }

          if (status === 206) {
            const cr = String(res.headers['content-range'] || '');
            const m = cr.match(/^\s*bytes\s+(\d+)-(\d+)\/(\d+)\s*$/i);
            const totalBytes = m ? parseInt(m[3], 10) : 0;
            const rawEtag = typeof res.headers.etag === 'string' ? res.headers.etag.trim() : '';
            const strongEtag = rawEtag && !/^w\//i.test(rawEtag) ? rawEtag : null;
            const lastModified = typeof res.headers['last-modified'] === 'string' ? res.headers['last-modified'].trim() : null;
            if (m && parseInt(m[1], 10) === 0 && totalBytes > 0) {
              return finish({
                ok: true,
                supportsRange: true,
                totalBytes,
                finalUrl: rawUrl,
                etag: strongEtag,
                lastModified
              });
            }
          }
          finish({ ok: status >= 200 && status < 300, supportsRange: false, finalUrl: rawUrl });
        });

        const onAbort = () => {
          try { req.destroy(new Error('Aborted')); } catch {}
        };
        ac.signal.addEventListener('abort', onAbort, { once: true });
        req.on('close', () => ac.signal.removeEventListener('abort', onAbort));
        req.on('timeout', () => req.destroy(new Error('Probe timeout')));
        req.on('error', fail);
        req.end();
      };
      run().catch((err) => {
        if (err && (err.isSsrfBlocked || err.isProxyError)) return reject(err);
        resolve({ ok: false, supportsRange: false });
      });
    });
  }

  /**
   * High-speed multi-segment parallel HTTP Range downloader for direct media streams (>= 512 KB).
   * Uses 4-8 parallel Range connections with <= 8 MB chunks (defeating YouTube/CDN single-stream throttling)
   * and dynamic work-stealing down to 256 KB chunks.
   */
  async _downloadDirectStreamParallelRange(streamUrl, streamHeaders, destPath, probeInfo, options = {}) {
    const {
      proxyCfg = null,
      forceTls12 = false,
      onPartProgress = null,
      initialOrigin = getNormalizedOrigin(streamUrl),
      ssrfOpts = this._getSsrfOptions()
    } = options;

    const totalBytes = probeInfo.totalBytes;
    const safeTag = sanitizeFilename(String(this.task.id || 'job'), 24);
    const tmpPath = `${destPath}.${safeTag}.voltdm.part`;
    this._ownedTempFiles.add(tmpPath);
    ensureDirSync(path.dirname(destPath));

    const maxConns = Math.max(4, Math.min(16, Number(this.task.connections) || 12));
    const maxBySize = Math.max(1, Math.floor(totalBytes / (64 * 1024)));
    const concurrency = Math.max(2, Math.min(maxConns, maxBySize));

    // Cap each Range request to <= 8 MB so YouTube googlevideo.com & CDNs stay unthrottled
    const MAX_CHUNK_BYTES = 8 * 1024 * 1024;
    const MIN_STEAL_HALF = 128 * 1024;
    const targetChunk = Math.min(MAX_CHUNK_BYTES, Math.max(64 * 1024, Math.ceil(totalBytes / concurrency)));

    const segments = [];
    let cursor = 0;
    let nextSegId = 1;
    while (cursor < totalBytes) {
      const end = Math.min(totalBytes - 1, cursor + targetChunk - 1);
      segments.push({
        id: nextSegId++,
        startByte: cursor,
        currentByte: cursor,
        reservedByte: cursor,
        endByte: end,
        status: 'pending',
        retries: 0
      });
      cursor = end + 1;
    }

    const speedMeter = new RollingSpeedMeter(1500);
    let totalDownloaded = 0;
    let lastEmit = 0;
    let emittedFirstByte = false;
    let fatalError = null;
    let fallbackToSingle = false;

    const emitProgress = (force = false) => {
      const now = Date.now();
      if (!force && emittedFirstByte && now - lastEmit < 100) return;
      if (totalDownloaded > 0) emittedFirstByte = true;
      lastEmit = now;
      if (typeof onPartProgress === 'function') {
        onPartProgress(totalDownloaded, totalBytes);
        return;
      }
      const speedBps = speedMeter.getSpeedBps(now);
      const pct = totalBytes > 0 ? Math.min(99.5, Number(((totalDownloaded / totalBytes) * 100).toFixed(1))) : 0;
      const etaSeconds = speedBps > 0 && totalBytes > totalDownloaded
        ? Math.max(0, Math.ceil((totalBytes - totalDownloaded) / speedBps))
        : 0;
      this._emitProgress({
        downloadedBytes: totalDownloaded,
        totalBytes,
        progress: pct,
        speedBps,
        etaSeconds,
        activeConnections: segments.filter((s) => s.status === 'downloading').length
      });
    };

    const fileHandle = await fs.promises.open(tmpPath, 'w+');

    const tryWorkSteal = () => {
      let best = null;
      let maxRem = 0;
      let bestFloor = 0;
      for (const s of segments) {
        if (s.status !== 'downloading') continue;
        const floor = Math.max(s.currentByte, s.reservedByte || s.currentByte);
        const rem = s.endByte - floor + 1;
        if (rem >= MIN_STEAL_HALF * 2 && rem > maxRem) {
          maxRem = rem;
          best = s;
          bestFloor = floor;
        }
      }
      if (!best) return null;
      const rem = best.endByte - bestFloor + 1;
      const mid = bestFloor + Math.floor(rem / 2);
      if (mid <= bestFloor || mid > best.endByte) return null;
      const oldEnd = best.endByte;
      best.endByte = mid - 1;
      const stolen = {
        id: nextSegId++,
        startByte: mid,
        currentByte: mid,
        reservedByte: mid,
        endByte: oldEnd,
        status: 'pending',
        retries: 0
      };
      segments.push(stolen);
      return stolen;
    };

    const fetchSegment = (seg, reqUrl, depth = 0) => new Promise((resolve, reject) => {
      const run = async () => {
        if (this._paused || this._canceled || fatalError || fallbackToSingle) {
          return resolve();
        }
        if (seg.currentByte > seg.endByte) {
          seg.status = 'completed';
          return resolve();
        }
        if (depth > 6) {
          return reject(new Error('Çok fazla yönlendirme (redirect)'));
        }
        const ssrfCheck = await assertPublicHttpTarget(reqUrl, {
          ...ssrfOpts,
          requireResolvedIp: Boolean(proxyCfg && !shouldAllowPrivateNetwork(ssrfOpts))
        });
        const parsed = new URL(reqUrl);
        const rangeStart = seg.currentByte;
        const rangeEnd = seg.endByte;
        const scopedHeaders = scopeHeadersForOrigin(streamHeaders, initialOrigin, reqUrl);
        const reqHeaders = {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: '*/*',
          ...scopedHeaders,
          Range: `bytes=${rangeStart}-${rangeEnd}`
        };
        const reqOpts = {
          method: 'GET',
          family: 4,
          timeout: proxyCfg ? 10000 : 6000,
          _publicOnly: !shouldAllowPrivateNetwork(ssrfOpts),
          headers: reqHeaders
        };
        if (proxyCfg && !shouldAllowPrivateNetwork(ssrfOpts) && Array.isArray(ssrfCheck?.addresses) && ssrfCheck.addresses.length > 0) {
          reqOpts._pinnedIp = ssrfCheck.addresses[0].address;
        }
        const guardedLookup = createGuardedDnsLookup(ssrfOpts);
        if (guardedLookup && !proxyCfg) {
          reqOpts.lookup = guardedLookup;
        }

        const ac = new AbortController();
        this._abortControllers.add(ac);
        let settled = false;
        const doneOk = () => {
          if (settled) return;
          settled = true;
          this._abortControllers.delete(ac);
          resolve();
        };
        const doneErr = (err) => {
          if (settled) return;
          settled = true;
          this._abortControllers.delete(ac);
          reject(err);
        };

        let gotResponse = false;
        const req = issueHttpRequest(parsed, reqUrl, reqOpts, proxyCfg, forceTls12, (res) => {
          gotResponse = true;
          const status = res.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
            res.resume();
            this._abortControllers.delete(ac);
            settled = true;
            let nextUrl;
            try {
              nextUrl = new URL(res.headers.location, reqUrl).toString();
            } catch (e) {
              return reject(e);
            }
            return fetchSegment(seg, nextUrl, depth + 1).then(resolve, reject);
          }

          if (status === 200) {
            res.resume();
            fallbackToSingle = true;
            return doneOk();
          }
          if (status !== 206) {
            res.resume();
            return doneErr(new Error(`HTTP ${status} from ${parsed.hostname}`));
          }

          // Strict Content-Range (start, end, total) & validator (ETag + Last-Modified) verification
          const cr = String(res.headers['content-range'] || '');
          const m = cr.match(/^\s*bytes\s+(\d+)-(\d+)\/(\d+|\*)\s*$/i);
          const crStart = m ? parseInt(m[1], 10) : -1;
          const crEnd = m ? parseInt(m[2], 10) : -1;
          if (!m || crStart !== rangeStart || crEnd < rangeStart || crEnd > rangeEnd) {
            res.resume();
            fallbackToSingle = true;
            return doneOk();
          }
          const respTotal = m[3] !== '*' ? parseInt(m[3], 10) : null;
          if (respTotal !== null && respTotal !== totalBytes) {
            res.resume();
            return doneErr(new Error(`Kaynak boyutu değişti (${respTotal} !== ${totalBytes})`));
          }
          if (probeInfo.etag && res.headers.etag) {
            const rEtag = String(res.headers.etag).trim();
            if (!/^w\//i.test(rEtag) && rEtag !== probeInfo.etag) {
              res.resume();
              return doneErr(new Error('Kaynak ETag doğrulaması uyuşmadı'));
            }
          }
          if (probeInfo.lastModified && res.headers['last-modified']) {
            const rLm = String(res.headers['last-modified']).trim();
            if (rLm !== probeInfo.lastModified) {
              res.resume();
              return doneErr(new Error('Kaynak Last-Modified doğrulaması uyuşmadı'));
            }
          }

          try { req.setTimeout(25000); } catch {}
          let writeChain = Promise.resolve();
          const failAfterPendingWrites = (err) => {
            writeChain.finally(() => {
              if (seg.currentByte > seg.endByte) return doneOk();
              doneErr(err);
            });
          };
          res.on('data', (chunk) => {
            if (settled) return;
            res.pause();
            writeChain = writeChain.then(async () => {
              if (settled || this._paused || this._canceled || fatalError || fallbackToSingle) {
                try { req.destroy(); } catch {}
                doneOk();
                return;
              }
              const preAllowed = seg.endByte - seg.currentByte + 1;
              if (preAllowed <= 0) {
                // Segment endByte was shrunk by work-stealing; cleanly stop this request
                try { req.destroy(); } catch {}
                seg.status = 'completed';
                doneOk();
                return;
              }
              const preSlice = chunk.length > preAllowed ? chunk.subarray(0, preAllowed) : chunk;
              if (this._getEffectiveSpeedLimitBps() > 0) {
                await this._throttleBytes(preSlice.length, ac.signal);
              }
              if (settled || this._paused || this._canceled || fatalError || fallbackToSingle) {
                try { req.destroy(); } catch {}
                doneOk();
                return;
              }
              // Re-check boundary AFTER async throttle and reserve byte span synchronously before fileHandle.write
              const maxAllowed = seg.endByte - seg.currentByte + 1;
              if (maxAllowed <= 0) {
                try { req.destroy(); } catch {}
                seg.status = 'completed';
                doneOk();
                return;
              }
              const slice = preSlice.length > maxAllowed ? preSlice.subarray(0, maxAllowed) : preSlice;
              const writeOffset = seg.currentByte;
              seg.reservedByte = Math.max(seg.reservedByte || writeOffset, writeOffset + slice.length);
              let written = 0;
              while (written < slice.length) {
                const w = await fileHandle.write(slice, written, slice.length - written, writeOffset + written);
                if (!w || w.bytesWritten <= 0) throw new Error('Parça disk yazma hatası');
                written += w.bytesWritten;
              }
              seg.currentByte += slice.length;
              if (seg.reservedByte < seg.currentByte) seg.reservedByte = seg.currentByte;
              totalDownloaded += slice.length;
              speedMeter.record(slice.length);
              emitProgress(false);

              if (seg.currentByte > seg.endByte) {
                try { req.destroy(); } catch {}
                seg.status = 'completed';
                doneOk();
                return;
              }
              if (!settled && !res.destroyed) {
                res.resume();
              }
            }).catch(err => {
              doneErr(err);
              req.destroy();
            });
          });

          res.on('end', () => {
            writeChain.then(() => {
              if (settled) return;
              if (seg.currentByte > seg.endByte) {
                seg.status = 'completed';
                doneOk();
              } else {
                doneErr(new Error(`Eksik parça (${seg.currentByte - seg.startByte}/${seg.endByte - seg.startByte + 1})`));
              }
            }, doneErr);
          });
          res.on('close', () => {
            if (settled) return;
            writeChain.finally(() => {
              if (settled) return;
              if (seg.currentByte > seg.endByte) {
                seg.status = 'completed';
                return doneOk();
              }
              if (this._paused || this._canceled || fatalError || fallbackToSingle) {
                return doneOk();
              }
              doneErr(new Error(`Parça bağlantısı erken kapandı (${seg.currentByte - seg.startByte}/${seg.endByte - seg.startByte + 1})`));
            });
          });
          res.on('error', failAfterPendingWrites);
          req.removeAllListeners('error');
          req.on('error', failAfterPendingWrites);
        });

        const onAbort = () => {
          try { req.destroy(new Error('Aborted')); } catch {}
        };
        ac.signal.addEventListener('abort', onAbort, { once: true });
        req.on('close', () => {
          ac.signal.removeEventListener('abort', onAbort);
          if (!gotResponse && !settled) {
            if (this._paused || this._canceled || fatalError || fallbackToSingle) {
              doneOk();
            } else {
              doneErr(new Error(`İstek yanıt alınmadan kapandı (${parsed.hostname})`));
            }
          }
        });
        req.on('timeout', () => req.destroy(new Error(`Timeout connecting to ${parsed.hostname}`)));
        req.on('error', (err) => {
          if (seg.currentByte > seg.endByte) return doneOk();
          doneErr(err);
        });
        req.end();
      };
      run().catch(reject);
    });

    const workerLoop = async () => {
      while (!this._paused && !this._canceled && !fatalError && !fallbackToSingle) {
        let seg = segments.find((s) => s.status === 'pending');
        if (!seg) {
          seg = tryWorkSteal();
        }
        if (!seg) break;
        seg.status = 'downloading';
        while (seg.status === 'downloading' && !this._paused && !this._canceled && !fatalError && !fallbackToSingle) {
          try {
            await fetchSegment(seg, probeInfo.finalUrl || streamUrl, 0);
            if (seg.currentByte > seg.endByte) {
              seg.status = 'completed';
            }
          } catch (err) {
            if (err && (err.isSsrfBlocked || err.isProxyError)) {
              fatalError = err;
              return;
            }
            if (fatalError) return;
            if (isDiskFull(err)) {
              fatalError = normalizeDiskError(err);
              for (const controller of this._abortControllers) controller.abort(fatalError);
              return;
            }
            if (/^HTTP (?:401|403|404|410)\b/.test(String(err?.message || ''))) {
              fatalError = err;
              for (const controller of this._abortControllers) controller.abort(fatalError);
              return;
            }
            seg.retries += 1;
            if (seg.retries > 3) {
              fatalError = err;
              return;
            }
            await abortableSleep(300 * seg.retries, null).catch(() => {});
          }
        }
      }
    };

    try {
      const workers = [];
      for (let i = 0; i < concurrency; i += 1) {
        workers.push(workerLoop());
      }
      await Promise.all(workers);

      if (this._paused) {
        await fileHandle.sync().catch(() => {});
        await fileHandle.close().catch(() => {});
        return { ok: true, paused: true, path: destPath };
      }
      if (this._canceled) {
        await fileHandle.close().catch(() => {});
        unlinkFileWithRetry(tmpPath);
        return { ok: true, canceled: true, path: destPath };
      }
      if (isDiskFull(fatalError)) throw fatalError;
      if (fallbackToSingle) {
        await fileHandle.close().catch(() => {});
        unlinkFileWithRetry(tmpPath);
        return { ok: false, fallbackToSingle: true };
      }
      if (fatalError) {
        await fileHandle.close().catch(() => {});
        unlinkFileWithRetry(tmpPath);
        throw fatalError;
      }

      const allDone = segments.every((s) => s.currentByte > s.endByte);
      if (!allDone) {
        await fileHandle.close().catch(() => {});
        unlinkFileWithRetry(tmpPath);
        return { ok: false, fallbackToSingle: true };
      }

      await fileHandle.sync();
      await fileHandle.close();

      const st = fs.statSync(tmpPath);
      if (st.size !== totalBytes) {
        unlinkFileWithRetry(tmpPath);
        return { ok: false, fallbackToSingle: true };
      }
      emitProgress(true);
      moveFileSyncCrossDevice(tmpPath, destPath);
      this._ownedTempFiles.delete(tmpPath);
      return { ok: true, path: destPath };
    } catch (err) {
      try { await fileHandle.close(); } catch {}
      unlinkFileWithRetry(tmpPath);
      throw err;
    }
  }

  _downloadDirectStreamNode(streamUrl, streamHeaders, destPath, options = {}) {
    const {
      forceTls12 = false,
      resumeOffset: initialResumeOffset = 0,
      attempt = 0,
      redirectDepth = 0,
      onPartProgress = null,
      proxyUrl = this._proxyUrl || '',
      initialOrigin = getNormalizedOrigin(streamUrl),
      disableParallelRange = false,
      knownTotalBytes = 0,
      expectedValidator = null
    } = typeof options === 'boolean' ? { forceTls12: options } : options;

    let proxyCfg = null;
    try {
      proxyCfg = parseProxyUrl(proxyUrl);
    } catch (proxyErr) {
      return Promise.reject(proxyErr);
    }

    const ac = new AbortController();
    this._abortControllers.add(ac);
    const ssrfOpts = this._getSsrfOptions();

    return new Promise((resolve, reject) => {
      const finishErr = (err) => {
        this._abortControllers.delete(ac);
        reject(err);
      };

      const startHop = async () => {
        if (this._paused || this._canceled) {
          this._abortControllers.delete(ac);
          return resolve(destPath);
        }

        if (redirectDepth > 6) {
          return finishErr(new Error('Çok fazla yönlendirme (redirect)'));
        }

        let ssrfCheck;
        try {
          ssrfCheck = await assertPublicHttpTarget(streamUrl, {
            ...ssrfOpts,
            requireResolvedIp: Boolean(proxyCfg && !shouldAllowPrivateNetwork(ssrfOpts))
          });
        } catch (ssrfErr) {
          return finishErr(ssrfErr);
        }

        if (this._paused || this._canceled) {
          this._abortControllers.delete(ac);
          return resolve(destPath);
        }

        // Fast multi-segment parallel Range path for streams >= 128 KB (or >= 64 KB on googlevideo.com)
        // Defeats YouTube/CDN single-stream throttling (YouTube throttles non-Range requests to ~45 KB/s!)
        const minParallelBytes = options.assumeRangeSupported === true ? 64 * 1024 : 256 * 1024;
        if (
          !disableParallelRange &&
          initialResumeOffset === 0 &&
          attempt === 0 &&
          redirectDepth === 0 &&
          !this._resumedFromPause
        ) {
          try {
            const skipProbeFast = Boolean(
              knownTotalBytes >= minParallelBytes && options.assumeRangeSupported === true
            );
            const probe = skipProbeFast
              ? {
                  ok: true,
                  supportsRange: true,
                  totalBytes: knownTotalBytes,
                  finalUrl: streamUrl,
                  etag: null,
                  lastModified: null
                }
              : await this._probeDirectStreamRange(streamUrl, streamHeaders, {
                  proxyCfg,
                  forceTls12,
                  initialOrigin,
                  ssrfOpts
                });
            if (probe.aborted) {
              this._abortControllers.delete(ac);
              return resolve(destPath);
            }
            if (probe.ok && knownTotalBytes && probe.totalBytes && probe.totalBytes !== knownTotalBytes) {
              return finishErr(new Error('Media size mismatch during range probe'));
            }
            if (probe.ok && probe.supportsRange && probe.totalBytes >= minParallelBytes) {
              const parRes = await this._downloadDirectStreamParallelRange(
                probe.finalUrl || streamUrl,
                streamHeaders,
                destPath,
                probe,
                {
                  proxyCfg,
                  forceTls12,
                  onPartProgress,
                  initialOrigin,
                  ssrfOpts
                }
              );
              if (parRes && parRes.ok) {
                this._abortControllers.delete(ac);
                return resolve(parRes.path || destPath);
              }
            }
          } catch (parErr) {
            if (isDiskFull(parErr)) return finishErr(normalizeDiskError(parErr));
            if (parErr && (parErr.isSsrfBlocked || parErr.isProxyError)) {
              return finishErr(parErr);
            }
            if (/^HTTP (?:401|403|404|410)\b/.test(String(parErr?.message || ''))) {
              return finishErr(parErr);
            }
            // Fall back cleanly to single-stream download below
          }
        }

        let parsed;
        try {
          parsed = new URL(streamUrl);
        } catch (err) {
          return finishErr(err);
        }

        const isHttps = parsed.protocol === 'https:';
        const safeTag = sanitizeFilename(String(this.task.id || 'job'), 24);
        const tmpPath = `${destPath}.${safeTag}.voltdm.part`;
        this._ownedTempFiles.add(tmpPath);
        ensureDirSync(path.dirname(destPath));

        let resumeOffset = initialResumeOffset;
        if (resumeOffset === 0 && attempt === 0 && redirectDepth === 0) {
          if (this._resumedFromPause && fs.existsSync(tmpPath)) {
            try {
              const st = fs.statSync(tmpPath);
              if (st.size > 0) resumeOffset = st.size;
            } catch {}
          } else {
            try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
          }
        }

        const scopedHeaders = scopeHeadersForOrigin(streamHeaders, initialOrigin, streamUrl);
        const reqHeaders = {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: '*/*',
          ...scopedHeaders
        };
        if (resumeOffset > 0) {
          reqHeaders.Range = `bytes=${resumeOffset}-`;
        } else if (/(?:^|\.)googlevideo\.com$/i.test(parsed.hostname)) {
          // Always include Range on googlevideo.com to avoid YouTube's ~45 KB/s non-Range throttle
          const knownLen = Number(options.knownTotalBytes || 0);
          reqHeaders.Range = knownLen > 0 ? `bytes=0-${knownLen - 1}` : 'bytes=0-';
        }

        const reqOpts = {
          method: 'GET',
          family: 4,
          timeout: proxyCfg ? 8000 : 4000,
          _publicOnly: !shouldAllowPrivateNetwork(ssrfOpts),
          headers: reqHeaders
        };
        if (proxyCfg && !shouldAllowPrivateNetwork(ssrfOpts) && Array.isArray(ssrfCheck?.addresses) && ssrfCheck.addresses.length > 0) {
          reqOpts._pinnedIp = ssrfCheck.addresses[0].address;
        }
        const guardedLookup = createGuardedDnsLookup(ssrfOpts);
        if (guardedLookup && !proxyCfg) {
          reqOpts.lookup = guardedLookup;
        }

        let settled = false;
        let onBodyError = null;

        const req = issueHttpRequest(
          parsed,
          streamUrl,
          reqOpts,
          proxyCfg,
          forceTls12,
          (res) => {
            const status = res.statusCode || 0;
            if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
              res.resume();
              this._abortControllers.delete(ac);
              let redirUrl;
              try {
                redirUrl = new URL(res.headers.location, streamUrl).toString();
              } catch (uErr) {
                return reject(uErr);
              }
              return this._downloadDirectStreamNode(redirUrl, streamHeaders, destPath, {
                knownTotalBytes,
                forceTls12,
                resumeOffset,
                attempt,
                redirectDepth: redirectDepth + 1,
                onPartProgress,
                proxyUrl,
                initialOrigin
              }).then(resolve, reject);
            }

            if (status === 416 && resumeOffset > 0) {
              res.resume();
              this._abortControllers.delete(ac);
              try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
              return this._downloadDirectStreamNode(streamUrl, streamHeaders, destPath, {
                knownTotalBytes,
                forceTls12,
                resumeOffset: 0,
                attempt: attempt + 1,
                redirectDepth,
                onPartProgress,
                proxyUrl,
                initialOrigin
              }).then(resolve, reject);
            }

            if (status < 200 || status >= 300) {
              res.resume();
              this._abortControllers.delete(ac);
              return reject(new Error(`HTTP ${status} from ${parsed.hostname}`));
            }

            try { req.setTimeout(25000); } catch {}

            const contentLength = parseInt(res.headers['content-length'] || '0', 10) || 0;
            const rawRespEtag = typeof res.headers.etag === 'string' ? res.headers.etag.trim() : '';
            const respStrongEtag = rawRespEtag && !/^w\//i.test(rawRespEtag) ? rawRespEtag : null;
            const respLastModified = typeof res.headers['last-modified'] === 'string' ? res.headers['last-modified'].trim() : null;
            const currentValidator = {
              etag: respStrongEtag || expectedValidator?.etag || null,
              lastModified: respLastModified || expectedValidator?.lastModified || null
            };
            let writeStart = 0;
            let writeFlags = 'w';
            let expectedTotal = knownTotalBytes || contentLength || null;
            let expectedEnd = null;

            if (status === 206) {
              const crMatch = String(res.headers['content-range'] || '').match(/^\s*bytes\s+(\d+)-(\d+)\/(\d+|\*)\s*$/i);
              const crStart = crMatch ? parseInt(crMatch[1], 10) : -1;
              const crTotal = crMatch && crMatch[3] !== '*' ? parseInt(crMatch[3], 10) : 0;
              const etagMismatch = Boolean(expectedValidator?.etag && respStrongEtag && respStrongEtag !== expectedValidator.etag);
              const lmMismatch = Boolean(expectedValidator?.lastModified && respLastModified && respLastModified !== expectedValidator.lastModified);
              const crEnd = crMatch ? Number(crMatch[2]) : -1;
              expectedTotal = knownTotalBytes || crTotal;
              expectedEnd = crEnd + 1;
              if (!expectedTotal || (crTotal && crTotal !== expectedTotal) ||
                  crEnd < crStart || crEnd >= expectedTotal ||
                  (contentLength && contentLength !== expectedEnd - crStart) ||
                  (crStart !== resumeOffset && (!resumeOffset || attempt >= 4))) {
                res.resume();
                return finishErr(new Error('Invalid or incomplete media Content-Range'));
              }
              if (crStart !== resumeOffset || etagMismatch || lmMismatch) {
                // Server returned wrong Range offset or changed resource version; restart cleanly from 0
                res.resume();
                this._abortControllers.delete(ac);
                try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
                return this._downloadDirectStreamNode(streamUrl, streamHeaders, destPath, {
                  knownTotalBytes: expectedTotal,
                  forceTls12,
                  resumeOffset: 0,
                  attempt: attempt + 1,
                  redirectDepth,
                  onPartProgress,
                  proxyUrl,
                  initialOrigin,
                  disableParallelRange: true
                }).then(resolve, reject);
              }
              writeStart = resumeOffset;
              if (resumeOffset) writeFlags = 'a';
            } else if (knownTotalBytes && contentLength && knownTotalBytes !== contentLength) {
              res.resume();
              return finishErr(new Error(`Media Content-Length mismatch: expected ${knownTotalBytes}, got ${contentLength}`));
            }

            let sessionBytes = 0;
            let writtenBytes = writeStart;
            const speedMeter = new RollingSpeedMeter(1500);
            let lastEmit = 0;
            let firstChunkEmitted = false;
            const fileStream = fs.createWriteStream(tmpPath, { flags: writeFlags });

            const emitChunkProgress = (force = false) => {
              const now = Date.now();
              if (!force && firstChunkEmitted && now - lastEmit < 150) return;
              firstChunkEmitted = true;
              lastEmit = now;
              if (typeof onPartProgress === 'function') {
                onPartProgress(writtenBytes, expectedTotal);
                return;
              }
              const speedBps = speedMeter.getSpeedBps(now);
              const pct = expectedTotal ? Math.min(99.5, Number(((writtenBytes / expectedTotal) * 100).toFixed(1))) : 0;
              const etaSeconds = expectedTotal && speedBps > 0 ? Math.round((expectedTotal - writtenBytes) / speedBps) : null;
              this._emitProgress({
                downloadedBytes: writtenBytes,
                totalBytes: expectedTotal,
                progress: pct,
                speedBps,
                etaSeconds
              });
            };

            const closeStreamAnd = (cb) => {
              try {
                fileStream.close(() => cb());
              } catch {
                try { fileStream.destroy(); } catch {}
                cb();
              }
            };

            const handleStreamError = (err) => {
              if (settled) return;
              settled = true;
              this._abortControllers.delete(ac);

              if (isDiskFull(err)) {
                res.destroy();
                err = normalizeDiskError(err);
              }
              closeStreamAnd(() => {
                if (this._paused) return resolve(destPath);
                if (this._canceled) {
                  unlinkFileWithRetry(tmpPath);
                  return resolve(destPath);
                }
                if (!forceTls12 && isHttps && isTlsHandshakeError(err) && !err.isSsrfBlocked) {
                  this._downloadDirectStreamNode(streamUrl, streamHeaders, destPath, {
                    knownTotalBytes: expectedTotal,
                    forceTls12: true,
                    resumeOffset: writtenBytes,
                    attempt,
                    redirectDepth,
                    onPartProgress,
                    proxyUrl,
                    initialOrigin
                  }).then(resolve, reject);
                  return;
                }
                const retryable = /ECONNRESET|EPIPE|ETIMEDOUT|Timeout|premature|aborted/i.test(
                  String(err?.code || err?.message || '')
                );
                if (attempt < 4 && retryable && writtenBytes > resumeOffset) {
                  this._downloadDirectStreamNode(streamUrl, streamHeaders, destPath, {
                    knownTotalBytes: expectedTotal,
                    forceTls12,
                    resumeOffset: writtenBytes,
                    attempt: attempt + 1,
                    redirectDepth,
                    onPartProgress,
                    proxyUrl,
                    initialOrigin
                  }).then(resolve, reject);
                  return;
                }
                unlinkFileWithRetry(tmpPath);
                reject(err);
              });
            };

            let chunkChain = Promise.resolve();
            res.on('data', (chunk) => {
              if (settled) return;
              const mustPause = this._getEffectiveSpeedLimitBps() > 0;
              if (mustPause) res.pause();
              chunkChain = chunkChain.then(async () => {
                if (settled || this._paused || this._canceled) return;
                if (this._getEffectiveSpeedLimitBps() > 0) {
                  await this._throttleBytes(chunk.length, ac.signal);
                }
                if (settled || this._paused || this._canceled) return;
                sessionBytes += chunk.length;
                writtenBytes = writeStart + sessionBytes;
                speedMeter.record(chunk.length);
                if (!fileStream.write(chunk)) {
                  res.pause();
                  await new Promise((r) => {
                    const cleanup = () => {
                      fileStream.removeListener('drain', cleanup);
                      fileStream.removeListener('error', cleanup);
                      fileStream.removeListener('close', cleanup);
                      r();
                    };
                    fileStream.once('drain', cleanup);
                    fileStream.once('error', cleanup);
                    fileStream.once('close', cleanup);
                  });
                }
                emitChunkProgress(false);
                if (!settled && !res.destroyed && !this._paused && !this._canceled) {
                  res.resume();
                }
              }).catch(handleStreamError);
            });

            res.on('end', () => {
              chunkChain.then(() => {
                if (!settled) {
                  fileStream.end();
                }
              }, handleStreamError);
            });

            onBodyError = handleStreamError;
            res.on('error', handleStreamError);
            fileStream.on('error', handleStreamError);
            fileStream.on('finish', () => {
              if (settled) return;
              settled = true;
              this._abortControllers.delete(ac);
              fileStream.close(() => {
                if (this._paused) return resolve(destPath);
                if (this._canceled) {
                  unlinkFileWithRetry(tmpPath);
                  return resolve(destPath);
                }
                const incomplete = !res.complete || !writtenBytes ||
                  (expectedEnd !== null && writtenBytes !== expectedEnd) ||
                  (expectedTotal && writtenBytes !== expectedTotal);
                if (incomplete) {
                  if (attempt < 4 && writtenBytes > resumeOffset && writtenBytes < expectedTotal) {
                    this._downloadDirectStreamNode(streamUrl, streamHeaders, destPath, {
                      knownTotalBytes: expectedTotal,
                      forceTls12,
                      resumeOffset: writtenBytes,
                      attempt: attempt + 1,
                      redirectDepth,
                      onPartProgress,
                      proxyUrl,
                      initialOrigin,
                      disableParallelRange: true,
                      expectedValidator: currentValidator
                    }).then(resolve, reject);
                    return;
                  }
                  unlinkFileWithRetry(tmpPath);
                  return reject(new Error(`Eksik akış indirimi (${writtenBytes}/${expectedTotal || '?'})`));
                }
                emitChunkProgress(true);
                try {
                  moveFileSyncCrossDevice(tmpPath, destPath);
                  resolve(destPath);
                } catch (err) {
                  reject(err);
                }
              });
            });
          }
        );

        const onAbort = () => {
          try { req.destroy(new Error('Aborted')); } catch {}
        };
        ac.signal.addEventListener('abort', onAbort, { once: true });
        req.on('close', () => ac.signal.removeEventListener('abort', onAbort));
        req.on('timeout', () => req.destroy(new Error(`Timeout connecting to ${parsed.hostname}`)));
        req.on('error', (err) => {
          if (onBodyError) return onBodyError(err);
          if (settled) return;
          settled = true;
          this._abortControllers.delete(ac);
          if (this._paused || this._canceled) return resolve(destPath);
          if (!forceTls12 && isHttps && isTlsHandshakeError(err) && !err.isSsrfBlocked) {
            this._downloadDirectStreamNode(streamUrl, streamHeaders, destPath, {
              knownTotalBytes,
              forceTls12: true,
              resumeOffset,
              attempt,
              redirectDepth,
              onPartProgress,
              proxyUrl,
              initialOrigin
            }).then(resolve, reject);
            return;
          }
          reject(err);
        });
        req.end();
      };

      startHop().catch(finishErr);
    });
  }

  async _downloadWithMirrors(streamObj, mergedHdrs, destPath, onPartProgress = null) {
    const mirrors = this._expandMirrorUrls(streamObj.url);
    const ordered = mirrors.length > 1 ? [...mirrors.slice(1), mirrors[0]] : mirrors;
    const knownTotalBytes = Number(streamObj.filesize || 0) || 0;
    let lastErr = null;
    let httpErr = null;
    const triedHosts = [];
    for (const candidate of ordered) {
      if (this._paused || this._canceled) return destPath;
      let isGooglevideo = false;
      try {
        const candHost = new URL(candidate).hostname;
        triedHosts.push(candHost);
        isGooglevideo = /(?:^|\.)googlevideo\.com$/i.test(candHost);
      } catch {}
      try {
        return await this._downloadDirectStreamNode(candidate, mergedHdrs, destPath, {
          onPartProgress,
          proxyUrl: this._proxyUrl,
          initialOrigin: getNormalizedOrigin(candidate),
          knownTotalBytes,
          assumeRangeSupported: isGooglevideo || knownTotalBytes >= 256 * 1024
        });
      } catch (err) {
        if (this._paused || this._canceled || err?.name === 'AbortError' || err?.code === 'ABORT_ERR') throw err;
        if (candidate === mirrors[0] && (err?.isSsrfBlocked || err?.isProxyError)) throw err;
        lastErr = err;
        const errMsg = String(err?.message || '');
        if (/^HTTP \d+/.test(errMsg)) {
          httpErr = err;
        }
      }
    }
    throw formatDeadEdgeDiagnostic(httpErr || lastErr || new Error('Akış indirme başarısız'), triedHosts, this._proxyUrl);
  }

  _startLocalRangeRelay(streamsMap, buildMirrorHeaders, onBytes = null) {
    const proxyCfg = parseProxyUrl(this._proxyUrl);
    const activeUpstreamReqs = new Set();
    const ssrfOpts = this._getSsrfOptions();

    const forwardUpstream = async (method, candidates, idx, hdrs, clientReq, clientRes, forceTls12 = false, redirectDepth = 0, initialOrigin = null) => {
      if (this._paused || this._canceled || clientRes.writableEnded) return;
      if (idx >= candidates.length) {
        if (!clientRes.headersSent) {
          clientRes.writeHead(502);
        }
        return clientRes.end('Upstream mirror failed');
      }

      const targetUrl = candidates[idx];
      const originAnchor = initialOrigin || getNormalizedOrigin(targetUrl);
      try {
        await assertPublicHttpTarget(targetUrl, ssrfOpts);
      } catch {
        return forwardUpstream(method, candidates, idx + 1, hdrs, clientReq, clientRes, false, 0, null);
      }

      if (this._paused || this._canceled || clientRes.writableEnded) return;

      let parsed;
      try {
        parsed = new URL(targetUrl);
      } catch {
        return forwardUpstream(method, candidates, idx + 1, hdrs, clientReq, clientRes, false, 0, null);
      }

      const scopedHdrs = scopeHeadersForOrigin(hdrs, originAnchor, targetUrl);
      const reqHeaders = {
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: '*/*',
        ...scopedHdrs
      };
      if (clientReq.headers.range) {
        reqHeaders.Range = clientReq.headers.range;
      }

      const reqOpts = {
        method,
        family: 4,
        timeout: proxyCfg ? 8000 : 4000,
        headers: reqHeaders
      };
      const guardedLookup = createGuardedDnsLookup(ssrfOpts);
      if (guardedLookup && !proxyCfg) {
        reqOpts.lookup = guardedLookup;
      }

      const upReq = issueHttpRequest(parsed, targetUrl, reqOpts, proxyCfg, forceTls12, (upRes) => {
        const status = upRes.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && upRes.headers.location && redirectDepth < 6) {
          upRes.resume();
          activeUpstreamReqs.delete(upReq);
          let redirUrl;
          try {
            redirUrl = new URL(upRes.headers.location, targetUrl).toString();
          } catch {
            return forwardUpstream(method, candidates, idx + 1, hdrs, clientReq, clientRes, false, 0, null);
          }
          const nextCandidates = [...candidates];
          nextCandidates[idx] = redirUrl;
          return forwardUpstream(method, nextCandidates, idx, hdrs, clientReq, clientRes, forceTls12, redirectDepth + 1, originAnchor);
        }

        if (status !== 200 && status !== 206) {
          upRes.resume();
          activeUpstreamReqs.delete(upReq);
          return forwardUpstream(method, candidates, idx + 1, hdrs, clientReq, clientRes, false, 0, null);
        }

        try { upReq.setTimeout(25000); } catch {}
        const outHeaders = { 'Accept-Ranges': 'bytes' };
        for (const hk of ['content-type', 'content-length', 'content-range']) {
          if (upRes.headers[hk]) outHeaders[hk] = upRes.headers[hk];
        }
        clientRes.writeHead(status, outHeaders);
        if (method === 'HEAD') {
          upRes.resume();
          activeUpstreamReqs.delete(upReq);
          return clientRes.end();
        }

        let relayChain = Promise.resolve();
        upRes.on('data', (chunk) => {
          if (clientRes.writableEnded || clientRes.destroyed) return;
          const mustThrottle = this._getEffectiveSpeedLimitBps() > 0;
          if (mustThrottle) upRes.pause();
          relayChain = relayChain.then(async () => {
            if (clientRes.writableEnded || clientRes.destroyed || this._paused || this._canceled) return;
            if (this._getEffectiveSpeedLimitBps() > 0) {
              await this._throttleBytes(chunk.length);
            }
            if (clientRes.writableEnded || clientRes.destroyed || this._paused || this._canceled) return;
            if (typeof onBytes === 'function') onBytes(chunk.length);
            if (!clientRes.write(chunk)) {
              upRes.pause();
              await new Promise((r) => clientRes.once('drain', r));
            }
            if (!upRes.destroyed && !clientRes.destroyed && !this._paused && !this._canceled) {
              upRes.resume();
            }
          }).catch(() => {
            try { clientRes.destroy(); } catch {}
          });
        });
        upRes.on('end', () => {
          relayChain.then(() => {
            activeUpstreamReqs.delete(upReq);
            if (!clientRes.writableEnded) clientRes.end();
          }, () => {
            activeUpstreamReqs.delete(upReq);
            try { clientRes.destroy(); } catch {}
          });
        });
        upRes.on('error', () => {
          activeUpstreamReqs.delete(upReq);
          try { clientRes.destroy(); } catch {}
        });
      });

      activeUpstreamReqs.add(upReq);
      const abortUpstream = () => {
        activeUpstreamReqs.delete(upReq);
        try { upReq.destroy(); } catch {}
      };
      clientReq.once('close', abortUpstream);
      clientRes.once('close', abortUpstream);
      upReq.on('timeout', () => upReq.destroy(new Error('Relay upstream timeout')));
      upReq.on('error', (err) => {
        activeUpstreamReqs.delete(upReq);
        if (clientReq.destroyed || clientRes.writableEnded) return;
        if (!forceTls12 && parsed.protocol === 'https:' && isTlsHandshakeError(err) && !err.isSsrfBlocked) {
          return forwardUpstream(method, candidates, idx, hdrs, clientReq, clientRes, true, redirectDepth, originAnchor);
        }
        forwardUpstream(method, candidates, idx + 1, hdrs, clientReq, clientRes, false, 0, null);
      });
      upReq.end();
    };

    const server = http.createServer((req, res) => {
      const key = (req.url || '').split('?')[0].replace(/^\//, '');
      const streamObj = streamsMap[key];
      if (!streamObj || !streamObj.url) {
        res.writeHead(404);
        return res.end('Not found');
      }
      const mirrors = this._expandMirrorUrls(streamObj.url);
      const ordered = mirrors.length > 1 ? [...mirrors.slice(1), mirrors[0]] : mirrors;
      const hdrs = buildMirrorHeaders(streamObj);
      const method = req.method === 'HEAD' ? 'HEAD' : 'GET';
      forwardUpstream(method, ordered, 0, hdrs, req, res);
    });

    return new Promise((resolve, reject) => {
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        this._localRelayServer = server;
        resolve({
          server,
          baseUrl: `http://127.0.0.1:${addr.port}`,
          close: () => {
            for (const r of activeUpstreamReqs) {
              try { r.destroy(); } catch {}
            }
            activeUpstreamReqs.clear();
            try { server.close(); } catch {}
            if (this._localRelayServer === server) this._localRelayServer = null;
          }
        });
      });
    });
  }

  async _clipViaLocalRelay(info, reqFormats, target, binStatus, buildMirrorHeaders, stagingDir) {
    if (!binStatus.ffmpegReady || !binStatus.ffmpegPath) {
      const err = new Error('Kesit kırpma ve SponsorBlock işlemi için ffmpeg gereklidir.');
      err.isFatalMediaError = true;
      throw err;
    }

    const ssrfOpts = this._getSsrfOptions();
    let sponsorSegments = [];
    if (this._sponsorBlock) {
      if ((info._sponsorStatus === 'ok' || info._sponsorStatus === 'not_found') && Array.isArray(info._sponsorSegments)) {
        sponsorSegments = info._sponsorSegments;
      } else {
        const vid = extractYouTubeVideoId(this.task.url || info.webpage_url);
        if (vid) {
          const spDetail = await fetchSponsorBlockSegmentsDetailed(vid, this._proxyUrl, 5000, ssrfOpts);
          if (spDetail.status === 'error') {
            const spErr = new Error(`SponsorBlock sorgusu başarısız oldu: ${spDetail.error}`);
            spErr.isSponsorBlockError = true;
            spErr.isFatalMediaError = true;
            throw spErr;
          }
          sponsorSegments = spDetail.segments;
        }
      }
    }

    if (this._clipStart === null && this._clipEnd === null && sponsorSegments.length === 0) {
      return false; // Confirmed 404 (no sponsor segments) & no clip requested -> fast direct download
    }

    const videoStream = reqFormats[0];
    const audioStream = reqFormats.length >= 2 ? reqFormats[1] : null;
    const relayStartT0 = Date.now();
    let relayBytes = 0;
    let lastEmit = 0;

    const relay = await this._startLocalRangeRelay(
      { v: videoStream, a: audioStream },
      buildMirrorHeaders,
      (bytes) => {
        relayBytes += bytes;
        const now = Date.now();
        if (now - lastEmit >= 180) {
          lastEmit = now;
          const elapsedSec = Math.max(0.1, (now - relayStartT0) / 1000);
          this._emitProgress({
            downloadedBytes: relayBytes,
            totalBytes: this.task.totalBytes || null,
            progress: Math.min(95, Math.max(5, this.task.progress || 10)),
            speedBps: Math.round(relayBytes / elapsedSec),
            etaSeconds: null
          });
        }
      }
    );

    const activeStageDir = stagingDir || this._createTaskStagingDir(target.dirPath);
    const stagePrefix = sanitizeFilename(target.baseName || 'clip', 100);
    const stagedFinalPath = path.join(activeStageDir, `${stagePrefix}.${target.ext}`);
    const segFiles = [];

    const clipOne = async (iv, destFile) => {
      const ffArgs = ['-y'];
      if (iv.start > 0) ffArgs.push('-ss', String(iv.start));
      if (iv.end !== null) ffArgs.push('-to', String(iv.end));
      ffArgs.push('-i', `${relay.baseUrl}/v`);

      if (audioStream) {
        if (iv.start > 0) ffArgs.push('-ss', String(iv.start));
        if (iv.end !== null) ffArgs.push('-to', String(iv.end));
        ffArgs.push('-i', `${relay.baseUrl}/a`);
      }

      if (target.audioOnly) {
        ffArgs.push('-vn', ...audioMetadataArgs(this.task, info));
        if (target.ext === 'mp3') ffArgs.push('-acodec', 'libmp3lame', '-b:a', '320k');
        else ffArgs.push('-c:a', 'aac', '-b:a', '192k');
      } else {
        ffArgs.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-c:a', 'aac', '-movflags', '+faststart');
      }
      ffArgs.push(destFile);
      await this._runFfmpegAsync(binStatus.ffmpegPath, ffArgs, 300000);
    };

    try {
      let totalDur = typeof info.duration === 'number' && info.duration > 0 ? info.duration : null;
      if ((!totalDur || totalDur <= 0) && (sponsorSegments.length > 0 || (this._clipStart !== null && this._clipEnd === null))) {
        totalDur = await probeDurationWithFfprobe(binStatus.ffprobePath, `${relay.baseUrl}/v`);
      }
      if ((!totalDur || totalDur <= 0) && sponsorSegments.length > 0) {
        const durErr = new Error('SponsorBlock kesimi öncesi video süresi ffprobe ile doğrulanamadı.');
        durErr.isSponsorBlockError = true;
        durErr.isFatalMediaError = true;
        throw durErr;
      }

      const intervals = computeKeepIntervals(totalDur, this._clipStart, this._clipEnd, sponsorSegments);
      if (!intervals || intervals.length === 0) {
        const emptyErr = new Error('SponsorBlock veya kesit aralığı videonun tamamını kapsadığı için çıktı üretilemedi.');
        emptyErr.isSponsorBlockError = true;
        emptyErr.isFatalMediaError = true;
        throw emptyErr;
      }

      this._emitStatus('downloading', {
        resumable: false,
        supportsRanges: true,
        activeConnections: audioStream ? 2 : 1,
        filename: path.basename(target.savePath),
        savePath: target.savePath,
        title: info.title || this.task.title,
        statusText: this._clipStart !== null || this._clipEnd !== null
          ? 'Video Kesiti Hazırlanıyor...'
          : 'Sponsor Bölümleri Kesiliyor...'
      });

      if (intervals.length === 1) {
        await clipOne(intervals[0], stagedFinalPath);
      } else {
        for (let i = 0; i < intervals.length; i += 1) {
          if (this._paused || this._canceled) return null;
          const segFile = path.join(activeStageDir, `${stagePrefix}.seg_${i}.${target.ext}`);
          segFiles.push(segFile);
          await clipOne(intervals[i], segFile);
        }
        if (this._paused || this._canceled) return null;
        this._emitStatus('muxing', {
          progress: 98,
          speedBps: 0,
          activeConnections: 0,
          statusText: 'Kesitler Birleştiriliyor...'
        });
        const concatPath = path.join(activeStageDir, `${stagePrefix}.clip_concat.txt`);
        segFiles.push(concatPath);
        const lines = intervals.map((_, i) => `file '${path.join(activeStageDir, `${stagePrefix}.seg_${i}.${target.ext}`).replace(/\\/g, '/').replace(/'/g, "'\\''")}'`);
        fs.writeFileSync(concatPath, lines.join('\n'), 'utf8');
        await this._runFfmpegAsync(
          binStatus.ffmpegPath,
          ['-y', '-f', 'concat', '-safe', '0', '-i', concatPath, '-c', 'copy',
            ...(target.audioOnly ? audioMetadataArgs(this.task, info) : []), stagedFinalPath],
          180000
        );
      }
      if (this._paused || this._canceled) return null;
      if (!fs.existsSync(stagedFinalPath) || fs.statSync(stagedFinalPath).size <= 0) {
        throw new Error('Kesit/SponsorBlock FFmpeg çıktısı boş kaldı.');
      }
      return stagedFinalPath;
    } finally {
      relay.close();
      for (const sf of segFiles) {
        unlinkFileWithRetry(sf);
      }
    }
  }

  async _fallbackDirectStreamDownload(url, headers, target, selector, binStatus, cookiesCount = 0, stagingDir = null) {
    const isYouTube = /(?:youtube\.com|youtu\.be)/i.test(url);
    const ssrfOpts = this._getSsrfOptions();
    const activeStageDir = stagingDir || this._createTaskStagingDir(target.dirPath);
    const stageBase = path.join(activeStageDir, sanitizeFilename(target.baseName || 'video', 140));
    const extractStreamInfo = async (extraArgs = [], useCookies = true, includeEjsRemote = false) => {
      if (this._paused || this._canceled) return null;
      await awaitPendingYtDlpUpdate();
      if (this._paused || this._canceled) return null;
      const relay = await this._openYtDlpRelay();
      try {
        const jsonArgs = [
          '--dump-single-json',
          '--no-playlist',
          '--no-warnings',
          '--skip-download',
          '--no-colors',
          '--no-cache-dir',
          '--socket-timeout', '8',
          '--legacy-server-connect',
          '--force-ipv4',
          '--retries', '1',
          '--extractor-retries', '1',
          '--fragment-retries', '1',
          '--js-runtimes', `node:${process.execPath}`,
          '--proxy', relay.url,
          ...(includeEjsRemote ? ['--remote-components', 'ejs:github'] : []),
          ...extraArgs,
          '-f', selector
        ];
        appendHeaderArgs(jsonArgs, useCookies ? headers : {}, useCookies ? this._tempCookieFile : null);
        jsonArgs.push(url);

        const output = await new Promise((resolve, reject) => {
          if (this._paused || this._canceled) return resolve('');
          const spawnArgs = [...(binStatus.ytDlpPrefixArgs || []), ...jsonArgs];
          const proc = spawn(binStatus.ytDlpCmd, spawnArgs, {
            shell: false,
            windowsHide: true,
            env: ytDlpSpawnEnv({ NO_PROXY: '' })
          });
          this._proc = proc;
          activeYtDlpProcesses.add(proc);
          let stdout = '';
          let stderr = '';
          let settled = false;
          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            killProcessTree(proc);
            reject(new Error('yt-dlp akış çıkarımı zaman aşımına uğradı (25s).'));
          }, 25000);
          proc.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
          proc.stderr.on('data', (d) => { stderr = (stderr + d.toString('utf8')).slice(-8192); });
          proc.on('error', (err) => {
            clearTimeout(timer);
            activeYtDlpProcesses.delete(proc);
            if (this._proc === proc) this._proc = null;
            if (settled) return;
            settled = true;
            reject(err);
          });
          proc.on('close', (code) => {
            clearTimeout(timer);
            activeYtDlpProcesses.delete(proc);
            if (this._proc === proc) this._proc = null;
            if (settled) return;
            settled = true;
            if (this._paused || this._canceled) return resolve('');
            if (code !== 0) return reject(new Error(stderr.trim() || `yt-dlp JSON hata kodu: ${code}`));
            resolve(stdout.trim());
          });
        });

        if (this._paused || this._canceled || !output) return null;
        const jsonLine = output.split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));
        if (!jsonLine) throw new Error('Doğrudan akış URL alınamadı.');
        const parsed = JSON.parse(jsonLine);
        await validateYtDlpExtractedUrls(parsed, ssrfOpts);
        setCachedYtInfo(url, cookiesCount, parsed, this._proxyUrl, { headers, allowPrivate: this._allowPrivateNetwork });
        return parsed;
      } finally {
        relay.close();
      }
    };

    const pageOrigin = getNormalizedOrigin(url);
    const buildMirrorHeaders = (streamObj) => {
      let isGooglevideo = false;
      try {
        isGooglevideo = /(?:^|\.)googlevideo\.com$/i.test(new URL(streamObj.url).hostname);
      } catch {}
      // Strictly scope caller credentials (Cookie, Authorization, Proxy-Authorization) to the initial page origin
      // so they NEVER leak to third-party CDN hosts or googlevideo.com.
      const scopedCaller = scopeHeadersForOrigin(headers, pageOrigin, streamObj.url);
      if (!isGooglevideo) {
        return { ...(streamObj.http_headers || {}), ...scopedCaller };
      }
      const safeCaller = stripSensitiveHeaders(scopedCaller);
      for (const k of ['Referer', 'referer', 'Origin', 'origin', 'User-Agent', 'user-agent']) {
        delete safeCaller[k];
      }
      return { ...safeCaller, ...(streamObj.http_headers || {}) };
    };

    const downloadWithMirrors = (streamObj, destPath, onPartProgress) =>
      this._downloadWithMirrors(streamObj, buildMirrorHeaders(streamObj), destPath, onPartProgress);

    const runWithInfo = async (info, overrideFormats = null) => {
      if (!info || this._paused || this._canceled) return null;
      if (info.is_live) return '__USE_YTDLP__';

      let reqFormats = overrideFormats || (
        Array.isArray(info.requested_formats) && info.requested_formats.length > 0
          ? info.requested_formats
          : (info.url ? [info] : [])
      );

      if (reqFormats.length === 0) {
        throw new Error('İndirilebilir medya akışı bulunamadı.');
      }

      if (reqFormats.some((rf) => /m3u8/i.test(rf.protocol || '') || /\.m3u8(\?|$)/i.test(rf.url || ''))) {
        const directFallback = this._pickFormatsFromInfo(info, target, binStatus);
        if (directFallback && directFallback.length > 0) {
          reqFormats = directFallback;
        } else {
          return '__USE_YTDLP__';
        }
      }

      this._maybeApplyInfoToTarget(info, target);

      if (this._clipStart !== null || this._clipEnd !== null || this._sponsorBlock) {
        const clippedPath = await this._clipViaLocalRelay(info, reqFormats, target, binStatus, buildMirrorHeaders, activeStageDir);
        if (clippedPath) {
          return clippedPath;
        }
      }

      const partTotals = reqFormats.map((rf) => Number(rf.filesize || rf.filesize_approx || 0) || 0);
      const combinedTotal = partTotals.every((v) => v > 0)
        ? partTotals.reduce((a, b) => a + b, 0)
        : (partTotals.reduce((a, b) => a + b, 0) || null);

      this._emitStatus('downloading', {
        resumable: true,
        supportsRanges: true,
        activeConnections: reqFormats.length,
        totalBytes: combinedTotal,
        filename: path.basename(target.savePath),
        savePath: target.savePath,
        title: info.title || this.task.title,
        statusText: 'Video İndiriliyor...'
      });

      if (reqFormats.length >= 2 && binStatus.ffmpegReady && binStatus.ffmpegPath) {
        const partFiles = reqFormats.map((rf, i) => `${stageBase}.part_${i}.${rf.ext || 'bin'}`);
        const stagedOut = `${stageBase}.${target.ext}`;
        const partDownloaded = new Array(reqFormats.length).fill(0);
        const multiSpeedMeter = new RollingSpeedMeter(1500);
        let prevCombinedDone = 0;
        let lastCombinedEmit = 0;
        let firstMultiByteEmitted = false;

        const handleMultiProgress = (idx, bytes, knownTotal) => {
          partDownloaded[idx] = bytes;
          if (knownTotal && !partTotals[idx]) partTotals[idx] = knownTotal;
          const totalDone = partDownloaded.reduce((a, b) => a + b, 0);
          const delta = Math.max(0, totalDone - prevCombinedDone);
          if (delta > 0) {
            prevCombinedDone = totalDone;
            multiSpeedMeter.record(delta);
          }
          const now = Date.now();
          if (firstMultiByteEmitted && now - lastCombinedEmit < 100) return;
          if (totalDone > 0) firstMultiByteEmitted = true;
          lastCombinedEmit = now;

          const totalSum = partTotals.reduce((a, b) => a + b, 0) || combinedTotal;
          const speedBps = multiSpeedMeter.getSpeedBps(now);
          const pct = totalSum ? Math.min(99.5, Number(((totalDone / totalSum) * 100).toFixed(1))) : 0;
          const etaSeconds = totalSum && speedBps > 0 ? Math.round((totalSum - totalDone) / speedBps) : null;

          this._emitProgress({
            downloadedBytes: totalDone,
            totalBytes: totalSum || null,
            progress: pct,
            speedBps,
            etaSeconds
          });
        };

        try {
          await Promise.all(
            reqFormats.map((rf, i) =>
              downloadWithMirrors(rf, partFiles[i], (b, tot) => handleMultiProgress(i, b, tot))
            )
          );
          if (this._paused || this._canceled) return null;

          this._emitStatus('muxing', {
            progress: 99.5,
            speedBps: 0,
            activeConnections: 0,
            statusText: 'Ses ve Görüntü Birleştiriliyor...'
          });
          await this._runFfmpegAsync(
            binStatus.ffmpegPath,
            ['-y', '-i', partFiles[0], '-i', partFiles[1], '-c', 'copy', stagedOut],
            180000
          );
          if (this._paused || this._canceled) return null;
          return stagedOut;
        } finally {
          if (!this._paused) {
            for (const pf of partFiles) {
              unlinkFileWithRetry(pf);
            }
          }
        }
      }

      const chosen = reqFormats[0];
      const ext = target.audioOnly ? (chosen.ext || target.ext) : (chosen.ext || target.ext || 'mp4');

      if (target.audioOnly && binStatus.ffmpegReady && binStatus.ffmpegPath) {
        const rawAudioPath = `${stageBase}.part_audio.${ext || 'm4a'}`;
        const stagedOut = stageBase + '.' + target.ext;
        const codec = ext === target.ext ? ['-c:a', 'copy']
          : target.ext === 'mp3' ? ['-c:a', 'libmp3lame', '-b:a', '320k'] : ['-c:a', 'aac', '-b:a', '192k'];
        try {
          await downloadWithMirrors(chosen, rawAudioPath);
          if (this._paused || this._canceled) return null;
          this._emitStatus('muxing', {
            progress: 99.5,
            speedBps: 0,
            activeConnections: 0,
            statusText: 'Ses Dönüştürülüyor...'
          });
          await this._runFfmpegAsync(
            binStatus.ffmpegPath,
            ['-y', '-i', rawAudioPath, '-vn', ...codec, ...audioMetadataArgs(this.task, info), stagedOut],
            180000
          );
          if (this._paused || this._canceled) return null;
          return stagedOut;
        } finally {
          if (!this._paused) {
            unlinkFileWithRetry(rawAudioPath);
          }
        }
      }

      const stagedFinal = `${stageBase}.${ext}`;
      return await downloadWithMirrors(chosen, stagedFinal);
    };

    // Fast path: reuse warm cached probe info (for ANY site!) or fast YouTube Innertube extraction (<100ms warm, zero yt-dlp.exe spawn)
    {
      const cacheOpts = { headers, allowPrivate: this._allowPrivateNetwork };
      let fastInfo = getCachedYtInfo(url, cookiesCount, this._proxyUrl, cacheOpts);
      if (!fastInfo && isYouTube) {
        fastInfo = await fastProbeYouTube(url, this._proxyUrl, 3500, ssrfOpts);
        if (fastInfo && !fastInfo.is_live) {
          setCachedYtInfo(url, cookiesCount, fastInfo, this._proxyUrl, cacheOpts);
        }
      }
      if (fastInfo) {
        const cachedFormats = this._pickFormatsFromInfo(fastInfo, target, binStatus);
        if (cachedFormats && cachedFormats.length > 0) {
          try {
            return await runWithInfo(fastInfo, cachedFormats);
          } catch (cacheErr) {
            if (isDiskFull(cacheErr)) throw normalizeDiskError(cacheErr);
            if (this._paused || this._canceled) return null;
            if (cacheErr && (cacheErr.isSsrfBlocked || cacheErr.isProxyError || cacheErr.isSponsorBlockError || cacheErr.isFatalMediaError)) {
              throw cacheErr;
            }
            // Fall through to fresh yt-dlp extraction if cached stream URL expired
          }
        } else if (fastInfo.is_live) {
          return '__USE_YTDLP__';
        }
      }
    }

    const profiles = isYouTube
      ? [
          { extraArgs: [], useCookies: true, includeEjsRemote: false },
          { extraArgs: [], useCookies: false, includeEjsRemote: true },
          { extraArgs: ['--extractor-args', 'youtube:player_client=web_embedded,android_vr'], useCookies: false, includeEjsRemote: false }
        ]
      : [
          { extraArgs: [], useCookies: true, includeEjsRemote: true },
          { extraArgs: [], useCookies: false, includeEjsRemote: true }
        ];

    let lastErr = null;
    for (const profile of profiles) {
      if (this._paused || this._canceled) return null;
      try {
        const info = await extractStreamInfo(profile.extraArgs, profile.useCookies, profile.includeEjsRemote);
        return await runWithInfo(info);
      } catch (err) {
        if (isDiskFull(err)) throw normalizeDiskError(err);
        if (err && (err.isSsrfBlocked || err.isProxyError || err.isSponsorBlockError || err.isFatalMediaError)) {
          throw err;
        }
        lastErr = err;
      }
    }
    throw lastErr || new Error('Doğrudan akış indirme başarısız');
  }
}

function startMediaDownload(task, callbacks = {}) {
  const job = new MediaDownloadJob(task, callbacks);
  job.start();
  return job;
}

module.exports = {
  probePlaylist,
  normalizeMediaLanguages,
  appendLanguageArgs,
  audioTagArgs,
  audioMetadataArgs,
  isCoverFailure,
  compareYtdlpVersions,
  checkYtdlpUpdate,
  isMediaSiteOrStream,
  getBinaryStatus,
  ensureBinaries,
  ensureFfmpegBinary,
  updateYtDlp,
  probeMediaUrl,
  probeMedia: probeMediaUrl,
  prewarmMediaUrl,
  startMediaDownload,
  MediaDownloadJob,
  TokenBucket,
  setGlobalSpeedLimit,
  getGlobalSpeedLimit,
  formatYtDlpLimitRate,
  buildYtDlpRateLimitArgs,
  setGlobalBucket,
  parseProxyUrl,
  parseProxyConfig,
  isPrivateOrReservedIp,
  assertPublicHttpTarget,
  isAllowedBinaryUrl,
  parseSha256Manifest,
  computeFileSha256,
  downloadVerifiedBinary,
  parseHlsPlaylist,
  buildAes128Iv,
  decryptHlsSegmentAes128,
  writeTempCookieFile,
  cleanupStaleTempCookieFiles,
  fetchSponsorBlockSegments,
  fetchSponsorBlockSegmentsDetailed,
  computeKeepIntervals,
  getNormalizedOrigin,
  stripSensitiveHeaders,
  scopeHeadersForOrigin,
  normalizeHeaders,
  probeBinaryVersion
};
