'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const ui = read('src/ui/app.js');

// Load only the relevant functions from the browser scripts' private scopes.
function load(source, context, names) {
  const functions = names.split(' ').map(name => {
    const start = source.search(new RegExp('^  (?:async )?function ' + name + '\\(', 'm'));
    assert.ok(start >= 0, name);
    return source.slice(start, source.indexOf('\n  }', start) + 4);
  });
  vm.runInNewContext(functions.join('\n'), context);
  return context;
}

test('stream clear broadcasts and updates only the affected tab, or all tabs', () => {
  const state = { health: { online: true }, sniffedStreams: [{ tabId: '0' }, { tabId: 2 }],
    filterType: 'view', filterValue: 'sniffed' };
  let renders = 0;
  const ctx = load(ui, { state, renderSidebarCounts() {}, renderSniffedView() { renders++; } }, 'handleServerEvent');
  const server = read('src/server/index.js');
  const route = server.slice(server.indexOf('const clearedTabId'), server.indexOf('\n        }', server.indexOf('const clearedTabId')));
  for (const tabId of ['0', null]) {
    let cleared;
    vm.runInNewContext('(function(){' + route + '})()', {
      tabId, store: { clearSniffedStreams(id) { cleared = id; } },
      broadcast(event, data) {
        assert.equal(data.tabId, cleared);
        ctx.handleServerEvent({ event, data });
      },
      sendJson() {}, req: {}, res: {}, activePort: 0
    });
    assert.deepEqual(state.sniffedStreams.map(s => s.tabId).join(), tabId === null ? '' : '2');
  }
  assert.equal(renders, 2);
});

test('same URL cannot transfer selection to an unrelated task', () => {
  const pending = { id: 'tmp', clientJobId: 'job', url: 'same', _optimistic: true };
  const state = { downloads: [pending], selectedIds: new Set(['tmp']), activeDrawerId: 'tmp' };
  const ctx = load(ui, { state }, 'isActiveStatus upsertDownload applyDownloadSnapshot reconcileOptimisticDownload');
  const other = { id: 'old', url: 'same', status: 'paused' };
  ctx.upsertDownload(other);
  ctx.applyDownloadSnapshot([other]);
  assert.equal(state.downloads[0], pending);
  assert.equal(state.activeDrawerId, 'tmp');
  ctx.upsertDownload({ ...other, id: 'new', clientJobId: 'job' });
  assert.deepEqual([...state.selectedIds], ['new']);
  assert.equal(state.activeDrawerId, 'new');
});

test('unknown ETAs come after finite values in both directions', () => {
  const state = { searchQuery: '', sortKey: 'eta', downloads: [null, undefined, NaN, Infinity, 0, 8]
    .map((etaSeconds, id) => ({ id, etaSeconds, status: 'downloading' })) };
  const ctx = load(ui, { state, SORT_COLUMN_TYPES: { eta: 'number' } },
    'isActiveStatus getDownloadCreatedTs compareDefaultNewestFirst getSortMetricValue getFilteredDownloads');
  for (const sortDir of ['asc', 'desc']) {
    state.sortDir = sortDir;
    assert.deepEqual(ctx.getFilteredDownloads().slice(0, 2).map(d => d.etaSeconds), sortDir === 'asc' ? [0, 8] : [8, 0]);
  }
});

for (const name of ['chromium', 'firefox-zen']) {
  test(name + ' retries offline status, resumes telemetry and cleans up', async () => {
    let tick, unload, calls = 0;
    const wrap = fn => (...args) => {
      assert.equal(args.length, name === 'chromium' ? 2 : 1);
      const value = fn(args[0]);
      return args.length === 1 ? Promise.resolve(value) : args[1](value);
    };
    const api = { tabs: { query: wrap(() => [{ id: 7 }]) }, runtime: {
      sendMessage: wrap(({ type }) => {
        assert.equal(type, 'SIPHRA_STATUS');
        return { online: ++calls > 1, paired: true, summary: {} };
      })
    } };
    const ctx = load(read('extensions/' + name + '/popup.js'), {
      api, browser: name === 'chromium' ? undefined : api, els: {}, telemetryTimer: null,
      isOnline: false, isPaired: false,
      setInterval(fn) { tick = fn; return 1; }, clearInterval(id) { assert.equal(id, 1); tick = null; },
      window: { addEventListener(event, fn) { if (event === 'unload') unload = fn; } },
      renderTelemetry(_, online, paired) { ctx.isOnline = online; ctx.isPaired = paired; },
      refreshTelemetry() { return 'summary'; }
    }, 'callApi sendMsg queryActiveTab startTelemetryPolling');
    assert.equal((await ctx.queryActiveTab()).id, 7);
    ctx.startTelemetryPolling();
    await tick();
    assert.equal(ctx.isOnline, false);
    await tick();
    assert.equal(await tick(), 'summary');
    unload();
    assert.equal(tick, null);
  });
}
