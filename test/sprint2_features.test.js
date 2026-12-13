'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');

const previousPowerSetting = process.env.VOLTDM_DISABLE_POWER_ACTIONS;
process.env.VOLTDM_DISABLE_POWER_ACTIONS = '1';
test.after(() => {
  if (previousPowerSetting === undefined) delete process.env.VOLTDM_DISABLE_POWER_ACTIONS;
  else process.env.VOLTDM_DISABLE_POWER_ACTIONS = previousPowerSetting;
});

const { createStore, matchDomainRule } = require('../src/engine/store');
const { startServer } = require('../src/server');
const { HttpDownloadJob } = require('../src/engine/httpDownloader');
const { MediaDownloadJob, compareYtdlpVersions, checkYtdlpUpdate } = require('../src/engine/mediaEngine');

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'siphra-sprint2-'));
  const cleanup = [];
  t.after(async () => {
    try {
      for (const close of cleanup.reverse()) await close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
  return { dir, cleanup };
}

function localStore(t) {
  const { dir, cleanup } = sandbox(t);
  const store = createStore(dir);
  cleanup.push(() => {
    try { store.flushSync(); } finally { store.releaseLock(); }
  });
  return store.init();
}

async function bridge(t, clients = [], mediaEngine) {
  const { dir, cleanup } = sandbox(t);
  if (clients.length) fs.writeFileSync(path.join(dir, 'paired-clients.json'), JSON.stringify(
    clients.map(clientId => ({ clientId, tokenHash: require('node:crypto').createHash('sha256').update(clientId).digest('hex') }))
  ));
  const apiToken = 'sprint2-local-admin-token';
  const srv = await startServer({ port: 0, dataDir: dir, apiToken, mediaEngine,
    execFile: () => assert.fail('Power actions must remain disabled') });
  cleanup.push(() => srv.close());
  srv.store.updateSettings({ baseDownloadDir: dir, autoStartQueued: false });
  const headers = token => ({ 'X-Siphra-Token': token, 'Content-Type': 'application/json' });
  async function api(route, body, status = 200, token = apiToken) {
    const response = await fetch(srv.url + '/api/' + route, {
      headers: headers(token), method: body === undefined ? 'GET' : 'POST',
      body: JSON.stringify(body), signal: AbortSignal.timeout(5000)
    });
    const result = await response.json();
    assert.equal(response.status, status, route + ' ' + JSON.stringify(result));
    return result;
  }

  // Read through an ordered marker so negative assertions never depend on sleeps.
  async function listen(onInit) {
    const response = await fetch(srv.url + '/api/events', {
      headers: headers(apiToken), signal: AbortSignal.timeout(15000)
    });
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    cleanup.push(() => reader.cancel().catch(() => {}));
    assert.equal(response.status, 200);
    let buffer = '';
    return async function drain() {
      srv.broadcast('test_marker', {});
      const events = [];
      for (;;) {
        while (!buffer.includes('\n\n')) {
          const { done, value } = await reader.read();
          assert.equal(done, false, 'Unexpected end of event stream');
          buffer += value;
        }
        const boundary = buffer.indexOf('\n\n');
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (!frame.startsWith('data:')) continue;
        const { event, data } = JSON.parse(frame.slice(5));
        if (event === 'init') onInit?.(data);
        if (event === 'test_marker') return events;
        if (event === 'queue_finished' || event === 'post_action_canceled') events.push({ event, data });
      }
    };
  }

  function enqueue(name) {
    const task = srv.store.createDownload({
      url: 'https://example.invalid/' + name, savePath: path.join(dir, name), status: 'queued'
    });
    assert.equal(task.status, 'queued');
    return status => {
      const updated = srv.store.updateDownload(task.id, { status }, { sync: true });
      assert.equal(updated.status, status);
    };
  }
  return { api, listen, enqueue, store: srv.store };
}

const schedule = {
  enabled: true, startHour: 0, endHour: 8, insideSpeedLimitKBps: 0, outsideSpeedLimitKBps: 128.5
};

test('yt-dlp compares calendar dates and numeric revisions and rejects invalid versions', () => {
  assert.equal(compareYtdlpVersions('2026.10.26', '2026.12.01'), -1);
  assert.equal(compareYtdlpVersions('2026.12.01', '2026.12.01'), 0);
  assert.equal(compareYtdlpVersions('2026.12.01', '2026.12.01.1'), -1);
  assert.equal(compareYtdlpVersions('2026.12.01.10', '2026.12.01.2'), 1);
  assert.equal(compareYtdlpVersions('ready', '2026.12.01'), null);
  assert.equal(compareYtdlpVersions('2026.12.01', '2026.02.29'), null);
});

test('yt-dlp check is admin-only, caches release metadata and honors force', async t => {
  let calls = 0;
  let installed = '2026.10.26';
  const getStatus = () => ({ ytDlpVersion: installed });
  const fetcher = async (url, options) => {
    calls++;
    assert.equal(url, 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest');
    assert.equal(options.headers['User-Agent'], 'Siphra');
    assert.ok(options.signal instanceof AbortSignal);
    return Response.json({ tag_name: '2026.12.01', html_url: 'https://example.invalid/' });
  };
  const { api } = await bridge(t, ['extension-client'], {
    checkYtdlpUpdate: options => checkYtdlpUpdate({ ...options, fetcher, getStatus })
  });
  const route = 'media/ytdlp/check-update';
  await api(route + '?force=1', undefined, 403, 'extension-client');
  assert.equal(calls, 0);
  const result = await api(route);
  assert.ok(Number.isFinite(result.checkedAt));
  assert.deepEqual(result, {
    ok: true, currentVersion: installed, latestVersion: '2026.12.01', updateAvailable: true,
    releaseUrl: 'https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.01', checkedAt: result.checkedAt
  });
  installed = '2026.12.01';
  assert.equal((await api(route)).updateAvailable, false);
  assert.equal(calls, 1);
  assert.equal((await api(route + '?force=1')).ok, true);
  assert.equal(calls, 2);
});

test('yt-dlp check reports offline and malformed releases without claiming equality', async () => {
  const getStatus = () => ({ ytDlpVersion: '2026.10.26' });
  for (const fetcher of [async () => { throw new Error('offline'); },
    async () => Response.json({ tag_name: 'invalid' })]) {
    const result = await checkYtdlpUpdate({ getStatus, fetcher });
    assert.equal(result.ok, false);
    assert.equal(result.currentVersion, '2026.10.26');
    assert.ok(result.error);
  }
});

test('only a matching paired owner can inspect or cancel a bridge task', async t => {
  const owner = 'paired-extension-token-a';
  const other = 'paired-extension-token-b';
  const { api, store } = await bridge(t, [owner, other]);
  const desktop = await api('downloads', {
    url: 'http://127.0.0.1/desktop.bin', clientJobId: 'desktop', autoStart: false
  }, 201);
  const id = desktop.download.id;
  assert.equal(store.getDownload(id).clientId, null);
  for (const token of [owner, store.getSettings().extensionToken]) {
    await api('downloads/' + id, undefined, 403, token);
    await api('bridge/job/desktop', undefined, 403, token);
    await api('bridge/job/desktop/cancel', {}, 403, token);
  }
  assert.equal((await api('bridge/job/desktop')).accepted, true);
  assert.equal((await api('bridge/job/desktop/cancel', {})).canceled, true);
  const task = store.createDownload({ url: 'https://example.invalid/owned.bin',
    clientJobId: 'owned', clientId: owner, clientRole: 'extension', status: 'queued' });
  await api('bridge/job/owned', undefined, 403, other);
  await api('bridge/job/owned/cancel', {}, 403, other);
  assert.equal((await api('bridge/job/owned', undefined, 200, owner)).download.id, task.id);
  assert.equal((await api('bridge/job/owned/cancel', {}, 200, owner)).canceled, true);
});

test('two running yt-dlp relays share scheduled bandwidth and release on unlimited', { timeout: 10000 }, async t => {
  const { api } = await bridge(t);
  const pending = [];
  const origin = http.createServer((req, res) => {
    res.write('x');
    pending.push(res);
  });
  await new Promise(resolve => origin.listen(0, '127.0.0.1', resolve));
  t.after(() => { origin.closeAllConnections(); origin.close(); });
  const jobs = [0, 1].map(() => new MediaDownloadJob({ proxyUrl: '', allowPrivateNetwork: true }));
  assert.equal(jobs[0]._globalBucket, jobs[1]._globalBucket);
  const streams = await Promise.all(jobs.map(async job => {
    const relay = await job._openYtDlpRelay();
    t.after(() => relay.close());
    const url = new URL(relay.url);
    const auth = Buffer.from(url.username + ':' + url.password).toString('base64');
    return new Promise((resolve, reject) => {
      http.get({ hostname: url.hostname, port: url.port,
        path: 'http://127.0.0.1:' + origin.address().port + '/video',
        headers: { 'Proxy-Authorization': 'Basic ' + auth } }, res => {
        let bytes = 0;
        const done = new Promise((finish, fail) => {
          res.on('end', () => finish(bytes));
          res.on('error', fail);
        });
        res.on('data', chunk => {
          bytes += chunk.length;
          resolve({ done, bytes: () => bytes });
        });
      }).on('error', reject);
    });
  }));
  const setRate = n => api('settings', { bandwidthSchedule: {
    ...schedule, insideSpeedLimitKBps: n, outsideSpeedLimitKBps: n
  } });
  await setRate(16);
  assert.equal(jobs[0]._globalBucket.getRate(), 16384);
  const start = performance.now();
  for (const res of pending) res.end(Buffer.alloc(65536));
  await new Promise(resolve => setTimeout(resolve, 500));
  const received = streams.reduce((sum, stream) => sum + stream.bytes() - 1, 0);
  assert.ok(received > 0 && received <= 16384 * (performance.now() - start) / 1000 + 4096, String(received));
  await setRate(0);
  assert.deepEqual(await Promise.all(streams.map(stream => stream.done)), [65537, 65537]);
});

const siteRule = { host: '*.example.com', maxConnections: 3, speedLimitKBps: 128, enabled: true };

test('domain rules prefer exact hosts then the longest enabled subdomain suffix', () => {
  const narrow = { ...siteRule, host: '*.cdn.example.com' };
  const exact = { ...siteRule, host: 'a.cdn.example.com' };
  const rules = [siteRule, narrow, exact];
  const url = 'https://A.CDN.EXAMPLE.COM:8443/file';
  assert.equal(matchDomainRule(url, rules), exact);
  exact.enabled = false;
  assert.equal(matchDomainRule(url, rules), narrow);
  narrow.enabled = false;
  assert.equal(matchDomainRule(url, rules), siteRule);
  assert.equal(matchDomainRule('http://cdn.example.com/', rules), siteRule);
  for (const host of ['example.com', 'badexample.com', 'example.com.evil']) {
    assert.equal(matchDomainRule('https://' + host, rules), null);
  }
  assert.equal(matchDomainRule('invalid', rules), null);
});

test('settings API normalizes, validates and persists domain rules atomically', async t => {
  const { api, store } = await bridge(t);
  assert.deepEqual((await api('settings')).settings.domainRules, []);
  const domainRules = [siteRule, { host: 'example.com', maxConnections: 16, speedLimitKBps: 0, enabled: false }];
  const saved = await api('settings', { domainRules: [
    { ...siteRule, host: ' HTTPS://*.Example.COM:443/path?q=1 ' }, domainRules[1]
  ] });
  assert.deepEqual(saved.settings.domainRules, domainRules);
  for (const host of ['', ' ', '*', '*.*.com', 'a..b', '-bad.com', 'a b', 'bad_.com', 'https://', 'user@host']) {
    await api('settings', { domainRules: [{ ...siteRule, host }] }, 400);
  }
  for (const invalid of [null, {}, [null], Array(101).fill(siteRule),
    ...[{ maxConnections: 0 }, { maxConnections: 17 }, { maxConnections: 1.5 },
      { speedLimitKBps: -1 }, { speedLimitKBps: 2 ** 43 }, { enabled: 'false' }]
      .map(patch => [{ ...siteRule, ...patch }])]) {
    await api('settings', { domainRules: invalid }, 400);
  }
  assert.deepEqual((await api('settings')).settings.domainRules, domainRules);
  store.flushSync();
  assert.deepEqual(JSON.parse(fs.readFileSync(store.settingsFile, 'utf8')).domainRules, domainRules);
  assert.deepEqual((await api('settings', { domainRules: [] })).settings.domainRules, []);
});

test('HTTP start clamps adaptive connections and combines domain and global limits', { timeout: 8000 }, async t => {
  const { api, store } = await bridge(t);
  await api('settings', { domainRules: [siteRule], globalSpeedLimitKBps: 64 });
  const task = store.createDownload({
    url: 'https://cdn.example.com/file.bin', connections: 16, status: 'paused',
    savePath: path.join(store.dataDir, 'file.bin')
  });
  const started = Promise.withResolvers();
  t.mock.method(HttpDownloadJob.prototype, 'start', function () { started.resolve(this); });
  await api('downloads/' + task.id + '/resume', {});
  const job = await started.promise;
  assert.equal(job.connections, 3);
  assert.equal((await api('downloads/' + task.id)).download.connections, 3);
  assert.equal(store.getDownload(task.id).connections, 16);
  job.setMaxConnectionsPerTask(16);
  assert.equal(job.maxConnectionsPerTask, 3);
  assert.equal(job.getSpeedLimit(), 128 * 1024);
  assert.equal(job._getEffectiveThrottleRateBps(), 64 * 1024);
  await api('settings', { globalSpeedLimitKBps: 0 });
  assert.equal(job._getEffectiveThrottleRateBps(), 128 * 1024);
  job.setSpeedLimit(1024);
  assert.equal(job.getSpeedLimit(), 1024);
  job.setSpeedLimit(0);
  assert.equal(job.getSpeedLimit(), 128 * 1024);
});

test('schedule rejects invalid fields atomically and accepts partial updates', t => {
  const store = localStore(t);
  store.updateSettings({ bandwidthSchedule: schedule });
  const invalid = [null, [], 42, { typo: true }];
  for (const [fields, values] of [
    [['enabled'], [0, 1, 'true', 'false', null]],
    [['startHour', 'endHour'], [-1, 24, 1.5, '7', null, NaN, Infinity]],
    [['insideSpeedLimitKBps', 'outsideSpeedLimitKBps'], [-1, '0', null, NaN, Infinity, 2 ** 43]]
  ]) {
    for (const key of fields) for (const value of values) invalid.push({ [key]: value });
  }
  for (const bandwidthSchedule of invalid) {
    assert.throws(() => store.updateSettings({ bandwidthSchedule }), { statusCode: 400 },
      JSON.stringify(bandwidthSchedule));
    assert.deepEqual(store.getSettings().bandwidthSchedule, schedule);
  }
  store.updateSettings({ bandwidthSchedule: { startHour: 23, endHour: 0, outsideSpeedLimitKBps: 0 } });
  assert.deepEqual(store.getSettings().bandwidthSchedule,
    { ...schedule, startHour: 23, endHour: 0, outsideSpeedLimitKBps: 0 });
});

for (const [startHour, endHour, hours] of [
  [0, 8, [0, 1, 2, 3, 4, 5, 6, 7]],
  [23, 7, [23, 0, 1, 2, 3, 4, 5, 6]],
  [5, 5, []]
]) {
  test('local bandwidth window [' + startHour + ', ' + endHour + ') preserves manual limit', t => {
    const store = localStore(t);
    const bandwidthSchedule = { ...schedule, startHour, endHour };
    store.updateSettings({ globalSpeedLimitKBps: 777, bandwidthSchedule });
    for (let hour = 0; hour < 24; hour++) {
      for (const minute of [0, 59]) {
        const now = new Date(2026, 0, 15, hour, minute).getTime();
        const inside = hours.includes(hour);
        assert.deepEqual(store.getBandwidthState(now), {
          bandwidthSchedule, bandwidthScheduleActive: inside, effectiveSpeedLimitKBps: inside ? 0 : 128.5
        }, hour + ':' + minute);
      }
    }
    assert.equal(store.getSettings().globalSpeedLimitKBps, 777);
    store.updateSettings({ bandwidthSchedule: { enabled: false } });
    assert.equal(store.getBandwidthState().effectiveSpeedLimitKBps, 777);
    assert.equal(store.getBandwidthState().bandwidthScheduleActive, false);
    assert.equal(store.getSettings().speedLimitBps, 777 * 1024);
  });
}

test('settings and summary expose effective limits and preserve the manual value', async t => {
  const { api } = await bridge(t);
  // Fix the store clock at a window boundary, leaving network timers running.
  t.mock.method(Date, 'now', () => new Date(2026, 0, 15, 23).getTime());
  const cfg = { ...schedule, startHour: 23, endHour: 7 };
  await api('settings', { bandwidthSchedule: cfg, globalSpeedLimitKBps: 999, postDownloadAction: 'notify' });
  await api('settings', { bandwidthSchedule: { endHour: 24 } }, 400);
  await api('settings', { postDownloadAction: 'reboot' }, 400);
  for (const [patch, active, speed] of [[{}, true, 0], [{ startHour: 0 }, false, 128.5], [{ enabled: false }, false, 999]]) {
    if (Object.keys(patch).length) await api('settings', { bandwidthSchedule: patch });
    Object.assign(cfg, patch);
    const { settings } = await api('settings');
    assert.equal(settings.globalSpeedLimitKBps, 999);
    assert.equal(settings.postDownloadAction, 'notify');
    for (const data of [settings, await api('stats/summary')]) {
      assert.deepEqual(data.bandwidthSchedule, cfg);
      assert.equal(data.bandwidthScheduleActive, active);
      assert.equal(data.effectiveSpeedLimitKBps, speed);
      assert.ok(!('apiToken' in data || 'extensionToken' in data));
    }
  }
});

const cancelRoute = 'system/post-action/cancel';

test('admin reload restores the original deadline and cancels with the same token', async t => {
  const { api, store, enqueue, listen } = await bridge(t);
  await api('settings', { postDownloadAction: 'shutdown' });
  enqueue('reload.bin')('completed');
  const snapshot = (await api('settings')).pendingAction;
  assert.equal(snapshot.action, 'shutdown');
  assert.ok(snapshot.deadline > Date.now() && snapshot.deadline <= Date.now() + 30000);
  assert.ok(snapshot.token);
  await api('settings', undefined, 403, store.getSettings().extensionToken);
  await api('events', undefined, 403, store.getSettings().extensionToken);
  assert.deepEqual((await api('downloads')).pendingAction, snapshot);
  let init;
  const drain = await listen(data => { init = data; });
  await drain();
  assert.deepEqual(init.pendingAction, snapshot);
  const nodes = {};
  const ui = vm.runInNewContext(section(app, 'let pendingAction = null;', 'const palette =') +
    '\n({restorePostAction, cancelPostAction})', {
      $: id => nodes[id] ||= { classList: { add() {}, remove() {} } },
      Date: { now: () => snapshot.deadline - 9000 }, t: (key, opts) => key + opts.n,
      clearInterval() {}, setInterval() {}, apiFetch: (route, opts) => api(route.slice(5), JSON.parse(opts.body))
    });
  ui.restorePostAction(init);
  assert.equal(nodes['#post-action-text'].textContent, 'post.shutdownAlert9');
  await ui.cancelPostAction();
  assert.equal((await api('settings')).pendingAction, null);
  assert.deepEqual(await drain(), [{ event: 'post_action_canceled', data: { action: 'shutdown', token: snapshot.token } }]);
});

function finished(events, action, completedCount) {
  assert.equal(events.length, 1);
  const [{ event, data }] = events;
  assert.equal(event, 'queue_finished');
  assert.equal(data.action, action);
  assert.equal(data.completedCount, completedCount);
  assert.equal(data.countdownSec, 30);
  assert.equal(typeof data.token, 'string');
  assert.ok(data.token.trim());
  return data.token;
}

test('queue drains once, only admin can cancel, and old tokens cannot cancel the next batch', async t => {
  const { api, listen, enqueue, store } = await bridge(t);
  await api('settings', { postDownloadAction: 'sleep' });
  const drain = await listen();
  const first = enqueue('one.bin');
  const second = enqueue('two.bin');
  const third = enqueue('three.bin');
  first('downloading');
  first('completed');
  assert.deepEqual(await drain(), []);
  second('downloading');
  third('completed');
  assert.deepEqual(await drain(), []);
  second('paused');
  const token = finished(await drain(), 'sleep', 2);
  const extensionToken = store.getSettings().extensionToken;
  assert.ok(extensionToken);
  await api('stats/summary', undefined, 200, extensionToken);
  await api(cancelRoute, { token }, 403, extensionToken);
  assert.deepEqual(await drain(), []);
  assert.deepEqual(await api(cancelRoute, { token }), { ok: true, canceled: true });
  assert.deepEqual(await drain(), [{ event: 'post_action_canceled', data: { action: 'sleep', token } }]);
  assert.equal((await api(cancelRoute, { token })).canceled, false);

  await api('settings', { postDownloadAction: 'shutdown' });
  enqueue('four.bin')('completed');
  const next = finished(await drain(), 'shutdown', 1);
  assert.notEqual(next, token);
  assert.deepEqual(await api(cancelRoute, { token }), { ok: true, canceled: false });
  assert.deepEqual(await drain(), []);
  assert.equal((await api(cancelRoute, { token: next })).canceled, true);
});

test('new work cancels the countdown and a batch without completions stays silent', async t => {
  const { api, listen, enqueue } = await bridge(t);
  await api('settings', { postDownloadAction: 'shutdown' });
  const drain = await listen();
  enqueue('history.bin')('completed');
  const token = finished(await drain(), 'shutdown', 1);
  const pause = enqueue('pause.bin');
  const cancel = enqueue('cancel.bin');
  assert.deepEqual(await drain(), [{ event: 'post_action_canceled', data: { action: 'shutdown', token } }]);
  assert.equal((await api(cancelRoute, { token })).canceled, false);
  pause('downloading');
  cancel('canceled');
  pause('paused');
  assert.deepEqual(await drain(), []);
});

for (const code of ['ENOSPC', 'EDQUOT']) {
  test('HTTP payload write fails immediately as DISK_FULL for ' + code, { timeout: 10000 }, async t => {
    const { dir, cleanup } = sandbox(t);
    const origin = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Length': 4, 'Content-Type': 'application/octet-stream' });
      res.end('data');
    });
    await new Promise((resolve, reject) => origin.once('error', reject).listen(0, '127.0.0.1', resolve));
    cleanup.push(() => new Promise(resolve => {
      origin.close(resolve);
      origin.closeAllConnections();
    }));
    const job = new HttpDownloadJob({
      id: code, url: 'http://127.0.0.1:' + origin.address().port + '/file.bin',
      savePath: path.join(dir, 'file.bin'), maxConnections: 1, maxRetries: 3, allowPrivateNetwork: true
    });
    const open = fs.promises.open;
    let writes = 0;
    t.mock.method(fs.promises, 'open', async (...args) => {
      const handle = await open(...args);
      if (args[0] === job.tempPath) {
        handle.write = async () => {
          writes++;
          throw Object.assign(new Error('Injected write failure'), { code });
        };
      }
      return handle;
    });
    const failures = [];
    job.on('failed', err => failures.push(err.code));
    await assert.rejects(job.start(), { code: 'DISK_FULL' });
    assert.equal(job.status, 'failed');
    assert.equal(job.errorCode, 'DISK_FULL');
    assert.equal(writes, 1);
    assert.deepEqual(failures, ['DISK_FULL']);
    assert.ok(job.segments.length && job.segments.every(seg => !seg.retries));
  });
}

const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const html = source('src/ui/index.html');
const app = source('src/ui/app.js');
const overlay = source('extensions/shared/content-overlay.js');

// Run the actual browser closures with just their surrounding DOM bindings.
function section(text, from, until) {
  const start = text.indexOf(from);
  assert.notEqual(start, -1, from);
  const end = text.indexOf(until, start + from.length);
  assert.notEqual(end, -1, until);
  return text.slice(start, end);
}

test('UI is emoji-free and TR/EN dictionaries cover Sprint 2 with matching placeholders', () => {
  const emoji = /[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u20E3]/u;
  for (const [file, text] of Object.entries({ html, app, css: source('src/ui/styles.css'), suite: fs.readFileSync(__filename, 'utf8') })) {
    assert.equal(text.match(emoji)?.[0], undefined, file);
  }
  const { tr, en } = vm.runInNewContext(section(app, 'const I18N =', 'const VALID_ACCENT_THEMES') + '\nI18N');
  assert.deepEqual(Object.keys(tr).sort(), Object.keys(en).sort());
  const keys = [
    'settings.checkYtdlp', 'settings.checking', 'settings.ytdlpCurrent', 'settings.ytdlpAvailable',
    'settings.ytdlpRelease', 'settings.ytdlpUnknown', 'settings.ytdlpCheckFailed',
    'settings.clipboard', 'settings.clipboardDesc', 'common.cancel', 'ob.demo', 'ob.real',
    ...'drop export import privacy empty error skipped'.split(' ').map(k => 'list.' + k),
    'clip.detected', 'clip.dismiss', 'clip.storage', 'clip.probe', 'clip.download',
    ...'title search empty add batch clear scheduler settings enable disable lang filter'.split(' ').map(k => 'palette.' + k),
    ...'title start end inside outside help'.split(' ').map(k => 'bw.' + k),
    ...'title host example connections speed add help toggle delete count rate unlimited full invalid duplicate'.split(' ').map(k => 'domain.' + k),
    ...'title none notify sleep shutdown finished sleepAlert shutdownAlert failed'.split(' ').map(k => 'post.' + k)
  ];
  for (const key of keys) {
    assert.ok(tr[key]?.trim() && en[key]?.trim(), key);
    const placeholders = value => (value.match(/\{\w+\}/g) || []).sort();
    assert.deepEqual(placeholders(tr[key]), placeholders(en[key]), key);
  }
  assert.equal(tr['ob.demo'], 'Demo / Simülasyon');
  assert.equal(en['ob.demo'], 'Demo / Simulation');
  assert.ok(html.includes('data-i18n="ob.demo">' + tr['ob.demo'] + '<'));
});

test('domain editor normalizes additions, toggles and removes draft rules', () => {
  const controls = {
    '#domain-host': { value: 'https://*.EXAMPLE.com/path', focus() {} },
    '#domain-connections': { valueAsNumber: 3 },
    '#domain-speed': { valueAsNumber: 128 },
    '#domain-list': { rows: [], set textContent(_) { this.rows = []; }, append(row) { this.rows.push(row); } }
  };
  const document = { createElement: () => ({ setAttribute() {}, append(...items) { this.items = items; } }) };
  const errors = [];
  const editor = vm.runInNewContext(source('src/ui/domainRules.js') + '\n' +
    section(app, 'let domainDraft =', 'async function openSettingsModal(') +
    '\n({ addDomainRule, domainDraft })', {
    URL, document, $: id => controls[id], t: key => key, showToast: key => errors.push(key)
  });
  editor.addDomainRule();
  assert.deepEqual({ ...editor.domainDraft[0] }, siteRule);
  controls['#domain-host'].value = siteRule.host;
  editor.addDomainRule();
  assert.deepEqual(errors, ['domain.duplicate']);
  const [label, , , remove] = controls['#domain-list'].rows[0].items;
  label.items[0].checked = false;
  label.items[0].onchange();
  assert.equal(editor.domainDraft[0].enabled, false);
  remove.onclick();
  assert.equal(editor.domainDraft.length, 0);
  assert.equal(controls['#domain-list'].rows.length, 0);
});

function listUi(context = {}) {
  return vm.runInNewContext(section(app, 'function isValidHttpUrlStrict(', 'function collectBatchPreviewClient(') +
    section(app, 'function validListUrl(', 'function bindEvents(') +
    '\n({ extractListUrls, importListUrls, exportListRows, reviewList, bindListActions })', { URL, Event, ...context });
}

test('drop extracts unique HTTP links from prose, URI lists and text files', () => {
  const { extractListUrls, importListUrls } = listUi();
  const text = '# https://ignored.test\r\nSee (https://a.test/x?q=1), http://b.test/y.\nftp://bad https://a.test/x?q=1 https://';
  const expected = ['https://a.test/x?q=1', 'http://b.test/y'];
  assert.deepEqual([...extractListUrls(text)], expected);
  for (const name of ['links.URLS', 'links.txt']) assert.deepEqual([...importListUrls(name, text)], expected);
});

test('nested drag events reset on blur/drop and single imports still open batch review', () => {
  const events = {};
  const calls = [];
  let hidden = true;
  const field = { dispatchEvent: e => calls.push(e.type) };
  const ui = listUi({
    window: { addEventListener: (key, fn) => { events[key] = fn; } },
    openAddModal: url => calls.push(url),
    $: id => id === '#batch-urls-text' ? field : {
      addEventListener() {}, click: () => calls.push(id),
      classList: { add() { hidden = true; }, remove() { hidden = false; } }
    }
  });
  ui.bindListActions();
  const url = 'https://example.test/a';
  const event = { preventDefault() {}, dataTransfer: { files: [], getData: () => url } };
  events.dragenter(event);
  events.dragenter(event);
  events.dragleave();
  assert.equal(hidden, false);
  events.blur();
  assert.equal(hidden, true);
  events.dragenter(event);
  events.drop(event);
  assert.equal(hidden, true);
  ui.reviewList([url], false);
  assert.deepEqual(calls, [url, '[data-batch-tab="urls"]', 'input', '#btn-batch-modal']);
  ui.reviewList([url, url + '2'], true);
  assert.equal(field.value, url + '\n' + url + '2');
});

test('speed ring keeps the newest 30 samples per download and prunes removed IDs', () => {
  const state = { speedHistory: new Map(), downloads: [{ id: 'a' }] };
  const ui = vm.runInNewContext(section(app, 'function recordSpeed(', 'function upsertDownload(') +
    '\n({ recordSpeed, speedSamples, pruneSpeedHistory })', { state });
  for (let i = 0; i < 65; i++) ui.recordSpeed('a', i);
  ui.recordSpeed('b', Infinity);
  assert.deepEqual([...ui.speedSamples('a')], Array.from({ length: 30 }, (_, i) => i + 35));
  assert.deepEqual([...ui.speedSamples('b')], [0]);
  ui.pruneSpeedHistory();
  assert.deepEqual([...state.speedHistory.keys()], ['a']);
});

test('JSON export excludes credentials and private fields, import reads only valid URL fields', () => {
  const { exportListRows, importListUrls } = listUi();
  assert.equal(exportListRows([{ url: 'https://a.test/access_token/secret/a' },
    { url: 'https://a.test/a;sessionid%3Dsecret' }]).length, 0);
  const metadata = { filename: 'a.zip', category: 'Archives', status: 'completed' };
  const rows = exportListRows([{ ...metadata, url: 'https://user:secret@a.test/a.zip?token=secret#secret',
    createdAt: 123, cookies: 'secret', headers: { Authorization: 'secret' }, token: 'secret' }]);
  const json = JSON.stringify(rows);
  assert.deepEqual(JSON.parse(json), [{ ...metadata, url: 'https://a.test/a.zip', addedAt: 123 }]);
  rows.push({ url: 'file:///a' }, { url: 'javascript:bad' }, null, { filename: 'https://bad.test' });
  assert.deepEqual([...importListUrls('a.json', JSON.stringify(rows))], ['https://a.test/a.zip']);
  assert.throws(() => importListUrls('a.json', '{'), { name: 'SyntaxError' });
});

test('command palette handles Ctrl+K once per press and ignores bare K', () => {
  for (const id of ['btn-command-palette', 'command-palette', 'command-search', 'command-results']) {
    assert.ok(html.includes('id="' + id + '"'), id);
  }
  assert.match(html, /aria-keyshortcuts="Control\+k Meta\+k"/);
  assert.match(app, /if \(!isOnboardingOpen && handlePaletteKey\(e\)\) return/);
  let toggles = 0;
  let prevented = 0;
  const handle = vm.runInNewContext(section(app, 'function handlePaletteKey(', 'function bindPalette(') +
    '\nhandlePaletteKey', { palette: { open: false }, togglePalette: () => toggles++ });
  const key = { key: 'K', preventDefault: () => prevented++ };
  assert.equal(handle(key), false);
  assert.equal(handle({ ...key, ctrlKey: true }), true);
  assert.equal(handle({ ...key, ctrlKey: true, repeat: true }), true);
  assert.equal(toggles, 1);
  assert.equal(prevented, 2);
  assert.equal(handle({ ...key, metaKey: true }), true);
  assert.equal(toggles, 2);
});

test('clipboard monitoring requires explicit opt-in and discards reads after opt-out', async () => {
  const input = html.match(/<input[^>]*id="set-clipboard-monitor"[^>]*>/)?.[0];
  assert.match(input, /type="checkbox"/);
  assert.doesNotMatch(input, /\bchecked\b/);
  assert.ok(app.includes("window.addEventListener('focus', checkClipboardForUrl)"));
  assert.ok(app.includes('setClipboardMonitor(patch.clipboardMonitor)'));
  let saved;
  let reads = 0;
  let resolveRead;
  const state = { downloads: [] };
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, { classList: { add() {}, remove() {} } });
    return elements.get(id);
  };
  const context = {
    state, $, URL, handledLinks: new Set(), clipboardRequest: 0,
    localStorage: { getItem: () => saved, setItem: (_, value) => { saved = value; } },
    navigator: { clipboard: { readText() {
      reads++;
      return new Promise(resolve => { resolveRead = resolve; });
    } } }
  };
  vm.runInNewContext(section(app, 'function readClipboardPreference(', 'async function handleOpenFile('), context);
  state.clipboardMonitorEnabled = context.readClipboardPreference();
  assert.equal(state.clipboardMonitorEnabled, false);
  await context.checkClipboardForUrl();
  assert.equal(reads, 0);
  context.setClipboardMonitor(true);
  assert.equal(context.readClipboardPreference(), true);
  const pending = context.checkClipboardForUrl();
  assert.equal(reads, 1);
  context.setClipboardMonitor(false);
  resolveRead('https://example.invalid/test.zip');
  await pending;
  assert.equal(state.pendingClipboardUrl, '');
  assert.equal(context.readClipboardPreference(), false);
});

