(() => {
  'use strict';

  const languageBtn = document.querySelector('#language');
  const menuBtn = document.querySelector('#menu');
  const nav = document.querySelector('#navigation');
  const compactMedia = matchMedia('(max-width: 860px)');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

  let english = false;

  // Snapshot original Turkish text and ARIA/alt attributes before switching
  const textNodes = [...document.querySelectorAll('[data-en]')].map(node => ({
    node,
    tr: node.textContent,
    en: node.dataset.en
  }));
  const labelNodes = [...document.querySelectorAll('[data-label-en]')].map(node => ({
    node,
    tr: node.getAttribute('aria-label') || '',
    en: node.dataset.labelEn
  }));
  const altNodes = [...document.querySelectorAll('[data-alt-en]')].map(node => ({
    node,
    tr: node.getAttribute('alt') || '',
    en: node.dataset.altEn
  }));
  const placeholderNodes = [...document.querySelectorAll('[data-placeholder-en]')].map(node => ({
    node,
    tr: node.getAttribute('placeholder') || '',
    en: node.dataset.placeholderEn
  }));

  const metaDescription = document.querySelector('meta[name="description"]');
  const metaDescTr = metaDescription ? metaDescription.getAttribute('content') : '';
  const metaDescEn =
    'Accelerate Windows downloads across up to 16 parallel HTTP lanes with Siphra v0.2.0-beta, capture Zen and Chromium downloads in a standalone floating mini confirm popup, track active download duration and average speed, throttle bandwidth live, and export redacted diagnostics.';

  // Mobile navigation menu
  if (menuBtn && nav) {
    const isMenuOpen = () => menuBtn.getAttribute('aria-expanded') === 'true';
    const closeMenu = () => menuBtn.setAttribute('aria-expanded', 'false');
    menuBtn.hidden = false;
    menuBtn.addEventListener('click', () => {
      menuBtn.setAttribute('aria-expanded', String(!isMenuOpen()));
    });
    compactMedia.addEventListener('change', closeMenu);
    nav.addEventListener('click', event => {
      if (event.target.closest('a')) closeMenu();
    });
    document.addEventListener('click', event => {
      if (!menuBtn.contains(event.target) && !nav.contains(event.target)) closeMenu();
    });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      if (isMenuOpen()) {
        closeMenu();
        menuBtn.focus();
        return;
      }
      const openDetails = event.target.closest('details[open]');
      if (openDetails) {
        openDetails.open = false;
        const summary = openDetails.querySelector('summary');
        if (summary) summary.focus();
      }
    });
  }

  // Copy-to-clipboard buttons (SHA-256 pills + release checksums + diagnostics JSON)
  const srStatus = document.querySelector('#sr-status');
  const copyTimers = new WeakMap();
  async function writeClipboard(text) {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) throw new Error('Clipboard copy failed');
  }

  function flashCopyButton(btn, getRestoreText) {
    const prev = copyTimers.get(btn);
    if (prev) clearTimeout(prev);
    btn.classList.add('is-copied');
    const copiedLabel = english ? 'Copied' : 'Kopyalandı';
    btn.textContent = copiedLabel;
    if (srStatus) {
      srStatus.textContent = '';
      srStatus.textContent = english ? 'Copied to clipboard.' : 'Panoya kopyalandı.';
    }
    const timer = setTimeout(() => {
      btn.classList.remove('is-copied');
      btn.textContent = getRestoreText();
      copyTimers.delete(btn);
    }, 1800);
    copyTimers.set(btn, timer);
  }

  for (const btn of document.querySelectorAll('[data-copy]')) {
    const originalTr = btn.textContent;
    btn.addEventListener('click', async () => {
      try {
        await writeClipboard(btn.dataset.copy || '');
        flashCopyButton(btn, () => (english ? btn.dataset.en : originalTr));
      } catch {}
    });
  }

  // Interactive Siphra Desktop Simulation
  const simRoot = document.querySelector('#siphra-sim');
  const pauseBtn = document.querySelector('#sim-pause');
  const filenameEl = document.querySelector('#sim-filename');
  const protocolEl = document.querySelector('#sim-protocol');
  const engineTagEl = document.querySelector('#sim-engine-tag');
  const sizeEl = document.querySelector('#sim-size');
  const speedEl = document.querySelector('#sim-speed');
  const capStatusEl = document.querySelector('#sim-cap-status');
  const etaEl = document.querySelector('#sim-eta');
  const downloadedEl = document.querySelector('#sim-downloaded');
  const pctEl = document.querySelector('#sim-pct');
  const progressBarEl = document.querySelector('#sim-progressbar');
  const progressFillEl = document.querySelector('#sim-progress-fill');
  const limitNoteEl = document.querySelector('#sim-limit-note');
  const sparkLineEl = document.querySelector('#sim-spark-line');
  const sparkAreaEl = document.querySelector('#sim-spark-area');
  const capLineEl = document.querySelector('#sim-cap-line');
  const lanesLabelEl = document.querySelector('#sim-lanes-label');
  const lanesGridEl = document.querySelector('#sim-lanes');
  const diagOutputEl = document.querySelector('#sim-diag-output');
  const diagCopyBtn = document.querySelector('#sim-diag-copy');
  const sourceTabs = [...document.querySelectorAll('.source-tab')];
  const capBtns = [...document.querySelectorAll('.cap-btn')];
  const diagModeBtns = [...document.querySelectorAll('.diag-mode-btn')];

  // URL Sniffer & Quality Picker elements
  const urlInputEl = document.querySelector('#sim-url-input');
  const sniffBtn = document.querySelector('#sim-sniff-btn');
  const snifferPillEl = document.querySelector('#sim-sniffer-pill');
  const snifferExtEl = document.querySelector('#sim-sniffer-ext');
  const snifferHostEl = document.querySelector('#sim-sniffer-host');
  const presetChips = [...document.querySelectorAll('.preset-chip')];
  const qualityChips = [...document.querySelectorAll('.quality-chip')];

  // Multi-Thread Speed & RAM Savings Calculator elements
  const calcSlider = document.querySelector('#calc-speed-slider');
  const calcSpeedValEl = document.querySelector('#calc-speed-val');
  const calcSpeedMbsEl = document.querySelector('#calc-speed-mbs');
  const calcSizeBtns = [...document.querySelectorAll('.calc-size-btn')];
  const calcSavedTimeEl = document.querySelector('#calc-saved-time');
  const calcSpeedupEl = document.querySelector('#calc-speedup-badge');
  const calcSiphraRateEl = document.querySelector('#calc-siphra-rate');
  const calcSiphraTimeEl = document.querySelector('#calc-siphra-time');
  const calcSiphraBarEl = document.querySelector('#calc-siphra-bar');
  const calcBrowserRateEl = document.querySelector('#calc-browser-rate');
  const calcBrowserTimeEl = document.querySelector('#calc-browser-time');
  const calcBrowserBarEl = document.querySelector('#calc-browser-bar');

  const PROFILES = {
    zip: {
      filename: 'Atlas_Assets_Win64.zip',
      protocol: 'HTTPS · Range',
      engineTr: 'HTTP 16 Kanallı Motor',
      engineEn: 'HTTP 16-Lane Engine',
      lanes: 16,
      sizeMB: 420,
      nativeSpeed: 48.2,
      stealLanes: [2, 7, 13],
      initialProgress: 0.38,
      diagEndpoint: 'https://cdn.example.net/builds/Atlas_Assets_Win64.zip',
      limiterEngine: 'http-token-bucket'
    },
    youtube: {
      filename: 'Aurora_Cinema_2160p.webm',
      protocol: 'DASH · VP9 + Opus',
      engineTr: 'yt-dlp + FFmpeg Muxer',
      engineEn: 'yt-dlp + FFmpeg Muxer',
      lanes: 8,
      sizeMB: 640,
      nativeSpeed: 32.6,
      stealLanes: [1, 5],
      initialProgress: 0.54,
      diagEndpoint: 'https://www.youtube.com/watch?v=demo2160p',
      limiterEngine: 'yt-dlp --limit-rate'
    },
    hls: {
      filename: 'Studio_Master_Live.ts',
      protocol: 'HLS · M3U8 · AES-128',
      engineTr: 'Paralel HLS Parça Motoru',
      engineEn: 'Parallel HLS Segment Engine',
      lanes: 6,
      sizeMB: 280,
      nativeSpeed: 18.4,
      stealLanes: [3],
      initialProgress: 0.62,
      diagEndpoint: 'https://streams.example.net/master/index.m3u8',
      limiterEngine: 'hls-relay-throttle'
    }
  };

  const SNIFF_PRESETS = {
    yt4k: {
      url: 'https://www.youtube.com/watch?v=siphra4k60',
      host: 'youtube.com · DASH + HLS',
      extTr: 'Zen .xpi · Chromium MV3 Yakaladı',
      extEn: 'Zen .xpi · Chromium MV3 Sniffed',
      profileKey: 'youtube',
      qualityKey: '2160p-av1'
    },
    twitch: {
      url: 'https://www.twitch.tv/videos/2194803124',
      host: 'twitch.tv · HLS VOD 60fps',
      extTr: 'Zen .xpi · HLS Akışı Yakalandı',
      extEn: 'Zen .xpi · HLS Stream Sniffed',
      profileKey: 'hls',
      qualityKey: '1080p60-mp4',
      override: {
        filename: 'Twitch_VOD_1080p60_HLS.ts',
        protocol: 'HLS · M3U8 · 60fps',
        engineTr: 'Paralel HLS Parça Motoru',
        engineEn: 'Parallel HLS Segment Engine',
        lanes: 10,
        sizeMB: 1840,
        nativeSpeed: 36.4,
        stealLanes: [1, 4, 8],
        diagEndpoint: 'https://www.twitch.tv/videos/2194803124',
        limiterEngine: 'hls-relay-throttle'
      }
    },
    iso: {
      url: 'https://mirror.example.net/releases/linux-workstation-x64.iso',
      host: 'mirror.example.net · 16x Range',
      extTr: 'Chromium MV3 · Doğrudan İndirme Yakalandı',
      extEn: 'Chromium MV3 · Direct Mirror Sniffed',
      profileKey: 'zip',
      qualityKey: '',
      override: {
        filename: 'Linux_Workstation_x64.iso',
        protocol: 'HTTPS · 16x Range',
        engineTr: 'HTTP 16 Kanallı Motor',
        engineEn: 'HTTP 16-Lane Engine',
        lanes: 16,
        sizeMB: 4300.8,
        nativeSpeed: 54.8,
        stealLanes: [2, 6, 11, 14],
        diagEndpoint: 'https://mirror.example.net/releases/linux-workstation-x64.iso',
        limiterEngine: 'http-token-bucket'
      }
    }
  };

  const QUALITY_MODES = {
    '2160p-av1': {
      profileKey: 'youtube',
      filename: 'Siphra_Cinema_2160p60_AV1.mkv',
      protocol: 'DASH · AV1 2160p60 + Opus',
      engineTr: 'yt-dlp + FFmpeg AV1',
      engineEn: 'yt-dlp + FFmpeg AV1',
      lanes: 12,
      sizeMB: 890,
      nativeSpeed: 46.8,
      stealLanes: [1, 5, 9],
      diagEndpoint: 'https://www.youtube.com/watch?v=siphra4k60',
      limiterEngine: 'yt-dlp --limit-rate'
    },
    '1080p60-mp4': {
      profileKey: 'youtube',
      filename: 'Siphra_Stream_1080p60.mp4',
      protocol: 'DASH · H.264 1080p60 + AAC',
      engineTr: 'yt-dlp + FFmpeg MP4',
      engineEn: 'yt-dlp + FFmpeg MP4',
      lanes: 8,
      sizeMB: 410,
      nativeSpeed: 34.2,
      stealLanes: [2, 6],
      diagEndpoint: 'https://www.youtube.com/watch?v=siphra4k60',
      limiterEngine: 'yt-dlp --limit-rate'
    },
    'mp3-320': {
      profileKey: 'youtube',
      filename: 'Siphra_Audio_320k_Cover.mp3',
      protocol: 'FFmpeg · MP3 320k + ID3',
      engineTr: 'yt-dlp Ses + Kapak Gömücü',
      engineEn: 'yt-dlp Audio + Cover Embed',
      lanes: 4,
      sizeMB: 14.8,
      nativeSpeed: 16.4,
      stealLanes: [1],
      diagEndpoint: 'https://www.youtube.com/watch?v=siphra4k60',
      limiterEngine: 'yt-dlp --limit-rate'
    },
    subs: {
      profileKey: 'youtube',
      filename: 'Siphra_Cinema_2160p_TR-EN.mkv',
      protocol: 'DASH · AV1 + SRT (TR/EN)',
      engineTr: 'yt-dlp + Altyazı Gömücü (TR/EN)',
      engineEn: 'yt-dlp + Subtitle Muxer (TR/EN)',
      lanes: 10,
      sizeMB: 904.2,
      nativeSpeed: 42.5,
      stealLanes: [2, 5, 8],
      diagEndpoint: 'https://www.youtube.com/watch?v=siphra4k60',
      limiterEngine: 'yt-dlp --limit-rate'
    }
  };

  const state = {
    profileKey: 'zip',
    overrideProfile: null,
    activePreset: '',
    activeQuality: '',
    snifferExtTr: 'Zen .xpi · Chromium MV3 Hazır',
    snifferExtEn: 'Zen .xpi · Chromium MV3 Ready',
    snifferHost: '127.0.0.1 · Shadow DOM',
    capKbps: 0, // 0 = Unlimited (5120 = 5 MB/s, 2048 = 2 MB/s, 500 = 500 KB/s)
    diagMode: 'redacted',
    paused: false,
    visible: !('IntersectionObserver' in window),
    phase: 0,
    lastFrame: 0,
    sampleAcc: 0,
    profiles: {
      zip: { progress: PROFILES.zip.initialProgress, speed: PROFILES.zip.nativeSpeed },
      youtube: { progress: PROFILES.youtube.initialProgress, speed: PROFILES.youtube.nativeSpeed },
      hls: { progress: PROFILES.hls.initialProgress, speed: PROFILES.hls.nativeSpeed }
    },
    samples: Array.from({ length: 48 }, (_, i) => 44 + Math.sin(i * 0.35) * 3.8)
  };

  function capToMBs(kbps) {
    return kbps > 0 ? kbps / 1024 : 0;
  }

  function formatCapLabel(kbps) {
    if (kbps <= 0) return 'unlimited';
    if (kbps < 1024) return kbps + ' KB/s';
    return (kbps / 1024) + ' MB/s';
  }

  function activeProfile() {
    return state.overrideProfile || PROFILES[state.profileKey];
  }

  function activeRuntime() {
    return state.profiles[state.profileKey];
  }

  function formatSpeed(mbs) {
    if (mbs < 1) {
      const rawKbps = Math.round(mbs * 1024);
      const bounded = state.capKbps > 0 && state.capKbps < 1024 ? Math.min(state.capKbps, rawKbps) : rawKbps;
      return bounded + ' KB/s';
    }
    const maxMbs = state.capKbps > 0 ? capToMBs(state.capKbps) : Infinity;
    return Math.min(mbs, maxMbs).toFixed(1) + ' MB/s';
  }

  function formatEta(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return 'ETA 00:00';
    const clamped = Math.min(3599, Math.ceil(seconds));
    const m = String(Math.floor(clamped / 60)).padStart(2, '0');
    const s = String(clamped % 60).padStart(2, '0');
    return 'ETA ' + m + ':' + s;
  }

  function buildDiagnosticsPayload() {
    const p = activeProfile();
    const capLabel = formatCapLabel(state.capKbps);

    if (state.diagMode === 'blocked') {
      const blocked = english
        ? {
            guard: 'Siphra Redaction Gate (Pre-Export)',
            status: '6 sensitive patterns stripped before export',
            intercepted: {
              apiToken: 'BLOCKED -> [REDACTED]',
              extensionToken: 'BLOCKED -> [REDACTED]',
              cookieHeader: 'BLOCKED -> Cookie=[REDACTED]',
              proxyCredentials: 'BLOCKED -> http://[REDACTED]@proxy.local:8080',
              signedCloudUrl: 'BLOCKED -> X-Amz-Signature=[REDACTED]',
              localUserPath: 'BLOCKED -> <USER_HOME>\\Downloads\\' + p.filename
            }
          }
        : {
            koruma: 'Siphra Sansür Kapısı (Dışa Aktarım Öncesi)',
            durum: '6 hassas desen dışa aktarım öncesi temizlendi',
            engellenenler: {
              apiToken: 'ENGELLENDİ -> [REDACTED]',
              extensionToken: 'ENGELLENDİ -> [REDACTED]',
              cookieHeader: 'ENGELLENDİ -> Cookie=[REDACTED]',
              proxyParolasi: 'ENGELLENDİ -> http://[REDACTED]@proxy.local:8080',
              imzaliBulutUrl: 'ENGELLENDİ -> X-Amz-Signature=[REDACTED]',
              kullaniciYolu: 'ENGELLENDİ -> <USER_HOME>\\Downloads\\' + p.filename
            }
          };
      return JSON.stringify(blocked, null, 2);
    }

    const payload = {
      app: 'Siphra',
      version: '0.2.0-beta',
      activeTask: {
        file: p.filename,
        protocol: p.protocol,
        lanes: p.lanes,
        limiter: p.limiterEngine,
        speedCap: capLabel
      },
      memory: {
        privateMB: 29.95,
        workingSetMB: 48.81,
        idleCpuPercent: 0.0
      },
      redaction: {
        apiToken: '[REDACTED]',
        cookie: '[REDACTED]',
        proxy: 'http://[REDACTED]@proxy.local:8080',
        signedParam: 'X-Amz-Signature=[REDACTED]',
        outputPath: '<USER_HOME>\\Downloads\\' + p.filename
      }
    };
    return JSON.stringify(payload, null, 2);
  }

  function renderLanesStructure() {
    if (!lanesGridEl) return;
    const p = activeProfile();
    lanesGridEl.innerHTML = '';
    for (let i = 0; i < p.lanes; i++) {
      const isSteal = p.stealLanes.includes(i);
      const lane = document.createElement('div');
      lane.className = 'lane-item' + (isSteal ? ' is-steal' : '');
      lane.innerHTML =
        '<span class="lane-id">L' + String(i + 1).padStart(2, '0') + '</span>' +
        '<div class="lane-bar"><div class="lane-fill"></div></div>';
      lanesGridEl.appendChild(lane);
    }
  }

  function updateSparkline() {
    if (!sparkLineEl || !sparkAreaEl) return;
    const width = 560;
    const height = 116;
    const maxScale = 56;
    const pts = state.samples.map((val, idx) => {
      const x = (idx / (state.samples.length - 1)) * width;
      const clamped = Math.max(0.2, Math.min(maxScale, val));
      const y = height - 10 - (clamped / maxScale) * (height - 22);
      return [x, y];
    });
    const lineD = pts
      .map((pt, i) => (i === 0 ? 'M' : 'L') + pt[0].toFixed(1) + ',' + pt[1].toFixed(1))
      .join(' ');
    const areaD = lineD + ` L${width},${height} L0,${height} Z`;
    sparkLineEl.setAttribute('d', lineD);
    sparkAreaEl.setAttribute('d', areaD);

    if (capLineEl) {
      const capMBs = capToMBs(state.capKbps);
      if (capMBs > 0) {
        const capY = height - 10 - (Math.min(maxScale, capMBs) / maxScale) * (height - 22);
        capLineEl.setAttribute('y1', capY.toFixed(1));
        capLineEl.setAttribute('y2', capY.toFixed(1));
        capLineEl.setAttribute('opacity', '0.85');
      } else {
        capLineEl.setAttribute('opacity', '0');
      }
    }
  }

  function renderSimulationUI() {
    if (!simRoot) return;
    const p = activeProfile();
    const rt = activeRuntime();

    filenameEl.textContent = p.filename;
    protocolEl.textContent = p.protocol;
    engineTagEl.textContent = english ? p.engineEn : p.engineTr;
    sizeEl.textContent = p.sizeMB.toFixed(1) + ' MB';

    const pct = rt.progress * 100;
    const doneMB = p.sizeMB * rt.progress;
    const remainingMB = Math.max(0, p.sizeMB - doneMB);
    const etaSec = rt.speed > 0.05 ? remainingMB / rt.speed : 0;

    speedEl.textContent = formatSpeed(rt.speed);
    etaEl.textContent = formatEta(etaSec);
    downloadedEl.textContent = `${doneMB.toFixed(1)} / ${p.sizeMB.toFixed(1)} MB`;
    pctEl.textContent = pct.toFixed(1) + '%';
    progressBarEl.setAttribute('aria-valuenow', String(Math.round(pct)));
    progressFillEl.style.width = pct.toFixed(1) + '%';

    if (state.capKbps === 0) {
      capStatusEl.textContent = english ? 'Uncapped · Work-stealing active' : 'Limitsiz · İş çalma etkin';
      limitNoteEl.textContent = english ? 'No ceiling applied' : 'Üst sınır uygulanmıyor';
    } else {
      const capStr = formatCapLabel(state.capKbps);
      capStatusEl.textContent = english ? `Throttled at ${capStr}` : `${capStr} sınırında`;
      limitNoteEl.textContent = english ? `Ceiling active: ${capStr}` : `Aktif üst sınır: ${capStr}`;
    }

    lanesLabelEl.textContent = english
      ? `Active Parallel Segments (${p.lanes})`
      : `Aktif Paralel Parçalar (${p.lanes})`;

    const fills = lanesGridEl.querySelectorAll('.lane-fill');
    fills.forEach((fill, idx) => {
      const wave = 0.08 * Math.sin(state.phase * 1.9 + idx * 0.85);
      const lanePct = Math.max(12, Math.min(100, (rt.progress + wave) * 100));
      fill.style.width = lanePct.toFixed(1) + '%';
    });

    updateSparkline();
    const nextDiag = buildDiagnosticsPayload();
    if (diagOutputEl.textContent !== nextDiag) {
      diagOutputEl.textContent = nextDiag;
    }
    updatePauseButton();
  }

  function emitSimUpdate() {
    const p = activeProfile();
    const rt = activeRuntime();
    const snapshot = {
      profileKey: state.profileKey,
      lanes: p.lanes,
      stealLanes: p.stealLanes,
      capKbps: state.capKbps,
      speedMBs: rt.speed,
      paused: state.paused
    };
    window.__siphraState = snapshot;
    window.dispatchEvent(new CustomEvent('siphra:sim-update', { detail: snapshot }));
  }

  function updatePauseButton() {
    if (!pauseBtn) return;
    pauseBtn.hidden = reducedMotion.matches;
    pauseBtn.classList.toggle('is-paused', state.paused);
    pauseBtn.textContent = english
      ? (state.paused ? 'Resume' : 'Pause')
      : (state.paused ? 'Devam Et' : 'Duraklat');
    pauseBtn.setAttribute(
      'aria-label',
      english
        ? (state.paused ? 'Resume transfer simulation' : 'Pause transfer simulation')
        : (state.paused ? 'İndirme simülasyonunu devam ettir' : 'İndirme simülasyonunu duraklat')
    );
    emitSimUpdate();
  }

  let surgePillTimer = 0;

  function renderSnifferUI() {
    if (snifferExtEl) {
      snifferExtEl.textContent = english ? state.snifferExtEn : state.snifferExtTr;
    }
    if (snifferHostEl) {
      snifferHostEl.textContent = state.snifferHost;
    }
    for (const chip of presetChips) {
      const active = chip.dataset.sniffPreset === state.activePreset;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-pressed', String(active));
    }
    for (const chip of qualityChips) {
      const active = chip.dataset.quality === state.activeQuality;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-pressed', String(active));
    }
  }

  function triggerSniffSurge(announceTr, announceEn) {
    const p = activeProfile();
    const rt = activeRuntime();
    const capMBs = capToMBs(state.capKbps);
    const burstSpeed = capMBs > 0 ? Math.min(p.nativeSpeed, capMBs) : Math.min(55.5, p.nativeSpeed * 1.15);
    rt.speed = burstSpeed;
    for (let i = 0; i < 4; i++) {
      state.samples.shift();
      state.samples.push(burstSpeed * (0.94 + i * 0.02));
    }
    if (snifferPillEl) {
      snifferPillEl.classList.remove('is-surging');
      void snifferPillEl.offsetWidth;
      snifferPillEl.classList.add('is-surging');
      clearTimeout(surgePillTimer);
      surgePillTimer = setTimeout(() => {
        snifferPillEl.classList.remove('is-surging');
      }, 1150);
    }
    renderSnifferUI();
    renderLanesStructure();
    renderSimulationUI();
    window.dispatchEvent(new CustomEvent('siphra:sim-surge', {
      detail: {
        intensity: 1.0,
        profileKey: state.profileKey,
        lanes: p.lanes,
        speedMBs: rt.speed
      }
    }));
    if (srStatus && (announceTr || announceEn)) {
      srStatus.textContent = '';
      srStatus.textContent = english ? announceEn : announceTr;
    }
  }

  function syncSourceTabs() {
    for (const tab of sourceTabs) {
      const active = tab.dataset.profile === state.profileKey;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-pressed', String(active));
    }
  }

  function applySniffPreset(presetKey) {
    const preset = SNIFF_PRESETS[presetKey];
    if (!preset) return;
    state.activePreset = presetKey;
    state.activeQuality = preset.qualityKey || '';
    state.profileKey = preset.profileKey;
    state.snifferExtTr = preset.extTr;
    state.snifferExtEn = preset.extEn;
    state.snifferHost = preset.host;
    if (urlInputEl) urlInputEl.value = preset.url;

    if (preset.override) {
      state.overrideProfile = { ...preset.override };
    } else if (preset.qualityKey && QUALITY_MODES[preset.qualityKey]) {
      state.overrideProfile = { ...QUALITY_MODES[preset.qualityKey] };
    } else {
      state.overrideProfile = null;
    }
    state.profiles[state.profileKey].progress = 0.14;
    syncSourceTabs();
    triggerSniffSurge(
      `Bağlantı yakalandı: ${activeProfile().filename}`,
      `Sniffed stream: ${activeProfile().filename}`
    );
  }

  function applyQualityChip(qualityKey) {
    const q = QUALITY_MODES[qualityKey];
    if (!q) return;
    state.activeQuality = qualityKey;
    state.profileKey = q.profileKey;
    state.overrideProfile = { ...q };
    state.snifferExtTr = 'Zen .xpi · Format Seçildi';
    state.snifferExtEn = 'Zen .xpi · Format Selected';
    state.snifferHost = `${q.protocol} · ${q.lanes}x`;
    state.profiles[state.profileKey].progress = 0.18;
    syncSourceTabs();
    triggerSniffSurge(
      `Kalite seçildi: ${q.filename}`,
      `Format selected: ${q.filename}`
    );
  }

  function sniffCustomUrl(rawUrl) {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed) {
      applySniffPreset('yt4k');
      return;
    }
    const lower = trimmed.toLowerCase();
    if (lower.includes('youtube.com') || lower.includes('youtu.be')) {
      applySniffPreset('yt4k');
      if (urlInputEl) urlInputEl.value = trimmed;
      return;
    }
    if (lower.includes('twitch.tv') || lower.includes('.m3u8') || lower.includes('hls')) {
      applySniffPreset('twitch');
      if (urlInputEl) urlInputEl.value = trimmed;
      return;
    }

    let host = 'mirror.example.net';
    let filename = 'Captured_Package_Win64.zip';
    try {
      const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : 'https://' + trimmed;
      const parsed = new URL(normalized);
      host = parsed.hostname || host;
      const seg = parsed.pathname.split('/').filter(Boolean).pop();
      if (seg && seg.includes('.')) {
        filename = seg.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 48);
      }
    } catch {}

    state.activePreset = '';
    state.activeQuality = '';
    state.profileKey = 'zip';
    state.snifferExtTr = 'Chromium MV3 · Bağlantı Yakalandı';
    state.snifferExtEn = 'Chromium MV3 · URL Sniffed';
    state.snifferHost = `${host} · 16x Range`;
    state.overrideProfile = {
      filename,
      protocol: 'HTTPS · 16x Range',
      engineTr: 'HTTP 16 Kanallı Motor',
      engineEn: 'HTTP 16-Lane Engine',
      lanes: 16,
      sizeMB: 1280,
      nativeSpeed: 52.4,
      stealLanes: [2, 6, 11, 14],
      diagEndpoint: trimmed,
      limiterEngine: 'http-token-bucket'
    };
    state.profiles.zip.progress = 0.12;
    syncSourceTabs();
    triggerSniffSurge(
      `Bağlantı yakalandı: ${filename}`,
      `Sniffed URL: ${filename}`
    );
  }

  function switchProfile(key) {
    if (!PROFILES[key]) return;
    state.profileKey = key;
    state.overrideProfile = null;
    state.activePreset = '';
    state.activeQuality = '';
    syncSourceTabs();
    renderSnifferUI();
    const p = activeProfile();
    const rt = activeRuntime();
    const capMBs = capToMBs(state.capKbps);
    const seed = capMBs > 0 ? Math.min(p.nativeSpeed, capMBs) : p.nativeSpeed;
    rt.speed = seed;
    state.samples = Array.from({ length: 48 }, (_, i) => seed * (0.94 + 0.06 * Math.sin(i * 0.4)));
    renderLanesStructure();
    renderSimulationUI();
    window.dispatchEvent(new CustomEvent('siphra:lang-change', { detail: { english } }));
  }

  function setSpeedCap(kbps) {
    state.capKbps = kbps;
    for (const btn of capBtns) {
      const active = Number(btn.dataset.capKbps) === kbps;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    const p = activeProfile();
    const rt = activeRuntime();
    const capMBs = capToMBs(kbps);
    const targetSpeed = capMBs > 0 ? Math.min(p.nativeSpeed, capMBs) : p.nativeSpeed;
    if (capMBs > 0 && rt.speed > capMBs) {
      rt.speed = capMBs;
    } else if (state.paused || reducedMotion.matches) {
      rt.speed = targetSpeed;
    }
    if (state.paused || reducedMotion.matches) {
      for (let i = 0; i < 6; i++) {
        state.samples.shift();
        state.samples.push(rt.speed * (0.97 + 0.03 * Math.sin(i)));
      }
    }
    renderSimulationUI();
    window.dispatchEvent(new CustomEvent('siphra:lang-change', { detail: { english } }));
  }

  function setDiagMode(mode) {
    state.diagMode = mode;
    for (const btn of diagModeBtns) {
      const active = btn.dataset.diagMode === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    if (diagOutputEl) diagOutputEl.textContent = buildDiagnosticsPayload();
  }

  for (const tab of sourceTabs) {
    tab.addEventListener('click', () => switchProfile(tab.dataset.profile));
  }
  for (const btn of capBtns) {
    btn.addEventListener('click', () => setSpeedCap(Number(btn.dataset.capKbps)));
  }
  for (const btn of diagModeBtns) {
    btn.addEventListener('click', () => setDiagMode(btn.dataset.diagMode));
  }
  for (const chip of presetChips) {
    chip.addEventListener('click', () => applySniffPreset(chip.dataset.sniffPreset));
  }
  for (const chip of qualityChips) {
    chip.addEventListener('click', () => applyQualityChip(chip.dataset.quality));
  }
  if (sniffBtn) {
    sniffBtn.addEventListener('click', () => sniffCustomUrl(urlInputEl ? urlInputEl.value : ''));
  }
  if (urlInputEl) {
    urlInputEl.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        sniffCustomUrl(urlInputEl.value);
      }
    });
  }

  // Interactive Multi-Thread Speed & RAM Savings Calculator
  const calcState = {
    mbps: 250,
    sizeGB: 10
  };

  function formatCalcDuration(totalSec) {
    const sec = Math.max(1, Math.round(totalSec));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (english) {
      if (h > 0) return `${h}h ${m}m`;
      if (m > 0) return `${m}m ${s}s`;
      return `${s}s`;
    }
    if (h > 0) return `${h} sa ${m} dk`;
    if (m > 0) return `${m} dk ${s} sn`;
    return `${s} sn`;
  }

  function renderCalculator() {
    if (!calcSlider) return;
    const mbps = calcState.mbps;
    const sizeGB = calcState.sizeGB;
    const lineMBs = mbps / 8;
    const siphraMBs = lineMBs * 0.92;
    const singleEff = Math.max(0.26, Math.min(0.46, 0.46 - ((mbps - 50) / 950) * 0.2));
    const browserMBs = lineMBs * singleEff;

    const totalMB = sizeGB * 1000;
    const siphraSec = totalMB / siphraMBs;
    const browserSec = totalMB / browserMBs;
    const savedSec = Math.max(0, browserSec - siphraSec);
    const speedup = browserSec / siphraSec;

    const sliderPct = ((mbps - 50) / 950) * 100;
    calcSlider.style.setProperty('--slider-pct', sliderPct.toFixed(1) + '%');

    if (calcSpeedValEl) calcSpeedValEl.textContent = `${mbps} Mbps`;
    if (calcSpeedMbsEl) calcSpeedMbsEl.textContent = `${lineMBs.toFixed(1)} MB/s`;
    if (calcSavedTimeEl) calcSavedTimeEl.textContent = formatCalcDuration(savedSec);
    if (calcSpeedupEl) {
      calcSpeedupEl.textContent = english
        ? `${speedup.toFixed(1)}x faster`
        : `${speedup.toFixed(1)}x daha hızlı`;
    }
    if (calcSiphraRateEl) {
      calcSiphraRateEl.textContent = english
        ? `${siphraMBs.toFixed(1)} MB/s · 16 lanes`
        : `${siphraMBs.toFixed(1)} MB/s · 16 kanal`;
    }
    if (calcBrowserRateEl) {
      calcBrowserRateEl.textContent = english
        ? `${browserMBs.toFixed(1)} MB/s · 1 lane`
        : `${browserMBs.toFixed(1)} MB/s · 1 kanal`;
    }
    if (calcSiphraTimeEl) calcSiphraTimeEl.textContent = formatCalcDuration(siphraSec);
    if (calcBrowserTimeEl) calcBrowserTimeEl.textContent = formatCalcDuration(browserSec);

    const siphraBarPct = Math.max(12, Math.min(88, (siphraSec / browserSec) * 100));
    if (calcSiphraBarEl) calcSiphraBarEl.style.width = siphraBarPct.toFixed(1) + '%';
    if (calcBrowserBarEl) calcBrowserBarEl.style.width = '100%';

    for (const btn of calcSizeBtns) {
      const active = Number(btn.dataset.sizeGb) === sizeGB;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  if (calcSlider) {
    calcSlider.addEventListener('input', () => {
      calcState.mbps = Number(calcSlider.value) || 250;
      renderCalculator();
    });
  }
  for (const btn of calcSizeBtns) {
    btn.addEventListener('click', () => {
      calcState.sizeGB = Number(btn.dataset.sizeGb) || 10;
      renderCalculator();
    });
  }
  if (diagCopyBtn) {
    const diagCopyTr = diagCopyBtn.textContent;
    diagCopyBtn.addEventListener('click', async () => {
      try {
        await writeClipboard(buildDiagnosticsPayload());
        flashCopyButton(diagCopyBtn, () => (english ? diagCopyBtn.dataset.en : diagCopyTr));
      } catch {}
    });
  }

  let rafId = 0;
  function tick(now) {
    if (!state.lastFrame) state.lastFrame = now;
    const dt = Math.min(0.12, (now - state.lastFrame) / 1000);
    state.lastFrame = now;
    state.phase += dt;

    const p = activeProfile();
    const rt = activeRuntime();
    const jitter = Math.sin(state.phase * 2.1) * 0.55 + Math.cos(state.phase * 3.7) * 0.45;
    const capMBs = capToMBs(state.capKbps);
    const cap = capMBs > 0 ? capMBs : Infinity;
    const target = Math.min(
      p.nativeSpeed * (1 + jitter * 0.03),
      cap * (1 - Math.abs(jitter) * 0.012)
    );
    rt.speed += (target - rt.speed) * (1 - Math.exp(-dt / 0.32));

    // Scale simulated download rate so users watch visible movement cleanly
    rt.progress += (rt.speed * dt * 0.16) / p.sizeMB;
    if (rt.progress >= 0.995) rt.progress = 0.08;

    state.sampleAcc += dt;
    if (state.sampleAcc >= 0.16) {
      state.sampleAcc = 0;
      state.samples.shift();
      state.samples.push(rt.speed);
    }

    renderSimulationUI();
    rafId = requestAnimationFrame(tick);
  }

  function syncLoop() {
    cancelAnimationFrame(rafId);
    state.lastFrame = 0;
    updatePauseButton();
    if (!simRoot || !state.visible || document.hidden || state.paused || reducedMotion.matches) return;
    rafId = requestAnimationFrame(tick);
  }

  if (pauseBtn) {
    pauseBtn.addEventListener('click', () => {
      state.paused = !state.paused;
      syncLoop();
    });
  }

  reducedMotion.addEventListener('change', syncLoop);
  document.addEventListener('visibilitychange', syncLoop);
  if (simRoot && 'IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => {
      state.visible = entry.isIntersecting;
      syncLoop();
    }, { threshold: 0.08 }).observe(simRoot);
  }

  // Bilingual TR / EN switch
  function setLanguage(en) {
    english = Boolean(en);
    document.documentElement.lang = english ? 'en' : 'tr';
    document.title = 'Siphra Beta · ' + (english ? 'Download manager for Windows' : 'Windows indirme yöneticisi');
    if (metaDescription) {
      metaDescription.setAttribute('content', english ? metaDescEn : metaDescTr);
    }
    if (languageBtn) {
      languageBtn.textContent = english ? 'TR' : 'EN';
      languageBtn.lang = english ? 'tr' : 'en';
      languageBtn.setAttribute('aria-label', english ? 'TR · Türkçe' : 'EN · English');
    }
    for (const item of textNodes) {
      if (!item.node.classList.contains('is-copied')) {
        item.node.textContent = english ? item.en : item.tr;
      }
    }
    for (const item of labelNodes) {
      item.node.setAttribute('aria-label', english ? item.en : item.tr);
    }
    for (const item of altNodes) {
      item.node.setAttribute('alt', english ? item.en : item.tr);
    }
    for (const item of placeholderNodes) {
      item.node.setAttribute('placeholder', english ? item.en : item.tr);
    }
    renderSnifferUI();
    renderCalculator();
    renderSimulationUI();
    window.dispatchEvent(new CustomEvent('siphra:lang-change', { detail: { english } }));
  }

  if (languageBtn) {
    languageBtn.hidden = false;
    languageBtn.addEventListener('click', () => {
      setLanguage(!english);
      try {
        localStorage.setItem('siphra_site_lang', document.documentElement.lang);
      } catch {}
    });
  }

  renderLanesStructure();
  renderSnifferUI();
  renderCalculator();
  try {
    setLanguage(localStorage.getItem('siphra_site_lang') === 'en');
  } catch {
    setLanguage(false);
  }
  syncLoop();
})();
