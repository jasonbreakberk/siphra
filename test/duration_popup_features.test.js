'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { DownloadStore } = require('../src/engine/store');
const { startServer } = require('../src/server');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'siphra-duration-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

function fixture(t, records = []) {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'downloads.json'), JSON.stringify(records));
  const store = new DownloadStore(dir).init();
  t.after(() => {
    store.flushSync();
    store.releaseLock();
  });
  return store;
}

function timing({ startedAt, activeStartedAt, elapsedMs, durationMs }) {
  return { startedAt, activeStartedAt, elapsedMs, durationMs };
}
const defaults = { startedAt: null, activeStartedAt: null, elapsedMs: 0, durationMs: null };

test('normalize missing, invalid, zero and numeric timing fields', t => {
  const store = fixture(t);
  const normalize = raw => timing(store._normalizeTaskRecord(raw));
  assert.deepEqual(normalize({}), defaults);
  assert.deepEqual(normalize({ startedAt: 0, activeStartedAt: -1, elapsedMs: -2, durationMs: -3 }), defaults);
  assert.deepEqual(normalize({ startedAt: Infinity, activeStartedAt: NaN, elapsedMs: 'bad', durationMs: Infinity }), defaults);
  assert.deepEqual(normalize({ startedAt: '1', activeStartedAt: '2', elapsedMs: '3', durationMs: 0 }),
    { startedAt: 1, activeStartedAt: 2, elapsedMs: 3, durationMs: 0 });
});

test('only active windows count toward completion time', t => {
  const store = fixture(t, [{ id: 'a', status: 'queued' }]);
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const transition = status => store.updateDownload('a', { status });
  assert.equal(transition('downloading').activeStartedAt, 1000);
  now = 3000;
  assert.deepEqual(timing(transition('paused')), { ...defaults, startedAt: 1000, elapsedMs: 2000 });
  now = 13000;
  assert.equal(transition('downloading').activeStartedAt, 13000);
  now = 14000;
  assert.equal(transition('verifying').activeStartedAt, 13000);
  now = 16000;
  const done = transition('completed');
  assert.equal(done.completedAt, now);
  assert.deepEqual(timing(done), { startedAt: 1000, activeStartedAt: null, elapsedMs: 5000, durationMs: 5000 });
});

test('startup recovers only through the last persisted update', t => {
  const store = fixture(t, [
    { id: 'a', status: 'downloading', activeStartedAt: 3000, updatedAt: 7000, elapsedMs: 500 },
    { id: 'b', status: 'downloading', activeStartedAt: 3000, elapsedMs: 500 },
    { id: 'c', status: 'downloading', activeStartedAt: 3000, updatedAt: 'invalid', elapsedMs: 500 }
  ]);
  const taskA = store.getDownload('a');
  assert.equal(taskA.status, 'paused');
  assert.equal(taskA.elapsedMs, 4500);
  assert.equal(taskA.activeStartedAt, null);
  for (const id of ['b', 'c']) {
    const task = store.getDownload(id);
    assert.equal(task.status, 'paused');
    assert.equal(task.elapsedMs, 500);
    assert.equal(task.activeStartedAt, null);
  }
});

async function localServer(t) {
  const dataDir = tempDir(t);
  const server = await startServer({ port: 0, dataDir, apiToken: 'test-duration-admin', httpDownloader: {}, mediaEngine: {} });
  t.after(() => server.close());
  server.store.updateSettings({ baseDownloadDir: dataDir });
  return server;
}

test('POST retry clears all timing fields even when leaving an active status', async t => {
  const { store, url } = await localServer(t);
  t.mock.method(store, 'scheduleQueue', () => {});
  const { id } = store.createDownload({ url: 'https://example.org/file.zip', autoStart: false });
  store.updateDownload(id, { status: 'downloading', startedAt: 1, activeStartedAt: 2, elapsedMs: 3, durationMs: 4, completedAt: 5 });
  const response = await fetch(url + '/api/downloads/' + id + '/retry', {
    method: 'POST', headers: { 'X-Siphra-Token': 'test-duration-admin' }
  });
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  for (const task of [result.download, store.getDownload(id)]) {
    assert.deepEqual(timing(task), defaults);
    assert.equal(task.completedAt, null);
  }
});

