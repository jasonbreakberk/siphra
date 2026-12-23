'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const assert = require('assert');
const { execFileSync } = require('child_process');

const categorizer = require(path.resolve(__dirname, '../src/engine/categorizer'));
const { createStore } = require(path.resolve(__dirname, '../src/engine/store'));

function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const item of entries) {
    const nameBuf = Buffer.from(item.name, 'utf8');
    const rawBuf = Buffer.isBuffer(item.data) ? item.data : Buffer.from(String(item.data || ''), 'utf8');
    const method = item.method !== undefined ? item.method : 0;
    const compBuf = method === 8 ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const crc = item.overrideCrc !== undefined ? (item.overrideCrc >>> 0) : (zlib.crc32(rawBuf) >>> 0);
    const declaredUncomp = item.overrideUncompressedSize !== undefined ? item.overrideUncompressedSize : rawBuf.length;
    const flags = item.flags !== undefined ? item.flags : 0x0800;

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compBuf.length, 18);
    local.writeUInt32LE(declaredUncomp, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    locals.push(local, compBuf);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compBuf.length, 20);
    central.writeUInt32LE(declaredUncomp, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    if (item.isSymlink) {
      central.writeUInt32LE((0o120777 << 16) >>> 0, 38);
    }
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);

    offset += local.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, cdBuf, eocd]);
}

