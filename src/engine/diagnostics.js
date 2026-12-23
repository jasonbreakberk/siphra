'use strict';

const os = require('node:os');
const { execFileSync } = require('node:child_process');

const REDACTED = '[REDACTED]';
const USER_HOME = '<USER_HOME>';
const CIRCULAR = '[Circular]';
const MAX_DEPTH = '[MaxDepth]';
const UNAVAILABLE = '[Unavailable]';

const DEFAULT_MAX_ENTRIES = 200;
const DEFAULT_MAX_DEPTH = 12;
const MAX_SAFE_DEPTH = 64;
const MAX_COMMAND_OUTPUT = 256 * 1024;
const BYTES_PER_MB = 1024 * 1024;

const WEBVIEW2_CLIENT_ID = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';

const SECRET_KEYS = new Set([
  'apitoken',
  'extensiontoken',
  'token',
  'tokenhash',
  'pairingcode',
  'paircode',
  'authorization',
  'proxyauthorization',
  'cookie',
  'setcookie',
  'password',
  'pass',
  'secret',
  'auth',
  'xsiphratoken',
  'xvoltdmtoken',
  'xapikey',
  'xauthtoken',
  'xcsrftoken',
  'xxsrftoken',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'apikey',
  'key',
  'sig',
  'signature',
  'passwd',
  'session',
  'siphrasession',
  'voltdmsession',
  'proxypassword',
  'proxypass',
  'clientsecret',
  'privatekey',
  'secretkey'
]);

const SECRET_NAMES = [
  'api[-_]?token',
  'extension[-_]?token',
  'token[-_]?hash',
  'pairing[-_]?code',
  'pair[-_]?code',
  'proxy[-_]?authorization',
  'authorization',
  'set[-_]?cookie',
  'cookie',
  'proxy[-_]?password',
  'proxy[-_]?pass',
  'password',
  'passwd',
  'pass',
  'client[-_]?secret',
  'secret[-_]?key',
  'private[-_]?key',
  'secret',
  'auth',
  'x[-_]siphra[-_]token',
  'x[-_]voltdm[-_]token',
  'x[-_]api[-_]key',
  'x[-_]auth[-_]token',
  'x[-_]csrf[-_]token',
  'x[-_]xsrf[-_]token',
  'access[-_]?token',
  'refresh[-_]?token',
  'id[-_]?token',
  'api[-_]?key',
  'siphra[-_]?session',
  'voltdm[-_]?session',
  'session',
  'signature',
  'sig',
  'token',
  'key'
].join('|');

const HEADER_PATTERN =
  /(\b(?:proxy-?authorization|authorization|set-cookie|cookie|x-siphra-token|x-voltdm-token|x-api-key|x-auth-token|x-csrf-token|x-xsrf-token)\s*:\s*)[^\r\n]*/gi;

const ASSIGNMENT_LINE_SECRET_PATTERN =
  /(^|[\r\n]\s*|\s+)((?:proxy-?authorization|authorization|set-cookie|cookie)\s*=\s*)[^\r\n]*/gi;

