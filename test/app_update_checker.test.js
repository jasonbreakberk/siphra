'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { startServer, compareVersions } = require('../src/server');
const { version: current } = require('../package.json');

test('semantic versions, prerelease identifiers and metadata', () => {
  const ordered = ['0.1.1-alpha', '0.1.2-alpha', '0.1.2-alpha.2', '0.1.2-alpha.10',
    '0.1.2-alpha.beta', '0.1.2', '0.2.0-beta', '0.10.0'];
  for (let i = 1; i < ordered.length; i++) {
    assert.equal(compareVersions(ordered[i - 1], ordered[i]), -1);
    assert.equal(compareVersions(ordered[i], ordered[i - 1]), 1);
  }
  assert.equal(compareVersions('v1.0.0+build', '1.0.0'), 0);
  assert.throws(() => compareVersions('1.0.0-01', current));
});

test('admin only, latest published version, cache, force and recovery', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'siphra-update-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 }));
  const apiToken = 'test-admin-update-token';
  const calls = [];
  const publishedAt = '2026-12-13T00:00:00Z';
  let releases = [{ tag_name: 'v0.1.0' }, { tag_name: 'invalid' },
    { tag_name: 'v9.0.0', draft: true }, { tag_name: 'v0.1.2-alpha', prerelease: true, published_at: publishedAt }];
  const srv = await startServer({ port: 0, dataDir, apiToken, fetchReleases: async url => {
    calls.push(url);
    if (!releases) throw new Error('offline');
    return Response.json(releases);
  } });
  t.after(() => srv.close());
  const get = (query = '', token = apiToken) => fetch(srv.url + '/api/app/check-update' + query,
    { headers: { 'X-Siphra-Token': token } });
  assert.equal((await get('', '')).status, 401);
  assert.equal((await get('', srv.store.getSettings().extensionToken)).status, 403);
  assert.equal(calls.length, 0);
  const now = Date.now();
  let elapsed = 0;
  t.mock.method(Date, 'now', () => now + elapsed);
  const first = await (await get()).json();
  assert.deepEqual(first, {
    ok: true, current, latest: '0.1.2-alpha', prerelease: true, publishedAt,
    updateAvailable: compareVersions('0.1.2-alpha', current) > 0,
    releaseUrl: 'https://github.com/jasonbreakberk/siphra/releases/tag/v0.1.2-alpha'
  });
  elapsed = 15 * 60 * 1000 - 1;
  assert.deepEqual(await (await get()).json(), first);
  assert.deepEqual(calls, ['https://api.github.com/repos/jasonbreakberk/siphra/releases']);
  elapsed++;
  assert.deepEqual(await (await get()).json(), first);
  assert.equal(calls.length, 2);
  releases = null;
  assert.deepEqual(await (await get('?force=1')).json(), { ok: false, current, error: 'offline' });
  releases = [{ tag_name: current }];
  assert.equal((await (await get('?force=1')).json()).updateAvailable, false);
  assert.equal((await (await get()).json()).latest, current);
  assert.equal(calls.length, 4);
});

test('TR and EN update labels and emoji gate', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '../src', file), 'utf8');
  const js = read('ui/app.js');
  for (const key of ['checkApp', 'appCurrent', 'appAvailable', 'appFailed', 'appRelease', 'appBadge']) {
    const labels = js.split('\n').filter(line => line.includes("'settings." + key + "':"));
    assert.equal(labels.length, 2, key);
    assert.deepEqual(labels[0].match(/\{\w+\}/g), labels[1].match(/\{\w+\}/g));
  }
  assert.match(js, /Siphra Güncellemesini Denetle/);
  assert.match(js, /Check for Siphra Update/);
  for (const file of ['ui/app.js', 'ui/index.html', 'ui/styles.css', 'server/index.js']) {
    assert.doesNotMatch(read(file), /[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u20E3]/u, file);
  }
});
