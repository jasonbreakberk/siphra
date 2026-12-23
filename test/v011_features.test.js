'use strict';

process.env.VOLTDM_DISABLE_POWER_ACTIONS = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { startServer } = require('../src/server');
const { matchDomainRule } = require('../src/engine/store');
const { HttpDownloadJob } = require('../src/engine/httpDownloader');
const media = require('../src/engine/mediaEngine');

const publicUrl = 'https://8.8.8.8/list';
const playlist = 'media/playlist/probe';
const rule = (host, maxConnections, speedLimitKBps) =>
  ({ host, enabled: true, maxConnections, speedLimitKBps });

async function bridge(t, mediaEngine = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'siphra-011-'));
  const apiToken = 'local-test-admin-v011';
  const server = await startServer({ port: 0, apiToken, dataDir, mediaEngine });
  t.after(async () => {
    await server.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  });
  server.store.updateSettings({ baseDownloadDir: dataDir, autoStartQueued: false });
  async function api(route, body, status = 200, token = apiToken) {
    const response = await fetch(server.url + '/api/' + route, {
      method: body === undefined ? 'GET' : 'POST', body: JSON.stringify(body),
      headers: { 'X-Siphra-Token': token, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(5000)
    });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }
  return { api, store: server.store, url: server.url, apiToken };
}

test('revoked extensions are directed to manual pairing on both auto-pair routes', async t => {
  const { url, apiToken } = await bridge(t);
  const headers = {
    Origin: 'chrome-extension://' + 'a'.repeat(32),
    'X-Siphra-Client': 'siphra-extension',
    'X-Siphra-Client-Instance': 'revoked-instance'
  };
  const pair = route => fetch(url + route, { method: 'POST', headers, body: '{}' });
  const paired = await pair('/api/pair/auto');
  assert.equal(paired.status, 200);
  const { clientId } = await paired.json();
  const removal = await fetch(url + '/api/pair/clients/' + encodeURIComponent(clientId), {
    method: 'DELETE', headers: { 'X-Siphra-Token': apiToken }
  });
  assert.equal(removal.status, 200);
  assert.equal((await removal.json()).revoked, true);
  for (const route of ['/api/pair/auto', '/api/bridge/pair/auto']) {
    const response = await pair(route);
    assert.equal(response.status, 403, route);
    const body = await response.json();
    assert.equal(body.autoPairDisabled, true, route);
    assert.equal(body.revoked, true, route);
  }
});

test('analytics denies extensions and returns seven empty local days for a new store', async t => {
  const { api, store } = await bridge(t);
  await api('stats/analytics', undefined, 403, store.getSettings().extensionToken);
  const summary = await api('stats/analytics');
  assert.equal(summary.totalCompletedCount, 0);
  assert.equal(summary.totalBytesDownloaded, 0);
  assert.equal(summary.peakSpeedBps, 0);
  assert.deepEqual(summary.byCategory, []);
  assert.equal(summary.last7Days.length, 7);
  assert.ok(summary.last7Days.every(day => day.count === 0 && day.bytes === 0));
});

