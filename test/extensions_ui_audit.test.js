'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const vm = require('vm');
const { execFileSync, execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function listFilesRecursive(dir, baseDir = dir, excludeNames = new Set()) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (excludeNames.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full, baseDir, excludeNames));
    } else if (entry.isFile()) {
      out.push(path.relative(baseDir, full).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

function testStaticAndArchiveParity() {
  console.log('1. Static, syntax, zero-emoji, HTML ID & extension archive SHA-256 parity...');
  const jsFiles = [
    'extensions/chromium/background.js',
    'extensions/firefox-zen/background.js',
    'extensions/chromium/content-overlay.js',
    'extensions/firefox-zen/content-overlay.js',
    'extensions/shared/content-overlay.js',
    'extensions/chromium/popup.js',
    'extensions/firefox-zen/popup.js',
    'src/ui/app.js'
  ];
  const allFiles = [
    ...jsFiles,
    'extensions/chromium/popup.html',
    'extensions/firefox-zen/popup.html',
    'extensions/chromium/popup.css',
    'extensions/firefox-zen/popup.css',
    'src/ui/index.html',
    'src/ui/styles.css'
  ];

  for (const rel of jsFiles) {
    execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { stdio: 'inherit' });
  }

  assert.strictEqual(
    sha256File(path.join(ROOT, 'extensions/chromium/background.js')),
    sha256File(path.join(ROOT, 'extensions/firefox-zen/background.js'))
  );
  assert.strictEqual(
    sha256File(path.join(ROOT, 'extensions/chromium/content-overlay.js')),
    sha256File(path.join(ROOT, 'extensions/firefox-zen/content-overlay.js'))
  );
  assert.strictEqual(
    sha256File(path.join(ROOT, 'extensions/chromium/content-overlay.js')),
    sha256File(path.join(ROOT, 'extensions/shared/content-overlay.js'))
  );
  assert.strictEqual(
    sha256File(path.join(ROOT, 'extensions/chromium/popup.js')),
    sha256File(path.join(ROOT, 'extensions/firefox-zen/popup.js'))
  );

  const emojiRe = /[\p{Extended_Pictographic}\u{2600}-\u{27BF}]/u;
  for (const rel of allFiles) {
    const txt = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(!emojiRe.test(txt), `Emoji found in ${rel}`);
    assert.ok(!/harun|secondbrain/i.test(txt), `Personal path leaked in ${rel}`);
  }

  const html = fs.readFileSync(path.join(ROOT, 'src/ui/index.html'), 'utf8');
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const appJs = fs.readFileSync(path.join(ROOT, 'src/ui/app.js'), 'utf8');
  for (const m of appJs.matchAll(/\$\(\s*['"]#([a-zA-Z0-9_-]+)['"]\s*\)/g)) {
    assert.ok(htmlIds.has(m[1]), `Missing id in index.html: #${m[1]}`);
  }

  // Verify extensions/dist/siphra-chromium.zip & siphra-firefox-zen.xpi match source 100%
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voltdm-ext-dist-'));
  try {
    const verifyArchive = (archiveRel, srcRel, excludeSet) => {
      const archivePath = path.join(ROOT, archiveRel);
      assert.ok(fs.existsSync(archivePath), `Missing ${archiveRel}`);
      const extractDir = path.join(tmpRoot, path.basename(archiveRel, path.extname(archiveRel)));
      fs.mkdirSync(extractDir, { recursive: true });
      execFileSync('tar', ['-xf', archivePath, '-C', extractDir], { stdio: 'inherit' });
      const srcFiles = listFilesRecursive(path.join(ROOT, srcRel), path.join(ROOT, srcRel), excludeSet);
      const arcFiles = listFilesRecursive(extractDir, extractDir, new Set());
      assert.deepStrictEqual(arcFiles, srcFiles, `File list mismatch in ${archiveRel}`);
      for (const f of srcFiles) {
        assert.strictEqual(
          sha256File(path.join(extractDir, f)),
          sha256File(path.join(ROOT, srcRel, f)),
          `SHA-256 mismatch for ${f} inside ${archiveRel}`
        );
      }
    };
    verifyArchive('extensions/dist/siphra-chromium.zip', 'extensions/chromium', new Set());
    verifyArchive('extensions/dist/siphra-firefox-zen.xpi', 'extensions/firefox-zen', new Set(['.amo-upload-uuid']));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  console.log('   PASS');
}

async function testBackgroundIsolationAndResilience() {
  console.log('2. Background extensions (#1, #2, #4, #27, #28, #35, #44)...');
  for (const bgRel of ['extensions/chromium/background.js', 'extensions/firefox-zen/background.js']) {
    const bgSrc = fs.readFileSync(path.join(ROOT, bgRel), 'utf8');

    function makeEnv({ delayedSettingsMs = 0, storedSettings = { autoCapture: true }, fetchHandler }) {
      const listeners = {};
      const sessionRemoved = [];
      const sessionSets = [];
      const cookiesQueries = [];
      const downloadCalls = [];
      let localStore = {
        voltdmSettings: storedSettings,
        voltdmExtensionToken: 'ext_tok_123'
      };

      const chrome = {
        runtime: {
          onInstalled: { addListener: () => {} },
          onStartup: { addListener: () => {} },
          onMessage: { addListener: (fn) => { listeners.onMessage = fn; } }
        },
        action: {
          setBadgeText: () => Promise.resolve(),
          setBadgeBackgroundColor: () => Promise.resolve()
        },
        storage: {
          local: {
            get: async (keys) => {
              if (delayedSettingsMs > 0) await new Promise((r) => setTimeout(r, delayedSettingsMs));
              const out = {};
              for (const k of Array.isArray(keys) ? keys : [keys]) {
                if (k in localStore) out[k] = localStore[k];
              }
              return out;
            },
            set: async (obj) => {
              localStore = { ...localStore, ...obj };
            }
          },
          session: {
            get: async () => ({}),
            set: async (obj) => { sessionSets.push(obj); },
            remove: async (keys) => { sessionRemoved.push(keys); }
          }
        },
        webRequest: {
          OnBeforeSendHeadersOptions: { EXTRA_HEADERS: 'extraHeaders' },
          OnHeadersReceivedOptions: { EXTRA_HEADERS: 'extraHeaders' },
          onBeforeSendHeaders: { addListener: (fn) => { listeners.onBeforeSendHeaders = fn; } },
          onHeadersReceived: { addListener: (fn) => { listeners.onHeadersReceived = fn; } }
        },
        tabs: {
          get: async (id) => {
            if (id === 10) return { id: 10, url: 'https://tab10.example.com/watch', title: 'Tab 10', cookieStoreId: 'firefox-container-1' };
            if (id === 20) return { id: 20, url: 'https://tab20.example.com/watch', title: 'Tab 20', cookieStoreId: 'firefox-container-2' };
            return { id, url: 'https://example.com/page', title: 'Example', cookieStoreId: 'firefox-default' };
          },
          query: async () => [],
          sendMessage: () => {},
          onRemoved: { addListener: (fn) => { listeners.onTabRemoved = fn; } },
          onUpdated: { addListener: (fn) => { listeners.onTabUpdated = fn; } }
        },
        cookies: {
          getAllCookieStores: async () => [
            { id: 'firefox-container-1', tabIds: [10] },
            { id: 'firefox-container-2', tabIds: [20] },
            { id: 'firefox-default', tabIds: [1, 2] }
          ],
          getAll: async (query) => {
            cookiesQueries.push(query);
            if (query.storeId === 'firefox-container-1') return [{ name: 'sid', value: 'c1' }];
            if (query.storeId === 'firefox-container-2') return [{ name: 'sid', value: 'c2' }];
            return [];
          }
        },
        downloads: {
          onCreated: { addListener: (fn) => { listeners.onDownloadCreated = fn; } },
          onDeterminingFilename: { addListener: (fn) => { listeners.onDeterminingFilename = fn; } },
          pause: async (id) => { downloadCalls.push(['pause', id]); },
          resume: async (id) => { downloadCalls.push(['resume', id]); },
          cancel: async (id) => { downloadCalls.push(['cancel', id]); },
          erase: async (arg) => { downloadCalls.push(['erase', arg.id]); }
        },
        contextMenus: {
          removeAll: async () => {},
          create: () => {},
          onClicked: { addListener: (fn) => { listeners.onMenuClicked = fn; } }
        }
      };

      const fetchCalls = [];
      const sandbox = {
        chrome,
        navigator: { userAgent: 'VoltDM-Test-UA' },
        URL,
        URLSearchParams,
        AbortController,
        setTimeout,
        clearTimeout,
        crypto: { randomUUID: () => 'uuid-' + Math.random().toString(36).slice(2, 8) },
        fetch: async (url, init = {}) => {
          fetchCalls.push({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null });
          return fetchHandler(url, init);
        }
      };
      vm.runInNewContext(bgSrc, sandbox);
      return { listeners, sessionRemoved, sessionSets, cookiesQueries, downloadCalls, fetchCalls, getLocalStore: () => localStore };
    }

    // #27 Cold start
    {
      const env = makeEnv({
        delayedSettingsMs: 60,
        storedSettings: { autoCapture: false },
        fetchHandler: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })
      });
      await env.listeners.onDownloadCreated({ id: 99, url: 'https://cdn.example.com/file.zip', tabId: 10 });
      assert.strictEqual(env.downloadCalls.length, 0);
      assert.ok(env.sessionRemoved.some((r) => r.includes('capturedHeaders') && r.includes('lastHeadersArr')));
    }

    // #1 Session header isolation & storeId cookies & no session storage credential persistence
    {
      const env = makeEnv({
        fetchHandler: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })
      });
      env.listeners.onBeforeSendHeaders({
        requestId: 'req_page',
        url: 'https://tab10.example.com/watch',
        tabId: 10,
        frameId: 0,
        cookieStoreId: 'firefox-container-1',
        requestHeaders: [
          { name: 'Authorization', value: 'Bearer secret_page_token' },
          { name: 'Cookie', value: 'auth=page_cookie' }
        ]
      });
      env.listeners.onBeforeSendHeaders({
        requestId: 'req_cdn',
        url: 'https://cdn.other.com/video.mp4',
        tabId: 10,
        frameId: 0,
        cookieStoreId: 'firefox-container-1',
        requestHeaders: [{ name: 'Referer', value: 'https://tab10.example.com/watch' }]
      });
      await env.listeners.onHeadersReceived({
        requestId: 'req_cdn',
        url: 'https://cdn.other.com/video.mp4',
        tabId: 10,
        frameId: 0,
        cookieStoreId: 'firefox-container-1',
        statusCode: 200,
        responseHeaders: [
          { name: 'Content-Type', value: 'video/mp4' },
          { name: 'Content-Length', value: '5000000' }
        ]
      });
      const sniffPost = env.fetchCalls.find((c) => c.url.endsWith('/api/ext/sniffed') && c.method === 'POST');
      assert.ok(sniffPost);
      assert.strictEqual(sniffPost.body.headers.authorization, '');
      assert.strictEqual(sniffPost.body.headers.cookie, 'sid=c1');
      assert.ok(env.cookiesQueries.every((q) => q.url === 'https://cdn.other.com/video.mp4' && q.storeId === 'firefox-container-1'));
      const serialized = JSON.stringify(env.sessionSets);
      assert.ok(!serialized.includes('sid=c1') && !serialized.includes('secret_page_token'));
    }

    // #4 Private network block on auto-probe
    {
      const env = makeEnv({
        fetchHandler: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })
      });
      const sendMsg = (msg) => new Promise((resolve) => {
        env.listeners.onMessage(msg, { tab: { id: 10, url: 'https://evil.com/', cookieStoreId: 'firefox-container-1' }, frameId: 0 }, resolve);
      });
      for (const priv of ['http://127.0.0.1:8080/v.mp4', 'http://localhost/v.m3u8', 'http://10.0.0.1/v.mp4', 'http://172.16.1.1/v.mp4', 'http://192.168.1.5/v.mp4', 'http://169.254.169.254/v', 'http://[::1]/v.mp4', 'http://box.local/v.mp4', 'http://svc.internal/v.mp4']) {
        const res = await sendMsg({ type: 'VOLTDM_PROBE', url: priv, userInitiated: false });
        assert.strictEqual(res.ok, false);
        assert.strictEqual(res.blocked, true);
      }
      const allowed = await sendMsg({ type: 'VOLTDM_PROBE', url: 'http://192.168.1.5/v.mp4', userInitiated: true });
      assert.strictEqual(allowed.ok, true);
      const probeCall = env.fetchCalls.find((c) => c.url.endsWith('/api/probe'));
      assert.strictEqual(probeCall.body.allowPrivateNetwork, true);
      assert.strictEqual(probeCall.body.tabId, 10);
    }

    // #28 Timeout double-download prevention
    {
      const env = makeEnv({
        fetchHandler: async (url, init) => {
          if (url.endsWith('/api/health')) return { ok: true, status: 200, json: async () => ({ ok: true, autoCapture: true }) };
          if (url.endsWith('/api/downloads') && init.method === 'POST') {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            throw err;
          }
          if (url.includes('/api/bridge/job/') && init.method === 'GET') {
            return { ok: true, status: 200, json: async () => ({ ok: true, found: true, accepted: true, status: 'persisted', download: { id: 'dl-55' } }) };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
      });
      await env.listeners.onDownloadCreated({ id: 55, url: 'https://cdn.example.com/big.iso', tabId: 10 });
      assert.ok(env.downloadCalls.some(([act, id]) => act === 'cancel' && id === 55));
      assert.ok(!env.downloadCalls.some(([act, id]) => act === 'resume' && id === 55));
    }

    // #35 Probe cache tabId/frameId/cookieStoreId key & #2/#44 pairing/no /api/settings
    {
      let n = 0;
      const env = makeEnv({
        fetchHandler: async (url, init) => {
          if (url.endsWith('/api/probe')) {
            n += 1;
            return { ok: true, status: 200, json: async () => ({ ok: true, probeNum: n }) };
          }
          if (url.endsWith('/api/bridge/pair')) {
            return { ok: true, status: 200, json: async () => ({ ok: true, token: 'ext_paired_abc' }) };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
      });
      const sendMsg = (msg, tabId, frameId, cookieStoreId) => new Promise((resolve) => {
        env.listeners.onMessage(msg, { tab: { id: tabId, url: 'https://site.com/', cookieStoreId }, frameId }, resolve);
      });
      const r1 = await sendMsg({ type: 'VOLTDM_PROBE', url: 'https://cdn.example.com/v.mp4' }, 10, 0, 'firefox-container-1');
      const r2 = await sendMsg({ type: 'VOLTDM_PROBE', url: 'https://cdn.example.com/v.mp4' }, 10, 0, 'firefox-container-1');
      const r3 = await sendMsg({ type: 'VOLTDM_PROBE', url: 'https://cdn.example.com/v.mp4' }, 20, 0, 'firefox-container-2');
      assert.strictEqual(r1.probeNum, 1);
      assert.strictEqual(r2.probeNum, 1);
      assert.strictEqual(r3.probeNum, 2);

      const paired = await sendMsg({ type: 'VOLTDM_PAIR_EXTENSION', pairingCode: 'CODE1' }, 10, 0, 'firefox-container-1');
      assert.strictEqual(paired.ok, true);
      assert.strictEqual(env.getLocalStore().voltdmExtensionToken, 'ext_paired_abc');
      await sendMsg({ type: 'VOLTDM_SET_AUTOCAPTURE', enabled: false }, 10, 0, 'firefox-container-1');
      assert.strictEqual(env.fetchCalls.some((c) => c.url.includes('/api/settings') || c.url.includes('/api/auth/token')), false);
    }
  }
  console.log('   PASS');
}

async function testContentOverlayMultiPlayerAndPrivateNet() {
  console.log('3. Content-overlay multi-player selection (#35) & private net block (#4)...');
  const coSrc = fs.readFileSync(path.join(ROOT, 'extensions/chromium/content-overlay.js'), 'utf8');

  const runtimeMessages = [];
  function mkNode(tag = 'div') {
    const cls = new Set();
    const listeners = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      nodeName: tag.toUpperCase(),
      isConnected: true,
      style: { setProperty: () => {} },
      dataset: {},
      children,
      className: '',
      textContent: '',
      classList: {
        add: (...c) => c.forEach((x) => cls.add(x)),
        remove: (...c) => c.forEach((x) => cls.delete(x)),
        toggle: (c, f) => (f === undefined ? (cls.has(c) ? (cls.delete(c), false) : (cls.add(c), true)) : (f ? (cls.add(c), true) : (cls.delete(c), false))),
        contains: (c) => cls.has(c)
      },
      appendChild: (c) => { children.push(c); return c; },
      attachShadow: () => ({ appendChild: (c) => children.push(c) }),
      setAttribute: () => {},
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      click: () => {
        for (const fn of (listeners.get('click') || [])) fn({ stopPropagation: () => {}, preventDefault: () => {} });
      },
      querySelectorAll: () => [],
      closest: () => null,
      getBoundingClientRect: () => ({ left: 10, top: 10, right: 650, bottom: 370, width: 640, height: 360 })
    };
    return el;
  }

  const video1 = mkNode('video');
  video1.currentSrc = 'https://cdn.example.com/v1.mp4';
  video1.src = 'https://cdn.example.com/v1.mp4';
  video1.readyState = 2;

  const video2 = mkNode('video');
  video2.currentSrc = 'https://cdn.example.com/v2.mp4';
  video2.src = 'https://cdn.example.com/v2.mp4';
  video2.readyState = 2;

  const videoPriv = mkNode('video');
  videoPriv.currentSrc = 'http://192.168.1.50/lan.mp4';
  videoPriv.src = 'http://192.168.1.50/lan.mp4';
  videoPriv.readyState = 2;

  const rootChildren = [];
  const mockDoc = {
    title: 'Multi Player Page',
    documentElement: mkNode('html'),
    body: mkNode('body'),
    readyState: 'complete',
    createElement: (t) => mkNode(t),
    createElementNS: (_n, t) => mkNode(t),
    querySelector: (s) => (s === 'video' ? video1 : null),
    querySelectorAll: (s) => (s === 'video' ? [video1, video2, videoPriv] : []),
    getElementById: () => null,
    contains: () => true,
    addEventListener: () => {}
  };
  mockDoc.documentElement.appendChild = (c) => { rootChildren.push(c); return c; };

  const sandbox = {
    location: { href: 'https://public-site.example.com/players', hostname: 'public-site.example.com', protocol: 'https:', port: '' },
    document: mockDoc,
    window: null,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => {},
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    navigator: { userAgent: 'Test' },
    chrome: {
      runtime: {
        onMessage: { addListener: () => {} },
        sendMessage: (msg, cb) => {
          runtimeMessages.push(msg);
          if (msg.type === 'VOLTDM_GET_OVERLAY_PREFS' || msg.type === 'SIPHRA_GET_OVERLAY_PREFS') {
            cb({ ok: true, language: 'tr', excluded: false, position: null });
          } else if (msg.type === 'VOLTDM_GET_SNIFFED' || msg.type === 'SIPHRA_GET_SNIFFED') {
            cb({
              ok: true,
              online: true,
              language: 'tr',
              streams: [
                { id: 's2', url: 'https://cdn.example.com/v2.mp4', streamType: 'video' },
                { id: 's1', url: 'https://cdn.example.com/v1.mp4', streamType: 'video' }
              ]
            });
          } else if (msg.type === 'VOLTDM_PROBE' || msg.type === 'SIPHRA_PROBE') {
            cb({ ok: true, isMedia: false, totalBytes: 12345 });
          } else {
            cb({ ok: true });
          }
        }
      }
    },
    URL,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    MutationObserver: class { observe() {} },
    ResizeObserver: class { observe() {} unobserve() {} }
  };
  sandbox.window = sandbox;

  vm.runInNewContext(coSrc, sandbox);
  await new Promise((r) => setTimeout(r, 120));

  // Verify private IP video (videoPriv) was NEVER auto-probed (#4)
  const probedUrls = runtimeMessages.filter((m) => m.type === 'VOLTDM_PROBE' || m.type === 'SIPHRA_PROBE').map((m) => m.url);
  assert.ok(!probedUrls.some((u) => u.includes('192.168.1.50')), '#4: content-overlay must never auto-probe private network video src');
  // Verify video1 picked its own v1.mp4 stream and video2 picked its own v2.mp4 stream (#35)
  assert.ok(probedUrls.includes('https://cdn.example.com/v1.mp4'), '#35: video1 must probe its own v1.mp4 URL');
  assert.ok(probedUrls.includes('https://cdn.example.com/v2.mp4'), '#35: video2 must probe its own v2.mp4 URL');

  console.log('   PASS');
}

async function testUiAppAuditAndFeatures() {
  console.log('4. Web UI (#2, #15, #16, #20, #25, #38, #42 + 4 features)...');
  const html = fs.readFileSync(path.join(ROOT, 'src/ui/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'src/ui/app.js'), 'utf8');

  const elementsById = new Map();
  const allElements = [];
  function mkEl(tag = 'div', id = '', attrs = {}) {
    const classes = new Set((attrs.class || '').split(/\s+/).filter(Boolean));
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      id,
      className: attrs.class || '',
      textContent: '',
      innerHTML: '',
      value: attrs.value || '',
      checked: Boolean(attrs.checked),
      disabled: false,
      options: [],
      style: {},
      dataset: { ...(attrs.dataset || {}) },
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (c, force) => {
          const add = force !== undefined ? Boolean(force) : !classes.has(c);
          if (add) classes.add(c); else classes.delete(c);
          return add;
        },
        contains: (c) => classes.has(c)
      },
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      dispatchEvent: (evObj) => {
        for (const fn of (listeners.get(evObj.type) || [])) fn(evObj);
      },
      click: () => el.dispatchEvent({ type: 'click', target: el, preventDefault: () => {}, stopPropagation: () => {} }),
      focus: () => {},
      appendChild: (c) => c,
      remove: () => {},
      setAttribute: () => {},
      closest: () => null,
      querySelector: (sel) => (sel.startsWith('#') ? elementsById.get(sel.slice(1)) : null) || mkEl(),
      querySelectorAll: (sel) => mockDoc.querySelectorAll(sel),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 56 })
    };
    if (id) elementsById.set(id, el);
    allElements.push(el);
    return el;
  }

  for (const tagMatch of html.matchAll(/<([a-zA-Z0-9]+)\b([^>]*)>/g)) {
    const tag = tagMatch[1];
    const attrStr = tagMatch[2];
    const idM = attrStr.match(/\bid="([^"]+)"/);
    const clsM = attrStr.match(/\bclass="([^"]+)"/);
    const valM = attrStr.match(/\bvalue="([^"]*)"/);
    const dataset = {};
    for (const dm of attrStr.matchAll(/\bdata-([a-z0-9-]+)="([^"]*)"/g)) {
      dataset[dm[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = dm[2];
    }
    mkEl(tag, idM ? idM[1] : '', { class: clsM ? clsM[1] : '', value: valM ? valM[1] : '', checked: /\bchecked\b/.test(attrStr), dataset });
  }

  const docListeners = new Map();
  const toasts = [];
  const mockDoc = {
    activeElement: null,
    title: 'Siphra',
    documentElement: { lang: 'tr' },
    createElement: (t) => {
      const node = mkEl(t);
      if (t === 'div') {
        Object.defineProperty(node, 'innerHTML', {
          set(v) { this._ih = v; if (String(this.className || '').includes('toast')) toasts.push({ cls: this.className, html: v }); },
          get() { return this._ih || ''; }
        });
      }
      return node;
    },
    createElementNS: (_n, t) => mkEl(t),
    addEventListener: (ev, fn) => {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
    querySelector: (sel) => (sel.startsWith('#') ? elementsById.get(sel.slice(1)) || mkEl('div', sel.slice(1)) : allElements[0]),
    querySelectorAll: (sel) => {
      if (sel === '.nav-item[data-filter-type]') return allElements.filter((e) => e.dataset.filterType);
      if (sel === '[data-batch-tab]') return allElements.filter((e) => e.dataset.batchTab);
      if (sel === '[data-settings-tab]') return allElements.filter((e) => e.dataset.settingsTab);
      if (sel === '.modal-close') return allElements.filter((e) => e.classList.contains('modal-close'));
      if (sel === '.modal-backdrop') return allElements.filter((e) => e.classList.contains('modal-backdrop'));
      if (sel === '[data-i18n]') return allElements.filter((e) => e.dataset.i18n);
      if (sel === '[data-i18n-html]') return allElements.filter((e) => e.dataset.i18nHtml);
      if (sel === '[data-i18n-placeholder]') return allElements.filter((e) => e.dataset.i18nPlaceholder);
      if (sel === '[data-i18n-title]') return allElements.filter((e) => e.dataset.i18nTitle);
      if (sel === '[data-i18n-aria]') return allElements.filter((e) => e.dataset.i18nAria);
      return [];
    }
  };

  const wsUrls = [];
  const fetchCalls = [];
  let deleteFailMode = 'all';

  const sandbox = {
    window: { location: { protocol: 'http:', host: '127.0.0.1:45780', pathname: '/', search: '' }, innerWidth: 1280, innerHeight: 800, addEventListener: () => {}, history: { replaceState: () => {} } },
    document: mockDoc,
    localStorage: { getItem: () => null, setItem: () => {} },
    sessionStorage: { getItem: () => 'admin_tok_123', setItem: () => {}, removeItem: () => {} },
    navigator: { clipboard: { readText: async () => '', writeText: async () => {} } },
    Notification: { permission: 'default' },
    WebSocket: class MockWS {
      constructor(u, protos) {
        wsUrls.push({ url: u, protos });
        setTimeout(() => this.onopen?.(), 5);
      }
      close() {}
    },
    EventSource: class MockES { close() {} },
    fetch: async (u, init = {}) => {
      fetchCalls.push({ url: u, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
      if (u === '/api/auth/session') return { ok: true, status: 200, json: async () => ({ ok: true }) };
      if (u === '/api/downloads' && (!init.method || init.method === 'GET')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            downloads: [
              { id: 't1', filename: 'a.mp4', category: 'Video', status: 'queued', priority: 'normal', queueOrder: 1, url: 'https://x/a.mp4' },
              { id: 't2', filename: 'b.zip', category: 'Compressed', status: 'queued', priority: 'normal', queueOrder: 2, url: 'https://x/b.zip' }
            ],
            settings: {}
          })
        };
      }
      if (u === '/api/health') return { ok: true, status: 200, json: async () => ({ ok: true, product: 'VoltDM', protocolVersion: '1.0' }) };
      if (u === '/api/ext/sniffed') return { ok: true, status: 200, json: async () => ({ ok: true, streams: [] }) };
      if (u === '/api/downloads/resume-all') return { ok: true, status: 200, json: async () => ({ ok: true, resumedCount: 0, queuedCount: 2 }) };
      if (u === '/api/settings' && init.method === 'POST') {
        return { ok: false, status: 500, json: async () => ({ ok: false, error: 'Disk yazma hatası' }) };
      }
      if (u.startsWith('/api/downloads/t') && init.method === 'DELETE') {
        if (deleteFailMode === 'all') {
          return { ok: false, status: 500, json: async () => ({ ok: false, error: 'Silme başarısız' }) };
        }
      }
      if (u === '/api/batch/preview') {
        return { ok: true, status: 200, json: async () => ({ ok: true, urls: ['https://x/10-a.zip', 'https://x/10-b.zip', 'https://x/09-a.zip', 'https://x/09-b.zip'], invalidItems: [], truncated: false, maxItems: 500 }) };
      }
      if (u === '/api/links/grab') {
        return { ok: true, status: 200, json: async () => ({ ok: true, count: 1, links: [{ url: 'https://cdn.example.com/clip.mp4', filename: 'clip.mp4', extension: 'mp4', category: 'Video', domain: 'cdn.example.com' }] }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    URL,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    crypto: { randomUUID: () => 'batch-uuid-1' }
  };
  sandbox.window.document = mockDoc;

  vm.runInNewContext(appJs, sandbox, { filename: 'src/ui/app.js' });
  for (const fn of docListeners.get('DOMContentLoaded') || []) fn();
  await new Promise((r) => setTimeout(r, 40));

  // #2 WS auth via subprotocol & no ?token=
  assert.ok(!wsUrls[0].url.includes('?token='));
  assert.ok(wsUrls[0].protos.includes('voltdm-token.admin_tok_123'));

  // #42 Resume All with queued tasks (resumedCount: 0, queuedCount: 2)
  toasts.length = 0;
  elementsById.get('btn-resume-all').click();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(toasts.some((t) => t.html.includes('2 indirme başlatıldı')), '#42: resume-all should show queuedCount when resumedCount is 0');

  // #25 Wildcard multi-range + descending
  const pat = elementsById.get('batch-pattern-input');
  pat.value = 'https://x/[10-09]-[a-b].zip';
  pat.dispatchEvent({ type: 'input', target: pat });
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(elementsById.get('pattern-count').textContent, '4');

  // #15 Filter change clears hidden selection from bulk bar
  const selectAllCb = elementsById.get('select-all-checkbox');
  selectAllCb.checked = true;
  selectAllCb.dispatchEvent({ type: 'change', target: selectAllCb });
  assert.strictEqual(elementsById.get('bulk-actions-bar').classList.contains('hidden'), false);
  const completedNav = allElements.find((e) => e.dataset.filterType === 'status' && e.dataset.filterValue === 'completed');
  completedNav.click();
  assert.strictEqual(elementsById.get('bulk-actions-bar').classList.contains('hidden'), true, '#15: switching filter must clear hidden selections');

  // #16 Settings save failure keeps modal open & shows error toast
  toasts.length = 0;
  elementsById.get('modal-settings').classList.remove('hidden');
  elementsById.get('btn-save-settings').click();
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(elementsById.get('modal-settings').classList.contains('hidden'), false);
  assert.ok(toasts.some((t) => t.cls.includes('error') && t.html.includes('Disk yazma hatası')));

  console.log('   PASS');
}

async function testInstagramVideoDetection() {
  console.log('5. Instagram video detection (Reels/Post/Stories, fbcdn/cdninstagram, blob fallback, Chromium + Firefox/Zen)...');

  const encodeEfg = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  const videoEfg = encodeEfg({ vencode_tag: 'dash_h264-basic-gen2_720p' });
  const audioEfg = encodeEfg({ vencode_tag: 'dash_ln_heaac_vbr3_audio' });

  for (const bgRel of ['extensions/chromium/background.js', 'extensions/firefox-zen/background.js']) {
    const bgSrc = fs.readFileSync(path.join(ROOT, bgRel), 'utf8');
    const listeners = {};
    const tabMessages = [];
    const chrome = {
      runtime: {
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} },
        onMessage: { addListener: (fn) => { listeners.onMessage = fn; } }
      },
      action: {
        setBadgeText: () => Promise.resolve(),
        setBadgeBackgroundColor: () => Promise.resolve()
      },
      storage: {
        local: {
          get: async () => ({ siphraSettings: { autoCapture: true, minSizeKb: 100 }, voltdmExtensionToken: 'tok_ig' }),
          set: async () => {}
        },
        session: {
          get: async () => ({}),
          set: async () => {},
          remove: async () => {}
        }
      },
      webRequest: {
        OnBeforeSendHeadersOptions: { EXTRA_HEADERS: 'extraHeaders' },
        OnHeadersReceivedOptions: { EXTRA_HEADERS: 'extraHeaders' },
        onBeforeSendHeaders: { addListener: (fn) => { listeners.onBeforeSendHeaders = fn; } },
        onHeadersReceived: { addListener: (fn) => { listeners.onHeadersReceived = fn; } }
      },
      tabs: {
        get: async (id) => ({ id, url: 'https://www.instagram.com/reels/AAA111/', title: 'Instagram', cookieStoreId: 'default' }),
        query: async () => [],
        sendMessage: (tabId, msg, cb) => {
          tabMessages.push({ tabId, msg });
          if (typeof cb === 'function') cb();
        },
        onRemoved: { addListener: (fn) => { listeners.onTabRemoved = fn; } },
        onUpdated: { addListener: (fn) => { listeners.onTabUpdated = fn; } }
      },
      cookies: {
        getAllCookieStores: async () => [{ id: 'default', tabIds: [42] }],
        getAll: async () => []
      },
      downloads: { onCreated: { addListener: () => {} } },
      contextMenus: { removeAll: async () => {}, create: () => {}, onClicked: { addListener: () => {} } }
    };

    const sandbox = {
      chrome,
      navigator: { userAgent: 'Siphra-Test-UA' },
      URL,
      URLSearchParams,
      AbortController,
      setTimeout,
      clearTimeout,
      atob: (s) => Buffer.from(s, 'base64').toString('binary'),
      crypto: { randomUUID: () => 'uuid-ig-' + Math.random().toString(36).slice(2, 8) },
      fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })
    };
    vm.runInNewContext(bgSrc, sandbox);

    const sendMsg = (msg) => new Promise((resolve) => {
      listeners.onMessage(msg, { tab: { id: 42, url: 'https://www.instagram.com/reels/AAA111/', cookieStoreId: 'default' }, frameId: 0 }, resolve);
    });

    // 5a. Small (<100KB) Meta byte-range video chunks must be captured, stripped of bytestart/byteend, and deduped
    const baseReelUrl = `https://scontent-ist1-1.cdninstagram.com/o1/v/t16/f2/m86/AQP_reel.mp4?efg=${videoEfg}&oh=abc123&oe=6789`;
    await listeners.onHeadersReceived({
      requestId: 'ig_chunk_1',
      url: `${baseReelUrl}&bytestart=0&byteend=65535`,
      tabId: 42,
      frameId: 0,
      statusCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'video/mp4' },
        { name: 'Content-Length', value: '65536' }
      ]
    });
    await listeners.onHeadersReceived({
      requestId: 'ig_chunk_2',
      url: `${baseReelUrl}&bytestart=65536&byteend=131071`,
      tabId: 42,
      frameId: 0,
      statusCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'video/mp4' },
        { name: 'Content-Length', value: '65536' }
      ]
    });

    // 5b. Extensionless fbcdn.net application/octet-stream with efg video tag must be captured
    const fbcdnUrl = `https://video-ist1-1.xx.fbcdn.net/v/t42.1790-2/media_stream?efg=${videoEfg}&bytestart=0&byteend=50000`;
    await listeners.onHeadersReceived({
      requestId: 'ig_fbcdn_1',
      url: fbcdnUrl,
      tabId: 42,
      frameId: 0,
      statusCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'application/octet-stream' },
        { name: 'Content-Length', value: '50001' }
      ]
    });

    // 5c. Meta DASH audio track arriving as video/mp4 must be classified as audio and NOT displace video from index 0
    const audioUrl = `https://scontent-ist1-1.cdninstagram.com/o1/v/t16/f2/m86/AQP_audio.mp4?efg=${audioEfg}&bytestart=0&byteend=40000`;
    await listeners.onHeadersReceived({
      requestId: 'ig_audio_1',
      url: audioUrl,
      tabId: 42,
      frameId: 0,
      statusCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'video/mp4' },
        { name: 'Content-Length', value: '40001' }
      ]
    });

    // 5d. Instagram photo/thumbnail (image/jpeg or /v/t51.2885-15/ photo path) must NOT be captured
    await listeners.onHeadersReceived({
      requestId: 'ig_photo_1',
      url: 'https://scontent-ist1-1.cdninstagram.com/v/t51.2885-15/123456_n.jpg',
      tabId: 42,
      frameId: 0,
      statusCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'image/jpeg' },
        { name: 'Content-Length', value: '250000' }
      ]
    });
    await listeners.onHeadersReceived({
      requestId: 'ig_photo_2',
      url: 'https://scontent-ist1-1.cdninstagram.com/v/t51.2885-15/123456_photo',
      tabId: 42,
      frameId: 0,
      statusCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'application/octet-stream' },
        { name: 'Content-Length', value: '250000' }
      ]
    });

    const sniffed = await sendMsg({ type: 'SIPHRA_GET_SNIFFED', tabId: 42, pageUrl: 'https://www.instagram.com/reels/AAA111/' });
    assert.strictEqual(sniffed.ok, true);
    assert.strictEqual(sniffed.isYtdlpSite, true);
    assert.strictEqual(sniffed.streams.length, 3, `${bgRel}: expected 3 deduped streams (2 video + 1 audio), got ${sniffed.streams.length}`);
    assert.ok(sniffed.streams.every((s) => !s.url.includes('bytestart=') && !s.url.includes('byteend=')), `${bgRel}: bytestart/byteend must be stripped`);
    assert.strictEqual(sniffed.streams[0].streamType, 'video', `${bgRel}: video stream must stay ahead of audio`);
    assert.strictEqual(sniffed.streams[0].qualityHint, '720p', `${bgRel}: efg quality hint must be parsed`);
    assert.strictEqual(sniffed.streams[2].streamType, 'audio', `${bgRel}: DASH audio must be classified as audio`);
    assert.strictEqual(sniffed.streams[0].size, null, `${bgRel}: chunk Content-Length must not be reported as full file size`);

    // 5e. Same-site Instagram SPA scroll (/reels/AAA111/ -> /reels/BBB222/) must retain preloaded streams; cross-site must clear
    await listeners.onTabUpdated(42, { url: 'https://www.instagram.com/reels/BBB222/' }, { id: 42, url: 'https://www.instagram.com/reels/BBB222/' });
    const afterSpa = await sendMsg({ type: 'SIPHRA_GET_SNIFFED', tabId: 42, pageUrl: 'https://www.instagram.com/reels/BBB222/' });
    assert.strictEqual(afterSpa.streams.length, 3, `${bgRel}: Instagram SPA navigation must keep recently buffered streams`);

    await listeners.onTabUpdated(42, { url: 'https://example.com/other' }, { id: 42, url: 'https://example.com/other' });
    const afterLeave = await sendMsg({ type: 'SIPHRA_GET_SNIFFED', tabId: 42, pageUrl: 'https://example.com/other' });
    assert.strictEqual(afterLeave.streams.length, 0, `${bgRel}: leaving Instagram must clear tab streams`);
  }

  // 5f. Content-overlay on Instagram Home Feed with blob: <video> + /reel/ permalink + fallback presets (both Chromium & Firefox/Zen)
  for (const coRel of ['extensions/chromium/content-overlay.js', 'extensions/firefox-zen/content-overlay.js']) {
    const coSrc = fs.readFileSync(path.join(ROOT, coRel), 'utf8');
    const runtimeMessages = [];

    function mkNode(tag = 'div') {
      const cls = new Set();
      const listeners = new Map();
      const children = [];
      const el = {
        tagName: tag.toUpperCase(),
        nodeName: tag.toUpperCase(),
        isConnected: true,
        style: { setProperty: () => {} },
        dataset: {},
        children,
        className: '',
        textContent: '',
        classList: {
          add: (...c) => c.forEach((x) => cls.add(x)),
          remove: (...c) => c.forEach((x) => cls.delete(x)),
          toggle: (c, f) => (f === undefined ? (cls.has(c) ? (cls.delete(c), false) : (cls.add(c), true)) : (f ? (cls.add(c), true) : (cls.delete(c), false))),
          contains: (c) => cls.has(c)
        },
        appendChild: (c) => { children.push(c); return c; },
        append: (...args) => { for (const c of args) if (c && typeof c === 'object') children.push(c); },
        insertBefore: (c) => { if (!children.includes(c)) children.push(c); return c; },
        remove: () => {},
        attachShadow: () => ({ appendChild: (c) => children.push(c), activeElement: null }),
        setAttribute: () => {},
        getAttribute: () => '',
        addEventListener: (ev, fn) => {
          if (!listeners.has(ev)) listeners.set(ev, []);
          listeners.get(ev).push(fn);
        },
        click: () => {
          if (typeof el.onclick === 'function') el.onclick({ stopPropagation: () => {}, preventDefault: () => {} });
          for (const fn of (listeners.get('click') || [])) fn({ stopPropagation: () => {}, preventDefault: () => {} });
        },
        querySelectorAll: () => [],
        closest: () => null,
        contains: () => false,
        getBoundingClientRect: () => ({ left: 20, top: 20, right: 420, bottom: 720, width: 400, height: 700 })
      };
      return el;
    }

    const reelLink = { href: 'https://www.instagram.com/reel/CxYz123/?igsh=tracker', getAttribute: () => '/reel/CxYz123/?igsh=tracker' };
    const article = mkNode('article');
    article.querySelectorAll = (sel) => (sel.includes('/reel/') ? [reelLink] : []);

    const blobVideo = mkNode('video');
    blobVideo.currentSrc = 'blob:https://www.instagram.com/550e8400-e29b-41d4-a716-446655440000';
    blobVideo.src = 'blob:https://www.instagram.com/550e8400-e29b-41d4-a716-446655440000';
    blobVideo.readyState = 2;
    blobVideo.closest = (sel) => (sel.includes('article') ? article : null);

    const mockDoc = {
      title: 'Instagram',
      documentElement: mkNode('html'),
      body: mkNode('body'),
      readyState: 'complete',
      createElement: (t) => mkNode(t),
      createElementNS: (_n, t) => mkNode(t),
      querySelector: (s) => (s === 'video' ? blobVideo : null),
      querySelectorAll: (s) => (s === 'video' ? [blobVideo] : []),
      getElementById: () => null,
      contains: () => true,
      addEventListener: () => {}
    };

    const sandbox = {
      location: { href: 'https://www.instagram.com/', origin: 'https://www.instagram.com', hostname: 'www.instagram.com', pathname: '/', protocol: 'https:', port: '' },
      document: mockDoc,
      window: null,
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener: () => {},
      requestAnimationFrame: (fn) => setTimeout(fn, 0),
      navigator: { userAgent: 'Test' },
      chrome: {
        runtime: {
          onMessage: { addListener: () => {} },
          sendMessage: (msg, cb) => {
            runtimeMessages.push(msg);
            if (msg.type === 'SIPHRA_GET_OVERLAY_PREFS') {
              cb({ ok: true, language: 'tr', excluded: false, position: null });
            } else if (msg.type === 'SIPHRA_GET_SNIFFED') {
              cb({ ok: true, online: true, language: 'tr', streams: [] });
            } else if (msg.type === 'SIPHRA_PROBE') {
              cb({ ok: false, error: 'login required' });
            } else {
              cb({ ok: true });
            }
          }
        }
      },
      URL,
      setTimeout,
      clearTimeout,
      setInterval: () => 1,
      clearInterval: () => {},
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      MutationObserver: class { observe() {} },
      ResizeObserver: class { observe() {} unobserve() {} }
    };
    sandbox.window = sandbox;

    vm.runInNewContext(coSrc, sandbox);
    await new Promise((r) => setTimeout(r, 120));

    const probes = runtimeMessages.filter((m) => m.type === 'SIPHRA_PROBE');
    assert.ok(probes.length > 0, `${coRel}: Instagram blob <video> must trigger probe for resolved reel URL`);
    assert.ok(probes.every((m) => !String(m.url || '').startsWith('blob:')), `${coRel}: must never probe blob: URL`);
    assert.strictEqual(probes[0].url, 'https://www.instagram.com/reel/CxYz123/', `${coRel}: must resolve clean /reel/<id>/ URL from feed card`);
  }

  console.log('   PASS');
}

