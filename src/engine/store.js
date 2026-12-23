'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const EventEmitter = require('events');
const {
  DEFAULT_CATEGORIES,
  getDefaultDownloadsDir,
  ensureCategoryDirs,
  normalizeCategory,
  detectCategory,
  resolveTargetPath,
  splitFilenameAndExt,
  sanitizeFilename,
  sanitizeCustomRuleFolder
} = require('./categorizer');

const { normalizeDomainRules: validateRules } = require('../ui/domainRules');

function normalizeDomainRules(input) {
  const rules = validateRules(input);
  if (!rules) return null;
  const unique = new Map();
  for (const rule of rules) {
    unique.delete(rule.host);
    unique.set(rule.host, rule);
  }
  return [...unique.values()];
}

function matchDomainRule(url, domainRules) {
  if (!Array.isArray(domainRules) || !domainRules.length) return null;
  let host;
  try {
    const target = new URL(url);
    if (!['http:', 'https:'].includes(target.protocol)) return null;
    host = target.hostname.replace(/\.$/, '');
  } catch {
    return null;
  }
  let best = null;
  for (const rule of domainRules) {
    if (!rule?.enabled || typeof rule.host !== 'string') continue;
    if (rule.host === host) return rule;
    if (rule.host.startsWith('*.') && host.endsWith(rule.host.slice(1)) &&
        (!best || rule.host.length > best.host.length)) best = rule;
  }
  return best;
}

const DEFAULT_BANDWIDTH = Object.freeze({
  enabled: false, startHour: 0, endHour: 8, insideSpeedLimitKBps: 0, outsideSpeedLimitKBps: 2048
});
const POST_ACTIONS = new Set(['none', 'notify', 'sleep', 'shutdown']);

function normalizeBandwidth(value, base = DEFAULT_BANDWIDTH) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const next = { ...base };
  for (const [key, n] of Object.entries(value)) {
    if (!Object.hasOwn(DEFAULT_BANDWIDTH, key)) return null;
    if (key === 'enabled' ? typeof n !== 'boolean'
      : key.endsWith('Hour') ? !Number.isInteger(n) || n < 0 || n > 23
      : !Number.isFinite(n) || n < 0 || n * 1024 > Number.MAX_SAFE_INTEGER) return null;
    next[key] = n;
  }
  return next;
}

const ACTIVE_STATUSES = new Set(['downloading', 'probing', 'muxing', 'verifying']);
const TERMINAL_OR_IDLE_STATUSES = new Set([
  'completed',
  'failed',
  'paused',
  'canceled',
  'expired_url'
]);

const DEFAULT_DATA_DIR = path.join(__dirname, '../../data');
const ALLOWED_PRIORITIES = new Set(['high', 'normal', 'low']);
const PRIORITY_WEIGHT = { high: 3, normal: 2, low: 1 };
const SECRET_HEADER_KEYS = new Set([
  'cookie',
  'set-cookie',
  'authorization',
  'proxyauthorization',
  'proxy-authorization',
  'x-api-key',
  'x-auth-token',
  'x-siphra-token',
  'x-voltdm-token',
  'x-csrf-token',
  'x-xsrf-token'
]);

function isSecretHeaderKey(lowerKey) {
  return SECRET_HEADER_KEYS.has(lowerKey) || /^x-[a-z0-9-]*token$/i.test(lowerKey);
}

// Tracks active dataDir locks held within the current Node.js process
const ACTIVE_PROCESS_LOCKS = new Map();
let _exitHookRegistered = false;
const _lockInstances = new Set();

function ensureProcessExitLockCleanup() {
  if (_exitHookRegistered) return;
  _exitHookRegistered = true;
  process.once('exit', () => {
    for (const inst of _lockInstances) {
      try {
        inst.releaseLock();
      } catch {
        // ignore exit cleanup error
      }
    }
  });
}

const CATEGORY_ICON_KEYS = {
  video: 'video',
  compressed: 'archive',
  programs: 'terminal',
  documents: 'fileText',
  music: 'music',
  images: 'image',
  other: 'box'
};

function normalizeCategoryIconKey(cat) {
  const rawIcon = typeof cat?.icon === 'string' ? cat.icon.trim() : '';
  if (rawIcon && /^[a-zA-Z0-9_-]+$/.test(rawIcon)) {
    return rawIcon;
  }
  const idKey = (cat?.id || cat?.folder || cat?.name || '').toLowerCase();
  return CATEGORY_ICON_KEYS[idKey] || 'box';
}

const ALLOWED_MEDIA_QUALITIES = new Set([
  'best', '2160p', '1440p', '1080p', '720p', '480p', '360p', '240p', 'audio-mp3', 'audio-m4a'
]);