test('analytics counts completed history, preserves peak speed and buckets by local completion date', async t => {
  const { api, store } = await bridge(t);
  const now = new Date();
  const midnight = daysAgo => new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo);
  const add = (status, category, downloadedBytes, completedAt, speedBps = 0) =>
    store.createDownload({ url: publicUrl, status, category, downloadedBytes, completedAt, speedBps });
  const task = add('paused', 'Video', 500, null);
  store.updateDownload(task.id, { speedBps: 4096 });
  store.updateDownload(task.id, { status: 'completed', speedBps: 0, completedAt: +midnight(0) }, { sync: true });
  const saved = JSON.parse(fs.readFileSync(store.downloadsFile, 'utf8')).downloads;
  assert.equal(saved.find(item => item.id === task.id).peakSpeedBps, 4096);
  add('completed', 'Video', 100, +midnight(0));
  add('completed', 'Music', 200, +midnight(6), 512);
  add('completed', 'Music', 300, +midnight(6) - 1);
  add('failed', 'Images', 900, +midnight(1), 9999);
  add('canceled', 'Programs', 800, +midnight(2), 9999);

  const summary = await api('stats/analytics');
  assert.equal(summary.totalCompletedCount, 4);
  assert.equal(summary.totalBytesDownloaded, 1100);
  assert.equal(summary.peakSpeedBps, 4096);
  assert.deepEqual(summary.byCategory, [
    { category: 'Video', count: 2, bytes: 600 },
    { category: 'Music', count: 2, bytes: 500 }
  ]);
  const expected = Array.from({ length: 7 }, (_, i) => {
    const day = midnight(6 - i);
    const date = new Date(+day - day.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    return { date, count: i === 0 ? 1 : i === 6 ? 2 : 0, bytes: i === 0 ? 200 : i === 6 ? 600 : 0 };
  });
  assert.deepEqual(summary.last7Days, expected);
});

test('normalized duplicates retain only the last rule in last-occurrence order', async t => {
  const { api, store } = await bridge(t);
  const other = rule('*.example.com', 4, 0);
  const last = { ...rule('cdn.example.com', 2, 64), enabled: false };
  await api('settings', { domainRules: [rule('HTTPS://CDN.Example.com.:443/file', 8, 0), other, last] });
  assert.deepEqual(store.getSettings().domainRules, [other, last]);
  assert.deepEqual(JSON.parse(fs.readFileSync(store.settingsFile)).domainRules, [other, last]);
});

test('force=1 refreshes the installed binary as well as release metadata', async t => {
  let version = '2026.01.01';
  const getStatus = ({ refresh }) => ({ ytDlpVersion: refresh ? (version = '2026.12.01') : version });
  const fetcher = async () => Response.json({ tag_name: '2026.12.01' });
  const { api } = await bridge(t, {
    checkYtdlpUpdate: opts => media.checkYtdlpUpdate({ ...opts, getStatus, fetcher })
  });
  const route = 'media/ytdlp/check-update';
  assert.equal((await api(route)).updateAvailable, true);
  assert.equal((await api(route + '?force=1')).currentVersion, '2026.12.01');
  assert.equal((await api(route)).updateAvailable, false);
});

test('server passes both origin and resolved host caps to HTTP jobs', { timeout: 8000 }, async t => {
  const { api, store } = await bridge(t);
  await api('settings', { domainRules: [rule('origin.test', 2, 0), rule('cdn.test', 5, 32)] });
  const task = store.createDownload({
    url: 'https://origin.test/file', resolvedUrl: 'https://cdn.test/file', connections: 8,
    savePath: path.join(store.dataDir, 'file.bin'), status: 'paused'
  });
  const started = Promise.withResolvers();
  t.mock.method(HttpDownloadJob.prototype, 'start', function () { started.resolve(this); });
  await api('downloads/' + task.id + '/resume', {});
  const job = await started.promise;
  assert.equal(job.connections, 2);
  assert.equal(job.getSpeedLimit(), 32768);
});

