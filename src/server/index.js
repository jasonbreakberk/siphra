'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const net = require('net');
const dns = require('dns');
const path = require('path');
const crypto = require('crypto');
const stream = require('stream');
const { URL } = require('url');
const { spawn, execFile, execFileSync } = require('child_process');

const portSetting = process.env.SIPHRA_PORT?.trim() || process.env.VOLTDM_PORT?.trim() || '45780';
const configuredPort = /^\+?\d+$/.test(portSetting) ? Number(portSetting) : NaN;
const DEFAULT_PORT = Number.isInteger(configuredPort) && configuredPort > 0 && configuredPort <= 65535 ? configuredPort : 45780;
const DEFAULT_HOST = '127.0.0.1';
const APP_VERSION = require('../../package.json').version;
const PROTOCOL_VERSION = '1.0';
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const UI_DIR = path.resolve(__dirname, '../ui');

const ALLOWED_PROXY_PROTOCOLS = new Set([
  'http:',
  'https:',
  'socks4:',
  'socks4a:',
  'socks5:',
  'socks5h:',
  'socks:'
]);
const ARCHIVE_EXTS = new Set(['zip', 'tar', 'tgz', 'tar.gz', 'tar.bz2', 'tar.xz']);
const MAX_BATCH_ITEMS = 500;
const MAX_WS_CLIENTS = 64;
const MAX_SSE_CLIENTS = 64;
const CLIENT_BUFFER_LIMIT_BYTES = 2 * 1024 * 1024; // 2 MiB slow-client threshold
const CLIENT_HARD_DROP_BYTES = 4 * 1024 * 1024;
const MAX_PAIRING_CODES = 20;
const PAIRING_CODE_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const SHARE_TTL_MS = 10 * 60 * 1000;

const HEADER_CTRL_RE = /[\x00-\x1f\x7f]/;
const SENSITIVE_HEADER_KEYS = new Set([
  'cookie',
  'authorization',
  'proxy-authorization',
  'proxyauthorization'
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};

const DIRECT_FILE_EXT_RE = /\.(zip|rar|7z|tar|gz|bz2|xz|zst|iso|dmg|img|exe|msi|msix|appx|deb|rpm|apk|jar|pdf|docx?|xlsx?|pptx?|txt|csv|mp3|wav|flac|aac|ogg|m4a|opus|jpg|jpeg|png|gif|webp|svg|avif|mp4|mkv|webm|avi|mov|flv)$/i;

function getProjectPaths(settings = {}) {
  const extensionsDir = path.join(PROJECT_ROOT, 'extensions');
  const distDir = path.join(extensionsDir, 'dist');
  const siphraXpi = path.join(distDir, 'siphra-firefox-zen.xpi');
  const legacyXpi = path.join(distDir, 'voltdm-firefox-zen.xpi');
  const signedXpiPath = fs.existsSync(siphraXpi) || !fs.existsSync(legacyXpi) ? siphraXpi : legacyXpi;
  const chromiumDir = path.join(extensionsDir, 'chromium');
  const siphraZip = path.join(distDir, 'siphra-chromium.zip');
  const legacyZip = path.join(distDir, 'voltdm-chromium.zip');
  const chromiumZipPath = fs.existsSync(siphraZip) || !fs.existsSync(legacyZip) ? siphraZip : legacyZip;
  const firefoxZenDir = path.join(extensionsDir, 'firefox-zen');
  const releaseDir = path.join(PROJECT_ROOT, 'release');
  const baseDownloadDir = settings.baseDownloadDir ? path.resolve(settings.baseDownloadDir) : '';
  return {
    projectRoot: PROJECT_ROOT,
    extensionsDir,
    distDir,
    signedXpiPath,
    signedXpiExists: fs.existsSync(signedXpiPath),
    firefoxZenDir,
    chromiumDir,
    chromiumZipPath,
    releaseDir,
    baseDownloadDir
  };
}

function getPublicProjectPaths(settings = {}) {
  const paths = getProjectPaths(settings);
  const rel = (targetPath) => {
    const r = path.relative(PROJECT_ROOT, targetPath);
    return r || '.';
  };
  return {
    extensionsDir: rel(paths.extensionsDir),
    distDir: rel(paths.distDir),
    signedXpiPath: rel(paths.signedXpiPath),
    signedXpiExists: paths.signedXpiExists,
    firefoxZenDir: rel(paths.firefoxZenDir),
    chromiumDir: rel(paths.chromiumDir),
    chromiumZipPath: rel(paths.chromiumZipPath),
    releaseDir: rel(paths.releaseDir),
    baseDownloadDir: paths.baseDownloadDir
  };
}

function isPathInsideOrEqual(candidate, parentDir) {
  if (!candidate || !parentDir) return false;
  const resolvedCandidate = path.resolve(candidate);
  const resolvedParent = path.resolve(parentDir);
  if (process.platform === 'win32') {
    const c = resolvedCandidate.toLowerCase();
    const p = resolvedParent.toLowerCase();
    return c === p || c.startsWith(p + path.win32.sep);
  }
  return resolvedCandidate === resolvedParent || resolvedCandidate.startsWith(resolvedParent + path.sep);
}

function resolveSafeProjectOpenPath(body = {}, settings = {}, categorizer = null) {
  const paths = getProjectPaths(settings);
  const targetKey = typeof body.target === 'string' ? body.target.trim() : '';
  const rawPath = typeof body.path === 'string' ? body.path.trim() : '';

  let chosen = null;
  if (targetKey && Object.prototype.hasOwnProperty.call(paths, targetKey)) {
    const val = paths[targetKey];
    if (typeof val === 'string' && val) chosen = path.resolve(val);
  } else if (rawPath) {
    const resolved = path.resolve(rawPath);
    const allowedRoots = [
      paths.extensionsDir,
      paths.releaseDir,
      paths.baseDownloadDir,
      paths.projectRoot
    ].filter(Boolean);
    if (allowedRoots.some((root) => isPathInsideOrEqual(resolved, root))) {
      chosen = resolved;
    }
  }

  if (chosen && categorizer && typeof categorizer.isReparseOrSymlinkSync === 'function') {
    if (categorizer.isReparseOrSymlinkSync(chosen)) {
      return null;
    }
  }
  return chosen;
}

const WIN_AUTOSTART_REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const WIN_AUTOSTART_VALUE_NAME = 'Siphra';

function canManageWindowsAutostart(activeStore) {
  if (process.platform !== 'win32') return false;
  if (process.env.SIPHRA_SKIP_AUTOSTART === '1') return false;
  const defaultDataDir = path.resolve(PROJECT_ROOT, 'data');
  const activeDataDir = activeStore && activeStore.dataDir ? path.resolve(activeStore.dataDir) : defaultDataDir;
  return activeDataDir.toLowerCase() === defaultDataDir.toLowerCase();
}

function resolveWindowsAutostartCommand() {
  const exePath = path.join(PROJECT_ROOT, 'Siphra.exe');
  if (fs.existsSync(exePath)) {
    return `"${exePath}" --minimized`;
  }
  const vbsPath = path.join(PROJECT_ROOT, 'Siphra-Silent.vbs');
  if (fs.existsSync(vbsPath)) {
    return `wscript.exe "${vbsPath}"`;
  }
  return null;
}

function getWindowsAutostartStatus(activeStore) {
  if (!canManageWindowsAutostart(activeStore)) return null;
  try {
    const out = execFileSync(
      'reg.exe',
      ['query', WIN_AUTOSTART_REG_KEY],
      { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const actual = out.match(/^\s*Siphra\s+REG_SZ\s+(.+)$/im)?.[1]?.trim();
    return Boolean(actual && actual === resolveWindowsAutostartCommand());
  } catch {
    return null;
  }
}

function applyWindowsAutostart(enabled, activeStore) {
  if (!canManageWindowsAutostart(activeStore)) return false;
  try {
    const command = resolveWindowsAutostartCommand();
    if (enabled && !command) return false;
    if (enabled) {
      execFileSync(
        'reg.exe',
        ['add', WIN_AUTOSTART_REG_KEY, '/v', WIN_AUTOSTART_VALUE_NAME, '/t', 'REG_SZ', '/d', command, '/f'],
        { windowsHide: true, stdio: 'ignore' }
      );
    } else {
      try {
        execFileSync(
          'reg.exe',
          ['delete', WIN_AUTOSTART_REG_KEY, '/v', WIN_AUTOSTART_VALUE_NAME, '/f'],
          { windowsHide: true, stdio: 'ignore' }
        );
      } catch {
        // already absent
      }
    }
    if (getWindowsAutostartStatus(activeStore) !== enabled) return false;
    for (const legacyName of ['Strata', 'VoltDM']) {
      try {
        execFileSync('reg.exe', ['delete', WIN_AUTOSTART_REG_KEY, '/v', legacyName, '/f'],
          { windowsHide: true, stdio: 'ignore' });
      } catch { /* absent legacy entry */ }
    }
    return true;
  } catch {
    return false;
  }
}

function isLoopbackListenHost(host) {
  if (typeof host !== 'string') return false;
  const h = host.trim().toLowerCase();
  return h === '127.0.0.1' || h === '::1' || h === 'localhost';
}

function isValidLoopbackHostHeader(hostHeader, activePort) {
  if (!hostHeader || typeof hostHeader !== 'string' || Array.isArray(hostHeader)) return false;
  const trimmed = hostHeader.trim();
  if (!trimmed || /[\s@/?#\\]/.test(trimmed)) return false;
  const match = trimmed.match(/^(127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?$/i);
  if (!match) return false;
  const portStr = match[2];
  const expectedPort = Number(activePort);
  if (Number.isFinite(expectedPort) && expectedPort > 0) {
    if (portStr !== undefined) {
      const p = Number(portStr);
      if (!Number.isInteger(p) || p !== expectedPort) return false;
    } else if (expectedPort !== 80) {
      return false;
    }
  }
  return true;
}

function isTrustedExtensionOrigin(origin) {
  return typeof origin === 'string' && /^(moz-extension|chrome-extension|extension):\/\/[a-z0-9._-]+$/i.test(origin.trim());
}

function isStrictAutoPairExtensionOrigin(origin) {
  return typeof origin === 'string' && /^(chrome-extension|moz-extension):\/\/[a-z0-9-]+$/i.test(origin.trim());
}

function isLoopbackRemoteAddress(remoteAddress) {
  if (!remoteAddress || typeof remoteAddress !== 'string') return false;
  const addr = remoteAddress.trim().toLowerCase();
  return (
    addr === '127.0.0.1' ||
    addr === '::1' ||
    addr === '::ffff:127.0.0.1' ||
    addr.startsWith('127.')
  );
}

function isTrustedLocalUiOrigin(origin, activePort) {
  if (typeof origin !== 'string' || !origin.trim()) return false;
  try {
    const parsed = new URL(origin.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]' && host !== '::1') {
      return false;
    }
    const portNum = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);
    return portNum === Number(activePort);
  } catch {
    return false;
  }
}

function isTrustedCorsOrigin(origin, activePort) {
  return isTrustedExtensionOrigin(origin) || isTrustedLocalUiOrigin(origin, activePort);
}

function isUntrustedRequestSource(req, activePort, { checkReferer = false } = {}) {
  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (!origin || !isTrustedCorsOrigin(origin, activePort)) {
      return true;
    }
  }
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (
    secFetchSite === 'cross-site' &&
    !isTrustedExtensionOrigin(origin || '') &&
    !isTrustedLocalUiOrigin(origin || '', activePort)
  ) {
    return true;
  }
  if (checkReferer && req.headers.referer) {
    const ref = String(req.headers.referer);
    if (/^https?:\/\//i.test(ref) && !isTrustedLocalUiOrigin(ref, activePort)) {
      return true;
    }
  }
  return false;
}

function isValidApiToken(provided, expected) {
  if (!expected || typeof expected !== 'string') return false;
  if (!provided || typeof provided !== 'string') return false;
  const a = Buffer.from(provided.trim(), 'utf8');
  const b = Buffer.from(expected.trim(), 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

function parseCookiesHeader(cookieHeader) {
  const map = new Map();
  if (!cookieHeader || typeof cookieHeader !== 'string') return map;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) map.set(k, v);
  }
  return map;
}

/**
 * Applies strict origin-locked CORS and Private Network Access (PNA) headers so only
 * Zen Browser, Chromium extensions, and the local desktop UI can communicate with Siphra.
 */
function applyCorsHeaders(req, res, activePort = DEFAULT_PORT) {
  const origin = req.headers.origin;
  if (origin && isTrustedCorsOrigin(origin, activePort)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  const baseAllowed =
    'Content-Type, Authorization, X-Siphra-Client, X-Siphra-Token, X-Siphra-Pairing-Code, X-Siphra-Client-Instance, X-VoltDM-Client, X-VoltDM-Token, X-VoltDM-Pairing-Code, X-VoltDM-Client-Instance, Access-Control-Request-Private-Network';
  const reqHeaders = req.headers['access-control-request-headers'];
  res.setHeader(
    'Access-Control-Allow-Headers',
    reqHeaders && origin && isTrustedCorsOrigin(origin, activePort) ? `${baseAllowed}, ${reqHeaders}` : baseAllowed
  );
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

function sendJson(req, res, statusCode, payload, activePort = DEFAULT_PORT) {
  applyCorsHeaders(req, res, activePort);
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function parseJsonBody(req, maxBytes = 5 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error('İstek gövdesi çok büyük');
        err.statusCode = 413;
        req.destroy(err);
        fail(err);
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        const err = new Error('Geçersiz JSON gövdesi');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', (err) => fail(err));
  });
}

function isValidHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  if (HEADER_CTRL_RE.test(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function getUrlOrigin(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    return new URL(rawUrl.trim()).origin;
  } catch {
    return null;
  }
}

function assertValidHeaderScalar(val, fieldName = 'header') {
  if (val === undefined || val === null || val === '') return '';
  if (Array.isArray(val) || typeof val === 'object') {
    const err = new Error(`Geçersiz ${fieldName} başlığı: dizi veya nesne kabul edilmez`);
    err.statusCode = 400;
    err.code = 'ERR_INVALID_HEADER';
    throw err;
  }
  const str = String(val);
  if (HEADER_CTRL_RE.test(str)) {
    const err = new Error(`Geçersiz ${fieldName} başlığı: kontrol veya satır sonu karakteri içeremez`);
    err.statusCode = 400;
    err.code = 'ERR_INVALID_HEADER';
    throw err;
  }
  return str;
}

function normalizeRequestHeaders(body = {}, options = {}) {
  const raw = body.headers && typeof body.headers === 'object' ? body.headers : {};
  if (Array.isArray(body.headers)) {
    const err = new Error('Geçersiz headers alanı: dizi kabul edilmez');
    err.statusCode = 400;
    err.code = 'ERR_INVALID_HEADER';
    throw err;
  }

  for (const [k, v] of Object.entries(raw)) {
    assertValidHeaderScalar(k, 'header name');
    assertValidHeaderScalar(v, k);
  }

  const referer = assertValidHeaderScalar(
    body.referer ?? raw.referer ?? raw.Referer ?? body.pageUrl ?? '',
    'Referer'
  );
  const cookie = assertValidHeaderScalar(
    body.cookie ?? raw.cookie ?? raw.Cookie ?? '',
    'Cookie'
  );
  const userAgent = assertValidHeaderScalar(
    body.userAgent ?? raw.userAgent ?? raw['user-agent'] ?? raw['User-Agent'] ?? '',
    'User-Agent'
  );
  const origin = assertValidHeaderScalar(
    body.origin ?? raw.origin ?? raw.Origin ?? '',
    'Origin'
  );
  const authorization = assertValidHeaderScalar(
    body.authorization ?? raw.authorization ?? raw.Authorization ?? '',
    'Authorization'
  );

  const out = {};
  if (referer) out.referer = referer;
  if (cookie) out.cookie = cookie;
  if (userAgent) out.userAgent = userAgent;
  if (origin) out.origin = origin;
  if (authorization) out.authorization = authorization;

  const targetOrigin = options.targetUrl ? getUrlOrigin(options.targetUrl) : null;
  const declaredOrigin = body.headersOrigin || body.cookieOrigin || body.headerOrigin || null;
  if (targetOrigin && declaredOrigin) {
    const normDeclared = getUrlOrigin(declaredOrigin) || String(declaredOrigin).trim();
    if (normDeclared && normDeclared !== targetOrigin) {
      delete out.cookie;
      delete out.authorization;
    }
  }

  return out;
}

function stripSensitiveOriginHeaders(headers = {}) {
  if (!headers || typeof headers !== 'object') return {};
  const copy = {};
  for (const [k, v] of Object.entries(headers)) {
    if (!SENSITIVE_HEADER_KEYS.has(k.toLowerCase())) {
      copy[k] = v;
    }
  }
  return copy;
}

function sanitizeHeadersForPublicView(headers) {
  if (!headers || typeof headers !== 'object') return {};
  return stripSensitiveOriginHeaders(headers);
}

function redactProxyUrl(rawProxy) {
  if (!rawProxy || typeof rawProxy !== 'string') return '';
  const trimmed = rawProxy.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      parsed.username = '';
      parsed.password = '';
    }
    return parsed.toString();
  } catch {
    return trimmed.replace(/^([a-z0-9+.-]+:\/\/)[^/@]+@/i, '$1');
  }
}

function validateProxyUrlStrict(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { valid: true, normalized: '', error: null };
  }
  if (Array.isArray(raw) || typeof raw !== 'string') {
    return { valid: false, normalized: '', error: 'Geçersiz proxyUrl tipi' };
  }
  const trimmed = raw.trim();
  if (HEADER_CTRL_RE.test(trimmed) || /\s/.test(trimmed)) {
    return { valid: false, normalized: '', error: 'proxyUrl boşluk veya kontrol karakteri içeremez' };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      normalized: '',
      error: 'Geçersiz proxy URL formatı. Örnek: http://127.0.0.1:8080 veya socks5://127.0.0.1:1080'
    };
  }
  const proto = parsed.protocol.toLowerCase();
  if (!ALLOWED_PROXY_PROTOCOLS.has(proto)) {
    return {
      valid: false,
      normalized: '',
      error: `Desteklenmeyen proxy şeması (${proto}). İzin verilenler: http://, https://, socks4://, socks4a://, socks5://, socks5h://`
    };
  }
  if (!parsed.hostname) {
    return { valid: false, normalized: '', error: 'Proxy adresi (hostname) boş olamaz' };
  }
  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return { valid: false, normalized: '', error: 'Proxy portu 1-65535 arasında olmalıdır' };
    }
  }
  return { valid: true, normalized: trimmed, error: null };
}

function isValidProxyUrl(raw) {
  return validateProxyUrlStrict(raw).valid;
}

function parseIpv4Parts(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return null;
  return nums;
}

function isPrivateOrSpecialIpv4(ip) {
  const nums = parseIpv4Parts(ip);
  if (!nums) return false;
  const [a, b] = nums;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // Link-local / metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && nums[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isPrivateOrSpecialIp(rawIp) {
  if (!rawIp || typeof rawIp !== 'string') return true;
  let ip = rawIp.trim().replace(/^\[|\]$/g, '');
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);
  const lower = ip.toLowerCase();

  if (net.isIPv4(lower)) {
    return isPrivateOrSpecialIpv4(lower);
  }

  if (net.isIPv6(lower)) {
    if (lower === '::' || lower === '::1') return true;
    const mappedV4 = lower.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
    if (mappedV4) return isPrivateOrSpecialIpv4(mappedV4[1]);
    const mappedHex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrSpecialIpv4(v4);
    }
    if (/^(fc|fd)[0-9a-f]{2}:/.test(lower)) return true; // fc00::/7 ULA
    if (/^fe[89ab][0-9a-f]:/.test(lower)) return true; // fe80::/10 link-local
    if (/^ff[0-9a-f]{2}:/.test(lower)) return true; // multicast
    if (/^::0*$/.test(lower)) return true;
    return false;
  }

  return true;
}

const _publicDnsCache = new Map();
const PUBLIC_DNS_CACHE_TTL_MS = 30 * 1000;

async function assertPublicNetworkTarget(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    const err = new Error('Geçersiz URL');
    err.statusCode = 400;
    throw err;
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    const err = new Error('Özel ağ veya yerel hedef adresine otomatik erişim engellendi');
    err.statusCode = 403;
    err.code = 'ERR_SSRF_BLOCKED';
    throw err;
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrSpecialIp(hostname)) {
      const err = new Error(`Özel ağ/loopback IP adresine otomatik erişim engellendi: ${hostname}`);
      err.statusCode = 403;
      err.code = 'ERR_SSRF_BLOCKED';
      throw err;
    }
    return;
  }

  const cachedDns = _publicDnsCache.get(hostname);
  if (cachedDns && Date.now() - cachedDns.ts < PUBLIC_DNS_CACHE_TTL_MS) {
    return;
  }

  let records;
  try {
    records = await dns.promises.lookup(hostname, { all: true });
  } catch (dnsErr) {
    const err = new Error(`DNS çözümlemesi başarısız: ${hostname} (${dnsErr.message})`);
    err.statusCode = 502;
    throw err;
  }

  if (!Array.isArray(records) || records.length === 0) {
    const err = new Error(`DNS kaydı bulunamadı: ${hostname}`);
    err.statusCode = 502;
    throw err;
  }

  for (const rec of records) {
    if (isPrivateOrSpecialIp(rec.address)) {
      const err = new Error(`Özel ağ IP çözümlemesi engellendi (${hostname} -> ${rec.address})`);
      err.statusCode = 403;
      err.code = 'ERR_SSRF_BLOCKED';
      throw err;
    }
  }

  if (_publicDnsCache.size >= 256) {
    const oldest = _publicDnsCache.keys().next().value;
    if (oldest) _publicDnsCache.delete(oldest);
  }
  _publicDnsCache.set(hostname, { ts: Date.now() });
}

/**
 * Expands IDM wildcard ranges like https://example.com/[01-05]/file-[10-1].zip or [a-c]
 * with strict Cartesian budget enforcement (maxItems).
 */
function expandWildcardPattern(pattern, maxItems = MAX_BATCH_ITEMS) {
  if (!pattern || typeof pattern !== 'string') return [];
  const trimmed = pattern.trim();
  if (!trimmed) return [];

  const tokenRe = /\[(?:(\d+)-(\d+)|([a-zA-Z])-([a-zA-Z]))\]/g;
  const tokens = [];
  let m;
  while ((m = tokenRe.exec(trimmed)) !== null) {
    if (m[1] !== undefined) {
      const startStr = m[1];
      const endStr = m[2];
      const start = parseInt(startStr, 10);
      const end = parseInt(endStr, 10);
      const count = Math.abs(end - start) + 1;
      const shouldPad =
        (startStr.length > 1 && startStr.startsWith('0')) ||
        (endStr.length > 1 && endStr.startsWith('0'));
      const width = shouldPad ? Math.max(startStr.length, endStr.length) : 0;
      const step = start <= end ? 1 : -1;
      tokens.push({
        index: m.index,
        length: m[0].length,
        kind: 'num',
        start,
        step,
        width,
        count
      });
    } else {
      const startCode = m[3].charCodeAt(0);
      const endCode = m[4].charCodeAt(0);
      const count = Math.abs(endCode - startCode) + 1;
      const step = startCode <= endCode ? 1 : -1;
      tokens.push({
        index: m.index,
        length: m[0].length,
        kind: 'alpha',
        startCode,
        step,
        count
      });
    }
  }

  if (tokens.length === 0) {
    return [trimmed];
  }

  let product = 1;
  for (const t of tokens) {
    product *= t.count;
    if (product > maxItems) {
      const err = new Error(`Joker genişletme bütçesi aşıldı (${product} > ${maxItems})`);
      err.statusCode = 400;
      err.code = 'ERR_BATCH_BUDGET';
      err.maxItems = maxItems;
      err.totalExpanded = product;
      throw err;
    }
  }

  let acc = [''];
  let cursor = 0;
  for (const t of tokens) {
    const literal = trimmed.slice(cursor, t.index);
    const nextAcc = [];
    for (const prefix of acc) {
      for (let i = 0; i < t.count; i++) {
        let val;
        if (t.kind === 'num') {
          const rawNum = String(t.start + i * t.step);
          val = t.width > 0 ? rawNum.padStart(t.width, '0') : rawNum;
        } else {
          val = String.fromCharCode(t.startCode + i * t.step);
        }
        nextAcc.push(prefix + literal + val);
      }
    }
    acc = nextAcc;
    cursor = t.index + t.length;
  }

  const tail = trimmed.slice(cursor);
  return acc.map((item) => item + tail);
}

function expandAndValidateBatch({ urls = [], pattern = '', maxItems = MAX_BATCH_ITEMS } = {}) {
  const rawInputs = [];
  if (typeof pattern === 'string' && pattern.trim()) {
    rawInputs.push(pattern.trim());
  }
  if (Array.isArray(urls)) {
    for (const item of urls) {
      if (typeof item === 'string' && item.trim()) {
        rawInputs.push(item.trim());
      } else if (item !== undefined && item !== null && String(item).trim()) {
        rawInputs.push(item);
      }
    }
  } else if (typeof urls === 'string' && urls.trim()) {
    for (const line of urls.split(/\r?\n/)) {
      if (line.trim()) rawInputs.push(line.trim());
    }
  }

  const valid = [];
  const invalidItems = [];
  const seen = new Set();
  let totalExpanded = 0;

  for (const entry of rawInputs) {
    if (typeof entry !== 'string') {
      invalidItems.push({ input: String(entry), reason: 'URL metin olmalıdır' });
      continue;
    }

    let expanded;
    try {
      const remaining = Math.max(0, maxItems - totalExpanded);
      expanded = expandWildcardPattern(entry, Math.min(maxItems, Math.max(1, remaining)));
    } catch (err) {
      if (err.code === 'ERR_BATCH_BUDGET') {
        err.partialUrls = valid;
        err.invalidItems = invalidItems;
        throw err;
      }
      invalidItems.push({ input: entry, reason: err.message });
      continue;
    }

    totalExpanded += expanded.length;
    if (totalExpanded > maxItems) {
      const err = new Error(`Toplu istek sınırı aşıldı (${totalExpanded} > ${maxItems})`);
      err.statusCode = 400;
      err.code = 'ERR_BATCH_BUDGET';
      err.maxItems = maxItems;
      err.totalExpanded = totalExpanded;
      err.partialUrls = valid;
      err.invalidItems = invalidItems;
      throw err;
    }

    for (const candidate of expanded) {
      const clean = candidate.trim();
      if (!isValidHttpUrl(clean)) {
        invalidItems.push({ input: clean, reason: 'Geçerli bir HTTP/HTTPS URL değil' });
        continue;
      }
      if (!seen.has(clean)) {
        seen.add(clean);
        valid.push(clean);
      }
    }
  }

  return {
    urls: valid,
    validCount: valid.length,
    totalExpanded,
    invalidItems,
    maxItems,
    truncated: false
  };
}

/**
 * Extracts and categorizes HTTP/HTTPS links from HTML, raw text, or URL lists (LinkGrabber).
 */
