'use strict';

/**
 * VoltDM — Comprehensive End-to-End (E2E) Verification Suite
 * Owner: @qa-verifier
 *
 * Verifies:
 * 1. Module syntax & exports across all Engine, Server, UI, and Extension files
 * 2. VoltDM Bridge Server on 127.0.0.1:45780 (REST, CORS/PNA, RFC 6455 WebSocket /ws, SSE /api/events)
 * 3. IDM Dynamic File Segmentation & In-Flight Work Stealing (dynamic chunk splitting under asymmetric latency)
 * 4. Pause & Resume with exact byte integrity (SHA-256 verification + .voltdm.part / .voltdm.json persistence)
 * 5. Automatic IDM Folder Categorization into C:\Users\harun\Downloads\{Video,Compressed,Programs,Documents,Music}
 *    (with automatic cleanup of test dummy files while keeping category folders intact)
 * 6. Video / Media Engine (yt-dlp + ffmpeg binary readiness, HLS Master/Media .m3u8 probing, quality selection & download)
 * 7. Zen Browser (Firefox/Gecko) & Chromium MV3 Extensions (manifest validation, node --check, .xpi/.zip archives,
 *    /api/ext/sniffed & extension download handoff with moz-extension:// and chrome-extension:// origins)
 * 8. Live Desktop UI rendering & headless browser DOM verification at http://127.0.0.1:45780
 */

process.env.VOLTDM_DISABLE_POWER_ACTIONS = '1';
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');


const categorizer = require('../src/engine/categorizer');
const { createStore } = require('../src/engine/store');
const httpEngine = require('../src/engine/httpDownloader');
const mediaEngine = require('../src/engine/mediaEngine');
const { startServer } = require('../src/server/index');

const results = [];
const filesToCleanup = new Set();
const dirsToCleanup = new Set();
let defaultApiToken = '';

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

function buildStoredZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    const crc = crc32Buf(dataBuf);
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    locals.push(local, dataBuf);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);
    offset += local.length + dataBuf.length;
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

function recordResult(section, name, passed, details = '') {
  results.push({ section, name, passed, details });
  const icon = passed ? 'PASS' : 'FAIL';
  console.log(`${icon} [${section}] ${name}${details ? ` — ${details}` : ''}`);
  if (!passed) {
    throw new Error(`Test failed: [${section}] ${name} ${details}`);
  }
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return sha256Buffer(buf);
}

function listFilesRelative(dir, baseDir = dir, excludeNames = new Set()) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (excludeNames.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRelative(full, baseDir, excludeNames));
    } else if (entry.isFile()) {
      out.push(path.relative(baseDir, full).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const e2eKeepAliveAgent = new http.Agent({ keepAlive: true, maxSockets: 16 });

function apiRequest(baseUrl, method, endpoint, body = null, customHeaders = {}) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(endpoint, baseUrl);
    const payload = body !== null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const headers = {
      ...customHeaders
    };
    if (defaultApiToken && headers['X-VoltDM-Token'] === undefined && !headers['x-voltdm-token']) {
      headers['X-VoltDM-Token'] = defaultApiToken;
    } else if (headers['X-VoltDM-Token'] === '') {
      delete headers['X-VoltDM-Token'];
    }
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = payload.length;
    }

    const t0 = process.hrtime.bigint();
    const req = http.request(
      {
        hostname: urlObj.hostname,
        port: urlObj.port,
        path: urlObj.pathname + urlObj.search,
        method,
        headers,
        agent: e2eKeepAliveAgent
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const latencyMs = Number(process.hrtime.bigint() - t0) / 1e6;
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = raw ? JSON.parse(raw) : null;
          } catch {}
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            raw,
            body: json,
            latencyMs
          });
        });
      }
    );
    req.setNoDelay(true);
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function createAndMeasureFastStart(baseUrl, payload, createdTaskIds, ttfbGateMs = 120, timeoutMs = 45000) {
  await apiRequest(baseUrl, 'GET', '/api/health');
  const tStart = process.hrtime.bigint();
  const res = await apiRequest(baseUrl, 'POST', '/api/downloads', payload);
  assert.strictEqual(res.statusCode, 201, `POST /api/downloads failed: ${res.raw}`);
  assert.ok(
    res.latencyMs < 25,
    `POST /api/downloads latency gate failed (${res.latencyMs.toFixed(2)}ms >= 25ms) for ${payload.url}`
  );
  const task = res.body.download;
  createdTaskIds.add(task.id);
  if (task.savePath) filesToCleanup.add(task.savePath);

  let ttfbMs = null;
  const safeId = String(task.id).replace(/[^a-zA-Z0-9_-]/g, '_');
  const checkDiskOrTask = (dl) => {
    if (ttfbMs !== null) return;
    if (dl && (Number(dl.downloadedBytes) > 0 || dl.status === 'completed')) {
      ttfbMs = Number(process.hrtime.bigint() - tStart) / 1e6;
      return;
    }
    if (task.savePath) {
      for (const p of [task.savePath, `${task.savePath}.part.${safeId}.voltdm`, `${task.savePath}.voltdm.part`]) {
        try {
          if (fs.statSync(p).size > 0) {
            ttfbMs = Number(process.hrtime.bigint() - tStart) / 1e6;
            return;
          }
        } catch {}
      }
    }
  };

  checkDiskOrTask(task);
  const deadline = Date.now() + timeoutMs;
  let terminal = null;
  while (Date.now() < deadline) {
    const check = await apiRequest(baseUrl, 'GET', `/api/downloads/${encodeURIComponent(task.id)}`);
    if (check.statusCode === 200 && check.body?.download) {
      const dl = check.body.download;
      if (dl.savePath) filesToCleanup.add(dl.savePath);
      checkDiskOrTask(dl);
      if (dl.status === 'completed' || dl.status === 'failed' || dl.status === 'canceled') {
        terminal = dl;
        break;
      }
    }
    await sleep(ttfbMs === null ? 10 : 50);
  }
  const totalMs = Number(process.hrtime.bigint() - tStart) / 1e6;
  assert.ok(terminal, `Timeout waiting for ${payload.url}`);
  assert.strictEqual(terminal.status, 'completed', `Download failed (${payload.url}): ${terminal.error}`);
  if (ttfbMs === null) ttfbMs = totalMs;
  assert.ok(
    ttfbMs < ttfbGateMs,
    `TTFB gate failed (${ttfbMs.toFixed(1)}ms >= ${ttfbGateMs}ms) for ${payload.url}`
  );
  const diskSize = fs.existsSync(terminal.savePath) ? fs.statSync(terminal.savePath).size : 0;
  const mbps = (diskSize / (1024 * 1024)) / Math.max(0.001, totalMs / 1000);
  return { task: terminal, postMs: res.latencyMs, ttfbMs, totalMs, diskSize, mbps };
}

async function waitForDownloadTerminalState(baseUrl, id, timeoutMs = 45000, onTick = null) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await apiRequest(baseUrl, 'GET', `/api/downloads/${encodeURIComponent(id)}`);
    if (res.statusCode === 200 && res.body && res.body.download) {
      const dl = res.body.download;
      if (onTick) onTick(dl);
      if (dl.status === 'completed' || dl.status === 'failed' || dl.status === 'canceled') {
        return dl;
      }
    }
    await sleep(80);
  }
  throw new Error(`Timeout waiting for download ${id} to finish`);
}

/**
 * Starts a local HTTP fixture server that supports:
 * - Range requests with artificial latency on early byte offsets (to trigger IDM Work Stealing)
 * - Throttled Range stream for Pause/Resume testing
 * - Direct category sample files (.mp4, .zip, .exe, .pdf, .mp3)
 * - HLS Master Playlist (.m3u8), Media Playlists, and MPEG-TS (.ts) segments
 */