for (const mode of ['probe', 'parallel transfers', 'intermediate probe hop']) {
  const duringProbe = mode !== 'parallel transfers';
  test('HTTP caps follow redirects during ' + mode,
    { timeout: 15000 }, async t => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'siphra-redirect-'));
      const content = Buffer.alloc(2 * 1024 * 1024, 42);
      let active = 0;
      let peak = 0;
      let redirects = 0;
      const server = http.createServer((req, res) => {
        if (mode === 'intermediate probe hop' && req.url === '/middle') {
          res.writeHead(302, { location: 'http://localhost:' + server.address().port + '/end' });
          return res.end();
        }
        if (req.url === '/start') {
          redirects++;
          const next = mode === 'intermediate probe hop' ? '/middle' : '/end';
          res.writeHead(302, { location: 'http://127.0.0.1:' + server.address().port + next });
          return res.end();
        }
        peak = Math.max(peak, ++active);
        res.once('close', () => active--);
        const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
        const start = range ? Number(range[1]) : 0;
        const end = range?.[2] ? Number(range[2]) : content.length - 1;
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Content-Length', end - start + 1);
        if (range) {
          res.statusCode = 206;
          res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + content.length);
        }
        setTimeout(() => res.end(content.subarray(start, end + 1)), 20);
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      t.after(() => {
        server.close();
        server.closeAllConnections();
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
      });
      const rules = [rule('localhost', 4, 8192), rule('127.0.0.1', 1, 4096)];
      const savePath = path.join(dir, 'output.bin');
      const job = new HttpDownloadJob({
        url: 'http://localhost:' + server.address().port + '/start', savePath, connections: 4,
        ...(duringProbe ? {} : { totalBytes: content.length, supportsRanges: true })
      }, { allowPrivateNetwork: true, minSplitBytes: 131072, matchDomainRule: url => matchDomainRule(url, rules) });
      await job.start();
      assert.equal(job.maxConnectionsPerTask, 1);
      assert.equal(peak, 1);
      if (!duringProbe) assert.ok(redirects > 1, 'expected concurrent range redirects');
      job.setMaxConnectionsPerTask(16);
      job.setSpeedLimit(0);
      assert.equal(job.connections, 1);
      assert.equal(job.getSpeedLimit(), 4096 * 1024);
      assert.ok(fs.readFileSync(savePath).equals(content));
      if (mode === 'intermediate probe hop') {
        const cached = new HttpDownloadJob({
          url: job.initialUrl, savePath: path.join(dir, 'cached.bin'), connections: 4
        }, { allowPrivateNetwork: true, domainRules: rules });
        await cached.start();
        assert.equal(redirects, 1);
        assert.equal(cached.maxConnectionsPerTask, 1);
        assert.equal(cached.getSpeedLimit(), 4096 * 1024);
      }
    });
}

test('a looser destination never lifts origin or per-task limits', () => {
  const job = new HttpDownloadJob({
    url: 'https://source.test/video', resolvedUrl: 'https://cdn.test/video',
    savePath: path.join(os.tmpdir(), 'unstarted.bin'), speedLimitBps: 1024
  }, { domainRules: [rule('source.test', 2, 32), rule('cdn.test', 8, 128)] });
  assert.equal(job.maxConnectionsPerTask, 2);
  assert.equal(job.getSpeedLimit(), 1024);
  job.setSpeedLimit(0);
  assert.equal(job.getSpeedLimit(), 32768);
});

test('staging never promotes a subtitle or ownership marker to the main download', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'siphra-subs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const job = new media.MediaDownloadJob({ id: 'v011', subtitleLangs: ['tr'] });
  const stage = job._createTaskStagingDir(dir);
  const sub = path.join(stage, 'movie.tr.vtt');
  fs.writeFileSync(sub, 'WEBVTT');
  assert.equal(job._findVerifiedOutputInStaging(stage, sub, 'mp4'), null);
  const video = path.join(stage, 'movie.mp4');
  fs.writeFileSync(video, 'movie');
  assert.equal(job._findVerifiedOutputInStaging(stage, sub, 'mp4'), video);
});

