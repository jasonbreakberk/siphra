'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { version } = require('../package.json');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('site advertises the package version and links to the Siphra repository', () => {
  const site = read('docs/site/index.html');
  const versions = site.match(/\bv\d+\.\d+\.\d+[\w.+-]*/g) || [];
  assert.deepEqual([...new Set(versions)], ['v' + version]);

  const repo = 'https://github.com/jasonbreakberk/siphra';
  const tag = 'v' + version;
  const dlBase = `${repo}/releases/download/${tag}/`;
  const allowed = new Set([
    repo,
    repo + '/releases',
    repo + '/releases/tag/' + tag,
    repo + '/issues',
    dlBase + 'Siphra-Setup-win-x64.exe',
    dlBase + 'Siphra-Portable-win-x64.zip',
    dlBase + 'Siphra-Portable-win-x64.manifest.json',
    dlBase + 'siphra-chromium.zip',
    dlBase + 'siphra-firefox-zen.xpi'
  ]);
  const links = [...site.matchAll(/\bhref\s*=\s*["']([^"']*github\.com[^"']*)["']/gi)];
  assert.ok(links.length, 'Missing GitHub links');
  for (const [, href] of links) assert.ok(allowed.has(href), href);
});

test('Turkish and English translations cover the same keys, placeholders and UI attributes', () => {
  const app = read('src/ui/app.js');
  const declaration = app.match(/\bconst\s+I18N\s*=\s*(\{[\s\S]*?\n\s*\});/);
  assert.ok(declaration, 'Missing I18N dictionary');
  const { tr, en } = vm.runInNewContext('(' + declaration[1] + ')');
  assert.deepEqual(Object.keys(tr).sort(), Object.keys(en).sort());
  const placeholders = value => (value.match(/\{[^{}]+\}/g) || []).sort();
  for (const key of Object.keys(tr)) {
    assert.deepEqual(placeholders(tr[key]), placeholders(en[key]), key);
  }

  const html = read('src/ui/index.html');
  const attributes = [...html.matchAll(/\bdata-i18n[\w-]*\s*=\s*["']([^"']*)["']/gi)];
  assert.ok(attributes.length, 'Missing data-i18n attributes');
  for (const [, key] of attributes) {
    assert.ok(Object.hasOwn(tr, key), 'Missing Turkish translation for ' + key);
    assert.ok(Object.hasOwn(en, key), 'Missing English translation for ' + key);
  }
});

test('resume-all toast includes downloads already in the queue', async () => {
  const handler = read('src/ui/app.js').match(
    /\$\('#btn-resume-all'\)\.addEventListener\('click', (async \(\) => \{[\s\S]*?\n\s*\})\);/
  );
  assert.ok(handler, 'Missing resume-all click handler');
  let toast;
  const click = vm.runInNewContext('(' + handler[1] + ')', {
    apiFetch: async () => ({ resumedCount: 1, queuedCount: 3 }),
    t: (key, { count }) => ({ key, count }),
    showToast: message => { toast = message; },
    refreshAll: () => {}
  });
  await click();
  assert.deepEqual(toast, { key: 'toast.resumedCount', count: 3 });
});

test('Firefox Zen and Chromium ship byte-identical shared extension files', () => {
  const hash = (browser, file) => createHash('sha256')
    .update(fs.readFileSync(path.join(root, 'extensions', browser, file)))
    .digest('hex');
  for (const file of ['popup.html', 'popup.js', 'background.js', 'content-overlay.js']) {
    assert.equal(hash('firefox-zen', file), hash('chromium', file), file);
  }
});