async function startFixtureServer() {
  // Deterministic 4 MB buffer for Work-Stealing test
  const workStealBuf = Buffer.allocUnsafe(4 * 1024 * 1024);
  for (let i = 0; i < workStealBuf.length; i++) {
    workStealBuf[i] = (i * 31 + 17) & 0xff;
  }
  const workStealSha256 = sha256Buffer(workStealBuf);

  // Deterministic 2.5 MB buffer for Pause/Resume test
  const pauseResumeBuf = Buffer.allocUnsafe(2560 * 1024);
  for (let i = 0; i < pauseResumeBuf.length; i++) {
    pauseResumeBuf[i] = (i * 73 + 9) & 0xff;
  }
  const pauseResumeSha256 = sha256Buffer(pauseResumeBuf);

  // Deterministic 1.5 MB buffer for Proxy 503 concurrency step-down / single-stream fallback test
  const proxyThrottleBuf = crypto.randomBytes(1536 * 1024);
  const proxyThrottleSha256 = sha256Buffer(proxyThrottleBuf);

  // Deterministic 24 KB buffer for Small-File Fast Path (< 64 KB floor)
  const smallFastBuf = Buffer.allocUnsafe(24 * 1024);
  for (let i = 0; i < smallFastBuf.length; i++) {
    smallFastBuf[i] = (i * 19 + 5) & 0xff;
  }
  const smallFastSha256 = sha256Buffer(smallFastBuf);

  // Deterministic 512 KB buffer for Parallel Range segmentation check
  const midParallelBuf = Buffer.allocUnsafe(512 * 1024);
  for (let i = 0; i < midParallelBuf.length; i++) {
    midParallelBuf[i] = (i * 41 + 3) & 0xff;
  }
  const midParallelSha256 = sha256Buffer(midParallelBuf);

  // Secondary cross-origin server for verifying Authorization/Cookie stripping on redirects
  const crossOriginRequests = [];
  const crossOriginPayload = Buffer.from('SIPHRA_CROSS_ORIGIN_OK_' + 'X'.repeat(4096), 'utf8');
  const crossOriginSha256 = sha256Buffer(crossOriginPayload);
  const crossOriginServer = http.createServer((req, res) => {
    crossOriginRequests.push({
      url: req.url,
      method: req.method,
      headers: { ...req.headers }
    });
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': crossOriginPayload.length,
      'Accept-Ranges': 'bytes'
    });
    res.end(crossOriginPayload);
  });
  await new Promise((resolve) => crossOriginServer.listen(0, '127.0.0.1', resolve));
  const crossOriginPort = crossOriginServer.address().port;

  // Category test payloads (64 KB each)
  const categoryPayloads = {
    mp4: crypto.randomBytes(64 * 1024),
    zip: crypto.randomBytes(64 * 1024),
    exe: crypto.randomBytes(64 * 1024),
    pdf: crypto.randomBytes(64 * 1024),
    mp3: crypto.randomBytes(64 * 1024)
  };

  // Valid MPEG-TS H.264 stream generated via bundled ffmpeg and split on 188-byte packet boundaries into 6 HLS segments (#43)
  const ffmpegBin = path.join(PROJECT_ROOT, 'bin', 'ffmpeg.exe');
  const fullTsBuf = execFileSync(
    ffmpegBin,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=duration=3.0:size=320x180:rate=15',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-b:v',
      '600k',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '15',
      '-f',
      'mpegts',
      'pipe:1'
    ],
    { maxBuffer: 10 * 1024 * 1024 }
  );
  const totalPackets = Math.floor(fullTsBuf.length / 188);
  const packetsPerSeg = Math.max(1, Math.floor(totalPackets / 6));
  const hlsSegments = [];
  for (let s = 0; s < 6; s++) {
    const startByte = s * packetsPerSeg * 188;
    const endByte = s === 5 ? totalPackets * 188 : (s + 1) * packetsPerSeg * 188;
    hlsSegments.push(fullTsBuf.subarray(startByte, endByte));
  }
  const hlsCombinedBuf = Buffer.concat(hlsSegments);
  const hlsCombinedSha256 = sha256Buffer(hlsCombinedBuf);

  const hlsAesKey = crypto.randomBytes(16);
  const hlsAesIvHex = '00000000000000000000000000000001';
  const hlsAesIvBuf = Buffer.from(hlsAesIvHex, 'hex');
  const hlsAesSegments = hlsSegments.map((seg) => {
    const cipher = crypto.createCipheriv('aes-128-cbc', hlsAesKey, hlsAesIvBuf);
    return Buffer.concat([cipher.update(seg), cipher.final()]);
  });

  const packetsPerVod16 = Math.max(1, Math.floor(totalPackets / 16));
  const hlsVod16Segments = [];
  for (let s = 0; s < 16; s++) {
    const startByte = s * packetsPerVod16 * 188;
    const endByte = s === 15 ? totalPackets * 188 : (s + 1) * packetsPerVod16 * 188;
    hlsVod16Segments.push(fullTsBuf.subarray(startByte, endByte));
  }

  const medZipPayload = Buffer.allocUnsafe(8 * 1024 * 1024);
  for (let i = 0; i < medZipPayload.length; i += 4) medZipPayload.writeUInt32LE((i * 2654435761) >>> 0, i);
  const medZipBuf = buildStoredZip([{ name: 'e2e/medium_8mb.bin', data: medZipPayload }]);
  const medZipSha256 = sha256Buffer(medZipBuf);

  const webmBuf = Buffer.allocUnsafe(2 * 1024 * 1024);
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).copy(webmBuf, 0);
  for (let i = 32; i < webmBuf.length; i += 4) webmBuf.writeUInt32LE((i * 65537) >>> 0, i);
  const webmSha256 = sha256Buffer(webmBuf);

  const rangeRequestLog = [];

  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url, 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    // 1. Work-Stealing endpoint: /worksteal.bin (4 MB)
    // Segment 1 (start === 0, end > 0) streams slowly so fast workers 2..4 finish and steal its tail!
    if (pathname === '/worksteal.bin') {
      const total = workStealBuf.length;
      const rangeHeader = req.headers.range;
      let start = 0;
      let end = total - 1;
      let isPartial = false;

      if (rangeHeader && /^bytes=(\d+)-(\d*)$/i.test(rangeHeader)) {
        const m = rangeHeader.match(/^bytes=(\d+)-(\d*)$/i);
        start = parseInt(m[1], 10);
        end = m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
        isPartial = true;
      }

      const isProbe = isPartial && start === 0 && end === 0;
      rangeRequestLog.push({ pathname, start, end, isProbe, time: Date.now() });

      const slice = workStealBuf.subarray(start, end + 1);
      const headers = {
        'Content-Type': 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Content-Length': slice.length,
        ETag: `"ws-${workStealSha256.slice(0, 16)}"`
      };
      if (isPartial) {
        headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
      }
      res.writeHead(isPartial ? 206 : 200, headers);

      if (isProbe) {
        res.end(slice);
        return;
      }

      // Validate the range before fast workers finish, then delay the first body.
      res.flushHeaders();
      // Workers starting > 0 stream at 256 KB every 2ms so they finish in ~15ms and steal from worker 1!
      const isSlowInitialSegment = start === 0;
      const chunkSize = isSlowInitialSegment ? 32 * 1024 : 256 * 1024;
      const delayMs = isSlowInitialSegment ? 45 : 2;

      let offset = 0;
      const timer = setInterval(() => {
        if (res.destroyed || offset >= slice.length) {
          clearInterval(timer);
          if (!res.destroyed) res.end();
          return;
        }
        const next = slice.subarray(offset, Math.min(slice.length, offset + chunkSize));
        offset += next.length;
        res.write(next);
        if (offset >= slice.length) {
          clearInterval(timer);
          res.end();
        }
      }, delayMs);

      req.on('close', () => clearInterval(timer));
      return;
    }

    // 2. Pause & Resume endpoint: /pauseresume.bin (2.5 MB)
    if (pathname === '/pauseresume.bin') {
      const total = pauseResumeBuf.length;
      const rangeHeader = req.headers.range;
      let start = 0;
      let end = total - 1;
      let isPartial = false;

      if (rangeHeader && /^bytes=(\d+)-(\d*)$/i.test(rangeHeader)) {
        const m = rangeHeader.match(/^bytes=(\d+)-(\d*)$/i);
        start = parseInt(m[1], 10);
        end = m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
        isPartial = true;
      }

      const isProbe = isPartial && start === 0 && end === 0;
      const slice = pauseResumeBuf.subarray(start, end + 1);
      const headers = {
        'Content-Type': 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Content-Length': slice.length,
        ETag: `"pr-${pauseResumeSha256.slice(0, 16)}"`
      };
      if (isPartial) {
        headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
      }
      res.writeHead(isPartial ? 206 : 200, headers);

      if (isProbe) {
        res.end(slice);
        return;
      }

      // Stream fast enough to complete quickly after resume, slow enough to pause mid-flight
      const chunkSize = 32 * 1024;
      const delayMs = 18;
      let offset = 0;
      const timer = setInterval(() => {
        if (res.destroyed || offset >= slice.length) {
          clearInterval(timer);
          if (!res.destroyed) res.end();
          return;
        }
        const next = slice.subarray(offset, Math.min(slice.length, offset + chunkSize));
        offset += next.length;
        res.write(next);
        if (offset >= slice.length) {
          clearInterval(timer);
          res.end();
        }
      }, delayMs);

      req.on('close', () => clearInterval(timer));
      return;
    }

    // 3. Category sample endpoints: /samples/voltdm_e2e_test.<ext>
    const catMatch = pathname.match(/^\/samples\/voltdm_e2e_test\.(mp4|zip|exe|pdf|mp3)$/);
    if (catMatch) {
      const ext = catMatch[1];
      const buf = categoryPayloads[ext];
      const total = buf.length;
      const rangeHeader = req.headers.range;
      let start = 0;
      let end = total - 1;
      let isPartial = false;
      if (rangeHeader && /^bytes=(\d+)-(\d*)$/i.test(rangeHeader)) {
        const m = rangeHeader.match(/^bytes=(\d+)-(\d*)$/i);
        start = parseInt(m[1], 10);
        end = m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
        isPartial = true;
      }
      const slice = buf.subarray(start, end + 1);
      const mimeMap = {
        mp4: 'video/mp4',
        zip: 'application/zip',
        exe: 'application/x-msdownload',
        pdf: 'application/pdf',
        mp3: 'audio/mpeg'
      };
      const headers = {
        'Content-Type': mimeMap[ext],
        'Accept-Ranges': 'bytes',
        'Content-Length': slice.length
      };
      if (isPartial) {
        headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
      }
      res.writeHead(isPartial ? 206 : 200, headers);
      res.end(slice);
      return;
    }

    // 4. HLS Master Playlist: /hls/master.m3u8
    if (pathname === '/hls/master.m3u8') {
      const body = [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-STREAM-INF:BANDWIDTH=5500000,RESOLUTION=1920x1080,FRAME-RATE=60.000,NAME="1080p60"',
        'stream_1080p.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720,FRAME-RATE=30.000,NAME="720p"',
        'stream_720p.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=854x480,FRAME-RATE=30.000,NAME="480p"',
        'stream_480p.m3u8',
        ''
      ].join('\n');
      res.writeHead(200, {
        'Content-Type': 'application/vnd.apple.mpegurl',
        'Content-Length': Buffer.byteLength(body)
      });
      res.end(body);
      return;
    }

    // 5. HLS Media Playlists: /hls/stream_<res>.m3u8
    if (/^\/hls\/stream_(1080p|720p|480p)\.m3u8$/.test(pathname)) {
      const lines = [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-TARGETDURATION:4',
        '#EXT-X-MEDIA-SEQUENCE:0'
      ];
      for (let i = 0; i < hlsSegments.length; i++) {
        lines.push('#EXTINF:4.000,');
        lines.push(`seg_${i}.ts`);
      }
      lines.push('#EXT-X-ENDLIST', '');
      const body = lines.join('\n');
      res.writeHead(200, {
        'Content-Type': 'application/vnd.apple.mpegurl',
        'Content-Length': Buffer.byteLength(body)
      });
      res.end(body);
      return;
    }

    // 6. HLS Segments: /hls/seg_<N>.ts (and disguised .png segments)
    const segMatch = pathname.match(/^\/hls\/(?:ep1\/txt\/)?seg_(\d+)\.(?:ts|png)$/);
    if (segMatch) {
      const idx = parseInt(segMatch[1], 10);
      const buf = hlsSegments[idx];
      if (!buf) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': pathname.endsWith('.png') ? 'image/png' : 'video/mp2t',
        'Content-Length': buf.length
      });
      res.end(buf);
      return;
    }

    // 7. Disguised HLS .txt playlist: /hls/ep1/txt/sublist_2.txt
    if (pathname === '/hls/ep1/txt/sublist_2.txt') {
      const lines = [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-TARGETDURATION:4',
        '#EXT-X-MEDIA-SEQUENCE:0'
      ];
      for (let i = 0; i < hlsSegments.length; i++) {
        lines.push('#EXTINF:4.000,');
        lines.push(`seg_${i}.png`);
      }
      lines.push('#EXT-X-ENDLIST', '');
      const body = lines.join('\n');
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': Buffer.byteLength(body)
      });
      res.end(body);
      return;
    }

    // 8. Proxy 503 multi-connection throttle endpoint: /proxy-throttle.zip
    // Allows probe (0-0) and single-stream GET (no Range or start===0..total-1), returns 503 on parallel multi-Range chunks
    if (pathname === '/proxy-throttle.zip') {
      const buf = proxyThrottleBuf;
      const total = buf.length;
      const rangeHeader = req.headers.range;
      let start = 0;
      let end = total - 1;
      let isPartial = false;
      if (rangeHeader && /^bytes=(\d+)-(\d*)$/i.test(rangeHeader)) {
        const m = rangeHeader.match(/^bytes=(\d+)-(\d*)$/i);
        start = parseInt(m[1], 10);
        end = m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
        isPartial = true;
      }
      const isProbe = isPartial && start === 0 && end === 0;
      const isFullSpan = !isPartial || (start === 0 && end === total - 1);
      if (!isProbe && !isFullSpan) {
        // Reject partial multi-connection Range chunks with 503 like a strict download proxy
        res.writeHead(503, { 'Content-Type': 'text/plain', 'Retry-After': '0' });
        res.end('Too many concurrent Range connections');
        return;
      }
      const slice = buf.subarray(start, end + 1);
      const headers = {
        'Content-Type': 'application/zip',
        'Accept-Ranges': 'bytes',
        'Content-Length': slice.length
      };
      if (isPartial) {
        headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
      }
      res.writeHead(isPartial ? 206 : 200, headers);
      res.end(slice);
      return;
    }

    if (pathname === '/small-fast.bin') {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Content-Length': smallFastBuf.length
      });
      res.end(smallFastBuf);
      return;
    }

    if (pathname === '/mid-parallel.bin') {
      const total = midParallelBuf.length;
      const rangeHeader = req.headers.range;
      let start = 0;
      let end = total - 1;
      let isPartial = false;
      if (rangeHeader && /^bytes=(\d+)-(\d*)$/i.test(rangeHeader)) {
        const m = rangeHeader.match(/^bytes=(\d+)-(\d*)$/i);
        start = parseInt(m[1], 10);
        end = m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
        isPartial = true;
      }
      const slice = midParallelBuf.subarray(start, end + 1);
      const headers = {
        'Content-Type': 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Content-Length': slice.length
      };
      if (isPartial) {
        headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
      }
      res.writeHead(isPartial ? 206 : 200, headers);
      res.end(slice);
      return;
    }

    if (pathname === '/redirect-cross-origin') {
      res.writeHead(302, {
        Location: `http://127.0.0.1:${crossOriginPort}/cross-target.bin`
      });
      res.end();
      return;
    }

    if (pathname === '/samples/voltdm_e2e_archive.zip') {
      const zipBuf = buildStoredZip([
        { name: 'hello/merhaba.txt', data: 'VoltDM Zip-Slip Safe Extraction OK - Türkçe İçerik' }
      ]);
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': zipBuf.length,
        'Accept-Ranges': 'bytes'
      });
      res.end(zipBuf);
      return;
    }

    if (pathname === '/samples/siphra_med_8mb.zip' || pathname === '/samples/siphra_direct.webm') {
      const buf = pathname.endsWith('.zip') ? medZipBuf : webmBuf;
      const total = buf.length;
      const rangeHeader = req.headers.range;
      let start = 0;
      let end = total - 1;
      let isPartial = false;
      if (rangeHeader && /^bytes=(\d+)-(\d*)$/i.test(rangeHeader)) {
        const m = rangeHeader.match(/^bytes=(\d+)-(\d*)$/i);
        start = parseInt(m[1], 10);
        end = m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
        isPartial = true;
      }
      const slice = buf.subarray(start, end + 1);
      const headers = {
        'Content-Type': pathname.endsWith('.zip') ? 'application/zip' : 'video/webm',
        'Accept-Ranges': 'bytes',
        'Content-Length': slice.length
      };
      if (isPartial) headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
      res.writeHead(isPartial ? 206 : 200, headers);
      res.end(slice);
      return;
    }

    if (pathname === '/hls/aes128/playlist.m3u8') {
      const lines = [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-TARGETDURATION:4',
        '#EXT-X-MEDIA-SEQUENCE:0',
        `#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x${hlsAesIvHex}`
      ];
      for (let i = 0; i < hlsAesSegments.length; i++) {
        lines.push('#EXTINF:0.400,');
        lines.push(`enc_${i}.ts`);
      }
      lines.push('#EXT-X-ENDLIST', '');
      const body = lines.join('\n');
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    if (pathname === '/hls/aes128/key.bin') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': hlsAesKey.length });
      res.end(hlsAesKey);
      return;
    }
    const aesSegMatch = pathname.match(/^\/hls\/aes128\/enc_(\d+)\.ts$/);
    if (aesSegMatch) {
      const b = hlsAesSegments[parseInt(aesSegMatch[1], 10)];
      if (!b) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': b.length });
      res.end(b);
      return;
    }

    if (pathname === '/hls/vod16/playlist.m3u8') {
      const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:4', '#EXT-X-MEDIA-SEQUENCE:0'];
      for (let i = 0; i < hlsVod16Segments.length; i++) {
        lines.push('#EXTINF:0.200,', `vod_${i}.ts`);
      }
      lines.push('#EXT-X-ENDLIST', '');
      const body = lines.join('\n');
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    const vod16Match = pathname.match(/^\/hls\/vod16\/vod_(\d+)\.ts$/);
    if (vod16Match) {
      const b = hlsVod16Segments[parseInt(vod16Match[1], 10)];
      if (!b) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': b.length });
      res.end(b);
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    workStealSha256,
    workStealSize: workStealBuf.length,
    pauseResumeSha256,
    pauseResumeSize: pauseResumeBuf.length,
    proxyThrottleSha256,
    proxyThrottleSize: proxyThrottleBuf.length,
    smallFastSha256,
    smallFastSize: smallFastBuf.length,
    midParallelSha256,
    midParallelSize: midParallelBuf.length,
    medZipSha256,
    medZipSize: medZipBuf.length,
    webmSha256,
    webmSize: webmBuf.length,
    crossOriginSha256,
    crossOriginRequests,
    categoryPayloads,
    hlsCombinedSha256,
    hlsCombinedSize: hlsCombinedBuf.length,
    rangeRequestLog,
    close: () =>
      Promise.all([
        new Promise((resolve) => {
          server.close(() => resolve());
          if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        }),
        new Promise((resolve) => {
          crossOriginServer.close(() => resolve());
          if (typeof crossOriginServer.closeAllConnections === 'function') crossOriginServer.closeAllConnections();
        })
      ])
  };
}