test('playlist API caps output, maps metadata and launches a bounded shell-free probe', async t => {
  let invocation;
  const runner = async (cmd, args, opts) => {
    invocation = { args, opts };
    return { stdout: JSON.stringify({ title: 'List', channel: 'Channel',
      entries: Array.from({ length: 105 }, (_, i) => ({
        id: String(i), url: 'https://example.com/' + i, title: 'Clip', duration: 12, thumbnail: 'file:///tmp/x'
      })) }) };
  };
  const { api } = await bridge(t, { probePlaylist: url => media.probePlaylist(url, {
    runner, dnsLookup: async () => [{ address: '8.8.8.8' }]
  }) });
  const result = await api(playlist, { url: publicUrl });
  assert.equal(result.ok, true);
  assert.equal(result.title, 'List');
  assert.equal(result.uploader, 'Channel');
  assert.equal(result.count, 100);
  assert.equal(result.entries.length, 100);
  assert.deepEqual(result.entries[99], { id: '99', title: 'Clip', index: 100,
    duration: 12, url: 'https://example.com/99', thumbnail: null });
  const { args, opts } = invocation;
  assert.equal(opts.timeout, 20000);
  assert.equal(opts.shell, false);
  assert.ok(args.includes('--flat-playlist') && args.includes('--dump-single-json'));
  assert.equal(args[args.indexOf('--playlist-end') + 1], '100');
  assert.equal(args.at(-1), publicUrl);
});

test('playlist rejects extension tokens, private hosts and unsafe schemes before launching', async t => {
  let calls = 0;
  const { api, store } = await bridge(t, { probePlaylist: () => { calls++; } });
  await api(playlist, { url: publicUrl }, 403, store.getSettings().extensionToken);
  await api(playlist, { url: 'http://127.0.0.1/', allowPrivateNetwork: true }, 403);
  for (const url of ['file:///x', 'javascript:alert(1)', 'ftp://example.com']) {
    await api(playlist, { url }, 400);
    await assert.rejects(media.probePlaylist(url), { statusCode: 400 });
  }
  await assert.rejects(media.probePlaylist('https://private.test/', {
    dnsLookup: async () => [{ address: '192.168.1.2' }], allowPrivateNetwork: true,
    runner: () => { calls++; }
  }), { code: 'ERR_SSRF_BLOCKED' });
  assert.equal(calls, 0);
});

test('playlist drops dangerous entry URLs and handles invalid runner output', async () => {
  const result = await media.probePlaylist(publicUrl, { runner: async () => ({
    entries: [null, { url: 'javascript:alert(1)' }, { url: 'file:///x' }, { webpage_url: publicUrl }]
  }) });
  assert.equal(result.count, 1);
  assert.equal(result.entries[0].url, publicUrl);
  await assert.rejects(media.probePlaylist(publicUrl, { runner: async () => 'bad json' }), { statusCode: 502 });
});

test('playlist strips local, reserved and mixed DNS targets before returning entries', async () => {
  const unsafe = ['http://127.0.0.1/', 'http://[::1]/', 'http://10.0.0.1/', 'http://192.168.1.1/',
    'http://169.254.169.254/', 'http://localhost/', 'http://192.0.2.1/', 'http://mixed.test/', 'ftp://8.8.8.8/'];
  const result = await media.probePlaylist(publicUrl, {
    allowPrivateNetwork: true,
    dnsLookup: async () => [{ address: '8.8.8.8' }, { address: '172.16.0.1' }],
    runner: async () => ({ entries: [...unsafe.map(url => ({ url })),
      { webpage_url: unsafe[0] }, { url: publicUrl, thumbnail: unsafe[1] }] })
  });
  assert.equal(result.count, 1);
  assert.deepEqual(result.entries.map(entry => entry.url), [publicUrl]);
  assert.equal(result.entries[0].thumbnail, null);
});

