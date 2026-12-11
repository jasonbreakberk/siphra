'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const tls = require('tls');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const assert = require('assert');
const { execFileSync } = require('child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const httpEngine = require(path.join(PROJECT_ROOT, 'src/engine/httpDownloader.js'));
const {
  DEFAULT_USER_AGENT,
  probeUrl,
  HttpDownloadJob,
  HttpDownloader,
  parseRetryAfterMs,
  parseContentRange,
  getNormalizedOrigin,
  scopeHeadersForUrl,
  writeAllToFileHandle,
  normalizeHeaders
} = httpEngine;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function generateSelfSignedCertPem() {
  // Generate self-signed cert using node-compatible OpenSSL or PowerShell if available; fallback to openssl
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voltdm-cert-'));
  const keyPath = path.join(tmp, 'key.pem');
  const certPath = path.join(tmp, 'cert.pem');
  try {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `
        $cert = New-SelfSignedCertificate -DnsName "127.0.0.1","localhost" -CertStoreLocation "Cert:\\CurrentUser\\My" -NotAfter (Get-Date).AddDays(1);
        $pwd = ConvertTo-SecureString -String "test" -Force -AsPlainText;
        $pfxPath = "${path.join(tmp, 'cert.pfx').replace(/\\/g, '\\\\')}";
        Export-PfxCertificate -Cert $cert -FilePath $pfxPath -Password $pwd | Out-Null;
        Remove-Item -Path ("Cert:\\CurrentUser\\My\\" + $cert.Thumbprint) -Force;
        `
      ],
      { stdio: 'pipe' }
    );
    return { pfx: fs.readFileSync(path.join(tmp, 'cert.pfx')), passphrase: 'test', tmp };
  } catch (_) {
    fs.rmSync(tmp, { recursive: true, force: true });
    return null;
  }
}

async function startServer(handler) {
  const srv = http.createServer(handler);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  return {
    server: srv,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((r) => {
        srv.close(() => r());
        if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
      })
  };
}

