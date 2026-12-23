'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const media = require('../src/engine/mediaEngine');
const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const app = source('src/ui/app.js');
const html = source('src/ui/index.html');
const engine = source('src/engine/mediaEngine.js');
function section(text, start, end) {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return text.slice(from, to);
}

test('playlist quality values match the video selector and audio target', () => {
  const select = section(html, '<select id="playlist-quality"', '</select>');
  assert.deepEqual([...select.matchAll(/option value="([^"]+)"/g)].map(m => m[1]),
    ['best', '2160p', '1080p', '720p', 'audio-mp3', 'audio-m4a']);
  assert.match(engine, /'2160p': 'bv\*\[height<=2160\]/);
  for (const ext of ['mp3', 'm4a']) {
    const job = new media.MediaDownloadJob({ quality: 'audio-' + ext, savePath: path.join(__dirname, 'track.mp3') });
    assert.equal(job._resolveTargetOutput().ext, ext);
  }
});

test('playlist detection preserves single videos and ignores unrelated text', () => {
  const kind = vm.runInNewContext(section(app, 'function playlistUrlKind', 'function updatePlaylistAction') +
    '\nplaylistUrlKind', { URL });
  for (const url of ['https://youtube.com/playlist?list=A', 'https://soundcloud.com/user/sets/example',
    'https://example.org/?list=abc']) assert.equal(kind(url), 'playlist');
  for (const url of ['https://youtube.com/watch?v=abc&list=A', 'https://youtu.be/abc?list=A'])
    assert.equal(kind(url), 'mixed');
  for (const url of ['https://youtube.com/watch?v=abc', 'https://example.org/?playlist=x',
    'file:///playlist', 'invalid']) assert.equal(kind(url), null);
});

test('playlist dispatch sends selected subtitle preferences only with video', async () => {
  const picker = section(app, 'let playlistProbe =', 'function bindMediaOptions');
  for (const quality of ['2160p', 'best', 'audio-mp3', 'audio-m4a']) {
    const audio = quality.startsWith('audio-');
    const elements = {
      '#playlist-quality': { value: quality }, '#playlist-url': { value: 'list' }, '#playlist-queue': {},
      '#add-sub-tr': { checked: true, value: 'tr' }, '#add-sub-en': { checked: true, value: 'en' },
      '#add-embed-subs': { checked: quality !== 'best' }
    };
    const requests = [];
    const rows = ['a', 'b'].map(value => ({ value, checked: true, nextElementSibling: { textContent: value } }));
    const queue = vm.runInNewContext(picker + '\nqueuePlaylist', {
      $: key => elements[key], $$: key => key.includes(':checked') ? rows.filter(r => r.checked) : [],
      t: key => key, closeModal() {}, showToast() {}, renderAll() {},
      async apiFetch(route, options) { requests.push(JSON.parse(options.body)); return {}; }
    });
    await queue();
    assert.equal(requests.length, 2);
    for (const body of requests) {
      assert.equal(body.quality, quality);
      assert.equal(body.audioOnly, audio);
      assert.deepEqual(body.subtitleLangs, audio ? undefined : ['tr', 'en']);
      assert.equal(body.embedSubtitles, audio ? undefined : quality !== 'best');
    }
  }
});

test('audio tags require FFmpeg and cover fallback keeps metadata', () => {
  for (const ext of ['mp3', 'm4a']) {
    const target = { audioOnly: true, ext };
    assert.deepEqual(media.audioTagArgs(target, true),
      ['--embed-metadata', '--embed-thumbnail', '--convert-thumbnails', 'jpg']);
    assert.deepEqual(media.audioTagArgs(target, true, false), ['--embed-metadata']);
    assert.deepEqual(media.audioTagArgs(target, false), []);
  }
  assert.deepEqual(media.audioTagArgs({ audioOnly: false, ext: 'mp4' }, true), []);
  assert.deepEqual(media.audioMetadataArgs({ mediaInfo: { title: 'A & B', album: 'one' } }, { artist: 'x "y"' }),
    ['-metadata', 'title=A & B', '-metadata', 'artist=x "y"', '-metadata', 'album=one']);
});

test('cover errors retry once through the same relay, unrelated errors propagate', async () => {
  const code = section(engine, 'let cover = audioTagArgs', 'const spawnAttempt =');
  for (const [message, processor, retry] of [
    ['ERROR: Could not convert thumbnail', '', true],
    ['ERROR: Postprocessing: ffmpeg failed', 'EmbedThumbnail', true],
    ['WARNING: thumbnail missing\nERROR: network failed', '', false]
  ]) {
    const attempts = [];
    // Simulate the processor state reported by yt-dlp before the first exit.
    const invoke = vm.runInNewContext(code + '\nasync function spawnAttempt(flags) {' +
      'record(cover, flags); processor = stage; if (cover) throw new Error(message); }\nrunAttempt', {
      ...media, target: { audioOnly: true, ext: 'mp3' }, binStatus: { ffmpegReady: true },
      args: ['-o', 'track.%(ext)s'], detectedFinalPath: null, message, stage: processor,
      _openYtDlpRelay: async () => ({ url: 'proxy', close() {} }),
      record: (cover, flags) => attempts.push([cover, ...flags])
    });
    if (retry) await invoke();
    else await assert.rejects(invoke(), /network failed/);
    assert.deepEqual(attempts, retry ? [[true, '--proxy', 'proxy'], [false, '--proxy', 'proxy']] : [[true, '--proxy', 'proxy']]);
  }
});

test('TR and EN keys match and modified sources contain no emoji', () => {
  const { tr, en } = vm.runInNewContext(section(app, 'const I18N =', 'const VALID_ACCENT_THEMES') + '\nI18N');
  assert.deepEqual(Object.keys(tr).sort(), Object.keys(en).sort());
  for (const content of [app, html, engine, source('src/server/index.js'), source('test/v013_features.test.js')])
    assert.doesNotMatch(content, /[\p{Extended_Pictographic}\u{2600}-\u{27BF}]/u);
});

const { startServer } = require('../src/server');
const { EventEmitter } = require('node:events');
const { sanitizeCustomRuleFolder } = require('../src/ui/ruleFolder');
const { tr, en } = vm.runInNewContext(section(app, 'const I18N =', 'const VALID_ACCENT_THEMES') + '\nI18N');

async function fixture(t, probeUrl) {
  const dataDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'siphra-013-'));

  const apiToken = 'local-test-admin-v013';
  const started = [];
  const httpDownloader = {
    start(task) {
      started.push(task.id);
      return new EventEmitter();
    }
  };
  const server = await startServer({ port: 0, apiToken, dataDir, httpDownloader: { httpDownloader, probeUrl }, mediaEngine: {} });
  t.after(async () => {
    await server.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  });
  const { store } = server;
  store.updateSettings({ baseDownloadDir: dataDir });
  const extension = store.getSettings().extensionToken;
  async function api(route, body, expected = 200, token = apiToken) {
    const response = await fetch(server.url + '/api/' + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-Siphra-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(3000)
    });
    const result = await response.json();
    assert.equal(response.status, expected, route + ': ' + JSON.stringify(result));
    return result;
  }
  function intercept(expected = 202) {
    return api('downloads', {
      source: 'browser-intercept', url: 'https://8.8.8.8/file.iso?sig=query-secret',
      filename: 'file.iso', headersOrigin: 'https://8.8.8.8',
      headers: { Cookie: 'sid=cookie-secret', Authorization: 'Bearer auth-secret',
        Referer: 'https://8.8.8.8/page?key=ref-secret' }
    }, expected, extension);
  }
  const pending = async () => (await api('pending-downloads')).items;
  return { api, intercept, pending, started, store, extension, dataDir, server };
}

