'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');

const {
  redactString,
  redactPath,
  redactObject,
  createLogBuffer
} = require('../src/engine/diagnostics');

const mediaEngine = require('../src/engine/mediaEngine');
const { createVoltServer } = require('../src/server/index');
const pkg = require('../package.json');

const ROOT = path.resolve(__dirname, '..');
const VERSION = '0.2.0-beta';
const BINARY_VERSION = '0.2.0.0';
const EXTENSION_VERSION = '0.2.0';
const REDACTED = '[REDACTED]';
const USER_HOME = '<USER_HOME>';

function readSource(file) {
  return fs.readFileSync(path.join(ROOT, file), 'utf8');
}

function readJson(file) {
  return JSON.parse(readSource(file).replace(/^\uFEFF/, ''));
}

const html = readSource('src/ui/index.html');
const app = readSource('src/ui/app.js');

function assertNoSecrets(value, secrets) {
  const serialized = typeof value === 'string'
    ? value
    : JSON.stringify(value);

  for (const secret of secrets) {
    assert.ok(
      typeof secret === 'string' && secret.length > 0,
      'Expected a non-empty secret for the redaction check'
    );

    const escaped = JSON.stringify(secret).slice(1, -1);

    assert.ok(
      !serialized.includes(secret) && !serialized.includes(escaped),
      'Sensitive information was found in the serialized output'
    );
  }
}

function getElementBody(source, tag, id) {
  const pattern = new RegExp(
    `<${tag}\\b[^>]*\\bid=["']${id}["'][^>]*>([\\s\\S]*?)<\\/${tag}>`,
    'i'
  );

  const match = source.match(pattern);
  assert.ok(match, `Missing ${tag}#${id}`);
  return match[1];
}

function getXmlValue(source, tag) {
  const match = source.match(
    new RegExp(`<${tag}>\\s*([^<]+?)\\s*</${tag}>`)
  );

  assert.ok(match, `Missing <${tag}>`);
  return match[1];
}

function assertDiagnosticsBundle(bundle) {
  assert.ok(bundle && typeof bundle === 'object');
  assert.equal(bundle.schemaVersion, '1.0');

  assert.equal(bundle.app.product, 'Siphra');
  assert.equal(bundle.app.version, pkg.version);

  assert.ok(bundle.os && typeof bundle.os === 'object');
  assert.equal(bundle.os.platform, os.platform());
  assert.equal(bundle.os.arch, os.arch());
  assert.ok(!Object.hasOwn(bundle.os, 'hostname'));
  assert.ok(!Object.hasOwn(bundle.os, 'username'));
  assert.ok(!Object.hasOwn(bundle.os, 'userInfo'));

  assert.equal(bundle.runtime.nodeVersion, process.version);

  assert.ok(Number.isFinite(bundle.memory.rssBytes));
  assert.ok(bundle.memory.rssBytes > 0);

  assert.ok(bundle.extensions && typeof bundle.extensions === 'object');
  assert.ok(Array.isArray(bundle.extensions.clients));
  assert.ok(Number.isInteger(bundle.extensions.pairedCount));

  assert.ok(bundle.settings && typeof bundle.settings === 'object');
  assert.ok(!Array.isArray(bundle.settings));

  assert.ok(bundle.stats && typeof bundle.stats === 'object');
  assert.ok(Number.isInteger(bundle.stats.total));
  assert.ok(bundle.stats.total >= 0);

  assert.ok(Array.isArray(bundle.recentLogs));
  assert.ok(bundle.recentLogs.length <= 200);

  assert.ok(Number.isFinite(Date.parse(bundle.exportedAt)));
}