function extractLinksFromInput(body = {}, settings = {}, categorizer = null) {
  const candidates = [];
  const baseHref = isValidHttpUrl(body.pageUrl) ? body.pageUrl.trim() : null;

  const pushCandidate = (raw) => {
    if (!raw || typeof raw !== 'string') return;
    let cleaned = raw.trim().replace(/^[<("']+|[>),.;"']+$/g, '');
    if (!cleaned) return;
    if (baseHref && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleaned) && !cleaned.startsWith('#') && !cleaned.startsWith('javascript:')) {
      try {
        cleaned = new URL(cleaned, baseHref).toString();
      } catch {
        return;
      }
    }
    if (isValidHttpUrl(cleaned)) {
      candidates.push(cleaned);
    }
  };

  if (Array.isArray(body.urls)) {
    for (const u of body.urls) pushCandidate(u);
  }
  if (typeof body.html === 'string' && body.html) {
    const attrRe = /(?:href|src|data-src|data-url)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;
    let match;
    while ((match = attrRe.exec(body.html)) !== null) {
      pushCandidate(match[1] || match[2] || match[3]);
    }
    const plainInHtmlRe = /https?:\/\/[^\s<>"'`)\]]+/gi;
    while ((match = plainInHtmlRe.exec(body.html)) !== null) {
      pushCandidate(match[0]);
    }
  }
  if (typeof body.text === 'string' && body.text) {
    const plainRe = /https?:\/\/[^\s<>"'`)\]]+/gi;
    let match;
    while ((match = plainRe.exec(body.text)) !== null) {
      pushCandidate(match[0]);
    }
  }

  const seen = new Set();
  const links = [];
  for (const url of candidates) {
    if (seen.has(url)) continue;
    seen.add(url);
    if (links.length >= MAX_BATCH_ITEMS) break;

    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      continue;
    }
    const rawName = path.posix.basename(parsed.pathname || '') || parsed.hostname;
    let filename = rawName;
    try {
      filename = decodeURIComponent(rawName);
    } catch {}

    let catMeta = null;
    if (categorizer && typeof categorizer.categorize === 'function') {
      catMeta = categorizer.categorize({
        url,
        filename,
        categories: settings.categories,
        customCategoryRules: settings.customCategoryRules
      });
    } else if (categorizer && typeof categorizer.detectCategory === 'function') {
      catMeta = categorizer.detectCategory(
        filename,
        '',
        null,
        false,
        settings.categories,
        url,
        settings.customCategoryRules
      );
    }

    const extMatch = filename.match(/\.([a-zA-Z0-9]{1,12})$/);
    const extension = extMatch ? extMatch[1].toLowerCase() : '';

    links.push({
      url,
      filename,
      extension,
      domain: parsed.hostname.toLowerCase(),
      category: catMeta?.folder || 'Other',
      categoryId: catMeta?.id || 'other',
      tag: catMeta?.tag || ''
    });
  }

  const filter = body.filter && typeof body.filter === 'object' ? body.filter : {};
  let filtered = links;
  if (filter.category && String(filter.category).toLowerCase() !== 'all') {
    const target = String(filter.category).trim().toLowerCase();
    filtered = filtered.filter(
      (l) => l.category.toLowerCase() === target || l.categoryId.toLowerCase() === target
    );
  }
  if (Array.isArray(filter.extensions) && filter.extensions.length > 0) {
    const extSet = new Set(filter.extensions.map((e) => String(e).trim().replace(/^\./, '').toLowerCase()).filter(Boolean));
    filtered = filtered.filter((l) => extSet.has(l.extension));
  } else if (typeof filter.extensions === 'string' && filter.extensions.trim()) {
    const extSet = new Set(
      filter.extensions.split(/[,\s;]+/).map((e) => e.trim().replace(/^\./, '').toLowerCase()).filter(Boolean)
    );
    if (extSet.size > 0) {
      filtered = filtered.filter((l) => extSet.has(l.extension));
    }
  }
  if (typeof filter.domain === 'string' && filter.domain.trim()) {
    const d = filter.domain.trim().toLowerCase();
    filtered = filtered.filter((l) => l.domain === d || l.domain.endsWith(`.${d}`));
  }
  if (typeof filter.search === 'string' && filter.search.trim()) {
    const q = filter.search.trim().toLowerCase();
    filtered = filtered.filter(
      (l) =>
        l.url.toLowerCase().includes(q) ||
        l.filename.toLowerCase().includes(q) ||
        l.domain.includes(q)
    );
  }

  return filtered;
}

/**
 * Encodes an RFC 6455 WebSocket frame (unmasked server-to-client).
 */
function encodeWsFrame(opcode, payloadInput) {
  const payload = Buffer.isBuffer(payloadInput)
    ? payloadInput
    : Buffer.from(String(payloadInput || ''), 'utf8');
  const len = payload.length;
  let header;

  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  return Buffer.concat([header, payload]);
}

function encodeWsCloseFrame(code = 1000, reason = '') {
  const reasonBuf = Buffer.from(String(reason || ''), 'utf8');
  const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
  payload.writeUInt16BE(code, 0);
  reasonBuf.copy(payload, 2);
  return encodeWsFrame(0x8, payload);
}

/**
 * Decodes incoming RFC 6455 frames from a client socket buffer.
 */
function consumeWsFrames(buffer, onFrame) {
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const byte1 = buffer[offset];
    const byte2 = buffer[offset + 1];
    const opcode = byte1 & 0x0f;
    const masked = (byte2 & 0x80) !== 0;
    let payloadLen = byte2 & 0x7f;
    let cursor = offset + 2;

    if (payloadLen === 126) {
      if (cursor + 2 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > buffer.length) break;
      const bigLen = buffer.readBigUInt64BE(cursor);
      if (bigLen > 16n * 1024n * 1024n) {
        throw new Error('WebSocket frame payload too large');
      }
      payloadLen = Number(bigLen);
      cursor += 8;
    }

    if (opcode >= 0x8 && payloadLen > 125) {
      throw new Error('WebSocket control frame payload exceeds 125 bytes');
    }

    if (payloadLen > 16 * 1024 * 1024) {
      throw new Error('WebSocket frame payload too large');
    }

    const maskLen = masked ? 4 : 0;
    if (cursor + maskLen + payloadLen > buffer.length) break;

    let payload;
    if (masked) {
      const mask = buffer.subarray(cursor, cursor + 4);
      cursor += 4;
      payload = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = buffer[cursor + i] ^ mask[i % 4];
      }
    } else {
      payload = buffer.subarray(cursor, cursor + payloadLen);
    }

    offset = cursor + payloadLen;
    onFrame({ opcode, payload });
  }
  return buffer.subarray(offset);
}

function serveStaticUi(req, res, pathname, activePort) {
  applyCorsHeaders(req, res, activePort);
  let relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  try {
    relPath = decodeURIComponent(relPath);
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Geçersiz dosya yolu' }));
    return;
  }
  const fullPath = path.resolve(UI_DIR, relPath);

  if (fullPath !== UI_DIR && !fullPath.startsWith(UI_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.stat(fullPath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Dosya bulunamadı' }));
      return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=60'
    });
    fs.createReadStream(fullPath).pipe(res);
  });
}

function launchDetached(command, args, extraOpts = {}) {
  return new Promise((resolve, reject) => {
    try {
      const child = spawn(command, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        ...extraOpts
      });
      child.once('error', reject);
      child.unref();
      resolve();
    } catch (err) {
      reject(err);
    }
  });
}

function formatWinExplorerPath(targetPath) {
  return path.win32.resolve(String(targetPath || '')).replace(/"/g, '');
}

async function openInWindowsExplorer(targetPath, { selectFile = false } = {}) {
  const clean = formatWinExplorerPath(targetPath);
  if (process.platform === 'win32') {
    const arg = selectFile ? `/select,"${clean}"` : `"${clean}"`;
    return launchDetached('explorer.exe', [arg], { windowsVerbatimArguments: true });
  }
  return launchDetached('xdg-open', [clean]);
}

function fallbackFilenameFromUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const base = path.basename(parsed.pathname || '');
    return base || 'download.bin';
  } catch {
    return 'download.bin';
  }
}

function extractYouTubeVideoId(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtu.be') {
      const id = parsed.pathname.replace(/^\/+/, '').split('/')[0];
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
      const v = parsed.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const m = parsed.pathname.match(/^\/(?:shorts|live|embed)\/([a-zA-Z0-9_-]{11})/);
      if (m) return m[1];
    }
  } catch {}
  return null;
}

async function fetchSponsorBlockSummary(videoId, timeoutMs = 700) {
  if (!videoId) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `https://sponsor.ajay.app/api/skipSegments?videoID=${encodeURIComponent(videoId)}&categories=${encodeURIComponent('["sponsor","selfpromo"]')}`;
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) return [];
    const arr = await resp.json();
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((item) => Array.isArray(item.segment) && item.segment.length === 2)
      .map((item) => ({
        start: Number(item.segment[0]),
        end: Number(item.segment[1]),
        category: String(item.category || 'sponsor')
      }))
      .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function normalizeClipTimeInput(val) {
  if (val === undefined || val === null || val === '') return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  const str = String(val).trim();
  if (!str) return null;
  if (/^\d+(?:\.\d+)?$/.test(str)) {
    const num = Number(str);
    return Number.isFinite(num) && num >= 0 ? num : null;
  }
  if (/^\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?$/.test(str)) {
    return str;
  }
  return null;
}

function parseClipSeconds(val) {
  if (val === undefined || val === null || val === '') return null;
  if (typeof val === 'number') return Number.isFinite(val) && val >= 0 ? val : null;
  const str = String(val).trim();
  if (!str) return null;
  if (/^\d+(?:\.\d+)?$/.test(str)) return Number(str);
  const parts = str.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function getArchiveExt(filePath) {
  if (!filePath) return '';
  const lower = path.basename(String(filePath)).toLowerCase();
  for (const ext of ARCHIVE_EXTS) {
    if (lower.endsWith(`.${ext}`)) return ext;
  }
  return '';
}

function selectLanInterface(preferredIp = '') {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const [name, list] of Object.entries(ifaces || {})) {
    if (!Array.isArray(list)) continue;
    for (const info of list) {
      if (!info || info.family !== 'IPv4' || info.internal) continue;
      const addr = info.address;
      if (!addr || addr.startsWith('169.254.')) continue;
      let score = 0;
      if (addr.startsWith('192.168.')) score += 30;
      else if (addr.startsWith('10.')) score += 20;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(addr)) score += 15;
      if (/wi-?fi|wlan|ethernet/i.test(name)) score += 10;
      if (/vethernet|wsl|hyper-v|vmware|virtualbox|loopback|tailscale|zerotier|docker|utun|tap|tun/i.test(name)) {
        score -= 100;
      }
      candidates.push({ ip: addr, interfaceName: name, score });
    }
  }

  if (preferredIp && typeof preferredIp === 'string') {
    const clean = preferredIp.trim();
    if (clean === '127.0.0.1') {
      return { ip: '127.0.0.1', interfaceName: 'loopback' };
    }
    const exact = candidates.find((c) => c.ip === clean);
    if (!exact) {
      const err = new Error(`Seçilen ağ arayüzü bulunamadı: ${clean}`);
      err.statusCode = 400;
      throw err;
    }
    return exact;
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0] || { ip: '127.0.0.1', interfaceName: 'loopback' };
}

function mapArchiveErrorStatus(err) {
  const code = err?.code || '';
  if (code === 'ERR_ZIP_SLIP' || code === 'ERR_SYMLINK_TARGET') return 403;
  if (code === 'ERR_ARCHIVE_BUDGET') return 413;
  if (code === 'ERR_ARCHIVE_COLLISION') return 409;
  if (code === 'ERR_ARCHIVE_CRC' || code === 'ERR_ARCHIVE_CORRUPT') return 422;
  if (code === 'ENOENT') return 404;
  return err?.statusCode || 400;
}

function isWithinScheduleWindowLocal(scheduler = {}, now = Date.now()) {
  if (!scheduler || !scheduler.enabled) return true;
  const parseHm = (str) => {
    const m = String(str || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 60 + min;
  };
  const startMin = parseHm(scheduler.startTime);
  const endMin = parseHm(scheduler.endTime);
  if (startMin === null || endMin === null || startMin === endMin) return true;
  const d = new Date(now);
  const curMin = d.getHours() * 60 + d.getMinutes();
  if (startMin < endMin) {
    return curMin >= startMin && curMin < endMin;
  }
  return curMin >= startMin || curMin < endMin;
}

function parseValidatorFromProbe(probe) {
  if (!probe || typeof probe !== 'object') return null;
  const etag = probe.etag || null;
  const lastModified = probe.lastModified || null;
  const totalBytes = Number.isFinite(probe.totalBytes) ? probe.totalBytes : null;
  if (!etag && !lastModified && totalBytes === null) return null;
  return { etag, lastModified, totalBytes };
}

/**
 * Creates the Siphra HTTP + WebSocket + SSE bridge server.
 */
function executePowerAction(action, run = execFile) {
  if (process.env.VOLTDM_DISABLE_POWER_ACTIONS || process.env.NODE_TEST_CONTEXT || process.platform !== 'win32') return;
  const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const done = err => { if (err) console.error('Power action failed:', err.message); };
  if (action === 'shutdown') {
    run(path.join(system, 'shutdown.exe'), ['/s', '/t', '0'], { windowsHide: true }, done);
  } else if (action === 'sleep') {
    run(path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command',
        'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState("Suspend",$false,$false)'],
      { windowsHide: true }, done);
  }
}

function parseVersion(tag) {
  const match = typeof tag === 'string' && /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(tag);
  if (!match) return null;
  const pre = match[4]?.split('.') || [];
  if (pre.some(id => /^0\d+$/.test(id))) return null;
  return { core: match.slice(1, 4), pre };
}

function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) throw new TypeError('Invalid semantic version');
  function compareId(x, y) {
    if (x === y) return 0;
    const numeric = /^\d+$/;
    if (numeric.test(x) !== numeric.test(y)) return numeric.test(x) ? -1 : 1;
    if (numeric.test(x) && x.length !== y.length) return x.length < y.length ? -1 : 1;
    return x < y ? -1 : 1;
  }
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return compareId(a.core[i], b.core[i]);
  }
  if (!a.pre.length || !b.pre.length) return Math.sign(b.pre.length - a.pre.length);
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    if (a.pre[i] !== b.pre[i]) return compareId(a.pre[i], b.pre[i]);
  }
  return Math.sign(a.pre.length - b.pre.length);
}

function createUpdateChecker(fetchReleases) {
  let cached;
  let expires = 0;
  let pending;
  async function load() {
    try {
      const response = await fetchReleases('https://api.github.com/repos/jasonbreakberk/siphra/releases', {
        headers: { 'User-Agent': 'Siphra/' + APP_VERSION },
        signal: AbortSignal.timeout(8000)
      });
      if (!response.ok) throw new Error('GitHub HTTP ' + response.status);
      const releases = await response.json();
      const release = Array.isArray(releases) && releases
        .filter(item => !item?.draft && parseVersion(item?.tag_name))
        .sort((a, b) => compareVersions(b.tag_name, a.tag_name))[0];
      if (!release) throw new Error('No valid Siphra release found');
      const latest = release.tag_name.replace(/^v/, '');
      cached = {
        ok: true, current: APP_VERSION, latest,
        updateAvailable: compareVersions(latest, APP_VERSION) > 0,
        releaseUrl: 'https://github.com/jasonbreakberk/siphra/releases/tag/' + release.tag_name,
        publishedAt: release.published_at || null,
        prerelease: Boolean(release.prerelease || parseVersion(latest).pre.length)
      };
      expires = Date.now() + 15 * 60 * 1000;
      return cached;
    } catch (err) {
      return { ok: false, current: APP_VERSION, error: err.message || 'GitHub unavailable' };
    }
  }
  return force => {
    if (!force && Date.now() < expires) return cached;
    pending ??= load().finally(() => { pending = null; });
    return pending;
  };
}