test('custom folders preserve nested paths and reject traversal and absolute paths', async t => {
  const { store, api, dataDir } = await fixture(t);
  const folder = 'ISOs/Linux';
  assert.equal(sanitizeCustomRuleFolder(folder), folder);
  const invalid = ['../evil', 'a/../evil', 'C:\\Windows', '/etc', '\\\\host\\share'];
  for (const value of invalid) assert.equal(sanitizeCustomRuleFolder(value), null);
  store.updateSettings({ customCategoryRules: [...invalid, folder].map(folder => ({ folder, extensionPattern: 'iso' })) });
  assert.deepEqual(store.getSettings().customCategoryRules.map(rule => rule.folder), [folder]);
  const { task } = await api('downloads', { url: 'https://8.8.8.8/linux.iso', paused: true }, 201);
  assert.equal(task.savePath, path.join(dataDir, 'ISOs', 'Linux', 'linux.iso'));
});

test('media defaults yield to custom folders while explicit user categories win', async t => {
  const { store, api, dataDir } = await fixture(t);
  store.updateSettings({ customCategoryRules: [{ domainPattern: '8.8.8.8', folder: 'Media/Clips' }] });
  for (const audioOnly of [false, true]) {
    const category = audioOnly ? 'Music' : 'Video';
    for (const [source, choice, folder] of [
      ['extension-overlay', category, 'Media/Clips'], ['ui', undefined, 'Media/Clips'], ['ui', category, category]
    ]) {
      const { task } = await api('downloads', {
        source, category: choice, isMedia: true, audioOnly, paused: true,
        url: 'https://8.8.8.8/watch/' + store.getAllDownloads().length
      }, 201);
      assert.equal(path.dirname(task.savePath), path.join(dataDir, folder));
    }
  }
});