async function startTestServer(t) {
  const dataDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'siphra-v020-beta-')
  );

  const previousSpeedLimit = mediaEngine.getGlobalSpeedLimit();
  const apiToken = randomBytes(24).toString('hex');

  let ctx;

  t.after(async () => {
    try {
      if (ctx) {
        await ctx.close();
      }
    } finally {
      mediaEngine.setGlobalSpeedLimit(previousSpeedLimit);

      fs.rmSync(dataDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50
      });
    }
  });

  // Exercise the real media rate limiter without starting download jobs,
  // changing the shared proxy, or probing external media binaries.
  ctx = createVoltServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    apiToken,
    requireAuth: true,
    httpDownloader: {},
    mediaEngine: {
      setGlobalSpeedLimit: mediaEngine.setGlobalSpeedLimit,
      getGlobalSpeedLimit: mediaEngine.getGlobalSpeedLimit
    }
  });

  const listening = once(ctx.server, 'listening');
  ctx.server.listen(0, '127.0.0.1');
  await listening;

  await ctx.ensureInit({ skipAutoSchedule: true });

  const address = ctx.server.address();
  assert.ok(address && typeof address === 'object');
  assert.ok(address.port > 0);

  const baseUrl = `http://127.0.0.1:${address.port}`;
  const { extensionToken } = ctx.store.getSettings();

  assert.ok(typeof extensionToken === 'string');
  assert.ok(extensionToken.length >= 16);
  assert.notEqual(extensionToken, apiToken);

  async function request(route, {
    token = apiToken,
    method = 'GET',
    body
  } = {}) {
    const headers = {
      Accept: 'application/json',
      Connection: 'close'
    };

    if (token) {
      headers['X-Siphra-Token'] = token;
    }

    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const response = await fetch(`${baseUrl}${route}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(3000)
    });

    const text = await response.text();

    return {
      status: response.status,
      headers: response.headers,
      text,
      json: JSON.parse(text)
    };
  }

  function postSettings(settings) {
    return request('/api/settings', {
      method: 'POST',
      body: settings
    });
  }

  function readPersistedSettings() {
    return JSON.parse(
      fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')
        .replace(/^\uFEFF/, '')
    );
  }

  return {
    apiToken,
    extensionToken,
    store: ctx.store,
    request,
    postSettings,
    readPersistedSettings
  };
}

// -----------------------------------------------------------------------------
// Diagnostics redaction
// -----------------------------------------------------------------------------

test('redactString removes Bearer and Basic credentials', () => {
  const cases = [
    ['Bearer bearer-secret-123', 'bearer-secret-123'],
    ['Basic YWxpY2U6czNjcjN0', 'YWxpY2U6czNjcjN0'],
    ['bearer lowercase-secret', 'lowercase-secret'],
    ['Authorization: Bearer admin-secret', 'admin-secret'],
    ['Proxy-Authorization: Basic cHJveHk6cGFzcw==', 'cHJveHk6cGFzcw==']
  ];

  for (const [input, secret] of cases) {
    const result = redactString(input);

    assertNoSecrets(result, [secret]);
    assert.ok(result.includes(REDACTED));
  }
});

test('redactString scrubs Cookie, Set-Cookie and application token headers', () => {
  const input = [
    'Cookie: session=cookie-secret; preference=private-value',
    'Set-Cookie: sid=set-cookie-secret; HttpOnly; Secure',
    'X-Siphra-Token: siphra-token-secret',
    'X-VoltDM-Token: voltdm-token-secret',
    'Content-Type: application/json'
  ].join('\r\n');

  const result = redactString(input);

  assertNoSecrets(result, [
    'cookie-secret',
    'private-value',
    'set-cookie-secret',
    'siphra-token-secret',
    'voltdm-token-secret'
  ]);

  assert.match(result, /Cookie:\s*\[REDACTED\]/i);
  assert.match(result, /Set-Cookie:\s*\[REDACTED\]/i);
  assert.match(result, /X-Siphra-Token:\s*\[REDACTED\]/i);
  assert.match(result, /X-VoltDM-Token:\s*\[REDACTED\]/i);
  assert.ok(result.includes('Content-Type: application/json'));
});

test('redactString removes proxy credentials while preserving the endpoint', () => {
  const input = 'http://alice:s3cr3t@proxy.local:8080';
  const result = redactString(input);

  assertNoSecrets(result, ['alice', 's3cr3t']);
  assert.equal(result, 'http://[REDACTED]@proxy.local:8080');
});

test('redactString removes secret query parameters and preserves safe values', () => {
  const input = 'https://example.org/file?token=abc&sig=xyz&keep=1';
  const result = redactString(input);

  assertNoSecrets(result, ['abc', 'xyz']);
  assert.match(result, /[?&]token=\[REDACTED\]/);
  assert.match(result, /[?&]sig=\[REDACTED\]/);
  assert.ok(result.includes('keep=1'));
  assert.ok(result.startsWith('https://example.org/file?'));
});

test('redactString handles encoded and case-insensitive secret query keys', () => {
  const input =
    'https://example.org/file?%74oken=encoded-secret&API_KEY=key-secret&page=2';

  const result = redactString(input);

  assertNoSecrets(result, ['encoded-secret', 'key-secret']);
  assert.ok(result.includes('page=2'));
});

test('redactPath and redactString mask Windows, macOS and Linux home paths', () => {
  const cases = [
    [
      String.raw`C:\Users\harun\Downloads`,
      String.raw`<USER_HOME>\Downloads`
    ],
    [
      'C:/Users/harun/Downloads/file.zip',
      '<USER_HOME>/Downloads/file.zip'
    ],
    [
      '/Users/harun/file',
      '<USER_HOME>/file'
    ],
    [
      '/home/harun/Documents/report.json',
      '<USER_HOME>/Documents/report.json'
    ]
  ];

  for (const [input, expected] of cases) {
    assert.equal(redactPath(input), expected);
    assert.equal(redactString(input), expected);
  }
});

test('redactPath and redactString mask the actual operating system home directory', () => {
  const home = os.homedir();
  const input = path.join(home, 'Downloads', 'siphra-test.zip');
  const expected = `${USER_HOME}${path.sep}Downloads${path.sep}siphra-test.zip`;

  assert.equal(redactPath(home), USER_HOME);
  assert.equal(redactString(home), USER_HOME);
  assert.equal(redactPath(input), expected);
  assert.equal(redactString(input), expected);

  assertNoSecrets(redactString(`Saved file: ${input}`), [home]);
});

test('redactString preserves ordinary diagnostic messages', () => {
  const message = 'Download completed successfully in 12 seconds';

  assert.equal(redactString(message), message);
  assert.equal(redactString(''), '');
  assert.equal(redactString(null), null);
  assert.equal(redactPath(undefined), undefined);
});

test('redactObject redacts secret keys and handles circular references', () => {
  const secrets = {
    apiToken: 'private-api-token',
    extensionToken: 'private-extension-token',
    password: 'private-password',
    tokenHash: 'private-token-hash',
    authorization: 'Bearer private-authorization',
    cookie: 'sid=private-cookie'
  };

  const input = {
    name: 'Siphra',
    ...secrets,
    nested: {
      password: 'nested-password',
      enabled: true,
      items: [
        { apiToken: 'array-api-token' },
        { message: 'Bearer embedded-secret' }
      ]
    }
  };

  input.self = input;

  const result = redactObject(input);

  assert.equal(result.name, 'Siphra');
  assert.equal(result.self, '[Circular]');
  assert.equal(result.nested.enabled, true);

  for (const key of Object.keys(secrets)) {
    assert.equal(result[key], REDACTED, `Expected ${key} to be redacted`);
  }

  assert.equal(result.nested.password, REDACTED);
  assert.equal(result.nested.items[0].apiToken, REDACTED);

  assertNoSecrets(result, [
    ...Object.values(secrets),
    'private-authorization',
    'private-cookie',
    'nested-password',
    'array-api-token',
    'embedded-secret'
  ]);

  assert.doesNotThrow(() => JSON.stringify(result));

  assert.equal(input.apiToken, secrets.apiToken);
  assert.equal(input.nested.password, 'nested-password');
  assert.equal(input.self, input);
});

test('redactObject with omitSecrets removes sensitive properties recursively', () => {
  const input = {
    apiToken: 'api-secret',
    extensionToken: 'extension-secret',
    password: 'password-secret',
    tokenHash: 'hash-secret',
    authorization: 'authorization-secret',
    cookie: 'cookie-secret',
    nested: {
      password: 'nested-secret',
      enabled: true
    },
    items: [
      { apiToken: 'item-secret', id: 42 }
    ]
  };

  const result = redactObject(input, { omitSecrets: true });

  assert.deepEqual(result, {
    nested: { enabled: true },
    items: [{ id: 42 }]
  });
});

test('createLogBuffer enforces its capacity and evicts the oldest entries', () => {
  const buffer = createLogBuffer(3);

  assert.deepEqual(buffer.getRecent(), []);

  for (let i = 1; i <= 5; i++) {
    buffer.push('info', 'test', `entry-${i}`);
  }

  const entries = buffer.getRecent();

  assert.equal(entries.length, 3);
  assert.deepEqual(
    entries.map(entry => entry.message),
    ['entry-3', 'entry-4', 'entry-5']
  );

  assert.deepEqual(
    buffer.getRecent(2).map(entry => entry.message),
    ['entry-4', 'entry-5']
  );

  assert.deepEqual(buffer.getRecent(0), []);

  buffer.clear();
  assert.deepEqual(buffer.getRecent(), []);
});

test('createLogBuffer scrubs messages and metadata when pushed', () => {
  const buffer = createLogBuffer(3);

  const meta = {
    password: 'buffer-password',
    apiToken: 'buffer-api-token',
    nested: {
      cookie: 'sid=buffer-cookie',
      proxyUrl: 'http://alice:s3cr3t@proxy.local:8080'
    },
    file: path.join(os.homedir(), 'Downloads', 'example.zip')
  };

  buffer.push('warn', 'network', 'Bearer buffer-bearer-secret', meta);

  meta.nested.proxyUrl = 'http://changed.example.org';

  const [entry] = buffer.getRecent();

  assert.equal(entry.level, 'warn');
  assert.equal(entry.source, 'network');
  assert.ok(Number.isFinite(Date.parse(entry.ts)));
  assert.ok(entry.message.includes(REDACTED));
  assert.equal(entry.meta.password, REDACTED);
  assert.equal(entry.meta.apiToken, REDACTED);
  assert.equal(entry.meta.nested.cookie, REDACTED);
  assert.ok(entry.meta.nested.proxyUrl.includes('proxy.local:8080'));
  assert.ok(entry.meta.file.includes(USER_HOME));

  assertNoSecrets(entry, [
    'buffer-password',
    'buffer-api-token',
    'buffer-cookie',
    'buffer-bearer-secret',
    'alice',
    's3cr3t',
    os.homedir()
  ]);

  entry.message = 'modified';
  assert.notEqual(buffer.getRecent()[0].message, 'modified');
});

// -----------------------------------------------------------------------------
// Diagnostics HTTP endpoints
// -----------------------------------------------------------------------------

test('diagnostics endpoints enforce admin access and export sanitized JSON', async t => {
  const {
    apiToken,
    extensionToken,
    store,
    request,
    postSettings
  } = await startTestServer(t);

  await t.test('unauthenticated diagnostics requests return 401', async () => {
    const response = await request('/api/diagnostics', { token: null });

    assert.equal(response.status, 401);
    assert.equal(response.json.ok, false);
    assert.ok(!Object.hasOwn(response.json, 'diagnostics'));
  });

  await t.test('extension tokens cannot access diagnostics', async () => {
    const response = await request('/api/diagnostics', {
      token: extensionToken
    });

    assert.equal(response.status, 403);
    assert.equal(response.json.ok, false);
    assert.ok(!Object.hasOwn(response.json, 'diagnostics'));
  });

  await t.test('diagnostics export also requires admin authorization', async () => {
    const anonymous = await request('/api/diagnostics/export', {
      token: null
    });

    const extension = await request('/api/diagnostics/export', {
      token: extensionToken
    });

    assert.equal(anonymous.status, 401);
    assert.equal(extension.status, 403);

    assert.equal(anonymous.headers.get('content-disposition'), null);
    assert.equal(extension.headers.get('content-disposition'), null);
  });

  await t.test('admin receives a complete diagnostics bundle', async () => {
    const response = await request('/api/diagnostics');

    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /application\/json/i);
    assert.equal(response.json.ok, true);

    assertDiagnosticsBundle(response.json.diagnostics);
  });

  await t.test('diagnostics never expose stored tokens, proxy passwords or home paths', async () => {
    const proxyUrl = 'http://user:supersecret@127.0.0.1:8888';

    const update = await postSettings({ proxyUrl });

    assert.equal(update.status, 200);
    assert.equal(update.json.ok, true);
    assert.ok(store.getSettings().proxyUrl.includes('supersecret'));

    const response = await request('/api/diagnostics');

    assert.equal(response.status, 200);
    assert.equal(response.json.ok, true);

    const bundle = response.json.diagnostics;

    assertDiagnosticsBundle(bundle);

    assert.ok(!Object.hasOwn(bundle.settings, 'apiToken'));
    assert.ok(!Object.hasOwn(bundle.settings, 'extensionToken'));
    assert.ok(bundle.settings.proxyUrl.includes('127.0.0.1:8888'));

    assertNoSecrets(response.text, [
      'apiToken',
      'extensionToken',
      apiToken,
      extensionToken,
      'supersecret',
      os.homedir()
    ]);

    assertNoSecrets(JSON.stringify(response.json), [
      apiToken,
      extensionToken,
      'supersecret',
      os.homedir()
    ]);
  });

  await t.test('admin export returns a versioned JSON attachment', async () => {
    const response = await request('/api/diagnostics/export');

    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /application\/json/i);

    const disposition = response.headers.get('content-disposition');

    assert.ok(disposition);
    assert.match(disposition, /^attachment\s*;/i);
    assert.ok(
      disposition.includes(`siphra-diagnostics-v${pkg.version}.json`)
    );

    assert.equal(response.headers.get('cache-control'), 'no-store');

    const exported = JSON.parse(response.text);

    assertDiagnosticsBundle(exported);

    assertNoSecrets(response.text, [
      'apiToken',
      'extensionToken',
      apiToken,
      extensionToken,
      'supersecret',
      os.homedir()
    ]);
  });
});

// -----------------------------------------------------------------------------
// Smart Speed Limiter
// -----------------------------------------------------------------------------

const rateCases = [
  { bps: 0, formatted: null, args: [] },
  { bps: 5242880, formatted: '5M', args: ['--limit-rate', '5M'] },
  { bps: 2097152, formatted: '2M', args: ['--limit-rate', '2M'] },
  { bps: 512000, formatted: '500K', args: ['--limit-rate', '500K'] },
  { bps: 750 * 1024, formatted: '750K', args: ['--limit-rate', '750K'] },
  { bps: 123456, formatted: '123456', args: ['--limit-rate', '123456'] }
];

for (const { bps, formatted, args } of rateCases) {
  test(`yt-dlp rate formatting and arguments for ${bps} bytes per second`, () => {
    assert.equal(mediaEngine.formatYtDlpLimitRate(bps), formatted);
    assert.deepEqual(mediaEngine.buildYtDlpRateLimitArgs(bps), args);
  });
}

test('yt-dlp rate helpers ignore invalid and non-positive limits', () => {
  for (const value of [-1, NaN, Infinity, -Infinity, undefined, 'invalid']) {
    assert.equal(mediaEngine.formatYtDlpLimitRate(value), null);
    assert.deepEqual(mediaEngine.buildYtDlpRateLimitArgs(value), []);
  }
});

test('mediaEngine global speed limit can be updated and disabled', t => {
  const previous = mediaEngine.getGlobalSpeedLimit();

  t.after(() => {
    mediaEngine.setGlobalSpeedLimit(previous);
  });

  for (const { bps } of rateCases) {
    assert.equal(mediaEngine.setGlobalSpeedLimit(bps), bps);
    assert.equal(mediaEngine.getGlobalSpeedLimit(), bps);
  }

  assert.equal(mediaEngine.setGlobalSpeedLimit(0), 0);
  assert.equal(mediaEngine.getGlobalSpeedLimit(), 0);
});

test('settings persist speed presets and synchronize the media engine', async t => {
  const {
    store,
    postSettings,
    readPersistedSettings
  } = await startTestServer(t);

  for (const kbps of [5120, 2048, 500, 750, 0]) {
    await t.test(`persists ${kbps} KB/s`, async () => {
      const expectedBps = kbps * 1024;

      const response = await postSettings({
        globalSpeedLimitKbps: kbps
      });

      assert.equal(response.status, 200);
      assert.equal(response.json.ok, true);

      const settings = response.json.settings;

      assert.equal(settings.globalSpeedLimitKbps, kbps);
      assert.equal(settings.speedLimitBps, expectedBps);

      const stored = store.getSettings();

      assert.equal(stored.globalSpeedLimitKbps, kbps);
      assert.equal(stored.speedLimitBps, expectedBps);

      const persisted = readPersistedSettings();

      assert.equal(persisted.globalSpeedLimitKbps, kbps);
      assert.equal(persisted.speedLimitBps, expectedBps);

      assert.equal(mediaEngine.getGlobalSpeedLimit(), expectedBps);
    });
  }
});

test('settings reject invalid speed limits without changing the previous limit', async t => {
  const {
    store,
    postSettings,
    readPersistedSettings
  } = await startTestServer(t);

  const initialKbps = 750;
  const initialBps = initialKbps * 1024;

  const initial = await postSettings({
    globalSpeedLimitKbps: initialKbps
  });

  assert.equal(initial.status, 200);
  assert.equal(mediaEngine.getGlobalSpeedLimit(), initialBps);

  for (const value of [-1, -500, 'invalid', 'NaN', 'Infinity', '500KB/s']) {
    await t.test(`rejects ${JSON.stringify(value)}`, async () => {
      const response = await postSettings({
        globalSpeedLimitKbps: value
      });

      assert.equal(response.status, 400);
      assert.equal(response.json.ok, false);
      assert.match(response.json.error, /globalSpeedLimitKbps/i);

      assert.equal(store.getSettings().globalSpeedLimitKbps, initialKbps);
      assert.equal(mediaEngine.getGlobalSpeedLimit(), initialBps);

      const persisted = readPersistedSettings();

      assert.equal(persisted.globalSpeedLimitKbps, initialKbps);
      assert.equal(persisted.speedLimitBps, initialBps);
    });
  }
});

// -----------------------------------------------------------------------------
// User interface
// -----------------------------------------------------------------------------

test('quick speed limit selector exposes all byte-per-second presets', () => {
  const select = getElementBody(html, 'select', 'quick-speed-limit');

  const values = Array.from(
    select.matchAll(/<option\b[^>]*\bvalue=["']([^"']+)["']/gi),
    match => match[1]
  );

  assert.deepEqual(values, [
    '0',
    '5242880',
    '2097152',
    '512000',
    'custom'
  ]);
});

test('settings expose all speed preset chips in KB/s', () => {
  const presets = getElementBody(html, 'div', 'set-speed-presets');

  const values = Array.from(
    presets.matchAll(
      /<button\b[^>]*\bdata-speed-preset-kbps=["']([^"']+)["']/gi
    ),
    match => match[1]
  );

  assert.deepEqual(values, ['0', '5120', '2048', '500']);
});

test('settings contain the diagnostics export button', () => {
  assert.match(
    html,
    /<button\b[^>]*\bid=["']btn-export-diagnostics["'][^>]*>/i
  );
});

test('the UI binds speed controls and diagnostics export handlers', () => {
  assert.match(
    app,
    /\$\(['"]#quick-speed-limit['"]\)\s*\.addEventListener\(\s*['"]change['"]/
  );

  assert.match(
    app,
    /\$\(['"]#set-speed-presets['"]\)\s*\?*\.addEventListener\(\s*['"]click['"]/
  );

  assert.match(
    app,
    /\$\(['"]#btn-export-diagnostics['"]\)\s*\?*\.addEventListener\(\s*['"]click['"]/
  );

  assert.match(app, /apiFetch\(\s*['"]\/api\/diagnostics['"]/);
  assert.ok(app.includes('siphra-diagnostics-v'));
});

// -----------------------------------------------------------------------------
// v0.2.0-beta version parity
// -----------------------------------------------------------------------------

test('package.json declares v0.2.0-beta', () => {
  assert.equal(pkg.version, VERSION);
});

test('desktop project version metadata matches v0.2.0-beta', () => {
  const project = readSource(
    'native/Siphra.Desktop/Siphra.Desktop.csproj'
  );

  assert.equal(getXmlValue(project, 'Version'), VERSION);
  assert.equal(getXmlValue(project, 'InformationalVersion'), VERSION);
  assert.equal(getXmlValue(project, 'AssemblyVersion'), BINARY_VERSION);
  assert.equal(getXmlValue(project, 'FileVersion'), BINARY_VERSION);
});

for (const browser of ['chromium', 'firefox-zen']) {
  test(`${browser} extension declares v0.2.0 Beta`, () => {
    const manifest = readJson(`extensions/${browser}/manifest.json`);

    assert.equal(manifest.version, EXTENSION_VERSION);
    assert.match(manifest.name, /\bv0\.2\.0 Beta\b/);
  });
}

test('desktop UI displays v0.2.0-beta without stale alpha versions', () => {
  assert.ok(html.includes(`v${VERSION}`));
  assert.doesNotMatch(html, /v0\.1\.3-alpha/i);
  assert.doesNotMatch(html, /v0\.1\.4-alpha/i);
});

test('the public website advertises v0.2.0-beta', () => {
  const site = readSource('docs/site/index.html');

  assert.ok(site.includes(`v${VERSION}`));
});

test('the installer defaults to AppVersion 0.2.0-beta', () => {
  const installer = readSource('scripts/siphra-installer.iss');

  const match = installer.match(
    /#ifndef\s+AppVersion\s+#define\s+AppVersion\s+"([^"]+)"\s+#endif/i
  );

  assert.ok(match, 'Missing default AppVersion definition');
  assert.equal(match[1], VERSION);
});

// -----------------------------------------------------------------------------
// Verifier pass #1 regression guards
// -----------------------------------------------------------------------------

test('redactString scrubs proxy passwords containing single quotes', () => {
  const input = "Proxy error via http://alice:p'ass@proxy.example:8080/path";
  const output = redactString(input);

  assert.equal(output.includes("p'ass"), false);
  assert.equal(output.includes('alice'), false);
  assert.ok(output.includes('http://[REDACTED]@proxy.example:8080/path'));
});

test('redactString scrubs signed cloud URL query parameters (AWS/GCS)', () => {
  const url =
    'https://bucket.s3.amazonaws.com/file.mp4?X-Amz-Signature=deadbeef999&X-Amz-Security-Token=tok_aws_123&X-Goog-Signature=gcs_sig_456&part=2';
  const output = redactString(url);

  assert.equal(output.includes('deadbeef999'), false);
  assert.equal(output.includes('tok_aws_123'), false);
  assert.equal(output.includes('gcs_sig_456'), false);
  assert.ok(output.includes('X-Amz-Signature=[REDACTED]'));
  assert.ok(output.includes('X-Amz-Security-Token=[REDACTED]'));
  assert.ok(output.includes('X-Goog-Signature=[REDACTED]'));
  assert.ok(output.includes('part=2'));
});

test('redactString scrubs full Cookie= multi-pair lines and Digest auth params', () => {
  const cookieLine = 'Cookie=a=one; b=two; c=three';
  const cookieOut = redactString(cookieLine);
  assert.equal(cookieOut.includes('one'), false);
  assert.equal(cookieOut.includes('two'), false);
  assert.equal(cookieOut.includes('three'), false);

  const digestLine = 'Authorization=Digest username="alice", realm="siphra", response="cafebabe1234"';
  const digestOut = redactString(digestLine);
  assert.equal(digestOut.includes('alice'), false);
  assert.equal(digestOut.includes('cafebabe1234'), false);
});

test('settings reject invalid speedLimitBps even when globalSpeedLimitKbps is also provided', async t => {
  const { store, postSettings } = await startTestServer(t);
  const res1 = await postSettings({ globalSpeedLimitKbps: 500 });
  assert.equal(res1.status, 200);

  const res2 = await postSettings({ globalSpeedLimitKbps: 500, speedLimitBps: -1 });
  assert.equal(res2.status, 400);
  assert.equal(res2.json.ok, false);
  assert.equal(store.getSettings().speedLimitBps, 500 * 1024);
});

test('syncSpeedLimiterSelect preserves focused custom speed input during re-renders', () => {
  assert.match(app, /document\.activeElement\s*===\s*customInput/);
});

test('public website app.js uses Siphra Beta page title', () => {
  const siteApp = readSource('docs/site/app.js');
  assert.ok(siteApp.includes('Siphra Beta'));
  assert.equal(siteApp.includes('Siphra Alpha'), false);
});
