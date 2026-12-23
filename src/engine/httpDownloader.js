'use strict';

const fs = require('fs');
const path = require('path');
const net = require('net');
const tls = require('tls');
const dns = require('dns');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const categorizer = require('./categorizer');

const DEFAULT_USER_AGENT = 'Siphra/1.0';
const BROWSER_FALLBACK_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const DEFAULT_MIN_SPLIT_BYTES = 128 * 1024; // 128 KB minimum half -> splits when remaining >= 256 KB
const MIN_INITIAL_SEGMENT_BYTES = 64 * 1024; // 64 KB floor for initial segmentation (512 KB -> up to 8 parallel segments)
const DEFAULT_MAX_RETRY_AFTER_MS = 3600 * 1000; // 3600s upper bound for Retry-After waits
const BIDI_CONTROL_CHARS_RE = /[\u202A-\u202E\u2066-\u2069\u200E\u200F]/g;

const SENSITIVE_HEADER_KEYS = new Set([
  'cookie',
  'authorization',
  'proxy-authorization'
]);

const SIDECAR_STRIPPED_HEADER_KEYS = new Set([
  'cookie',
  'authorization',
  'proxy-authorization',
  'set-cookie',
  'x-voltdm-token',
  'x-siphra-token',
  'x-api-key',
  'x-auth-token'
]);

function createAbortError(message = 'Operation aborted') {
  const err = new Error(message);
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  return err;
}

function getNormalizedOrigin(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol !== 'http:' && protocol !== 'https:') return null;
    const hostname = parsed.hostname.toLowerCase();
    const defaultPort = protocol === 'https:' ? '443' : '80';
    const port = parsed.port || defaultPort;
    return `${protocol}//${hostname}:${port}`;
  } catch (_) {
    return null;
  }
}

function stripSensitiveHeaders(headers = {}) {
  const clean = {};
  if (!headers || typeof headers !== 'object') return clean;
  for (const [k, v] of Object.entries(headers)) {
    if (SENSITIVE_HEADER_KEYS.has(String(k).toLowerCase())) continue;
    clean[k] = v;
  }
  return clean;
}

function scopeHeadersForUrl(headers = {}, initialOrigin = null, targetUrl = '') {
  if (!headers || typeof headers !== 'object') return {};
  const targetOrigin = getNormalizedOrigin(targetUrl);
  if (!initialOrigin || !targetOrigin || initialOrigin !== targetOrigin) {
    return stripSensitiveHeaders(headers);
  }
  return { ...headers };
}

function sanitizeHeadersForPersistence(headers = {}) {
  const clean = {};
  if (!headers || typeof headers !== 'object') return clean;
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined || v === null || v === '') continue;
    if (SIDECAR_STRIPPED_HEADER_KEYS.has(String(k).toLowerCase())) continue;
    clean[k] = String(v);
  }
  return clean;
}

function normalizeExpectedSha256(raw) {
  if (!raw) return null;
  let val = raw;
  if (typeof raw === 'object') {
    if (raw.algorithm && String(raw.algorithm).toLowerCase().replace(/[^a-z0-9]/g, '') !== 'sha256') {
      return null;
    }
    val = raw.sha256 ?? raw.value ?? raw.hash ?? raw.digest ?? null;
  }
  if (typeof val !== 'string') return null;
  const trimmed = val.trim().replace(/^sha256:/i, '').trim().toLowerCase();
  return trimmed || null;
}

function sanitizeTaskIdForFilename(taskId) {
  const clean = String(taskId || 'task').replace(/[^a-zA-Z0-9._-]/g, '_');
  return clean.slice(0, 80) || 'task';
}

function pathExistsOrSymlinkSync(targetPath) {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch (err) {
    return Boolean(err && err.code !== 'ENOENT');
  }
}

function isPrivateOrReservedIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateOrReservedIp(rawIp) {
  if (!rawIp || typeof rawIp !== 'string') return true;
  const ip = rawIp.split('%')[0].trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (!net.isIPv6(ip)) {
    return true;
  }
  if (ip === '::' || ip === '::1') return true;
  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (ip.startsWith('::ffff:')) {
    const rest = ip.slice(7);
    if (net.isIPv4(rest)) {
      return isPrivateOrReservedIpv4(rest);
    }
    const hexParts = rest.split(':').filter(Boolean);
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrReservedIpv4(v4);
      }
    }
  }
  const firstWord = parseInt(ip.split(':')[0] || '0', 16);
  if (Number.isFinite(firstWord)) {
    if ((firstWord & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((firstWord & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((firstWord & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  }
  return false;
}

function isBlockedLocalHostname(hostname) {
  const h = String(hostname || '').trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  if (net.isIP(h)) {
    return isPrivateOrReservedIp(h);
  }
  return false;
}

async function assertUrlTargetAllowed(parsedUrl, { allowPrivateNetwork = true, isAutoProbe = false } = {}) {
  const protocol = parsedUrl.protocol.toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:') {
    const err = new Error(`Unsupported URL protocol: ${parsedUrl.protocol}`);
    err.code = 'ERR_UNSUPPORTED_PROTOCOL';
    throw err;
  }
  if (allowPrivateNetwork && !isAutoProbe) {
    return null;
  }
  const hostname = parsedUrl.hostname.replace(/^\[|\]$/g, '');
  if (isBlockedLocalHostname(hostname)) {
    const err = new Error(`Blocked private/loopback network target: ${hostname}`);
    err.code = 'ERR_SSRF_BLOCKED';
    err.statusCode = 403;
    throw err;
  }
  const records = await dns.promises.lookup(hostname, { all: true });
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(`DNS lookup returned no addresses for ${hostname}`);
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      const err = new Error(`Blocked private/loopback resolved IP ${rec.address} for ${hostname}`);
      err.code = 'ERR_SSRF_BLOCKED';
      err.statusCode = 403;
      throw err;
    }
  }
  return records;
}

function createPublicOnlyLookup() {
  return (hostname, opts, cb) => {
    const callback = typeof opts === 'function' ? opts : cb;
    const lookupOpts = typeof opts === 'object' && opts !== null ? opts : {};
    if (isBlockedLocalHostname(hostname)) {
      const err = new Error(`Blocked private/loopback network target: ${hostname}`);
      err.code = 'ERR_SSRF_BLOCKED';
      return callback(err);
    }
    dns.lookup(hostname, { ...lookupOpts, all: true }, (err, addresses) => {
      if (err) return callback(err);
      const list = Array.isArray(addresses) ? addresses : [];
      const publicAddrs = list.filter((entry) => !isPrivateOrReservedIp(entry.address));
      if (publicAddrs.length === 0) {
        const blockErr = new Error(`Blocked private/loopback resolved IP for ${hostname}`);
        blockErr.code = 'ERR_SSRF_BLOCKED';
        return callback(blockErr);
      }
      if (lookupOpts.all) {
        return callback(null, publicAddrs);
      }
      return callback(null, publicAddrs[0].address, publicAddrs[0].family);
    });
  };
}

/**
 * Parse Retry-After header (integer seconds or HTTP-date).
 * Preserves full delay up to maxWaitMs (default 3600s) without clamping at 30s.
 */
function parseRetryAfterInfo(headerValue, { now = Date.now(), maxWaitMs = DEFAULT_MAX_RETRY_AFTER_MS } = {}) {
  if (headerValue === undefined || headerValue === null) {
    return { valid: false, waitMs: 0, rawMs: 0, exceededMax: false };
  }
  const raw = (Array.isArray(headerValue) ? String(headerValue[0] || '') : String(headerValue)).trim();
  if (!raw) {
    return { valid: false, waitMs: 0, rawMs: 0, exceededMax: false };
  }

  let rawMs = null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const sec = Number(raw);
    if (Number.isFinite(sec) && sec >= 0) {
      rawMs = Math.round(sec * 1000);
    }
  } else {
    const parsedTime = Date.parse(raw);
    if (Number.isFinite(parsedTime)) {
      rawMs = Math.max(0, parsedTime - now);
    }
  }

  if (rawMs === null || !Number.isFinite(rawMs)) {
    return { valid: false, waitMs: 0, rawMs: 0, exceededMax: false };
  }

  const cap = Number.isFinite(maxWaitMs) && maxWaitMs >= 0 ? maxWaitMs : DEFAULT_MAX_RETRY_AFTER_MS;
  const exceededMax = rawMs > cap;
  return {
    valid: true,
    waitMs: exceededMax ? cap : rawMs,
    rawMs,
    exceededMax
  };
}

function parseRetryAfterMs(headerValue, options = {}) {
  return parseRetryAfterInfo(headerValue, options).waitMs;
}

function sleepAbortable(ms, signal = null) {
  const waitMs = Math.max(0, Number(ms) || 0);
  if (waitMs === 0) {
    if (signal && signal.aborted) {
      return Promise.reject(createAbortError());
    }
    return Promise.resolve();
  }
  if (signal && signal.aborted) {
    return Promise.reject(createAbortError());
  }
  const targetAt = Date.now() + waitMs;
  return new Promise((resolve, reject) => {
    let timer = null;
    const onAbort = () => {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(createAbortError());
    };
    const schedule = () => {
      const remaining = targetAt - Date.now();
      if (remaining <= 0) {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
        return;
      }
      timer = setTimeout(schedule, remaining);
      if (timer.unref) timer.unref();
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    schedule();
  });
}

async function writeAllToFileHandle(fileHandle, buffer, position = 0) {
  if (!fileHandle) {
    throw new Error('Cannot write to closed file handle');
  }
  let totalWritten = 0;
  while (totalWritten < buffer.length) {
    let res;
    try {
      res = await fileHandle.write(buffer, totalWritten, buffer.length - totalWritten, position + totalWritten);
    } catch (err) {
      throw categorizer.normalizeDiskError(err);
    }
    const bytesWritten = res && typeof res.bytesWritten === 'number' ? res.bytesWritten : 0;
    if (bytesWritten <= 0) {
      throw new Error(
        `Short write on file handle at offset ${position + totalWritten}: wrote ${totalWritten}/${buffer.length} bytes`
      );
    }
    totalWritten += bytesWritten;
  }
  if (totalWritten !== buffer.length) {
    throw new Error(`Incomplete write: expected ${buffer.length} bytes, wrote ${totalWritten}`);
  }
  return totalWritten;
}

function assertSafeHeaderValue(name, val) {
  if (Array.isArray(val) || (val !== null && typeof val === 'object')) {
    throw new Error(`Invalid header "${name}" value (must be a primitive string)`);
  }
  const cleanName = String(name || '');
  if (/[\r\n\0]/.test(cleanName)) {
    throw new Error(`Invalid header name containing CR/LF/NUL`);
  }
  const str = String(val);
  if (/[\r\n\0]/.test(str)) {
    throw new Error(`Invalid header "${cleanName}" containing CR/LF/NUL characters`);
  }
  return str;
}

/**
 * Normalize custom request headers from browser extensions or UI.
 * Rejects arrays/objects and CR/LF/NUL control characters (#39).
 * Always forces Accept-Encoding: identity so byte ranges map 1:1 to raw file bytes.
 */
function normalizeHeaders(rawHeaders = {}, extraOptions = {}) {
  const normalized = {};
  const merged = { ...(rawHeaders || {}) };

  if (extraOptions.referer && !merged.referer && !merged.Referer) {
    merged.Referer = extraOptions.referer;
  }
  if (extraOptions.cookie && !merged.cookie && !merged.Cookie) {
    merged.Cookie = extraOptions.cookie;
  }
  if (extraOptions.userAgent && !merged['user-agent'] && !merged['User-Agent'] && !merged.userAgent) {
    merged['User-Agent'] = extraOptions.userAgent;
  }
  if (extraOptions.origin && !merged.origin && !merged.Origin) {
    merged.Origin = extraOptions.origin;
  }
  if (extraOptions.authorization && !merged.authorization && !merged.Authorization) {
    merged.Authorization = extraOptions.authorization;
  }
  if (
    extraOptions.proxyAuthorization &&
    !merged['proxy-authorization'] &&
    !merged['Proxy-Authorization']
  ) {
    merged['Proxy-Authorization'] = extraOptions.proxyAuthorization;
  }

  for (const [k, v] of Object.entries(merged)) {
    if (v === undefined || v === null || v === '') continue;
    const safeVal = assertSafeHeaderValue(k, v);
    const lower = k.toLowerCase();
    if (lower === 'referer' || lower === 'referrer') {
      normalized['Referer'] = safeVal;
    } else if (lower === 'cookie') {
      normalized['Cookie'] = safeVal;
    } else if (lower === 'user-agent' || lower === 'useragent') {
      normalized['User-Agent'] = safeVal;
    } else if (lower === 'origin') {
      normalized['Origin'] = safeVal;
    } else if (lower === 'authorization') {
      normalized['Authorization'] = safeVal;
    } else if (lower === 'proxy-authorization') {
      normalized['Proxy-Authorization'] = safeVal;
    } else if (lower === 'accept-encoding' || lower === 'range' || lower === 'host') {
      // Managed explicitly by engine
    } else {
      normalized[k] = safeVal;
    }
  }

  if (!normalized['User-Agent']) {
    normalized['User-Agent'] = DEFAULT_USER_AGENT;
  }
  normalized['Accept-Encoding'] = 'identity';
  normalized['Accept'] = normalized['Accept'] || '*/*';
  if (!normalized['Accept-Language'] && !normalized['accept-language']) {
    normalized['Accept-Language'] = 'en-US,en;q=0.9,tr;q=0.8';
  }

  return normalized;
}

/**
 * Retry transient Windows file-locking errors (`EBUSY`, `EPERM`, `EACCES`) with short backoff.
 */
async function retryFsOp(fn, { attempts = 5, baseDelayMs = 60 } = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const code = err && err.code;
      if ((code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') && i < attempts - 1) {
        await new Promise((r) => setTimeout(r, baseDelayMs * (i + 1)));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

/**
 * Extract a clean Windows-safe filename from Content-Disposition using categorizer.parseContentDisposition.
 */
function parseFilenameFromContentDisposition(disposition) {
  if (!disposition || typeof disposition !== 'string') return null;
  if (typeof categorizer.parseContentDisposition === 'function') {
    const parsed = categorizer.parseContentDisposition(disposition);
    if (!parsed) return null;
    return sanitizeFilenameSimple(parsed);
  }
  return null;
}

function sanitizeFilenameSimple(name) {
  if (!name || typeof name !== 'string') return null;
  // Strip Bidi directional control characters and directory components
  const withoutBidi = name.replace(BIDI_CONTROL_CHARS_RE, '');
  let base = path.posix.basename(withoutBidi.replace(/\\/g, '/'));
  // Remove control chars and Windows forbidden characters <>:"/\|?*
  base = base
    .replace(/[\x00-\x1f\x7f-\x9f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');

  if (!base || base === '.' || base === '..') return null;

  // Guard Windows reserved device names
  const parsed = path.parse(base);
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(parsed.name)) {
    base = `_${base}`;
  }
  return base.slice(0, 200);
}

function extractFilenameFromUrl(targetUrl, contentType = '') {
  try {
    const parsed = new URL(targetUrl);
    const pathname = parsed.pathname || '';
    const rawSegment = path.posix.basename(pathname);
    if (rawSegment && rawSegment !== '/') {
      let decoded = rawSegment;
      try {
        decoded = decodeURIComponent(rawSegment);
      } catch (_) {}
      const clean = sanitizeFilenameSimple(decoded);
      if (clean) return clean;
    }
  } catch (_) {}

  const cleanMime = String(contentType || '').split(';')[0].trim().toLowerCase();
  const mimeExtMap = {
    'application/zip': '.zip',
    'application/x-rar-compressed': '.rar',
    'application/x-7z-compressed': '.7z',
    'application/pdf': '.pdf',
    'application/x-msdownload': '.exe',
    'application/octet-stream': '.bin',
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'video/x-matroska': '.mkv',
    'audio/mpeg': '.mp3',
    'audio/mp4': '.m4a',
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp'
  };
  const ext = mimeExtMap[cleanMime] || '.bin';
  return `download_${Date.now()}${ext}`;
}

/**
 * Parse strong ETag (RFC 9110: weak ETags starting with W/ must not be used for If-Range).
 */
function extractStrongEtag(etagHeader) {
  if (!etagHeader || typeof etagHeader !== 'string') return null;
  const trimmed = etagHeader.trim();
  if (!trimmed || /^w\//i.test(trimmed)) return null;
  return trimmed;
}

// Parse Content-Range header (e.g., "bytes 0-0/104857600", "bytes 0-9/*", or "bytes */0")
function parseContentRange(headerVal) {
  if (!headerVal || typeof headerVal !== 'string') return null;
  const match = headerVal.match(/^\s*bytes\s+(?:(\d+)-(\d+)|\*)\/(\d+|\*)\s*$/i);
  if (!match) return null;
  const start = match[1] !== undefined ? Number(match[1]) : null;
  const end = match[2] !== undefined ? Number(match[2]) : null;
  const total = match[3] !== undefined && match[3] !== '*' ? Number(match[3]) : null;
  if (start !== null && (!Number.isSafeInteger(start) || start < 0)) return null;
  if (end !== null && (!Number.isSafeInteger(end) || end < 0)) return null;
  if (start !== null && end !== null && end < start) return null;
  if (total !== null && (!Number.isSafeInteger(total) || total < 0)) return null;
  if (end !== null && total !== null && end >= total) return null;
  return {
    start,
    end,
    total
  };
}

/**
 * Parse an HTTP, HTTPS, SOCKS4, SOCKS4a, or SOCKS5 proxy URL into structured connection info.
 * Supports: http://[user:pass@]host[:port], https://..., socks4://..., socks4a://..., socks5://..., socks5h://..., socks://...
 */
function parseProxyUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    trimmed = `http://${trimmed}`;
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_) {
    throw new Error(`Invalid proxy URL: ${raw}`);
  }
  const protocol = parsed.protocol.toLowerCase();
  let type;
  if (protocol === 'http:' || protocol === 'https:') {
    type = protocol === 'https:' ? 'https' : 'http';
  } else if (protocol === 'socks5:' || protocol === 'socks5h:' || protocol === 'socks:') {
    type = 'socks5';
  } else if (protocol === 'socks4:') {
    type = 'socks4';
  } else if (protocol === 'socks4a:') {
    type = 'socks4a';
  } else {
    throw new Error(
      `Unsupported proxy protocol "${parsed.protocol}" (use http, https, socks4, socks4a, or socks5)`
    );
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const port = parsed.port
    ? Number(parsed.port)
    : type === 'https'
    ? 443
    : type === 'socks5' || type === 'socks4' || type === 'socks4a'
    ? 1080
    : 8080;
  if (!host || !Number.isFinite(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid proxy host/port in "${raw}"`);
  }
  return {
    raw: trimmed,
    type,
    protocol,
    host,
    port,
    username: parsed.username ? decodeURIComponent(parsed.username) : '',
    password: parsed.password ? decodeURIComponent(parsed.password) : ''
  };
}

function ipv6ToBuffer(ip) {
  const clean = ip.split('%')[0];
  const halves = clean.split('::');
  if (halves.length > 2) throw new Error(`Invalid IPv6 address: ${ip}`);
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves[1] !== undefined && halves[1] !== '' ? halves[1].split(':').filter(Boolean) : [];
  const expandV4 = (parts) => {
    const out = [];
    for (const p of parts) {
      if (p.includes('.')) {
        const octs = p.split('.').map(Number);
        out.push(((octs[0] << 8) | octs[1]).toString(16));
        out.push(((octs[2] << 8) | octs[3]).toString(16));
      } else {
        out.push(p);
      }
    }
    return out;
  };
  const l = expandV4(left);
  const r = expandV4(right);
  const missing = Math.max(0, 8 - (l.length + r.length));
  const full = [...l, ...Array(missing).fill('0'), ...r];
  if (full.length !== 8) throw new Error(`Invalid IPv6 address: ${ip}`);
  const buf = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) {
    buf.writeUInt16BE(parseInt(full[i] || '0', 16), i * 2);
  }
  return buf;
}

/**
 * Establish an HTTP/HTTPS CONNECT tunnel socket to targetHost:targetPort through an HTTP/HTTPS proxy.
 */
function establishHttpConnectTunnel(proxy, targetHost, targetPort, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const formattedHost = targetHost.includes(':') && !targetHost.startsWith('[')
      ? `[${targetHost}]`
      : targetHost;
    const authority = `${formattedHost}:${targetPort}`;

    const connectOpts = { host: proxy.host, port: proxy.port };
    const socket = proxy.type === 'https'
      ? tls.connect({
          ...connectOpts,
          servername: net.isIP(proxy.host) ? undefined : proxy.host,
          maxCachedSessions: 0,
          secureOptions: crypto.constants.SSL_OP_NO_TICKET
        })
      : net.connect(connectOpts);

    let done = false;
    let buf = Buffer.alloc(0);

    const fail = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('error', fail);
      socket.removeListener('close', onClose);
      try {
        socket.destroy();
      } catch (_) {}
      reject(err);
    };

    const onClose = () => {
      fail(new Error(`Proxy ${proxy.host}:${proxy.port} closed connection during CONNECT`));
    };

    const timer = setTimeout(() => {
      fail(Object.assign(new Error(`Proxy CONNECT timeout after ${timeoutMs}ms`), { code: 'ETIMEDOUT' }));
    }, timeoutMs);
    if (timer.unref) timer.unref();

    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const headerEnd = buf.indexOf('\r\n\r\n');
      if (headerEnd === -1) {
        if (buf.length > 16384) {
          fail(new Error('Proxy CONNECT response header exceeded 16 KB'));
        }
        return;
      }

      const headerStr = buf.subarray(0, headerEnd).toString('latin1');
      const statusLine = headerStr.split('\r\n')[0] || '';
      const statusMatch = statusLine.match(/^HTTP\/\d+\.\d+\s+(\d{3})/i);
      const statusCode = statusMatch ? Number(statusMatch[1]) : 0;

      if (statusCode !== 200) {
        fail(new Error(`Proxy CONNECT ${authority} failed: ${statusLine || 'HTTP ' + statusCode}`));
        return;
      }

      done = true;
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('error', fail);
      socket.removeListener('close', onClose);

      const extra = buf.subarray(headerEnd + 4);
      if (extra.length > 0) {
        socket.unshift(extra);
      }
      resolve(socket);
    };

    socket.on('error', fail);
    socket.on('close', onClose);
    socket.on('data', onData);

    const readyEvent = proxy.type === 'https' ? 'secureConnect' : 'connect';
    socket.once(readyEvent, () => {
      if (done) return;
      const lines = [
        `CONNECT ${authority} HTTP/1.1`,
        `Host: ${authority}`,
        'Proxy-Connection: keep-alive'
      ];
      if (proxy.username || proxy.password) {
        const creds = Buffer.from(`${proxy.username}:${proxy.password}`, 'utf8').toString('base64');
        lines.push(`Proxy-Authorization: Basic ${creds}`);
      }
      socket.write(`${lines.join('\r\n')}\r\n\r\n`);
    });
  });
}

/**
 * Establish a SOCKS4 / SOCKS4a tunnel socket to targetHost:targetPort.
 */
function establishSocks4Tunnel(proxy, targetHost, targetPort, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    if (net.isIPv6(targetHost)) {
      reject(new Error(`SOCKS4/4a does not support IPv6 targets: ${targetHost}`));
      return;
    }

    const socket = net.connect({ host: proxy.host, port: proxy.port });
    let done = false;
    let buf = Buffer.alloc(0);

    const fail = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('error', fail);
      socket.removeListener('close', onClose);
      try {
        socket.destroy();
      } catch (_) {}
      reject(err);
    };

    const onClose = () => {
      fail(new Error(`SOCKS4 proxy ${proxy.host}:${proxy.port} closed connection during handshake`));
    };

    const timer = setTimeout(() => {
      fail(Object.assign(new Error(`SOCKS4 proxy timeout after ${timeoutMs}ms`), { code: 'ETIMEDOUT' }));
    }, timeoutMs);
    if (timer.unref) timer.unref();

    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 8) return;

      const reply = buf.subarray(0, 8);
      const rest = buf.subarray(8);
      if (reply[0] !== 0x00) {
        fail(new Error(`Invalid SOCKS4 reply version byte: 0x${reply[0].toString(16)}`));
        return;
      }
      if (reply[1] !== 0x5a) {
        const codeMap = {
          0x5b: 'Request rejected or failed',
          0x5c: 'Request failed because client is not running identd',
          0x5d: 'Request failed because client user-id did not match identd'
        };
        fail(new Error(`SOCKS4 CONNECT failed: ${codeMap[reply[1]] || `code 0x${reply[1].toString(16)}`}`));
        return;
      }

      done = true;
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('error', fail);
      socket.removeListener('close', onClose);
      if (rest.length > 0) {
        socket.unshift(rest);
      }
      resolve(socket);
    };

    socket.on('error', fail);
    socket.on('close', onClose);
    socket.on('data', onData);

    socket.once('connect', async () => {
      try {
        const portBuf = Buffer.alloc(2);
        portBuf.writeUInt16BE(targetPort, 0);
        const userBuf = Buffer.from(proxy.username || '', 'utf8').subarray(0, 255);

        let ipBytes;
        let domainTrail = Buffer.alloc(0);
        if (net.isIPv4(targetHost)) {
          ipBytes = Buffer.from(targetHost.split('.').map(Number));
        } else if (proxy.type === 'socks4a') {
          ipBytes = Buffer.from([0x00, 0x00, 0x00, 0x01]);
          domainTrail = Buffer.concat([Buffer.from(targetHost, 'utf8'), Buffer.from([0x00])]);
        } else {
          const resolved = await dns.promises.lookup(targetHost, { family: 4 });
          if (!resolved || !net.isIPv4(resolved.address)) {
            throw new Error(`SOCKS4 failed to resolve IPv4 for ${targetHost}`);
          }
          ipBytes = Buffer.from(resolved.address.split('.').map(Number));
        }

        const reqPacket = Buffer.concat([
          Buffer.from([0x04, 0x01]),
          portBuf,
          ipBytes,
          userBuf,
          Buffer.from([0x00]),
          domainTrail
        ]);
        socket.write(reqPacket);
      } catch (err) {
        fail(err);
      }
    });
  });
}

/**
 * Establish a SOCKS5 (RFC 1928 + RFC 1929 auth) tunnel socket to targetHost:targetPort.
 */
function establishSocks5Tunnel(proxy, targetHost, targetPort, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: proxy.host, port: proxy.port });
    let done = false;
    let buf = Buffer.alloc(0);
    let waitingNeed = 0;
    let waitingResolve = null;

    const fail = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('error', fail);
      socket.removeListener('close', onClose);
      try {
        socket.destroy();
      } catch (_) {}
      reject(err);
    };

    const onClose = () => {
      fail(new Error(`SOCKS5 proxy ${proxy.host}:${proxy.port} closed connection during handshake`));
    };

    const timer = setTimeout(() => {
      fail(Object.assign(new Error(`SOCKS5 proxy timeout after ${timeoutMs}ms`), { code: 'ETIMEDOUT' }));
    }, timeoutMs);
    if (timer.unref) timer.unref();

    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (waitingResolve && buf.length >= waitingNeed) {
        const out = buf.subarray(0, waitingNeed);
        buf = buf.subarray(waitingNeed);
        const r = waitingResolve;
        waitingNeed = 0;
        waitingResolve = null;
        r(out);
      }
    };

    const readExact = (n) => {
      if (buf.length >= n) {
        const out = buf.subarray(0, n);
        buf = buf.subarray(n);
        return Promise.resolve(out);
      }
      return new Promise((res) => {
        waitingNeed = n;
        waitingResolve = res;
      });
    };

    socket.on('error', fail);
    socket.on('close', onClose);
    socket.on('data', onData);

    socket.once('connect', async () => {
      try {
        const hasAuth = Boolean(proxy.username || proxy.password);
        socket.write(
          hasAuth
            ? Buffer.from([0x05, 0x02, 0x00, 0x02])
            : Buffer.from([0x05, 0x01, 0x00])
        );

        const greet = await readExact(2);
        if (greet[0] !== 0x05) {
          throw new Error(`Invalid SOCKS5 version reply: ${greet[0]}`);
        }
        if (greet[1] === 0xff) {
          throw new Error('SOCKS5 proxy rejected all offered authentication methods');
        }
        if (greet[1] === 0x02) {
          const uBuf = Buffer.from(proxy.username || '', 'utf8').subarray(0, 255);
          const pBuf = Buffer.from(proxy.password || '', 'utf8').subarray(0, 255);
          const authReq = Buffer.concat([
            Buffer.from([0x01, uBuf.length]),
            uBuf,
            Buffer.from([pBuf.length]),
            pBuf
          ]);
          socket.write(authReq);
          const authRep = await readExact(2);
          if (authRep[1] !== 0x00) {
            throw new Error(`SOCKS5 username/password authentication failed (status ${authRep[1]})`);
          }
        } else if (greet[1] !== 0x00) {
          throw new Error(`SOCKS5 proxy requested unsupported auth method 0x${greet[1].toString(16)}`);
        }

        let atyp;
        let addrBytes;
        if (net.isIPv4(targetHost)) {
          atyp = 0x01;
          addrBytes = Buffer.from(targetHost.split('.').map(Number));
        } else if (net.isIPv6(targetHost)) {
          atyp = 0x04;
          addrBytes = ipv6ToBuffer(targetHost);
        } else {
          const hostBuf = Buffer.from(targetHost, 'utf8');
          if (hostBuf.length > 255) {
            throw new Error(`Target hostname too long for SOCKS5: ${targetHost}`);
          }
          atyp = 0x03;
          addrBytes = Buffer.concat([Buffer.from([hostBuf.length]), hostBuf]);
        }

        const portBuf = Buffer.alloc(2);
        portBuf.writeUInt16BE(targetPort, 0);
        socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, atyp]), addrBytes, portBuf]));

        const repHead = await readExact(4);
        if (repHead[0] !== 0x05) {
          throw new Error(`Invalid SOCKS5 CONNECT reply version: ${repHead[0]}`);
        }
        if (repHead[1] !== 0x00) {
          const repMap = {
            0x01: 'General SOCKS server failure',
            0x02: 'Connection not allowed by ruleset',
            0x03: 'Network unreachable',
            0x04: 'Host unreachable',
            0x05: 'Connection refused by destination',
            0x06: 'TTL expired',
            0x07: 'Command not supported',
            0x08: 'Address type not supported'
          };
          throw new Error(
            `SOCKS5 CONNECT failed: ${repMap[repHead[1]] || `code 0x${repHead[1].toString(16)}`}`
          );
        }

        const repAtyp = repHead[3];
        if (repAtyp === 0x01) {
          await readExact(6);
        } else if (repAtyp === 0x04) {
          await readExact(18);
        } else if (repAtyp === 0x03) {
          const lenB = await readExact(1);
          await readExact(lenB[0] + 2);
        } else {
          throw new Error(`Invalid SOCKS5 reply ATYP: 0x${repAtyp.toString(16)}`);
        }

        done = true;
        clearTimeout(timer);
        socket.removeListener('data', onData);
        socket.removeListener('error', fail);
        socket.removeListener('close', onClose);
        if (buf.length > 0) {
          socket.unshift(buf);
        }
        resolve(socket);
      } catch (err) {
        fail(err);
      }
    });
  });
}

function establishProxyTunnel(proxy, targetHost, targetPort, timeoutMs = 20000) {
  if (proxy.type === 'socks5') {
    return establishSocks5Tunnel(proxy, targetHost, targetPort, timeoutMs);
  }
  if (proxy.type === 'socks4' || proxy.type === 'socks4a') {
    return establishSocks4Tunnel(proxy, targetHost, targetPort, timeoutMs);
  }
  return establishHttpConnectTunnel(proxy, targetHost, targetPort, timeoutMs);
}

/**
 * Shared persistent keep-alive socket pools for direct (non-proxied) HTTP/HTTPS downloads & probes.
 * LIFO scheduling ensures the hottest TLS/TCP socket from probe/prewarm is reused immediately by segment #1.
 */
const SHARED_HTTP_AGENT = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 64,
  maxFreeSockets: 16,
  scheduling: 'lifo',
  timeout: 30000
});

const SHARED_HTTPS_AGENT = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 64,
  maxFreeSockets: 16,
  scheduling: 'lifo',
  timeout: 30000,
  maxCachedSessions: 0,
  secureOptions: crypto.constants.SSL_OP_NO_TICKET
});

const SHARED_HTTPS_TLS12_AGENT = new https.Agent({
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

// Isolated public-only keep-alive pools (SSRF-guarded lookup) so private sockets are NEVER reused by untrusted/auto-probe requests
const PUBLIC_ONLY_LOOKUP = createPublicOnlyLookup();

const SHARED_PUBLIC_HTTP_AGENT = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 64,
  maxFreeSockets: 16,
  scheduling: 'lifo',
  timeout: 30000,
  lookup: PUBLIC_ONLY_LOOKUP
});

const SHARED_PUBLIC_HTTPS_AGENT = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 64,
  maxFreeSockets: 16,
  scheduling: 'lifo',
  timeout: 30000,
  maxCachedSessions: 0,
  secureOptions: crypto.constants.SSL_OP_NO_TICKET,
  lookup: PUBLIC_ONLY_LOOKUP
});

const SHARED_PUBLIC_HTTPS_TLS12_AGENT = new https.Agent({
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
  lookup: PUBLIC_ONLY_LOOKUP
});

const ALL_SHARED_AGENTS = new Set([
  SHARED_HTTP_AGENT,
  SHARED_HTTPS_AGENT,
  SHARED_HTTPS_TLS12_AGENT,
  SHARED_PUBLIC_HTTP_AGENT,
  SHARED_PUBLIC_HTTPS_AGENT,
  SHARED_PUBLIC_HTTPS_TLS12_AGENT
]);

/**
 * Create an HTTP Agent (direct or SOCKS4/4a/5 tunnel aware).
 */
function createHttpAgent({ timeoutMs = 30000, keepAlive = true, proxy = null } = {}) {
  const agent = new http.Agent({
    keepAlive,
    keepAliveMsecs: 15000,
    maxSockets: keepAlive ? 64 : 8,
    maxFreeSockets: keepAlive ? 16 : 0,
    scheduling: 'lifo',
    timeout: Math.max(timeoutMs, 30000)
  });
  if (proxy && (proxy.type === 'socks5' || proxy.type === 'socks4' || proxy.type === 'socks4a')) {
    agent.createConnection = (connOpts, cb) => {
      const targetHost = connOpts.host || connOpts.hostname;
      const targetPort = Number(connOpts.port || 80);
      establishProxyTunnel(proxy, targetHost, targetPort, timeoutMs).then(
        (sock) => {
          try { sock.setNoDelay(true); } catch (_) {}
          cb(null, sock);
        },
        (err) => cb(err)
      );
    };
  }
  return agent;
}

/**
 * Create an HTTPS Agent dedicated to HTTPS forward proxy connections (TLS directly to proxy, no CONNECT tunnel).
 */
function createHttpsForwardProxyAgent({ forceTls12 = false, timeoutMs = 30000, keepAlive = true } = {}) {
  const opts = {
    keepAlive,
    keepAliveMsecs: 15000,
    maxSockets: keepAlive ? 64 : 8,
    maxFreeSockets: keepAlive ? 16 : 0,
    scheduling: 'lifo',
    timeout: Math.max(timeoutMs, 30000),
    maxCachedSessions: 0,
    secureOptions: crypto.constants.SSL_OP_NO_TICKET
  };
  if (forceTls12) {
    opts.minVersion = 'TLSv1.2';
    opts.maxVersion = 'TLSv1.2';
  }
  return new https.Agent(opts);
}

/**
 * Create an HTTPS Agent hardened against TLS 1.3 session-ticket EPROTO errors
 * ("tls_process_server_hello:invalid session id") on Windows/Node OpenSSL,
 * with optional HTTP CONNECT or SOCKS4/4a/5 tunneling.
 */
function createHttpsAgent({ forceTls12 = false, timeoutMs = 30000, keepAlive = true, proxy = null } = {}) {
  const opts = {
    keepAlive,
    keepAliveMsecs: 15000,
    maxSockets: keepAlive ? 64 : 8,
    maxFreeSockets: keepAlive ? 16 : 0,
    scheduling: 'lifo',
    timeout: Math.max(timeoutMs, 30000),
    maxCachedSessions: 0,
    secureOptions: crypto.constants.SSL_OP_NO_TICKET
  };
  if (forceTls12) {
    opts.minVersion = 'TLSv1.2';
    opts.maxVersion = 'TLSv1.2';
  }
  const agent = new https.Agent(opts);
  if (proxy) {
    agent.createConnection = (connOpts, cb) => {
      const targetHost = connOpts.host || connOpts.hostname;
      const targetPort = Number(connOpts.port || 443);
      const servername = connOpts.servername || (net.isIP(targetHost) ? undefined : targetHost);
      establishProxyTunnel(proxy, targetHost, targetPort, timeoutMs).then(
        (tunnelSocket) => {
          try { tunnelSocket.setNoDelay(true); } catch (_) {}
          const tlsOpts = {
            socket: tunnelSocket,
            servername,
            maxCachedSessions: 0,
            secureOptions: crypto.constants.SSL_OP_NO_TICKET,
            rejectUnauthorized: connOpts.rejectUnauthorized !== false
          };
          if (forceTls12) {
            tlsOpts.minVersion = 'TLSv1.2';
            tlsOpts.maxVersion = 'TLSv1.2';
          }
          const tlsSocket = tls.connect(tlsOpts);
          cb(null, tlsSocket);
        },
        (err) => cb(err)
      );
    };
  }
  return agent;
}

/**
 * Detect TLS 1.3 session-id / handshake EPROTO errors that succeed when retried with TLSv1.2.
 */
function isTlsSessionError(err) {
  if (!err) return false;
  const msg = String(err.message || err).toLowerCase();
  const code = String(err.code || '').toUpperCase();
  return (
    code === 'EPROTO' ||
    msg.includes('eproto') ||
    msg.includes('invalid session id') ||
    msg.includes('tls_process_server_hello') ||
    msg.includes('ssl routines') ||
    msg.includes('wrong version number') ||
    msg.includes('handshake failure')
  );
}

/**
 * Low-level HTTP/HTTPS request helper that follows 301/302/303/307/308 redirects.
 * Includes full-origin header scoping, HTTPS forward proxy support, SOCKS4/4a/5 & HTTP CONNECT tunneling,
 * AbortSignal cancellation, TLS session-ticket hardening, and TLSv1.2 fallback.
 * Returns { req, res, finalUrl, redirectCount }.
 */
function requestWithRedirects(targetUrl, options = {}) {
  const {
    method = 'GET',
    headers = {},
    headersOrigin = null,
    timeoutMs = 15000,
    maxRedirects = 10,
    httpAgent = null,
    httpsAgent = null,
    httpsTls12Agent = null,
    httpsForwardProxyAgent = null,
    httpsForwardProxyTls12Agent = null,
    proxyUrl = '',
    proxy: preParsedProxy = null,
    allowPrivateNetwork = true,
    isAutoProbe = false,
    signal = null,
    onRequest = null
  } = options;

  if (signal && signal.aborted) {
    return Promise.reject(createAbortError('Request aborted'));
  }

  let proxy = preParsedProxy || null;
  if (!proxy && proxyUrl) {
    try {
      proxy = parseProxyUrl(proxyUrl);
    } catch (err) {
      return Promise.reject(err);
    }
  }

  const initialHeadersOrigin = headersOrigin || getNormalizedOrigin(targetUrl);

  return new Promise((resolve, reject) => {
    let currentUrl = targetUrl;
    let currentMethod = method;
    let redirects = 0;
    let currentHeaders = scopeHeadersForUrl(headers, initialHeadersOrigin, targetUrl);
    let settled = false;
    let tls12FallbackTriedForHop = false;
    let ephemeralAgents = [];
    let activeReq = null;

    const destroyEphemeralAgents = () => {
      for (const a of ephemeralAgents) {
        try {
          a.destroy();
        } catch (_) {}
      }
      ephemeralAgents = [];
    };

    const cleanupSignalListener = () => {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const settleReject = (err) => {
      cleanupSignalListener();
      destroyEphemeralAgents();
      if (!settled) {
        settled = true;
        reject(err);
      }
    };

    const settleResolve = (val) => {
      cleanupSignalListener();
      if (!settled) {
        settled = true;
        if (ephemeralAgents.length > 0) {
          val.res.once('close', destroyEphemeralAgents);
        }
        resolve(val);
      }
    };

    const onAbort = () => {
      const abortErr = createAbortError('Request aborted');
      if (activeReq && !activeReq.destroyed) {
        try {
          activeReq.destroy(abortErr);
        } catch (_) {}
      }
      settleReject(abortErr);
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const executeHop = async (forceTls12 = false) => {
      if (settled) return;
      if (signal && signal.aborted) {
        settleReject(createAbortError('Request aborted'));
        return;
      }

      let parsedUrl;
      try {
        parsedUrl = new URL(currentUrl);
      } catch (err) {
        settleReject(new Error(`Invalid URL: ${currentUrl}`));
        return;
      }

      try {
        await assertUrlTargetAllowed(parsedUrl, { allowPrivateNetwork, isAutoProbe });
      } catch (ssrfErr) {
        settleReject(ssrfErr);
        return;
      }

      if (settled || (signal && signal.aborted)) {
        if (!settled) settleReject(createAbortError('Request aborted'));
        return;
      }

      currentHeaders = scopeHeadersForUrl(currentHeaders, initialHeadersOrigin, currentUrl);

      const isHttps = parsedUrl.protocol === 'https:';
      const useHttpForwardProxy = Boolean(
        !isHttps && proxy && (proxy.type === 'http' || proxy.type === 'https')
      );
      const useHttpsForwardProxy = Boolean(useHttpForwardProxy && proxy.type === 'https');
      const useHttpsTransport = isHttps || useHttpsForwardProxy;
      const transport = useHttpsTransport ? https : http;

      const usePublicPool = !allowPrivateNetwork || isAutoProbe;
      let agent;
      if (isHttps) {
        if (forceTls12) {
          if (httpsTls12Agent) {
            agent = httpsTls12Agent;
          } else if (!proxy) {
            agent = usePublicPool ? SHARED_PUBLIC_HTTPS_TLS12_AGENT : SHARED_HTTPS_TLS12_AGENT;
          } else {
            agent = createHttpsAgent({ forceTls12: true, timeoutMs, keepAlive: false, proxy });
            ephemeralAgents.push(agent);
          }
        } else if (httpsAgent) {
          agent = httpsAgent;
        } else if (!proxy) {
          agent = usePublicPool ? SHARED_PUBLIC_HTTPS_AGENT : SHARED_HTTPS_AGENT;
        } else {
          agent = createHttpsAgent({ forceTls12: false, timeoutMs, keepAlive: false, proxy });
          ephemeralAgents.push(agent);
        }
      } else if (useHttpsForwardProxy) {
        if (forceTls12) {
          if (httpsForwardProxyTls12Agent) {
            agent = httpsForwardProxyTls12Agent;
          } else {
            agent = createHttpsForwardProxyAgent({ forceTls12: true, timeoutMs, keepAlive: false });
            ephemeralAgents.push(agent);
          }
        } else if (httpsForwardProxyAgent) {
          agent = httpsForwardProxyAgent;
        } else {
          agent = createHttpsForwardProxyAgent({ forceTls12: false, timeoutMs, keepAlive: false });
          ephemeralAgents.push(agent);
        }
      } else if (httpAgent) {
        agent = httpAgent;
      } else if (proxy) {
        agent = createHttpAgent({ timeoutMs, keepAlive: false, proxy });
        ephemeralAgents.push(agent);
      } else {
        agent = usePublicPool ? SHARED_PUBLIC_HTTP_AGENT : SHARED_HTTP_AGENT;
      }

      const hopHeaders = { ...currentHeaders };
      let reqOptions;
      if (useHttpForwardProxy) {
        hopHeaders['Host'] = parsedUrl.host;
        hopHeaders['Proxy-Connection'] = 'keep-alive';
        if (proxy.username || proxy.password) {
          const creds = Buffer.from(`${proxy.username}:${proxy.password}`, 'utf8').toString('base64');
          hopHeaders['Proxy-Authorization'] = `Basic ${creds}`;
        }
        reqOptions = {
          protocol: useHttpsForwardProxy ? 'https:' : 'http:',
          hostname: proxy.host,
          port: proxy.port,
          path: parsedUrl.toString(),
          method: currentMethod,
          headers: hopHeaders,
          agent,
          timeout: timeoutMs
        };
        if (useHttpsForwardProxy && !net.isIP(proxy.host)) {
          reqOptions.servername = proxy.host;
        }
      } else {
        reqOptions = {
          protocol: parsedUrl.protocol,
          hostname: parsedUrl.hostname,
          port: parsedUrl.port || (isHttps ? 443 : 80),
          path: `${parsedUrl.pathname}${parsedUrl.search}`,
          method: currentMethod,
          headers: hopHeaders,
          agent,
          timeout: timeoutMs
        };
        if (!proxy && (!allowPrivateNetwork || isAutoProbe)) {
          reqOptions.lookup = createPublicOnlyLookup();
        }
      }

      const req = transport.request(reqOptions, (res) => {
        if (settled) {
          res.destroy();
          return;
        }
        const status = res.statusCode || 0;
        const location = res.headers.location;

        if ([301, 302, 303, 307, 308].includes(status) && location) {
          res.resume(); // Drain redirect response
          if (redirects >= maxRedirects) {
            settleReject(new Error(`Too many redirects (${redirects}) for ${targetUrl}`));
            return;
          }
          redirects += 1;
          tls12FallbackTriedForHop = false;
          if (status === 303 && reqOptions.method !== 'GET') {
            currentMethod = 'GET';
          }
          let nextUrl;
          try {
            nextUrl = new URL(location, currentUrl).toString();
          } catch (err) {
            settleReject(new Error(`Invalid redirect Location: ${location}`));
            return;
          }

          // Strict full-origin header scoping across redirects (scheme + hostname + port)
          const prevOrigin = getNormalizedOrigin(currentUrl);
          const nextOrigin = getNormalizedOrigin(nextUrl);
          if (!prevOrigin || !nextOrigin || prevOrigin !== nextOrigin || nextOrigin !== initialHeadersOrigin) {
            currentHeaders = stripSensitiveHeaders(currentHeaders);
          }

          if (options.onRedirect?.(nextUrl) === false) {
            settleReject(Object.assign(new Error('Redirect slot deferred'), { code: 'EDEFERRED' }));
            return;
          }
          currentUrl = nextUrl;
          executeHop(false);
          return;
        }

        settleResolve({
          req,
          res,
          finalUrl: currentUrl,
          redirectCount: redirects
        });
      });

      activeReq = req;
      try {
        req.setNoDelay(true);
      } catch (_) {}
      req.on('socket', (sock) => {
        try {
          if (typeof sock.setNoDelay === 'function') sock.setNoDelay(true);
        } catch (_) {}
      });
      if (typeof onRequest === 'function') {
        onRequest(req);
      }

      req.on('timeout', () => {
        req.destroy(Object.assign(new Error(`Request timed out after ${timeoutMs}ms`), { code: 'ETIMEDOUT' }));
      });

      req.on('error', (err) => {
        if (settled) return;
        if (useHttpsTransport && !forceTls12 && !tls12FallbackTriedForHop && isTlsSessionError(err)) {
          tls12FallbackTriedForHop = true;
          executeHop(true);
          return;
        }
        settleReject(err);
      });

      req.end();
    };

    executeHop(false);
  });
}

function isBotChallengeResponse(statusCode, headers = {}, bodySample = '') {
  if (statusCode !== 403 && statusCode !== 429 && statusCode !== 503) return false;
  const cfMitigated = String(headers['cf-mitigated'] || '').toLowerCase();
  if (cfMitigated.includes('challenge')) return true;
  const bodyLower = String(bodySample || '').toLowerCase();
  return (
    bodyLower.includes('just a moment') ||
    bodyLower.includes('checking your browser') ||
    bodyLower.includes('attention required') ||
    bodyLower.includes('cf-browser-verification') ||
    bodyLower.includes('cf_chl_') ||
    bodyLower.includes('turnstile') ||
    bodyLower.includes('hcaptcha') ||
    bodyLower.includes('g-recaptcha')
  );
}

function sniffShortResponseBody(res, maxBytes = 2048, maxWaitMs = 250) {
  return new Promise((resolve) => {
    let chunks = [];
    let total = 0;
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      res.removeListener('data', onData);
      res.removeListener('end', done);
      res.removeListener('error', done);
      resolve(Buffer.concat(chunks).toString('utf8'));
    };
    const onData = (c) => {
      chunks.push(c);
      total += c.length;
      if (total >= maxBytes) done();
    };
    const timer = setTimeout(done, maxWaitMs);
    if (timer.unref) timer.unref();
    res.on('data', onData);
    res.on('end', done);
    res.on('error', done);
  });
}

function buildBotResilientHeaderVariant(baseHeaders, targetUrl, initialUrl = null) {
  let variant = { ...baseHeaders };
  const initialOrigin = initialUrl ? getNormalizedOrigin(initialUrl) : null;
  const targetOrigin = getNormalizedOrigin(targetUrl);
  if (initialOrigin && targetOrigin && initialOrigin !== targetOrigin) {
    variant = stripSensitiveHeaders(variant);
  }
  try {
    const parsed = new URL(targetUrl);
    if (variant['Referer']) {
      const refOrigin = getNormalizedOrigin(variant['Referer']);
      if (!refOrigin || !targetOrigin || refOrigin !== targetOrigin) {
        // Cross-origin Referer / Origin / Cookie often triggers 403 hotlink or S3 signed-URL rejection
        delete variant['Referer'];
        delete variant['Origin'];
        variant = stripSensitiveHeaders(variant);
      }
    } else {
      variant['Referer'] = `${parsed.origin}/`;
    }
  } catch (_) {}
  if (!variant['User-Agent'] || variant['User-Agent'] === DEFAULT_USER_AGENT) {
    variant['User-Agent'] = BROWSER_FALLBACK_USER_AGENT;
  }
  variant['Sec-Fetch-Dest'] = variant['Sec-Fetch-Dest'] || 'document';
  variant['Sec-Fetch-Mode'] = variant['Sec-Fetch-Mode'] || 'navigate';
  variant['Sec-Fetch-Site'] = variant['Sec-Fetch-Site'] || 'none';
  variant['Upgrade-Insecure-Requests'] = '1';
  return variant;
}

/**
 * 1. URL Probe & Header Resolution
 * Probes a URL using GET with Range: bytes=0-0 (and fallback to plain GET/HEAD if rejected),
 * following redirects, detecting byte-range support, total size, Content-Disposition filename,
 * Content-Type, strong ETag, Last-Modified, 403/bot-check recovery, AbortSignal, and clientJobId.
 */
// Keep redirect origins through cache/shared probe clones without serializing them to the API.
const probeOrigins = Symbol('probeOrigins');
const _probeCache = new Map();
const _inflightProbeRequests = new Map();
const _activeProbesByClientId = new Map();
const PROBE_CACHE_TTL_MS = 45000;
const PROBE_CACHE_MAX = 80;

function pruneProbeCache() {
  const cutoff = Date.now() - PROBE_CACHE_TTL_MS;
  for (const [key, value] of _probeCache) {
    if (value.ts <= cutoff) _probeCache.delete(key);
  }
}

function getCachedProbe(url, options = {}) {
  if (!url || typeof url !== 'string') return null;
  const proxyUrl = options.proxyUrl || '';
  const allowPrivateNetwork = options.allowPrivateNetwork !== undefined ? Boolean(options.allowPrivateNetwork) : true;
  const isAutoProbe = Boolean(options.isAutoProbe);
  const initialOrigin = options.headersOrigin || getNormalizedOrigin(url);
  let baseHeaders;
  try {
    baseHeaders = scopeHeadersForUrl(normalizeHeaders(options.headers, options), initialOrigin, url);
  } catch (_) {
    return null;
  }
  const cacheKey = buildProbeCacheKey(url, proxyUrl, baseHeaders, {
    ...options,
    allowPrivateNetwork,
    isAutoProbe
  });
  pruneProbeCache();
  const cached = _probeCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < PROBE_CACHE_TTL_MS) {
    return cloneProbeResult(cached.data);
  }
  return null;
}

function prewarmConnection(url, options = {}) {
  if (!url || typeof url !== 'string') return Promise.resolve({ ok: false });
  return probeUrl(url, {
    ...options,
    timeoutMs: Math.min(Number(options.timeoutMs) || 6000, 8000)
  }).catch(() => ({ ok: false }));
}

function hashStringSha256(str) {
  return crypto.createHash('sha256').update(String(str || ''), 'utf8').digest('hex');
}

function cloneProbeResult(data) {
  if (!data || typeof data !== 'object') return data;
  return {
    ...data,
    headers: data.headers ? { ...data.headers } : {},
    recommendedHeaders: data.recommendedHeaders ? { ...data.recommendedHeaders } : null
  };
}

function buildProbeCacheKey(url, proxyUrl = '', baseHeaders = {}, options = {}) {
  const sortedHeaders = Object.entries(baseHeaders || {})
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .sort(([a], [b]) => a.localeCompare(b));
  const headersDigest = hashStringSha256(JSON.stringify(sortedHeaders));
  const proxyDigest = proxyUrl ? hashStringSha256(proxyUrl) : 'direct';
  const ctxDigest = hashStringSha256(
    JSON.stringify({
      tabId: options.tabId ?? '',
      frameId: options.frameId ?? '',
      cookieStoreId: options.cookieStoreId ?? '',
      accountId: options.accountId ?? options.userId ?? '',
      allowPrivateNetwork: options.allowPrivateNetwork !== false && !options.isAutoProbe,
      isAutoProbe: Boolean(options.isAutoProbe)
    })
  );
  return `${url}::p=${proxyDigest}::h=${headersDigest}::c=${ctxDigest}`;
}

function abortProbeByClientJobId(clientJobId) {
  if (!clientJobId) return false;
  const key = String(clientJobId);
  const entry = _activeProbesByClientId.get(key);
  if (!entry) return false;
  _activeProbesByClientId.delete(key);
  try {
    entry.controller.abort(createAbortError(`Probe aborted for clientJobId ${key}`));
  } catch (_) {}
  return true;
}

async function probeUrl(url, options = {}) {
  const externalSignal = options.signal || null;
  if (externalSignal && externalSignal.aborted) {
    throw createAbortError('Probe aborted');
  }

  const timeoutMs = options.timeoutMs || 10000;
  const maxRedirects = options.maxRedirects || 10;
  const proxyUrl = options.proxyUrl || '';
  const allowPrivateNetwork = options.allowPrivateNetwork !== undefined ? Boolean(options.allowPrivateNetwork) : true;
  const isAutoProbe = Boolean(options.isAutoProbe);
  const clientJobId = options.clientJobId ? String(options.clientJobId) : null;
  const initialOrigin = options.headersOrigin || getNormalizedOrigin(url);
  let baseHeaders = scopeHeadersForUrl(normalizeHeaders(options.headers, options), initialOrigin, url);
  const cacheKey = buildProbeCacheKey(url, proxyUrl, baseHeaders, {
    ...options,
    allowPrivateNetwork,
    isAutoProbe
  });

  if (!options.bypassCache) {
    const cached = _probeCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < PROBE_CACHE_TTL_MS) {
      return cloneProbeResult(cached.data);
    }
  }

  const executeProbeCore = async (internalSignal) => {
    if (internalSignal.aborted) {
      throw createAbortError('Probe aborted');
    }

    let proxy = null;
    if (proxyUrl) {
      try {
        proxy = parseProxyUrl(proxyUrl);
      } catch (proxyErr) {
        if (options.throwOnError) throw proxyErr;
        const fallbackFilename = extractFilenameFromUrl(url);
        return {
          ok: false,
          type: 'file',
          isMedia: false,
          url,
          initialUrl: url,
          resolvedUrl: url,
          finalUrl: url,
          headersOrigin: initialOrigin,
          statusCode: 0,
          supportsRanges: false,
          resumable: false,
          totalBytes: null,
          contentType: '',
          mimeType: '',
          contentDisposition: '',
          suggestedFilename: fallbackFilename,
          filename: fallbackFilename,
          etag: null,
          lastModified: null,
          headers: {},
          error: proxyErr.message || String(proxyErr)
        };
      }
    }

    const origins = new Set();
    const attemptProbe = async (useRange, method = 'GET', overrideHeaders = null) => {
      const reqHeaders = scopeHeadersForUrl(
        { ...(overrideHeaders || baseHeaders) },
        initialOrigin,
        url
      );
      if (useRange) {
        reqHeaders['Range'] = 'bytes=0-0';
      } else {
        delete reqHeaders['Range'];
      }
      return requestWithRedirects(url, {
        method,
        headers: reqHeaders,
        headersOrigin: initialOrigin,
        timeoutMs,
        maxRedirects,
        proxy,
        allowPrivateNetwork,
        isAutoProbe,
        onRedirect: next => { origins.add(getNormalizedOrigin(next)); },
        signal: internalSignal
      });
    };

    let probeResp;
    let usedRangeHeader = true;
    let recommendedHeaders = null;

    try {
      probeResp = await attemptProbe(true, 'GET');
    } catch (err) {
      if (err && (err.name === 'AbortError' || err.code === 'ERR_SSRF_BLOCKED')) {
        if (err.name === 'AbortError' || options.throwOnError) throw err;
        const fallbackFilename = extractFilenameFromUrl(url);
        return {
          ok: false,
          type: 'file',
          isMedia: false,
          url,
          initialUrl: url,
          resolvedUrl: url,
          finalUrl: url,
          headersOrigin: initialOrigin,
          statusCode: err.statusCode || 403,
          supportsRanges: false,
          resumable: false,
          totalBytes: null,
          contentType: '',
          mimeType: '',
          contentDisposition: '',
          suggestedFilename: fallbackFilename,
          filename: fallbackFilename,
          etag: null,
          lastModified: null,
          headers: {},
          error: err.message || String(err)
        };
      }
      // Fallback to plain GET if Range request caused a connection reset
      try {
        usedRangeHeader = false;
        probeResp = await attemptProbe(false, 'GET');
      } catch (fallbackErr) {
        if (fallbackErr && fallbackErr.name === 'AbortError') throw fallbackErr;
        if (options.throwOnError) throw fallbackErr;
        const fallbackFilename = extractFilenameFromUrl(url);
        return {
          ok: false,
          type: 'file',
          isMedia: false,
          url,
          initialUrl: url,
          resolvedUrl: url,
          finalUrl: url,
          headersOrigin: initialOrigin,
          statusCode: fallbackErr?.statusCode || 0,
          supportsRanges: false,
          resumable: false,
          totalBytes: null,
          contentType: '',
          mimeType: '',
          contentDisposition: '',
          suggestedFilename: fallbackFilename,
          filename: fallbackFilename,
          etag: null,
          lastModified: null,
          headers: {},
          error: fallbackErr.message || String(fallbackErr)
        };
      }
    }

    let { req, res, finalUrl } = probeResp;
    let statusCode = res.statusCode || 0;
    let resHeaders = res.headers || {};

    // Check if server rejected Range: bytes=0-0 (400, 403, 405, 501, or non-zero 416) -> retry plain GET
    const contentRangeInitial = parseContentRange(resHeaders['content-range']);
    const isZeroByte416 = statusCode === 416 && contentRangeInitial && contentRangeInitial.total === 0;

    if (
      usedRangeHeader &&
      (statusCode === 400 ||
        statusCode === 403 ||
        statusCode === 405 ||
        statusCode === 501 ||
        (statusCode === 416 && !isZeroByte416))
    ) {
      res.destroy();
      req.destroy();
      try {
        usedRangeHeader = false;
        probeResp = await attemptProbe(false, 'GET');
        req = probeResp.req;
        res = probeResp.res;
        finalUrl = probeResp.finalUrl;
        statusCode = res.statusCode || 0;
        resHeaders = res.headers || {};
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
      }
    }

    // Bot-check / anti-hotlink 403 recovery: try header-sanitized variant (cross-origin Referer/Cookie cleanup + Sec-Fetch)
    if (statusCode === 403) {
      const altHeaders = buildBotResilientHeaderVariant(baseHeaders, finalUrl || url, url);
      res.destroy();
      req.destroy();
      try {
        usedRangeHeader = false;
        const altResp = await attemptProbe(false, 'GET', altHeaders);
        const altStatus = altResp.res.statusCode || 0;
        req = altResp.req;
        res = altResp.res;
        finalUrl = altResp.finalUrl;
        statusCode = altStatus;
        resHeaders = res.headers || {};
        if (altStatus >= 200 && altStatus < 300) {
          const scopedAlt = scopeHeadersForUrl(altHeaders, initialOrigin, finalUrl || url);
          recommendedHeaders = scopedAlt;
          baseHeaders = scopedAlt;
        }
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
      }
    }

    // Rate-limit / transient retry on 429 / 503 during probe respecting full Retry-After
    const probeRetryMaxMs = Number.isFinite(Number(options.maxProbeRetryWaitMs))
      ? Number(options.maxProbeRetryWaitMs)
      : Math.max(timeoutMs, 30000);
    let lastRetryAfterMs = 0;

    for (let probeRetry = 0; probeRetry < 2 && (statusCode === 429 || statusCode === 503); probeRetry++) {
      const retryInfo = parseRetryAfterInfo(resHeaders['retry-after'], {
        maxWaitMs: Number.isFinite(Number(options.maxRetryAfterMs))
          ? Number(options.maxRetryAfterMs)
          : DEFAULT_MAX_RETRY_AFTER_MS
      });
      if (retryInfo.valid) {
        lastRetryAfterMs = retryInfo.rawMs;
        if (retryInfo.rawMs > probeRetryMaxMs) {
          // Do not issue an early request before Retry-After elapses
          break;
        }
      }
      const waitMs = retryInfo.valid ? retryInfo.waitMs : 400 * (probeRetry + 1);
      res.destroy();
      req.destroy();
      await sleepAbortable(waitMs, internalSignal);
      try {
        usedRangeHeader = false;
        probeResp = await attemptProbe(false, 'GET');
        req = probeResp.req;
        res = probeResp.res;
        finalUrl = probeResp.finalUrl;
        statusCode = res.statusCode || 0;
        resHeaders = res.headers || {};
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        break;
      }
    }

    let botProtected = false;
    if (statusCode === 403 || statusCode === 429 || statusCode === 503) {
      const ctLower = String(resHeaders['content-type'] || '').toLowerCase();
      let sample = '';
      if (ctLower.includes('text/html') || String(resHeaders['cf-mitigated'] || '').toLowerCase().includes('challenge')) {
        sample = await sniffShortResponseBody(res);
      }
      botProtected = isBotChallengeResponse(statusCode, resHeaders, sample);
    }

    // Preserve keep-alive socket on tiny 206 bytes=0-0 responses (<= 4 KB) by draining cleanly;
    // destroy immediately for full 200 OK bodies so we never download the file during probing.
    const probeRespCl = Number(resHeaders['content-length']);
    if (statusCode === 206 && Number.isFinite(probeRespCl) && probeRespCl >= 0 && probeRespCl <= 4096) {
      res.resume();
    } else {
      res.destroy();
      req.destroy();
    }

    const contentType = String(resHeaders['content-type'] || 'application/octet-stream');
    const mimeType = contentType.split(';')[0].trim().toLowerCase();
    const contentDisposition = String(resHeaders['content-disposition'] || '');
    const acceptRanges = String(resHeaders['accept-ranges'] || '').toLowerCase();
    const contentRange = parseContentRange(resHeaders['content-range']);
    const contentLengthRaw = resHeaders['content-length'];
    const contentLength =
      contentLengthRaw !== undefined && contentLengthRaw !== null && contentLengthRaw !== ''
        ? Number(contentLengthRaw)
        : null;

    let supportsRanges = false;
    let totalBytes = null;

    if (statusCode === 206) {
      if (
        contentRange &&
        contentRange.start === 0 &&
        Number.isFinite(contentRange.end) &&
        Number.isFinite(contentRange.total)
      ) {
        totalBytes = contentRange.total;
        supportsRanges = totalBytes > 0;
      } else {
        // 206 without valid Content-Range starting at 0 and known total cannot be trusted for segmented ranges
        totalBytes = null;
        supportsRanges = false;
      }
    } else if (isZeroByte416) {
      totalBytes = 0;
      supportsRanges = true;
      statusCode = 200;
    } else if (statusCode >= 200 && statusCode < 300) {
      totalBytes = Number.isFinite(contentLength) && contentLength >= 0 ? contentLength : null;
      // If we did NOT send Range on this fallback hop and server advertises Accept-Ranges: bytes, it supports ranges.
      // If we DID send Range: bytes=0-0 and server responded 200 OK instead of 206, it ignored Range!
      supportsRanges = !usedRangeHeader && acceptRanges.includes('bytes') && totalBytes !== null && totalBytes > 0;
    }

    const etag = extractStrongEtag(resHeaders['etag']);
    const lastModified = resHeaders['last-modified'] ? String(resHeaders['last-modified']) : null;

    const cdFilename = parseFilenameFromContentDisposition(contentDisposition);
    const suggestedFilename = cdFilename || extractFilenameFromUrl(finalUrl || url, contentType);

    const ok = statusCode >= 200 && statusCode < 300;
    const expiredUrl = [401, 403, 410].includes(statusCode);
    let errorMsg = null;
    if (!ok) {
      if (botProtected) {
        errorMsg = `HTTP ${statusCode}: Bot/Cloudflare koruması tespit edildi`;
      } else if (statusCode === 403) {
        errorMsg = 'HTTP 403: Erişim reddedildi veya bağlantı süresi doldu';
      } else {
        errorMsg = `HTTP ${statusCode}`;
      }
    }

    const result = {
      ok,
      type: 'file',
      isMedia: false,
      url,
      initialUrl: url,
      resolvedUrl: finalUrl,
      finalUrl,
      headersOrigin: initialOrigin,
      statusCode,
      supportsRanges,
      resumable: supportsRanges,
      totalBytes,
      contentType,
      mimeType,
      contentDisposition,
      suggestedFilename,
      filename: suggestedFilename,
      etag,
      lastModified,
      headers: resHeaders,
      recommendedHeaders,
      botProtected,
      expiredUrl,
      retryAfterMs: lastRetryAfterMs || 0,
      error: errorMsg
    };
    if (origins.size) result[probeOrigins] = Object.freeze([...origins]);
    if (result.ok && !internalSignal.aborted) {
      pruneProbeCache();
      _probeCache.delete(cacheKey);
      if (_probeCache.size >= PROBE_CACHE_MAX) {
        const oldestKey = _probeCache.keys().next().value;
        if (oldestKey) _probeCache.delete(oldestKey);
      }
      _probeCache.set(cacheKey, { ts: Date.now(), data: cloneProbeResult(result) });
    }
    return result;
  };

  let entry = !options.bypassCache ? _inflightProbeRequests.get(cacheKey) : null;
  if (!entry) {
    if ((!options.bypassCache && _inflightProbeRequests.size >= 256) ||
        (clientJobId && _activeProbesByClientId.size >= 256)) {
      throw Object.assign(new Error('Too many active probes'), { statusCode: 429 });
    }
    const controller = new AbortController();
    const waiters = new Set();
    const promise = executeProbeCore(controller.signal).finally(() => {
      if (_inflightProbeRequests.get(cacheKey) === entry) {
        _inflightProbeRequests.delete(cacheKey);
      }
      if (clientJobId && _activeProbesByClientId.get(clientJobId) === entry) {
        _activeProbesByClientId.delete(clientJobId);
      }
    });
    promise.catch(() => {});
    entry = { promise, controller, waiters };
    if (!options.bypassCache) {
      _inflightProbeRequests.set(cacheKey, entry);
    }
    if (clientJobId) {
      _activeProbesByClientId.set(clientJobId, entry);
    }
  }

  const waiterToken = Symbol('probeWaiter');
  entry.waiters.add(waiterToken);

  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      entry.waiters.delete(waiterToken);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
      if (entry.controller && entry.controller.signal) {
        entry.controller.signal.removeEventListener('abort', onInternalAbort);
      }
    };
    const onAbortHelper = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (entry.waiters.size === 0) {
        try {
          entry.controller.abort(createAbortError('Probe aborted'));
        } catch (_) {}
      }
      reject(createAbortError('Probe aborted'));
    };
    const onExternalAbort = () => onAbortHelper();
    const onInternalAbort = () => onAbortHelper();

    if (externalSignal) {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    if (entry.controller && entry.controller.signal) {
      entry.controller.signal.addEventListener('abort', onInternalAbort, { once: true });
    }

    entry.promise.then(
      (res) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(cloneProbeResult(res));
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

/**
 * Hierarchical Async Token-Bucket Rate Limiter (Per-Task & Global Speed Throttling)
 * Uses short <= 40ms sleep slices so speed limit changes or pause commands take effect immediately.
 */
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
      // Burst capacity between 4 KB and 512 KB (0.2s of bandwidth) for tight low-rate precision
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
      if (this.rateBps <= 0) return; // Switched to unlimited while waiting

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

/**
 * Rolling Speedometer using a 1.5s sliding window for smooth and responsive Bps calculation.
 */
class RollingSpeedMeter {
  constructor(windowMs = 1500) {
    this.windowMs = windowMs;
    this.samples = [];
    this.startedAt = 0;
    this.totalRecorded = 0;
  }

  record(bytes, now = Date.now()) {
    if (!this.startedAt) this.startedAt = now;
    if (bytes > 0) {
      const last = this.samples.at(-1);
      if (last && now >= last.t && now - last.t < 10) last.b += bytes;
      else this.samples.push({ t: now, b: bytes });
      if (this.samples.length > 256) this.samples.shift();
      this.totalRecorded += bytes;
    }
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
    for (let i = 0; i < this.samples.length; i++) {
      sum += this.samples[i].b;
    }
    const oldest = this.samples[0].t;
    const spanMs = Math.max(100, now - Math.min(oldest, this.startedAt || oldest));
    return Math.round((sum * 1000) / Math.min(this.windowMs, spanMs));
  }

  reset() {
    this.samples = [];
    this.startedAt = 0;
    this.totalRecorded = 0;
  }
}

/**
 * Compute SHA-256 hex digest of a file using streaming reads with AbortSignal support.
 */
function computeFileSha256(filePath, signal = null) {
  if (signal && signal.aborted) {
    return Promise.reject(createAbortError('SHA-256 computation aborted'));
  }
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath, { highWaterMark: 2 * 1024 * 1024 });
    let settled = false;

    const cleanup = () => {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        stream.destroy();
      } catch (_) {}
      reject(createAbortError('SHA-256 computation aborted'));
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    stream.on('data', (chunk) => {
      if (!settled) hash.update(chunk);
    });
    stream.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
    stream.on('end', () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(hash.digest('hex'));
    });
  });
}

/**
 * HttpDownloadJob — Manages a single multi-segment HTTP/HTTPS download task
 * with True IDM In-Flight Dynamic Chunk Splitting (Work Stealing),
 * task-scoped temp files, durable atomic `.voltdm.json` sidecar state persistence,
 * exponential backoff + Retry-After retries, token-bucket rate limiting, and SHA-256 verification.
 */
class HttpDownloadJob extends EventEmitter {
  constructor(task = {}, options = {}) {
    super();

    this.id = task.id || `dl_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    this.clientJobId = task.clientJobId || options.clientJobId || null;
    this.signal = task.signal || options.signal || null;

    this.initialUrl = task.initialUrl || task.url;
    this.url = this.initialUrl;
    this.resolvedUrl = task.resolvedUrl || task.finalUrl || this.initialUrl;
    this.finalUrl = this.resolvedUrl;
    this.pageUrl = task.pageUrl || '';
    this.headersOrigin = task.headersOrigin || options.headersOrigin || getNormalizedOrigin(this.initialUrl);

    this.savePath = task.savePath || task.fullPath;
    if (!this.savePath) {
      throw new Error('HttpDownloadJob requires task.savePath');
    }

    const safeId = sanitizeTaskIdForFilename(this.id);
    this.tempPath = `${this.savePath}.part.${safeId}.voltdm`;
    this.sidecarPath = `${this.tempPath}.json`;

    this.collisionPolicy =
      String(task.collisionPolicy || options.collisionPolicy || 'rename').toLowerCase() === 'overwrite'
        ? 'overwrite'
        : 'rename';
    this.collisionStyle =
      String(task.collisionStyle || options.collisionStyle || 'parens').toLowerCase() === 'underscore'
        ? 'underscore'
        : 'parens';

    const rawMaxConns = task.maxConnectionsPerTask ?? options.maxConnectionsPerTask ?? 16;
    this.matchDomainRule = options.matchDomainRule;
    if (!this.matchDomainRule && options.domainRules?.length) {
      const { matchDomainRule } = require('./store');
      this.matchDomainRule = url => matchDomainRule(url, options.domainRules);
    }
    this.domainMaxConnections = options.domainRule?.maxConnections ?? 32;
    this.maxConnectionsPerTask = Math.max(1, Math.min(this.domainMaxConnections, Math.floor(Number(rawMaxConns) || 16)));
    const reqConns = Number(task.connections ?? options.connections ?? 8) || 8;
    this.connections = Math.max(1, Math.min(this.maxConnectionsPerTask, Math.floor(reqConns)));

    this.minSplitBytes = Number(
      task.minSplitBytes || options.minSplitBytes || DEFAULT_MIN_SPLIT_BYTES
    );
    this.maxRetries = Number(task.maxRetries ?? options.maxRetries ?? 5);
    this.timeoutMs = Number(task.timeoutMs || options.timeoutMs || 20000);
    this.stallTimeoutMs = Number(task.stallTimeoutMs || options.stallTimeoutMs || 12000);
    this.maxRetryAfterMs = Number.isFinite(Number(task.maxRetryAfterMs ?? options.maxRetryAfterMs))
      ? Math.max(0, Number(task.maxRetryAfterMs ?? options.maxRetryAfterMs))
      : DEFAULT_MAX_RETRY_AFTER_MS;

    this.allowPrivateNetwork =
      options.allowPrivateNetwork !== undefined
        ? Boolean(options.allowPrivateNetwork)
        : task.allowPrivateNetwork !== undefined
        ? Boolean(task.allowPrivateNetwork)
        : true;
    this.isAutoProbe = Boolean(options.isAutoProbe || task.isAutoProbe);

    this.effectiveConnections = this.connections;
    this.adaptiveConcurrency = options.adaptiveConcurrency !== false && task.adaptiveConcurrency !== false;
    this.diskSafetyMarginBytes = Number.isFinite(Number(options.diskSafetyMarginBytes ?? task.diskSafetyMarginBytes))
      ? Math.max(0, Number(options.diskSafetyMarginBytes ?? task.diskSafetyMarginBytes))
      : undefined;
    this._adaptiveLastTuneAt = 0;
    this._adaptiveLastSpeedBps = 0;
    this._adaptiveLastRateLimitAt = 0;
    this._adaptiveRateLimitHits = 0;
    this.zeroByteFailureCount = 0;
    this._downgradingToSingleStream = false;
    this._handlingValidatorMismatch = false;
    this._validatorMismatchCount = 0;
    this._hasWrittenAnyBytes = false;
    this._earliestRetryAt = 0;
    this._reResolveAttempts = 0;
    this._reResolvePromise = null;
    this._verifiedProbeUrl = null;

    this.rawHeaders = { ...(task.headers || options.headers || {}) };
    this.headers = normalizeHeaders(this.rawHeaders, {
      referer: task.referer || task.pageUrl || options.referer,
      cookie: task.cookie || options.cookie,
      userAgent: task.userAgent || options.userAgent,
      origin: task.origin || options.origin,
      authorization: task.authorization || options.authorization,
      proxyAuthorization: task.proxyAuthorization || options.proxyAuthorization
    });

    // Proxy & proxyPolicy resolution
    const taskProxyObj = task.proxy && typeof task.proxy === 'object' ? task.proxy : null;
    this.proxyPolicy = String(
      task.proxyPolicy ||
        (taskProxyObj && taskProxyObj.mode) ||
        options.proxyPolicy ||
        'inherit'
    )
      .trim()
      .toLowerCase();

    let resolvedProxyUrl = '';
    if (this.proxyPolicy === 'direct' || this.proxyPolicy === 'none') {
      resolvedProxyUrl = '';
    } else if (typeof task.proxy === 'string' && task.proxy.trim()) {
      resolvedProxyUrl = task.proxy.trim();
    } else if (taskProxyObj && taskProxyObj.url) {
      resolvedProxyUrl = String(taskProxyObj.url).trim();
    } else if (task.proxyUrl !== undefined && String(task.proxyUrl).trim() !== '') {
      resolvedProxyUrl = String(task.proxyUrl).trim();
    } else if (task.proxyUrl === undefined && options.proxyUrl) {
      resolvedProxyUrl = String(options.proxyUrl).trim();
    }

    this.proxyUrl = resolvedProxyUrl;
    this.proxy = null;
    this._proxyError = null;
    if ((this.proxyPolicy === 'required' || this.proxyPolicy === 'strict' || (taskProxyObj && taskProxyObj.required)) && !this.proxyUrl) {
      this._proxyError = new Error('Proxy required by proxyPolicy but none configured');
    } else if (this.proxyUrl) {
      try {
        this.proxy = parseProxyUrl(this.proxyUrl);
      } catch (proxyErr) {
        this._proxyError = proxyErr;
      }
    }
    this._tried403SingleRecovery = false;

    this.totalBytes =
      task.totalBytes !== undefined && task.totalBytes !== null ? Number(task.totalBytes) : null;
    this.downloadedBytes = Number(task.downloadedBytes || 0);
    this.committedDownloadedBytes = 0;
    this.supportsRanges = Boolean(task.supportsRanges ?? task.resumable ?? false);
    this.etag = extractStrongEtag(task.etag ?? (task.validator && task.validator.etag));
    this.lastModified = task.lastModified ?? (task.validator && task.validator.lastModified) ?? null;
    this.mimeType = task.mimeType || task.contentType || 'application/octet-stream';
    this.expectedSha256 = normalizeExpectedSha256(
      task.expectedSha256 ??
        task.expectedHash ??
        task.checksum ??
        options.expectedSha256 ??
        options.expectedHash ??
        options.checksum ??
        null
    );
    this.sha256 = task.sha256 || null;

    this.status = task.status || 'queued';
    this.statusText = task.statusText || 'Sırada';
    this.progress = Number(task.progress || 0);
    this.speedBps = 0;
    this.etaSeconds = null;
    this.workStealCount = Number(task.workStealCount || 0);
    this.activeConnections = 0;
    this.error = null;

    this.segments = Array.isArray(task.segments)
      ? task.segments.map((s, idx) => ({
          id: s.id || idx + 1,
          startByte: Number(s.startByte),
          currentByte: Number(s.currentByte ?? s.startByte),
          committedByte: Number(s.currentByte ?? s.startByte),
          endByte: Number(s.endByte),
          downloadedBytes: Number(
            s.downloadedBytes || Math.max(0, Number(s.currentByte ?? s.startByte) - Number(s.startByte))
          ),
          totalBytes: Number(s.totalBytes || Math.max(0, Number(s.endByte) - Number(s.startByte) + 1)),
          progress: Number(s.progress || 0),
          speedBps: 0,
          status: s.status || 'pending',
          stolenFrom: s.stolenFrom || null,
          retries: 0,
          _pendingWriteRanges: []
        }))
      : [];

    // Rate limiters
    this.globalBucket = options.globalBucket || null;
    this.domainSpeedBps = (options.domainRule?.speedLimitKBps || 0) * 1024;
    this.jobBucket = new TokenBucket(0);
    this.setSpeedLimit(task.speedLimitBps || options.speedLimitBps || 0);
    this._applyDomainRule(this.initialUrl);
    this._applyDomainRule(this.resolvedUrl);

    // Optional callback hooks passed in options
    this.callbacks = {
      onProgress: options.onProgress || null,
      onCompleted: options.onCompleted || options.onComplete || null,
      onFailed: options.onFailed || options.onError || null,
      onPaused: options.onPaused || options.onPause || null,
      onWorkSteal: options.onWorkSteal || options.onSplit || null,
      onUpdate: options.onUpdate || null
    };

    // Dedicated HTTP/1.1 keep-alive agents per job so parallel segments get independent sockets
    this.httpAgent = null;
    this.httpsAgent = null;
    this.httpsTls12Agent = null;
    this.httpsForwardProxyAgent = null;
    this.httpsForwardProxyTls12Agent = null;
    this._initAgents(true);

    // Runtime state
    this.fileHandle = null;
    this.inFlightWrites = new Set();
    this.activeRequests = new Map(); // segId -> { req, res, abort }
    this.segmentSpeedMeters = new Map(); // segId -> RollingSpeedMeter
    this.jobSpeedMeter = new RollingSpeedMeter(1500);
    this.progressTimer = null;
    this.sidecarTimer = null;
    this.startedAt = null;
    this.completedAt = null;
    this._runningPromise = null;
    this._pausePromise = null;
    this._finalizing = false;
    this._published = false;
    this._cancelRequested = false;
    this._pauseRequested = false;
    this._closingFileHandle = false;
    this._activeDatasyncPromise = null;
    this._sidecarSaveChain = Promise.resolve();
    this._pendingTimers = new Set();
    this._writeError = null;
    this._jobAbortController = new AbortController();
    this._externalSignalListener = null;

    if (this.signal) {
      if (this.signal.aborted) {
        this._cancelRequested = true;
        this.status = 'canceled';
        this.statusText = 'İptal Edildi';
        this._jobAbortController.abort(createAbortError('Task aborted by signal'));
      } else {
        this._externalSignalListener = () => {
          this.cancel({ deleteTemp: true, fromSignal: true }).catch(() => {});
        };
        this.signal.addEventListener('abort', this._externalSignalListener, { once: true });
      }
    }
  }

  _cleanupExternalSignal() {
    if (this.signal && this._externalSignalListener) {
      this.signal.removeEventListener('abort', this._externalSignalListener);
      this._externalSignalListener = null;
    }
  }

  _isAbortedOrPaused() {
    return Boolean(
      this._cancelRequested ||
        this._pauseRequested ||
        this.status === 'canceled' ||
        this.status === 'cancelled' ||
        this.status === 'paused' ||
        this.status === 'aborted' ||
        (!this._publishing && this.signal && this.signal.aborted) ||
        this._jobAbortController.signal.aborted
    );
  }

  _isAbortedOrCanceled() {
    return Boolean(
      this._cancelRequested ||
        this.status === 'canceled' ||
        this.status === 'cancelled' ||
        this.status === 'aborted' ||
        (this.signal && this.signal.aborted)
    );
  }

  _clearPendingTimers() {
    for (const t of this._pendingTimers) {
      clearTimeout(t);
    }
    this._pendingTimers.clear();
  }

  _scheduleAbortableDelay(delayMs, callback) {
    const targetAt = Date.now() + Math.max(0, Number(delayMs) || 0);
    const arm = () => {
      if (this._isAbortedOrPaused() || this.status !== 'downloading') return;
      const remaining = targetAt - Date.now();
      if (remaining <= 0) {
        callback();
        return;
      }
      const timer = setTimeout(() => {
        this._pendingTimers.delete(timer);
        if (this._isAbortedOrPaused() || this.status !== 'downloading') return;
        if (Date.now() < targetAt) {
          arm();
          return;
        }
        callback();
      }, remaining);
      if (timer.unref) timer.unref();
      this._pendingTimers.add(timer);
    };
    arm();
  }

  _getHeadersForUrl(targetUrl) {
    return scopeHeadersForUrl(this.headers, this.headersOrigin, targetUrl);
  }

  _setResolvedUrl(url) {
    this.resolvedUrl = this.finalUrl = url;
    this._applyDomainRule(url);
  }

  async _probeWithDomainRules(url, options) {
    const probe = await probeUrl(url, options);
    for (const origin of probe[probeOrigins] || []) this._applyDomainRule(origin);
    return probe;
  }

  _applyDomainRule(url) {
    const rule = this.matchDomainRule?.(url);
    if (!rule) return;
    this.domainMaxConnections = Math.min(this.domainMaxConnections, rule.maxConnections);
    this.setMaxConnectionsPerTask(this.maxConnectionsPerTask);
    const rate = rule.speedLimitKBps * 1024;
    if (rate > 0 && (!this.domainSpeedBps || rate < this.domainSpeedBps)) {
      this.domainSpeedBps = rate;
      this.setSpeedLimit(this.getSpeedLimit());
    }
  }

  setMaxConnectionsPerTask(n) {
    const cap = Math.max(1, Math.min(this.domainMaxConnections, Math.floor(Number(n) || 16)));
    this.maxConnectionsPerTask = cap;
    this.connections = Math.max(1, Math.min(cap, this.connections));
    this.effectiveConnections = Math.max(1, Math.min(cap, this.effectiveConnections || this.connections));
  }

  _initAgents(forceRecreate = false) {
    if (forceRecreate) {
      this._destroyAgents();
    }
    if (!this.proxy) {
      const usePublicPool = !this.allowPrivateNetwork || this.isAutoProbe;
      this._usingSharedAgents = true;
      this.httpAgent = usePublicPool ? SHARED_PUBLIC_HTTP_AGENT : SHARED_HTTP_AGENT;
      this.httpsAgent = usePublicPool ? SHARED_PUBLIC_HTTPS_AGENT : SHARED_HTTPS_AGENT;
      this.httpsTls12Agent = usePublicPool ? SHARED_PUBLIC_HTTPS_TLS12_AGENT : SHARED_HTTPS_TLS12_AGENT;
      this.httpsForwardProxyAgent = null;
      this.httpsForwardProxyTls12Agent = null;
      return;
    }
    this._usingSharedAgents = false;
    if (forceRecreate || !this.httpAgent || this.httpAgent.destroyed) {
      this.httpAgent = createHttpAgent({
        timeoutMs: this.timeoutMs,
        keepAlive: true,
        proxy: this.proxy
      });
    }
    if (forceRecreate || !this.httpsAgent || this.httpsAgent.destroyed) {
      this.httpsAgent = createHttpsAgent({
        forceTls12: false,
        timeoutMs: this.timeoutMs,
        keepAlive: true,
        proxy: this.proxy
      });
    }
    if (forceRecreate || !this.httpsTls12Agent || this.httpsTls12Agent.destroyed) {
      this.httpsTls12Agent = createHttpsAgent({
        forceTls12: true,
        timeoutMs: this.timeoutMs,
        keepAlive: true,
        proxy: this.proxy
      });
    }
    if (this.proxy && this.proxy.type === 'https') {
      if (forceRecreate || !this.httpsForwardProxyAgent || this.httpsForwardProxyAgent.destroyed) {
        this.httpsForwardProxyAgent = createHttpsForwardProxyAgent({
          forceTls12: false,
          timeoutMs: this.timeoutMs,
          keepAlive: true
        });
      }
      if (
        forceRecreate ||
        !this.httpsForwardProxyTls12Agent ||
        this.httpsForwardProxyTls12Agent.destroyed
      ) {
        this.httpsForwardProxyTls12Agent = createHttpsForwardProxyAgent({
          forceTls12: true,
          timeoutMs: this.timeoutMs,
          keepAlive: true
        });
      }
    }
  }

  setSpeedLimit(bps) {
    const cap = this.domainSpeedBps;
    this.jobBucket.setRate(cap && bps > 0 ? Math.min(cap, bps) : cap || bps);
  }

  getSpeedLimit() {
    return this.jobBucket.getRate();
  }

  /**
   * Compute effective minimum split size (bytes per half after split).
   * Defaults to 256 KB (meaning splits occur when remaining >= 512 KB),
   * and scales proportionally for smaller files (<= 20 MB) so dynamic segmentation works aggressively
   * on small videos and multi-MB files when per-connection CDN throttling occurs.
   */
  _getEffectiveMinSplitBytes() {
    if (this.totalBytes && this.totalBytes <= 20 * 1024 * 1024) {
      const scaled = Math.max(64 * 1024, Math.floor(this.totalBytes / (Math.max(4, this.connections) * 4)));
      return Math.min(this.minSplitBytes, scaled);
    }
    return this.minSplitBytes;
  }

  /**
   * Synchronize segment derived telemetry (downloadedBytes, totalBytes, progress, speedBps)
   * and aggregate job telemetry.
   */
  _recalculateTelemetry(now = Date.now()) {
    if (this.supportsRanges && this.segments.length > 0 && this.totalBytes > 0) {
      let totalDownloaded = 0;
      let activeCount = 0;
      let sumSegmentSpeed = 0;

      for (let i = 0; i < this.segments.length; i++) {
        const seg = this.segments[i];
        seg.totalBytes = Math.max(0, seg.endByte - seg.startByte + 1);
        const rawDown = Math.max(0, seg.currentByte - seg.startByte);
        seg.downloadedBytes = Math.min(seg.totalBytes, rawDown);
        seg.progress =
          seg.totalBytes > 0
            ? Math.min(100, Math.round((seg.downloadedBytes / seg.totalBytes) * 1000) / 10)
            : 100;

        if (seg.status === 'downloading') {
          activeCount += 1;
          const meter = this.segmentSpeedMeters.get(seg.id);
          seg.speedBps = meter ? meter.getSpeedBps(now) : 0;
          sumSegmentSpeed += seg.speedBps;
        } else {
          seg.speedBps = 0;
        }

        totalDownloaded += seg.downloadedBytes;
      }

      this.downloadedBytes = Math.min(this.totalBytes, totalDownloaded);
      this.progress = Math.min(
        100,
        Math.round((this.downloadedBytes / this.totalBytes) * 1000) / 10
      );
      this.activeConnections = activeCount;
      const jobMeterSpeed = this.jobSpeedMeter.getSpeedBps(now);
      this.speedBps =
        this.status === 'downloading' ? Math.max(sumSegmentSpeed, jobMeterSpeed) : 0;
      this.etaSeconds =
        this.speedBps > 0 && this.totalBytes > this.downloadedBytes
          ? Math.max(0, Math.ceil((this.totalBytes - this.downloadedBytes) / this.speedBps))
          : this.downloadedBytes >= this.totalBytes
          ? 0
          : null;
    } else {
      // Single-stream download
      if (this.segments.length === 1) {
        const seg = this.segments[0];
        seg.downloadedBytes = this.downloadedBytes;
        seg.totalBytes = this.totalBytes || this.downloadedBytes;
        seg.progress =
          this.totalBytes && this.totalBytes > 0
            ? Math.min(100, Math.round((this.downloadedBytes / this.totalBytes) * 1000) / 10)
            : this.status === 'completed'
            ? 100
            : 0;
        seg.speedBps = this.status === 'downloading' ? this.jobSpeedMeter.getSpeedBps(now) : 0;
      }
      this.activeConnections = this.status === 'downloading' ? 1 : 0;
      this.speedBps = this.status === 'downloading' ? this.jobSpeedMeter.getSpeedBps(now) : 0;
      if (this.totalBytes && this.totalBytes > 0) {
        this.progress = Math.min(
          100,
          Math.round((this.downloadedBytes / this.totalBytes) * 1000) / 10
        );
        this.etaSeconds =
          this.speedBps > 0 && this.totalBytes > this.downloadedBytes
            ? Math.max(0, Math.ceil((this.totalBytes - this.downloadedBytes) / this.speedBps))
            : 0;
      } else {
        this.progress = this.status === 'completed' ? 100 : 0;
        this.etaSeconds = null;
      }
    }
  }

  getSnapshot() {
    this._recalculateTelemetry();
    return {
      id: this.id,
      clientJobId: this.clientJobId,
      url: this.url,
      initialUrl: this.initialUrl,
      resolvedUrl: this.resolvedUrl,
      finalUrl: this.finalUrl,
      pageUrl: this.pageUrl,
      savePath: this.savePath,
      tempPath: this.tempPath,
      sidecarPath: this.sidecarPath,
      mimeType: this.mimeType,
      status: this.status,
      statusText: this.statusText,
      totalBytes: this.totalBytes,
      downloadedBytes: this.downloadedBytes,
      progress: this.progress,
      speedBps: this.speedBps,
      etaSeconds: this.etaSeconds,
      supportsRanges: this.supportsRanges,
      resumable: this.supportsRanges,
      connections: this.connections,
      maxConnectionsPerTask: this.maxConnectionsPerTask,
      activeConnections: this.activeConnections,
      workStealCount: this.workStealCount,
      etag: this.etag,
      lastModified: this.lastModified,
      expectedSha256: this.expectedSha256,
      sha256: this.sha256,
      checksumSha256: this.checksumSha256 || this.sha256 || null,
      effectiveConnections: this.effectiveConnections,
      error: this.error,
      errorCode: this.error ? this.errorCode || null : null,
      segments: this.segments.map((s) => ({
        id: s.id,
        startByte: s.startByte,
        currentByte: s.currentByte,
        endByte: s.endByte,
        downloadedBytes: s.downloadedBytes,
        totalBytes: s.totalBytes,
        progress: s.progress,
        speedBps: s.speedBps,
        status: s.status,
        stolenFrom: s.stolenFrom
      })),
      updatedAt: Date.now(),
      completedAt: this.completedAt
    };
  }

  toJSON() {
    return this.getSnapshot();
  }

  getState() {
    return this.getSnapshot();
  }

  _markSegmentWriteCommitted(seg, startOffset, endOffset) {
    if (!seg) return;
    if (!Array.isArray(seg._pendingWriteRanges)) {
      seg._pendingWriteRanges = [];
    }
    if (seg.committedByte === undefined || seg.committedByte === null) {
      seg.committedByte = seg.startByte;
    }
    seg._pendingWriteRanges.push([startOffset, endOffset]);
    seg._pendingWriteRanges.sort((a, b) => a[0] - b[0]);
    while (
      seg._pendingWriteRanges.length > 0 &&
      seg._pendingWriteRanges[0][0] <= seg.committedByte
    ) {
      const [, rangeEnd] = seg._pendingWriteRanges.shift();
      if (rangeEnd > seg.committedByte) {
        seg.committedByte = rangeEnd;
      }
    }
  }

  _buildSidecarPayload(useCommitted = true) {
    this._recalculateTelemetry();
    let aggCommitted = 0;
    const serializedSegs = this.segments.map((s) => {
      const rawCursor = useCommitted
        ? s.committedByte !== undefined
          ? s.committedByte
          : s.startByte
        : s.currentByte;
      const safeCursor = Math.max(s.startByte, Math.min(s.endByte + 1, rawCursor));
      const segTotal = Math.max(0, s.endByte - s.startByte + 1);
      const segDown = Math.min(segTotal, Math.max(0, safeCursor - s.startByte));
      aggCommitted += segDown;
      const isDone =
        (this.supportsRanges && safeCursor > s.endByte) ||
        (s.status === 'completed' && (!useCommitted || safeCursor >= s.endByte + 1));
      return {
        id: s.id,
        startByte: s.startByte,
        currentByte: safeCursor,
        endByte: s.endByte,
        downloadedBytes: segDown,
        totalBytes: segTotal,
        progress: segTotal > 0 ? Math.min(100, Math.round((segDown / segTotal) * 1000) / 10) : 100,
        speedBps: 0,
        status: isDone ? 'completed' : 'paused',
        stolenFrom: s.stolenFrom || null
      };
    });

    const safeDownloaded = this.supportsRanges
      ? aggCommitted
      : useCommitted
      ? this.committedDownloadedBytes
      : this.downloadedBytes;

    return {
      version: 2,
      id: this.id,
      url: this.url,
      initialUrl: this.initialUrl,
      resolvedUrl: this.resolvedUrl,
      finalUrl: this.finalUrl,
      pageUrl: this.pageUrl,
      savePath: this.savePath,
      tempPath: this.tempPath,
      totalBytes: this.totalBytes,
      downloadedBytes: safeDownloaded,
      supportsRanges: this.supportsRanges,
      connections: this.connections,
      workStealCount: this.workStealCount,
      etag: this.etag,
      lastModified: this.lastModified,
      expectedSha256: this.expectedSha256,
      headers: sanitizeHeadersForPersistence(this.rawHeaders),
      updatedAt: Date.now(),
      segments: serializedSegs
    };
  }

  /**
   * Persist sidecar state atomically (`.voltdm.json.tmp` -> `fsync` -> `rename`),
   * flushing data file handle before writing progress. Never writes secrets or proxy credentials.
   */
  _saveSidecarDurable({ useCommitted = true, syncFileHandle = true } = {}) {
    const run = async () => {
      if (this.status === 'completed' || this.status === 'canceled') return;

      // Capture committed watermarks BEFORE datasync so sidecar only records data flushed to disk
      const payload = this._buildSidecarPayload(useCommitted);

      if (syncFileHandle && this.fileHandle && !this._closingFileHandle) {
        const fh = this.fileHandle;
        const syncPromise = fh.datasync();
        this._activeDatasyncPromise = syncPromise;
        try {
          await syncPromise;
        } finally {
          if (this._activeDatasyncPromise === syncPromise) {
            this._activeDatasyncPromise = null;
          }
        }
      }

      const dir = path.dirname(this.sidecarPath);
      await fs.promises.mkdir(dir, { recursive: true });
      const tmpSidecar = `${this.sidecarPath}.tmp`;
      const jsonBuf = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');

      const tmpFh = await retryFsOp(() => fs.promises.open(tmpSidecar, 'w'));
      try {
        await writeAllToFileHandle(tmpFh, jsonBuf, 0);
        await tmpFh.sync();
      } finally {
        await tmpFh.close();
      }

      await retryFsOp(() => fs.promises.rename(tmpSidecar, this.sidecarPath));
    };

    const next = this._sidecarSaveChain.then(run, run);
    this._sidecarSaveChain = next.catch(err => {
      if (categorizer.isDiskFull(err) && this.status === 'downloading') void this._failJob(err);
    });
    return next;
  }

  async _closeFileHandleSafely({ syncFirst = true } = {}) {
    if (!this.fileHandle) return;
    this._closingFileHandle = true;
    try {
      if (this._activeDatasyncPromise) {
        await this._activeDatasyncPromise.catch(() => {});
      }
      const fh = this.fileHandle;
      this.fileHandle = null;
      try {
        if (syncFirst) {
          await fh.sync();
        }
      } finally {
        await fh.close();
      }
    } finally {
      this._closingFileHandle = false;
    }
  }

  _validateSidecarData(data) {
    if (!data || typeof data !== 'object') return false;
    if (!data.id || String(data.id) !== String(this.id)) return false;
    if (!Array.isArray(data.segments) || data.segments.length === 0) return false;

    const totalBytes = data.totalBytes !== null && data.totalBytes !== undefined ? Number(data.totalBytes) : null;
    const isSegmented = Boolean(data.supportsRanges);
    if (isSegmented && (!Number.isSafeInteger(totalBytes) || totalBytes <= 0)) {
      return false;
    }

    let maxCommittedOffset = 0;
    const normalized = [];
    for (let i = 0; i < data.segments.length; i++) {
      const s = data.segments[i];
      if (!s || typeof s !== 'object') return false;
      const startByte = Number(s.startByte);
      const endByte = Number(s.endByte);
      const currentByte = Number(s.currentByte ?? startByte);
      if (
        !Number.isSafeInteger(startByte) ||
        !Number.isSafeInteger(endByte) ||
        !Number.isSafeInteger(currentByte) ||
        startByte < 0 ||
        endByte < startByte ||
        currentByte < startByte ||
        currentByte > endByte + 1
      ) {
        return false;
      }
      if (currentByte > startByte && currentByte > maxCommittedOffset) {
        maxCommittedOffset = currentByte;
      }
      normalized.push({ startByte, endByte, currentByte });
    }

    if (isSegmented) {
      normalized.sort((a, b) => a.startByte - b.startByte);
      let expectedStart = 0;
      for (const seg of normalized) {
        if (seg.startByte !== expectedStart) return false;
        expectedStart = seg.endByte + 1;
      }
      if (expectedStart !== totalBytes) return false;
    }

    if (!fs.existsSync(this.tempPath)) return false;
    let st;
    try {
      st = fs.statSync(this.tempPath);
    } catch (_) {
      return false;
    }
    if (!st || st.size < maxCommittedOffset) {
      return false;
    }
    return true;
  }

  /**
   * Load verified sidecar state file (with `.tmp` fallback if main sidecar is corrupt).
   * Never trusts preallocated `tempPath` disk size without a valid matching sidecar.
   */
  _loadSidecarIfPresent() {
    if (!fs.existsSync(this.tempPath)) {
      return false;
    }
    const candidates = [this.sidecarPath, `${this.sidecarPath}.tmp`];
    for (const candidatePath of candidates) {
      try {
        if (!fs.existsSync(candidatePath)) continue;
        const raw = fs.readFileSync(candidatePath, 'utf8');
        if (!raw || !raw.trim()) continue;
        const data = JSON.parse(raw);
        if (!this._validateSidecarData(data)) continue;

        if (Number.isFinite(data.totalBytes) && data.totalBytes > 0) {
          this.totalBytes = data.totalBytes;
        }
        if (data.supportsRanges !== undefined) {
          this.supportsRanges = Boolean(data.supportsRanges);
        }
        if (data.initialUrl && !this.initialUrl) {
          this.initialUrl = data.initialUrl;
          this.url = data.initialUrl;
        }
        if (data.resolvedUrl || data.finalUrl) {
          if (!this.resolvedUrl || this.resolvedUrl === this.initialUrl) {
            this._setResolvedUrl(data.resolvedUrl || data.finalUrl);
          }
        }
        if (data.etag && !this.etag) {
          this.etag = extractStrongEtag(data.etag);
        }
        if (data.lastModified && !this.lastModified) {
          this.lastModified = data.lastModified;
        }
        if (Number.isFinite(data.workStealCount)) {
          this.workStealCount = Math.max(this.workStealCount, data.workStealCount);
        }

        this.segments = data.segments.map((s, idx) => {
          const startByte = Number(s.startByte);
          const endByte = Number(s.endByte);
          const currentByte = Number(s.currentByte ?? startByte);
          const isDone = currentByte > endByte;
          const resolvedCursor = isDone ? endByte + 1 : currentByte;
          return {
            id: s.id || idx + 1,
            startByte,
            currentByte: resolvedCursor,
            committedByte: resolvedCursor,
            endByte,
            downloadedBytes: isDone ? endByte - startByte + 1 : Math.max(0, resolvedCursor - startByte),
            totalBytes: Math.max(0, endByte - startByte + 1),
            progress: isDone
              ? 100
              : endByte - startByte + 1 > 0
              ? Math.round(((resolvedCursor - startByte) / (endByte - startByte + 1)) * 1000) / 10
              : 0,
            speedBps: 0,
            status: isDone ? 'completed' : 'pending',
            stolenFrom: s.stolenFrom || null,
            retries: 0,
            _pendingWriteRanges: []
          };
        });
        this._hasWrittenAnyBytes = this.segments.some((s) => s.currentByte > s.startByte);
        const restoredBytes = this.supportsRanges
          ? this._getAggregateDownloadedBytes()
          : (Number.isFinite(Number(data.downloadedBytes)) ? Math.max(0, Number(data.downloadedBytes)) : 0);
        this.downloadedBytes = restoredBytes;
        this.committedDownloadedBytes = restoredBytes;
        return true;
      } catch (_) {
        // Try fallback candidate
      }
    }
    return false;
  }

  /**
   * Build initial segments array [0 .. totalBytes - 1] across N parallel connections.
   */
  _buildInitialSegments() {
    if (!this.supportsRanges || !this.totalBytes || this.totalBytes <= 0) {
      this.segments = [
        {
          id: 1,
          startByte: 0,
          currentByte: 0,
          committedByte: 0,
          endByte: this.totalBytes && this.totalBytes > 0 ? this.totalBytes - 1 : 0,
          downloadedBytes: 0,
          totalBytes: this.totalBytes || 0,
          progress: 0,
          speedBps: 0,
          status: 'pending',
          stolenFrom: null,
          retries: 0,
          _pendingWriteRanges: []
        }
      ];
      return;
    }

    const effectiveConns = Math.max(1, Math.min(this.maxConnectionsPerTask, this.connections));
    const maxReasonableSegments = Math.max(1, Math.floor(this.totalBytes / MIN_INITIAL_SEGMENT_BYTES));
    const numSegments = Math.max(1, Math.min(effectiveConns, maxReasonableSegments));
    const chunkSize = Math.floor(this.totalBytes / numSegments);

    const segs = [];
    for (let i = 0; i < numSegments; i++) {
      const startByte = i * chunkSize;
      const endByte = i === numSegments - 1 ? this.totalBytes - 1 : (i + 1) * chunkSize - 1;
      segs.push({
        id: i + 1,
        startByte,
        currentByte: startByte,
        committedByte: startByte,
        endByte,
        downloadedBytes: 0,
        totalBytes: endByte - startByte + 1,
        progress: 0,
        speedBps: 0,
        status: 'pending',
        stolenFrom: null,
        retries: 0,
        _pendingWriteRanges: []
      });
    }
    this.segments = segs;
  }

  _emitProgress() {
    const snap = this.getSnapshot();
    this.emit('progress', snap);
    this.emit('update', snap);
    if (typeof this.callbacks.onProgress === 'function') {
      try {
        this.callbacks.onProgress(snap);
      } catch (_) {}
    }
    if (typeof this.callbacks.onUpdate === 'function') {
      try {
        this.callbacks.onUpdate(snap);
      } catch (_) {}
    }
  }

  _startTimers() {
    this._stopTimers();
    this.progressTimer = setInterval(() => {
      if (this.status === 'downloading') {
        this._emitProgress();
      }
    }, 120);
    if (this.progressTimer.unref) this.progressTimer.unref();

    let lastSidecarSaveAt = Date.now();
    this.sidecarTimer = setInterval(() => {
      if (this.status === 'downloading' && this.supportsRanges && !this._closingFileHandle) {
        this._evaluateAdaptiveConcurrency();
        const now = Date.now();
        // Throttle periodic sidecar disk flushes to every 2.5s without stalling active socket reads
        if (now - lastSidecarSaveAt >= 2500) {
          lastSidecarSaveAt = now;
          this._saveSidecarDurable({ useCommitted: true, syncFileHandle: false }).catch(() => {});
        }
      }
    }, 1000);
    if (this.sidecarTimer.unref) this.sidecarTimer.unref();
  }

  /**
   * Adaptive Concurrency Auto-Tuner:
   * - Holds back during cooldown after 429/503 rate-limit hits.
   * - Smoothly ramps effectiveConnections up (up to min(16, maxConnectionsPerTask))
   *   on fast, healthy hosts and fills newly opened slots via work-stealing.
   * - Steps back gently if scaling caused throughput regression.
   */
  _evaluateAdaptiveConcurrency(now = Date.now()) {
    if (!this.adaptiveConcurrency || this.status !== 'downloading' || !this.supportsRanges) return;
    if (!this.totalBytes || this.totalBytes <= 0) return;
    if (this._getEffectiveThrottleRateBps() > 0) return;

    const TUNE_INTERVAL_MS = 1000;
    const RATE_LIMIT_COOLDOWN_MS = 15000;
    if (this._adaptiveLastTuneAt && now - this._adaptiveLastTuneAt < TUNE_INTERVAL_MS) return;
    if (this._adaptiveLastRateLimitAt) {
      if (now - this._adaptiveLastRateLimitAt < RATE_LIMIT_COOLDOWN_MS) {
        this._adaptiveLastTuneAt = now;
        return;
      }
      // Cooldown elapsed cleanly: allow gradual recovery
      this._adaptiveRateLimitHits = 0;
      this._adaptiveLastRateLimitAt = 0;
    }

    const currentSpeed = this.jobSpeedMeter.getSpeedBps(now);
    const maxCap = Math.max(1, Math.min(16, this.maxConnectionsPerTask || 16));
    const remaining = Math.max(0, this.totalBytes - this.downloadedBytes);
    const curEff = Math.max(1, this.effectiveConnections || this.connections);

    if (
      curEff < maxCap &&
      this._adaptiveRateLimitHits === 0 &&
      remaining >= 512 * 1024 &&
      (currentSpeed >= 1024 * 1024 ||
        (this._adaptiveLastSpeedBps > 0 && currentSpeed >= this._adaptiveLastSpeedBps * 1.05))
    ) {
      const step = remaining >= 8 * 1024 * 1024 ? 4 : 2;
      const nextEff = Math.min(maxCap, curEff + step);
      if (nextEff > curEff) {
        this.effectiveConnections = nextEff;
        this._adaptiveLastSpeedBps = currentSpeed;
        this._adaptiveLastTuneAt = now;
        this._scheduleWorkers();
        return;
      }
    } else if (
      this._adaptiveLastSpeedBps >= 512 * 1024 &&
      currentSpeed > 0 &&
      currentSpeed < this._adaptiveLastSpeedBps * 0.6 &&
      curEff > Math.max(2, this.connections)
    ) {
      this.effectiveConnections = Math.max(Math.max(2, this.connections), curEff - 2);
    }

    this._adaptiveLastSpeedBps = currentSpeed;
    this._adaptiveLastTuneAt = now;
  }

  _stopTimers() {
    if (this.progressTimer) {
      clearInterval(this.progressTimer);
      this.progressTimer = null;
    }
    if (this.sidecarTimer) {
      clearInterval(this.sidecarTimer);
      this.sidecarTimer = null;
    }
    this._clearPendingTimers();
  }

  /**
   * Return the tighter active rate limit in bytes/sec (or 0 if unthrottled).
   */
  _getEffectiveThrottleRateBps() {
    const jRate = this.jobBucket ? this.jobBucket.getRate() : 0;
    const gRate = this.globalBucket ? this.globalBucket.getRate() : 0;
    if (jRate > 0 && gRate > 0) return Math.min(jRate, gRate);
    return jRate > 0 ? jRate : gRate > 0 ? gRate : 0;
  }

  /**
   * Acquire bandwidth tokens from both per-job and global TokenBuckets.
   */
  async _acquireTokens(bytes, seg) {
    const shouldAbort = () =>
      this.status !== 'downloading' || !seg || seg.status !== 'downloading';
    if (this.jobBucket && this.jobBucket.getRate() > 0) {
      await this.jobBucket.acquire(bytes, shouldAbort);
    }
    if (this.globalBucket && this.globalBucket.getRate() > 0) {
      await this.globalBucket.acquire(bytes, shouldAbort);
    }
  }

  /**
   * Start or resume the download job.
   * Returns a Promise that resolves with completion metadata when the download finishes.
   */
  start() {
    if (this._runningPromise) {
      return this._runningPromise;
    }
    const p = this._execute().catch(async (err) => {
      err = categorizer.normalizeDiskError(err);
      if (
        this.status !== 'paused' &&
        this.status !== 'canceled' &&
        this.status !== 'failed' &&
        this.status !== 'expired_url'
      ) {
        await this._failJob(err);
      }
      throw err;
    });
    // Prevent UnhandledPromiseRejection on both p and the derived finally() promise
    p.catch(() => {});
    this._runningPromise = p;
    p.finally(() => {
      this._runningPromise = null;
    }).catch(() => {});
    return p;
  }

  _fail(err) {
    return this._failJob(err);
  }

  async _execute() {
    // Yield one microtask so callers of `httpDownloader.start(task)` can attach `.on(...)` listeners synchronously
    await Promise.resolve();

    if (this._isAbortedOrCanceled() || this._pauseRequested) {
      return this.getSnapshot();
    }

    if (this._proxyError) {
      throw this._proxyError;
    }

    // Enforce maxConnectionsPerTask ceiling at job start
    this.connections = Math.max(1, Math.min(this.maxConnectionsPerTask, this.connections));
    this.effectiveConnections = Math.min(this.connections, this.maxConnectionsPerTask);

    this._finalizing = false;
    this._published = false;
    this._pauseRequested = false;
    this._writeError = null;
    this.error = null;
    this.zeroByteFailureCount = 0;
    this._downgradingToSingleStream = false;
    this._handlingValidatorMismatch = false;
    this._tried403SingleRecovery = false;
    this._reResolveAttempts = 0;
    if (this._jobAbortController.signal.aborted && !this._cancelRequested) {
      this._jobAbortController = new AbortController();
    }
    if (!this.startedAt) this.startedAt = Date.now();

    this._initAgents(false);

    // Ensure target directory exists
    const targetDir = path.dirname(this.savePath);
    await fs.promises.mkdir(targetDir, { recursive: true });

    // Resume ONLY from verified task-owned sidecar (.voltdm.json or .tmp);
    // never treat preallocated tempPath file size as downloaded byte evidence.
    const loadedFromSidecar = this._loadSidecarIfPresent();
    const hasExistingSegments = Boolean(
      loadedFromSidecar &&
        this.supportsRanges &&
        this.segments.length > 0 &&
        this.segments.some((s) => s.currentByte > s.startByte || s.status === 'completed')
    );

    const needsQueueRedirectResolution = Boolean(
      !hasExistingSegments &&
        this.resolvedUrl &&
        this.initialUrl &&
        this.resolvedUrl !== this.initialUrl &&
        this._verifiedProbeUrl !== this.initialUrl
    );
    const needsZeroByteVerification = Boolean(
      !hasExistingSegments &&
        this.totalBytes === 0 &&
        this._verifiedProbeUrl !== this.initialUrl
    );

    // Step 1: Probe initialUrl if metadata missing, totalBytes===0 unverified, or queued resolvedUrl differs
    if (
      !hasExistingSegments &&
      (this.totalBytes === null ||
        this.totalBytes === undefined ||
        needsZeroByteVerification ||
        needsQueueRedirectResolution)
    ) {
      this.status = 'probing';
      this.statusText = 'Sunucu kontrol ediliyor...';
      this._emitProgress();

      const probe = await this._probeWithDomainRules(this.initialUrl, {
        headers: this._getHeadersForUrl(this.initialUrl),
        headersOrigin: this.headersOrigin,
        timeoutMs: this.timeoutMs,
        proxyUrl: this.proxyUrl,
        allowPrivateNetwork: this.allowPrivateNetwork,
        isAutoProbe: this.isAutoProbe,
        clientJobId: this.clientJobId,
        signal: this._jobAbortController.signal,
        bypassCache: needsQueueRedirectResolution || needsZeroByteVerification
      });

      if (this._isAbortedOrPaused()) {
        return this.getSnapshot();
      }

      if (!probe.ok) {
        if (probe.expiredUrl) {
          return this._handleExpiredUrl(
            new Error(probe.error || `HTTP ${probe.statusCode}: Bağlantı süresi dolmuş`)
          );
        }
        throw new Error(probe.error || `Probe failed for ${this.initialUrl}`);
      }

      this._verifiedProbeUrl = this.initialUrl;

      if (probe.recommendedHeaders) {
        const probeOrigin = getNormalizedOrigin(probe.finalUrl || this.initialUrl);
        if (probeOrigin && probeOrigin === this.headersOrigin) {
          this.headers = { ...probe.recommendedHeaders };
        }
      }

      this._setResolvedUrl(probe.finalUrl || this.initialUrl);
      this.totalBytes = probe.totalBytes;
      this.supportsRanges = probe.supportsRanges;
      this.etag = probe.etag || this.etag;
      this.lastModified = probe.lastModified || this.lastModified;
      this.mimeType = probe.contentType || this.mimeType;

      this.emit('probed', {
        initialUrl: this.initialUrl,
        resolvedUrl: this.resolvedUrl,
        finalUrl: this.finalUrl,
        totalBytes: this.totalBytes,
        supportsRanges: this.supportsRanges,
        resumable: this.supportsRanges,
        etag: this.etag,
        lastModified: this.lastModified,
        contentType: this.mimeType,
        contentDisposition: probe.contentDisposition || '',
        suggestedFilename: probe.suggestedFilename || ''
      });
    }

    if (this._isAbortedOrPaused()) {
      return this.getSnapshot();
    }

    // Pre-Flight Disk Space Guard: fail fast with ERR_INSUFFICIENT_DISK_SPACE before transferring bytes
    if (this.totalBytes && this.totalBytes > 0 && typeof categorizer.assertSufficientDiskSpace === 'function') {
      // Use actual downloadedBytes (not sparse .part logical size) so unwritten holes are still accounted for
      const alreadyWritten = hasExistingSegments ? Math.max(0, Number(this.downloadedBytes) || 0) : 0;
      const remainingNeeded = Math.max(0, this.totalBytes - alreadyWritten);
      if (remainingNeeded > 0) {
        const tempDir = path.dirname(this.tempPath);
        const saveDir = path.dirname(this.savePath);
        categorizer.assertSufficientDiskSpace(tempDir, remainingNeeded, {
          safetyMarginBytes: this.diskSafetyMarginBytes
        });
        if (path.resolve(saveDir).toLowerCase() !== path.resolve(tempDir).toLowerCase()) {
          categorizer.assertSufficientDiskSpace(saveDir, this.totalBytes, {
            safetyMarginBytes: this.diskSafetyMarginBytes
          });
        }
      }
    }

    // Handle verified 0-byte empty file edge case
    if (this.totalBytes === 0) {
      const zeroFh = await retryFsOp(() => fs.promises.open(this.tempPath, 'w+'));
      try {
        await zeroFh.sync();
      } finally {
        await zeroFh.close();
      }
      this._buildInitialSegments();
      if (this.segments[0]) {
        this.segments[0].status = 'completed';
        this.segments[0].progress = 100;
      }
      return this._finalizeDownload();
    }

    // Step 2: Prepare segments & open temp file handle (with Windows lock retries)
    if (hasExistingSegments && this.supportsRanges) {
      for (const seg of this.segments) {
        if (seg.currentByte > seg.endByte) {
          seg.status = 'completed';
          seg.currentByte = seg.endByte + 1;
          seg.committedByte = seg.currentByte;
          seg.speedBps = 0;
        } else {
          seg.status = 'pending';
          seg.committedByte = seg.currentByte;
          seg.speedBps = 0;
          seg.retries = 0;
        }
        seg._pendingWriteRanges = [];
      }
      this.fileHandle = await retryFsOp(() => fs.promises.open(this.tempPath, 'r+'));
    } else {
      // Fresh download
      this.downloadedBytes = 0;
      this.committedDownloadedBytes = 0;
      this.workStealCount = 0;
      this._hasWrittenAnyBytes = false;
      this._buildInitialSegments();
      this.fileHandle = await retryFsOp(() => fs.promises.open(this.tempPath, 'w+'));
    }

    if (this._isAbortedOrPaused()) {
      await this._closeFileHandleSafely({ syncFirst: false }).catch(() => {});
      return this.getSnapshot();
    }

    this.status = 'downloading';
    this.statusText = 'İndiriliyor';
    this._firstByteEmitted = false;
    this.jobSpeedMeter.reset();
    // Persist initial sidecar asynchronously so disk fsync never delays first-byte socket launch
    this._saveSidecarDurable({ useCommitted: true, syncFileHandle: false }).catch(() => {});
    this._startTimers();
    this._emitProgress();

    // Check if all segments were already completed in sidecar
    if (this.supportsRanges && this.segments.every((s) => s.status === 'completed')) {
      return this._finalizeDownload();
    }

    // Step 3: Run multi-segment coordinator or single-stream fallback
    if (this.supportsRanges && this.totalBytes > 0) {
      return await this._runSegmentedCoordinator();
    } else {
      return await this._runSingleStream();
    }
  }

  async _reResolveFromInitialUrl({ allowCleanReset = true } = {}) {
    if (this._reResolvePromise) {
      return this._reResolvePromise;
    }

    const doResolve = async () => {
      if (this._isAbortedOrPaused()) return { ok: false, aborted: true };
      this._reResolveAttempts += 1;
      const probe = await this._probeWithDomainRules(this.initialUrl, {
        headers: this._getHeadersForUrl(this.initialUrl),
        headersOrigin: this.headersOrigin,
        timeoutMs: this.timeoutMs,
        proxyUrl: this.proxyUrl,
        allowPrivateNetwork: this.allowPrivateNetwork,
        isAutoProbe: this.isAutoProbe,
        clientJobId: this.clientJobId,
        signal: this._jobAbortController.signal,
        bypassCache: true
      });

      if (!probe.ok) {
        return { ok: false, probe };
      }

      const hasPartial = this._getAggregateDownloadedBytes() > 0;
      const validatorMismatch =
        (this.totalBytes !== null &&
          this.totalBytes > 0 &&
          probe.totalBytes !== null &&
          probe.totalBytes !== this.totalBytes) ||
        (this.etag && probe.etag && this.etag !== probe.etag) ||
        (this.lastModified && probe.lastModified && this.lastModified !== probe.lastModified);

      if (hasPartial && validatorMismatch) {
        if (!allowCleanReset) {
          return { ok: false, validatorMismatch: true, probe };
        }
        // Abort other workers, reset temp file and restart cleanly with new resource metadata
        for (const [, handle] of Array.from(this.activeRequests.entries())) {
          try {
            handle.abort();
          } catch (_) {}
        }
        this.activeRequests.clear();
        if (this.inFlightWrites.size > 0) {
          await Promise.allSettled(Array.from(this.inFlightWrites));
        }
        if (this.fileHandle) {
          await this.fileHandle.truncate(0);
          await this.fileHandle.sync();
        }
        this.downloadedBytes = 0;
        this.committedDownloadedBytes = 0;
        this.workStealCount = 0;
        this._hasWrittenAnyBytes = false;
        this._setResolvedUrl(probe.finalUrl || this.initialUrl);
        this.totalBytes = probe.totalBytes;
        this.supportsRanges = probe.supportsRanges;
        this.etag = probe.etag;
        this.lastModified = probe.lastModified;
        this._buildInitialSegments();
        await this._saveSidecarDurable({ useCommitted: true, syncFileHandle: false });
        return { ok: true, resetClean: true, probe };
      }

      this._setResolvedUrl(probe.finalUrl || this.initialUrl);
      if (this.totalBytes === null || this.totalBytes === undefined) {
        this.totalBytes = probe.totalBytes;
      }
      if (!this.etag && probe.etag) this.etag = probe.etag;
      if (!this.lastModified && probe.lastModified) this.lastModified = probe.lastModified;
      this.emit('probed', {
        initialUrl: this.initialUrl,
        resolvedUrl: this.resolvedUrl,
        finalUrl: this.finalUrl,
        totalBytes: this.totalBytes,
        supportsRanges: this.supportsRanges,
        resumable: this.supportsRanges,
        etag: this.etag,
        lastModified: this.lastModified,
        contentType: this.mimeType,
        contentDisposition: probe.contentDisposition || '',
        suggestedFilename: probe.suggestedFilename || ''
      });
      return { ok: true, resetClean: false, probe };
    };

    const p = doResolve().finally(() => {
      if (this._reResolvePromise === p) {
        this._reResolvePromise = null;
      }
    });
    this._reResolvePromise = p;
    return p;
  }

  /**
   * Run parallel multi-segment coordinator with in-flight dynamic chunk splitting (Work Stealing).
   */
  _runSegmentedCoordinator() {
    return new Promise((resolve, reject) => {
      this._coordinatorResolve = resolve;
      this._coordinatorReject = reject;
      this._scheduleWorkers();
    });
  }

  /**
   * Schedule available worker slots up to `min(maxConnectionsPerTask, connections, effectiveConnections)`:
   * 1. First starts any `'pending'` segments.
   * 2. Once no `'pending'` segments remain, any idle worker slot attempts In-Flight Work Stealing
   *    from the `'downloading'` segment with the largest remaining bytes!
   */
  _scheduleWorkers() {
    if (
      this.status !== 'downloading' ||
      this._finalizing ||
      this._downgradingToSingleStream ||
      this._handlingValidatorMismatch ||
      this._isAbortedOrPaused()
    ) {
      return;
    }

    // Check if every segment is completed
    const allCompleted =
      this.segments.length > 0 &&
      this.segments.every((s) => s.status === 'completed' || s.currentByte > s.endByte);

    if (allCompleted) {
      this._finalizeDownload()
        .then((res) => {
          if (this._coordinatorResolve) {
            const r = this._coordinatorResolve;
            this._coordinatorResolve = null;
            this._coordinatorReject = null;
            r(res);
          }
        })
        .catch((err) => {
          this._failJob(err);
        });
      return;
    }

    // Enforce maxConnectionsPerTask ceiling strictly while allowing adaptive concurrency scaling
    const targetSlots = this.adaptiveConcurrency
      ? (this.effectiveConnections || this.connections)
      : Math.min(this.connections, this.effectiveConnections || this.connections);
    const maxSlots = Math.max(1, Math.min(this.maxConnectionsPerTask, targetSlots));
    let activeCount = this.activeRequests.size;

    // 1. Start any 'pending' segments while we have free connection slots
    for (let i = 0; i < this.segments.length && activeCount < maxSlots; i++) {
      const seg = this.segments[i];
      if (seg.status === 'pending') {
        if (seg.currentByte > seg.endByte) {
          seg.status = 'completed';
          continue;
        }
        activeCount += 1;
        this._startSegmentWorker(seg);
      }
    }

    // 2. True IDM In-Flight Dynamic Chunk Splitting (Work Stealing):
    while (maxSlots > 1 && activeCount < maxSlots) {
      const stolenSeg = this._tryWorkStealSplit();
      if (!stolenSeg) break;
      activeCount += 1;
      this._startSegmentWorker(stolenSeg);
    }

    // Re-check if all segments completed synchronously
    if (
      this.activeRequests.size === 0 &&
      this.segments.every((s) => s.status === 'completed' || s.currentByte > s.endByte)
    ) {
      this._finalizeDownload()
        .then((res) => {
          if (this._coordinatorResolve) {
            const r = this._coordinatorResolve;
            this._coordinatorResolve = null;
            this._coordinatorReject = null;
            r(res);
          }
        })
        .catch((err) => {
          this._failJob(err);
        });
    }
  }

  /**
   * Find the active `'downloading'` segment with the maximum remaining bytes
   * (`remaining = endByte - currentByte + 1`).
   */
  _tryWorkStealSplit() {
    if (this.status !== 'downloading' || !this.supportsRanges) return null;

    const minHalfBytes = this._getEffectiveMinSplitBytes();
    const minTotalRemaining = minHalfBytes * 2;

    let targetSeg = null;
    let maxRemaining = 0;

    for (let i = 0; i < this.segments.length; i++) {
      const seg = this.segments[i];
      if (seg.status !== 'downloading' || seg.awaitingRangeHeaders) continue;
      const remaining = seg.endByte - seg.currentByte + 1;
      if (remaining < minTotalRemaining) continue;

      if (
        remaining > maxRemaining ||
        (remaining === maxRemaining && targetSeg && (seg.speedBps || 0) < (targetSeg.speedBps || 0))
      ) {
        maxRemaining = remaining;
        targetSeg = seg;
      }
    }

    if (!targetSeg) return null;

    const remaining = targetSeg.endByte - targetSeg.currentByte + 1;
    const midpoint = targetSeg.currentByte + Math.floor(remaining / 2);
    const oldEndByte = targetSeg.endByte;

    if (midpoint <= targetSeg.currentByte || midpoint > oldEndByte) {
      return null;
    }

    // Atomically shrink slow segment's endByte to midpoint - 1
    targetSeg.endByte = midpoint - 1;
    targetSeg.totalBytes = targetSeg.endByte - targetSeg.startByte + 1;
    targetSeg.downloadedBytes = Math.min(
      targetSeg.totalBytes,
      Math.max(0, targetSeg.currentByte - targetSeg.startByte)
    );

    const newSeg = {
      id: this.segments.length + 1,
      startByte: midpoint,
      currentByte: midpoint,
      committedByte: midpoint,
      endByte: oldEndByte,
      downloadedBytes: 0,
      totalBytes: oldEndByte - midpoint + 1,
      progress: 0,
      speedBps: 0,
      status: 'pending',
      stolenFrom: targetSeg.id,
      retries: 0,
      _pendingWriteRanges: []
    };

    this.segments.push(newSeg);
    this.workStealCount += 1;

    this._saveSidecarDurable({ useCommitted: true, syncFileHandle: false }).catch(() => {});

    const snap = this.getSnapshot();
    const splitEvent = {
      workStealCount: this.workStealCount,
      fromSegmentId: targetSeg.id,
      newSegmentId: newSeg.id,
      midpoint,
      oldEndByte,
      newTargetEndByte: targetSeg.endByte,
      stolenBytes: newSeg.totalBytes,
      segments: snap.segments
    };

    this.emit('worksteal', splitEvent, snap);
    this.emit('work-steal', splitEvent, snap);
    this.emit('split', splitEvent, snap);
    if (typeof this.callbacks.onWorkSteal === 'function') {
      try {
        this.callbacks.onWorkSteal(splitEvent, snap);
      } catch (_) {}
    }
    this._emitProgress();

    return newSeg;
  }

  _getAggregateDownloadedBytes() {
    if (!this.supportsRanges) {
      return this.downloadedBytes || 0;
    }
    let total = 0;
    for (let i = 0; i < this.segments.length; i++) {
      const s = this.segments[i];
      total += Math.max(0, Math.min(s.currentByte, s.endByte + 1) - s.startByte);
    }
    return total;
  }

  /**
   * Handle ETag / Last-Modified contradiction mid-download by resetting partial bytes,
   * re-probing initialUrl, and restarting cleanly.
   */
  async _handleValidatorMismatch() {
    if (
      this._handlingValidatorMismatch ||
      this._downgradingToSingleStream ||
      this.status !== 'downloading' ||
      this._finalizing ||
      this._isAbortedOrPaused()
    ) {
      return;
    }
    this._handlingValidatorMismatch = true;
    this._validatorMismatchCount += 1;

    try {
      for (const [, handle] of Array.from(this.activeRequests.entries())) {
        try {
          handle.abort();
        } catch (_) {}
      }
      this.activeRequests.clear();
      this._clearPendingTimers();

      if (this.inFlightWrites.size > 0) {
        await Promise.allSettled(Array.from(this.inFlightWrites));
      }
      if (this._isAbortedOrPaused() || this.status !== 'downloading') return;

      if (this.fileHandle) {
        await this.fileHandle.truncate(0);
        await this.fileHandle.sync();
      }
      this.downloadedBytes = 0;
      this.committedDownloadedBytes = 0;
      this.workStealCount = 0;
      this._hasWrittenAnyBytes = false;

      if (this._validatorMismatchCount >= 3) {
        throw new Error('Remote resource validator changed repeatedly during download');
      }

      if (this._validatorMismatchCount === 2) {
        // Second mismatch: reset validators & fall back to clean single-stream
        this.etag = null;
        this.lastModified = null;
        this.totalBytes = null;
        this._handlingValidatorMismatch = false;
        await this._downgradeToSingleStream(null);
        return;
      }

      const probe = await this._probeWithDomainRules(this.initialUrl, {
        headers: this._getHeadersForUrl(this.initialUrl),
        headersOrigin: this.headersOrigin,
        timeoutMs: this.timeoutMs,
        proxyUrl: this.proxyUrl,
        allowPrivateNetwork: this.allowPrivateNetwork,
        isAutoProbe: this.isAutoProbe,
        clientJobId: this.clientJobId,
        signal: this._jobAbortController.signal,
        bypassCache: true
      });

      if (this._isAbortedOrPaused() || this.status !== 'downloading') return;
      if (!probe.ok) {
        throw new Error(probe.error || `Re-probe failed after validator mismatch (${probe.statusCode})`);
      }

      this._setResolvedUrl(probe.finalUrl || this.initialUrl);
      this.totalBytes = probe.totalBytes;
      this.supportsRanges = probe.supportsRanges;
      this.etag = probe.etag;
      this.lastModified = probe.lastModified;
      this.mimeType = probe.contentType || this.mimeType;

      if (this.totalBytes === 0) {
        this._handlingValidatorMismatch = false;
        const result = await this._finalizeDownload();
        if (this._coordinatorResolve) {
          const r = this._coordinatorResolve;
          this._coordinatorResolve = null;
          this._coordinatorReject = null;
          r(result);
        }
        return;
      }

      this._buildInitialSegments();
      await this._saveSidecarDurable({ useCommitted: true, syncFileHandle: false });
      this._emitProgress();

      this._handlingValidatorMismatch = false;
      if (this.supportsRanges && this.totalBytes > 0) {
        this._scheduleWorkers();
      } else {
        this._startSingleStreamTransfer(null);
      }
    } catch (err) {
      this._handlingValidatorMismatch = false;
      this._failJob(err);
    }
  }

  /**
   * Downgrade a stalled or Range-incompatible segmented job to clean single-stream GET mode.
   * Stops all segment workers, waits for writes, truncates temp file to 0, resets sidecar,
   * and starts single-stream transfer while preserving the active coordinator promise.
   */
  async _downgradeToSingleStream(existingStream = null) {
    if (
      this._downgradingToSingleStream ||
      this.status !== 'downloading' ||
      this._finalizing ||
      this._isAbortedOrPaused()
    ) {
      if (existingStream && existingStream.res && !existingStream.res.destroyed) {
        try {
          existingStream.res.destroy();
        } catch (_) {}
      }
      return;
    }
    this._downgradingToSingleStream = true;
    this.supportsRanges = false;
    this.effectiveConnections = 1;

    // Pause any reused 200 stream immediately while we flush and truncate
    if (existingStream && existingStream.res && !existingStream.res.destroyed) {
      try {
        existingStream.res.pause();
      } catch (_) {}
    }

    // Abort all currently active range workers cleanly
    for (const [, handle] of Array.from(this.activeRequests.entries())) {
      try {
        handle.abort();
      } catch (_) {}
    }
    this.activeRequests.clear();
    this._clearPendingTimers();

    if (this.inFlightWrites.size > 0) {
      await Promise.allSettled(Array.from(this.inFlightWrites));
    }

    if (this._isAbortedOrPaused() || this.status !== 'downloading') {
      if (existingStream && existingStream.res && !existingStream.res.destroyed) {
        try {
          existingStream.res.destroy();
        } catch (_) {}
      }
      return;
    }

    try {
      if (this.fileHandle) {
        await this.fileHandle.truncate(0);
        await this.fileHandle.sync();
      }
    } catch (err) {
      if (existingStream && existingStream.res && !existingStream.res.destroyed) {
        try {
          existingStream.res.destroy();
        } catch (_) {}
      }
      this._failJob(err);
      return;
    }

    this.downloadedBytes = 0;
    this.committedDownloadedBytes = 0;
    this.workStealCount = 0;
    this._hasWrittenAnyBytes = false;
    this.segments = [
      {
        id: 1,
        startByte: 0,
        currentByte: 0,
        committedByte: 0,
        endByte: this.totalBytes && this.totalBytes > 0 ? this.totalBytes - 1 : 0,
        downloadedBytes: 0,
        totalBytes: this.totalBytes || 0,
        progress: 0,
        speedBps: 0,
        status: 'downloading',
        stolenFrom: null,
        retries: 0,
        _pendingWriteRanges: []
      }
    ];

    try {
      await this._saveSidecarDurable({ useCommitted: true, syncFileHandle: false });
    } catch (_) {}
    this._emitProgress();
    this._startSingleStreamTransfer(existingStream);
  }

  /**
   * Spawn an HTTP/1.1 Range request for a single segment `[seg.currentByte .. seg.endByte]`.
   * Validates 206 Content-Range, Content-Length, ETag/Last-Modified before writing to disk.
   */
  _startSegmentWorker(seg) {
    if (
      this.status !== 'downloading' ||
      this._downgradingToSingleStream ||
      this._handlingValidatorMismatch ||
      this._isAbortedOrPaused()
    ) {
      return;
    }
    if (seg.currentByte > seg.endByte) {
      seg.status = 'completed';
      seg.speedBps = 0;
      this._scheduleWorkers();
      return;
    }

    const waitBeforeStartMs = Math.max(0, (this._earliestRetryAt || 0) - Date.now());
    if (waitBeforeStartMs > 0) {
      seg.status = 'pending';
      this._scheduleAbortableDelay(waitBeforeStartMs, () => {
        this._scheduleWorkers();
      });
      return;
    }

    seg.status = 'downloading';
    seg.awaitingRangeHeaders = true;
    let meter = this.segmentSpeedMeters.get(seg.id);
    if (!meter) {
      meter = new RollingSpeedMeter(1500);
      this.segmentSpeedMeters.set(seg.id, meter);
    } else {
      meter.reset();
    }

    const targetUrl = this.resolvedUrl || this.finalUrl || this.url;
    const requestStartByte = seg.currentByte;
    const requestEndByte = seg.endByte;
    const expectedRequestSpan = requestEndByte - requestStartByte + 1;
    const reqHeaders = {
      ...this._getHeadersForUrl(targetUrl),
      Range: `bytes=${requestStartByte}-${requestEndByte}`
    };
    if (this.etag) {
      reqHeaders['If-Range'] = this.etag;
    } else if (this.lastModified) {
      reqHeaders['If-Range'] = this.lastModified;
    }

    let currentReq = null;
    let currentRes = null;
    let workerClosed = false;
    let detachedForReuse = false;
    let segReceivedBytes = 0;
    let lastActivityAt = Date.now();
    let waitingForTokens = false;
    let stallTimer = null;
    const segWrites = new Set();
    const workerAbortController = new AbortController();

    const clearStallTimer = () => {
      if (stallTimer) {
        clearInterval(stallTimer);
        stallTimer = null;
      }
    };

    const cleanupWorkerHandle = () => {
      clearStallTimer();
      if (workerClosed) return;
      workerClosed = true;
      this.activeRequests.delete(seg.id);
      if (detachedForReuse) return;
      try {
        workerAbortController.abort();
      } catch (_) {}
      if (currentRes && !currentRes.destroyed) {
        try {
          currentRes.destroy();
        } catch (_) {}
      }
      if (currentReq && !currentReq.destroyed) {
        try {
          currentReq.destroy();
        } catch (_) {}
      }
    };

    const stallTimeoutMs =
      Number.isFinite(this.stallTimeoutMs) && this.stallTimeoutMs > 0
        ? this.stallTimeoutMs
        : 12000;
    const stallCheckIntervalMs = Math.max(200, Math.min(2000, Math.floor(stallTimeoutMs / 4)));
    stallTimer = setInterval(() => {
      if (
        workerClosed ||
        detachedForReuse ||
        this.status !== 'downloading' ||
        seg.status !== 'downloading' ||
        this._downgradingToSingleStream ||
        this._handlingValidatorMismatch ||
        waitingForTokens
      ) {
        return;
      }
      if (Date.now() - lastActivityAt >= stallTimeoutMs) {
        const stallErr = new Error(
          `No data received for ${stallTimeoutMs}ms on segment #${seg.id}`
        );
        stallErr.code = 'ESTALL';
        handleTransientError(stallErr);
      }
    }, stallCheckIntervalMs);
    if (stallTimer.unref) stallTimer.unref();

    const handleTransientError = async (err, retryAfterMs = 0) => {
      cleanupWorkerHandle();
      if (categorizer.isDiskFull(err)) return this._failJob(err);
      if (segWrites.size > 0) {
        await Promise.allSettled(Array.from(segWrites));
      }

      if (
        this.status !== 'downloading' ||
        this._downgradingToSingleStream ||
        this._handlingValidatorMismatch ||
        this._isAbortedOrPaused()
      ) {
        return;
      }

      // If segment actually reached its (possibly shrunk) endByte before the socket closed, it's complete!
      if (seg.currentByte > seg.endByte) {
        seg.status = 'completed';
        seg.speedBps = 0;
        this._scheduleWorkers();
        return;
      }

      // Detect 0-byte stalls, rate limits, and connection drops -> step down concurrency
      const errText = `${err && err.code ? err.code : ''} ${err && err.message ? err.message : err}`;
      const isThrottleOrStall =
        segReceivedBytes === 0 ||
        err.code === 'ESTALL' ||
        /\b(429|502|503|504)\b|ESTALL|ETIMEDOUT|ECONNRESET|ESOCKETTIMEDOUT/i.test(errText);

      if (segReceivedBytes === 0) {
        this.zeroByteFailureCount = (this.zeroByteFailureCount || 0) + 1;
      }

      if (isThrottleOrStall && (this.effectiveConnections || 1) > 1) {
        if (
          err.code === 'ESTALL' ||
          /\b(429|503)\b/i.test(errText) ||
          this.zeroByteFailureCount >= 2
        ) {
          this._adaptiveLastRateLimitAt = Date.now();
          this._adaptiveRateLimitHits = (this._adaptiveRateLimitHits || 0) + 1;
          this.effectiveConnections = Math.max(
            1,
            Math.floor((this.effectiveConnections || this.connections) / 2)
          );
        }
      }

      if (
        this._getAggregateDownloadedBytes() === 0 &&
        (this.effectiveConnections || 1) <= 1 &&
        (this.zeroByteFailureCount || 0) >= Math.max(2, Math.min(4, this.connections))
      ) {
        this._downgradeToSingleStream(null);
        return;
      }

      seg.retries = (seg.retries || 0) + 1;
      if (seg.retries <= this.maxRetries) {
        const expDelay = Math.min(8000, 250 * Math.pow(2, seg.retries - 1)) + Math.floor(Math.random() * 150);
        const delayMs = retryAfterMs > 0 ? retryAfterMs : expDelay;
        if (retryAfterMs > 0) {
          this._earliestRetryAt = Math.max(this._earliestRetryAt || 0, Date.now() + retryAfterMs);
        }
        seg.speedBps = 0;
        this._scheduleAbortableDelay(delayMs, () => {
          if (
            this.status === 'downloading' &&
            seg.status === 'downloading' &&
            !this._downgradingToSingleStream &&
            !this._handlingValidatorMismatch
          ) {
            seg.status = 'pending';
            this._scheduleWorkers();
          }
        });
      } else {
        if (this._getAggregateDownloadedBytes() === 0) {
          this._downgradeToSingleStream(null);
          return;
        }
        seg.status = 'error';
        seg.speedBps = 0;
        this._failJob(
          new Error(`Segment #${seg.id} failed after ${this.maxRetries} retries: ${err.message || err}`)
        );
      }
    };

    const activeEntry = {
      get req() {
        return currentReq;
      },
      get res() {
        return currentRes;
      },
      abort: () => {
        cleanupWorkerHandle();
      }
    };
    this.activeRequests.set(seg.id, activeEntry);

    requestWithRedirects(targetUrl, {
      method: 'GET',
      headers: reqHeaders,
      headersOrigin: this.headersOrigin,
      timeoutMs: this.timeoutMs,
      httpAgent: this.httpAgent,
      httpsAgent: this.httpsAgent,
      httpsTls12Agent: this.httpsTls12Agent,
      httpsForwardProxyAgent: this.httpsForwardProxyAgent,
      httpsForwardProxyTls12Agent: this.httpsForwardProxyTls12Agent,
      proxy: this.proxy,
      allowPrivateNetwork: this.allowPrivateNetwork,
      isAutoProbe: this.isAutoProbe,
      signal: workerAbortController.signal,
      onRedirect: nextUrl => {
        this._applyDomainRule(nextUrl);
        // Only the first N active workers may follow a newly capped redirect.
        const slot = [...this.activeRequests.keys()].indexOf(seg.id);
        return slot >= 0 && slot < this.maxConnectionsPerTask;
      },
      onRequest: (req) => {
        currentReq = req;
      }
    })
      .then(({ req, res, finalUrl }) => {
        currentReq = req;
        currentRes = res;
        lastActivityAt = Date.now();
        if (finalUrl) {
          this._setResolvedUrl(finalUrl);
        }

        if (
          this.status !== 'downloading' ||
          workerClosed ||
          this._downgradingToSingleStream ||
          this._handlingValidatorMismatch ||
          this._isAbortedOrPaused()
        ) {
          cleanupWorkerHandle();
          return;
        }

        const statusCode = res.statusCode || 0;

        // Expired or redirected URL recovery via initialUrl (401/403/410/404)
        if (statusCode === 401 || statusCode === 403 || statusCode === 410 || statusCode === 404) {
          const canReResolve =
            this._reResolveAttempts < 2 &&
            (this.resolvedUrl !== this.initialUrl || statusCode === 401 || statusCode === 403 || statusCode === 410);
          if (canReResolve && this.resolvedUrl !== this.initialUrl) {
            cleanupWorkerHandle();
            this._reResolveFromInitialUrl({ allowCleanReset: true })
              .then((outcome) => {
                if (this._isAbortedOrPaused() || this.status !== 'downloading') return;
                if (!outcome.ok) {
                  if (statusCode === 404 || (outcome.probe && outcome.probe.statusCode === 404)) {
                    const notFoundErr = new Error(`HTTP 404: Resource not found (${this.initialUrl})`);
                    notFoundErr.statusCode = 404;
                    this._failJob(notFoundErr);
                  } else {
                    this._handleExpiredUrl(
                      new Error(`HTTP ${statusCode}: İndirme bağlantısının süresi doldu (URL Yenileyin)`)
                    );
                  }
                  return;
                }
                if (outcome.resetClean) {
                  this._scheduleWorkers();
                  return;
                }
                seg.status = 'pending';
                this._scheduleWorkers();
              })
              .catch((rErr) => this._failJob(rErr));
            return;
          }

          if (statusCode === 401 || statusCode === 410) {
            cleanupWorkerHandle();
            this._handleExpiredUrl(
              new Error(`HTTP ${statusCode}: İndirme bağlantısının süresi doldu (URL Yenileyin)`)
            );
            return;
          }

          if (statusCode === 403) {
            const aggregateDownloaded = this._getAggregateDownloadedBytes();
            if (aggregateDownloaded === 0 && !this._tried403SingleRecovery && (this.effectiveConnections > 1 || requestStartByte > 0)) {
              this._tried403SingleRecovery = true;
              this.headers = buildBotResilientHeaderVariant(
                this.headers,
                this.resolvedUrl || this.url,
                this.initialUrl
              );
              cleanupWorkerHandle();
              this._downgradeToSingleStream(null);
              return;
            }
            if (aggregateDownloaded > 0 && (this.effectiveConnections || 1) > 1) {
              this.effectiveConnections = 1;
              handleTransientError(new Error('HTTP 403 on concurrent Range segment'), 1000);
              return;
            }
            cleanupWorkerHandle();
            this._handleExpiredUrl(
              new Error('HTTP 403: Bot koruması veya indirme bağlantısının süresi doldu (URL Yenileyin)')
            );
            return;
          }

          if (statusCode === 404) {
            cleanupWorkerHandle();
            const notFoundErr = new Error(`HTTP 404: Resource not found`);
            notFoundErr.statusCode = 404;
            this._failJob(notFoundErr);
            return;
          }
        }

        // Rate-limiting or transient server errors (429, 500, 502, 503, 504)
        if ([429, 500, 502, 503, 504].includes(statusCode)) {
          const retryInfo = parseRetryAfterInfo(res.headers['retry-after'], {
            maxWaitMs: this.maxRetryAfterMs
          });
          if (retryInfo.valid && retryInfo.exceededMax) {
            cleanupWorkerHandle();
            this._failJob(
              new Error(
                `HTTP ${statusCode} Retry-After (${Math.ceil(retryInfo.rawMs / 1000)}s) exceeds maxRetryAfterMs (${Math.ceil(this.maxRetryAfterMs / 1000)}s)`
              )
            );
            return;
          }
          handleTransientError(new Error(`HTTP ${statusCode}`), retryInfo.valid ? retryInfo.waitMs : 0);
          return;
        }

        // Check validator consistency across 200 and 206 responses
        const rawRespEtag = res.headers['etag'] ? String(res.headers['etag']).trim() : null;
        const respEtag = extractStrongEtag(rawRespEtag);
        const respLastMod = res.headers['last-modified'] ? String(res.headers['last-modified']).trim() : null;
        const validatorMismatch =
          (this.etag && rawRespEtag && (!respEtag || respEtag !== this.etag)) ||
          (this.lastModified && respLastMod && respLastMod !== String(this.lastModified).trim());

        if (validatorMismatch) {
          cleanupWorkerHandle();
          this._handleValidatorMismatch();
          return;
        }
        if (!this.etag && respEtag) this.etag = respEtag;
        if (!this.lastModified && respLastMod) this.lastModified = respLastMod;

        // Handle 200 OK when we requested a Range (server dropped Range support)
        if (statusCode === 200) {
          const aggregateDownloaded = this._getAggregateDownloadedBytes();
          const cl200Raw = res.headers['content-length'];
          const cl200 =
            cl200Raw !== undefined && cl200Raw !== null && cl200Raw !== ''
              ? Number(cl200Raw)
              : null;

          if (
            requestStartByte === 0 &&
            aggregateDownloaded === 0 &&
            !this._hasWrittenAnyBytes &&
            (cl200 === null || !this.totalBytes || cl200 === this.totalBytes)
          ) {
            // Clean byte-0 start with matching validator/size -> reuse stream in clean single-stream mode
            detachedForReuse = true;
            res.pause();
            res.removeAllListeners('data');
            res.removeAllListeners('end');
            res.removeAllListeners('error');
            const reusePayload = { req, res, finalUrl, _earlyError: null, _earlyErrHandler: null };
            const earlyErrHandler = (err) => {
              reusePayload._earlyError = err;
            };
            reusePayload._earlyErrHandler = earlyErrHandler;
            res.on('error', earlyErrHandler);
            cleanupWorkerHandle();
            this._downgradeToSingleStream(reusePayload);
            return;
          }

          // Server dropped Range support mid-download or returned 200 for mid-file Range:
          // Never retry blindly and never append full 200 body onto partial temp file!
          // Stop all segments, truncate temp file to 0, and restart cleanly in single-stream mode.
          cleanupWorkerHandle();
          this._downgradeToSingleStream(null);
          return;
        }

        if (statusCode !== 206) {
          cleanupWorkerHandle();
          this._failJob(new Error(`Unexpected HTTP status ${statusCode} on segment #${seg.id}`));
          return;
        }

        // Strict 206 Content-Range & Content-Length validation before writing any byte
        const cr = parseContentRange(res.headers['content-range']);
        const clHeader = res.headers['content-length'];
        const clNum =
          clHeader !== undefined && clHeader !== null && clHeader !== ''
            ? Number(clHeader)
            : null;
        const contentRangeValid = Boolean(
          cr &&
            cr.start === requestStartByte &&
            cr.end === requestEndByte &&
            Number.isSafeInteger(cr.total) &&
            cr.total > 0 &&
            (this.totalBytes === null || this.totalBytes === undefined || cr.total === this.totalBytes) &&
            (clNum === null || (Number.isSafeInteger(clNum) && clNum === expectedRequestSpan))
        );

        if (!contentRangeValid) {
          cleanupWorkerHandle();
          this._downgradeToSingleStream(null);
          return;
        }
        seg.awaitingRangeHeaders = false;

        // Process stream sequentially using chunkTail + pause/resume so 'end' never races an async chunk
        let chunkTail = Promise.resolve();
        const processSegmentSubSlice = async (subChunk) => {
          if (
            workerClosed ||
            detachedForReuse ||
            this.status !== 'downloading' ||
            seg.status !== 'downloading' ||
            this._downgradingToSingleStream ||
            this._handlingValidatorMismatch ||
            this._isAbortedOrPaused()
          ) {
            cleanupWorkerHandle();
            return true;
          }

          lastActivityAt = Date.now();
          segReceivedBytes += subChunk.length;

          // Guard against server streaming more bytes than requested Content-Range span
          if (segReceivedBytes > expectedRequestSpan) {
            cleanupWorkerHandle();
            this._downgradeToSingleStream(null);
            return true;
          }

          this.zeroByteFailureCount = 0;
          if (segReceivedBytes >= 65536) {
            seg.retries = 0;
          }

          const effRate = this._getEffectiveThrottleRateBps();
          if (effRate > 0) {
            res.pause();
            waitingForTokens = true;
            try {
              await this._acquireTokens(subChunk.length, seg);
            } finally {
              waitingForTokens = false;
              lastActivityAt = Date.now();
            }
            if (
              workerClosed ||
              detachedForReuse ||
              this.status !== 'downloading' ||
              seg.status !== 'downloading' ||
              this._downgradingToSingleStream ||
              this._handlingValidatorMismatch ||
              this._isAbortedOrPaused()
            ) {
              cleanupWorkerHandle();
              return true;
            }
          }

          // CRITICAL BOUNDARY GUARD FOR IN-FLIGHT WORK STEALING:
          const maxBytesToWrite = Math.max(0, seg.endByte - seg.currentByte + 1);
          if (maxBytesToWrite <= 0) {
            cleanupWorkerHandle();
            if (segWrites.size > 0) {
              await Promise.allSettled(Array.from(segWrites));
            }
            if (this.status === 'downloading' && !this._downgradingToSingleStream && !this._handlingValidatorMismatch) {
              seg.status = 'completed';
              seg.speedBps = 0;
              this._scheduleWorkers();
            }
            return true;
          }

          const slice =
            subChunk.length > maxBytesToWrite ? subChunk.subarray(0, maxBytesToWrite) : subChunk;
          const writeOffset = seg.currentByte;

          // Advance cursor synchronously on the JS event loop before async disk write
          // so any concurrent work-steal split sees the updated `seg.currentByte` immediately!
          seg.currentByte += slice.length;
          this._hasWrittenAnyBytes = true;
          const reachedEnd = seg.currentByte > seg.endByte;

          const now = Date.now();
          meter.record(slice.length, now);
          this.jobSpeedMeter.record(slice.length, now);
          if (!this._firstByteEmitted) {
            this._firstByteEmitted = true;
            this._emitProgress();
          }

          if (reachedEnd) {
            cleanupWorkerHandle();
          }

          if (this.fileHandle) {
            const writePromise = writeAllToFileHandle(this.fileHandle, slice, writeOffset)
              .then(() => {
                this._markSegmentWriteCommitted(seg, writeOffset, writeOffset + slice.length);
              })
              .catch((writeErr) => {
                this._writeError = writeErr;
                if (this.status === 'downloading') {
                  this._failJob(writeErr);
                }
              });

            segWrites.add(writePromise);
            this.inFlightWrites.add(writePromise);
            writePromise.finally(() => {
              segWrites.delete(writePromise);
              this.inFlightWrites.delete(writePromise);
            });

            if (segWrites.size >= 8 && !res.destroyed && !reachedEnd) {
              res.pause();
              await writePromise;
            }
          }

          if (reachedEnd) {
            if (segWrites.size > 0) {
              await Promise.allSettled(Array.from(segWrites));
            }
            if (
              this.status === 'downloading' &&
              !this._writeError &&
              !this._downgradingToSingleStream &&
              !this._handlingValidatorMismatch
            ) {
              seg.status = 'completed';
              seg.speedBps = 0;
              this._scheduleWorkers();
            }
            return true;
          }
          return false;
        };

        const processSegmentChunk = async (chunk) => {
          const effRate = this._getEffectiveThrottleRateBps();
          if (effRate > 0) {
            res.pause();
            const sliceSize = Math.max(4096, Math.min(65536, Math.floor(effRate * 0.12)));
            if (chunk.length > sliceSize) {
              for (let off = 0; off < chunk.length; off += sliceSize) {
                const done = await processSegmentSubSlice(chunk.subarray(off, off + sliceSize));
                if (done) return;
              }
            } else {
              const done = await processSegmentSubSlice(chunk);
              if (done) return;
            }
          } else {
            const done = await processSegmentSubSlice(chunk);
            if (done) return;
          }

          if (
            (this._getEffectiveThrottleRateBps() > 0 || res.isPaused()) &&
            !res.destroyed &&
            this.status === 'downloading' &&
            seg.status === 'downloading'
          ) {
            res.resume();
          }
        };

        let pendingChunkCount = 0;
        res.on('data', (chunk) => {
          pendingChunkCount += 1;
          if (pendingChunkCount >= 8 && !res.destroyed && !res.isPaused()) {
            res.pause();
          }
          chunkTail = chunkTail
            .then(() => processSegmentChunk(chunk))
            .catch((err) => {
              if (!workerClosed && !detachedForReuse) {
                handleTransientError(err);
              }
            })
            .finally(() => {
              pendingChunkCount = Math.max(0, pendingChunkCount - 1);
              if (
                pendingChunkCount < 4 &&
                this._getEffectiveThrottleRateBps() === 0 &&
                !workerClosed &&
                !detachedForReuse &&
                !res.destroyed &&
                res.isPaused() &&
                this.status === 'downloading' &&
                seg.status === 'downloading'
              ) {
                res.resume();
              }
            });
        });

        res.on('end', async () => {
          if (detachedForReuse) return;
          clearStallTimer();
          await chunkTail;
          cleanupWorkerHandle();
          if (segWrites.size > 0) {
            await Promise.allSettled(Array.from(segWrites));
          }
          if (
            this.status !== 'downloading' ||
            this._downgradingToSingleStream ||
            this._handlingValidatorMismatch ||
            this._isAbortedOrPaused()
          ) {
            return;
          }

          if (seg.currentByte > seg.endByte && segReceivedBytes <= expectedRequestSpan) {
            seg.status = 'completed';
            seg.speedBps = 0;
            this._scheduleWorkers();
          } else {
            handleTransientError(
              new Error(
                `Premature EOF on segment #${seg.id} at byte ${seg.currentByte}/${seg.endByte}`
              )
            );
          }
        });

        res.on('error', (err) => {
          if (detachedForReuse) return;
          if (workerClosed && seg.currentByte > seg.endByte) return;
          handleTransientError(err);
        });
      })
      .catch((err) => {
        if (detachedForReuse) return;
        if (err?.code === 'EDEFERRED' && !workerClosed) {
          cleanupWorkerHandle();
          seg.status = 'pending';
          this._scheduleWorkers();
          return;
        }
        if (workerClosed && seg.currentByte > seg.endByte) return;
        if (err && err.name === 'AbortError' && this._isAbortedOrPaused()) return;
        handleTransientError(err);
      });
  }

  /**
   * Single-stream download fallback when server does not support Range requests
   * or when Content-Length is unknown (chunked transfer).
   */
  _runSingleStream(existingStream = null) {
    return new Promise((resolve, reject) => {
      this._coordinatorResolve = resolve;
      this._coordinatorReject = reject;
      this._startSingleStreamTransfer(existingStream);
    });
  }

  _startSingleStreamTransfer(existingStream = null) {
    const seg = this.segments[0] || {
      id: 1,
      startByte: 0,
      currentByte: 0,
      committedByte: 0,
      endByte: this.totalBytes ? this.totalBytes - 1 : 0,
      downloadedBytes: 0,
      totalBytes: this.totalBytes || 0,
      progress: 0,
      speedBps: 0,
      status: 'downloading',
      stolenFrom: null,
      retries: 0,
      _pendingWriteRanges: []
    };
    this.segments = [seg];
    seg.status = 'downloading';
    this.downloadedBytes = 0;
    this.committedDownloadedBytes = 0;

    let attemptNum = 0;
    const stallTimeoutMs =
      Number.isFinite(this.stallTimeoutMs) && this.stallTimeoutMs > 0
        ? this.stallTimeoutMs
        : 12000;
    const stallCheckIntervalMs = Math.max(200, Math.min(2000, Math.floor(stallTimeoutMs / 4)));

    const runAttempt = async (reusedStream) => {
      if (this.status !== 'downloading' || this._isAbortedOrPaused()) {
        if (reusedStream && reusedStream.res && !reusedStream.res.destroyed) {
          try {
            reusedStream.res.destroy();
          } catch (_) {}
        }
        return;
      }

      if (!reusedStream) {
        const waitBeforeStartMs = Math.max(0, (this._earliestRetryAt || 0) - Date.now());
        if (waitBeforeStartMs > 0) {
          this._scheduleAbortableDelay(waitBeforeStartMs, () => {
            runAttempt(null);
          });
          return;
        }
      }

      attemptNum += 1;

      // Truncate open temp file to 0 before starting fresh attempt so stale tail bytes never leak
      if (!reusedStream && this.fileHandle && this.downloadedBytes === 0) {
        try {
          await this.fileHandle.truncate(0);
          await this.fileHandle.sync();
        } catch (truncErr) {
          this._failJob(truncErr);
          return;
        }
      }

      if (this.status !== 'downloading' || this._isAbortedOrPaused()) {
        if (reusedStream && reusedStream.res && !reusedStream.res.destroyed) {
          try {
            reusedStream.res.destroy();
          } catch (_) {}
        }
        return;
      }

      let currentReq = null;
      let currentRes = null;
      let closed = false;
      let lastActivityAt = Date.now();
      let waitingForTokens = false;
      let stallTimer = null;
      const attemptAbortController = new AbortController();

      const clearStallTimer = () => {
        if (stallTimer) {
          clearInterval(stallTimer);
          stallTimer = null;
        }
      };

      const cleanup = () => {
        clearStallTimer();
        if (closed) return;
        closed = true;
        this.activeRequests.delete(seg.id);
        try {
          attemptAbortController.abort();
        } catch (_) {}
        if (currentRes && !currentRes.destroyed) {
          try {
            currentRes.destroy();
          } catch (_) {}
        }
        if (currentReq && !currentReq.destroyed) {
          try {
            currentReq.destroy();
          } catch (_) {}
        }
      };

      const handleSingleStreamTransient = async (err, retryAfterMs = 0) => {
        cleanup();
        if (categorizer.isDiskFull(err)) return this._failJob(err);
        if (this.inFlightWrites.size > 0) {
          await Promise.allSettled(Array.from(this.inFlightWrites));
        }
        if (this.status !== 'downloading' || this._isAbortedOrPaused()) return;

        seg.retries = (seg.retries || 0) + 1;
        if (seg.retries <= this.maxRetries) {
          const expDelay =
            Math.min(8000, 250 * Math.pow(2, seg.retries - 1)) +
            Math.floor(Math.random() * 150);
          const delayMs = retryAfterMs > 0 ? retryAfterMs : expDelay;
          if (retryAfterMs > 0) {
            this._earliestRetryAt = Math.max(this._earliestRetryAt || 0, Date.now() + retryAfterMs);
          }

          this.downloadedBytes = 0;
          this.committedDownloadedBytes = 0;
          seg.currentByte = 0;
          seg.committedByte = 0;
          seg.downloadedBytes = 0;
          seg.speedBps = 0;

          try {
            if (this.fileHandle) {
              await this.fileHandle.truncate(0);
              await this.fileHandle.sync();
            }
          } catch (truncErr) {
            this._failJob(truncErr);
            return;
          }

          this._scheduleAbortableDelay(delayMs, () => {
            if (this.status === 'downloading' && !this._isAbortedOrPaused()) {
              runAttempt(null);
            }
          });
        } else {
          seg.status = 'error';
          seg.speedBps = 0;
          this._failJob(err);
        }
      };

      stallTimer = setInterval(() => {
        if (closed || this.status !== 'downloading' || waitingForTokens) return;
        if (Date.now() - lastActivityAt >= stallTimeoutMs) {
          const stallErr = new Error(
            `No data received for ${stallTimeoutMs}ms during single-stream download`
          );
          stallErr.code = 'ESTALL';
          handleSingleStreamTransient(stallErr);
        }
      }, stallCheckIntervalMs);
      if (stallTimer.unref) stallTimer.unref();

      this.activeRequests.set(seg.id, {
        get req() {
          return currentReq;
        },
        get res() {
          return currentRes;
        },
        abort: cleanup
      });

      const attachResponse = ({ req, res, finalUrl }, isReused) => {
        currentReq = req;
        currentRes = res;
        lastActivityAt = Date.now();
        if (finalUrl) {
          this._setResolvedUrl(finalUrl);
        }

        if (this.status !== 'downloading' || closed || this._isAbortedOrPaused()) {
          cleanup();
          return;
        }

        const statusCode = res.statusCode || 0;
        if (statusCode === 401 || statusCode === 403 || statusCode === 410 || statusCode === 404) {
          if (
            this._reResolveAttempts < 2 &&
            this.resolvedUrl !== this.initialUrl
          ) {
            cleanup();
            this._reResolveFromInitialUrl({ allowCleanReset: true })
              .then((outcome) => {
                if (this._isAbortedOrPaused() || this.status !== 'downloading') return;
                if (!outcome.ok) {
                  if (statusCode === 404 || (outcome.probe && outcome.probe.statusCode === 404)) {
                    const notFoundErr = new Error(`HTTP 404: Resource not found`);
                    notFoundErr.statusCode = 404;
                    this._failJob(notFoundErr);
                  } else {
                    this._handleExpiredUrl(new Error(`HTTP ${statusCode}: Bağlantı süresi doldu`));
                  }
                  return;
                }
                runAttempt(null);
              })
              .catch((rErr) => this._failJob(rErr));
            return;
          }

          if (statusCode === 401 || statusCode === 410) {
            cleanup();
            this._handleExpiredUrl(new Error(`HTTP ${statusCode}: Bağlantı süresi doldu`));
            return;
          }
          if (statusCode === 403) {
            if (!this._tried403SingleRecovery && this.downloadedBytes === 0) {
              this._tried403SingleRecovery = true;
              this.headers = buildBotResilientHeaderVariant(
                this.headers,
                this.resolvedUrl || this.url,
                this.initialUrl
              );
              handleSingleStreamTransient(new Error('HTTP 403 (retrying with browser headers)'), 0);
              return;
            }
            cleanup();
            this._handleExpiredUrl(new Error('HTTP 403: Bot koruması veya bağlantı süresi doldu'));
            return;
          }
          if (statusCode === 404) {
            cleanup();
            const notFoundErr = new Error(`HTTP 404: Resource not found`);
            notFoundErr.statusCode = 404;
            this._failJob(notFoundErr);
            return;
          }
        }

        if ([429, 500, 502, 503, 504].includes(statusCode)) {
          const retryInfo = parseRetryAfterInfo(res.headers['retry-after'], {
            maxWaitMs: this.maxRetryAfterMs
          });
          if (retryInfo.valid && retryInfo.exceededMax) {
            cleanup();
            this._failJob(
              new Error(
                `HTTP ${statusCode} Retry-After (${Math.ceil(retryInfo.rawMs / 1000)}s) exceeds maxRetryAfterMs (${Math.ceil(this.maxRetryAfterMs / 1000)}s)`
              )
            );
            return;
          }
          handleSingleStreamTransient(
            new Error(`HTTP ${statusCode}`),
            retryInfo.valid ? retryInfo.waitMs : 0
          );
          return;
        }
        if (statusCode < 200 || statusCode >= 300) {
          cleanup();
          this._failJob(new Error(`HTTP ${statusCode} during single-stream download`));
          return;
        }

        if (statusCode === 206) {
          const range = parseContentRange(res.headers['content-range']);
          if (range?.start !== 0 || !range.total || range.end !== range.total - 1 ||
              (this.totalBytes != null && range.total !== this.totalBytes)) {
            cleanup();
            this._failJob(new Error('Incomplete Content-Range for single-stream download'));
            return;
          }
          this.totalBytes = range.total;
        }

        const clRaw = res.headers['content-length'];
        const hasRespCl = clRaw !== undefined && clRaw !== null && String(clRaw).trim() !== '';
        const respCl = hasRespCl ? Number(clRaw) : null;
        if (hasRespCl && (!Number.isSafeInteger(respCl) || respCl < 0)) {
          cleanup();
          this._failJob(new Error(`Invalid Content-Length header: ${clRaw}`));
          return;
        }

        let expectedKnownTotal =
          this.totalBytes !== null && this.totalBytes !== undefined && Number.isFinite(this.totalBytes)
            ? this.totalBytes
            : null;

        if (expectedKnownTotal !== null && hasRespCl && respCl !== expectedKnownTotal) {
          cleanup();
          this._failJob(
            new Error(
              `Single-stream Content-Length mismatch: expected ${expectedKnownTotal} bytes, got ${respCl} bytes`
            )
          );
          return;
        }

        if (expectedKnownTotal === null && hasRespCl) {
          this.totalBytes = respCl;
          expectedKnownTotal = respCl;
          seg.totalBytes = respCl;
          seg.endByte = Math.max(0, respCl - 1);
        }

        let chunkTail = Promise.resolve();
        const processSingleSubSlice = async (subChunk) => {
          if (closed || this.status !== 'downloading' || this._isAbortedOrPaused()) {
            cleanup();
            return true;
          }

          // Strictly reject stream exceeding known Content-Length / totalBytes (never dynamically expand)
          if (
            expectedKnownTotal !== null &&
            this.downloadedBytes + subChunk.length > expectedKnownTotal
          ) {
            cleanup();
            this._failJob(
              new Error(
                `Single-stream size exceeded expected totalBytes (${expectedKnownTotal}): received at least ${this.downloadedBytes + subChunk.length} bytes`
              )
            );
            return true;
          }

          lastActivityAt = Date.now();
          const effRate = this._getEffectiveThrottleRateBps();
          if (effRate > 0) {
            res.pause();
            waitingForTokens = true;
            try {
              await this._acquireTokens(subChunk.length, seg);
            } finally {
              waitingForTokens = false;
              lastActivityAt = Date.now();
            }
            if (closed || this.status !== 'downloading' || this._isAbortedOrPaused()) {
              cleanup();
              return true;
            }
          }

          const writeOffset = this.downloadedBytes;
          this.downloadedBytes += subChunk.length;
          this._hasWrittenAnyBytes = true;
          seg.currentByte = this.downloadedBytes;
          seg.downloadedBytes = this.downloadedBytes;

          const now = Date.now();
          this.jobSpeedMeter.record(subChunk.length, now);
          if (!this._firstByteEmitted) {
            this._firstByteEmitted = true;
            this._emitProgress();
          }

          if (this.fileHandle) {
            const wp = writeAllToFileHandle(this.fileHandle, subChunk, writeOffset);
            this.inFlightWrites.add(wp);
            try {
              await wp;
              this.committedDownloadedBytes = Math.max(
                this.committedDownloadedBytes,
                writeOffset + subChunk.length
              );
              seg.committedByte = this.committedDownloadedBytes;
            } catch (writeErr) {
              this._writeError = writeErr;
              this.inFlightWrites.delete(wp);
              cleanup();
              this._failJob(writeErr);
              return true;
            }
            this.inFlightWrites.delete(wp);
          }
          return false;
        };

        const processSingleChunk = async (chunk) => {
          const effRate = this._getEffectiveThrottleRateBps();
          if (effRate > 0) {
            const sliceSize = Math.max(4096, Math.min(65536, Math.floor(effRate * 0.12)));
            if (chunk.length > sliceSize) {
              for (let off = 0; off < chunk.length; off += sliceSize) {
                const done = await processSingleSubSlice(chunk.subarray(off, off + sliceSize));
                if (done) return;
              }
            } else {
              const done = await processSingleSubSlice(chunk);
              if (done) return;
            }
          } else {
            const done = await processSingleSubSlice(chunk);
            if (done) return;
          }

          if (!res.destroyed && this.status === 'downloading') {
            res.resume();
          }
        };

        res.on('data', (chunk) => {
          if (closed || this.status !== 'downloading') return;
          res.pause();
          chunkTail = chunkTail
            .then(() => processSingleChunk(chunk))
            .catch((err) => {
              if (!closed) {
                handleSingleStreamTransient(err);
              }
            });
        });

        res.on('end', async () => {
          clearStallTimer();
          await chunkTail;
          if (closed || this.status !== 'downloading' || this._isAbortedOrPaused()) return;
          cleanup();
          if (this.inFlightWrites.size > 0) {
            await Promise.allSettled(Array.from(this.inFlightWrites));
          }
          if (this.status !== 'downloading' || this._isAbortedOrPaused()) return;

          if (res.complete === false) {
            handleSingleStreamTransient(
              new Error('Incomplete HTTP response stream before message terminator')
            );
            return;
          }

          if (expectedKnownTotal !== null) {
            if (this.downloadedBytes < expectedKnownTotal) {
              handleSingleStreamTransient(
                new Error(
                  `Premature EOF: received ${this.downloadedBytes} of ${expectedKnownTotal} bytes`
                )
              );
              return;
            }
            if (this.downloadedBytes > expectedKnownTotal) {
              this._failJob(
                new Error(
                  `Single-stream size mismatch: received ${this.downloadedBytes} bytes, expected ${expectedKnownTotal} bytes`
                )
              );
              return;
            }
          } else {
            // Unknown-length stream (no Content-Length): adopt actual cleanly received byte count
            this.totalBytes = this.downloadedBytes;
          }

          seg.endByte = Math.max(0, this.totalBytes - 1);
          seg.currentByte = this.totalBytes;
          seg.committedByte = this.totalBytes;
          seg.totalBytes = this.totalBytes;
          seg.downloadedBytes = this.totalBytes;
          seg.progress = 100;
          seg.status = 'completed';

          this._finalizeDownload()
            .then((result) => {
              if (this._coordinatorResolve) {
                const r = this._coordinatorResolve;
                this._coordinatorResolve = null;
                this._coordinatorReject = null;
                r(result);
              }
            })
            .catch((err) => this._failJob(err));
        });

        res.on('error', (err) => {
          if (closed) return;
          handleSingleStreamTransient(err);
        });

        if (isReused && !res.destroyed && res.isPaused()) {
          res.resume();
        }
      };

      if (reusedStream && reusedStream.res) {
        if (reusedStream._earlyErrHandler) {
          reusedStream.res.removeListener('error', reusedStream._earlyErrHandler);
          reusedStream._earlyErrHandler = null;
        }
        if (
          !reusedStream._earlyError &&
          !reusedStream.res.destroyed &&
          !reusedStream.res.readableEnded
        ) {
          attachResponse(reusedStream, true);
          return;
        }
        try {
          if (!reusedStream.res.destroyed) reusedStream.res.destroy();
          if (reusedStream.req && !reusedStream.req.destroyed) reusedStream.req.destroy();
        } catch (_) {}
      }

      const targetUrl = this.resolvedUrl || this.finalUrl || this.url;
      requestWithRedirects(targetUrl, {
        method: 'GET',
        headers: this._getHeadersForUrl(targetUrl),
        headersOrigin: this.headersOrigin,
        timeoutMs: this.timeoutMs,
        httpAgent: this.httpAgent,
        httpsAgent: this.httpsAgent,
        httpsTls12Agent: this.httpsTls12Agent,
        httpsForwardProxyAgent: this.httpsForwardProxyAgent,
        httpsForwardProxyTls12Agent: this.httpsForwardProxyTls12Agent,
        proxy: this.proxy,
        allowPrivateNetwork: this.allowPrivateNetwork,
        isAutoProbe: this.isAutoProbe,
        signal: attemptAbortController.signal,
        onRedirect: nextUrl => this._applyDomainRule(nextUrl),
        onRequest: (req) => {
          currentReq = req;
        }
      })
        .then((resObj) => attachResponse(resObj, false))
        .catch((err) => {
          if (closed) return;
          if (err && err.name === 'AbortError' && this._isAbortedOrPaused()) return;
          handleSingleStreamTransient(err);
        });
    };

    runAttempt(existingStream);
  }

  _buildCollisionSafeTargetPath(targetPath) {
    if (!pathExistsOrSymlinkSync(targetPath)) {
      return targetPath;
    }
    const dir = path.dirname(targetPath);
    const parsed = path.parse(targetPath);
    const stem = parsed.name;
    const ext = parsed.ext;
    let counter = 1;
    while (counter < 10000) {
      const tag = this.collisionStyle === 'underscore' ? `_${counter + 1}` : ` (${counter})`;
      const candidate = path.join(dir, `${stem}${tag}${ext}`);
      if (!pathExistsOrSymlinkSync(candidate)) {
        return candidate;
      }
      counter += 1;
    }
    return path.join(dir, `${stem}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}${ext}`);
  }

  async _publishTempFileSafely(expectedSha256) {
    const targetDir = path.dirname(this.savePath);
    await fs.promises.mkdir(targetDir, { recursive: true });

    if (this.collisionPolicy === 'overwrite') {
      try {
        const lstat = fs.lstatSync(this.savePath);
        if (lstat.isSymbolicLink() || lstat.isDirectory()) {
          throw new Error(`Refusing to overwrite symlink or directory at ${this.savePath}`);
        }
      } catch (err) {
        if (err && err.code !== 'ENOENT') throw err;
      }
      if (this._isAbortedOrPaused()) return null;

      try {
        await retryFsOp(() => fs.promises.rename(this.tempPath, this.savePath));
        return this.savePath;
      } catch (renameErr) {
        if (categorizer.isDiskFull(renameErr)) throw renameErr;
        const stageCopy = `${this.savePath}.stage.${sanitizeTaskIdForFilename(this.id)}.tmp`;
        try {
          await retryFsOp(() => fs.promises.copyFile(this.tempPath, stageCopy));
          const copyFh = await retryFsOp(() => fs.promises.open(stageCopy, 'r+'));
          try {
            await copyFh.sync();
          } finally {
            await copyFh.close();
          }
          const copyHash = await computeFileSha256(stageCopy, this._jobAbortController.signal);
          if (copyHash.toLowerCase() !== expectedSha256.toLowerCase()) {
            throw new Error(`Copy verification SHA-256 mismatch: expected ${expectedSha256}, got ${copyHash}`);
          }
          if (this._isAbortedOrPaused()) {
            await retryFsOp(() => fs.promises.unlink(stageCopy)).catch(() => {});
            return null;
          }
          await retryFsOp(() => fs.promises.rename(stageCopy, this.savePath));
          await retryFsOp(() => fs.promises.unlink(this.tempPath)).catch(() => {});
          return this.savePath;
        } catch (copyErr) {
          await retryFsOp(() => fs.promises.unlink(stageCopy)).catch(() => {});
          throw copyErr;
        }
      }
    }

    // Rename collision policy (default): NEVER unconditionally unlink existing file at savePath!
    for (let attempt = 0; attempt < 32; attempt++) {
      if (this._isAbortedOrPaused()) return null;
      const candidatePath = this._buildCollisionSafeTargetPath(this.savePath);

      try {
        // Atomic hardlink fails with EEXIST if another independent file appeared at candidatePath
        await fs.promises.link(this.tempPath, candidatePath);
        // A hard link already refers to the verified inode. Cleanup cannot undo publication.
        await retryFsOp(() => fs.promises.unlink(this.tempPath)).catch(() => {});
        return candidatePath;
      } catch (linkErr) {
        if (linkErr && linkErr.code === 'EEXIST') {
          continue; // Another file appeared at candidatePath; choose next unique name
        }
        if (linkErr && (linkErr.code === 'EXDEV' || linkErr.code === 'EPERM' || linkErr.code === 'ENOTSUP')) {
          if (pathExistsOrSymlinkSync(candidatePath)) {
            continue;
          }
          const stageCopy = `${candidatePath}.stage.${sanitizeTaskIdForFilename(this.id)}.tmp`;
          try {
            await retryFsOp(() => fs.promises.copyFile(this.tempPath, stageCopy));
            const copyFh = await retryFsOp(() => fs.promises.open(stageCopy, 'r+'));
            try {
              await copyFh.sync();
            } finally {
              await copyFh.close();
            }
            const copyHash = await computeFileSha256(stageCopy, this._jobAbortController.signal);
            if (copyHash.toLowerCase() !== expectedSha256.toLowerCase()) {
              throw new Error(`Copy verification SHA-256 mismatch: expected ${expectedSha256}, got ${copyHash}`);
            }
            if (this._isAbortedOrPaused()) {
              await retryFsOp(() => fs.promises.unlink(stageCopy)).catch(() => {});
              return null;
            }
            try {
              await fs.promises.link(stageCopy, candidatePath);
              await retryFsOp(() => fs.promises.unlink(stageCopy)).catch(() => {});
            } catch (stageLinkErr) {
              if (stageLinkErr && stageLinkErr.code === 'EEXIST') {
                await retryFsOp(() => fs.promises.unlink(stageCopy)).catch(() => {});
                continue;
              }
              // Non-hardlink filesystem (e.g. FAT32/exFAT/SMB): atomically create candidatePath with O_CREAT|O_EXCL ('wx')
              let exclHandle = null;
              try {
                exclHandle = await fs.promises.open(candidatePath, 'wx');
              } catch (openErr) {
                await retryFsOp(() => fs.promises.unlink(stageCopy)).catch(() => {});
                if (openErr && openErr.code === 'EEXIST') {
                  continue;
                }
                throw openErr;
              }
              try {
                const srcHandle = await fs.promises.open(stageCopy, 'r');
                try {
                  const buf = Buffer.allocUnsafe(256 * 1024);
                  let offset = 0;
                  while (true) {
                    const { bytesRead } = await srcHandle.read(buf, 0, buf.length, offset);
                    if (bytesRead <= 0) break;
                    await writeAllToFileHandle(exclHandle, buf.subarray(0, bytesRead), offset);
                    offset += bytesRead;
                  }
                } finally {
                  await srcHandle.close();
                }
                await exclHandle.sync();
                await exclHandle.close();
                exclHandle = null;
                const exclHash = await computeFileSha256(candidatePath, this._jobAbortController.signal);
                if (exclHash.toLowerCase() !== expectedSha256.toLowerCase()) {
                  await retryFsOp(() => fs.promises.unlink(candidatePath)).catch(() => {});
                  throw new Error(`Exclusive copy SHA-256 mismatch: expected ${expectedSha256}, got ${exclHash}`);
                }
                await retryFsOp(() => fs.promises.unlink(stageCopy)).catch(() => {});
              } catch (exclCopyErr) {
                if (exclHandle) {
                  try { await exclHandle.close(); } catch (_) {}
                }
                await retryFsOp(() => fs.promises.unlink(candidatePath)).catch(() => {});
                await retryFsOp(() => fs.promises.unlink(stageCopy)).catch(() => {});
                throw exclCopyErr;
              }
            }
            await retryFsOp(() => fs.promises.unlink(this.tempPath)).catch(() => {});
            return candidatePath;
          } catch (copyErr) {
            await retryFsOp(() => fs.promises.unlink(stageCopy)).catch(() => {});
            throw copyErr;
          }
        }
        throw linkErr;
      }
    }
    throw new Error(`Could not allocate unique destination path for ${this.savePath}`);
  }

  /**
   * Finalize completed download:
   * 1. Wait for all in-flight writes to flush
   * 2. Sync and close temp file handle (propagating errors)
   * 3. Compute & verify SHA-256 checksum
   * 4. Safely publish temp file -> savePath (preserving collision-rename guarantees)
   * 5. Remove sidecar files
   */
  async _finalizeDownload() {
    if (this._finalizing || this._isAbortedOrPaused()) {
      return this.getSnapshot();
    }
    this._finalizing = true;
    this._stopTimers();

    try {
      if (this.inFlightWrites.size > 0) {
        await Promise.allSettled(Array.from(this.inFlightWrites));
      }
      await this._sidecarSaveChain.catch(() => {});

      if (this._writeError) {
        throw this._writeError;
      }
      if (this._isAbortedOrPaused()) {
        return this.getSnapshot();
      }

      if (this.fileHandle) {
        await this._closeFileHandleSafely({ syncFirst: true });
      }

      if (this._isAbortedOrPaused()) {
        return this.getSnapshot();
      }

      // File size alone cannot detect holes left by out-of-order range writes.
      const { size } = await fs.promises.stat(this.tempPath);
      if (this.totalBytes != null && size !== this.totalBytes) {
        throw new Error(`Download size mismatch: expected ${this.totalBytes} bytes, got ${size}`);
      }
      if (this.supportsRanges && size > 0) {
        let next = 0;
        for (const seg of [...this.segments].sort((a, b) => a.startByte - b.startByte)) {
          if (seg.startByte !== next || seg.committedByte !== seg.endByte + 1) {
            throw new Error(`Incomplete download segment at byte ${next}`);
          }
          next = seg.endByte + 1;
        }
        if (next !== size) throw new Error('Incomplete download range coverage');
      }
      if (this._isAbortedOrPaused()) return this.getSnapshot();

      this.status = 'verifying';
      this.statusText = 'Doğrulanıyor (SHA-256)...';
      this.speedBps = 0;
      this.activeConnections = 0;
      this._emitProgress();
      this.emit('verifying', this.getSnapshot());

      let sha256;
      try {
        sha256 = await computeFileSha256(this.tempPath, this._jobAbortController.signal);
      } catch (hashErr) {
        if ((hashErr && hashErr.name === 'AbortError') || this._isAbortedOrPaused()) {
          return this.getSnapshot();
        }
        throw hashErr;
      }
      this.sha256 = sha256;
      this.checksumSha256 = sha256;

      if (this._isAbortedOrPaused()) {
        return this.getSnapshot();
      }

      if (
        this.expectedSha256 &&
        this.expectedSha256.trim().toLowerCase() !== sha256.toLowerCase()
      ) {
        // Remove corrupt temp & sidecar so future retry downloads cleanly instead of re-verifying corrupt bytes
        await retryFsOp(() => fs.promises.unlink(this.tempPath)).catch(() => {});
        await retryFsOp(() => fs.promises.unlink(this.sidecarPath)).catch(() => {});
        await retryFsOp(() => fs.promises.unlink(`${this.sidecarPath}.tmp`)).catch(() => {});
        this.segments = [];
        this.downloadedBytes = 0;
        throw new Error(
          `SHA-256 checksum mismatch: expected ${this.expectedSha256}, got ${sha256}`
        );
      }

      if (this._isAbortedOrPaused()) {
        return this.getSnapshot();
      }

      // Hold control requests until publication and its completion event have settled.
      this.status = 'publishing';
      this.statusText = 'Dosya kaydediliyor';
      this._publishing = new Promise(resolve => { this._finishPublish = resolve; });
      const publishedPath = await this._publishTempFileSafely(sha256);
      if (!publishedPath) return this.getSnapshot();
      this._published = true;
      this.savePath = publishedPath;

      // Delete sidecar files
      await retryFsOp(() => fs.promises.unlink(this.sidecarPath)).catch(() => {});
      await retryFsOp(() => fs.promises.unlink(`${this.sidecarPath}.tmp`)).catch(() => {});

      this.status = 'completed';
      this.statusText = 'Tamamlandı';
      if (this.totalBytes && this.totalBytes > 0) {
        this.downloadedBytes = this.totalBytes;
      }
      this.progress = 100;
      this.speedBps = 0;
      this.etaSeconds = 0;
      this.activeConnections = 0;
      this.completedAt = Date.now();

      for (const seg of this.segments) {
        seg.status = 'completed';
        seg.progress = 100;
        seg.speedBps = 0;
        seg.downloadedBytes = seg.totalBytes;
      }

      this._destroyAgents();
      this._cleanupExternalSignal();

      const snap = this.getSnapshot();
      const result = {
        ...snap,
        savePath: this.savePath,
        totalBytes: this.totalBytes,
        downloadedBytes: this.downloadedBytes,
        sha256: this.sha256,
        workStealCount: this.workStealCount,
        durationMs: this.startedAt ? this.completedAt - this.startedAt : 0
      };

      this.emit('progress', snap);
      this.emit('update', snap);
      this.emit('completed', result);
      this.emit('complete', result);

      if (typeof this.callbacks.onProgress === 'function') {
        try {
          this.callbacks.onProgress(snap);
        } catch (_) {}
      }
      if (typeof this.callbacks.onCompleted === 'function') {
        try {
          this.callbacks.onCompleted(result);
        } catch (_) {}
      }

      return result;
    } finally {
      this._finalizing = false;
      this._finishPublish?.();
      this._finishPublish = null;
      this._publishing = null;
    }
  }

  /**
   * Pause the download cleanly, aborting active requests, flushing in-flight writes,
   * fsyncing and closing the open temp file handle, and atomically saving `.voltdm.json`.
   */
  async pause() {
    if (this._publishing) await this._publishing;
    if (this._pausePromise) {
      return this._pausePromise;
    }
    if (
      this._published ||
      this.status === 'completed' ||
      this.status === 'paused' ||
      this.status === 'canceled'
    ) {
      return this.getSnapshot();
    }

    const doPause = async () => {
      this._pauseRequested = true;
      this.status = 'paused';
      this.statusText = 'Duraklatıldı';
      this._stopTimers();

      if (this._finalizing && !this._published) {
        try {
          this._jobAbortController.abort(createAbortError('Paused during verification'));
        } catch (_) {}
      }

      for (const [, handle] of this.activeRequests.entries()) {
        try {
          handle.abort();
        } catch (_) {}
      }
      this.activeRequests.clear();

      for (const seg of this.segments) {
        if (seg.status === 'downloading' || seg.status === 'pending') {
          if (seg.currentByte > seg.endByte && this.supportsRanges) {
            seg.status = 'completed';
          } else {
            seg.status = 'paused';
          }
        }
        seg.speedBps = 0;
      }

      if (this.inFlightWrites.size > 0) {
        await Promise.allSettled(Array.from(this.inFlightWrites));
      }

      // Sync and close temp file handle without swallowing errors
      if (this.fileHandle) {
        await this._closeFileHandleSafely({ syncFirst: true });
      }

      this.speedBps = 0;
      this.activeConnections = 0;

      // Wait for any in-flight sidecar save, then persist durably using committed byte watermarks
      await this._saveSidecarDurable({ useCommitted: true, syncFileHandle: false });

      this._destroyAgents();

      const snap = this.getSnapshot();
      this.emit('paused', snap);
      this.emit('update', snap);
      if (typeof this.callbacks.onPaused === 'function') {
        try {
          this.callbacks.onPaused(snap);
        } catch (_) {}
      }
      if (this._coordinatorResolve) {
        const r = this._coordinatorResolve;
        this._coordinatorResolve = null;
        this._coordinatorReject = null;
        r(snap);
      }
      return snap;
    };

    const p = doPause().finally(() => {
      this._pausePromise = null;
    });
    this._pausePromise = p;
    return p;
  }

  /**
   * Resume a paused, failed, or expired download from saved byte offsets.
   */
  resume(options = {}) {
    if (
      this.status === 'downloading' ||
      this.status === 'probing' ||
      this.status === 'verifying' ||
      this.status === 'completed' ||
      this._finalizing
    ) {
      return this._runningPromise || Promise.resolve(this.getSnapshot());
    }
    this._pauseRequested = false;
    this._cancelRequested = false;
    if (this._jobAbortController.signal.aborted) {
      this._jobAbortController = new AbortController();
    }

    if (options.newUrl || options.url) {
      const nextUrl = options.newUrl || options.url;
      const oldOrigin = getNormalizedOrigin(this.initialUrl);
      const nextOrigin = getNormalizedOrigin(nextUrl);
      if (oldOrigin && nextOrigin && oldOrigin !== nextOrigin) {
        this.rawHeaders = stripSensitiveHeaders(this.rawHeaders);
      }
      this.initialUrl = nextUrl;
      this.url = nextUrl;
      this._setResolvedUrl(nextUrl);
      this.headersOrigin = nextOrigin;
    }
    if (options.headers) {
      this.rawHeaders = { ...this.rawHeaders, ...options.headers };
    }
    this.headers = normalizeHeaders(this.rawHeaders, options);

    if (options.maxConnectionsPerTask !== undefined) {
      this.setMaxConnectionsPerTask(options.maxConnectionsPerTask);
    }

    if (options.proxyUrl !== undefined) {
      this.proxyUrl = String(options.proxyUrl || '').trim();
      this.proxy = null;
      this._proxyError = null;
      if (this.proxyUrl) {
        try {
          this.proxy = parseProxyUrl(this.proxyUrl);
        } catch (proxyErr) {
          this._proxyError = proxyErr;
        }
      }
    }

    // Re-create keep-alive agents if previously destroyed
    this._initAgents(true);

    this.error = null;
    this.emit('resumed', this.getSnapshot());
    return this.start();
  }

  async _verifyByteOverlapWithUrl(targetUrl, reqHeaders) {
    if (!fs.existsSync(this.tempPath)) return false;
    let checkStart = 0;
    let checkLen = 0;
    for (const s of this.segments) {
      const written = Math.max(0, Math.min(s.currentByte, s.endByte + 1) - s.startByte);
      if (written > checkLen) {
        checkStart = s.startByte;
        checkLen = Math.min(1024, written);
        if (s.startByte === 0 && checkLen >= 16) break;
      }
    }
    if (checkLen <= 0) return false;

    const fh = await retryFsOp(() => fs.promises.open(this.tempPath, 'r'));
    const localBuf = Buffer.alloc(checkLen);
    try {
      const { bytesRead } = await fh.read(localBuf, 0, checkLen, checkStart);
      if (bytesRead < checkLen) return false;
    } finally {
      await fh.close();
    }

    const rangeHeaders = {
      ...scopeHeadersForUrl(reqHeaders, getNormalizedOrigin(targetUrl), targetUrl),
      Range: `bytes=${checkStart}-${checkStart + checkLen - 1}`
    };
    const resp = await requestWithRedirects(targetUrl, {
      onRedirect: next => this._applyDomainRule(next),
      method: 'GET',
      headers: rangeHeaders,
      headersOrigin: getNormalizedOrigin(targetUrl),
      timeoutMs: this.timeoutMs,
      proxy: this.proxy,
      allowPrivateNetwork: this.allowPrivateNetwork,
      isAutoProbe: this.isAutoProbe,
      signal: this._jobAbortController.signal
    });
    try {
      if (resp.res.statusCode !== 206) {
        resp.res.destroy();
        resp.req.destroy();
        return false;
      }
      const cr = parseContentRange(resp.res.headers['content-range']);
      if (!cr || cr.start !== checkStart || cr.end !== checkStart + checkLen - 1) {
        resp.res.destroy();
        resp.req.destroy();
        return false;
      }
      const chunks = [];
      let total = 0;
      await new Promise((resolve, reject) => {
        resp.res.on('data', (c) => {
          total += c.length;
          if (total > checkLen) {
            resp.res.destroy();
            resolve();
            return;
          }
          chunks.push(c);
        });
        resp.res.on('end', resolve);
        resp.res.on('error', reject);
      });
      const remoteBuf = Buffer.concat(chunks);
      if (total !== checkLen || remoteBuf.length !== checkLen) return false;
      return Buffer.compare(localBuf, remoteBuf) === 0;
    } finally {
      if (resp.res && !resp.res.destroyed) resp.res.destroy();
      if (resp.req && !resp.req.destroyed) resp.req.destroy();
    }
  }

  /**
   * Refresh an expired or updated download URL.
   * Probes newUrl and checks size + strong validator (ETag / Last-Modified / byte overlap).
   * If old totalBytes === 0, always makes a real request to newUrl before publishing.
   * If identity changed or is ambiguous, discards old partial bytes and restarts cleanly.
   */
  async refreshUrl(newUrl, newHeaders = null, refreshOptions = {}) {
    if (!newUrl) throw new Error('refreshUrl requires a valid newUrl');
    if (this._publishing) await this._publishing;
    if (this._published) return this.getSnapshot();
    if (
      this.status === 'downloading' ||
      this.status === 'probing' ||
      this.status === 'verifying'
    ) {
      await this.pause();
    }

    if (this._published || this._isAbortedOrCanceled()) return this.getSnapshot();
    if (this._jobAbortController.signal.aborted) this._jobAbortController = new AbortController();
    const oldInitialOrigin = getNormalizedOrigin(this.initialUrl || this.url);
    const newOrigin = getNormalizedOrigin(newUrl);
    const originChanged = Boolean(oldInitialOrigin && newOrigin && oldInitialOrigin !== newOrigin);

    const oldTotalBytes = this.totalBytes;
    const oldEtag = this.etag;
    const oldLastModified = this.lastModified;

    if (this.segments.length === 0) {
      this._loadSidecarIfPresent();
    }
    const hasPartialBytes = Boolean(
      this._getAggregateDownloadedBytes() > 0 && fs.existsSync(this.tempPath)
    );

    const baseRaw = originChanged ? stripSensitiveHeaders(this.rawHeaders) : { ...this.rawHeaders };
    const nextRawHeaders = newHeaders ? { ...baseRaw, ...newHeaders } : baseRaw;
    const mergedHeaders = normalizeHeaders(nextRawHeaders);
    const scopedProbeHeaders = scopeHeadersForUrl(mergedHeaders, newOrigin, newUrl);

    const probe = await this._probeWithDomainRules(newUrl, {
      headers: scopedProbeHeaders,
      headersOrigin: newOrigin,
      timeoutMs: this.timeoutMs,
      proxyUrl: this.proxyUrl,
      allowPrivateNetwork: this.allowPrivateNetwork,
      isAutoProbe: this.isAutoProbe,
      clientJobId: this.clientJobId,
      signal: this._jobAbortController.signal,
      bypassCache: true
    });

    if (!probe.ok) {
      throw new Error(probe.error || `Failed to probe refreshed URL: ${newUrl}`);
    }

    let objectChanged = false;
    if (oldTotalBytes === 0) {
      // Never blindly publish a 0-byte file on URL refresh; always adopt newly probed resource
      objectChanged = true;
    } else if (hasPartialBytes) {
      if (!probe.supportsRanges) {
        objectChanged = true;
      } else if (
        oldTotalBytes !== null &&
        oldTotalBytes !== undefined &&
        probe.totalBytes !== oldTotalBytes
      ) {
        objectChanged = true;
      } else if (oldEtag && probe.etag) {
        if (oldEtag !== probe.etag) {
          objectChanged = true;
        }
      } else if (oldLastModified && probe.lastModified && !oldEtag && !probe.etag) {
        if (oldLastModified !== probe.lastModified) {
          objectChanged = true;
        }
      } else if (
        (oldLastModified && probe.lastModified && oldLastModified !== probe.lastModified)
      ) {
        objectChanged = true;
      } else {
        // Missing or mismatched presence of strong validator -> verify first-byte overlap
        let overlapOk = false;
        try {
          overlapOk = await this._verifyByteOverlapWithUrl(
            probe.finalUrl || newUrl,
            scopeHeadersForUrl(scopedProbeHeaders, newOrigin, probe.finalUrl || newUrl)
          );
        } catch (_) {
          overlapOk = false;
        }
        if (!overlapOk) {
          objectChanged = true;
        }
      }
    }

    if (objectChanged) {
      await retryFsOp(() => fs.promises.unlink(this.tempPath)).catch(() => {});
      await retryFsOp(() => fs.promises.unlink(this.sidecarPath)).catch(() => {});
      await retryFsOp(() => fs.promises.unlink(`${this.sidecarPath}.tmp`)).catch(() => {});
      this.downloadedBytes = 0;
      this.committedDownloadedBytes = 0;
      this.workStealCount = 0;
      this.segments = [];
      this._hasWrittenAnyBytes = false;
    }

    this.initialUrl = newUrl;
    this.url = newUrl;
    this._setResolvedUrl(probe.finalUrl || newUrl);
    this.headersOrigin = newOrigin;
    this.rawHeaders = nextRawHeaders;
    this.headers = mergedHeaders;
    this.totalBytes = probe.totalBytes;
    this.supportsRanges = probe.supportsRanges;
    this.etag = probe.etag;
    this.lastModified = probe.lastModified;
    this.mimeType = probe.contentType || this.mimeType;
    this._verifiedProbeUrl = newUrl;

    if (!objectChanged && hasPartialBytes) {
      await this._saveSidecarDurable({ useCommitted: false, syncFileHandle: false });
    }

    this.emit('urlRefreshed', {
      newUrl,
      finalUrl: this.finalUrl,
      originChanged,
      objectChanged,
      resetProgress: objectChanged
    });

    if (refreshOptions.autoResume === false) {
      return {
        ...this.getSnapshot(),
        originChanged,
        objectChanged,
        resetProgress: objectChanged
      };
    }

    return this.resume();
  }

  /**
   * Cancel the download and delete temporary `.voltdm` & `.voltdm.json` files.
   */
  async cancel({ deleteTemp = true } = {}) {
    if (this._publishing) await this._publishing;
    if (this._published || this.status === 'completed') return this.getSnapshot();
    this._cancelRequested = true;
    this.status = 'canceled';
    this.statusText = 'İptal Edildi';
    this._stopTimers();
    this._cleanupExternalSignal();

    try {
      this._jobAbortController.abort(createAbortError('Download canceled'));
    } catch (_) {}

    for (const [, handle] of this.activeRequests.entries()) {
      try {
        handle.abort();
      } catch (_) {}
    }
    this.activeRequests.clear();

    if (this.inFlightWrites.size > 0) {
      await Promise.allSettled(Array.from(this.inFlightWrites));
    }
    await this._sidecarSaveChain.catch(() => {});

    if (this.fileHandle) {
      try {
        await this._closeFileHandleSafely({ syncFirst: false });
      } catch (_) {}
    }

    this._destroyAgents();

    if (deleteTemp) {
      await retryFsOp(() => fs.promises.unlink(this.tempPath)).catch(() => {});
      await retryFsOp(() => fs.promises.unlink(this.sidecarPath)).catch(() => {});
      await retryFsOp(() => fs.promises.unlink(`${this.sidecarPath}.tmp`)).catch(() => {});
    }

    this.speedBps = 0;
    this.activeConnections = 0;

    const snap = this.getSnapshot();
    this.emit('canceled', snap);
    this.emit('update', snap);
    if (this._coordinatorResolve) {
      const r = this._coordinatorResolve;
      this._coordinatorResolve = null;
      this._coordinatorReject = null;
      r(snap);
    }
    return snap;
  }

  retry() {
    return this.resume();
  }

  async _handleExpiredUrl(err) {
    if (
      this._isAbortedOrCanceled() ||
      this.status === 'paused' ||
      this.status === 'expired_url' ||
      this.status === 'failed'
    ) {
      return;
    }
    this.status = 'expired_url';
    this.statusText = 'Bağlantı Süresi Doldu (URL Yenileyin)';
    this.error = err ? err.message || String(err) : 'URL expired';
    this.speedBps = 0;
    this.activeConnections = 0;

    this._stopTimers();
    for (const [, handle] of this.activeRequests.entries()) {
      try {
        handle.abort();
      } catch (_) {}
    }
    this.activeRequests.clear();

    if (this.inFlightWrites.size > 0) {
      await Promise.allSettled(Array.from(this.inFlightWrites));
    }
    if (this.fileHandle) {
      try {
        await this._closeFileHandleSafely({ syncFirst: true });
      } catch (_) {}
    }

    await this._saveSidecarDurable({ useCommitted: false, syncFileHandle: false }).catch(() => {});

    this._destroyAgents();
    const snap = this.getSnapshot();
    this.emit('expired_url', err, snap);
    this.emit('expired', err, snap);
    this.emit('failed', err, snap);
    this.emit('update', snap);
    if (typeof this.callbacks.onFailed === 'function') {
      try {
        this.callbacks.onFailed(err, snap);
      } catch (_) {}
    }
    if (this._coordinatorReject) {
      const r = this._coordinatorReject;
      this._coordinatorResolve = null;
      this._coordinatorReject = null;
      r(err);
    }
  }

  async _failJob(err) {
    err = categorizer.normalizeDiskError(err);
    if (
      this._published ||
      this.status === 'paused' ||
      this.status === 'canceled' ||
      this.status === 'expired_url' ||
      this.status === 'failed'
    ) {
      return;
    }
    this.status = 'failed';
    this.errorCode = err?.code || null;
    this.statusText = 'Başarısız';
    this.error = err ? err.message || String(err) : 'Unknown error';
    this.speedBps = 0;
    this.activeConnections = 0;

    this._stopTimers();
    this._cleanupExternalSignal();

    for (const [, handle] of this.activeRequests.entries()) {
      try {
        handle.abort();
      } catch (_) {}
    }
    this.activeRequests.clear();

    if (this.inFlightWrites.size > 0) {
      await Promise.allSettled(Array.from(this.inFlightWrites));
    }
    if (this.fileHandle) {
      try {
        await this._closeFileHandleSafely({ syncFirst: false });
      } catch (_) {}
    }

    if (!categorizer.isDiskFull(err)) {
      await this._saveSidecarDurable({ useCommitted: false, syncFileHandle: false }).catch(() => {});
    }
    this._destroyAgents();

    const snap = this.getSnapshot();
    this.emit('failed', err, snap);
    if (this.listenerCount('error') > 0) {
      this.emit('error', err, snap);
    }
    this.emit('update', snap);

    if (typeof this.callbacks.onFailed === 'function') {
      try {
        this.callbacks.onFailed(err, snap);
      } catch (_) {}
    }

    if (this._coordinatorReject) {
      const r = this._coordinatorReject;
      this._coordinatorResolve = null;
      this._coordinatorReject = null;
      r(err);
    }
  }

  _destroyAgents() {
    if (this._usingSharedAgents) {
      this.httpAgent = null;
      this.httpsAgent = null;
      this.httpsTls12Agent = null;
      this.httpsForwardProxyAgent = null;
      this.httpsForwardProxyTls12Agent = null;
      return;
    }
    try {
      if (this.httpAgent && !ALL_SHARED_AGENTS.has(this.httpAgent)) this.httpAgent.destroy();
    } catch (_) {}
    try {
      if (this.httpsAgent && !ALL_SHARED_AGENTS.has(this.httpsAgent)) this.httpsAgent.destroy();
    } catch (_) {}
    try {
      if (this.httpsTls12Agent && !ALL_SHARED_AGENTS.has(this.httpsTls12Agent)) this.httpsTls12Agent.destroy();
    } catch (_) {}
    try {
      if (this.httpsForwardProxyAgent) this.httpsForwardProxyAgent.destroy();
    } catch (_) {}
    try {
      if (this.httpsForwardProxyTls12Agent) this.httpsForwardProxyTls12Agent.destroy();
    } catch (_) {}
  }
}

/**
 * HttpDownloader — Manager class managing active HttpDownloadJob instances,
 * global TokenBucket speed limiting, maxConnectionsPerTask caps, clientJobId deduplication,
 * and durable shutdown / pauseAllActive.
 */
class HttpDownloader extends EventEmitter {
  constructor(options = {}) {
    super();
    this.jobs = new Map();
    this.jobsByClientId = new Map();
    this.globalBucket = new TokenBucket(options.speedLimitBps || 0);
    this.proxyUrl = String(options.proxyUrl || '').trim();
    this.maxConnectionsPerTask = Math.max(
      1,
      Math.min(32, Math.floor(Number(options.maxConnectionsPerTask) || 16))
    );
    this._shuttingDown = false;
  }

  setProxyUrl(proxyUrl) {
    this.proxyUrl = String(proxyUrl || '').trim();
    this.emit('proxyChanged', this.proxyUrl);
  }

  getProxyUrl() {
    return this.proxyUrl;
  }

  setMaxConnectionsPerTask(maxConns) {
    const cap = Math.max(1, Math.min(32, Math.floor(Number(maxConns) || 16)));
    this.maxConnectionsPerTask = cap;
    for (const job of this.jobs.values()) {
      if (job.status !== 'completed' && job.status !== 'canceled') {
        job.setMaxConnectionsPerTask(cap);
      }
    }
    this.emit('maxConnectionsChanged', cap);
    return cap;
  }

  getMaxConnectionsPerTask() {
    return this.maxConnectionsPerTask;
  }

  probeUrl(url, options = {}) {
    const opts = options.proxyUrl !== undefined ? options : { ...options, proxyUrl: this.proxyUrl };
    return probeUrl(url, opts);
  }

  probe(url, options = {}) {
    return this.probeUrl(url, options);
  }

  abortProbeByClientJobId(clientJobId) {
    return abortProbeByClientJobId(clientJobId);
  }

  setGlobalSpeedLimit(bps) {
    this.globalBucket.setRate(bps);
    this.emit('speedLimitChanged', this.globalBucket.getRate());
  }

  getGlobalSpeedLimit() {
    return this.globalBucket.getRate();
  }

  setTaskSpeedLimit(id, bps) {
    const job = this.jobs.get(id);
    if (job) {
      job.setSpeedLimit(bps);
      return true;
    }
    return false;
  }

  getJobByClientJobId(clientJobId) {
    if (!clientJobId) return null;
    return this.jobsByClientId.get(String(clientJobId)) || null;
  }

  async cancelByClientJobId(clientJobId, options = {}) {
    if (!clientJobId) return { abortedProbe: false, canceledJob: false };
    const key = String(clientJobId);
    const abortedProbe = abortProbeByClientJobId(key);
    const job = this.jobsByClientId.get(key);
    if (job) {
      const result = await this.cancelDownload(job.id, options);
      this.jobsByClientId.delete(key);
      return { abortedProbe, canceledJob: true, result };
    }
    return { abortedProbe, canceledJob: false };
  }

  createJob(task, options = {}) {
    if (this._shuttingDown) {
      throw new Error('HttpDownloader is shutting down');
    }

    const clientJobId = task?.clientJobId || options.clientJobId || null;
    if (clientJobId && this.jobsByClientId.has(String(clientJobId))) {
      const existingByClient = this.jobsByClientId.get(String(clientJobId));
      if (existingByClient && existingByClient.status !== 'canceled') {
        return existingByClient;
      }
      this.jobsByClientId.delete(String(clientJobId));
    }

    if (task && task.id && this.jobs.has(task.id)) {
      const existing = this.jobs.get(task.id);
      if (['downloading', 'probing', 'verifying', 'publishing'].includes(existing.status)) {
        if (options.onProgress) existing.callbacks.onProgress = options.onProgress;
        if (options.onCompleted || options.onComplete) {
          existing.callbacks.onCompleted = options.onCompleted || options.onComplete;
        }
        if (options.onFailed || options.onError) {
          existing.callbacks.onFailed = options.onFailed || options.onError;
        }
        if (options.onPaused || options.onPause) {
          existing.callbacks.onPaused = options.onPaused || options.onPause;
        }
        if (options.onWorkSteal || options.onSplit) {
          existing.callbacks.onWorkSteal = options.onWorkSteal || options.onSplit;
        }
        if (options.onUpdate) existing.callbacks.onUpdate = options.onUpdate;
        return existing;
      }
      this.jobs.delete(task.id);
    }

    const effectivePolicy = String(task?.proxyPolicy || options.proxyPolicy || 'inherit').toLowerCase();
    const shouldInheritProxy =
      options.proxyUrl === undefined &&
      task?.proxyUrl === undefined &&
      effectivePolicy !== 'direct' &&
      effectivePolicy !== 'none';

    const job = new HttpDownloadJob(task, {
      ...options,
      maxConnectionsPerTask:
        options.maxConnectionsPerTask ?? task?.maxConnectionsPerTask ?? this.maxConnectionsPerTask,
      proxyUrl:
        options.proxyUrl !== undefined
          ? options.proxyUrl
          : shouldInheritProxy
          ? this.proxyUrl
          : undefined,
      globalBucket: this.globalBucket
    });

    // Bridge tasks are persisted in the store. Resume must build a fresh job
    // from that record (including the refreshed URL and headers).
    if (options.releaseOnStop) {
      const release = () => {
        if (this.jobs.get(job.id) === job) this.jobs.delete(job.id);
        const key = String(job.clientJobId);
        if (this.jobsByClientId.get(key) === job) this.jobsByClientId.delete(key);
        job._cleanupExternalSignal();
      };
      for (const event of ['paused', 'failed', 'completed']) job.once(event, release);
    }
    this.jobs.set(job.id, job);
    if (job.clientJobId) {
      this.jobsByClientId.set(String(job.clientJobId), job);
    }

    job.on('progress', (snap) => this.emit('download:progress', snap));
    job.on('update', (snap) => this.emit('download:updated', snap));
    job.on('worksteal', (splitInfo, snap) => this.emit('download:worksteal', splitInfo, snap));
    job.on('paused', (snap) => this.emit('download:paused', snap));
    job.on('completed', (res) => {
      this.emit('download:completed', res);
    });
    job.on('failed', (err, snap) => {
      this.emit('download:failed', err, snap);
    });
    job.on('canceled', (snap) => {
      if (this.jobs.get(job.id) === job) this.jobs.delete(job.id);
      if (job.clientJobId && this.jobsByClientId.get(String(job.clientJobId)) === job) {
        this.jobsByClientId.delete(String(job.clientJobId));
      }
      this.emit('download:canceled', snap);
    });

    return job;
  }

  startDownload(task, options = {}) {
    const job = this.createJob(task, options);
    job.start();
    return job;
  }

  start(task, options = {}) {
    return this.startDownload(task, options);
  }

  download(task, options = {}) {
    return this.startDownload(task, options);
  }

  getJob(id) {
    return this.jobs.get(id) || null;
  }

  getActiveJobs() {
    const list = [];
    for (const job of this.jobs.values()) {
      if (
        job.status === 'downloading' ||
        job.status === 'probing' ||
        job.status === 'verifying' ||
        job.status === 'publishing' ||
        job._runningPromise !== null ||
        job.fileHandle !== null
      ) {
        list.push(job);
      }
    }
    return list;
  }

  async pauseDownload(id) {
    const job = this.jobs.get(id);
    if (!job) return null;
    return job.pause();
  }

  pause(id) {
    return this.pauseDownload(id);
  }

  async pauseAllActive() {
    const active = this.getActiveJobs();
    const outcomes = await Promise.allSettled(active.map((j) => j.pause()));
    const errors = outcomes.filter((o) => o.status === 'rejected').map((o) => o.reason);
    if (errors.length > 0) {
      const err = new Error(
        `Failed to cleanly pause ${errors.length} active download(s): ${errors[0]?.message || errors[0]}`
      );
      err.errors = errors;
      throw err;
    }
    return active.length;
  }

  async pauseAll() {
    return this.pauseAllActive();
  }

  reset() {
    this._shuttingDown = false;
  }

  async shutdown() {
    this._shuttingDown = true;
    for (const key of Array.from(_activeProbesByClientId.keys())) {
      abortProbeByClientJobId(key);
    }
    await this.pauseAllActive();
    for (const job of this.jobs.values()) {
      job._destroyAgents();
      job._cleanupExternalSignal();
    }
    return true;
  }

  resumeDownload(idOrTask, options = {}) {
    if (this._shuttingDown) {
      throw new Error('HttpDownloader is shutting down');
    }
    const id = typeof idOrTask === 'string' ? idOrTask : idOrTask?.id;
    let job = id ? this.jobs.get(id) : null;
    if (!job && typeof idOrTask === 'object' && idOrTask !== null) {
      job = this.createJob(idOrTask, options);
    }
    if (!job) {
      throw new Error(`Download job not found for resume: ${id}`);
    }
    job.resume(options);
    return job;
  }

  resume(idOrTask, options = {}) {
    return this.resumeDownload(idOrTask, options);
  }

  async refreshDownloadUrl(idOrTask, newUrl, headers = null, refreshOptions = {}) {
    const id = typeof idOrTask === 'string' ? idOrTask : idOrTask?.id;
    let job = id ? this.jobs.get(id) : null;
    if (!job && typeof idOrTask === 'object' && idOrTask !== null) {
      job = this.createJob(idOrTask);
    }
    if (!job) {
      throw new Error(`Download job not found for URL refresh: ${id}`);
    }
    await job.refreshUrl(newUrl, headers, refreshOptions);
    return job;
  }

  refreshUrl(idOrTask, newUrl, headers = null, refreshOptions = {}) {
    return this.refreshDownloadUrl(idOrTask, newUrl, headers, refreshOptions);
  }

  async cancelDownload(id, options = {}) {
    const job = this.jobs.get(id);
    if (!job) return null;
    const res = await job.cancel(options);
    this.jobs.delete(id);
    if (job.clientJobId && this.jobsByClientId.get(String(job.clientJobId)) === job) {
      this.jobsByClientId.delete(String(job.clientJobId));
    }
    return res;
  }

  cancel(id, options = {}) {
    return this.cancelDownload(id, options);
  }

  computeFileSha256(filePath, signal = null) {
    return computeFileSha256(filePath, signal);
  }
}

const httpDownloader = new HttpDownloader();

module.exports = {
  DEFAULT_USER_AGENT,
  probeUrl,
  getCachedProbe,
  prewarmConnection,
  HttpDownloadJob,
  HttpDownloader,
  httpDownloader,
  TokenBucket,
  computeFileSha256,
  parseContentRange,
  parseRetryAfterMs,
  parseRetryAfterInfo,
  parseProxyUrl,
  getNormalizedOrigin,
  scopeHeadersForUrl,
  writeAllToFileHandle,
  normalizeHeaders,
  abortProbeByClientJobId
};
