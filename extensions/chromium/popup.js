/* Siphra Popup Controller (Zen Browser / Firefox & Chromium) */
(() => {
  'use strict';

  const api = globalThis.browser ?? globalThis.chrome;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const I18N = {
    tr: {
      quality: 'Kalite',
      openAppTitle: 'Siphra Uygulamasını Aç',
      openAppShort: "Siphra'yı Aç",
      telemetryActive: 'Aktif',
      statusChecking: 'Kontrol ediliyor',
      statusOnline: 'Bağlı',
      statusOffline: 'Çevrimdışı',
      permMissing: 'Site izinleri eksik: Video yakalama ve otomatik indirme için izin gerekli.',
      permGrant: 'İzinleri Etkinleştir',
      autoCaptureTitle: 'Otomatik İndirme Yakalama',
      autoCaptureDesc: 'Siphra masaüstü uygulaması açıkken desteklenen indirmeleri ona aktarır.',
      excludeSiteTitle: 'Bu Siteyi Hariç Tut',
      activePageMedia: 'Aktif Sayfa Medyası',
      probeTitle: 'Mevcut kaliteleri ve dosya boyutlarını tara',
      probeQualities: 'Kaliteleri Tara',
      probing: 'Taranıyor...',
      pageLoading: 'Sayfa yükleniyor...',
      activeTabFallback: 'Aktif Sekme',
      noActiveTab: 'Aktif sekme bulunamadı',
      qBest: 'En iyi kalite',
      q2160: '4K Ultra HD (2160p)',
      q1440: '2K QHD (1440p)',
      q1080: '1080p Full HD (MP4)',
      q720: '720p HD (MP4)',
      q480: '480p SD',
      qMp3: 'Sadece Ses (MP3)',
      downloadPageVideo: 'Videoyu indir',
      sending: 'Gönderiliyor...',
      sniffedStreams: 'Yakalanan Akışlar',
      clearTitle: 'Listeyi Temizle',
      clear: 'Temizle',
      emptyStreams: 'Bu sekmede henüz .m3u8, .mpd veya video akışı yakalanmadı. Sayfadaki videoyu oynatmayı deneyin.',
      emptyYtdlp: "Bu sayfadaki seçenekleri görmek için Kaliteleri Tara düğmesini kullan.",
      downloadWithSiphra: 'Siphra ile İndir',
      toastStreamSent: "Akış Siphra'ya gönderildi.",
      toastAppOffline: 'Siphra masaüstü uygulaması çevrimdışı.',
      toastPermsGranted: 'Site izinleri etkinleştirildi.',
      toastPermsFailed: 'İzin penceresi açılamadı.',
      toastCaptureOn: 'Otomatik yakalama açıldı.',
      toastCaptureOff: 'Otomatik yakalama kapatıldı.',
      toastHttpOnlyProbe: 'Yalnızca HTTP/HTTPS sayfaları taranabilir.',
      toastHttpOnlyDl: 'Yalnızca HTTP/HTTPS sayfaları indirilebilir.',
      toastProbeFailed: 'Kalite taraması başarısız.',
      toastProbeCount: (n) => `${n} kalite seçeneği bulundu.`,
      toastDirectFile: 'Sayfa doğrudan indirilebilir dosya olarak algılandı.',
      toastVideoSent: "Video Siphra'ya gönderildi.",
      toastCleared: 'Sekme akış listesi temizlendi.',
      toastSiteExcluded: (h) => `${h} hariç tutuldu.`,
      toastSiteIncluded: (h) => `${h} için yakalama etkinleştirildi.`,
      pairTitle: 'Masaüstü Köprü Eşleştirmesi',
      pairNeeded: 'Eşleştirme Gerekli',
      pairPlaceholder: 'Ayarlar > Eklenti kodunu girin',
      pairBtn: 'Eşleştir',
      manualPairToggle: 'Manuel Kod ile Eşleştir',
      toastPairOk: 'Eklenti masaüstü uygulamasıyla eşleştirildi.',
      toastPairFail: 'Eşleştirme başarısız.'
    },
    en: {
      quality: 'Quality',
      openAppTitle: 'Open Siphra App',
      openAppShort: 'Open Siphra',
      telemetryActive: 'Active',
      statusChecking: 'Checking',
      statusOnline: 'Connected',
      statusOffline: 'Offline',
      permMissing: 'Site permissions missing: access is required for video capture and interception.',
      permGrant: 'Enable Permissions',
      autoCaptureTitle: 'Auto Download Interception',
      autoCaptureDesc: 'Forward supported downloads when the Siphra desktop app is running.',
      excludeSiteTitle: 'Exclude This Site',
      activePageMedia: 'Active Page Media',
      probeTitle: 'Scan available qualities and file sizes',
      probeQualities: 'Scan Qualities',
      probing: 'Scanning...',
      pageLoading: 'Loading page...',
      activeTabFallback: 'Active Tab',
      noActiveTab: 'No active tab found',
      qBest: 'Best available',
      q2160: '4K Ultra HD (2160p)',
      q1440: '2K QHD (1440p)',
      q1080: '1080p Full HD (MP4)',
      q720: '720p HD (MP4)',
      q480: '480p SD',
      qMp3: 'Audio Only (MP3)',
      downloadPageVideo: 'Download video',
      sending: 'Sending...',
      sniffedStreams: 'Captured Streams',
      clearTitle: 'Clear List',
      clear: 'Clear',
      emptyStreams: 'No .m3u8, .mpd or video streams captured in this tab yet. Try playing the video.',
      emptyYtdlp: "Use the scan button above to check available formats.",
      downloadWithSiphra: 'Download with Siphra',
      toastStreamSent: 'Stream sent to Siphra.',
      toastAppOffline: 'Siphra desktop app is offline.',
      toastPermsGranted: 'Site permissions enabled.',
      toastPermsFailed: 'Could not open permissions prompt.',
      toastCaptureOn: 'Auto-interception enabled.',
      toastCaptureOff: 'Auto-interception paused.',
      toastHttpOnlyProbe: 'Only HTTP/HTTPS pages can be scanned.',
      toastHttpOnlyDl: 'Only HTTP/HTTPS pages can be downloaded.',
      toastProbeFailed: 'Quality scan failed.',
      toastProbeCount: (n) => `${n} quality options found.`,
      toastDirectFile: 'Page detected as a direct downloadable file.',
      toastVideoSent: 'Video sent to Siphra.',
      toastCleared: 'Tab stream list cleared.',
      toastSiteExcluded: (h) => `${h} excluded.`,
      toastSiteIncluded: (h) => `Capture enabled for ${h}.`,
      pairTitle: 'Desktop Bridge Pairing',
      pairNeeded: 'Pairing Required',
      pairPlaceholder: 'Enter code from Settings > Extension',
      pairBtn: 'Pair',
      manualPairToggle: 'Pair with Manual Code',
      toastPairOk: 'Extension paired with desktop app.',
      toastPairFail: 'Pairing failed.'
    }
  };

  const els = {
    btnLangToggle: document.getElementById('btn-lang-toggle'),
    statusBadge: document.getElementById('status-badge'),
    statusText: document.getElementById('status-text'),
    btnOpenApp: document.getElementById('btn-open-app'),
    permBanner: document.getElementById('perm-banner'),
    btnGrantPerm: document.getElementById('btn-grant-perm'),
    toggleAutoCapture: document.getElementById('toggle-autocapture'),
    siteExcludeRow: document.getElementById('site-exclude-row'),
    siteHostLabel: document.getElementById('site-host-label'),
    toggleExcludeSite: document.getElementById('toggle-exclude-site'),
    pageTitle: document.getElementById('page-title'),
    qualitySelect: document.getElementById('quality-select'),
    btnProbePage: document.getElementById('btn-probe-page'),
    btnDownloadPage: document.getElementById('btn-download-page'),
    streamCount: document.getElementById('stream-count'),
    btnClearStreams: document.getElementById('btn-clear-streams'),
    streamsList: document.getElementById('streams-list'),
    pairRow: document.getElementById('pair-row'),
    pairCodeInput: document.getElementById('pair-code-input'),
    btnPairSubmit: document.getElementById('btn-pair-submit'),
    btnToggleManualPair: document.getElementById('btn-toggle-manual-pair'),
    telemetryActiveDot: document.getElementById('telemetry-active-dot'),
    telemetryActiveCount: document.getElementById('telemetry-active-count'),
    telemetrySpeed: document.getElementById('telemetry-speed'),
    toast: document.getElementById('toast')
  };

  let currentLang = 'tr';
  let isOnline = false;
  let isPaired = false;
  let telemetryTimer = null;
  let activeTab = null;
  let activeHost = '';
  let lastSniffedState = { streams: [], isYtdlpSite: false };
  let toastTimer = null;

  function t(key, ...args) {
    const dict = I18N[currentLang] || I18N.tr;
    const val = dict[key] ?? I18N.tr[key] ?? key;
    return typeof val === 'function' ? val(...args) : val;
  }

  function applyLanguage(lang) {
    currentLang = lang === 'en' ? 'en' : 'tr';
    document.documentElement.lang = currentLang;
    els.btnLangToggle.textContent = currentLang.toUpperCase();
    for (const node of document.querySelectorAll('[data-i18n]')) {
      const k = node.getAttribute('data-i18n');
      if (k) node.textContent = t(k);
    }
    for (const node of document.querySelectorAll('[data-i18n-title]')) {
      const k = node.getAttribute('data-i18n-title');
      if (k) node.setAttribute('title', t(k));
    }
    for (const node of document.querySelectorAll('[data-i18n-placeholder]')) {
      const k = node.getAttribute('data-i18n-placeholder');
      if (k) node.setAttribute('placeholder', t(k));
    }
    renderPicker();
    renderConnection(isOnline, isPaired);
    if (activeTab) {
      els.pageTitle.textContent = activeTab.title || activeTab.url || t('activeTabFallback');
    } else {
      els.pageTitle.textContent = t('noActiveTab');
    }
    renderStreams(lastSniffedState.streams, lastSniffedState.isYtdlpSite);
  }

  function createSvgIcon(paths, size = 14, color = 'currentColor') {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', color);
    svg.setAttribute('stroke-width', '1.5');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const def of paths) {
      const node = document.createElementNS(SVG_NS, def.tag);
      for (const [k, v] of Object.entries(def.attrs)) {
        node.setAttribute(k, v);
      }
      svg.appendChild(node);
    }
    return svg;
  }

  function makeDownloadSvg(size = 13) {
    return createSvgIcon([
      { tag: 'path', attrs: { d: 'M12 3v12' } },
      { tag: 'path', attrs: { d: 'm7 10 5 5 5-5' } },
      { tag: 'path', attrs: { d: 'M5 21h14' } }
    ], size);
  }

  function makeSearchSvg(size = 12) {
    return createSvgIcon([
      { tag: 'circle', attrs: { cx: '11', cy: '11', r: '7' } },
      { tag: 'path', attrs: { d: 'm21 21-4.3-4.3' } }
    ], size);
  }

  function makeStatusSvg(kind) {
    if (kind === 'success') {
      return createSvgIcon([{ tag: 'path', attrs: { d: 'M20 6 9 17l-5-5' } }], 13, '#10B981');
    }
    return createSvgIcon([
      { tag: 'path', attrs: { d: 'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z' } },
      { tag: 'path', attrs: { d: 'M12 9v4' } },
      { tag: 'path', attrs: { d: 'M12 17h.01' } }
    ], 13, '#F59E0B');
  }

  function isHttpTab(url) {
    return typeof url === 'string' && (url.startsWith('http://') || url.startsWith('https://'));
  }

  function sendMsg(payload) {
    return new Promise((resolve) => {
      try {
        const ret = api.runtime.sendMessage(payload, (resp) => {
          if (api.runtime.lastError) {
            resolve({ ok: false, error: api.runtime.lastError.message });
          } else {
            resolve(resp || { ok: false });
          }
        });
        if (ret && typeof ret.then === 'function') {
          ret.then(resolve).catch((err) => resolve({ ok: false, error: err?.message }));
        }
      } catch (err) {
        resolve({ ok: false, error: err?.message });
      }
    });
  }

  function queryActiveTab() {
    return new Promise((resolve) => {
      try {
        const ret = api.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          resolve(tabs && tabs[0] ? tabs[0] : null);
        });
        if (ret && typeof ret.then === 'function') {
          ret.then((tabs) => resolve(tabs && tabs[0] ? tabs[0] : null)).catch(() => resolve(null));
        }
      } catch {
        resolve(null);
      }
    });
  }

  function showToast(text, kind = 'success', duration = 2600) {
    els.toast.textContent = '';
    els.toast.appendChild(makeStatusSvg(kind));
    const span = document.createElement('span');
    span.textContent = text;
    els.toast.appendChild(span);
    els.toast.className = `toast ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.classList.add('hidden');
    }, duration);
  }

  function formatSpeed(bps) {
    const val = Number(bps || 0);
    if (!Number.isFinite(val) || val <= 0) return '0 KB/s';
    const kb = val / 1024;
    if (kb < 1024) return `${kb >= 100 ? kb.toFixed(0) : kb.toFixed(1)} KB/s`;
    const mb = kb / 1024;
    return `${mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)} MB/s`;
  }

  function renderConnection(online, paired) {
    isPaired = Boolean(paired);
    renderStatus(online);
  }

  function renderTelemetry(summary, online, paired) {
    renderConnection(online, paired);
    if (!summary || !online) {
      if (els.telemetryActiveCount) els.telemetryActiveCount.textContent = '0';
      if (els.telemetrySpeed) els.telemetrySpeed.textContent = '0 KB/s';
      if (els.telemetryActiveDot) els.telemetryActiveDot.classList.remove('is-active');
      return;
    }
    const active = Number(summary.activeCount || 0);
    const speedBps = Number(summary.currentSpeedBps || 0);
    if (els.telemetryActiveCount) els.telemetryActiveCount.textContent = String(active);
    if (els.telemetrySpeed) els.telemetrySpeed.textContent = formatSpeed(speedBps);
    if (els.telemetryActiveDot) els.telemetryActiveDot.classList.toggle('is-active', active > 0);
  }

  function startTelemetryPolling() {
    if (telemetryTimer) return;
    telemetryTimer = setInterval(() => {
      if (isOnline && isPaired) {
        refreshTelemetry(true, true);
      }
    }, 2500);
  }

  async function refreshTelemetry(online, paired) {
    if (!online || !paired) {
      renderTelemetry(null, online, paired);
      return;
    }
    const res = await sendMsg({ type: 'SIPHRA_GET_SUMMARY' });
    if (res?.ok && res.summary) {
      renderStatus(true);
      renderTelemetry(res.summary, true, true);
    } else if (res?.offline) {
      renderStatus(false);
      renderTelemetry(null, false, isPaired);
    } else if (res?.pairingRequired) {
      renderTelemetry(null, true, false);
      if (els.pairRow) els.pairRow.classList.remove('hidden');
    }
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    let val = bytes;
    let idx = 0;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
  }

  function shortenUrl(rawUrl) {
    try {
      const u = new URL(rawUrl);
      const name = u.pathname.split('/').filter(Boolean).pop() || u.hostname;
      return `${name} (${u.hostname})`;
    } catch {
      return rawUrl;
    }
  }

  function setButtonLabel(btn, iconNode, text) {
    btn.textContent = '';
    if (iconNode) btn.appendChild(iconNode);
    const span = document.createElement('span');
    span.textContent = text;
    btn.appendChild(span);
  }

  function renderStatus(online, autoCapture) {
    isOnline = Boolean(online);
    if (isOnline && isPaired) {
      els.statusBadge.className = 'status-badge online';
      els.statusText.textContent = t('statusOnline');
    } else {
      els.statusBadge.className = 'status-badge offline';
      els.statusText.textContent = t(isOnline ? 'pairNeeded' : 'statusOffline');
    }
    if (typeof autoCapture === 'boolean') {
      els.toggleAutoCapture.checked = autoCapture;
    }
  }

  function renderStreams(streams, isYtdlpSite = false) {
    lastSniffedState = { streams: streams || [], isYtdlpSite: Boolean(isYtdlpSite) };
    els.streamCount.textContent = String(lastSniffedState.streams.length);
    if (!lastSniffedState.streams.length) {
      els.streamsList.textContent = '';
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = isYtdlpSite ? t('emptyYtdlp') : t('emptyStreams');
      els.streamsList.appendChild(empty);
      return;
    }

    els.streamsList.textContent = '';
    for (const s of lastSniffedState.streams) {
      const row = document.createElement('div');
      row.className = 'stream-item';

      const meta = document.createElement('div');
      meta.className = 'stream-meta';

      const badges = document.createElement('div');
      badges.className = 'stream-badges';

      const typeBadge = document.createElement('span');
      typeBadge.className = `type-badge ${s.streamType || 'video'}`;
      typeBadge.textContent = s.qualityHint || (s.streamType || 'VIDEO').toUpperCase();
      badges.appendChild(typeBadge);

      if (s.size) {
        const sizeBadge = document.createElement('span');
        sizeBadge.className = 'size-badge';
        sizeBadge.textContent = formatBytes(s.size);
        badges.appendChild(sizeBadge);
      }

      const urlDiv = document.createElement('div');
      urlDiv.className = 'stream-url';
      urlDiv.title = s.url;
      urlDiv.textContent = shortenUrl(s.url);

      meta.appendChild(badges);
      meta.appendChild(urlDiv);

      const dlBtn = document.createElement('button');
      dlBtn.className = 'btn-dl-small';
      dlBtn.title = t('downloadWithSiphra');
      dlBtn.setAttribute('aria-label', t('downloadWithSiphra'));
      dlBtn.appendChild(makeDownloadSvg(13));
      dlBtn.addEventListener('click', async () => {
        dlBtn.disabled = true;
        const res = await sendMsg({
          type: 'SIPHRA_DOWNLOAD',
          url: s.url,
          pageUrl: s.pageUrl || activeTab?.url || '',
          title: s.pageTitle || activeTab?.title || '',
          tabId: typeof s.tabId === 'number' ? s.tabId : activeTab?.id,
          frameId: typeof s.frameId === 'number' ? s.frameId : 0,
          headers: s.headers || {},
          userInitiated: true,
          source: 'extension-popup'
        });
        dlBtn.disabled = false;
        if (res?.ok) {
          showToast(t('toastStreamSent'), 'success');
        } else {
          if (res?.pairingRequired && els.pairRow) els.pairRow.classList.remove('hidden');
          showToast(res?.error || t('toastAppOffline'), 'warn');
        }
      });

      row.appendChild(meta);
      row.appendChild(dlBtn);
      els.streamsList.appendChild(row);
    }
  }

  async function checkPermissions() {
    if (!api.permissions?.contains) return;
    try {
      const hasAll = await new Promise((resolve) => {
        try {
          const ret = api.permissions.contains({ origins: ['<all_urls>'] }, (ok) => {
            if (api.runtime?.lastError) resolve(true);
            else resolve(Boolean(ok));
          });
          if (ret && typeof ret.then === 'function') {
            ret.then((ok) => resolve(Boolean(ok))).catch(() => resolve(true));
          }
        } catch {
          resolve(true);
        }
      });
      if (!hasAll) {
        els.permBanner.classList.remove('hidden');
      }
    } catch {}
  }

  const picker = els.qualitySelect;
  const list = document.getElementById('quality-options');
  let options = [{ value: 'best', key: 'qBest' }];

  function closePicker(restore = false) {
    list.hidden = true;
    picker.setAttribute('aria-expanded', 'false');
    if (restore) picker.focus();
  }

  function renderPicker() {
    closePicker(list.contains(document.activeElement));
    const selected = options.find(o => o.value === picker.value) || options[0];
    picker.value = selected.value;
    list.replaceChildren(...options.map(option => {
      const row = document.createElement('div');
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(option === selected));
      row.tabIndex = -1;
      row.textContent = option.label || t(option.key);
      if (option === selected) picker.textContent = row.textContent;
      row.onclick = () => {
        picker.value = option.value;
        renderPicker();
        picker.focus();
        picker.dispatchEvent(new Event('change', { bubbles: true }));
      };
      return row;
    }));
  }

  function openPicker() {
    list.hidden = false;
    picker.setAttribute('aria-expanded', 'true');
    list.querySelector('[aria-selected=true]').focus();
  }

  picker.onclick = () => list.hidden ? openPicker() : closePicker();
  picker.onkeydown = event => {
    if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      openPicker();
    }
  };
  list.onkeydown = event => {
    const rows = [...list.children];
    const i = rows.indexOf(event.target);
    const positions = { Home: 0, End: rows.length - 1, ArrowDown: i + 1, ArrowUp: i - 1 };
    if (event.key === 'Tab') return closePicker(true);
    if (event.key === 'Escape') closePicker(true);
    else if (event.key === 'Enter' || event.key === ' ') event.target.click();
    else if (Object.hasOwn(positions, event.key)) rows[(positions[event.key] + rows.length) % rows.length].focus();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  document.addEventListener('pointerdown', e => {
    if (!picker.parentElement.contains(e.target)) closePicker();
  });
  picker.parentElement.addEventListener('focusout', e => {
    if (!picker.parentElement.contains(e.relatedTarget)) closePicker();
  });
  new MutationObserver(() => {
    els.btnToggleManualPair.setAttribute('aria-expanded', String(!els.pairRow.classList.contains('hidden')));
  }).observe(els.pairRow, { attributes: true, attributeFilter: ['class'] });
  renderPicker();

  async function init() {
    await checkPermissions();
    activeTab = await queryActiveTab();
    const validHttp = isHttpTab(activeTab?.url);
    if (activeTab) {
      els.pageTitle.textContent = activeTab.title || activeTab.url || t('activeTabFallback');
      els.btnProbePage.disabled = !validHttp;
      els.btnDownloadPage.disabled = !validHttp;
      if (validHttp) {
        try {
          activeHost = new URL(activeTab.url).hostname.toLowerCase();
          els.siteHostLabel.textContent = activeHost;
          els.siteExcludeRow.classList.remove('hidden');
        } catch {}
      }
    } else {
      els.pageTitle.textContent = t('noActiveTab');
      els.btnProbePage.disabled = true;
      els.btnDownloadPage.disabled = true;
    }

    if (/(^|\.)(youtube\.com|youtu\.be)$/.test(activeHost)) {
      options.push(...['2160','1440','1080','720','480'].map(h => ({ value: h+'p', key: 'q'+h })),
        { value: 'audio-mp3', key: 'qMp3' });
      els.qualitySelect.value = '1080p';
    }
    renderPicker();
    const [statusRes, prefs, sniffRes] = await Promise.all([
      sendMsg({ type: 'SIPHRA_STATUS' }),
      activeHost
        ? sendMsg({ type: 'SIPHRA_GET_SITE_PREFS', hostname: activeHost, url: activeTab?.url })
        : Promise.resolve(null),
      sendMsg({
        type: 'SIPHRA_GET_SNIFFED',
        tabId: activeTab?.id,
        pageUrl: activeTab?.url
      })
    ]);

    if (statusRes?.language) {
      applyLanguage(statusRes.language);
    }
    if (prefs?.ok) {
      els.toggleExcludeSite.checked = Boolean(prefs.excluded);
      if (prefs.language) applyLanguage(prefs.language);
    }
    const online = Boolean(statusRes?.online || sniffRes?.online);
    const paired = Boolean(statusRes?.paired);
    renderStatus(online, statusRes?.autoCapture);
    renderTelemetry(statusRes?.summary || null, online, paired);
    if (online && paired) {
      if (!statusRes?.summary) {
        refreshTelemetry(true, true);
      }
      startTelemetryPolling();
    }
    if (els.pairRow) {
      // Only auto-expand manual pairing fallback if online, unpaired, and auto-pair is disabled
      const showManualNow = Boolean(online && !paired && statusRes?.autoPairDisabled);
      els.pairRow.classList.toggle('hidden', !showManualNow);
    }
    if (sniffRes?.ok) {
      renderStreams(sniffRes.streams || [], Boolean(sniffRes.isYtdlpSite));
    }

    if (api.runtime?.onMessage) {
      try {
        api.runtime.onMessage.addListener((msg) => {
          if (msg && msg.type === 'SIPHRA_STREAM_DETECTED' && Array.isArray(msg.streams)) {
            if (!activeTab?.id || !msg.stream?.tabId || msg.stream.tabId === activeTab.id) {
              renderStreams(msg.streams, lastSniffedState.isYtdlpSite);
            }
          }
        });
      } catch {}
    }
  }

  els.btnLangToggle.addEventListener('click', async () => {
    const next = currentLang === 'tr' ? 'en' : 'tr';
    applyLanguage(next);
    await sendMsg({ type: 'SIPHRA_SET_LANGUAGE', language: next });
  });

  els.btnOpenApp.addEventListener('click', () => {
    sendMsg({ type: 'SIPHRA_OPEN_APP' });
  });

  els.btnGrantPerm.addEventListener('click', async () => {
    try {
      const granted = await api.permissions.request({ origins: ['<all_urls>'] });
      if (granted) {
        els.permBanner.classList.add('hidden');
        showToast(t('toastPermsGranted'), 'success');
      }
    } catch {
      showToast(t('toastPermsFailed'), 'warn');
    }
  });

  els.toggleAutoCapture.addEventListener('change', async () => {
    const enabled = els.toggleAutoCapture.checked;
    await sendMsg({ type: 'SIPHRA_SET_AUTOCAPTURE', enabled });
    showToast(enabled ? t('toastCaptureOn') : t('toastCaptureOff'), 'success');
  });

  els.toggleExcludeSite.addEventListener('change', async () => {
    if (!activeHost) return;
    const excluded = els.toggleExcludeSite.checked;
    await sendMsg({ type: 'SIPHRA_SET_SITE_EXCLUDE', hostname: activeHost, excluded });
    showToast(excluded ? t('toastSiteExcluded', activeHost) : t('toastSiteIncluded', activeHost), 'success');
  });

  els.btnProbePage.addEventListener('click', async () => {
    if (!isHttpTab(activeTab?.url)) return showToast(t('toastHttpOnlyProbe'), 'warn');
    els.btnProbePage.disabled = true;
    setButtonLabel(els.btnProbePage, makeSearchSvg(12), t('probing'));
    const res = await sendMsg({
      type: 'SIPHRA_PROBE',
      url: activeTab.url,
      pageUrl: activeTab.url,
      tabId: activeTab.id,
      userInitiated: true
    });
    els.btnProbePage.disabled = false;
    setButtonLabel(els.btnProbePage, makeSearchSvg(12), t('probeQualities'));

    if (!res?.ok) {
      if (res?.pairingRequired && els.pairRow) els.pairRow.classList.remove('hidden');
      return showToast(res?.error || t('toastProbeFailed'), 'warn');
    }

    const qualities = res.qualities || res.formats || [];
    if (qualities.length > 0) {
      options = qualities.map(q => {
        const value = q.id || q.formatId || 'best';
        const bytes = q.filesize || q.estimatedSize;
        const size = bytes ? ' (' + (q.filesize ? '' : '~') + formatBytes(bytes) + ')' : '';
        return { value, label: String(q.label || value).replace(/[\p{Extended_Pictographic}]/gu, '').trim() + size };
      });
      renderPicker();
      showToast(t('toastProbeCount', qualities.length), 'success');
    } else {
      showToast(t('toastDirectFile'), 'success');
    }
  });

  els.btnDownloadPage.addEventListener('click', async () => {
    if (!isHttpTab(activeTab?.url)) return showToast(t('toastHttpOnlyDl'), 'warn');
    els.btnDownloadPage.disabled = true;
    setButtonLabel(els.btnDownloadPage, makeDownloadSvg(14), t('sending'));

    const quality = els.qualitySelect.value || 'best';
    const res = await sendMsg({
      type: 'SIPHRA_DOWNLOAD',
      url: activeTab.url,
      pageUrl: activeTab.url,
      title: activeTab.title || '',
      tabId: activeTab.id,
      quality,
      audioOnly: quality === 'audio-mp3' || quality === 'audio-m4a',
      userInitiated: true,
      source: 'extension-popup'
    });

    els.btnDownloadPage.disabled = false;
    setButtonLabel(els.btnDownloadPage, makeDownloadSvg(14), t('downloadPageVideo'));

    if (res?.ok) {
      showToast(t('toastVideoSent'), 'success');
    } else {
      if (res?.pairingRequired && els.pairRow) els.pairRow.classList.remove('hidden');
      showToast(res?.error || t('toastAppOffline'), 'warn');
    }
  });

  if (els.btnToggleManualPair && els.pairRow) {
    els.btnToggleManualPair.addEventListener('click', () => {
      els.pairRow.classList.toggle('hidden');
      if (!els.pairRow.classList.contains('hidden') && els.pairCodeInput) {
        els.pairCodeInput.focus();
      }
    });
  }

  async function submitManualPairing() {
    const pairingCode = (els.pairCodeInput?.value || '').trim();
    if (!pairingCode) return;
    els.btnPairSubmit.disabled = true;
    const res = await sendMsg({ type: 'SIPHRA_PAIR_EXTENSION', pairingCode });
    els.btnPairSubmit.disabled = false;
    if (res?.ok && res.paired) {
      if (els.pairRow) els.pairRow.classList.add('hidden');
      if (els.pairCodeInput) els.pairCodeInput.value = '';
      renderStatus(true);
      renderConnection(true, true);
      refreshTelemetry(true, true);
      startTelemetryPolling();
      showToast(t('toastPairOk'), 'success');
    } else {
      showToast(res?.error || t('toastPairFail'), 'warn');
    }
  }

  if (els.btnPairSubmit) {
    els.btnPairSubmit.addEventListener('click', submitManualPairing);
  }
  if (els.pairCodeInput) {
    els.pairCodeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitManualPairing();
      }
    });
  }

  els.btnClearStreams.addEventListener('click', async () => {
    await sendMsg({ type: 'SIPHRA_CLEAR_SNIFFED', tabId: activeTab?.id });
    renderStreams([], lastSniffedState.isYtdlpSite);
    showToast(t('toastCleared'), 'success');
  });

  init();
})();