test('playlist reopens with only failed rows selected after closing mid-dispatch', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/ui/app.js'), 'utf8');
  const picker = source.slice(source.indexOf('let playlistProbe ='), source.indexOf('function bindMediaOptions'));
  const rows = ['one', 'two'].map(id => ({
    value: publicUrl + '/' + id, checked: true, nextElementSibling: { textContent: id }
  }));
  const elements = {
    '#playlist-url': { value: publicUrl, focus() {} },
    '#playlist-items': { replaceChildren() { rows.length = 0; } },
    '#playlist-results': { classList: { add() {} } },
    '#playlist-queue': { focus() {} }, '#playlist-status': {}, '#playlist-quality': {},
    '#playlist-search': {}, '#playlist-fetch': {}
  };
  let visible = true;
  const requests = [];
  const ui = require('node:vm').runInNewContext(picker + '\n({openPlaylist, queuePlaylist})', {
    $: id => elements[id], $$: selector => selector.includes(':checked') ? rows.filter(r => r.checked) : rows,
    openModal() { visible = true; }, closeModal() { visible = false; },
    t: key => key, renderAll() {}, showToast() {},
    async apiFetch(route, { body }) {
      requests.push(JSON.parse(body).url);
      if (requests.length === 2) {
        throw new Error('offline');
      }
      return {};
    }
  });
  const dispatch = ui.queuePlaylist();
  visible = false;
  await dispatch;
  assert.equal(visible, false);
  ui.openPlaylist();
  ui.openPlaylist(publicUrl);
  assert.deepEqual(rows.map(row => row.checked), [false, true]);
  assert.equal(elements['#playlist-status'].textContent, 'playlist.partial');
  await ui.queuePlaylist();
  assert.deepEqual(requests, [publicUrl + '/one', publicUrl + '/two', publicUrl + '/two']);
  assert.equal(visible, false);
  ui.openPlaylist();
  assert.equal(rows.length, 0);
});

test('subtitle wildcard is rejected regardless of case or position', async t => {
  const { api } = await bridge(t);
  for (const lang of ['all', 'ALL', 'aLl']) {
    const options = { subtitleLangs: ['tr', lang, 'en'] };
    assert.throws(() => media.appendLanguageArgs([], options, true), { statusCode: 400 });
    await api('downloads', { url: publicUrl, autoStart: false, ...options }, 400);
  }
});

test('download API keeps language choices and builds preferred formats with fallback', async t => {
  const { api, store } = await bridge(t);
  const options = { subtitleLangs: ['tr', 'en'], embedSubtitles: true, audioLang: 'en-US' };
  const { download } = await api('downloads', { url: publicUrl, autoStart: false, ...options }, 201);
  const task = store.getDownload(download.id);
  assert.equal(task.isMedia, true);
  assert.deepEqual(media.normalizeMediaLanguages(task), options);
  const args = media.appendLanguageArgs(['-f', 'bv*+ba/b'], task, true);
  assert.deepEqual(args, ['-f', 'bv+ba[language=en-US]/b[language=en-US]/bv*+ba/b',
    '--write-subs', '--write-auto-subs', '--sub-langs', 'tr,en', '--embed-subs']);
  const noMux = media.appendLanguageArgs(['-f', 'ba/b'], { ...options, audioLang: 'original' }, false);
  assert.ok(!noMux.includes('--embed-subs'));
  assert.deepEqual(noMux.slice(-2), ['-S', 'lang']);
  assert.deepEqual(media.normalizeMediaLanguages({
    subtitleLangs: ['tr', 'tr', 'en', 'zh-Hant', 'es-419', 'fra', 'de']
  }).subtitleLangs, ['tr', 'en', 'zh-Hant', 'es-419', 'fra']);
});

test('API and engine reject malformed languages and shell payloads', async t => {
  const { api } = await bridge(t);
  for (const options of [{ subtitleLangs: ['en', 'tr;whoami'] }, { subtitleLangs: 'tr,en' },
    { audioLang: '$(id)' }, { audioLang: '--exec' }, { audioLang: 'en\n' }, { embedSubtitles: 'true' }]) {
    await api('downloads', { url: publicUrl, autoStart: false, ...options }, 400);
    assert.throws(() => media.appendLanguageArgs(['-f', 'ba'], options, true), { statusCode: 400 });
    assert.throws(() => new media.MediaDownloadJob(options), { statusCode: 400 });
  }
});