test('popup entry serves the UI with an admin session and reuses valid cookie with X-Siphra-Token', async t => {
  const { url } = await localServer(t);
  const response = await fetch(url + '/?popup=confirm');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.match(await response.text(), /id="confirmDownloadModal"/);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  assert.match(cookie, /^siphra_session=.+/);
  const pending = await fetch(url + '/api/pending-downloads', { headers: { cookie } });
  assert.equal(pending.status, 200);
  await pending.json();

  // Repeated popup navigation with both X-Siphra-Token (WebView2 header) and valid admin cookie must not mint a new session.
  const second = await fetch(url + '/?popup=confirm', {
    headers: { cookie, 'X-Siphra-Token': 'test-duration-admin' }
  });
  assert.equal(second.status, 200);
  assert.equal(second.headers.get('set-cookie'), null);
  await second.text();

  // Stale/unknown cookie with X-Siphra-Token still receives a fresh admin session cookie.
  const stale = await fetch(url + '/?popup=confirm', {
    headers: { cookie: 'siphra_session=invalid-sid', 'X-Siphra-Token': 'test-duration-admin' }
  });
  assert.equal(stale.status, 200);
  assert.match(stale.headers.get('set-cookie') || '', /^siphra_session=.+/);
  await stale.text();
});

const app = fs.readFileSync(path.join(__dirname, '../src/ui/app.js'), 'utf8');
function section(start, end) {
  const from = app.indexOf(start);
  const to = app.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return app.slice(from, to);
}
const ui = vm.runInNewContext(
  section('const I18N =', 'const VALID_ACCENT_THEMES') +
  section('function t(key', 'function renderAppUpdate') +
  section('function getCompletedDurationMs', 'function formatDuration(') +
  section('function isActiveStatus', 'function extractHost') +
  section('function getSortMetricValue', 'function toggleColumnSort') +
  '\n({ state, getCompletedDurationMs, formatElapsedDuration, getSortMetricValue, getTimeCellData })', { state: {} });

test('completed duration prefers recorded values then valid legacy timestamps', () => {
  const duration = ui.getCompletedDurationMs;
  const task = { status: 'completed', completedAt: 10000, createdAt: 1000, startedAt: 2000, elapsedMs: 5000 };
  assert.equal(duration({ ...task, durationMs: 0 }), 0);
  assert.equal(duration({ ...task, durationMs: '' }), 5000);
  assert.equal(duration({ ...task, durationMs: '2300' }), 2300);
  assert.equal(duration({ ...task, durationMs: null }), 5000);
  assert.equal(duration({ ...task, elapsedMs: 0 }), 8000);
  assert.equal(duration({ ...task, elapsedMs: 0, startedAt: null }), 9000);
  assert.equal(duration({ ...task, status: 'paused' }), null);
  assert.equal(duration({ status: 'completed' }), null);
});

test('localized duration and time cell titles', () => {
  const values = [0, 45000, 60000, 125000, 3600000, 5400000, 59600, null, -1, ''];
  for (const [lang, expected] of Object.entries({
    tr: ['< 1 sn', '45 sn', '1 dk', '2 dk 5 sn', '1 sa', '1 sa 30 dk', '1 dk', '-', '-', '-'],
    en: ['< 1s', '45s', '1m', '2m 5s', '1h', '1h 30m', '1m', '-', '-', '-']
  })) {
    ui.state.lang = lang;
    assert.deepEqual(values.map(ui.formatElapsedDuration), expected);
    const cell = ui.getTimeCellData({ status: 'completed', durationMs: 125000 });
    assert.equal(cell.isDuration, true);
    assert.equal(cell.title, (lang === 'tr' ? 'İndirme süresi: ' : 'Download time: ') + expected[3]);
  }
});

test('time sorts active estimates and completed durations in seconds', () => {
  const metric = task => ui.getSortMetricValue(task, 'eta');
  assert.equal(metric({ status: 'downloading', etaSeconds: 9 }), 9);
  assert.equal(metric({ status: 'downloading', etaSeconds: -1 }), null);
  assert.equal(metric({ status: 'completed', durationMs: 2500 }), 2.5);
  assert.equal(metric({ status: 'paused', etaSeconds: 9 }), null);
});