function positiveMetric(value) {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function localDateKey(date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')].join('-');
}

function toFiniteNumber(val) {
  if (val === undefined || val === null || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function normalizeCategoryExtensions(rawExts, fallbackExts = []) {
  let list;
  if (Array.isArray(rawExts)) {
    list = rawExts;
  } else if (typeof rawExts === 'string') {
    list = rawExts.split(/[,\s;]+/);
  } else {
    list = fallbackExts;
  }
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const clean = String(item || '').trim().replace(/^\.+/, '').toLowerCase();
    if (!clean || !/^[a-z0-9._-]{1,24}$/.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function normalizeCategoryFolder(rawFolder, fallbackFolder) {
  if (!rawFolder || typeof rawFolder !== 'string') return fallbackFolder;
  const cleaned = sanitizeFilename(rawFolder.replace(/[\\/]+/g, '_').trim(), 64);
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.startsWith('download_')) {
    return fallbackFolder;
  }
  return cleaned;
}

function cloneCategories(categories, existingCategories = DEFAULT_CATEGORIES) {
  const source = Array.isArray(categories) && categories.length ? categories : DEFAULT_CATEGORIES;
  const baseList = Array.isArray(existingCategories) && existingCategories.length
    ? existingCategories
    : DEFAULT_CATEGORIES;
  const baseById = new Map();
  for (const c of baseList) {
    if (c && c.id) baseById.set(String(c.id).toLowerCase(), c);
  }
  const defaultById = new Map();
  for (const c of DEFAULT_CATEGORIES) {
    defaultById.set(c.id.toLowerCase(), c);
  }

  return source.map((cat) => {
    const idKey = String(cat?.id || cat?.folder || cat?.name || 'other').trim().toLowerCase();
    const base = baseById.get(idKey) || defaultById.get(idKey) || {};
    const fallbackFolder = base.folder || base.name || 'Other';
    const folder = normalizeCategoryFolder(cat?.folder || cat?.name, fallbackFolder);
    return {
      ...base,
      ...cat,
      id: base.id || idKey,
      name: cat?.name ? normalizeCategoryFolder(cat.name, folder) : (base.name || folder),
      folder,
      label: cat?.label || base.label || folder,
      color: cat?.color || base.color || '#64748B',
      enabled: cat?.enabled !== undefined ? Boolean(cat.enabled) : (base.enabled !== false),
      icon: normalizeCategoryIconKey({ ...base, ...cat }),
      extensions: normalizeCategoryExtensions(cat?.extensions, base.extensions || [])
    };
  });
}

function generateApiToken() {
  return crypto.randomBytes(24).toString('hex');
}

function normalizeTimeHHMM(val, fallback) {
  if (typeof val !== 'string') return fallback;
  const m = val.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallback;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return fallback;
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function normalizeSchedulerSettings(raw, fallback = null) {
  const base = fallback || {
    enabled: false,
    startTime: '01:00',
    endTime: '08:00',
    autoStopOutsideWindow: false
  };
  if (!raw || typeof raw !== 'object') {
    return { ...base };
  }
  return {
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : Boolean(base.enabled),
    startTime: normalizeTimeHHMM(raw.startTime, base.startTime),
    endTime: normalizeTimeHHMM(raw.endTime, base.endTime),
    autoStopOutsideWindow: raw.autoStopOutsideWindow !== undefined
      ? Boolean(raw.autoStopOutsideWindow)
      : Boolean(base.autoStopOutsideWindow)
  };
}

function normalizeCustomCategoryRules(rawRules) {
  if (!Array.isArray(rawRules)) return [];
  const out = [];
  for (let i = 0; i < rawRules.length; i++) {
    const r = rawRules[i];
    if (!r || typeof r !== 'object') continue;
    const domainPattern = String(r.domainPattern || r.hostPattern || r.domain || r.host || r.pattern || '').trim().slice(0, 256);
    const rawExt = r.extensionPattern ?? r.extensions ?? r.extPattern ?? r.ext ?? '';
    const extensionPattern = Array.isArray(rawExt)
      ? rawExt.map((x) => String(x || '').trim().toLowerCase().replace(/^\.+/, '')).filter(Boolean).join(', ')
      : String(rawExt || '').trim().slice(0, 256);
    const category = String(r.category || r.categoryId || r.folder || r.targetFolder || r.targetCategory || '').trim().slice(0, 64);
    const folder = sanitizeCustomRuleFolder(r.folder || r.targetFolder || category);
    if (!folder) continue;
    const tag = String(r.tag || r.label || '').trim().slice(0, 64);
    if (!domainPattern && !extensionPattern) continue;
    out.push({
      id: typeof r.id === 'string' && r.id.trim() ? r.id.trim().slice(0, 64) : `rule_${i + 1}`,
      enabled: r.enabled !== false,
      domainPattern,
      extensionPattern,
      category: category || folder,
      folder,
      tag
    });
  }
  return out;
}

function getOriginSafe(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const u = new URL(rawUrl);
    if (!u.protocol || !u.host) return '';
    return u.origin.toLowerCase();
  } catch {
    return '';
  }
}

function redactProxyUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    if (u.username || u.password) {
      u.username = '';
      u.password = '';
    }
    return u.toString();
  } catch {
    return trimmed.replace(/^([a-z0-9+.-]+:\/\/)[^/@]+@/i, '$1');
  }
}

function sanitizeProxyObject(proxyVal) {
  if (!proxyVal) return null;
  if (typeof proxyVal === 'string') {
    const trimmed = proxyVal.trim();
    if (!trimmed) return '';
    return redactProxyUrl(trimmed);
  }
  if (typeof proxyVal !== 'object') return null;
  const copy = { ...proxyVal };
  delete copy.password;
  delete copy.pass;
  delete copy.username;
  delete copy.user;
  delete copy.auth;
  if (typeof copy.url === 'string') copy.url = redactProxyUrl(copy.url);
  if (typeof copy.proxyUrl === 'string') copy.proxyUrl = redactProxyUrl(copy.proxyUrl);
  return copy;
}

function extractProxySecrets(proxyVal, fallbackProxyUrl = '') {
  const secrets = {};
  const candidateUrl = typeof proxyVal === 'string'
    ? proxyVal.trim()
    : (proxyVal && typeof proxyVal === 'object' ? (proxyVal.proxyUrl || proxyVal.url || '') : '');
  const effectiveUrl = candidateUrl || (typeof fallbackProxyUrl === 'string' ? fallbackProxyUrl.trim() : '');
  if (effectiveUrl) {
    try {
      const u = new URL(effectiveUrl);
      if (u.username || u.password) {
        secrets.proxyUrl = effectiveUrl;
        if (u.username) secrets.username = decodeURIComponent(u.username);
        if (u.password) secrets.password = decodeURIComponent(u.password);
      }
    } catch {
      if (/^([a-z0-9+.-]+:\/\/)[^/@]+@/i.test(effectiveUrl)) {
        secrets.proxyUrl = effectiveUrl;
      }
    }
  }
  if (proxyVal && typeof proxyVal === 'object') {
    if (typeof proxyVal.username === 'string' && proxyVal.username) secrets.username = proxyVal.username;
    if (typeof proxyVal.user === 'string' && proxyVal.user && !secrets.username) secrets.username = proxyVal.user;
    if (typeof proxyVal.password === 'string' && proxyVal.password) secrets.password = proxyVal.password;
    if (typeof proxyVal.pass === 'string' && proxyVal.pass && !secrets.password) secrets.password = proxyVal.pass;
  }
  return Object.keys(secrets).length > 0 ? secrets : null;
}

function sanitizeHeadersForPublicOrDisk(rawHeaders) {
  const h = rawHeaders && typeof rawHeaders === 'object' ? rawHeaders : {};
  const cleaned = {
    referer: h.referer || h.Referer || '',
    userAgent: h.userAgent || h['User-Agent'] || h['user-agent'] || '',
    origin: h.origin || h.Origin || ''
  };
  for (const [k, v] of Object.entries(h)) {
    const lk = String(k).toLowerCase();
    if (isSecretHeaderKey(lk)) continue;
    if (lk === 'referer' || lk === 'useragent' || lk === 'user-agent' || lk === 'origin') continue;
    if (v !== undefined && v !== null && v !== '') {
      cleaned[k] = v;
    }
  }
  return cleaned;
}

function extractSecretHeaders(rawHeaders) {
  const h = rawHeaders && typeof rawHeaders === 'object' ? rawHeaders : {};
  const cookie = h.cookie || h.Cookie || '';
  const authorization = h.authorization || h.Authorization || '';
  const proxyAuthorization = h.proxyAuthorization || h['Proxy-Authorization'] || h['proxy-authorization'] || '';
  return {
    cookie: typeof cookie === 'string' ? cookie : '',
    authorization: typeof authorization === 'string' ? authorization : '',
    proxyAuthorization: typeof proxyAuthorization === 'string' ? proxyAuthorization : ''
  };
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function normalizeAllowedExtensionOrigins(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase();
    if (!/^(chrome-extension|moz-extension):\/\/[a-z0-9-]+$/i.test(clean)) continue;
    if (seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 64) break;
  }
  return out;
}

function buildDefaultSettings() {
  return {
    baseDownloadDir: getDefaultDownloadsDir(),
    maxConcurrentDownloads: 3,
    defaultConnections: 8,
    maxConnectionsPerTask: 16,
    speedLimitBps: 0,
    globalSpeedLimitKbps: 0,
    bandwidthSchedule: { ...DEFAULT_BANDWIDTH },
    postDownloadAction: 'none',
    connectTimeoutSec: 15,
    maxRetries: 4,
    userAgent: '',
    defaultMediaQuality: 'best',
    defaultSponsorBlock: false,
    autoCapture: true,
    confirmBeforeDownload: true,
    autoStartQueued: true,
    autoPairExtensions: true,
    allowedExtensionOrigins: [],
    collisionPolicy: 'rename',
    collisionStyle: 'parens',
    minSplitBytes: 131072,
    language: 'tr',
    proxyUrl: '',
    clipboardMonitor: true,
    autoExtractArchives: false,
    soundOnComplete: true,
    desktopNotify: true,
    launchOnStartup: true,
    apiToken: generateApiToken(),
    extensionToken: generateApiToken(),
    scheduler: normalizeSchedulerSettings(null),
    customCategoryRules: [],
    domainRules: [],
    categories: cloneCategories(DEFAULT_CATEGORIES)
  };
}

const SLEEP_VIEW = typeof SharedArrayBuffer === 'function' && typeof Atomics === 'object'
  ? new Int32Array(new SharedArrayBuffer(4))
  : null;

function sleepSyncMs(ms) {
  if (ms <= 0) return;
  if (SLEEP_VIEW) {
    try {
      Atomics.wait(SLEEP_VIEW, 0, 0, ms);
      return;
    } catch {
      // fall back to short busy-wait if Atomics.wait is restricted
    }
  }
  const until = Date.now() + ms;
  while (Date.now() < until) {
    // intentional short spin fallback
  }
}

function isWindowsLockError(err) {
  return Boolean(err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES'));
}

const FILE_IDENTITY_SAMPLE_BYTES = 64 * 1024;

/**
 * Computes a fast, content-backed file identity fingerprint (size, timestamps, inode/dev,
 * and SHA-256 of the first 64 KB + last 64 KB) for verifying ownership before deleting a completed file.
 */
function computeFileIdentitySync(filePath) {
  if (!filePath || typeof filePath !== 'string') return null;
  try {
    const st = fs.lstatSync(filePath);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    const size = Number(st.size) || 0;
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(filePath, 'r');
    try {
      if (size <= FILE_IDENTITY_SAMPLE_BYTES * 2) {
        if (size > 0) {
          const buf = Buffer.allocUnsafe(size);
          let readTotal = 0;
          while (readTotal < size) {
            const n = fs.readSync(fd, buf, readTotal, size - readTotal, readTotal);
            if (n <= 0) break;
            readTotal += n;
          }
          hash.update(buf.subarray(0, readTotal));
        }
      } else {
        const headBuf = Buffer.allocUnsafe(FILE_IDENTITY_SAMPLE_BYTES);
        const headRead = fs.readSync(fd, headBuf, 0, FILE_IDENTITY_SAMPLE_BYTES, 0);
        hash.update(headBuf.subarray(0, headRead));

        const tailBuf = Buffer.allocUnsafe(FILE_IDENTITY_SAMPLE_BYTES);
        const tailRead = fs.readSync(
          fd,
          tailBuf,
          0,
          FILE_IDENTITY_SAMPLE_BYTES,
          Math.max(0, size - FILE_IDENTITY_SAMPLE_BYTES)
        );
        hash.update(tailBuf.subarray(0, tailRead));
      }
    } finally {
      fs.closeSync(fd);
    }
    return {
      size,
      mtimeMs: Math.round(st.mtimeMs || 0),
      birthtimeMs: Math.round(st.birthtimeMs || 0),
      ino: Number(st.ino || 0),
      dev: Number(st.dev || 0),
      sampleSha256: hash.digest('hex')
    };
  } catch {
    return null;
  }
}

/**
 * Verifies that the file currently on disk at task.savePath still belongs to this completed task,
 * preventing deletion of an unrelated file placed at the same path later.
 */
function verifyTaskFileOwnershipSync(task) {
  if (!task || !task.savePath || typeof task.savePath !== 'string') return false;
  let st;
  try {
    st = fs.lstatSync(task.savePath);
  } catch {
    return false;
  }
  if (!st.isFile() || st.isSymbolicLink()) return false;

  const id = task.fileIdentity && typeof task.fileIdentity === 'object' ? task.fileIdentity : null;
  if (id && Number.isFinite(Number(id.size))) {
    if (st.size !== Number(id.size)) return false;
    if (Number(id.ino) > 0 && Number(st.ino) > 0 && Number(st.ino) !== Number(id.ino)) {
      return false;
    }
    if (Number(id.dev) > 0 && Number(st.dev) > 0 && Number(st.dev) !== Number(id.dev)) {
      return false;
    }
    if (Number.isFinite(Number(id.mtimeMs)) && id.mtimeMs > 0) {
      if (Math.abs(Math.round(st.mtimeMs || 0) - Number(id.mtimeMs)) > 2500) {
        return false;
      }
    }
    if (typeof id.sampleSha256 === 'string' && id.sampleSha256.length === 64) {
      const current = computeFileIdentitySync(task.savePath);
      if (!current || current.sampleSha256 !== id.sampleSha256) {
        return false;
      }
    }
    return true;
  }

  // Legacy completed records without fileIdentity: require strict size & timestamp agreement
  const expectedSize = Number.isFinite(Number(task.totalBytes)) && Number(task.totalBytes) > 0
    ? Number(task.totalBytes)
    : (Number.isFinite(Number(task.downloadedBytes)) && Number(task.downloadedBytes) > 0
      ? Number(task.downloadedBytes)
      : null);
  if (expectedSize === null || st.size !== expectedSize) {
    return false;
  }
  if (Number.isFinite(Number(task.completedAt)) && Number(task.completedAt) > 0) {
    // Reject if the file was overwritten/replaced after task completion
    if ((st.mtimeMs || 0) > Number(task.completedAt) + 10000) {
      return false;
    }
  }
  if (typeof task.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(task.sha256) && st.size <= 64 * 1024 * 1024) {
    try {
      const actualHash = crypto.createHash('sha256').update(fs.readFileSync(task.savePath)).digest('hex');
      if (actualHash.toLowerCase() !== task.sha256.toLowerCase()) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Unlinks a file synchronously with brief Windows EBUSY/EPERM retries,
 * and schedules background retries if an AV/Explorer/socket handle is still closing.
 */
function unlinkWithRetry(filePath, verifyBeforeRetry = null) {
  if (!filePath || typeof filePath !== 'string') return false;
  const delays = [15, 35];
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      if (!fs.existsSync(filePath)) return true;
      if (attempt > 0 && typeof verifyBeforeRetry === 'function' && !verifyBeforeRetry()) {
        return false;
      }
      fs.unlinkSync(filePath);
      return true;
    } catch (err) {
      if (err && err.code === 'ENOENT') return true;
      if (isWindowsLockError(err) && attempt < delays.length) {
        sleepSyncMs(delays[attempt]);
        continue;
      }
      if (isWindowsLockError(err)) {
        const timer = setTimeout(() => {
          try {
            if (typeof verifyBeforeRetry === 'function' && !verifyBeforeRetry()) return;
            if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
          } catch {
            // final best-effort cleanup
          }
        }, 250);
        if (typeof timer.unref === 'function') timer.unref();
      }
      return false;
    }
  }
  return false;
}

/**
 * Cleans up leftover .tmp files in dataDir from previous abrupt exits.
 */
function cleanupStaleTempJsonFiles(dataDir) {
  try {
    const entries = fs.readdirSync(dataDir);
    const now = Date.now();
    for (const name of entries) {
      if (/^(downloads|settings)\.json\..+\.tmp$/i.test(name)) {
        const full = path.join(dataDir, name);
        try {
          const st = fs.statSync(full);
          if (now - st.mtimeMs > 15000) {
            fs.unlinkSync(full);
          }
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
}

/**
 * Atomically writes JSON to disk via temp file + rename (never falls back to unsafe direct overwrite).
 */
function writeJsonAtomicSync(filePath, data, { fsync = true } = {}) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const json = JSON.stringify(data, null, 2);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const bakPath = `${filePath}.bak`;
  const backoffs = [10, 20, 30, 50, 75, 100, 150];

  // Snapshot the previous valid main file into .bak before replacing it (no blocking fsync on backup)
  if (fs.existsSync(filePath)) {
    try {
      const prevRaw = fs.readFileSync(filePath, 'utf8');
      if (prevRaw && prevRaw.trim()) {
        JSON.parse(prevRaw);
        const bakTmp = `${bakPath}.${process.pid}.${Date.now()}.tmp`;
        try {
          fs.writeFileSync(bakTmp, prevRaw, 'utf8');
          fs.renameSync(bakTmp, bakPath);
        } catch {
          try { if (fs.existsSync(bakTmp)) fs.unlinkSync(bakTmp); } catch {}
        }
      }
    } catch {
      // Never overwrite a good .bak with a corrupted main file
    }
  }

  try {
    const fd = fs.openSync(tmpPath, 'w');
    try {
      fs.writeFileSync(fd, json, 'utf8');
      if (fsync) {
        fs.fsyncSync(fd);
      }
    } finally {
      fs.closeSync(fd);
    }

    let lastRenameErr = null;
    for (let attempt = 0; attempt <= backoffs.length; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        return;
      } catch (err) {
        lastRenameErr = err;
        if (isWindowsLockError(err) && attempt < backoffs.length) {
          sleepSyncMs(backoffs[attempt]);
          continue;
        }
        throw err;
      }
    }
    throw lastRenameErr || new Error(`Atomik yazım başarısız: ${filePath}`);
  } finally {
    if (fs.existsSync(tmpPath)) {
      try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    }
  }
}

/**
 * Write snapshots asynchronously, committing only the current generation.
 */
async function writeJsonAtomicAsync(filePath, data, { shouldCommit = null } = {}) {
  const dir = path.dirname(filePath);
  await fs.promises.mkdir(dir, { recursive: true });
  const json = JSON.stringify(data, null, 2);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const bakPath = `${filePath}.bak`;
  const backoffs = [15, 25, 40, 60, 80, 120, 160, 200];

  // Best-effort non-blocking .bak snapshot
  try {
    // A pending async read holds a Windows handle across event-loop turns and
    // can block a synchronous handoff or shutdown rename on the same thread.
    const prevRaw = fs.readFileSync(filePath, 'utf8');
    if (prevRaw && prevRaw.trim()) {
      JSON.parse(prevRaw);
      const bakTmp = `${bakPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
      try {
        await fs.promises.writeFile(bakTmp, prevRaw, 'utf8');
        if (!shouldCommit || shouldCommit()) fs.renameSync(bakTmp, bakPath);
        else await fs.promises.unlink(bakTmp);
      } catch {
        await fs.promises.unlink(bakTmp).catch(() => {});
      }
    }
  } catch {
    // Ignore missing or corrupt main file
  }

  try {
    await fs.promises.writeFile(tmpPath, json, 'utf8');
    if (typeof shouldCommit === 'function' && !shouldCommit()) {
      return;
    }
    let lastErr = null;
    for (let attempt = 0; attempt <= backoffs.length; attempt++) {
      if (typeof shouldCommit === 'function' && !shouldCommit()) {
        return;
      }
      try {
        // Keep the generation check and commit in one event-loop turn.
        fs.renameSync(tmpPath, filePath);
        return;
      } catch (err) {
        lastErr = err;
        if (isWindowsLockError(err) && attempt < backoffs.length) {
          await new Promise((r) => setTimeout(r, backoffs[attempt]));
          continue;
        }
        throw err;
      }
    }
    throw lastErr || new Error(`Atomik asenkron yazım başarısız: ${filePath}`);
  } finally {
    await fs.promises.unlink(tmpPath).catch(() => {});
  }
}

function tryReadAndValidateJson(filePath, validateFn = null) {
  if (!fs.existsSync(filePath)) return { exists: false, ok: false, data: null };
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw || !raw.trim()) {
      return { exists: true, ok: false, data: null, error: new Error(`Boş JSON dosyası: ${filePath}`) };
    }
    const parsed = JSON.parse(raw);
    if (typeof validateFn === 'function' && !validateFn(parsed)) {
      return { exists: true, ok: false, data: null, error: new Error(`Geçersiz JSON şeması: ${filePath}`) };
    }
    return { exists: true, ok: true, data: parsed };
  } catch (err) {
    return { exists: true, ok: false, data: null, error: err };
  }
}

/**
 * Loads JSON from main file, falling back to .bak and newest .tmp recovery candidates without destroying them.
 */
function loadJsonWithRecoverySync(filePath, validateFn = null) {
  const dir = path.dirname(filePath);
  const baseName = path.basename(filePath);
  const candidates = [filePath, `${filePath}.bak`];

  try {
    if (fs.existsSync(dir)) {
      const tmpMatches = fs.readdirSync(dir)
        .filter((name) => name.startsWith(`${baseName}.`) && name.endsWith('.tmp') && !name.startsWith(`${baseName}.bak.`))
        .map((name) => {
          const full = path.join(dir, name);
          let mtimeMs = 0;
          try { mtimeMs = fs.statSync(full).mtimeMs; } catch {}
          return { full, mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const item of tmpMatches) {
        candidates.push(item.full);
      }
    }
  } catch {
    // ignore directory scan failure
  }

  let sawAnyFile = false;
  let lastError = null;

  for (let i = 0; i < candidates.length; i++) {
    const candidatePath = candidates[i];
    const res = tryReadAndValidateJson(candidatePath, validateFn);
    if (res.exists) sawAnyFile = true;
    if (res.ok) {
      if (i > 0 && fs.existsSync(filePath)) {
        try {
          fs.copyFileSync(filePath, `${filePath}.corrupt.${Date.now()}`);
        } catch {
          // best-effort corrupt snapshot
        }
      }
      return {
        ok: true,
        data: res.data,
        recoveredFrom: i > 0 ? candidatePath : null,
        fresh: false,
        allCorrupt: false
      };
    }
    if (res.error) lastError = res.error;
  }

  if (!sawAnyFile) {
    return { ok: true, data: null, recoveredFrom: null, fresh: true, allCorrupt: false };
  }

  return {
    ok: false,
    data: null,
    recoveredFrom: null,
    fresh: false,
    allCorrupt: true,
    error: lastError || new Error(`Tüm JSON kurtarma adayları bozuk: ${filePath}`)
  };
}

class DownloadStore extends EventEmitter {
  constructor(dataDir = DEFAULT_DATA_DIR) {
    super();
    this.dataDir = path.resolve(dataDir || DEFAULT_DATA_DIR);
    this.downloadsFile = path.join(this.dataDir, 'downloads.json');
    this.settingsFile = path.join(this.dataDir, 'settings.json');
    this.lockFile = path.join(this.dataDir, 'voltdm.lock');
    this.instanceId = crypto.randomUUID();

    this.settings = buildDefaultSettings();
    this.downloads = new Map();
    this._runtimeSecrets = new Map();
    this._workCount = 0;
    this._batchCompleted = 0;
    this._batchRequests = new Map();
    this.sniffedStreams = [];
    this.taskRunner = null;
    this.onTasksRemoved = null;
    this.initialized = false;

    this._saveTimer = null;
    this._saveImmediateScheduled = false;
    this._asyncPersistChain = Promise.resolve();
    this._persistGen = 0;
    this._dirty = false;
    this._dispatchedIds = new Set();
    this._scheduling = false;
    this._dispatchSuspended = false;
    this._lockAcquired = false;
    this._lockInfo = null;
    this._queueOrderCounter = 0;
    this.lastSaveError = null;
    this.lastLoadError = null;
    this.recoveryFailed = false;
  }

  /**
   * Acquires an exclusive process lock (voltdm.lock) in dataDir before touching state or recovering tasks.
   */
  acquireLock(options = {}) {
    fs.mkdirSync(this.dataDir, { recursive: true });

    if (options.instanceId && !this._lockAcquired) {
      this.instanceId = String(options.instanceId);
    }

    const port = Number.isFinite(Number(options.port)) ? Number(options.port) : (this._lockInfo?.port ?? null);

    if (this._lockAcquired) {
      if (port !== null && this._lockInfo && this._lockInfo.port !== port) {
        this._lockInfo = { ...this._lockInfo, port };
        try {
          writeJsonAtomicSync(this.lockFile, this._lockInfo);
        } catch {
          // ignore non-fatal port update error
        }
      }
      return { ...this._lockInfo };
    }

    const inProcOwner = ACTIVE_PROCESS_LOCKS.get(this.dataDir);
    if (inProcOwner && inProcOwner !== this.instanceId) {
      const err = new Error(`Veri dizini zaten başka bir Siphra örneği tarafından kilitli: ${this.dataDir}`);
      err.code = 'ERR_DATA_DIR_LOCKED';
      throw err;
    }

    const makePayload = () => ({
      pid: process.pid,
      instanceId: this.instanceId,
      startedAt: new Date().toISOString(),
      startedAtMs: Date.now(),
      port
    });

    for (let attempt = 0; attempt < 2; attempt++) {
      const payload = makePayload();
      try {
        fs.writeFileSync(this.lockFile, JSON.stringify(payload, null, 2), { flag: 'wx', encoding: 'utf8' });
        this._lockAcquired = true;
        this._lockInfo = payload;
        ACTIVE_PROCESS_LOCKS.set(this.dataDir, this.instanceId);
        _lockInstances.add(this);
        ensureProcessExitLockCleanup();
        return { ...payload };
      } catch (err) {
        if (!err || err.code !== 'EEXIST') throw err;

        let existing = null;
        for (let r = 0; r < 2; r++) {
          try {
            const raw = fs.readFileSync(this.lockFile, 'utf8');
            if (raw && raw.trim()) {
              existing = JSON.parse(raw);
              break;
            }
          } catch {
            // retry briefly in case writer just opened file
          }
          if (r === 0) sleepSyncMs(25);
        }

        const existingPid = Number(existing?.pid);
        const existingInst = existing?.instanceId ? String(existing.instanceId) : '';
        const sameOwner = existingInst && existingInst === this.instanceId && existingPid === process.pid;

        if (!sameOwner && existing && isPidAlive(existingPid)) {
          const lockErr = new Error(
            `Veri dizini başka bir canlı Siphra süreci tarafından kilitli (PID=${existingPid}, instanceId=${existingInst || 'unknown'})`
          );
          lockErr.code = 'ERR_DATA_DIR_LOCKED';
          lockErr.lockHolder = existing;
          throw lockErr;
        }

        // Stale or dead-PID lockfile: remove and retry once
        try {
          fs.unlinkSync(this.lockFile);
        } catch (unlinkErr) {
          if (unlinkErr && unlinkErr.code !== 'ENOENT') {
            const lockErr = new Error(`Eski kilit dosyası kaldırılamadı: ${unlinkErr.message}`);
            lockErr.code = 'ERR_DATA_DIR_LOCKED';
            throw lockErr;
          }
        }
      }
    }

    const failErr = new Error(`Veri dizini kilidi alınamadı: ${this.lockFile}`);
    failErr.code = 'ERR_DATA_DIR_LOCKED';
    throw failErr;
  }

  /**
   * Releases voltdm.lock if owned by this store instance.
   */
  releaseLock() {
    if (ACTIVE_PROCESS_LOCKS.get(this.dataDir) === this.instanceId) {
      ACTIVE_PROCESS_LOCKS.delete(this.dataDir);
    }
    _lockInstances.delete(this);
    if (!this._lockAcquired) return false;
    this._lockAcquired = false;
    try {
      if (fs.existsSync(this.lockFile)) {
        const raw = fs.readFileSync(this.lockFile, 'utf8');
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch {}
        if (!parsed || parsed.instanceId === this.instanceId || parsed.pid === process.pid) {
          fs.unlinkSync(this.lockFile);
        }
      }
    } catch {
      // ignore release error
    }
    this._lockInfo = null;
    return true;
  }

  /**
   * Loads settings and downloads from disk with backup recovery and crash-recovery normalization.
   */
  _load() {
    this.recoveryFailed = false;
    this.lastLoadError = null;

    // Load settings with .bak / .tmp recovery
    const settingsRes = loadJsonWithRecoverySync(
      this.settingsFile,
      (obj) => Boolean(obj && typeof obj === 'object' && !Array.isArray(obj))
    );
    const defaults = buildDefaultSettings();

    if (settingsRes.ok && settingsRes.data) {
      const loadedSettings = settingsRes.data;
      const normalizedCategories = Array.isArray(loadedSettings.categories) && loadedSettings.categories.length
        ? cloneCategories(loadedSettings.categories)
        : defaults.categories;
      const validToken =
        typeof loadedSettings.apiToken === 'string' && loadedSettings.apiToken.trim().length >= 16
          ? loadedSettings.apiToken.trim()
          : defaults.apiToken;
      const validExtToken =
        typeof loadedSettings.extensionToken === 'string' && loadedSettings.extensionToken.trim().length >= 16
          ? loadedSettings.extensionToken.trim()
          : defaults.extensionToken;
      const loadedBps = toFiniteNumber(loadedSettings.speedLimitBps);
      const loadedKbps = toFiniteNumber(loadedSettings.globalSpeedLimitKbps ?? loadedSettings.globalSpeedLimitKBps);
      const effectiveBps = loadedBps !== null
        ? Math.max(0, Math.round(loadedBps))
        : (loadedKbps !== null ? Math.max(0, Math.round(loadedKbps)) * 1024 : 0);
      const effectiveKbps = loadedKbps !== null
        ? Math.max(0, Math.round(loadedKbps))
        : Math.round(effectiveBps / 1024);
      const loadedTimeout = toFiniteNumber(loadedSettings.connectTimeoutSec);
      const loadedRetries = toFiniteNumber(loadedSettings.maxRetries);
      const loadedQuality = typeof loadedSettings.defaultMediaQuality === 'string' &&
        ALLOWED_MEDIA_QUALITIES.has(loadedSettings.defaultMediaQuality.trim())
        ? loadedSettings.defaultMediaQuality.trim()
        : defaults.defaultMediaQuality;

      this.settings = {
        ...defaults,
        ...loadedSettings,
        speedLimitBps: effectiveBps,
        globalSpeedLimitKbps: effectiveKbps,
        bandwidthSchedule: normalizeBandwidth(loadedSettings.bandwidthSchedule) || defaults.bandwidthSchedule,
        postDownloadAction: POST_ACTIONS.has(loadedSettings.postDownloadAction) ? loadedSettings.postDownloadAction : 'none',
        connectTimeoutSec: loadedTimeout !== null ? Math.max(3, Math.min(300, Math.round(loadedTimeout))) : defaults.connectTimeoutSec,
        maxRetries: loadedRetries !== null ? Math.max(0, Math.min(20, Math.round(loadedRetries))) : defaults.maxRetries,
        userAgent: typeof loadedSettings.userAgent === 'string' ? loadedSettings.userAgent.trim().slice(0, 512) : '',
        defaultMediaQuality: loadedQuality,
        defaultSponsorBlock: Boolean(loadedSettings.defaultSponsorBlock),
        confirmBeforeDownload: loadedSettings.confirmBeforeDownload !== false,
        autoCapture: loadedSettings.autoCapture !== undefined ? Boolean(loadedSettings.autoCapture) : defaults.autoCapture,
        autoStartQueued: loadedSettings.autoStartQueued !== undefined ? Boolean(loadedSettings.autoStartQueued) : defaults.autoStartQueued,
        autoPairExtensions: loadedSettings.autoPairExtensions !== undefined ? Boolean(loadedSettings.autoPairExtensions) : defaults.autoPairExtensions,
        allowedExtensionOrigins: normalizeAllowedExtensionOrigins(loadedSettings.allowedExtensionOrigins),
        language: loadedSettings.language === 'en' ? 'en' : 'tr',
        proxyUrl: typeof loadedSettings.proxyUrl === 'string' ? loadedSettings.proxyUrl.trim() : '',
        clipboardMonitor: loadedSettings.clipboardMonitor !== undefined ? Boolean(loadedSettings.clipboardMonitor) : defaults.clipboardMonitor,
        autoExtractArchives: Boolean(loadedSettings.autoExtractArchives),
        soundOnComplete: loadedSettings.soundOnComplete !== undefined ? Boolean(loadedSettings.soundOnComplete) : defaults.soundOnComplete,
        desktopNotify: loadedSettings.desktopNotify !== undefined ? Boolean(loadedSettings.desktopNotify) : defaults.desktopNotify,
        apiToken: validToken,
        extensionToken: validExtToken,
        scheduler: normalizeSchedulerSettings(loadedSettings.scheduler, defaults.scheduler),
        customCategoryRules: normalizeCustomCategoryRules(loadedSettings.customCategoryRules),
        domainRules: normalizeDomainRules(loadedSettings.domainRules) || [],
        categories: normalizedCategories
      };
      const iconsMigrated = Array.isArray(loadedSettings.categories) &&
        loadedSettings.categories.some((c, i) => c?.icon !== normalizedCategories[i]?.icon);
      const fieldsMigrated =
        loadedSettings.apiToken !== validToken ||
        loadedSettings.extensionToken !== validExtToken ||
        loadedSettings.language === undefined ||
        loadedSettings.proxyUrl === undefined ||
        loadedSettings.clipboardMonitor === undefined ||
        loadedSettings.autoExtractArchives === undefined ||
        loadedSettings.soundOnComplete === undefined ||
        loadedSettings.desktopNotify === undefined ||
        loadedSettings.globalSpeedLimitKbps === undefined ||
        loadedSettings.connectTimeoutSec === undefined ||
        loadedSettings.maxRetries === undefined ||
        loadedSettings.userAgent === undefined ||
        loadedSettings.defaultMediaQuality === undefined ||
        loadedSettings.defaultSponsorBlock === undefined ||
        loadedSettings.scheduler === undefined ||
        loadedSettings.customCategoryRules === undefined ||
        loadedSettings.domainRules === undefined ||
        loadedSettings.autoPairExtensions === undefined ||
        loadedSettings.allowedExtensionOrigins === undefined;
      if (settingsRes.recoveredFrom || iconsMigrated || fieldsMigrated) {
        writeJsonAtomicSync(this.settingsFile, this.settings);
      }
    } else if (settingsRes.fresh) {
      this.settings = defaults;
      writeJsonAtomicSync(this.settingsFile, this.settings);
    } else {
      // All settings candidates were corrupt; keep defaults in memory without overwriting backup files
      this.settings = defaults;
      this.lastLoadError = settingsRes.error;
    }

    // Ensure IDM category directories exist inside baseDownloadDir
    try {
      ensureCategoryDirs(this.settings.baseDownloadDir, this.settings.categories);
    } catch {
      this.settings.baseDownloadDir = getDefaultDownloadsDir();
      ensureCategoryDirs(this.settings.baseDownloadDir, this.settings.categories);
    }

    // Load downloads with .bak / .tmp recovery
    this.downloads.clear();
    this._runtimeSecrets.clear();
    const dlRes = loadJsonWithRecoverySync(
      this.downloadsFile,
      (obj) => Boolean(Array.isArray(obj) || (obj && typeof obj === 'object' && Array.isArray(obj.downloads)))
    );

    if (dlRes.allCorrupt) {
      // CRITICAL (#16): Never overwrite backups with empty [] when all recovery candidates are corrupt
      this.recoveryFailed = true;
      this.lastLoadError = dlRes.error;
      return;
    }

    const list = Array.isArray(dlRes.data)
      ? dlRes.data
      : Array.isArray(dlRes.data?.downloads)
        ? dlRes.data.downloads
        : [];

    let recoveredCrash = false;
    for (const item of list) {
      if (!item || !item.id) continue;
      const rawUpdatedAt = toFiniteNumber(item.updatedAt);
      const task = this._normalizeTaskRecord(item);
      if (ACTIVE_STATUSES.has(task.status)) {
        if (Number.isFinite(task.activeStartedAt) && task.activeStartedAt > 0) {
          const refTs = rawUpdatedAt !== null && rawUpdatedAt > 0 ? rawUpdatedAt : task.activeStartedAt;
          task.elapsedMs = Math.max(0, Number(task.elapsedMs || 0)) + Math.max(0, refTs - task.activeStartedAt);
        }
        task.activeStartedAt = null;
        task.status = 'paused';
        task.statusText = 'Duraklatıldı (Oturum kurtarma)';
        task.speedBps = 0;
        task.activeConnections = 0;
        task.etaSeconds = null;
        if (Array.isArray(task.segments)) {
          task.segments = task.segments.map((seg) =>
            seg && seg.status === 'downloading'
              ? { ...seg, status: 'paused', speedBps: 0 }
              : seg
          );
        }
        task.updatedAt = Date.now();
        recoveredCrash = true;
      }
      this.downloads.set(task.id, task);
      if (task.batchRequestId && !this._batchRequests.has(task.batchRequestId)) {
        this._batchRequests.set(task.batchRequestId, []);
        if (this._batchRequests.size > 200) this._batchRequests.delete(this._batchRequests.keys().next().value);
      }
      if (task.batchRequestId) {
        this._batchRequests.get(task.batchRequestId).push(task.id);
      }
    }

    // Only clean up stale temp files AFTER recovery succeeded cleanly
    cleanupStaleTempJsonFiles(this.dataDir);

    if (dlRes.fresh || dlRes.recoveredFrom || recoveredCrash) {
      this._persistDownloadsNow();
    }
  }

  /**
   * Acquires dataDir lock, initializes store from disk, ensures category dirs, and recovers crashed tasks.
   */
  init(options = {}) {
    if (this.initialized) return this;
    this.acquireLock(options);
    this._load();
    for (const task of this.downloads.values()) this._trackWork(null, task.status);
    this.initialized = true;
    return this;
  }

  _ensureInit() {
    if (!this.initialized) {
      this.init();
    }
  }

  _setTaskSecrets(id, raw) {
    if (!id || !raw || typeof raw !== 'object') return;
    const prev = this._runtimeSecrets.get(id) || { headers: {}, proxy: null };
    const nextHeaders = { ...(prev.headers || {}) };
    if (raw.headers && typeof raw.headers === 'object') {
      const extracted = extractSecretHeaders(raw.headers);
      if (raw.headers.cookie !== undefined || raw.headers.Cookie !== undefined) {
        nextHeaders.cookie = extracted.cookie;
      }
      if (raw.headers.authorization !== undefined || raw.headers.Authorization !== undefined) {
        nextHeaders.authorization = extracted.authorization;
      }
      if (
        raw.headers.proxyAuthorization !== undefined ||
        raw.headers['Proxy-Authorization'] !== undefined ||
        raw.headers['proxy-authorization'] !== undefined
      ) {
        nextHeaders.proxyAuthorization = extracted.proxyAuthorization;
      }
    }
    let nextProxy = prev.proxy;
    if (raw.proxy !== undefined || raw.proxyPolicy !== undefined || raw.proxyUrl !== undefined) {
      const pSecrets =
        extractProxySecrets(raw.proxy, raw.proxyUrl) ||
        extractProxySecrets(raw.proxyPolicy, raw.proxyUrl);
      if (pSecrets) {
        nextProxy = { ...(prev.proxy || {}), ...pSecrets };
      } else if (raw.proxyUrl === '' || raw.proxy === null || raw.proxyPolicy === 'direct' || raw.proxyPolicy === 'none') {
        nextProxy = null;
      }
    }
    const hasHeaderSecrets = Boolean(nextHeaders.cookie || nextHeaders.authorization || nextHeaders.proxyAuthorization);
    if (!hasHeaderSecrets && !nextProxy) {
      this._runtimeSecrets.delete(id);
    } else {
      this._runtimeSecrets.set(id, {
        headers: nextHeaders,
        proxy: nextProxy
      });
    }
  }

  _clearTaskOriginSecrets(id) {
    const entry = this._runtimeSecrets.get(id);
    if (!entry) return;
    entry.headers = { cookie: '', authorization: '', proxyAuthorization: '' };
    if (!entry.proxy) {
      this._runtimeSecrets.delete(id);
    }
  }

  getTaskSecrets(id) {
    const entry = this._runtimeSecrets.get(id);
    if (!entry) return { headers: {}, proxy: null };
    return {
      headers: { ...(entry.headers || {}) },
      proxy: entry.proxy ? { ...entry.proxy } : null
    };
  }

  toPublicTask(task) {
    if (!task) return null;
    const copy = {
      ...task,
      headers: sanitizeHeadersForPublicOrDisk(task.headers),
      segments: Array.isArray(task.segments) ? task.segments.map((s) => ({ ...s })) : [],
      tags: Array.isArray(task.tags) ? [...task.tags] : []
    };
    if (copy.proxyUrl) copy.proxyUrl = redactProxyUrl(copy.proxyUrl);
    if (copy.proxy !== undefined) copy.proxy = sanitizeProxyObject(copy.proxy);
    if (copy.proxyPolicy !== undefined) {
      copy.proxyPolicy = typeof copy.proxyPolicy === 'object' && copy.proxyPolicy !== null
        ? sanitizeProxyObject(copy.proxyPolicy)
        : copy.proxyPolicy;
    }
    if (copy.validator && typeof copy.validator === 'object') {
      copy.validator = { ...copy.validator };
    }
    return copy;
  }

  getPublicTask(task) {
    return this.toPublicTask(task);
  }

  _serializeTaskForDisk(task) {
    return this.toPublicTask(task);
  }

  _attachRuntimeSecrets(task) {
    if (!task) return null;
    const secrets = this._runtimeSecrets.get(task.id);
    const mergedHeaders = {
      ...sanitizeHeadersForPublicOrDisk(task.headers),
      ...(secrets?.headers?.cookie ? { cookie: secrets.headers.cookie } : {}),
      ...(secrets?.headers?.authorization ? { authorization: secrets.headers.authorization } : {}),
      ...(secrets?.headers?.proxyAuthorization ? { proxyAuthorization: secrets.headers.proxyAuthorization } : {})
    };
    const merged = {
      ...task,
      headers: mergedHeaders,
      segments: Array.isArray(task.segments) ? task.segments.map((s) => ({ ...s })) : [],
      tags: Array.isArray(task.tags) ? [...task.tags] : []
    };
    if (secrets?.proxy?.proxyUrl) {
      merged.proxyUrl = secrets.proxy.proxyUrl;
    }
    if (secrets?.proxy && merged.proxy && typeof merged.proxy === 'object') {
      merged.proxy = {
        ...merged.proxy,
        ...secrets.proxy,
        ...(secrets.proxy.proxyUrl && merged.proxy.url ? { url: secrets.proxy.proxyUrl } : {})
      };
    }
    if (secrets?.proxy && merged.proxyPolicy && typeof merged.proxyPolicy === 'object') {
      merged.proxyPolicy = {
        ...merged.proxyPolicy,
        ...secrets.proxy,
        ...(secrets.proxy.proxyUrl && merged.proxyPolicy.url ? { url: secrets.proxy.proxyUrl } : {})
      };
    }
    return merged;
  }

  _normalizeTaskRecord(raw) {
    const now = Date.now();
    const id = raw.id || `dl_${now}_${crypto.randomBytes(3).toString('hex')}`;
    const catMeta = detectCategory(
      raw.filename || '',
      raw.mimeType || '',
      raw.category || raw.categoryId || null,
      Boolean(raw.audioOnly),
      this.settings.categories,
      raw.finalUrl || raw.url || '',
      this.settings.customCategoryRules
    );
    const { ext } = splitFilenameAndExt(raw.filename || '');

    // Capture sensitive headers & proxy credentials into memory-only _runtimeSecrets
    this._setTaskSecrets(id, raw);

    const maxConn = Math.max(1, Number(this.settings.maxConnectionsPerTask) || 16);
    const defaultConn = Math.min(maxConn, Math.max(1, Number(this.settings.defaultConnections) || 8));
    const startedAt = toFiniteNumber(raw.startedAt);
    const activeStartedAt = toFiniteNumber(raw.activeStartedAt);
    const rawElapsed = toFiniteNumber(raw.elapsedMs);
    const rawDur = toFiniteNumber(raw.durationMs);
    const rawConn = toFiniteNumber(raw.connections);
    const clampedConn = rawConn !== null
      ? Math.max(1, Math.min(maxConn, Math.round(rawConn)))
      : defaultConn;

    const rawPriority = typeof raw.priority === 'string' ? raw.priority.trim().toLowerCase() : 'normal';
    const priority = ALLOWED_PRIORITIES.has(rawPriority) ? rawPriority : 'normal';
    const rawQueueOrder = toFiniteNumber(raw.queueOrder);
    const queueOrder = rawQueueOrder !== null ? rawQueueOrder : (Number.isFinite(raw.createdAt) ? raw.createdAt : now) + (++this._queueOrderCounter * 0.0001);

    let scheduledAt = null;
    if (raw.scheduledAt !== undefined && raw.scheduledAt !== null && raw.scheduledAt !== '') {
      const timestamp = Number(raw.scheduledAt);
      const parsed = Number.isFinite(timestamp) ? timestamp : Date.parse(String(raw.scheduledAt));
      if (Number.isFinite(parsed)) scheduledAt = parsed;
    }

    const expectedHash = raw.expectedHash || raw.checksum || raw.expectedSha256 || null;
    const checksum = raw.checksum || raw.expectedHash || raw.expectedSha256 || null;
    const etag = raw.etag ?? raw.validator?.etag ?? null;
    const lastModified = raw.lastModified ?? raw.validator?.lastModified ?? null;
    const totalBytes = typeof raw.totalBytes === 'number'
      ? raw.totalBytes
      : toFiniteNumber(raw.validator?.totalBytes);

    const tagsSet = new Set(Array.isArray(raw.tags) ? raw.tags.map((t) => String(t).trim()).filter(Boolean) : []);
    if (typeof raw.tag === 'string' && raw.tag.trim()) tagsSet.add(raw.tag.trim());
    if (catMeta.tag) tagsSet.add(catMeta.tag);

    const sanitizedProxyObj = raw.proxy !== undefined ? sanitizeProxyObject(raw.proxy) : undefined;
    const sanitizedProxyPolicy = raw.proxyPolicy !== undefined
      ? (typeof raw.proxyPolicy === 'object' && raw.proxyPolicy !== null ? sanitizeProxyObject(raw.proxyPolicy) : raw.proxyPolicy)
      : undefined;
    const sanitizedProxyUrl = raw.proxyUrl !== undefined ? redactProxyUrl(String(raw.proxyUrl || '')) : undefined;

    const task = {
      id,
      url: raw.url || '',
      initialUrl: raw.initialUrl || raw.url || '',
      finalUrl: raw.finalUrl || raw.url || '',
      resolvedUrl: raw.resolvedUrl || raw.finalUrl || raw.url || '',
      pageUrl: raw.pageUrl || '',
      filename: raw.filename || 'download.bin',
      extension: raw.extension !== undefined ? raw.extension : ext,
      category: catMeta.folder,
      categoryId: catMeta.id,
      dirPath: raw.dirPath || path.join(this.settings.baseDownloadDir, catMeta.folder),
      savePath: raw.savePath || '',
      tempPath: raw.tempPath || (raw.savePath ? `${raw.savePath}.voltdm.part` : ''),
      fileCreatedByTask: Boolean(raw.fileCreatedByTask),
      mimeType: raw.mimeType || '',

      type: raw.type || (raw.isMedia ? 'media' : 'http'),
      isMedia: Boolean(raw.isMedia || raw.type === 'media'),
      quality: raw.quality || null,
      formatId: raw.formatId || null,
      audioOnly: Boolean(raw.audioOnly),
      subtitleLangs: Array.isArray(raw.subtitleLangs) ? raw.subtitleLangs.slice(0, 5) : [],
      embedSubtitles: raw.embedSubtitles === true,
      audioLang: typeof raw.audioLang === 'string' ? raw.audioLang : null,
      clipStart: raw.clipStart !== undefined ? raw.clipStart : null,
      clipEnd: raw.clipEnd !== undefined ? raw.clipEnd : null,
      sponsorBlock: Boolean(raw.sponsorBlock),
      extractedDir: raw.extractedDir || null,

      status: raw.status || 'queued',
      statusText: raw.statusText || '',
      totalBytes,
      downloadedBytes: typeof raw.downloadedBytes === 'number' ? raw.downloadedBytes : 0,
      progress: typeof raw.progress === 'number' ? raw.progress : 0,
      speedBps: typeof raw.speedBps === 'number' ? raw.speedBps : 0,
      peakSpeedBps: Math.max(positiveMetric(raw.peakSpeedBps), positiveMetric(raw.speedBps)),
      etaSeconds: typeof raw.etaSeconds === 'number' ? raw.etaSeconds : null,

      resumable: raw.resumable !== undefined ? Boolean(raw.resumable) : Boolean(raw.supportsRanges),
      supportsRanges: raw.supportsRanges !== undefined ? Boolean(raw.supportsRanges) : Boolean(raw.resumable),
      connections: clampedConn,
      activeConnections: Number.isFinite(raw.activeConnections) ? raw.activeConnections : 0,
      workStealCount: Number.isFinite(raw.workStealCount) ? raw.workStealCount : 0,
      minSplitBytes: Number.isFinite(raw.minSplitBytes) ? raw.minSplitBytes : this.settings.minSplitBytes,

      etag,
      lastModified,
      validator: {
        etag,
        lastModified,
        totalBytes
      },
      expectedHash,
      checksum,
      hashAlgorithm: raw.hashAlgorithm || (expectedHash ? 'sha256' : null),
      sha256: raw.sha256 || raw.checksumSha256 || null,
      checksumSha256: raw.checksumSha256 || raw.sha256 || null,
      fileCreatedByTask: Boolean(raw.fileCreatedByTask),
      fileIdentity: raw.fileIdentity && typeof raw.fileIdentity === 'object' ? { ...raw.fileIdentity } : null,

      priority,
      queueOrder,
      scheduledAt,
      autoStart: raw.autoStart !== false,
      ignoreScheduler: Boolean(raw.ignoreScheduler),
      tags: Array.from(tagsSet),

      clientRole: raw.clientRole || null,
      clientId: raw.ownerClientId || raw.clientId || null,
      clientJobId: raw.clientJobId || null,
      batchRequestId: raw.batchRequestId || null,

      segments: Array.isArray(raw.segments) ? raw.segments : [],

      headers: sanitizeHeadersForPublicOrDisk(raw.headers),

      mediaInfo: raw.mediaInfo || null,
      source: raw.source || 'ui',
      error: raw.error || null,
      errorCode: raw.errorCode || null,
      createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : now,
      updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : now,
      startedAt: startedAt > 0 ? startedAt : null,
      activeStartedAt: activeStartedAt > 0 ? activeStartedAt : null,
      elapsedMs: rawElapsed !== null && rawElapsed >= 0 ? rawElapsed : 0,
      durationMs: rawDur !== null && rawDur >= 0 ? rawDur : null,
      completedAt: raw.completedAt || null
    };

    if (sanitizedProxyUrl !== undefined) task.proxyUrl = sanitizedProxyUrl;
    if (sanitizedProxyObj !== undefined) task.proxy = sanitizedProxyObj;
    if (sanitizedProxyPolicy !== undefined) task.proxyPolicy = sanitizedProxyPolicy;

    return task;
  }

  _persistDownloadsNow() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    this._saveImmediateScheduled = false;
    this._persistGen += 1;
    const payload = {
      version: 1,
      updatedAt: Date.now(),
      downloads: Array.from(this.downloads.values()).map((t) => this._serializeTaskForDisk(t))
    };
    try {
      writeJsonAtomicSync(this.downloadsFile, payload);
      this._dirty = false;
      this.lastSaveError = null;
      return true;
    } catch (err) {
      this._dirty = true;
      this.lastSaveError = err;
      throw err;
    }
  }

  _persistDownloadsAsync() {
    const run = async () => {
      if (!this._dirty) return true;
      const gen = ++this._persistGen;
      const payload = {
        version: 1,
        updatedAt: Date.now(),
        downloads: Array.from(this.downloads.values()).map((t) => this._serializeTaskForDisk(t))
      };
      this._dirty = false;
      try {
        await writeJsonAtomicAsync(this.downloadsFile, payload, {
          shouldCommit: () => gen === this._persistGen
        });
        this.lastSaveError = null;
        return true;
      } catch (err) {
        this._dirty = true;
        this.lastSaveError = err;
        this.emit('save:error', err);
        return false;
      }
    };
    const next = this._asyncPersistChain.then(run, run);
    this._asyncPersistChain = next.catch(() => {});
    return next;
  }

  _saveNow() {
    return this._persistDownloadsNow();
  }

  _schedulePersistDownloads(soon = false) {
    this._dirty = true;
    if (soon) {
      if (this._saveTimer) {
        clearTimeout(this._saveTimer);
        this._saveTimer = null;
      }
      if (this._saveImmediateScheduled) return;
      this._saveImmediateScheduled = true;
      setImmediate(() => {
        this._saveImmediateScheduled = false;
        if (this._dirty) {
          this._persistDownloadsAsync();
        }
      });
      return;
    }
    if (this._saveTimer || this._saveImmediateScheduled) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      if (this._dirty) {
        this._persistDownloadsAsync();
      }
    }, 350);
    if (typeof this._saveTimer.unref === 'function') {
      this._saveTimer.unref();
    }
  }

  /**
   * Flushes any pending debounced writes synchronously to disk.
   */
  flushSync() {
    if (this._saveTimer || this._dirty) {
      return this._persistDownloadsNow();
    }
    return true;
  }

  /**
   * Returns a cloned copy of current settings (internal use; includes tokens).
   */
  getSettings() {
    this._ensureInit();
    return {
      ...this.settings,
      ...this.getBandwidthState(),
      globalSpeedLimitKBps: this.settings.globalSpeedLimitKbps,
      scheduler: normalizeSchedulerSettings(this.settings.scheduler),
      customCategoryRules: normalizeCustomCategoryRules(this.settings.customCategoryRules),
      domainRules: this.settings.domainRules.map(rule => ({ ...rule })),
      categories: cloneCategories(this.settings.categories)
    };
  }

  /**
   * Returns a redacted public copy of settings (never includes apiToken, extensionToken, or proxy passwords).
   */
  getPublicSettings() {
    this._ensureInit();
    const copy = this.getSettings();
    copy.confirmBeforeDownload = copy.confirmBeforeDownload !== false;
    delete copy.apiToken;
    delete copy.extensionToken;
    if (typeof copy.proxyUrl === 'string') {
      copy.proxyUrl = redactProxyUrl(copy.proxyUrl);
    }
    if (copy.proxy !== undefined) {
      copy.proxy = sanitizeProxyObject(copy.proxy);
    }
    if (copy.proxyPolicy !== undefined && typeof copy.proxyPolicy === 'object' && copy.proxyPolicy !== null) {
      copy.proxyPolicy = sanitizeProxyObject(copy.proxyPolicy);
    }
    return copy;
  }

  /**
   * Updates settings, ensures category folders, persists atomically, and emits 'settings:updated' (redacted).
   */
  updateSettings(patch = {}) {
    this._ensureInit();
    if (!patch || typeof patch !== 'object') return this.getSettings();

    const next = { ...this.settings };
    if (patch.domainRules !== undefined) {
      next.domainRules = normalizeDomainRules(patch.domainRules);
      if (!next.domainRules) {
        const message = (patch.language ?? next.language) === 'en'
          ? 'Invalid site-specific rules' : 'Siteye özel kurallar geçersiz';
        throw Object.assign(new Error(message), { statusCode: 400 });
      }
    }
    if (patch.bandwidthSchedule !== undefined) {
      next.bandwidthSchedule = normalizeBandwidth(patch.bandwidthSchedule, next.bandwidthSchedule);
      if (!next.bandwidthSchedule) throw Object.assign(new Error('Invalid bandwidthSchedule'), { statusCode: 400 });
    }
    if (patch.postDownloadAction !== undefined) {
      if (!POST_ACTIONS.has(patch.postDownloadAction)) {
        throw Object.assign(new Error('Invalid postDownloadAction'), { statusCode: 400 });
      }
      next.postDownloadAction = patch.postDownloadAction;
    }

    if (typeof patch.baseDownloadDir === 'string' && patch.baseDownloadDir.trim()) {
      next.baseDownloadDir = path.resolve(patch.baseDownloadDir.trim());
    }
    const maxConc = toFiniteNumber(patch.maxConcurrentDownloads);
    if (maxConc !== null) {
      next.maxConcurrentDownloads = Math.max(1, Math.min(20, Math.round(maxConc)));
    }
    const defConn = toFiniteNumber(patch.defaultConnections);
    if (defConn !== null) {
      next.defaultConnections = Math.max(1, Math.min(16, Math.round(defConn)));
    }
    const maxConn = toFiniteNumber(patch.maxConnectionsPerTask);
    if (maxConn !== null) {
      next.maxConnectionsPerTask = Math.max(1, Math.min(32, Math.round(maxConn)));
    }
    const patchBps = toFiniteNumber(patch.speedLimitBps);
    const patchKbps = toFiniteNumber(patch.globalSpeedLimitKbps ?? patch.globalSpeedLimitKBps);
    if (patchKbps !== null && patchBps === null) {
      next.globalSpeedLimitKbps = Math.max(0, Math.round(patchKbps));
      next.speedLimitBps = next.globalSpeedLimitKbps * 1024;
    } else if (patchBps !== null && patchKbps === null) {
      next.speedLimitBps = Math.max(0, Math.round(patchBps));
      next.globalSpeedLimitKbps = Math.round(next.speedLimitBps / 1024);
    } else if (patchBps !== null && patchKbps !== null) {
      next.speedLimitBps = Math.max(0, Math.round(patchBps));
      next.globalSpeedLimitKbps = Math.max(0, Math.round(patchKbps));
    }
    const patchTimeout = toFiniteNumber(patch.connectTimeoutSec);
    if (patchTimeout !== null) {
      next.connectTimeoutSec = Math.max(3, Math.min(300, Math.round(patchTimeout)));
    }
    const patchRetries = toFiniteNumber(patch.maxRetries);
    if (patchRetries !== null) {
      next.maxRetries = Math.max(0, Math.min(20, Math.round(patchRetries)));
    }
    if (typeof patch.userAgent === 'string') {
      next.userAgent = patch.userAgent.trim().slice(0, 512);
    }
    if (typeof patch.defaultMediaQuality === 'string' && ALLOWED_MEDIA_QUALITIES.has(patch.defaultMediaQuality.trim())) {
      next.defaultMediaQuality = patch.defaultMediaQuality.trim();
    }
    if (typeof patch.defaultSponsorBlock === 'boolean') {
      next.defaultSponsorBlock = patch.defaultSponsorBlock;
    }
    if (typeof patch.confirmBeforeDownload === 'boolean') {
      next.confirmBeforeDownload = patch.confirmBeforeDownload;
    }
    if (typeof patch.autoCapture === 'boolean') {
      next.autoCapture = patch.autoCapture;
    }
    if (typeof patch.autoStartQueued === 'boolean') {
      next.autoStartQueued = patch.autoStartQueued;
    }
    if (typeof patch.autoPairExtensions === 'boolean') {
      next.autoPairExtensions = patch.autoPairExtensions;
    }
    if (Array.isArray(patch.allowedExtensionOrigins)) {
      next.allowedExtensionOrigins = normalizeAllowedExtensionOrigins(patch.allowedExtensionOrigins);
    }
    if (patch.collisionPolicy === 'rename' || patch.collisionPolicy === 'overwrite') {
      next.collisionPolicy = patch.collisionPolicy;
    }
    if (patch.collisionStyle === 'parens' || patch.collisionStyle === 'underscore') {
      next.collisionStyle = patch.collisionStyle;
    }
    const patchSplit = toFiniteNumber(patch.minSplitBytes);
    if (patchSplit !== null) {
      next.minSplitBytes = Math.max(65536, Math.round(patchSplit));
    }
    if (patch.language === 'tr' || patch.language === 'en') {
      next.language = patch.language;
    }
    if (typeof patch.proxyUrl === 'string') {
      next.proxyUrl = patch.proxyUrl.trim();
    }
    if (typeof patch.clipboardMonitor === 'boolean') {
      next.clipboardMonitor = patch.clipboardMonitor;
    }
    if (typeof patch.autoExtractArchives === 'boolean') {
      next.autoExtractArchives = patch.autoExtractArchives;
    }
    if (typeof patch.soundOnComplete === 'boolean') {
      next.soundOnComplete = patch.soundOnComplete;
    }
    if (typeof patch.desktopNotify === 'boolean') {
      next.desktopNotify = patch.desktopNotify;
    }
    if (typeof patch.launchOnStartup === 'boolean') {
      next.launchOnStartup = patch.launchOnStartup;
    }
    if (typeof patch.apiToken === 'string' && patch.apiToken.trim().length >= 16) {
      next.apiToken = patch.apiToken.trim();
    }
    if (typeof patch.extensionToken === 'string' && patch.extensionToken.trim().length >= 16) {
      next.extensionToken = patch.extensionToken.trim();
    }
    if (patch.scheduler && typeof patch.scheduler === 'object') {
      next.scheduler = normalizeSchedulerSettings(patch.scheduler, next.scheduler);
    }
    if (Array.isArray(patch.customCategoryRules)) {
      next.customCategoryRules = normalizeCustomCategoryRules(patch.customCategoryRules);
    }
    if (Array.isArray(patch.categories) && patch.categories.length) {
      next.categories = cloneCategories(patch.categories, this.settings.categories);
    }

    ensureCategoryDirs(next.baseDownloadDir, next.categories);
    try {
      writeJsonAtomicSync(this.settingsFile, next);
      this.settings = next;
      this.lastSaveError = null;
    } catch (err) {
      this.lastSaveError = err;
      throw err;
    }

    const snapshot = this.getSettings();
    this.emit('settings:updated', this.getPublicSettings());
    if (this.taskRunner) {
      setImmediate(() => this.scheduleQueue());
    }
    return snapshot;
  }

  /**
   * Generates and persists a fresh X-Siphra-Token / X-VoltDM-Token API security token.
   */
  rotateApiToken() {
    this._ensureInit();
    return this.updateSettings({ apiToken: generateApiToken() }).apiToken;
  }

  /**
   * Generates and persists a fresh narrow-scope extension token.
   */
  rotateExtensionToken() {
    this._ensureInit();
    return this.updateSettings({ extensionToken: generateApiToken() }).extensionToken;
  }

  findBridgeTask(clientJobId, canAccess) {
    this._ensureInit();
    let forbidden = false;
    for (const task of this.downloads.values()) {
      if (task.clientJobId !== clientJobId) continue;
      if (canAccess(task)) return { task: this.getDownload(task.id), forbidden: false };
      forbidden = true;
    }
    return { task: null, forbidden };
  }

  /**
   * Lists downloads with optional { category, status, search, includeSecrets } filtering, sorted newest first.
   */
  getAllDownloads(filter = {}) {
    this._ensureInit();
    const { category, status, search, includeSecrets } = filter || {};
    let list = Array.from(this.downloads.values());

    if (category && typeof category === 'string' && category.toLowerCase() !== 'all') {
      const target = category.trim().toLowerCase();
      const norm = normalizeCategory(target, this.settings.categories);
      const targetId = norm ? norm.id.toLowerCase() : target;
      const targetFolder = norm ? norm.folder.toLowerCase() : target;
      list = list.filter(
        (t) =>
          (t.categoryId && t.categoryId.toLowerCase() === targetId) ||
          (t.category && t.category.toLowerCase() === targetFolder)
      );
    }

    if (status && typeof status === 'string' && status.toLowerCase() !== 'all') {
      const s = status.trim().toLowerCase();
      if (s === 'active') {
        list = list.filter((t) => ACTIVE_STATUSES.has(t.status));
      } else if (s === 'queued_or_paused') {
        list = list.filter((t) => t.status === 'queued' || t.status === 'paused');
      } else if (s.includes(',')) {
        const wanted = new Set(s.split(',').map((x) => x.trim()).filter(Boolean));
        list = list.filter((t) => wanted.has((t.status || '').toLowerCase()));
      } else {
        list = list.filter((t) => (t.status || '').toLowerCase() === s);
      }
    }

    if (search && typeof search === 'string' && search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter((t) => {
        return (
          (t.filename && t.filename.toLowerCase().includes(q)) ||
          (t.url && t.url.toLowerCase().includes(q)) ||
          (t.finalUrl && t.finalUrl.toLowerCase().includes(q)) ||
          (t.category && t.category.toLowerCase().includes(q)) ||
          (t.mediaInfo?.title && t.mediaInfo.title.toLowerCase().includes(q))
        );
      });
    }

    list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return list.map((t) => (includeSecrets ? this._attachRuntimeSecrets(t) : this.toPublicTask(t)));
  }

  getPublicDownloads(filter = {}) {
    return this.getAllDownloads({ ...(filter || {}), includeSecrets: false });
  }

  /**
   * Returns a single download task by ID (redacted public view by default).
   */
  getDownload(id, options = {}) {
    this._ensureInit();
    if (!id) return null;
    const task = this.downloads.get(id);
    if (!task) return null;
    return options?.includeSecrets ? this._attachRuntimeSecrets(task) : this.toPublicTask(task);
  }

  getPublicDownload(id) {
    return this.getDownload(id, { includeSecrets: false });
  }

  getDownloadWithSecrets(id) {
    return this.getDownload(id, { includeSecrets: true });
  }

  _buildPreparedTask(taskInit = {}, extraReservedPaths = null) {
    const now = Date.now();
    const id = taskInit.id || `dl_${now}_${crypto.randomBytes(3).toString('hex')}`;
    const reserved = this.getReservedPaths(id);
    if (extraReservedPaths) {
      for (const p of extraReservedPaths) {
        if (p) reserved.add(p);
      }
    }

    let resolved = null;
    if (!taskInit.savePath || !taskInit.filename || !taskInit.dirPath) {
      resolved = resolveTargetPath({
        url: taskInit.url || '',
        finalUrl: taskInit.finalUrl || '',
        headers: taskInit.headers || {},
        contentDisposition: taskInit.contentDisposition || '',
        contentType: taskInit.mimeType || taskInit.contentType || '',
        explicitFilename: taskInit.filename || taskInit.explicitFilename || '',
        mediaTitle: taskInit.mediaInfo?.title || taskInit.title || '',
        defaultExt: taskInit.defaultExt || (taskInit.audioOnly ? 'mp3' : ''),
        overrideCategory: taskInit.category || taskInit.categoryId || null,
        audioOnly: Boolean(taskInit.audioOnly),
        savePath: taskInit.savePath || '',
        settings: this.settings,
        customCategoryRules: this.settings.customCategoryRules,
        reservedPaths: reserved,
        ensureDir: true
      });
    }

    const effectiveSavePath = taskInit.savePath || resolved?.savePath;
    const safeId = String(id).replace(/[^a-zA-Z0-9._-]/g, '_');
    const derivedTempPath = effectiveSavePath
      ? `${effectiveSavePath}.part.${safeId}.voltdm`
      : resolved?.tempPath;

    const merged = {
      ...taskInit,
      id,
      filename: taskInit.filename || resolved?.filename,
      extension: taskInit.extension !== undefined ? taskInit.extension : resolved?.extension,
      category: taskInit.category || (taskInit.categoryId ? undefined : resolved?.category),
      categoryId: taskInit.categoryId || resolved?.categoryId,
      tag: taskInit.tag || resolved?.tag || '',
      dirPath: taskInit.dirPath || resolved?.dirPath,
      savePath: effectiveSavePath,
      tempPath: derivedTempPath,
      createdAt: Number.isFinite(taskInit.createdAt) ? taskInit.createdAt : now,
      updatedAt: now
    };

    const task = this._normalizeTaskRecord(merged);
    if (task.scheduledAt > now && taskInit.paused !== true) {
      task.status = 'queued';
      task.statusText = 'Zamanlandı';
    }
    return task;
  }

  /**
   * Creates a new DownloadTask, persists immediately (or schedules async persistence when options.sync === false),
   * emits public 'download:created', and returns public view.
   */
  createDownload(taskInit = {}, options = {}) {
    this._ensureInit();
    const task = this._buildPreparedTask(taskInit);
    this.downloads.set(task.id, task);
    if (options?.sync === false && !task.clientJobId && task.clientRole !== 'extension') {
      this._schedulePersistDownloads(true);
    } else {
      try {
        this._persistDownloadsNow();
      } catch (err) {
        this.downloads.delete(task.id);
        this._runtimeSecrets.delete(task.id);
        throw err;
      }
    }
    this._trackWork(null, task.status);
    const pub = this.toPublicTask(task);
    this.emit('download:created', pub);
    return pub;
  }

  /**
   * Atomically creates a batch of DownloadTasks with optional batchRequestId deduplication.
   */
  addTasksBatch(items = [], options = {}) {
    this._ensureInit();
    const batchRequestId = typeof options.batchRequestId === 'string' && options.batchRequestId.trim()
      ? options.batchRequestId.trim()
      : null;

    if (batchRequestId && this._batchRequests.has(batchRequestId)) {
      const existingIds = this._batchRequests.get(batchRequestId) || [];
      const existingTasks = existingIds
        .map((id) => this.getPublicDownload(id))
        .filter(Boolean);
      if (existingTasks.length > 0) {
        return {
          ok: true,
          deduplicated: true,
          batchRequestId,
          count: existingTasks.length,
          downloads: existingTasks,
          invalidItems: []
        };
      }
    }

    if (!Array.isArray(items) || items.length === 0) {
      return {
        ok: false,
        deduplicated: false,
        batchRequestId,
        count: 0,
        downloads: [],
        invalidItems: [],
        error: 'Toplu görev listesi boş'
      };
    }

    const maxItems = Number.isFinite(options.maxItems) ? Math.max(1, options.maxItems) : 500;
    if (items.length > maxItems) {
      const err = new Error(`Toplu istek sınırı aşıldı (${items.length} > ${maxItems})`);
      err.code = 'ERR_BATCH_LIMIT';
      throw err;
    }

    const atomic = options.atomic !== false;
    const prepared = [];
    const invalidItems = [];
    const batchReserved = new Set();

    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      if (!item || typeof item !== 'object' || typeof item.url !== 'string' || !item.url.trim()) {
        invalidItems.push({ index: idx, url: item?.url || '', error: 'Geçersiz URL' });
        continue;
      }
      try {
        const task = this._buildPreparedTask({
          ...item,
          batchRequestId: batchRequestId || item.batchRequestId || null
        }, batchReserved);
        if (task.savePath) batchReserved.add(task.savePath);
        prepared.push(task);
      } catch (err) {
        invalidItems.push({ index: idx, url: item.url, error: err?.message || String(err) });
      }
    }

    if (atomic && invalidItems.length > 0) {
      for (const t of prepared) {
        this._runtimeSecrets.delete(t.id);
      }
      return {
        ok: false,
        deduplicated: false,
        batchRequestId,
        count: 0,
        downloads: [],
        invalidItems,
        error: `Toplu ekleme doğrulama hatası (${invalidItems.length} geçersiz öğe)`
      };
    }

    if (prepared.length === 0) {
      return {
        ok: false,
        deduplicated: false,
        batchRequestId,
        count: 0,
        downloads: [],
        invalidItems,
        error: 'Geçerli görev bulunamadı'
      };
    }

    for (const task of prepared) {
      this.downloads.set(task.id, task);
    }

    try {
      this._persistDownloadsNow();
    } catch (err) {
      for (const task of prepared) {
        this.downloads.delete(task.id);
        this._runtimeSecrets.delete(task.id);
      }
      throw err;
    }

    if (batchRequestId) {
      this._batchRequests.set(batchRequestId, prepared.map((t) => t.id));
      if (this._batchRequests.size > 200) this._batchRequests.delete(this._batchRequests.keys().next().value);
    }

    for (const task of prepared) this._trackWork(null, task.status);
    const publicTasks = prepared.map((t) => {
      const pub = this.toPublicTask(t);
      this.emit('download:created', pub);
      return pub;
    });

    return {
      ok: true,
      deduplicated: false,
      batchRequestId,
      count: publicTasks.length,
      downloads: publicTasks,
      invalidItems
    };
  }

  /**
   * Merges patch into an existing task, persists (debounced or immediate on status changes), and emits 'download:updated'.
   */
  updateDownload(id, patch = {}, options = { immediate: false }) {
    this._ensureInit();
    const existing = this.downloads.get(id);
    if (!existing) return null;

    const prevStatus = existing.status;
    if (prevStatus === 'completed' && ['paused', 'canceled'].includes(patch.status)) {
      return this.toPublicTask(existing);
    }
    const nextPatch = { ...patch };

    // Handle secret updates / origin change cleanup in _runtimeSecrets
    const oldOrigin = getOriginSafe(existing.finalUrl || existing.url);
    const nextTargetUrl = nextPatch.finalUrl || nextPatch.url || '';
    const newOrigin = nextTargetUrl ? getOriginSafe(nextTargetUrl) : oldOrigin;
    if (nextTargetUrl && oldOrigin && newOrigin !== oldOrigin) {
      this._clearTaskOriginSecrets(id);
    }

    if (nextPatch.headers && typeof nextPatch.headers === 'object') {
      this._setTaskSecrets(id, { headers: nextPatch.headers });
      nextPatch.headers = {
        ...sanitizeHeadersForPublicOrDisk(existing.headers),
        ...sanitizeHeadersForPublicOrDisk(nextPatch.headers)
      };
    }
    if (nextPatch.proxy !== undefined || nextPatch.proxyPolicy !== undefined || nextPatch.proxyUrl !== undefined) {
      this._setTaskSecrets(id, {
        proxy: nextPatch.proxy,
        proxyPolicy: nextPatch.proxyPolicy,
        proxyUrl: nextPatch.proxyUrl
      });
      if (nextPatch.proxyUrl !== undefined) nextPatch.proxyUrl = redactProxyUrl(String(nextPatch.proxyUrl || ''));
      if (nextPatch.proxy !== undefined) nextPatch.proxy = sanitizeProxyObject(nextPatch.proxy);
      if (nextPatch.proxyPolicy !== undefined && typeof nextPatch.proxyPolicy === 'object' && nextPatch.proxyPolicy !== null) {
        nextPatch.proxyPolicy = sanitizeProxyObject(nextPatch.proxyPolicy);
      }
    }

    if (nextPatch.connections !== undefined) {
      const maxConn = Math.max(1, Number(this.settings.maxConnectionsPerTask) || 16);
      const rawConn = toFiniteNumber(nextPatch.connections);
      nextPatch.connections = rawConn !== null
        ? Math.max(1, Math.min(maxConn, Math.round(rawConn)))
        : existing.connections;
    }

    if (nextPatch.priority !== undefined) {
      const p = String(nextPatch.priority || '').trim().toLowerCase();
      nextPatch.priority = ALLOWED_PRIORITIES.has(p) ? p : existing.priority;
    }

    if (nextPatch.supportsRanges !== undefined && nextPatch.resumable === undefined) {
      nextPatch.resumable = Boolean(nextPatch.supportsRanges);
    } else if (nextPatch.resumable !== undefined && nextPatch.supportsRanges === undefined) {
      nextPatch.supportsRanges = Boolean(nextPatch.resumable);
    }

    if (nextPatch.expectedHash !== undefined && nextPatch.checksum === undefined) {
      nextPatch.checksum = nextPatch.expectedHash;
    } else if (nextPatch.checksum !== undefined && nextPatch.expectedHash === undefined) {
      nextPatch.expectedHash = nextPatch.checksum;
    }

    if (nextPatch.etag !== undefined || nextPatch.lastModified !== undefined || nextPatch.totalBytes !== undefined || nextPatch.validator !== undefined) {
      const nextEtag = nextPatch.etag !== undefined ? nextPatch.etag : (nextPatch.validator?.etag !== undefined ? nextPatch.validator.etag : existing.etag);
      const nextLastMod = nextPatch.lastModified !== undefined ? nextPatch.lastModified : (nextPatch.validator?.lastModified !== undefined ? nextPatch.validator.lastModified : existing.lastModified);
      const nextTotal = nextPatch.totalBytes !== undefined ? nextPatch.totalBytes : (nextPatch.validator?.totalBytes !== undefined ? nextPatch.validator.totalBytes : existing.totalBytes);
      nextPatch.etag = nextEtag ?? null;
      nextPatch.lastModified = nextLastMod ?? null;
      nextPatch.validator = {
        etag: nextPatch.etag,
        lastModified: nextPatch.lastModified,
        totalBytes: toFiniteNumber(nextTotal)
      };
    }

    if (nextPatch.category || nextPatch.categoryId) {
      const norm = normalizeCategory(nextPatch.category || nextPatch.categoryId, this.settings.categories);
      if (norm) {
        nextPatch.category = norm.folder;
        nextPatch.categoryId = norm.id;
      }
    }

    // Refresh path reservation when resuming/retrying a previously canceled task (#5)
    const becomingActiveOrQueued =
      prevStatus === 'canceled' &&
      nextPatch.status &&
      (nextPatch.status === 'queued' || ACTIVE_STATUSES.has(nextPatch.status));
    if (becomingActiveOrQueued && existing.savePath && !nextPatch.savePath) {
      const reserved = this.getReservedPaths(id);
      const conflictOnDisk = this.settings.collisionPolicy !== 'overwrite' && fs.existsSync(existing.savePath);
      if (this.isPathReserved(existing.savePath, id) || conflictOnDisk) {
        const refreshed = resolveTargetPath({
          url: nextPatch.url || existing.url || '',
          finalUrl: nextPatch.finalUrl || existing.finalUrl || '',
          explicitFilename: nextPatch.filename || existing.filename || '',
          overrideCategory: nextPatch.category || existing.categoryId || existing.category || null,
          audioOnly: Boolean(existing.audioOnly),
          settings: this.settings,
          customCategoryRules: this.settings.customCategoryRules,
          reservedPaths: reserved,
          ensureDir: true
        });
        nextPatch.filename = refreshed.filename;
        nextPatch.dirPath = refreshed.dirPath;
        nextPatch.savePath = refreshed.savePath;
        nextPatch.tempPath = `${refreshed.savePath}.part.${String(id).replace(/[^a-zA-Z0-9._-]/g, '_')}.voltdm`;
      }
    }

    const now = Date.now();
    const updated = {
      ...existing,
      ...nextPatch,
      peakSpeedBps: Math.max(existing.peakSpeedBps || 0, positiveMetric(nextPatch.speedBps),
        positiveMetric(nextPatch.peakSpeedBps)),
      id: existing.id,
      updatedAt: now
    };

    const statusChanged = Boolean(nextPatch.status && nextPatch.status !== prevStatus);
    const wasActive = ACTIVE_STATUSES.has(prevStatus);
    const isNowActive = ACTIVE_STATUSES.has(updated.status);
    if (!wasActive && isNowActive) {
      if (!(Number.isFinite(updated.startedAt) && updated.startedAt > 0)) updated.startedAt = now;
      if (nextPatch.activeStartedAt === undefined) updated.activeStartedAt = now;
    } else if (wasActive && !isNowActive) {
      if (nextPatch.elapsedMs === undefined && Number.isFinite(existing.activeStartedAt) && existing.activeStartedAt > 0) {
        updated.elapsedMs = Math.max(0, Number(existing.elapsedMs || 0)) + Math.max(0, now - existing.activeStartedAt);
      }
      updated.activeStartedAt = null;
    }
    if (statusChanged && updated.status !== 'failed') updated.errorCode = null;
    if ('checksumSha256' in nextPatch && !('sha256' in nextPatch)) {
      updated.sha256 = nextPatch.checksumSha256 || null;
    } else if ('sha256' in nextPatch && !('checksumSha256' in nextPatch)) {
      updated.checksumSha256 = nextPatch.sha256 || null;
    }
    if (statusChanged && updated.status === 'completed') {
      if (!updated.completedAt) updated.completedAt = now;
      if (nextPatch.durationMs === undefined) {
        updated.durationMs = Number.isFinite(updated.elapsedMs) && updated.elapsedMs > 0
          ? updated.elapsedMs
          : Math.max(0, updated.completedAt - (updated.startedAt || updated.createdAt || updated.completedAt));
      }
      if (!updated.elapsedMs && Number.isFinite(updated.durationMs) && updated.durationMs >= 0) {
        updated.elapsedMs = updated.durationMs;
      }
      if (
        wasActive &&
        nextPatch.fileCreatedByTask === undefined &&
        (Number(updated.downloadedBytes) > 0 || Number(updated.bytesWritten) > 0)
      ) {
        updated.fileCreatedByTask = true;
      }
      if (!updated.fileIdentity && updated.savePath) {
        const identity = computeFileIdentitySync(updated.savePath);
        if (identity) {
          updated.fileIdentity = identity;
        }
      }
      // Auto-populate checksumSha256 on completion: sync only for tiny files (<= 256 KB),
      // async stream hashing for larger files (> 256 KB) so active downloads never stall
      if (!updated.checksumSha256 && updated.savePath) {
        try {
          const st = fs.lstatSync(updated.savePath);
          if (st.isFile() && !st.isSymbolicLink() && st.size <= 256 * 1024) {
            const digest = crypto.createHash('sha256').update(fs.readFileSync(updated.savePath)).digest('hex');
            updated.checksumSha256 = digest;
            if (!updated.sha256) updated.sha256 = digest;
          } else if (st.isFile() && !st.isSymbolicLink() && st.size <= 64 * 1024 * 1024) {
            const targetPathForHash = updated.savePath;
            const taskIdForHash = id;
            setImmediate(() => {
              const h = crypto.createHash('sha256');
              const rs = fs.createReadStream(targetPathForHash);
              rs.on('data', (chunk) => h.update(chunk));
              rs.on('end', () => {
                const cur = this.downloads.get(taskIdForHash);
                if (cur && cur.status === 'completed' && !cur.checksumSha256) {
                  const digest = h.digest('hex');
                  cur.checksumSha256 = digest;
                  if (!cur.sha256) cur.sha256 = digest;
                  this._schedulePersistDownloads(false);
                }
              });
              rs.on('error', () => {});
            });
          }
        } catch {
          // ignore best-effort checksum on completion
        }
      }
    }

    this.downloads.set(id, updated);

    if (statusChanged && updated.status === 'canceled') {
      this._cleanupTaskFiles(updated, { deleteSavePath: false });
    }

    if (options?.sync === true) {
      try {
        this._persistDownloadsNow();
      } catch (err) {
        this.downloads.set(id, existing);
        throw err;
      }
    } else if (options?.immediate || statusChanged) {
      this._schedulePersistDownloads(true);
    } else {
      this._schedulePersistDownloads(false);
    }

    const pub = this.toPublicTask(updated);
    if (statusChanged) this._trackWork(prevStatus, updated.status);
    this.emit('download:updated', pub);
    if (statusChanged && updated.status === 'completed') {
      this.emit('download:completed', pub);
    } else if (statusChanged && updated.status === 'failed') {
      this.emit('download:failed', pub);
    }

    if (
      statusChanged &&
      ACTIVE_STATUSES.has(prevStatus) &&
      TERMINAL_OR_IDLE_STATUSES.has(updated.status) &&
      this.taskRunner
    ) {
      setImmediate(() => this.scheduleQueue());
    }

    return pub;
  }

  /**
   * Refreshes a task's URL (#20): strips old origin secrets if origin changed,
   * and resets partial progress if validators (etag/lastModified/totalBytes) mismatch.
   */
  refreshTaskUrl(id, options = {}) {
    this._ensureInit();
    const existing = this.downloads.get(id);
    if (!existing) return null;

    if (ACTIVE_STATUSES.has(existing.status) && !options.force) {
      const err = new Error('Etkin indirme durdurulmadan URL yenilenemez');
      err.code = 'ERR_TASK_ACTIVE';
      throw err;
    }

    const newUrl = typeof options.newUrl === 'string' ? options.newUrl.trim() : '';
    if (!newUrl) {
      throw new Error('Geçerli newUrl gereklidir');
    }
    const resolvedUrl = typeof options.resolvedUrl === 'string' && options.resolvedUrl.trim()
      ? options.resolvedUrl.trim()
      : newUrl;

    const oldOrigin = getOriginSafe(existing.finalUrl || existing.url);
    const newOrigin = getOriginSafe(resolvedUrl || newUrl);
    const originChanged = !oldOrigin || !newOrigin || oldOrigin !== newOrigin;

    if (originChanged) {
      this._clearTaskOriginSecrets(id);
    }

    const nextEtag = options.etag !== undefined ? options.etag : options.validator?.etag;
    const nextLastMod = options.lastModified !== undefined ? options.lastModified : options.validator?.lastModified;
    const nextTotal = toFiniteNumber(options.totalBytes ?? options.contentLength ?? options.validator?.totalBytes);

    let objectChanged = Boolean(options.objectChanged);
    if (!objectChanged && existing.etag && nextEtag && existing.etag !== nextEtag) {
      objectChanged = true;
    }
    if (!objectChanged && existing.lastModified && nextLastMod && existing.lastModified !== nextLastMod) {
      objectChanged = true;
    }
    if (
      !objectChanged &&
      Number.isFinite(existing.totalBytes) &&
      nextTotal !== null &&
      existing.totalBytes !== nextTotal
    ) {
      objectChanged = true;
    }
    if (!objectChanged && existing.totalBytes === 0 && (nextTotal === null || nextTotal > 0)) {
      objectChanged = true;
    }
    if (
      !objectChanged &&
      options.requireValidatorMatch !== false &&
      !options.verifiedOverlap &&
      existing.downloadedBytes > 0 &&
      !(existing.etag && nextEtag === existing.etag && !/^W\//i.test(nextEtag)) &&
      !(!existing.etag && !nextEtag && existing.lastModified && existing.lastModified === nextLastMod)
    ) {
      objectChanged = true;
    }

    if (objectChanged) {
      this._cleanupTaskFiles(existing, { deleteSavePath: false });
    }

    const patch = {
      url: newUrl,
      initialUrl: newUrl,
      finalUrl: resolvedUrl,
      resolvedUrl,
      status: options.status || 'queued',
      statusText: options.statusText || 'URL Yenilendi - Sırada',
      error: null
    };

    if (options.headers && typeof options.headers === 'object') {
      patch.headers = options.headers;
    }

    if (objectChanged) {
      patch.downloadedBytes = 0;
      patch.progress = 0;
      patch.speedBps = 0;
      patch.etaSeconds = null;
      patch.workStealCount = 0;
      patch.segments = [];
      patch.sha256 = patch.checksumSha256 = patch.fileIdentity = null;
      patch.fileCreatedByTask = false;
      patch.etag = nextEtag ?? null;
      patch.lastModified = nextLastMod ?? null;
      patch.totalBytes = nextTotal;
    } else {
      if (nextEtag !== undefined) patch.etag = nextEtag;
      if (nextLastMod !== undefined) patch.lastModified = nextLastMod;
      if (nextTotal !== null) patch.totalBytes = nextTotal;
    }

    const updated = this.updateDownload(id, patch, { immediate: true });
    return {
      ok: true,
      download: updated,
      task: updated,
      originChanged,
      objectChanged,
      resetProgress: objectChanged
    };
  }

  verifyTaskFileOwnership(task) {
    return verifyTaskFileOwnershipSync(task);
  }

  /**
   * Removes only task-scoped temporary artifacts
   * and optionally the target savePath itself ONLY if this task actually created, wrote to, and still owns it (#5).
   */
  _cleanupTaskFiles(task, { deleteSavePath = false } = {}) {
    if (!task) return { deletedSavePath: false };
    const candidates = new Set();
    const savePathReservedByOther = Boolean(task.savePath && this.isPathReserved(task.savePath, task.id));

    const canDeleteSavePath = Boolean(
      deleteSavePath &&
      !savePathReservedByOther &&
      task.savePath &&
      task.fileCreatedByTask === true &&
      (Number(task.downloadedBytes) > 0 || Number(task.bytesWritten) > 0) &&
      (task.status !== 'completed' || verifyTaskFileOwnershipSync(task))
    );
    if (canDeleteSavePath) {
      candidates.add(task.savePath);
    }
    if (task.savePath) {
      const safeId = String(task.id || '').replace(/[^a-zA-Z0-9._-]/g, '_');
      if (safeId) {
        candidates.add(`${task.savePath}.part.${safeId}.voltdm`);
        candidates.add(`${task.savePath}.part.${safeId}.voltdm.json`);
        candidates.add(`${task.savePath}.part.${safeId}.voltdm.json.tmp`);
      }
    }
    let deletedSavePath = false;
    for (const filePath of candidates) {
      const verifyFn = canDeleteSavePath && filePath === task.savePath && task.status === 'completed'
        ? () => verifyTaskFileOwnershipSync(task)
        : null;
      const ok = unlinkWithRetry(filePath, verifyFn);
      if (canDeleteSavePath && filePath === task.savePath && ok) {
        deletedSavePath = true;
      }
    }
    return { deletedSavePath };
  }

  /**
   * Removes a download from the store and cleans up incomplete temp/sidecar files
   * (plus the finished savePath when deleteFile is true and task ownership is verified).
   */
  removeDownload(id, { deleteFile = false } = {}) {
    this._ensureInit();
    const existing = this.downloads.get(id);
    if (!existing) return false;

    this.downloads.delete(id);
    this._dispatchedIds.delete(id);
    this._runtimeSecrets.delete(id);

    let deletedSavePath = false;
    if (deleteFile) {
      const res = this._cleanupTaskFiles(existing, { deleteSavePath: true });
      deletedSavePath = Boolean(res && res.deletedSavePath);
    } else if (existing.status !== 'completed') {
      this._cleanupTaskFiles(existing, { deleteSavePath: false });
    }

    this._persistDownloadsNow();

    const pub = this.toPublicTask(existing);
    if (typeof this.onTasksRemoved === 'function') {
      try {
        this.onTasksRemoved([id], [pub]);
      } catch {
        // never break removal on hook error
      }
    }
    this._trackWork(existing.status, null);
    this.emit('tasks:removed', { ids: [id], reason: 'removeDownload' });
    this.emit('download:removed', { id, deletedFile: deletedSavePath, task: pub });

    if (ACTIVE_STATUSES.has(existing.status) && this.taskRunner) {
      setImmediate(() => this.scheduleQueue());
    }
    return true;
  }

  setOnTasksRemoved(fn) {
    this.onTasksRemoved = typeof fn === 'function' ? fn : null;
  }

  /**
   * Removes all completed download records from the list (never deletes files on disk),
   * triggers onTasksRemoved hook so LAN share listeners close, and returns the removed IDs array.
   */
  clearCompleted() {
    this._ensureInit();
    const removedIds = [];
    const removedTasks = [];
    for (const [id, task] of this.downloads.entries()) {
      if (task.status === 'completed') {
        this.downloads.delete(id);
        this._dispatchedIds.delete(id);
        this._runtimeSecrets.delete(id);
        removedIds.push(id);
        removedTasks.push(this.toPublicTask(task));
      }
    }
    if (removedIds.length > 0) {
      this._persistDownloadsNow();
      if (typeof this.onTasksRemoved === 'function') {
        try {
          this.onTasksRemoved(removedIds, removedTasks);
        } catch {
          // ignore hook error
        }
      }
      this.emit('tasks:removed', { ids: removedIds, reason: 'clearCompleted' });
      this.emit('downloads:cleared', { clearedCount: removedIds.length, removedIds });
    }
    return removedIds;
  }

  /**
   * Returns a Set of savePath strings for active/resumable downloads (and existing completed files),
   * excluding excludeId and canceled downloads so canceled or deleted files don't force (1) suffixes.
   */
  getReservedPaths(excludeId = null) {
    this._ensureInit();
    const reserved = new Set();
    for (const [id, task] of this.downloads.entries()) {
      if (excludeId && id === excludeId) continue;
      if (!task.savePath) continue;
      if (task.status === 'canceled') continue;
      if (task.status === 'completed' && !fs.existsSync(task.savePath)) continue;
      reserved.add(task.savePath);
    }
    return reserved;
  }

  isPathReserved(targetPath, excludeId = null) {
    if (!targetPath || typeof targetPath !== 'string') return false;
    const normTarget = path.resolve(targetPath).toLowerCase();
    for (const p of this.getReservedPaths(excludeId)) {
      if (path.resolve(p).toLowerCase() === normTarget) {
        return true;
      }
    }
    return false;
  }

  getAnalyticsSummary() {
    this._ensureInit();
    const today = new Date();
    const days = new Map();
    for (let offset = 6; offset >= 0; offset--) {
      const date = localDateKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset));
      days.set(date, { date, count: 0, bytes: 0 });
    }
    const categories = new Map();
    let totalCompletedCount = 0;
    let totalBytesDownloaded = 0;
    let peakSpeedBps = 0;
    for (const task of this.downloads.values()) {
      if (task.status !== 'completed') continue;
      const bytes = positiveMetric(task.downloadedBytes) || positiveMetric(task.totalBytes);
      totalCompletedCount++;
      totalBytesDownloaded += bytes;
      peakSpeedBps = Math.max(peakSpeedBps, positiveMetric(task.peakSpeedBps), positiveMetric(task.speedBps));
      const category = task.category || 'Other';
      if (!categories.has(category)) categories.set(category, { category, count: 0, bytes: 0 });
      const group = categories.get(category);
      group.count++;
      group.bytes += bytes;
      if (!task.completedAt) continue;
      const day = days.get(localDateKey(new Date(task.completedAt)));
      if (day) {
        day.count++;
        day.bytes += bytes;
      }
    }
    return { totalCompletedCount, totalBytesDownloaded, peakSpeedBps,
      byCategory: [...categories.values()], last7Days: [...days.values()] };
  }

  /**
   * Computes category counts, disk folder paths, status totals, global speed, and active connections.
   */
  getCategoryStats() {
    this._ensureInit();
    const baseDir = this.settings.baseDownloadDir || getDefaultDownloadsDir();
    const allTasks = Array.from(this.downloads.values());

    const statusCounts = {
      all: allTasks.length,
      active: 0,
      queued: 0,
      paused: 0,
      completed: 0,
      failed: 0,
      canceled: 0
    };

    let globalSpeedBps = 0;
    let totalActiveConnections = 0;

    const perCategory = new Map();
    for (const cat of this.settings.categories) {
      const folder = cat.folder || cat.name;
      perCategory.set(cat.id.toLowerCase(), {
        id: cat.id,
        name: cat.name || folder,
        folder,
        label: cat.label || folder,
        icon: cat.icon || 'box',
        color: cat.color || '#64748B',
        enabled: cat.enabled !== false,
        dirPath: cat.enabled === false && cat.id === 'other'
          ? path.resolve(baseDir)
          : path.join(path.resolve(baseDir), folder),
        count: 0,
        activeCount: 0,
        completedCount: 0,
        totalBytes: 0
      });
    }

    for (const task of allTasks) {
      if (ACTIVE_STATUSES.has(task.status)) {
        statusCounts.active++;
        globalSpeedBps += Number(task.speedBps) || 0;
        totalActiveConnections += Number(task.activeConnections) || 0;
      } else if (task.status === 'queued') {
        statusCounts.queued++;
      } else if (task.status === 'paused') {
        statusCounts.paused++;
      } else if (task.status === 'completed') {
        statusCounts.completed++;
      } else if (task.status === 'failed' || task.status === 'expired_url') {
        statusCounts.failed++;
      } else if (task.status === 'canceled') {
        statusCounts.canceled++;
      }

      const key = (task.categoryId || task.category || 'other').toLowerCase();
      const bucket = perCategory.get(key) || perCategory.get('other');
      if (bucket) {
        bucket.count++;
        if (ACTIVE_STATUSES.has(task.status)) bucket.activeCount++;
        if (task.status === 'completed') bucket.completedCount++;
        if (Number.isFinite(task.totalBytes)) bucket.totalBytes += task.totalBytes;
      }
    }

    return {
      categories: Array.from(perCategory.values()),
      ...statusCounts,
      statusCounts,
      globalSpeedBps,
      totalActiveConnections,
      baseDownloadDir: path.resolve(baseDir)
    };
  }

  /**
   * Adds or updates a browser-sniffed media stream (deduplicated by URL).
   */
  addSniffedStream(stream = {}) {
    this._ensureInit();
    if (!stream || !stream.url) return null;

    const now = Date.now();
    const existingIdx = this.sniffedStreams.findIndex((s) => s.url === stream.url);
    const entry = {
      id: existingIdx >= 0
        ? this.sniffedStreams[existingIdx].id
        : (stream.id || `snf_${now}_${crypto.randomBytes(3).toString('hex')}`),
      url: stream.url,
      pageUrl: stream.pageUrl || '',
      pageTitle: stream.pageTitle || '',
      tabId: stream.tabId !== undefined ? stream.tabId : null,
      mimeType: stream.mimeType || '',
      streamType: stream.streamType || 'direct',
      size: Number.isFinite(Number(stream.size)) ? Number(stream.size) : null,
      qualityHint: stream.qualityHint || '',
      headers: sanitizeHeadersForPublicOrDisk(stream.headers),
      detectedAt: Number.isFinite(stream.detectedAt) ? stream.detectedAt : now
    };

    if (existingIdx >= 0) {
      this.sniffedStreams.splice(existingIdx, 1);
    }
    this.sniffedStreams.unshift(entry);

    if (this.sniffedStreams.length > 200) {
      this.sniffedStreams.length = 200;
    }

    this.emit('sniffed:new', entry);
    return entry;
  }

  /**
   * Returns sniffed streams filtered by optional tabId and/or pageUrl, newest first.
   */
  getSniffedStreams(filter = {}) {
    this._ensureInit();
    const { tabId, pageUrl } = filter || {};
    let list = [...this.sniffedStreams];

    if (tabId !== undefined && tabId !== null && tabId !== '') {
      list = list.filter((s) => String(s.tabId) === String(tabId));
    }
    if (pageUrl && typeof pageUrl === 'string') {
      const target = pageUrl.trim();
      list = list.filter((s) => s.pageUrl === target);
    }

    list.sort((a, b) => (b.detectedAt || 0) - (a.detectedAt || 0));
    return list;
  }

  /**
   * Clears sniffed streams (for a specific tabId if provided, or all).
   */
  clearSniffedStreams(tabId = null) {
    this._ensureInit();
    if (tabId !== null && tabId !== undefined && tabId !== '') {
      this.sniffedStreams = this.sniffedStreams.filter((s) => String(s.tabId) !== String(tabId));
    } else {
      this.sniffedStreams = [];
    }
    return true;
  }

  getBandwidthState(now = Date.now()) {
    const cfg = this.settings.bandwidthSchedule;
    const hour = new Date(now).getHours();
    const inside = cfg.enabled && (cfg.startHour <= cfg.endHour
      ? hour >= cfg.startHour && hour < cfg.endHour
      : hour >= cfg.startHour || hour < cfg.endHour);
    const effectiveSpeedLimitKBps = cfg.enabled
      ? (inside ? cfg.insideSpeedLimitKBps : cfg.outsideSpeedLimitKBps)
      : this.settings.speedLimitBps / 1024;
    return { bandwidthSchedule: { ...cfg }, bandwidthScheduleActive: inside, effectiveSpeedLimitKBps };
  }

  _trackWork(before, after) {
    const wasBusy = before === 'queued' || ACTIVE_STATUSES.has(before);
    const busy = after === 'queued' || ACTIVE_STATUSES.has(after);
    if (busy === wasBusy) return;
    if (busy) {
      if (++this._workCount === 1) this.emit('queue:started');
      return;
    }
    if (after === 'completed') this._batchCompleted++;
    if (--this._workCount === 0 && this._batchCompleted) {
      const completedCount = this._batchCompleted;
      this._batchCompleted = 0;
      this.emit('queue:finished', { action: this.settings.postDownloadAction, completedCount });
    }
  }

  hasReadyQueuedTask(now = Date.now()) {
    for (const task of this.downloads.values()) {
      if (task.status !== 'queued' || this._dispatchedIds.has(task.id)) continue;
      if (task.scheduledAt ? task.scheduledAt <= now : this.settings.autoStartQueued !== false) return true;
    }
    return false;
  }

  /**
   * Registers the callback invoked by scheduleQueue() to launch queued tasks.
   */
  setTaskRunner(runnerFn) {
    this.taskRunner = typeof runnerFn === 'function' ? runnerFn : null;
  }

  setDispatchSuspended(flag) {
    this._dispatchSuspended = Boolean(flag);
    return this._dispatchSuspended;
  }

  isDispatchSuspended() {
    return Boolean(this._dispatchSuspended);
  }

  /**
   * Pauses all active (including verifying) and queued downloads while suspending queue dispatch (#26).
   */
  async pauseAll(pauseJobFn = null) {
    this._ensureInit();
    this._dispatchSuspended = true;
    const pausedIds = [];

    try {
      const targets = Array.from(this.downloads.values()).filter(
        (t) => ACTIVE_STATUSES.has(t.status) || t.status === 'queued'
      );

      for (const task of targets) {
        if (typeof pauseJobFn === 'function' && ACTIVE_STATUSES.has(task.status)) {
          try {
            await pauseJobFn(this.toPublicTask(task));
          } catch {
            // fallback to explicit store pause below if still active
          }
          const latest = this.downloads.get(task.id);
          if (latest && (ACTIVE_STATUSES.has(latest.status) || latest.status === 'queued')) {
            this.updateDownload(
              task.id,
              { status: 'paused', statusText: 'Duraklatıldı', speedBps: 0, activeConnections: 0 },
              { immediate: true }
            );
          }
          if (this.downloads.get(task.id)?.status === 'paused') pausedIds.push(task.id);
        } else {
          this.updateDownload(
            task.id,
            { status: 'paused', statusText: 'Duraklatıldı', speedBps: 0, activeConnections: 0 },
            { immediate: true }
          );
          pausedIds.push(task.id);
        }
      }

      return {
        ok: true,
        pausedCount: pausedIds.length,
        pausedIds
      };
    } finally {
      this._dispatchSuspended = false;
    }
  }

  /**
   * Updates a task's queue priority ('high' | 'normal' | 'low').
   */
  setTaskPriority(id, priority) {
    this._ensureInit();
    const norm = typeof priority === 'string' ? priority.trim().toLowerCase() : '';
    if (!ALLOWED_PRIORITIES.has(norm)) {
      throw new Error(`Geçersiz öncelik: ${priority}`);
    }
    return this.updateDownload(id, { priority: norm }, { immediate: true });
  }

  _getQueueSortedList() {
    return Array.from(this.downloads.values())
      .filter((t) => t.status === 'queued')
      .sort((a, b) => {
        const pw = (PRIORITY_WEIGHT[b.priority] || 2) - (PRIORITY_WEIGHT[a.priority] || 2);
        if (pw !== 0) return pw;
        const qo = (a.queueOrder ?? a.createdAt ?? 0) - (b.queueOrder ?? b.createdAt ?? 0);
        if (qo !== 0) return qo;
        return (a.createdAt || 0) - (b.createdAt || 0);
      });
  }

  /**
   * Reorders a task within its priority group in the queue ('up' | 'down' | 'top' | 'bottom' | zero-based index).
   */
  reorderTask(id, directionOrIndex) {
    this._ensureInit();
    const target = this.downloads.get(id);
    if (!target) return null;

    const targetPriority = target.priority || 'normal';
    let list = Array.from(this.downloads.values())
      .filter((t) => (t.status === 'queued' && (t.priority || 'normal') === targetPriority) || t.id === id)
      .sort((a, b) => {
        const qo = (a.queueOrder ?? a.createdAt ?? 0) - (b.queueOrder ?? b.createdAt ?? 0);
        if (qo !== 0) return qo;
        return (a.createdAt || 0) - (b.createdAt || 0);
      });

    const curIdx = list.findIndex((t) => t.id === id);
    if (curIdx === -1) return this.toPublicTask(target);

    let nextIdx = curIdx;
    if (typeof directionOrIndex === 'number' && Number.isFinite(directionOrIndex)) {
      nextIdx = Math.max(0, Math.min(list.length - 1, Math.round(directionOrIndex)));
    } else if (typeof directionOrIndex === 'string') {
      const dir = directionOrIndex.trim().toLowerCase();
      if (dir === 'up' || dir === 'earlier') nextIdx = Math.max(0, curIdx - 1);
      else if (dir === 'down' || dir === 'later') nextIdx = Math.min(list.length - 1, curIdx + 1);
      else if (dir === 'top' || dir === 'first') nextIdx = 0;
      else if (dir === 'bottom' || dir === 'last') nextIdx = list.length - 1;
      else if (/^\d+$/.test(dir)) {
        nextIdx = Math.max(0, Math.min(list.length - 1, Number(dir)));
      }
    }

    if (nextIdx !== curIdx) {
      const [moved] = list.splice(curIdx, 1);
      list.splice(nextIdx, 0, moved);
    }

    const base = Date.now();
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      item.queueOrder = base + i * 10;
      item.updatedAt = base;
    }

    this._schedulePersistDownloads(true);
    const pub = this.toPublicTask(target);
    const fullOrder = this._getQueueSortedList().map((t) => t.id);
    this.emit('download:updated', pub);
    this.emit('queue:reordered', { id, index: nextIdx, priority: targetPriority, order: fullOrder });
    return pub;
  }

  /**
   * Returns true if now falls within settings.scheduler working window (or scheduler is disabled).
   */
  isWithinScheduleWindow(now = new Date(), scheduler = this.settings.scheduler) {
    const cfg = normalizeSchedulerSettings(scheduler, this.settings.scheduler);
    if (!cfg.enabled) return true;
    const d = now instanceof Date ? now : new Date(now);
    const [sh, sm] = cfg.startTime.split(':').map(Number);
    const [eh, em] = cfg.endTime.split(':').map(Number);
    const startMin = sh * 60 + sm;
    const endMin = eh * 60 + em;
    const curMin = d.getHours() * 60 + d.getMinutes();

    if (startMin === endMin) return true;
    if (startMin < endMin) {
      return curMin >= startMin && curMin < endMin;
    }
    // Overnight window (e.g. 22:00 -> 06:00)
    return curMin >= startMin || curMin < endMin;
  }

  getSchedulerState(now = new Date()) {
    this._ensureInit();
    const cfg = normalizeSchedulerSettings(this.settings.scheduler);
    const inWindow = this.isWithinScheduleWindow(now, cfg);
    return {
      ...cfg,
      inWindow,
      shouldPauseActive: Boolean(cfg.enabled && cfg.autoStopOutsideWindow && !inWindow)
    };
  }

  /**
   * Starts queued tasks (prioritized by priority -> queueOrder -> createdAt) up to settings.maxConcurrentDownloads.
   */
  scheduleQueue(nowMs = Date.now()) {
    this._ensureInit();
    if (!this.taskRunner || this._scheduling || this._dispatchSuspended) return 0;

    this._scheduling = true;
    let started = 0;

    try {
      const maxConcurrent = Math.max(1, Number(this.settings.maxConcurrentDownloads) || 3);
      const activeIds = new Set();

      for (const task of this.downloads.values()) {
        if (ACTIVE_STATUSES.has(task.status)) {
          activeIds.add(task.id);
        }
      }
      for (const id of this._dispatchedIds) {
        if (this.downloads.has(id)) {
          activeIds.add(id);
        }
      }

      if (activeIds.size >= maxConcurrent) {
        return 0;
      }

      const inWindow = this.isWithinScheduleWindow(new Date(nowMs));
      const schedulerEnabled = Boolean(this.settings.scheduler?.enabled);

      const queued = this._getQueueSortedList().filter((t) => {
        if (this._dispatchedIds.has(t.id)) return false;
        if (Number.isFinite(t.scheduledAt) && t.scheduledAt > nowMs) return false;
        if (!t.scheduledAt && t.autoStart === false && this.settings.autoStartQueued === false) return false;
        if (schedulerEnabled && !inWindow && !t.ignoreScheduler) return false;
        return true;
      });

      for (const task of queued) {
        if (activeIds.size + started >= maxConcurrent) break;

        this._dispatchedIds.add(task.id);
        started++;

        const taskWithSecrets = this._attachRuntimeSecrets(task);

        try {
          const result = this.taskRunner(taskWithSecrets);
          if (result && typeof result.then === 'function') {
            result
              .catch((err) => {
                if (this.downloads.has(task.id)) {
                  this.updateDownload(
                    task.id,
                    { status: 'failed', error: err?.message || String(err), speedBps: 0 },
                    { immediate: true }
                  );
                }
              })
              .finally(() => {
                this._dispatchedIds.delete(task.id);
              });
          } else {
            this._dispatchedIds.delete(task.id);
          }
        } catch (err) {
          this._dispatchedIds.delete(task.id);
          if (this.downloads.has(task.id)) {
            this.updateDownload(
              task.id,
              { status: 'failed', error: err?.message || String(err), speedBps: 0 },
              { immediate: true }
            );
          }
        }
      }
    } finally {
      this._scheduling = false;
    }

    return started;
  }
}

const store = new DownloadStore(DEFAULT_DATA_DIR);

function createStore(dataDir) {
  return new DownloadStore(dataDir);
}

module.exports = {
  matchDomainRule,
  DownloadStore,
  store,
  createStore
};