test('bandwidth and post-action controls load, save and cancel with the current token', () => {
  const patch = section(app, 'const bandwidthSchedule = {', 'const scheduler = {');
  const fields = { enabled: 'enabled', start: 'startHour', end: 'endHour',
    inside: 'insideSpeedLimitKBps', outside: 'outsideSpeedLimitKBps' };
  const values = { enabled: true, start: 23, end: 7, inside: 32, outside: 0 };
  for (const [name, field] of Object.entries(fields)) {
    const id = 'set-bandwidth-' + name;
    const input = html.match(new RegExp('<input[^>]*id="' + id + '"[^>]*>'))?.[0];
    assert.match(input, name === 'enabled' ? /type="checkbox"/ : /type="number"[^>]*min="0"/);
    if (field.endsWith('Hour')) assert.match(input, /max="23"/);
    assert.ok(app.split('\n').some(line => line.includes(id) && line.includes('bandwidth.' + field)), field);
  }
  const cfg = vm.runInNewContext(patch + '\nbandwidthSchedule', {
    $: id => ({ checked: values.enabled, value: String(values[id.split('-').pop()]) })
  });
  assert.deepEqual({ ...cfg }, { ...schedule, startHour: 23, endHour: 7,
    insideSpeedLimitKBps: 32, outsideSpeedLimitKBps: 0 });
  const options = section(html, '<select id="set-post-download-action"', '</select>');
  assert.deepEqual([...options.matchAll(/<option value="(\w+)"/g)].map(m => m[1]),
    ['none', 'notify', 'sleep', 'shutdown']);
  assert.match(app, /bandwidthSchedule,\s*postDownloadAction: \$\('#set-post-download-action'\)\.value/);
  assert.ok(app.includes("$('#set-post-download-action').value = state.settings.postDownloadAction"));
  assert.ok(html.includes('id="btn-cancel-post-action"'));
  assert.match(app, /case 'queue_finished':[^;]+showPostAction/);
  assert.match(app, /apiFetch\('\/api\/system\/post-action\/cancel',\s*\{\s*method: 'POST',\s*body: JSON.stringify\(\{ token: current.token \}\)/);
});

function eventTarget() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      const group = listeners.get(type);
      group?.delete(fn);
      if (!group?.size) listeners.delete(type);
    },
    fire(type, props = {}) {
      assert.ok(listeners.has(type), type);
      for (const fn of listeners.get(type)) fn({ type, ...props });
    }
  };
}