function popup(search) {
  const messages = [];
  const elements = new Map();
  function $(id) {
    if (!elements.has(id)) elements.set(id, {
      id, hidden: true, focus() {}, replaceChildren() {}, setAttribute() {},
      classList: { toggle() {}, remove() { elements.get(id).hidden = false; } }
    });
    return elements.get(id);
  }
  const context = {
    window: { location: { search }, chrome: { webview: { postMessage: msg => messages.push({ ...msg }) } } },
    URLSearchParams, document: {}, $, $$: () => [], Option: class {}, t: key => key,
    closeModal: id => { $(id).hidden = true; }, categoryList: () => [],
    apiFetch: async () => ({ items: context.items })
  };
  const sync = vm.runInNewContext(
    section('const isConfirmPopupMode', 'const API_BASE') +
    section('let pendingConfirmQueue', 'function updatePendingFolder') + '\nsyncPendingDownloads', context);
  return { messages, modal: $('#confirmDownloadModal'), async update(items) {
    context.items = items;
    await sync();
  } };
}

test('standalone popup reports empty on first sync and ready until resolved', async () => {
  const { update, modal, messages } = popup('?popup=confirm');
  await update([]);
  assert.deepEqual(messages, [{ type: 'confirmPopupEmpty' }]);
  await update([{ id: 'a', filename: 'file.zip' }]);
  assert.equal(modal.hidden, false);
  assert.deepEqual(messages[1], { type: 'confirmPopupReady' });
  await update([]);
  assert.equal(modal.hidden, true);
  assert.deepEqual(messages[2], { type: 'confirmPopupEmpty' });
});

test('main WebView delegates a pre-existing item once across repeated snapshots', async () => {
  const { update, modal, messages } = popup('');
  await update([{ id: 'a' }]);
  await update([{ id: 'a' }]);
  assert.equal(modal.hidden, true);
  assert.deepEqual(messages, [{ type: 'openConfirmPopup', id: 'a' }]);
});

test('popup Escape ignores early press before initial sync and closes only when synced empty', async () => {
  const messages = [];
  let keydownHandler = null;
  let resolveFetch = null;
  const elements = new Map();
  function $(id) {
    if (!elements.has(id)) elements.set(id, {
      id, hidden: true, focus() {}, replaceChildren() {}, setAttribute() {},
      classList: { toggle() {}, remove() { elements.get(id).hidden = false; } }
    });
    return elements.get(id);
  }
  const keydownCode = section("    document.addEventListener('keydown', (e) => {", '      const obOverlay =');
  const context = {
    window: { location: { search: '?popup=confirm' }, chrome: { webview: { postMessage: msg => messages.push({ ...msg }) } } },
    URLSearchParams,
    state: { authPromptOpen: false },
    document: { addEventListener: (ev, fn) => { if (ev === 'keydown') keydownHandler = fn; } },
    $, $$: () => [], Option: class {}, t: key => key,
    closeModal: id => { $(id).hidden = true; }, categoryList: () => [],
    apiFetch: () => new Promise(resolve => { resolveFetch = resolve; })
  };
  const sync = vm.runInNewContext(
    section('const isConfirmPopupMode', 'const API_BASE') +
    section('let pendingConfirmQueue', 'function updatePendingFolder') + '\n' +
    keydownCode + '\n});\nsyncPendingDownloads', context);

  const syncPromise = sync();
  // Press Escape while initial sync is still in flight: must NOT emit confirmPopupEmpty.
  keydownHandler({ key: 'Escape', preventDefault() {} });
  assert.deepEqual(messages, []);

  // Resolve initial sync with empty queue -> emits confirmPopupEmpty, and subsequent Esc also emits confirmPopupEmpty.
  resolveFetch({ items: [] });
  await syncPromise;
  assert.deepEqual(messages, [{ type: 'confirmPopupEmpty' }]);
  keydownHandler({ key: 'Escape', preventDefault() {} });
  assert.deepEqual(messages, [{ type: 'confirmPopupEmpty' }, { type: 'confirmPopupEmpty' }]);
});