function createVoltServer(options = {}) {
  const checkAppUpdate = createUpdateChecker(options.fetchReleases || fetch);
  const categorizer = options.categorizer || require('../engine/categorizer');
  const storeModule = require('../engine/store');
  const store = options.store || (options.dataDir ? storeModule.createStore(options.dataDir) : storeModule.store);
  const httpEngine = options.httpDownloader || require('../engine/httpDownloader');
  const httpManager = httpEngine?.httpDownloader || httpEngine;
  if (httpManager) {
    if (typeof httpManager.reset === 'function') {
      httpManager.reset();
    } else if ('_shuttingDown' in httpManager) {
      httpManager._shuttingDown = false;
    }
  }
  const mediaEngine = options.mediaEngine || require('../engine/mediaEngine');
  let _diagnosticsMod = options.diagnostics || null;
  function getDiagnosticsModule() {
    if (!_diagnosticsMod) _diagnosticsMod = require('../engine/diagnostics');
    return _diagnosticsMod;
  }
  const _rawDiagLogs = [];
  const diagnosticsLogBuffer = {
    push(level, source, message, meta) {
      if (_rawDiagLogs.length >= 200) _rawDiagLogs.shift();
      const entry = { ts: new Date().toISOString(), level: String(level || 'info'), source: String(source || 'app'), message: String(message || '') };
      if (meta !== undefined) entry.meta = meta;
      _rawDiagLogs.push(entry);
    },
    getRecent(limit = 200) {
      return _rawDiagLogs.slice(-Math.max(0, Number(limit) || 0));
    },
    clear() {
      _rawDiagLogs.length = 0;
    }
  };
  const serverStartedAt = Date.now();
  diagnosticsLogBuffer.push('info', 'server', `Siphra v${APP_VERSION} server created`);
  // HTTP and media consume one shared bandwidth budget.
  if (httpManager?.globalBucket) mediaEngine.setGlobalBucket?.(httpManager.globalBucket);
  const requireAuth = options.requireAuth !== false;
  const instanceId = store.instanceId || options.instanceId || crypto.randomUUID();

  const wsClients = new Map(); // socket -> { role, tokenFingerprint, dropCount }
  const sseClients = new Map(); // res -> { role, tokenFingerprint, dropCount }
  const activeSessions = new Map(); // sid -> { role, tokenFingerprint, createdAt, expiresAt }
  const pairingCodes = new Map(); // code -> { createdAt, expiresAt }
  const pairAttemptState = { count: 0, resetAt: 0 };
  const autoPairAttemptState = { count: 0, resetAt: 0 };
  const pairedClients = new Map(); // clientId -> { clientId, tokenHash, origin, browser, extensionName, extensionVersion, pairingMethod, createdAt, lastSeenAt }
  const pairedClientsPath = path.join(
    store.dataDir || options.dataDir || path.join(PROJECT_ROOT, 'data'),
    'paired-clients.json'
  );
  let lastPairedClientsSaveTs = 0;
  let pairingRevision = 0;
  const revokedClients = new Set();

  function loadPairedClientsSync() {
    try {
      if (!fs.existsSync(pairedClientsPath)) return;
      const raw = fs.readFileSync(pairedClientsPath, 'utf8');
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed?.clients) ? parsed.clients : (Array.isArray(parsed) ? parsed : []);
      pairingRevision = Number(parsed?.revision) || 0;
      for (const id of parsed?.revokedClients || []) revokedClients.add(id);
      pairedClients.clear();
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        if (!item.clientId || !item.tokenHash || item.revoked) continue;
        pairedClients.set(String(item.clientId), {
          clientId: String(item.clientId),
          tokenHash: String(item.tokenHash),
          origin: String(item.origin || ''),
          browser: String(item.browser || 'extension'),
          extensionName: String(item.extensionName || 'Siphra'),
          extensionVersion: String(item.extensionVersion || ''),
          pairingMethod: item.pairingMethod === 'manual' ? 'manual' : 'auto',
          createdAt: Number(item.createdAt) || Date.now(),
          lastSeenAt: Number(item.lastSeenAt) || Date.now()
        });
      }
    } catch {
      // ignore corrupt or missing file; fresh registry starts empty
    }
  }

  let pairedClientsSaveTimer = null;
  let pairedClientsDirty = false;

  function schedulePairedClientsSave() {
    pairedClientsDirty = true;
    if (pairedClientsSaveTimer) return;
    const now = Date.now();
    const waitMs = Math.max(250, 15000 - (now - lastPairedClientsSaveTs));
    pairedClientsSaveTimer = setTimeout(() => {
      pairedClientsSaveTimer = null;
      if (!pairedClientsDirty) return;
      // Single synchronous commit path: never queue a stale heartbeat snapshot.
      try { savePairedClientsSync(true); } catch { schedulePairedClientsSave(); }
    }, waitMs);
    if (typeof pairedClientsSaveTimer.unref === 'function') {
      pairedClientsSaveTimer.unref();
    }
  }

  function savePairedClientsSync(force = false) {
    if (!force) {
      schedulePairedClientsSave();
      return;
    }
    if (pairedClientsSaveTimer) {
      clearTimeout(pairedClientsSaveTimer);
      pairedClientsSaveTimer = null;
    }
    pairedClientsDirty = false;
    const now = Date.now();
    lastPairedClientsSaveTs = now;
    const tmp = `${pairedClientsPath}.${process.pid}.${now}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.mkdirSync(path.dirname(pairedClientsPath), { recursive: true });
      const payload = JSON.stringify(
        {
          version: 2,
          revision: pairingRevision + 1,
          revokedClients: [...revokedClients],
          updatedAt: now,
          clients: Array.from(pairedClients.values())
        },
        null,
        2
      );
      const fd = fs.openSync(tmp, 'w', 0o600);
      try {
        fs.writeFileSync(fd, payload, 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      let renamed = false;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          fs.renameSync(tmp, pairedClientsPath);
          pairingRevision++;
          renamed = true;
          break;
        } catch (renameErr) {
          if (
            attempt < 3 &&
            renameErr &&
            (renameErr.code === 'EPERM' || renameErr.code === 'EBUSY' || renameErr.code === 'EACCES')
          ) {
            const until = Date.now() + 15 * (attempt + 1);
            while (Date.now() < until) { /* brief Windows lock backoff */ }
            continue;
          }
          throw renameErr;
        }
      }
      if (!renamed && fs.existsSync(tmp)) {
        try { fs.unlinkSync(tmp); } catch {}
      }
    } finally {
      if (fs.existsSync(tmp)) {
        try { fs.unlinkSync(tmp); } catch {}
      }
    }
  }

  function formatBrowserLabel(browser) {
    if (browser === 'firefox-zen') return 'Zen / Firefox';
    if (browser === 'chromium') return 'Chromium';
    return 'Tarayıcı Eklentisi';
  }

  function issuePairedClientToken({
    clientInstanceId = '',
    origin = '',
    browser = 'extension',
    extensionName = 'Siphra',
    extensionVersion = '',
    pairingMethod = 'auto'
  } = {}) {
    const now = Date.now();
    const cleanInstance = String(clientInstanceId || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 96);
    const cleanOrigin = String(origin || '').trim().slice(0, 200);
    // Browser-enforced Origin scheme takes precedence over client-supplied browser string
    const cleanBrowser = cleanOrigin.startsWith('moz-extension://')
      ? 'firefox-zen'
      : cleanOrigin.startsWith('chrome-extension://')
        ? 'chromium'
        : browser === 'firefox-zen' || browser === 'chromium'
          ? browser
          : 'extension';

    const clientId = cleanInstance
      ? `${cleanBrowser}:${cleanInstance}`
      : `${cleanBrowser}:${crypto.randomBytes(12).toString('hex')}`;

    if (pairingMethod !== 'manual' && revokedClients.has(clientId)) {
      throw Object.assign(new Error('Eşleşme kaldırıldı. Manuel kod ile yeniden eşleştirin.'), {
        statusCode: 403, autoPairDisabled: true, revoked: true
      });
    }
    const previousClients = new Map(pairedClients);
    const existing = pairedClients.get(clientId);
    if (existing && existing.origin && cleanOrigin && existing.origin !== cleanOrigin) {
      const err = new Error('İstemci kimliği farklı bir uzantı kaynağına ait');
      err.statusCode = 403;
      throw err;
    }

    // Cap total paired clients to 64 (evict oldest by lastSeenAt)
    while (pairedClients.size >= 64 && !pairedClients.has(clientId)) {
      let oldestId = null;
      let oldestTs = Infinity;
      for (const [id, rec] of pairedClients.entries()) {
        if ((rec.lastSeenAt || 0) < oldestTs) {
          oldestTs = rec.lastSeenAt || 0;
          oldestId = id;
        }
      }
      if (oldestId) pairedClients.delete(oldestId);
      else break;
    }

    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = sha256Hex(token);
    const prevTokenHash = existing?.tokenHash || null;
    const record = {
      clientId,
      tokenHash,
      origin: cleanOrigin || existing?.origin || '',
      browser: cleanBrowser,
      extensionName: String(extensionName || existing?.extensionName || 'Siphra').slice(0, 80),
      extensionVersion: String(extensionVersion || existing?.extensionVersion || '').slice(0, 32),
      pairingMethod: pairingMethod === 'manual' ? 'manual' : 'auto',
      createdAt: existing?.createdAt || now,
      lastSeenAt: now
    };
    pairedClients.set(clientId, record);
    const wasRevoked = revokedClients.delete(clientId);
    try {
      savePairedClientsSync(true);
    } catch (err) {
      pairedClients.clear();
      for (const [id, client] of previousClients) pairedClients.set(id, client);
      if (wasRevoked) revokedClients.add(clientId);
      throw err;
    }
    if (prevTokenHash && prevTokenHash !== tokenHash) {
      revokeCredentialsByScope('extension', prevTokenHash);
    }
    return { token, record };
  }

  const RECENTLY_ACTIVE_WINDOW_MS = 5 * 60 * 1000;

  function listPublicPairedClients(now = Date.now()) {
    return Array.from(pairedClients.values())
      .map((c) => ({
        clientId: c.clientId,
        origin: c.origin,
        browser: c.browser,
        browserLabel: formatBrowserLabel(c.browser),
        extensionName: c.extensionName,
        extensionVersion: c.extensionVersion,
        pairingMethod: c.pairingMethod,
        createdAt: c.createdAt,
        lastSeenAt: c.lastSeenAt,
        recentlyActive: Boolean(c.lastSeenAt && now - c.lastSeenAt <= RECENTLY_ACTIVE_WINDOW_MS)
      }))
      .sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0));
  }

  function buildPairedClientsSummary(now = Date.now()) {
    const clients = listPublicPairedClients(now);
    const byBrowser = {
      'firefox-zen': { count: 0, activeCount: 0, lastSeenAt: null },
      chromium: { count: 0, activeCount: 0, lastSeenAt: null }
    };
    let activeCount = 0;
    for (const c of clients) {
      if (c.recentlyActive) activeCount += 1;
      const bucket = byBrowser[c.browser];
      if (bucket) {
        bucket.count += 1;
        if (c.recentlyActive) bucket.activeCount += 1;
        if (!bucket.lastSeenAt || (c.lastSeenAt && c.lastSeenAt > bucket.lastSeenAt)) {
          bucket.lastSeenAt = c.lastSeenAt || null;
        }
      }
    }
    return {
      count: clients.length,
      activeCount,
      byBrowser,
      clients
    };
  }

  function getAdminExtensionInstallPaths(settings = {}) {
    const paths = getProjectPaths(settings);
    return {
      firefoxZenDir: paths.firefoxZenDir,
      firefoxZenManifestPath: path.join(paths.firefoxZenDir, 'manifest.json'),
      signedXpiPath: paths.signedXpiPath,
      signedXpiExists: paths.signedXpiExists,
      chromiumDir: paths.chromiumDir,
      chromiumManifestPath: path.join(paths.chromiumDir, 'manifest.json'),
      chromiumZipPath: paths.chromiumZipPath,
      chromiumZipExists: fs.existsSync(paths.chromiumZipPath)
    };
  }

  function revokePairedClient(clientId) {
    const rec = pairedClients.get(clientId);
    if (!rec) return false;
    pairedClients.delete(clientId);
    revokedClients.add(clientId);
    try {
      savePairedClientsSync(true);
    } catch (err) {
      pairedClients.set(clientId, rec);
      revokedClients.delete(clientId);
      throw err;
    }
    revokeCredentialsByScope('extension', rec.tokenHash);
    return true;
  }

  loadPairedClientsSync();

  const activeJobs = new Map();
  const activeShares = new Map();
  const inFlightShares = new Map();
  const inFlightRefreshes = new Map();
  const inFlightBridgeJobs = new Map(); // clientJobId -> { taskId, status, promise, controller, canceled, clientId }
  const recentBridgeJobs = new Map();
  const pendingConfirmations = new Map();
  const confirmationTtlMs = 10 * 60 * 1000;

  function pruneConfirmations() {
    const cutoff = Date.now() - confirmationTtlMs;
    for (const [id, entry] of pendingConfirmations) {
      if (!entry.confirming && entry.item.createdAt <= cutoff) pendingConfirmations.delete(id);
    }
  }

  function pendingForJob(key) {
    pruneConfirmations();
    for (const entry of pendingConfirmations.values()) {
      if (entry.key === key) return entry.item;
    }
    return null;
  }

  function publicLocation(value) {
    if (!isValidHttpUrl(value)) return '';
    const url = new URL(value);
    // Signed query strings and embedded credentials stay in the private request.
    return url.origin + url.pathname;
  }

  function requestConfirmation(body, auth, key, resolved, headers) {
    pruneConfirmations();
    if (pendingConfirmations.size >= 32) {
      throw Object.assign(new Error('İndirme onay listesi dolu'), { statusCode: 429 });
    }
    const size = Number(body.fileSize);
    const mime = typeof body.mimeType === 'string' ? body.mimeType.split(';')[0].trim() : '';
    const item = {
      id: crypto.randomUUID(),
      url: publicLocation(body.url),
      filename: resolved.filename,
      totalSize: Number.isSafeInteger(size) && size > 0 ? size : null,
      mimeType: /^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime : '',
      category: resolved.category,
      saveDir: resolved.dirPath,
      savePath: resolved.savePath,
      referer: publicLocation(headers.referer || body.tabUrl),
      createdAt: Date.now()
    };
    pendingConfirmations.set(item.id, { item, body, auth, key, confirming: false });
    broadcast('pending_download', item);
    return { ok: true, pending: true, pendingId: item.id, item };
  }

  function cancelConfirmation(id) {
    pendingConfirmations.delete(id);
    broadcast('pending_download_resolved', { id, action: 'cancel' });
  }

  async function confirmDownload(entry, edits) {
    const { item, body, auth } = entry;
    const { mode } = edits;
    const invalid = ['filename', 'category', 'saveDir', 'savePath'].some(
      field => edits[field] != null && typeof edits[field] !== 'string'
    );
    if (invalid || !['start', 'later'].includes(mode)) {
      throw Object.assign(new Error('Geçersiz indirme onayı'), { statusCode: 400 });
    }
    const filename = path.basename(edits.filename?.trim() || item.filename);
    const category = edits.category?.trim() || item.category;
    const dir = edits.saveDir?.trim();
    const fullPath = edits.savePath?.trim();
    // An unchanged preview path must not mask a filename or category edit.
    let savePath = '';
    if (fullPath && fullPath !== item.savePath) savePath = fullPath;
    else if ((dir && dir !== item.saveDir) || category === item.category) {
      savePath = path.join(dir || item.saveDir, filename);
    }

    entry.confirming = true;
    try {
      const task = await enqueueDownload({
        ...body,
        pageUrl: body.pageUrl || body.tabUrl || '',
        filename,
        category: category === item.category ? body.category : category,
        autoStart: mode !== 'later',
        paused: mode === 'later',
        status: mode === 'later' ? 'paused' : 'queued'
      }, { auth, confirmation: item, savePath });
      pendingConfirmations.delete(item.id);
      broadcast('pending_download_resolved', { id: item.id, action: mode, taskId: task.id });
      return task;
    } finally {
      entry.confirming = false;
    }
  }

  function bridgeKey(auth, clientJobId) {
    return JSON.stringify([auth.role, auth.clientId || null, clientJobId]);
  }
  function pruneBridgeJobs(now = Date.now()) {
    for (const [key, job] of recentBridgeJobs) {
      if (job.expiresAt <= now) recentBridgeJobs.delete(key);
    }
  }

  function handoffResult(task) {
    const accepted = Boolean(task?.id && !['failed', 'canceled', 'expired_url'].includes(task.status));
    return {
      accepted,
      status: accepted ? 'persisted' : task?.status === 'canceled' ? 'canceled' : 'failed',
      download: accepted ? sanitizeTaskForClient(task) : null
    };
  }
  // Keep IDs instead of retaining copies of every task and its segments.
  const batchHistory = new Map();
  function rememberBatch(id, payload) {
    if (!id) return;
    batchHistory.set(id, { ...payload, downloads: payload.downloads.map(task => task.id) });
    if (batchHistory.size > 200) batchHistory.delete(batchHistory.keys().next().value);
  }
  const lastProgressEmit = new Map();
  const windowAutoPausedIds = new Set();

  let lockAcquired = false;
  let initialized = false;
  let initPromise = null;
  let _shuttingDown = false;
  let shutdownPromise = null;
  let _pauseAllInProgress = false;
  let _schedulerPausedWindow = false;
  let fallbackExtensionToken = crypto.randomBytes(24).toString('hex');
  const envAdminToken =
    (typeof process.env.SIPHRA_API_TOKEN === 'string' && process.env.SIPHRA_API_TOKEN.trim().length >= 16
      ? process.env.SIPHRA_API_TOKEN.trim()
      : '') ||
    (typeof process.env.VOLTDM_API_TOKEN === 'string' && process.env.VOLTDM_API_TOKEN.trim().length >= 16
      ? process.env.VOLTDM_API_TOKEN.trim()
      : '');
  let runtimeEnvAdminToken =
    typeof options.apiToken === 'string' && options.apiToken.trim().length >= 16
      ? options.apiToken.trim()
      : envAdminToken;

  function getActivePort() {
    try {
      const addr = server.address();
      if (addr && typeof addr === 'object' && addr.port) return addr.port;
    } catch {}
    return options.port !== undefined ? Number(options.port) : DEFAULT_PORT;
  }

  function getRawSettings() {
    if (typeof store.getRawSettings === 'function') {
      return store.getRawSettings();
    }
    if (store.settings && typeof store.settings === 'object') {
      return { ...store.settings };
    }
    return store.getSettings();
  }

  function getAdminToken() {
    if (runtimeEnvAdminToken) return runtimeEnvAdminToken;
    if (typeof store.getAdminToken === 'function') {
      const t = store.getAdminToken();
      if (t) return t;
    }
    const raw = getRawSettings();
    return raw.apiToken || '';
  }

  function getExtensionToken() {
    if (typeof store.getExtensionToken === 'function') {
      const t = store.getExtensionToken();
      if (t && t !== getAdminToken()) return t;
    }
    const raw = getRawSettings();
    if (raw.extensionToken && raw.extensionToken !== getAdminToken()) {
      return raw.extensionToken;
    }
    return fallbackExtensionToken;
  }

  function sanitizeSettingsForClient(inputSettings = null) {
    let base =
      typeof store.getPublicSettings === 'function'
        ? store.getPublicSettings()
        : (inputSettings ? { ...inputSettings } : { ...getRawSettings() });
    base = { ...base };
    delete base.apiToken;
    delete base.extensionToken;
    if (typeof base.proxyUrl === 'string' && base.proxyUrl) {
      base.proxyUrl = redactProxyUrl(base.proxyUrl);
    }
    return base;
  }

  function sanitizeTaskForClient(task) {
    if (!task || typeof task !== 'object') return task;
    let base = typeof store.getPublicTask === 'function' ? store.getPublicTask(task) : { ...task };
    base = { ...base };
    // Show the running cap without overwriting the user's requested count on resume.
    const active = activeJobs.get(task.id);
    if (active?.type === 'http' && active.job?.connections) base.connections = active.job.connections;
    base.headers = sanitizeHeadersForPublicView(base.headers);
    if (typeof base.proxyUrl === 'string' && base.proxyUrl) {
      base.proxyUrl = redactProxyUrl(base.proxyUrl);
    }
    if (base.proxy && typeof base.proxy === 'object') {
      base.proxy = { ...base.proxy };
      delete base.proxy.password;
      delete base.proxy.pass;
      delete base.proxy.auth;
      if (typeof base.proxy.url === 'string') {
        base.proxy.url = redactProxyUrl(base.proxy.url);
      }
    }
    delete base.runtimeSecrets;
    return base;
  }

  function getTaskWithSecrets(id) {
    if (!id) return null;
    if (typeof store.getDownloadWithSecrets === 'function') {
      return store.getDownloadWithSecrets(id);
    }
    const task = store.getDownload(id);
    if (!task) return null;
    if (typeof store.getTaskSecrets === 'function') {
      const sec = store.getTaskSecrets(id);
      if (sec && typeof sec === 'object') {
        return {
          ...task,
          headers: { ...(task.headers || {}), ...(sec.headers || {}) },
          proxyUrl: sec.proxyUrl !== undefined ? sec.proxyUrl : task.proxyUrl,
          proxy: sec.proxy !== undefined ? sec.proxy : task.proxy
        };
      }
    }
    return task;
  }

  function getAllPublicDownloads(filter = {}) {
    if (typeof store.getPublicDownloads === 'function') {
      return store.getPublicDownloads(filter).map(sanitizeTaskForClient);
    }
    return store.getAllDownloads(filter).map(sanitizeTaskForClient);
  }

  function getPublicDownloadById(id) {
    if (!id) return null;
    if (typeof store.getPublicDownload === 'function') {
      const t = store.getPublicDownload(id);
      return t ? sanitizeTaskForClient(t) : null;
    }
    const t = store.getDownload(id);
    return t ? sanitizeTaskForClient(t) : null;
  }

  function isExtensionOwnedTask(task, auth = null) {
    if (!task) return false;
    const isExtTask =
      task.clientRole === 'extension' ||
      Boolean(task.clientJobId) ||
      String(task.source || '').startsWith('extension') ||
      task.source === 'browser-intercept';
    if (!isExtTask) return false;
    const ownerClientId = task.clientId;
    if (auth?.role === 'extension' && (!ownerClientId || ownerClientId !== auth.clientId)) {
      return false;
    }
    return true;
  }

  function authenticateFromToken(candidateToken) {
    if (!candidateToken || typeof candidateToken !== 'string') return null;
    const trimmed = candidateToken.trim();
    if (!trimmed) return null;
    const adminTok = getAdminToken();
    const extTok = getExtensionToken();
    if (isValidApiToken(trimmed, adminTok)) {
      return {
        authenticated: true,
        role: 'admin',
        tokenFingerprint: sha256Hex(adminTok),
        method: 'token'
      };
    }
    // Per-client isolated extension tokens (SHA-256 hash + timing-safe comparison)
    const candidateHash = sha256Hex(trimmed);
    for (const rec of pairedClients.values()) {
      if (rec.tokenHash && isValidApiToken(candidateHash, rec.tokenHash)) {
        rec.lastSeenAt = Date.now();
        savePairedClientsSync(false);
        return {
          authenticated: true,
          role: 'extension',
          clientId: rec.clientId,
          browser: rec.browser,
          tokenFingerprint: rec.tokenHash,
          method: 'client-token'
        };
      }
    }
    if (isValidApiToken(trimmed, extTok)) {
      return {
        authenticated: true,
        role: 'extension',
        tokenFingerprint: sha256Hex(extTok),
        method: 'token'
      };
    }
    return null;
  }

  function authenticateRequest(req, parsedUrl, { allowWsSubprotocol = false } = {}) {
    if (parsedUrl && parsedUrl.searchParams.has('token')) {
      return { authenticated: false, role: null, queryTokenRejected: true };
    }

    const headerToken = req.headers['x-siphra-token'] || req.headers['x-voltdm-token'];
    if (typeof headerToken === 'string' && headerToken.trim()) {
      const match = authenticateFromToken(headerToken);
      if (match) return match;
      return { authenticated: false, role: null };
    }

    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string') {
      const m = authHeader.match(/^Bearer\s+(.+)$/i);
      if (m) {
        const match = authenticateFromToken(m[1]);
        if (match) return match;
        return { authenticated: false, role: null };
      }
    }

    if (allowWsSubprotocol && req.headers['sec-websocket-protocol']) {
      const rawProtos = String(req.headers['sec-websocket-protocol']).split(',').map((s) => s.trim());
      for (const proto of rawProtos) {
        let extracted = '';
        if (proto.startsWith('siphra-token.')) extracted = proto.slice('siphra-token.'.length);
        else if (proto.startsWith('voltdm-token.')) extracted = proto.slice('voltdm-token.'.length);
        else if (proto.startsWith('bearer.')) extracted = proto.slice('bearer.'.length);
        if (extracted) {
          const match = authenticateFromToken(extracted);
          if (match) {
            return {
              ...match,
              method: 'ws-subprotocol',
              acceptedSubprotocol: rawProtos.includes('siphra-v1')
                ? 'siphra-v1'
                : (rawProtos.includes('voltdm-v1') ? 'voltdm-v1' : null)
            };
          }
        }
      }
    }

    const cookies = parseCookiesHeader(req.headers.cookie);
    const sid = cookies.get('siphra_session') || cookies.get('voltdm_session');
    if (sid && activeSessions.has(sid)) {
      const sess = activeSessions.get(sid);
      if (sess.expiresAt > Date.now()) {
        if (sess.role === 'admin' && sess.tokenFingerprint === sha256Hex(getAdminToken())) {
          return {
            authenticated: true,
            role: 'admin',
            tokenFingerprint: sess.tokenFingerprint,
            sessionId: sid,
            method: 'cookie'
          };
        }
        if (sess.role === 'extension') {
          for (const rec of pairedClients.values()) {
            if (rec.tokenHash && sess.tokenFingerprint === rec.tokenHash) {
              rec.lastSeenAt = Date.now();
              savePairedClientsSync(false);
              return {
                authenticated: true,
                role: 'extension',
                clientId: rec.clientId,
                browser: rec.browser,
                tokenFingerprint: sess.tokenFingerprint,
                sessionId: sid,
                method: 'cookie'
              };
            }
          }
          if (sess.tokenFingerprint === sha256Hex(getExtensionToken())) {
            return {
              authenticated: true,
              role: 'extension',
              tokenFingerprint: sess.tokenFingerprint,
              sessionId: sid,
              method: 'cookie'
            };
          }
        }
      }
      activeSessions.delete(sid);
    }

    return { authenticated: false, role: null };
  }

  function revokeCredentialsByScope(scope = 'all', onlyTokenFingerprint = null) {
    const revokeAdmin = scope === 'all' || scope === 'admin';
    const revokeExt = scope === 'all' || scope === 'extension';
    const matchesTarget = (meta) => {
      if (!meta) return false;
      if (onlyTokenFingerprint) {
        return meta.tokenFingerprint === onlyTokenFingerprint;
      }
      return (revokeAdmin && meta.role === 'admin') || (revokeExt && meta.role === 'extension');
    };

    for (const [sid, sess] of activeSessions.entries()) {
      if (matchesTarget(sess)) {
        activeSessions.delete(sid);
      }
    }

    const closeFrame = encodeWsCloseFrame(4001, 'Token rotated');
    for (const [socket, meta] of wsClients.entries()) {
      if (matchesTarget(meta)) {
        wsClients.delete(socket);
        try {
          if (!socket.destroyed && socket.writable) {
            socket.write(closeFrame);
          }
          socket.end();
          const destroyTimer = setTimeout(() => {
            try {
              if (!socket.destroyed) socket.destroy();
            } catch {}
          }, 150);
          destroyTimer.unref?.();
        } catch {}
      }
    }

    for (const [res, meta] of sseClients.entries()) {
      if (matchesTarget(meta)) {
        sseClients.delete(res);
        try {
          if (!res.destroyed && !res.writableEnded) {
            res.write('event: auth_revoked\ndata: {"reason":"token_rotated"}\n\n');
            res.end();
          }
        } catch {}
      }
    }
  }

  function isExtensionRouteAllowed(method, pathname) {
    if (method === 'GET' && pathname === '/api/health') return true;
    if (method === 'GET' && (pathname === '/api/pair/status' || pathname === '/api/bridge/pair/status')) return true;
    if (method === 'GET' && pathname === '/api/stats/summary') return true;
    if (
      method === 'POST' &&
      (pathname === '/api/probe' ||
        pathname === '/api/media/probe' ||
        pathname === '/api/prewarm' ||
        pathname === '/api/media/prewarm')
    ) {
      return true;
    }
    if (
      method === 'POST' &&
      (pathname === '/api/downloads' ||
        pathname === '/api/ext/download' ||
        pathname === '/api/tasks' ||
        pathname === '/api/media/download')
    ) {
      return true;
    }
    if (/^\/api\/bridge\/job\/[^/]+(?:\/cancel)?$/.test(pathname)) {
      return method === 'GET' || method === 'DELETE' || method === 'POST';
    }
    if (method === 'GET' && /^\/api\/(?:downloads|tasks)\/([^/]+)$/.test(pathname)) {
      const slug = pathname.split('/').pop();
      if (slug === 'batch' || slug === 'pause-all' || slug === 'resume-all' || slug === 'clear-completed') {
        return false;
      }
      return true;
    }
    if (pathname === '/api/ext/sniffed' && (method === 'POST' || method === 'GET' || method === 'DELETE')) {
      return true;
    }
    return false;
  }

  function hasOtherTasksForSavePath(savePath, excludeTaskId) {
    if (!savePath) return false;
    const norm = path.resolve(savePath).toLowerCase();
    for (const t of store.getAllDownloads()) {
      if (!t || t.id === excludeTaskId || !t.savePath) continue;
      if (t.status === 'canceled') continue;
      if (path.resolve(t.savePath).toLowerCase() === norm) return true;
    }
    return false;
  }

  async function cleanupTaskSidecars(task) {
    if (!task || !task.id) return;
    // Delegate media-specific temp cleanup to mediaEngine when available
    if (typeof mediaEngine.cleanupTaskTempFiles === 'function') {
      await Promise.resolve(mediaEngine.cleanupTaskTempFiles(task)).catch(() => {});
    }
    // Only delete strictly task-id scoped sidecars; NEVER unlink unowned shared/neighboring files
    const files = new Set();
    if (task.savePath && /^[\w.-]+$/.test(task.id)) {
      files.add(`${task.savePath}.part.${task.id}.voltdm`);
      files.add(`${task.savePath}.part.${task.id}.voltdm.json`);
    }
    for (const f of files) {
      if (f && fs.existsSync(f)) {
        await fs.promises.unlink(f).catch(() => {});
      }
    }
  }

  function verifyTaskOwnedFileOnDisk(task) {
    if (!task || !task.savePath) return false;
    if (typeof store.verifyTaskFileOwnership === 'function') {
      try {
        return Boolean(store.verifyTaskFileOwnership(task));
      } catch {
        return false;
      }
    }
    if (task.fileCreatedByTask !== true) return false;
    if (!(Number(task.downloadedBytes) > 0 || Number(task.bytesWritten) > 0)) return false;
    try {
      if (typeof categorizer.isReparseOrSymlinkSync === 'function' && categorizer.isReparseOrSymlinkSync(task.savePath)) {
        return false;
      }
      const stat = fs.lstatSync(task.savePath);
      if (!stat.isFile() || stat.isSymbolicLink()) return false;
      const fp = task.fileFingerprint || task.fileMeta || null;
      if (fp && typeof fp === 'object') {
        if (fp.ino && stat.ino && Number(fp.ino) !== Number(stat.ino)) return false;
        if (fp.size !== undefined && Number(fp.size) !== Number(stat.size)) return false;
        if (fp.mtimeMs && Math.abs(Number(fp.mtimeMs) - Number(stat.mtimeMs)) > 2000) return false;
      } else if (task.status === 'completed') {
        const expectedSize = Number(task.bytesWritten || task.downloadedBytes || 0);
        if (expectedSize > 0 && stat.size !== expectedSize) {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  async function stopShareInstance(shareInstance, taskId = null) {
    if (!shareInstance) return false;
    if (taskId && activeShares.get(taskId) === shareInstance) {
      activeShares.delete(taskId);
    } else if (!taskId) {
      for (const [id, entry] of activeShares.entries()) {
        if (entry === shareInstance) {
          activeShares.delete(id);
          break;
        }
      }
    }
    if (shareInstance.timer) {
      clearTimeout(shareInstance.timer);
      shareInstance.timer = null;
    }
    await new Promise((resolve) => {
      try {
        if (!shareInstance.server.listening) return resolve();
        shareInstance.server.close(() => resolve());
        shareInstance.server.closeAllConnections?.();
      } catch {
        resolve();
      }
    });
    return true;
  }

  async function stopShare(downloadId) {
    const share = activeShares.get(downloadId);
    if (!share) return false;
    return stopShareInstance(share, downloadId);
  }

  function assertSafeShareFileSync(filePath) {
    if (typeof categorizer.isReparseOrSymlinkSync === 'function' && categorizer.isReparseOrSymlinkSync(filePath)) {
      const err = new Error('Sembolik bağ (symlink) veya reparse point paylaşılamaz');
      err.code = 'ERR_SYMLINK_TARGET';
      err.statusCode = 403;
      throw err;
    }
    const lstat = fs.lstatSync(filePath);
    if (lstat.isSymbolicLink() || !lstat.isFile()) {
      const err = new Error('Yalnızca normal dosyalar paylaşılabilir; sembolik bağ yasaktır');
      err.code = 'ERR_SYMLINK_TARGET';
      err.statusCode = 403;
      throw err;
    }
    return lstat;
  }

  async function startLanFileShare(task, shareOptions = {}) {
    if (inFlightShares.has(task.id)) {
      return inFlightShares.get(task.id);
    }

    const promise = (async () => {
      const existing = activeShares.get(task.id);
      const filePath = path.resolve(task.savePath);
      const stat = assertSafeShareFileSync(filePath);
      const size = stat.size;
      const fileIdentityChanged =
        existing &&
        (existing.filePath !== filePath ||
          existing.ino !== stat.ino ||
          existing.mtimeMs !== stat.mtimeMs ||
          existing.size !== size);

      if (
        existing &&
        !fileIdentityChanged &&
        existing.expiresAt > Date.now() &&
        (!shareOptions.interfaceIp || existing.lanIp === shareOptions.interfaceIp)
      ) {
        if (existing.timer) clearTimeout(existing.timer);
        existing.expiresAt = Date.now() + SHARE_TTL_MS;
        existing.timer = setTimeout(() => {
          stopShareInstance(existing, task.id).catch(() => {});
        }, SHARE_TTL_MS);
        existing.timer.unref();
        return {
          ok: true,
          id: task.id,
          shareUrl: existing.shareUrl,
          lanIp: existing.lanIp,
          boundIp: existing.lanIp,
          interfaceName: existing.interfaceName,
          port: existing.port,
          token: existing.token,
          filename: existing.filename,
          size: existing.size,
          expiresAt: existing.expiresAt
        };
      }

      if (existing) {
        await stopShareInstance(existing, task.id);
      }

      const selectedIface = selectLanInterface(shareOptions.interfaceIp || '');
      const lanIp = selectedIface.ip;
      const interfaceName = selectedIface.interfaceName;
      const filename = task.filename || path.basename(filePath);
      const ext = path.extname(filename).toLowerCase();
      const contentType = MIME_TYPES[ext] || task.mimeType || 'application/octet-stream';
      const shareToken = crypto.randomBytes(16).toString('hex');
      const encodedName = encodeURIComponent(filename);
      const expectedPrefix = `/share/${shareToken}`;
      const expiresAt = Date.now() + SHARE_TTL_MS;

      const shareInstance = {
        server: null,
        filePath,
        ino: stat.ino,
        mtimeMs: stat.mtimeMs,
        size,
        token: shareToken,
        shareUrl: '',
        lanIp,
        interfaceName,
        port: 0,
        filename,
        expiresAt,
        timer: null
      };

      const shareServer = http.createServer(async (sReq, sRes) => {
        const reqMethod = (sReq.method || 'GET').toUpperCase();
        if (reqMethod !== 'GET' && reqMethod !== 'HEAD') {
          sRes.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
          sRes.end('Method Not Allowed');
          return;
        }

        if (Date.now() > shareInstance.expiresAt) {
          sRes.writeHead(410, { 'Content-Type': 'text/plain; charset=utf-8' });
          sRes.end('Share Expired');
          stopShareInstance(shareInstance, task.id).catch(() => {});
          return;
        }

        let reqPath = '/';
        try {
          reqPath = new URL(sReq.url, `http://${lanIp}`).pathname;
        } catch {
          sRes.writeHead(400);
          sRes.end();
          return;
        }

        if (
          reqPath !== expectedPrefix &&
          reqPath !== `${expectedPrefix}/${encodedName}` &&
          !reqPath.startsWith(`${expectedPrefix}/`)
        ) {
          sRes.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          sRes.end('Not Found');
          return;
        }

        try {
          if (typeof categorizer.isReparseOrSymlinkSync === 'function' && categorizer.isReparseOrSymlinkSync(filePath)) {
            sRes.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
            sRes.end('Forbidden: symlink or reparse target');
            stopShareInstance(shareInstance, task.id).catch(() => {});
            return;
          }
        } catch {}

        let fh = null;
        let curStat;
        try {
          // Verify symlink via lstat before opening, then validate fstat on the opened descriptor (TOCTOU-safe)
          const preStat = await fs.promises.lstat(filePath);
          if (preStat.isSymbolicLink() || !preStat.isFile()) {
            sRes.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
            sRes.end('Forbidden: symlink or non-regular file');
            stopShareInstance(shareInstance, task.id).catch(() => {});
            return;
          }
          fh = await fs.promises.open(filePath, 'r');
          curStat = await fh.stat();
        } catch {
          if (fh) await fh.close().catch(() => {});
          sRes.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          sRes.end('File Not Found');
          return;
        }

        if (!curStat.isFile()) {
          await fh.close().catch(() => {});
          sRes.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          sRes.end('Forbidden: symlink or non-regular file');
          stopShareInstance(shareInstance, task.id).catch(() => {});
          return;
        }

        if (
          curStat.ino !== shareInstance.ino ||
          curStat.mtimeMs !== shareInstance.mtimeMs ||
          curStat.size !== shareInstance.size
        ) {
          await fh.close().catch(() => {});
          sRes.writeHead(409, { 'Content-Type': 'text/plain; charset=utf-8' });
          sRes.end('Shared file changed on disk');
          stopShareInstance(shareInstance, task.id).catch(() => {});
          return;
        }

        let handedToStream = false;
        try {
          const disp = `attachment; filename*=UTF-8''${encodedName}`;

          if (reqMethod === 'HEAD') {
            sRes.writeHead(200, {
              'Content-Type': contentType,
              'Content-Length': size,
              'Accept-Ranges': 'bytes',
              'Content-Disposition': disp,
              'Cache-Control': 'no-store'
            });
            sRes.end();
            return;
          }

          const rangeHeader = sReq.headers.range;
          if (rangeHeader) {
            if (size <= 0 || String(rangeHeader).includes(',')) {
              sRes.writeHead(416, { 'Content-Range': `bytes */${size}` });
              sRes.end();
              return;
            }
            const m = String(rangeHeader).match(/^bytes=(\d*)-(\d*)$/i);
            if (!m || (m[1] === '' && m[2] === '')) {
              sRes.writeHead(416, { 'Content-Range': `bytes */${size}` });
              sRes.end();
              return;
            }
            let start;
            let end;
            if (m[1] === '' && m[2] !== '') {
              const suffixLen = Number(m[2]);
              if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
                sRes.writeHead(416, { 'Content-Range': `bytes */${size}` });
                sRes.end();
                return;
              }
              start = Math.max(0, size - suffixLen);
              end = size - 1;
            } else {
              start = Number(m[1]);
              end = m[2] === '' ? size - 1 : Number(m[2]);
            }
            if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= size) {
              sRes.writeHead(416, { 'Content-Range': `bytes */${size}` });
              sRes.end();
              return;
            }
            end = Math.min(end, size - 1);
            const chunkLen = end - start + 1;
            sRes.writeHead(206, {
              'Content-Type': contentType,
              'Content-Length': chunkLen,
              'Content-Range': `bytes ${start}-${end}/${size}`,
              'Accept-Ranges': 'bytes',
              'Content-Disposition': disp,
              'Cache-Control': 'no-store'
            });

            const fileStream = fh.createReadStream({ start, end, autoClose: true });
            handedToStream = true;
            sRes.on('close', () => {
              if (!fileStream.destroyed) fileStream.destroy();
            });
            stream.pipeline(fileStream, sRes, () => {
              if (!fileStream.destroyed) fileStream.destroy();
            });
            return;
          }

          sRes.writeHead(200, {
            'Content-Type': contentType,
            'Content-Length': size,
            'Accept-Ranges': 'bytes',
            'Content-Disposition': disp,
            'Cache-Control': 'no-store'
          });
          const fileStream = fh.createReadStream({ autoClose: true });
          handedToStream = true;
          sRes.on('close', () => {
            if (!fileStream.destroyed) fileStream.destroy();
          });
          stream.pipeline(fileStream, sRes, () => {
            if (!fileStream.destroyed) fileStream.destroy();
          });
        } finally {
          if (!handedToStream && fh) {
            await fh.close().catch(() => {});
          }
        }
      });

      shareInstance.server = shareServer;

      await new Promise((resolve, reject) => {
        shareServer.once('error', reject);
        shareServer.listen(0, lanIp, () => {
          shareServer.removeListener('error', reject);
          resolve();
        });
      });

      const boundPort = shareServer.address().port;
      const shareUrl = `http://${lanIp}:${boundPort}/share/${shareToken}/${encodedName}`;
      shareInstance.port = boundPort;
      shareInstance.shareUrl = shareUrl;
      shareInstance.timer = setTimeout(() => {
        stopShareInstance(shareInstance, task.id).catch(() => {});
      }, SHARE_TTL_MS);
      shareInstance.timer.unref();

      activeShares.set(task.id, shareInstance);

      return {
        ok: true,
        id: task.id,
        shareUrl,
        lanIp,
        boundIp: lanIp,
        interfaceName,
        port: boundPort,
        token: shareToken,
        filename,
        size,
        expiresAt
      };
    })();

    inFlightShares.set(task.id, promise);
    try {
      return await promise;
    } finally {
      if (inFlightShares.get(task.id) === promise) {
        inFlightShares.delete(task.id);
      }
    }
  }

  function maybeAutoExtract(task) {
    const settings = getRawSettings();
    if (!settings.autoExtractArchives || !task?.savePath) return;
    if (!getArchiveExt(task.savePath) || !fs.existsSync(task.savePath)) return;
    if (typeof categorizer.extractArchiveSafe !== 'function') return;

    categorizer
      .extractArchiveSafe(task.savePath, null, { uniqueFolder: true })
      .then((res) => {
        const updated = store.updateDownload(
          task.id,
          { extractedDir: res.destDir, extractedCount: res.fileCount },
          { immediate: true }
        );
        broadcast('download:extracted', { download: sanitizeTaskForClient(updated), ...res });
      })
      .catch((err) => {
        broadcast('download:extract_failed', {
          id: task.id,
          error: err?.message || 'Arşiv çıkarma başarısız',
          code: err?.code || 'ERR_ARCHIVE_EXTRACT'
        });
      });
  }

  let lastSpeedBps;
  function applyBandwidth() {
    const speedBps = store.getBandwidthState().effectiveSpeedLimitKBps * 1024;
    if (speedBps === lastSpeedBps) return;
    httpManager?.setGlobalSpeedLimit?.(speedBps);
    mediaEngine.setGlobalSpeedLimit?.(speedBps);
    lastSpeedBps = speedBps;
    diagnosticsLogBuffer.push('info', 'bandwidth', speedBps > 0 ? `Global speed limit set to ${Math.round(speedBps / 1024)} KB/s` : 'Global speed limit set to unlimited');
  }

  function applySpeedAndLimitsToEngines(settings) {
    applyBandwidth();
    const maxConn = Math.max(1, Math.min(32, Number(settings.maxConnectionsPerTask) || 16));
    if (typeof httpEngine.httpDownloader?.setMaxConnectionsPerTask === 'function') {
      httpEngine.httpDownloader.setMaxConnectionsPerTask(maxConn);
    }
    if (typeof httpEngine.httpDownloader?.setProxyUrl === 'function') {
      httpEngine.httpDownloader.setProxyUrl(settings.proxyUrl || '');
    }
    if (typeof mediaEngine.setProxyUrl === 'function') {
      mediaEngine.setProxyUrl(settings.proxyUrl || '');
    }
  }

  async function ensureInit({ skipAutoSchedule = false } = {}) {
    if (initialized) return;
    if (initPromise) return initPromise;

    initPromise = (async () => {
      if (!lockAcquired && typeof store.acquireLock === 'function') {
        store.acquireLock({ instanceId, port: getActivePort() });
        lockAcquired = true;
      } else if (store._lockAcquired) {
        lockAcquired = true;
      }

      store.setDispatchSuspended?.(true);
      try {
        await store.init();
        if (runtimeEnvAdminToken) {
          const currentAdmin =
            typeof store.getAdminToken === 'function' ? store.getAdminToken() : getRawSettings().apiToken;
          if (currentAdmin && currentAdmin !== runtimeEnvAdminToken) {
            try {
              store.updateSettings({ apiToken: runtimeEnvAdminToken });
            } catch {}
          }
        }
        await new Promise((r) => setImmediate(r));
      } finally {
        if (!_shuttingDown && !_pauseAllInProgress && !_schedulerPausedWindow) {
          store.setDispatchSuspended?.(false);
        }
      }

      const settings = getRawSettings();
      applySpeedAndLimitsToEngines(settings);
      initialized = true;

      if (!skipAutoSchedule && !_shuttingDown && settings.autoStartQueued !== false) {
        evaluateSchedulerLoop();
        const hasQueued = store.getAllDownloads({ status: 'queued' }).length > 0;
        if (hasQueued && typeof store.scheduleQueue === 'function') {
          setImmediate(() => {
            if (!_shuttingDown && !_pauseAllInProgress) {
              store.scheduleQueue();
            }
          });
        }
      }
    })().finally(() => {
      initPromise = null;
    });

    return initPromise;
  }

  function getEnginesSnapshot() {
    if (typeof mediaEngine.getBinaryStatus === 'function') {
      const bin = mediaEngine.getBinaryStatus();
      return {
        http: true,
        hlsNative: true,
        ytDlpReady: Boolean(bin.ytDlpReady),
        ytDlpPath: bin.ytDlpPath || null,
        ytDlpVersion: bin.ytDlpVersion || null,
        ffmpegReady: Boolean(bin.ffmpegReady),
        ffmpegPath: bin.ffmpegPath || null,
        nodePath: bin.nodePath || process.execPath
      };
    }
    return {
      http: true,
      hlsNative: true,
      ytDlpReady: false,
      ffmpegReady: false,
      nodePath: process.execPath
    };
  }

  function buildDetailedHealthPayload() {
    const stats = store.getCategoryStats();
    const settings = sanitizeSettingsForClient();
    const engines = getEnginesSnapshot();
    const pairedSummary = buildPairedClientsSummary();
    const schedulerState =
      typeof store.getSchedulerState === 'function'
        ? store.getSchedulerState()
        : {
            scheduler: settings.scheduler || { enabled: false },
            inWindow: isWithinScheduleWindowLocal(settings.scheduler)
          };
    return {
      ok: true,
      status: 'online',
      product: 'Siphra',
      app: 'Siphra',
      version: APP_VERSION,
      protocolVersion: PROTOCOL_VERSION,
      instanceId,
      pid: process.pid,
      activeCount: stats.active || 0,
      queuedCount: stats.queued || 0,
      totalCount: stats.all || 0,
      ytDlpAvailable: engines.ytDlpReady,
      ffmpegAvailable: engines.ffmpegReady,
      engines,
      baseDownloadDir: settings.baseDownloadDir,
      autoCapture: Boolean(settings.autoCapture),
      confirmBeforeDownload: settings.confirmBeforeDownload !== false,
      autoPairExtensions: settings.autoPairExtensions !== false,
      pairedExtensionsCount: pairedSummary.count,
      pairedClients: pairedSummary.clients,
      pairedSummary: {
        count: pairedSummary.count,
        activeCount: pairedSummary.activeCount,
        byBrowser: pairedSummary.byBrowser
      },
      language: settings.language || 'tr',
      authRequired: requireAuth,
      paths: getPublicProjectPaths(settings),
      installPaths: getAdminExtensionInstallPaths(settings),
      scheduler: schedulerState
    };
  }

  function buildMinimalHealthPayload() {
    return {
      ok: true,
      status: 'online',
      product: 'Siphra',
      app: 'Siphra',
      protocolVersion: PROTOCOL_VERSION,
      instanceId,
      pid: process.pid,
      authRequired: requireAuth
    };
  }

  function buildInitPayload() {
    const settings = sanitizeSettingsForClient();
    return {
      event: 'init',
      timestamp: Date.now(),
      data: {
        downloads: getAllPublicDownloads(),
        pendingAction: pendingActionSnapshot(),
        stats: store.getCategoryStats(),
        settings,
        sniffedStreams: store.getSniffedStreams().map((s) => ({
          ...s,
          headers: sanitizeHeadersForPublicView(s.headers)
        })),
        engines: getEnginesSnapshot()
      }
    };
  }

  function writeWsWithBackpressure(socket, meta, frame, isProgress) {
    if (socket.destroyed || !socket.writable) {
      wsClients.delete(socket);
      return;
    }
    const bufLen = socket.writableLength || 0;
    if (bufLen >= CLIENT_HARD_DROP_BYTES) {
      wsClients.delete(socket);
      try {
        socket.destroy();
      } catch {}
      return;
    }
    if (bufLen >= CLIENT_BUFFER_LIMIT_BYTES) {
      if (isProgress) {
        meta.dropCount = (meta.dropCount || 0) + 1;
        if (meta.dropCount > 60) {
          wsClients.delete(socket);
          try {
            socket.destroy();
          } catch {}
        }
        return;
      }
    } else {
      meta.dropCount = 0;
    }

    try {
      socket.write(frame);
    } catch {
      wsClients.delete(socket);
    }
  }

  function writeSseWithBackpressure(res, meta, line, isProgress) {
    if (res.destroyed || res.writableEnded !== false) {
      sseClients.delete(res);
      return;
    }
    const bufLen = Math.max(res.writableLength || 0, res.socket?.writableLength || 0);
    if (bufLen >= CLIENT_HARD_DROP_BYTES) {
      sseClients.delete(res);
      try {
        res.end();
        res.destroy?.();
      } catch {}
      return;
    }
    if (bufLen >= CLIENT_BUFFER_LIMIT_BYTES) {
      if (isProgress) {
        meta.dropCount = (meta.dropCount || 0) + 1;
        if (meta.dropCount > 60) {
          sseClients.delete(res);
          try {
            res.end();
          } catch {}
        }
        return;
      }
    } else {
      meta.dropCount = 0;
    }

    try {
      res.write(line);
    } catch {
      sseClients.delete(res);
    }
  }

  const firstByteBroadcasted = new Set();

  function broadcast(eventName, data) {
    if (wsClients.size === 0 && sseClients.size === 0) return;

    let safeData = data;
    if (eventName === 'settings:updated' && data && typeof data === 'object') {
      safeData = sanitizeSettingsForClient(data);
    } else if (
      (eventName === 'download:created' ||
        eventName === 'download:updated' ||
        eventName === 'download:completed' ||
        eventName === 'download:failed' ||
        eventName === 'download:progress') &&
      data &&
      typeof data === 'object'
    ) {
      safeData = sanitizeTaskForClient(data);
    }

    const isProgress = eventName === 'download:progress';
    const envelope = JSON.stringify({
      event: eventName,
      timestamp: Date.now(),
      data: safeData
    });

    if (wsClients.size > 0) {
      const wsFrame = encodeWsFrame(0x1, envelope);
      for (const [socket, meta] of wsClients.entries()) {
        writeWsWithBackpressure(socket, meta, wsFrame, isProgress);
      }
    }

    if (sseClients.size > 0) {
      const sseLine = `data: ${envelope}\n\n`;
      for (const [res, meta] of sseClients.entries()) {
        writeSseWithBackpressure(res, meta, sseLine, isProgress);
      }
    }
  }

  function emitTaskProgress(task, force = false) {
    if (!task) return;
    const now = Date.now();
    let effectiveForce = force;
    if (!effectiveForce && Number(task.downloadedBytes) > 0 && !firstByteBroadcasted.has(task.id)) {
      firstByteBroadcasted.add(task.id);
      effectiveForce = true;
    }
    const prev = lastProgressEmit.get(task.id) || 0;
    if (!effectiveForce && now - prev < 100) return;
    if (activeJobs.has(task.id)) {
      lastProgressEmit.set(task.id, now);
      if (lastProgressEmit.size > 512) {
        const oldest = lastProgressEmit.keys().next().value;
        lastProgressEmit.delete(oldest);
        firstByteBroadcasted.delete(oldest);
      }
    } else {
      lastProgressEmit.delete(task.id);
      firstByteBroadcasted.delete(task.id);
    }
    if (wsClients.size === 0 && sseClients.size === 0) return;
    const stats = store.getCategoryStats();
    broadcast('download:progress', {
      ...sanitizeTaskForClient(task),
      globalSpeedBps: stats.globalSpeedBps || 0,
      activeCount: stats.active || 0
    });
  }

  if (typeof store.setOnTasksRemoved === 'function') {
    store.setOnTasksRemoved((ids = []) => {
      for (const id of ids) {
        windowAutoPausedIds.delete(id);
        firstByteBroadcasted.delete(id);
        lastProgressEmit.delete(id);
        stopShare(id).catch(() => {});
      }
    });
  }

  let pendingAction = null;
  function pendingActionSnapshot() {
    if (!pendingAction || pendingAction.deadline <= Date.now()) return null;
    const { action, token, deadline } = pendingAction;
    return { action, token, deadline };
  }
  function cancelPostAction(token) {
    if (!pendingAction || (token !== undefined && pendingAction.token !== token)) return false;
    const previous = pendingAction;
    pendingAction = null;
    clearTimeout(previous.timer);
    broadcast('post_action_canceled', { action: previous.action, token: previous.token });
    return true;
  }
  function onQueueFinished({ action, completedCount }) {
    if (_shuttingDown) return;
    cancelPostAction();
    const token = crypto.randomUUID();
    const countdownSec = 30;
    if (action === 'sleep' || action === 'shutdown') {
      const timer = setTimeout(() => {
        if (pendingAction?.token !== token || _shuttingDown) return;
        pendingAction = null;
        if (store.getSettings().postDownloadAction === action) executePowerAction(action, options.execFile);
      }, countdownSec * 1000);
      timer.unref();
      pendingAction = { action, timer, token, deadline: Date.now() + countdownSec * 1000 };
    }
    broadcast('queue_finished', { action, countdownSec, completedCount, token });
  }
  store.on('queue:started', cancelPostAction);
  store.on('queue:finished', onQueueFinished);

  // Forward store events to real-time clients (always redacted)
  store.on('download:created', (task) => broadcast('download:created', sanitizeTaskForClient(task)));
  store.on('download:updated', (task) => {
    if (!task) return;
    const pub = sanitizeTaskForClient(task);
    if (pub.status === 'completed') {
      broadcast('download:completed', pub);
    } else if (pub.status === 'failed' || pub.status === 'expired_url') {
      broadcast('download:failed', pub);
    } else {
      broadcast('download:updated', pub);
    }
  });
  store.on('download:removed', (payload) => {
    if (payload?.id) {
      stopShare(payload.id).catch(() => {});
    }
    const cleanPayload = payload
      ? { ...payload, task: payload.task ? sanitizeTaskForClient(payload.task) : undefined }
      : payload;
    broadcast('download:removed', cleanPayload);
  });
  store.on('downloads:cleared', (payload) => {
    if (Array.isArray(payload?.removedIds)) {
      for (const id of payload.removedIds) {
        stopShare(id).catch(() => {});
      }
    }
    broadcast('downloads:cleared', payload);
  });
  store.on('settings:updated', settings => {
    if (pendingAction && pendingAction.action !== settings.postDownloadAction) cancelPostAction();
    applyBandwidth();
    broadcast('settings:updated', sanitizeSettingsForClient(settings));
  });

  /**
   * Decides whether a URL should use mediaEngine vs httpDownloader.
   */
  function shouldUseMediaEngine(url, body = {}) {
    if (body.quality || body.formatId || body.audioOnly || body.isMedia === true) {
      return true;
    }
    if (body.isMedia === false) {
      return false;
    }
    let pathname = '';
    try {
      pathname = new URL(url).pathname.toLowerCase();
    } catch {
      pathname = '';
    }
    if (pathname.endsWith('.m3u8') || pathname.endsWith('.mpd') || /\/hls\//i.test(pathname)) {
      return true;
    }
    if (DIRECT_FILE_EXT_RE.test(pathname)) {
      return false;
    }
    if (typeof mediaEngine.isMediaSiteOrStream === 'function') {
      return Boolean(mediaEngine.isMediaSiteOrStream(url));
    }
    return false;
  }

  function resolvePrivateNetworkPolicy(body = {}, auth = { role: 'admin' }) {
    const isAutoProbe = Boolean(
      body.autoProbe || body.isAutoProbe || body.backgroundProbe || body.prefetch
    );
    if (isAutoProbe) {
      return { isAutoProbe: true, allowPrivateNetwork: false };
    }
    if (auth && auth.role === 'extension') {
      return { isAutoProbe: !body.userInitiated, allowPrivateNetwork: false };
    }
    if (body.allowPrivateNetwork === false) {
      return { isAutoProbe: false, allowPrivateNetwork: false };
    }
    if (body.allowPrivateNetwork === true) {
      return { isAutoProbe: false, allowPrivateNetwork: true };
    }
    // Admin interactive calls allow local loopback/LAN except link-local metadata unless explicitly requested
    return { isAutoProbe: false, allowPrivateNetwork: true };
  }

  async function probeSmartUrl(url, headers = {}, probeOptions = {}) {
    const settings = getRawSettings();
    const proxyUrl = probeOptions.proxyUrl !== undefined ? probeOptions.proxyUrl : (settings.proxyUrl || '');
    const effectiveHeaders = { ...headers };
    if (!effectiveHeaders.userAgent && settings.userAgent) {
      effectiveHeaders.userAgent = settings.userAgent;
    }

    const isAutoProbe = Boolean(probeOptions.isAutoProbe);
    const allowPrivateNetwork = isAutoProbe ? false : probeOptions.allowPrivateNetwork !== false;

    if (!allowPrivateNetwork) {
      await assertPublicNetworkTarget(url);
    } else if (probeOptions.explicitAllowPrivate !== true) {
      // Even in default admin mode, block cloud metadata link-local unless allowPrivateNetwork: true was explicitly given
      try {
        const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
        if (host.startsWith('169.254.')) {
          const err = new Error('Link-local / metadata IP erişimi açık allowPrivateNetwork: true gerektirir');
          err.statusCode = 403;
          err.code = 'ERR_SSRF_BLOCKED';
          throw err;
        }
      } catch (e) {
        if (e.code === 'ERR_SSRF_BLOCKED') throw e;
      }
    }

    const timeoutMs = Math.max(2000, Math.min(300000, (Number(settings.connectTimeoutSec) || 15) * 1000));
    const initialOrigin = getUrlOrigin(url);
    const contextFields = {
      tabId: probeOptions.tabId,
      frameId: probeOptions.frameId,
      cookieStoreId: probeOptions.cookieStoreId,
      headersOrigin: probeOptions.headersOrigin || initialOrigin,
      clientJobId: probeOptions.clientJobId,
      signal: probeOptions.signal,
      isAutoProbe,
      allowPrivateNetwork
    };

    const buildMediaOpts = (targetHeaders) => ({
      ...targetHeaders,
      headers: targetHeaders,
      ...(proxyUrl ? { proxyUrl } : {}),
      ...contextFields
    });

    const decorateMediaProbe = async (mediaRes) => {
      const baseDir = settings.baseDownloadDir || categorizer.getDefaultDownloadsDir();
      const videoMeta = categorizer.CATEGORY_MAP.video || { folder: 'Video', id: 'video' };
      const dirPath = path.join(baseDir, videoMeta.folder);
      let sponsorSegments = Array.isArray(mediaRes.sponsorSegments) ? mediaRes.sponsorSegments : null;
      if (!sponsorSegments) {
        const ytId = mediaRes.videoId || extractYouTubeVideoId(mediaRes.webpageUrl || url);
        sponsorSegments = ytId ? await fetchSponsorBlockSummary(ytId, 700) : [];
      }
      return {
        ...mediaRes,
        ok: mediaRes.ok !== false,
        type: 'media',
        isMedia: true,
        url,
        category: mediaRes.category || videoMeta.folder,
        categoryId: videoMeta.id,
        dirPath: mediaRes.dirPath || dirPath,
        sponsorSegments,
        qualities: mediaRes.qualities || mediaRes.formats || [],
        formats: mediaRes.formats || mediaRes.qualities || []
      };
    };

    const isMediaHint = shouldUseMediaEngine(url, {});
    if (isMediaHint && typeof mediaEngine.probeMediaUrl === 'function') {
      const mediaRes = await mediaEngine.probeMediaUrl(url, buildMediaOpts(effectiveHeaders));
      return decorateMediaProbe(mediaRes);
    }

    const probe = await httpEngine.probeUrl(url, {
      headers: effectiveHeaders,
      proxyUrl,
      timeoutMs,
      ...contextFields
    });

    const finalUrl = probe.finalUrl || url;
    const finalOrigin = getUrlOrigin(finalUrl);
    const crossOriginRedirect = Boolean(initialOrigin && finalOrigin && initialOrigin !== finalOrigin);
    const finalSafeHeaders = crossOriginRedirect
      ? stripSensitiveOriginHeaders(effectiveHeaders)
      : effectiveHeaders;

    if (crossOriginRedirect && !allowPrivateNetwork) {
      await assertPublicNetworkTarget(finalUrl);
    }

    const contentType = probe.contentType || '';
    if (
      typeof mediaEngine.isMediaSiteOrStream === 'function' &&
      mediaEngine.isMediaSiteOrStream(finalUrl, contentType) &&
      typeof mediaEngine.probeMediaUrl === 'function'
    ) {
      const mediaRes = await mediaEngine.probeMediaUrl(finalUrl, buildMediaOpts(finalSafeHeaders));
      return decorateMediaProbe(mediaRes);
    }

    if (probe.ok === false) {
      return {
        ok: false,
        type: 'file',
        isMedia: false,
        url,
        finalUrl,
        statusCode: probe.statusCode || 0,
        expiredUrl: Boolean(probe.expiredUrl),
        error: probe.error || 'Bağlantı analiz edilemedi'
      };
    }

    const cdName =
      typeof categorizer.parseContentDisposition === 'function' && probe.contentDisposition
        ? categorizer.parseContentDisposition(probe.contentDisposition)
        : '';

    const resolved = categorizer.resolveTargetPath({
      url,
      finalUrl,
      headers: probe.headers || {},
      contentDisposition: probe.contentDisposition || '',
      contentType,
      explicitFilename: probe.suggestedFilename || cdName || '',
      baseDownloadDir: settings.baseDownloadDir,
      collisionPolicy: settings.collisionPolicy,
      collisionStyle: settings.collisionStyle,
      customCategoryRules: settings.customCategoryRules,
      settings,
      reservedPaths: store.getReservedPaths()
    });

    return {
      ok: true,
      type: 'file',
      isMedia: false,
      url,
      initialUrl: url,
      finalUrl,
      resolvedUrl: finalUrl,
      statusCode: probe.statusCode,
      filename: resolved.filename,
      extension: resolved.extension,
      totalBytes: probe.totalBytes ?? null,
      supportsRanges: Boolean(probe.supportsRanges),
      resumable: Boolean(probe.resumable ?? probe.supportsRanges),
      contentType: contentType || 'application/octet-stream',
      contentDisposition: probe.contentDisposition || '',
      etag: probe.etag || null,
      lastModified: probe.lastModified || null,
      validator: parseValidatorFromProbe(probe),
      category: resolved.category,
      categoryId: resolved.categoryId,
      tag: resolved.tag || '',
      dirPath: resolved.dirPath,
      savePathPreview: resolved.savePath
    };
  }

  /**
   * Executes a queued task using either mediaEngine or httpDownloader.
   */
  async function runTask(task) {
    if (!task || _shuttingDown || _pauseAllInProgress) return;
    if (activeJobs.has(task.id)) return;

    const current = getTaskWithSecrets(task.id) || task;
    if (!current || current.status === 'paused' || current.status === 'canceled') return;

    const settings = getRawSettings();
    const policy = current.proxyPolicy || (current.proxy && current.proxy.policy) || 'inherit';
    const proxyRequired =
      policy === 'required' || Boolean(current.proxy && current.proxy.required);

    let effectiveProxy = '';
    if (policy === 'direct' || policy === 'none') {
      effectiveProxy = '';
    } else if (current.proxyUrl !== undefined && current.proxyUrl !== null) {
      effectiveProxy = String(current.proxyUrl).trim();
    } else if (current.proxy && typeof current.proxy === 'object' && current.proxy.url) {
      effectiveProxy = String(current.proxy.url).trim();
    } else {
      effectiveProxy = String(settings.proxyUrl || '').trim();
    }

    if (proxyRequired) {
      const check = validateProxyUrlStrict(effectiveProxy);
      if (!effectiveProxy || !check.valid) {
        store.updateDownload(
          current.id,
          {
            status: 'failed',
            statusText: 'Proxy Hatası',
            speedBps: 0,
            activeConnections: 0,
            error: check.error || 'Zorunlu proxy yapılandırılmamış veya geçersiz'
          },
          { immediate: true }
        );
        return;
      }
    }

    const maxConnSetting = Math.max(1, Math.min(32, Number(settings.maxConnectionsPerTask) || 16));
    const clampedConnections = Math.max(
      1,
      Math.min(maxConnSetting, Number(current.connections || settings.defaultConnections || 8))
    );
    const allowPrivateNetwork = current.allowPrivateNetwork !== false;
    const initialOrigin = getUrlOrigin(current.initialUrl || current.url);
    const activeTargetUrl = current.resolvedUrl || current.finalUrl || current.url;
    const activeOrigin = getUrlOrigin(activeTargetUrl);
    const crossOrigin = Boolean(initialOrigin && activeOrigin && initialOrigin !== activeOrigin);

    const baseHeaders = crossOrigin
      ? stripSensitiveOriginHeaders(current.headers || {})
      : { ...(current.headers || {}) };
    const effectiveUa = baseHeaders.userAgent || settings.userAgent || '';
    const mergedHeaders = effectiveUa ? { ...baseHeaders, userAgent: effectiveUa } : baseHeaders;
    const timeoutMs = Math.max(2000, Math.min(300000, (Number(settings.connectTimeoutSec) || 15) * 1000));
    const maxRetries = Number.isFinite(Number(settings.maxRetries))
      ? Math.max(0, Math.min(20, Number(settings.maxRetries)))
      : 4;

    if (current.type === 'media' || current.isMedia) {
      store.updateDownload(
        current.id,
        { status: 'probing', statusText: 'Medya hazırlanıyor', error: null },
        { immediate: false }
      );

      let job;
      const waitSettledSafely = async () => {
        try {
          if (job && typeof job.whenSettled === 'function') {
            await job.whenSettled();
          }
        } catch {}
      };

      const onMediaProgress = (patch) => {
        if (!activeJobs.has(current.id)) return;
        const nextPatch = {
          ...patch,
          status: patch.status || 'downloading'
        };
        if (Number(patch.downloadedBytes) > 0 || patch.fileCreatedByTask) {
          nextPatch.fileCreatedByTask = true;
        }
        const updated = store.updateDownload(current.id, nextPatch);
        emitTaskProgress(updated);
      };

      const onMediaComplete = async (result = {}) => {
        if (!activeJobs.has(current.id)) return;
        await waitSettledSafely();
        activeJobs.delete(current.id);
        lastProgressEmit.delete(current.id);
        firstByteBroadcasted.delete(current.id);
        const finalPath = result.savePath || current.savePath;
        const finalDir = finalPath ? path.dirname(finalPath) : current.dirPath;
        const finalName = finalPath ? path.basename(finalPath) : current.filename;
        const updated = store.updateDownload(
          current.id,
          {
            status: 'completed',
            statusText: 'Tamamlandı',
            progress: 100,
            speedBps: 0,
            etaSeconds: 0,
            activeConnections: 0,
            fileCreatedByTask: true,
            savePath: finalPath,
            dirPath: finalDir,
            filename: finalName,
            totalBytes: result.totalBytes || current.totalBytes,
            downloadedBytes: result.totalBytes || current.downloadedBytes,
            segments: result.segments || current.segments,
            completedAt: Date.now()
          },
          { immediate: true }
        );
        emitTaskProgress(updated, true);
        if (!_shuttingDown && !_pauseAllInProgress) {
          store.scheduleQueue();
        }
      };

      const onMediaError = async (err) => {
        if (!activeJobs.has(current.id)) return;
        await waitSettledSafely();
        activeJobs.delete(current.id);
        lastProgressEmit.delete(current.id);
        firstByteBroadcasted.delete(current.id);
        const latest = store.getDownload(current.id);
        if (latest && (latest.status === 'paused' || latest.status === 'canceled')) {
          if (!_shuttingDown && !_pauseAllInProgress) store.scheduleQueue();
          return;
        }
        store.updateDownload(
          current.id,
          {
            status: 'failed',
            statusText: 'Hata',
            speedBps: 0,
            activeConnections: 0,
            errorCode: err?.code || null,
            error: err?.message || String(err)
          },
          { immediate: true }
        );
        if (!_shuttingDown && !_pauseAllInProgress) store.scheduleQueue();
      };

      try {
        job = mediaEngine.startMediaDownload(
          {
            ...current,
            initialUrl: current.initialUrl || current.url,
            resolvedUrl: current.resolvedUrl || current.finalUrl || current.url,
            headers: mergedHeaders,
            headersOrigin: current.headersOrigin || initialOrigin,
            proxyUrl: effectiveProxy,
            proxyPolicy: policy,
            proxyRequired,
            allowPrivateNetwork,
            isAutoProbe: false,
            timeoutMs,
            maxRetries
          },
          {}
        );

        activeJobs.set(current.id, {
          type: 'media',
          job,
          pause: async () => {
            await job?.pause?.();
            await waitSettledSafely();
          },
          cancel: async () => {
            await job?.cancel?.();
            await waitSettledSafely();
          },
          whenSettled: waitSettledSafely
        });

        if (job && typeof job.on === 'function') {
          job.on('progress', onMediaProgress);
          job.on('status', (info = {}) => {
            if (!activeJobs.has(current.id)) return;
            if (info.status === 'downloading' || info.status === 'probing' || info.status === 'muxing') {
              const patch = {
                status: info.status,
                statusText: info.statusText || current.statusText,
                mediaInfo: info.mediaInfo || current.mediaInfo,
                filename: info.filename || current.filename,
                savePath: info.savePath || current.savePath,
                dirPath: info.dirPath || current.dirPath,
                totalBytes: info.totalBytes ?? current.totalBytes,
                downloadedBytes: info.downloadedBytes ?? current.downloadedBytes,
                progress: info.progress ?? current.progress,
                segments: info.segments || current.segments
              };
              if (Number(info.downloadedBytes) > 0 || info.fileCreatedByTask) {
                patch.fileCreatedByTask = true;
              }
              const updated = store.updateDownload(current.id, patch, { immediate: true });
              emitTaskProgress(updated, true);
            }
          });
          job.on('completed', (result) => {
            onMediaComplete(result).catch(() => {});
          });
          job.on('paused', async () => {
            await waitSettledSafely();
            activeJobs.delete(current.id);
            lastProgressEmit.delete(current.id);
        firstByteBroadcasted.delete(current.id);
            store.updateDownload(
              current.id,
              { status: 'paused', statusText: 'Duraklatıldı', speedBps: 0, activeConnections: 0 },
              { immediate: true }
            );
            if (!_shuttingDown && !_pauseAllInProgress) store.scheduleQueue();
          });
          job.on('canceled', async () => {
            await waitSettledSafely();
            activeJobs.delete(current.id);
            lastProgressEmit.delete(current.id);
        firstByteBroadcasted.delete(current.id);
            store.updateDownload(
              current.id,
              { status: 'canceled', statusText: 'İptal Edildi', speedBps: 0, activeConnections: 0 },
              { immediate: true }
            );
            if (!_shuttingDown && !_pauseAllInProgress) store.scheduleQueue();
          });
          job.on('failed', (info = {}) => {
            onMediaError(Object.assign(new Error(info.error || 'Medya indirme başarısız'), { code: info.errorCode })).catch(() => {});
          });
          job.on('error', (err) => {
            onMediaError(err).catch(() => {});
          });
        }
      } catch (err) {
        await onMediaError(err);
      }
      return;
    }

    // HTTP Multi-Segment Engine
    try {
      const manager = httpEngine.httpDownloader;
      const JobClass = httpEngine.HttpDownloadJob;
      const matchDomainRule = url => storeModule.matchDomainRule(url, settings.domainRules);
      const domainRule = matchDomainRule(current.initialUrl || current.url);
      const jobOptions = {
        matchDomainRule,
        domainRule,
        connections: Math.min(clampedConnections, domainRule?.maxConnections ?? maxConnSetting,
          matchDomainRule(activeTargetUrl)?.maxConnections ?? maxConnSetting),
        maxConnectionsPerTask: maxConnSetting,
        minSplitBytes: current.minSplitBytes || settings.minSplitBytes || 524288,
        proxyUrl: effectiveProxy,
        proxyPolicy: policy,
        proxyRequired,
        timeoutMs,
        maxRetries,
        userAgent: effectiveUa || undefined,
        initialUrl: current.initialUrl || current.url,
        resolvedUrl: current.resolvedUrl || current.finalUrl || current.url,
        headersOrigin: current.headersOrigin || initialOrigin,
        expectedHash: current.expectedHash || current.checksum || null,
        checksum: current.checksum || current.expectedHash || null,
        etag: current.etag || current.validator?.etag || null,
        lastModified: current.lastModified || current.validator?.lastModified || null,
        validator: current.validator || null,
        collisionPolicy: settings.collisionPolicy || 'rename',
        collisionStyle: settings.collisionStyle || 'parens',
        allowPrivateNetwork,
        isAutoProbe: false,
        releaseOnStop: true,
        clientJobId: current.clientJobId
          ? `${current.clientId || current.clientRole || 'admin'}:${current.clientJobId}` : null
      };

      const taskForJob = {
        ...current,
        clientJobId: jobOptions.clientJobId,
        connections: jobOptions.connections,
        headers: mergedHeaders,
        proxyUrl: effectiveProxy,
        proxyPolicy: policy
      };

      let job;
      if (manager && typeof manager.start === 'function') {
        job = manager.start(taskForJob, jobOptions);
      } else if (manager && typeof manager.startDownload === 'function') {
        job = manager.startDownload(taskForJob, jobOptions);
      } else {
        job = new JobClass(taskForJob, jobOptions);
      }

      const waitHttpSettled = async () => {
        try {
          if (job && typeof job.whenSettled === 'function') {
            await job.whenSettled();
          }
        } catch {}
      };

      activeJobs.set(current.id, {
        type: 'http',
        job,
        pause: async () => {
          await job.pause?.();
          await waitHttpSettled();
        },
        cancel: async () => {
          await job.cancel?.();
          await waitHttpSettled();
        },
        whenSettled: waitHttpSettled
      });

      store.updateDownload(
        current.id,
        { status: 'downloading', statusText: 'İndiriliyor', error: null },
        { immediate: false }
      );

      job.on('probed', (info = {}) => {
        const patch = {
          finalUrl: info.finalUrl || current.finalUrl,
          resolvedUrl: info.finalUrl || current.resolvedUrl || current.finalUrl,
          totalBytes: info.totalBytes ?? current.totalBytes,
          supportsRanges: info.supportsRanges ?? current.supportsRanges,
          resumable: info.resumable ?? info.supportsRanges ?? current.resumable,
          etag: info.etag ?? current.etag,
          lastModified: info.lastModified ?? current.lastModified,
          mimeType: info.contentType || current.mimeType,
          validator: {
            etag: info.etag ?? current.etag ?? null,
            lastModified: info.lastModified ?? current.lastModified ?? null,
            totalBytes: info.totalBytes ?? current.totalBytes ?? null
          }
        };
        store.updateDownload(current.id, patch, { immediate: false });
      });

      job.on('progress', (telemetry = {}) => {
        if (!activeJobs.has(current.id)) return;
        const patch = {
          status: telemetry.status || 'downloading',
          statusText: telemetry.statusText || 'İndiriliyor',
          totalBytes: telemetry.totalBytes ?? current.totalBytes,
          downloadedBytes: telemetry.downloadedBytes ?? 0,
          progress: telemetry.progress ?? 0,
          speedBps: telemetry.speedBps ?? 0,
          etaSeconds: telemetry.etaSeconds ?? null,
          activeConnections: telemetry.activeConnections ?? 0,
          workStealCount: telemetry.workStealCount ?? 0,
          segments: telemetry.segments || []
        };
        if (Number(telemetry.downloadedBytes) > 0 || telemetry.fileCreatedByTask) {
          patch.fileCreatedByTask = true;
        }
        const updated = store.updateDownload(current.id, patch);
        emitTaskProgress(updated);
      });

      job.on('work-steal', (info = {}) => {
        const existing = store.getDownload(current.id);
        if (existing) {
          const updated = store.updateDownload(current.id, {
            workStealCount: info.workStealCount ?? (existing.workStealCount || 0) + 1,
            segments: info.segments || existing.segments
          });
          emitTaskProgress(updated, true);
        }
      });

      job.on('verifying', () => {
        store.updateDownload(
          current.id,
          { status: 'verifying', statusText: 'SHA-256 Doğrulanıyor', speedBps: 0 },
          { immediate: true }
        );
      });

      job.on('completed', (result = {}) => {
        if (!activeJobs.has(current.id)) return;
        activeJobs.delete(current.id);
        lastProgressEmit.delete(current.id);
        firstByteBroadcasted.delete(current.id);
        const updated = store.updateDownload(
          current.id,
          {
            status: 'completed',
            statusText: 'Tamamlandı',
            progress: 100,
            speedBps: 0,
            etaSeconds: 0,
            activeConnections: 0,
            fileCreatedByTask: true,
            savePath: result.savePath || current.savePath,
            totalBytes: result.totalBytes ?? current.totalBytes,
            downloadedBytes: result.totalBytes ?? current.downloadedBytes,
            sha256: result.sha256 || null,
            workStealCount: result.workStealCount ?? current.workStealCount,
            segments: result.segments || current.segments,
            completedAt: Date.now()
          },
          { immediate: true }
        );
        emitTaskProgress(updated, true);
        maybeAutoExtract(updated);
        if (!_shuttingDown && !_pauseAllInProgress) store.scheduleQueue();
      });

      job.on('paused', (info = {}) => {
        activeJobs.delete(current.id);
        lastProgressEmit.delete(current.id);
        firstByteBroadcasted.delete(current.id);
        const existing = store.getDownload(current.id);
        const patch = {
          status: 'paused',
          statusText: 'Duraklatıldı',
          speedBps: 0,
          etaSeconds: null,
          activeConnections: 0,
          downloadedBytes: info.downloadedBytes ?? existing?.downloadedBytes,
          progress: info.progress ?? existing?.progress,
          segments: info.segments || existing?.segments
        };
        if (Number(patch.downloadedBytes) > 0 || info.fileCreatedByTask) {
          patch.fileCreatedByTask = true;
        }
        store.updateDownload(current.id, patch, { immediate: true });
        if (!_shuttingDown && !_pauseAllInProgress) store.scheduleQueue();
      });

      job.on('canceled', () => {
        activeJobs.delete(current.id);
        lastProgressEmit.delete(current.id);
        firstByteBroadcasted.delete(current.id);
        store.updateDownload(
          current.id,
          { status: 'canceled', statusText: 'İptal Edildi', speedBps: 0, activeConnections: 0 },
          { immediate: true }
        );
        if (!_shuttingDown && !_pauseAllInProgress) store.scheduleQueue();
      });

      const handleHttpFailure = (err, forceExpired = false) => {
        if (!activeJobs.has(current.id)) return;
        activeJobs.delete(current.id);
        lastProgressEmit.delete(current.id);
        firstByteBroadcasted.delete(current.id);
        const latest = store.getDownload(current.id);
        if (latest && (latest.status === 'paused' || latest.status === 'canceled')) {
          if (!_shuttingDown && !_pauseAllInProgress) store.scheduleQueue();
          return;
        }
        const statusCode = err?.statusCode;
        const isExpired = forceExpired || statusCode === 401 || statusCode === 403 || statusCode === 410;
        store.updateDownload(
          current.id,
          {
            status: isExpired ? 'expired_url' : 'failed',
            statusText: isExpired ? 'Bağlantı Süresi Doldu (URL Yenile)' : 'Hata',
            speedBps: 0,
            activeConnections: 0,
            errorCode: err?.code || null,
            error: err?.message || String(err)
          },
          { immediate: true }
        );
        if (!_shuttingDown && !_pauseAllInProgress) store.scheduleQueue();
      };

      job.on('expired', (err) => handleHttpFailure(err, true));
      job.on('failed', (err) => handleHttpFailure(err, false));
      job.on('error', (err) => handleHttpFailure(err, false));

      if (typeof job.start === 'function' && (!manager || (!manager.start && !manager.startDownload))) {
        await job.start();
      }
    } catch (err) {
      activeJobs.delete(current.id);
      store.updateDownload(
        current.id,
        {
          status: 'failed',
          statusText: 'Hata',
          speedBps: 0,
          activeConnections: 0,
          error: err?.message || String(err)
        },
        { immediate: true }
      );
      if (!_shuttingDown && !_pauseAllInProgress) store.scheduleQueue();
    }
  }

  store.setTaskRunner(runTask);

  function parseSchedule(value) {
    if (value == null || value === '') return null;
    const timestamp = Number.isFinite(Number(value)) ? Number(value) : Date.parse(String(value));
    if (!Number.isFinite(timestamp)) throw Object.assign(new Error('Geçersiz scheduledAt'), { statusCode: 400 });
    return timestamp;
  }

  function shouldQueue(body) {
    return body.paused !== true && body.status !== 'paused' && !_shuttingDown && !_pauseAllInProgress;
  }

  async function enqueueDownload(body = {}, context = {}) {
    const auth = context.auth || { role: 'admin' };
    const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
    if (!isValidHttpUrl(rawUrl)) {
      const err = new Error('Geçerli bir HTTP/HTTPS URL girilmelidir');
      err.statusCode = 400;
      throw err;
    }

    if (body.browserPaused === false || body.browserState === 'complete' || body.browserState === 'interrupted') {
      throw Object.assign(new Error('Tarayıcı indirmesi devredilemedi.'), { statusCode: 409 });
    }
    const clientJobId =
      typeof body.clientJobId === 'string' && body.clientJobId.trim() ? body.clientJobId.trim() : null;
    if (body.clientJobId != null && (!clientJobId || clientJobId.length > 256)) {
      throw Object.assign(new Error('Geçersiz clientJobId'), { statusCode: 400 });
    }
    const scopedBridgeKey = clientJobId
      ? bridgeKey(auth, clientJobId)
      : null;

    // #28 + SEC-MED: Scope clientJobId deduplication strictly to caller ownership
    if (clientJobId) {
      const { task } = store.findBridgeTask(clientJobId, t => auth.role === 'admin' || isExtensionOwnedTask(t, auth));
      if (task) return sanitizeTaskForClient(task);
      if (!context.confirmation) {
        const item = pendingForJob(scopedBridgeKey);
        if (item) return { ok: true, pending: true, pendingId: item.id, item };
      }
      const existingInFlight = inFlightBridgeJobs.get(scopedBridgeKey);
      if (existingInFlight) {
        if (existingInFlight.canceled) {
          const err = new Error('Köprü işi istemci tarafından iptal edildi');
          err.statusCode = 499;
          throw err;
        }
        if (existingInFlight.promise) {
          return await existingInFlight.promise;
        }
      }
    }

    const runEnqueue = async (bridgeEntry = null) => {
      const settings = getRawSettings();
      const headers = normalizeRequestHeaders(body, { targetUrl: rawUrl });
      if (!headers.userAgent && settings.userAgent) {
        headers.userAgent = settings.userAgent;
      }

      const proxyPolicy = body.proxyPolicy || body.proxy?.policy || 'inherit';
      const proxyRequired = proxyPolicy === 'required' || Boolean(body.proxy?.required);
      let proxyUrl = '';
      if (proxyPolicy === 'direct' || proxyPolicy === 'none') {
        proxyUrl = '';
      } else if (body.proxyUrl !== undefined) {
        proxyUrl = String(body.proxyUrl || '').trim();
      } else if (body.proxy?.url !== undefined) {
        proxyUrl = String(body.proxy.url || '').trim();
      } else {
        proxyUrl = String(settings.proxyUrl || '').trim();
      }

      const proxyCheck = validateProxyUrlStrict(proxyUrl);
      if (!proxyCheck.valid) {
        const err = new Error(proxyCheck.error || 'Geçersiz proxyUrl formatı');
        err.statusCode = 400;
        throw err;
      }
      if (proxyRequired && !proxyUrl) {
        const err = new Error('Zorunlu proxy politikası seçildi ancak geçerli bir proxyUrl yok');
        err.statusCode = 400;
        throw err;
      }

      const { isAutoProbe, allowPrivateNetwork } = resolvePrivateNetworkPolicy(body, auth);
      if (!allowPrivateNetwork) {
        await assertPublicNetworkTarget(rawUrl);
      }

      const clipStart = normalizeClipTimeInput(body.clipStart);
      const clipEnd = normalizeClipTimeInput(body.clipEnd);
      const clipStartSec = parseClipSeconds(clipStart);
      const clipEndSec = parseClipSeconds(clipEnd);
      if (clipStartSec !== null && clipEndSec !== null && clipEndSec <= clipStartSec) {
        const err = new Error('Kesit bitiş zamanı başlangıçtan büyük olmalıdır');
        err.statusCode = 400;
        throw err;
      }

      const sponsorBlock =
        body.sponsorBlock !== undefined ? Boolean(body.sponsorBlock) : Boolean(settings.defaultSponsorBlock);
      const defaultProbeTimeoutMs = Math.max(
        2000,
        Math.min(300000, (Number(settings.connectTimeoutSec) || 15) * 1000)
      );

      const expectedHash =
        typeof (body.expectedSha256 || body.expectedHash || body.checksum || body.sha256) === 'string'
          ? String(body.expectedSha256 || body.expectedHash || body.checksum || body.sha256).trim().toLowerCase()
          : null;
      if (expectedHash && !/^[0-9a-f]{64}$/i.test(expectedHash)) {
        const err = new Error('Geçersiz SHA-256 expectedSha256/expectedHash/checksum biçimi (64 hex karakter olmalı)');
        err.statusCode = 400;
        throw err;
      }

      const languages = require('../engine/mediaEngine').normalizeMediaLanguages(body);
      const isMedia = shouldUseMediaEngine(rawUrl, body) || Boolean(
        languages.subtitleLangs.length || languages.embedSubtitles || languages.audioLang
      );
      const scheduledAt = parseSchedule(body.scheduledAt);
      const queued = shouldQueue(body);
      const autoStart = queued && body.autoStart !== false;
      const maxConnLimit = Math.max(1, Math.min(32, Number(settings.maxConnectionsPerTask) || 16));
      const connections = Math.max(
        1,
        Math.min(maxConnLimit, Number(body.connections || settings.defaultConnections || 8))
      );

      const priority =
        body.priority === 'high' || body.priority === 'low' ? body.priority : 'normal';

      const initialOrigin = getUrlOrigin(rawUrl);

      let probeData = null;
      if (!isMedia && !body.skipProbe) {
        // Zero-blocking instant task creation: reuse warm probe cache synchronously (0ms)
        // instead of awaiting a network probe RTT before returning 201 Created!
        // HttpDownloadJob performs background probing seamlessly over the shared keep-alive pool.
        if (typeof httpEngine.getCachedProbe === 'function') {
          const cached = httpEngine.getCachedProbe(rawUrl, {
            headers,
            headersOrigin: initialOrigin,
            proxyUrl,
            isAutoProbe,
            allowPrivateNetwork,
            tabId: body.tabId,
            frameId: body.frameId,
            cookieStoreId: body.cookieStoreId
          });
          if (cached && cached.ok) {
            probeData = cached;
            if (
              typeof mediaEngine.isMediaSiteOrStream === 'function' &&
              mediaEngine.isMediaSiteOrStream(probeData.finalUrl || rawUrl, probeData.contentType || '')
            ) {
              probeData.redirectedToMedia = true;
            }
          }
        }
      }

      if (bridgeEntry?.canceled) {
        const abortErr = new Error('Köprü indirmesi iptal edildi');
        abortErr.statusCode = 499;
        throw abortErr;
      }

      const resolvedUrl = probeData?.finalUrl || rawUrl;
      const finalOrigin = getUrlOrigin(resolvedUrl);
      const redirectedCrossOrigin = Boolean(initialOrigin && finalOrigin && initialOrigin !== finalOrigin);
      if (redirectedCrossOrigin && !allowPrivateNetwork) {
        await assertPublicNetworkTarget(resolvedUrl);
      }
      if (bridgeEntry?.canceled) throw Object.assign(new Error('Köprü iptal edildi'), { statusCode: 499 });
      if (_shuttingDown) throw Object.assign(new Error('Motor kapanıyor'), { statusCode: 503 });
      const storedHeaders = redirectedCrossOrigin ? stripSensitiveOriginHeaders(headers) : headers;
      const taskId = `dl_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const effectiveIsMedia = isMedia || Boolean(probeData?.redirectedToMedia);
      // Only the admin confirmation can supply a path for an extension-owned task.
      const explicitSavePath = auth.role === 'admin' ? (body.savePath || '') : context.savePath || '';
      const preview = context.browserIntercept && settings.confirmBeforeDownload !== false && !body.skipConfirm;

      // The overlay has no category picker. Released extensions send their media guess as category.
      const overlayDefault = body.source === 'extension-overlay' && ['Music', 'Video'].includes(body.category);
      const overrideCategory = overlayDefault ? null : body.category || null;
      const fallbackCategory = overlayDefault ? body.category : body.fallbackCategory;

      if (effectiveIsMedia) {
        const audioOnly = Boolean(
          body.audioOnly || body.quality === 'audio-mp3' || body.quality === 'audio-m4a'
        );
        const defaultExt = body.quality === 'audio-m4a' ? 'm4a' : audioOnly ? 'mp3' : 'mp4';

        const resolved = categorizer.resolveTargetPath({
          url: rawUrl,
          finalUrl: resolvedUrl,
          explicitFilename: body.filename || '',
          mediaTitle: body.title || '',
          defaultExt,
          overrideCategory,
          fallbackCategory: audioOnly ? 'Music' : 'Video',
          audioOnly,
          baseDownloadDir: settings.baseDownloadDir,
          savePath: explicitSavePath,
          ensureDir: !preview,
          collisionPolicy: settings.collisionPolicy,
          collisionStyle: settings.collisionStyle,
          customCategoryRules: settings.customCategoryRules,
          settings,
          reservedPaths: store.getReservedPaths()
        });

        if (preview) return requestConfirmation(body, auth, scopedBridgeKey, resolved, headers);

        const task = store.createDownload({
          id: taskId,
          url: rawUrl,
          initialUrl: rawUrl,
          finalUrl: resolvedUrl,
          resolvedUrl,
          pageUrl: body.pageUrl || storedHeaders.referer || '',
          filename: resolved.filename,
          extension: resolved.extension,
          category: resolved.category,
          categoryId: resolved.categoryId,
          tag: body.tag || resolved.tag || '',
          matchedRuleId: resolved.matchedRuleId || null,
          dirPath: resolved.dirPath,
          savePath: resolved.savePath,
          tempPath: `${resolved.savePath}.part.${taskId}.voltdm`,
          fileCreatedByTask: false,
          mimeType: defaultExt === 'm4a' ? 'audio/mp4' : audioOnly ? 'audio/mpeg' : 'video/mp4',
          type: 'media',
          isMedia: true,
          quality: body.quality || settings.defaultMediaQuality || 'best',
          formatId: body.formatId || null,
          ...languages,
          audioOnly,
          clipStart,
          clipEnd,
          sponsorBlock,
          proxyUrl: body.proxyUrl !== undefined || proxyPolicy !== 'inherit' ? proxyUrl : undefined,
          proxyPolicy,
          proxy: proxyPolicy !== 'inherit' || body.proxy ? { policy: proxyPolicy, url: proxyUrl, required: proxyRequired } : undefined,
          autoStart,
          paused: !queued,
          status: queued ? 'queued' : 'paused',
          statusText: queued ? 'Sırada' : 'Duraklatıldı',
          priority,
          scheduledAt: Number.isFinite(scheduledAt) ? scheduledAt : null,
          resumable: true,
          supportsRanges: true,
          connections,
          expectedHash,
          checksum: expectedHash,
          headers: storedHeaders,
          headersOrigin: initialOrigin,
          allowPrivateNetwork,
          clientRole: auth.role,
          clientId: auth.clientId || null,
          clientJobId,
          mediaInfo: body.title ? { title: body.title } : undefined,
          source: body.source || (auth.role === 'extension' ? 'extension' : 'ui')
        }, { sync: Boolean(clientJobId || auth.role === 'extension') });
        if (bridgeEntry) bridgeEntry.taskId = task.id;
        if (autoStart) store.scheduleQueue();
        return sanitizeTaskForClient(task);
      }

      const cdName =
        typeof categorizer.parseContentDisposition === 'function' && probeData?.contentDisposition
          ? categorizer.parseContentDisposition(probeData.contentDisposition)
          : '';

      const resolved = categorizer.resolveTargetPath({
        url: rawUrl,
        finalUrl: resolvedUrl,
        headers: probeData?.headers || {},
        contentDisposition: probeData?.contentDisposition || '',
        contentType: probeData?.contentType || (preview ? body.mimeType : context.confirmation?.mimeType) || '',
        explicitFilename: body.filename || probeData?.suggestedFilename || cdName || '',
        fallbackCategory: ['Music', 'Video'].includes(fallbackCategory) ? fallbackCategory : null,
        overrideCategory,
        baseDownloadDir: settings.baseDownloadDir,
        savePath: explicitSavePath,
        ensureDir: !preview,
        collisionPolicy: settings.collisionPolicy,
        collisionStyle: settings.collisionStyle,
        customCategoryRules: settings.customCategoryRules,
        settings,
        reservedPaths: store.getReservedPaths()
      });

      if (preview) return requestConfirmation(body, auth, scopedBridgeKey, resolved, headers);

      const etag = body.etag || probeData?.etag || null;
      const lastModified = body.lastModified || probeData?.lastModified || null;
      const validator = body.validator || parseValidatorFromProbe(probeData) || (etag || lastModified ? { etag, lastModified, totalBytes: probeData?.totalBytes ?? null } : null);

      const task = store.createDownload({
        id: taskId,
        url: rawUrl,
        initialUrl: rawUrl,
        finalUrl: resolvedUrl,
        resolvedUrl,
        pageUrl: body.pageUrl || storedHeaders.referer || '',
        filename: resolved.filename,
        extension: resolved.extension,
        category: resolved.category,
        categoryId: resolved.categoryId,
        tag: body.tag || resolved.tag || '',
        matchedRuleId: resolved.matchedRuleId || null,
        dirPath: resolved.dirPath,
        savePath: resolved.savePath,
        tempPath: `${resolved.savePath}.part.${taskId}.voltdm`,
        fileCreatedByTask: false,
        mimeType: probeData?.contentType || context.confirmation?.mimeType || 'application/octet-stream',
        type: 'http',
        isMedia: false,
        proxyUrl: body.proxyUrl !== undefined || proxyPolicy !== 'inherit' ? proxyUrl : undefined,
        proxyPolicy,
        proxy: proxyPolicy !== 'inherit' || body.proxy ? { policy: proxyPolicy, url: proxyUrl, required: proxyRequired } : undefined,
        autoStart,
        paused: !queued,
        status: queued ? 'queued' : 'paused',
        statusText: queued ? 'Sırada' : 'Duraklatıldı',
        priority,
        scheduledAt: Number.isFinite(scheduledAt) ? scheduledAt : null,
        totalBytes: probeData?.totalBytes ?? context.confirmation?.totalSize ?? null,
        resumable: probeData ? Boolean(probeData.supportsRanges) : true,
        supportsRanges: probeData ? Boolean(probeData.supportsRanges) : true,
        connections,
        minSplitBytes: Number(body.minSplitBytes || settings.minSplitBytes || 524288),
        expectedHash,
        checksum: expectedHash,
        etag,
        lastModified,
        validator,
        headers: storedHeaders,
        headersOrigin: initialOrigin,
        allowPrivateNetwork,
        clientRole: auth.role,
        clientId: auth.clientId || null,
        clientJobId,
        source: body.source || (auth.role === 'extension' ? 'extension' : 'ui')
      }, { sync: Boolean(clientJobId || auth.role === 'extension') });
      if (bridgeEntry) bridgeEntry.taskId = task.id;
      if (autoStart) store.scheduleQueue();
      return sanitizeTaskForClient(task);
    };

    if (!clientJobId) {
      return runEnqueue(null);
    }

    const bridgeEntry = {
      taskId: null,
      clientId: auth.clientId || null,
      status: 'accepting',
      canceled: false,
      clientJobId,
      controller: new AbortController(),
      promise: null,
      createdAt: Date.now()
    };
    if (inFlightBridgeJobs.size >= 500) throw Object.assign(new Error('Bridge busy'), { statusCode: 429 });
    recentBridgeJobs.delete(scopedBridgeKey);
    inFlightBridgeJobs.set(scopedBridgeKey, bridgeEntry);
    const promise = runEnqueue(bridgeEntry).finally(() => {
      inFlightBridgeJobs.delete(scopedBridgeKey);
      if (!bridgeEntry.taskId && !pendingForJob(scopedBridgeKey)) {
        recentBridgeJobs.set(scopedBridgeKey, {
          clientJobId,
          clientId: bridgeEntry.clientId,
          status: bridgeEntry.canceled ? 'canceled' : 'failed',
          expiresAt: Date.now() + 60000
        });
        if (recentBridgeJobs.size > 500) recentBridgeJobs.delete(recentBridgeJobs.keys().next().value);
      }
    });
    bridgeEntry.promise = promise;
    return await promise;
  }

  async function pauseAllTasksAndWait() {
    _pauseAllInProgress = true;
    store.setDispatchSuspended?.(true);
    try {
      if (typeof store.pauseAll === 'function') {
        const pausedCount = await store.pauseAll(async (task) => {
          const job = activeJobs.get(task.id);
          if (job) {
            await job.pause?.();
          }
        });
        await httpEngine.httpDownloader?.pauseAllActive?.().catch(() => {});
        await mediaEngine.pauseAll?.().catch(() => {});
        store.flushSync?.();
        return pausedCount?.pausedCount ?? pausedCount;
      }

      const all = store.getAllDownloads();
      let pausedCount = 0;
      const pausePromises = [];
      for (const task of all) {
        if (['downloading', 'probing', 'muxing', 'verifying', 'queued'].includes(task.status)) {
          const job = activeJobs.get(task.id);
          if (job) {
            pausePromises.push(
              Promise.resolve(job.pause?.()).catch(() => {})
            );
          } else {
            store.updateDownload(
              task.id,
              { status: 'paused', statusText: 'Duraklatıldı', speedBps: 0, activeConnections: 0 },
              { immediate: true }
            );
          }
          pausedCount++;
        }
      }
      await Promise.allSettled(pausePromises);
      await httpEngine.httpDownloader?.pauseAllActive?.().catch(() => {});
      await mediaEngine.pauseAll?.().catch(() => {});
      store.flushSync?.();
      return pausedCount;
    } finally {
      _pauseAllInProgress = false;
      if (!_shuttingDown && !_schedulerPausedWindow) {
        store.setDispatchSuspended?.(false);
      }
    }
  }

  function evaluateSchedulerLoop() {
    if (!initialized || _shuttingDown) return;
    const settings = getRawSettings();
    applyBandwidth();
    const scheduler = settings.scheduler;
    const now = Date.now();

    if (scheduler && scheduler.enabled) {
      const inWindow =
        typeof store.isWithinScheduleWindow === 'function'
          ? store.isWithinScheduleWindow(now)
          : isWithinScheduleWindowLocal(scheduler, now);

      if (!inWindow && scheduler.autoStopOutsideWindow) {
        if (!_schedulerPausedWindow) {
          _schedulerPausedWindow = true;
          store.setDispatchSuspended?.(true);
          for (const task of store.getAllDownloads()) {
            // Queued tasks remain scheduled across window changes and restarts.
            if (['downloading', 'probing', 'muxing', 'verifying'].includes(task.status)) {
              windowAutoPausedIds.add(task.id);
              const job = activeJobs.get(task.id);
              if (job) {
                Promise.resolve(job.pause?.()).catch(() => {});
              } else {
                store.updateDownload(
                  task.id,
                  { status: 'paused', statusText: 'Çalışma penceresi dışında duraklatıldı', speedBps: 0, activeConnections: 0 },
                  { immediate: true }
                );
              }
            }
          }
        }
        return;
      }

      if (inWindow && _schedulerPausedWindow) {
        _schedulerPausedWindow = false;
        store.setDispatchSuspended?.(false);
        for (const id of windowAutoPausedIds) {
          const t = store.getDownload(id);
          if (t && t.status === 'paused') {
            store.updateDownload(id, { status: 'queued', statusText: 'Sırada' }, { immediate: true });
          }
        }
        windowAutoPausedIds.clear();
        if (!_pauseAllInProgress) store.scheduleQueue();
        return;
      }
    } else if (_schedulerPausedWindow) {
      _schedulerPausedWindow = false;
      store.setDispatchSuspended?.(false);
    }

    const readyScheduled = store.hasReadyQueuedTask(now);
    if (readyScheduled && !_pauseAllInProgress && !_schedulerPausedWindow) {
      store.scheduleQueue();
    }
  }

  const schedulerTimer = setInterval(() => {
    pruneBridgeJobs();
    evaluateSchedulerLoop();
  }, 1000);
  schedulerTimer.unref();

  const server = http.createServer(async (req, res) => {
    const activePort = getActivePort();
    try {
      if (!isValidLoopbackHostHeader(req.headers.host, activePort)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, error: 'Geçersiz Host başlığı (DNS rebinding engeli)' }));
        return;
      }

      await ensureInit();

      const parsedUrl = new URL(req.url, `http://${req.headers.host}`);
      const pathname = parsedUrl.pathname;
      const method = req.method.toUpperCase();
      const isApiRoute = pathname.startsWith('/api/');

      if (method === 'OPTIONS') {
        if (isApiRoute && isUntrustedRequestSource(req, activePort)) {
          res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'Yetkisiz kaynak (CORS)' }));
          return;
        }
        applyCorsHeaders(req, res, activePort);
        res.setHeader('Access-Control-Max-Age', '86400');
        res.writeHead(204);
        res.end();
        return;
      }

      if (isApiRoute && isUntrustedRequestSource(req, activePort)) {
        return sendJson(req, res, 403, { ok: false, error: 'Yetkisiz kaynak (CORS)' }, activePort);
      }

      if (isApiRoute && parsedUrl.searchParams.has('token')) {
        return sendJson(
          req,
          res,
          401,
          { ok: false, error: 'Yetkisiz istek: URL query parametresi ile token kabul edilmez' },
          activePort
        );
      }

      // Public / Auth-Aware Health Check (#49)
      if (method === 'GET' && pathname === '/api/health') {
        const auth = authenticateRequest(req, parsedUrl);
        if (auth.authenticated && auth.role === 'admin') {
          return sendJson(req, res, 200, buildDetailedHealthPayload(), activePort);
        }
        return sendJson(req, res, 200, buildMinimalHealthPayload(), activePort);
      }

      // Token endpoint (#2): NEVER returns token to unauthenticated/headerless requests
      if (method === 'GET' && (pathname === '/api/auth/token' || pathname === '/api/bridge/token')) {
        if (isUntrustedRequestSource(req, activePort, { checkReferer: true })) {
          return sendJson(req, res, 403, { ok: false, error: 'Yetkisiz token talebi' }, activePort);
        }
        const auth = authenticateRequest(req, parsedUrl);
        if (!auth.authenticated) {
          return sendJson(
            req,
            res,
            401,
            { ok: false, error: 'Yetkilendirme gerekli: X-Siphra-Token sağlayın veya /api/bridge/pair kullanın' },
            activePort
          );
        }
        if (auth.role === 'admin') {
          return sendJson(req, res, 200, { ok: true, role: 'admin', token: getAdminToken() }, activePort);
        }
        // SEC-HIGH: Never escalate an isolated per-client extension token to the shared global extensionToken
        if (auth.method === 'client-token' || auth.clientId) {
          return sendJson(
            req,
            res,
            200,
            { ok: true, role: 'extension', clientId: auth.clientId || null, isolated: true },
            activePort
          );
        }
        return sendJson(req, res, 200, { ok: true, role: 'extension', token: getExtensionToken() }, activePort);
      }

      // HttpOnly Session Cookie creation / validation for Web UI (#2)
      if (pathname === '/api/auth/session') {
        if (method === 'DELETE') {
          const cookies = parseCookiesHeader(req.headers.cookie);
          const sidSiphra = cookies.get('siphra_session');
          const sidLegacy = cookies.get('voltdm_session');
          const revokedSids = new Set([sidSiphra, sidLegacy].filter(Boolean));
          for (const sid of revokedSids) {
            activeSessions.delete(sid);
          }
          if (revokedSids.size > 0) {
            for (const [sock, meta] of wsClients.entries()) {
              if (meta?.sessionId && revokedSids.has(meta.sessionId)) {
                wsClients.delete(sock);
                try {
                  if (!sock.destroyed && sock.writable) {
                    sock.write(encodeWsCloseFrame(4001, 'Session logged out'));
                  }
                  sock.end();
                } catch {}
              }
            }
            for (const [sseRes, meta] of sseClients.entries()) {
              if (meta?.sessionId && revokedSids.has(meta.sessionId)) {
                sseClients.delete(sseRes);
                try {
                  if (!sseRes.destroyed && !sseRes.writableEnded) {
                    sseRes.write('event: auth_revoked\ndata: {"reason":"session_logout"}\n\n');
                    sseRes.end();
                  }
                } catch {}
              }
            }
          }
          res.setHeader('Set-Cookie', [
            'siphra_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0',
            'voltdm_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'
          ]);
          return sendJson(req, res, 200, { ok: true, authenticated: false }, activePort);
        }
        if (method === 'POST' || method === 'GET') {
          const auth = authenticateRequest(req, parsedUrl);
          if (!auth.authenticated) {
            return sendJson(req, res, 401, { ok: false, error: 'Geçersiz veya eksik oturum tokenı' }, activePort);
          }
          if (method === 'POST' || !auth.sessionId) {
            const sid = crypto.randomBytes(24).toString('hex');
            activeSessions.set(sid, {
              role: auth.role,
              tokenFingerprint: auth.tokenFingerprint,
              createdAt: Date.now(),
              expiresAt: Date.now() + SESSION_TTL_MS
            });
            while (activeSessions.size > 200) {
              const oldest = activeSessions.keys().next().value;
              activeSessions.delete(oldest);
            }
            res.setHeader('Set-Cookie', `siphra_session=${sid}; HttpOnly; SameSite=Strict; Path=/`);
          }
          return sendJson(req, res, 200, { ok: true, role: auth.role, authenticated: true }, activePort);
        }
      }

      // Zero-Click Automatic Extension Pairing (strict loopback + browser-enforced chrome-extension:// or moz-extension:// Origin)
      if (method === 'POST' && (pathname === '/api/pair/auto' || pathname === '/api/bridge/pair/auto')) {
        const rawSettings = getRawSettings();
        if (rawSettings.autoPairExtensions === false) {
          return sendJson(
            req,
            res,
            403,
            { ok: false, autoPairDisabled: true, error: 'Otomatik eşleştirme ayarlarda devre dışı bırakılmış' },
            activePort
          );
        }
        if (!isLoopbackRemoteAddress(req.socket?.remoteAddress)) {
          return sendJson(
            req,
            res,
            403,
            { ok: false, error: 'Otomatik eşleştirme yalnızca yerel loopback bağlantısından yapılabilir' },
            activePort
          );
        }
        const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
        if (!origin || !isStrictAutoPairExtensionOrigin(origin)) {
          return sendJson(
            req,
            res,
            403,
            { ok: false, error: 'Otomatik eşleştirme yalnızca tarayıcı uzantısı kaynağından (chrome-extension:// veya moz-extension://) yapılabilir' },
            activePort
          );
        }
        const rawInstance =
          req.headers['x-siphra-client-instance'] ||
          req.headers['x-voltdm-client-instance'] ||
          '';
        const clientInstanceId = typeof rawInstance === 'string' ? rawInstance.trim() : '';
        if (!clientInstanceId || !/^[a-z0-9_-]{8,128}$/i.test(clientInstanceId)) {
          return sendJson(
            req,
            res,
            400,
            { ok: false, error: 'Geçersiz veya eksik X-Siphra-Client-Instance başlığı' },
            activePort
          );
        }

        // Verify Siphra extension client identity header & optional origin allowlist
        const clientHeader = String(req.headers['x-siphra-client'] || req.headers['x-voltdm-client'] || '').trim().toLowerCase();
        if (clientHeader !== 'siphra-extension' && clientHeader !== 'voltdm-extension') {
          return sendJson(
            req,
            res,
            403,
            { ok: false, error: 'Geçersiz veya eksik X-Siphra-Client uzantı kimlik başlığı' },
            activePort
          );
        }
        if (Array.isArray(rawSettings.allowedExtensionOrigins) && rawSettings.allowedExtensionOrigins.length > 0) {
          const allowedSet = new Set(rawSettings.allowedExtensionOrigins.map((o) => String(o || '').trim().toLowerCase()));
          if (!allowedSet.has(origin.toLowerCase())) {
            return sendJson(
              req,
              res,
              403,
              { ok: false, error: 'Bu uzantı kaynağı izin verilenler listesinde değil' },
              activePort
            );
          }
        }

        const now = Date.now();
        if (now > autoPairAttemptState.resetAt) {
          autoPairAttemptState.count = 0;
          autoPairAttemptState.resetAt = now + 60 * 1000;
        }
        if (autoPairAttemptState.count >= 30) {
          return sendJson(req, res, 429, { ok: false, error: 'Çok fazla otomatik eşleştirme isteği' }, activePort);
        }
        autoPairAttemptState.count += 1;

        const body = await parseJsonBody(req).catch(() => ({}));
        const extName = typeof body.extensionName === 'string' ? body.extensionName.trim() : '';
        const extVersion = typeof body.extensionVersion === 'string' ? body.extensionVersion.trim() : '';
        if (extName && !/(siphra|voltdm)/i.test(extName)) {
          return sendJson(req, res, 403, { ok: false, error: 'Bilinmeyen uzantı manifest kimliği' }, activePort);
        }
        if (extVersion && !/^\d+\.\d+(?:\.\d+)*$/.test(extVersion)) {
          return sendJson(req, res, 400, { ok: false, error: 'Geçersiz uzantı sürüm biçimi' }, activePort);
        }
        try {
          const { token, record } = issuePairedClientToken({
            clientInstanceId,
            origin,
            browser: body.browser || (origin.startsWith('moz-extension://') ? 'firefox-zen' : 'chromium'),
            extensionName: body.extensionName || 'Siphra',
            extensionVersion: body.extensionVersion || '',
            pairingMethod: 'auto'
          });
          broadcast('paired_clients:updated', buildPairedClientsSummary());
          return sendJson(
            req,
            res,
            200,
            {
              ok: true,
              paired: true,
              autoPaired: true,
              role: 'extension',
              clientId: record.clientId,
              browser: record.browser,
              browserLabel: formatBrowserLabel(record.browser),
              createdAt: record.createdAt,
              lastSeenAt: record.lastSeenAt,
              token
            },
            activePort
          );
        } catch (err) {
          return sendJson(
            req,
            res,
            err.statusCode || 403,
            {
              ok: false,
              error: err.message || 'Otomatik eşleştirme başarısız',
              ...(err.autoPairDisabled ? { autoPairDisabled: true } : {}),
              ...(err.revoked ? { revoked: true } : {})
            },
            activePort
          );
        }
      }

      // Extension Pairing Redemption (#2) — Manual Fallback (now also issues isolated per-client token)
      if (method === 'POST' && (pathname === '/api/bridge/pair' || pathname === '/api/auth/pair')) {
        if (isUntrustedRequestSource(req, activePort, { checkReferer: true })) {
          return sendJson(req, res, 403, { ok: false, error: 'Yetkisiz eşleştirme kaynağı' }, activePort);
        }
        const now = Date.now();
        if (now > pairAttemptState.resetAt) {
          pairAttemptState.count = 0;
          pairAttemptState.resetAt = now + 60 * 1000;
        }
        if (pairAttemptState.count >= 15) {
          return sendJson(req, res, 429, { ok: false, error: 'Çok fazla başarısız eşleştirme denemesi' }, activePort);
        }

        const body = await parseJsonBody(req);
        const rawCode =
          body.pairingCode ||
          req.headers['x-siphra-pairing-code'] ||
          req.headers['x-voltdm-pairing-code'] ||
          '';
        const candidate = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
        let matchedKey = null;
        for (const [code, meta] of pairingCodes.entries()) {
          if (meta.expiresAt <= now) {
            pairingCodes.delete(code);
            continue;
          }
          if (candidate && isValidApiToken(candidate, code)) {
            matchedKey = code;
          }
        }
        if (!matchedKey) {
          pairAttemptState.count += 1;
          return sendJson(
            req,
            res,
            401,
            { ok: false, error: 'Geçersiz veya süresi dolmuş eşleştirme kodu' },
            activePort
          );
        }
        pairingCodes.delete(matchedKey);
        pairAttemptState.count = 0;
        const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
        const rawInstance =
          req.headers['x-siphra-client-instance'] ||
          req.headers['x-voltdm-client-instance'] ||
          body.clientInstanceId ||
          '';
        const { token, record } = issuePairedClientToken({
          clientInstanceId: typeof rawInstance === 'string' ? rawInstance : '',
          origin,
          browser: body.browser || (origin.startsWith('moz-extension://') ? 'firefox-zen' : 'extension'),
          extensionName: body.extensionName || 'Siphra',
          extensionVersion: body.extensionVersion || '',
          pairingMethod: 'manual'
        });
        broadcast('paired_clients:updated', buildPairedClientsSummary());
        return sendJson(
          req,
          res,
          200,
          {
            ok: true,
            paired: true,
            role: 'extension',
            clientId: record.clientId,
            browser: record.browser,
            browserLabel: formatBrowserLabel(record.browser),
            lastSeenAt: record.lastSeenAt,
            token
          },
          activePort
        );
      }

      // Enforce authentication & role authorization on all protected /api/* routes
      let auth = { authenticated: true, role: 'admin' };
      if (isApiRoute && requireAuth) {
        auth = authenticateRequest(req, parsedUrl);
        if (!auth.authenticated) {
          return sendJson(
            req,
            res,
            401,
            { ok: false, error: 'Yetkisiz istek: geçersiz veya eksik X-Siphra-Token' },
            activePort
          );
        }
        if (auth.role === 'extension' && !isExtensionRouteAllowed(method, pathname)) {
          return sendJson(
            req,
            res,
            403,
            { ok: false, error: 'Bu işlem tarayıcı uzantısı rolüyle yasaktır (403 Forbidden)' },
            activePort
          );
        }
      }

      if (method === 'GET' && pathname === '/api/status') {
        return sendJson(req, res, 200, buildDetailedHealthPayload(), activePort);
      }

      if (method === 'GET' && pathname === '/api/system/disk') {
        const settings = sanitizeSettingsForClient();
        const targetDir = path.resolve(settings.baseDownloadDir || categorizer.getDefaultDownloadsDir());
        let probeDir = targetDir;
        while (probeDir && !fs.existsSync(probeDir)) {
          const parent = path.dirname(probeDir);
          if (parent === probeDir) break;
          probeDir = parent;
        }
        try {
          if (typeof fs.statfsSync !== 'function') {
            return sendJson(req, res, 501, { ok: false, error: 'fs.statfsSync bu Node sürümünde desteklenmiyor' }, activePort);
          }
          const st = fs.statfsSync(probeDir);
          const bsize = Number(st.bsize || 0);
          const totalBytes = bsize * Number(st.blocks || 0);
          const freeBytes = bsize * Number(st.bfree || 0);
          const availableBytes = bsize * Number(st.bavail !== undefined ? st.bavail : (st.bfree || 0));
          const usedBytes = Math.max(0, totalBytes - freeBytes);
          const usedPercent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0;
          return sendJson(
            req,
            res,
            200,
            {
              ok: true,
              path: targetDir,
              freeBytes,
              availableBytes,
              totalBytes,
              usedBytes,
              usedPercent
            },
            activePort
          );
        } catch (err) {
          return sendJson(
            req,
            res,
            500,
            { ok: false, path: targetDir, error: `Disk bilgisi alınamadı: ${err.message}` },
            activePort
          );
        }
      }

      if (method === 'GET' && pathname === '/api/stats/analytics') {
        return sendJson(req, res, 200, { ok: true, ...store.getAnalyticsSummary() }, activePort);
      }

      if (method === 'GET' && pathname === '/api/stats/summary') {
        const allTasks = store.getAllDownloads();
        let completedCount = 0;
        let activeCount = 0;
        let queuedCount = 0;
        let pausedCount = 0;
        let failedCount = 0;
        let totalBytesDownloaded = 0;
        let currentSpeedBps = 0;
        const activeList = [];

        for (const t of allTasks) {
          if (!t) continue;
          const st = String(t.status || '');
          const bytes = Number(t.downloadedBytes || t.bytesWritten || (st === 'completed' ? t.totalBytes : 0) || 0);
          if (bytes > 0) totalBytesDownloaded += bytes;

          if (st === 'completed') {
            completedCount += 1;
          } else if (st === 'downloading' || st === 'probing' || st === 'muxing' || st === 'verifying') {
            activeCount += 1;
            const spd = Number(t.speedBps || 0);
            if (spd > 0) currentSpeedBps += spd;
            if (auth.role === 'admin' && activeList.length < 5) {
              const total = Number(t.totalBytes || 0);
              activeList.push({
                id: t.id,
                filename: t.filename || t.title || 'download',
                status: st,
                speedBps: spd,
                progress: total > 0 ? Math.min(100, Math.round((bytes / total) * 100)) : 0
              });
            }
          } else if (st === 'queued') {
            queuedCount += 1;
          } else if (st === 'paused') {
            pausedCount += 1;
          } else if (st === 'failed' || st === 'expired_url') {
            failedCount += 1;
          }
        }

        return sendJson(
          req,
          res,
          200,
          {
            ok: true,
            ...store.getBandwidthState(),
            totalDownloads: allTasks.length,
            completedCount,
            activeCount,
            queuedCount,
            pausedCount,
            failedCount,
            totalBytesDownloaded,
            currentSpeedBps,
            pairedClientsCount: pairedClients.size,
            activePairedClientsCount: buildPairedClientsSummary().activeCount,
            ...(auth.role === 'admin' ? { activeDownloads: activeList } : {})
          },
          activePort
        );
      }

      if (method === 'GET' && pathname === '/api/paths') {
        const settings = sanitizeSettingsForClient();
        return sendJson(req, res, 200, { ok: true, paths: getPublicProjectPaths(settings) }, activePort);
      }

      if (method === 'GET' && pathname === '/api/scheduler') {
        const settings = sanitizeSettingsForClient();
        const state =
          typeof store.getSchedulerState === 'function'
            ? store.getSchedulerState()
            : {
                scheduler: settings.scheduler || { enabled: false },
                inWindow: isWithinScheduleWindowLocal(settings.scheduler)
              };
        return sendJson(req, res, 200, { ok: true, ...state }, activePort);
      }

      if (method === 'GET' && (pathname === '/api/pair/status' || pathname === '/api/bridge/pair/status')) {
        const rawSettings = getRawSettings();
        if (auth.role === 'extension') {
          const selfRec = auth.clientId ? pairedClients.get(auth.clientId) : null;
          return sendJson(
            req,
            res,
            200,
            {
              ok: true,
              paired: true,
              role: 'extension',
              autoPairExtensions: rawSettings.autoPairExtensions !== false,
              clientId: selfRec?.clientId || auth.clientId || null,
              browser: selfRec?.browser || auth.browser || 'extension',
              browserLabel: formatBrowserLabel(selfRec?.browser || auth.browser || 'extension'),
              extensionName: selfRec?.extensionName || 'Siphra',
              extensionVersion: selfRec?.extensionVersion || '',
              pairingMethod: selfRec?.pairingMethod || 'auto',
              createdAt: selfRec?.createdAt || null,
              lastSeenAt: selfRec?.lastSeenAt || Date.now()
            },
            activePort
          );
        }
        const summary = buildPairedClientsSummary();
        return sendJson(
          req,
          res,
          200,
          {
            ok: true,
            autoPairExtensions: rawSettings.autoPairExtensions !== false,
            count: summary.count,
            activeCount: summary.activeCount,
            byBrowser: summary.byBrowser,
            clients: summary.clients,
            installPaths: getAdminExtensionInstallPaths(rawSettings)
          },
          activePort
        );
      }

      if (method === 'GET' && (pathname === '/api/pair/clients' || pathname === '/api/bridge/clients')) {
        const rawSettings = getRawSettings();
        const summary = buildPairedClientsSummary();
        return sendJson(
          req,
          res,
          200,
          {
            ok: true,
            autoPairExtensions: rawSettings.autoPairExtensions !== false,
            count: summary.count,
            activeCount: summary.activeCount,
            byBrowser: summary.byBrowser,
            clients: summary.clients,
            installPaths: getAdminExtensionInstallPaths(rawSettings)
          },
          activePort
        );
      }

      const revokeClientMatch = pathname.match(/^\/api\/(?:pair|bridge)\/clients\/([^/]+)$/);
      if (method === 'DELETE' && revokeClientMatch) {
        const targetClientId = decodeURIComponent(revokeClientMatch[1]);
        const revoked = revokePairedClient(targetClientId);
        if (!revoked) {
          return sendJson(req, res, 404, { ok: false, error: 'Eşleştirilmiş istemci bulunamadı' }, activePort);
        }
        broadcast('paired_clients:updated', buildPairedClientsSummary());
        return sendJson(req, res, 200, { ok: true, revoked: true, clientId: targetClientId }, activePort);
      }

      if (method === 'POST' && (pathname === '/api/bridge/pair-code' || pathname === '/api/auth/pair-code')) {
        const now = Date.now();
        for (const [code, meta] of pairingCodes.entries()) {
          if (meta.expiresAt <= now) pairingCodes.delete(code);
        }
        while (pairingCodes.size >= MAX_PAIRING_CODES) {
          const oldest = pairingCodes.keys().next().value;
          pairingCodes.delete(oldest);
        }
        const pairingCode = crypto.randomBytes(4).toString('hex').toUpperCase();
        const expiresAt = now + PAIRING_CODE_TTL_MS;
        pairingCodes.set(pairingCode, { createdAt: now, expiresAt });
        return sendJson(req, res, 200, { ok: true, pairingCode, expiresAt }, activePort);
      }

      if (method === 'POST' && pathname === '/api/system/open-path') {
        const body = await parseJsonBody(req).catch(() => ({}));
        const settings = getRawSettings();
        const resolved = resolveSafeProjectOpenPath(body, settings, categorizer);
        if (!resolved) {
          return sendJson(req, res, 403, { ok: false, error: 'İzin verilmeyen veya geçersiz yol' }, activePort);
        }
        if (fs.existsSync(resolved)) {
          const stat = fs.statSync(resolved);
          await openInWindowsExplorer(resolved, { selectFile: stat.isFile() });
          return sendJson(req, res, 200, { ok: true, path: formatWinExplorerPath(resolved), selected: stat.isFile() }, activePort);
        }
        const parentDir = path.dirname(resolved);
        if (fs.existsSync(parentDir)) {
          await openInWindowsExplorer(parentDir, { selectFile: false });
          return sendJson(req, res, 200, { ok: true, path: formatWinExplorerPath(parentDir), selected: false }, activePort);
        }
        return sendJson(req, res, 404, { ok: false, error: 'Belirtilen yol diskte bulunamadı' }, activePort);
      }

      if (method === 'POST' && pathname === '/api/auth/rotate') {
        const body = await parseJsonBody(req).catch(() => ({}));
        const scope = body.scope === 'extension' || body.scope === 'all' ? body.scope : 'admin';
        let nextAdminToken = null;
        let nextExtToken = null;

        if (scope === 'admin' || scope === 'all') {
          runtimeEnvAdminToken = '';
          nextAdminToken = store.rotateApiToken();
        }
        if (scope === 'extension' || scope === 'all') {
          if (typeof store.rotateExtensionToken === 'function') {
            nextExtToken = store.rotateExtensionToken();
          } else {
            fallbackExtensionToken = crypto.randomBytes(24).toString('hex');
            nextExtToken = fallbackExtensionToken;
          }
          for (const id of pairedClients.keys()) revokedClients.add(id);
          pairedClients.clear();
          savePairedClientsSync(true);
          broadcast('paired_clients:updated', buildPairedClientsSummary());
        }
        revokeCredentialsByScope(scope);
        return sendJson(
          req,
          res,
          200,
          {
            ok: true,
            scope,
            ...(nextAdminToken ? { token: nextAdminToken } : {}),
            ...(nextExtToken ? { extensionTokenRotated: true } : {})
          },
          activePort
        );
      }

      if (method === 'POST' && pathname === '/api/shutdown') {
        sendJson(
          req,
          res,
          200,
          { ok: true, shuttingDown: true, instanceId, pid: process.pid },
          activePort
        );
        setImmediate(async () => {
          await gracefulShutdown('api_shutdown').catch(() => {});
          if (require.main === module) {
            process.exit(0);
          }
        });
        return;
      }

      // SSE Real-time Event Stream (#41 backpressure & max subscribers)
      if (method === 'GET' && pathname === '/api/events') {
        if (sseClients.size >= MAX_SSE_CLIENTS) {
          return sendJson(req, res, 503, { ok: false, error: 'Maksimum SSE istemci sınırına ulaşıldı' }, activePort);
        }
        applyCorsHeaders(req, res, activePort);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive'
        });
        res.write(`data: ${JSON.stringify(buildInitPayload())}\n\n`);
        sseClients.set(res, {
          role: auth.role,
          tokenFingerprint: auth.tokenFingerprint || '',
          sessionId: auth.sessionId || null,
          dropCount: 0
        });
        req.on('close', () => sseClients.delete(res));
        res.on('close', () => sseClients.delete(res));
        return;
      }

      // List Downloads / Tasks
      if (method === 'GET' && (pathname === '/api/downloads' || pathname === '/api/tasks')) {
        const category = parsedUrl.searchParams.get('category') || '';
        const status = parsedUrl.searchParams.get('status') || '';
        const search = parsedUrl.searchParams.get('search') || '';
        const downloads = getAllPublicDownloads({ category, status, search });
        const stats = store.getCategoryStats();
        const settings = sanitizeSettingsForClient();
        return sendJson(
          req,
          res,
          200,
          {
            ok: true,
            downloads,
            tasks: downloads,
            pendingAction: pendingActionSnapshot(),
            categories: stats.categories || settings.categories,
            stats,
            settings,
            baseDownloadDir: settings.baseDownloadDir
          },
          activePort
        );
      }

      // Probe URL (Direct File vs Video/Stream)
      if (method === 'POST' && pathname === '/api/media/playlist/probe') {
        if (auth.role !== 'admin') return sendJson(req, res, 403, { ok: false, error: 'Forbidden' }, activePort);
        const body = await parseJsonBody(req);
        if (!isValidHttpUrl(body.url)) {
          return sendJson(req, res, 400, { ok: false, error: 'Invalid playlist URL' }, activePort);
        }
        const url = body.url.trim();
        await assertPublicNetworkTarget(url);
        if (res.destroyed) return;
        const controller = new AbortController();
        const disconnect = () => controller.abort();
        res.once('close', disconnect);
        try {
          const result = await mediaEngine.probePlaylist(url, { signal: controller.signal });
          if (!res.destroyed) return sendJson(req, res, 200, result, activePort);
        } finally {
          res.removeListener('close', disconnect);
        }
        return;
      }

      if (method === 'POST' && (pathname === '/api/probe' || pathname === '/api/media/probe')) {
        const body = await parseJsonBody(req);
        if (!isValidHttpUrl(body.url)) {
          return sendJson(req, res, 400, { ok: false, error: 'Geçerli bir HTTP/HTTPS URL gereklidir' }, activePort);
        }
        const targetUrl = body.url.trim();
        const headers = normalizeRequestHeaders(body, { targetUrl });
        const { isAutoProbe, allowPrivateNetwork } = resolvePrivateNetworkPolicy(body, auth);
        if (body.proxyUrl !== undefined && !isValidProxyUrl(body.proxyUrl)) {
          return sendJson(req, res, 400, { ok: false, error: 'Geçersiz proxyUrl formatı' }, activePort);
        }

        const probeAbort = new AbortController();
        const onProbeClose = () => {
          if (!res.writableEnded) {
            try {
              probeAbort.abort();
            } catch {}
          }
        };
        res.once('close', onProbeClose);
        let result;
        try {
          result = await probeSmartUrl(targetUrl, headers, {
            proxyUrl: body.proxyUrl !== undefined ? String(body.proxyUrl || '').trim() : undefined,
            isAutoProbe,
            allowPrivateNetwork,
            explicitAllowPrivate: body.allowPrivateNetwork === true && auth.role === 'admin' && !isAutoProbe,
            tabId: body.tabId,
            frameId: body.frameId,
            cookieStoreId: body.cookieStoreId,
            headersOrigin: body.headersOrigin || body.cookieOrigin || getUrlOrigin(targetUrl),
            signal: probeAbort.signal
          });
        } finally {
          res.removeListener('close', onProbeClose);
        }
        if (probeAbort.signal.aborted || res.writableEnded || res.destroyed) {
          return;
        }
        if (result && result.ok === false) {
          const errStatus =
            result.statusCode >= 400 && result.statusCode < 500 ? result.statusCode : 502;
          return sendJson(req, res, errStatus, result, activePort);
        }
        return sendJson(req, res, 200, result, activePort);
      }

      // Prewarm DNS, Keep-Alive TLS Socket Pool & Probe Cache before user clicks 'İndir' (<2ms non-blocking return)
      if (method === 'POST' && (pathname === '/api/prewarm' || pathname === '/api/media/prewarm')) {
        const body = await parseJsonBody(req);
        if (!isValidHttpUrl(body.url)) {
          return sendJson(req, res, 400, { ok: false, error: 'Geçerli bir HTTP/HTTPS URL gereklidir' }, activePort);
        }
        const targetUrl = body.url.trim();
        const headers = normalizeRequestHeaders(body, { targetUrl });
        const { isAutoProbe, allowPrivateNetwork } = resolvePrivateNetworkPolicy(body, auth);
        if (body.proxyUrl !== undefined && !isValidProxyUrl(body.proxyUrl)) {
          return sendJson(req, res, 400, { ok: false, error: 'Geçersiz proxyUrl formatı' }, activePort);
        }

        // Synchronous literal/label SSRF check before accepting prewarm
        if (!allowPrivateNetwork) {
          try {
            const u = new URL(targetUrl);
            const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
            if (
              !h ||
              h === 'localhost' ||
              h.endsWith('.localhost') ||
              h.endsWith('.local') ||
              h.endsWith('.internal') ||
              (net.isIP(h) && isPrivateOrSpecialIp(h))
            ) {
              return sendJson(req, res, 403, { ok: false, code: 'ERR_SSRF_BLOCKED', error: 'Özel ağ hedefi engellendi' }, activePort);
            }
          } catch {
            return sendJson(req, res, 400, { ok: false, error: 'Geçersiz URL' }, activePort);
          }
        }

        const proxyUrl = body.proxyUrl !== undefined ? String(body.proxyUrl || '').trim() : undefined;
        const isMediaHint = shouldUseMediaEngine(targetUrl, body);

        // Kick off background DNS + keep-alive TLS + probe cache warming in next tick
        setImmediate(() => {
          (async () => {
            try {
              if (!allowPrivateNetwork) {
                await assertPublicNetworkTarget(targetUrl);
              }
              const host = new URL(targetUrl).hostname.replace(/^\[|\]$/g, '');
              if (host && !net.isIP(host)) {
                dns.promises.lookup(host, { all: true }).catch(() => {});
              }
              if (isMediaHint && typeof mediaEngine.prewarmMediaUrl === 'function') {
                await mediaEngine.prewarmMediaUrl(targetUrl, {
                  ...headers,
                  headers,
                  ...(proxyUrl !== undefined ? { proxyUrl } : {}),
                  isAutoProbe,
                  allowPrivateNetwork
                });
              } else if (typeof httpEngine.prewarmConnection === 'function') {
                await httpEngine.prewarmConnection(targetUrl, {
                  headers,
                  headersOrigin: body.headersOrigin || body.cookieOrigin || getUrlOrigin(targetUrl),
                  proxyUrl: proxyUrl !== undefined ? proxyUrl : (getRawSettings().proxyUrl || ''),
                  isAutoProbe,
                  allowPrivateNetwork,
                  tabId: body.tabId,
                  frameId: body.frameId,
                  cookieStoreId: body.cookieStoreId
                });
              }
            } catch {
              // background prewarm is best-effort
            }
          })();
        });

        return sendJson(req, res, 200, { ok: true, prewarming: true, isMedia: isMediaHint, url: targetUrl }, activePort);
      }

      // Bridge Job Status & Cancel (#28)
      const bridgeJobMatch = pathname.match(/^\/api\/bridge\/job\/([^/]+?)(?:\/(cancel))?$/);
      if (bridgeJobMatch) {
        if (auth.role === 'extension' && !auth.clientId) {
          return sendJson(req, res, 403, { ok: false, error: 'Forbidden' }, activePort);
        }
        const clientJobId = decodeURIComponent(bridgeJobMatch[1]);
        const isCancelAction = bridgeJobMatch[2] === 'cancel';
        const scopedJobKey = bridgeKey(auth, clientJobId);
        const pending = pendingForJob(scopedJobKey);
        if (pending && method === 'GET' && !isCancelAction) {
          return sendJson(req, res, 200, { ok: true, found: true, pending: true, pendingId: pending.id }, activePort);
        }
        if (pending && (method === 'DELETE' || isCancelAction)) {
          if (pendingConfirmations.get(pending.id).confirming) {
            return sendJson(req, res, 409, { ok: false, canceled: false }, activePort);
          }
          cancelConfirmation(pending.id);
          return sendJson(req, res, 200, { ok: true, canceled: true, clientJobId }, activePort);
        }
        pruneBridgeJobs();
        const { task, forbidden } = store.findBridgeTask(clientJobId,
          t => auth.role === 'admin' || isExtensionOwnedTask(t, auth));
        let inflightForAuth = inFlightBridgeJobs.get(scopedJobKey) || recentBridgeJobs.get(scopedJobKey);
        if (!task && !inflightForAuth) {
          for (const collection of [inFlightBridgeJobs, recentBridgeJobs]) {
            for (const entry of collection.values()) {
              if (entry.clientJobId !== clientJobId) continue;
              if (auth.role !== 'admin') return sendJson(req, res, 403, { ok: false, error: 'Forbidden' }, activePort);
              inflightForAuth = entry;
              break;
            }
            if (inflightForAuth) break;
          }
          if (forbidden) return sendJson(req, res, 403, { ok: false, error: 'Forbidden' }, activePort);
          if (!inflightForAuth && (method === 'DELETE' || isCancelAction)) {
            return sendJson(req, res, 404, { ok: false, found: false }, activePort);
          }
        }

        if (method === 'GET' && !isCancelAction) {
          if (task) {
            return sendJson(
              req,
              res,
              200,
              {
                ok: true,
                found: true,
                clientJobId,
                ...handoffResult(task)
              },
              activePort
            );
          }
          const inflight = inflightForAuth;
          if (inflight) {
            return sendJson(
              req,
              res,
              200,
              {
                ok: true,
                found: true,
                accepted: false,
                clientJobId,
                status: inflight.canceled ? 'canceled' : inflight.status,
                download: null
              },
              activePort
            );
          }
          return sendJson(
            req,
            res,
            404,
            { ok: false, found: false, accepted: false, status: 'failed', clientJobId, error: 'Köprü işi bulunamadı' },
            activePort
          );
        }

        if (method === 'DELETE' || (method === 'POST' && isCancelAction)) {
          const inflight = inflightForAuth;
          if (inflight) {
            inflight.canceled = true;
            inflight.status = 'canceled';
            try {
              inflight.controller?.abort();
            } catch {}
          }

          if (task) {
            const job = activeJobs.get(task.id);
            if (job) {
              await job.cancel?.().catch(() => {});
              activeJobs.delete(task.id);
            }
            if (store.getDownload(task.id)?.status === 'completed') {
              return sendJson(req, res, 409, { ok: false, canceled: false, ...handoffResult(store.getDownload(task.id)) }, activePort);
            }
            await cleanupTaskSidecars(task);
            store.updateDownload(
              task.id,
              { status: 'canceled', statusText: 'Köprü İptal Edildi', speedBps: 0, activeConnections: 0 },
              { immediate: true }
            );
          }
          return sendJson(
            req,
            res,
            200,
            { ok: true, accepted: false, status: 'canceled', canceled: true, clientJobId, taskId: task?.id || null },
            activePort
          );
        }
      }

      if (method === 'GET' && pathname === '/api/pending-downloads') {
        pruneConfirmations();
        const items = Array.from(pendingConfirmations.values(), entry => entry.item);
        return sendJson(req, res, 200, { ok: true, items }, activePort);
      }

      const pendingMatch = pathname.match(/^\/api\/pending-downloads\/([^/]+)\/(confirm|cancel)$/);
      if (method === 'POST' && pendingMatch) {
        const [, id, action] = pendingMatch;
        const edits = action === 'confirm' ? await parseJsonBody(req) : null;
        pruneConfirmations();
        const entry = pendingConfirmations.get(id);
        if (!entry) return sendJson(req, res, 404, { ok: false, error: 'Onay bulunamadı' }, activePort);
        if (entry.confirming) return sendJson(req, res, 409, { ok: false, error: 'Onay işleniyor' }, activePort);
        if (action === 'cancel') {
          cancelConfirmation(id);
          return sendJson(req, res, 200, { ok: true }, activePort);
        }
        const task = await confirmDownload(entry, edits);
        return sendJson(req, res, 200, { ok: true, task }, activePort);
      }

      // Single downloads: defer browser handoffs until confirmed when enabled.
      if (
        method === 'POST' &&
        (pathname === '/api/downloads' ||
          pathname === '/api/ext/download' ||
          pathname === '/api/tasks' ||
          pathname === '/api/media/download')
      ) {
        const body = await parseJsonBody(req);
        const browserIntercept = pathname === '/api/downloads' && auth.role === 'extension' &&
          body.source === 'browser-intercept';
        const task = await enqueueDownload(body, { auth, browserIntercept });
        if (task.pending) return sendJson(req, res, 202, task, activePort);
        if (body.clientJobId || auth.role === 'extension') {
          const result = handoffResult(task?.id && store.getDownload(task.id));
          return sendJson(req, res, result.accepted ? 201 : 409,
            { ok: result.accepted, ...result, task: result.download }, activePort);
        }
        return sendJson(req, res, 201, { ok: true, download: task, task }, activePort);
      }

      // Batch Preview (#25)
      if (method === 'POST' && pathname === '/api/batch/preview') {
        const body = await parseJsonBody(req);
        const expanded = expandAndValidateBatch({
          urls: body.urls,
          pattern: body.pattern,
          maxItems: MAX_BATCH_ITEMS
        });
        return sendJson(req, res, 200, { ok: true, ...expanded }, activePort);
      }

      // LinkGrabber Parser & Filter
      if (method === 'POST' && (pathname === '/api/links/grab' || pathname === '/api/batch/grab')) {
        const body = await parseJsonBody(req);
        const settings = getRawSettings();
        const links = extractLinksFromInput(body, settings, categorizer);
        return sendJson(req, res, 200, { ok: true, count: links.length, links }, activePort);
      }

      // Batch / Wildcard Grabber (#25)
      if (method === 'POST' && (pathname === '/api/downloads/batch' || pathname === '/api/tasks/batch')) {
        const body = await parseJsonBody(req);
        const batchRequestId =
          typeof body.batchRequestId === 'string' && body.batchRequestId.trim()
            ? body.batchRequestId.trim()
            : null;

        if (batchRequestId && batchHistory.has(batchRequestId)) {
          const prev = batchHistory.get(batchRequestId);
          const downloads = prev.downloads.map(id => store.getPublicDownload(id)).filter(Boolean).map(sanitizeTaskForClient);
          return sendJson(req, res, 200, { ...prev, downloads, count: downloads.length, deduplicated: true }, activePort);
        }

        const expanded = expandAndValidateBatch({
          urls: body.urls,
          pattern: body.pattern,
          maxItems: MAX_BATCH_ITEMS
        });

        if (body.atomic && expanded.invalidItems.length > 0) {
          return sendJson(
            req,
            res,
            400,
            {
              ok: false,
              error: 'Atomik toplu ekleme geçersiz öğeler nedeniyle reddedildi',
              invalidItems: expanded.invalidItems
            },
            activePort
          );
        }

        if (expanded.urls.length === 0) {
          return sendJson(
            req,
            res,
            400,
            {
              ok: false,
              error: 'Geçerli URL listesi veya deseni bulunamadı',
              invalidItems: expanded.invalidItems
            },
            activePort
          );
        }

        const headers = normalizeRequestHeaders(body);
        const settings = getRawSettings();
        const skipProbe = Boolean(body.skipProbe) || expanded.urls.length > 20;

        if (typeof store.addTasksBatch === 'function' && skipProbe) {
          const batchReserved = new Set();
          const items = expanded.urls.map((u) => {
            const taskId = `dl_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
            const combinedReserved = store.getReservedPaths();
            for (const rp of batchReserved) combinedReserved.add(rp);
            const resolved = categorizer.resolveTargetPath({
              url: u,
              overrideCategory: body.category || null,
              baseDownloadDir: settings.baseDownloadDir,
              collisionPolicy: settings.collisionPolicy,
              collisionStyle: settings.collisionStyle,
              customCategoryRules: settings.customCategoryRules,
              settings,
              reservedPaths: combinedReserved
            });
            if (resolved.savePath) batchReserved.add(resolved.savePath);
            return {
              id: taskId,
              url: u,
              initialUrl: u,
              resolvedUrl: u,
              finalUrl: u,
              filename: resolved.filename,
              extension: resolved.extension,
              category: resolved.category,
              categoryId: resolved.categoryId,
              tag: resolved.tag || '',
              dirPath: resolved.dirPath,
              savePath: resolved.savePath,
              tempPath: `${resolved.savePath}.part.${taskId}.voltdm`,
              fileCreatedByTask: false,
              headers,
              headersOrigin: getUrlOrigin(u),
              priority: body.priority === 'high' || body.priority === 'low' ? body.priority : 'normal',
              scheduledAt: parseSchedule(body.scheduledAt),
              autoStart: body.autoStart !== false,
              paused: !shouldQueue(body),
              status: shouldQueue(body) ? 'queued' : 'paused',
              statusText: shouldQueue(body) ? 'Sırada' : 'Duraklatıldı',
              source: body.source || 'batch'
            };
          });
          const resBatch = store.addTasksBatch(items, {
            batchRequestId,
            maxItems: MAX_BATCH_ITEMS,
            atomic: Boolean(body.atomic)
          });
          if (resBatch && resBatch.ok === false) {
            return sendJson(
              req,
              res,
              400,
              {
                ok: false,
                error: resBatch.error || 'Toplu ekleme başarısız',
                invalidItems: [...expanded.invalidItems, ...(resBatch.invalidItems || [])]
              },
              activePort
            );
          }
          const publicDownloads = (resBatch.downloads || []).map(sanitizeTaskForClient);
          const payload = {
            ok: true,
            deduplicated: Boolean(resBatch.deduplicated),
            batchRequestId,
            count: publicDownloads.length,
            downloads: publicDownloads,
            invalidItems: [...expanded.invalidItems, ...(resBatch.invalidItems || [])]
          };
          rememberBatch(batchRequestId, payload);
          if (body.autoStart !== false) store.scheduleQueue();
          return sendJson(req, res, payload.deduplicated ? 200 : 201, payload, activePort);
        }

        const created = [];
        const failedItems = [...expanded.invalidItems];
        for (let i = 0; i < expanded.urls.length; i += 5) {
          const slice = expanded.urls.slice(i, i + 5);
          const batchResults = await Promise.allSettled(
            slice.map((u) =>
              enqueueDownload(
                {
                  ...body,
                  url: u,
                  filename: undefined,
                  savePath: undefined,
                  skipProbe,
                  probeTimeoutMs: 3000,
                  source: body.source || 'batch'
                },
                { auth }
              )
            )
          );
          batchResults.forEach((r, idx) => {
            if (r.status === 'fulfilled') created.push(r.value);
            else failedItems.push({ input: slice[idx], reason: r.reason?.message || 'Hata' });
          });
        }

        const payload = {
          ok: true,
          deduplicated: false,
          batchRequestId,
          count: created.length,
          downloads: created,
          invalidItems: failedItems
        };
        rememberBatch(batchRequestId, payload);
        return sendJson(req, res, 201, payload, activePort);
      }

      // Global Actions: pause-all / resume-all / clear-completed (#26, #42, #8)
      if (method === 'POST' && (pathname === '/api/downloads/pause-all' || pathname === '/api/tasks/pause-all')) {
        const pausedCount = await pauseAllTasksAndWait();
        return sendJson(req, res, 200, { ok: true, pausedCount }, activePort);
      }

      if (method === 'POST' && (pathname === '/api/downloads/resume-all' || pathname === '/api/tasks/resume-all')) {
        const all = store.getAllDownloads();
        let resumedCount = 0;
        let queuedCount = 0;
        for (const task of all) {
          if (task.status === 'paused') {
            store.updateDownload(
              task.id,
              { status: 'queued', autoStart: true, statusText: 'Sırada', error: null },
              { immediate: true }
            );
            resumedCount++;
            queuedCount++;
          } else if (task.status === 'queued') {
            if (task.autoStart === false) store.updateDownload(task.id, { autoStart: true });
            queuedCount++;
          }
        }
        if (resumedCount > 0 || queuedCount > 0) {
          store.scheduleQueue();
        }
        return sendJson(req, res, 200, { ok: true, resumedCount, queuedCount }, activePort);
      }

      if (
        method === 'POST' &&
        (pathname === '/api/downloads/clear-completed' || pathname === '/api/tasks/clear-completed')
      ) {
        const result = store.clearCompleted();
        const removedIds = Array.isArray(result)
          ? result
          : Array.isArray(result?.removedIds)
            ? result.removedIds
            : [];
        const clearedCount = Array.isArray(result)
          ? result.length
          : Number(result?.clearedCount ?? result ?? 0);
        for (const removedId of removedIds) {
          await stopShare(removedId);
        }
        return sendJson(req, res, 200, { ok: true, clearedCount, removedIds }, activePort);
      }

      // Single Download / Task Routes: /api/(downloads|tasks)/:id/...
      const dlMatch = pathname.match(
        /^\/api\/(?:downloads|tasks)\/([^/]+)(?:\/(pause|resume|refresh-url|cancel|retry|open|open-folder|open-file|extract|share|priority|reorder))?$/
      );
      if (dlMatch) {
        const id = decodeURIComponent(dlMatch[1]);
        const action = dlMatch[2] || '';

        // #8: Allow stopping orphan LAN share even if task record was already cleared/deleted
        if (method === 'DELETE' && action === 'share') {
          const stopped = await stopShare(id);
          return sendJson(req, res, 200, { ok: true, id, stopped }, activePort);
        }

        const task = store.getDownload(id);
        if (!task) {
          return sendJson(req, res, 404, { ok: false, error: 'İndirme bulunamadı' }, activePort);
        }

        if (auth.role === 'extension' && !isExtensionOwnedTask(task, auth)) {
          return sendJson(
            req,
            res,
            403,
            { ok: false, error: 'Uzantı yalnızca kendi başlattığı görevi sorgulayabilir' },
            activePort
          );
        }

        if (method === 'GET' && !action) {
          return sendJson(req, res, 200, { ok: true, download: sanitizeTaskForClient(task) }, activePort);
        }

        if (method === 'DELETE' && !action) {
          let deleteFile = parsedUrl.searchParams.get('deleteFile') === 'true';
          if (!deleteFile) {
            const body = await parseJsonBody(req).catch(() => ({}));
            deleteFile = Boolean(body.deleteFile);
          }
          await stopShare(id);
          const job = activeJobs.get(id);
          if (job) {
            await job.cancel?.().catch(() => {});
            activeJobs.delete(id);
          }
          await cleanupTaskSidecars(task);
          const fileOwnedAndVerified = verifyTaskOwnedFileOnDisk(task);
          const canDeleteTargetFile = Boolean(
            deleteFile && fileOwnedAndVerified && !hasOtherTasksForSavePath(task.savePath, id)
          );
          store.removeDownload(id, { deleteFile: canDeleteTargetFile });
          return sendJson(
            req,
            res,
            200,
            { ok: true, id, deletedFile: canDeleteTargetFile },
            activePort
          );
        }

        if (method === 'POST' && action === 'pause') {
          if (task.status === 'completed' || task.status === 'canceled') {
            return sendJson(req, res, 200, { ok: true, download: sanitizeTaskForClient(task) }, activePort);
          }
          const job = activeJobs.get(id);
          if (job) {
            await job.pause?.().catch(() => {});
          } else {
            store.updateDownload(
              id,
              { status: 'paused', statusText: 'Duraklatıldı', speedBps: 0, activeConnections: 0 },
              { immediate: true }
            );
          }
          return sendJson(req, res, 200, { ok: true, download: getPublicDownloadById(id) }, activePort);
        }

        if (method === 'POST' && action === 'resume') {
          if (task.status === 'completed') {
            return sendJson(req, res, 400, { ok: false, error: 'Tamamlanmış indirme zaten tamamlandı' }, activePort);
          }
          if (['downloading', 'probing', 'muxing', 'verifying'].includes(task.status) && activeJobs.has(id)) {
            return sendJson(req, res, 200, { ok: true, download: sanitizeTaskForClient(task) }, activePort);
          }
          const body = await parseJsonBody(req).catch(() => ({}));
          const rawWithSecrets = getTaskWithSecrets(id) || task;
          const patch = {
            autoStart: true,
            status: 'queued',
            statusText: 'Sırada',
            error: null
          };
          if (body.newUrl && isValidHttpUrl(body.newUrl)) {
            const nextUrl = body.newUrl.trim();
            const prevOrigin = getUrlOrigin(rawWithSecrets.url);
            const nextOrigin = getUrlOrigin(nextUrl);
            patch.url = nextUrl;
            patch.finalUrl = nextUrl;
            patch.resolvedUrl = nextUrl;
            if (prevOrigin && nextOrigin && prevOrigin !== nextOrigin) {
              patch.headers = stripSensitiveOriginHeaders(rawWithSecrets.headers || {});
              patch.headersOrigin = nextOrigin;
            }
          }
          if (body.headers && typeof body.headers === 'object') {
            const nextHeaders = normalizeRequestHeaders(body, { targetUrl: patch.url || rawWithSecrets.url });
            patch.headers = { ...(patch.headers || rawWithSecrets.headers || {}), ...nextHeaders };
          }
          const updated = store.updateDownload(id, patch, { immediate: true });
          store.scheduleQueue();
          return sendJson(req, res, 200, { ok: true, download: sanitizeTaskForClient(updated) }, activePort);
        }

        if (method === 'POST' && action === 'refresh-url') {
          if (inFlightRefreshes.has(id)) {
            return sendJson(req, res, 409, { ok: false, error: 'URL yenileme zaten sürüyor' }, activePort);
          }
          if (task.status === 'completed') {
            return sendJson(req, res, 400, { ok: false, error: 'Tamamlanmış görevin URLsi yenilenemez' }, activePort);
          }

          const body = await parseJsonBody(req);
          if (!isValidHttpUrl(body.newUrl)) {
            return sendJson(req, res, 400, { ok: false, error: 'Geçerli bir newUrl gereklidir' }, activePort);
          }

          // Another request may have acquired the task while its body was being read.
          if (inFlightRefreshes.has(id)) {
            return sendJson(req, res, 409, { ok: false, error: 'URL yenileme zaten sürüyor' }, activePort);
          }
          const newUrl = body.newUrl.trim();
          const refreshPromise = (async () => {
            const job = activeJobs.get(id);
            if (job) {
              await job.pause?.().catch(() => {});
            }

            const rawTask = getTaskWithSecrets(id) || task;
            if (rawTask.status === 'completed') {
              throw Object.assign(new Error('Tamamlanan indirmenin URL adresi değiştirilemez'), { statusCode: 409 });
            }
            const oldOrigin = getUrlOrigin(rawTask.initialUrl || rawTask.url || rawTask.finalUrl);
            const newOrigin = getUrlOrigin(newUrl);
            const originChanged = Boolean(oldOrigin && newOrigin && oldOrigin !== newOrigin);

            const explicitHeaders = body.headers ? normalizeRequestHeaders(body, { targetUrl: newUrl }) : null;
            let nextHeaders = explicitHeaders
              ? explicitHeaders
              : (originChanged ? stripSensitiveOriginHeaders(rawTask.headers || {}) : { ...(rawTask.headers || {}) });

            const settings = getRawSettings();
            const probeRes = await httpEngine.probeUrl(newUrl, {
              headers: nextHeaders,
              headersOrigin: newOrigin,
              proxyUrl: rawTask.proxyUrl !== undefined ? rawTask.proxyUrl : (settings.proxyUrl || ''),
              timeoutMs: Math.max(2000, Math.min(300000, (Number(settings.connectTimeoutSec) || 15) * 1000)),
              allowPrivateNetwork: rawTask.allowPrivateNetwork !== false,
              isAutoProbe: false
            });

            if (probeRes && probeRes.ok === false) {
              const err = new Error(probeRes.error || 'Yeni URL doğrulanamadı');
              err.statusCode = probeRes.statusCode >= 400 && probeRes.statusCode < 500 ? probeRes.statusCode : 502;
              throw err;
            }

            const resolvedUrl = probeRes?.finalUrl || newUrl;
            const resolvedOrigin = getUrlOrigin(resolvedUrl);
            if (resolvedOrigin && newOrigin && resolvedOrigin !== newOrigin) {
              nextHeaders = stripSensitiveOriginHeaders(nextHeaders);
            }

            const oldEtag = rawTask.etag || rawTask.validator?.etag || null;
            const oldLm = rawTask.lastModified || rawTask.validator?.lastModified || null;
            const oldTotal = rawTask.totalBytes ?? null;
            const newEtag = probeRes?.etag || null;
            const newLm = probeRes?.lastModified || null;
            const newTotal = probeRes?.totalBytes ?? null;

            const hasProgress = (rawTask.downloadedBytes || 0) > 0;
            const etagMatches = Boolean(oldEtag && newEtag && oldEtag === newEtag);
            const lmMatches = Boolean(oldLm && newLm && oldLm === newLm);
            const sizeMatches =
              oldTotal === null || newTotal === null || Number(oldTotal) === Number(newTotal);
            const zeroSizeMismatch = oldTotal === 0 && (newTotal === null || newTotal > 0);
            const identityUnverified =
              hasProgress && !(etagMatches && !/^W\//i.test(newEtag)) &&
              !(!oldEtag && !newEtag && lmMatches);
            const objectChanged = Boolean(
              !sizeMatches ||
                zeroSizeMismatch ||
                (oldEtag && newEtag && !etagMatches) ||
                (oldLm && newLm && !lmMatches) ||
                identityUnverified
            );

            if (objectChanged) {
              await cleanupTaskSidecars(rawTask);
            }

            let updated;
            let resetProgress = objectChanged;
            if (typeof store.refreshTaskUrl === 'function') {
              const resObj = store.refreshTaskUrl(id, {
                newUrl,
                resolvedUrl,
                headers: nextHeaders,
                headersOrigin: newOrigin,
                etag: newEtag,
                lastModified: newLm,
                totalBytes: newTotal,
                objectChanged,
                originChanged,
                requireValidatorMatch: true,
                status: body.autoStart === false ? 'paused' : 'queued',
                statusText: body.autoStart === false ? 'URL Yenilendi' : 'URL Yenilendi - Sırada'
              });
              updated = resObj.download || resObj;
              resetProgress = Boolean(resObj.resetProgress ?? objectChanged);
              if (resolvedUrl && resolvedUrl !== newUrl) {
                updated = store.updateDownload(
                  id,
                  { finalUrl: resolvedUrl, resolvedUrl },
                  { immediate: true }
                );
              }
            } else {
              updated = store.updateDownload(
                id,
                {
                  url: newUrl,
                  initialUrl: newUrl,
                  finalUrl: resolvedUrl,
                  resolvedUrl,
                  headers: nextHeaders,
                  headersOrigin: newOrigin,
                  etag: newEtag,
                  lastModified: newLm,
                  totalBytes: newTotal ?? rawTask.totalBytes,
                  validator: parseValidatorFromProbe(probeRes),
                  ...(objectChanged
                    ? {
                        downloadedBytes: 0,
                        progress: 0,
                        segments: [],
                        sha256: null,
                        fileCreatedByTask: false
                      }
                    : {}),
                  status: body.autoStart === false ? 'paused' : 'queued',
                  statusText: body.autoStart === false ? 'URL Yenilendi' : 'URL Yenilendi - Sırada',
                  error: null
                },
                { immediate: true }
              );
            }

            if (body.autoStart !== false) {
              store.scheduleQueue();
            }

            return {
              ok: true,
              download: sanitizeTaskForClient(updated),
              originChanged,
              objectChanged,
              resetProgress
            };
          })();

          inFlightRefreshes.set(id, refreshPromise);
          try {
            const result = await refreshPromise;
            return sendJson(req, res, 200, result, activePort);
          } finally {
            inFlightRefreshes.delete(id);
          }
        }

        if (method === 'POST' && action === 'cancel') {
          if (task.status === 'completed') {
            return sendJson(req, res, 400, { ok: false, error: 'Tamamlanmış indirme iptal edilemez' }, activePort);
          }
          const job = activeJobs.get(id);
          if (job) {
            await job.cancel?.().catch(() => {});
            activeJobs.delete(id);
          }
          if (store.getDownload(id)?.status === 'completed') {
            return sendJson(req, res, 409, { ok: false, download: getPublicDownloadById(id) }, activePort);
          }
          await cleanupTaskSidecars(task);
          const updated = store.updateDownload(
            id,
            { status: 'canceled', statusText: 'İptal Edildi', speedBps: 0, activeConnections: 0 },
            { immediate: true }
          );
          store.scheduleQueue();
          return sendJson(req, res, 200, { ok: true, download: sanitizeTaskForClient(updated) }, activePort);
        }

        if (method === 'POST' && action === 'retry') {
          const job = activeJobs.get(id);
          if (job) {
            await job.cancel?.().catch(() => {});
            activeJobs.delete(id);
          }
          if (store.getDownload(id)?.status === 'completed') {
            return sendJson(req, res, 409, { ok: false, download: getPublicDownloadById(id) }, activePort);
          }
          await cleanupTaskSidecars(task);
          const updated = store.updateDownload(
            id,
            {
              autoStart: true,
              status: 'queued',
              statusText: 'Yeniden Deneniyor',
              downloadedBytes: 0,
              progress: 0,
              speedBps: 0,
              etaSeconds: null,
              startedAt: null,
              activeStartedAt: null,
              elapsedMs: 0,
              durationMs: null,
              completedAt: null,
              workStealCount: 0,
              segments: [],
              fileCreatedByTask: false,
              error: null
            },
            { immediate: true }
          );
          store.scheduleQueue();
          return sendJson(req, res, 200, { ok: true, download: sanitizeTaskForClient(updated) }, activePort);
        }

        if (method === 'POST' && action === 'priority') {
          const body = await parseJsonBody(req);
          const priority = body.priority;
          if (priority !== 'high' && priority !== 'normal' && priority !== 'low') {
            return sendJson(
              req,
              res,
              400,
              { ok: false, error: 'priority değeri high, normal veya low olmalıdır' },
              activePort
            );
          }
          const updated =
            typeof store.setTaskPriority === 'function'
              ? store.setTaskPriority(id, priority)
              : store.updateDownload(id, { priority }, { immediate: true });
          return sendJson(req, res, 200, { ok: true, download: sanitizeTaskForClient(updated) }, activePort);
        }

        if (method === 'POST' && action === 'reorder') {
          const body = await parseJsonBody(req);
          const target =
            body.direction !== undefined
              ? body.direction
              : body.index !== undefined
                ? Number(body.index)
                : Number(body.targetIndex);
          if (
            target === undefined ||
            (typeof target === 'number' && !Number.isFinite(target)) ||
            (typeof target === 'string' && !['up', 'down', 'top', 'bottom'].includes(target))
          ) {
            return sendJson(
              req,
              res,
              400,
              { ok: false, error: 'Geçerli bir direction (up/down/top/bottom) veya index gereklidir' },
              activePort
            );
          }
          const updated =
            typeof store.reorderTask === 'function'
              ? store.reorderTask(id, target)
              : store.updateDownload(id, { queueOrder: Number.isFinite(target) ? target : Date.now() }, { immediate: true });
          return sendJson(req, res, 200, { ok: true, download: sanitizeTaskForClient(updated) }, activePort);
        }

        if (method === 'POST' && action === 'open-folder') {
          const filePath = task.savePath;
          const dirPath = task.dirPath || (filePath ? path.dirname(filePath) : '');
          if (filePath && fs.existsSync(filePath)) {
            await openInWindowsExplorer(filePath, { selectFile: true });
            return sendJson(req, res, 200, { ok: true, path: formatWinExplorerPath(filePath), selected: true }, activePort);
          }
          if (dirPath && fs.existsSync(dirPath)) {
            await openInWindowsExplorer(dirPath, { selectFile: false });
            return sendJson(req, res, 200, { ok: true, path: formatWinExplorerPath(dirPath), selected: false }, activePort);
          }
          return sendJson(req, res, 404, { ok: false, error: 'Klasör veya dosya bulunamadı' }, activePort);
        }

        if (method === 'POST' && (action === 'open-file' || action === 'open')) {
          if (!task.savePath || !fs.existsSync(task.savePath)) {
            return sendJson(req, res, 404, { ok: false, error: 'Dosya diskte bulunamadı' }, activePort);
          }
          if (typeof categorizer.isReparseOrSymlinkSync === 'function' && categorizer.isReparseOrSymlinkSync(task.savePath)) {
            return sendJson(req, res, 403, { ok: false, error: 'Symlink/reparse hedefi açılamaz' }, activePort);
          }
          await openInWindowsExplorer(task.savePath, { selectFile: false });
          return sendJson(req, res, 200, { ok: true, path: formatWinExplorerPath(task.savePath) }, activePort);
        }

        if (method === 'POST' && action === 'extract') {
          if (task.status !== 'completed') {
            return sendJson(req, res, 400, { ok: false, error: 'Yalnızca tamamlanan arşivler çıkarılabilir' }, activePort);
          }
          if (!task.savePath || !fs.existsSync(task.savePath)) {
            return sendJson(req, res, 404, { ok: false, error: 'Arşiv dosyası diskte bulunamadı' }, activePort);
          }
          if (typeof categorizer.extractArchiveSafe !== 'function') {
            return sendJson(req, res, 501, { ok: false, error: 'Arşiv çıkarma motoru mevcut değil' }, activePort);
          }
          const body = await parseJsonBody(req).catch(() => ({}));
          try {
            const result = await categorizer.extractArchiveSafe(task.savePath, body.destDir || null, {
              uniqueFolder: body.uniqueFolder !== false,
              maxEntries: body.maxEntries,
              maxTotalBytes: body.maxTotalBytes,
              maxTotalUncompressedBytes: body.maxTotalUncompressedBytes
            });
            const updated = store.updateDownload(
              id,
              { extractedDir: result.destDir, extractedCount: result.fileCount },
              { immediate: true }
            );
            const publicTask = sanitizeTaskForClient(updated);
            broadcast('download:extracted', { download: publicTask, ...result });
            return sendJson(req, res, 200, { ...result, download: publicTask }, activePort);
          } catch (extractErr) {
            const status = mapArchiveErrorStatus(extractErr);
            return sendJson(
              req,
              res,
              status,
              {
                ok: false,
                error: extractErr.message || 'Arşiv çıkarma başarısız',
                code: extractErr.code || 'ERR_ARCHIVE_EXTRACT'
              },
              activePort
            );
          }
        }

        if (method === 'POST' && action === 'share') {
          if (task.status !== 'completed') {
            return sendJson(req, res, 400, { ok: false, error: 'Yalnızca tamamlanan dosyalar paylaşılabilir' }, activePort);
          }
          if (!task.savePath) {
            return sendJson(req, res, 404, { ok: false, error: 'Paylaşılacak dosya diskte bulunamadı' }, activePort);
          }
          try {
            assertSafeShareFileSync(path.resolve(task.savePath));
          } catch (symErr) {
            if (symErr && symErr.code === 'ERR_SYMLINK_TARGET') {
              return sendJson(
                req,
                res,
                403,
                { ok: false, error: symErr.message, code: 'ERR_SYMLINK_TARGET' },
                activePort
              );
            }
            return sendJson(req, res, 404, { ok: false, error: 'Paylaşılacak dosya diskte bulunamadı' }, activePort);
          }
          const body = await parseJsonBody(req).catch(() => ({}));
          const shareInfo = await startLanFileShare(task, { interfaceIp: body.interfaceIp || '' });
          return sendJson(req, res, 200, shareInfo, activePort);
        }
      }

      // Open Category Folder in Windows Explorer
      const catMatch = pathname.match(/^\/api\/categories\/([^/]+)\/open-folder$/);
      if (method === 'POST' && catMatch) {
        const rawCat = decodeURIComponent(catMatch[1]);
        const meta =
          categorizer.CATEGORY_MAP[rawCat] || categorizer.CATEGORY_MAP[rawCat.toLowerCase()];
        if (!meta) {
          return sendJson(req, res, 404, { ok: false, error: 'Kategori bulunamadı' }, activePort);
        }
        const baseDir = getRawSettings().baseDownloadDir || categorizer.getDefaultDownloadsDir();
        const dirPath = path.join(baseDir, meta.folder || meta.name);
        if (typeof categorizer.assertSafeDirectoryNoSymlinkSync === 'function') {
          categorizer.assertSafeDirectoryNoSymlinkSync(dirPath, path.resolve(baseDir));
        }
        fs.mkdirSync(dirPath, { recursive: true });
        await openInWindowsExplorer(dirPath, { selectFile: false });
        return sendJson(req, res, 200, { ok: true, dirPath: formatWinExplorerPath(dirPath) }, activePort);
      }

      // Browser Extension Stream Sniffer Endpoints
      if (pathname === '/api/ext/sniffed') {
        if (method === 'POST') {
          const body = await parseJsonBody(req);
          if (!isValidHttpUrl(body.url)) {
            return sendJson(req, res, 400, { ok: false, error: 'Geçerli stream URL gereklidir' }, activePort);
          }
          const cleanHeaders = normalizeRequestHeaders(body, { targetUrl: body.url.trim() });
          const streamEntry = store.addSniffedStream({
            ...body,
            headers: cleanHeaders
          });
          const publicEntry = streamEntry
            ? { ...streamEntry, headers: sanitizeHeadersForPublicView(streamEntry.headers) }
            : streamEntry;
          broadcast('sniffed:new', publicEntry);
          return sendJson(
            req,
            res,
            200,
            {
              ok: true,
              stream: publicEntry,
              totalSniffed: store.getSniffedStreams().length
            },
            activePort
          );
        }

        if (method === 'GET') {
          const tabId = parsedUrl.searchParams.get('tabId');
          const pageUrl = parsedUrl.searchParams.get('pageUrl') || '';
          const streams = store
            .getSniffedStreams({
              tabId: tabId !== null && tabId !== '' ? Number(tabId) : undefined,
              pageUrl: pageUrl || undefined
            })
            .map((s) => ({ ...s, headers: sanitizeHeadersForPublicView(s.headers) }));
          return sendJson(req, res, 200, { ok: true, streams }, activePort);
        }

        if (method === 'DELETE') {
          const tabId = parsedUrl.searchParams.get('tabId');
          const clearedTabId = tabId !== null && tabId !== '' ? Number(tabId) : null;
          if (clearedTabId !== null && !Number.isSafeInteger(clearedTabId)) {
            return sendJson(req, res, 400, { ok: false, error: 'Invalid tabId' }, activePort);
          }
          store.clearSniffedStreams(clearedTabId);
          broadcast('sniffed:cleared', { tabId: clearedTabId });
          return sendJson(req, res, 200, { ok: true }, activePort);
        }
      }

      // Settings Endpoints (Admin only; secrets always redacted)
      if (method === 'POST' && pathname === '/api/system/post-action/cancel') {
        if (auth.role !== 'admin') return sendJson(req, res, 403, { ok: false, error: 'Forbidden' }, activePort);
        const body = await parseJsonBody(req);
        return sendJson(req, res, 200, { ok: true, canceled: cancelPostAction(body?.token) }, activePort);
      }

      if (pathname === '/api/settings') {
        if (method === 'GET') {
          const settings = sanitizeSettingsForClient();
          const osAutostart = getWindowsAutostartStatus(store);
          if (typeof osAutostart === 'boolean') {
            settings.launchOnStartup = osAutostart;
          }
          return sendJson(
            req,
            res,
            200,
            {
              ok: true,
              settings,
              pendingAction: pendingActionSnapshot(),
              categories: settings.categories
            },
            activePort
          );
        }
        if (method === 'POST' || method === 'PUT') {
          const body = await parseJsonBody(req);
          if (body.proxyUrl !== undefined) {
            // Preserve existing real proxy password if UI echoes back masked '***'
            const curSettings = getRawSettings();
            if (
              typeof body.proxyUrl === 'string' &&
              body.proxyUrl.includes(':***@') &&
              curSettings.proxyUrl &&
              redactProxyUrl(curSettings.proxyUrl) === body.proxyUrl.trim()
            ) {
              body.proxyUrl = curSettings.proxyUrl;
            }
            const proxyCheck = validateProxyUrlStrict(body.proxyUrl);
            if (!proxyCheck.valid) {
              return sendJson(req, res, 400, { ok: false, error: proxyCheck.error }, activePort);
            }
          }
          if (body.globalSpeedLimitKbps === undefined && body.globalSpeedLimitKBps !== undefined) {
            body.globalSpeedLimitKbps = body.globalSpeedLimitKBps;
          }
          const hasKbps = body.globalSpeedLimitKbps !== undefined;
          const hasBps = body.speedLimitBps !== undefined;
          if (hasKbps) {
            const kbps = Number(body.globalSpeedLimitKbps);
            if (!Number.isFinite(kbps) || kbps < 0) {
              return sendJson(req, res, 400, { ok: false, error: 'Geçersiz globalSpeedLimitKbps değeri' }, activePort);
            }
          }
          if (hasBps) {
            const bps = Number(body.speedLimitBps);
            if (!Number.isFinite(bps) || bps < 0) {
              return sendJson(req, res, 400, { ok: false, error: 'Geçersiz speedLimitBps değeri' }, activePort);
            }
          }
          if (hasKbps && !hasBps) {
            body.speedLimitBps = Math.round(Number(body.globalSpeedLimitKbps) * 1024);
          } else if (hasBps && !hasKbps) {
            body.globalSpeedLimitKbps = Math.round(Number(body.speedLimitBps) / 1024);
          } else if (hasKbps && hasBps) {
            body.speedLimitBps = Math.round(Number(body.globalSpeedLimitKbps) * 1024);
          }
          if (body.connectTimeoutSec !== undefined) {
            const t = Number(body.connectTimeoutSec);
            if (!Number.isFinite(t) || t < 1 || t > 300) {
              return sendJson(req, res, 400, { ok: false, error: 'connectTimeoutSec 1-300 sn arasında olmalıdır' }, activePort);
            }
          }
          if (body.maxRetries !== undefined) {
            const r = Number(body.maxRetries);
            if (!Number.isFinite(r) || r < 0 || r > 20) {
              return sendJson(req, res, 400, { ok: false, error: 'maxRetries 0-20 arasında olmalıdır' }, activePort);
            }
          }
          if (body.maxConnectionsPerTask !== undefined) {
            const mc = Number(body.maxConnectionsPerTask);
            if (!Number.isFinite(mc) || mc < 1 || mc > 32) {
              return sendJson(req, res, 400, { ok: false, error: 'maxConnectionsPerTask 1-32 arasında olmalıdır' }, activePort);
            }
          }
          if (Array.isArray(body.customCategoryRules) && body.customCategoryRules.some(rule =>
            (rule?.folder || rule?.targetFolder) && !categorizer.sanitizeCustomRuleFolder(rule.folder || rule.targetFolder))) {
            return sendJson(req, res, 400, { ok: false, error: 'Invalid custom rule folder' }, activePort);
          }
          if (body.customCategoryRules !== undefined && !Array.isArray(body.customCategoryRules)) {
            return sendJson(req, res, 400, { ok: false, error: 'customCategoryRules bir dizi olmalıdır' }, activePort);
          }
          if (body.scheduler !== undefined && (typeof body.scheduler !== 'object' || Array.isArray(body.scheduler))) {
            return sendJson(req, res, 400, { ok: false, error: 'scheduler bir nesne olmalıdır' }, activePort);
          }

          const startupRequested = typeof body.launchOnStartup === 'boolean';
          const previousStartup = startupRequested ? getWindowsAutostartStatus(store) : null;
          if (startupRequested && !applyWindowsAutostart(body.launchOnStartup, store)) {
            return sendJson(req, res, 500, {
              ok: false, error: 'Windows başlangıç ayarı doğrulanamadı.',
              launchOnStartup: getWindowsAutostartStatus(store)
            }, activePort);
          }
          try {
            store.updateSettings(body);
          } catch (err) {
            if (previousStartup !== null) applyWindowsAutostart(previousStartup, store);
            throw err;
          }
          if (body.rotateToken === true) {
            runtimeEnvAdminToken = '';
            store.rotateApiToken();
            revokeCredentialsByScope('admin');
          }

          const rawFinalSettings = getRawSettings();
          applySpeedAndLimitsToEngines(rawFinalSettings);
          evaluateSchedulerLoop();
          if (!_shuttingDown && !_pauseAllInProgress) {
            store.scheduleQueue();
          }
          return sendJson(
            req,
            res,
            200,
            { ok: true, settings: sanitizeSettingsForClient(rawFinalSettings) },
            activePort
          );
        }
      }

      if (method === 'GET' && pathname === '/api/app/check-update') {
        if (auth.role !== 'admin') return sendJson(req, res, 403, { ok: false, error: 'Forbidden' }, activePort);
        const result = await checkAppUpdate(parsedUrl.searchParams.get('force') === '1');
        return sendJson(req, res, 200, result, activePort);
      }

      if (method === 'GET' && (pathname === '/api/diagnostics' || pathname === '/api/diagnostics/export')) {
        if (auth.role !== 'admin') {
          return sendJson(req, res, 403, { ok: false, error: 'Forbidden' }, activePort);
        }
        const diagnosticsMod = getDiagnosticsModule();
        const bundle = diagnosticsMod.buildDiagnosticsBundle({
          appVersion: APP_VERSION,
          protocolVersion: PROTOCOL_VERSION,
          store,
          engines: getEnginesSnapshot(),
          pairedSummary: buildPairedClientsSummary(),
          logBuffer: diagnosticsLogBuffer,
          clientUserAgent: req.headers['user-agent'] || '',
          startedAt: serverStartedAt
        });
        if (pathname === '/api/diagnostics/export') {
          const safeVer = String(APP_VERSION || '0.2.0-beta').replace(/[^a-zA-Z0-9._-]/g, '_');
          const body = Buffer.from(JSON.stringify(bundle, null, 2), 'utf8');
          applyCorsHeaders(req, res, activePort);
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': body.length,
            'Content-Disposition': `attachment; filename="siphra-diagnostics-v${safeVer}.json"`,
            'Cache-Control': 'no-store'
          });
          res.end(body);
          return;
        }
        return sendJson(req, res, 200, { ok: true, diagnostics: bundle }, activePort);
      }

      if (method === 'GET' && pathname === '/api/media/ytdlp/check-update') {
        const result = await mediaEngine.checkYtdlpUpdate({ force: parsedUrl.searchParams.get('force') === '1' });
        return sendJson(req, res, 200, result, activePort);
      }

      // Update yt-dlp Binary
      if (method === 'POST' && (pathname === '/api/engine/update-ytdlp' || pathname === '/api/ytdlp/update')) {
        if (typeof mediaEngine.updateYtDlp !== 'function') {
          return sendJson(req, res, 501, { ok: false, error: 'mediaEngine.updateYtDlp mevcut değil' }, activePort);
        }
        const result = await mediaEngine.updateYtDlp();
        return sendJson(req, res, 200, { ok: true, ...result }, activePort);
      }

      // Static Desktop UI fallback
      if (method === 'GET' && !pathname.startsWith('/api/')) {
        // Auto-issue HttpOnly SameSite=Strict admin session cookie for direct local desktop/browser UI loads
        if (
          (pathname === '/' || pathname === '/index.html') &&
          isLoopbackRemoteAddress(req.socket?.remoteAddress) &&
          isValidLoopbackHostHeader(req.headers.host, activePort)
        ) {
          const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
          const safeFetchSite = !secFetchSite || secFetchSite === 'none' || secFetchSite === 'same-origin';
          const originOk = !req.headers.origin || isTrustedLocalUiOrigin(req.headers.origin, activePort);
          const referer = String(req.headers.referer || '');
          const refererOk = !referer || !/^https?:\/\//i.test(referer) || isTrustedLocalUiOrigin(referer, activePort);
          if (safeFetchSite && originOk && refererOk) {
            const existingAuth = authenticateRequest(req, parsedUrl);
            const cookies = parseCookiesHeader(req.headers.cookie);
            const cookieSid = cookies.get('siphra_session') || cookies.get('voltdm_session');
            const cookieSess = cookieSid ? activeSessions.get(cookieSid) : null;
            const hasValidAdminCookie = Boolean(
              cookieSess &&
              cookieSess.expiresAt > Date.now() &&
              cookieSess.role === 'admin' &&
              cookieSess.tokenFingerprint === sha256Hex(getAdminToken())
            );
            if (!hasValidAdminCookie && (!existingAuth.authenticated || existingAuth.role !== 'admin' || !existingAuth.sessionId)) {
              const sid = crypto.randomBytes(24).toString('hex');
              activeSessions.set(sid, {
                role: 'admin',
                tokenFingerprint: sha256Hex(getAdminToken()),
                createdAt: Date.now(),
                expiresAt: Date.now() + SESSION_TTL_MS
              });
              while (activeSessions.size > 200) {
                const oldest = activeSessions.keys().next().value;
                activeSessions.delete(oldest);
              }
              res.setHeader('Set-Cookie', `siphra_session=${sid}; HttpOnly; SameSite=Strict; Path=/`);
            }
          }
        }
        return serveStaticUi(req, res, pathname, activePort);
      }

      return sendJson(req, res, 404, { ok: false, error: `Endpoint bulunamadı: ${method} ${pathname}` }, activePort);
    } catch (err) {
      let status = err.statusCode || 0;
      if (!status) {
        if (err.code === 'ERR_SYMLINK_TARGET' || err.code === 'ERR_ZIP_SLIP' || err.code === 'ERR_SSRF_BLOCKED') {
          status = 403;
        } else if (err.code === 'ERR_DATA_DIR_LOCKED') {
          status = 409;
        } else if (err.code === 'ERR_BATCH_LIMIT' || err.code === 'ERR_BATCH_BUDGET' || err.code === 'ERR_INVALID_HEADER') {
          status = 400;
        } else {
          status = 500;
        }
      }
      sendJson(
        req,
        res,
        status,
        {
          ok: false,
          accepted: false,
          status: status === 499 ? 'canceled' : 'failed',
          error: err.message || 'Sunucu hatası',
          ...(err.code ? { code: err.code } : {}),
          ...(err.maxItems !== undefined ? { maxItems: err.maxItems } : {}),
          ...(err.totalExpanded !== undefined ? { totalExpanded: err.totalExpanded } : {}),
          ...(Array.isArray(err.invalidItems) ? { invalidItems: err.invalidItems } : {})
        },
        activePort
      );
    }
  });

  // RFC 6455 WebSocket Server (/ws or /)
  server.on('upgrade', (req, socket) => {
    const activePort = getActivePort();
    if (!isValidLoopbackHostHeader(req.headers.host, activePort)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    let parsedUpgradeUrl;
    try {
      parsedUpgradeUrl = new URL(req.url, `http://${req.headers.host}`);
    } catch {
      socket.destroy();
      return;
    }

    const pathname = parsedUpgradeUrl.pathname;
    if (pathname !== '/ws' && pathname !== '/') {
      socket.destroy();
      return;
    }

    const origin = req.headers.origin;
    if (origin !== undefined && (!origin || !isTrustedCorsOrigin(origin, activePort))) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const handleUpgradeWithAuth = async () => {
      await ensureInit();
      let auth = { authenticated: true, role: 'admin', tokenFingerprint: '', acceptedSubprotocol: null };
      if (requireAuth) {
        auth = authenticateRequest(req, parsedUpgradeUrl, { allowWsSubprotocol: true });
        if (!auth.authenticated) {
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        if (auth.role === 'extension') {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
      }

      if (wsClients.size >= MAX_WS_CLIENTS) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const key = req.headers['sec-websocket-key'];
      if (!key) {
        socket.destroy();
        return;
      }

      const accept = crypto
        .createHash('sha1')
        .update(key + WS_GUID)
        .digest('base64');

      const headerLines = [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`
      ];
      if (auth.acceptedSubprotocol) {
        headerLines.push(`Sec-WebSocket-Protocol: ${auth.acceptedSubprotocol}`);
      }
      headerLines.push('', '');

      socket.setNoDelay?.(true);
      socket.write(headerLines.join('\r\n'));

      const meta = {
        role: auth.role,
        tokenFingerprint: auth.tokenFingerprint || '',
        sessionId: auth.sessionId || null,
        dropCount: 0
      };
      wsClients.set(socket, meta);

      if (!socket.destroyed && socket.writable) {
        writeWsWithBackpressure(socket, meta, encodeWsFrame(0x1, JSON.stringify(buildInitPayload())), false);
      }

      let recvBuffer = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        try {
          recvBuffer = Buffer.concat([recvBuffer, chunk]);
          if (recvBuffer.length > 16 * 1024 * 1024) {
            throw new Error('WebSocket receive buffer exceeded');
          }
          recvBuffer = consumeWsFrames(recvBuffer, ({ opcode, payload }) => {
            if (opcode === 0x8) {
              try {
                writeWsWithBackpressure(socket, meta, encodeWsFrame(0x8, Buffer.alloc(0)), false);
              } catch {}
              socket.end();
              wsClients.delete(socket);
            } else if (opcode === 0x9) {
              try {
                writeWsWithBackpressure(socket, meta, encodeWsFrame(0xA, payload), false);
              } catch {}
            } else if (opcode === 0x1) {
              const text = payload.toString('utf8').trim();
              if (text === 'ping') {
                try {
                  writeWsWithBackpressure(
                    socket,
                    meta,
                    encodeWsFrame(0x1, JSON.stringify({ event: 'pong', timestamp: Date.now() })),
                    false
                  );
                } catch {}
              }
            }
          });
        } catch {
          wsClients.delete(socket);
          socket.destroy();
        }
      });

      socket.on('close', () => wsClients.delete(socket));
      socket.on('error', () => {
        wsClients.delete(socket);
        socket.destroy();
      });
    };

    handleUpgradeWithAuth().catch(() => {
      try {
        socket.destroy();
      } catch {}
    });
  });

  // Periodic keepalive for SSE/WS connections
  const keepaliveTimer = setInterval(() => {
    for (const [res, meta] of sseClients.entries()) {
      writeSseWithBackpressure(res, meta, ': keepalive\n\n', true);
    }
    const pingFrame = encodeWsFrame(0x9, Buffer.alloc(0));
    for (const [socket, meta] of wsClients.entries()) {
      writeWsWithBackpressure(socket, meta, pingFrame, true);
    }
  }, 25000);
  keepaliveTimer.unref();

  async function gracefulShutdown() {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      _shuttingDown = true;
      pendingConfirmations.clear();
      store.setDispatchSuspended?.(true);
      clearInterval(keepaliveTimer);
      clearInterval(schedulerTimer);
      cancelPostAction();
      store.off('queue:started', cancelPostAction);
      store.off('queue:finished', onQueueFinished);

      for (const shareId of Array.from(activeShares.keys())) {
        await stopShare(shareId);
      }

      const pausePromises = [];
      for (const entry of activeJobs.values()) {
        pausePromises.push(Promise.resolve(entry.pause?.()).catch(() => {}));
      }
      await Promise.allSettled(pausePromises);
      await httpEngine.httpDownloader?.shutdown?.().catch(async () => {
        await httpEngine.httpDownloader?.pauseAllActive?.().catch(() => {});
      });
      await mediaEngine.pauseAll?.().catch(() => {});
      activeJobs.clear();

      try {
        savePairedClientsSync(true);
      } catch {}

      try {
        store.flushSync?.();
      } catch {}

      if (lockAcquired && typeof store.releaseLock === 'function') {
        try {
          store.releaseLock();
        } catch {}
        lockAcquired = false;
      }

      for (const socket of wsClients.keys()) {
        try {
          socket.destroy();
        } catch {}
      }
      wsClients.clear();

      for (const res of sseClients.keys()) {
        try {
          res.end();
        } catch {}
      }
      sseClients.clear();

      await new Promise((resolve) => {
        if (!server.listening) return resolve();
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
      });
    })();
    return shutdownPromise;
  }

  return {
    server,
    store,
    instanceId,
    ensureInit,
    broadcast,
    close: gracefulShutdown,
    gracefulShutdown
  };
}

/**
 * Starts the Siphra bridge server strictly on loopback (127.0.0.1:45780 or options.port).
 * Acquires dataDir lock and binds listening port BEFORE recovering/initializing store tasks (#22).
 */
async function startServer(options = {}) {
  const host = options.host || DEFAULT_HOST;
  if (!isLoopbackListenHost(host)) {
    throw new Error(`Siphra sunucusu yalnızca loopback (127.0.0.1) adresinde dinleyebilir: ${host}`);
  }
  const port = options.port !== undefined ? Number(options.port) : DEFAULT_PORT;
  const ctx = createVoltServer({ ...options, port });
  if (ctx.httpEngine?.httpDownloader) {
    if (typeof ctx.httpEngine.httpDownloader.reset === 'function') {
      ctx.httpEngine.httpDownloader.reset();
    } else {
      ctx.httpEngine.httpDownloader._shuttingDown = false;
    }
  }

  // #22 Step 1: Acquire dataDir lock BEFORE binding or recovering tasks
  let acquiredHere = false;
  if (typeof ctx.store.acquireLock === 'function') {
    ctx.store.acquireLock({ instanceId: ctx.instanceId, port });
    acquiredHere = true;
  }

  // #22 Step 2: Bind TCP port BEFORE store.init() so EADDRINUSE never runs recoverInterruptedTasks
  try {
    await new Promise((resolve, reject) => {
      const onError = (err) => {
        ctx.server.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        ctx.server.removeListener('error', onError);
        resolve();
      };
      ctx.server.once('error', onError);
      ctx.server.once('listening', onListening);
      ctx.server.listen(port, host);
    });
  } catch (listenErr) {
    if (acquiredHere && typeof ctx.store.releaseLock === 'function') {
      try {
        ctx.store.releaseLock();
      } catch {}
    }
    throw listenErr;
  }

  const addr = ctx.server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;

  // #22 Step 3: Initialize store & queue scheduler now that lock + port are exclusively owned
  try {
    await ctx.ensureInit();
  } catch (initErr) {
    await ctx.close().catch(() => {});
    throw initErr;
  }

  // Warm media binary paths (ffmpeg/yt-dlp) asynchronously in the background after boot
  const warmTimer = setTimeout(() => {
    try {
      if (ctx.mediaEngine && typeof ctx.mediaEngine.getBinaryStatus === 'function') {
        ctx.mediaEngine.getBinaryStatus();
      }
    } catch {}
  }, 50);
  if (typeof warmTimer.unref === 'function') warmTimer.unref();

  const url = `http://${host}:${actualPort}`;
  return {
    ...ctx,
    host,
    port: actualPort,
    url
  };
}

function openDesktopUiWindow(url) {
  const edgePaths = [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe')
  ];
  const chromePaths = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe')
  ];

  for (const exe of [...edgePaths, ...chromePaths]) {
    if (exe && fs.existsSync(exe)) {
      launchDetached(exe, [`--app=${url}`, '--window-size=1280,820']).catch(() => {});
      return;
    }
  }
  launchDetached('cmd.exe', ['/c', 'start', '', url]).catch(() => {});
}

if (require.main === module) {
  process.on('unhandledRejection', (reason) => {
    console.error('[Siphra] Yakalanmamış Promise hatası:', reason && reason.stack ? reason.stack : reason);
  });
  process.on('uncaughtException', (err) => {
    console.error('[Siphra] Yakalanmamış sistem hatası:', err && err.stack ? err.stack : err);
  });

  startServer()
    .then((instance) => {
      console.log(`Siphra Bridge Server aktif: ${instance.url}`);
      if (process.argv.includes('--open')) {
        openDesktopUiWindow(instance.url);
      }

      const shutdown = async () => {
        await instance.close();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('Siphra sunucusu başlatılamadı:', err);
      process.exit(1);
    });
}

module.exports = {
  compareVersions,
  createVoltServer,
  createSiphraServer: createVoltServer,
  startServer,
  expandWildcardPattern,
  expandAndValidateBatch,
  extractLinksFromInput,
  isValidProxyUrl,
  validateProxyUrlStrict,
  isPrivateOrSpecialIp,
  DEFAULT_PORT,
  DEFAULT_HOST,
  MAX_BATCH_ITEMS
};