test('expired links recognize HTTP failures and token expiry without matching unrelated errors', () => {
  const expired = vm.runInNewContext(section(app, 'function isExpiredLink', 'function buildRowActionsHtml') + '\nisExpiredLink');
  for (const error of [{ httpStatus: 403 }, { error: { message: 'HTTP 410 Gone' } }, { errorCode: 'EXPIRED_TOKEN' }])
    assert.equal(expired({ status: 'failed', ...error }), true);
  assert.equal(expired({ status: 'expired_url' }), true);
  assert.equal(expired({ status: 'failed', error: 'timeout after 4030 ms' }), false);
  assert.equal(expired({ status: 'completed', httpStatus: 410 }), false);
});

test('refresh hints condition resume on file identity and explain a restart in both languages', () => {
  assert.match(tr['confirm.refreshMsg'], /dosya aynıysa .*kaydedilen baytlardan devam eder\. Dosya değiştiyse .*baştan başlar/i);
  assert.match(en['confirm.refreshMsg'], /If the remote file matches, .*resumes from the saved bytes\. If the file changed, .*restarts from the beginning/i);
});

test('browser interception defaults to confirmation and redacts both previews', async t => {
  const { store, intercept, pending, started } = await fixture(t);
  assert.equal(store.getSettings().confirmBeforeDownload, true);
  const result = await intercept();
  assert.ok(result.item.id);
  assert.deepEqual(result, { ok: true, pending: true, pendingId: result.item.id, item: result.item });
  assert.equal(result.item.filename, 'file.iso');
  assert.doesNotMatch(JSON.stringify(result.item), /cookie|authorization|secret|Bearer|\?/i);
  assert.deepEqual(await pending(), [result.item]);
  assert.equal(store.getAllDownloads().length, 0);
  assert.deepEqual(started, []);
});

test('extension cannot list, confirm or cancel pending downloads', async t => {
  const { intercept, api, extension, pending } = await fixture(t);
  const { pendingId, item } = await intercept();
  const route = 'pending-downloads/' + pendingId;
  await api('pending-downloads', undefined, 403, extension);
  await api(route + '/confirm', { mode: 'start' }, 403, extension);
  await api(route + '/cancel', {}, 403, extension);
  assert.deepEqual(await pending(), [item]);
});

