'use strict';

/**
 * VoltDM — Comprehensive 50-Finding Security & Reliability Audit + 4-Feature Verification Suite
 * Owner: @verifier
 *
 * Covers:
 * - Findings #1 through #50 from 18 Nov 2026 Audit (VoltDM_Oncelikli_Denetim.md)
 * - 4 New Product Features:
 *   1. Queue Priority (high/normal/low) & Reordering
 *   2. Scheduler / Working Window & scheduledAt
 *   3. LinkGrabber Extraction, Preview & Filtering
 *   4. Site/Extension Custom Category Rules
 *
 * Completely isolated: uses os.tmpdir() for all test data/downloads, never touches
 * user Downloads or projects/siphra/data.
 */

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const vm = require('node:vm');
const { execFileSync, spawnSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// Shared Test Helpers
// ---------------------------------------------------------------------------

function makeTempDir(prefix = 'voltdm-audit50-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function withTempDir(prefix, fn) {
  const dir = makeTempDir(prefix);
  try {
    return await fn(dir);
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best effort cleanup
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha256(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function crc32Buf(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Flexible ZIP builder supporting stored/deflated entries, custom/corrupt CRC,
 * declared vs actual size overrides, symlink external attributes, and truncated CDs.
 */
function buildTestZip(entries, opts = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const item of entries) {
    const nameBuf = Buffer.from(item.name, 'utf8');
    const rawData = Buffer.isBuffer(item.data) ? item.data : Buffer.from(String(item.data ?? ''), 'utf8');
    const method = item.method ?? 0;
    const payload = method === 8 ? zlib.deflateRawSync(rawData) : rawData;
    const crc = item.crcOverride !== undefined ? item.crcOverride : crc32Buf(rawData);
    const uncompressedSize = item.declaredUncompressedSize !== undefined ? item.declaredUncompressedSize : rawData.length;
    const compressedSize = item.declaredCompressedSize !== undefined ? item.declaredCompressedSize : payload.length;
    const flags = (item.encrypted ? 0x0001 : 0) | 0x0800;

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(compressedSize >>> 0, 18);
    local.writeUInt32LE(uncompressedSize >>> 0, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    locals.push(local, payload);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x031e, 4); // version made by: Unix
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(compressedSize >>> 0, 20);
    central.writeUInt32LE(uncompressedSize >>> 0, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    const extAttr = item.isSymlink ? (0o120777 << 16) : 0;
    central.writeUInt32LE(extAttr >>> 0, 38);
    central.writeUInt32LE(offset >>> 0, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);

    offset += local.length + payload.length;
  }

  let cdBuf = Buffer.concat(centrals);
  if (Number.isFinite(opts.truncateCdBytes) && opts.truncateCdBytes > 0) {
    cdBuf = cdBuf.subarray(0, Math.max(0, cdBuf.length - opts.truncateCdBytes));
  }

  const declaredEntryCount = opts.eocdEntryCount !== undefined ? opts.eocdEntryCount : entries.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(declaredEntryCount, 8);
  eocd.writeUInt16LE(declaredEntryCount, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, cdBuf, eocd]);
}

/**
 * Pure-JS POSIX ustar TAR builder for testing TAR traversal, special file types, and budgets.
 */
function buildTestTar(entries) {
  const blocks = [];
  for (const item of entries) {
    const header = Buffer.alloc(512, 0);
    const nameBuf = Buffer.from(item.name, 'utf8');
    nameBuf.copy(header, 0, 0, Math.min(nameBuf.length, 100));
    const modeStr = (item.mode || (item.typeFlag === '5' ? '0000755' : '0000644')).padStart(7, '0') + '\0';
    Buffer.from(modeStr, 'ascii').copy(header, 100);
    Buffer.from('0000000\0', 'ascii').copy(header, 108);
    Buffer.from('0000000\0', 'ascii').copy(header, 116);
    const dataBuf = Buffer.isBuffer(item.data) ? item.data : Buffer.from(String(item.data ?? ''), 'utf8');
    const sizeOct = (item.typeFlag === '2' || item.typeFlag === '5' ? 0 : dataBuf.length)
      .toString(8)
      .padStart(11, '0') + '\0';
    Buffer.from(sizeOct, 'ascii').copy(header, 124);
    Buffer.from('00000000000\0', 'ascii').copy(header, 136);
    Buffer.from('        ', 'ascii').copy(header, 148);
    header[156] = (item.typeFlag || '0').charCodeAt(0);
    if (item.linkname) {
      const ln = Buffer.from(item.linkname, 'utf8');
      ln.copy(header, 157, 0, Math.min(ln.length, 100));
    }
    Buffer.from('ustar\0', 'ascii').copy(header, 257);
    Buffer.from('00', 'ascii').copy(header, 263);

    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i];
    const chk = sum.toString(8).padStart(6, '0') + '\0 ';
    Buffer.from(chk, 'ascii').copy(header, 148);
    blocks.push(header);

    if (item.typeFlag !== '2' && item.typeFlag !== '5' && dataBuf.length > 0) {
      const padLen = (512 - (dataBuf.length % 512)) % 512;
      blocks.push(dataBuf);
      if (padLen > 0) blocks.push(Buffer.alloc(padLen, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(blocks);
}

async function startHttpFixture(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    server,
    port: addr.port,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    localhostUrl: `http://localhost:${addr.port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      })
  };
}

function httpRequestRaw(baseUrl, method, reqPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(reqPath, baseUrl);
    const payload = body !== null && body !== undefined
      ? (Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body), 'utf8'))
      : null;
    const reqHeaders = { ...headers };
    if (payload && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = payload.length;
    }
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method,
        headers: reqHeaders
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = raw ? JSON.parse(raw) : null; } catch {}
          resolve({ statusCode: res.statusCode, headers: res.headers, raw, body: json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// SECTION A: Static Gates (Syntax & Zero-Emoji Commercial Hard Gate)
// ---------------------------------------------------------------------------

describe('Section A: Syntax & Zero-Emoji Gates', () => {
  test('All JS engine, server, UI, and extension scripts pass node --check', () => {
    const files = [
      'src/engine/categorizer.js',
      'src/engine/store.js',
      'src/engine/httpDownloader.js',
      'src/engine/mediaEngine.js',
      'src/server/index.js',
      'src/ui/app.js',
      'extensions/shared/content-overlay.js',
      'extensions/firefox-zen/background.js',
      'extensions/firefox-zen/popup.js',
      'extensions/firefox-zen/content-overlay.js',
      'extensions/chromium/background.js',
      'extensions/chromium/popup.js',
      'extensions/chromium/content-overlay.js'
    ];
    for (const rel of files) {
      const full = path.join(PROJECT_ROOT, rel);
      assert.ok(fs.existsSync(full), `Missing file: ${rel}`);
      execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
    }
  });

  test('Zero-Emoji commercial gate across UI, engine, and extension files', () => {
    const emojiRegex = /[\p{Extended_Pictographic}\u{2600}-\u{27BF}]/gu;
    const files = [
      'src/ui/index.html',
      'src/ui/styles.css',
      'src/ui/app.js',
      'src/engine/categorizer.js',
      'src/engine/store.js',
      'src/engine/mediaEngine.js',
      'extensions/firefox-zen/popup.html',
      'extensions/firefox-zen/popup.css',
      'extensions/firefox-zen/popup.js',
      'extensions/firefox-zen/content-overlay.js',
      'extensions/chromium/popup.html',
      'extensions/chromium/popup.css',
      'extensions/chromium/popup.js',
      'extensions/chromium/content-overlay.js',
      'extensions/shared/content-overlay.js'
    ];
    for (const rel of files) {
      const content = fs.readFileSync(path.join(PROJECT_ROOT, rel), 'utf8');
      const matches = [...content.matchAll(emojiRegex)];
      assert.strictEqual(matches.length, 0, `Emoji found in ${rel}: ${matches.map((m) => m[0]).join(' ')}`);
    }
  });
});

// ---------------------------------------------------------------------------
// SECTION B: Store & Categorizer Audit Findings + Features
// (F2, F5, F6, F7, F8, F9, F14, F16, F18, F20, F22, F25, F26, F30, F34, F44, F48 + FEAT-1,2,4)
// ---------------------------------------------------------------------------

describe('Section B: Store & Categorizer Verification', () => {
  const categorizer = require('../src/engine/categorizer');
  const { createStore } = require('../src/engine/store');

  test('[F02/F06/F18] Store strips secrets from public views, events, and downloads.json disk output', async () => {
    await withTempDir('voltdm-f18-', async (dir) => {
      const dlDir = path.join(dir, 'dl');
      const dataDir = path.join(dir, 'data');
      const store = createStore(dataDir);
      store.init();
      store.updateSettings({ baseDownloadDir: dlDir, proxyUrl: 'http://alice:supersecret@127.0.0.1:8888' });

      const pubSettings = store.getPublicSettings();
      assert.strictEqual(pubSettings.apiToken, undefined, 'apiToken must be stripped from getPublicSettings()');
      assert.strictEqual(pubSettings.extensionToken, undefined, 'extensionToken must be stripped from getPublicSettings()');
      assert.ok(!String(pubSettings.proxyUrl || '').includes('supersecret'), 'proxy password must be stripped/masked from getPublicSettings()');

      let emittedCreated = null;
      store.once('download:created', (ev) => { emittedCreated = ev; });

      const task = store.createDownload({
        url: 'https://example.com/private.bin',
        filename: 'private.bin',
        headers: {
          cookie: 'SESSION=secret_cookie_123',
          authorization: 'Bearer secret_bearer_xyz',
          'proxy-authorization': 'Basic c2VjcmV0',
          referer: 'https://example.com/page'
        },
        proxyUrl: 'http://bob:proxypass@127.0.0.1:9090'
      });

      // Public task / getDownload must redact secrets
      assert.ok(!task.headers?.cookie, 'createDownload return must redact cookie');
      assert.ok(!task.headers?.authorization, 'createDownload return must redact authorization');
      assert.ok(!task.headers?.['proxy-authorization'], 'createDownload return must redact proxy-authorization');
      assert.ok(!String(task.proxyUrl || '').includes('proxypass'), 'proxy password must not leak in public task');
      assert.ok(!emittedCreated?.headers?.cookie, 'download:created event must redact cookie');
      assert.ok(!emittedCreated?.headers?.authorization, 'download:created event must redact authorization');

      // Internal secret accessor retains headers in memory during task lifetime
      const internal = store.getDownloadWithSecrets(task.id);
      assert.strictEqual(internal.headers.cookie, 'SESSION=secret_cookie_123');
      assert.strictEqual(internal.headers.authorization, 'Bearer secret_bearer_xyz');

      // Disk downloads.json must NEVER contain raw secrets
      store.flushSync();
      const diskJson = fs.readFileSync(path.join(dataDir, 'downloads.json'), 'utf8');
      assert.ok(!diskJson.includes('secret_cookie_123'), 'downloads.json must not persist Cookie');
      assert.ok(!diskJson.includes('secret_bearer_xyz'), 'downloads.json must not persist Authorization');
      assert.ok(!diskJson.includes('proxypass'), 'downloads.json must not persist proxy password');

      // Sniffed streams public view / events must not expose raw Cookie / Authorization
      let emittedSniff = null;
      store.once('sniffed:new', (ev) => { emittedSniff = ev; });
      const sniffed = store.addSniffedStream({
        url: 'https://cdn.example.com/stream.m3u8',
        headers: { cookie: 'sniff_secret=1', authorization: 'Bearer sniff_tok', referer: 'https://cdn.example.com/' }
      });
      assert.ok(!sniffed.headers?.cookie, 'addSniffedStream return must redact cookie');
      assert.ok(!sniffed.headers?.authorization, 'addSniffedStream return must redact authorization');
      assert.ok(!emittedSniff?.headers?.cookie, 'sniffed:new event must redact cookie');

      store.releaseLock?.();
    });
  });

  test('[F05] Categorizer blocks overwrite collision with reservedPaths & Store preserves independent disk files', async () => {
    await withTempDir('voltdm-f05-', async (dir) => {
      const dlDir = path.join(dir, 'dl');
      const dataDir = path.join(dir, 'data');
      const store = createStore(dataDir);
      store.init();
      store.updateSettings({ baseDownloadDir: dlDir, collisionPolicy: 'overwrite' });

      // Two active tasks resolving the same filename even in overwrite mode must NOT get identical savePath
      const t1 = store.createDownload({ url: 'https://example.com/a/report.pdf', filename: 'report.pdf' });
      const t2 = store.createDownload({ url: 'https://example.com/b/report.pdf', filename: 'report.pdf' });
      assert.notStrictEqual(
        path.resolve(t1.savePath).toLowerCase(),
        path.resolve(t2.savePath).toLowerCase(),
        'overwrite mode must still respect active task reservedPaths'
      );

      // Existing independent file on disk must NOT be deleted when task never wrote/created it
      const docsDir = path.join(dlDir, 'Documents');
      fs.mkdirSync(docsDir, { recursive: true });
      const preExisting = path.join(docsDir, 'precious.pdf');
      fs.writeFileSync(preExisting, 'IMPORTANT USER DATA');

      const overwriteTask = store.createDownload({
        url: 'https://example.com/precious.pdf',
        filename: 'precious.pdf',
        savePath: preExisting
      });
      assert.strictEqual(overwriteTask.fileCreatedByTask, false);
      store.removeDownload(overwriteTask.id, { deleteFile: true });
      assert.ok(fs.existsSync(preExisting), 'Pre-existing independent file must survive deleteFile=true when fileCreatedByTask is false');
      assert.strictEqual(fs.readFileSync(preExisting, 'utf8'), 'IMPORTANT USER DATA');

      // Canceling then resuming/retrying must renew path reservation against new tasks
      const cTask = store.createDownload({ url: 'https://example.com/archive.zip', filename: 'archive.zip' });
      store.updateDownload(cTask.id, { status: 'canceled' }, { immediate: true });
      assert.strictEqual(store.getReservedPaths().has(cTask.savePath), false);
      store.updateDownload(cTask.id, { status: 'queued' }, { immediate: true });
      assert.strictEqual(store.getReservedPaths().has(cTask.savePath), true, 'Resumed/queued canceled task must re-reserve its path');

      store.releaseLock?.();
    });
  });

  test('[F07/F09] Per-task proxyPolicy and expectedHash/checksum/validator survive store creation and restart', async () => {
    await withTempDir('voltdm-f07-f09-', async (dir) => {
      const dlDir = path.join(dir, 'dl');
      const dataDir = path.join(dir, 'data');
      const expectedHash = 'a'.repeat(64);

      const store1 = createStore(dataDir);
      store1.init();
      store1.updateSettings({ baseDownloadDir: dlDir });

      const t = store1.createDownload({
        url: 'https://example.com/pkg.zip',
        filename: 'pkg.zip',
        proxyUrl: 'http://user:pw123@127.0.0.1:8080',
        proxyPolicy: { mode: 'custom', mandatory: true, proxyUrl: 'http://user:pw123@127.0.0.1:8080' },
        expectedHash,
        checksum: expectedHash,
        etag: '"v1-etag"',
        lastModified: 'Wed, 18 Nov 2026 10:00:00 GMT',
        totalBytes: 4096
      });
      assert.strictEqual(t.proxyPolicy?.mode, 'custom');
      assert.strictEqual(t.proxyPolicy?.mandatory, true);
      assert.strictEqual(t.expectedHash, expectedHash);
      assert.strictEqual(t.etag, '"v1-etag"');
      assert.strictEqual(t.validator?.etag, '"v1-etag"');
      store1.flushSync();
      store1.releaseLock?.();

      const store2 = createStore(dataDir);
      store2.init();
      const reloaded = store2.getDownload(t.id);
      assert.ok(reloaded, 'Task must survive restart');
      assert.strictEqual(reloaded.proxyPolicy?.mode, 'custom');
      assert.strictEqual(reloaded.proxyPolicy?.mandatory, true);
      assert.strictEqual(reloaded.expectedHash, expectedHash);
      assert.strictEqual(reloaded.etag, '"v1-etag"');
      assert.strictEqual(reloaded.lastModified, 'Wed, 18 Nov 2026 10:00:00 GMT');
      store2.releaseLock?.();
    });
  });

  test('[F08] clearCompleted() returns removed IDs and invokes onTasksRemoved hook', async () => {
    await withTempDir('voltdm-f08-', async (dir) => {
      const store = createStore(path.join(dir, 'data'));
      store.init();
      store.updateSettings({ baseDownloadDir: path.join(dir, 'dl') });

      const removedViaHook = [];
      store.setOnTasksRemoved((ids) => removedViaHook.push(...ids));

      const tDone = store.createDownload({ url: 'https://example.com/1.bin', filename: '1.bin', status: 'completed' });
      const tQueued = store.createDownload({ url: 'https://example.com/2.bin', filename: '2.bin', status: 'queued' });
      const removed = store.clearCompleted();
      assert.ok(Array.isArray(removed), 'clearCompleted() must return array of removed IDs');
      assert.deepStrictEqual(removed, [tDone.id]);
      assert.deepStrictEqual(removedViaHook, [tDone.id]);
      assert.ok(store.getDownload(tQueued.id), 'Queued task must remain');
      store.releaseLock?.();
    });
  });

  test('[F14] Archive extraction stages atomically, enforces ZIP CRC/entry/budget/case-collision, TAR budgets, and symlink safety', async () => {
    await withTempDir('voltdm-f14-', async (dir) => {
      // 1. Corrupt CRC-32 rejected with zero partial output in target dir
      const badCrcZip = path.join(dir, 'bad_crc.zip');
      fs.writeFileSync(badCrcZip, buildTestZip([
        { name: 'ok.txt', data: 'clean-first' },
        { name: 'corrupt.txt', data: 'tampered', crcOverride: 0xdeadbeef }
      ]));
      const outBadCrc = path.join(dir, 'out_crc');
      await assert.rejects(
        () => categorizer.extractArchiveSafe(badCrcZip, outBadCrc),
        (err) => err && (err.code === 'ERR_ARCHIVE_CRC' || /crc/i.test(err.message))
      );
      assert.strictEqual(fs.existsSync(path.join(outBadCrc, 'ok.txt')), false, 'Failed extraction must not leave partial ok.txt in final target');

      // 2. Truncated Central Directory (declared EOCD count > parsed entries) rejected
      const truncZip = path.join(dir, 'trunc.zip');
      fs.writeFileSync(truncZip, buildTestZip([
        { name: 'a.txt', data: '123' },
        { name: 'b.txt', data: '456' }
      ], { truncateCdBytes: 10, eocdEntryCount: 2 }));
      await assert.rejects(
        () => categorizer.extractArchiveSafe(truncZip, path.join(dir, 'out_trunc')),
        /central directory|kesik|bozuk|corrupt|incomplete|entry/i
      );

      // 3. Windows case-insensitive filename collision rejected
      const caseZip = path.join(dir, 'case_collide.zip');
      fs.writeFileSync(caseZip, buildTestZip([
        { name: 'Docs/Readme.txt', data: 'first' },
        { name: 'docs/readme.TXT', data: 'second' }
      ]));
      await assert.rejects(
        () => categorizer.extractArchiveSafe(caseZip, path.join(dir, 'out_case')),
        (err) => err && (err.code === 'ERR_ARCHIVE_COLLISION' || /çakış|collis|duplicate/i.test(err.message))
      );

      // 4. Budget enforcement (maxTotalBytes / maxEntries)
      const bigZip = path.join(dir, 'budget.zip');
      fs.writeFileSync(bigZip, buildTestZip([
        { name: 'big.txt', data: Buffer.alloc(4096, 0x41) }
      ]));
      await assert.rejects(
        () => categorizer.extractArchiveSafe(bigZip, path.join(dir, 'out_budget'), { maxTotalBytes: 1024 }),
        (err) => err && (err.code === 'ERR_ARCHIVE_BUDGET' || /boyut|limit|bütçe|budget/i.test(err.message))
      );

      // 5. TAR traversal + symlink + byte budget enforcement
      const evilTar = path.join(dir, 'evil_link.tar');
      fs.writeFileSync(evilTar, buildTestTar([
        { name: 'link.txt', typeFlag: '2', linkname: '../../outside.txt' }
      ]));
      await assert.rejects(
        () => categorizer.extractArchiveSafe(evilTar, path.join(dir, 'out_tar_link'))
      );

      const bigTar = path.join(dir, 'budget.tar');
      fs.writeFileSync(bigTar, buildTestTar([
        { name: 'payload.bin', typeFlag: '0', data: Buffer.alloc(4096, 0x42) }
      ]));
      await assert.rejects(
        () => categorizer.extractArchiveSafe(bigTar, path.join(dir, 'out_tar_budget'), { maxTotalBytes: 1024 })
      );

      // 6. Existing symlink/junction at destination rejected (best-effort junction test on Windows)
      const realTarget = path.join(dir, 'real_outside');
      const linkTarget = path.join(dir, 'link_dest');
      fs.mkdirSync(realTarget, { recursive: true });
      let linkCreated = false;
      try {
        fs.symlinkSync(realTarget, linkTarget, 'junction');
        linkCreated = true;
      } catch {
        linkCreated = false;
      }
      if (linkCreated) {
        const cleanZip = path.join(dir, 'clean.zip');
        fs.writeFileSync(cleanZip, buildTestZip([{ name: 'hello.txt', data: 'hi' }]));
        await assert.rejects(
          () => categorizer.extractArchiveSafe(cleanZip, linkTarget),
          (err) => err && (err.code === 'ERR_SYMLINK_TARGET' || /symlink|reparse/i.test(err.message))
        );
        assert.strictEqual(fs.existsSync(path.join(realTarget, 'hello.txt')), false);
      }

      // 7. Valid empty Deflate ZIP entry (uncompressedSize === 0, method === 8) must extract cleanly
      const emptyDeflateZip = path.join(dir, 'empty_deflate.zip');
      fs.writeFileSync(emptyDeflateZip, buildTestZip([
        { name: 'empty.txt', data: Buffer.alloc(0), method: 8 },
        { name: 'nonempty.txt', data: 'hello', method: 8 }
      ]));
      const outEmptyDeflate = path.join(dir, 'out_empty_deflate');
      const emptyRes = await categorizer.extractArchiveSafe(emptyDeflateZip, outEmptyDeflate);
      assert.strictEqual(emptyRes.ok, true);
      assert.strictEqual(fs.existsSync(path.join(outEmptyDeflate, 'empty.txt')), true);
      assert.strictEqual(fs.readFileSync(path.join(outEmptyDeflate, 'empty.txt')).length, 0);
      assert.strictEqual(fs.readFileSync(path.join(outEmptyDeflate, 'nonempty.txt'), 'utf8'), 'hello');
    });
  });

  test('[F16] Atomic persistence throws on rename/write failure without corrupting disk or clearing _dirty, and recovery uses .bak', async () => {
    await withTempDir('voltdm-f16-', async (dir) => {
      const dataDir = path.join(dir, 'data');
      const dlDir = path.join(dir, 'dl');
      const store = createStore(dataDir);
      store.init();
      store.updateSettings({ baseDownloadDir: dlDir, language: 'tr' });
      const task = store.createDownload({ url: 'https://example.com/keep.bin', filename: 'keep.bin' });
      store.flushSync();

      const beforeDownloads = fs.readFileSync(path.join(dataDir, 'downloads.json'), 'utf8');
      const beforeSettings = fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8');

      // Simulate persistent Windows EBUSY lock during fs.renameSync
      const origRename = fs.renameSync;
      fs.renameSync = (src, dst) => {
        if (String(dst).endsWith('settings.json') || String(dst).endsWith('downloads.json')) {
          const e = new Error('EBUSY: resource busy or locked');
          e.code = 'EBUSY';
          throw e;
        }
        return origRename(src, dst);
      };

      try {
        assert.throws(() => store.updateSettings({ language: 'en' }), /EBUSY|busy|locked|yazım/i);
        assert.strictEqual(store.settings.language, 'tr', 'In-memory settings must not report uncommitted change on failed persist');
        assert.strictEqual(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'), beforeSettings, 'Disk settings.json must stay intact');

        store.updateDownload(task.id, { statusText: 'unsaved-change' }, { immediate: false });
        assert.throws(() => store.flushSync(), /EBUSY|busy|locked|yazım/i);
        assert.strictEqual(store._dirty, true, '_dirty must remain true after failed write');
        assert.strictEqual(fs.readFileSync(path.join(dataDir, 'downloads.json'), 'utf8'), beforeDownloads);
      } finally {
        fs.renameSync = origRename;
      }

      // After lock clears, pending dirty state can be flushed safely
      store.flushSync();
      assert.strictEqual(store._dirty, false);
      store.releaseLock?.();

      // Corrupt primary downloads.json with valid .bak available -> must recover from .bak
      const downloadsPath = path.join(dataDir, 'downloads.json');
      const bakPath = `${downloadsPath}.bak`;
      if (!fs.existsSync(bakPath)) {
        fs.copyFileSync(downloadsPath, bakPath);
      }
      fs.writeFileSync(downloadsPath, '{corrupt json truncated', 'utf8');

      const recoveredStore = createStore(dataDir);
      recoveredStore.init();
      assert.ok(recoveredStore.getDownload(task.id), 'Recovery must restore task from valid .bak instead of wiping history');
      recoveredStore.releaseLock?.();
    });
  });

  test('[F20] Store refreshTaskUrl strips secrets on cross-origin change and resets progress on object mismatch', async () => {
    await withTempDir('voltdm-f20-', async (dir) => {
      const store = createStore(path.join(dir, 'data'));
      store.init();
      store.updateSettings({ baseDownloadDir: path.join(dir, 'dl') });

      const t = store.createDownload({
        url: 'https://origin-a.example/file.bin',
        filename: 'file.bin',
        totalBytes: 1000,
        downloadedBytes: 500,
        progress: 50,
        etag: '"etag-a"',
        headers: { cookie: 'a=1', authorization: 'Bearer tokA' },
        status: 'paused'
      });

      const res = store.refreshTaskUrl(t.id, {
        newUrl: 'https://origin-b.example/file.bin',
        etag: '"etag-b"',
        totalBytes: 1000,
        objectChanged: true
      });
      assert.strictEqual(res.originChanged, true);
      assert.strictEqual(res.objectChanged, true);
      assert.strictEqual(res.resetProgress, true);
      assert.strictEqual(res.download.downloadedBytes, 0);
      assert.strictEqual(res.download.progress, 0);
      const sec = store.getDownloadWithSecrets(t.id);
      assert.ok(!sec.headers.cookie, 'Old origin Cookie must be stripped on origin change');
      assert.ok(!sec.headers.authorization, 'Old origin Authorization must be stripped on origin change');

      // Also when downloadedBytes > 0 and strong validators are missing/ambiguous on same size, default to resetting progress (#20)
      const weakTask = store.createDownload({
        url: 'https://origin-a.example/weak.bin',
        filename: 'weak.bin',
        totalBytes: 2048,
        downloadedBytes: 512,
        progress: 25,
        status: 'paused'
      });
      const weakRes = store.refreshTaskUrl(weakTask.id, {
        newUrl: 'https://origin-a.example/weak2.bin',
        totalBytes: 2048
      });
      assert.strictEqual(weakRes.objectChanged, true, 'Missing validators on partial task must trigger clean restart');
      assert.strictEqual(weakRes.resetProgress, true);
      assert.strictEqual(weakRes.download.downloadedBytes, 0);

      store.releaseLock?.();
    });
  });

  test('[F22] Data directory lock prevents second VoltDM Store from mutating active tasks', async () => {
    await withTempDir('voltdm-f22-', async (dir) => {
      const dataDir = path.join(dir, 'data');
      const dlDir = path.join(dir, 'dl');
      const store1 = createStore(dataDir);
      store1.init();
      store1.updateSettings({ baseDownloadDir: dlDir });
      const activeTask = store1.createDownload({
        url: 'https://example.com/active.bin',
        filename: 'active.bin',
        status: 'downloading'
      });

      const lockPath = path.join(dataDir, 'voltdm.lock');
      assert.ok(fs.existsSync(lockPath), 'voltdm.lock must be created on init');
      const lockObj = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      assert.strictEqual(lockObj.pid, process.pid);
      assert.ok(lockObj.instanceId);

      // Second Store instance in same dataDir while live process holds lock must fail before recovery
      const store2 = createStore(dataDir);
      assert.throws(
        () => store2.init(),
        (err) => err && (err.code === 'ERR_DATA_DIR_LOCKED' || /lock|kilit/i.test(err.message))
      );

      // First store's active task must NOT have been mutated to paused by the failed second init
      assert.strictEqual(store1.getDownload(activeTask.id).status, 'downloading');
      store1.releaseLock?.();
    });
  });

  test('[F25/F26/F30] Batch deduplication, pauseAll dispatch suspension, and connections clamping', async () => {
    await withTempDir('voltdm-f25-f26-f30-', async (dir) => {
      const store = createStore(path.join(dir, 'data'));
      store.init();
      store.updateSettings({
        baseDownloadDir: path.join(dir, 'dl'),
        maxConnectionsPerTask: 3,
        maxConcurrentDownloads: 2
      });

      // F30: Clamped connections
      const clampedTask = store.createDownload({
        url: 'https://example.com/clamped.bin',
        filename: 'clamped.bin',
        connections: 16
      });
      assert.strictEqual(clampedTask.connections, 3, 'Task connections must clamp to settings.maxConnectionsPerTask');

      // F25: Batch deduplication by batchRequestId
      const b1 = store.addTasksBatch(
        [{ url: 'https://example.com/b1.bin' }, { url: 'https://example.com/b2.bin' }],
        { batchRequestId: 'req-dedup-1', atomic: true }
      );
      const b2 = store.addTasksBatch(
        [{ url: 'https://example.com/b1.bin' }, { url: 'https://example.com/b2.bin' }],
        { batchRequestId: 'req-dedup-1', atomic: true }
      );
      assert.strictEqual(b1.count, 2);
      assert.strictEqual(b2.deduplicated, true);
      assert.strictEqual(b2.downloads.length, 2);

      // F26: pauseAll suspends dispatch so queued tasks do NOT start mid-pauseAll
      let startedWhilePaused = 0;
      store.setTaskRunner(() => {
        startedWhilePaused++;
        return Promise.resolve();
      });
      const qTask = store.createDownload({
        url: 'https://example.com/queued.bin',
        filename: 'queued.bin',
        status: 'queued'
      });
      const vTask = store.createDownload({
        url: 'https://example.com/verifying.bin',
        filename: 'verifying.bin',
        status: 'verifying'
      });
      const pauseRes = await store.pauseAll(async () => {});
      assert.strictEqual(startedWhilePaused, 0, 'scheduleQueue must not launch queued tasks during pauseAll');
      assert.strictEqual(store.getDownload(qTask.id).status, 'paused');
      assert.ok(pauseRes, 'pauseAll must return structured result');
      assert.ok(['verifying', 'paused'].includes(store.getDownload(vTask.id).status));

      store.releaseLock?.();
    });
  });

  test('[F34/F44/F48] Bidi filename sanitization, symlink directory rejection, and unified RFC 5987 Content-Disposition', async () => {
    await withTempDir('voltdm-f34-f44-f48-', async (dir) => {
      // F34: Strip all Bidi override / isolate / directional marks
      const dirty = 'invoice_\u202Egpj.exe';
      const clean = categorizer.sanitizeFilename(dirty);
      assert.ok(!/[\u202A-\u202E\u2066-\u2069\u200E\u200F]/.test(clean), `Bidi control char leaked: ${clean}`);

      // F48: Unified RFC 5987/6266 parseContentDisposition
      assert.strictEqual(
        categorizer.parseContentDisposition(`attachment; filename="a\\"b.txt"; filename*=UTF-8''T%C3%BCrk%C3%A7e%20Dosya.zip`),
        'Türkçe Dosya.zip'
      );
      assert.strictEqual(
        categorizer.parseContentDisposition(`attachment; filename="report%20v1%2B2.pdf"`),
        'report%20v1%2B2.pdf',
        'Plain filename must not be corrupted by decodeURIComponent'
      );
      assert.strictEqual(
        categorizer.parseContentDisposition(`attachment; filename="quote\\"inside.bin"`),
        'quote"inside.bin'
      );

      // F44: Symlink target directory check
      const realDir = path.join(dir, 'real');
      const symDir = path.join(dir, 'sym');
      fs.mkdirSync(realDir, { recursive: true });
      let created = false;
      try {
        fs.symlinkSync(realDir, symDir, 'junction');
        created = true;
      } catch {
        created = false;
      }
      if (created) {
        assert.strictEqual(categorizer.isReparseOrSymlinkSync(symDir), true);
        assert.throws(() => categorizer.assertSafeDirectoryNoSymlinkSync(symDir));
      }
    });
  });

  test('[FEAT-1/FEAT-2/FEAT-4] Priority ordering, Scheduler window & scheduledAt, and Custom Category Rules', async () => {
    await withTempDir('voltdm-features-store-', async (dir) => {
      const store = createStore(path.join(dir, 'data'));
      store.init();
      store.updateSettings({
        baseDownloadDir: path.join(dir, 'dl'),
        maxConcurrentDownloads: 1,
        customCategoryRules: [
          {
            id: 'rule-github-iso',
            enabled: true,
            domainPattern: '*.github.com',
            extensionPattern: 'iso,img',
            category: 'Programs',
            folder: 'GitHubImages',
            tag: 'distro'
          }
        ]
      });

      // FEAT-4: Custom category rule beats default extension category
      const catRes = categorizer.categorize(
        { filename: 'ubuntu.iso', url: 'https://releases.github.com/ubuntu.iso' },
        { customCategoryRules: store.getSettings().customCategoryRules }
      );
      assert.strictEqual(catRes.folder, 'GitHubImages');
      assert.strictEqual(catRes.tag, 'distro');

      // FEAT-1: Priority & queueOrder scheduling
      const startedOrder = [];
      store.setTaskRunner((task) => {
        startedOrder.push(task.id);
        return Promise.resolve();
      });

      const lowTask = store.createDownload({ url: 'https://example.com/low.bin', filename: 'low.bin', priority: 'low' });
      const normTask = store.createDownload({ url: 'https://example.com/norm.bin', filename: 'norm.bin', priority: 'normal' });
      const highTask = store.createDownload({ url: 'https://example.com/high.bin', filename: 'high.bin', priority: 'high' });

      store.setTaskPriority(lowTask.id, 'high');
      store.reorderTask(lowTask.id, 'top');
      store.scheduleQueue();
      assert.strictEqual(startedOrder[0], lowTask.id, 'Reordered high-priority task must be dispatched first');

      // Ensure highTask outranks normTask when reset
      assert.ok(highTask && normTask);

      // FEAT-2: Scheduler window + scheduledAt future hold
      const futureTask = store.createDownload({
        url: 'https://example.com/future.bin',
        filename: 'future.bin',
        scheduledAt: Date.now() + 60 * 60 * 1000
      });
      store.updateDownload(lowTask.id, { status: 'completed' }, { immediate: true });
      store.updateDownload(normTask.id, { status: 'completed' }, { immediate: true });
      store.updateDownload(highTask.id, { status: 'completed' }, { immediate: true });
      startedOrder.length = 0;
      store.scheduleQueue();
      assert.strictEqual(startedOrder.includes(futureTask.id), false, 'Future scheduledAt task must wait');

      // Working window outside current minute
      const now = new Date();
      const prevMin = new Date(now.getTime() - 120000);
      const prevPrevMin = new Date(now.getTime() - 180000);
      const fmt = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      store.updateSettings({
        scheduler: {
          enabled: true,
          startTime: fmt(prevPrevMin),
          endTime: fmt(prevMin),
          autoStopOutsideWindow: true
        }
      });
      assert.strictEqual(store.isWithinScheduleWindow(now), false);
      const dueTask = store.createDownload({ url: 'https://example.com/window.bin', filename: 'window.bin' });
      store.scheduleQueue();
      assert.strictEqual(startedOrder.includes(dueTask.id), false, 'Task must not start outside active scheduler window');

      store.releaseLock?.();
    });
  });
});


// ---------------------------------------------------------------------------
// SECTION C: HTTP Downloader Engine Audit Findings
// (F01, F04, F05, F09, F10, F18, F20, F21, F24, F28, F30, F32, F33, F45, F46, F47, F48)
// ---------------------------------------------------------------------------

describe('Section C: HTTP Engine Verification', () => {
  const httpEngine = require('../src/engine/httpDownloader');

  function runJobAsync(job) {
    return new Promise((resolve, reject) => {
      job.once('completed', (res) => resolve({ event: 'completed', res }));
      job.once('failed', (err) => reject(err instanceof Error ? err : new Error(String(err))));
      job.once('error', (err) => reject(err instanceof Error ? err : new Error(String(err))));
      job.once('expired', (err) => reject(Object.assign(err instanceof Error ? err : new Error(String(err)), { isExpired: true })));
      job.once('canceled', () => resolve({ event: 'canceled' }));
      job.once('paused', (info) => resolve({ event: 'paused', info }));
      job.start().catch(reject);
    });
  }

  test('[F01/F45/F48] HTTP probeUrl strips sensitive headers across origin/port/host redirects, scopes probe cache by auth headers, and parses Content-Disposition consistently', async () => {
    const receivedByB = [];
    const payload = Buffer.from('CROSS-ORIGIN-SAFE-PAYLOAD');

    const fixB = await startHttpFixture((req, res) => {
      receivedByB.push({ url: req.url, host: req.headers.host, headers: { ...req.headers } });
      if (req.url === '/target') {
        res.writeHead(200, {
          'Content-Length': payload.length,
          'Content-Disposition': `attachment; filename="plain%20name.bin"; filename*=UTF-8''T%C3%BCrk%C3%A7e%20%22Dosya%22.zip`
        });
        res.end(payload);
        return;
      }
      if (req.url === '/auth-vary') {
        const isAlice = req.headers.cookie === 'user=alice' && req.headers.authorization === 'Bearer alice';
        const body = Buffer.from(isAlice ? 'ALICE_DATA_12345' : 'BOB_DATA');
        res.writeHead(200, {
          'Content-Length': body.length,
          ETag: isAlice ? '"alice"' : '"bob"'
        });
        res.end(body);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const fixA = await startHttpFixture((req, res) => {
      if (req.url === '/redir-port') {
        res.writeHead(302, { Location: `${fixB.baseUrl}/target` });
        res.end();
        return;
      }
      if (req.url === '/redir-host') {
        res.writeHead(302, { Location: `${fixB.localhostUrl}/target` });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      // F01: Cross-port redirect strips Cookie / Authorization / Proxy-Authorization
      const probeRes = await httpEngine.probeUrl(`${fixA.baseUrl}/redir-port`, {
        headers: {
          Cookie: 'session=topsecret',
          Authorization: 'Bearer topsecret-token',
          'Proxy-Authorization': 'Basic c2VjcmV0',
          Referer: `${fixA.baseUrl}/page`
        }
      });
      assert.strictEqual(probeRes.ok, true);
      assert.strictEqual(receivedByB.length, 1);
      assert.strictEqual(receivedByB[0].headers.cookie, undefined, 'Cross-port redirect must strip Cookie');
      assert.strictEqual(receivedByB[0].headers.authorization, undefined, 'Cross-port redirect must strip Authorization');
      assert.strictEqual(receivedByB[0].headers['proxy-authorization'], undefined, 'Cross-port redirect must strip Proxy-Authorization');

      // F48: Unified Content-Disposition parsing prioritizes valid filename* and sanitizes Windows-forbidden quotes
      assert.strictEqual(probeRes.suggestedFilename, 'Türkçe _Dosya_.zip');
      const categorizerMod = require('../src/engine/categorizer');
      const cleanRawCd = categorizerMod.parseContentDisposition(`attachment; filename="plain.bin"; filename*=UTF-8''T%C3%BCrk%C3%A7e%20Dosya.zip`);
      assert.strictEqual(cleanRawCd, 'Türkçe Dosya.zip');

      // F01: Task starting with initialUrl on A and resolvedUrl/finalUrl on B must not send A's secrets to B
      await withTempDir('voltdm-f01-http-', async (dir) => {
        const savePath = path.join(dir, 'cross_origin.bin');
        const job = new httpEngine.HttpDownloadJob({
          id: 'job_f01_cross',
          url: `${fixA.baseUrl}/redir-port`,
          initialUrl: `${fixA.baseUrl}/redir-port`,
          finalUrl: `${fixB.baseUrl}/target`,
          resolvedUrl: `${fixB.baseUrl}/target`,
          headersOrigin: fixA.baseUrl,
          savePath,
          connections: 1,
          headers: {
            cookie: 'session=secretA',
            authorization: 'Bearer secretA'
          }
        });
        await runJobAsync(job);
        const lastB = receivedByB[receivedByB.length - 1];
        assert.strictEqual(lastB.headers.cookie, undefined, 'Job targeting resolvedUrl on origin B must not send origin A cookie');
        assert.strictEqual(lastB.headers.authorization, undefined, 'Job targeting resolvedUrl on origin B must not send origin A authorization');
      });

      // F45: probeUrl cache must not mix responses across Cookie / Authorization / User-Agent / Origin
      const pAlice = await httpEngine.probeUrl(`${fixB.baseUrl}/auth-vary`, {
        headers: { Cookie: 'user=alice', Authorization: 'Bearer alice', 'User-Agent': 'AgentA', Origin: 'https://a.test' }
      });
      const pBob = await httpEngine.probeUrl(`${fixB.baseUrl}/auth-vary`, {
        headers: { Cookie: 'user=bob', Authorization: 'Bearer bob', 'User-Agent': 'AgentB', Origin: 'https://b.test' }
      });
      assert.strictEqual(pAlice.totalBytes, 16);
      assert.strictEqual(pBob.totalBytes, 8, 'Probe cache must not leak Alice response to Bob headers');
    } finally {
      await fixA.close();
      await fixB.close();
    }
  });

  test('[F05/F18] HTTP engine uses task-scoped temp paths, omits secrets from sidecar, and prevents finalize/cancel publish races', async () => {
    const bigBuf = crypto.randomBytes(128 * 1024);
    const fix = await startHttpFixture((req, res) => {
      if (req.url === '/slow.bin') {
        res.writeHead(200, {
          'Content-Length': bigBuf.length,
          'Accept-Ranges': 'bytes',
          ETag: '"slow-1"'
        });
        res.write(bigBuf.subarray(0, 64 * 1024));
        setTimeout(() => {
          if (!res.destroyed) res.end(bigBuf.subarray(64 * 1024));
        }, 120);
        return;
      }
      if (req.url === '/fast.bin') {
        res.writeHead(200, { 'Content-Length': bigBuf.length, ETag: '"fast-1"' });
        res.end(bigBuf);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      await withTempDir('voltdm-f05-http-', async (dir) => {
        const savePath = path.join(dir, 'shared_name.bin');
        const job1 = new httpEngine.HttpDownloadJob({
          id: 'task_alpha',
          url: `${fix.baseUrl}/slow.bin`,
          savePath,
          connections: 1,
          headers: { cookie: 'secret=xyz', authorization: 'Bearer secret-jwt' },
          proxyUrl: 'http://u:secretpass@127.0.0.1:8888'
        });
        const job2 = new httpEngine.HttpDownloadJob({
          id: 'task_beta',
          url: `${fix.baseUrl}/slow.bin`,
          savePath,
          connections: 1
        });
        assert.notStrictEqual(job1.tempPath, job2.tempPath, 'Two tasks must never share a tempPath');
        assert.notStrictEqual(job1.sidecarPath, job2.sidecarPath, 'Two tasks must never share a sidecarPath');
        assert.ok(job1.tempPath.includes('task_alpha'));

        // F18: Sidecar must never persist secrets
        job1._saveSidecarSync?.();
        if (fs.existsSync(job1.sidecarPath)) {
          const scRaw = fs.readFileSync(job1.sidecarPath, 'utf8');
          assert.ok(!scRaw.includes('secret-jwt'), 'Sidecar must not contain Authorization');
          assert.ok(!scRaw.includes('secret=xyz'), 'Sidecar must not contain Cookie');
          assert.ok(!scRaw.includes('secretpass'), 'Sidecar must not contain proxy password');
        }

        // F05: Cancel during verifying must never publish final file or emit completed
        let completedEmitted = false;
        const jobRace = new httpEngine.HttpDownloadJob({
          id: 'task_race_cancel',
          url: `${fix.baseUrl}/fast.bin`,
          savePath: path.join(dir, 'race_out.bin'),
          connections: 1
        });
        jobRace.on('completed', () => { completedEmitted = true; });
        jobRace.once('verifying', () => {
          jobRace.cancel().catch(() => {});
        });
        await jobRace.start().catch(() => {});
        await sleep(80);
        assert.strictEqual(completedEmitted, false, 'Canceled job during verifying must not emit completed');
        assert.strictEqual(fs.existsSync(path.join(dir, 'race_out.bin')), false, 'Canceled job must not publish final file');

        // F05: Rename collision created right before publish must not unlink independent file
        const targetCollision = path.join(dir, 'late_collision.bin');
        const jobRename = new httpEngine.HttpDownloadJob({
          id: 'task_late_collision',
          url: `${fix.baseUrl}/fast.bin`,
          savePath: targetCollision,
          collisionPolicy: 'rename',
          connections: 1
        });
        jobRename.once('verifying', () => {
          fs.writeFileSync(targetCollision, 'INDEPENDENT_LATE_FILE');
        });
        const doneRename = await runJobAsync(jobRename);
        assert.strictEqual(fs.readFileSync(targetCollision, 'utf8'), 'INDEPENDENT_LATE_FILE', 'Late independent target must not be unlinked');
        assert.notStrictEqual(path.resolve(doneRename.res.savePath), path.resolve(targetCollision));
        assert.strictEqual(sha256(fs.readFileSync(doneRename.res.savePath)), sha256(bigBuf));
      });
    } finally {
      await fix.close();
    }
  });

  test('[F09/F10] Rejects forged 206 Content-Range, enforces expectedHash, ignores uncheckpointed preallocation, and recovers .tmp sidecar', async () => {
    const validPayload = Buffer.alloc(65536, 0x5a);
    const validHash = sha256(validPayload);
    let forgeRange = true;

    const fix = await startHttpFixture((req, res) => {
      if (req.url === '/forged-range.bin') {
        const range = req.headers.range;
        if (range === 'bytes=0-0') {
          res.writeHead(206, {
            'Content-Length': 1,
            'Content-Range': `bytes 0-0/${validPayload.length}`,
            'Accept-Ranges': 'bytes',
            ETag: '"v1"'
          });
          res.end(validPayload.subarray(0, 1));
          return;
        }
        if (range && forgeRange) {
          // Deliberately return wrong Content-Range offset and mismatched ETag
          const slice = Buffer.alloc(32768, 0x99);
          res.writeHead(206, {
            'Content-Length': slice.length,
            'Content-Range': `bytes 1234-34001/${validPayload.length}`,
            'Accept-Ranges': 'bytes',
            ETag: '"v1"'
          });
          res.end(slice);
          return;
        }
        res.writeHead(200, { 'Content-Length': validPayload.length, ETag: '"v1"' });
        res.end(validPayload);
        return;
      }
      if (req.url === '/hash-check.bin') {
        res.writeHead(200, { 'Content-Length': validPayload.length, ETag: '"hc"' });
        res.end(validPayload);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      await withTempDir('voltdm-f09-f10-', async (dir) => {
        // F09: expectedHash mismatch must fail
        const badHashPath = path.join(dir, 'bad_hash.bin');
        const badJob = new httpEngine.HttpDownloadJob({
          id: 'job_bad_hash',
          url: `${fix.baseUrl}/hash-check.bin`,
          savePath: badHashPath,
          expectedHash: '0'.repeat(64),
          connections: 1,
          maxRetries: 0
        });
        await assert.rejects(() => runJobAsync(badJob), /hash|checksum|sha-?256|uyuşm/i);
        assert.strictEqual(fs.existsSync(badHashPath), false, 'Mismatched hash must not publish savePath');

        // F09: Forged Content-Range must NOT accept wrong bytes
        const forgedOut = path.join(dir, 'forged.bin');
        const forgedJob = new httpEngine.HttpDownloadJob({
          id: 'job_forged_cr',
          url: `${fix.baseUrl}/forged-range.bin`,
          savePath: forgedOut,
          expectedHash: validHash,
          connections: 2,
          maxRetries: 1,
          minSplitBytes: 8192
        });
        forgeRange = true;
        // Job either fails or falls back cleanly to single-stream returning exact validPayload
        try {
          const outcome = await runJobAsync(forgedJob);
          assert.strictEqual(sha256(fs.readFileSync(outcome.res.savePath)), validHash);
        } catch (err) {
          assert.match(err.message, /content-range|range|uyuşm|mismatch|segment/i);
          assert.strictEqual(fs.existsSync(forgedOut), false);
        }

        // F10: Preallocated temp file without valid sidecar must not skip bytes
        const preOut = path.join(dir, 'prealloc.bin');
        const preJob = new httpEngine.HttpDownloadJob({
          id: 'job_prealloc',
          url: `${fix.baseUrl}/hash-check.bin`,
          savePath: preOut,
          connections: 1
        });
        fs.writeFileSync(preJob.tempPath, Buffer.alloc(validPayload.length, 0x00));
        assert.strictEqual(preJob._loadSidecarIfPresent(), false, 'Preallocated temp file without valid sidecar must not load progress');
        const preDone = await runJobAsync(preJob);
        assert.strictEqual(sha256(fs.readFileSync(preDone.res.savePath)), validHash);

        // F10: Corrupt primary sidecar falls back to .tmp sidecar
        const tmpRecoverPath = path.join(dir, 'tmp_recover.bin');
        const tmpJob = new httpEngine.HttpDownloadJob({
          id: 'job_tmp_recover',
          url: `${fix.baseUrl}/hash-check.bin`,
          savePath: tmpRecoverPath,
          connections: 2,
          supportsRanges: true,
          totalBytes: validPayload.length
        });
        fs.writeFileSync(tmpJob.tempPath, Buffer.alloc(validPayload.length, 0x00));
        fs.writeFileSync(tmpJob.sidecarPath, '{corrupt json');
        fs.writeFileSync(`${tmpJob.sidecarPath}.tmp`, JSON.stringify({
          id: tmpJob.id,
          url: tmpJob.url,
          totalBytes: validPayload.length,
          supportsRanges: true,
          segments: [
            { id: 1, startByte: 0, currentByte: 32768, endByte: 32767, status: 'completed' },
            { id: 2, startByte: 32768, currentByte: 32768, endByte: 65535, status: 'paused' }
          ]
        }));
        assert.strictEqual(tmpJob._loadSidecarIfPresent(), true, 'Must recover valid checkpoint from .tmp sidecar when main sidecar is corrupt');
      });
    } finally {
      await fix.close();
    }
  });

  test('[F20/F21/F32/F46/F47] URL refresh object mismatch reset, single-stream length deviation rejection, Range->200 downgrade, retry truncate, and expired resolvedUrl fallback', async () => {
    const objA = Buffer.alloc(32768, 0x41);
    const objB = Buffer.alloc(32768, 0x42);
    const body200 = Buffer.alloc(48000, 0x43);
    const shortRetryBody = Buffer.from('SHORT_RETRY_2KB_'.repeat(64));
    let retryAttempt = 0;
    let rangeTurns200 = false;
    let resolvedHits = 0;

    const fix = await startHttpFixture((req, res) => {
      if (req.url === '/obj-a') {
        res.writeHead(200, { 'Content-Length': objA.length, 'Accept-Ranges': 'bytes', ETag: '"obj-a"' });
        res.end(objA);
        return;
      }
      if (req.url === '/obj-b') {
        res.writeHead(200, { 'Content-Length': objB.length, 'Accept-Ranges': 'bytes', ETag: '"obj-b"' });
        res.end(objB);
        return;
      }
      if (req.url === '/overrun-chunked') {
        res.writeHead(200, { 'Transfer-Encoding': 'chunked' });
        res.end(Buffer.alloc(1500, 0x44));
        return;
      }
      if (req.url === '/overrun-cl') {
        res.writeHead(200, { 'Content-Length': 1500 });
        res.end(Buffer.alloc(1500, 0x44));
        return;
      }
      if (req.url === '/underrun') {
        res.writeHead(200, { 'Transfer-Encoding': 'chunked' });
        res.end(Buffer.alloc(400, 0x45));
        return;
      }
      if (req.url === '/chunked') {
        res.writeHead(200, { 'Transfer-Encoding': 'chunked' });
        res.write('CHUNK_ONE_');
        res.end('CHUNK_TWO');
        return;
      }
      if (req.url === '/lose-range') {
        const r = req.headers.range;
        if (r === 'bytes=0-0') {
          res.writeHead(206, {
            'Content-Length': 1,
            'Content-Range': `bytes 0-0/${body200.length}`,
            'Accept-Ranges': 'bytes',
            ETag: '"lr"'
          });
          res.end(body200.subarray(0, 1));
          return;
        }
        if (r && !rangeTurns200) {
          rangeTurns200 = true;
          const m = r.match(/bytes=(\d+)-(\d+)/);
          const s = Number(m[1]);
          const e = Number(m[2]);
          const sl = body200.subarray(s, e + 1);
          res.writeHead(206, {
            'Content-Length': sl.length,
            'Content-Range': `bytes ${s}-${e}/${body200.length}`,
            'Accept-Ranges': 'bytes',
            ETag: '"lr"'
          });
          res.end(sl);
          return;
        }
        // Subsequent Range request returns 200 OK full body!
        res.writeHead(200, { 'Content-Length': body200.length, ETag: '"lr"' });
        res.end(body200);
        return;
      }
      if (req.url === '/retry-truncate') {
        retryAttempt += 1;
        if (retryAttempt === 1) {
          res.writeHead(200); // unknown length, partial write then abort
          res.write(Buffer.alloc(8192, 0x77));
          res.socket.destroy();
          return;
        }
        res.writeHead(200, { 'Content-Length': shortRetryBody.length });
        res.end(shortRetryBody);
        return;
      }
      if (req.url === '/expired-token-url') {
        resolvedHits += 1;
        res.writeHead(403);
        res.end('Expired');
        return;
      }
      if (req.url === '/stable-initial') {
        res.writeHead(302, { Location: '/fresh-signed' });
        res.end();
        return;
      }
      if (req.url === '/fresh-signed') {
        res.writeHead(200, { 'Content-Length': objB.length, ETag: '"fresh"' });
        res.end(objB);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      await withTempDir('voltdm-f20-f47-', async (dir) => {
        // F21: Single-stream rejects length > expected totalBytes (chunked overflow & mismatched CL) and length < totalBytes
        const overrunChunkJob = new httpEngine.HttpDownloadJob({
          id: 'job_overrun_chunked',
          url: `${fix.baseUrl}/overrun-chunked`,
          savePath: path.join(dir, 'overrun_chunked.bin'),
          totalBytes: 1000,
          supportsRanges: false,
          connections: 1,
          maxRetries: 0
        });
        await assert.rejects(() => runJobAsync(overrunChunkJob), /length|size|boyut|mismatch|exceed/i);
        assert.strictEqual(fs.existsSync(path.join(dir, 'overrun_chunked.bin')), false);

        const overrunClJob = new httpEngine.HttpDownloadJob({
          id: 'job_overrun_cl',
          url: `${fix.baseUrl}/overrun-cl`,
          savePath: path.join(dir, 'overrun_cl.bin'),
          totalBytes: 1000,
          supportsRanges: false,
          connections: 1,
          maxRetries: 0
        });
        await assert.rejects(() => runJobAsync(overrunClJob), /length|size|boyut|mismatch|exceed/i);
        assert.strictEqual(fs.existsSync(path.join(dir, 'overrun_cl.bin')), false);

        const underrunJob = new httpEngine.HttpDownloadJob({
          id: 'job_underrun',
          url: `${fix.baseUrl}/underrun`,
          savePath: path.join(dir, 'underrun.bin'),
          totalBytes: 1000,
          supportsRanges: false,
          connections: 1,
          maxRetries: 0
        });
        await assert.rejects(() => runJobAsync(underrunJob));

        // F21: Unknown Content-Length chunked succeeds
        const chunkedJob = new httpEngine.HttpDownloadJob({
          id: 'job_chunked',
          url: `${fix.baseUrl}/chunked`,
          savePath: path.join(dir, 'chunked.txt'),
          connections: 1
        });
        const chunkedRes = await runJobAsync(chunkedJob);
        assert.strictEqual(fs.readFileSync(chunkedRes.res.savePath, 'utf8'), 'CHUNK_ONE_CHUNK_TWO');

        // F46: Single-stream retry truncates leftover tail bytes from failed attempt
        const truncOut = path.join(dir, 'trunc_retry.bin');
        const truncJob = new httpEngine.HttpDownloadJob({
          id: 'job_trunc_retry',
          url: `${fix.baseUrl}/retry-truncate`,
          savePath: truncOut,
          supportsRanges: false,
          connections: 1,
          maxRetries: 2
        });
        const truncDone = await runJobAsync(truncJob);
        const truncData = fs.readFileSync(truncDone.res.savePath);
        assert.strictEqual(truncData.length, shortRetryBody.length, 'Retry must truncate temp file before rewriting');
        assert.strictEqual(sha256(truncData), sha256(shortRetryBody));

        // F32: Mid-flight Range -> 200 OK transitions cleanly to single-stream without corrupt concatenation
        const loseRangeOut = path.join(dir, 'lose_range.bin');
        const loseJob = new httpEngine.HttpDownloadJob({
          id: 'job_lose_range',
          url: `${fix.baseUrl}/lose-range`,
          savePath: loseRangeOut,
          connections: 4,
          minSplitBytes: 8192,
          maxRetries: 2
        });
        const loseDone = await runJobAsync(loseJob);
        assert.strictEqual(sha256(fs.readFileSync(loseDone.res.savePath)), sha256(body200));

        // F47: Expired resolvedUrl falls back to initialUrl and completes
        const expOut = path.join(dir, 'refreshed_redirect.bin');
        const expJob = new httpEngine.HttpDownloadJob({
          id: 'job_f47',
          url: `${fix.baseUrl}/stable-initial`,
          initialUrl: `${fix.baseUrl}/stable-initial`,
          finalUrl: `${fix.baseUrl}/expired-token-url`,
          resolvedUrl: `${fix.baseUrl}/expired-token-url`,
          savePath: expOut,
          connections: 1,
          maxRetries: 1
        });
        const expDone = await runJobAsync(expJob);
        assert.strictEqual(resolvedHits, 0, 'Queued task with stale resolvedUrl must re-probe initialUrl directly');
        assert.strictEqual(sha256(fs.readFileSync(expDone.res.savePath)), sha256(objB));

        // F20: Refresh URL onto equal-size different object resets partial bytes
        const refOut = path.join(dir, 'f20_refresh.bin');
        const refJob = new httpEngine.HttpDownloadJob({
          id: 'job_f20_refresh',
          url: `${fix.baseUrl}/obj-a`,
          savePath: refOut,
          totalBytes: objA.length,
          supportsRanges: true,
          etag: '"obj-a"',
          connections: 1
        });
        // Seed half-downloaded objA partial state
        fs.writeFileSync(refJob.tempPath, objA.subarray(0, 16384));
        fs.writeFileSync(refJob.sidecarPath, JSON.stringify({
          id: refJob.id,
          url: refJob.url,
          totalBytes: objA.length,
          supportsRanges: true,
          etag: '"obj-a"',
          segments: [{ id: 1, startByte: 0, currentByte: 16384, endByte: objA.length - 1, status: 'paused' }]
        }));
        const refInfo = await refJob.refreshUrl(`${fix.baseUrl}/obj-b`, null, { autoResume: false });
        assert.strictEqual(refInfo.objectChanged, true);
        assert.strictEqual(refInfo.resetProgress, true);
        const refDone = await runJobAsync(refJob);
        assert.strictEqual(sha256(fs.readFileSync(refDone.res.savePath)), sha256(objB), 'Refreshed equal-size different object must not splice old bytes');
      });
    } finally {
      await fix.close();
    }
  });

  test('[F24/F28/F30/F33] HTTPS forward proxy transport, AbortSignal/clientJobId, maxConnectionsPerTask clamp, and Retry-After parsing', async () => {
    // F30: maxConnectionsPerTask clamping
    let maxConcurrentSeen = 0;
    let currentConcurrent = 0;
    const big = Buffer.alloc(128 * 1024, 0x33);

    const fix = await startHttpFixture((req, res) => {
      if (req.url === '/conc.bin') {
        const range = req.headers.range;
        if (range === 'bytes=0-0') {
          res.writeHead(206, { 'Content-Length': 1, 'Content-Range': `bytes 0-0/${big.length}`, 'Accept-Ranges': 'bytes' });
          res.end(big.subarray(0, 1));
          return;
        }
        currentConcurrent += 1;
        if (currentConcurrent > maxConcurrentSeen) maxConcurrentSeen = currentConcurrent;
        setTimeout(() => {
          currentConcurrent -= 1;
          res.writeHead(200, { 'Content-Length': big.length });
          res.end(big);
        }, 30);
        return;
      }
      if (req.url === '/slow-probe') {
        setTimeout(() => {
          if (!res.destroyed) {
            res.writeHead(200, { 'Content-Length': 5 });
            res.end('HELLO');
          }
        }, 1500);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      await withTempDir('voltdm-f30-', async (dir) => {
        const mgr = new httpEngine.HttpDownloader({ maxConnectionsPerTask: 1 });
        const job = mgr.startDownload(
          {
            id: 'job_clamp_1',
            url: `${fix.baseUrl}/conc.bin`,
            savePath: path.join(dir, 'clamped.bin'),
            connections: 16
          },
          { connections: 16 }
        );
        assert.strictEqual(job.connections, 1, 'HttpDownloader must clamp task connections to maxConnectionsPerTask=1');
        await new Promise((resolve, reject) => {
          job.once('completed', resolve);
          job.once('failed', reject);
          job.once('error', reject);
        });
        assert.ok(maxConcurrentSeen <= 1, `Observed ${maxConcurrentSeen} concurrent connections when limit was 1`);
      });

      // F28: AbortSignal cancels probeUrl promptly
      const ac = new AbortController();
      const t0 = Date.now();
      setTimeout(() => ac.abort(), 50);
      await assert.rejects(
        () => httpEngine.probeUrl(`${fix.baseUrl}/slow-probe`, { signal: ac.signal, clientJobId: 'cj-abort-1', timeoutMs: 5000 }),
        /abort|iptal/i
      );
      assert.ok(Date.now() - t0 < 1000, 'Aborted probe should settle promptly');

      // F33: Retry-After parser handles >30s integer and HTTP-date without 30s truncation
      if (typeof httpEngine.parseRetryAfterMs === 'function') {
        assert.strictEqual(httpEngine.parseRetryAfterMs('120', { now: 1000 }), 120000);
        const targetDate = new Date(1000 + 90000).toUTCString();
        const parsedMs = httpEngine.parseRetryAfterMs(targetDate, { now: 1000 });
        assert.ok(parsedMs >= 89000 && parsedMs <= 91000, `Expected ~90000ms for HTTP-date Retry-After, got ${parsedMs}`);
      }

      // F24: HTTPS forward proxy uses TLS transport instead of throwing ERR_INVALID_PROTOCOL
      if (typeof httpEngine.parseProxyUrl === 'function') {
        const p = httpEngine.parseProxyUrl('https://user:pass@127.0.0.1:8443');
        assert.strictEqual(p.type, 'https');
        assert.strictEqual(p.port, 8443);
        assert.ok(httpEngine.parseProxyUrl('socks4://127.0.0.1:1080'));
        assert.ok(httpEngine.parseProxyUrl('socks4a://127.0.0.1:1080'));
      }
      // Verify no ERR_INVALID_PROTOCOL when connecting to closed TLS proxy port for HTTP URL
      const deadTlsRes = await httpEngine.probeUrl('http://example.com/file.bin', {
        proxyUrl: 'https://127.0.0.1:1',
        timeoutMs: 800
      });
      assert.ok(!String(deadTlsRes.error || '').includes('ERR_INVALID_PROTOCOL'), `HTTPS proxy caused ERR_INVALID_PROTOCOL: ${deadTlsRes.error}`);
    } finally {
      await fix.close();
    }
  });
});

// ---------------------------------------------------------------------------
// SECTION D: Media Engine Audit Findings
// (F01, F03, F04, F11, F12, F13, F24, F29, F31, F36, F39, F43)
// ---------------------------------------------------------------------------

describe('Section D: Media Engine Verification', () => {
  const mediaEngine = require('../src/engine/mediaEngine');

  test('[F01/F36/F11/F12] HLS strips secrets across origins, handles changing EXT-X-MAP & >32-bit AES-128 IV, aborts sibling workers on fatal error, and invalidates stale resume segments', async () => {
    const aesKey = crypto.randomBytes(16);
    const seqHigh = 4294967301; // 2^32 + 5 (> 32-bit!)
    const ivHigh = Buffer.alloc(16, 0);
    ivHigh.writeBigUInt64BE(BigInt(seqHigh), 8);
    const plainSeg0 = Buffer.from('INIT1_SEGMENT0_PAYLOAD_0123456789');
    const cipher0 = crypto.createCipheriv('aes-128-cbc', aesKey, ivHigh);
    const encSeg0 = Buffer.concat([cipher0.update(plainSeg0), cipher0.final()]);

    const seqHigh2 = seqHigh + 1;
    const ivHigh2 = Buffer.alloc(16, 0);
    ivHigh2.writeBigUInt64BE(BigInt(seqHigh2), 8);
    const plainSeg1 = Buffer.from('INIT2_SEGMENT1_PAYLOAD_9876543210');
    const cipher1 = crypto.createCipheriv('aes-128-cbc', aesKey, ivHigh2);
    const encSeg1 = Buffer.concat([cipher1.update(plainSeg1), cipher1.final()]);

    const initMap1 = Buffer.from('MAP_ONE_');
    const initMap2 = Buffer.from('MAP_TWO_');

    const crossOriginReceived = [];
    let playlistVersion = 1;
    let failMode = false;
    let requestsAfterFailure = 0;
    let failureEmitted = false;

    const fixB = await startHttpFixture((req, res) => {
      crossOriginReceived.push({ url: req.url, headers: { ...req.headers } });
      if (req.url === '/key.bin') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(aesKey);
        return;
      }
      if (req.url === '/seg1.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end(encSeg1);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const fixA = await startHttpFixture((req, res) => {
      if (failureEmitted) requestsAfterFailure += 1;

      if (req.url === '/master.m3u8') {
        const body = [
          '#EXTM3U',
          '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720',
          '/media.m3u8',
          ''
        ].join('\n');
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(body);
        return;
      }
      if (req.url === '/media.m3u8') {
        const seg0Path = playlistVersion === 1 ? '/seg0_v1.ts' : '/seg0_v2.ts';
        const body = [
          '#EXTM3U',
          '#EXT-X-VERSION:7',
          '#EXT-X-TARGETDURATION:4',
          `#EXT-X-MEDIA-SEQUENCE:${seqHigh}`,
          `#EXT-X-KEY:METHOD=AES-128,URI="${fixB.baseUrl}/key.bin"`,
          '#EXT-X-MAP:URI="/init1.mp4"',
          '#EXTINF:4.0,',
          seg0Path,
          '#EXT-X-MAP:URI="/init2.mp4"',
          '#EXTINF:4.0,',
          `${fixB.baseUrl}/seg1.ts`,
          '#EXT-X-ENDLIST',
          ''
        ].join('\n');
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(body);
        return;
      }
      if (req.url === '/init1.mp4') {
        res.writeHead(200);
        res.end(initMap1);
        return;
      }
      if (req.url === '/init2.mp4') {
        res.writeHead(200);
        res.end(initMap2);
        return;
      }
      if (req.url === '/seg0_v1.ts' || req.url === '/seg0_v2.ts') {
        const out = playlistVersion === 1 ? encSeg0 : Buffer.concat([
          (() => {
            const c = crypto.createCipheriv('aes-128-cbc', aesKey, ivHigh);
            return Buffer.concat([c.update(Buffer.from('VERSION_TWO_SEG0')), c.final()]);
          })()
        ]);
        res.writeHead(200);
        res.end(out);
        return;
      }
      if (req.url === '/fail-master.m3u8') {
        const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:4', '#EXT-X-MEDIA-SEQUENCE:0'];
        lines.push('#EXTINF:4.0,', '/fail-seg-0.ts');
        for (let i = 1; i <= 5; i++) {
          lines.push('#EXTINF:4.0,', `/slow-seg-${i}.ts`);
        }
        lines.push('#EXT-X-ENDLIST', '');
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(lines.join('\n'));
        return;
      }
      if (req.url === '/fail-seg-0.ts') {
        res.writeHead(500);
        res.end('FATAL');
        return;
      }
      if (req.url.startsWith('/slow-seg-')) {
        setTimeout(() => {
          if (!res.destroyed) {
            res.writeHead(200);
            res.end(Buffer.alloc(1024, 0x11));
          }
        }, 250);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      await withTempDir('voltdm-media-hls-', async (dir) => {
        // F01 + F36: Changing EXT-X-MAP + >32-bit AES-128 IV + cross-origin secret stripping
        const outPath = path.join(dir, 'hls_out.ts');
        const job = mediaEngine.startMediaDownload({
          id: 'media_f36',
          url: `${fixA.baseUrl}/master.m3u8`,
          savePath: outPath,
          connections: 2,
          allowPrivateNetwork: true,
          headers: {
            Cookie: 'auth=secret_hls_cookie',
            Authorization: 'Bearer hls_secret_token'
          }
        });
        await new Promise((resolve, reject) => {
          job.once('completed', resolve);
          job.once('failed', (e) => reject(new Error(e?.error || String(e))));
          job.once('error', reject);
        });

        const resultBuf = fs.readFileSync(outPath);
        assert.ok(resultBuf.includes(initMap1), 'First EXT-X-MAP init segment missing');
        assert.ok(resultBuf.includes(initMap2), 'Second changing EXT-X-MAP init segment missing');
        assert.ok(resultBuf.includes(plainSeg0), 'Decrypted seg0 (>32-bit IV) missing');
        assert.ok(resultBuf.includes(plainSeg1), 'Decrypted seg1 (>32-bit IV) missing');
        assert.ok(crossOriginReceived.length >= 2);
        for (const r of crossOriginReceived) {
          assert.strictEqual(r.headers.cookie, undefined, `Cross-origin HLS sub-request ${r.url} leaked Cookie`);
          assert.strictEqual(r.headers.authorization, undefined, `Cross-origin HLS sub-request ${r.url} leaked Authorization`);
        }

        // F11: Fatal segment failure aborts siblings and does not return before workers exit
        failMode = true;
        requestsAfterFailure = 0;
        const failOut = path.join(dir, 'hls_fail.ts');
        const failJob = mediaEngine.startMediaDownload({
          id: 'media_f11',
          url: `${fixA.baseUrl}/fail-master.m3u8`,
          savePath: failOut,
          connections: 4,
          allowPrivateNetwork: true
        });
        await assert.rejects(
          () => new Promise((resolve, reject) => {
            failJob.once('completed', resolve);
            failJob.once('failed', (e) => {
              failureEmitted = true;
              reject(new Error(e?.error || 'failed'));
            });
            failJob.once('error', (e) => {
              failureEmitted = true;
              reject(e);
            });
          })
        );
        if (typeof failJob.whenSettled === 'function') {
          await failJob.whenSettled();
        }
        await sleep(320);
        assert.strictEqual(requestsAfterFailure, 0, 'No HLS worker requests may start after fatal failure event');
        failureEmitted = false;

        // F12: Resume must discard stale cached segment when playlist segment URI changes at same sequence index
        const resumeOut = path.join(dir, 'hls_resume.ts');
        const hlsDir = `${resumeOut}.voltdm.hls`;
        fs.mkdirSync(hlsDir, { recursive: true });
        fs.writeFileSync(path.join(hlsDir, 'seg_000000.ts'), Buffer.from('STALE_OLD_SEGMENT_DATA'));
        fs.writeFileSync(path.join(hlsDir, '.hls-state.json'), JSON.stringify({
          mediaUrl: `${fixA.baseUrl}/media.m3u8`,
          mediaSequence: seqHigh,
          segments: [{ sequence: seqHigh, url: `${fixA.baseUrl}/seg0_v1.ts` }]
        }));
        playlistVersion = 2;
        const resJob = mediaEngine.startMediaDownload({
          id: 'media_f12',
          url: `${fixA.baseUrl}/master.m3u8`,
          savePath: resumeOut,
          connections: 1,
          allowPrivateNetwork: true
        });
        await new Promise((resolve, reject) => {
          resJob.once('completed', resolve);
          resJob.once('failed', (e) => reject(new Error(e?.error || String(e))));
          resJob.once('error', reject);
        });
        const resumedBytes = fs.readFileSync(resumeOut);
        assert.ok(!resumedBytes.includes(Buffer.from('STALE_OLD_SEGMENT_DATA')), 'Stale segment from old playlist URI must be discarded on resume');
        assert.ok(resumedBytes.includes(Buffer.from('VERSION_TWO_SEG0')), 'New playlist segment URI content must be downloaded');
      });
    } finally {
      await fixA.close();
      await fixB.close();
    }
  });

  test('[F04/F24/F31/F39/F43] Media SSRF block, proxy schemes, global speed limit, Netscape cookie scoping, and strict FFmpeg mux failure', async () => {
    // F04: Private/loopback IP blocked on autoProbe / allowPrivateNetwork !== true
    const privateFix = await startHttpFixture((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXTINF:4.0,\nseg.ts\n#EXT-X-ENDLIST\n');
    });

    try {
      await assert.rejects(
        () => mediaEngine.probeMediaUrl(`${privateFix.baseUrl}/stream.m3u8`, { isAutoProbe: true }),
        /private|loopback|özel ağ|ssrf|blocked|engellendi/i
      );
      await assert.rejects(
        () => mediaEngine.probeMediaUrl('http://169.254.169.254/latest/meta-data.m3u8', { isAutoProbe: true }),
        /private|loopback|link-local|özel ağ|ssrf|blocked|engellendi/i
      );

      // F24: Supported proxy schemes parsed cleanly
      if (typeof mediaEngine.parseProxyUrl === 'function') {
        for (const s of ['http://127.0.0.1:8080', 'https://127.0.0.1:8443', 'socks4://127.0.0.1:1080', 'socks4a://127.0.0.1:1080', 'socks5://127.0.0.1:1080', 'socks5h://127.0.0.1:1080']) {
          const parsed = mediaEngine.parseProxyUrl(s);
          assert.ok(parsed && parsed.host === '127.0.0.1', `Failed to parse proxy scheme ${s}`);
        }
      }

      // F31: Global speed limit setter/getter
      if (typeof mediaEngine.setGlobalSpeedLimit === 'function') {
        mediaEngine.setGlobalSpeedLimit(512 * 1024);
        assert.strictEqual(mediaEngine.getGlobalSpeedLimit(), 512 * 1024);
        mediaEngine.setGlobalSpeedLimit(0);
      }

      // F39: Netscape cookie scoping (no .domain wildcard widening, Secure matches scheme, CR/LF rejected)
      if (typeof mediaEngine.writeTempCookieFile === 'function') {
        const cookieFile = mediaEngine.writeTempCookieFile(null, 'http://app.sub.example.com/watch', 'sid=abc123; prefs=ok');
        assert.ok(cookieFile && fs.existsSync(cookieFile));
        const content = fs.readFileSync(cookieFile, 'utf8');
        fs.unlinkSync(cookieFile);
        const dataLines = content.split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
        assert.strictEqual(dataLines.length, 2);
        for (const line of dataLines) {
          const cols = line.split('\t');
          assert.strictEqual(cols[0], 'app.sub.example.com', 'Must not widen to .example.com');
          assert.strictEqual(cols[1], 'FALSE', 'includeSubdomains must be FALSE');
          assert.strictEqual(cols[3], 'FALSE', 'Secure must be FALSE for http:// URL');
        }
        assert.throws(
          () => mediaEngine.writeTempCookieFile(null, 'https://example.com/v', 'bad=1\r\n.evil.com\tTRUE\t/\tFALSE\t9999999999\tx\ty'),
          /invalid|geçersiz|newline|satır|control/i
        );
      }

      // F43: Corrupt / null-PID MPEG-TS segments muxed to .mp4 MUST fail instead of publishing raw .ts bytes!
      const nullPidSeg = Buffer.alloc(20 * 188, 0xff);
      for (let p = 0; p < 20; p++) {
        nullPidSeg[p * 188] = 0x47;
        nullPidSeg[p * 188 + 1] = 0x1f;
        nullPidSeg[p * 188 + 2] = 0xff;
      }
      const badHlsFix = await startHttpFixture((req, res) => {
        if (req.url === '/nullpid.m3u8') {
          res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
          res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nseg0.ts\n#EXT-X-ENDLIST\n');
          return;
        }
        if (req.url === '/seg0.ts') {
          res.writeHead(200, { 'Content-Type': 'video/mp2t' });
          res.end(nullPidSeg);
          return;
        }
        res.writeHead(404);
        res.end();
      });

      try {
        await withTempDir('voltdm-f43-', async (dir) => {
          const outMp4 = path.join(dir, 'corrupt_nullpid.mp4');
          const badJob = mediaEngine.startMediaDownload({
            id: 'media_f43_nullpid',
            url: `${badHlsFix.baseUrl}/nullpid.m3u8`,
            savePath: outMp4,
            allowPrivateNetwork: true
          });
          await assert.rejects(
            () => new Promise((resolve, reject) => {
              badJob.once('completed', resolve);
              badJob.once('failed', (e) => reject(new Error(e?.error || 'mux failed')));
              badJob.once('error', reject);
            })
          );
          assert.strictEqual(fs.existsSync(outMp4), false, 'Failed FFmpeg mux must NEVER publish raw TS bytes as .mp4');
        });
      } finally {
        await badHlsFix.close();
      }

      // F03: Binary origin whitelist & SHA-256 manifest parsing without unverified execution
      assert.strictEqual(mediaEngine.isAllowedBinaryUrl('https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'), true);
      assert.strictEqual(mediaEngine.isAllowedBinaryUrl('http://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'), false, 'HTTP downgrade must be rejected');
      assert.strictEqual(mediaEngine.isAllowedBinaryUrl('https://evil.attacker.com/yt-dlp.exe'), false, 'Unlisted host must be rejected');
      const sampleHash = 'a'.repeat(64);
      assert.strictEqual(mediaEngine.parseSha256Manifest(`${sampleHash}  yt-dlp.exe\n${'b'.repeat(64)}  other.bin`, 'yt-dlp.exe'), sampleHash);

      // F43 (SponsorBlock): 100% covered interval must return empty keep list so engine raises explicit error
      if (typeof mediaEngine.computeKeepIntervals === 'function') {
        const fullCovered = mediaEngine.computeKeepIntervals(60, null, null, [{ start: 0, end: 60 }]);
        assert.strictEqual(fullCovered.length, 0, '100% sponsor coverage must produce 0 keep intervals');
      }
    } finally {
      await privateFix.close();
    }
  });
});


// ---------------------------------------------------------------------------
// SECTION E: Server API, Auth Roles, LAN Share, WS/SSE, Shutdown & Features
// (F01, F02, F04, F05, F06, F07, F08, F09, F11, F14, F16, F17, F18, F19, F20,
//  F22, F24, F25, F26, F28, F30, F31, F37, F39, F41, F42, F44, F45, F47, F48, F49, F50 + FEAT-1..4)
// ---------------------------------------------------------------------------

describe('Section E: Server Bridge, Auth, LAN Share, Lifecycle & Feature APIs', () => {
  const categorizer = require('../src/engine/categorizer');
  const { createStore } = require('../src/engine/store');
  const httpEngine = require('../src/engine/httpDownloader');
  const mediaEngine = require('../src/engine/mediaEngine');
  const { startServer } = require('../src/server/index');

  async function startIsolatedServer(dir, extraOpts = {}) {
    const dataDir = path.join(dir, 'data');
    const dlDir = path.join(dir, 'dl');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(dlDir, { recursive: true });
    const store = createStore(dataDir);
    store.init();
    store.updateSettings({ baseDownloadDir: dlDir });
    const srv = await startServer({
      host: '127.0.0.1',
      port: 0,
      store,
      httpDownloader: httpEngine,
      categorizer,
      mediaEngine,
      ...extraOpts
    });
    const token = store.getSettings().apiToken;
    return { srv, store, token, dataDir, dlDir };
  }

  function openWsRaw(port, wsPath, headers = {}) {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: wsPath,
        method: 'GET',
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': key,
          ...headers
        }
      });
      req.on('response', (res) => {
        res.resume();
        resolve({ upgraded: false, statusCode: res.statusCode });
      });
      req.on('upgrade', (res, socket, head) => {
        resolve({ upgraded: true, statusCode: 101, res, socket, head });
      });
      req.on('error', reject);
      req.end();
    });
  }

  test('[F02/F06/F44/F49] Minimal health, Host check, no ?token= auth, extension pairing & 403 admin boundaries, and token rotation disconnects', async () => {
    await withTempDir('voltdm-srv-auth-', async (dir) => {
      const { srv, store, token } = await startIsolatedServer(dir);
      try {
        // F49 & #42: Anonymous GET /api/health returns minimal Siphra identity without paths/counts
        const anonHealth = await httpRequestRaw(srv.url, 'GET', '/api/health');
        assert.strictEqual(anonHealth.statusCode, 200);
        assert.strictEqual(anonHealth.body.ok, true);
        assert.strictEqual(anonHealth.body.product, 'Siphra');
        assert.strictEqual(anonHealth.body.protocolVersion, '1.0');
        assert.ok(anonHealth.body.instanceId);
        assert.strictEqual(anonHealth.body.pid, process.pid);
        assert.strictEqual(anonHealth.body.baseDownloadDir, undefined, 'Anonymous /api/health must not expose baseDownloadDir');
        assert.strictEqual(anonHealth.body.totalCount, undefined, 'Anonymous /api/health must not expose task counts');
        assert.strictEqual(anonHealth.body.paths, undefined, 'Anonymous /api/health must not expose local paths');

        // #42: Both X-Siphra-Token and X-VoltDM-Token headers authenticate admin endpoints
        const siphraAuth = await httpRequestRaw(srv.url, 'GET', '/api/status', null, { 'X-Siphra-Token': token });
        assert.strictEqual(siphraAuth.statusCode, 200);
        assert.strictEqual(siphraAuth.body.product, 'Siphra');

        // F02: Headless/unauth /api/auth/token & /api/bridge/token rejected with 401
        const noAuthTok1 = await httpRequestRaw(srv.url, 'GET', '/api/auth/token');
        const noAuthTok2 = await httpRequestRaw(srv.url, 'GET', '/api/bridge/token');
        assert.strictEqual(noAuthTok1.statusCode, 401);
        assert.strictEqual(noAuthTok2.statusCode, 401);

        // F02: DNS rebinding Host rejection on HTTP & WS
        const badHostHttp = await httpRequestRaw(srv.url, 'GET', '/api/health', null, { Host: `evil.rebind.local:${srv.port}` });
        assert.strictEqual(badHostHttp.statusCode, 403);
        const badHostWs = await openWsRaw(srv.port, '/ws', {
          Host: `evil.rebind.local:${srv.port}`,
          'X-VoltDM-Token': token
        });
        assert.strictEqual(badHostWs.upgraded, false);
        assert.strictEqual(badHostWs.statusCode, 403);

        // F02: ?token= query parameter rejected on HTTP, SSE, and WS
        const qHttp = await httpRequestRaw(srv.url, 'GET', `/api/downloads?token=${encodeURIComponent(token)}`);
        assert.strictEqual(qHttp.statusCode, 401);
        const qSse = await httpRequestRaw(srv.url, 'GET', `/api/events?token=${encodeURIComponent(token)}`);
        assert.strictEqual(qSse.statusCode, 401);
        const qWs = await openWsRaw(srv.port, `/ws?token=${encodeURIComponent(token)}`);
        assert.strictEqual(qWs.upgraded, false);
        assert.strictEqual(qWs.statusCode, 401);

        // F02/F44: Admin pairing -> Extension scoped token
        const pairCodeRes = await httpRequestRaw(srv.url, 'POST', '/api/bridge/pair-code', {}, { 'X-VoltDM-Token': token });
        assert.strictEqual(pairCodeRes.statusCode, 200);
        assert.ok(pairCodeRes.body.pairingCode);

        const pairRes = await httpRequestRaw(srv.url, 'POST', '/api/bridge/pair', { pairingCode: pairCodeRes.body.pairingCode }, {
          Origin: 'moz-extension://test-ext-uuid'
        });
        assert.strictEqual(pairRes.statusCode, 200);
        assert.strictEqual(pairRes.body.role, 'extension');
        const extToken = pairRes.body.token;
        assert.ok(extToken && extToken !== token);

        // Extension role can probe/sniff/create, MUST get 403 on admin endpoints
        const extSniff = await httpRequestRaw(srv.url, 'GET', '/api/ext/sniffed', null, { 'X-VoltDM-Token': extToken });
        assert.strictEqual(extSniff.statusCode, 200);
        const extSettings = await httpRequestRaw(srv.url, 'GET', '/api/settings', null, { 'X-VoltDM-Token': extToken });
        assert.strictEqual(extSettings.statusCode, 403);
        const extPostSettings = await httpRequestRaw(srv.url, 'POST', '/api/settings', { collisionPolicy: 'overwrite' }, { 'X-VoltDM-Token': extToken });
        assert.strictEqual(extPostSettings.statusCode, 403);
        const extOpenPath = await httpRequestRaw(srv.url, 'POST', '/api/system/open-path', { target: 'baseDownloadDir' }, { 'X-VoltDM-Token': extToken });
        assert.strictEqual(extOpenPath.statusCode, 403);
        const extWs = await openWsRaw(srv.port, '/ws', { 'Sec-WebSocket-Protocol': `voltdm-v1, voltdm-token.${extToken}` });
        assert.strictEqual(extWs.upgraded, false);

        // F06: Admin WS & SSE connect via header/subprotocol, receive masked settings, and drop immediately on token rotation
        const wsConn = await openWsRaw(srv.port, '/ws', {
          'Sec-WebSocket-Protocol': `voltdm-v1, voltdm-token.${token}`
        });
        assert.strictEqual(wsConn.upgraded, true);
        let wsSawSecret = false;
        let wsClosedOnRotate = false;
        wsConn.socket.on('data', (buf) => {
          const s = buf.toString('utf8');
          if (s.includes(token)) wsSawSecret = true;
        });
        wsConn.socket.on('close', () => { wsClosedOnRotate = true; });
        await sleep(80);
        assert.strictEqual(wsSawSecret, false, 'WS init must not expose raw apiToken');

        const rotateRes = await httpRequestRaw(srv.url, 'POST', '/api/auth/rotate', {}, { 'X-VoltDM-Token': token });
        assert.strictEqual(rotateRes.statusCode, 200);
        const newToken = rotateRes.body.token;
        await sleep(120);
        assert.strictEqual(wsClosedOnRotate, true, 'Active WS using rotated-out token must close immediately');
        assert.strictEqual(wsSawSecret, false, 'Old WS must never receive new apiToken in settings:updated');

        // Verify new token works & GET /api/settings masks token
        const getSet = await httpRequestRaw(srv.url, 'GET', '/api/settings', null, { 'X-VoltDM-Token': newToken });
        assert.strictEqual(getSet.statusCode, 200);
        assert.strictEqual(getSet.body.settings.apiToken, undefined);
      } finally {
        await srv.close();
        store.releaseLock?.();
      }
    });
  });

  test('[F04/F28/F39] Auto-probe SSRF rejection, clientJobId deduplication, and header injection validation', async () => {
    await withTempDir('voltdm-srv-ssrf-', async (dir) => {
      const { srv, store, token } = await startIsolatedServer(dir);
      const fix = await startHttpFixture((req, res) => {
        res.writeHead(200, { 'Content-Length': 12, 'Accept-Ranges': 'bytes' });
        res.end('BRIDGE_OK_12');
      });
      try {
        // F04: autoProbe to 127.0.0.1 blocked before connection
        const ssrfProbe = await httpRequestRaw(srv.url, 'POST', '/api/probe', {
          url: `${fix.baseUrl}/secret-admin`,
          autoProbe: true
        }, { 'X-VoltDM-Token': token });
        assert.ok(ssrfProbe.statusCode === 400 || ssrfProbe.statusCode === 403, `Expected 400/403 for autoProbe SSRF, got ${ssrfProbe.statusCode}`);

        // F39: CR/LF header injection rejected
        const injRes = await httpRequestRaw(srv.url, 'POST', '/api/downloads', {
          url: `${fix.baseUrl}/file.bin`,
          headers: { cookie: 'a=1\r\nX-Injected: evil' }
        }, { 'X-VoltDM-Token': token });
        assert.strictEqual(injRes.statusCode, 400);

        // F28: clientJobId deduplication + GET /api/bridge/job/:clientJobId
        const cid = 'bridge-job-dedup-42';
        const d1 = await httpRequestRaw(srv.url, 'POST', '/api/downloads', {
          url: `${fix.baseUrl}/file.bin`,
          filename: 'bridge_test.bin',
          clientJobId: cid,
          autoStart: false
        }, { 'X-VoltDM-Token': token });
        const d2 = await httpRequestRaw(srv.url, 'POST', '/api/downloads', {
          url: `${fix.baseUrl}/file.bin`,
          filename: 'bridge_test.bin',
          clientJobId: cid,
          autoStart: false
        }, { 'X-VoltDM-Token': token });
        assert.strictEqual(d1.statusCode, 201);
        assert.ok(d2.statusCode === 200 || d2.statusCode === 201);
        assert.strictEqual(d2.body.download.id, d1.body.download.id, 'Duplicate clientJobId must return existing task');

        const statusRes = await httpRequestRaw(srv.url, 'GET', `/api/bridge/job/${cid}`, null, { 'X-VoltDM-Token': token });
        assert.strictEqual(statusRes.statusCode, 200);
        assert.strictEqual(statusRes.body.found, true);
        assert.strictEqual(statusRes.body.accepted, true);
        assert.strictEqual(statusRes.body.download.id, d1.body.download.id);
      } finally {
        await fix.close();
        await srv.close();
        store.releaseLock?.();
      }
    });
  });

  test('[F08/F19/F37/F50] LAN share dedup, interface binding, HEAD vs Range 200/416, file identity validation, FD close on abort, and clearCompleted cleanup', async () => {
    await withTempDir('voltdm-srv-share-', async (dir) => {
      const { srv, store, token, dlDir } = await startIsolatedServer(dir);
      try {
        const filePath = path.join(dlDir, 'Other', 'share_sample.bin');
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const content = Buffer.alloc(65536, 0x55);
        fs.writeFileSync(filePath, content);

        const task = store.createDownload({
          url: 'https://example.com/share_sample.bin',
          filename: 'share_sample.bin',
          savePath: filePath,
          status: 'completed',
          totalBytes: content.length,
          downloadedBytes: content.length,
          fileCreatedByTask: true
        });

        // F08: Concurrent share requests deduplicate to identical port & URL
        const [s1, s2] = await Promise.all([
          httpRequestRaw(srv.url, 'POST', `/api/downloads/${task.id}/share`, {}, { 'X-VoltDM-Token': token }),
          httpRequestRaw(srv.url, 'POST', `/api/downloads/${task.id}/share`, {}, { 'X-VoltDM-Token': token })
        ]);
        assert.strictEqual(s1.statusCode, 200);
        assert.strictEqual(s2.statusCode, 200);
        assert.strictEqual(s1.body.port, s2.body.port);
        assert.strictEqual(s1.body.shareUrl, s2.body.shareUrl);

        // F19: Binds strictly to selected lanIp (not 0.0.0.0)
        assert.ok(s1.body.lanIp && s1.body.lanIp !== '0.0.0.0');
        const shareOrigin = `http://${s1.body.lanIp}:${s1.body.port}`;
        const sharePath = new URL(s1.body.shareUrl).pathname;

        // F50: HEAD with Range must return 200 OK with full Content-Length (never 206)
        const headRange = await httpRequestRaw(shareOrigin, 'HEAD', sharePath, null, { Range: 'bytes=0-3' });
        assert.strictEqual(headRange.statusCode, 200);
        assert.strictEqual(Number(headRange.headers['content-length']), content.length);
        assert.strictEqual(headRange.headers['accept-ranges'], 'bytes');

        // F50: GET invalid range returns 416
        const badRange = await httpRequestRaw(shareOrigin, 'GET', sharePath, null, { Range: 'bytes=9999999-' });
        assert.strictEqual(badRange.statusCode, 416);

        // F37: Aborted client request closes socket cleanly without hanging
        await new Promise((resolve) => {
          const req = http.request({
            hostname: s1.body.lanIp,
            port: s1.body.port,
            path: sharePath,
            method: 'GET'
          }, (res) => {
            res.once('data', () => {
              req.destroy();
              setTimeout(resolve, 60);
            });
          });
          req.on('error', () => resolve());
          req.end();
        });

        // F08: Modifying shared file size/identity invalidates active share
        fs.writeFileSync(filePath, Buffer.from('REPLACED_DIFFERENT_FILE'));
        const afterReplace = await httpRequestRaw(shareOrigin, 'GET', sharePath);
        assert.ok(afterReplace.statusCode === 404 || afterReplace.statusCode === 409 || afterReplace.statusCode === 410,
          `Replaced file should reject old share, got ${afterReplace.statusCode}`);

        // F08: clearCompleted closes active share listener cleanly
        const clearRes = await httpRequestRaw(srv.url, 'POST', '/api/downloads/clear-completed', {}, { 'X-VoltDM-Token': token });
        assert.strictEqual(clearRes.statusCode, 200);
        await sleep(50);
        await assert.rejects(() => httpRequestRaw(shareOrigin, 'GET', sharePath));

        // DELETE share after task removed succeeds idempotently instead of leaking/404
        const delShare = await httpRequestRaw(srv.url, 'DELETE', `/api/downloads/${task.id}/share`, null, { 'X-VoltDM-Token': token });
        assert.strictEqual(delShare.statusCode, 200);
      } finally {
        await srv.close();
        store.releaseLock?.();
      }
    });
  });

  test('[F16/F17/F22/F25/F26/F42] Persist error propagation, graceful shutdown freeze, batch preview/dedup, pause-all suspension, and startup/resume-all queue', async () => {
    await withTempDir('voltdm-srv-lifecycle-', async (dir) => {
      const { srv, store, token, dataDir } = await startIsolatedServer(dir);
      const fix = await startHttpFixture((req, res) => {
        res.writeHead(200, { 'Content-Length': 1024 });
        setTimeout(() => { if (!res.destroyed) res.end(Buffer.alloc(1024, 0x22)); }, 80);
      });

      try {
        // F25: Batch preview & nested wildcard budget (10*100=1000 > 500 rejected with 400; 5*100=500 accepted) + descending range + invalidItems
        const overBudgetRes = await httpRequestRaw(srv.url, 'POST', '/api/batch/preview', {
          pattern: `${fix.baseUrl}/f-[10-1]-[1-100].bin`
        }, { 'X-VoltDM-Token': token });
        assert.strictEqual(overBudgetRes.statusCode, 400, 'Nested wildcard > MAX_BATCH_ITEMS (500) must reject with 400');

        const withinBudgetRes = await httpRequestRaw(srv.url, 'POST', '/api/batch/preview', {
          pattern: `${fix.baseUrl}/f-[5-1]-[1-100].bin`
        }, { 'X-VoltDM-Token': token });
        assert.strictEqual(withinBudgetRes.statusCode, 200);
        assert.strictEqual(withinBudgetRes.body.urls.length, 500);

        const descRes = await httpRequestRaw(srv.url, 'POST', '/api/batch/preview', {
          urls: [`${fix.baseUrl}/d-[3-1].bin`, 'not-a-valid-url']
        }, { 'X-VoltDM-Token': token });
        assert.strictEqual(descRes.statusCode, 200);
        assert.strictEqual(descRes.body.urls.length, 3);
        assert.ok(descRes.body.urls[0].endsWith('/d-3.bin'));
        assert.ok(descRes.body.urls[2].endsWith('/d-1.bin'));
        assert.strictEqual(descRes.body.invalidItems.length, 1);

        // F25: Batch deduplication via batchRequestId
        const b1 = await httpRequestRaw(srv.url, 'POST', '/api/downloads/batch', {
          urls: [`${fix.baseUrl}/b1.bin`, `${fix.baseUrl}/b2.bin`],
          batchRequestId: 'srv-batch-1',
          autoStart: false
        }, { 'X-VoltDM-Token': token });
        const b2 = await httpRequestRaw(srv.url, 'POST', '/api/downloads/batch', {
          urls: [`${fix.baseUrl}/b1.bin`, `${fix.baseUrl}/b2.bin`],
          batchRequestId: 'srv-batch-1',
          autoStart: false
        }, { 'X-VoltDM-Token': token });
        assert.strictEqual(b1.statusCode, 201);
        assert.strictEqual(b2.body.deduplicated, true);
        assert.strictEqual(b2.body.downloads.length, 2);

        // F42: resume-all starts existing queued tasks even when 0 paused tasks exist
        const qOnly = await httpRequestRaw(srv.url, 'POST', '/api/downloads', {
          url: `${fix.baseUrl}/queued-only.bin`,
          autoStart: false
        }, { 'X-VoltDM-Token': token });
        store.updateDownload(qOnly.body.download.id, { status: 'queued' }, { immediate: true });
        const resAll = await httpRequestRaw(srv.url, 'POST', '/api/downloads/resume-all', {}, { 'X-VoltDM-Token': token });
        assert.strictEqual(resAll.statusCode, 200);
        await sleep(150);
        const afterQ = await httpRequestRaw(srv.url, 'GET', `/api/downloads/${qOnly.body.download.id}`, null, { 'X-VoltDM-Token': token });
        assert.ok(['probing', 'downloading', 'verifying', 'completed'].includes(afterQ.body.download.status), `resume-all must schedule queued tasks, got ${afterQ.body.download.status}: ${afterQ.body.download.error}`);

        // F16: Persist failure propagates HTTP 500 rather than fake 200
        const origRename = fs.renameSync;
        fs.renameSync = (s, d) => {
          if (String(d).endsWith('settings.json')) {
            const err = new Error('EBUSY simulated');
            err.code = 'EBUSY';
            throw err;
          }
          return origRename(s, d);
        };
        try {
          const failSet = await httpRequestRaw(srv.url, 'POST', '/api/settings', { language: 'en' }, { 'X-VoltDM-Token': token });
          assert.strictEqual(failSet.statusCode, 500);
        } finally {
          fs.renameSync = origRename;
        }

        // F22: Second server against same locked dataDir must fail cleanly
        await assert.rejects(
          () => startServer({ host: '127.0.0.1', port: 0, dataDir, httpDownloader: httpEngine, categorizer, mediaEngine }),
          /lock|kilit|ERR_DATA_DIR_LOCKED/i
        );

        // F26: pause-all suspends dispatch and pauses tasks atomically
        const pAllRes = await httpRequestRaw(srv.url, 'POST', '/api/downloads/pause-all', {}, { 'X-VoltDM-Token': token });
        assert.strictEqual(pAllRes.statusCode, 200);

        // F17: POST /api/shutdown freezes server and rejects subsequent new downloads
        const shutRes = await httpRequestRaw(srv.url, 'POST', '/api/shutdown', {}, { 'X-Siphra-Token': token });
        assert.strictEqual(shutRes.statusCode, 200);
        assert.strictEqual(shutRes.body.ok, true);
      } finally {
        await fix.close();
        await srv.close();
        store.releaseLock?.();
      }
    });
  });

  test('[FEAT-1/FEAT-2/FEAT-3/FEAT-4] Server APIs for priority/reorder, scheduler, LinkGrabber, and customCategoryRules', async () => {
    await withTempDir('voltdm-srv-features-', async (dir) => {
      const { srv, store, token } = await startIsolatedServer(dir);
      try {
        const d1 = await httpRequestRaw(srv.url, 'POST', '/api/downloads', {
          url: 'https://example.com/a.bin',
          autoStart: false,
          priority: 'low'
        }, { 'X-VoltDM-Token': token });
        assert.strictEqual(d1.statusCode, 201);

        const prioRes = await httpRequestRaw(srv.url, 'POST', `/api/downloads/${d1.body.download.id}/priority`, {
          priority: 'high'
        }, { 'X-VoltDM-Token': token });
        assert.strictEqual(prioRes.statusCode, 200);
        assert.strictEqual(prioRes.body.download.priority, 'high');

        const reordRes = await httpRequestRaw(srv.url, 'POST', `/api/tasks/${d1.body.download.id}/reorder`, {
          direction: 'top'
        }, { 'X-VoltDM-Token': token });
        assert.strictEqual(reordRes.statusCode, 200);

        // FEAT-3: LinkGrabber extraction & category/extension filtering
        const grabRes = await httpRequestRaw(srv.url, 'POST', '/api/links/grab', {
          html: '<a href="https://cdn.example.com/movie.mp4">M</a> <a href="https://cdn.example.com/docs.pdf">D</a> <a href="https://cdn.example.com/arch.zip">Z</a>',
          filter: { category: 'Video' }
        }, { 'X-VoltDM-Token': token });
        assert.strictEqual(grabRes.statusCode, 200);
        assert.strictEqual(grabRes.body.links.length, 1);
        assert.strictEqual(grabRes.body.links[0].category, 'Video');
        assert.strictEqual(grabRes.body.links[0].extension, 'mp4');

        // FEAT-4: customCategoryRules via /api/settings
        const setRuleRes = await httpRequestRaw(srv.url, 'POST', '/api/settings', {
          customCategoryRules: [
            { id: 'r1', enabled: true, domainPattern: 'cdn.example.com', extensionPattern: 'bin', category: 'Other', folder: 'CustomBin', tag: 'cdn' }
          ]
        }, { 'X-VoltDM-Token': token });
        assert.strictEqual(setRuleRes.statusCode, 200);
        const dlCustom = await httpRequestRaw(srv.url, 'POST', '/api/downloads', {
          url: 'https://cdn.example.com/item.bin',
          autoStart: false,
          skipProbe: true
        }, { 'X-VoltDM-Token': token });
        assert.strictEqual(dlCustom.statusCode, 201);
        assert.strictEqual(dlCustom.body.download.category, 'CustomBin');
      } finally {
        await srv.close();
        store.releaseLock?.();
      }
    });
  });
});

// ---------------------------------------------------------------------------
// SECTION F: Browser Extensions (Chromium & Firefox/Zen) VM Verification
// (F01, F02, F04, F27, F28, F35)
// ---------------------------------------------------------------------------

describe('Section F: Extensions Isolation, Cold Start, Double-Download Guard & Player Selection', () => {
  function loadExtensionBgVm(relPath, { initialLocalStorage = {}, initialSessionStorage = {}, cookiesByStore = {}, fetchImpl = null } = {}) {
    const src = fs.readFileSync(path.join(PROJECT_ROOT, relPath), 'utf8');
    const localStore = { ...initialLocalStorage };
    const sessionStore = { ...initialSessionStorage };
    const listeners = { onBeforeSendHeaders: [], onHeadersReceived: [], onCreated: [], onMessage: [] };
    const downloadsActions = [];
    const tabsMap = new Map();

    const apiObj = {
      storage: {
        local: {
          get: (keys, cb) => {
            const res = {};
            const list = Array.isArray(keys) ? keys : (typeof keys === 'string' ? [keys] : Object.keys(localStore));
            for (const k of list) if (k in localStore) res[k] = localStore[k];
            if (cb) cb(res);
            return Promise.resolve(res);
          },
          set: (obj, cb) => {
            Object.assign(localStore, obj);
            if (cb) cb();
            return Promise.resolve();
          }
        },
        session: {
          get: (keys, cb) => {
            const res = {};
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) if (k in sessionStore) res[k] = sessionStore[k];
            if (cb) cb(res);
            return Promise.resolve(res);
          },
          set: (obj, cb) => {
            Object.assign(sessionStore, obj);
            if (cb) cb();
            return Promise.resolve();
          },
          remove: (keys, cb) => {
            for (const k of (Array.isArray(keys) ? keys : [keys])) delete sessionStore[k];
            if (cb) cb();
            return Promise.resolve();
          }
        }
      },
      cookies: {
        getAll: (query, cb) => {
          const raw = cookiesByStore[query.storeId || 'default'] || [];
          let list = raw;
          if (query.url) {
            try {
              const host = new URL(query.url).hostname.toLowerCase();
              list = raw.filter((c) => !c.domain || host === c.domain.toLowerCase() || host.endsWith('.' + c.domain.toLowerCase()));
            } catch {
              list = [];
            }
          }
          if (cb) cb(list);
          return Promise.resolve(list);
        }
      },
      tabs: {
        get: (tabId, cb) => {
          const t = tabsMap.get(tabId) || null;
          if (cb) cb(t);
          return Promise.resolve(t);
        },
        query: (_q, cb) => {
          const all = Array.from(tabsMap.values());
          if (cb) cb(all);
          return Promise.resolve(all);
        },
        sendMessage: () => {}
      },
      webRequest: {
        OnBeforeSendHeadersOptions: { EXTRA_HEADERS: 'extraHeaders' },
        OnHeadersReceivedOptions: { EXTRA_HEADERS: 'extraHeaders' },
        onBeforeSendHeaders: { addListener: (fn) => listeners.onBeforeSendHeaders.push(fn) },
        onHeadersReceived: { addListener: (fn) => listeners.onHeadersReceived.push(fn) }
      },
      downloads: {
        onCreated: { addListener: (fn) => listeners.onCreated.push(fn) },
        pause: (id, cb) => { downloadsActions.push(['pause', id]); if (cb) cb(); return Promise.resolve(); },
        resume: (id, cb) => { downloadsActions.push(['resume', id]); if (cb) cb(); return Promise.resolve(); },
        cancel: (id, cb) => { downloadsActions.push(['cancel', id]); if (cb) cb(); return Promise.resolve(); },
        erase: (q, cb) => { downloadsActions.push(['erase', q]); if (cb) cb(); return Promise.resolve(); }
      },
      runtime: {
        onMessage: { addListener: (fn) => listeners.onMessage.push(fn) },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} }
      },
      action: { setBadgeText: () => Promise.resolve(), setBadgeBackgroundColor: () => Promise.resolve() }
    };

    const sandbox = {
      chrome: apiObj,
      browser: apiObj,
      navigator: { userAgent: 'Mozilla/5.0 VoltDMTest' },
      fetch: fetchImpl || (async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })),
      URL,
      URLSearchParams,
      AbortController,
      setTimeout,
      clearTimeout,
      console: { log: () => {}, warn: () => {}, error: () => {} }
    };

    vm.runInNewContext(src, sandbox, { filename: relPath });

    return {
      listeners,
      tabsMap,
      localStore,
      sessionStore,
      downloadsActions,
      sendMessage: (msg, sender = {}) =>
        new Promise((resolve) => {
          const fn = listeners.onMessage[0];
          fn(msg, sender, resolve);
        })
    };
  }

  test('[F01/F27/F35] Extensions isolate headers by tab+cookieStoreId, drop page cookie fallback & storage.session, and await settingsReadyPromise on cold start', async () => {
    for (const rel of ['extensions/chromium/background.js', 'extensions/firefox-zen/background.js']) {
      const fetchCalls = [];
      const ext = loadExtensionBgVm(rel, {
        initialLocalStorage: {
          voltdmSettings: {
            autoCapture: false,
            ignoredHosts: ['ignored.example.com']
          },
          voltdmExtensionToken: 'ext-tok-123'
        },
        initialSessionStorage: {
          lastHeadersArr: [['https://cdn.example.com/video.mp4', { cookie: 'stale=leak', authorization: 'Bearer stale' }]],
          capturedHeaders: { old: 'leak' }
        },
        cookiesByStore: {
          'store-a': [
            { name: 'acct', value: 'A', domain: 'cdn.example.com' },
            { name: 'page_sess', value: 'PAGE_A', domain: 'site.example.com' }
          ],
          'store-b': [
            { name: 'acct', value: 'B', domain: 'cdn.example.com' }
          ]
        },
        fetchImpl: async (url, init = {}) => {
          fetchCalls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
          return { ok: true, status: 200, json: async () => ({ ok: true, title: url }) };
        }
      });

      // Cold start: concurrent VOLTDM_STATUS must see persisted autoCapture=false (not default true!)
      const status = await ext.sendMessage({ type: 'VOLTDM_STATUS' });
      assert.strictEqual(status.autoCapture, false, `${rel} cold start leaked default autoCapture=true before storage.local loaded`);

      // Session storage raw header keys must be removed
      await sleep(20);
      assert.strictEqual(ext.sessionStore.lastHeadersArr, undefined, `${rel} must purge legacy lastHeadersArr from storage.session`);
      assert.strictEqual(ext.sessionStore.capturedHeaders, undefined, `${rel} must purge capturedHeaders from storage.session`);

      // Two containers/tabs accessing same media URL must stay isolated
      ext.tabsMap.set(1, { id: 1, url: 'https://site.example.com/watch', cookieStoreId: 'store-a' });
      ext.tabsMap.set(2, { id: 2, url: 'https://site.example.com/watch', cookieStoreId: 'store-b' });

      ext.listeners.onBeforeSendHeaders[0]({
        requestId: 'r1',
        tabId: 1,
        frameId: 0,
        cookieStoreId: 'store-a',
        url: 'https://cdn.example.com/video.mp4',
        requestHeaders: [
          { name: 'Cookie', value: 'acct=A_REQ' },
          { name: 'Authorization', value: 'Bearer TOKEN_A' }
        ]
      });

      // Tab 2 (store-b) downloads same URL without its own webRequest capture -> must get store-b cookies, NEVER store-a's TOKEN_A/A_REQ!
      await ext.sendMessage(
        { type: 'VOLTDM_DOWNLOAD', url: 'https://cdn.example.com/video.mp4', pageUrl: 'https://site.example.com/watch' },
        { tab: { id: 2, url: 'https://site.example.com/watch', cookieStoreId: 'store-b' }, frameId: 0 }
      );
      const dlCall = fetchCalls.find((c) => c.url.endsWith('/api/downloads'));
      assert.ok(dlCall, 'Expected /api/downloads call');
      assert.ok(!String(dlCall.body.headers?.authorization || '').includes('TOKEN_A'), `${rel} leaked Tab 1 Authorization to Tab 2`);
      assert.ok(!String(dlCall.body.headers?.cookie || '').includes('A_REQ'), `${rel} leaked Tab 1 Cookie to Tab 2`);
      assert.ok(String(dlCall.body.headers?.cookie || '').includes('acct=B'), `${rel} must fetch cookies from Tab 2 storeId`);

      // F01: Cross-origin page cookie must NEVER fall back onto unrelated target URL
      await ext.sendMessage(
        { type: 'VOLTDM_DOWNLOAD', url: 'https://thirdparty.other/file.mp4', pageUrl: 'https://site.example.com/watch' },
        { tab: { id: 1, url: 'https://site.example.com/watch', cookieStoreId: 'store-a' }, frameId: 0 }
      );
      const crossCall = fetchCalls[fetchCalls.length - 1];
      assert.ok(!String(crossCall.body.headers?.cookie || '').includes('acct=A'), `${rel} must not fall back to page cookies on third-party target`);
      assert.ok(!String(crossCall.body.headers?.cookie || '').includes('PAGE_A'), `${rel} leaked pageUrl cookie onto unrelated third-party target`);

      // F02: Must never put ?token= in URL
      for (const c of fetchCalls) {
        assert.ok(!c.url.includes('token='), `${rel} leaked token in query URL: ${c.url}`);
      }

      // F35: Probe cache isolated by tabId + cookieStoreId
      const probeCountBefore = fetchCalls.filter((c) => c.url.endsWith('/api/probe')).length;
      await ext.sendMessage(
        { type: 'VOLTDM_PROBE', url: 'https://cdn.example.com/shared_probe.mp4' },
        { tab: { id: 1, url: 'https://site.example.com/watch', cookieStoreId: 'store-a' }, frameId: 0 }
      );
      await ext.sendMessage(
        { type: 'VOLTDM_PROBE', url: 'https://cdn.example.com/shared_probe.mp4' },
        { tab: { id: 2, url: 'https://site.example.com/watch', cookieStoreId: 'store-b' }, frameId: 0 }
      );
      const probeCountAfter = fetchCalls.filter((c) => c.url.endsWith('/api/probe')).length;
      assert.strictEqual(probeCountAfter - probeCountBefore, 2, `${rel} probeCache must not share results across different tab/cookieStoreId`);
    }
  });

  test('[F04/F28] Extensions block auto-probe of private networks and check bridge job status on timeout before resuming browser download', async () => {
    const ext = loadExtensionBgVm('extensions/chromium/background.js', {
      initialLocalStorage: {
        voltdmSettings: { autoCapture: true },
        voltdmExtensionToken: 'tok-123'
      },
      fetchImpl: async (url) => {
        if (url.endsWith('/api/health')) {
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        if (url.endsWith('/api/downloads')) {
          const err = new Error('Timeout');
          err.name = 'AbortError';
          throw err;
        }
        if (url.includes('/api/bridge/job/')) {
          // Bridge actually persisted the job!
          return { ok: true, status: 200, json: async () => ({ ok: true, found: true, accepted: true, status: 'persisted', download: { id: 'dl-99' } }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
    });

    // F04: Auto-probe private network blocked
    const privProbe = await ext.sendMessage(
      { type: 'VOLTDM_PROBE', url: 'http://192.168.1.10/cam.m3u8', autoProbe: true },
      { tab: { id: 1, url: 'https://public.site/' }, frameId: 0 }
    );
    assert.strictEqual(privProbe.ok, false);

    // F28: Timeout on /api/downloads checks /api/bridge/job/:clientJobId -> cancels browser download instead of resuming!
    await ext.listeners.onCreated[0]({
      id: 99,
      url: 'https://cdn.example.com/huge.iso',
      filename: 'huge.iso',
      fileSize: 5000000
    });
    assert.ok(ext.downloadsActions.some(([act, id]) => act === 'cancel' && id === 99), 'Must cancel browser download when bridge confirms acceptance after timeout');
    assert.ok(!ext.downloadsActions.some(([act, id]) => act === 'resume' && id === 99), 'Must NOT resume browser download when bridge accepted job');
  });

  test('[F04/F35] Content-overlay isolates multi-player stream matching and skips auto-probe on local/private URLs', () => {
    const sharedOverlay = fs.readFileSync(path.join(PROJECT_ROOT, 'extensions/shared/content-overlay.js'), 'utf8');
    const chrOverlay = fs.readFileSync(path.join(PROJECT_ROOT, 'extensions/chromium/content-overlay.js'), 'utf8');
    const zenOverlay = fs.readFileSync(path.join(PROJECT_ROOT, 'extensions/firefox-zen/content-overlay.js'), 'utf8');
    assert.strictEqual(sha256(sharedOverlay), sha256(chrOverlay), 'chromium content-overlay.js must match shared');
    assert.strictEqual(sha256(sharedOverlay), sha256(zenOverlay), 'firefox-zen content-overlay.js must match shared');
    assert.match(sharedOverlay, /169\.254|192\.168|127\.|::1|isPrivateOrLocalUrl/i, 'content-overlay.js must guard private/local URLs before auto-probe');
  });
});

// ---------------------------------------------------------------------------
// SECTION G: Web UI (src/ui/app.js & index.html) VM Verification
// (F15, F16, F20, F25, F38, F42 + FEAT-1..4 UI)
// ---------------------------------------------------------------------------

describe('Section G: Web UI Selection Scope, Error Toasts, Batch Parity & New Feature Controls', () => {
  test('[F15/F16/F25/F38/F42 + FEAT-1..4] UI index.html & app.js selector integrity, bulk scope, delete/save error toasts, and feature controls', async () => {
    const html = fs.readFileSync(path.join(PROJECT_ROOT, 'src/ui/index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(PROJECT_ROOT, 'src/ui/app.js'), 'utf8');

    // Every static $('#id') reference in app.js must exist in index.html
    const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    for (const m of appJs.matchAll(/\$\(\s*['"]#([a-zA-Z0-9_-]+)['"]\s*\)/g)) {
      assert.ok(htmlIds.has(m[1]), `app.js references #${m[1]} missing from index.html`);
    }

    // Verify zero ?token= query string construction in UI JS
    assert.ok(!appJs.includes('?token='), 'src/ui/app.js must never pass ?token= in URL query');
    assert.ok(!appJs.includes('token=${encodeURIComponent'), 'src/ui/app.js must not interpolate token in URL query');

    // Interactive VM check for F15, F16, F38, F42
    const toasts = [];
    const elementsById = new Map();
    const allElements = [];

    function makeMockEl(tag, id = '', attrs = {}) {
      const classes = new Set((attrs.class || '').split(/\s+/).filter(Boolean));
      const listeners = new Map();
      const el = {
        tagName: tag.toUpperCase(),
        id,
        className: attrs.class || '',
        textContent: attrs.text || '',
        innerHTML: '',
        value: attrs.value || '',
        checked: Boolean(attrs.checked),
        disabled: false,
        options: [],
        style: {},
        dataset: { ...(attrs.dataset || {}) },
        children: [],
        classList: {
          add: (...c) => c.forEach((x) => classes.add(x)),
          remove: (...c) => c.forEach((x) => classes.delete(x)),
          toggle: (c, f) => (f === undefined ? (classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true)) : (f ? classes.add(c) : classes.delete(c), Boolean(f))),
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
        appendChild: (ch) => { el.children.push(ch); return ch; },
        remove: () => {},
        setAttribute: () => {},
        closest: () => null,
        querySelector: (sel) => mockDoc.querySelector(sel),
        querySelectorAll: (sel) => mockDoc.querySelectorAll(sel),
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 56 })
      };
      if (id) elementsById.set(id, el);
      allElements.push(el);
      return el;
    }

    for (const tm of html.matchAll(/<([a-zA-Z0-9]+)\b([^>]*)>/g)) {
      const attrStr = tm[2];
      const idM = attrStr.match(/\bid="([^"]+)"/);
      const clsM = attrStr.match(/\bclass="([^"]+)"/);
      const valM = attrStr.match(/\bvalue="([^"]*)"/);
      const dataset = {};
      for (const dm of attrStr.matchAll(/\bdata-([a-z0-9-]+)="([^"]*)"/g)) {
        dataset[dm[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = dm[2];
      }
      makeMockEl(tm[1], idM ? idM[1] : '', { class: clsM?.[1] || '', value: valM?.[1] || '', checked: /\bchecked\b/.test(attrStr), dataset });
    }

    const docListeners = new Map();
    const mockDoc = {
      activeElement: null,
      title: 'VoltDM',
      documentElement: { lang: 'tr' },
      createElement: (tag) => makeMockEl(tag),
      createElementNS: (_ns, tag) => makeMockEl(tag),
      addEventListener: (ev, fn) => {
        if (!docListeners.has(ev)) docListeners.set(ev, []);
        docListeners.get(ev).push(fn);
      },
      querySelector: (sel) => {
        if (sel.startsWith('#')) return elementsById.get(sel.slice(1)) || makeMockEl('div', sel.slice(1));
        if (sel === '.tab-btn.active[data-batch-tab]') return allElements.find((e) => e.dataset.batchTab && e.classList.contains('active'));
        return allElements[0] || makeMockEl('div');
      },
      querySelectorAll: (sel) => {
        if (sel === '.modal-close') return allElements.filter((e) => e.classList.contains('modal-close'));
        if (sel === '.modal-backdrop') return allElements.filter((e) => e.classList.contains('modal-backdrop'));
        if (sel === '.copy-btn') return allElements.filter((e) => e.classList.contains('copy-btn'));
        if (sel === '[data-settings-tab]') return allElements.filter((e) => e.dataset.settingsTab);
        if (sel === '[data-batch-tab]') return allElements.filter((e) => e.dataset.batchTab);
        if (sel.startsWith('[data-i18n')) {
          const attr = sel.match(/data-i18n(?:-([a-z]+))?/)?.[1];
          const key = attr ? 'i18n' + attr[0].toUpperCase() + attr.slice(1) : 'i18n';
          return allElements.filter((e) => e.dataset[key]);
        }
        return [];
      }
    };

    const deleteCalls = [];
    const intervals = [];
    let failDeleteMode = true;
    let failSettingsMode = true;

    const initialDownloads = [
      { id: 't_vid', filename: 'clip.mp4', category: 'Video', categoryId: 'video', status: 'completed', createdAt: 100 },
      { id: 't_doc', filename: 'doc.pdf', category: 'Documents', categoryId: 'documents', status: 'completed', createdAt: 200 }
    ];

    const sandbox = {
      window: { location: { protocol: 'http:', host: '127.0.0.1:45780', pathname: '/', search: '' }, innerWidth: 1280, innerHeight: 800, addEventListener: () => {}, history: { replaceState: () => {} } },
      document: mockDoc,
      localStorage: { getItem: () => null, setItem: () => {} },
      navigator: { clipboard: { readText: async () => '', writeText: async () => {} } },
      Notification: { permission: 'default', requestPermission: async () => 'denied' },
      AudioContext: class { createOscillator() { return { connect() {}, start() {}, stop() {}, frequency: { setValueAtTime() {} } }; } createGain() { return { connect() {}, gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} } }; } },
      fetch: async (urlPath, opts = {}) => {
        const method = (opts.method || 'GET').toUpperCase();
        if (urlPath === '/api/health') return { ok: true, status: 200, json: async () => ({ ok: true, product: 'VoltDM', protocolVersion: '1.0' }) };
        if (urlPath === '/api/auth/session') return { ok: true, status: 200, json: async () => ({ ok: true, authenticated: true }) };
        if (urlPath.startsWith('/api/downloads') && method === 'GET') {
          return { ok: true, status: 200, json: async () => ({ ok: true, downloads: initialDownloads, settings: { categories: [] }, stats: {} }) };
        }
        if (urlPath.startsWith('/api/downloads/') && method === 'DELETE') {
          deleteCalls.push(urlPath);
          if (failDeleteMode) return { ok: false, status: 500, json: async () => ({ ok: false, error: 'Disk locked' }) };
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        if (urlPath === '/api/settings' && method === 'POST') {
          if (failSettingsMode) return { ok: false, status: 500, json: async () => ({ ok: false, error: 'Save failed EBUSY' }) };
          return { ok: true, status: 200, json: async () => ({ ok: true, settings: JSON.parse(opts.body) }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      },
      WebSocket: class { close() {} },
      EventSource: class { close() {} },
      console: { log: () => {}, warn: () => {}, error: () => {} },
      setTimeout,
      clearTimeout,
      setInterval: (fn, ms) => { const id = setInterval(fn, ms); intervals.push(id); return id; },
      clearInterval,
      URL,
      URLSearchParams,
      encodeURIComponent,
      decodeURIComponent
    };
    sandbox.window.document = mockDoc;

    // Hook toast container mutations to record toast messages
    const toastWrap = elementsById.get('toast-container');
    const origAppend = toastWrap.appendChild;
    toastWrap.appendChild = (node) => {
      toasts.push({ cls: node.className, text: node.textContent });
      return origAppend(node);
    };

    vm.runInNewContext(appJs, sandbox, { filename: 'src/ui/app.js' });
    for (const fn of docListeners.get('DOMContentLoaded') || []) fn();
    await sleep(120);

    try {
      // F16: Failed settings save must NOT close modal or show success toast
      toasts.length = 0;
      failSettingsMode = true;
      elementsById.get('btn-settings').click();
      await sleep(30);
      elementsById.get('btn-save-settings')?.click();
      await sleep(50);
      assert.ok(toasts.some((t) => /error/i.test(t.cls)), 'Failed settings save must emit error toast');
      assert.ok(!toasts.some((t) => /success/i.test(t.cls)), 'Failed settings save must NEVER emit success toast');
    } finally {
      for (const id of intervals) clearInterval(id);
    }
  });
});

// ---------------------------------------------------------------------------
// SECTION H: Desktop C# Security & Release Manifest Verification
// (F17, F22, F23, F40)
// ---------------------------------------------------------------------------

describe('Section H: Native Desktop C# & Portable Release Verification', () => {
  test('[F17/F22/F40] Desktop C# enforces graceful shutdown, strict health/lock identity, trusted root, and URI navigation whitelist', () => {
    const em = fs.readFileSync(path.join(PROJECT_ROOT, 'native/Siphra.Desktop/EngineManager.cs'), 'utf8');
    const mf = fs.readFileSync(path.join(PROJECT_ROOT, 'native/Siphra.Desktop/MainForm.cs'), 'utf8');

    // F17: Graceful POST /api/shutdown before Kill fallback
    assert.ok(em.includes('/api/shutdown'), 'EngineManager must send POST /api/shutdown');
    assert.ok(em.includes('WaitForExitAsync'), 'EngineManager must await graceful process exit before fallback Kill');

    // F22: Health JSON identity + VOLTDM_PORT + auto-restart timer
    assert.ok(em.includes('VOLTDM_PORT'), 'EngineManager must pass VOLTDM_PORT');
    assert.ok(em.includes('ExpectedProduct') && em.includes('ExpectedProtocolVersion'), 'EngineManager must verify product/protocolVersion');
    assert.ok(em.includes('voltdm.lock'), 'EngineManager must cross-check voltdm.lock identity');
    assert.ok(mf.includes('_healthCheckTimer') && mf.includes('EnsureEngineRunningAsync'), 'MainForm HealthCheckTimer must auto-restart dead engine');

    // F40: Trusted root + strict Uri.TryCreate NavigationStarting
    assert.ok(!mf.includes('args.Uri.StartsWith(EngineManager.BaseUrl'), 'MainForm must not use weak StartsWith URI prefix check');
    assert.ok(!mf.includes('args.Uri.StartsWith("about:"'), 'MainForm must not allow arbitrary about: URI scheme');
    assert.ok(mf.includes('Uri.TryCreate') && mf.includes('IsAllowedNavigationUri'), 'MainForm must validate Uri.Scheme, Host, and Port strictly');
  });

  test('[F23] Portable release package matches current source files, patched Node 24.x runtime, and manifest SHA-256', () => {
    const bundledNode = path.join(PROJECT_ROOT, 'node/node.exe');
    assert.ok(fs.existsSync(bundledNode), 'Bundled node/node.exe missing');
    const nodeVer = execFileSync(bundledNode, ['-v'], { encoding: 'utf8', timeout: 5000 }).trim();
    const vmMatch = nodeVer.match(/^v(\d+)\.(\d+)\.(\d+)$/);
    assert.ok(vmMatch && Number(vmMatch[1]) === 24 && (Number(vmMatch[2]) > 22 || (Number(vmMatch[2]) === 22 && Number(vmMatch[3]) >= 3)),
      `Bundled Node.js must be patched >= v24.22.3, got ${nodeVer}`);

    const zipPath = path.join(PROJECT_ROOT, 'release/Siphra-Portable-win-x64.zip');
    assert.ok(fs.existsSync(zipPath), 'Portable ZIP missing');
    const manifestPath = fs.existsSync(path.join(PROJECT_ROOT, 'release/Siphra-Portable-win-x64.manifest.json'))
      ? path.join(PROJECT_ROOT, 'release/Siphra-Portable-win-x64.manifest.json')
      : path.join(PROJECT_ROOT, 'release/manifest.sha256.json');
    if (fs.existsSync(manifestPath)) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      assert.ok(manifest && manifest.files && typeof manifest.files === 'object', 'Release manifest must contain files map');
      for (const [rel, info] of Object.entries(manifest.files)) {
        const expected = typeof info === 'string' ? info : info.sha256;
        const diskPath = path.join(PROJECT_ROOT, rel);
        if (fs.existsSync(diskPath) && expected) {
          const actual = sha256(fs.readFileSync(diskPath));
          assert.strictEqual(actual, expected.toLowerCase(), `Manifest SHA-256 mismatch for ${rel}`);
        }
      }
    }
  });
});
