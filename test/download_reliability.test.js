'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { HttpDownloadJob } = require('../src/engine/httpDownloader');
const { MediaDownloadJob } = require('../src/engine/mediaEngine');

function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'siphra-reliability-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function localServer(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return 'http://127.0.0.1:' + server.address().port;
}

test('HTTP rejects truncated files and uncommitted bytes even with completed flags', async t => {
  const savePath = path.join(directory(t), 'final.bin');
  const job = new HttpDownloadJob({
    id: 'gap', url: 'https://example.org/file', savePath, totalBytes: 6, supportsRanges: true,
    segments: [{ startByte: 0, endByte: 5, currentByte: 6, status: 'completed' }]
  });
  fs.writeFileSync(job.tempPath, 'abc');
  await assert.rejects(job._finalizeDownload(), /size mismatch/);
  fs.appendFileSync(job.tempPath, 'def');
  job.segments[0].committedByte = 3;
  await assert.rejects(job._finalizeDownload(), /Incomplete download segment/);
  assert.notEqual(job.status, 'completed');
  assert.equal(fs.existsSync(savePath), false);
});

test('media rejects a short 200 and a partial 206 that cannot be resumed', async t => {
  const url = await localServer(t, (req, res) => {
    if (req.url === '/range') res.writeHead(206, { 'Content-Range': 'bytes 0-2/6', 'Content-Length': 3 });
    res.end('abc');
  });
  const job = new MediaDownloadJob({ id: 'short', allowPrivateNetwork: true });
  const dest = path.join(directory(t), 'video.mp4');
  await assert.rejects(job._downloadDirectStreamNode(url, {}, dest, {
    disableParallelRange: true, knownTotalBytes: 6
  }), /Content-Length mismatch/);
  await assert.rejects(job._downloadDirectStreamNode(url + '/range', {}, dest, {
    disableParallelRange: true
  }), /Content-Range|Eksik/);
  assert.equal(fs.existsSync(dest), false);
});

test('media checks the assembled SHA-256 before replacing an existing file', async t => {
  const dir = directory(t);
  const dest = path.join(dir, 'video.ts');
  fs.writeFileSync(dest, 'original');
  fs.writeFileSync(path.join(dir, 'seg_000000.ts'), 'video');
  const task = { id: 'hash', collisionPolicy: 'overwrite' };
  const bad = new MediaDownloadJob({ ...task, checksum: '0'.repeat(64) });
  bad._run = () => bad._concatSegmentsRaw(dir, 1, null, dest);
  await bad.start().whenSettled();
  assert.equal(bad.status, 'failed');
  assert.match(bad.task.error, /SHA-256 checksum mismatch/);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'original');
  const expectedSha256 = createHash('sha256').update('video').digest('hex');
  const good = new MediaDownloadJob({ ...task, expectedSha256 });
  await good._concatSegmentsRaw(dir, 1, null, dest);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'video');
});

test('YouTube mirror errors still reach the original host unless aborted', async () => {
  const job = new MediaDownloadJob({ id: 'mirrors' });
  const url = 'https://rr1---sn-a.googlevideo.com/video?mn=sn-a,sn-b';
  const attempts = [];
  job._downloadDirectStreamNode = async candidate => {
    attempts.push(candidate);
    if (candidate !== url) throw new Error('HTTP 403 from mirror');
    return 'ok';
  };
  assert.equal(await job._downloadWithMirrors({ url }, {}, 'output'), 'ok');
  assert.deepEqual(attempts, [...job._expandMirrorUrls(url).slice(1), url]);
  job._downloadDirectStreamNode = async candidate => {
    assert.notEqual(candidate, url);
    throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  };
  await assert.rejects(job._downloadWithMirrors({ url }, {}, 'output'), /aborted/);
});

test('range relay falls back to original after an unusable mirror response', async t => {
  const base = await localServer(t, (req, res) => {
    if (req.url === '/mirror') return res.writeHead(302).end();
    res.end('original');
  });
  const job = new MediaDownloadJob({ id: 'relay', allowPrivateNetwork: true });
  job._expandMirrorUrls = url => [url, base + '/mirror'];
  const relay = await job._startLocalRangeRelay({ video: { url: base + '/source' } }, () => ({}));
  t.after(() => relay.close());
  const response = await fetch(relay.baseUrl + '/video');
  assert.equal(await response.text(), 'original');
});