async function runTests() {
  const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voltdm-sc-audit-'));
  let passed = 0;

  try {
    // 1. Bulgu #34 & #48: sanitizeFilename limits, Bidi & parseContentDisposition RFC 5987/6266
    {
      // The longest recognized extension has 16 characters plus its dot.
      const out = categorizer.sanitizeFilename('long-filename.' + 'x'.repeat(16), 24);
      assert.ok(Array.from(out).length <= 24, out);
      const archive = categorizer.sanitizeFilename('a'.repeat(40) + '.tar.gz', 24);
      assert.strictEqual(archive, 'a'.repeat(17) + '.tar.gz');

      const malicious = `invoice\u202Egpj.exe`;
      const cleaned = categorizer.sanitizeFilename(malicious);
      assert.strictEqual(/[\u202A-\u202E\u2066-\u2069\u200E\u200F]/.test(cleaned), false, 'Bidi controls must be stripped');
      assert.strictEqual(cleaned, 'invoicegpj.exe');

      assert.strictEqual(
        categorizer.parseContentDisposition(`attachment; filename="a\\"b; filename*=utf-8''evil.exe"`),
        `a"b; filename*=utf-8''evil.exe`,
        'Escaped quote must not truncate filename parameter'
      );
      assert.strictEqual(
        categorizer.parseContentDisposition(`attachment; filename="fallback.pdf"; filename*=UTF-8''%C3%BCr%C3%BCn%20raporu.pdf`),
        'ürün raporu.pdf',
        'Valid filename* must take priority over filename'
      );
      assert.strictEqual(
        categorizer.parseContentDisposition(`attachment; filename="100%25%20ready.txt"`),
        '100%25%20ready.txt',
        'Plain filename must not be corrupted by decodeURIComponent'
      );
      assert.strictEqual(
        categorizer.parseContentDisposition(`attachment; filename*=UTF-8''%ZZbad; filename="safe.zip"`),
        'safe.zip',
        'Invalid filename* must fall back to filename'
      );
      assert.strictEqual(
        categorizer.parseContentDisposition(`attachment; filename="../../etc/passwd"`),
        'passwd',
        'Path traversal must be stripped'
      );
      passed++;
      console.log('PASS [1]: Bulgu #34 & #48 (Bidi strip + RFC 5987/6266 Content-Disposition)');
    }

    // 2. Bulgu #5 (categorizer): overwrite mode must NOT overwrite active reservedPaths
    {
      const dlDir = path.join(rootTmp, 'dl_overwrite');
      fs.mkdirSync(path.join(dlDir, 'Compressed'), { recursive: true });
      const existingFile = path.join(dlDir, 'Compressed', 'archive.zip');
      fs.writeFileSync(existingFile, 'dormant');

      const r1 = categorizer.resolveTargetPath({
        url: 'https://example.com/archive.zip',
        baseDownloadDir: dlDir,
        collisionPolicy: 'overwrite',
        reservedPaths: new Set()
      });
      assert.strictEqual(r1.savePath, existingFile);

      const r2 = categorizer.resolveTargetPath({
        url: 'https://example.com/archive.zip',
        baseDownloadDir: dlDir,
        collisionPolicy: 'overwrite',
        reservedPaths: new Set([existingFile])
      });
      assert.notStrictEqual(r2.savePath, existingFile);
      assert.ok(r2.savePath.includes('archive (1).zip'));
      passed++;
      console.log('PASS [2]: Bulgu #5 (categorizer overwrite respects reservedPaths)');
    }

    // 3. Bulgu #14 & #44: Archive extraction staging, CRC-32, budgets, truncated CD, case-insensitive collision, symlink check
    {
      const archDir = path.join(rootTmp, 'archives');
      fs.mkdirSync(archDir, { recursive: true });

      const goodZip = path.join(archDir, 'good.zip');
      fs.writeFileSync(goodZip, buildZip([
        { name: 'sub/hello.txt', data: 'Merhaba Dünya!', method: 8 },
        { name: 'sub/empty_store.txt', data: '', method: 0 },
        { name: 'sub/empty_deflate.txt', data: '', method: 8 }
      ]));
      const goodDest = path.join(archDir, 'good_out');
      const resGood = await categorizer.extractArchiveSafe(goodZip, goodDest);
      assert.strictEqual(resGood.ok, true);
      assert.strictEqual(resGood.fileCount, 3);
      assert.strictEqual(fs.readFileSync(path.join(goodDest, 'sub', 'hello.txt'), 'utf8'), 'Merhaba Dünya!');
      assert.strictEqual(fs.readFileSync(path.join(goodDest, 'sub', 'empty_deflate.txt'), 'utf8'), '');

      // CRC-32 mismatch -> fails, leaves NO partial output in destDir or staging
      const badCrcZip = path.join(archDir, 'badcrc.zip');
      fs.writeFileSync(badCrcZip, buildZip([
        { name: 'first.txt', data: 'ok', method: 0 },
        { name: 'second.txt', data: 'corrupted', method: 0, overrideCrc: 0xdeadbeef }
      ]));
      const badCrcDest = path.join(archDir, 'badcrc_out');
      await assert.rejects(
        () => categorizer.extractArchiveSafe(badCrcZip, badCrcDest),
        (err) => err && err.code === 'ERR_ARCHIVE_CRC'
      );
      assert.strictEqual(fs.existsSync(badCrcDest), false, 'Failed extraction must not leave partial output dir');
      assert.strictEqual(fs.readdirSync(archDir).some((n) => n.startsWith('.siphra-staging-') || n.startsWith('.voltdm-staging-')), false, 'No leftover staging dir');

      // Zip bomb (lying uncompressed size, compression ratio, maxEntries)
      const bombData = Buffer.alloc(200 * 1024, 0x41);
      const bombZip = path.join(archDir, 'bomb.zip');
      fs.writeFileSync(bombZip, buildZip([
        { name: 'bomb.txt', data: bombData, method: 8, overrideUncompressedSize: 10 }
      ]));
      await assert.rejects(
        () => categorizer.extractArchiveSafe(bombZip, path.join(archDir, 'bomb_out'), { maxTotalUncompressedBytes: 500 * 1024 }),
        (err) => err && err.code === 'ERR_ARCHIVE_BUDGET'
      );

      const ratioZip = path.join(archDir, 'ratio.zip');
      fs.writeFileSync(ratioZip, buildZip([
        { name: 'zeros.bin', data: bombData, method: 8 }
      ]));
      await assert.rejects(
        () => categorizer.extractArchiveSafe(ratioZip, path.join(archDir, 'ratio_out'), { maxCompressionRatio: 50 }),
        (err) => err && err.code === 'ERR_ARCHIVE_BUDGET'
      );

      const maxEntZip = path.join(archDir, 'max_ent.zip');
      fs.writeFileSync(maxEntZip, buildZip([
        { name: '1.txt', data: '1', method: 0 },
        { name: '2.txt', data: '2', method: 0 },
        { name: '3.txt', data: '3', method: 0 }
      ]));
      await assert.rejects(
        () => categorizer.extractArchiveSafe(maxEntZip, path.join(archDir, 'max_ent_out'), { maxEntries: 2 }),
        (err) => err && err.code === 'ERR_ARCHIVE_BUDGET'
      );

      // Case-insensitive Windows name collision & sanitized name collision
      const collideZip = path.join(archDir, 'collide.zip');
      fs.writeFileSync(collideZip, buildZip([
        { name: 'Readme.txt', data: 'first', method: 0 },
        { name: 'README.TXT', data: 'second', method: 0 }
      ]));
      await assert.rejects(
        () => categorizer.extractArchiveSafe(collideZip, path.join(archDir, 'collide_out')),
        (err) => err && err.code === 'ERR_ARCHIVE_COLLISION'
      );

      const sanCollideZip = path.join(archDir, 'san_collide.zip');
      fs.writeFileSync(sanCollideZip, buildZip([
        { name: 'a?.txt', data: '1', method: 0 },
        { name: 'a_.txt', data: '2', method: 0 }
      ]));
      await assert.rejects(
        () => categorizer.extractArchiveSafe(sanCollideZip, path.join(archDir, 'san_collide_out')),
        (err) => err && err.code === 'ERR_ARCHIVE_COLLISION'
      );

      // Truncated Central Directory must throw (never accept partial entry list)
      const twoEntriesBuf = buildZip([
        { name: 'a.txt', data: 'a', method: 0 },
        { name: 'b.txt', data: 'b', method: 0 }
      ]);
      const eocdPos = twoEntriesBuf.length - 22;
      twoEntriesBuf.writeUInt32LE(47, eocdPos + 12);
      assert.throws(
        () => categorizer.parseZipCentralDirectory(twoEntriesBuf),
        (err) => err && err.code === 'ERR_ARCHIVE_CORRUPT'
      );

      // Destination junction/symlink check
      const realVictimDir = path.join(archDir, 'victim_real');
      fs.mkdirSync(realVictimDir, { recursive: true });
      const junctionPath = path.join(archDir, 'sym_dest');
      fs.symlinkSync(realVictimDir, junctionPath, 'junction');
      assert.strictEqual(categorizer.isReparseOrSymlinkSync(junctionPath), true);
      await assert.rejects(
        () => categorizer.extractArchiveSafe(goodZip, junctionPath),
        (err) => err && err.code === 'ERR_SYMLINK_TARGET'
      );
      assert.throws(
        () => categorizer.assertSafeDirectoryNoSymlinkSync(path.join(junctionPath, 'nested'), archDir),
        (err) => err && err.code === 'ERR_SYMLINK_TARGET'
      );

      // TAR extraction via staging
      const tarSrc = path.join(archDir, 'tar_src');
      fs.mkdirSync(tarSrc, { recursive: true });
      fs.writeFileSync(path.join(tarSrc, 'doc.txt'), 'Tar content');
      const tarFile = path.join(archDir, 'sample.tar');
      execFileSync('tar.exe', ['-cf', tarFile, '-C', tarSrc, 'doc.txt']);
      const tarOut = path.join(archDir, 'tar_out');
      const resTar = await categorizer.extractArchiveSafe(tarFile, tarOut);
      assert.strictEqual(resTar.ok, true);
      assert.strictEqual(fs.readFileSync(path.join(tarOut, 'doc.txt'), 'utf8'), 'Tar content');

      passed++;
      console.log('PASS [3]: Bulgu #14 & #44 (staging, CRC-32, budgets, truncated CD, collision, symlink/junction, TAR)');
    }

    // 4. Bulgu #2, #5, #6, #7, #8, #9, #18, #20, #22, #25, #26, #30 + Task-specific temp cleanup
    {
      const dataDir = path.join(rootTmp, 'store_data');
      const baseDlDir = path.join(rootTmp, 'store_dl');
      const store1 = createStore(dataDir);
      store1.init();

      // #22 Lock verification
      assert.ok(fs.existsSync(path.join(dataDir, 'voltdm.lock')), 'voltdm.lock must exist');
      const lockObj = JSON.parse(fs.readFileSync(path.join(dataDir, 'voltdm.lock'), 'utf8'));
      assert.strictEqual(lockObj.pid, process.pid);
      assert.strictEqual(lockObj.instanceId, store1.instanceId);

      const storeConflict = createStore(dataDir);
      assert.throws(
        () => storeConflict.init(),
        (err) => err && err.code === 'ERR_DATA_DIR_LOCKED'
      );

      // Dead-PID stale lock recovery
      const staleLockDir = path.join(rootTmp, 'store_stale_lock');
      fs.mkdirSync(staleLockDir, { recursive: true });
      fs.writeFileSync(path.join(staleLockDir, 'voltdm.lock'), JSON.stringify({ pid: 99999999, instanceId: 'dead-1' }));
      const sDead = createStore(staleLockDir);
      sDead.init();
      sDead.releaseLock();

      store1.updateSettings({
        baseDownloadDir: baseDlDir,
        proxyUrl: 'http://proxyuser:proxypass@127.0.0.1:8888',
        maxConnectionsPerTask: 4,
        customCategoryRules: [
          {
            id: 'gh-iso',
            domainPattern: '*.github.com',
            extensionPattern: 'iso, dmg',
            category: 'Releases',
            folder: 'GitHub_ISOs',
            tag: 'distro'
          }
        ]
      });

      // #2, #6: getPublicSettings strips apiToken, extensionToken, proxy password
      const pubSet = store1.getPublicSettings();
      assert.strictEqual(pubSet.apiToken, undefined);
      assert.strictEqual(pubSet.extensionToken, undefined);
      assert.strictEqual(pubSet.proxyUrl.includes('proxypass'), false);
      assert.strictEqual(pubSet.proxyUrl.includes('proxyuser'), false);

      // Custom category rule via categorizer.categorize() & createDownload()
      const catDirect = categorizer.categorize({
        filename: 'ubuntu.iso',
        url: 'https://objects.github.com/ubuntu.iso',
        customCategoryRules: pubSet.customCategoryRules
      });
      assert.strictEqual(catDirect.folder, 'GitHub_ISOs');
      assert.strictEqual(catDirect.tag, 'distro');

      // #2, #7, #9, #18, #30
      let emittedCreated = null;
      store1.once('download:created', (t) => { emittedCreated = t; });

      const task1 = store1.createDownload({
        url: 'https://objects.github.com/linux.iso',
        filename: 'linux.iso',
        connections: 16,
        expectedHash: 'abc123def456',
        etag: '"v1"',
        lastModified: 'Wed, 01 Jan 2025 00:00:00 GMT',
        proxyPolicy: { mode: 'custom', url: 'http://u1:secretpw@127.0.0.1:9000', required: true },
        headers: {
          Cookie: 'session=TOPSECRET',
          Authorization: 'Bearer SECRET_JWT',
          'Proxy-Authorization': 'Basic SECRET_PROXY',
          Referer: 'https://github.com/'
        }
      });

      assert.strictEqual(task1.connections, 4, 'connections must be clamped to maxConnectionsPerTask');
      assert.strictEqual(task1.category, 'GitHub_ISOs');
      assert.ok(task1.tags.includes('distro'));
      assert.strictEqual(task1.expectedHash, 'abc123def456');
      assert.strictEqual(task1.checksum, 'abc123def456');
      assert.strictEqual(task1.validator.etag, '"v1"');

      assert.strictEqual(task1.headers.cookie, undefined);
      assert.strictEqual(task1.headers.authorization, undefined);
      assert.strictEqual(task1.headers.proxyAuthorization, undefined);
      assert.strictEqual(task1.headers.referer, 'https://github.com/');
      assert.strictEqual(task1.proxyPolicy.url.includes('secretpw'), false);
      assert.strictEqual(emittedCreated.headers.cookie, undefined);

      const diskRaw = fs.readFileSync(path.join(dataDir, 'downloads.json'), 'utf8');
      assert.strictEqual(diskRaw.includes('TOPSECRET'), false);
      assert.strictEqual(diskRaw.includes('SECRET_JWT'), false);
      assert.strictEqual(diskRaw.includes('SECRET_PROXY'), false);
      assert.strictEqual(diskRaw.includes('secretpw'), false);
      assert.strictEqual(diskRaw.includes('abc123def456'), true);
      assert.strictEqual(JSON.parse(diskRaw).downloads[0].validator.etag, '"v1"');

      const withSecrets = store1.getDownloadWithSecrets(task1.id);
      assert.strictEqual(withSecrets.headers.cookie, 'session=TOPSECRET');
      assert.strictEqual(withSecrets.headers.authorization, 'Bearer SECRET_JWT');
      assert.strictEqual(withSecrets.headers.proxyAuthorization, 'Basic SECRET_PROXY');
      assert.strictEqual(withSecrets.proxyPolicy.password, 'secretpw');

      // #20: URL refresh across origin + mismatched validator
      store1.updateDownload(task1.id, { downloadedBytes: 1024, progress: 50, status: 'expired_url' }, { immediate: true });
      const refRes = store1.refreshTaskUrl(task1.id, {
        newUrl: 'https://cdn-other.example.com/linux.iso',
        etag: '"v2"',
        totalBytes: 2048
      });
      assert.strictEqual(refRes.originChanged, true);
      assert.strictEqual(refRes.objectChanged, true);
      assert.strictEqual(refRes.resetProgress, true);
      assert.strictEqual(refRes.download.downloadedBytes, 0);
      assert.strictEqual(refRes.download.progress, 0);
      const afterOriginSec = store1.getTaskSecrets(task1.id);
      assert.strictEqual(afterOriginSec.headers.cookie || '', '');
      assert.strictEqual(afterOriginSec.headers.authorization || '', '');

      // #20 extra: active task blocks refreshTaskUrl without force, and missing validator resets partial bytes
      const tActive = store1.createDownload({ url: 'https://example.com/act.bin', filename: 'act.bin', status: 'downloading', downloadedBytes: 100 });
      assert.throws(
        () => store1.refreshTaskUrl(tActive.id, { newUrl: 'https://example.com/act2.bin' }),
        (err) => err && err.code === 'ERR_TASK_ACTIVE'
      );
      store1.updateDownload(tActive.id, { status: 'paused', downloadedBytes: 100, etag: '"e1"' }, { immediate: true });
      const missingValRes = store1.refreshTaskUrl(tActive.id, { newUrl: 'https://example.com/act3.bin' });
      assert.strictEqual(missingValRes.resetProgress, true, 'Missing validator on partial task must reset progress');
      assert.strictEqual(missingValRes.download.downloadedBytes, 0);

      // #2/#18: addSniffedStream strips Cookie/Authorization
      const snf = store1.addSniffedStream({
        url: 'https://media.example.com/video.m3u8',
        headers: { Cookie: 'c=secret', Authorization: 'Bearer tok', Referer: 'https://media.example.com/' }
      });
      assert.strictEqual(snf.headers.cookie, undefined);
      assert.strictEqual(snf.headers.authorization, undefined);
      assert.strictEqual(snf.headers.referer, 'https://media.example.com/');

      // #5: case-insensitive isPathReserved on Windows
      assert.strictEqual(store1.isPathReserved(task1.savePath.toUpperCase()), true);
      assert.strictEqual(store1.isPathReserved(task1.savePath.toUpperCase(), task1.id), false);

      // #5: removeDownload(deleteFile=true) ownership & per-task .part.<taskId>.voltdm(.json) cleanup
      const victimPath = path.join(baseDlDir, 'Other', 'independent.bin');
      fs.mkdirSync(path.dirname(victimPath), { recursive: true });
      fs.writeFileSync(victimPath, 'do-not-delete');
      const unownedTask = store1.createDownload({
        url: 'https://example.com/independent.bin',
        savePath: victimPath,
        filename: 'independent.bin',
        status: 'failed',
        downloadedBytes: 0,
        fileCreatedByTask: false
      });
      const safeUid = unownedTask.id.replace(/[^a-zA-Z0-9._-]/g, '_');
      const scopedPart = `${victimPath}.part.${safeUid}.voltdm`;
      const scopedJson = `${victimPath}.part.${safeUid}.voltdm.json`;
      const scopedTmp = `${victimPath}.part.${safeUid}.voltdm.json.tmp`;
      fs.writeFileSync(scopedPart, 'part');
      fs.writeFileSync(scopedJson, '{}');
      fs.writeFileSync(scopedTmp, '{}');

      store1.removeDownload(unownedTask.id, { deleteFile: true });
      assert.strictEqual(fs.existsSync(victimPath), true, 'Must not delete independent file when fileCreatedByTask !== true');
      assert.strictEqual(fs.existsSync(scopedPart), false, 'Task-scoped .part.<id>.voltdm must be cleaned up');
      assert.strictEqual(fs.existsSync(scopedJson), false, 'Task-scoped .part.<id>.voltdm.json must be cleaned up');
      assert.strictEqual(fs.existsSync(scopedTmp), false, 'Task-scoped .part.<id>.voltdm.json.tmp must be cleaned up');

      const ownedZeroPath = path.join(baseDlDir, 'Other', 'owned_zero.bin');
      const ownedRealPath = path.join(baseDlDir, 'Other', 'owned_real.bin');
      fs.writeFileSync(ownedZeroPath, 'keep');
      fs.writeFileSync(ownedRealPath, 'delete');
      const tZero = store1.createDownload({ url: 'https://example.com/oz.bin', savePath: ownedZeroPath, downloadedBytes: 0, fileCreatedByTask: true });
      const tOwned = store1.createDownload({ url: 'https://example.com/or.bin', savePath: ownedRealPath, downloadedBytes: 6, fileCreatedByTask: true });
      store1.removeDownload(tZero.id, { deleteFile: true });
      store1.removeDownload(tOwned.id, { deleteFile: true });
      assert.strictEqual(fs.existsSync(ownedZeroPath), true);
      assert.strictEqual(fs.existsSync(ownedRealPath), false);

      // #5: Canceled -> resume refreshes path reservation
      const tCancel = store1.createDownload({ url: 'https://example.com/dup.zip', filename: 'dup.zip' });
      store1.updateDownload(tCancel.id, { status: 'canceled' }, { immediate: true });
      const tClaimer = store1.createDownload({ url: 'https://example.com/dup.zip', filename: 'dup.zip' });
      assert.strictEqual(tClaimer.savePath, tCancel.savePath);
      const tResumed = store1.updateDownload(tCancel.id, { status: 'queued' }, { immediate: true });
      assert.notStrictEqual(tResumed.savePath, tClaimer.savePath);

      // #25: addTasksBatch deduplication & atomicity
      const b1 = store1.addTasksBatch(
        [
          { url: 'https://example.com/b1.bin', filename: 'batch.bin' },
          { url: 'https://example.com/b2.bin', filename: 'batch.bin' }
        ],
        { batchRequestId: 'req-123' }
      );
      assert.strictEqual(b1.ok, true);
      assert.strictEqual(b1.deduplicated, false);
      assert.strictEqual(b1.count, 2);
      assert.notStrictEqual(b1.downloads[0].savePath, b1.downloads[1].savePath);

      const b2 = store1.addTasksBatch(
        [
          { url: 'https://example.com/b1.bin', filename: 'batch.bin' },
          { url: 'https://example.com/b2.bin', filename: 'batch.bin' }
        ],
        { batchRequestId: 'req-123' }
      );
      assert.strictEqual(b2.deduplicated, true);
      assert.strictEqual(b2.downloads[0].id, b1.downloads[0].id);

      const bInvalid = store1.addTasksBatch(
        [{ url: 'https://example.com/ok.bin' }, { url: '' }],
        { batchRequestId: 'req-bad', atomic: true }
      );
      assert.strictEqual(bInvalid.ok, false);
      assert.strictEqual(bInvalid.invalidItems.length, 1);

      // #8: clearCompleted returns removedIds and invokes onTasksRemoved
      const removedHookCalls = [];
      store1.setOnTasksRemoved((ids) => removedHookCalls.push(ids));
      const tComp = store1.createDownload({ url: 'https://example.com/done.txt', filename: 'done.txt' });
      store1.updateDownload(tComp.id, { status: 'completed', downloadedBytes: 10, fileCreatedByTask: true }, { immediate: true });
      const clearedIds = store1.clearCompleted();
      assert.ok(Array.isArray(clearedIds) && clearedIds.includes(tComp.id));
      assert.ok(removedHookCalls.some((arr) => arr.includes(tComp.id)));

      // #26: pauseAll suspends dispatch & pauses verifying + queued
      const tVerify = store1.createDownload({ url: 'https://example.com/v.bin', filename: 'v.bin', status: 'verifying' });
      const tQueued = store1.createDownload({ url: 'https://example.com/q.bin', filename: 'q.bin', status: 'queued' });
      let startedDuringPause = 0;
      store1.setTaskRunner(() => { startedDuringPause++; });
      const pauseRes = await store1.pauseAll(async () => {
        assert.strictEqual(store1.isDispatchSuspended(), true);
        assert.strictEqual(store1.scheduleQueue(), 0);
      });
      assert.strictEqual(startedDuringPause, 0);
      assert.ok(pauseRes.pausedIds.includes(tVerify.id));
      assert.ok(pauseRes.pausedIds.includes(tQueued.id));
      assert.strictEqual(store1.getDownload(tVerify.id).status, 'paused');

      store1.releaseLock();
      passed++;
      console.log('PASS [4]: Bulgu #2, #5, #6, #7, #8, #9, #18, #20, #22, #25, #26, #30');
    }

    // 5. Priority, Reorder, Scheduler window, Restart persistence, Atomic Write Failure & Recovery (#16)
    {
      const dataDir2 = path.join(rootTmp, 'store_sched');
      const store2 = createStore(dataDir2);
      store2.init();
      store2.updateSettings({ maxConcurrentDownloads: 1, baseDownloadDir: path.join(rootTmp, 'dl2') });

      const tLow = store2.createDownload({ url: 'https://example.com/low.bin', filename: 'low.bin', priority: 'low' });
      const tNorm1 = store2.createDownload({ url: 'https://example.com/n1.bin', filename: 'n1.bin', priority: 'normal' });
      const tNorm2 = store2.createDownload({ url: 'https://example.com/n2.bin', filename: 'n2.bin', priority: 'normal' });
      const tHigh = store2.createDownload({ url: 'https://example.com/high.bin', filename: 'high.bin', priority: 'high' });

      let reorderedEvent = null;
      store2.once('queue:reordered', (ev) => { reorderedEvent = ev; });
      store2.reorderTask(tNorm2.id, 'up');
      assert.strictEqual(reorderedEvent.order[0], tHigh.id, 'High priority task must stay first even when normal task reordered');
      assert.strictEqual(reorderedEvent.order[1], tNorm2.id);

      store2.updateSettings({ autoStartQueued: false });
      assert.strictEqual(store2.getPublicSettings().autoStartQueued, false);
      store2.updateSettings({ autoStartQueued: true });

      const dispatchedOrder = [];
      store2.setTaskRunner((t) => {
        dispatchedOrder.push(t.id);
        store2.updateDownload(t.id, { status: 'completed' }, { immediate: true });
      });

      store2.scheduleQueue();
      store2.scheduleQueue();
      store2.scheduleQueue();
      store2.scheduleQueue();
      assert.deepStrictEqual(dispatchedOrder, [tHigh.id, tNorm2.id, tNorm1.id, tLow.id]);

      store2.updateSettings({
        scheduler: { enabled: true, startTime: '22:00', endTime: '06:00', autoStopOutsideWindow: true }
      });
      const noon = new Date(2026, 10, 18, 12, 0, 0);
      const night = new Date(2026, 10, 18, 23, 30, 0);
      assert.strictEqual(store2.isWithinScheduleWindow(noon), false);
      assert.strictEqual(store2.isWithinScheduleWindow(night), true);

      const tSched = store2.createDownload({ url: 'https://example.com/sched.bin', filename: 'sched.bin' });
      assert.strictEqual(store2.scheduleQueue(noon.getTime()), 0);
      assert.strictEqual(store2.scheduleQueue(night.getTime()), 1);
      store2.updateDownload(tSched.id, { status: 'completed' }, { immediate: true });

      const futureMs = night.getTime() + 3600 * 1000;
      const tFuture = store2.createDownload({ url: 'https://example.com/future.bin', filename: 'future.bin', scheduledAt: futureMs });
      assert.strictEqual(store2.scheduleQueue(night.getTime()), 0);
      assert.strictEqual(store2.scheduleQueue(futureMs + 1000), 1);
      store2.updateDownload(tFuture.id, { status: 'completed' }, { immediate: true });

      store2.createDownload({ url: 'https://example.com/kept1.bin', filename: 'kept1.bin' });
      store2.createDownload({ url: 'https://example.com/kept2.bin', filename: 'kept2.bin' });
      store2.releaseLock();

      const dlFile = path.join(dataDir2, 'downloads.json');
      const bakFile = `${dlFile}.bak`;
      assert.ok(fs.existsSync(bakFile));
      fs.writeFileSync(dlFile, '{corrupt json!!!', 'utf8');

      const storeRecovered = createStore(dataDir2);
      storeRecovered.init();
      assert.ok(storeRecovered.getPublicDownloads().some((t) => t.filename === 'kept1.bin'));
      storeRecovered.releaseLock();

      fs.writeFileSync(dlFile, '{bad1', 'utf8');
      fs.writeFileSync(bakFile, '{bad2', 'utf8');
      const storeAllBad = createStore(dataDir2);
      storeAllBad.init();
      assert.strictEqual(storeAllBad.recoveryFailed, true);
      assert.strictEqual(fs.readFileSync(bakFile, 'utf8'), '{bad2');
      storeAllBad.releaseLock();

      // Recovery from stale .tmp when main is corrupt
      const tmpRecDir = path.join(rootTmp, 'store_tmp_rec');
      fs.mkdirSync(tmpRecDir, { recursive: true });
      fs.writeFileSync(path.join(tmpRecDir, 'downloads.json'), '{corrupt-main', 'utf8');
      const oldTmpPath = path.join(tmpRecDir, 'downloads.json.99999.1000.abcd.tmp');
      fs.writeFileSync(oldTmpPath, JSON.stringify({
        version: 1,
        downloads: [{ id: 'dl_from_tmp', url: 'https://example.com/tmp.bin', filename: 'tmp.bin', status: 'downloading' }]
      }), 'utf8');
      const past = new Date(Date.now() - 60000);
      fs.utimesSync(oldTmpPath, past, past);
      const storeTmpRec = createStore(tmpRecDir);
      storeTmpRec.init();
      const recTask = storeTmpRec.getDownload('dl_from_tmp');
      assert.ok(recTask);
      assert.strictEqual(recTask.status, 'paused');
      storeTmpRec.releaseLock();

      // Atomic write failure throws & preserves _dirty
      const failDir = path.join(rootTmp, 'store_fail');
      const storeFail = createStore(failDir);
      storeFail.init();
      storeFail.createDownload({ url: 'https://example.com/a.bin', filename: 'a.bin' });
      const failDlFile = path.join(failDir, 'downloads.json');
      const prevContent = fs.readFileSync(failDlFile, 'utf8');
      fs.unlinkSync(failDlFile);
      fs.mkdirSync(failDlFile);
      assert.throws(() => {
        storeFail._dirty = true;
        storeFail._saveNow();
      });
      assert.strictEqual(storeFail._dirty, true);
      assert.ok(storeFail.lastSaveError instanceof Error);
      fs.rmdirSync(failDlFile);
      fs.writeFileSync(failDlFile, prevContent, 'utf8');
      storeFail.releaseLock();

      passed++;
      console.log('PASS [5]: Bulgu #16 + Priority/Reorder + Scheduler');
    }

    console.log(`\nALL STORE & CATEGORIZER AUDIT TESTS PASSED (${passed}/5 suites)!`);
  } finally {
    fs.rmSync(rootTmp, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