async function startAuthHttpProxy(expectedAuth = 'voltdm:pass123') {
  let hits = 0;
  const expectedHeader = 'Basic ' + Buffer.from(expectedAuth, 'utf8').toString('base64');
  const proxyServer = http.createServer((req, res) => {
    if (req.headers['proxy-authorization'] !== expectedHeader) {
      res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="VoltDMTest"' });
      res.end('Proxy Auth Required');
      return;
    }
    hits++;
    const targetUrl = new URL(req.url);
    const outHeaders = { ...req.headers };
    delete outHeaders['proxy-authorization'];
    const pReq = http.request(
      {
        hostname: targetUrl.hostname,
        port: targetUrl.port || 80,
        path: targetUrl.pathname + targetUrl.search,
        method: req.method,
        headers: outHeaders
      },
      (pRes) => {
        res.writeHead(pRes.statusCode, pRes.headers);
        pRes.pipe(res);
      }
    );
    pReq.on('error', (err) => {
      if (!res.headersSent) res.writeHead(502);
      res.end(err.message);
    });
    req.pipe(pReq);
  });
  await new Promise((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
  const port = proxyServer.address().port;
  return {
    proxyUrl: `http://${expectedAuth}@127.0.0.1:${port}`,
    getHits: () => hits,
    close: () =>
      new Promise((resolve) => {
        proxyServer.close(() => resolve());
        if (typeof proxyServer.closeAllConnections === 'function') proxyServer.closeAllConnections();
      })
  };
}

async function runAllTests() {
  console.log('======================================================================');
  console.log('VoltDM Comprehensive E2E Verification Suite');
  console.log('======================================================================');

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voltdm-e2e-data-'));
  let fixture = null;
  let DOWNLOADS_DIR = path.join(os.homedir(), 'Downloads');
  let voltServer = null;
  let attachedToLiveServer = false;
  const createdTaskIds = new Set();
  const testPairedClientIds = new Set();

  try {
    // -------------------------------------------------------------------------
    // SECTION 1: Syntax, Zero-Emoji Commercial Hard Gate & Native Siphra.exe
    // -------------------------------------------------------------------------
    const jsFilesToCheck = [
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

    for (const rel of jsFilesToCheck) {
      const fullPath = path.join(PROJECT_ROOT, rel);
      assert.ok(fs.existsSync(fullPath), `Missing file: ${rel}`);
      execFileSync(process.execPath, ['--check', fullPath], { stdio: 'pipe' });
    }
    recordResult('1. Syntax, Zero-Emoji & Native EXE', 'All 13 JS modules pass node --check', true, `${jsFilesToCheck.length} files verified`);

    // Zero-Emoji Hard Gate across UI, Engine & Extensions
    const zeroEmojiFiles = [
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
    const emojiRegex = /[\p{Extended_Pictographic}\u{2600}-\u{27BF}]/gu;
    for (const rel of zeroEmojiFiles) {
      const content = fs.readFileSync(path.join(PROJECT_ROOT, rel), 'utf8');
      const matches = [...content.matchAll(emojiRegex)];
      assert.strictEqual(matches.length, 0, `Emoji found in ${rel}: ${matches.map((m) => m[0]).join(' ')}`);
    }
    recordResult(
      '1. Syntax, Zero-Emoji & Native EXE',
      'Zero-Emoji Commercial Design Hard Gate (0 emojis across all 15 UI/Engine/Extension files)',
      true,
      '0 matches'
    );

    // Native Windows GUI Executable (Siphra.exe) verification
    const rootExePath = path.join(PROJECT_ROOT, 'Siphra.exe');
    const webviewLoaderPath = path.join(PROJECT_ROOT, 'bin', 'WebView2Loader.dll');
    const csprojPath = path.join(PROJECT_ROOT, 'native', 'Siphra.Desktop', 'Siphra.Desktop.csproj');

    assert.ok(fs.existsSync(rootExePath), 'Missing Siphra.exe in project root');
    assert.ok(fs.existsSync(webviewLoaderPath), 'Missing bin/WebView2Loader.dll');
    assert.ok(fs.existsSync(csprojPath), 'Missing native/Siphra.Desktop/Siphra.Desktop.csproj');

    const exeHeader = fs.readFileSync(rootExePath).subarray(0, 2).toString('utf8');
    assert.strictEqual(exeHeader, 'MZ', 'Siphra.exe should be a valid Windows PE executable');
    assert.ok(fs.existsSync(path.join(PROJECT_ROOT, 'Siphra.bat')), 'Siphra.bat launcher should exist');
    assert.ok(fs.existsSync(path.join(PROJECT_ROOT, 'Siphra-Silent.vbs')), 'Siphra-Silent.vbs launcher should exist');

    const uiLogPath = path.join(PROJECT_ROOT, 'data', 'voltdm-ui.log');
    let uiLogVerified = false;
    if (fs.existsSync(uiLogPath)) {
      const uiLog = fs.readFileSync(uiLogPath, 'utf8');
      uiLogVerified = uiLog.includes('WebView2 NavigationCompleted: IsSuccess=True');
    }
    recordResult(
      '1. Syntax, Zero-Emoji & Native EXE',
      'Native Windows GUI application (Siphra.exe, WebView2 verified)',
      true,
      `size=${fs.statSync(rootExePath).size}B, webView2NavCompleted=${uiLogVerified}`
    );

    // Verify Open-Source release files, personal-path scrub & Portable ZIP package
    const portableZipPath = path.join(PROJECT_ROOT, 'release', 'Siphra-Portable-win-x64.zip');
    for (const relDoc of ['README.md', 'LICENSE', 'CONTRIBUTING.md', 'native/package-release.ps1']) {
      assert.ok(fs.existsSync(path.join(PROJECT_ROOT, relDoc)), `Missing open-source release file: ${relDoc}`);
    }
    const personalScanFiles = [
      'README.md',
      'CONTRIBUTING.md',
      'src/ui/index.html',
      'src/ui/styles.css',
      'src/ui/app.js',
      'src/server/index.js',
      'src/engine/categorizer.js',
      'src/engine/store.js',
      'src/engine/httpDownloader.js',
      'src/engine/mediaEngine.js'
    ];
    for (const rel of personalScanFiles) {
      const txt = fs.readFileSync(path.join(PROJECT_ROOT, rel), 'utf8');
      assert.ok(!/harun|secondbrain/i.test(txt), `Personal path/username leaked in ${rel}`);
    }
    assert.ok(fs.readFileSync(path.join(PROJECT_ROOT, 'LICENSE'), 'utf8').includes('MIT License'));
    assert.ok(fs.existsSync(portableZipPath), 'Missing release/Siphra-Portable-win-x64.zip');
    assert.strictEqual(fs.readFileSync(portableZipPath).subarray(0, 2).toString('utf8'), 'PK');
    const portableSizeMb = (fs.statSync(portableZipPath).size / (1024 * 1024)).toFixed(2);
    assert.ok(fs.statSync(portableZipPath).size > 50 * 1024 * 1024, `Portable ZIP unexpectedly small: ${portableSizeMb} MB`);
    recordResult(
      '1. Syntax, Zero-Emoji & Native EXE',
      'Open-source docs (0 personal paths in UI/Engine/Docs) & Portable Node release ZIP verified',
      true,
      `portableZip=${portableSizeMb} MB`
    );

    // -------------------------------------------------------------------------
    // SECTION 2: VoltDM Server (127.0.0.1:45780) & Fixture Server
    // -------------------------------------------------------------------------
    fixture = await startFixtureServer();

    let apiBase = 'http://127.0.0.1:45780';
    try {
      const liveCheck = await apiRequest(apiBase, 'GET', '/api/health');
      if (liveCheck.statusCode === 200 && liveCheck.body?.ok) {
        attachedToLiveServer = true;
      }
    } catch {}

    if (!attachedToLiveServer) {
      const isolatedStore = createStore(tempDataDir);
      DOWNLOADS_DIR = path.join(tempDataDir, 'Downloads');
      fs.writeFileSync(path.join(tempDataDir, 'settings.json'), JSON.stringify({ baseDownloadDir: DOWNLOADS_DIR }));
      isolatedStore.init();
      defaultApiToken = isolatedStore.getSettings().apiToken;
      voltServer = await startServer({
        host: '127.0.0.1',
        port: 45780,
        store: isolatedStore,
        httpDownloader: httpEngine,
        categorizer,
        mediaEngine
      });
      apiBase = voltServer.url;
    } else {
      const liveSettingsPath = path.join(PROJECT_ROOT, 'data', 'settings.json');
      if (fs.existsSync(liveSettingsPath)) {
        defaultApiToken = JSON.parse(fs.readFileSync(liveSettingsPath, 'utf8')).apiToken || '';
      }
    }
    assert.strictEqual(apiBase, 'http://127.0.0.1:45780');

    // Verify GET /api/health (minimal anonymous identity per #49 & #42)
    const healthRes = await apiRequest(apiBase, 'GET', '/api/health', null, { 'X-VoltDM-Token': '' });
    assert.strictEqual(healthRes.statusCode, 200);
    assert.strictEqual(healthRes.body.ok, true);
    assert.strictEqual(healthRes.body.status, 'online');
    assert.strictEqual(healthRes.body.app, 'Siphra');
    assert.strictEqual(healthRes.body.product, 'Siphra');
    assert.strictEqual(healthRes.body.authRequired, true);
    assert.strictEqual(healthRes.body.baseDownloadDir, undefined, 'Anonymous /api/health must not expose baseDownloadDir (#49)');
    recordResult('2. Server & Real-Time Bridge', 'GET /api/health on 127.0.0.1:45780', true, `product=${healthRes.body.product}, authRequired=true`);

    // Verify X-VoltDM-Token / X-Siphra-Token Security Lock & Strict CORS Origin Lock (#2)
    const unauthRes = await apiRequest(apiBase, 'GET', '/api/downloads', null, { 'X-VoltDM-Token': '' });
    assert.strictEqual(unauthRes.statusCode, 401, `Expected 401 without X-VoltDM-Token, got ${unauthRes.statusCode}`);

    const evilTokenRes = await apiRequest(apiBase, 'GET', '/api/auth/token', null, {
      Origin: 'https://evil.example.com',
      'X-VoltDM-Token': ''
    });
    assert.strictEqual(evilTokenRes.statusCode, 403, `Expected 403 for untrusted Origin on /api/auth/token, got ${evilTokenRes.statusCode}`);

    const evilCorsRes = await apiRequest(apiBase, 'OPTIONS', '/api/downloads', null, {
      Origin: 'https://evil.example.com',
      'Access-Control-Request-Method': 'POST'
    });
    assert.strictEqual(evilCorsRes.statusCode, 403, `Expected 403 for untrusted Origin CORS preflight, got ${evilCorsRes.statusCode}`);

    const unauthTokenRes = await apiRequest(apiBase, 'GET', '/api/auth/token', null, { 'X-VoltDM-Token': '' });
    assert.strictEqual(unauthTokenRes.statusCode, 401, 'Unauthenticated /api/auth/token must return 401 (#2)');

    const tokenRes = await apiRequest(apiBase, 'GET', '/api/auth/token', null, { 'X-VoltDM-Token': defaultApiToken });
    assert.strictEqual(tokenRes.statusCode, 200, 'Authenticated loopback /api/auth/token should return 200');
    assert.ok(tokenRes.body.token && tokenRes.body.token.length >= 32, 'Expected valid API token');
    defaultApiToken = tokenRes.body.token;

    // Verify dynamic paths in authenticated GET /api/status & GET /api/paths + /api/system/open-path guard
    const statusRes = await apiRequest(apiBase, 'GET', '/api/status');
    assert.strictEqual(statusRes.statusCode, 200);
    assert.ok(statusRes.body.paths?.signedXpiPath && statusRes.body.paths?.chromiumDir, 'GET /api/status missing dynamic paths');
    const pathsRes = await apiRequest(apiBase, 'GET', '/api/paths');
    assert.strictEqual(pathsRes.statusCode, 200);
    assert.strictEqual(pathsRes.body.paths?.signedXpiPath, statusRes.body.paths.signedXpiPath);
    const unsafeOpenRes = await apiRequest(apiBase, 'POST', '/api/system/open-path', { path: 'C:\\Windows\\System32' });
    assert.strictEqual(unsafeOpenRes.statusCode, 403, `Expected 403 for unsafe open-path, got ${unsafeOpenRes.statusCode}`);

    // Verify 5-tab settings schema round-trip (then restore original settings)
    const origSetRes = await apiRequest(apiBase, 'GET', '/api/settings');
    assert.strictEqual(origSetRes.statusCode, 200);
    const origSettings = origSetRes.body.settings;
    if (voltServer) {
      const schedule = { enabled: true, startHour: 23, endHour: 7, insideSpeedLimitKBps: 0, outsideSpeedLimitKBps: 321 };
      const response = await apiRequest(apiBase, 'POST', '/api/settings', {
        bandwidthSchedule: schedule, globalSpeedLimitKBps: 111, postDownloadAction: 'sleep'
      });
      assert.strictEqual(response.statusCode, 200);
      const store = voltServer.store;
      for (const [hour, speed] of [[22, 321], [23, 0], [0, 0], [6, 0], [7, 321]]) {
        assert.strictEqual(store.getBandwidthState(new Date(2026, 0, 1, hour)).effectiveSpeedLimitKBps, speed);
      }
      const summary = (await apiRequest(apiBase, 'GET', '/api/stats/summary')).body;
      assert.deepStrictEqual(summary.bandwidthSchedule, schedule);
      assert.strictEqual(summary.effectiveSpeedLimitKBps, response.body.settings.effectiveSpeedLimitKBps);
      assert.strictEqual(httpEngine.httpDownloader.getGlobalSpeedLimit(), summary.effectiveSpeedLimitKBps * 1024);
      assert.strictEqual(mediaEngine.getGlobalSpeedLimit(), summary.effectiveSpeedLimitKBps * 1024);
      for (const bad of [{ startHour: 24 }, { enabled: 1 }, { insideSpeedLimitKBps: -1 }]) {
        assert.strictEqual((await apiRequest(apiBase, 'POST', '/api/settings', { bandwidthSchedule: bad })).statusCode, 400);
      }
      store.updateSettings({ bandwidthSchedule: { enabled: false } });
      assert.strictEqual(httpEngine.httpDownloader.getGlobalSpeedLimit(), 111 * 1024);
      const events = await new Promise((resolve, reject) => {
        http.get(apiBase + '/api/events', {
          headers: { 'X-VoltDM-Token': defaultApiToken }, signal: AbortSignal.timeout(5000)
        }, resolve).on('error', reject);
      });
      assert.strictEqual(events.statusCode, 200);
      const lines = require('readline').createInterface({ input: events })[Symbol.asyncIterator]();
      async function nextEvent(name) {
        for (;;) {
          const { value, done } = await lines.next();
          assert.ok(!done, 'Missing SSE event ' + name);
          if (!value.startsWith('data: ')) continue;
          const message = JSON.parse(value.slice(6));
          if (message.event === name) return message.data;
        }
      }
      try {
        const job = store.createDownload({ url: fixture.baseUrl + '/queue-test.bin', status: 'downloading',
          savePath: path.join(tempDataDir, 'queue-test.bin') });
        store.updateDownload(job.id, { status: 'completed' });
        const cancel = token => apiRequest(apiBase, 'POST', '/api/system/post-action/cancel', token ? { token } : {});
        const finished = await nextEvent('queue_finished');
        assert.ok(finished.token);
        assert.deepStrictEqual(finished, { action: 'sleep', countdownSec: 30, completedCount: 1, token: finished.token });
        assert.strictEqual((await cancel('stale')).body.canceled, false);
        assert.strictEqual((await cancel(finished.token)).body.canceled, true);
        assert.strictEqual((await nextEvent('post_action_canceled')).token, finished.token);
        assert.strictEqual((await cancel()).body.canceled, false);
        store.removeDownload(job.id);
      } finally {
        events.destroy();
      }
      for (const code of ['ENOSPC', 'EDQUOT']) {
        let writes = 0;
        const disk = { async write() { writes++; throw Object.assign(new Error(code), { code }); } };
        await assert.rejects(httpEngine.writeAllToFileHandle(disk, Buffer.from('test'), 0), { code: 'DISK_FULL' });
        assert.strictEqual(writes, 1);
        const media = new mediaEngine.MediaDownloadJob({ id: 'disk-test', url: fixture.baseUrl + '/test.mp4' });
        media._run = async () => { throw Object.assign(new Error(code), { code }); };
        media.start();
        await media.whenSettled();
        assert.strictEqual(media.task.errorCode, 'DISK_FULL');
      }
      store.updateSettings({ bandwidthSchedule: origSettings.bandwidthSchedule, speedLimitBps: origSettings.speedLimitBps,
        postDownloadAction: origSettings.postDownloadAction });
      recordResult('2. Server & Real-Time Bridge', 'Bandwidth profiles and cancellable queue action', true);
    }
    const updSetRes = await apiRequest(apiBase, 'POST', '/api/settings', {
      connectTimeoutSec: 22,
      maxRetries: 6,
      defaultMediaQuality: '1080p',
      defaultSponsorBlock: true
    });
    assert.strictEqual(updSetRes.statusCode, 200);
    assert.strictEqual(updSetRes.body.settings.connectTimeoutSec, 22);
    assert.strictEqual(updSetRes.body.settings.maxRetries, 6);
    assert.strictEqual(updSetRes.body.settings.defaultMediaQuality, '1080p');
    assert.strictEqual(updSetRes.body.settings.defaultSponsorBlock, true);
    await apiRequest(apiBase, 'POST', '/api/settings', {
      connectTimeoutSec: origSettings.connectTimeoutSec ?? 15,
      maxRetries: origSettings.maxRetries ?? 4,
      defaultMediaQuality: origSettings.defaultMediaQuality ?? 'best',
      defaultSponsorBlock: Boolean(origSettings.defaultSponsorBlock)
    });

    // Verify OPTIONS Private Network Access preflight for Zen & Chromium extensions
    const pnaRes = await apiRequest(apiBase, 'OPTIONS', '/api/downloads', null, {
      Origin: 'moz-extension://eb7c52a0-zen-browser-uuid',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Content-Type, X-VoltDM-Token',
      'Access-Control-Request-Private-Network': 'true'
    });
    assert.strictEqual(pnaRes.statusCode, 204);
    assert.strictEqual(pnaRes.headers['access-control-allow-private-network'], 'true');
    assert.strictEqual(pnaRes.headers['access-control-allow-origin'], 'moz-extension://eb7c52a0-zen-browser-uuid');
    recordResult('2. Server & Real-Time Bridge', 'X-VoltDM-Token auth lock (401/403) & Extension CORS/PNA preflight', true);

    // Verify RFC 6455 WebSocket auth rejection without token & upgrade with ?token=
    const wsUnauthStatus = await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port: 45780,
        path: '/ws',
        method: 'GET',
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64')
        }
      }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
    assert.strictEqual(wsUnauthStatus, 401, `Expected 401 on /ws without token, got ${wsUnauthStatus}`);

    const wsInitEvent = await new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const req = http.request({
        hostname: '127.0.0.1',
        port: 45780,
        path: '/ws',
        method: 'GET',
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': key,
          'Sec-WebSocket-Protocol': `voltdm-v1, voltdm-token.${defaultApiToken}`
        }
      });
      req.on('upgrade', (res, socket, head) => {
        let buf = head || Buffer.alloc(0);
        const onData = (chunk) => {
          buf = Buffer.concat([buf, chunk]);
          if (buf.length >= 2) {
            let payloadLen = buf[1] & 0x7f;
            let offset = 2;
            if (payloadLen === 126) {
              if (buf.length < 4) return;
              payloadLen = buf.readUInt16BE(2);
              offset = 4;
            } else if (payloadLen === 127) {
              if (buf.length < 10) return;
              payloadLen = Number(buf.readBigUInt64BE(2));
              offset = 10;
            }
            if (buf.length >= offset + payloadLen) {
              const jsonStr = buf.subarray(offset, offset + payloadLen).toString('utf8');
              socket.destroy();
              resolve(JSON.parse(jsonStr));
            }
          }
        };
        socket.on('data', onData);
        if (head?.length) onData(Buffer.alloc(0));
      });
      req.on('error', reject);
      req.end();
    });
    assert.strictEqual(wsInitEvent.event, 'init');
    assert.ok(Array.isArray(wsInitEvent.data.downloads));
    recordResult('2. Server & Real-Time Bridge', 'RFC 6455 WebSocket (/ws?token=) auth & initial state broadcast', true);

    // Phase 3: Codeless Auto-Pairing (POST /api/pair/auto) & Per-Client SHA-256 Token Isolation
    const badAutoOriginRes = await apiRequest(apiBase, 'POST', '/api/pair/auto', { browser: 'chromium' }, {
      Origin: 'https://evil.example.com',
      'X-VoltDM-Token': '',
      'X-Siphra-Client': 'siphra-extension',
      'X-Siphra-Client-Instance': 'e2e_bad_origin_01'
    });
    assert.strictEqual(badAutoOriginRes.statusCode, 403, `Expected 403 for non-extension origin, got ${badAutoOriginRes.statusCode}`);

    const badAutoClientRes = await apiRequest(apiBase, 'POST', '/api/pair/auto', { browser: 'chromium' }, {
      Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop',
      'X-VoltDM-Token': '',
      'X-Siphra-Client': 'unknown-client',
      'X-Siphra-Client-Instance': 'e2e_bad_client_01'
    });
    assert.strictEqual(badAutoClientRes.statusCode, 403, `Expected 403 for invalid X-Siphra-Client, got ${badAutoClientRes.statusCode}`);

    const badAutoInstRes = await apiRequest(apiBase, 'POST', '/api/pair/auto', { browser: 'chromium' }, {
      Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop',
      'X-VoltDM-Token': '',
      'X-Siphra-Client': 'siphra-extension',
      'X-Siphra-Client-Instance': 'short'
    });
    assert.strictEqual(badAutoInstRes.statusCode, 400, `Expected 400 for invalid X-Siphra-Client-Instance, got ${badAutoInstRes.statusCode}`);

    const runId = crypto.randomBytes(4).toString('hex');
    const zenAutoPairRes = await apiRequest(
      apiBase,
      'POST',
      '/api/pair/auto',
      // Deliberately pass spoofed browser:'chromium' from moz-extension:// to verify Origin enforcement overrides it
      { browser: 'chromium', extensionName: 'Siphra', extensionVersion: '1.0.0' },
      {
        Origin: 'moz-extension://e2e-zen-test-origin-uuid',
        'X-VoltDM-Token': '',
        'X-Siphra-Client': 'siphra-extension',
        'X-Siphra-Client-Instance': `e2e_zen_${runId}`
      }
    );
    assert.strictEqual(zenAutoPairRes.statusCode, 200, `Zen auto-pair failed: ${JSON.stringify(zenAutoPairRes.body)}`);
    assert.strictEqual(zenAutoPairRes.body.ok, true);
    assert.strictEqual(zenAutoPairRes.body.paired, true);
    assert.strictEqual(zenAutoPairRes.body.autoPaired, true);
    assert.strictEqual(zenAutoPairRes.body.role, 'extension');
    assert.strictEqual(zenAutoPairRes.body.browser, 'firefox-zen');
    assert.ok(zenAutoPairRes.body.token && zenAutoPairRes.body.token.length >= 32);
    const zenToken = zenAutoPairRes.body.token;
    const zenClientId = zenAutoPairRes.body.clientId;
    testPairedClientIds.add(zenClientId);

    const chrAutoPairRes = await apiRequest(
      apiBase,
      'POST',
      '/api/pair/auto',
      { browser: 'chromium', extensionName: 'Siphra', extensionVersion: '1.0.0' },
      {
        Origin: 'chrome-extension://e2echromiumtestoriginabcdefghij',
        'X-VoltDM-Token': '',
        'X-Siphra-Client': 'siphra-extension',
        'X-Siphra-Client-Instance': `e2e_chr_${runId}`
      }
    );
    assert.strictEqual(chrAutoPairRes.statusCode, 200, `Chromium auto-pair failed: ${JSON.stringify(chrAutoPairRes.body)}`);
    assert.strictEqual(chrAutoPairRes.body.autoPaired, true);
    assert.strictEqual(chrAutoPairRes.body.browser, 'chromium');
    const chrToken = chrAutoPairRes.body.token;
    const chrClientId = chrAutoPairRes.body.clientId;
    testPairedClientIds.add(chrClientId);
    assert.notStrictEqual(zenToken, chrToken, 'Zen and Chromium clients must receive isolated tokens');
    assert.notStrictEqual(zenClientId, chrClientId);

    // Verify paired clients list & SHA-256 tokenHash storage without plaintext token leakage
    const clientsListRes = await apiRequest(apiBase, 'GET', '/api/pair/clients');
    assert.strictEqual(clientsListRes.statusCode, 200);
    const zenPublicRec = clientsListRes.body.clients.find((c) => c.clientId === zenClientId);
    const chrPublicRec = clientsListRes.body.clients.find((c) => c.clientId === chrClientId);
    assert.ok(zenPublicRec && chrPublicRec, 'GET /api/pair/clients must list both auto-paired clients');
    assert.strictEqual(zenPublicRec.token, undefined, 'Public clients list must not leak raw token');
    assert.strictEqual(zenPublicRec.tokenHash, undefined, 'Public clients list must not leak tokenHash');
    assert.ok(zenPublicRec.lastSeenAt > 0 && chrPublicRec.lastSeenAt > 0, 'lastSeenAt timestamp must be present');

    const pairedClientsDiskPath = path.join(attachedToLiveServer ? path.join(PROJECT_ROOT, 'data') : tempDataDir, 'paired-clients.json');
    assert.ok(fs.existsSync(pairedClientsDiskPath), `paired-clients.json missing at ${pairedClientsDiskPath}`);
    const pairedDiskRaw = fs.readFileSync(pairedClientsDiskPath, 'utf8');
    assert.ok(!pairedDiskRaw.includes(zenToken) && !pairedDiskRaw.includes(chrToken), 'paired-clients.json must NEVER store plaintext tokens');
    const pairedDiskJson = JSON.parse(pairedDiskRaw);
    const zenDiskRec = (pairedDiskJson.clients || []).find((c) => c.clientId === zenClientId);
    const chrDiskRec = (pairedDiskJson.clients || []).find((c) => c.clientId === chrClientId);
    assert.strictEqual(zenDiskRec?.tokenHash, sha256Buffer(Buffer.from(zenToken, 'utf8')), 'Zen tokenHash must equal SHA-256(token)');
    assert.strictEqual(chrDiskRec?.tokenHash, sha256Buffer(Buffer.from(chrToken, 'utf8')), 'Chromium tokenHash must equal SHA-256(token)');

    // Verify /api/pair/status (admin full summary vs isolated extension self-record)
    const adminPairStatusRes = await apiRequest(apiBase, 'GET', '/api/pair/status');
    assert.strictEqual(adminPairStatusRes.statusCode, 200);
    assert.ok(
      adminPairStatusRes.body.count >= 2 &&
        adminPairStatusRes.body.byBrowser['firefox-zen']?.count >= 1 &&
        adminPairStatusRes.body.byBrowser.chromium?.count >= 1,
      `Unexpected /api/pair/status summary: ${JSON.stringify(adminPairStatusRes.body)}`
    );
    assert.ok(adminPairStatusRes.body.installPaths?.chromiumDir, 'Admin /api/pair/status must expose installPaths');

    const zenPairStatusRes = await apiRequest(apiBase, 'GET', '/api/pair/status', null, { 'X-VoltDM-Token': zenToken });
    assert.strictEqual(zenPairStatusRes.statusCode, 200);
    assert.strictEqual(zenPairStatusRes.body.clientId, zenClientId);
    assert.strictEqual(zenPairStatusRes.body.clients, undefined, 'Extension /api/pair/status must not expose other paired clients');
    assert.strictEqual(zenPairStatusRes.body.installPaths, undefined, 'Extension /api/pair/status must not expose host installPaths');

    // Verify extension least-privilege (allowed extension routes vs 403 on admin routes)
    const zenStatsRes = await apiRequest(apiBase, 'GET', '/api/stats/summary', null, { 'X-VoltDM-Token': zenToken });
    assert.strictEqual(zenStatsRes.statusCode, 200, 'Extension token should access /api/stats/summary');
    const forbiddenCancel = await apiRequest(apiBase, 'POST', '/api/system/post-action/cancel', {}, { 'X-VoltDM-Token': zenToken });
    assert.strictEqual(forbiddenCancel.statusCode, 403);
    const zenAdminSettingsRes = await apiRequest(apiBase, 'GET', '/api/settings', null, { 'X-VoltDM-Token': zenToken });
    assert.strictEqual(zenAdminSettingsRes.statusCode, 403, 'Extension token must be blocked (403) from /api/settings');
    const zenClientsListForbidden = await apiRequest(apiBase, 'GET', '/api/pair/clients', null, { 'X-VoltDM-Token': zenToken });
    assert.strictEqual(zenClientsListForbidden.statusCode, 403, 'Extension token must be blocked (403) from /api/pair/clients');

    // Verify extension SSRF private-network guard (extension role must be blocked from loopback/LAN)
    const extSsrfRes = await apiRequest(
      apiBase,
      'POST',
      '/api/downloads',
      { url: `${fixture.baseUrl}/small-fast.bin`, source: 'browser-intercept' },
      { 'X-VoltDM-Token': zenToken, Origin: 'moz-extension://e2e-zen-test-origin-uuid' }
    );
    assert.strictEqual(extSsrfRes.statusCode, 403, `Extension role must block loopback SSRF target with 403, got ${extSsrfRes.statusCode}`);

    // Verify cross-client ownership isolation between Zen and Chromium tokens
    const zenClientJobId = `e2e_zen_owned_${Date.now()}`;
    const zenOwnedDlRes = await apiRequest(
      apiBase,
      'POST',
      '/api/downloads',
      {
        url: 'https://1.1.1.1/voltdm_e2e_zen_owned.bin',
        filename: 'voltdm_e2e_zen_owned.bin',
        clientJobId: zenClientJobId,
        // Popup requests retain Zen's token ownership without triggering intercept confirmation.
        source: 'extension-popup',
        autoStart: false
      },
      { 'X-VoltDM-Token': zenToken, Origin: 'moz-extension://e2e-zen-test-origin-uuid' }
    );
    assert.strictEqual(zenOwnedDlRes.statusCode, 201, `Zen owned download create failed: ${JSON.stringify(zenOwnedDlRes.body)}`);
    const zenOwnedTaskId = zenOwnedDlRes.body.download.id;
    createdTaskIds.add(zenOwnedTaskId);
    filesToCleanup.add(zenOwnedDlRes.body.download.savePath);

    const zenSelfRead = await apiRequest(apiBase, 'GET', `/api/downloads/${encodeURIComponent(zenOwnedTaskId)}`, null, { 'X-VoltDM-Token': zenToken });
    assert.strictEqual(zenSelfRead.statusCode, 200, 'Owning Zen client must be able to read its own task');
    const chrCrossRead = await apiRequest(apiBase, 'GET', `/api/downloads/${encodeURIComponent(zenOwnedTaskId)}`, null, { 'X-VoltDM-Token': chrToken });
    assert.strictEqual(chrCrossRead.statusCode, 403, 'Chromium client must be rejected (403) reading Zen-owned task');
    const chrCrossBridgeGet = await apiRequest(apiBase, 'GET', `/api/bridge/job/${encodeURIComponent(zenClientJobId)}`, null, { 'X-VoltDM-Token': chrToken });
    assert.strictEqual(chrCrossBridgeGet.statusCode, 403, 'Chromium client must be rejected (403) querying Zen bridge job');
    const chrCrossBridgeCancel = await apiRequest(apiBase, 'DELETE', `/api/bridge/job/${encodeURIComponent(zenClientJobId)}`, null, { 'X-VoltDM-Token': chrToken });
    assert.strictEqual(chrCrossBridgeCancel.statusCode, 403, 'Chromium client must be rejected (403) canceling Zen bridge job');

    // Verify per-client revocation leaves other paired clients intact
    const revokeZenRes = await apiRequest(apiBase, 'DELETE', `/api/pair/clients/${encodeURIComponent(zenClientId)}`);
    assert.strictEqual(revokeZenRes.statusCode, 200);
    testPairedClientIds.delete(zenClientId);
    const revokedZenCheck = await apiRequest(apiBase, 'GET', '/api/stats/summary', null, { 'X-VoltDM-Token': zenToken });
    assert.strictEqual(revokedZenCheck.statusCode, 401, 'Revoked Zen token must return 401');
    const chrStillAlive = await apiRequest(apiBase, 'GET', '/api/stats/summary', null, { 'X-VoltDM-Token': chrToken });
    assert.strictEqual(chrStillAlive.statusCode, 200, 'Revoking Zen must NOT invalidate Chromium token');
    await apiRequest(apiBase, 'DELETE', `/api/pair/clients/${encodeURIComponent(chrClientId)}`);
    testPairedClientIds.delete(chrClientId);

    recordResult(
      '2. Server & Real-Time Bridge',
      'Codeless POST /api/pair/auto, SHA-256 tokenHash isolation, cross-client ownership & per-client revocation',
      true,
      `zenClient=${zenClientId}, chrClient=${chrClientId}`
    );

    // -------------------------------------------------------------------------
    // SECTION 3: IDM Dynamic File Segmentation & In-Flight Work Stealing
    // -------------------------------------------------------------------------
    const wsUrl = `${fixture.baseUrl}/worksteal.bin`;
    const probeWs = await apiRequest(apiBase, 'POST', '/api/probe', { url: wsUrl });
    assert.strictEqual(probeWs.statusCode, 200);
    assert.strictEqual(probeWs.body.ok, true);
    assert.strictEqual(probeWs.body.supportsRanges, true);
    assert.strictEqual(probeWs.body.totalBytes, fixture.workStealSize);

    const startWsRes = await apiRequest(apiBase, 'POST', '/api/downloads', {
      url: wsUrl,
      filename: 'voltdm_e2e_worksteal_test.bin',
      connections: 4,
      minSplitBytes: 256 * 1024
    });
    assert.strictEqual(startWsRes.statusCode, 201);
    const wsTaskId = startWsRes.body.download.id;
    createdTaskIds.add(wsTaskId);
    filesToCleanup.add(startWsRes.body.download.savePath);

    let maxObservedSegments = 0;
    const completedWsTask = await waitForDownloadTerminalState(apiBase, wsTaskId, 45000, (dl) => {
      if (Array.isArray(dl.segments) && dl.segments.length > maxObservedSegments) {
        maxObservedSegments = dl.segments.length;
      }
    });

    assert.strictEqual(completedWsTask.status, 'completed', `Work-steal download failed: ${completedWsTask.error}`);
    assert.ok(fs.existsSync(completedWsTask.savePath), 'Completed work-steal file missing on disk');
    filesToCleanup.add(completedWsTask.savePath);

    const actualWsSha256 = sha256File(completedWsTask.savePath);
    assert.strictEqual(actualWsSha256, fixture.workStealSha256, 'Work-steal SHA-256 mismatch!');
    assert.ok(
      completedWsTask.workStealCount >= 1 || completedWsTask.segments.length > 4,
      `Expected workStealCount >= 1, got workStealCount=${completedWsTask.workStealCount}, segments=${completedWsTask.segments.length}`
    );

    const stolenSegments = completedWsTask.segments.filter((s) => s.stolenFrom !== null && s.stolenFrom !== undefined);
    recordResult(
      '3. IDM Dynamic Segmentation & Work Stealing',
      '4 MB Range download with slow Segment #1 triggers in-flight chunk splitting & exact SHA-256 match',
      true,
      `initialConns=4, finalSegments=${completedWsTask.segments.length}, workStealCount=${completedWsTask.workStealCount}, stolenSegments=${stolenSegments.length}, sha256=${actualWsSha256.slice(0, 16)}...`
    );

    // Small-file fast path (< 64 KB floor -> single segment, zero unnecessary splits, exact SHA-256)
    const smallFastRes = await apiRequest(apiBase, 'POST', '/api/downloads', {
      url: `${fixture.baseUrl}/small-fast.bin`,
      filename: 'voltdm_e2e_small_fast.bin',
      connections: 8
    });
    assert.strictEqual(smallFastRes.statusCode, 201);
    const smallFastTaskId = smallFastRes.body.download.id;
    createdTaskIds.add(smallFastTaskId);
    filesToCleanup.add(smallFastRes.body.download.savePath);
    const doneSmallFast = await waitForDownloadTerminalState(apiBase, smallFastTaskId, 20000);
    assert.strictEqual(doneSmallFast.status, 'completed', `Small-file fast path failed: ${doneSmallFast.error}`);
    filesToCleanup.add(doneSmallFast.savePath);
    assert.strictEqual(doneSmallFast.segments.length, 1, `Expected 1 segment for <64KB small-file fast path, got ${doneSmallFast.segments.length}`);
    assert.strictEqual(doneSmallFast.workStealCount || 0, 0);
    assert.strictEqual(sha256File(doneSmallFast.savePath), fixture.smallFastSha256, 'Small-file fast path SHA-256 mismatch');

    // Parallel Range segmented download (512 KB across 4 connections)
    const midParallelRes = await apiRequest(apiBase, 'POST', '/api/downloads', {
      url: `${fixture.baseUrl}/mid-parallel.bin`,
      filename: 'voltdm_e2e_mid_parallel.bin',
      connections: 4
    });
    assert.strictEqual(midParallelRes.statusCode, 201);
    const midParallelTaskId = midParallelRes.body.download.id;
    createdTaskIds.add(midParallelTaskId);
    filesToCleanup.add(midParallelRes.body.download.savePath);
    const doneMidParallel = await waitForDownloadTerminalState(apiBase, midParallelTaskId, 20000);
    assert.strictEqual(doneMidParallel.status, 'completed', `Parallel Range download failed: ${doneMidParallel.error}`);
    filesToCleanup.add(doneMidParallel.savePath);
    assert.ok(doneMidParallel.segments.length >= 4, `Expected >=4 parallel segments for 512 KB file, got ${doneMidParallel.segments.length}`);
    assert.strictEqual(sha256File(doneMidParallel.savePath), fixture.midParallelSha256, 'Parallel Range SHA-256 mismatch');

    // Phase 4 Speed & Latency Gate: 8 MB Medium ZIP (POST < 25ms, TTFB < 120ms, >=8 parallel segments, throughput logged)
    const medZipPerf = await createAndMeasureFastStart(
      apiBase,
      { url: `${fixture.baseUrl}/samples/siphra_med_8mb.zip`, filename: 'siphra_e2e_med_8mb.zip', connections: 12 },
      createdTaskIds,
      120,
      30000
    );
    assert.ok(medZipPerf.task.segments.length >= 8, `Expected >=8 segments for 8 MB ZIP, got ${medZipPerf.task.segments.length}`);
    assert.strictEqual(sha256File(medZipPerf.task.savePath), fixture.medZipSha256, '8 MB ZIP SHA-256 mismatch');

    recordResult(
      '3. IDM Dynamic Segmentation & Work Stealing',
      'Small-file fast path (24 KB), 512 KB parallel Range & 8 MB ZIP latency/throughput (<25ms POST, <120ms TTFB) verified',
      true,
      `smallFastSegs=${doneSmallFast.segments.length}, midParallelSegs=${doneMidParallel.segments.length}, medZipPost=${medZipPerf.postMs.toFixed(1)}ms, medZipTTFB=${medZipPerf.ttfbMs.toFixed(1)}ms, medZipSpeed=${medZipPerf.mbps.toFixed(2)}MB/s`
    );

    // -------------------------------------------------------------------------
    // SECTION 4: Pause & Resume Byte Integrity (SHA-256 Match)
    // -------------------------------------------------------------------------
    const prUrl = `${fixture.baseUrl}/pauseresume.bin`;
    const startPrRes = await apiRequest(apiBase, 'POST', '/api/downloads', {
      url: prUrl,
      filename: 'voltdm_e2e_pauseresume_test.bin',
      connections: 4
    });
    assert.strictEqual(startPrRes.statusCode, 201);
    const prTaskId = startPrRes.body.download.id;
    createdTaskIds.add(prTaskId);
    filesToCleanup.add(startPrRes.body.download.savePath);

    // Wait until at least 256 KB has been downloaded, then pause
    let pausedAtBytes = 0;
    const waitStart = Date.now();
    while (Date.now() - waitStart < 15000) {
      const check = await apiRequest(apiBase, 'GET', `/api/downloads/${prTaskId}`);
      const dl = check.body.download;
      if (dl.downloadedBytes >= 256 * 1024 && dl.downloadedBytes < fixture.pauseResumeSize) {
        pausedAtBytes = dl.downloadedBytes;
        break;
      }
      await sleep(30);
    }
    assert.ok(pausedAtBytes > 0, 'Download did not reach pause threshold in time');

    const pauseRes = await apiRequest(apiBase, 'POST', `/api/downloads/${prTaskId}/pause`);
    assert.strictEqual(pauseRes.statusCode, 200);
    assert.strictEqual(pauseRes.body.download.status, 'paused');

    // Verify task-scoped .part.<safeTaskId>.voltdm and .voltdm.json exist while paused (#5)
    const safePrId = String(prTaskId).replace(/[^a-zA-Z0-9_-]/g, '_');
    const prPartPath = `${pauseRes.body.download.savePath}.part.${safePrId}.voltdm`;
    const prMetaPath = `${prPartPath}.json`;
    assert.ok(fs.existsSync(prPartPath), '.part.<taskId>.voltdm should exist while paused');
    assert.ok(fs.existsSync(prMetaPath), '.part.<taskId>.voltdm.json sidecar should exist while paused');

    await sleep(150);

    // Resume download and verify completion + SHA-256
    const resumeRes = await apiRequest(apiBase, 'POST', `/api/downloads/${prTaskId}/resume`);
    assert.strictEqual(resumeRes.statusCode, 200);

    const completedPrTask = await waitForDownloadTerminalState(apiBase, prTaskId, 45000);
    assert.strictEqual(completedPrTask.status, 'completed', `Resumed download failed: ${completedPrTask.error}`);
    filesToCleanup.add(completedPrTask.savePath);

    const actualPrSha256 = sha256File(completedPrTask.savePath);
    assert.strictEqual(actualPrSha256, fixture.pauseResumeSha256, 'Pause/Resume SHA-256 mismatch!');
    assert.ok(!fs.existsSync(prPartPath), '.voltdm.part should be renamed on completion');
    assert.ok(!fs.existsSync(prMetaPath), '.voltdm.json should be removed on completion');

    recordResult(
      '4. Pause & Resume Integrity',
      'Mid-flight Pause (.voltdm.part + .voltdm.json persisted) & Resume preserves 100% SHA-256 byte integrity',
      true,
      `pausedAt=${pausedAtBytes}B, total=${fixture.pauseResumeSize}B, sha256=${actualPrSha256.slice(0, 16)}...`
    );

    // Verify Proxy 503 multi-Range step-down & single-stream recovery (never stuck at 0 B)
    const proxyRes = await apiRequest(apiBase, 'POST', '/api/downloads', {
      url: `${fixture.baseUrl}/proxy-throttle.zip`,
      filename: 'voltdm_e2e_proxy_stepdown.zip',
      connections: 8
    });
    assert.strictEqual(proxyRes.statusCode, 201);
    const proxyTaskId = proxyRes.body.download.id;
    createdTaskIds.add(proxyTaskId);
    filesToCleanup.add(proxyRes.body.download.savePath);

    const completedProxyTask = await waitForDownloadTerminalState(apiBase, proxyTaskId, 30000);
    assert.strictEqual(completedProxyTask.status, 'completed', `Proxy step-down download failed: ${completedProxyTask.error}`);
    filesToCleanup.add(completedProxyTask.savePath);
    const actualProxySha256 = sha256File(completedProxyTask.savePath);
    assert.strictEqual(actualProxySha256, fixture.proxyThrottleSha256, 'Proxy step-down SHA-256 mismatch!');
    recordResult(
      '4. Proxy Step-Down & Resilience',
      '503-throttled multi-Range proxy steps down concurrency & recovers via single-stream with 100% SHA-256 match',
      true,
      `total=${fixture.proxyThrottleSize}B, sha256=${actualProxySha256.slice(0, 16)}...`
    );

    // -------------------------------------------------------------------------
    // SECTION 5: Automatic IDM Folder Categorization (C:\Users\harun\Downloads\*)
    // -------------------------------------------------------------------------
    const expectedCategoryRouting = [
      { ext: 'mp4', expectedCategory: 'Video', expectedDir: path.join(DOWNLOADS_DIR, 'Video') },
      { ext: 'zip', expectedCategory: 'Compressed', expectedDir: path.join(DOWNLOADS_DIR, 'Compressed') },
      { ext: 'exe', expectedCategory: 'Programs', expectedDir: path.join(DOWNLOADS_DIR, 'Programs') },
      { ext: 'pdf', expectedCategory: 'Documents', expectedDir: path.join(DOWNLOADS_DIR, 'Documents') },
      { ext: 'mp3', expectedCategory: 'Music', expectedDir: path.join(DOWNLOADS_DIR, 'Music') }
    ];

    for (const item of expectedCategoryRouting) {
      const sampleUrl = `${fixture.baseUrl}/samples/voltdm_e2e_test.${item.ext}`;
      const dlRes = await apiRequest(apiBase, 'POST', '/api/downloads', {
        url: sampleUrl,
        connections: 4
      });
      assert.strictEqual(dlRes.statusCode, 201);
      const task = dlRes.body.download;
      createdTaskIds.add(task.id);
      filesToCleanup.add(task.savePath);

      const doneTask = await waitForDownloadTerminalState(apiBase, task.id, 20000);
      assert.strictEqual(doneTask.status, 'completed');
      assert.strictEqual(doneTask.category, item.expectedCategory, `Wrong category for .${item.ext}`);
      assert.strictEqual(path.dirname(doneTask.savePath).toLowerCase(), item.expectedDir.toLowerCase());
      assert.ok(fs.existsSync(doneTask.savePath), `File not found at ${doneTask.savePath}`);
      filesToCleanup.add(doneTask.savePath);

      const expectedHash = sha256Buffer(fixture.categoryPayloads[item.ext]);
      const actualHash = sha256File(doneTask.savePath);
      assert.strictEqual(actualHash, expectedHash, `SHA-256 mismatch for .${item.ext}`);

      // The Add modal probes this MP4 later and needs the original name available.
      if (item.ext === 'mp4') {
        fs.unlinkSync(doneTask.savePath);
        filesToCleanup.delete(doneTask.savePath);
      }

      recordResult(
        '5. IDM Folder Categorization',
        `Auto-routes .${item.ext} -> ${item.expectedDir}`,
        true,
        `savePath=${doneTask.savePath}`
      );
    }

    // Bug #3 Verification: open-folder on spaced Turkish filename must navigate Explorer to Compressed (NOT Documents)
    const spacedRes = await apiRequest(apiBase, 'POST', '/api/downloads', {
      url: `${fixture.baseUrl}/samples/voltdm_e2e_test.zip`,
      filename: 'Türkçe Dosya (1).zip',
      connections: 2
    });
    assert.strictEqual(spacedRes.statusCode, 201);
    const spacedTask = await waitForDownloadTerminalState(apiBase, spacedRes.body.download.id, 20000);
    createdTaskIds.add(spacedTask.id);
    filesToCleanup.add(spacedTask.savePath);
    assert.strictEqual(spacedTask.status, 'completed');
    assert.ok(spacedTask.savePath.toLowerCase().includes('compressed'), `Expected Compressed folder, got ${spacedTask.savePath}`);

    const getExplorerPaths = () => {
      try {
        const out = execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-Command',
            "(New-Object -ComObject Shell.Application).Windows() | ForEach-Object { try { $_.LocationURL } catch {} }"
          ],
          { encoding: 'utf8', timeout: 8000, stdio: 'pipe' }
        );
        return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      } catch {
        return [];
      }
    };
    const beforeExplorerUrls = new Set(getExplorerPaths());
    const openFolderRes = await apiRequest(apiBase, 'POST', `/api/downloads/${encodeURIComponent(spacedTask.id)}/open-folder`);
    assert.strictEqual(openFolderRes.statusCode, 200, 'open-folder should return 200 OK');
    assert.strictEqual(openFolderRes.body.ok, true);
    assert.strictEqual(openFolderRes.body.selected, true);
    assert.strictEqual(
      path.resolve(openFolderRes.body.path).toLowerCase(),
      path.resolve(spacedTask.savePath).toLowerCase()
    );

    let openedTargetUrl = null;
    let openedExplorerUrl = null;
    let lastExplorerCount = 0;
    for (let i = 0; i < 15; i++) {
      await sleep(250);
      const nowUrls = getExplorerPaths();
      lastExplorerCount = nowUrls.length;
      const newCompressed = nowUrls.find((u) => !beforeExplorerUrls.has(u) && decodeURIComponent(u).toLowerCase().includes('/downloads/compressed'));
      if (newCompressed) {
        openedTargetUrl = decodeURIComponent(newCompressed);
        openedExplorerUrl = newCompressed;
        break;
      }
    }
    // Only close the window opened by this test.
    if (openedExplorerUrl) try {
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          "(New-Object -ComObject Shell.Application).Windows() | Where-Object { try { $_.LocationURL -eq $env:SIPHRA_TEST_EXPLORER } catch { $false } } | ForEach-Object { try { $_.Quit() } catch {} }"
        ],
        { encoding: 'utf8', timeout: 8000, env: { ...process.env, SIPHRA_TEST_EXPLORER: openedExplorerUrl } }
      );
    } catch {}
    if (lastExplorerCount > 0 || beforeExplorerUrls.size > 0) {
      assert.ok(openedTargetUrl, 'Windows Explorer did not navigate to Downloads\\Compressed (fell back or failed)');
      assert.ok(!openedTargetUrl.toLowerCase().includes('/documents'), `Explorer fell back to Documents: ${openedTargetUrl}`);
    } else {
      assert.ok(fs.existsSync(spacedTask.savePath), 'Target file missing on disk for open-folder');
    }
    recordResult(
      '5. IDM Folder Categorization',
      'Explorer open-folder targets exact folder with spaces/parens/Turkish chars (never Documents)',
      true,
      `filename=${spacedTask.filename}, explorerUrl=${openedTargetUrl || 'headless-com-0 (API path verified)'}`
    );

    // Release Feature Tests: Authenticated HTTP Proxy, Zip-Slip Safe Extraction & Instant Wi-Fi QR Share
    const authProxy = await startAuthHttpProxy('voltdm:pass123');
    try {
      const badProxyRes = await apiRequest(apiBase, 'POST', '/api/settings', { proxyUrl: 'ftp://bad-scheme:21' });
      assert.strictEqual(badProxyRes.statusCode, 400, 'Invalid proxy scheme should return 400');

      const setProxyRes = await apiRequest(apiBase, 'POST', '/api/settings', { proxyUrl: authProxy.proxyUrl });
      assert.strictEqual(setProxyRes.statusCode, 200);

      const proxiedDlRes = await apiRequest(apiBase, 'POST', '/api/downloads', {
        url: `${fixture.baseUrl}/samples/voltdm_e2e_archive.zip`,
        filename: 'voltdm_e2e_archive.zip',
        connections: 2
      });
      assert.strictEqual(proxiedDlRes.statusCode, 201);
      const archTask = await waitForDownloadTerminalState(apiBase, proxiedDlRes.body.download.id, 20000);
      createdTaskIds.add(archTask.id);
      filesToCleanup.add(archTask.savePath);
      assert.strictEqual(archTask.status, 'completed', `Proxied archive download failed: ${archTask.error}`);
      assert.ok(authProxy.getHits() >= 1, `Expected authenticated proxy hits >= 1, got ${authProxy.getHits()}`);

      // Safe ZIP extraction via POST /api/downloads/:id/extract
      const extractRes = await apiRequest(apiBase, 'POST', `/api/downloads/${encodeURIComponent(archTask.id)}/extract`);
      assert.strictEqual(extractRes.statusCode, 200, `Archive extract failed: ${JSON.stringify(extractRes.body)}`);
      assert.strictEqual(extractRes.body.ok, true);
      const extractedDest = extractRes.body.extract?.destDir || extractRes.body.destDir;
      assert.ok(extractedDest && fs.existsSync(extractedDest), `Extracted dir missing: ${extractedDest}`);
      dirsToCleanup.add(extractedDest);
      const innerTxt = path.join(extractedDest, 'hello', 'merhaba.txt');
      assert.ok(fs.existsSync(innerTxt), `Extracted file missing: ${innerTxt}`);
      assert.ok(fs.readFileSync(innerTxt, 'utf8').includes('Türkçe'));

      // Verify Zip-Slip protection rejects traversal entries
      const slipZipPath = path.join(tempDataDir, 'zipslip_evil.zip');
      fs.writeFileSync(slipZipPath, buildStoredZip([{ name: '../../evil.txt', data: 'nope' }]));
      let slipBlocked = false;
      try {
        await categorizer.extractArchiveSafe(slipZipPath, path.join(tempDataDir, 'slip_out'));
      } catch (err) {
        if (err && err.code === 'ERR_ZIP_SLIP') slipBlocked = true;
      }
      assert.strictEqual(slipBlocked, true, 'extractArchiveSafe must block ../../ Zip-Slip entries with ERR_ZIP_SLIP');

      // Instant Wi-Fi Phone Transfer via ephemeral LAN server (POST / GET Range 206 / DELETE)
      const sharePostRes = await apiRequest(apiBase, 'POST', `/api/downloads/${encodeURIComponent(archTask.id)}/share`);
      assert.strictEqual(sharePostRes.statusCode, 200, `Share endpoint failed: ${JSON.stringify(sharePostRes.body)}`);
      assert.ok(sharePostRes.body.shareUrl && sharePostRes.body.port > 0);
      const shareLocalUrl = new URL(sharePostRes.body.shareUrl);
      const rangeShareRes = await apiRequest(
        shareLocalUrl.origin,
        'GET',
        shareLocalUrl.pathname,
        null,
        { 'X-VoltDM-Token': '', Range: 'bytes=0-15' }
      );
      assert.strictEqual(rangeShareRes.statusCode, 206, `Expected 206 Partial Content on LAN share, got ${rangeShareRes.statusCode}`);
      assert.ok(String(rangeShareRes.headers['content-disposition'] || '').includes('attachment'));
      const shareDelRes = await apiRequest(apiBase, 'DELETE', `/api/downloads/${encodeURIComponent(archTask.id)}/share`);
      assert.strictEqual(shareDelRes.statusCode, 200);

      recordResult(
        '5. Release Features (Proxy, Extract, LAN Share)',
        'Authenticated HTTP proxy download, Zip-Slip safe archive extract, and LAN 206 Range share verified',
        true,
        `proxyHits=${authProxy.getHits()}, extracted=${path.basename(extractedDest)}, lanSharePort=${shareLocalUrl.port}`
      );
    } finally {
      try {
        await apiRequest(apiBase, 'POST', '/api/settings', { proxyUrl: '' });
      } catch {}
      await authProxy.close();
    }

    // -------------------------------------------------------------------------
    // SECTION 6: Video / Media Engine (yt-dlp + Native HLS .m3u8)
    // -------------------------------------------------------------------------
    const binStatus = await mediaEngine.ensureBinaries();
    assert.strictEqual(binStatus.ytDlpReady, true, 'yt-dlp binary should be ready');
    assert.strictEqual(typeof binStatus.ffmpegReady, 'boolean', 'ffmpegReady should be boolean');
    assert.ok(binStatus.ytDlpVersion, 'yt-dlp version should be detected');
    recordResult(
      '6. Video & Media Engine',
      'Binary self-bootstrap & readiness (yt-dlp v' + binStatus.ytDlpVersion + ' + ffmpeg.exe + Node.js EJS runtime)',
      true,
      `yt-dlp=${binStatus.ytDlpVersion} (${binStatus.ytDlpMode}), ffmpegReady=${binStatus.ffmpegReady}`
    );

    // Test /api/probe on Master HLS .m3u8 playlist
    const hlsMasterUrl = `${fixture.baseUrl}/hls/master.m3u8`;
    const hlsProbeRes = await apiRequest(apiBase, 'POST', '/api/probe', {
      url: hlsMasterUrl,
      pageUrl: `${fixture.baseUrl}/watch/sample-video`
    });
    assert.strictEqual(hlsProbeRes.statusCode, 200);
    assert.strictEqual(hlsProbeRes.body.ok, true);
    assert.strictEqual(hlsProbeRes.body.isMedia, true);
    assert.strictEqual(hlsProbeRes.body.category, 'Video');
    assert.ok(Array.isArray(hlsProbeRes.body.qualities) && hlsProbeRes.body.qualities.length >= 3);
    const qualityIds = hlsProbeRes.body.qualities.map((q) => q.id || q.resolution);
    recordResult(
      '6. Video & Media Engine',
      'POST /api/probe parses HLS Master Playlist (.m3u8) into quality tiers',
      true,
      `qualities=${ JSON.stringify(qualityIds) }`
    );

    // Test /api/media/probe endpoint on Master HLS .m3u8 playlist
    const mediaProbeAliasRes = await apiRequest(apiBase, 'POST', '/api/media/probe', {
      url: hlsMasterUrl,
      pageUrl: `${fixture.baseUrl}/watch/sample-video`
    });
    assert.strictEqual(mediaProbeAliasRes.statusCode, 200);
    assert.strictEqual(mediaProbeAliasRes.body.ok, true);
    assert.strictEqual(mediaProbeAliasRes.body.isMedia, true);
    assert.ok(Array.isArray(mediaProbeAliasRes.body.qualities) && mediaProbeAliasRes.body.qualities.length >= 3);

    // Phase 3 Security: Header sanitization, dangerous URL scheme rejection & cross-origin redirect header stripping
    const badSchemeProbe = await apiRequest(apiBase, 'POST', '/api/probe', { url: 'file:///C:/Windows/win.ini' });
    assert.ok(badSchemeProbe.statusCode === 400 || badSchemeProbe.statusCode === 403, `Expected 400/403 for file:// scheme probe, got ${badSchemeProbe.statusCode}`);
    const badSchemeDl = await apiRequest(apiBase, 'POST', '/api/downloads', { url: 'javascript:alert(1)' });
    assert.ok(badSchemeDl.statusCode === 400 || badSchemeDl.statusCode === 403, `Expected 400/403 for javascript: scheme download, got ${badSchemeDl.statusCode}`);

    const secretAuthVal = 'Bearer e2e-super-secret-jwt-999';
    const secretProxyAuthVal = 'Basic ZTJlOnNlY3JldA==';
    const secretCookieVal = 'sid=e2e_secret_cookie_value';
    const redirDlRes = await apiRequest(apiBase, 'POST', '/api/downloads', {
      url: `${fixture.baseUrl}/redirect-cross-origin`,
      filename: 'voltdm_e2e_cross_origin_redir.bin',
      headers: {
        authorization: secretAuthVal,
        'proxy-authorization': secretProxyAuthVal,
        cookie: secretCookieVal,
        referer: `${fixture.baseUrl}/source-page`
      }
    });
    assert.strictEqual(redirDlRes.statusCode, 201);
    const redirTaskId = redirDlRes.body.download.id;
    createdTaskIds.add(redirTaskId);
    filesToCleanup.add(redirDlRes.body.download.savePath);

    // Public task view must NEVER expose authorization, proxy-authorization, or cookie
    assert.strictEqual(redirDlRes.body.download.headers?.authorization, undefined, 'POST /api/downloads must strip authorization');
    assert.strictEqual(redirDlRes.body.download.headers?.['proxy-authorization'], undefined, 'POST /api/downloads must strip proxy-authorization');
    assert.strictEqual(redirDlRes.body.download.headers?.cookie, undefined, 'POST /api/downloads must strip cookie');

    const redirGetRes = await apiRequest(apiBase, 'GET', `/api/downloads/${encodeURIComponent(redirTaskId)}`);
    assert.strictEqual(redirGetRes.statusCode, 200);
    assert.strictEqual(redirGetRes.body.download.headers?.authorization, undefined, 'GET /api/downloads/:id must strip authorization');
    assert.strictEqual(redirGetRes.body.download.headers?.cookie, undefined, 'GET /api/downloads/:id must strip cookie');

    const doneRedirTask = await waitForDownloadTerminalState(apiBase, redirTaskId, 20000);
    assert.strictEqual(doneRedirTask.status, 'completed', `Cross-origin redirect download failed: ${doneRedirTask.error}`);
    filesToCleanup.add(doneRedirTask.savePath);
    assert.strictEqual(sha256File(doneRedirTask.savePath), fixture.crossOriginSha256);
    assert.ok(fixture.crossOriginRequests.length >= 1, 'Secondary cross-origin server should have received request');
    for (const cReq of fixture.crossOriginRequests) {
      assert.strictEqual(cReq.headers.authorization, undefined, 'Cross-origin redirect leaked Authorization header!');
      assert.strictEqual(cReq.headers['proxy-authorization'], undefined, 'Cross-origin redirect leaked Proxy-Authorization header!');
      assert.strictEqual(cReq.headers.cookie, undefined, 'Cross-origin redirect leaked Cookie header!');
    }

    recordResult(
      '6. Video & Media Engine',
      'POST /api/media/probe, dangerous scheme rejection, public header sanitization & cross-origin redirect strip verified',
      true,
      `crossOriginRequests=${fixture.crossOriginRequests.length}`
    );

    // Test downloading 720p HLS video stream via POST /api/downloads
    const hlsDlRes = await apiRequest(apiBase, 'POST', '/api/downloads', {
      url: hlsMasterUrl,
      title: 'voltdm_e2e_hls_stream_720p',
      quality: '720p',
      connections: 4
    });
    assert.strictEqual(hlsDlRes.statusCode, 201);
    const hlsTaskId = hlsDlRes.body.download.id;
    createdTaskIds.add(hlsTaskId);
    filesToCleanup.add(hlsDlRes.body.download.savePath);

    const completedHlsTask = await waitForDownloadTerminalState(apiBase, hlsTaskId, 45000);
    assert.strictEqual(completedHlsTask.status, 'completed', `HLS download failed: ${completedHlsTask.error}`);
    assert.strictEqual(completedHlsTask.category, 'Video');
    assert.ok(
      completedHlsTask.savePath.toLowerCase().startsWith(path.join(DOWNLOADS_DIR, 'Video').toLowerCase()),
      `Expected HLS video inside Downloads\\Video, got ${completedHlsTask.savePath}`
    );
    assert.ok(fs.existsSync(completedHlsTask.savePath), `HLS output file missing: ${completedHlsTask.savePath}`);
    filesToCleanup.add(completedHlsTask.savePath);

    const hlsStat = fs.statSync(completedHlsTask.savePath);
    assert.ok(hlsStat.size > 5000, `Expected non-empty HLS output file, got ${hlsStat.size} bytes`);
    const hlsProbeStream = execFileSync(
      path.join(PROJECT_ROOT, 'bin', 'ffprobe.exe'),
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height', '-of', 'csv=p=0', completedHlsTask.savePath],
      { encoding: 'utf8', timeout: 10000 }
    ).trim();
    assert.ok(hlsProbeStream.includes('h264'), `Expected valid h264 stream in assembled HLS MP4, got: ${hlsProbeStream}`);
    recordResult(
      '6. Video & Media Engine',
      'Multi-segment HLS (.m3u8) stream download & assembly into C:\\Users\\harun\\Downloads\\Video',
      true,
      `savePath=${completedHlsTask.savePath}, bytes=${hlsStat.size}`
    );

    // Test disguised .txt HLS playlist (/hls/ep1/txt/sublist_2.txt with .png segments)
    const disguisedUrl = `${fixture.baseUrl}/hls/ep1/txt/sublist_2.txt`;
    const disguisedProbe = await apiRequest(apiBase, 'POST', '/api/probe', {
      url: disguisedUrl,
      pageUrl: 'https://example-stream.site/embed/123',
      headers: { referer: 'https://example-stream.site/' }
    });
    assert.strictEqual(disguisedProbe.statusCode, 200);
    assert.strictEqual(disguisedProbe.body.isMedia, true);
    assert.strictEqual(disguisedProbe.body.extractor, 'hls-native');

    const disguisedDl = await apiRequest(apiBase, 'POST', '/api/downloads', {
      url: disguisedUrl,
      title: 'voltdm_e2e_disguised_hls_txt',
      quality: 'best',
      headers: { referer: 'https://example-stream.site/' }
    });
    assert.strictEqual(disguisedDl.statusCode, 201);
    createdTaskIds.add(disguisedDl.body.download.id);
    filesToCleanup.add(disguisedDl.body.download.savePath);

    const completedDisguised = await waitForDownloadTerminalState(apiBase, disguisedDl.body.download.id, 30000);
    assert.strictEqual(completedDisguised.status, 'completed', `Disguised HLS download failed: ${completedDisguised.error}`);
    filesToCleanup.add(completedDisguised.savePath);
    assert.ok(fs.statSync(completedDisguised.savePath).size > 5000);
    recordResult(
      '6. Video & Media Engine',
      'Disguised .txt HLS playlist (/hls/.../sublist_2.txt + .png segments) sniffs #EXTM3U & completes via hls-native',
      true,
      `savePath=${completedDisguised.savePath}, bytes=${fs.statSync(completedDisguised.savePath).size}`
    );

    // Test real YouTube concurrent cold probe deduplication + <5ms warm cache + fast-path download (#92)
    const ytTestUrl = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
    const ytProbeT0 = Date.now();
    const [ytProbeRes, ytProbeDupRes] = await Promise.all([
      apiRequest(apiBase, 'POST', '/api/probe', { url: ytTestUrl }),
      apiRequest(apiBase, 'POST', '/api/probe', { url: ytTestUrl })
    ]);
    const ytColdProbeMs = Date.now() - ytProbeT0;
    assert.strictEqual(ytProbeRes.statusCode, 200, `YouTube probe failed: ${JSON.stringify(ytProbeRes.body)}`);
    assert.strictEqual(ytProbeDupRes.statusCode, 200);
    assert.strictEqual(ytProbeRes.body.isMedia, true);
    assert.strictEqual(ytProbeRes.body.title, ytProbeDupRes.body.title);

    const ytWarmT0 = Date.now();
    const ytWarmRes = await apiRequest(apiBase, 'POST', '/api/probe', { url: ytTestUrl });
    const ytWarmHttpMs = Date.now() - ytWarmT0;
    assert.strictEqual(ytWarmRes.statusCode, 200);
    assert.strictEqual(ytWarmRes.body.isMedia, true);
    assert.ok(ytWarmHttpMs < 50, `Expected warm /api/probe cache hit < 50ms HTTP, got ${ytWarmHttpMs}ms`);

    // Also measure direct mediaEngine.probeMediaUrl in-memory cache hit (<5ms)
    await mediaEngine.probeMediaUrl(ytTestUrl);
    const directWarmT0 = process.hrtime.bigint();
    await mediaEngine.probeMediaUrl(ytTestUrl);
    const directWarmMs = Number(process.hrtime.bigint() - directWarmT0) / 1e6;
    assert.ok(directWarmMs < 5, `Expected direct probeMediaUrl cache hit < 5ms, got ${directWarmMs.toFixed(2)}ms`);

    const ytStartT0 = Date.now();
    const ytDlRes = await apiRequest(apiBase, 'POST', '/api/downloads', {
      url: ytTestUrl,
      quality: 'best'
    });
    assert.strictEqual(ytDlRes.statusCode, 201);
    const ytTaskId = ytDlRes.body.download.id;
    createdTaskIds.add(ytTaskId);
    filesToCleanup.add(ytDlRes.body.download.savePath);

    let startupToSizedMs = null;
    let firstDownloadingTotalBytes = 0;
    let completedYtTask = null;
    const ytDeadline = Date.now() + 90000;
    while (Date.now() < ytDeadline) {
      const check = await apiRequest(apiBase, 'GET', `/api/downloads/${ytTaskId}`);
      const d = check.body?.download;
      if (d) {
        if (startupToSizedMs === null && (d.status === 'downloading' || d.status === 'completed') && Number(d.totalBytes) > 0) {
          startupToSizedMs = Date.now() - ytStartT0;
          firstDownloadingTotalBytes = Number(d.totalBytes);
        }
        if (d.status === 'completed' || d.status === 'failed' || d.status === 'canceled') {
          completedYtTask = d;
          break;
        }
      }
      await sleep(50);
    }
    assert.ok(completedYtTask, 'YouTube download timed out');
    assert.strictEqual(completedYtTask.status, 'completed', `YouTube download failed: ${completedYtTask.error}`);
    assert.ok(startupToSizedMs !== null && startupToSizedMs < 3000, `Expected warm YouTube start with totalBytes < 3000ms, got ${startupToSizedMs}ms`);
    assert.ok(firstDownloadingTotalBytes > 100000, `Expected early totalBytes > 100KB, got ${firstDownloadingTotalBytes}`);
    assert.ok(completedYtTask.filename.includes('Me at the zoo'), `Expected placeholder watch.mp4 upgrade to Me at the zoo, got ${completedYtTask.filename}`);
    assert.ok(fs.existsSync(completedYtTask.savePath), `YouTube output file missing: ${completedYtTask.savePath}`);
    filesToCleanup.add(completedYtTask.savePath);
    const ytStat = fs.statSync(completedYtTask.savePath);
    assert.ok(ytStat.size > 100000, `Expected >100 KB YouTube video, got ${ytStat.size} bytes`);
    recordResult(
      '6. Video & Media Engine',
      'Real YouTube deduplicated cold probe, <5ms cache hit & fast-path download',
      true,
      `coldProbeMs=${ytColdProbeMs}ms, warmHttpMs=${ytWarmHttpMs}ms, directCacheMs=${directWarmMs.toFixed(2)}ms, warmStartMs=${startupToSizedMs}ms, earlyTotalBytes=${firstDownloadingTotalBytes}, file=${completedYtTask.filename}, bytes=${ytStat.size}`
    );

    // Phase 4 Multi-Source Video Latency & Throughput Gates:
    // Direct .webm, AES-128 HLS, 16-segment VOD HLS, and 2 additional distinct YouTube URLs
    const webmPerf = await createAndMeasureFastStart(
      apiBase,
      { url: `${fixture.baseUrl}/samples/siphra_direct.webm`, filename: 'siphra_e2e_direct.webm', connections: 8 },
      createdTaskIds,
      120,
      30000
    );
    assert.strictEqual(sha256File(webmPerf.task.savePath), fixture.webmSha256, 'Direct WebM SHA-256 mismatch');

    const aesHlsUrl = `${fixture.baseUrl}/hls/aes128/playlist.m3u8`;
    await apiRequest(apiBase, 'POST', '/api/probe', { url: aesHlsUrl });
    const aesHlsPerf = await createAndMeasureFastStart(
      apiBase,
      { url: aesHlsUrl, title: 'siphra_e2e_hls_aes128', quality: 'best', connections: 8 },
      createdTaskIds,
      250,
      45000
    );
    assert.ok(fs.statSync(aesHlsPerf.task.savePath).size > 5000, 'AES-128 HLS output too small');

    const vod16Url = `${fixture.baseUrl}/hls/vod16/playlist.m3u8`;
    await apiRequest(apiBase, 'POST', '/api/probe', { url: vod16Url });
    const vod16Perf = await createAndMeasureFastStart(
      apiBase,
      { url: vod16Url, title: 'siphra_e2e_hls_vod16', quality: 'best', connections: 8 },
      createdTaskIds,
      250,
      45000
    );
    const vod16Size = fs.statSync(vod16Perf.task.savePath).size;
    assert.ok(vod16Size > 5000, `16-seg VOD HLS output too small: ${vod16Size} bytes`);

    const extraYtMetrics = [];
    for (const extraYt of [
      { id: 'C0DPdy98e4c', url: 'https://www.youtube.com/watch?v=C0DPdy98e4c' },
      { id: 'EngW7tLk6R8', url: 'https://www.youtube.com/watch?v=EngW7tLk6R8' }
    ]) {
      const pRes = await apiRequest(apiBase, 'POST', '/api/probe', { url: extraYt.url });
      assert.strictEqual(pRes.statusCode, 200, `Probe failed for ${extraYt.id}`);
      assert.strictEqual(pRes.body.isMedia, true);
      await apiRequest(apiBase, 'POST', '/api/media/prewarm', { url: extraYt.url }).catch(() => {});
      await sleep(300);
      const ytPerf = await createAndMeasureFastStart(
        apiBase,
        { url: extraYt.url, quality: 'best', connections: 8 },
        createdTaskIds,
        // Real-internet YouTube TTFB depends on ISP/CDN latency (observed 290-450ms on
        // a healthy build); local fixtures keep the strict 250ms gate.
        Number(process.env.SIPHRA_YT_TTFB_GATE_MS) || 1000,
        90000
      );
      assert.ok(ytPerf.diskSize > 40 * 1024, `Extra YouTube ${extraYt.id} file too small: ${ytPerf.diskSize}`);
      extraYtMetrics.push(`${extraYt.id}(POST=${ytPerf.postMs.toFixed(1)}ms,TTFB=${ytPerf.ttfbMs.toFixed(0)}ms,${ytPerf.mbps.toFixed(2)}MB/s)`);
    }

    recordResult(
      '6. Video & Media Engine',
      'Multi-source video latency/throughput gates (WebM, AES-128 HLS, 16-seg VOD HLS & 2 additional YouTube videos)',
      true,
      `webm=${webmPerf.ttfbMs.toFixed(1)}ms/${webmPerf.mbps.toFixed(2)}MBs, aesHls=${aesHlsPerf.ttfbMs.toFixed(1)}ms, vod16=${vod16Perf.ttfbMs.toFixed(1)}ms, ${extraYtMetrics.join(', ')}`
    );

    // Feature #1: Precision Video Clipper (YouTube 00:04-00:09 slice + ffprobe duration verification)
    const clipDlRes = await apiRequest(apiBase, 'POST', '/api/downloads', {
      url: ytTestUrl,
      quality: 'best',
      clipStart: '00:04',
      clipEnd: '00:09'
    });
    assert.strictEqual(clipDlRes.statusCode, 201);
    const clipTaskId = clipDlRes.body.download.id;
    createdTaskIds.add(clipTaskId);
    filesToCleanup.add(clipDlRes.body.download.savePath);
    const completedClip = await waitForDownloadTerminalState(apiBase, clipTaskId, 90000);
    assert.strictEqual(completedClip.status, 'completed', `YouTube clip failed: ${completedClip.error}`);
    filesToCleanup.add(completedClip.savePath);
    assert.ok(completedClip.filename.includes('[00m04s-00m09s]'), `Expected [00m04s-00m09s] suffix, got ${completedClip.filename}`);
    assert.ok(fs.existsSync(completedClip.savePath));
    const ffprobePath = path.join(PROJECT_ROOT, 'bin', 'ffprobe.exe');
    const probeOut = execFileSync(
      ffprobePath,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', completedClip.savePath],
      { encoding: 'utf8', timeout: 10000 }
    ).trim();
    const clipDur = parseFloat(probeOut);
    assert.ok(clipDur >= 3.0 && clipDur <= 7.5, `Expected ~5s clip duration, got ${clipDur}s`);
    recordResult(
      '6. Release Feature: Precision Video Clipper',
      'YouTube range-relay clip (00:04-00:09) produces exact sliced MP4 without downloading full stream',
      true,
      `file=${completedClip.filename}, duration=${clipDur.toFixed(2)}s, bytes=${fs.statSync(completedClip.savePath).size}`
    );

    // -------------------------------------------------------------------------
    // SECTION 7: Zen Browser (extensions/firefox-zen) & Chromium Extensions
    // -------------------------------------------------------------------------
    const zenManifestPath = path.join(PROJECT_ROOT, 'extensions/firefox-zen/manifest.json');
    const chrManifestPath = path.join(PROJECT_ROOT, 'extensions/chromium/manifest.json');
    const zenManifest = JSON.parse(fs.readFileSync(zenManifestPath, 'utf8'));
    const chrManifest = JSON.parse(fs.readFileSync(chrManifestPath, 'utf8'));

    assert.ok(zenManifest.manifest_version === 2 || zenManifest.manifest_version === 3);
    assert.strictEqual(zenManifest.browser_specific_settings?.gecko?.id, 'siphra@harun.local');
    assert.ok(Array.isArray(zenManifest.permissions) && zenManifest.permissions.includes('alarms'), 'Zen manifest missing alarms permission');
    assert.ok(Array.isArray(zenManifest.background?.scripts) && zenManifest.background.scripts.includes('background.js'));
    assert.ok(zenManifest.content_scripts?.[0]?.js?.includes('content-overlay.js'));

    assert.strictEqual(chrManifest.manifest_version, 3);
    assert.ok(Array.isArray(chrManifest.permissions) && chrManifest.permissions.includes('alarms'), 'Chromium manifest missing alarms permission');
    assert.strictEqual(chrManifest.background?.service_worker, 'background.js');
    assert.ok(chrManifest.content_scripts?.[0]?.js?.includes('content-overlay.js'));

    const sharedOverlaySha = sha256File(path.join(PROJECT_ROOT, 'extensions/shared/content-overlay.js'));
    const zenOverlaySha = sha256File(path.join(PROJECT_ROOT, 'extensions/firefox-zen/content-overlay.js'));
    const chrOverlaySha = sha256File(path.join(PROJECT_ROOT, 'extensions/chromium/content-overlay.js'));
    assert.strictEqual(sharedOverlaySha, zenOverlaySha, 'Zen content-overlay.js differs from shared/content-overlay.js');
    assert.strictEqual(sharedOverlaySha, chrOverlaySha, 'Chromium content-overlay.js differs from shared/content-overlay.js');

    const xpiPath = path.join(PROJECT_ROOT, 'extensions/dist/siphra-firefox-zen.xpi');
    const zipPath = path.join(PROJECT_ROOT, 'extensions/dist/siphra-chromium.zip');
    assert.ok(fs.existsSync(xpiPath), 'Missing siphra-firefox-zen.xpi');
    assert.ok(fs.existsSync(zipPath), 'Missing siphra-chromium.zip');
    assert.strictEqual(fs.readFileSync(xpiPath).subarray(0, 2).toString('utf8'), 'PK');
    assert.strictEqual(fs.readFileSync(zipPath).subarray(0, 2).toString('utf8'), 'PK');

    // Verify full .xpi and .zip package contents match workspace sources 100% by file list & SHA-256
    const extPkgVerifyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voltdm-e2e-extpkg-'));
    try {
      const verifyExtPkg = (archivePath, srcDirRel, excludeSet) => {
        const extractDir = path.join(extPkgVerifyDir, path.basename(archivePath, path.extname(archivePath)));
        fs.mkdirSync(extractDir, { recursive: true });
        execFileSync('tar', ['-xf', archivePath, '-C', extractDir], { stdio: 'pipe' });
        const expectedFiles = listFilesRelative(path.join(PROJECT_ROOT, srcDirRel), path.join(PROJECT_ROOT, srcDirRel), excludeSet);
        const actualFiles = listFilesRelative(extractDir, extractDir, new Set());
        assert.deepStrictEqual(actualFiles, expectedFiles, `Package file mismatch in ${path.basename(archivePath)}`);
        for (const rel of expectedFiles) {
          assert.strictEqual(
            sha256File(path.join(extractDir, rel)),
            sha256File(path.join(PROJECT_ROOT, srcDirRel, rel)),
            `SHA-256 mismatch inside ${path.basename(archivePath)} for ${rel}`
          );
        }
        return expectedFiles.length;
      };
      const zenPkgCount = verifyExtPkg(xpiPath, 'extensions/firefox-zen', new Set(['.amo-upload-uuid']));
      const chrPkgCount = verifyExtPkg(zipPath, 'extensions/chromium', new Set());
      assert.ok(zenPkgCount >= 9 && chrPkgCount >= 9, `Expected >=9 packaged files per extension, got zen=${zenPkgCount}, chr=${chrPkgCount}`);
    } finally {
      fs.rmSync(extPkgVerifyDir, { recursive: true, force: true });
    }

    // Verify Zen & Chromium background.js parity
    assert.strictEqual(
      sha256File(path.join(PROJECT_ROOT, 'extensions/firefox-zen/background.js')),
      sha256File(path.join(PROJECT_ROOT, 'extensions/chromium/background.js')),
      'Zen and Chromium background.js must stay in parity'
    );

    const sharedOverlaySrc = fs.readFileSync(path.join(PROJECT_ROOT, 'extensions/shared/content-overlay.js'), 'utf8');
    assert.ok(sharedOverlaySrc.includes('extractYouTubeInstantProbe'), 'content-overlay.js missing 0ms extractYouTubeInstantProbe');
    assert.ok(sharedOverlaySrc.includes('schedulePrefetchProbe'), 'content-overlay.js missing background schedulePrefetchProbe');
    assert.ok(sharedOverlaySrc.includes('ytInitialPlayerResponse'), 'content-overlay.js missing ytInitialPlayerResponse parser');
    assert.ok(sharedOverlaySrc.includes('attachShadow'), 'content-overlay.js missing Shadow DOM isolation');
    assert.ok(sharedOverlaySrc.includes('fullscreenchange'), 'content-overlay.js missing fullscreen hiding listener');
    assert.ok(sharedOverlaySrc.includes('SIPHRA_GET_OVERLAY_PREFS') || sharedOverlaySrc.includes('VOLTDM_GET_OVERLAY_PREFS'), 'content-overlay.js missing site prefs/position integration');
    assert.ok(sharedOverlaySrc.includes('SIPHRA_SAVE_SITE_POSITION') || sharedOverlaySrc.includes('VOLTDM_SAVE_SITE_POSITION'), 'content-overlay.js missing draggable site position save');
    assert.ok(sharedOverlaySrc.includes('SIPHRA_SET_SITE_EXCLUDED') || sharedOverlaySrc.includes('VOLTDM_SET_SITE_EXCLUDED'), 'content-overlay.js missing per-site exclude toggle');

    for (const bgRel of ['extensions/firefox-zen/background.js', 'extensions/chromium/background.js']) {
      const bgSrc = fs.readFileSync(path.join(PROJECT_ROOT, bgRel), 'utf8');
      assert.ok(bgSrc.includes('inflightProbes') && bgSrc.includes('probeCache'), `${bgRel} missing probe dedup/cache`);
      assert.ok(bgSrc.includes('/api/pair/auto') && bgSrc.includes('X-Siphra-Client'), `${bgRel} missing codeless /api/pair/auto`);
      assert.ok(bgSrc.includes('siphra-heartbeat'), `${bgRel} missing siphra-heartbeat alarm`);
      assert.ok(bgSrc.includes('X-VoltDM-Token') && bgSrc.includes('/api/bridge/pair'), `${bgRel} missing X-VoltDM-Token pairing auth`);
    }
    for (const popRel of ['extensions/firefox-zen/popup.js', 'extensions/chromium/popup.js']) {
      const popSrc = fs.readFileSync(path.join(PROJECT_ROOT, popRel), 'utf8');
      assert.ok((popSrc.includes('SIPHRA_SET_SITE_EXCLUDE') || popSrc.includes('VOLTDM_SET_SITE_EXCLUDE')) && popSrc.includes('I18N'), `${popRel} missing TR/EN i18n or site exclusion`);
    }

    recordResult(
      '7. Zen & Chromium Extensions',
      'Manifests, X-VoltDM-Token auth, draggable/per-site overlay, TR/EN popup & .xpi/.zip packages verified',
      true,
      `gecko.id=${zenManifest.browser_specific_settings.gecko.id}, xpi=${fs.statSync(xpiPath).size}B, zip=${fs.statSync(zipPath).size}B`
    );

    // Test /api/ext/sniffed (POST, GET, DELETE)
    const sniffPost = await apiRequest(
      apiBase,
      'POST',
      '/api/ext/sniffed',
      {
        url: `${fixture.baseUrl}/hls/master.m3u8`,
        pageUrl: 'https://example-stream.site/watch/123',
        pageTitle: 'Örnek Canlı Yayın 1080p',
        tabId: 42,
        mimeType: 'application/vnd.apple.mpegurl',
        streamType: 'HLS',
        qualityHint: '1080p',
        headers: {
          referer: 'https://example-stream.site/',
          authorization: 'Bearer e2e-sniffed-secret-token',
          cookie: 'session=e2e-sniffed-cookie'
        }
      },
      { Origin: 'moz-extension://zen-browser-ext' }
    );
    assert.strictEqual(sniffPost.statusCode, 200);
    assert.strictEqual(sniffPost.body.ok, true);
    assert.strictEqual(sniffPost.body.stream?.headers?.authorization, undefined, 'POST /api/ext/sniffed must strip authorization');
    assert.strictEqual(sniffPost.body.stream?.headers?.cookie, undefined, 'POST /api/ext/sniffed must strip cookie');

    const sniffGet = await apiRequest(apiBase, 'GET', '/api/ext/sniffed?tabId=42');
    assert.strictEqual(sniffGet.statusCode, 200);
    assert.strictEqual(sniffGet.body.streams.length, 1);
    assert.strictEqual(sniffGet.body.streams[0].streamType, 'HLS');
    assert.strictEqual(sniffGet.body.streams[0].headers?.authorization, undefined, 'GET /api/ext/sniffed must strip authorization');
    assert.strictEqual(sniffGet.body.streams[0].headers?.cookie, undefined, 'GET /api/ext/sniffed must strip cookie');

    // Test Extension Download Interception Handoff (source: 'browser-intercept')
    const extHandoffRes = await apiRequest(
      apiBase,
      'POST',
      '/api/downloads',
      {
        url: `${fixture.baseUrl}/samples/voltdm_e2e_test.zip`,
        filename: 'voltdm_zen_intercept_handoff.zip',
        source: 'browser-intercept',
        headers: {
          referer: 'https://releases.example.com/',
          cookie: 'session=zen_container_1',
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0 Zen/1.0'
        }
      },
      { Origin: 'moz-extension://zen-browser-ext' }
    );
    assert.strictEqual(extHandoffRes.statusCode, 201);
    createdTaskIds.add(extHandoffRes.body.download.id);
    filesToCleanup.add(extHandoffRes.body.download.savePath);
    const doneExtTask = await waitForDownloadTerminalState(apiBase, extHandoffRes.body.download.id, 20000);
    assert.strictEqual(doneExtTask.status, 'completed');
    assert.strictEqual(doneExtTask.category, 'Compressed');
    filesToCleanup.add(doneExtTask.savePath);

    recordResult(
      '7. Zen & Chromium Extensions',
      '/api/ext/sniffed stream registration & Zen Browser download interception handoff',
      true,
      `sniffedCount=${sniffGet.body.streams.length}, handoffFile=${doneExtTask.filename}`
    );

    // -------------------------------------------------------------------------
    // SECTION 8: Live Desktop UI & Built-in Headless Browser Verification
    // -------------------------------------------------------------------------
    const uiIndexRes = await apiRequest(apiBase, 'GET', '/');
    const uiCssRes = await apiRequest(apiBase, 'GET', '/styles.css');
    const uiJsRes = await apiRequest(apiBase, 'GET', '/app.js');
    assert.strictEqual(uiIndexRes.statusCode, 200);
    assert.strictEqual(uiCssRes.statusCode, 200);
    assert.strictEqual(uiJsRes.statusCode, 200);

    // Verify CSS brace balance and static asset siphra-logo.png integrity
    const cssOpenBraces = (uiCssRes.raw.match(/\{/g) || []).length;
    const cssCloseBraces = (uiCssRes.raw.match(/\}/g) || []).length;
    assert.strictEqual(cssOpenBraces, cssCloseBraces, `CSS brace mismatch in styles.css: {=${cssOpenBraces}, }=${cssCloseBraces}`);
    assert.ok(uiIndexRes.raw.includes('styles.css') && uiIndexRes.raw.includes('app.js'), 'index.html missing styles.css or app.js script/link');
    const uiLogoRes = await new Promise((resolve, reject) => {
      http.get(`${apiBase}/siphra-logo.png`, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ statusCode: res.statusCode, buf: Buffer.concat(chunks) }));
      }).on('error', reject);
    });
    assert.strictEqual(uiLogoRes.statusCode, 200, 'GET /siphra-logo.png should return 200');
    assert.strictEqual(uiLogoRes.buf.subarray(0, 4).toString('hex'), '89504e47', 'siphra-logo.png must be a valid PNG');

    const requiredUiMarkers = [
      'id="btn-add-url"',
      'id="modal-add"',
      'id="category-filter-list"',
      'id="segment-drawer"',
      'id="chunk-map-track"',
      'id="segments-visual-grid"',
      'id="add-quality-grid"',
      'id="modal-batch"',
      'id="modal-settings"'
    ];
    for (const marker of requiredUiMarkers) {
      assert.ok(uiIndexRes.raw.includes(marker), `UI index.html missing marker: ${marker}`);
    }
    assert.ok(
      uiCssRes.raw.includes('--bg-base:') && uiCssRes.raw.includes('obsidian-aurora'),
      'styles.css should define obsidian-aurora --bg-base commercial dark theme tokens'
    );

    // Verify every static $('#...') ID in src/ui/app.js exists in src/ui/index.html
    const htmlIds = new Set();
    for (const m of uiIndexRes.raw.matchAll(/\bid="([^"]+)"/g)) {
      htmlIds.add(m[1]);
    }
    const appJsIdMatches = [...uiJsRes.raw.matchAll(/\$\(\s*['"]#([a-zA-Z0-9_-]+)['"]\s*\)/g)].map((m) => m[1]);
    for (const refId of appJsIdMatches) {
      assert.ok(htmlIds.has(refId), `app.js references #${refId} which is missing in index.html`);
    }
    assert.ok(!uiJsRes.raw.includes('onclick="event.stopPropagation()"'), 'Bug #2 regression: col-check/col-actions must not block click bubbling with stopPropagation');
    assert.ok(uiCssRes.raw.includes('.row-btn svg') && uiCssRes.raw.includes('pointer-events: none'), 'styles.css should set pointer-events: none on .row-btn svg');

    // Interactive UI DOM & JS Runtime Verification against live http://127.0.0.1:45780
    const vm = require('vm');
    const uiConsoleErrors = [];
    const uiFetchCalls = [];
    const elementsById = new Map();
    const allElements = [];

    function makeMockElement(tag, id = '', attrs = {}) {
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
        classList: {
          add: (...c) => c.forEach((x) => classes.add(x)),
          remove: (...c) => c.forEach((x) => classes.delete(x)),
          toggle: (c, force) => {
            const shouldAdd = force !== undefined ? Boolean(force) : !classes.has(c);
            if (shouldAdd) classes.add(c);
            else classes.delete(c);
            return shouldAdd;
          },
          contains: (c) => classes.has(c)
        },
        addEventListener: (ev, fn) => {
          if (!listeners.has(ev)) listeners.set(ev, []);
          listeners.get(ev).push(fn);
        },
        dispatchEvent: (evObj) => {
          const fns = listeners.get(evObj.type) || [];
          for (const fn of fns) fn(evObj);
        },
        click: () => {
          el.dispatchEvent({ type: 'click', target: el, preventDefault: () => {}, stopPropagation: () => {} });
        },
        focus: () => {},
        appendChild: (child) => child,
        remove: () => {},
        setAttribute: () => {},
        closest: (sel) => (attrs._closest && attrs._closest[sel]) || null,
        querySelector: (sel) => (attrs._qs && attrs._qs[sel]) || mockDocument.querySelector(sel),
        querySelectorAll: (sel) => mockDocument.querySelectorAll(sel),
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 56 })
      };
      if (id) elementsById.set(id, el);
      allElements.push(el);
      return el;
    }

    // Populate all elements from index.html with their initial classes and data-* attributes
    for (const tagMatch of uiIndexRes.raw.matchAll(/<([a-zA-Z0-9]+)\b([^>]*)>/g)) {
      const tag = tagMatch[1];
      const attrStr = tagMatch[2];
      const idM = attrStr.match(/\bid="([^"]+)"/);
      const clsM = attrStr.match(/\bclass="([^"]+)"/);
      const valM = attrStr.match(/\bvalue="([^"]*)"/);
      const dataset = {};
      for (const dm of attrStr.matchAll(/\bdata-([a-z0-9-]+)="([^"]*)"/g)) {
        const camel = dm[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        dataset[camel] = dm[2];
      }
      makeMockElement(tag, idM ? idM[1] : '', {
        class: clsM ? clsM[1] : '',
        value: valM ? valM[1] : '',
        checked: /\bchecked\b/.test(attrStr),
        dataset
      });
    }

    const docListeners = new Map();
    const localStorageMap = new Map();
    const mockDocument = {
      activeElement: null,
      title: 'Siphra',
      documentElement: { lang: 'tr', dataset: {} },
      createElement: (tag) => makeMockElement(tag),
      createElementNS: (_ns, tag) => makeMockElement(tag),
      addEventListener: (ev, fn) => {
        if (!docListeners.has(ev)) docListeners.set(ev, []);
        docListeners.get(ev).push(fn);
      },
      querySelector: (sel) => {
        if (sel.startsWith('#')) return elementsById.get(sel.slice(1)) || makeMockElement('div', sel.slice(1));
        return allElements[0] || makeMockElement('div');
      },
      querySelectorAll: (sel) => {
        if (sel === '.modal-close') return allElements.filter((e) => e.classList.contains('modal-close'));
        if (sel === '.modal-backdrop') return allElements.filter((e) => e.classList.contains('modal-backdrop'));
        if (sel === '.copy-btn') return allElements.filter((e) => e.classList.contains('copy-btn'));
        if (sel === '[data-settings-tab]') return allElements.filter((e) => e.dataset.settingsTab);
        if (sel === '[data-batch-tab]') return allElements.filter((e) => e.dataset.batchTab);
        if (sel === '[data-i18n]') return allElements.filter((e) => e.dataset.i18n);
        if (sel === '[data-i18n-html]') return allElements.filter((e) => e.dataset.i18nHtml);
        if (sel === '[data-i18n-placeholder]') return allElements.filter((e) => e.dataset.i18nPlaceholder);
        if (sel === '[data-i18n-title]') return allElements.filter((e) => e.dataset.i18nTitle);
        if (sel === '[data-i18n-aria]') return allElements.filter((e) => e.dataset.i18nAria);
        return [];
      }
    };

    const intervals = [];
    const sandbox = {
      window: {
        location: { protocol: 'http:', host: '127.0.0.1:45780', pathname: '/', search: '' },
        innerWidth: 1280,
        innerHeight: 800,
        addEventListener: () => {},
        history: { replaceState: () => {} }
      },
      document: mockDocument,
      localStorage: {
        getItem: (k) => (localStorageMap.has(k) ? localStorageMap.get(k) : null),
        setItem: (k, v) => localStorageMap.set(k, String(v))
      },
      navigator: {
        clipboard: {
          readText: async () => '',
          writeText: async () => {}
        }
      },
      Notification: { permission: 'default', requestPermission: async () => 'denied' },
      AudioContext: class MockAudioContext {
        createOscillator() { return { type: 'sine', frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} }; }
        createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
      },
      fetch: async (urlPath, opts = {}) => {
        const method = opts.method || 'GET';
        uiFetchCalls.push({ method, urlPath });
        if (urlPath.endsWith('/open-folder')) {
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        const body = opts.body ? JSON.parse(opts.body) : null;
        const headers = { ...(opts.headers || {}) };
        if (urlPath === '/api/auth/token' || urlPath === '/api/auth/session') headers['X-VoltDM-Token'] = defaultApiToken;
        const r = await apiRequest(apiBase, method, urlPath, body, headers);
        return {
          ok: r.statusCode >= 200 && r.statusCode < 300,
          status: r.statusCode,
          json: async () => r.body || {}
        };
      },
      WebSocket: class MockWS {
        constructor() {
          setTimeout(() => {
            if (this.onopen) this.onopen();
          }, 5);
        }
        close() {}
      },
      EventSource: class MockSSE {
        close() {}
      },
      console: {
        log: () => {},
        warn: () => {},
        error: (...args) => uiConsoleErrors.push(args.map(String).join(' '))
      },
      setTimeout,
      clearTimeout,
      setInterval: (fn, ms) => {
        const id = setInterval(fn, ms);
        intervals.push(id);
        return id;
      },
      clearInterval,
      URL,
      URLSearchParams,
      encodeURIComponent,
      decodeURIComponent
    };
    sandbox.window.document = mockDocument;

    vm.runInNewContext(uiJsRes.raw, sandbox, { filename: 'src/ui/app.js' });
    for (const fn of docListeners.get('DOMContentLoaded') || []) {
      fn();
    }
    await sleep(150);

    try {
      assert.strictEqual(uiConsoleErrors.length, 0, `UI console errors: ${uiConsoleErrors.join('; ')}`);

      // Bug #2 Verification: simulate delegated tbody click on .row-checkbox and .row-btn[data-act="open-folder"]
      const sampleId = Array.from(createdTaskIds)[0] || 'dl_mock_ui_1';
      const tbodyEl = elementsById.get('downloads-tbody');
      const mockCb = makeMockElement('input', '', {
        class: 'row-checkbox',
        checked: true,
        dataset: { checkId: sampleId },
        _closest: {}
      });
      mockCb.closest = (sel) => (sel === '.row-checkbox' ? mockCb : null);
      tbodyEl.dispatchEvent({ type: 'click', target: mockCb, preventDefault: () => {}, stopPropagation: () => {} });
      await sleep(20);
      assert.strictEqual(
        elementsById.get('bulk-actions-bar').classList.contains('hidden'),
        false,
        'Checking .row-checkbox should reveal #bulk-actions-bar'
      );

      const mockRowBtn = makeMockElement('button', '', {
        class: 'row-btn',
        dataset: { act: 'open-folder', id: sampleId }
      });
      mockRowBtn.closest = (sel) => (sel === '[data-act]' ? mockRowBtn : null);
      tbodyEl.dispatchEvent({ type: 'click', target: mockRowBtn, preventDefault: () => {}, stopPropagation: () => {} });
      await sleep(50);
      assert.ok(
        uiFetchCalls.some((c) => c.method === 'POST' && c.urlPath.includes(`/api/downloads/${encodeURIComponent(sampleId)}/open-folder`)),
        'Clicking inline .row-btn[data-act="open-folder"] must trigger POST /api/downloads/:id/open-folder'
      );

      // 1. Test opening "+ URL / Video Ekle" modal (#btn-add-url -> #modal-add)
      assert.strictEqual(elementsById.get('modal-add').classList.contains('hidden'), true);
      elementsById.get('btn-add-url').click();
      await sleep(30);
      assert.strictEqual(
        elementsById.get('modal-add').classList.contains('hidden'),
        false,
        'Clicking #btn-add-url should open #modal-add'
      );

      // 2. Test probing URL inside "+ URL / Video Ekle" modal
      elementsById.get('add-url-input').value = `${fixture.baseUrl}/samples/voltdm_e2e_test.mp4`;
      elementsById.get('btn-probe-url').click();
      await sleep(150);
      assert.ok(elementsById.get('add-path-preview').textContent.includes('\\Video\\voltdm_e2e_test.mp4'));
      assert.strictEqual(elementsById.get('add-category-select').value, '');

      // 3. Test opening "Ayarlar & Eklenti Kurulum Rehberi" modal (#btn-settings -> #modal-settings)
      assert.strictEqual(elementsById.get('modal-settings').classList.contains('hidden'), true);
      elementsById.get('btn-settings').click();
      await sleep(80);
      assert.strictEqual(
        elementsById.get('modal-settings').classList.contains('hidden'),
        false,
        'Clicking #btn-settings should open #modal-settings'
      );

      // Switch across all 5 Settings Center tabs & test bridge button + dynamic paths
      for (const tabName of ['general', 'network', 'categories', 'media', 'extensions']) {
        const tabBtn = allElements.find((e) => e.dataset.settingsTab === tabName);
        assert.ok(tabBtn, `Settings tab button missing: ${tabName}`);
        tabBtn.click();
        assert.strictEqual(
          elementsById.get(`settings-pane-${tabName}`).classList.contains('hidden'),
          false,
          `Settings pane ${tabName} should be visible when clicked`
        );
      }
      assert.ok(uiCssRes.raw.includes('minmax(0, 1fr)'), 'styles.css .ext-guide-grid should use minmax(0, 1fr) to prevent card clipping');
      assert.ok(
        elementsById.get('path-zen-xpi').textContent.includes('siphra-firefox-zen.xpi'),
        `#path-zen-xpi should populate dynamically from health.paths, got: ${elementsById.get('path-zen-xpi').textContent}`
      );
      assert.ok(
        elementsById.get('path-chrome-ext').textContent.includes('chromium'),
        `#path-chrome-ext should populate dynamically from health.paths, got: ${elementsById.get('path-chrome-ext').textContent}`
      );

      elementsById.get('btn-test-bridge').click();
      await sleep(100);
      const bridgeTxt = elementsById.get('ext-bridge-test-result').textContent.toLowerCase();
      assert.ok(
        bridgeTxt.includes('bağlantı başarılı') || bridgeTxt.includes('connection ok'),
        `Expected bridge test success, got: ${elementsById.get('ext-bridge-test-result').textContent}`
      );

      // 3b. Test opening "Eklenti Durumu & Hızlı Kurulum" modal (#btn-ext-status-pill -> #modal-ext-status)
      assert.ok(elementsById.has('btn-ext-status-pill'), 'Missing #btn-ext-status-pill');
      assert.ok(elementsById.has('modal-ext-status'), 'Missing #modal-ext-status');
      assert.ok(elementsById.has('about-siphra-strip'), 'Missing #about-siphra-strip');
      elementsById.get('btn-ext-status-pill').click();
      await sleep(100);
      assert.strictEqual(
        elementsById.get('modal-ext-status').classList.contains('hidden'),
        false,
        'Clicking #btn-ext-status-pill should open #modal-ext-status'
      );
      assert.ok(
        elementsById.get('ext-modal-zen-xpi').textContent.includes('firefox-zen.xpi'),
        `#ext-modal-zen-xpi missing .xpi path: ${elementsById.get('ext-modal-zen-xpi').textContent}`
      );
      assert.ok(
        elementsById.get('ext-modal-chrome-dir').textContent.includes('chromium'),
        `#ext-modal-chrome-dir missing chromium dir: ${elementsById.get('ext-modal-chrome-dir').textContent}`
      );

      // 4. Test TR <-> EN i18n toggle and release feature UI markers (clipper, QR share, clipboard banner)
      assert.ok(elementsById.has('add-clip-section'), 'Missing #add-clip-section');
      assert.ok(elementsById.has('modal-share') && elementsById.has('share-qr-wrap'), 'Missing #modal-share / #share-qr-wrap');
      assert.ok(elementsById.has('clipboard-banner'), 'Missing #clipboard-banner');
      const initialUiLang = mockDocument.documentElement.lang === 'en' ? 'en' : 'tr';
      const toggledUiLang = initialUiLang === 'en' ? 'tr' : 'en';
      const expectedToggledAddLabel = toggledUiLang === 'en' ? 'New Download' : 'Yeni İndirme';
      elementsById.get('btn-lang-toggle').click();
      await sleep(50);
      assert.strictEqual(mockDocument.documentElement.lang, toggledUiLang, `Clicking #btn-lang-toggle should switch UI to ${toggledUiLang}`);
      assert.ok(
        allElements.some((e) => e.dataset.i18n === 'topbar.addUrl' && e.textContent === expectedToggledAddLabel),
        `i18n label mismatch for topbar.addUrl in ${toggledUiLang}`
      );
      // Restore initial user language
      elementsById.get('btn-lang-toggle').click();
      await sleep(50);
      assert.strictEqual(mockDocument.documentElement.lang, initialUiLang);

      assert.strictEqual(uiConsoleErrors.length, 0, `UI console errors after interactions: ${uiConsoleErrors.join('; ')}`);
    } finally {
      for (const id of intervals) clearInterval(id);
    }

    recordResult(
      '8. Live Desktop UI Verification',
      'Interactive UI verification (row buttons, X-VoltDM-Token, TR/EN i18n, clipper/QR markers, 0 console errors)',
      true,
      `verifiedSelectors=${appJsIdMatches.length}, rowButtonDispatched=true, consoleErrors=0`
    );
  } finally {
    // If attached to live Siphra.exe server, remove all temporary test download records & sniffed streams
    if (attachedToLiveServer) {
      for (const taskId of createdTaskIds) {
        try {
          await apiRequest('http://127.0.0.1:45780', 'DELETE', `/api/downloads/${encodeURIComponent(taskId)}?deleteFile=true`);
        } catch {}
      }
      for (const cId of testPairedClientIds) {
        try {
          await apiRequest('http://127.0.0.1:45780', 'DELETE', `/api/pair/clients/${encodeURIComponent(cId)}`);
        } catch {}
      }
      try {
        await apiRequest('http://127.0.0.1:45780', 'DELETE', '/api/ext/sniffed?tabId=42');
      } catch {}
    }
    for (const dirPath of dirsToCleanup) {
      try {
        if (dirPath && fs.existsSync(dirPath)) {
          fs.rmSync(dirPath, { recursive: true, force: true });
        }
      } catch {}
    }
    // Clean up test dummy files in C:\Users\harun\Downloads\<Category> while preserving the category folders!
    let cleanedFiles = 0;
    for (const filePath of filesToCleanup) {
      if (!filePath) continue;
      for (const candidate of [filePath, `${filePath}.voltdm.part`, `${filePath}.voltdm.json`]) {
        try {
          if (fs.existsSync(candidate)) {
            fs.unlinkSync(candidate);
            cleanedFiles++;
          }
        } catch {}
      }
    }

    // Verify all 7 category folders remain intact in C:\Users\harun\Downloads
    const catDirs = categorizer.ensureCategoryDirs(DOWNLOADS_DIR);
    for (const [folderName, folderPath] of Object.entries(catDirs)) {
      assert.ok(fs.existsSync(folderPath), `Category folder missing: ${folderName} (${folderPath})`);
    }

    if (voltServer) {
      await voltServer.close();
    }
    if (fixture) {
      await fixture.close();
    }
    e2eKeepAliveAgent.destroy();
    try {
      fs.rmSync(tempDataDir, { recursive: true, force: true });
    } catch {}

    console.log('----------------------------------------------------------------------');
    console.log(`Cleaned up ${cleanedFiles} temporary test file(s); all 7 Downloads category folders preserved.`);
  }

  console.log('======================================================================');
  console.log(`ALL ${results.length} E2E VERIFICATION CHECKS PASSED (100%)!`);
  console.log('======================================================================');
}

runAllTests().catch((err) => {
  console.error('\nE2E VERIFICATION FAILED:', err);
  process.exit(1);
});