test('later consumes the preview and persists edits without starting', async t => {
  const { intercept, api, dataDir, store, started, pending } = await fixture(t);
  const { pendingId } = await intercept();
  const edits = { mode: 'later', filename: 'edited.iso', category: 'Documents', saveDir: path.join(dataDir, 'edited') };
  const { task } = await api('pending-downloads/' + pendingId + '/confirm', edits);
  const saved = store.getDownload(task.id);
  assert.equal(saved.status, 'paused');
  assert.equal(saved.filename, edits.filename);
  assert.equal(saved.category, edits.category);
  assert.equal(saved.savePath, path.join(edits.saveDir, edits.filename));
  assert.deepEqual(started, []);
  assert.deepEqual(await pending(), []);
});

test('start sends the confirmed task to the HTTP engine exactly once', async t => {
  const { intercept, api, started, pending, store } = await fixture(t);
  const { pendingId } = await intercept();
  const route = 'pending-downloads/' + pendingId + '/confirm';
  const { task } = await api(route, { mode: 'start' });
  assert.ok(store.getDownload(task.id));
  await api(route, { mode: 'start' }, 404);
  assert.deepEqual(await pending(), []);
  assert.deepEqual(started, [task.id]);
});

test('cancel removes the pending item without creating a task', async t => {
  const { intercept, api, store, pending } = await fixture(t);
  const { pendingId } = await intercept();
  const route = 'pending-downloads/' + pendingId;
  assert.deepEqual(await api(route + '/cancel', {}), { ok: true });
  assert.deepEqual(await pending(), []);
  await api(route + '/confirm', { mode: 'later' }, 404);
  assert.equal(store.getAllDownloads().length, 0);
});

test('disabled confirmation hands the browser download directly to the engine', async t => {
  const { store, intercept, pending, started } = await fixture(t);
  store.updateSettings({ confirmBeforeDownload: false });
  const { task, pendingId } = await intercept(201);
  assert.equal(pendingId, undefined);
  assert.ok(store.getDownload(task.id));
  assert.deepEqual(await pending(), []);
  assert.deepEqual(started, [task.id]);
});

test('confirmation controls bind all actions and persist the localized setting', () => {
  assert.match(html, /id="confirmDownloadModal"[^>]*role="dialog"/);
  assert.match(html, /type="checkbox" id="settingConfirmBeforeDownload"[^>]*checked/);
  assert.ok(app.includes("$('#settingConfirmBeforeDownload').checked = state.settings.confirmBeforeDownload !== false"));
  assert.ok(app.includes("confirmBeforeDownload: $('#settingConfirmBeforeDownload').checked"));
  assert.ok(app.includes('bindPendingDownloads();'));
  const actions = [];
  const clicks = {};
  vm.runInNewContext(section(app, 'function bindPendingDownloads', 'function openModal') + '\nbindPendingDownloads()', {
    $(selector) {
      assert.ok(html.includes('id="' + selector.slice(1) + '"'));
      return { addEventListener(event, fn) { if (event === 'click') clicks[selector] = fn; } };
    },
    updatePendingFolder() {},
    submitPendingDownload: mode => actions.push(mode)
  });
  for (const button of ['Start', 'Later', 'Cancel']) clicks['#confirmDownload' + button]();
  assert.deepEqual(actions, ['start', 'later', 'cancel']);
  for (const dict of [tr, en]) {
    for (const key of ['settings.confirmBeforeDownload', 'downloadInfo.title', 'downloadInfo.start', 'downloadInfo.later'])
      assert.ok(dict[key]?.trim(), key);
  }
});

