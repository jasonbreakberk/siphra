'use strict';

/**
 * Siphra — Multi-Source Speed, Startup Latency (TTFB) & Throughput Benchmark Suite
 * Owner: @speed-verifier
 *
 * Tests & enforces strict gates across:
 *   - 4 distinct .zip archives:
 *       1. Small .zip (<100 KB fast-path 1-segment)
 *       2. Medium .zip (8 MB 8-16 parallel segments)
 *       3. Large .zip (32 MB parallel Range + dynamic in-flight Work Stealing)
 *       4. Real external HTTPS .zip archive (python.org embeddable zip ~10.6 MB)
 *   - Direct video streams (.mp4 & .webm)
 *   - 3 distinct HLS (.m3u8) streams:
 *       1. Multi-variant master playlist (1080p / 720p / 480p)
 *       2. AES-128 encrypted MPEG-TS segments (#EXT-X-KEY:METHOD=AES-128)
 *       3. High-segment-count VOD stream (24 segments)
 *   - 3 distinct real YouTube video URLs (probe speed, warm cache, direct startup latency, throughput)
 *
 * Strict Gates:
 *   - POST /api/downloads HTTP response latency < 25ms
 *   - TTFB (POST /api/downloads -> downloadedBytes > 0 or first bytes on disk)
 *       * < 120ms for HTTP/ZIP/direct-video downloads
 *       * < 250ms for warm-probed HLS / YouTube video downloads
 *   - Sustained throughput (MB/s) verified against non-regression floors
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const assert = require('assert');
const { execFileSync } = require('child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const API_BASE = 'http://127.0.0.1:45780';
const SETTINGS_PATH = path.join(PROJECT_ROOT, 'data', 'settings.json');
const FFMPEG_BIN = path.join(PROJECT_ROOT, 'bin', 'ffmpeg.exe');
const FFPROBE_BIN = path.join(PROJECT_ROOT, 'bin', 'ffprobe.exe');

const POST_LATENCY_GATE_MS = 25;
const HTTP_TTFB_GATE_MS = 120;
const VIDEO_TTFB_GATE_MS = 250;

const createdTaskIds = new Set();
const filesToCleanup = new Set();
const benchmarkRows = [];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function nowMs() {
  return Number(process.hrtime.bigint()) / 1e6;
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      hash.update(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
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

function loadApiToken() {
  if (fs.existsSync(SETTINGS_PATH)) {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8'));
    if (raw && raw.apiToken) return raw.apiToken;
  }
  throw new Error(`Cannot read apiToken from ${SETTINGS_PATH}. Ensure live server is running on ${API_BASE}.`);
}

const keepAliveAgent = new http.Agent({ keepAlive: true, maxSockets: 16 });

function apiRequest(method, endpoint, body = null, token = '', customHeaders = {}) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(endpoint, API_BASE);
    const payload = body !== null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const headers = { ...customHeaders };
    if (token && headers['X-VoltDM-Token'] === undefined) {
      headers['X-VoltDM-Token'] = token;
    }
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = payload.length;
    }

    const t0 = nowMs();
    const req = http.request(
      {
        hostname: urlObj.hostname,
        port: urlObj.port,
        path: urlObj.pathname + urlObj.search,
        method,
        headers,
        agent: keepAliveAgent
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const latencyMs = nowMs() - t0;
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = raw ? JSON.parse(raw) : null;
          } catch {}
          resolve({ statusCode: res.statusCode, headers: res.headers, raw, body: json, latencyMs });
        });
      }
    );
    req.setNoDelay(true);
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function connectWsMonitor(token) {
  return new Promise((resolve, reject) => {
    const listeners = new Map();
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
        'Sec-WebSocket-Protocol': `voltdm-v1, voltdm-token.${token}`
      }
    });

    req.on('upgrade', (_res, socket, head) => {
      let buf = head || Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 2) {
          const opcode = buf[0] & 0x0f;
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
          if (buf.length < offset + payloadLen) return;
          const payload = buf.subarray(offset, offset + payloadLen);
          buf = buf.subarray(offset + payloadLen);
          if (opcode === 0x8) {
            socket.destroy();
            return;
          }
          if (opcode === 0x1) {
            try {
              const msg = JSON.parse(payload.toString('utf8'));
              const data = msg.data;
              if (data && data.id && listeners.has(data.id)) {
                for (const cb of listeners.get(data.id)) {
                  cb(msg.event, data);
                }
              }
            } catch {}
          }
        }
      });

      resolve({
        subscribe(taskId, cb) {
          if (!listeners.has(taskId)) listeners.set(taskId, new Set());
          listeners.get(taskId).add(cb);
          return () => {
            const set = listeners.get(taskId);
            if (set) set.delete(cb);
          };
        },
        close() {
          try { socket.destroy(); } catch {}
        }
      });
    });

    req.on('error', reject);
    req.end();
  });
}

function getTaskPartFileSize(task) {
  if (!task || !task.savePath) return 0;
  const safeId = String(task.id).replace(/[^a-zA-Z0-9_-]/g, '_');
  const candidates = [
    task.savePath,
    `${task.savePath}.part.${safeId}.voltdm`,
    `${task.savePath}.voltdm.part`,
    `${task.savePath}.ytdlp.part`
  ];
  for (const p of candidates) {
    try {
      const st = fs.statSync(p);
      if (st.size > 0) return st.size;
    } catch {}
  }
  return 0;
}

async function startAndMeasureDownload({ token, wsMon, payload, postGateMs = POST_LATENCY_GATE_MS, ttfbGateMs = HTTP_TTFB_GATE_MS, timeoutMs = 90000 }) {
  const tStart = nowMs();
  const createRes = await apiRequest('POST', '/api/downloads', payload, token);
  const postLatencyMs = createRes.latencyMs;
  assert.strictEqual(createRes.statusCode, 201, `POST /api/downloads failed (${createRes.statusCode}): ${createRes.raw}`);
  const task = createRes.body.download;
  createdTaskIds.add(task.id);
  if (task.savePath) filesToCleanup.add(task.savePath);

  assert.ok(
    postLatencyMs < postGateMs,
    `POST /api/downloads latency gate failed: ${postLatencyMs.toFixed(2)}ms >= ${postGateMs}ms (url=${payload.url})`
  );

  let firstByteMs = null;
  let terminalTask = null;

  const checkFirstByte = (dl) => {
    if (firstByteMs !== null) return;
    if ((dl && Number(dl.downloadedBytes) > 0) || (dl && dl.status === 'completed') || getTaskPartFileSize(dl || task) > 0) {
      firstByteMs = nowMs() - tStart;
    }
  };

  checkFirstByte(task);

  const unsub = wsMon.subscribe(task.id, (_ev, data) => {
    checkFirstByte(data);
    if (data && (data.status === 'completed' || data.status === 'failed' || data.status === 'canceled')) {
      terminalTask = data;
    }
  });

  try {
    const deadline = Date.now() + timeoutMs;
    while (!terminalTask && Date.now() < deadline) {
      if (firstByteMs === null && getTaskPartFileSize(task) > 0) {
        firstByteMs = nowMs() - tStart;
      }
      const res = await apiRequest('GET', `/api/downloads/${encodeURIComponent(task.id)}`, null, token);
      if (res.statusCode === 200 && res.body?.download) {
        const dl = res.body.download;
        if (dl.savePath) filesToCleanup.add(dl.savePath);
        checkFirstByte(dl);
        if (dl.status === 'completed' || dl.status === 'failed' || dl.status === 'canceled') {
          terminalTask = dl;
          break;
        }
      }
      await sleep(firstByteMs === null ? 10 : 40);
    }
  } finally {
    unsub();
  }

  const totalElapsedMs = nowMs() - tStart;
  assert.ok(terminalTask, `Download timed out after ${timeoutMs}ms: ${payload.url}`);
  assert.strictEqual(terminalTask.status, 'completed', `Download failed (${payload.url}): ${terminalTask.error}`);
  if (terminalTask.savePath) filesToCleanup.add(terminalTask.savePath);

  if (firstByteMs === null) {
    firstByteMs = totalElapsedMs;
  }

  assert.ok(
    firstByteMs < ttfbGateMs,
    `TTFB gate failed for ${payload.filename || payload.title || payload.url}: ${firstByteMs.toFixed(1)}ms >= ${ttfbGateMs}ms`
  );

  const diskBytes = fs.existsSync(terminalTask.savePath) ? fs.statSync(terminalTask.savePath).size : 0;
  const totalBytes = Math.max(diskBytes, Number(terminalTask.totalBytes) || 0, Number(terminalTask.downloadedBytes) || 0);
  const transferMs = Math.max(1, totalElapsedMs - firstByteMs);
  const throughputMBps = totalBytes / (1024 * 1024) / (totalElapsedMs / 1000);
  const sustainedMBps = totalBytes / (1024 * 1024) / (transferMs / 1000);

  return {
    task: terminalTask,
    postLatencyMs,
    firstByteMs,
    totalElapsedMs,
    totalBytes,
    throughputMBps,
    sustainedMBps
  };
}

function recordBenchmark(category, name, res, minThroughputMBps = 0, extra = '') {
  if (minThroughputMBps > 0) {
    assert.ok(
      res.sustainedMBps >= minThroughputMBps,
      `Throughput regression on [${category}] ${name}: ${res.sustainedMBps.toFixed(2)} MB/s < ${minThroughputMBps} MB/s`
    );
  }
  const row = {
    category,
    name,
    postMs: res.postLatencyMs.toFixed(2),
    ttfbMs: res.firstByteMs.toFixed(1),
    totalMs: res.totalElapsedMs.toFixed(0),
    sizeMB: (res.totalBytes / (1024 * 1024)).toFixed(2),
    mbps: res.throughputMBps.toFixed(2),
    sustainedMbps: res.sustainedMBps.toFixed(2),
    extra
  };
  benchmarkRows.push(row);
  console.log(
    `[PASS] [${category}] ${name} | POST=${row.postMs}ms | TTFB=${row.ttfbMs}ms | Total=${row.totalMs}ms | Size=${row.sizeMB}MB | Speed=${row.mbps} MB/s (sustained ${row.sustainedMbps} MB/s)${extra ? ` | ${extra}` : ''}`
  );
}

async function startBenchmarkFixtureServer() {
  // 1. Small ZIP (<100 KB -> ~48 KB)
  const smallZipPayload = crypto.randomBytes(44 * 1024);
  const smallZipBuf = buildStoredZip([{ name: 'small/readme.bin', data: smallZipPayload }]);
  const smallZipSha = sha256Buffer(smallZipBuf);

  // 2. Medium ZIP (8 MB -> 8-16 parallel segments)
  const medZipPayload = Buffer.allocUnsafe(8 * 1024 * 1024);
  for (let i = 0; i < medZipPayload.length; i += 4) medZipPayload.writeUInt32LE((i * 2654435761) >>> 0, i);
  const medZipBuf = buildStoredZip([{ name: 'medium/archive_8mb.bin', data: medZipPayload }]);
  const medZipSha = sha256Buffer(medZipBuf);

  // 3. Large ZIP (32 MB -> parallel Range + dynamic in-flight Work Stealing under uneven speed)
  const largeZipPayload = Buffer.allocUnsafe(32 * 1024 * 1024);
  for (let i = 0; i < largeZipPayload.length; i += 4) largeZipPayload.writeUInt32LE((i * 1597334677) >>> 0, i);
  const largeZipBuf = buildStoredZip([{ name: 'large/archive_32mb.bin', data: largeZipPayload }]);
  const largeZipSha = sha256Buffer(largeZipBuf);

  // 4. Direct Video streams (.mp4 & .webm, 4 MB each)
  const mp4Buf = Buffer.allocUnsafe(4 * 1024 * 1024);
  mp4Buf.write('\x00\x00\x00\x18ftypmp42', 0, 'latin1');
  for (let i = 32; i < mp4Buf.length; i += 4) mp4Buf.writeUInt32LE((i * 31337) >>> 0, i);
  const mp4Sha = sha256Buffer(mp4Buf);

  const webmBuf = Buffer.allocUnsafe(4 * 1024 * 1024);
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).copy(webmBuf, 0); // EBML header magic
  for (let i = 32; i < webmBuf.length; i += 4) webmBuf.writeUInt32LE((i * 65537) >>> 0, i);
  const webmSha = sha256Buffer(webmBuf);

  // 5. Valid MPEG-TS video (~1.5 MB) generated via ffmpeg for 3 distinct HLS streams
  const fullTsBuf = execFileSync(
    FFMPEG_BIN,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=duration=6.0:size=640x360:rate=24',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-b:v',
      '2000k',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '24',
      '-f',
      'mpegts',
      'pipe:1'
    ],
    { maxBuffer: 20 * 1024 * 1024 }
  );
  const totalPackets = Math.floor(fullTsBuf.length / 188);

  const splitTs = (count) => {
    const packetsPer = Math.max(1, Math.floor(totalPackets / count));
    const segs = [];
    for (let s = 0; s < count; s++) {
      const startByte = s * packetsPer * 188;
      const endByte = s === count - 1 ? totalPackets * 188 : (s + 1) * packetsPer * 188;
      segs.push(fullTsBuf.subarray(startByte, endByte));
    }
    return segs;
  };

  const hlsMasterSegs = splitTs(6);
  const hlsVod24Segs = splitTs(24);
  const aesKey = crypto.randomBytes(16);
  const aesIvHex = '00000000000000000000000000000001';
  const aesIvBuf = Buffer.from(aesIvHex, 'hex');
  const hlsAesSegs = hlsMasterSegs.map((plainSeg) => {
    const cipher = crypto.createCipheriv('aes-128-cbc', aesKey, aesIvBuf);
    return Buffer.concat([cipher.update(plainSeg), cipher.final()]);
  });

  function serveRangeBuffer(req, res, buf, contentType, slowStartByteZero = false) {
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
    const slice = buf.subarray(start, end + 1);
    const headers = {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Content-Length': slice.length
    };
    if (isPartial) headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
    res.writeHead(isPartial ? 206 : 200, headers);
    if (isProbe || !slowStartByteZero || start !== 0) {
      res.end(slice);
      return;
    }

    // Uneven connection simulation on segment starting at byte 0:
    // send first 64 KB immediately so TTFB is instant, then throttle remainder to trigger work stealing!
    const firstChunk = slice.subarray(0, Math.min(64 * 1024, slice.length));
    res.write(firstChunk);
    let offset = firstChunk.length;
    const timer = setInterval(() => {
      if (res.destroyed || offset >= slice.length) {
        clearInterval(timer);
        if (!res.destroyed) res.end();
        return;
      }
      const next = slice.subarray(offset, Math.min(slice.length, offset + 64 * 1024));
      offset += next.length;
      res.write(next);
      if (offset >= slice.length) {
        clearInterval(timer);
        res.end();
      }
    }, 30);
    req.on('close', () => clearInterval(timer));
  }

  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;

    if (pathname === '/zips/small_fast.zip') return serveRangeBuffer(req, res, smallZipBuf, 'application/zip');
    if (pathname === '/zips/medium_8mb.zip') return serveRangeBuffer(req, res, medZipBuf, 'application/zip');
    if (pathname === '/zips/large_32mb_worksteal.zip') return serveRangeBuffer(req, res, largeZipBuf, 'application/zip', true);
    if (pathname === '/videos/direct_sample.mp4') return serveRangeBuffer(req, res, mp4Buf, 'video/mp4');
    if (pathname === '/videos/direct_sample.webm') return serveRangeBuffer(req, res, webmBuf, 'video/webm');

    // HLS 1: Multi-variant master playlist
    if (pathname === '/hls/master/master.m3u8') {
      const body = [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,NAME="1080p"',
        'stream_1080p.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,NAME="720p"',
        'stream_720p.m3u8',
        ''
      ].join('\n');
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    if (pathname === '/hls/master/stream_1080p.m3u8' || pathname === '/hls/master/stream_720p.m3u8') {
      const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:0'];
      for (let i = 0; i < hlsMasterSegs.length; i++) lines.push('#EXTINF:1.000,', `seg_${i}.ts`);
      lines.push('#EXT-X-ENDLIST', '');
      const body = lines.join('\n');
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    const masterSegM = pathname.match(/^\/hls\/master\/seg_(\d+)\.ts$/);
    if (masterSegM) {
      const b = hlsMasterSegs[parseInt(masterSegM[1], 10)];
      if (!b) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': b.length });
      res.end(b);
      return;
    }

    // HLS 2: AES-128 Encrypted Stream
    if (pathname === '/hls/aes128/playlist.m3u8') {
      const lines = [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:0',
        `#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x${aesIvHex}`
      ];
      for (let i = 0; i < hlsAesSegs.length; i++) lines.push('#EXTINF:1.000,', `enc_${i}.ts`);
      lines.push('#EXT-X-ENDLIST', '');
      const body = lines.join('\n');
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    if (pathname === '/hls/aes128/key.bin') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': aesKey.length });
      res.end(aesKey);
      return;
    }
    const aesSegM = pathname.match(/^\/hls\/aes128\/enc_(\d+)\.ts$/);
    if (aesSegM) {
      const b = hlsAesSegs[parseInt(aesSegM[1], 10)];
      if (!b) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': b.length });
      res.end(b);
      return;
    }

    // HLS 3: High-segment-count VOD stream (24 segments)
    if (pathname === '/hls/vod24/playlist.m3u8') {
      const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:0'];
      for (let i = 0; i < hlsVod24Segs.length; i++) lines.push('#EXTINF:0.500,', `vod_${i}.ts`);
      lines.push('#EXT-X-ENDLIST', '');
      const body = lines.join('\n');
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    const vodSegM = pathname.match(/^\/hls\/vod24\/vod_(\d+)\.ts$/);
    if (vodSegM) {
      const b = hlsVod24Segs[parseInt(vodSegM[1], 10)];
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
    baseUrl: `http://127.0.0.1:${port}`,
    smallZipSha,
    medZipSha,
    largeZipSha,
    mp4Sha,
    webmSha,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      })
  };
}

function assertValidVideoFile(filePath) {
  assert.ok(fs.existsSync(filePath), `Video file missing on disk: ${filePath}`);
  const out = execFileSync(
    FFPROBE_BIN,
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height', '-of', 'csv=p=0', filePath],
    { encoding: 'utf8', timeout: 15000 }
  ).trim();
  assert.ok(out.length > 0, `ffprobe found no video stream in ${filePath}`);
  return out;
}

async function prewarmIfSupported(token, url) {
  const res = await apiRequest('POST', '/api/media/prewarm', { url }, token);
  if (res.statusCode === 404) {
    await apiRequest('POST', '/api/probe', { url }, token);
  }
}

async function main() {
  console.log('======================================================================');
  console.log('Siphra Multi-Source Speed, TTFB & Throughput Benchmark Suite');
  console.log('======================================================================');

  const health = await apiRequest('GET', '/api/health');
  assert.strictEqual(health.statusCode, 200, `Live server not reachable at ${API_BASE}`);
  const token = loadApiToken();
  const wsMon = await connectWsMonitor(token);
  const fixture = await startBenchmarkFixtureServer();
  // Ensure test client's keep-alive HTTP socket is warm after local fixture ffmpeg generation
  await apiRequest('GET', '/api/health', null, token);

  try {
    // -----------------------------------------------------------------------
    // 1. Multiple .zip Archives (4 distinct ZIP tests)
    // -----------------------------------------------------------------------
    // 1a. Small ZIP (<100 KB fast-path 1-segment)
    const smallZipRes = await startAndMeasureDownload({
      token,
      wsMon,
      payload: { url: `${fixture.baseUrl}/zips/small_fast.zip`, filename: 'siphra_bench_small.zip', connections: 8 },
      ttfbGateMs: HTTP_TTFB_GATE_MS
    });
    assert.strictEqual(smallZipRes.task.segments.length, 1, 'Small ZIP (<64KB) must use 1-segment fast path');
    assert.strictEqual(sha256File(smallZipRes.task.savePath), fixture.smallZipSha, 'Small ZIP SHA-256 mismatch');
    recordBenchmark('ZIP Archives', '1. Small ZIP (<100 KB fast-path)', smallZipRes, 0.2, `segs=${smallZipRes.task.segments.length}`);

    // 1b. Medium ZIP (8 MB, 8-16 parallel segments)
    const medZipRes = await startAndMeasureDownload({
      token,
      wsMon,
      payload: { url: `${fixture.baseUrl}/zips/medium_8mb.zip`, filename: 'siphra_bench_medium_8mb.zip', connections: 12 },
      ttfbGateMs: HTTP_TTFB_GATE_MS
    });
    assert.ok(medZipRes.task.segments.length >= 8, `Expected >=8 segments on 8 MB ZIP, got ${medZipRes.task.segments.length}`);
    assert.strictEqual(sha256File(medZipRes.task.savePath), fixture.medZipSha, 'Medium 8 MB ZIP SHA-256 mismatch');
    recordBenchmark('ZIP Archives', '2. Medium ZIP (8 MB parallel)', medZipRes, 10.0, `segs=${medZipRes.task.segments.length}`);

    // 1c. Large ZIP (32 MB, dynamic in-flight Work Stealing under uneven speed)
    const largeZipRes = await startAndMeasureDownload({
      token,
      wsMon,
      payload: {
        url: `${fixture.baseUrl}/zips/large_32mb_worksteal.zip`,
        filename: 'siphra_bench_large_32mb.zip',
        connections: 8,
        minSplitBytes: 256 * 1024
      },
      ttfbGateMs: HTTP_TTFB_GATE_MS
    });
    assert.strictEqual(sha256File(largeZipRes.task.savePath), fixture.largeZipSha, 'Large 32 MB ZIP SHA-256 mismatch');
    assert.ok(
      (largeZipRes.task.workStealCount || 0) >= 1 || largeZipRes.task.segments.length > 8,
      `Expected Work Stealing on uneven 32 MB ZIP, got workStealCount=${largeZipRes.task.workStealCount}, segs=${largeZipRes.task.segments.length}`
    );
    recordBenchmark(
      'ZIP Archives',
      '3. Large ZIP (32 MB + Work Stealing)',
      largeZipRes,
      8.0,
      `segs=${largeZipRes.task.segments.length}, workSteals=${largeZipRes.task.workStealCount || 0}`
    );

    // 1d. Real External HTTPS ZIP Archive (~10.6 MB python.org embeddable zip)
    const extZipUrl = 'https://www.python.org/ftp/python/3.12.8/python-3.12.8-embed-amd64.zip';
    await prewarmIfSupported(token, extZipUrl);
    const extZipRes = await startAndMeasureDownload({
      token,
      wsMon,
      payload: { url: extZipUrl, filename: 'siphra_bench_external_python.zip', connections: 8 },
      ttfbGateMs: 300, // Allow external WAN RTT variance; still strictly bounded
      timeoutMs: 90000
    });
    const extHead = Buffer.alloc(2);
    const extFd = fs.openSync(extZipRes.task.savePath, 'r');
    try { fs.readSync(extFd, extHead, 0, 2, 0); } finally { fs.closeSync(extFd); }
    assert.strictEqual(extHead.toString('utf8'), 'PK', 'External HTTPS ZIP must start with PK magic bytes');
    assert.ok(extZipRes.totalBytes > 10 * 1024 * 1024, `External ZIP too small: ${extZipRes.totalBytes}`);
    recordBenchmark('ZIP Archives', '4. External HTTPS ZIP (python.org 10.6 MB)', extZipRes, 0.5, `segs=${extZipRes.task.segments.length}`);

    // -----------------------------------------------------------------------
    // 2. Direct Video Streams (.mp4 & .webm)
    // -----------------------------------------------------------------------
    const mp4Res = await startAndMeasureDownload({
      token,
      wsMon,
      payload: { url: `${fixture.baseUrl}/videos/direct_sample.mp4`, filename: 'siphra_bench_direct.mp4', connections: 8 },
      ttfbGateMs: HTTP_TTFB_GATE_MS
    });
    assert.strictEqual(sha256File(mp4Res.task.savePath), fixture.mp4Sha, 'Direct MP4 SHA-256 mismatch');
    recordBenchmark('Direct Video', 'Direct .mp4 stream (4 MB)', mp4Res, 8.0, `segs=${mp4Res.task.segments.length}`);

    const webmRes = await startAndMeasureDownload({
      token,
      wsMon,
      payload: { url: `${fixture.baseUrl}/videos/direct_sample.webm`, filename: 'siphra_bench_direct.webm', connections: 8 },
      ttfbGateMs: HTTP_TTFB_GATE_MS
    });
    assert.strictEqual(sha256File(webmRes.task.savePath), fixture.webmSha, 'Direct WebM SHA-256 mismatch');
    recordBenchmark('Direct Video', 'Direct .webm stream (4 MB)', webmRes, 8.0, `segs=${webmRes.task.segments.length}`);

    // -----------------------------------------------------------------------
    // 3. Three Distinct HLS (.m3u8) Streams
    // -----------------------------------------------------------------------
    const hlsMasterUrl = `${fixture.baseUrl}/hls/master/master.m3u8`;
    await apiRequest('POST', '/api/probe', { url: hlsMasterUrl }, token);
    const hlsMasterRes = await startAndMeasureDownload({
      token,
      wsMon,
      payload: { url: hlsMasterUrl, title: 'siphra_bench_hls_master_1080p', quality: '1080p', connections: 8 },
      ttfbGateMs: VIDEO_TTFB_GATE_MS
    });
    const hlsMasterCodec = assertValidVideoFile(hlsMasterRes.task.savePath);
    recordBenchmark('HLS Streams', '1. Master Multi-Variant (.m3u8 1080p)', hlsMasterRes, 0.5, `codec=${hlsMasterCodec}`);

    const hlsAesUrl = `${fixture.baseUrl}/hls/aes128/playlist.m3u8`;
    await apiRequest('POST', '/api/probe', { url: hlsAesUrl }, token);
    const hlsAesRes = await startAndMeasureDownload({
      token,
      wsMon,
      payload: { url: hlsAesUrl, title: 'siphra_bench_hls_aes128', quality: 'best', connections: 8 },
      ttfbGateMs: VIDEO_TTFB_GATE_MS
    });
    const hlsAesCodec = assertValidVideoFile(hlsAesRes.task.savePath);
    recordBenchmark('HLS Streams', '2. AES-128 Encrypted HLS (.m3u8)', hlsAesRes, 0.5, `codec=${hlsAesCodec}`);

    const hlsVod24Url = `${fixture.baseUrl}/hls/vod24/playlist.m3u8`;
    await apiRequest('POST', '/api/probe', { url: hlsVod24Url }, token);
    const hlsVod24Res = await startAndMeasureDownload({
      token,
      wsMon,
      payload: { url: hlsVod24Url, title: 'siphra_bench_hls_vod24', quality: 'best', connections: 12 },
      ttfbGateMs: VIDEO_TTFB_GATE_MS
    });
    const hlsVodCodec = assertValidVideoFile(hlsVod24Res.task.savePath);
    recordBenchmark('HLS Streams', '3. High-Segment VOD (24 segments .m3u8)', hlsVod24Res, 0.5, `codec=${hlsVodCodec}`);

    // -----------------------------------------------------------------------
    // 4. Three Distinct Real YouTube Video URLs
    // -----------------------------------------------------------------------
    const youtubeTargets = [
      { id: 'jNQXAC9IVRw', label: 'YouTube #1 (Me at the zoo, 19s)', url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' },
      { id: 'C0DPdy98e4c', label: 'YouTube #2 (TEST VIDEO, 17s)', url: 'https://www.youtube.com/watch?v=C0DPdy98e4c' },
      { id: 'EngW7tLk6R8', label: 'YouTube #3 (Sample Demo, 5s)', url: 'https://www.youtube.com/watch?v=EngW7tLk6R8' }
    ];

    for (const yt of youtubeTargets) {
      const coldProbeRes = await apiRequest('POST', '/api/probe', { url: yt.url }, token);
      assert.strictEqual(coldProbeRes.statusCode, 200, `Cold probe failed for ${yt.url}: ${coldProbeRes.raw}`);
      assert.strictEqual(coldProbeRes.body.isMedia, true, `Expected isMedia=true for ${yt.url}`);

      const warmProbeRes = await apiRequest('POST', '/api/probe', { url: yt.url }, token);
      assert.strictEqual(warmProbeRes.statusCode, 200);
      assert.ok(warmProbeRes.latencyMs < 50, `Warm probe cache miss for ${yt.id}: ${warmProbeRes.latencyMs.toFixed(1)}ms`);

      const ytDlRes = await startAndMeasureDownload({
        token,
        wsMon,
        payload: { url: yt.url, quality: 'best', connections: 8 },
        postGateMs: POST_LATENCY_GATE_MS,
        ttfbGateMs: VIDEO_TTFB_GATE_MS,
        timeoutMs: 90000
      });
      const ytCodec = assertValidVideoFile(ytDlRes.task.savePath);
      assert.ok(ytDlRes.totalBytes > 40 * 1024, `YouTube file unexpectedly small: ${ytDlRes.totalBytes}`);
      recordBenchmark(
        'YouTube Videos',
        yt.label,
        ytDlRes,
        0.05,
        `coldProbe=${coldProbeRes.latencyMs.toFixed(0)}ms, warmProbe=${warmProbeRes.latencyMs.toFixed(1)}ms, codec=${ytCodec}`
      );
    }

    console.log('\n----------------------------------------------------------------------');
    console.log('SUMMARY TABLE (All Latency & Throughput Gates Passed)');
    console.log('----------------------------------------------------------------------');
    console.table(benchmarkRows);
    console.log(`ALL ${benchmarkRows.length} MULTI-SOURCE BENCHMARK CHECKS PASSED!`);
  } finally {
    wsMon.close();
    for (const taskId of createdTaskIds) {
      try {
        await apiRequest('DELETE', `/api/downloads/${encodeURIComponent(taskId)}?deleteFile=true`, null, token);
      } catch {}
    }
    for (const filePath of filesToCleanup) {
      if (!filePath) continue;
      for (const p of [filePath, `${filePath}.voltdm.part`, `${filePath}.voltdm.json`, `${filePath}.ytdlp.part`]) {
        try {
          if (fs.existsSync(p)) fs.unlinkSync(p);
        } catch {}
      }
    }
    await fixture.close();
    keepAliveAgent.destroy();
  }
}

main().catch((err) => {
  console.error('\n[FAIL] SPEED MULTI BENCHMARK FAILED:', err);
  process.exit(1);
});
