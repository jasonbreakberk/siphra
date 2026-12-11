'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer } = require('../src/server');
const { HttpDownloadJob } = require('../src/engine/httpDownloader');
const { MediaDownloadJob } = require('../src/engine/mediaEngine');
const { detectCategory } = require('../src/engine/categorizer');
const { createStore } = require('../src/engine/store');

function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'siphra-astra-'));
  t.after(async () => {
    if (t.server) await t.server.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return dir;
}

async function fixture(t) {
  const dataDir = directory(t);
  const apiToken = 'astra-test-local-token';
  const srv = await startServer({ port: 0, dataDir, apiToken });
  srv.store.updateSettings({ baseDownloadDir: dataDir, autoStartQueued: false });
  t.server = srv;
  const request = async (route, body, method = body ? 'POST' : 'GET', headers = {}) => {
    const res = await fetch(srv.url + '/api/' + route, {
      method, body: body ? JSON.stringify(body) : undefined,
      headers: { 'Content-Type': 'application/json', 'X-Siphra-Token': apiToken, ...headers }
    });
    return res.json();
  };
  return { srv, dataDir, request };
}

test('cancel leaves generic neighbors intact even when legacy tempPath names one', t => {
  const dir = directory(t);
  const store = createStore(dir).init();
  const savePath = path.join(dir, 'sample.iso');
  const task = store.createDownload({ url: 'https://example.org/sample.iso', savePath });
  const foreign = ['.part', '.ytdl', '.voltdm.part', '.voltdm.json'].map(s => savePath + s);
  for (const file of [...foreign, task.tempPath]) fs.writeFileSync(file, 'keep');
  store.updateDownload(task.id, { tempPath: foreign[0], status: 'canceled' }, { sync: true });
  store.releaseLock();
  assert.equal(fs.existsSync(task.tempPath), false);
  for (const file of foreign) assert.equal(fs.readFileSync(file, 'utf8'), 'keep');
});

for (const policy of ['overwrite', 'rename', 'copy']) {
  test('publication wins over concurrent controls on ' + policy, async t => {
    const savePath = path.join(directory(t), 'file.bin');
    const job = new HttpDownloadJob({ id: 'race', url: 'https://example.org/file.bin',
      savePath, collisionPolicy: policy });
    fs.writeFileSync(job.tempPath, 'complete');
    if (policy === 'copy') t.mock.method(fs.promises, 'link', async () => {
      throw Object.assign(new Error('unsupported'), { code: 'EXDEV' });
    });
    const publish = job._publishTempFileSafely.bind(job);
    let controls;
    job._publishTempFileSafely = async hash => {
      const file = await publish(hash);
      assert.equal(job.status, 'publishing');
      controls = Promise.all([job.pause(), job.cancel()]);
      return file;
    };
    assert.equal((await job._finalizeDownload()).status, 'completed');
    for (const result of await controls) assert.equal(result.status, 'completed');
    assert.equal(fs.readFileSync(savePath, 'utf8'), 'complete');
  });
}

test('HLS propagates a failed write and closes its output', { timeout: 3000 }, async t => {
  let closed = false;
  t.mock.method(fs.promises, 'open', async () => ({
    async writeFile() { throw new Error('ENOSPC'); },
    async close() { closed = true; }
  }));
  await assert.rejects(MediaDownloadJob.prototype._concatSegmentsRaw.call(
    {}, directory(t), 0, Buffer.from('init'), 'out.ts'), /ENOSPC/);
  assert.ok(closed);
});

test('filename and URL skip disabled matches and use the configured folder', () => {
  const categories = [
    { id: 'video', enabled: false, extensions: ['abc'], folder: 'Disabled' },
    { id: 'music', enabled: true, extensions: ['abc'], folder: 'Custom' }
  ];
  for (const name of ['clip.ABC', '']) {
    const result = detectCategory(name, '', null, false, categories, 'https://example.org/clip.abc');
    assert.equal(result.id, 'music');
    assert.equal(result.folder, 'Custom');
  }
});

test('bridge rolls back disk failures, allows retry and deduplicates persisted tasks', async t => {
  const { srv, dataDir, request } = await fixture(t);
  const body = { url: 'http://127.0.0.1/file.bin', clientJobId: 'job1', autoStart: false };
  const fail = t.mock.method(srv.store, '_persistDownloadsNow', () => { throw new Error('ENOSPC'); });
  const failed = await request('downloads', body);
  fail.mock.restore();
  assert.equal(failed.accepted, false, JSON.stringify(failed));
  const check = await request('bridge/job/job1');
  assert.equal(check.status, 'failed', JSON.stringify(check));
  assert.equal(check.accepted, false);
  const result = await request('downloads', body);
  assert.equal(result.accepted, true, JSON.stringify(result));
  assert.equal(result.status, 'persisted');
  assert.equal(result.download.status, 'queued');
  const disk = JSON.parse(fs.readFileSync(path.join(dataDir, 'downloads.json')));
  assert.equal(disk.downloads[0].id, result.download.id);
  assert.equal((await request('downloads', body)).download.id, result.download.id);
  assert.equal((await request('bridge/job/job1')).accepted, true);
  await request('bridge/job/job1/cancel', {});
  assert.equal((await request('bridge/job/job1')).accepted, false);
  assert.equal((await request('downloads', { ...body, browserPaused: false })).accepted, false);
});

test('cancel during acceptance never hands off or creates a task', { timeout: 5000 }, async t => {
  const { request, srv } = await fixture(t);
  let release, entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  t.mock.method(require('node:dns').promises, 'lookup', () => {
    entered();
    return new Promise(resolve => { release = resolve; });
  });
  const pending = request('downloads', { url: 'https://handoff.example/file.bin',
    allowPrivateNetwork: false, clientJobId: 'pending', autoStart: false });
  await waiting;
  try {
    const check = await request('bridge/job/pending');
    assert.equal(check.status, 'accepting');
    assert.equal(check.accepted, false);
    assert.equal(check.download, null);
    await request('bridge/job/pending/cancel', {});
  } finally {
    release([{ address: '93.184.216.34', family: 4 }]);
  }
  assert.equal((await pending).accepted, false);
  assert.equal((await request('bridge/job/pending')).status, 'canceled');
  assert.equal(srv.store.getAllDownloads().length, 0);
});

test('unavailable Windows startup integration does not commit settings', async t => {
  const { request, srv } = await fixture(t);
  const before = srv.store.getSettings().launchOnStartup;
  const result = await request('settings', { launchOnStartup: !before });
  assert.equal(result.ok, false);
  assert.equal(srv.store.getSettings().launchOnStartup, before);
});

test('scheduler runs a future queue item while preserving explicit pause', { timeout: 5000 }, async t => {
  const { srv, request } = await fixture(t);
  const started = [];
  srv.store.setTaskRunner(task => {
    started.push([task.id, Date.now()]);
    srv.store.updateDownload(task.id, { status: 'paused' });
  });
  const body = { url: 'http://127.0.0.1/later.bin', autoStart: false, scheduledAt: Date.now() + 250 };
  const queued = await request('downloads', body);
  assert.equal(queued.download.status, 'queued');
  assert.equal((await request('downloads', { ...body, paused: true })).download.status, 'paused');
  await request('downloads', { ...body, scheduledAt: null });
  srv.store.scheduleQueue();
  assert.equal(started.length, 0);
  await new Promise(resolve => setTimeout(resolve, 1600));
  assert.equal(started.length, 1);
  assert.equal(started[0][0], queued.download.id);
  assert.ok(started[0][1] >= body.scheduledAt);
});

test('revocation survives restart and blocks automatic pairing', async t => {
  const { srv, dataDir, request } = await fixture(t);
  const headers = { Origin: 'chrome-extension://' + 'a'.repeat(32),
    'X-Siphra-Client': 'siphra-extension', 'X-Siphra-Client-Instance': 'test-instance' };
  const pair = url => fetch(url + '/api/pair/auto', { method: 'POST', headers, body: '{}' });
  const client = await (await pair(srv.url)).json();
  assert.ok(client.clientId, JSON.stringify(client));
  assert.equal((await request('pair/clients/' + encodeURIComponent(client.clientId), null, 'DELETE')).revoked, true);
  await srv.close();
  const restarted = await startServer({ port: 0, dataDir });
  try { assert.equal((await pair(restarted.url)).status, 403); }
  finally { await restarted.close(); }
});