const AUTH_SCHEME_PATTERN =
  /(\b(?:Bearer|Basic)[ \t]+)[^\s,;"'<>]+/gi;

const DIGEST_AUTH_PATTERN =
  /(\bDigest[ \t]+)(?:[a-z0-9_-]+\s*=\s*(?:"(?:\\.|[^"\\])*"|[^\s,;]+)(?:\s*,\s*)?)+/gi;

const PROXY_CREDENTIAL_PATTERN =
  /(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s?#<>"]+@/gi;

const QUERY_SECRET_PATTERN =
  /([?&;])([^?&;=#\s"'<>]+)=([^&#\s"'<>]*)/gi;

const INLINE_SECRET_PATTERN = new RegExp(
  `(^|[^a-z0-9_-])(["']?(?:${SECRET_NAMES})["']?\\s*[:=]\\s*)` +
    `(?:"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|[^\\s,;&}\\]"'<>]+)`,
  'gi'
);

const WINDOWS_HOME_PATTERN =
  /(?:[a-z]:[\\/]+Users[\\/]+)[^\\/\r\n:*?"<>|,;]+/gi;

const UNIX_HOME_PATTERN =
  /(^|[\s("'=:[,])\/(?:Users|home)\/[^/\s"'<>;,)\]}]+/gi;

const FFMPEG_VERSION_PATTERN =
  /^\s*ffmpeg\s+version\s+([^\r\n]+)/im;

const EDGE_VERSION_PATTERN =
  /\bEdg\/(\d+(?:\.\d+){1,3})\b/i;

const REGISTRY_VERSION_PATTERN =
  /\bpv\s+REG_SZ\s+(\d+(?:\.\d+){1,3})\b/i;

const ffmpegVersionCache = new Map();

let webView2Checked = false;
let cachedWebView2Version = null;
let cachedHomeDir;
let cachedHomePattern;

function safeCall(callback, fallback = null) {
  try {
    return callback();
  } catch {
    return fallback;
  }
}

function readProperty(object, key, fallback = undefined) {
  if (object == null) {
    return fallback;
  }

  return safeCall(() => {
    const value = object[key];
    return value === undefined ? fallback : value;
  }, fallback);
}

function asString(value, fallback = '') {
  if (value == null) {
    return fallback;
  }

  return safeCall(() => String(value), fallback);
}

function asCount(value, fallback = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }

  return Math.max(0, Math.floor(value));
}

function asVersion(value) {
  if (typeof value === 'string') {
    return value.trim() || null;
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }

  return null;
}

function bytesToMB(bytes) {
  return Math.round((asCount(bytes) / BYTES_PER_MB) * 100) / 100;
}

function normalizeKey(key) {
  return asString(key)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function isSecretKey(key) {
  const normalized = normalizeKey(key);

  return (
    SECRET_KEYS.has(normalized) ||
    /(?:password|passwd|token|tokenhash|signature|securitytoken|credential|secret|apikey|privatekey|secretkey)$/.test(
      normalized
    )
  );
}

function isSecretQueryKey(key) {
  let decoded = key;

  for (let i = 0; i < 3; i += 1) {
    const next = safeCall(
      () => decodeURIComponent(decoded.replace(/\+/g, ' ')),
      decoded
    );

    if (next === decoded) {
      break;
    }

    decoded = next;
  }

  return isSecretKey(decoded);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getDefaultHomeDir() {
  return safeCall(() => os.homedir(), '');
}

function getHomePattern(homeDir) {
  if (typeof homeDir !== 'string' || !homeDir.trim()) {
    return null;
  }

  const normalized = homeDir
    .trim()
    .replace(/[\\/]+$/, '');

  if (!normalized || /^[a-z]:$/i.test(normalized)) {
    return null;
  }

  if (normalized === cachedHomeDir) {
    return cachedHomePattern;
  }

  const pattern = normalized
    .split(/[\\/]+/)
    .map(escapeRegExp)
    .join('[\\\\/]+');

  const flags =
    process.platform === 'win32' || /^[a-z]:/i.test(normalized)
      ? 'gi'
      : 'g';

  cachedHomeDir = normalized;
  cachedHomePattern = new RegExp(
    `${pattern}(?=$|[\\\\/\\s"'<>;,):\\]}?#])`,
    flags
  );

  return cachedHomePattern;
}

function redactPath(p, homeDir = getDefaultHomeDir()) {
  if (typeof p !== 'string' || !p) {
    return p;
  }

  let result = p;

  const homePattern = getHomePattern(homeDir);

  if (homePattern) {
    result = result.replace(homePattern, USER_HOME);
  }

  result = result.replace(WINDOWS_HOME_PATTERN, USER_HOME);

  result = result.replace(
    UNIX_HOME_PATTERN,
    (_, prefix) => `${prefix}${USER_HOME}`
  );

  return result;
}

function redactString(str, options = {}) {
  if (typeof str !== 'string' || !str) {
    return str;
  }

  const homeDir = readProperty(options, 'homeDir', getDefaultHomeDir());

  let result = str;

  result = result.replace(
    PROXY_CREDENTIAL_PATTERN,
    (_, scheme) => `${scheme}${REDACTED}@`
  );

  result = result.replace(
    QUERY_SECRET_PATTERN,
    (match, separator, key) => {
      if (!isSecretQueryKey(key)) {
        return match;
      }

      return `${separator}${key}=${REDACTED}`;
    }
  );

  result = result.replace(
    HEADER_PATTERN,
    (_, prefix) => `${prefix}${REDACTED}`
  );

  result = result.replace(
    ASSIGNMENT_LINE_SECRET_PATTERN,
    (_, boundary, prefix) => `${boundary}${prefix}${REDACTED}`
  );

  result = result.replace(
    AUTH_SCHEME_PATTERN,
    (_, scheme) => `${scheme}${REDACTED}`
  );

  result = result.replace(
    DIGEST_AUTH_PATTERN,
    (_, scheme) => `${scheme}${REDACTED}`
  );

  result = result.replace(
    INLINE_SECRET_PATTERN,
    (_, boundary, prefix) => `${boundary}${prefix}${REDACTED}`
  );

  result = redactPath(result, homeDir);

  return result;
}

function defineValue(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true
  });
}

function redactObject(obj, options = {}) {
  const requestedDepth = readProperty(
    options,
    'maxDepth',
    DEFAULT_MAX_DEPTH
  );

  const maxDepth = Number.isFinite(requestedDepth)
    ? Math.min(MAX_SAFE_DEPTH, Math.max(0, Math.floor(requestedDepth)))
    : DEFAULT_MAX_DEPTH;

  const omitSecrets = readProperty(options, 'omitSecrets', false) === true;
  const homeDir = readProperty(options, 'homeDir', getDefaultHomeDir());
  const stringOptions = { homeDir };
  const ancestors = new WeakSet();

  function visit(value, depth) {
    if (value === null || value === undefined) {
      return null;
    }

    switch (typeof value) {
      case 'string':
        return redactString(value, stringOptions);

      case 'boolean':
        return value;

      case 'number':
        return Number.isFinite(value) ? value : null;

      case 'bigint':
        return value.toString();

      case 'function':
      case 'symbol':
        return null;

      default:
        break;
    }

    if (ancestors.has(value)) {
      return CIRCULAR;
    }

    if (depth >= maxDepth) {
      return MAX_DEPTH;
    }

    ancestors.add(value);

    try {
      if (value instanceof Date) {
        return Number.isFinite(value.getTime())
          ? value.toISOString()
          : null;
      }

      if (Buffer.isBuffer(value)) {
        return `[Buffer: ${value.length} bytes]`;
      }

      if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
        return `[Binary: ${value.byteLength} bytes]`;
      }

      if (value instanceof URL) {
        return redactString(value.href, stringOptions);
      }

      if (value instanceof Error) {
        const error = {
          name: redactString(asString(value.name), stringOptions),
          message: redactString(asString(value.message), stringOptions)
        };

        if (typeof value.stack === 'string') {
          error.stack = redactString(value.stack, stringOptions);
        }

        if (value.code !== undefined) {
          error.code = visit(value.code, depth + 1);
        }

        if (value.cause !== undefined) {
          error.cause = visit(value.cause, depth + 1);
        }

        return error;
      }

      if (Array.isArray(value)) {
        const result = [];

        for (let i = 0; i < value.length; i += 1) {
          result.push(
            safeCall(() => visit(value[i], depth + 1), UNAVAILABLE)
          );
        }

        return result;
      }

      if (value instanceof Set) {
        return Array.from(value, item => visit(item, depth + 1));
      }

      const result = {};

      function addEntry(key, entryValue) {
        const originalKey = asString(key);
        const safeKey = redactString(originalKey, stringOptions);

        if (isSecretKey(originalKey)) {
          if (!omitSecrets) {
            defineValue(result, safeKey, REDACTED);
          }

          return;
        }

        defineValue(
          result,
          safeKey,
          safeCall(() => visit(entryValue, depth + 1), UNAVAILABLE)
        );
      }

      if (value instanceof Map || value instanceof URLSearchParams) {
        for (const [key, entryValue] of value) {
          addEntry(key, entryValue);
        }

        return result;
      }

      for (const key of Object.keys(value)) {
        if (isSecretKey(key)) {
          if (!omitSecrets) {
            defineValue(
              result,
              redactString(key, stringOptions),
              REDACTED
            );
          }

          continue;
        }

        const descriptor = Object.getOwnPropertyDescriptor(value, key);

        if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
          defineValue(
            result,
            redactString(key, stringOptions),
            UNAVAILABLE
          );

          continue;
        }

        addEntry(key, descriptor.value);
      }

      return result;
    } catch {
      return UNAVAILABLE;
    } finally {
      ancestors.delete(value);
    }
  }

  return safeCall(() => visit(obj, 0), UNAVAILABLE);
}

function createLogBuffer(maxEntries = DEFAULT_MAX_ENTRIES) {
  if (
    !Number.isSafeInteger(maxEntries) ||
    maxEntries < 0 ||
    maxEntries > 0xffffffff
  ) {
    throw new RangeError(
      'maxEntries must be a non-negative integer within the array size limit'
    );
  }

  const entries = [];
  let nextIndex = 0;
  let size = 0;

  function push(level, source, message, meta) {
    if (maxEntries === 0) {
      return;
    }

    const entry = {
      ts: new Date().toISOString(),
      level: redactString(asString(level, 'info')),
      source: redactString(asString(source, 'app')),
      message: redactString(asString(message))
    };

    if (meta !== undefined) {
      entry.meta = redactObject(meta);
    }

    entries[nextIndex] = entry;
    nextIndex = (nextIndex + 1) % maxEntries;
    size = Math.min(size + 1, maxEntries);
  }

  function getRecent(limit = size) {
    if (size === 0) {
      return [];
    }

    const count = limit === Infinity
      ? size
      : Math.min(size, asCount(limit));

    if (count === 0) {
      return [];
    }

    const result = [];
    const start = (nextIndex - count + maxEntries) % maxEntries;

    for (let i = 0; i < count; i += 1) {
      const entry = entries[(start + i) % maxEntries];

      result.push(JSON.parse(JSON.stringify(entry)));
    }

    return result;
  }

  function clear() {
    entries.length = 0;
    nextIndex = 0;
    size = 0;
  }

  return { push, getRecent, clear };
}

function parseEdgeVersion(clientUserAgent) {
  if (typeof clientUserAgent !== 'string') {
    return null;
  }

  const match = EDGE_VERSION_PATTERN.exec(clientUserAgent);

  return match ? match[1] : null;
}

function queryWebView2Registry() {
  if (process.platform !== 'win32') {
    return null;
  }

  const registryPaths = [
    `HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT_ID}`,
    `HKLM\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT_ID}`,
    `HKCU\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT_ID}`,
    `HKCU\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT_ID}`
  ];

  for (const registryPath of registryPaths) {
    const output = safeCall(() =>
      execFileSync('reg.exe', ['query', registryPath, '/v', 'pv'], {
        encoding: 'utf8',
        timeout: 1500,
        windowsHide: true,
        shell: false,
        maxBuffer: MAX_COMMAND_OUTPUT,
        stdio: ['ignore', 'pipe', 'ignore']
      })
    );

    if (typeof output !== 'string') {
      continue;
    }

    const match = REGISTRY_VERSION_PATTERN.exec(output);

    if (match && !/^0(?:\.0)*$/.test(match[1])) {
      return match[1];
    }
  }

  return null;
}

function detectWebView2Version(options = {}) {
  return safeCall(() => {
    if (!webView2Checked) {
      webView2Checked = true;
      cachedWebView2Version = safeCall(queryWebView2Registry);
    }

    if (cachedWebView2Version) {
      return cachedWebView2Version;
    }

    const clientUserAgent = typeof options === 'string'
      ? options
      : readProperty(options, 'clientUserAgent');

    return parseEdgeVersion(clientUserAgent);
  });
}

function detectFfmpegVersion(ffmpegPath) {
  return safeCall(() => {
    if (
      typeof ffmpegPath !== 'string' ||
      !ffmpegPath.trim() ||
      ffmpegPath.includes('\0')
    ) {
      return null;
    }

    const executable = ffmpegPath.trim();
    const cacheKey = process.platform === 'win32'
      ? executable.toLowerCase()
      : executable;

    if (ffmpegVersionCache.has(cacheKey)) {
      return ffmpegVersionCache.get(cacheKey);
    }

    const output = safeCall(() =>
      execFileSync(executable, ['-version'], {
        encoding: 'utf8',
        timeout: 2000,
        windowsHide: true,
        shell: false,
        maxBuffer: MAX_COMMAND_OUTPUT,
        stdio: ['ignore', 'pipe', 'ignore']
      })
    );

    let version = null;

    if (typeof output === 'string') {
      const match = FFMPEG_VERSION_PATTERN.exec(output);

      if (match) {
        version = redactString(match[1].trim()) || null;
      }
    }

    ffmpegVersionCache.set(cacheKey, version);

    return version;
  });
}

function readStoreValue(store, key, fallback) {
  if (!store) {
    return fallback;
  }

  const getter = readProperty(store, 'get');

  if (typeof getter === 'function') {
    const value = safeCall(() => getter.call(store, key), undefined);

    if (value !== undefined && value !== null) {
      return value;
    }
  }

  const direct = readProperty(store, key);

  if (direct !== undefined && direct !== null) {
    return direct;
  }

  for (const containerKey of ['data', 'state', 'store']) {
    const container = readProperty(store, containerKey);
    const value = readProperty(container, key);

    if (value !== undefined && value !== null) {
      return value;
    }
  }

  return fallback;
}

function readSettings(store) {
  const getSettings = readProperty(store, 'getSettings');

  const settings = typeof getSettings === 'function'
    ? safeCall(() => getSettings.call(store))
    : null;

  const snapshot = settings ?? readStoreValue(store, 'settings', {});

  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot)
  ) {
    return {};
  }

  return redactObject(snapshot, {
    omitSecrets: true,
    maxDepth: DEFAULT_MAX_DEPTH
  });
}

function getEngineInfo(engines, names) {
  for (const name of names) {
    const engine = readProperty(engines, name);

    if (engine !== undefined && engine !== null) {
      if (typeof engine === 'string') {
        return { path: engine };
      }

      if (typeof engine === 'boolean') {
        return { ready: engine };
      }

      if (typeof engine === 'object') {
        return engine;
      }
    }
  }

  return {};
}

function getEngineReady(engine, fallback) {
  for (const key of ['ready', 'available', 'installed']) {
    const value = readProperty(engine, key);

    if (typeof value === 'boolean') {
      return value;
    }
  }

  const isReady = readProperty(engine, 'isReady');

  if (typeof isReady === 'function') {
    const ready = safeCall(() => isReady.call(engine));

    if (typeof ready === 'boolean') {
      return ready;
    }
  }

  return Boolean(fallback);
}

function buildRuntime(engines, clientUserAgent) {
  const ytDlp = getEngineInfo(engines, ['ytDlp', 'ytdlp', 'yt-dlp']);
  const ffmpeg = getEngineInfo(engines, ['ffmpeg', 'ffMpeg']);

  const ytDlpVersion = asVersion(
    readProperty(ytDlp, 'version') ??
    readProperty(engines, 'ytDlpVersion') ??
    readProperty(engines, 'ytdlpVersion')
  );

  const ffmpegPath =
    readProperty(ffmpeg, 'path') ??
    readProperty(ffmpeg, 'executablePath') ??
    readProperty(ffmpeg, 'binaryPath') ??
    readProperty(engines, 'ffmpegPath');

  const ffmpegVersion = asVersion(
    readProperty(ffmpeg, 'version') ??
    readProperty(engines, 'ffmpegVersion')
  ) ?? detectFfmpegVersion(ffmpegPath);

  const ytDlpReady = readProperty(
    engines,
    'ytDlpReady',
    readProperty(engines, 'ytdlpReady')
  );

  const ffmpegReady = readProperty(engines, 'ffmpegReady');

  return {
    nodeVersion: process.version,
    webView2Version: detectWebView2Version({ clientUserAgent }),
    ytDlp: {
      ready: getEngineReady(
        ytDlp,
        typeof ytDlpReady === 'boolean' ? ytDlpReady : ytDlpVersion
      ),
      version: ytDlpVersion
    },
    ffmpeg: {
      ready: getEngineReady(
        ffmpeg,
        typeof ffmpegReady === 'boolean' ? ffmpegReady : ffmpegVersion
      ),
      version: ffmpegVersion
    }
  };
}

function toISOString(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  return safeCall(() => {
    const date = value instanceof Date ? value : new Date(value);

    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  });
}

function getUptimeSec(startedAt, now) {
  if (startedAt !== undefined && startedAt !== null) {
    const timestamp = safeCall(() => {
      if (startedAt instanceof Date) {
        return startedAt.getTime();
      }

      if (typeof startedAt === 'number') {
        return startedAt;
      }

      return Date.parse(startedAt);
    });

    if (Number.isFinite(timestamp)) {
      return Math.max(0, Math.floor((now - timestamp) / 1000));
    }
  }

  return asCount(safeCall(() => process.uptime(), 0));
}

function cleanText(value) {
  if (typeof value !== 'string') {
    return null;
  }

  return redactString(value.trim()) || null;
}

function buildExtensions(pairedSummary) {
  const summary = pairedSummary ?? {};

  const sourceClients = Array.isArray(summary)
    ? summary
    : readProperty(summary, 'clients', []);

  const clients = [];
  const derivedByBrowser = {};
  let derivedActiveCount = 0;

  if (Array.isArray(sourceClients)) {
    for (const client of sourceClients) {
      if (!client || typeof client !== 'object') {
        continue;
      }

      const browser = cleanText(readProperty(client, 'browser')) || 'unknown';

      clients.push({
        browser,
        extensionName: cleanText(readProperty(client, 'extensionName')),
        extensionVersion: asVersion(
          readProperty(client, 'extensionVersion')
        ),
        pairingMethod: cleanText(readProperty(client, 'pairingMethod')),
        lastSeenAt: toISOString(readProperty(client, 'lastSeenAt'))
      });

      const previous = Object.hasOwn(derivedByBrowser, browser)
        ? derivedByBrowser[browser]
        : 0;

      defineValue(derivedByBrowser, browser, previous + 1);

      if (
        readProperty(client, 'active') === true ||
        readProperty(client, 'isActive') === true
      ) {
        derivedActiveCount += 1;
      }
    }
  }

  const byBrowser = {};
  const suppliedByBrowser = readProperty(summary, 'byBrowser');

  if (
    suppliedByBrowser &&
    typeof suppliedByBrowser === 'object' &&
    !Array.isArray(suppliedByBrowser)
  ) {
    for (const [browser, count] of Object.entries(suppliedByBrowser)) {
      if (
        typeof count !== 'number' ||
        !Number.isFinite(count) ||
        isSecretKey(browser)
      ) {
        continue;
      }

      defineValue(byBrowser, redactString(browser), asCount(count));
    }
  }

  return {
    pairedCount: asCount(
      readProperty(summary, 'pairedCount') ?? readProperty(summary, 'count'),
      clients.length
    ),
    activeCount: asCount(
      readProperty(summary, 'activeCount'),
      derivedActiveCount
    ),
    byBrowser: Object.keys(byBrowser).length > 0
      ? byBrowser
      : derivedByBrowser,
    clients
  };
}

function getDownloadList(store) {
  for (const method of ['getDownloads', 'listDownloads', 'getQueue']) {
    const getter = readProperty(store, method);

    if (typeof getter !== 'function') {
      continue;
    }

    const result = safeCall(() => getter.call(store));

    if (Array.isArray(result)) {
      return result;
    }

    if (result instanceof Map) {
      return Array.from(result.values());
    }
  }

  for (const key of ['downloads', 'queue', 'jobs']) {
    const value = readStoreValue(store, key, null);

    if (Array.isArray(value)) {
      return value;
    }

    if (value instanceof Map) {
      return Array.from(value.values());
    }

    if (value && typeof value === 'object') {
      const items = readProperty(value, 'items');

      if (Array.isArray(items)) {
        return items;
      }

      return safeCall(() => Object.values(value), []);
    }
  }

  return [];
}

function buildDownloadStats(store) {
  const stats = {
    total: 0,
    queued: 0,
    downloading: 0,
    paused: 0,
    completed: 0,
    failed: 0,
    canceled: 0,
    processing: 0,
    other: 0
  };

  const downloads = getDownloadList(store);

  for (const download of downloads) {
    if (!download || typeof download !== 'object') {
      continue;
    }

    stats.total += 1;

    const status = asString(
      readProperty(download, 'status') ??
      readProperty(download, 'state')
    ).trim().toLowerCase();

    switch (status) {
      case 'queued':
      case 'pending':
      case 'waiting':
      case 'scheduled':
        stats.queued += 1;
        break;

      case 'downloading':
      case 'active':
      case 'running':
      case 'in_progress':
      case 'in-progress':
        stats.downloading += 1;
        break;

      case 'paused':
      case 'stopped':
        stats.paused += 1;
        break;

      case 'completed':
      case 'complete':
      case 'finished':
      case 'done':
      case 'success':
        stats.completed += 1;
        break;

      case 'failed':
      case 'error':
        stats.failed += 1;
        break;

      case 'canceled':
      case 'cancelled':
        stats.canceled += 1;
        break;

      case 'processing':
      case 'merging':
      case 'converting':
      case 'extracting':
      case 'postprocessing':
      case 'post-processing':
      case 'verifying':
        stats.processing += 1;
        break;

      default:
        stats.other += 1;
        break;
    }
  }

  return stats;
}

function buildRecentLogs(logBuffer) {
  const getRecent = readProperty(logBuffer, 'getRecent');

  if (typeof getRecent !== 'function') {
    return [];
  }

  const entries = safeCall(
    () => getRecent.call(logBuffer, DEFAULT_MAX_ENTRIES),
    []
  );

  if (!Array.isArray(entries)) {
    return [];
  }

  const result = [];

  for (const entry of entries.slice(-DEFAULT_MAX_ENTRIES)) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }

    const log = {
      ts: toISOString(readProperty(entry, 'ts')),
      level: redactString(asString(readProperty(entry, 'level'), 'info')),
      source: redactString(asString(readProperty(entry, 'source'), 'app')),
      message: redactString(asString(readProperty(entry, 'message')))
    };

    const meta = readProperty(entry, 'meta');

    if (meta !== undefined) {
      log.meta = redactObject(meta, { omitSecrets: true });
    }

    result.push(log);
  }

  return result;
}

function buildDiagnosticsBundle({
  appVersion,
  protocolVersion,
  store,
  engines,
  pairedSummary,
  logBuffer,
  clientUserAgent,
  startedAt
} = {}) {
  const now = Date.now();
  const memory = safeCall(() => process.memoryUsage(), {});

  const rssBytes = asCount(memory.rss);
  const heapUsedBytes = asCount(memory.heapUsed);

  const bundle = {
    schemaVersion: '1.0',
    exportedAt: new Date(now).toISOString(),

    app: {
      product: 'Siphra',
      version: asVersion(appVersion),
      protocolVersion:
        typeof protocolVersion === 'number' &&
        Number.isFinite(protocolVersion)
          ? protocolVersion
          : asVersion(protocolVersion),
      uptimeSec: getUptimeSec(startedAt, now)
    },

    os: {
      platform: safeCall(() => os.platform(), process.platform),
      release: safeCall(() => os.release()),
      arch: safeCall(() => os.arch(), process.arch),
      cpuCount: safeCall(() => os.cpus().length, 0),
      totalMemMB: bytesToMB(safeCall(() => os.totalmem(), 0)),
      freeMemMB: bytesToMB(safeCall(() => os.freemem(), 0))
    },

    runtime: buildRuntime(engines, clientUserAgent),

    memory: {
      rssBytes,
      rssMB: bytesToMB(rssBytes),
      heapUsedBytes,
      heapUsedMB: bytesToMB(heapUsedBytes),
      heapTotalBytes: asCount(memory.heapTotal),
      externalBytes: asCount(memory.external)
    },

    extensions: safeCall(
      () => buildExtensions(pairedSummary),
      {
        pairedCount: 0,
        activeCount: 0,
        byBrowser: {},
        clients: []
      }
    ),

    settings: safeCall(() => readSettings(store), {}),

    stats: safeCall(
      () => buildDownloadStats(store),
      buildDownloadStats(null)
    ),

    recentLogs: safeCall(() => buildRecentLogs(logBuffer), [])
  };

  return redactObject(bundle, {
    omitSecrets: true,
    maxDepth: DEFAULT_MAX_DEPTH + 6
  });
}

module.exports = {
  createLogBuffer,
  redactString,
  redactPath,
  redactObject,
  detectWebView2Version,
  detectFfmpegVersion,
  buildDiagnosticsBundle
};