test('WS and SSE delegate unique items to WebView2 and retain browser confirmation', () => {
  for (const transport of ['ws', 'es']) {
    const handler = section(app, transport + '.onmessage =', '};');
    assert.ok(handler.includes('handleServerEvent(JSON.parse(ev.data))'));
  }
  for (const desktop of [true, false]) {
    const messages = [];
    const opened = [];
    const filename = { focus() {} };
    const modal = {
      id: 'confirmDownloadModal', setAttribute() {},
      classList: { remove: name => opened.push(name), toggle() {} },
      replaceChildren() {}
    };
    const context = {
      state: { health: { online: true } }, isConfirmPopupMode: false,
      window: desktop ? { chrome: { webview: { postMessage: msg => messages.push({ ...msg }) } } } : {},
      document: {}, categoryList: () => [], Option: class {}, t: key => key,
      $: selector => selector === '#confirmDownloadFilename' ? filename : modal,
      $$: () => [], closeModal: () => opened.push('closed')
    };
    const dispatch = vm.runInNewContext(
      section(app, 'function isDesktopWebView', 'if (isConfirmPopupMode') +
      section(app, 'function handleServerEvent', 'async function connectLiveStream') +
      section(app, 'let pendingConfirmQueue', 'async function syncPendingDownloads') +
      '\nhandleServerEvent', context);
    for (const id of ['a', 'a', 'b']) dispatch({ event: 'pending_download', data: { id, filename: id } });
    assert.equal(filename.value, desktop ? undefined : 'a');
    for (const id of ['a', 'b']) dispatch({ event: 'pending_download_resolved', data: { id } });
    assert.deepEqual(messages, desktop ? ['a', 'b'].map(id => ({ type: 'openConfirmPopup', id })) : []);
    assert.deepEqual(opened, desktop ? [] : ['hidden', 'hidden', 'closed']);
  }
});

test('application, extension and test sources are emoji-free', () => {
  for (const root of ['src', 'extensions', 'test']) {
    for (const file of fs.readdirSync(path.join(__dirname, '..', root), { recursive: true })) {
      if (!/\.(?:[cm]?js|html|css|json|svg)$/i.test(file)) continue;
      const name = path.join(root, file);
      assert.doesNotMatch(source(name), /[\p{Extended_Pictographic}\p{Regional_Indicator}\u{2600}-\u{27BF}\u20E3]/u, name);
    }
  }
});

test('video tiers select a format without consulting staging paths', () => {
  const normalize = vm.runInNewContext(section(engine, 'function qualityBadgeForHeight', 'function buildProbeResponseFromInfo') + '\nnormalizeYtDlpFormats');
  const formats = [{ format_id: '22', height: 720, vcodec: 'avc1', acodec: 'aac', filesize: 123 }];
  assert.equal(normalize({ formats }).find(q => q.id === '720p').formatId, '22');
});

test('only verified media can override staging fallback', t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'siphra-stage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const job = new media.MediaDownloadJob({ savePath: path.join(dir, 'video.mp4') });
  const find = name => job._findVerifiedOutputInStaging(dir, path.join(dir, name), 'mp4');
  for (const name of ['video.f137.mp4', 'video.temp.mp4', 'video.json']) fs.writeFileSync(path.join(dir, name), 'x');
  assert.equal(find('video.f137.mp4'), null);
  for (const name of ['video.webm', 'other.mp4']) fs.writeFileSync(path.join(dir, name), 'x');
  assert.equal(find('video.webm'), path.join(dir, 'video.webm'));
  assert.equal(find('video.json'), path.join(dir, 'other.mp4'));
});

test('directory guard rejects siblings but allows names starting with two dots', () => {
  const { assertSafeDirectoryNoSymlinkSync: check } = require('../src/engine/categorizer');
  assert.throws(() => check(path.dirname(__dirname), __dirname), { code: 'ERR_PATH_ESCAPE' });
  check(path.join(__dirname, '..safe'), __dirname);
});

test('refresh rejects weak identity even with a client overlap claim', async t => {
  const etag = 'W/"same"';
  const { api, store } = await fixture(t, async () => ({ ok: true, etag, totalBytes: 100 }));
  const { task } = await api('downloads', { url: 'https://8.8.8.8/a.iso', paused: true }, 201);
  store.updateDownload(task.id, { downloadedBytes: 50, totalBytes: 100, etag, sha256: 'a'.repeat(64) });
  assert.equal(store.getDownload(task.id).downloadedBytes, 50);
  const result = await api('downloads/' + task.id + '/refresh-url', {
    newUrl: 'https://8.8.8.8/b.iso', verifiedOverlap: true, autoStart: false
  });
  assert.equal(result.resetProgress, true);
  assert.equal(store.getDownload(task.id).downloadedBytes, 0);
  assert.equal(store.getDownload(task.id).sha256, null);
});