async function testUiSortAndNewestFirst() {
  console.log('6. Web UI default newest-first & sortable table headers (SIZE/FILE NAME/SPEED, unknowns, keyboard, reset)...');
  const html = fs.readFileSync(path.join(ROOT, 'src/ui/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'src/ui/app.js'), 'utf8');

  const elementsById = new Map();
  const allElements = [];
  let tbodyHtml = '';

  function mkEl(tag = 'div', id = '', attrs = {}) {
    const classes = new Set((attrs.class || '').split(/\s+/).filter(Boolean));
    const listeners = new Map();
    const attrMap = new Map();
    const indicatorEl = tag === 'th' ? { textContent: '' } : null;
    const el = {
      tagName: tag.toUpperCase(),
      id,
      className: attrs.class || '',
      textContent: '',
      value: attrs.value || '',
      checked: Boolean(attrs.checked),
      disabled: false,
      options: [],
      style: {},
      dataset: { ...(attrs.dataset || {}) },
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (c, force) => {
          const add = force !== undefined ? Boolean(force) : !classes.has(c);
          if (add) classes.add(c); else classes.delete(c);
          return add;
        },
        contains: (c) => classes.has(c)
      },
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      dispatchEvent: (evObj) => {
        for (const fn of (listeners.get(evObj.type) || [])) fn(evObj);
      },
      click: () => el.dispatchEvent({ type: 'click', target: el, preventDefault: () => {}, stopPropagation: () => {} }),
      focus: () => {},
      appendChild: (c) => c,
      remove: () => {},
      setAttribute: (k, v) => attrMap.set(k, String(v)),
      getAttribute: (k) => attrMap.get(k) ?? '',
      closest: () => null,
      querySelector: (sel) => {
        if (sel === '.sort-indicator' && indicatorEl) return indicatorEl;
        return (sel.startsWith('#') ? elementsById.get(sel.slice(1)) : null) || mkEl();
      },
      querySelectorAll: (sel) => (sel === 'tr[data-id]' ? [] : mockDoc.querySelectorAll(sel)),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 56 }),
      _indicator: indicatorEl
    };
    if (id === 'downloads-tbody') {
      Object.defineProperty(el, 'innerHTML', {
        set(v) { tbodyHtml = String(v || ''); },
        get() { return tbodyHtml; }
      });
    } else {
      el.innerHTML = '';
    }
    if (id) elementsById.set(id, el);
    allElements.push(el);
    return el;
  }

  for (const tagMatch of html.matchAll(/<([a-zA-Z0-9]+)\b([^>]*)>/g)) {
    const tag = tagMatch[1];
    const attrStr = tagMatch[2];
    const idM = attrStr.match(/\bid="([^"]+)"/);
    const clsM = attrStr.match(/\bclass="([^"]+)"/);
    const valM = attrStr.match(/\bvalue="([^"]*)"/);
    const dataset = {};
    for (const dm of attrStr.matchAll(/\bdata-([a-z0-9-]+)="([^"]*)"/g)) {
      dataset[dm[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = dm[2];
    }
    mkEl(tag, idM ? idM[1] : '', { class: clsM ? clsM[1] : '', value: valM ? valM[1] : '', checked: /\bchecked\b/.test(attrStr), dataset });
  }

  const docListeners = new Map();
  const mockDoc = {
    activeElement: null,
    title: 'Siphra',
    documentElement: { lang: 'tr' },
    createElement: (t) => mkEl(t),
    createElementNS: (_n, t) => mkEl(t),
    addEventListener: (ev, fn) => {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
    querySelector: (sel) => (sel.startsWith('#') ? elementsById.get(sel.slice(1)) || mkEl('div', sel.slice(1)) : allElements[0]),
    querySelectorAll: (sel) => {
      if (sel === 'th[data-sort-key]') return allElements.filter((e) => e.tagName === 'TH' && e.dataset.sortKey);
      if (sel === '.nav-item[data-filter-type]') return allElements.filter((e) => e.dataset.filterType);
      if (sel === '[data-batch-tab]') return allElements.filter((e) => e.dataset.batchTab);
      if (sel === '[data-settings-tab]') return allElements.filter((e) => e.dataset.settingsTab);
      if (sel === '.modal-close') return allElements.filter((e) => e.classList.contains('modal-close'));
      if (sel === '.modal-backdrop') return allElements.filter((e) => e.classList.contains('modal-backdrop'));
      if (sel === '[data-i18n]') return allElements.filter((e) => e.dataset.i18n);
      if (sel === '[data-i18n-html]') return allElements.filter((e) => e.dataset.i18nHtml);
      if (sel === '[data-i18n-placeholder]') return allElements.filter((e) => e.dataset.i18nPlaceholder);
      if (sel === '[data-i18n-title]') return allElements.filter((e) => e.dataset.i18nTitle);
      if (sel === '[data-i18n-aria]') return allElements.filter((e) => e.dataset.i18nAria);
      return [];
    }
  };

  const fixtures = [
    { id: 'd_old', filename: 'zebra.mp4', category: 'Video', status: 'completed', priority: 'high', queueOrder: 1, createdAt: 1000, totalBytes: 5000, progress: 100, speedBps: 0, url: 'https://x/z.mp4' },
    { id: 'd_mid', filename: 'alpha.zip', category: 'Compressed', status: 'downloading', priority: 'normal', queueOrder: 2, createdAt: 2000, totalBytes: 20000, downloadedBytes: 10000, progress: 50, speedBps: 250000, etaSeconds: 30, url: 'https://x/a.zip' },
    { id: 'd_unk', filename: 'mid.mkv', category: 'Video', status: 'queued', priority: 'normal', queueOrder: 3, createdAt: 3000, totalBytes: 0, downloadedBytes: 0, progress: 0, speedBps: 0, url: 'https://x/m.mkv' },
    { id: 'd_new', filename: 'beta.mp4', category: 'Video', status: 'downloading', priority: 'low', queueOrder: 4, createdAt: 4000, totalBytes: 10000, downloadedBytes: 2000, progress: 20, speedBps: 900000, etaSeconds: 10, url: 'https://x/b.mp4' }
  ];

  const sandbox = {
    window: { location: { protocol: 'http:', host: '127.0.0.1:45780', pathname: '/', search: '' }, innerWidth: 1280, innerHeight: 800, addEventListener: () => {}, history: { replaceState: () => {} } },
    document: mockDoc,
    localStorage: { getItem: () => null, setItem: () => {} },
    sessionStorage: { getItem: () => 'admin_tok_123', setItem: () => {}, removeItem: () => {} },
    navigator: { clipboard: { readText: async () => '', writeText: async () => {} } },
    Notification: { permission: 'default' },
    WebSocket: class MockWS { constructor() {} close() {} },
    EventSource: class MockES { close() {} },
    fetch: async (u, init = {}) => {
      if (u === '/api/auth/session') return { ok: true, status: 200, json: async () => ({ ok: true }) };
      if (u === '/api/downloads' && (!init.method || init.method === 'GET')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, downloads: fixtures, settings: {} }) };
      }
      if (u === '/api/health') return { ok: true, status: 200, json: async () => ({ ok: true, product: 'Siphra', protocolVersion: '1.0' }) };
      if (u === '/api/ext/sniffed') return { ok: true, status: 200, json: async () => ({ ok: true, streams: [] }) };
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    URL,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    crypto: { randomUUID: () => 'sort-uuid-1' }
  };
  sandbox.window.document = mockDoc;

  vm.runInNewContext(appJs, sandbox, { filename: 'src/ui/app.js' });
  for (const fn of docListeners.get('DOMContentLoaded') || []) fn();
  await new Promise((r) => setTimeout(r, 40));

  const getRowIds = () => [...tbodyHtml.matchAll(/<tr\b[^>]*\bdata-id="([^"]+)"/g)].map((m) => m[1]);
  const sortHeaders = mockDoc.querySelectorAll('th[data-sort-key]');
  assert.strictEqual(sortHeaders.length, 6, 'Expected 6 sortable headers (filename, size, progress, speed, eta, category)');
  const byKey = Object.fromEntries(sortHeaders.map((th) => [th.dataset.sortKey, th]));

  // Default order: newest createdAt first regardless of priority/queueOrder ascending
  assert.deepStrictEqual(getRowIds(), ['d_new', 'd_unk', 'd_mid', 'd_old'], 'Default order must be newest-first');

  // SIZE: 1st click = desc (largest first, unknown at bottom)
  byKey.size.click();
  assert.deepStrictEqual(getRowIds(), ['d_mid', 'd_new', 'd_old', 'd_unk'], 'SIZE 1st click must sort descending with unknown at bottom');
  assert.strictEqual(byKey.size.getAttribute('aria-sort'), 'descending');
  assert.strictEqual(byKey.size._indicator.textContent, '\u25BC');

  // SIZE: 2nd click = asc (smallest first, unknown STILL at bottom)
  byKey.size.click();
  assert.deepStrictEqual(getRowIds(), ['d_old', 'd_new', 'd_mid', 'd_unk'], 'SIZE 2nd click must sort ascending with unknown at bottom');
  assert.strictEqual(byKey.size.getAttribute('aria-sort'), 'ascending');
  assert.strictEqual(byKey.size._indicator.textContent, '\u25B2');

  // SIZE: 3rd click = reset to default newest-first
  byKey.size.click();
  assert.deepStrictEqual(getRowIds(), ['d_new', 'd_unk', 'd_mid', 'd_old'], 'SIZE 3rd click must reset to default newest-first');
  assert.strictEqual(byKey.size.getAttribute('aria-sort'), 'none');
  assert.strictEqual(byKey.size._indicator.textContent, '');

  // FILE NAME: 1st click = asc (A->Z), 2nd click = desc (Z->A), 3rd click = reset
  byKey.filename.click();
  assert.deepStrictEqual(getRowIds(), ['d_mid', 'd_new', 'd_unk', 'd_old'], 'FILE NAME 1st click must sort A->Z');
  assert.strictEqual(byKey.filename.getAttribute('aria-sort'), 'ascending');
  byKey.filename.click();
  assert.deepStrictEqual(getRowIds(), ['d_old', 'd_unk', 'd_new', 'd_mid'], 'FILE NAME 2nd click must sort Z->A');
  assert.strictEqual(byKey.filename.getAttribute('aria-sort'), 'descending');
  byKey.filename.click();
  assert.deepStrictEqual(getRowIds(), ['d_new', 'd_unk', 'd_mid', 'd_old'], 'FILE NAME 3rd click must reset to newest-first');

  // Keyboard Enter on SPEED: active speeds desc first, idle '-' rows at bottom
  byKey.speed.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault: () => {} });
  assert.deepStrictEqual(getRowIds(), ['d_new', 'd_mid', 'd_unk', 'd_old'], 'SPEED Enter must sort active speeds desc with idle at bottom');
  assert.strictEqual(byKey.speed.getAttribute('aria-sort'), 'descending');

  console.log('   PASS');
}

(async () => {
  testStaticAndArchiveParity();
  await testBackgroundIsolationAndResilience();
  await testContentOverlayMultiPlayerAndPrivateNet();
  await testUiAppAuditAndFeatures();
  await testInstagramVideoDetection();
  await testUiSortAndNewestFirst();
  console.log('ALL EXTENSIONS & UI AUDIT TESTS PASSED!');
})().catch((err) => {
  console.error('AUDIT TEST FAILED:', err);
  process.exit(1);
});