test('overlay cancels drag on blur, pointer cancellation or tab hide and suspends frames', () => {
  const document = { ...eventTarget(), hidden: false, documentElement: {} };
  const window = eventTarget();
  const pill = eventTarget();
  const widget = { style: {}, classList: { add() {}, remove() {} } };
  const video = { getBoundingClientRect: () => ({ left: 0, top: 0, right: 640, bottom: 360 }) };
  const entry = { widget, activeUntil: 0 };
  const frames = new Set();
  let saved = 0;
  let scans = 0;
  let mutations;
  const ctx = {
    document, window, pill, widget, video, entry, trackedVideos: new Map([[video, entry]]),
    closeBtn: { contains: () => false }, openDropdownVideo: null,
    pillBounds: () => ({ minLeft: 0, maxLeft: 400, minTop: 0, maxTop: 300 }),
    positionEntry() {}, CURRENT_HOST: 'example.invalid', sendRuntimeMessage: () => saved++,
    positionRaf: null, pointerRaf: null, mutationFlushRaf: null, pendingMutations: [],
    requestAnimationFrame(fn) { frames.add(fn); return fn; },
    cancelAnimationFrame(fn) { assert.ok(frames.delete(fn)); },
    MutationObserver: class { constructor(fn) { mutations = fn; } },
    resizeObserver: null, overlayEnabled: true, siteExcluded: false, scanScheduled: false,
    scanInterval: null, scanTimer: null, clearTimeout, clearInterval, prefetchTimers: new Map(),
    isPageFullscreen: () => false, resumeScanning() {}, scheduleIdleCheck() {}, scheduleScan: () => scans++
  };
  vm.runInNewContext([
    section(overlay, "pill.addEventListener('pointerdown'", "mainBtn.addEventListener('click'"),
    section(overlay, 'function scheduleReposition()', 'function handleVideoActivity('),
    section(overlay, "if (typeof MutationObserver === 'function' && document.documentElement)", 'for (const evtName'),
    section(overlay, "document.addEventListener(\n      'pointermove'", "document.addEventListener(\n      'pointerdown'"),
    section(overlay, "document.addEventListener('visibilitychange'", '\n    });') + '\n    });'
  ].join('\n'), ctx);
  const pointer = { button: 0, pointerId: 4, clientX: 10, clientY: 10, target: pill };
  function drag() {
    pill.fire('pointerdown', pointer);
    document.fire('pointermove', { ...pointer, clientX: 90 });
    assert.equal(entry.isDragging, true);
  }
  function canceled() {
    assert.equal(entry.isDragging, false);
    assert.equal(entry.cancelDrag, null);
    assert.equal(window.listeners.has('blur'), false);
    assert.equal(window.listeners.has('pointercancel'), false);
    assert.equal(document.listeners.has('pointerup'), false);
    assert.equal(saved, 0);
  }
  function queueFrames() {
    ctx.scheduleReposition();
    document.fire('pointermove', pointer);
    mutations([{}]);
  }
  queueFrames();
  queueFrames();
  assert.equal(frames.size, 3);
  drag();
  window.fire('blur');
  canceled();
  drag();
  window.fire('pointercancel', { pointerId: 5 });
  assert.equal(entry.isDragging, true);
  window.fire('pointercancel', pointer);
  canceled();
  drag();
  document.hidden = true;
  document.fire('visibilitychange');
  canceled();
  assert.equal(frames.size, 0);
  queueFrames();
  assert.equal(frames.size, 0);
  document.hidden = false;
  document.fire('visibilitychange');
  assert.equal(scans, 1);
  queueFrames();
  assert.equal(frames.size, 3);
});