test('popup ignores removePendingDownload before initial sync completes and emits only ready for remaining item', async () => {
  const messages = [];
  const resolvers = [];
  const elements = new Map();
  function $(id) {
    if (!elements.has(id)) elements.set(id, {
      id, hidden: true, focus() {}, replaceChildren() {}, setAttribute() {},
      classList: { toggle() {}, remove() { elements.get(id).hidden = false; } }
    });
    return elements.get(id);
  }
  const context = {
    window: { location: { search: '?popup=confirm' }, chrome: { webview: { postMessage: msg => messages.push({ ...msg }) } } },
    URLSearchParams, document: {}, $, $$: () => [], Option: class {}, t: key => key,
    closeModal: id => { $(id).hidden = true; }, categoryList: () => [],
    apiFetch: () => new Promise(resolve => { resolvers.push(resolve); })
  };
  const { syncPendingDownloads, removePendingDownload } = vm.runInNewContext(
    section('const isConfirmPopupMode', 'const API_BASE') +
    section('let pendingConfirmQueue', 'function updatePendingFolder') +
    '\n({ syncPendingDownloads, removePendingDownload })', context);

  const firstSync = syncPendingDownloads();
  // WS pending_download_resolved arrives before initial snapshot finishes: must NOT emit confirmPopupEmpty.
  removePendingDownload('1');
  assert.deepEqual(messages, []);

  // First snapshot settles (raced due to pendingRevision bump) and triggers second snapshot with item '2'.
  resolvers.shift()({ items: [{ id: '1', filename: 'first.bin' }, { id: '2', filename: 'second.bin' }] });
  await new Promise(r => setImmediate(r));
  assert.equal(resolvers.length, 1);
  assert.deepEqual(messages, []);

  resolvers.shift()({ items: [{ id: '2', filename: 'second.bin' }] });
  await firstSync;
  assert.deepEqual(messages, [{ type: 'confirmPopupReady' }]);
});

test('inspector drawer switches labels to duration and average speed for completed tasks', () => {
  const elements = new Map();
  function $(id) {
    if (!elements.has(id)) {
      elements.set(id, {
        textContent: '', title: '', disabled: false, className: '', style: {},
        classList: { add() {}, remove() {}, toggle() {} }
      });
    }
    return elements.get(id);
  }
  const state = {
    lang: 'tr',
    activeDrawerId: 't1',
    downloads: [
      { id: 't1', status: 'completed', filename: 'archive.zip', totalBytes: 10 * 1024 * 1024, downloadedBytes: 10 * 1024 * 1024, durationMs: 2000, segments: [] },
      { id: 't2', status: 'downloading', filename: 'iso.bin', totalBytes: 100 * 1024 * 1024, downloadedBytes: 1024, speedBps: 2048, etaSeconds: 30, segments: [] }
    ]
  };
  const ctx = {
    state, $,
    getCategoryMeta: () => ({ color: '#8FD3E8', folder: 'Other', label: 'Other' }),
    getExtensionBadge: () => 'ZIP',
    getStatusInfo: s => ({ label: s, cls: s }),
    stripPictographs: s => s || '',
    isArchiveExtractable: () => false,
    renderSparkline() {},
    renderChunkMapAndSegments() {}
  };
  const renderDrawer = vm.runInNewContext(
    section('const I18N =', 'const VALID_ACCENT_THEMES') +
    section('function t(key', 'function renderAppUpdate') +
    section('function formatBytes', 'function formatDuration(') +
    section('function isActiveStatus', 'function extractHost') +
    section('function renderDrawer', 'function renderSparkline') +
    '\nrenderDrawer', ctx);

  renderDrawer();
  assert.equal($('#drawer-eta-label').textContent, 'İndirme Süresi');
  assert.equal($('#drawer-eta').textContent, '2 sn');
  assert.equal($('#drawer-speed-label').textContent, 'Ort. Hız');
  assert.equal($('#drawer-speed').textContent, '5.00 MB/s');

  state.lang = 'en';
  renderDrawer();
  assert.equal($('#drawer-eta-label').textContent, 'Download Time');
  assert.equal($('#drawer-eta').textContent, '2s');
  assert.equal($('#drawer-speed-label').textContent, 'Avg. Speed');
  assert.equal($('#drawer-speed').textContent, '5.00 MB/s');

  state.activeDrawerId = 't2';
  renderDrawer();
  assert.equal($('#drawer-eta-label').textContent, 'ETA');
  assert.equal($('#drawer-eta').textContent, '00:30');
  assert.equal($('#drawer-speed-label').textContent, 'Live Speed');
  assert.equal($('#drawer-speed').textContent, '2.00 KB/s');
});