const results = [];
async function runTest(name, fn) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voltdm-hd-test-'));
  try {
    await fn(workDir);
    results.push({ name, ok: true });
    console.log(`PASS: ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.error(`FAIL: ${name}\n`, err);
    throw err;
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

async function main() {
  // #1: Origin Scoping on redirects & task start (different port, host, scheme)
  await runTest('Finding #1: Full-origin header scoping on redirects and job start', async (dir) => {
    const receivedTargetHeaders = [];
    const payload = Buffer.from('origin-scoped-payload-0123456789');

    const targetSrv = await startServer((req, res) => {
      receivedTargetHeaders.push({ ...req.headers });
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': payload.length
      });
      res.end(payload);
    });

    const redirectSrv = await startServer((req, res) => {
      if (req.url === '/same-origin-redir') {
        res.writeHead(302, { Location: '/same-origin-final' });
        res.end();
        return;
      }
      if (req.url === '/same-origin-final') {
        receivedTargetHeaders.push({ sameOrigin: true, ...req.headers });
        res.writeHead(200, { 'Content-Length': payload.length });
        res.end(payload);
        return;
      }
      if (req.url === '/cross-port-redir') {
        res.writeHead(302, { Location: `${targetSrv.baseUrl}/file.bin` });
        res.end();
        return;
      }
      if (req.url === '/cross-host-redir') {
        res.writeHead(302, { Location: `http://localhost:${targetSrv.port}/file.bin` });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      // Same origin keeps Cookie & Authorization
      const pSame = await probeUrl(`${redirectSrv.baseUrl}/same-origin-redir`, {
        bypassCache: true,
        headers: {
          Cookie: 'sid=secret123',
          Authorization: 'Bearer tok123',
          'Proxy-Authorization': 'Basic prox'
        }
      });
      assert.strictEqual(pSame.ok, true);
      const sameHdr = receivedTargetHeaders.find((h) => h.sameOrigin);
      assert.strictEqual(sameHdr.cookie, 'sid=secret123');
      assert.strictEqual(sameHdr.authorization, 'Bearer tok123');

      // Cross-port redirect strips Cookie, Authorization, Proxy-Authorization
      receivedTargetHeaders.length = 0;
      const pPort = await probeUrl(`${redirectSrv.baseUrl}/cross-port-redir`, {
        bypassCache: true,
        headers: {
          Cookie: 'sid=secret123',
          Authorization: 'Bearer tok123',
          'Proxy-Authorization': 'Basic prox'
        }
      });
      assert.strictEqual(pPort.ok, true);
      assert.strictEqual(receivedTargetHeaders[0].cookie, undefined);
      assert.strictEqual(receivedTargetHeaders[0].authorization, undefined);
      assert.strictEqual(receivedTargetHeaders[0]['proxy-authorization'], undefined);

      // Cross-host redirect (127.0.0.1 -> localhost) strips sensitive headers
      receivedTargetHeaders.length = 0;
      const pHost = await probeUrl(`${redirectSrv.baseUrl}/cross-host-redir`, {
        bypassCache: true,
        headers: {
          Cookie: 'sid=secret123',
          Authorization: 'Bearer tok123'
        }
      });
      assert.strictEqual(pHost.ok, true);
      assert.strictEqual(receivedTargetHeaders[0].cookie, undefined);
      assert.strictEqual(receivedTargetHeaders[0].authorization, undefined);

      // Job started directly with cross-origin resolvedUrl must NOT send initialUrl's secrets to resolvedUrl
      receivedTargetHeaders.length = 0;
      const job = new HttpDownloadJob({
        id: 'job-origin-test',
        url: `${redirectSrv.baseUrl}/cross-port-redir`,
        initialUrl: `${redirectSrv.baseUrl}/cross-port-redir`,
        resolvedUrl: `${targetSrv.baseUrl}/file.bin`,
        finalUrl: `${targetSrv.baseUrl}/file.bin`,
        savePath: path.join(dir, 'out.bin'),
        totalBytes: payload.length,
        supportsRanges: false,
        headers: {
          Cookie: 'sid=secret123',
          Authorization: 'Bearer tok123',
          'Proxy-Authorization': 'Basic prox'
        }
      });
      // Simulate direct worker call without re-probe by setting _verifiedProbeUrl
      job._verifiedProbeUrl = job.initialUrl;
      await job.start();
      assert.strictEqual(receivedTargetHeaders[0].cookie, undefined);
      assert.strictEqual(receivedTargetHeaders[0].authorization, undefined);
      assert.strictEqual(receivedTargetHeaders[0]['proxy-authorization'], undefined);
    } finally {
      await targetSrv.close();
      await redirectSrv.close();
    }
  });

  // #5: Task-specific tempPath, rename collision preservation, cancel during finalize
  await runTest('Finding #5: Task-scoped tempPath, collision preservation, cancel during finalize', async (dir) => {
    const dataA = Buffer.alloc(128 * 1024, 0x41);
    const dataB = Buffer.alloc(128 * 1024, 0x42);

    const srv = await startServer((req, res) => {
      const buf = req.url.includes('/a') ? dataA : dataB;
      res.writeHead(200, { 'Content-Length': buf.length });
      if (req.url.includes('slow')) {
        let off = 0;
        const t = setInterval(() => {
          if (res.destroyed) { clearInterval(t); return; }
          const chunk = buf.subarray(off, off + 16384);
          off += chunk.length;
          res.write(chunk);
          if (off >= buf.length) { clearInterval(t); res.end(); }
        }, 25);
      } else {
        res.end(buf);
      }
    });

    try {
      const sharedSavePath = path.join(dir, 'shared.bin');
      const j1 = new HttpDownloadJob({
        id: 'task-1',
        url: `${srv.baseUrl}/a`,
        savePath: sharedSavePath,
        tempPath: `${sharedSavePath}.voltdm.part` // even if generic passed!
      });
      const j2 = new HttpDownloadJob({
        id: 'task-2',
        url: `${srv.baseUrl}/b`,
        savePath: sharedSavePath,
        tempPath: `${sharedSavePath}.voltdm.part`
      });
      assert.notStrictEqual(j1.tempPath, j2.tempPath, 'Two tasks must never share tempPath');
      assert.notStrictEqual(j1.sidecarPath, j2.sidecarPath, 'Two tasks must never share sidecarPath');
      assert.ok(j1.tempPath.includes('.part.task-1.voltdm'));
      assert.ok(j2.tempPath.includes('.part.task-2.voltdm'));

      // Pre-create independent file AFTER job creation to test rename collision mode
      const jCol = new HttpDownloadJob({
        id: 'task-col',
        url: `${srv.baseUrl}/a`,
        savePath: sharedSavePath,
        collisionPolicy: 'rename'
      });
      const indieContent = Buffer.from('INDEPENDENT_EXISTING_FILE_DO_NOT_DELETE');
      fs.writeFileSync(sharedSavePath, indieContent);

      const resCol = await jCol.start();
      assert.strictEqual(resCol.status, 'completed');
      assert.notStrictEqual(resCol.savePath, sharedSavePath);
      assert.ok(resCol.savePath.includes('shared (1).bin'));
      assert.strictEqual(
        Buffer.compare(fs.readFileSync(sharedSavePath), indieContent),
        0,
        'Independent file at savePath must NOT be deleted or overwritten'
      );
      assert.strictEqual(sha256(fs.readFileSync(resCol.savePath)), sha256(dataA));

      // Cancel during verifying / finalize must NOT publish or emit completed
      const bigData = crypto.randomBytes(8 * 1024 * 1024);
      const cancelTarget = path.join(dir, 'cancel-verify.bin');
      const jVerifyCancel = new HttpDownloadJob({
        id: 'task-cancel-verify',
        url: `${srv.baseUrl}/a`,
        savePath: cancelTarget
      });
      fs.writeFileSync(jVerifyCancel.tempPath, bigData);
      jVerifyCancel.totalBytes = bigData.length;
      jVerifyCancel.supportsRanges = false;
      jVerifyCancel.segments = [{ id: 1, startByte: 0, currentByte: bigData.length, committedByte: bigData.length, endByte: bigData.length - 1, status: 'completed' }];
      let completedFired = false;
      jVerifyCancel.on('completed', () => { completedFired = true; });
      jVerifyCancel.once('verifying', () => {
        jVerifyCancel.cancel({ deleteTemp: true });
      });
      await jVerifyCancel._finalizeDownload();
      assert.strictEqual(completedFired, false, 'completed must NOT fire when canceled during verifying');
      assert.strictEqual(fs.existsSync(cancelTarget), false, 'target savePath must NOT be published after cancel during verifying');
    } finally {
      await srv.close();
    }
  });

  // #9: 206 Content-Range validation, ETag contradiction, expectedHash/checksum
  await runTest('Finding #9: 206 Content-Range, ETag mismatch restart, checksum verification', async (dir) => {
    const fileV1 = Buffer.alloc(256 * 1024, 0x11);
    const fileV2 = Buffer.alloc(256 * 1024, 0x22);
    let version = 1;
    let firstSegDone = false;

    const srv = await startServer((req, res) => {
      if (req.url === '/bad-cr') {
        const range = req.headers.range;
        if (range === 'bytes=0-0') {
          res.writeHead(206, {
            'Content-Range': `bytes 0-0/${fileV1.length}`,
            'Content-Length': 1,
            'Accept-Ranges': 'bytes'
          });
          res.end(fileV1.subarray(0, 1));
          return;
        }
        if (range) {
          // Malicious / buggy 206 returning wrong Content-Range start
          res.writeHead(206, {
            'Content-Range': `bytes 0-${fileV1.length - 1}/${fileV1.length}`,
            'Content-Length': fileV1.length
          });
          res.end(fileV1);
          return;
        }
        res.writeHead(200, { 'Content-Length': fileV1.length });
        res.end(fileV1);
        return;
      }

      if (req.url === '/etag-flip') {
        const activeBuf = version === 1 ? fileV1 : fileV2;
        const activeEtag = version === 1 ? '"v1-etag"' : '"v2-etag"';
        const range = req.headers.range;
        if (range === 'bytes=0-0') {
          res.writeHead(206, {
            'Content-Range': `bytes 0-0/${activeBuf.length}`,
            'Content-Length': 1,
            ETag: activeEtag,
            'Accept-Ranges': 'bytes'
          });
          res.end(activeBuf.subarray(0, 1));
          return;
        }
        const m = range && range.match(/bytes=(\d+)-(\d+)/);
        if (m) {
          const s = Number(m[1]);
          const e = Number(m[2]);
          if (s > 0 && !firstSegDone) {
            firstSegDone = true;
            version = 2; // Flip version on second segment request!
            res.writeHead(206, {
              'Content-Range': `bytes ${s}-${e}/${fileV2.length}`,
              'Content-Length': e - s + 1,
              ETag: '"v2-etag"'
            });
            res.end(fileV2.subarray(s, e + 1));
            return;
          }
          res.writeHead(206, {
            'Content-Range': `bytes ${s}-${e}/${activeBuf.length}`,
            'Content-Length': e - s + 1,
            ETag: activeEtag
          });
          res.end(activeBuf.subarray(s, e + 1));
          return;
        }
        res.writeHead(200, { 'Content-Length': activeBuf.length, ETag: activeEtag });
        res.end(activeBuf);
      }
    });

    try {
      // Bad 206 Content-Range triggers clean single-stream fallback -> exact SHA256
      const jBadCr = new HttpDownloadJob({
        id: 'job-bad-cr',
        url: `${srv.baseUrl}/bad-cr`,
        savePath: path.join(dir, 'bad-cr.bin'),
        connections: 4
      });
      const rBad = await jBadCr.start();
      assert.strictEqual(rBad.status, 'completed');
      assert.strictEqual(sha256(fs.readFileSync(rBad.savePath)), sha256(fileV1));

      // ETag flip mid-download aborts old version, re-probes, downloads fileV2 cleanly
      const jFlip = new HttpDownloadJob({
        id: 'job-etag-flip',
        url: `${srv.baseUrl}/etag-flip`,
        savePath: path.join(dir, 'etag-flip.bin'),
        connections: 2
      });
      const rFlip = await jFlip.start();
      assert.strictEqual(rFlip.status, 'completed');
      assert.strictEqual(sha256(fs.readFileSync(rFlip.savePath)), sha256(fileV2));

      // expectedHash / checksum mismatch fails job and does NOT publish file
      const outCheck = path.join(dir, 'bad-hash.bin');
      const jHashFail = new HttpDownloadJob({
        id: 'job-hash-fail',
        url: `${srv.baseUrl}/bad-cr`,
        savePath: outCheck,
        expectedHash: '0'.repeat(64)
      });
      await assert.rejects(() => jHashFail.start(), /SHA-256 checksum mismatch/);
      assert.strictEqual(jHashFail.status, 'failed');
      assert.strictEqual(fs.existsSync(outCheck), false);

      // checksum match passes
      const outOk = path.join(dir, 'good-hash.bin');
      const jHashOk = new HttpDownloadJob({
        id: 'job-hash-ok',
        url: `${srv.baseUrl}/bad-cr`,
        savePath: outOk,
        checksum: sha256(fileV1)
      });
      const rOk = await jHashOk.start();
      assert.strictEqual(rOk.status, 'completed');
      assert.strictEqual(fs.existsSync(outOk), true);
    } finally {
      await srv.close();
    }
  });

  // #10 & #18: Sidecar crash recovery (.tmp fallback), preallocated file ignored, no secrets in sidecar
  await runTest('Findings #10 & #18: Atomic sidecar .tmp recovery, preallocated ignored, no secrets stored', async (dir) => {
    const payload = crypto.randomBytes(256 * 1024);
    const srv = await startServer((req, res) => {
      const range = req.headers.range;
      if (range) {
        const m = range.match(/bytes=(\d+)-(\d+)/);
        const s = Number(m[1]);
        const e = Math.min(payload.length - 1, Number(m[2]));
        res.writeHead(206, {
          'Content-Range': `bytes ${s}-${e}/${payload.length}`,
          'Content-Length': e - s + 1,
          'Accept-Ranges': 'bytes',
          ETag: '"crash-etag"'
        });
        res.end(payload.subarray(s, e + 1));
        return;
      }
      res.writeHead(200, { 'Content-Length': payload.length, 'Accept-Ranges': 'bytes' });
      res.end(payload);
    });

    try {
      // 1. Preallocated empty file without valid sidecar must NOT be treated as downloaded progress
      const preSave = path.join(dir, 'prealloc.bin');
      const jPre = new HttpDownloadJob({
        id: 'job-prealloc',
        url: `${srv.baseUrl}/file`,
        savePath: preSave,
        totalBytes: payload.length,
        supportsRanges: true,
        connections: 2
      });
      // Preallocate temp file full of zeros
      fs.writeFileSync(jPre.tempPath, Buffer.alloc(payload.length, 0));
      const rPre = await jPre.start();
      assert.strictEqual(rPre.status, 'completed');
      assert.strictEqual(sha256(fs.readFileSync(rPre.savePath)), sha256(payload));

      // 2. Corrupt main sidecar recovers from .tmp + no secrets persisted
      const secSave = path.join(dir, 'sidecar-rec.bin');
      const jSec = new HttpDownloadJob({
        id: 'job-sidecar-rec',
        url: `${srv.baseUrl}/file`,
        savePath: secSave,
        totalBytes: payload.length,
        supportsRanges: true,
        connections: 2,
        headers: {
          Cookie: 'secret_cookie=xyz',
          Authorization: 'Bearer top_secret_jwt',
          'Proxy-Authorization': 'Basic proxy_secret',
          'X-Siphra-Token': 'siphra_secret_tok',
          'X-VoltDM-Token': 'voltdm_secret_tok',
          Referer: 'https://safe.example/page'
        }
      });
      // Write first half to tempPath and valid sidecar to .tmp while corrupting main sidecar
      const half = 128 * 1024;
      fs.writeFileSync(jSec.tempPath, payload.subarray(0, half));
      const validTmpSidecar = {
        version: 2,
        id: 'job-sidecar-rec',
        url: `${srv.baseUrl}/file`,
        totalBytes: payload.length,
        supportsRanges: true,
        etag: '"crash-etag"',
        segments: [
          { id: 1, startByte: 0, currentByte: half, endByte: half - 1, status: 'completed' },
          { id: 2, startByte: half, currentByte: half, endByte: payload.length - 1, status: 'paused' }
        ]
      };
      fs.writeFileSync(jSec.sidecarPath, '{corrupt json!!!');
      fs.writeFileSync(`${jSec.sidecarPath}.tmp`, JSON.stringify(validTmpSidecar));

      // Check _saveSidecarDurable strips all secrets
      await jSec._saveSidecarDurable({ useCommitted: false, syncFileHandle: false });
      const savedJson = fs.readFileSync(jSec.sidecarPath, 'utf8');
      assert.ok(!savedJson.includes('secret_cookie'));
      assert.ok(!savedJson.includes('top_secret_jwt'));
      assert.ok(!savedJson.includes('proxy_secret'));
      assert.ok(!savedJson.includes('siphra_secret_tok'));
      assert.ok(!savedJson.includes('voltdm_secret_tok'));
      assert.ok(savedJson.includes('https://safe.example/page'));

      // Restore corrupt main and verify .tmp fallback recovers seamlessly
      fs.writeFileSync(jSec.sidecarPath, '{corrupt json!!!');
      fs.writeFileSync(`${jSec.sidecarPath}.tmp`, JSON.stringify(validTmpSidecar));
      const rSec = await jSec.start();
      assert.strictEqual(rSec.status, 'completed');
      assert.strictEqual(sha256(fs.readFileSync(rSec.savePath)), sha256(payload));
    } finally {
      await srv.close();
    }
  });

  // #17: shutdown() / pauseAllActive() durable flush & handle close
  await runTest('Finding #17: shutdown() / pauseAllActive() flushes, saves durable sidecar, closes handles', async (dir) => {
    const payload = crypto.randomBytes(1024 * 1024);
    const srv = await startServer((req, res) => {
      const range = req.headers.range;
      if (range === 'bytes=0-0') {
        res.writeHead(206, {
          'Content-Range': `bytes 0-0/${payload.length}`,
          'Content-Length': 1,
          'Accept-Ranges': 'bytes'
        });
        res.end(payload.subarray(0, 1));
        return;
      }
      const m = range && range.match(/bytes=(\d+)-(\d+)/);
      const s = m ? Number(m[1]) : 0;
      const e = m ? Number(m[2]) : payload.length - 1;
      const slice = payload.subarray(s, e + 1);
      res.writeHead(206, {
        'Content-Range': `bytes ${s}-${e}/${payload.length}`,
        'Content-Length': slice.length,
        'Accept-Ranges': 'bytes'
      });
      let off = 0;
      const t = setInterval(() => {
        if (res.destroyed || off >= slice.length) {
          clearInterval(t);
          if (!res.destroyed) res.end();
          return;
        }
        const chunk = slice.subarray(off, Math.min(slice.length, off + 32 * 1024));
        off += chunk.length;
        res.write(chunk);
      }, 25);
      req.on('close', () => clearInterval(t));
    });

    const mgr = new HttpDownloader();
    try {
      const savePath = path.join(dir, 'shutdown-test.bin');
      const job = mgr.startDownload({
        id: 'job-shutdown-1',
        url: `${srv.baseUrl}/big`,
        savePath,
        connections: 2
      });
      await sleep(180);
      await mgr.shutdown();
      assert.strictEqual(job.status, 'paused');
      assert.strictEqual(job.fileHandle, null, 'File handle must be closed before shutdown resolves');
      assert.ok(fs.existsSync(job.sidecarPath), 'Sidecar must be durably written before shutdown resolves');
      assert.throws(() => mgr.createJob({ url: `${srv.baseUrl}/big`, savePath: path.join(dir, 'after.bin') }), /shutting down/);

      // Resume in a fresh manager to confirm paused data + sidecar are 100% consistent
      const mgr2 = new HttpDownloader();
      const resumed = mgr2.resumeDownload({
        id: 'job-shutdown-1',
        url: `${srv.baseUrl}/big`,
        savePath,
        connections: 2
      });
      const done = await resumed.start();
      assert.strictEqual(done.status, 'completed');
      assert.strictEqual(sha256(fs.readFileSync(done.savePath)), sha256(payload));
    } finally {
      await srv.close();
    }
  });

  // #20: URL refresh identity verification & totalBytes===0 real request
  await runTest('Finding #20: refreshUrl strong validator + overlap + totalBytes===0 protection', async (dir) => {
    const bufA = crypto.randomBytes(128 * 1024);
    const bufB = crypto.randomBytes(128 * 1024); // Same size, different bytes!
    let zeroHits = 0;

    const srv = await startServer((req, res) => {
      const pick = req.url.startsWith('/b') ? bufB : req.url.startsWith('/real-from-zero') ? bufA : bufA;
      if (req.url === '/zero') {
        zeroHits++;
        res.writeHead(200, { 'Content-Length': 0 });
        res.end();
        return;
      }
      if (req.url === '/real-from-zero') {
        zeroHits++;
      }
      const noValidator = req.url.includes('no-val');
      const etag = req.url.startsWith('/b') ? '"etag-B"' : '"etag-A"';
      const range = req.headers.range;
      if (range) {
        const m = range.match(/bytes=(\d+)-(\d+)/);
        const s = Number(m[1]);
        const e = Math.min(pick.length - 1, Number(m[2]));
        const hdrs = {
          'Content-Range': `bytes ${s}-${e}/${pick.length}`,
          'Content-Length': e - s + 1,
          'Accept-Ranges': 'bytes'
        };
        if (!noValidator) hdrs['ETag'] = etag;
        res.writeHead(206, hdrs);
        res.end(pick.subarray(s, e + 1));
        return;
      }
      const hdrs = { 'Content-Length': pick.length, 'Accept-Ranges': 'bytes' };
      if (!noValidator) hdrs['ETag'] = etag;
      res.writeHead(200, hdrs);
      res.end(pick);
    });

    try {
      // 1. ETag mismatch on same-size refreshed URL -> discards old partial bytes and downloads bufB cleanly
      const save1 = path.join(dir, 'ref1.bin');
      const j1 = new HttpDownloadJob({
        id: 'job-ref-1',
        url: `${srv.baseUrl}/a`,
        savePath: save1,
        totalBytes: bufA.length,
        supportsRanges: true,
        etag: '"etag-A"',
        connections: 2
      });
      const half = 64 * 1024;
      fs.writeFileSync(j1.tempPath, bufA.subarray(0, half));
      j1.segments = [
        { id: 1, startByte: 0, currentByte: half, committedByte: half, endByte: half - 1, status: 'completed' },
        { id: 2, startByte: half, currentByte: half, committedByte: half, endByte: bufA.length - 1, status: 'paused' }
      ];
      await j1._saveSidecarDurable({ useCommitted: false, syncFileHandle: false });

      const r1 = await j1.refreshUrl(`${srv.baseUrl}/b`);
      assert.strictEqual(r1.status, 'completed');
      assert.strictEqual(sha256(fs.readFileSync(r1.savePath)), sha256(bufB), 'Must not mix bufA and bufB when ETag changed');

      // 2. Ambiguous validators (no ETag/Last-Modified) with DIFFERENT bytes -> overlap check detects change & restarts cleanly
      const save2 = path.join(dir, 'ref2.bin');
      const j2 = new HttpDownloadJob({
        id: 'job-ref-2',
        url: `${srv.baseUrl}/a-no-val`,
        savePath: save2,
        totalBytes: bufA.length,
        supportsRanges: true,
        connections: 2
      });
      fs.writeFileSync(j2.tempPath, bufA.subarray(0, half));
      j2.segments = [
        { id: 1, startByte: 0, currentByte: half, committedByte: half, endByte: half - 1, status: 'completed' },
        { id: 2, startByte: half, currentByte: half, committedByte: half, endByte: bufA.length - 1, status: 'paused' }
      ];
      await j2._saveSidecarDurable({ useCommitted: false, syncFileHandle: false });

      const r2 = await j2.refreshUrl(`${srv.baseUrl}/b-no-val`);
      assert.strictEqual(r2.status, 'completed');
      assert.strictEqual(sha256(fs.readFileSync(r2.savePath)), sha256(bufB));

      // 3. Old totalBytes === 0 refreshed to non-empty URL -> hits new URL and downloads full bytes (never publishes empty!)
      zeroHits = 0;
      const save3 = path.join(dir, 'ref3.bin');
      const j3 = new HttpDownloadJob({
        id: 'job-ref-zero',
        url: `${srv.baseUrl}/zero`,
        savePath: save3,
        totalBytes: 0
      });
      const r3 = await j3.refreshUrl(`${srv.baseUrl}/real-from-zero`);
      assert.ok(zeroHits >= 1, 'refreshUrl on totalBytes===0 must issue real HTTP request');
      assert.strictEqual(r3.status, 'completed');
      assert.strictEqual(sha256(fs.readFileSync(r3.savePath)), sha256(bufA));
    } finally {
      await srv.close();
    }
  });

  // #21: Single-stream size deviation (excess vs short vs chunked unknown)
  await runTest('Finding #21: Single-stream size deviation rejected; chunked unknown supported', async (dir) => {
    const srv = await startServer((req, res) => {
      if (req.url === '/overshoot') {
        if (req.headers.range === 'bytes=0-0') {
          res.writeHead(200, { 'Content-Length': 100 });
          res.end();
          return;
        }
        // Lie in Content-Length (100) via raw socket or send raw HTTP with Content-Length: 100?
        // In Node http, res.writeHead with Content-Length=100 prevents writing >100; simulate mismatch where probe reported 100 and GET returns 150!
        res.writeHead(200, { 'Content-Length': 150 });
        res.end(Buffer.alloc(150, 0x55));
        return;
      }
      if (req.url === '/short') {
        if (req.headers.range === 'bytes=0-0') {
          res.writeHead(200, { 'Content-Length': 1000 });
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Length': 1000 });
        res.write(Buffer.alloc(400, 0x66));
        setTimeout(() => req.socket.destroy(), 10);
        return;
      }
      if (req.url === '/chunked') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.write(Buffer.from('chunk-1-'));
        setTimeout(() => {
          res.end(Buffer.from('chunk-2'));
        }, 15);
      }
    });

    try {
      // Overshoot / mismatch
      const outOver = path.join(dir, 'over.bin');
      const jOver = new HttpDownloadJob({
        id: 'job-over',
        url: `${srv.baseUrl}/overshoot`,
        savePath: outOver,
        maxRetries: 0
      });
      await assert.rejects(() => jOver.start(), /mismatch|exceeded/i);
      assert.strictEqual(jOver.status, 'failed');
      assert.strictEqual(fs.existsSync(outOver), false);

      // Short stream
      const outShort = path.join(dir, 'short.bin');
      const jShort = new HttpDownloadJob({
        id: 'job-short',
        url: `${srv.baseUrl}/short`,
        savePath: outShort,
        maxRetries: 0
      });
      await assert.rejects(() => jShort.start());
      assert.strictEqual(jShort.status, 'failed');
      assert.strictEqual(fs.existsSync(outShort), false);

      // Chunked unknown size
      const outChunk = path.join(dir, 'chunked.bin');
      const jChunk = new HttpDownloadJob({
        id: 'job-chunked',
        url: `${srv.baseUrl}/chunked`,
        savePath: outChunk
      });
      const rChunk = await jChunk.start();
      assert.strictEqual(rChunk.status, 'completed');
      assert.strictEqual(fs.readFileSync(outChunk, 'utf8'), 'chunk-1-chunk-2');
    } finally {
      await srv.close();
    }
  });

  // #24: HTTPS forward proxy for HTTP target + SOCKS4a proxy
  await runTest('Finding #24: HTTPS forward proxy for HTTP target & SOCKS4a tunnel', async (dir) => {
    const payload = Buffer.from('via-https-and-socks4a-proxy-payload');
    const targetSrv = await startServer((req, res) => {
      res.writeHead(200, { 'Content-Length': payload.length });
      res.end(payload);
    });

    // 1. HTTPS forward proxy test (if self-signed cert generation works)
    const cert = generateSelfSignedCertPem();
    if (cert) {
      let tlsProxyHits = 0;
      const tlsProxy = https.createServer({ pfx: cert.pfx, passphrase: cert.passphrase }, (req, res) => {
        tlsProxyHits++;
        const u = new URL(req.url);
        const pReq = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: req.method }, (pRes) => {
          res.writeHead(pRes.statusCode, pRes.headers);
          pRes.pipe(res);
        });
        req.pipe(pReq);
      });
      await new Promise((r) => tlsProxy.listen(0, '127.0.0.1', r));
      const tlsProxyPort = tlsProxy.address().port;
      const prevReject = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
      try {
        const pRes = await probeUrl(`${targetSrv.baseUrl}/file`, {
          proxyUrl: `https://127.0.0.1:${tlsProxyPort}`,
          bypassCache: true
        });
        assert.strictEqual(pRes.ok, true, `HTTPS forward proxy probe failed: ${pRes.error}`);
        assert.ok(tlsProxyHits >= 1);

        const job = new HttpDownloadJob({
          id: 'job-https-proxy',
          url: `${targetSrv.baseUrl}/file`,
          savePath: path.join(dir, 'https-proxied.bin'),
          proxyUrl: `https://127.0.0.1:${tlsProxyPort}`
        });
        const done = await job.start();
        assert.strictEqual(done.status, 'completed');
        assert.strictEqual(sha256(fs.readFileSync(done.savePath)), sha256(payload));
      } finally {
        if (prevReject === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
        else process.env.NODE_TLS_REJECT_UNAUTHORIZED = prevReject;
        await new Promise((r) => {
          tlsProxy.close(r);
          if (typeof tlsProxy.closeAllConnections === 'function') tlsProxy.closeAllConnections();
        });
        fs.rmSync(cert.tmp, { recursive: true, force: true });
      }
    }

    // 2. Minimal SOCKS4a proxy test
    let socks4Hits = 0;
    const socks4Srv = net.createServer((clientSock) => {
      clientSock.once('data', (chunk) => {
        // Expect VN=4, CD=1, PORT(2), IP(4)
        assert.strictEqual(chunk[0], 0x04);
        assert.strictEqual(chunk[1], 0x01);
        socks4Hits++;
        const destPort = chunk.readUInt16BE(2);
        const destIp = `${chunk[4]}.${chunk[5]}.${chunk[6]}.${chunk[7]}`;
        const host = destIp === '0.0.0.1' ? '127.0.0.1' : destIp;
        const upstream = net.connect({ host, port: destPort }, () => {
          clientSock.write(Buffer.from([0x00, 0x5a, 0, 0, 0, 0, 0, 0]));
          clientSock.pipe(upstream);
          upstream.pipe(clientSock);
        });
        upstream.on('error', () => clientSock.destroy());
      });
    });
    await new Promise((r) => socks4Srv.listen(0, '127.0.0.1', r));
    const socks4Port = socks4Srv.address().port;
    try {
      const pS4 = await probeUrl(`http://localhost:${targetSrv.port}/s4`, {
        proxyUrl: `socks4a://127.0.0.1:${socks4Port}`,
        bypassCache: true
      });
      assert.strictEqual(pS4.ok, true);
      assert.ok(socks4Hits >= 1);
    } finally {
      await new Promise((r) => socks4Srv.close(r));
      await targetSrv.close();
    }
  });

  // #28: clientJobId & AbortSignal probe/job cancellation & deduplication
  await runTest('Finding #28: clientJobId & AbortSignal deduplication and cancellation', async (dir) => {
    let probeHits = 0;
    const srv = await startServer((req, res) => {
      probeHits++;
      if (req.url === '/hang') {
        // Hold open until aborted
        return;
      }
      res.writeHead(200, { 'Content-Length': 10 });
      res.end('0123456789');
    });

    try {
      const ac = new AbortController();
      const pPromise = probeUrl(`${srv.baseUrl}/hang`, { signal: ac.signal, clientJobId: 'cj-abort-1', timeoutMs: 10000 });
      setTimeout(() => ac.abort(), 40);
      await assert.rejects(() => pPromise, (err) => err && err.name === 'AbortError');

      const mgr = new HttpDownloader();
      const pById = mgr.probe(`${srv.baseUrl}/hang`, { clientJobId: 'cj-cancel-probe', timeoutMs: 10000 });
      setTimeout(() => mgr.cancelByClientJobId('cj-cancel-probe'), 40);
      await assert.rejects(() => pById, (err) => err && err.name === 'AbortError');

      // Deduplication by clientJobId
      const j1 = mgr.startDownload({ url: `${srv.baseUrl}/ok`, savePath: path.join(dir, 'cj.bin'), clientJobId: 'cj-dedup' });
      const j2 = mgr.createJob({ url: `${srv.baseUrl}/ok`, savePath: path.join(dir, 'cj2.bin'), clientJobId: 'cj-dedup' });
      assert.strictEqual(j1, j2);
      await j1._runningPromise;
    } finally {
      await srv.close();
    }
  });

  // #30: maxConnectionsPerTask cap
  await runTest('Finding #30: maxConnectionsPerTask enforces connection limit', async (dir) => {
    const payload = crypto.randomBytes(256 * 1024);
    let maxConcurrent = 0;
    let activeNow = 0;

    const srv = await startServer((req, res) => {
      const range = req.headers.range;
      if (range === 'bytes=0-0') {
        res.writeHead(206, {
          'Content-Range': `bytes 0-0/${payload.length}`,
          'Content-Length': 1,
          'Accept-Ranges': 'bytes'
        });
        res.end(payload.subarray(0, 1));
        return;
      }
      activeNow++;
      if (activeNow > maxConcurrent) maxConcurrent = activeNow;
      const m = range && range.match(/bytes=(\d+)-(\d+)/);
      const s = m ? Number(m[1]) : 0;
      const e = m ? Number(m[2]) : payload.length - 1;
      const slice = payload.subarray(s, e + 1);
      res.writeHead(206, {
        'Content-Range': `bytes ${s}-${e}/${payload.length}`,
        'Content-Length': slice.length,
        'Accept-Ranges': 'bytes'
      });
      setTimeout(() => {
        activeNow--;
        res.end(slice);
      }, 30);
    });

    try {
      const mgr = new HttpDownloader({ maxConnectionsPerTask: 1 });
      const job = mgr.startDownload({
        id: 'job-cap-1',
        url: `${srv.baseUrl}/file`,
        savePath: path.join(dir, 'capped.bin'),
        connections: 16
      });
      assert.strictEqual(job.connections, 1);
      const res = await job._runningPromise;
      assert.strictEqual(res.status, 'completed');
      assert.strictEqual(maxConcurrent, 1, `Expected maxConcurrent=1, got ${maxConcurrent}`);
      assert.strictEqual(sha256(fs.readFileSync(res.savePath)), sha256(payload));
    } finally {
      await srv.close();
    }
  });

  // #32: Server drops Range mid-download returning 200 OK
  await runTest('Finding #32: 200 OK mid-download cleanly truncates partial and switches to single-stream', async (dir) => {
    const payload = crypto.randomBytes(256 * 1024);
    let range206Hits = 0;
    let rangeRequestsAfterProbe = 0;
    let sawDuplicateRange = false;
    let cleanGetSeen = false;
    let rangeSeenAfterCleanGet = false;
    const seenRangeHeaders = new Set();

    const srv = await startServer((req, res) => {
      const range = req.headers.range;
      if (range === 'bytes=0-0') {
        res.writeHead(206, {
          'Content-Range': `bytes 0-0/${payload.length}`,
          'Content-Length': 1,
          'Accept-Ranges': 'bytes'
        });
        res.end(payload.subarray(0, 1));
        return;
      }
      if (range) {
        rangeRequestsAfterProbe++;
        if (cleanGetSeen) rangeSeenAfterCleanGet = true;
        if (seenRangeHeaders.has(range)) sawDuplicateRange = true;
        seenRangeHeaders.add(range);

        const m = range.match(/bytes=(\d+)-(\d+)/);
        const s = Number(m[1]);
        const e = Number(m[2]);
        if (s === 0 && range206Hits === 0) {
          range206Hits++;
          res.writeHead(206, {
            'Content-Range': `bytes ${s}-${e}/${payload.length}`,
            'Content-Length': e - s + 1
          });
          res.end(payload.subarray(s, e + 1));
          return;
        }
        // Subsequent/other segment receives 200 OK (Range support lost!)
        res.writeHead(200, { 'Content-Length': payload.length });
        res.end(payload);
        return;
      }
      // Clean single-stream GET
      cleanGetSeen = true;
      res.writeHead(200, { 'Content-Length': payload.length });
      res.end(payload);
    });

    try {
      const job = new HttpDownloadJob({
        id: 'job-range-loss',
        url: `${srv.baseUrl}/file`,
        savePath: path.join(dir, 'range-loss.bin'),
        connections: 2
      });
      const res = await job.start();
      assert.strictEqual(res.status, 'completed');
      assert.strictEqual(sawDuplicateRange, false, 'Must not retry the same Range segment after 200 OK');
      assert.strictEqual(rangeSeenAfterCleanGet, false, 'Must not issue Range requests after single-stream fallback');
      assert.ok(rangeRequestsAfterProbe <= 2, `Expected at most 2 initial concurrent Range requests, got ${rangeRequestsAfterProbe}`);
      assert.strictEqual(fs.statSync(res.savePath).size, payload.length);
      assert.strictEqual(sha256(fs.readFileSync(res.savePath)), sha256(payload));
    } finally {
      await srv.close();
    }
  });

  // #33: Retry-After integer + HTTP-date + >30s support + never early
  await runTest('Finding #33: Retry-After integer, HTTP-date, >30s preserved, never early', async (dir) => {
    const now = Date.now();
    assert.strictEqual(parseRetryAfterMs('45', { now }), 45000);
    assert.strictEqual(parseRetryAfterMs('120', { now }), 120000);
    assert.strictEqual(parseRetryAfterMs('99999', { now }), 3600000);
    const futureDate = new Date(now + 45000).toUTCString();
    const parsedDateMs = parseRetryAfterMs(futureDate, { now });
    assert.ok(parsedDateMs >= 44000 && parsedDateMs <= 46000, `Expected ~45000ms, got ${parsedDateMs}`);

    let attempts = [];
    const payload = Buffer.from('retry-after-ok');
    const srv = await startServer((req, res) => {
      attempts.push(Date.now());
      if (attempts.length === 1) {
        // Probe succeeds quickly
        res.writeHead(200, { 'Content-Length': payload.length });
        res.end();
        return;
      }
      if (attempts.length === 2) {
        // Download attempt 1 gets 429 with HTTP-date +1s
        const targetTime = Math.ceil((Date.now() + 1200) / 1000) * 1000;
        res.writeHead(429, { 'Retry-After': new Date(targetTime).toUTCString() });
        res.end('slow down');
        return;
      }
      res.writeHead(200, { 'Content-Length': payload.length });
      res.end(payload);
    });

    try {
      const job = new HttpDownloadJob({
        id: 'job-ra',
        url: `${srv.baseUrl}/ra`,
        savePath: path.join(dir, 'ra.bin')
      });
      const res = await job.start();
      assert.strictEqual(res.status, 'completed');
      assert.strictEqual(attempts.length, 3);
      assert.ok(attempts[2] - attempts[1] >= 900, `Retry happened too early: ${attempts[2] - attempts[1]}ms`);
    } finally {
      await srv.close();
    }
  });

  // #45: Probe cache key isolates Cookie / Authorization / Origin / User-Agent / tabId / cookieStoreId
  await runTest('Finding #45: Probe cache key hashes headers and isolates tab/account context', async () => {
    let hits = 0;
    const srv = await startServer((req, res) => {
      hits++;
      res.writeHead(200, {
        'Content-Length': 10,
        'X-Seen-Auth': req.headers.authorization || '',
        'X-Seen-Cookie': req.headers.cookie || ''
      });
      res.end('0123456789');
    });

    try {
      const r1 = await probeUrl(`${srv.baseUrl}/p`, {
        headers: { Cookie: 'a=1', Authorization: 'Bearer A', 'User-Agent': 'UA-1', Origin: 'https://o1.test' },
        tabId: 1,
        cookieStoreId: 'store-a'
      });
      const r2 = await probeUrl(`${srv.baseUrl}/p`, {
        headers: { Cookie: 'a=1', Authorization: 'Bearer A', 'User-Agent': 'UA-1', Origin: 'https://o1.test' },
        tabId: 1,
        cookieStoreId: 'store-a'
      });
      assert.strictEqual(hits, 1, 'Identical headers + context should hit cache');
      assert.strictEqual(r1.headers['x-seen-cookie'], 'a=1');
      assert.strictEqual(r2.headers['x-seen-cookie'], 'a=1');

      const rDiffCookie = await probeUrl(`${srv.baseUrl}/p`, {
        headers: { Cookie: 'a=2', Authorization: 'Bearer A', 'User-Agent': 'UA-1', Origin: 'https://o1.test' },
        tabId: 1,
        cookieStoreId: 'store-a'
      });
      assert.strictEqual(hits, 2);
      assert.strictEqual(rDiffCookie.headers['x-seen-cookie'], 'a=2');

      await probeUrl(`${srv.baseUrl}/p`, {
        headers: { Cookie: 'a=1', Authorization: 'Bearer B', 'User-Agent': 'UA-1', Origin: 'https://o1.test' },
        tabId: 1,
        cookieStoreId: 'store-a'
      });
      assert.strictEqual(hits, 3);

      await probeUrl(`${srv.baseUrl}/p`, {
        headers: { Cookie: 'a=1', Authorization: 'Bearer A', 'User-Agent': 'UA-2', Origin: 'https://o1.test' },
        tabId: 1,
        cookieStoreId: 'store-a'
      });
      assert.strictEqual(hits, 4);

      await probeUrl(`${srv.baseUrl}/p`, {
        headers: { Cookie: 'a=1', Authorization: 'Bearer A', 'User-Agent': 'UA-1', Origin: 'https://o1.test' },
        tabId: 2,
        cookieStoreId: 'store-b'
      });
      assert.strictEqual(hits, 5);
    } finally {
      await srv.close();
    }
  });

  // #46: Single-stream retry truncates temp file to 0 so stale tail bytes never leak
  await runTest('Finding #46: Single-stream retry truncates temp file to prevent stale tail leak', async (dir) => {
    let dlAttempt = 0;
    const srv = await startServer((req, res) => {
      if (req.headers.range === 'bytes=0-0') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); // chunked / unknown size
        res.end();
        return;
      }
      dlAttempt++;
      if (dlAttempt === 1) {
        // Attempt 1 writes 2000 bytes then errors/aborts mid-chunked stream
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.write(Buffer.alloc(2000, 0xaa));
        setTimeout(() => req.socket.destroy(), 15);
        return;
      }
      // Attempt 2 sends clean shorter response (500 bytes)
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(Buffer.alloc(500, 0xbb));
    });

    try {
      const savePath = path.join(dir, 'trunc.bin');
      const job = new HttpDownloadJob({
        id: 'job-trunc',
        url: `${srv.baseUrl}/stream`,
        savePath
      });
      const res = await job.start();
      assert.strictEqual(res.status, 'completed');
      const finalBuf = fs.readFileSync(res.savePath);
      assert.strictEqual(finalBuf.length, 500, `Expected 500 bytes, got ${finalBuf.length}`);
      assert.strictEqual(Buffer.compare(finalBuf, Buffer.alloc(500, 0xbb)), 0);
    } finally {
      await srv.close();
    }
  });

  // #47: initialUrl + resolvedUrl re-resolution on dequeue and on 401/403/410/404
  await runTest('Finding #47: initialUrl re-resolves expired resolvedUrl on start and mid-download', async (dir) => {
    const payload = crypto.randomBytes(128 * 1024);
    let tokenCounter = 0;
    let midDownloadExpired = false;

    const srv = await startServer((req, res) => {
      if (req.url === '/init') {
        tokenCounter++;
        res.writeHead(302, { Location: `/signed-v${tokenCounter}` });
        res.end();
        return;
      }
      if (req.url === '/signed-expired-before-start') {
        res.writeHead(403);
        res.end('Expired');
        return;
      }
      if (req.url === '/signed-v1') {
        if (req.headers.range === 'bytes=0-0') {
          res.writeHead(206, {
            'Content-Range': `bytes 0-0/${payload.length}`,
            'Content-Length': 1,
            'Accept-Ranges': 'bytes'
          });
          res.end(payload.subarray(0, 1));
          return;
        }
        // First range works, second returns 404/410 expired!
        const m = req.headers.range && req.headers.range.match(/bytes=(\d+)-(\d+)/);
        if (m && Number(m[1]) > 0 && !midDownloadExpired) {
          midDownloadExpired = true;
          res.writeHead(410);
          res.end('Gone');
          return;
        }
        if (m) {
          const s = Number(m[1]);
          const e = Number(m[2]);
          res.writeHead(206, {
            'Content-Range': `bytes ${s}-${e}/${payload.length}`,
            'Content-Length': e - s + 1
          });
          res.end(payload.subarray(s, e + 1));
          return;
        }
      }
      if (req.url.startsWith('/signed-v2') || req.url.startsWith('/signed-v3')) {
        const range = req.headers.range;
        if (range) {
          const m = range.match(/bytes=(\d+)-(\d+)/);
          const s = Number(m[1]);
          const e = Math.min(payload.length - 1, Number(m[2]));
          res.writeHead(206, {
            'Content-Range': `bytes ${s}-${e}/${payload.length}`,
            'Content-Length': e - s + 1,
            'Accept-Ranges': 'bytes'
          });
          res.end(payload.subarray(s, e + 1));
          return;
        }
        res.writeHead(200, { 'Content-Length': payload.length });
        res.end(payload);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      // 1. Dequeued task with expired resolvedUrl re-resolves via initialUrl
      const jDequeued = new HttpDownloadJob({
        id: 'job-deq-47',
        url: `${srv.baseUrl}/init`,
        initialUrl: `${srv.baseUrl}/init`,
        resolvedUrl: `${srv.baseUrl}/signed-expired-before-start`,
        finalUrl: `${srv.baseUrl}/signed-expired-before-start`,
        totalBytes: payload.length,
        supportsRanges: true,
        savePath: path.join(dir, 'deq47.bin'),
        connections: 2
      });
      const rDeq = await jDequeued.start();
      assert.strictEqual(rDeq.status, 'completed');
      assert.strictEqual(sha256(fs.readFileSync(rDeq.savePath)), sha256(payload));

      // 2. Mid-download 410 on resolvedUrl1 re-resolves initialUrl to resolvedUrl2
      tokenCounter = 0;
      const jMid = new HttpDownloadJob({
        id: 'job-mid-47',
        url: `${srv.baseUrl}/init`,
        savePath: path.join(dir, 'mid47.bin'),
        connections: 2
      });
      const rMid = await jMid.start();
      assert.strictEqual(rMid.status, 'completed');
      assert.strictEqual(sha256(fs.readFileSync(rMid.savePath)), sha256(payload));
    } finally {
      await srv.close();
    }
  });

  // #48: Single Content-Disposition parser from categorizer.js
  await runTest('Finding #48: probeUrl uses categorizer.parseContentDisposition consistently', async () => {
    const srv = await startServer((req, res) => {
      if (req.url === '/escaped') {
        res.writeHead(200, {
          'Content-Length': 4,
          'Content-Disposition': 'attachment; filename="foo \\"bar\\".zip"'
        });
        res.end('test');
        return;
      }
      if (req.url === '/rfc5987') {
        res.writeHead(200, {
          'Content-Length': 4,
          'Content-Disposition': "attachment; filename=\"fallback.bin\"; filename*=UTF-8''%C5%9Fifre%20100%25.zip"
        });
        res.end('test');
        return;
      }
      if (req.url === '/percent-literal') {
        res.writeHead(200, {
          'Content-Length': 4,
          'Content-Disposition': 'attachment; filename="report%20100%.pdf"'
        });
        res.end('test');
      }
    });

    try {
      const p1 = await probeUrl(`${srv.baseUrl}/escaped`, { bypassCache: true });
      assert.strictEqual(p1.suggestedFilename, 'foo _bar_.zip');

      const p2 = await probeUrl(`${srv.baseUrl}/rfc5987`, { bypassCache: true });
      assert.strictEqual(p2.suggestedFilename, 'şifre 100%.zip');

      const p3 = await probeUrl(`${srv.baseUrl}/percent-literal`, { bypassCache: true });
      assert.strictEqual(p3.suggestedFilename, 'report%20100%.pdf');
    } finally {
      await srv.close();
    }
  });

  // Extra edge cases: HTTPS->HTTP downgrade origin check, partial fs.write, pause/close error propagation,
  // pause during verifying, proxyPolicy direct/required, CR/LF header rejection, zero-emoji & personal-path check
  await runTest('Extra Edge Cases: HTTPS->HTTP downgrade, partial fs.write, error propagation, verifying pause, proxyPolicy, #39, gates', async (dir) => {
    // 1. HTTPS -> HTTP origin mismatch
    assert.notStrictEqual(
      getNormalizedOrigin('https://example.com/a'),
      getNormalizedOrigin('http://example.com/a')
    );
    const scopedDown = scopeHeadersForUrl(
      { Cookie: 'a=1', Authorization: 'Bearer x', 'Proxy-Authorization': 'Basic y', Accept: '*/*' },
      getNormalizedOrigin('https://example.com/a'),
      'http://example.com/a'
    );
    assert.strictEqual(scopedDown.Cookie, undefined);
    assert.strictEqual(scopedDown.Authorization, undefined);
    assert.strictEqual(scopedDown['Proxy-Authorization'], undefined);
    assert.strictEqual(scopedDown.Accept, '*/*');

    // 2. Partial fs.write (writeAllToFileHandle loops until full buffer written)
    const testBuf = Buffer.from('0123456789');
    const writtenSlices = [];
    const mockHandle = {
      async write(buf, offset, length, position) {
        const take = Math.min(3, length);
        writtenSlices.push({ chunk: buf.subarray(offset, offset + take).toString('utf8'), position });
        return { bytesWritten: take, buffer: buf };
      }
    };
    const totalW = await writeAllToFileHandle(mockHandle, testBuf, 100);
    assert.strictEqual(totalW, 10);
    assert.deepStrictEqual(writtenSlices, [
      { chunk: '012', position: 100 },
      { chunk: '345', position: 103 },
      { chunk: '678', position: 106 },
      { chunk: '9', position: 109 }
    ]);
    await assert.rejects(
      () => writeAllToFileHandle({ async write() { return { bytesWritten: 0 }; } }, testBuf, 0),
      /Short write/
    );

    // 3. pause() / pauseAllActive() does NOT swallow sync() / close() errors
    const errJob = new HttpDownloadJob({
      id: 'job-sync-err',
      url: 'http://127.0.0.1:1/x',
      savePath: path.join(dir, 'sync-err.bin')
    });
    errJob.status = 'downloading';
    errJob.fileHandle = {
      async sync() { throw new Error('Simulated EIO on fsync'); },
      async close() {}
    };
    await assert.rejects(() => errJob.pause(), /Simulated EIO on fsync/);

    // 4. Pause during SHA-256 verification prevents publishing & lets resume complete cleanly
    const bigData = crypto.randomBytes(6 * 1024 * 1024);
    const pauseTarget = path.join(dir, 'pause-verify.bin');
    const jPV = new HttpDownloadJob({
      id: 'job-pause-verify',
      url: 'http://127.0.0.1:1/x',
      savePath: pauseTarget
    });
    fs.writeFileSync(jPV.tempPath, bigData);
    jPV.totalBytes = bigData.length;
    jPV.supportsRanges = false;
    jPV.segments = [
      { id: 1, startByte: 0, currentByte: bigData.length, committedByte: bigData.length, endByte: bigData.length - 1, status: 'completed' }
    ];
    let pvCompleted = false;
    jPV.on('completed', () => { pvCompleted = true; });
    jPV.once('verifying', () => { jPV.pause().catch(() => {}); });
    await jPV._finalizeDownload();
    assert.strictEqual(pvCompleted, false);
    assert.strictEqual(jPV.status, 'paused');
    assert.strictEqual(fs.existsSync(pauseTarget), false);

    // 5. proxyPolicy: direct ignores manager proxy; required without proxy fails
    const mgr = new HttpDownloader({ proxyUrl: 'http://127.0.0.1:9999' });
    const jDirect = mgr.createJob({
      id: 'job-pol-direct',
      url: 'http://127.0.0.1:1/x',
      savePath: path.join(dir, 'pol-direct.bin'),
      proxyPolicy: 'direct'
    });
    assert.strictEqual(jDirect.proxyUrl, '');
    const jReq = mgr.createJob({
      id: 'job-pol-req',
      url: 'http://127.0.0.1:1/x',
      savePath: path.join(dir, 'pol-req.bin'),
      proxyUrl: '',
      proxyPolicy: 'required'
    });
    await assert.rejects(() => jReq.start(), /Proxy required/);

    // 6. Header injection guard (#39)
    assert.throws(() => normalizeHeaders({ Cookie: 'a=1\r\nX-Evil: 1' }), /CR\/LF/);
    assert.throws(() => normalizeHeaders({ Cookie: ['a=1'] }), /primitive string/);

    // 7. Siphra default User-Agent (#42/#44)
    assert.strictEqual(DEFAULT_USER_AGENT, 'Siphra/1.0');
    assert.strictEqual(normalizeHeaders({})['User-Agent'], 'Siphra/1.0');

    // 8. Zero-Emoji & Personal-Path hard gate check on httpDownloader.js and audit test
    const forbiddenRe = new RegExp(Buffer.from('aGFydW58c2Vjb25kYnJhaW4=', 'base64').toString('utf8'), 'i');
    const emojiRe = /[\p{Extended_Pictographic}\u{2600}-\u{27BF}]/gu;
    const hdSource = fs.readFileSync(path.join(PROJECT_ROOT, 'src/engine/httpDownloader.js'), 'utf8');
    const testSource = fs.readFileSync(__filename, 'utf8');
    assert.strictEqual([...hdSource.matchAll(emojiRe)].length, 0, 'Zero emojis allowed in httpDownloader.js');
    assert.strictEqual([...testSource.matchAll(emojiRe)].length, 0, 'Zero emojis allowed in http_engine_audit.test.js');
    assert.ok(!forbiddenRe.test(hdSource), 'No personal paths/names allowed in httpDownloader.js');
    assert.ok(!forbiddenRe.test(testSource), 'No personal paths/names allowed in http_engine_audit.test.js');
  });

  console.log(`\nALL ${results.length} HTTP ENGINE UNIT TEST SUITES PASSED!`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
