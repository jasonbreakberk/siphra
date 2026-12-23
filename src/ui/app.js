(() => {
  'use strict';

  const isConfirmPopupMode = new URLSearchParams(window.location.search).get('popup') === 'confirm';
  function isDesktopWebView() {
    return Boolean(window.chrome && window.chrome.webview);
  }
  if (isConfirmPopupMode && document.body) document.body.classList.add('popup-confirm');

  const API_BASE = (window.location.protocol === 'http:' || window.location.protocol === 'https:')
    ? ''
    : 'http://127.0.0.1:45780';

  const CATEGORIES = [
    { id: 'video', folder: 'Video', label: 'Video', color: '#8B5CF6' },
    { id: 'compressed', folder: 'Compressed', label: 'Sıkıştırılmış', color: '#F59E0B' },
    { id: 'programs', folder: 'Programs', label: 'Programlar', color: '#8FD3E8' },
    { id: 'documents', folder: 'Documents', label: 'Belgeler', color: '#10B981' },
    { id: 'music', folder: 'Music', label: 'Müzik', color: '#EC4899' },
    { id: 'images', folder: 'Images', label: 'Görseller', color: '#06B6D4' },
    { id: 'other', folder: 'Other', label: 'Diğer', color: '#71717A' }
  ];

  const EXECUTABLE_EXTS = new Set(['exe', 'msi', 'msix', 'bat', 'cmd', 'ps1', 'vbs', 'appinstaller', 'com', 'scr']);

  const SVG_PATHS = {
    play: '<polygon points="6 4 20 12 6 20 6 4"/>',
    pause: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
    trash: '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6"/>',
    folderOpen: '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
    external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
    download: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    alert: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    split: '<path d="M16 3h5v5"/><path d="M8 3H3v5"/><path d="M12 22v-8.3a4 4 0 0 0-1.17-2.83L3 3"/><path d="m15 9 6-6"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M12 11v6"/><path d="m9 14 3-3 3 3"/>',
    qrCode: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3z"/><path d="M17 17h4v4h-4z"/><path d="M14 20h3"/>',
    arrowUp: '<path d="m18 15-6-6-6 6"/>',
    arrowDown: '<path d="m6 9 6 6 6-6"/>'
  };

  function iconSvg(name, size = 14, color = 'currentColor') {
    const inner = SVG_PATHS[name] || SVG_PATHS.info;
    return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
  }

  const I18N = {
    tr: {
      'topbar.toggleSidebar': 'Kenar Çubuğunu Aç/Kapat',
      'topbar.sidebarAria': 'Kenar Çubuğu',
      'topbar.engineStatusTitle': 'Yerel Motor Durumu',
      'topbar.addUrl': 'Yeni İndirme',
      'topbar.addUrlTitle': 'Yeni İndirme veya Video Ekle (Ctrl+N)',
      'topbar.batch': 'Toplu',
      'topbar.batchTitle': 'Çoklu URL veya Kalıp İle Toplu İndir (Ctrl+B)',
      'list.drop': 'Bağlantı veya .txt liste bırak',
      'list.export': 'Listeyi Dışa Aktar (JSON)',
      'list.import': 'URL’leri İçe Aktar (JSON/TXT)',
      'list.privacy': 'Dışa aktarırken URL parametreleri kaldırılır. Bazı bağlantıları yenilemeniz gerekebilir.',
      'list.empty': 'Geçerli bir HTTP veya HTTPS bağlantısı bulunamadı.',
      'list.error': 'Liste okunamadı. Dosya biçimini kontrol edin.',
      'list.skipped': 'Geçersiz veya hassas bağlantılar dışa aktarılmadı ({count}).',
      'topbar.resumeAll': 'Tümünü Başlat',
      'topbar.resumeAllTitle': 'Tüm Duraklatılmış ve Sıradaki İndirmeleri Başlat',
      'topbar.pauseAll': 'Tümünü Duraklat',
      'topbar.pauseAllTitle': 'Tüm Aktif İndirmeleri Duraklat',
      'topbar.clearCompleted': 'Temizle',
      'topbar.clearCompletedTitle': 'Tamamlananları Listeden Temizle',
      'topbar.searchPlaceholder': 'Ara...',
      'topbar.extStatusTitle': 'Eklenti Durumu ve Hızlı Kurulum',
      'topbar.extStatusIdle': 'Eklenti: 0',
      'topbar.extStatusCount': 'Eklenti: {count}',
      'topbar.langToggleTitle': 'Dil Değiştir (TR / EN)',
      'topbar.onboarding': 'Kurulum Turu',
      'topbar.onboardingTitle': 'Kurulum Turunu Aç',
      'topbar.shortcutsTitle': 'Klavye Kısayolları (?)',
      'topbar.settings': 'Ayarlar',
      'topbar.settingsTitle': 'Ayarlar ve Tarayıcı Eklenti Kurulumu',
      'status.connecting': 'Bağlanıyor',
      'status.online': 'Bağlı',
      'status.offline': 'Çevrimdışı',
      'sidebar.statusTitle': 'DURUM',
      'sidebar.foldersTitle': 'KLASÖRLER',
      'sidebar.baseDirTitle': 'Ana İndirme Klasörü',
      'sidebar.browserTitle': 'TARAYICI',
      'sidebar.sniffedStreams': 'Yakalanan Medyalar',
      'sidebar.netSpeed': 'AĞ HIZI',
      'sidebar.connections': '{count} Bağlantı',
      'sidebar.limitLabel': 'Limit',
      'sidebar.limitTitle': 'Küresel İndirme Hız Limiti',
      'sidebar.unlimited': 'Limitsiz',
      'sidebar.customLimit': 'Özel (KB/s)...',
      'sidebar.customLimitPlaceholder': 'KB/s',
      'sidebar.applyLimit': 'Uygula',
      'sidebar.liveLabel': 'Canlı',
      'sidebar.liveStreamTitle': 'Gerçek Zamanlı Akış',
      'sidebar.ytdlpReady': 'yt-dlp hazır ({ver})',
      'sidebar.ytdlpMissing': 'yt-dlp eksik',
      'sidebar.ffmpegReady': 'ffmpeg hazır',
      'sidebar.ffmpegMissing': 'ffmpeg bulunamadı',
      'sidebar.openCat.Video': 'Downloads\\Video klasörünü aç',
      'sidebar.openCat.Compressed': 'Downloads\\Compressed klasörünü aç',
      'sidebar.openCat.Programs': 'Downloads\\Programs klasörünü aç',
      'sidebar.openCat.Documents': 'Downloads\\Documents klasörünü aç',
      'sidebar.openCat.Music': 'Downloads\\Music klasörünü aç',
      'sidebar.openCat.Images': 'Downloads\\Images klasörünü aç',
      'sidebar.openCat.Other': 'Downloads\\Other klasörünü aç',
      'filter.all': 'Tüm İndirmeler',
      'filter.active': 'Aktif',
      'filter.activeTitle': 'Aktif İndirmeler',
      'filter.paused': 'Duraklatıldı',
      'filter.pausedTitle': 'Sırada / Duraklatıldı',
      'filter.completed': 'Tamamlananlar',
      'filter.failed': 'Hatalı / İptal',
      'filter.failedTitle': 'Hatalı / İptal Edilenler',
      'cat.Video': 'Video',
      'cat.Compressed': 'Sıkıştırılmış',
      'cat.Programs': 'Programlar',
      'cat.Documents': 'Belgeler',
      'cat.Music': 'Müzik',
      'cat.Images': 'Görseller',
      'cat.Other': 'Diğer',
      'catOpt.Video': 'Video (Downloads\\Video)',
      'catOpt.Compressed': 'Sıkıştırılmış (Downloads\\Compressed)',
      'catOpt.Programs': 'Programlar (Downloads\\Programs)',
      'catOpt.Documents': 'Belgeler (Downloads\\Documents)',
      'catOpt.Music': 'Müzik (Downloads\\Music)',
      'catOpt.Images': 'Görseller (Downloads\\Images)',
      'catOpt.Other': 'Diğer (Downloads\\Other)',
      'bulk.selected': '{count} seçili',
      'bulk.resume': 'Başlat',
      'bulk.pause': 'Duraklat',
      'bulk.delete': 'Sil',
      'clip.detected': 'Panoda bağlantı algılandı',
      'palette.title': 'Komut paleti',
      'palette.search': 'Komut veya kategori ara…',
      'palette.empty': 'Eşleşen komut yok',
      'palette.add': 'URL veya video ekle',
      'playlist.load': 'Oynatma listesi yükle',
      'playlist.title': 'Oynatma listesi',
      'playlist.url': 'Oynatma listesi URL’si',
      'playlist.fetch': 'Yükle',
      'playlist.loading': 'Liste yükleniyor…',
      'playlist.count': '{n} video',
      'playlist.search': 'Videolarda ara',
      'playlist.all': 'Tümünü seç',
      'playlist.clear': 'Temizle',
      'playlist.queue': 'Seçilenleri kuyruğa ekle ({n})',
      'playlist.progress': 'Ekleniyor · {n}/{total}',
      'playlist.empty': 'İndirilebilir video bulunamadı.',
      'playlist.none': 'Eşleşen video yok.',
      'playlist.error': 'Liste yüklenemedi. {err}',
      'playlist.partial': '{n} video eklenemedi. Tekrar denemek için seçili kaldı. {err}',
      'playlist.best': 'En iyi',
      'playlist.4k': '4K / 2160p',
      'playlist.m4a': 'Yalnızca ses (M4A)',
      'playlist.detected': 'Oynatma listesi algılandı — Listeyi aç',
      'playlist.limit': '{n} video · Yalnızca ilk 100 öğe tarandı',
      'playlist.mp3': 'Yalnızca ses (MP3)',
      'tracks.title': 'Altyazı ve ses dili',
      'tracks.subs': 'Altyazılar',
      'tracks.embed': 'Altyazıları göm',
      'tracks.audio': 'Ses dili',
      'tracks.auto': 'Otomatik',
      'tracks.original': 'Orijinal',
      'palette.batch': 'Toplu indirme',
      'palette.clear': 'Tamamlananları temizle',
      'palette.scheduler': 'Zamanlayıcıyı aç',
    'analytics.title': 'İndirme İstatistikleri',
    'analytics.total': 'Toplam İndirilen',
    'analytics.completed': 'Tamamlanan Dosyalar',
    'analytics.peak': 'En Yüksek Hız',
    'analytics.week': 'Son 7 gün',
    'analytics.categories': 'Kategoriye göre veri kullanımı',
    'analytics.loading': 'İstatistikler yükleniyor…',
    'analytics.error': 'İstatistikler yüklenemedi.',
    'analytics.files': 'Dosya sayısı: {count}',
      'palette.settings': 'Ayarları aç',
      'palette.enable': 'Pano izlemeyi aç',
      'palette.disable': 'Pano izlemeyi kapat',
      'palette.lang': 'Dili değiştir · EN',
      'palette.filter': 'Kategori · {name}',
      'clip.dismiss': 'Yoksay',
      'clip.storage': 'Pano tercihi kaydedilemedi.',
      'bw.title': 'Bant genişliği zamanlayıcısı',
      'bw.start': 'Başlangıç saati (0–23)',
      'bw.end': 'Bitiş saati (0–23)',
      'bw.inside': 'Aralık içi hız sınırı (KB/s)',
      'bw.outside': 'Aralık dışı hız sınırı (KB/s)',
      'bw.help': '0 KB/s sınırı kaldırır. Saatler yereldir. Aralık gece yarısını aşabilir.',
      'post.title': 'Kuyruk tamamlandığında',
      'post.none': 'İşlem yapma',
      'post.notify': 'Bildirim göster',
      'post.sleep': 'Uyku moduna geç',
      'post.shutdown': 'Bilgisayarı kapat',
      'post.finished': 'İndirme kuyruğu tamamlandı.',
      'post.sleepAlert': 'Bilgisayar {n} sn içinde uyku moduna geçecek.',
      'post.shutdownAlert': 'Bilgisayar {n} sn içinde kapanacak.',
      'post.failed': 'İptal edilemedi. Tekrar dene.',
      'ob.demo': 'Demo / Simülasyon',
      'ob.real': 'Gerçek hız ağınıza ve sunucu kapasitesine bağlıdır.',
      'clip.probe': 'Analiz Et',
      'clip.download': 'İndir',
      'clip.sectionTitle': 'Kesit İndirme & SponsorBlock',
      'clip.start': 'Başlangıç (Örn: 01:15)',
      'clip.end': 'Bitiş (Örn: 02:30)',
      'clip.endPlaceholder': '02:30',
      'clip.sponsorBlock': 'Sponsor bölümlerini otomatik kes (SponsorBlock)',
      'clip.sponsorsDetected': '{count} sponsor bölümü tespit edildi',
      'clip.invalidTime': 'Geçersiz zaman biçimi (Örn: 01:15 veya 00:01:15)',
      'clip.invalidRange': 'Bitiş zamanı başlangıçtan büyük olmalıdır',
      'table.selectAll': 'Tümünü Seç',
      'table.filename': 'Dosya Adı',
      'table.size': 'Boyut',
      'table.progress': 'Durum & İlerleme',
      'table.speed': 'Hız',
      'table.eta': 'Süre',
      'table.etaTooltip': 'Tahmini kalan süre',
      'table.durationTooltip': 'İndirme süresi: {duration}',
      'table.category': 'Kategori',
      'table.actions': 'İşlemler',
      'table.sortHint': 'Sıralamak için tıkla',
      'table.itemsCount': '{count} öğe',
      'table.streamsCount': '{count} akış',
      'table.untitled': 'Adsız İndirme',
      'table.parts': '{count} parça',
      'table.splits': '{count} bölme',
      'common.unknown': 'Bilinmiyor',
      'common.close': 'Kapat',
      'common.cancel': 'İptal',
      'common.giveUp': 'Vazgeç',
      'common.save': 'Kaydet',
      'common.copy': 'Kopyala',
      'common.confirm': 'Onay',
      'common.default': 'Varsayılan',
      'common.waiting': 'Bekliyor',
      'common.file': 'dosya',
      'state.downloading': 'İndiriliyor',
      'state.probing': 'Analiz',
      'state.muxing': 'FFmpeg',
      'state.verifying': 'Doğrulama',
      'state.paused': 'Duraklatıldı',
      'state.queued': 'Sırada',
      'state.completed': 'Tamamlandı',
      'state.failed': 'Hata',
      'state.canceled': 'İptal',
      'state.expired_url': 'URL Süresi Doldu',
      'act.pause': 'Duraklat',
      'act.resume': 'Devam Et',
      'act.resumeStart': 'Devam Et / Başlat',
      'act.retry': 'Baştan Yeniden İndir',
      'act.openFile': 'Dosyayı Aç',
      'act.openFolder': 'Klasörde Göster',
      'act.extract': 'Klasöre Çıkar',
      'act.sharePhone': 'Telefona Gönder (QR)',
      'act.delete': 'Kaldır / Sil',
      'act.moveUp': 'Kuyrukta Yukarı Taşı',
      'act.moveDown': 'Kuyrukta Aşağı Taşı',
      'priority.high': 'Yüksek',
      'priority.normal': 'Normal',
      'priority.low': 'Düşük',
      'empty.title': 'Aktif İndirme Bulunmuyor',
      'empty.desc': 'Dosya bağlantısı, video adresi veya <code>.m3u8</code> akışı ekleyin.',
      'empty.addBtn': 'Yeni İndirme Ekle',
      'empty.extBtn': 'Tarayıcı Eklenti Rehberi',
      'sniffed.viewTitle': 'Yakalanan Medya Akışları',
      'sniffed.title': 'Yakalanan Medya Akışları',
      'sniffed.desc': 'Zen Browser veya Chromium eklentisi tarafından yakalanan canlı akışlar (<code>.m3u8</code>, <code>.mpd</code>, <code>.mp4</code>)',
      'sniffed.refresh': 'Yenile',
      'sniffed.clear': 'Temizle',
      'sniffed.emptyTitle': 'Yakalanan Medya Akışı Yok',
      'sniffed.emptyDesc': 'Zen Browser veya Chrome üzerinde bir video oynattığınızda eklenti arka plandaki <code>.m3u8</code> / <code>.mpd</code> / <code>.mp4</code> akışlarını otomatik olarak burada listeler.',
      'sniffed.setupBtn': 'Eklenti Kurulumunu Gör',
      'sniffed.cardFallback': 'Yakalanan Akış',
      'sniffed.liveStream': 'Canlı Akış',
      'sniffed.probeBtn': 'Analiz Et',
      'sniffed.downloadBtn': 'İndir',
      'drawer.copyPathTitle': 'Hedef Yolu Kopyala',
      'drawer.pause': 'Duraklat',
      'drawer.resume': 'Devam Et',
      'drawer.completed': 'Tamamlandı',
      'drawer.folder': 'Klasör',
      'drawer.openFolderTitle': 'Klasörde Göster',
      'drawer.open': 'Aç',
      'drawer.openFileTitle': 'Dosyayı Aç',
      'drawer.extract': 'Klasöre Çıkar',
      'drawer.extractTitle': 'Arşivi Klasöre Çıkar',
      'drawer.share': 'Telefona Gönder',
      'drawer.refreshUrl': 'URL Yenile',
      'drawer.refreshUrlTitle': 'Süresi Dolmuş Bağlantıyı Yenile',
      'drawer.cancel': 'İptal',
      'drawer.cancelTitle': 'İndirmeyi İptal Et',
      'drawer.closeTitle': 'Paneli Kapat',
      'drawer.downloadedTotal': 'İndirilen / Toplam',
      'drawer.duration': 'İndirme Süresi',
      'drawer.avgSpeed': 'Ort. Hız',
      'drawer.liveSpeed': 'Anlık Hız',
      'drawer.eta': 'Kalan Süre',
      'drawer.connections': 'Bağlantılar',
      'drawer.speedGraph': 'HIZ GRAFİĞİ',
      'drawer.peak': 'Zirve: {speed}',
      'drawer.chunkMapTitle': 'DOSYA PARÇA DAĞILIMI (64 BLOK)',
      'drawer.threadsTitle': 'PARALEL İŞ PARÇACIKLARI',
      'drawer.defaultTitle': 'İndirme Detayı',
      'drawer.rangeSupported': 'Range: Destekli',
      'drawer.rangeSingle': 'Range: Tek Akış',
      'drawer.stealCount': '{count} Parça Bölündü',
      'drawer.verified': 'Doğrulandı',
      'drawer.mediaStream': 'Medya akışı',
      'drawer.singleStream': 'Tek akış',
      'drawer.threadCount': '{count} iş parçacığı',
      'drawer.blockTitle': 'Blok {n}/64',
      'drawer.rangeTooltip': 'Byte Aralığı',
      'drawer.stolenTag': 'Bölündü #{id}',
      'legend.waiting': 'Bekliyor',
      'legend.active': 'Aktif',
      'legend.done': 'Tamam',
      'legend.paused': 'Duraklatıldı',
      'legend.steal': 'Work-Steal',
      'stage.probe': '1. Analiz',
      'stage.download': '2. Akış İndirme',
      'stage.mux': '3. FFmpeg Birleştirme',
      'stage.done': '4. Hazır',
      'ctx.toggle': 'Devam Et / Duraklat',
      'ctx.retry': 'Baştan Yeniden İndir',
      'ctx.openFolder': 'Klasörde Göster',
      'ctx.openFile': 'Dosyayı Aç',
      'ctx.extract': 'Klasöre Çıkar',
      'ctx.refreshUrl': 'URL Yenile',
      'ctx.copyUrl': 'Bağlantıyı Kopyala',
      'ctx.details': 'Parça Detaylarını Göster',
      'ctx.priorityHigh': 'Öncelik: Yüksek',
      'ctx.priorityNormal': 'Öncelik: Normal',
      'ctx.priorityLow': 'Öncelik: Düşük',
      'ctx.moveUp': 'Kuyrukta Yukarı Taşı',
      'ctx.moveDown': 'Kuyrukta Aşağı Taşı',
      'ctx.remove': 'Listeden Kaldır',
      'ctx.deleteFile': 'Diskten Kalıcı Olarak Sil',
      'addModal.title': 'Yeni İndirme veya Video Ekle',
      'addModal.urlLabel': 'İndirme Bağlantısı (Dosya URL, YouTube, Twitch, Kick, Instagram, .m3u8)',
      'addModal.probeBtn': 'Analiz Et',
      'addModal.probing': 'Bağlantı analiz ediliyor...',
      'addModal.qualityLabel': 'Video / Ses Kalitesi',
      'addModal.sizeLabel': 'Boyut:',
      'addModal.rangeLabel': 'Devam Etme (Range):',
      'addModal.typeLabel': 'Tür:',
      'addModal.rangeMulti': 'Destekli (Çoklu Parça)',
      'addModal.rangeSingle': 'Tek Akış',
      'addModal.filenameLabel': 'Dosya Adı',
      'addModal.filenamePlaceholder': 'Otomatik algılanacak',
      'addModal.categoryLabel': 'IDM Klasör Kategorisi',
      'addModal.targetPathLabel': 'Hedef Kayıt Yolu',
      'addModal.connectionsLabel': 'Paralel Bağlantı:',
      'addModal.priorityLabel': 'Kuyruk Önceliği',
      'addModal.scheduleLabel': 'Zamanlanmış İndirme',
      'addModal.advancedHeaders': 'Gelişmiş HTTP Başlıkları (Referer / Cookie / User-Agent)',
      'addModal.queueBtn': 'Kuyruğa Ekle',
      'addModal.startBtn': 'İndirmeyi Başlat',
      'batchModal.title': 'Toplu İndirme',
      'batchModal.tabUrls': 'Çoklu URL Listesi',
      'batchModal.tabPattern': 'Sayısal Kalıp ([01-10])',
      'batchModal.tabGrabber': 'LinkGrabber Seçici',
      'batchModal.urlsLabel': 'Her satıra bir URL yapıştırın',
      'batchModal.patternLabel': 'Kalıp URL (Örnek: <code>https://cdn.example.com/bolum-[01-12].mp4</code>)',
      'batchModal.previewBtn': 'Önizle',
      'batchModal.generatedLabel': 'Oluşturulan Bağlantılar',
      'batchModal.patternHint': "Kalıp girip Önizle'ye tıklayın...",
      'batchModal.noMatches': 'Eşleşen URL yok.',
      'batchModal.truncatedWarn': 'Bütçe sınırı ({max} URL) nedeniyle liste kırpıldı (toplam {total}).',
      'batchModal.invalidCount': '{count} geçersiz satır atlanacak.',
      'batchModal.categoryLabel': 'Kategori',
      'batchModal.catAuto': 'Otomatik (Dosya Uzantısına Göre)',
      'batchModal.connectionsLabel': 'Paralel Bağlantı (1..16)',
      'batchModal.submitBtn': 'Toplu İndirmeyi Başlat',
      'grabber.sourceLabel': 'Sayfa HTML veya Metin İçeriği Yapıştırın',
      'grabber.scanBtn': 'Bağlantıları Tara',
      'grabber.catAll': 'Tümü',
      'grabber.searchPlaceholder': 'Bağlantılarda ara...',
      'grabber.emptyHint': 'Bağlantıları taramak için metin veya HTML yapıştırın.',
      'grabber.noMatches': 'Filtreye uyan bağlantı bulunamadı.',
      'grabber.needSelect': 'En az bir bağlantı seçin',
      'settings.title': 'Ayarlar & Eklenti Kurulumu',
      'settings.tabGeneral': 'Genel & Motor',
      'settings.tabAutomation': 'Zamanlayıcı & Otomasyon',
      'settings.groupApp': 'UYGULAMA',
      'settings.groupNetwork': 'AĞ & DOSYALAR',
      'settings.groupIntegrations': 'ENTEGRASYON',
      'settings.tabNetwork': 'Ağ & Proxy',
      'settings.tabCategories': 'Kategoriler & Uzantılar',
      'settings.tabExtensions': 'Tarayıcı Eklentisi',
      'settings.tabMedia': 'Medya & yt-dlp',
      'settings.baseDirLabel': 'Ana İndirme Klasörü',
      'settings.openFolder': 'Klasörü Aç',
      'settings.collisionLabel': 'Dosya Çakışma Politikası',
      'settings.collisionRename': 'Otomatik Yeniden Adlandır — dosya (1).uzantı',
      'settings.collisionOverwrite': 'Mevcut Dosyanın Üzerine Yaz',
      'settings.defaultConnLabel': 'Varsayılan Paralel Bağlantı',
      'settings.maxConcurrentLabel': 'Aynı Anda Aktif İndirme',
      'settings.speedLimitLabel': 'Küresel Hız Limiti (KB/s, 0 = Limitsiz)',
      'domain.title': 'Siteye Özel Kurallar (Alan Adına Göre)',
      'domain.host': 'Alan adı',
      'domain.example': '*.example.com',
      'domain.connections': 'Maks. bağlantı',
      'domain.speed': 'Hız sınırı (KB/s)',
      'domain.add': 'Ekle',
      'domain.help': '0 = Siteye özel hız sınırı yok. Genel ve zamanlanmış sınırlar geçerlidir.',
      'domain.toggle': '{host} kuralını etkinleştir',
      'domain.delete': 'Sil',
      'domain.count': '{n} bağlantı',
      'domain.rate': '{n} KB/s',
      'domain.unlimited': 'Limitsiz',
      'domain.full': 'En fazla 100 kural ekleyebilirsin.',
      'domain.invalid': 'Geçerli bir alan adı, 1-16 bağlantı ve 0-8796093022207 KB/s hız gir.',
      'domain.duplicate': 'Mevcut alan adı kuralı güncellendi.',
      'settings.language': 'Arayüz Dili',
      'settings.proxy': 'Proxy Adresi (HTTP / SOCKS5)',
      'settings.connectTimeoutLabel': 'Bağlantı Zaman Aşımı (sn)',
      'settings.maxRetriesLabel': 'Maks. Yeniden Deneme',
      'settings.userAgentLabel': 'Özel User-Agent',
      'settings.userAgentPlaceholder': 'Varsayılan tarayıcı',
      'settings.categoriesHint': 'Her kategori için hedef klasör ve virgülle ayrılmış dosya uzantılarını düzenleyin.',
      'settings.resetCategories': 'Varsayılanlara Sıfırla',
      'settings.categoriesAllOthers': 'Diğer tüm uzantılar (varsayılan)',
      'settings.categoriesReset': 'Kategori varsayılanları yüklendi (uygulamak için Kaydet)',
      'settings.confirmBeforeDownload': 'İndirme öncesi onay penceresi göster (IDM tarzı)',
      'downloadInfo.title': 'Dosya İndirme Bilgisi',
      'downloadInfo.folder': 'Kayıt Klasörü',
      'downloadInfo.start': 'İndirmeyi Başlat',
      'downloadInfo.later': 'Daha Sonra İndir',
      'downloadInfo.loadError': 'Onay bekleyen indirmeler alınamadı.',
      'downloadInfo.actionError': 'İşlem tamamlanamadı. Lütfen tekrar deneyin.',
      'downloadInfo.required': 'Dosya adını ve kayıt klasörünü girin.',
      'settings.autoCaptureTitle': 'Tarayıcı İndirmelerini Otomatik Yakala',
      'settings.autoCaptureDesc': 'Zen Browser veya Chromium indirmelerini otomatik aktarır.',
      'settings.launchOnStartup': 'Windows ile Otomatik Başlat',
      'settings.launchOnStartupDesc': 'Bilgisayar açıldığında Siphra arka planda (sistem tepsisinde) otomatik başlar.',
      'settings.clipboard': 'Pano İzleme (Clipboard Monitor)',
      'settings.clipboardDesc': 'Kopyalanan indirme bağlantılarını pencere odaklandığında yakalar.',
      'settings.autoExtract': 'ZIP Arşivlerini Otomatik Çıkar',
      'settings.autoExtractDesc': 'Tamamlanan .zip arşivlerini Zip-Slip korumalı olarak klasöre açar.',
      'settings.soundNotify': 'İndirme Bitince Ses Çal',
      'settings.soundNotifyDesc': 'Dosya tamamlandığında hafif bir bildirim sesi çalar.',
      'settings.desktopNotify': 'Masaüstü Bildirimi Göster',
      'settings.desktopNotifyDesc': 'Arka planda tamamlanan indirmeler için sistem bildirimi gösterir.',
      'settings.schedulerTitle': 'Zamanlayıcı / Çalışma Penceresi',
      'settings.schedulerStart': 'Başlangıç Saati',
      'settings.schedulerEnd': 'Bitiş Saati',
      'settings.schedulerAutoStop': 'Çalışma penceresi dışında aktif indirmeleri otomatik duraklat',
      'settings.schedulerInWindow': 'Çalışma Penceresinde',
      'settings.schedulerOutsideWindow': 'Pencere Dışında (Beklemede)',
      'settings.pairedTitle': 'Eşleştirilmiş Tarayıcı Eklentileri',
      'settings.customRulesTitle': 'Siteye / Uzantıya Özel Kategori Kuralları',
      'settings.addCustomRule': '+ Kural Ekle',
      'settings.ruleDomainPlaceholder': 'Alan adı (ör. *.github.com)',
      'settings.ruleExtPlaceholder': 'Uzantı (ör. zip, tar.gz)',
      'settings.ruleTagPlaceholder': 'Etiket',
      'settings.ruleFolder': 'Özel Klasör',
      'settings.ruleFolderError': 'Geçerli bir alt klasör girin (ör. ISOs/Linux). Mutlak yollar ve .. kullanılamaz.',
      'settings.pairCodeLabel': 'Eklenti Eşleştirme Kodu:',
      'settings.generatePairCode': 'Kod Üret',
      'auth.title': 'Yönetici Oturumu Doğrulama',
      'auth.desc': 'Devam etmek için Siphra yönetici erişim anahtarını (X-Siphra-Token) girin.',
      'auth.tokenLabel': 'Erişim Anahtarı (Token)',
      'auth.submit': 'Oturumu Aç',
      'auth.invalid': 'Geçersiz erişim anahtarı',
      'settings.signedXpiBadge': 'Resmi İmzalı .XPI',
      'settings.zenStep1': 'Aşağıdaki <strong>Klasörü Aç</strong> butonuyla eklenti paket klasörünü açın.',
      'settings.zenStep2': '<code>siphra-firefox-zen.xpi</code> dosyasını açık Zen Browser / Firefox penceresinin üzerine <strong>sürükleyip bırakın</strong> (veya <code>about:addons</code> menüsünden dosyadan yükleyin).',
      'settings.zenStep3': 'Açılan onay penceresinde <strong>Ekle</strong> butonuna tıklayın — eklenti kalıcı olarak kurulur.',
      'settings.zenDevFallback': 'Geliştirici Modu (about:debugging + manifest)',
      'extModal.title': 'Eklenti Durumu & Hızlı Kurulum',
      'extModal.pairedTitle': 'Canlı Eşleştirilmiş Tarayıcılar',
      'extModal.refresh': 'Yenile',
      'extModal.noClients': 'Henüz eşleştirilmiş tarayıcı eklentisi yok.',
      'extModal.noClientsDesc': 'Eşleştirme kodunu Ayarlar bölümünden alabilirsiniz.',
      'extModal.autoPairOn': 'Kodsuz Oto-Eşleşme Aktif',
      'extModal.autoPairOff': 'Oto-Eşleşme Kapalı',
      'extModal.methodAuto': 'Oto-Eşleşme',
      'extModal.methodManual': 'Manuel Kod',
      'extModal.lastSeenLabel': 'Son görülme: {time}',
      'extModal.lastSeenNow': 'Az önce',
      'extModal.lastSeenSec': '{n} sn önce',
      'extModal.lastSeenMin': '{n} dk önce',
      'extModal.lastSeenHour': '{n} sa önce',
      'extModal.revoke': 'Bağlantıyı Kes',
      'extModal.revoked': 'Eklenti bağlantısı kesildi',
      'extModal.revokeFail': 'Bağlantı kesilemedi: {err}',
      'extModal.zenTitle': 'Zen Browser / Firefox',
      'extModal.zenDebugHint': 'Hata Ayıklama Sayfası (Geçici Yükleme)',
      'extModal.zenManifestHint': 'Manifest Dosyası (Geliştirici Kurulumu)',
      'extModal.zenXpiHint': 'Kalıcı .XPI Paketi (Sürükle & Bırak)',
      'extModal.chromeTitle': 'Chromium (Chrome / Edge / Brave)',
      'extModal.chromeUrlHint': 'Uzantılar Sayfası',
      'extModal.chromeDirHint': 'Paketlenmemiş Eklenti Klasörü (Geliştirici Modu)',
      'extModal.chromeZipHint': 'Dağıtım .ZIP Paketi',
      'extModal.openSettings': 'Eklenti Ayarlarını Aç',
      'settings.chromeStep1': 'Adres çubuğuna <code>chrome://extensions</code> veya <code>edge://extensions</code> yazın.',
      'settings.chromeStep2': 'Sağ üstten <strong>Geliştirici modu</strong> anahtarını açın.',
      'settings.chromeStep3': '<strong>Paketlenmemiş öğe yükle</strong> ile aşağıdaki klasörü seçin:',
      'settings.chromeNote': 'Köprü adresi: <code>http://127.0.0.1:45780</code> üzerinden Siphra masaüstü motoru ile doğrudan haberleşir.',
      'settings.bridgeStatusLabel': 'Yerel Köprü Durumu:',
      'settings.bridgeReady': 'http://127.0.0.1:45780/api/health hazır',
      'settings.testBridgeBtn': 'Bağlantıyı Test Et',
      'settings.defaultMediaQualityLabel': 'Varsayılan Medya Kalitesi',
      'settings.qualityBest': 'En İyi Kalite (Otomatik)',
      'settings.qualityMp3': 'Sadece Ses (MP3 320k)',
      'settings.qualityM4a': 'Sadece Ses (M4A)',
      'settings.defaultSponsorBlockLabel': 'Varsayılan SponsorBlock',
      'settings.defaultSponsorBlockDesc': 'Yeni medya indirmelerinde sponsor kesme seçeneğini otomatik açar.',
      'settings.saveBtn': 'Ayarları Kaydet',
      'settings.pathOpened': 'Klasör açıldı',
      'settings.pathOpenFail': 'Klasör açılamadı: {err}',
      'settings.checkApp': 'Siphra Güncellemesini Denetle',
      'settings.appCurrent': 'Siphra güncel (v{current})',
      'settings.appAvailable': 'Yeni sürüm mevcut: v{current} -> v{latest}',
      'settings.appFailed': 'Siphra güncellemesi denetlenemedi. Tekrar deneyin.',
      'settings.appRelease': 'GitHub’da sürümü gör',
      'settings.appBadge': 'Yeni sürüm: v{latest}',
      'settings.speedPresetUnlimited': 'Limitsiz',
      'settings.diagnosticsTitle': 'Tanılama Raporu',
      'settings.diagnosticsDesc': 'İşletim sistemi, motor sürümleri, RAM kullanımı ve son günlükleri token, çerez, proxy parolası ve kullanıcı yollarını temizleyerek JSON olarak dışa aktarır.',
      'settings.exportDiagnosticsBtn': 'Tanılama Raporu Dışa Aktar',
      'settings.exportingDiagnostics': 'Tanılama raporu hazırlanıyor...',
      'settings.diagnosticsExported': 'Sansürlü tanılama raporu indirildi: {file}',
      'settings.diagnosticsFailed': 'Tanılama raporu dışa aktarılamadı: {err}',
      'settings.ytdlpTitle': 'yt-dlp Video Motoru',
      'settings.ffmpegTitle': 'FFmpeg Medya Birleştirici',
      'settings.checking': 'Kontrol ediliyor...',
      'settings.updateYtdlpBtn': 'yt-dlp Güncelle / Kur',
      'settings.checkYtdlp': 'yt-dlp Güncellemesini Denetle',
      'settings.ytdlpCurrent': 'Güncel (v{current})',
      'settings.ytdlpAvailable': 'Güncelleme var: v{current} -> v{latest}',
      'settings.ytdlpRelease': 'GitHub’da sürümü gör',
      'settings.ytdlpUnknown': 'Kurulu yt-dlp sürümü okunamadı.',
      'settings.ytdlpCheckFailed': 'Güncelleme denetlenemedi. Tekrar deneyin.',
      'settings.updatingYtdlp': 'Güncelleniyor...',
      'settings.ytdlpInstalled': 'Kurulu - Sürüm: {ver} ({path})',
      'settings.ytdlpMissing': 'Henüz kurulmadı. Aşağıdaki butona basarak otomatik indirebilirsiniz.',
      'settings.ffmpegInstalled': 'Kurulu ({path})',
      'settings.ffmpegMissing': 'PATH veya bin/ altında bulunamadı.',
      'settings.ffmpegDesc': 'YouTube 4K/1080p DASH akışlarını ve <code>.m3u8</code> HLS videolarını kayıpsız MP4/MP3 olarak birleştirir.',
      'confirm.newUrlLabel': 'Yeni İndirme Adresi (URL)',
      'confirm.execTitle': 'Çalıştırılabilir Dosya Uyarısı',
      'confirm.execMsg': 'Bu bir çalıştırılabilir program dosyasıdır ({cat}\\{name}). Çalıştırmak istediğinize emin misiniz?',
      'confirm.execRun': 'Çalıştır',
      'confirm.delTitle': 'İndirmeyi Kaldır',
      'confirm.delSingle': '"{name}"',
      'confirm.delMulti': '{count} seçili indirme',
      'confirm.delMsg': '{label} nasıl kaldırılsın?',
      'confirm.delList': 'Listeden Kaldır',
      'confirm.delDisk': 'Diskten Sil',
      'confirm.refreshTitle': 'İndirme Adresini Yenile',
      'confirm.refreshMsg': '"{name}" için yeni bağlantıyı girin. Sunucudaki dosya aynıysa indirme kaydedilen baytlardan devam eder. Dosya değiştiyse indirme baştan başlar.',
      'confirm.refreshBtn': 'Linki Yenile',
      'share.title': 'Wi-Fi ile Telefona Gönder',
      'share.hint': 'Telefonunuz aynı Wi-Fi ağındayken kamerayla okutun. Bağlantı yalnızca bu dosya için geçerlidir.',
      'share.expiresIn': 'Kalan süre:',
      'share.stop': 'Paylaşımı Durdur',
      'share.stopped': 'Yerel paylaşım durduruldu',
      'share.expired': 'Paylaşım süresi doldu',
      'share.failed': 'Paylaşım başlatılamadı: {err}',
      'toast.copied': 'Panoya kopyalandı',
      'toast.copyFail': 'Kopyalama başarısız oldu',
      'toast.linkCopied': 'Bağlantı kopyalandı',
      'toast.pathCopied': 'Dosya yolu kopyalandı',
      'toast.folderPathCopied': 'Klasör yolu kopyalandı',
      'toast.completed': '{name} tamamlandı ({cat})',
      'toast.invalidUrl': 'Geçerli bir URL girin',
      'toast.invalidHttpUrl': 'Lütfen geçerli bir HTTP/HTTPS adresi girin',
      'toast.probeErr': 'Analiz hatası: {err}',
      'toast.started': 'İndirme başlatıldı',
      'toast.queued': 'Kuyruğa eklendi',
      'toast.startFail': 'İndirme başlatılamadı: {err}',
      'toast.batchNeedUrl': 'En az bir geçerli HTTP/HTTPS bağlantısı girin',
      'toast.batchBadPattern': 'Geçerli bir kalıp URL girin',
      'toast.batchEmptyPattern': 'Kalıptan geçerli URL üretilemedi',
      'toast.batchQueued': '{count} indirme sıraya eklendi',
      'toast.batchErr': 'Toplu indirme hatası: {err}',
      'toast.openFolder': 'Klasör açıldı',
      'toast.openFile': 'Dosya açılıyor',
      'toast.canceled': 'İndirme iptal edildi',
      'toast.retrying': 'İndirme yeniden başlatılıyor',
      'toast.actionFail': 'İşlem başarısız: {err}',
      'toast.extracted': 'Arşiv çıkarıldı: {path}',
      'toast.extractFail': 'Arşiv çıkarılamadı: {err}',
      'toast.deleteFail': 'Silinemedi: {err}',
      'toast.deletedPartial': '{ok} öğe silindi, {fail} öğe başarısız oldu',
      'toast.deletedCount': '{count} dosya diskten silindi',
      'toast.removedCount': '{count} öğe listeden kaldırıldı',
      'toast.deletedDisk': 'Dosya diskten silindi',
      'toast.removedList': 'Listeden kaldırıldı',
      'toast.urlRefreshed': 'URL yenilendi, indirme devam ediyor',
      'toast.urlRefreshedReset': 'Hedef dosya değiştiği için kısmi ilerleme sıfırlandı ve indirme baştan başlatıldı',
      'toast.priorityUpdated': 'Öncelik güncellendi',
      'toast.reordered': 'Kuyruk sırası güncellendi',
      'toast.pairCodeReady': 'Eşleştirme kodu üretildi (tek kullanımlık)',
      'toast.pairCodeFail': 'Eşleştirme kodu üretilemedi: {err}',
      'toast.batchDeduplicated': 'Yinelenen toplu istek tekilleştirildi ({count} kayıt)',
      'toast.folderOpen': 'Downloads\\{cat} klasörü açıldı',
      'toast.folderFail': 'Klasör açılamadı: {err}',
      'toast.speedLimited': 'Hız limiti: {rate}',
      'toast.speedUnlimited': 'Hız limiti kaldırıldı',
      'toast.speedFail': 'Hız limiti ayarlanamadı: {err}',
      'toast.invalidSpeedLimit': 'Geçerli bir KB/s hız limiti girin',
      'toast.pausedCount': '{count} indirme duraklatıldı',
      'toast.resumedCount': '{count} indirme başlatıldı',
      'toast.clearedCount': '{count} tamamlanan kayıt temizlendi',
      'toast.sniffedCleared': 'Yakalanan medya listesi temizlendi',
      'toast.invalidProxy': 'Geçersiz Proxy URL (http://, https:// veya socks5:// ile başlamalı)',
      'toast.settingsSaved': 'Ayarlar kaydedildi',
      'toast.saveFail': 'Kaydedilemedi: {err}',
      'toast.testing': 'Test ediliyor...',
      'toast.bridgeOk': 'Bağlantı başarılı ({app} v{ver} / {count} kayıt)',
      'toast.bridgeFail': 'Bağlantı hatası: {err}',
      'toast.ytdlpUpdated': 'yt-dlp güncellendi ({ver})',
      'toast.ytdlpFail': 'yt-dlp güncellenemedi: {err}',
      'toast.deletedDiskPartial': 'Listeden kaldırıldı, ancak {count} dosya diskten silinemedi',
      'notif.doneTitle': 'Siphra — İndirme Tamamlandı',
      'settings.accentThemeLabel': 'Görünüm Teması',
      'shortcuts.title': 'Klavye Kısayolları',
      'shortcuts.newDownload': 'Yeni İndirme Ekle',
      'shortcuts.batch': 'Toplu İndirme / LinkGrabber',
      'shortcuts.pauseResume': 'Seçili İndirmeyi Duraklat / Başlat',
      'shortcuts.delete': 'Seçili İndirmeleri Sil',
      'shortcuts.search': 'Arama Kutusuna Odaklan',
      'shortcuts.categories': 'IDM Klasör Kategorileri',
      'shortcuts.allDownloads': 'Tüm İndirmeler Görünümü',
      'shortcuts.help': 'Kısayol Penceresini Aç / Kapat',
      'shortcuts.escape': 'Pencereleri / Menüyü Kapat',
      'shortcuts.hint': 'Metin kutuları dışındayken tek tuş kısayolları aktiftir.',
      'ob.skip': 'Atla',
      'ob.prev': 'Geri',
      'ob.next': 'Devam Et',
      'ob.finish': 'Kaydet ve kapat',
      'ob.tab1': 'Motor',
      'ob.tab2': 'Klasörler',
      'ob.tab3': 'Tarayıcı',
      'ob.tab4': 'Özet',
      'ob.preview': 'Etkileşimli önizleme',
      'ob.step1Tag': '01 / 04 · BAĞLANTILAR',
      'ob.step1Title': 'İndirme kanalları işi nasıl paylaşır?',
      'ob.step1Desc': 'Bu örnekte 04 numaralı kanal işini bitirince 11’in kalan verisinin yarısını devralır. Profil seçmezseniz mevcut ayarlarınız korunur.',
      'ob.profStandard': 'Standart',
      'ob.profTurbo': 'Turbo',
      'ob.profGaming': 'Sınırlı',
      'ob.simBtn': 'Devri göster',
      'ob.kpiSpeed': 'İLERLEME',
      'ob.kpiTtfb': 'DEVREDEN',
      'ob.kpiSteal': 'DEVRALAN',
      'ob.kpiLanes': 'KANAL',
      'ob.stealUnit': '{count} bölme',
      'ob.step2Tag': '02 / 04 · AKILLI KLASÖR & KATEGORİ HARİTASI',
      'ob.step2Title': 'Dosyalar nereye kaydedilsin?',
      'ob.step2Desc': 'Bir dosya uzantısının üzerine gelin veya tıklayın; Siphra\'nın dosyayı hangi klasöre yönlendirdiğini canlı görün.',
      'ob.autoSortBadge': 'OTOMATİK SINIFLANDIRMA',
      'ob.routeLabel': 'ROTA',
      'ob.treeHint': 'Kategori klasörleri',
      'ob.step3Tag': '03 / 04 · ZEN BROWSER & CHROMIUM KÖPRÜSÜ',
      'ob.step3Title': 'Tarayıcı eklentisini bağlayın',
      'ob.step3Desc': 'Eklentiyi tarayıcınıza kurun. Otomatik eşleşme kapalıysa Ayarlar bölümünden eşleştirme kodu alın.',
      'ob.bridgeOnline': 'Yerel motor çevrimiçi',
      'ob.bridgeOffline': 'Yerel motor çevrimdışı',
      'ob.bridgeAutoPairDesc': 'Manuel bağlantı için Ayarlar bölümünden kod alın.',
      'ob.pairChecking': 'Eklenti durumu sorgulanıyor...',
      'ob.pairNone': 'Eşleşmiş tarayıcı yok',
      'ob.pairActiveCount': '{count} eşleşmiş · {active} yakın zamanda etkin',
      'ob.zeroClickBadge': 'Eşleştirme',
      'ob.zenQuickDesc': 'about:debugging sayfasını açın veya siphra-firefox-zen.xpi paketini tarayıcıya sürükleyin.',
      'ob.chromeQuickDesc': 'Uzantılar sayfasında Geliştirici Modunu açıp extensions\\chromium klasörünü yükleyin.',
      'ob.openDistBtn': 'extensions\\dist Klasörünü Aç',
      'ob.openChromeBtn': 'extensions\\chromium Klasörünü Aç',
      'ob.step4Tag': '04 / 04 · TERCİHLER',
      'ob.step4Title': 'Ayarları gözden geçirin',
      'ob.step4Desc': 'Yalnızca değiştirdiğiniz ayarlar kaydedilir.',
      'ob.readyPill': 'ÖZET',
      'ob.sumEngineLabel': 'MOTOR PROFİLİ',
      'ob.sumFoldersLabel': 'AKILLI KLASÖRLER',
      'ob.sumBridgeLabel': 'TARAYICI KÖPRÜSÜ',
      'ob.sumFoldersCount': '{count} etkin kategori',
      'ob.themeLabel': 'ARAYÜZ TEMASI',
      'ob.scNew': 'Yeni İndirme',
      'ob.scBatch': 'Toplu Ekle',
      'ob.scPause': 'Duraklat / Başlat',
      'ob.scSearch': 'Ara',
      'ob.hintSteps': 'Adımlar',
      'ob.hintNav': 'Gezin'
    },
    en: {
      'topbar.toggleSidebar': 'Toggle Sidebar',
      'topbar.sidebarAria': 'Sidebar',
      'topbar.engineStatusTitle': 'Local Engine Status',
      'topbar.addUrl': 'New Download',
      'topbar.addUrlTitle': 'Add New File or Video URL (Ctrl+N)',
      'topbar.batch': 'Batch',
      'topbar.batchTitle': 'Batch Download via URL List or Pattern (Ctrl+B)',
      'list.drop': 'Drop URL or .txt link list',
      'list.export': 'Export List (JSON)',
      'list.import': 'Import URLs (JSON/TXT)',
      'list.privacy': 'Export removes URL parameters. Some links may need to be refreshed.',
      'list.empty': 'No valid HTTP or HTTPS links found.',
      'list.error': 'Could not read the list. Check the file format.',
      'list.skipped': 'Skipped {count} invalid or sensitive links during export.',
      'topbar.resumeAll': 'Resume All',
      'topbar.resumeAllTitle': 'Start All Paused & Queued Downloads',
      'topbar.pauseAll': 'Pause All',
      'topbar.pauseAllTitle': 'Pause All Active Downloads',
      'topbar.clearCompleted': 'Clear',
      'topbar.clearCompletedTitle': 'Clear Completed Items from List',
      'topbar.searchPlaceholder': 'Search...',
      'topbar.extStatusTitle': 'Extension Status & Quick Setup',
      'topbar.extStatusIdle': 'Extensions: 0',
      'topbar.extStatusCount': 'Extensions: {count}',
      'topbar.langToggleTitle': 'Switch Language (TR / EN)',
      'topbar.onboarding': 'Setup Tour',
      'topbar.onboardingTitle': 'Open Setup Tour',
      'topbar.shortcutsTitle': 'Keyboard Shortcuts (?)',
      'topbar.settings': 'Settings',
      'topbar.settingsTitle': 'Settings & Browser Extension Setup',
      'status.connecting': 'Connecting',
      'status.online': 'Connected',
      'status.offline': 'Offline',
      'sidebar.statusTitle': 'STATUS',
      'sidebar.foldersTitle': 'FOLDERS',
      'sidebar.baseDirTitle': 'Base Download Folder',
      'sidebar.browserTitle': 'BROWSER',
      'sidebar.sniffedStreams': 'Captured Media',
      'sidebar.netSpeed': 'NETWORK',
      'sidebar.connections': '{count} Conn.',
      'sidebar.limitLabel': 'Limit',
      'sidebar.limitTitle': 'Global Download Speed Limit',
      'sidebar.unlimited': 'Unlimited',
      'sidebar.customLimit': 'Custom (KB/s)...',
      'sidebar.customLimitPlaceholder': 'KB/s',
      'sidebar.applyLimit': 'Apply',
      'sidebar.liveLabel': 'Live',
      'sidebar.liveStreamTitle': 'Real-Time Stream',
      'sidebar.ytdlpReady': 'yt-dlp ready ({ver})',
      'sidebar.ytdlpMissing': 'yt-dlp missing',
      'sidebar.ffmpegReady': 'ffmpeg ready',
      'sidebar.ffmpegMissing': 'ffmpeg not found',
      'sidebar.openCat.Video': 'Open Downloads\\Video folder',
      'sidebar.openCat.Compressed': 'Open Downloads\\Compressed folder',
      'sidebar.openCat.Programs': 'Open Downloads\\Programs folder',
      'sidebar.openCat.Documents': 'Open Downloads\\Documents folder',
      'sidebar.openCat.Music': 'Open Downloads\\Music folder',
      'sidebar.openCat.Images': 'Open Downloads\\Images folder',
      'sidebar.openCat.Other': 'Open Downloads\\Other folder',
      'filter.all': 'All Downloads',
      'filter.active': 'Active',
      'filter.activeTitle': 'Active Downloads',
      'filter.paused': 'Paused',
      'filter.pausedTitle': 'Queued / Paused',
      'filter.completed': 'Completed',
      'filter.failed': 'Failed / Canceled',
      'filter.failedTitle': 'Failed / Canceled Downloads',
      'cat.Video': 'Video',
      'cat.Compressed': 'Compressed',
      'cat.Programs': 'Programs',
      'cat.Documents': 'Documents',
      'cat.Music': 'Music',
      'cat.Images': 'Images',
      'cat.Other': 'Other',
      'catOpt.Video': 'Video (Downloads\\Video)',
      'catOpt.Compressed': 'Compressed (Downloads\\Compressed)',
      'catOpt.Programs': 'Programs (Downloads\\Programs)',
      'catOpt.Documents': 'Documents (Downloads\\Documents)',
      'catOpt.Music': 'Music (Downloads\\Music)',
      'catOpt.Images': 'Images (Downloads\\Images)',
      'catOpt.Other': 'Other (Downloads\\Other)',
      'bulk.selected': '{count} selected',
      'bulk.resume': 'Resume',
      'bulk.pause': 'Pause',
      'bulk.delete': 'Delete',
      'clip.detected': 'Clipboard link detected',
      'palette.title': 'Command palette',
      'palette.search': 'Search commands or categories…',
      'palette.empty': 'No matching commands',
      'palette.add': 'Add URL or video',
      'playlist.load': 'Load Playlist',
      'playlist.title': 'Playlist Picker',
      'playlist.url': 'Playlist URL',
      'playlist.fetch': 'Load',
      'playlist.loading': 'Loading playlist…',
      'playlist.count': 'Videos ({n})',
      'playlist.search': 'Search videos',
      'playlist.all': 'Select all',
      'playlist.clear': 'Clear',
      'playlist.queue': 'Queue selected ({n})',
      'playlist.progress': 'Queuing · {n}/{total}',
      'playlist.empty': 'No downloadable videos found.',
      'playlist.none': 'No matching videos.',
      'playlist.error': 'Could not load playlist. {err}',
      'playlist.partial': 'Failed to queue {n} videos. They remain selected for retry. {err}',
      'playlist.best': 'Best',
      'playlist.4k': '4K / 2160p',
      'playlist.m4a': 'Audio only (M4A)',
      'playlist.detected': 'Playlist detected — Open playlist',
      'playlist.limit': '{n} videos · Only the first 100 entries were checked',
      'playlist.mp3': 'Audio only (MP3)',
      'tracks.title': 'Subtitles and audio',
      'tracks.subs': 'Subtitles',
      'tracks.embed': 'Embed subtitles',
      'tracks.audio': 'Audio language',
      'tracks.auto': 'Automatic',
      'tracks.original': 'Original',
      'palette.batch': 'Batch download',
      'palette.clear': 'Clear completed',
      'palette.scheduler': 'Open scheduler',
    'analytics.title': 'Download Statistics',
    'analytics.total': 'Total Downloaded',
    'analytics.completed': 'Completed Files',
    'analytics.peak': 'Peak Speed',
    'analytics.week': 'Last 7 days',
    'analytics.categories': 'Traffic by category',
    'analytics.loading': 'Loading statistics…',
    'analytics.error': 'Could not load statistics.',
    'analytics.files': 'Files: {count}',
      'palette.settings': 'Open settings',
      'palette.enable': 'Enable clipboard monitor',
      'palette.disable': 'Disable clipboard monitor',
      'palette.lang': 'Switch language · TR',
      'palette.filter': 'Filter by category · {name}',
      'clip.dismiss': 'Dismiss',
      'clip.storage': 'Could not save the clipboard preference.',
      'bw.title': 'Bandwidth scheduler',
      'bw.start': 'Start hour (0–23)',
      'bw.end': 'End hour (0–23)',
      'bw.inside': 'Inside speed limit (KB/s)',
      'bw.outside': 'Outside speed limit (KB/s)',
      'bw.help': 'Use 0 KB/s for unlimited speed. Times are local and can cross midnight.',
      'post.title': 'When the queue finishes',
      'post.none': 'Do nothing',
      'post.notify': 'Notify me',
      'post.sleep': 'Sleep',
      'post.shutdown': 'Shut down',
      'post.finished': 'Download queue finished.',
      'post.sleepAlert': 'Computer will sleep in {n} s.',
      'post.shutdownAlert': 'Computer will shut down in {n} s.',
      'post.failed': 'Cancellation failed. Try again.',
      'ob.demo': 'Demo / Simulation',
      'ob.real': 'Actual speed depends on your network and server capacity.',
      'clip.probe': 'Probe',
      'clip.download': 'Download',
      'clip.sectionTitle': 'Clip Range & SponsorBlock',
      'clip.start': 'Start (e.g. 01:15)',
      'clip.end': 'End (e.g. 02:30)',
      'clip.endPlaceholder': '02:30',
      'clip.sponsorBlock': 'Auto-remove sponsor segments (SponsorBlock)',
      'clip.sponsorsDetected': '{count} sponsor segment(s) detected',
      'clip.invalidTime': 'Invalid time format (e.g. 01:15 or 00:01:15)',
      'clip.invalidRange': 'End time must be greater than start time',
      'table.selectAll': 'Select All',
      'table.filename': 'File Name',
      'table.size': 'Size',
      'table.progress': 'Status & Progress',
      'table.speed': 'Speed',
      'table.eta': 'Time',
      'table.etaTooltip': 'Estimated time remaining',
      'table.durationTooltip': 'Download time: {duration}',
      'table.category': 'Category',
      'table.actions': 'Actions',
      'table.sortHint': 'Click to sort',
      'table.itemsCount': '{count} items',
      'table.streamsCount': '{count} streams',
      'table.untitled': 'Untitled Download',
      'table.parts': '{count} segments',
      'table.splits': '{count} splits',
      'common.unknown': 'Unknown',
      'common.close': 'Close',
      'common.cancel': 'Cancel',
      'common.giveUp': 'Cancel',
      'common.save': 'Save',
      'common.copy': 'Copy',
      'common.confirm': 'Confirm',
      'common.default': 'Default',
      'common.waiting': 'Waiting',
      'common.file': 'file',
      'state.downloading': 'Downloading',
      'state.probing': 'Probing',
      'state.muxing': 'Muxing',
      'state.verifying': 'Verifying',
      'state.paused': 'Paused',
      'state.queued': 'Queued',
      'state.completed': 'Completed',
      'state.failed': 'Failed',
      'state.canceled': 'Canceled',
      'state.expired_url': 'URL Expired',
      'act.pause': 'Pause',
      'act.resume': 'Resume',
      'act.resumeStart': 'Resume / Start',
      'act.retry': 'Retry Download',
      'act.openFile': 'Open File',
      'act.openFolder': 'Show in Folder',
      'act.extract': 'Extract to Folder',
      'act.sharePhone': 'Send to Phone (QR)',
      'act.delete': 'Remove / Delete',
      'act.moveUp': 'Move Up in Queue',
      'act.moveDown': 'Move Down in Queue',
      'priority.high': 'High',
      'priority.normal': 'Normal',
      'priority.low': 'Low',
      'empty.title': 'No Active Downloads',
      'empty.desc': 'Add a file link, video URL or <code>.m3u8</code> stream.',
      'empty.addBtn': 'Add New Download',
      'empty.extBtn': 'Browser Extension Guide',
      'sniffed.viewTitle': 'Captured Media Streams',
      'sniffed.title': 'Captured Media Streams',
      'sniffed.desc': 'Live media streams captured by the Zen Browser or Chromium extension (<code>.m3u8</code>, <code>.mpd</code>, <code>.mp4</code>)',
      'sniffed.refresh': 'Refresh',
      'sniffed.clear': 'Clear',
      'sniffed.emptyTitle': 'No Captured Streams Yet',
      'sniffed.emptyDesc': 'Play a video in Zen Browser or Chrome and the extension automatically lists detected <code>.m3u8</code> / <code>.mpd</code> / <code>.mp4</code> streams here.',
      'sniffed.setupBtn': 'View Extension Setup',
      'sniffed.cardFallback': 'Captured Stream',
      'sniffed.liveStream': 'Live Stream',
      'sniffed.probeBtn': 'Probe',
      'sniffed.downloadBtn': 'Download',
      'drawer.copyPathTitle': 'Copy Target Path',
      'drawer.pause': 'Pause',
      'drawer.resume': 'Resume',
      'drawer.completed': 'Completed',
      'drawer.folder': 'Folder',
      'drawer.openFolderTitle': 'Show in Folder',
      'drawer.open': 'Open',
      'drawer.openFileTitle': 'Open File',
      'drawer.extract': 'Extract Here',
      'drawer.extractTitle': 'Extract Archive to Folder',
      'drawer.share': 'Send to Phone',
      'drawer.refreshUrl': 'Refresh URL',
      'drawer.refreshUrlTitle': 'Refresh Expired Link',
      'drawer.cancel': 'Cancel',
      'drawer.cancelTitle': 'Cancel Download',
      'drawer.closeTitle': 'Close Inspector',
      'drawer.downloadedTotal': 'Downloaded / Total',
      'drawer.duration': 'Download Time',
      'drawer.avgSpeed': 'Avg. Speed',
      'drawer.liveSpeed': 'Live Speed',
      'drawer.eta': 'ETA',
      'drawer.connections': 'Connections',
      'drawer.speedGraph': 'SPEED GRAPH',
      'drawer.peak': 'Peak: {speed}',
      'drawer.chunkMapTitle': 'FILE SEGMENT ALLOCATION (64 BLOCKS)',
      'drawer.threadsTitle': 'PARALLEL THREADS',
      'drawer.defaultTitle': 'Download Details',
      'drawer.rangeSupported': 'Range: Supported',
      'drawer.rangeSingle': 'Range: Single Stream',
      'drawer.stealCount': '{count} Splits',
      'drawer.verified': 'Verified',
      'drawer.mediaStream': 'Media stream',
      'drawer.singleStream': 'Single stream',
      'drawer.threadCount': '{count} threads',
      'drawer.blockTitle': 'Block {n}/64',
      'drawer.rangeTooltip': 'Byte Range',
      'drawer.stolenTag': 'Split #{id}',
      'legend.waiting': 'Waiting',
      'legend.active': 'Active',
      'legend.done': 'Done',
      'legend.paused': 'Paused',
      'legend.steal': 'Work-Steal',
      'stage.probe': '1. Probe',
      'stage.download': '2. Stream Download',
      'stage.mux': '3. FFmpeg Mux',
      'stage.done': '4. Ready',
      'ctx.toggle': 'Resume / Pause',
      'ctx.retry': 'Retry Download',
      'ctx.openFolder': 'Show in Folder',
      'ctx.openFile': 'Open File',
      'ctx.extract': 'Extract to Folder',
      'ctx.refreshUrl': 'Refresh URL',
      'ctx.copyUrl': 'Copy Link',
      'ctx.details': 'Show Segment Details',
      'ctx.priorityHigh': 'Priority: High',
      'ctx.priorityNormal': 'Priority: Normal',
      'ctx.priorityLow': 'Priority: Low',
      'ctx.moveUp': 'Move Up in Queue',
      'ctx.moveDown': 'Move Down in Queue',
      'ctx.remove': 'Remove from List',
      'ctx.deleteFile': 'Delete Permanently from Disk',
      'addModal.title': 'Add New Download or Video',
      'addModal.urlLabel': 'Download Link (File URL, YouTube, Twitch, Kick, Instagram, .m3u8)',
      'addModal.probeBtn': 'Probe',
      'addModal.probing': 'Analyzing link...',
      'addModal.qualityLabel': 'Video / Audio Quality',
      'addModal.sizeLabel': 'Size:',
      'addModal.rangeLabel': 'Resume (Range):',
      'addModal.typeLabel': 'Type:',
      'addModal.rangeMulti': 'Supported (Multi-Segment)',
      'addModal.rangeSingle': 'Single Stream',
      'addModal.filenameLabel': 'File Name',
      'addModal.filenamePlaceholder': 'Auto-detected',
      'addModal.categoryLabel': 'IDM Folder Category',
      'addModal.targetPathLabel': 'Target Save Path',
      'addModal.connectionsLabel': 'Parallel Connections:',
      'addModal.priorityLabel': 'Queue Priority',
      'addModal.scheduleLabel': 'Scheduled Download',
      'addModal.advancedHeaders': 'Advanced HTTP Headers (Referer / Cookie / User-Agent)',
      'addModal.queueBtn': 'Add to Queue',
      'addModal.startBtn': 'Start Download',
      'batchModal.title': 'Batch Download',
      'batchModal.tabUrls': 'URL List',
      'batchModal.tabPattern': 'Numeric Pattern ([01-10])',
      'batchModal.tabGrabber': 'LinkGrabber Selector',
      'batchModal.urlsLabel': 'Paste one URL per line',
      'batchModal.patternLabel': 'Pattern URL (Example: <code>https://cdn.example.com/ep-[01-12].mp4</code>)',
      'batchModal.previewBtn': 'Preview',
      'batchModal.generatedLabel': 'Generated Links',
      'batchModal.patternHint': 'Enter a pattern and click Preview...',
      'batchModal.noMatches': 'No matching URLs.',
      'batchModal.truncatedWarn': 'List truncated at budget limit ({max} URLs out of {total}).',
      'batchModal.invalidCount': '{count} invalid line(s) will be skipped.',
      'batchModal.categoryLabel': 'Category',
      'batchModal.catAuto': 'Auto (By File Extension)',
      'batchModal.connectionsLabel': 'Parallel Connections (1..16)',
      'batchModal.submitBtn': 'Start Batch Download',
      'grabber.sourceLabel': 'Paste Page HTML or Text Content',
      'grabber.scanBtn': 'Scan Links',
      'grabber.catAll': 'All',
      'grabber.searchPlaceholder': 'Filter links...',
      'grabber.emptyHint': 'Paste text or HTML to extract downloadable links.',
      'grabber.noMatches': 'No links match the current filter.',
      'grabber.needSelect': 'Select at least one link',
      'settings.title': 'Settings & Extension Setup',
      'settings.tabGeneral': 'General & Engine',
      'settings.tabAutomation': 'Scheduler & Automation',
      'settings.groupApp': 'APPLICATION',
      'settings.groupNetwork': 'NETWORK & FILES',
      'settings.groupIntegrations': 'INTEGRATIONS',
      'settings.tabNetwork': 'Network & Proxy',
      'settings.tabCategories': 'Categories & File Types',
      'settings.tabExtensions': 'Browser Extension',
      'settings.tabMedia': 'Media & yt-dlp',
      'settings.baseDirLabel': 'Base Download Folder',
      'settings.openFolder': 'Open Folder',
      'settings.collisionLabel': 'File Collision Policy',
      'settings.collisionRename': 'Auto-Rename — file (1).ext',
      'settings.collisionOverwrite': 'Overwrite Existing File',
      'settings.defaultConnLabel': 'Default Parallel Connections',
      'settings.maxConcurrentLabel': 'Max Concurrent Downloads',
      'settings.speedLimitLabel': 'Global Speed Limit (KB/s, 0 = Unlimited)',
      'domain.title': 'Site-Specific Rules (Per-Domain)',
      'domain.host': 'Host',
      'domain.example': '*.example.com',
      'domain.connections': 'Max connections',
      'domain.speed': 'Speed limit (KB/s)',
      'domain.add': 'Add',
      'domain.help': '0 = No site speed limit. Global and scheduled limits still apply.',
      'domain.toggle': 'Enable rule for {host}',
      'domain.delete': 'Delete',
      'domain.count': 'Max {n}',
      'domain.rate': '{n} KB/s',
      'domain.unlimited': 'Unlimited',
      'domain.full': 'You can add up to 100 rules.',
      'domain.invalid': 'Enter a valid host, 1-16 connections and a speed of 0-8796093022207 KB/s.',
      'domain.duplicate': 'Existing domain rule updated.',
      'settings.language': 'Interface Language',
      'settings.proxy': 'Proxy URL (HTTP / SOCKS5)',
      'settings.connectTimeoutLabel': 'Connect Timeout (s)',
      'settings.maxRetriesLabel': 'Max Retries',
      'settings.userAgentLabel': 'Custom User-Agent',
      'settings.userAgentPlaceholder': 'Default browser User-Agent',
      'settings.categoriesHint': 'Customize the target folder and comma-separated file extensions for each category.',
      'settings.resetCategories': 'Reset Defaults',
      'settings.categoriesAllOthers': 'All other extensions (catch-all)',
      'settings.categoriesReset': 'Category defaults loaded (click Save to apply)',
      'settings.confirmBeforeDownload': 'Show download confirmation dialog (IDM-style)',
      'downloadInfo.title': 'Download File Info',
      'downloadInfo.folder': 'Save Folder',
      'downloadInfo.start': 'Start Download',
      'downloadInfo.later': 'Download Later',
      'downloadInfo.loadError': 'Could not load pending downloads.',
      'downloadInfo.actionError': 'Could not complete the action. Please try again.',
      'downloadInfo.required': 'Enter a filename and save folder.',
      'settings.autoCaptureTitle': 'Auto-Capture Browser Downloads',
      'settings.autoCaptureDesc': 'Automatically hands off Zen Browser or Chromium downloads to Siphra.',
      'settings.launchOnStartup': 'Launch on Windows Startup',
      'settings.launchOnStartupDesc': 'Automatically starts Siphra minimized in the system tray when Windows boots.',
      'settings.clipboard': 'Clipboard Monitor',
      'settings.clipboardDesc': 'Detects copied download URLs when the Siphra window gains focus.',
      'settings.autoExtract': 'Auto-Extract ZIP Archives',
      'settings.autoExtractDesc': 'Safely extracts completed .zip archives with Zip-Slip protection.',
      'settings.soundNotify': 'Play Sound on Completion',
      'settings.soundNotifyDesc': 'Plays a subtle chime when a download completes.',
      'settings.desktopNotify': 'Show Desktop Notification',
      'settings.desktopNotifyDesc': 'Displays a system notification for background completions.',
      'settings.schedulerTitle': 'Scheduler / Working Window',
      'settings.schedulerStart': 'Start Time',
      'settings.schedulerEnd': 'End Time',
      'settings.schedulerAutoStop': 'Auto-pause active downloads outside working window',
      'settings.schedulerInWindow': 'In Working Window',
      'settings.schedulerOutsideWindow': 'Outside Window (Waiting)',
      'settings.pairedTitle': 'Paired Browser Extensions',
      'settings.customRulesTitle': 'Site / Extension Custom Category Rules',
      'settings.addCustomRule': '+ Add Rule',
      'settings.ruleDomainPlaceholder': 'Domain (e.g. *.github.com)',
      'settings.ruleExtPlaceholder': 'Ext (e.g. zip, tar.gz)',
      'settings.ruleTagPlaceholder': 'Tag',
      'settings.ruleFolder': 'Custom Folder',
      'settings.ruleFolderError': 'Enter a valid subfolder (e.g. ISOs/Linux). Absolute paths and .. are not allowed.',
      'settings.pairCodeLabel': 'Extension Pairing Code:',
      'settings.generatePairCode': 'Generate Code',
      'auth.title': 'Admin Session Authentication',
      'auth.desc': 'Enter the Siphra admin access token (X-Siphra-Token) to continue.',
      'auth.tokenLabel': 'Access Token',
      'auth.submit': 'Sign In',
      'auth.invalid': 'Invalid access token',
      'settings.signedXpiBadge': 'Official Signed .XPI',
      'settings.zenStep1': 'Click <strong>Open Folder</strong> below to open the extension package folder.',
      'settings.zenStep2': '<strong>Drag and drop</strong> <code>siphra-firefox-zen.xpi</code> onto an open Zen Browser / Firefox window (or install from file in <code>about:addons</code>).',
      'settings.zenStep3': 'Click <strong>Add</strong> in the prompt to install permanently.',
      'settings.zenDevFallback': 'Developer Mode (about:debugging + manifest)',
      'extModal.title': 'Extension Status & Quick Setup',
      'extModal.pairedTitle': 'Live Paired Browsers',
      'extModal.refresh': 'Refresh',
      'extModal.noClients': 'No paired browser extensions yet.',
      'extModal.noClientsDesc': 'You can get a pairing code in Settings.',
      'extModal.autoPairOn': 'Zero-Click Auto-Pair Active',
      'extModal.autoPairOff': 'Auto-Pair Disabled',
      'extModal.methodAuto': 'Auto-Paired',
      'extModal.methodManual': 'Manual Code',
      'extModal.lastSeenLabel': 'Last seen: {time}',
      'extModal.lastSeenNow': 'Just now',
      'extModal.lastSeenSec': '{n}s ago',
      'extModal.lastSeenMin': '{n}m ago',
      'extModal.lastSeenHour': '{n}h ago',
      'extModal.revoke': 'Disconnect',
      'extModal.revoked': 'Extension disconnected',
      'extModal.revokeFail': 'Could not disconnect: {err}',
      'extModal.zenTitle': 'Zen Browser / Firefox',
      'extModal.zenDebugHint': 'Debugging Page (Temporary Add-on)',
      'extModal.zenManifestHint': 'Manifest File (Developer Setup)',
      'extModal.zenXpiHint': 'Permanent .XPI Package (Drag & Drop)',
      'extModal.chromeTitle': 'Chromium (Chrome / Edge / Brave)',
      'extModal.chromeUrlHint': 'Extensions Page',
      'extModal.chromeDirHint': 'Unpacked Extension Folder (Developer Mode)',
      'extModal.chromeZipHint': 'Distributable .ZIP Package',
      'extModal.openSettings': 'Open Extension Settings',
      'settings.chromeStep1': 'Open <code>chrome://extensions</code> or <code>edge://extensions</code>.',
      'settings.chromeStep2': 'Enable <strong>Developer mode</strong> in the top-right corner.',
      'settings.chromeStep3': 'Click <strong>Load unpacked</strong> and select:',
      'settings.chromeNote': 'Bridge endpoint: communicates directly with the Siphra engine via <code>http://127.0.0.1:45780</code>.',
      'settings.bridgeStatusLabel': 'Local Bridge Status:',
      'settings.bridgeReady': 'http://127.0.0.1:45780/api/health ready',
      'settings.testBridgeBtn': 'Test Connection',
      'settings.defaultMediaQualityLabel': 'Default Media Quality',
      'settings.qualityBest': 'Best Quality (Auto)',
      'settings.qualityMp3': 'Audio Only (MP3 320k)',
      'settings.qualityM4a': 'Audio Only (M4A)',
      'settings.defaultSponsorBlockLabel': 'Default SponsorBlock',
      'settings.defaultSponsorBlockDesc': 'Automatically enables sponsor removal for new media downloads.',
      'settings.saveBtn': 'Save Settings',
      'settings.pathOpened': 'Folder opened',
      'settings.pathOpenFail': 'Could not open folder: {err}',
      'settings.checkApp': 'Check for Siphra Update',
      'settings.appCurrent': 'Siphra is up to date (v{current})',
      'settings.appAvailable': 'Update available: v{current} -> v{latest}',
      'settings.appFailed': 'Could not check for Siphra updates. Try again.',
      'settings.appRelease': 'View release on GitHub',
      'settings.appBadge': 'Update: v{latest}',
      'settings.speedPresetUnlimited': 'Unlimited',
      'settings.diagnosticsTitle': 'Diagnostics Export',
      'settings.diagnosticsDesc': 'Exports OS, engine versions, RAM usage and recent logs as JSON with tokens, cookies, proxy passwords and user paths redacted.',
      'settings.exportDiagnosticsBtn': 'Export Diagnostics',
      'settings.exportingDiagnostics': 'Preparing diagnostics report...',
      'settings.diagnosticsExported': 'Redacted diagnostics exported: {file}',
      'settings.diagnosticsFailed': 'Could not export diagnostics: {err}',
      'settings.ytdlpTitle': 'yt-dlp Video Engine',
      'settings.ffmpegTitle': 'FFmpeg Media Muxer',
      'settings.checking': 'Checking...',
      'settings.updateYtdlpBtn': 'Update / Install yt-dlp',
      'settings.checkYtdlp': 'Check for yt-dlp Update',
      'settings.ytdlpCurrent': 'Up to date (v{current})',
      'settings.ytdlpAvailable': 'Update available: v{current} -> v{latest}',
      'settings.ytdlpRelease': 'View release on GitHub',
      'settings.ytdlpUnknown': 'Could not read the installed yt-dlp version.',
      'settings.ytdlpCheckFailed': 'Could not check for updates. Try again.',
      'settings.updatingYtdlp': 'Updating...',
      'settings.ytdlpInstalled': 'Installed - Version: {ver} ({path})',
      'settings.ytdlpMissing': 'Not installed yet. Click below to download automatically.',
      'settings.ffmpegInstalled': 'Installed ({path})',
      'settings.ffmpegMissing': 'Not found in PATH or bin/.',
      'settings.ffmpegDesc': 'Merges YouTube 4K/1080p DASH streams and <code>.m3u8</code> HLS videos losslessly into MP4/MP3.',
      'confirm.newUrlLabel': 'New Download URL',
      'confirm.execTitle': 'Executable File Warning',
      'confirm.execMsg': 'This is an executable file ({cat}\\{name}). Are you sure you want to run it?',
      'confirm.execRun': 'Run',
      'confirm.delTitle': 'Remove Download',
      'confirm.delSingle': '"{name}"',
      'confirm.delMulti': '{count} selected downloads',
      'confirm.delMsg': 'How would you like to remove {label}?',
      'confirm.delList': 'Remove from List',
      'confirm.delDisk': 'Delete from Disk',
      'confirm.refreshTitle': 'Refresh Download URL',
      'confirm.refreshMsg': 'Enter the new URL for "{name}". If the remote file matches, the download resumes from the saved bytes. If the file changed, it restarts from the beginning.',
      'confirm.refreshBtn': 'Refresh Link',
      'share.title': 'Send to Phone over Wi-Fi',
      'share.hint': 'Scan with your phone camera on the same Wi-Fi network. Link is scoped to this file only.',
      'share.expiresIn': 'Expires in:',
      'share.stop': 'Stop Sharing',
      'share.stopped': 'Local share stopped',
      'share.expired': 'Share link expired',
      'share.failed': 'Failed to start share: {err}',
      'toast.copied': 'Copied to clipboard',
      'toast.copyFail': 'Copy failed',
      'toast.linkCopied': 'Link copied',
      'toast.pathCopied': 'File path copied',
      'toast.folderPathCopied': 'Folder path copied',
      'toast.completed': '{name} completed ({cat})',
      'toast.invalidUrl': 'Enter a valid URL',
      'toast.invalidHttpUrl': 'Please enter a valid HTTP/HTTPS URL',
      'toast.probeErr': 'Probe failed: {err}',
      'toast.started': 'Download started',
      'toast.queued': 'Added to queue',
      'toast.startFail': 'Could not start download: {err}',
      'toast.batchNeedUrl': 'Enter at least one valid HTTP/HTTPS URL',
      'toast.batchBadPattern': 'Enter a valid pattern URL',
      'toast.batchEmptyPattern': 'No valid URLs generated from pattern',
      'toast.batchQueued': '{count} downloads queued',
      'toast.batchErr': 'Batch download error: {err}',
      'toast.openFolder': 'Folder opened',
      'toast.openFile': 'Opening file',
      'toast.canceled': 'Download canceled',
      'toast.retrying': 'Restarting download',
      'toast.actionFail': 'Action failed: {err}',
      'toast.extracted': 'Archive extracted: {path}',
      'toast.extractFail': 'Extraction failed: {err}',
      'toast.deleteFail': 'Delete failed: {err}',
      'toast.deletedPartial': '{ok} item(s) deleted, {fail} item(s) failed',
      'toast.deletedCount': '{count} file(s) deleted from disk',
      'toast.removedCount': '{count} item(s) removed from list',
      'toast.deletedDisk': 'File deleted from disk',
      'toast.removedList': 'Removed from list',
      'toast.urlRefreshed': 'URL refreshed, resuming download',
      'toast.urlRefreshedReset': 'Target file changed; partial progress was reset and download restarted',
      'toast.priorityUpdated': 'Priority updated',
      'toast.reordered': 'Queue order updated',
      'toast.pairCodeReady': 'Pairing code generated (one-time)',
      'toast.pairCodeFail': 'Could not generate pairing code: {err}',
      'toast.batchDeduplicated': 'Duplicate batch request deduplicated ({count} items)',
      'toast.folderOpen': 'Opened Downloads\\{cat}',
      'toast.folderFail': 'Could not open folder: {err}',
      'toast.speedLimited': 'Speed limit: {rate}',
      'toast.speedUnlimited': 'Speed limit removed',
      'toast.speedFail': 'Could not set speed limit: {err}',
      'toast.invalidSpeedLimit': 'Enter a valid KB/s speed limit',
      'toast.pausedCount': '{count} downloads paused',
      'toast.resumedCount': '{count} downloads started',
      'toast.clearedCount': '{count} completed items cleared',
      'toast.sniffedCleared': 'Captured media list cleared',
      'toast.invalidProxy': 'Invalid Proxy URL (must start with http://, https://, or socks5://)',
      'toast.settingsSaved': 'Settings saved',
      'toast.saveFail': 'Could not save: {err}',
      'toast.testing': 'Testing...',
      'toast.bridgeOk': 'Connection OK ({app} v{ver} / {count} items)',
      'toast.bridgeFail': 'Connection error: {err}',
      'toast.ytdlpUpdated': 'yt-dlp updated ({ver})',
      'toast.ytdlpFail': 'Could not update yt-dlp: {err}',
      'toast.deletedDiskPartial': 'Removed from list, but {count} file(s) could not be deleted from disk',
      'notif.doneTitle': 'Siphra — Download Completed',
      'settings.accentThemeLabel': 'Appearance Theme',
      'shortcuts.title': 'Keyboard Shortcuts',
      'shortcuts.newDownload': 'Add New Download',
      'shortcuts.batch': 'Batch Download / LinkGrabber',
      'shortcuts.pauseResume': 'Pause / Resume Selected Download',
      'shortcuts.delete': 'Delete Selected Downloads',
      'shortcuts.search': 'Focus Search Input',
      'shortcuts.categories': 'Switch IDM Folder Categories',
      'shortcuts.allDownloads': 'All Downloads View',
      'shortcuts.help': 'Toggle Shortcuts Modal',
      'shortcuts.escape': 'Close Modals / Context Menu',
      'shortcuts.hint': 'Single-key shortcuts are active outside text inputs.',
      'ob.skip': 'Skip',
      'ob.prev': 'Back',
      'ob.next': 'Continue',
      'ob.finish': 'Save and close',
      'ob.tab1': 'Engine',
      'ob.tab2': 'Folders',
      'ob.tab3': 'Browser',
      'ob.tab4': 'Review',
      'ob.preview': 'Interactive preview',
      'ob.step1Tag': '01 / 04 · CONNECTIONS',
      'ob.step1Title': 'How do download lanes share work?',
      'ob.step1Desc': 'In this example, lane 04 finishes first and takes half of lane 11’s remaining bytes. Leave the profile unselected to keep your settings.',
      'ob.profStandard': 'Standard',
      'ob.profTurbo': 'Turbo',
      'ob.profGaming': 'Limited',
      'ob.simBtn': 'Show handoff',
      'ob.kpiSpeed': 'PROGRESS',
      'ob.kpiTtfb': 'FROM',
      'ob.kpiSteal': 'TO',
      'ob.kpiLanes': 'LANES',
      'ob.stealUnit': '{count} splits',
      'ob.step2Tag': '02 / 04 · SMART FOLDERS & CATEGORY MAP',
      'ob.step2Title': 'Where should files go?',
      'ob.step2Desc': 'Hover or click any extension chip to inspect its live destination folder in the Siphra tree.',
      'ob.autoSortBadge': 'AUTO-CLASSIFICATION',
      'ob.routeLabel': 'ROUTE',
      'ob.treeHint': 'Category folders',
      'ob.step3Tag': '03 / 04 · ZEN BROWSER & CHROMIUM BRIDGE',
      'ob.step3Title': 'Connect your browser extension',
      'ob.step3Desc': 'Install the extension. If auto-pairing is off, get a pairing code from Settings.',
      'ob.bridgeOnline': 'Local engine online',
      'ob.bridgeOffline': 'Local engine offline',
      'ob.bridgeAutoPairDesc': 'For manual pairing, get a code in Settings.',
      'ob.pairChecking': 'Checking live extension status...',
      'ob.pairNone': 'No paired browsers',
      'ob.pairActiveCount': '{count} paired · {active} recently active',
      'ob.zeroClickBadge': 'Pairing',
      'ob.zenQuickDesc': 'Open about:debugging or drag siphra-firefox-zen.xpi onto your Zen / Firefox window.',
      'ob.chromeQuickDesc': 'Enable Developer Mode in Extensions and load the extensions\\chromium folder.',
      'ob.openDistBtn': 'Open extensions\\dist Folder',
      'ob.openChromeBtn': 'Open extensions\\chromium Folder',
      'ob.step4Tag': '04 / 04 · PREFERENCES',
      'ob.step4Title': 'Review your settings',
      'ob.step4Desc': 'Only the settings you changed will be saved.',
      'ob.readyPill': 'REVIEW',
      'ob.sumEngineLabel': 'ENGINE PROFILE',
      'ob.sumFoldersLabel': 'SMART FOLDERS',
      'ob.sumBridgeLabel': 'BROWSER BRIDGE',
      'ob.sumFoldersCount': '{count} active categories',
      'ob.themeLabel': 'INTERFACE THEME',
      'ob.scNew': 'New Download',
      'ob.scBatch': 'Batch Add',
      'ob.scPause': 'Pause / Resume',
      'ob.scSearch': 'Search',
      'ob.hintSteps': 'Steps',
      'ob.hintNav': 'Navigate'
    }
  };

  const VALID_ACCENT_THEMES = [
    'obsidian-aurora',
    'nordic-glacier',
    'solaris-dusk',
    'velvet-prism',
    'titanium-pro',
    'daylight-pearl'
  ];

  const LEGACY_THEME_MAP = {
    indigo: 'obsidian-aurora',
    emerald: 'nordic-glacier',
    amber: 'solaris-dusk',
    crimson: 'velvet-prism'
  };

  function resolveStoredTheme() {
    if (typeof localStorage === 'undefined') return 'obsidian-aurora';
    const raw = localStorage.getItem('siphra_accent_theme') || '';
    if (VALID_ACCENT_THEMES.includes(raw)) return raw;
    if (LEGACY_THEME_MAP[raw]) return LEGACY_THEME_MAP[raw];
    return 'obsidian-aurora';
  }

  function resolveStoredLang() {
    if (typeof localStorage === 'undefined') return 'tr';
    const stored = localStorage.getItem('siphra_lang') || localStorage.getItem('voltdm_lang');
    return stored === 'en' ? 'en' : 'tr';
  }

  const state = {
    lang: resolveStoredLang(),
    accentTheme: resolveStoredTheme(),
    apiToken: null,
    sessionEstablished: false,
    authPromptOpen: false,
    paths: {},
    pairedClients: [],
    pairedClientsCount: 0,
    autoPairExtensions: null,
    pairedActiveCount: null,
    pairUnavailable: false,
    schedulerState: null,
    downloads: [],
    sniffedStreams: [],
    settings: {
      baseDownloadDir: '',
      defaultConnections: 8,
      maxConcurrentDownloads: 3,
      speedLimitBps: 0,
      globalSpeedLimitKbps: 0,
      connectTimeoutSec: 15,
      maxRetries: 4,
      userAgent: '',
      defaultMediaQuality: 'best',
      defaultSponsorBlock: false,
      categories: [],
      customCategoryRules: [],
      scheduler: {
        enabled: false,
        startTime: '01:00',
        endTime: '08:00',
        autoStopOutsideWindow: false
      },
      autoCapture: true,
      confirmBeforeDownload: true,
      collisionPolicy: 'rename',
      language: 'tr',
      proxyUrl: '',
      clipboardMonitor: false,
      autoExtractArchives: false,
      soundOnComplete: true,
      desktopNotify: true,
      launchOnStartup: true
    },
    health: {
      online: false,
      ytDlpAvailable: false,
      ffmpegAvailable: false,
      engines: {}
    },
    ytdlpCheck: null,
    filterType: 'status',
    filterValue: 'all',
    searchQuery: '',
    sortKey: null,
    sortDir: null,
    selectedIds: new Set(),
    activeDrawerId: null,
    contextMenuId: null,
    speedHistory: new Map(),
    globalSpeedHistory: new Array(32).fill(0),
    lastGlobalSparkSampleTs: 0,
    probeResult: null,
    selectedQuality: null,
    batchRequestId: '',
    grabbedLinks: [],
    grabberSelectedUrls: new Set(),
    clipboardMonitorEnabled: readClipboardPreference(),
    pendingClipboardUrl: '',
    activeShareId: null,
    shareTimer: null,
    ws: null,
    sse: null,
    wsConnected: false,
    wsReconnectTimer: null
  };

  // ---------- Utility Helpers ----------

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function t(key, vars = {}) {
    const dict = I18N[state.lang] || I18N.tr;
    let str = dict[key] !== undefined ? dict[key] : (I18N.tr[key] !== undefined ? I18N.tr[key] : key);
    for (const [k, v] of Object.entries(vars)) {
      str = str.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v ?? ''));
    }
    return str;
  }

  function renderAppUpdate() {
    const result = state.appUpdate;
    const status = $('#app-update-status');
    const badge = $('#app-update-badge');
    const link = $('#app-release-link');
    status.textContent = result ? t(result.key, result) : '';
    badge.hidden = result?.updateAvailable !== true;
    link.hidden = !result?.releaseUrl;
    if (result?.releaseUrl) {
      link.href = badge.href = result.releaseUrl;
      badge.textContent = t('settings.appBadge', result);
    }
  }

  async function checkAppUpdate(force) {
    const button = $('#btn-check-app-update');
    button.disabled = true;
    state.appUpdate = { key: 'settings.checking' };
    renderAppUpdate();
    try {
      const result = await apiFetch('/api/app/check-update' + (force ? '?force=1' : ''));
      if (!result.ok) throw new Error(result.error);
      state.appUpdate = {
        ...result, key: result.updateAvailable ? 'settings.appAvailable' : 'settings.appCurrent'
      };
    } catch {
      state.appUpdate = { key: 'settings.appFailed' };
    } finally {
      button.disabled = false;
      renderAppUpdate();
    }
  }

  function renderYtdlpCheck() {
    const status = $('#ytdlp-update-status');
    const result = state.ytdlpCheck;
    status.textContent = result ? t(result.key, result) : '';
    if (!result?.latest) return;
    const link = document.createElement('a');
    link.href = 'https://github.com/yt-dlp/yt-dlp/releases/tag/' + encodeURIComponent(result.latest);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = t('settings.ytdlpRelease');
    status.append(' ', link);
  }

  function applyLanguage(lang, rerender = true) {
    const next = lang === 'en' ? 'en' : 'tr';
    state.lang = next;
    renderYtdlpCheck();
    renderAppUpdate();
    document.documentElement.lang = next;
    try { localStorage.setItem('siphra_lang', next); } catch {}

    $$('[data-i18n]').forEach((el) => {
      if (el.id === 'ext-bridge-test-result' && (el.classList.contains('text-green') || el.classList.contains('text-red'))) {
        return;
      }
      el.textContent = t(el.dataset.i18n);
    });
    $$('[data-i18n-html]').forEach((el) => {
      el.innerHTML = t(el.dataset.i18nHtml);
    });
    $$('[data-i18n-placeholder]').forEach((el) => {
      el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
    });
    $$('[data-i18n-title]').forEach((el) => {
      el.setAttribute('title', t(el.dataset.i18nTitle));
    });
    $$('[data-i18n-aria]').forEach((el) => {
      el.setAttribute('aria-label', t(el.dataset.i18nAria));
    });

    if (($('#pattern-count')?.textContent || '0') === '0' && $('#pattern-preview-list')) {
      $('#pattern-preview-list').textContent = t('batchModal.patternHint');
    }
    if (state.grabbedLinks.length === 0) {
      renderGrabberLinks();
    }

    const toggleBtn = $('#btn-lang-toggle');
    if (toggleBtn) toggleBtn.textContent = next.toUpperCase();
    const sel = $('#set-language');
    if (sel && sel.value !== next) sel.value = next;

    setServerStatus(state.health.online);
    renderExtensionStatusUI();
    updateSchedulerStatusBadge();
    if (pendingAction) renderPostAction();
    $$('[data-ob-lang]').forEach((b) => b.classList.toggle('active', b.dataset.obLang === next));
    $('#ob-lang-segmented')?.classList.toggle('is-en', next === 'en');
    if (rerender) renderAll();
  }

  function applyAccentTheme(themeId, persist = true) {
    const mapped = LEGACY_THEME_MAP[themeId] || themeId;
    const next = VALID_ACCENT_THEMES.includes(mapped) ? mapped : 'obsidian-aurora';
    state.accentTheme = next;
    if (document.documentElement?.dataset) document.documentElement.dataset.theme = next;
    const isLight = next === 'daylight-pearl';
    document.documentElement?.classList?.toggle('light', isLight);
    document.documentElement?.classList?.toggle('dark', !isLight);
    if (isDesktopWebView()) {
      try { window.chrome.webview.postMessage(isLight ? 'siphra:light' : 'siphra:dark'); } catch {}
    }
    if (persist) {
      try { localStorage.setItem('siphra_accent_theme', next); } catch {}
    }
    $$('[data-accent-theme]').forEach((el) => {
      el.classList.toggle('active', el.dataset.accentTheme === next);
    });
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function stripPictographs(str) {
    return String(str || '')
      .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  function formatBytes(bytes) {
    if (bytes === null || bytes === undefined || Number.isNaN(Number(bytes))) return t('common.unknown');
    const n = Number(bytes);
    if (n <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const idx = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    const val = n / Math.pow(1024, idx);
    return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(2)} ${units[idx]}`;
  }

  function formatSpeed(bps) {
    const n = Number(bps || 0);
    if (!Number.isFinite(n) || n <= 0) return '-';
    return `${formatBytes(n)}/s`;
  }

  function getCompletedDurationMs(d) {
    if (!d || d.status !== 'completed') return null;
    const duration = Number(d.durationMs);
    if (d.durationMs != null && d.durationMs !== '' && Number.isFinite(duration) && duration >= 0) return duration;
    const elapsed = Number(d.elapsedMs);
    if (Number.isFinite(elapsed) && elapsed > 0) return elapsed;
    const completedAt = Number(d.completedAt);
    if (!Number.isFinite(completedAt) || completedAt <= 0) return null;
    for (const start of [Number(d.startedAt), Number(d.createdAt)]) {
      if (Number.isFinite(start) && start > 0 && completedAt >= start) return completedAt - start;
    }
    return null;
  }

  function formatElapsedDuration(ms) {
    const n = Number(ms);
    if (ms == null || ms === '' || !Number.isFinite(n) || n < 0) return '-';
    const isEn = state.lang === 'en';
    if (n < 1000) return isEn ? '< 1s' : '< 1 sn';
    const totalSec = Math.round(n / 1000);
    const seconds = value => value + (isEn ? 's' : ' sn');
    const minutes = value => value + (isEn ? 'm' : ' dk');
    if (totalSec < 60) return seconds(totalSec);
    const totalMin = Math.floor(totalSec / 60);
    if (totalSec < 3600) {
      const remS = totalSec % 60;
      return minutes(totalMin) + (remS ? ' ' + seconds(remS) : '');
    }
    const hours = Math.floor(totalMin / 60) + (isEn ? 'h' : ' sa');
    const remM = totalMin % 60;
    return hours + (remM ? ' ' + minutes(remM) : '');
  }

  function getTimeCellData(d) {
    if (isActiveStatus(d.status)) {
      return { text: formatEta(d.etaSeconds), title: t('table.etaTooltip'), isDuration: false };
    }
    const durMs = getCompletedDurationMs(d);
    if (durMs === null) return { text: '-', title: '', isDuration: false };
    const text = formatElapsedDuration(durMs);
    return { text, title: t('table.durationTooltip', { duration: text }), isDuration: true };
  }

  function formatEta(seconds) {
    if (seconds === null || seconds === undefined || !Number.isFinite(Number(seconds)) || seconds < 0) return '-';
    const s = Math.round(Number(seconds));
    if (s < 60) return `00:${String(s).padStart(2, '0')}`;
    const m = Math.floor(s / 60);
    const remS = s % 60;
    if (m < 60) return `${String(m).padStart(2, '0')}:${String(remS).padStart(2, '0')}`;
    const h = Math.floor(m / 60);
    const remM = m % 60;
    return state.lang === 'en' ? `${h}h ${remM}m` : `${h}s ${remM}dk`;
  }

  function formatDuration(seconds) {
    const s = Math.round(Number(seconds || 0));
    if (!s || s <= 0) return '00:00';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
    return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  function getCategoryMeta(catOrId) {
    const key = String(catOrId || 'Other').toLowerCase();
    const meta = CATEGORIES.find((c) => c.id === key || c.folder.toLowerCase() === key) || CATEGORIES[CATEGORIES.length - 1];
    return { ...meta, label: t(`cat.${meta.folder}`) };
  }

  function getExtensionBadge(task) {
    let ext = String(task?.extension || '').trim().toUpperCase();
    if (!ext && task?.filename) {
      const idx = task.filename.lastIndexOf('.');
      if (idx > 0) ext = task.filename.slice(idx + 1).toUpperCase();
    }
    if (!ext) ext = task?.isMedia ? 'VID' : 'FILE';
    return ext.slice(0, 4);
  }

  function isArchiveExtractable(task) {
    if (!task || task.status !== 'completed') return false;
    const name = String(task.filename || task.savePath || '').toLowerCase();
    const ext = String(task.extension || '').toLowerCase().replace(/^\./, '');
    return ext === 'zip' || ext === 'tar' || ext === 'tgz' || name.endsWith('.zip') || name.endsWith('.tar.gz') || name.endsWith('.tgz') || name.endsWith('.tar');
  }

  function getStatusInfo(status) {
    const cls = ['downloading', 'probing', 'muxing', 'verifying', 'paused', 'queued', 'completed', 'failed', 'canceled', 'expired_url'].includes(status)
      ? status
      : 'queued';
    const label = I18N[state.lang]?.[`state.${cls}`] ? t(`state.${cls}`) : (status || t('common.waiting'));
    return { label, cls };
  }

  function isActiveStatus(status) {
    return status === 'downloading' || status === 'probing' || status === 'muxing' || status === 'verifying';
  }

  function extractHost(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  }

  function showToast(message, type = 'info', durationMs = 3200) {
    const container = $('#toast-container');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    const iconName = type === 'success' ? 'check' : type === 'error' ? 'alert' : 'info';
    const iconColor = type === 'success' ? '#10B981' : type === 'error' ? '#EF4444' : '#8FD3E8';
    el.innerHTML = `${iconSvg(iconName, 14, iconColor)}<span>${escapeHtml(stripPictographs(message))}</span>`;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.16s';
      setTimeout(() => el.remove(), 180);
    }, durationMs);
  }

  let tokenFetchPromise = null;
  let sessionEstablishPromise = null;

  async function establishSessionCookie(tokenOverride = '') {
    const tok = tokenOverride || state.apiToken || '';
    if (state.sessionEstablished && !tokenOverride) return true;
    if (sessionEstablishPromise && !tokenOverride) return sessionEstablishPromise;
    sessionEstablishPromise = (async () => {
      try {
        const headers = { 'Content-Type': 'application/json' };
        if (tok) headers['X-Siphra-Token'] = tok;
        const res = await fetch(`${API_BASE}/api/auth/session`, {
          method: 'POST',
          headers,
          credentials: 'include',
          cache: 'no-store'
        });
        if (res.ok) {
          state.sessionEstablished = true;
          return true;
        }
      } catch {}
      return false;
    })();
    try {
      return await sessionEstablishPromise;
    } finally {
      sessionEstablishPromise = null;
    }
  }

  function showAuthPromptIfNeeded() {
    if (state.authPromptOpen) return;
    const modal = $('#modal-auth');
    if (!modal) return;
    state.authPromptOpen = true;
    const errEl = $('#auth-error-msg');
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }
    openModal('modal-auth');
    setTimeout(() => $('#auth-token-input')?.focus?.(), 40);
  }

  async function ensureApiToken(forceRefresh = false) {
    if (!forceRefresh && state.apiToken) return state.apiToken;
    if (!forceRefresh) {
      const meta = ($('meta[name="siphra-token"]') || $('meta[name="voltdm-token"]'))?.content?.trim();
      if (meta) {
        state.apiToken = meta;
        return meta;
      }
      try {
        if (typeof sessionStorage !== 'undefined') {
          const cached = sessionStorage.getItem('siphra_api_token') || sessionStorage.getItem('voltdm_api_token');
          if (cached) {
            state.apiToken = cached;
            return cached;
          }
        }
      } catch {}
    } else {
      state.apiToken = null;
      state.sessionEstablished = false;
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.removeItem('siphra_api_token');
          sessionStorage.removeItem('voltdm_api_token');
        }
      } catch {}
    }

    if (tokenFetchPromise) return tokenFetchPromise;
    tokenFetchPromise = (async () => {
      try {
        // Inside WebView2, MainForm attaches X-Siphra-Token on loopback requests
        const res = await fetch(`${API_BASE}/api/auth/token`, {
          credentials: 'include',
          cache: 'no-store'
        });
        if (res.ok) {
          const data = await res.json().catch(() => null);
          const tok = data?.token || data?.apiToken || '';
          if (tok) {
            state.apiToken = tok;
            try {
              if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('siphra_api_token', tok);
            } catch {}
            await establishSessionCookie(tok);
            return tok;
          }
        }
      } catch {}
      return '';
    })();

    try {
      return await tokenFetchPromise;
    } finally {
      tokenFetchPromise = null;
    }
  }

  async function apiFetch(path, options = {}, _retried = false) {
    const isAuthEndpoint = path.startsWith('/api/auth/');
    const isHealthEndpoint = path === '/api/health';
    const token = isAuthEndpoint ? '' : await ensureApiToken(false);
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (token && !headers['X-Siphra-Token']) headers['X-Siphra-Token'] = token;

    const opts = {
      credentials: 'include',
      ...options,
      headers
    };
    const res = await fetch(`${API_BASE}${path}`, opts);
    if (res.status === 401 && !isAuthEndpoint && !isHealthEndpoint) {
      if (!_retried) {
        const refreshed = await ensureApiToken(true);
        if (refreshed) {
          return apiFetch(path, options, true);
        }
      }
      showAuthPromptIfNeeded();
    }

    let data = null;
    try {
      data = await res.json();
    } catch {
      data = { ok: res.ok };
    }
    if (!res.ok || (data && data.ok === false)) {
      const msg = (data && (data.error || data.message)) || `HTTP ${res.status}`;
      throw new Error(msg);
    }
    return data;
  }

  async function copyToClipboard(text, label = null) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(label || t('toast.copied'), 'success', 2000);
    } catch {
      showToast(t('toast.copyFail'), 'error');
    }
  }

  // ---------- Data Loading & Live Stream ----------

  function playCompletionChime() {
    if (state.settings.soundOnComplete === false) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const playTone = (freq, startOffset, dur) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + startOffset);
        gain.gain.setValueAtTime(0.0001, now + startOffset);
        gain.gain.linearRampToValueAtTime(0.05, now + startOffset + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + startOffset);
        osc.stop(now + startOffset + dur + 0.01);
      };
      playTone(587.33, 0, 0.09);
      playTone(880, 0.085, 0.17);
      setTimeout(() => { try { ctx.close(); } catch {} }, 450);
    } catch {
      // AudioContext may be blocked until user gesture
    }
  }

  function showDesktopNotification(task) {
    if (state.settings.desktopNotify === false || !('Notification' in window)) return;
    if (Notification.permission !== 'granted') return;
    try {
      const name = task.filename || task.mediaInfo?.title || t('common.file');
      const sizeStr = task.totalBytes ? ` (${formatBytes(task.totalBytes)})` : '';
      new Notification(t('notif.doneTitle'), {
        body: `${name}${sizeStr}`,
        silent: true
      });
    } catch {
      // ignore Notification errors
    }
  }

  let refreshAllInFlight = null;

  async function refreshAll() {
    if (refreshAllInFlight) return refreshAllInFlight;
    refreshAllInFlight = (async () => {
      try {
        const actionRevision = postActionRevision;
        const [dlRes, statusRes, sniffRes, pairRes] = await Promise.all([
          apiFetch('/api/downloads'),
          apiFetch('/api/status').catch(() => apiFetch('/api/health').catch(() => null)),
          apiFetch('/api/ext/sniffed').catch(() => null),
          fetchPairedClientsRaw().catch(() => null)
        ]);
        if (actionRevision === postActionRevision) restorePostAction(dlRes);
        if (Array.isArray(dlRes.downloads)) {
          applyDownloadSnapshot(dlRes.downloads);
        }
        if (dlRes.settings) {
          state.settings = { ...state.settings, ...dlRes.settings };
          if (!obState.language && dlRes.settings.language && dlRes.settings.language !== state.lang) {
            applyLanguage(dlRes.settings.language, false);
          }
        }
        if (statusRes) {
          updateHealthState(statusRes);
        }
        if (pairRes) {
          applyPairedClientsPayload(pairRes);
        }
        if (sniffRes && Array.isArray(sniffRes.streams)) {
          state.sniffedStreams = sniffRes.streams;
        }
        setServerStatus(true);
        renderExtensionStatusUI();
        refreshWizard();
        renderAll();
      } catch {
        const sseOpen = Boolean(state.sse && typeof EventSource !== 'undefined' && state.sse.readyState === EventSource.OPEN);
        if (!state.wsConnected && !sseOpen) {
          setServerStatus(false);
        }
      } finally {
        refreshAllInFlight = null;
      }
    })();
    return refreshAllInFlight;
  }

  async function fetchPairedClientsRaw() {
    try {
      return await apiFetch('/api/pair/status');
    } catch {
      return await apiFetch('/api/pair/clients');
    }
  }

  function applyPairedClientsPayload(res) {
    if (!res || typeof res !== 'object') return;
    const list = Array.isArray(res.clients)
      ? res.clients
      : (Array.isArray(res.pairedClients) ? res.pairedClients : null);
    if (list) {
      state.pairedClients = list;
      state.pairedClientsCount = list.length;
    } else if (typeof res.pairedClientsCount === 'number' || typeof res.pairedExtensionsCount === 'number' || typeof res.count === 'number') {
      state.pairedClientsCount = Number(res.pairedClientsCount ?? res.pairedExtensionsCount ?? res.count ?? 0);
    }
    state.pairUnavailable = false;
    if (typeof res.activeCount === 'number' || list) {
      state.pairedActiveCount = res.activeCount ?? list.filter(c => c.recentlyActive).length;
    }
    if (res.autoPairExtensions !== undefined) {
      state.autoPairExtensions = Boolean(res.autoPairExtensions);
    }
  }

  async function fetchExtensionStatus() {
    try {
      const [statusRes, pairRes] = await Promise.all([
        apiFetch('/api/status').catch(() => apiFetch('/api/health').catch(() => null)),
        fetchPairedClientsRaw().catch(() => null)
      ]);
      if (statusRes) updateHealthState(statusRes);
      if (pairRes) applyPairedClientsPayload(pairRes);
      renderExtensionStatusUI();
    } catch {
      renderExtensionStatusUI();
    }
  }

  function formatRelativeSeen(ts) {
    const n = Number(ts || 0);
    if (!n || !Number.isFinite(n)) return t('extModal.lastSeenNow');
    const diffSec = Math.max(0, Math.floor((Date.now() - n) / 1000));
    if (diffSec < 10) return t('extModal.lastSeenNow');
    if (diffSec < 60) return t('extModal.lastSeenSec', { n: diffSec });
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return t('extModal.lastSeenMin', { n: diffMin });
    const diffHour = Math.floor(diffMin / 60);
    return t('extModal.lastSeenHour', { n: diffHour });
  }

  function buildPairedClientsHtml() {
    if (!state.pairedClients || state.pairedClients.length === 0) {
      return `
        <div class="paired-empty-box">
          <strong>${escapeHtml(t('extModal.noClients'))}</strong>
          <p>${escapeHtml(t('extModal.noClientsDesc'))}</p>
        </div>
      `;
    }
    return state.pairedClients.map((c) => {
      const browserRaw = String(c.browser || '').toLowerCase();
      const isZen = browserRaw.includes('zen') || browserRaw.includes('firefox') || browserRaw.includes('gecko') || String(c.origin || '').startsWith('moz-extension://');
      const browserLabel = c.browser || (isZen ? 'Zen Browser / Firefox' : 'Chromium');
      const methodLabel = c.pairingMethod === 'manual' ? t('extModal.methodManual') : t('extModal.methodAuto');
      const verStr = c.extensionVersion ? `v${c.extensionVersion}` : '';
      const seenStr = t('extModal.lastSeenLabel', { time: formatRelativeSeen(c.lastSeenAt || c.createdAt) });
      return `
        <div class="paired-client-card">
          <div class="paired-client-info">
            <div class="paired-client-badges">
              <span class="guide-badge">${escapeHtml(browserLabel)}</span>
              <span class="meta-badge">${escapeHtml(c.extensionName || 'Siphra')}${verStr ? ` ${escapeHtml(verStr)}` : ''}</span>
              <span class="guide-pill-recommended">${escapeHtml(methodLabel)}</span>
            </div>
            <span class="paired-client-origin" title="${escapeHtml(c.origin || c.clientId)}">${escapeHtml(c.origin || c.clientId)}</span>
          </div>
          <div class="paired-client-actions">
            <span class="muted tabular" style="font-size:11px;">${escapeHtml(seenStr)}</span>
            <button type="button" class="btn btn-xs btn-danger ext-revoke-btn" data-revoke-client="${escapeHtml(c.clientId)}">${escapeHtml(t('extModal.revoke'))}</button>
          </div>
        </div>
      `;
    }).join('');
  }

  function renderExtensionStatusUI() {
    const count = Array.isArray(state.pairedClients) && state.pairedClients.length > 0
      ? state.pairedClients.length
      : Number(state.pairedClientsCount || 0);

    const pill = $('#btn-ext-status-pill');
    const pillText = $('#ext-status-pill-text');
    if (pill) {
      pill.classList.toggle('paired', state.health.online && state.pairedActiveCount > 0);
      pill.classList.toggle('offline', !state.health.online);
    }
    if (pillText) {
      pillText.textContent = count > 0
        ? t('topbar.extStatusCount', { count })
        : t('topbar.extStatusIdle');
    }

    const clientsHtml = buildPairedClientsHtml();
    const modalList = $('#ext-modal-clients-list');
    if (modalList) modalList.innerHTML = clientsHtml;
    const settingsList = $('#settings-paired-clients-list');
    if (settingsList) settingsList.innerHTML = clientsHtml;

    if ($('#ext-modal-paired-count')) $('#ext-modal-paired-count').textContent = String(count);
    if ($('#settings-paired-count')) $('#settings-paired-count').textContent = String(count);

    const autoPairLabel = !state.health.online || state.autoPairExtensions == null || state.pairUnavailable
      ? t('ob.zeroClickBadge') : state.autoPairExtensions ? t('extModal.autoPairOn') : t('extModal.autoPairOff');
    $$('[data-i18n="ob.zeroClickBadge"]').forEach(el => { el.textContent = autoPairLabel; });
    if ($('#ext-modal-autopair-badge')) $('#ext-modal-autopair-badge').textContent = autoPairLabel;
    if ($('#settings-autopair-badge')) $('#settings-autopair-badge').textContent = autoPairLabel;

    const modalPulse = $('#ext-modal-bridge-pulse');
    const modalBridgeLabel = $('#ext-modal-bridge-label');
    if (modalPulse) modalPulse.classList.toggle('offline', !state.health.online);
    if (modalBridgeLabel) modalBridgeLabel.textContent = state.health.online ? t('ob.bridgeOnline') : t('ob.bridgeOffline');
  }

  function formatExtensionDisplayPath(rawPath, fallback) {
    if (!rawPath || typeof rawPath !== 'string') return fallback;
    const normalized = rawPath.replace(/\\/g, '/').trim();
    const match = normalized.match(/(?:^|\/)(extensions(?:\/.*)?)$/i);
    if (match) return match[1].replace(/\//g, '\\');
    if (/^[a-zA-Z]:\//.test(normalized) || normalized.startsWith('/')) return fallback;
    return rawPath;
  }

  function renderExtensionPaths() {
    const p = state.paths || {};
    const zenXpi = formatExtensionDisplayPath(p.signedXpiPath, 'extensions\\dist\\siphra-firefox-zen.xpi');
    const zenDir = formatExtensionDisplayPath(p.firefoxZenDir, 'extensions\\firefox-zen');
    const zenManifest = `${zenDir.replace(/[\\/]+$/, '')}\\manifest.json`;
    const chromeDir = formatExtensionDisplayPath(p.chromiumDir, 'extensions\\chromium');
    const chromeZip = formatExtensionDisplayPath(p.chromiumZipPath, 'extensions\\dist\\siphra-chromium.zip');

    if ($('#path-zen-xpi')) $('#path-zen-xpi').textContent = zenXpi;
    if ($('#path-zen-ext')) $('#path-zen-ext').textContent = zenManifest;
    if ($('#path-chrome-ext')) $('#path-chrome-ext').textContent = chromeDir;
    if ($('#path-chrome-zip')) $('#path-chrome-zip').textContent = chromeZip;

    if ($('#ext-modal-zen-xpi')) $('#ext-modal-zen-xpi').textContent = zenXpi;
    if ($('#ext-modal-zen-manifest')) $('#ext-modal-zen-manifest').textContent = zenManifest;
    if ($('#ext-modal-chrome-dir')) $('#ext-modal-chrome-dir').textContent = chromeDir;
    if ($('#ext-modal-chrome-zip')) $('#ext-modal-chrome-zip').textContent = chromeZip;

    if ($('#ob-zen-xpi-code')) $('#ob-zen-xpi-code').textContent = zenXpi;
    if ($('#ob-chrome-dir-code')) $('#ob-chrome-dir-code').textContent = chromeDir;
  }

  function updateHealthState(h) {
    state.health = {
      online: true,
      version: h.version || state.health.version || '',
      ytDlpAvailable: Boolean(h.ytDlpAvailable || h.engines?.ytDlpReady),
      ytDlpVersion: h.engines?.ytDlpVersion || '',
      ffmpegAvailable: Boolean(h.ffmpegAvailable || h.engines?.ffmpegReady),
      engines: h.engines || {},
      baseDownloadDir: h.baseDownloadDir || state.settings.baseDownloadDir
    };
    if (state.health.version) {
      const verPill = $('#settings-version-pill');
      if (verPill) verPill.textContent = `Siphra v${state.health.version}`;
    }
    if (typeof h.pairedExtensionsCount === 'number' || typeof h.pairedClientsCount === 'number') {
      state.pairedClientsCount = Number(h.pairedExtensionsCount ?? h.pairedClientsCount ?? 0);
    }
    if (h.autoPairExtensions !== undefined) {
      state.autoPairExtensions = Boolean(h.autoPairExtensions);
    }
    if (h.scheduler) {
      state.schedulerState = h.scheduler;
    }
    if (h.paths && typeof h.paths === 'object') {
      state.paths = { ...state.paths, ...h.paths };
      renderExtensionPaths();
    }
    if (h.baseDownloadDir) {
      state.settings.baseDownloadDir = h.baseDownloadDir;
    } else if (state.paths.baseDownloadDir && !state.settings.baseDownloadDir) {
      state.settings.baseDownloadDir = state.paths.baseDownloadDir;
    }
    if (!obState.language && h.language && h.language !== state.lang && !state.settings._langUserChanged) {
      applyLanguage(h.language, false);
    }
    setServerStatus(true);
    renderExtensionStatusUI();
  }

  function setServerStatus(online) {
    state.health.online = Boolean(online);
    const badge = $('#server-status-badge');
    const txt = $('#server-status-text');
    if (badge && txt) {
      if (state.health.online) {
        badge.classList.add('online');
        badge.classList.remove('offline');
        txt.textContent = t('status.online');
      } else {
        badge.classList.remove('online');
        badge.classList.add('offline');
        txt.textContent = t('status.offline');
      }
    }
    renderEnginePills();
    renderExtensionStatusUI();
    if ($('#onboarding-overlay') && !$('#onboarding-overlay').classList.contains('hidden')) {
      updateOnboardingBridgeStatus();
    }
  }

  function applyDownloadSnapshot(downloads) {
    const pending = state.downloads.filter((d) => d._optimistic);
    for (const temp of pending) {
      const task = downloads.find((d) => temp.clientJobId && d.clientJobId === temp.clientJobId);
      if (task) reconcileOptimisticDownload(temp.id, task);
    }
    state.downloads = [...state.downloads.filter((d) => d._optimistic), ...downloads];
  }

  function reconcileOptimisticDownload(tempId, realTask) {
    if (!realTask || !realTask.id) return;
    const realIdx = state.downloads.findIndex((d) => d.id === realTask.id);
    const optIdx = state.downloads.findIndex(
      (d) => d._optimistic && d.id === tempId
    );

    if (optIdx >= 0) {
      const oldOptId = state.downloads[optIdx].id;
      if (realIdx >= 0 && realIdx !== optIdx) {
        state.downloads[realIdx] = { ...state.downloads[realIdx], ...realTask, _optimistic: false };
        state.downloads.splice(optIdx, 1);
      } else {
        state.downloads[optIdx] = { ...realTask, _optimistic: false };
      }
      if (state.activeDrawerId === oldOptId) {
        state.activeDrawerId = realTask.id;
      }
      if (state.selectedIds.has(oldOptId)) {
        state.selectedIds.delete(oldOptId);
        state.selectedIds.add(realTask.id);
      }
      return;
    }

    if (realIdx >= 0) {
      state.downloads[realIdx] = { ...state.downloads[realIdx], ...realTask, _optimistic: false };
    } else {
      state.downloads.unshift({ ...realTask, _optimistic: false });
    }
  }

  function recordSpeed(id, speed) {
    const ring = state.speedHistory.get(id) || { values: [], next: 0 };
    const bps = Number(speed);
    ring.values[ring.next] = Number.isFinite(bps) && bps > 0 ? bps : 0;
    ring.next = (ring.next + 1) % 30;
    state.speedHistory.set(id, ring);
  }

  function speedSamples(id) {
    const ring = state.speedHistory.get(id);
    if (!ring) return [];
    const { values, next } = ring;
    return next === values.length || !next ? values : values.slice(next).concat(values.slice(0, next));
  }

  function pruneSpeedHistory() {
    if (!state.speedHistory.size) return;
    const ids = new Set(state.downloads.map(task => task.id));
    for (const id of state.speedHistory.keys()) {
      if (!ids.has(id)) state.speedHistory.delete(id);
    }
  }

  function upsertDownload(task) {
    if (!task || !task.id) return;
    if (!state.downloads.length) {
      window.SiphraStream?.mount(null);
      $('#ob-seg-bars').classList.add('hidden');
    }
    if (!task._optimistic) {
      const optMatch = state.downloads.find(
        (d) => d._optimistic && task.clientJobId && d.clientJobId === task.clientJobId
      );
      if (optMatch) {
        reconcileOptimisticDownload(optMatch.id, task);
      } else {
        const idx = state.downloads.findIndex((d) => d.id === task.id);
        if (idx >= 0) {
          state.downloads[idx] = { ...state.downloads[idx], ...task, _optimistic: false };
        } else {
          state.downloads.unshift({ ...task, _optimistic: false });
        }
      }
    } else {
      const idx = state.downloads.findIndex((d) => d.id === task.id);
      if (idx >= 0) {
        state.downloads[idx] = { ...state.downloads[idx], ...task };
      } else {
        state.downloads.unshift(task);
      }
    }
    if (isActiveStatus(task.status)) {
      recordSpeed(task.id, task.speedBps);
    }
  }

  let progressRenderRaf = null;
  let progressRenderNeedsDrawer = false;

  function scheduleProgressRender(includeDrawer = false) {
    if (includeDrawer) progressRenderNeedsDrawer = true;
    if (progressRenderRaf !== null) return;
    const flush = () => {
      progressRenderRaf = null;
      const shouldRenderDrawer = progressRenderNeedsDrawer;
      progressRenderNeedsDrawer = false;
      renderSidebarCounts();
      renderGlobalSpeedometer();
      if (!(state.filterType === 'view' && state.filterValue === 'sniffed')) {
        renderDownloadTable();
      }
      if (shouldRenderDrawer) {
        renderDrawer();
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      progressRenderRaf = requestAnimationFrame(flush);
    } else {
      progressRenderRaf = setTimeout(flush, 16);
    }
  }

  function handleServerEvent(payload) {
    if (!payload || !payload.event) return;
    if (!state.health.online) {
      setServerStatus(true);
    }
    const { event, data } = payload;

    switch (event) {
      case 'pending_download':
        if (data?.id && !pendingConfirmQueue.some(item => item.id === data.id)) {
          pendingRevision++;
          pendingConfirmQueue.push(data);
          if (!isConfirmPopupMode && isDesktopWebView()) {
            notifiedPopupIds.add(data.id);
            try { window.chrome.webview.postMessage({ type: 'openConfirmPopup', id: data.id }); } catch {}
          }
          renderPendingDownload();
        }
        break;
      case 'pending_download_resolved':
        if (data?.id) removePendingDownload(data.id);
        break;
      case 'queue_finished':
      case 'queue:finished':
        showPostAction(data || payload, payload.timestamp);
        break;
      case 'post_action_canceled':
        if (!data?.token || data.token === pendingAction?.token) clearPostAction();
        break;
      case 'init':
        syncPendingDownloads();
        restorePostAction(data);
        if (Array.isArray(data?.downloads)) {
          applyDownloadSnapshot(data.downloads);
        }
        if (data?.settings) {
          state.settings = { ...state.settings, ...data.settings };
          if (!obState.language && data.settings.language && data.settings.language !== state.lang) {
            applyLanguage(data.settings.language, false);
          }
        }
        if (Array.isArray(data?.sniffedStreams)) state.sniffedStreams = data.sniffedStreams;
        if (data?.engines) updateHealthState({ engines: data.engines });
        setServerStatus(true);
        refreshWizard();
        renderAll();
        break;
      case 'download:progress': {
        const task = data?.download || data;
        upsertDownload(task);
        scheduleProgressRender(Boolean(task?.id && task.id === state.activeDrawerId));
        break;
      }
      case 'download:created':
      case 'download:updated':
      case 'download:completed':
      case 'download:failed': {
        const task = data?.download || data;
        const prev = task?.id ? state.downloads.find((d) => d.id === task.id) : null;
        upsertDownload(task);
        if (event === 'download:completed' && task?.filename && (!prev || prev.status !== 'completed')) {
          showToast(t('toast.completed', { name: task.filename, cat: getCategoryMeta(task.category).label }), 'success');
          playCompletionChime();
          showDesktopNotification(task);
        } else if (event === 'download:failed' && task?.error && (!prev || prev.status !== task.status)) {
          showToast(`${task.filename || t('common.file')}: ${task.error}`, 'error');
        }
        renderAll();
        break;
      }
      case 'download:removed': {
        const id = data?.id || data;
        state.downloads = state.downloads.filter((d) => d.id !== id);
        state.selectedIds.delete(id);
        if (state.activeDrawerId === id) state.activeDrawerId = null;
        renderAll();
        break;
      }
      case 'download:extracted': {
        const task = data?.download;
        if (task?.id) {
          upsertDownload(task);
          renderAll();
        }
        break;
      }
      case 'downloads:cleared': {
        const removedIds = Array.isArray(data?.removedIds) ? new Set(data.removedIds) : null;
        if (removedIds) {
          state.downloads = state.downloads.filter((d) => !removedIds.has(d.id));
          for (const id of removedIds) {
            state.selectedIds.delete(id);
            if (state.activeDrawerId === id) state.activeDrawerId = null;
          }
        } else {
          state.downloads = state.downloads.filter((d) => d.status !== 'completed');
        }
        renderAll();
        break;
      }
      case 'tasks:removed': {
        const ids = Array.isArray(data?.ids) ? new Set(data.ids) : null;
        if (ids) {
          state.downloads = state.downloads.filter((d) => !ids.has(d.id));
          for (const id of ids) {
            state.selectedIds.delete(id);
            if (state.activeDrawerId === id) state.activeDrawerId = null;
          }
          renderAll();
        }
        break;
      }
      case 'sniffed:cleared': {
        if (data?.tabId === undefined) break;
        state.sniffedStreams = data.tabId === null
          ? []
          : state.sniffedStreams.filter((s) => String(s.tabId) !== String(data.tabId));
        renderSidebarCounts();
        if (state.filterType === 'view' && state.filterValue === 'sniffed') renderSniffedView();
        break;
      }
      case 'sniffed:new': {
        const stream = data?.stream || data;
        if (stream && stream.url) {
          const exists = state.sniffedStreams.findIndex((s) => s.url === stream.url);
          if (exists >= 0) state.sniffedStreams[exists] = stream;
          else state.sniffedStreams.unshift(stream);
          renderSidebarCounts();
          if (state.filterType === 'view' && state.filterValue === 'sniffed') {
            renderSniffedView();
          }
        }
        break;
      }
      case 'paired_clients:updated':
        applyPairedClientsPayload(data);
        renderExtensionStatusUI();
        refreshWizard();
        break;
      case 'settings:updated':
        if (data?.settings || data) {
          const nextSettings = data.settings || data;
          state.settings = { ...state.settings, ...nextSettings };
          if (nextSettings.autoPairExtensions !== undefined) state.autoPairExtensions = nextSettings.autoPairExtensions;
          renderExtensionStatusUI();
          refreshWizard();
          syncSpeedLimiterSelect();
          renderSidebarCounts();
          if (!obState.language && nextSettings.language && nextSettings.language !== state.lang) {
            applyLanguage(nextSettings.language, true);
          }
        }
        break;
      default:
        break;
    }
  }

  async function connectLiveStream() {
    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    if (state.wsReconnectTimer) {
      clearTimeout(state.wsReconnectTimer);
      state.wsReconnectTimer = null;
    }
    const token = await ensureApiToken(false);
    if (token) {
      await establishSessionCookie(token);
    }
    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsHost = window.location.host || '127.0.0.1:45780';
    // Never pass token in URL query string; authenticate via Sec-WebSocket-Protocol + HttpOnly session cookie
    const wsUrl = `${wsProto}//${wsHost}/ws`;
    const wsProtocols = token ? ['siphra-v1', `siphra-token.${token}`, `voltdm-token.${token}`] : ['siphra-v1'];

    try {
      const ws = new WebSocket(wsUrl, wsProtocols);
      state.ws = ws;

      ws.onopen = () => {
        state.wsConnected = true;
        setServerStatus(true);
        renderEnginePills();
        if (state.sse) {
          state.sse.close();
          state.sse = null;
        }
      };

      ws.onmessage = (ev) => {
        try {
          handleServerEvent(JSON.parse(ev.data));
        } catch {
          // ignore malformed frame
        }
      };

      ws.onclose = (ev) => {
        if (state.ws === ws) state.ws = null;
        state.wsConnected = false;
        renderEnginePills();
        if (ev && ev.code === 4001) {
          state.apiToken = null;
          state.sessionEstablished = false;
          ensureApiToken(true).catch(() => {});
        }
        connectSSEFallback();
        if (!state.wsReconnectTimer) {
          state.wsReconnectTimer = setTimeout(() => {
            state.wsReconnectTimer = null;
            connectLiveStream();
          }, 3500);
        }
      };

      ws.onerror = () => {
        try { ws.close(); } catch {}
      };
    } catch {
      connectSSEFallback();
    }
  }

  async function connectSSEFallback() {
    if (state.sse || state.wsConnected) return;
    try {
      const token = await ensureApiToken(false);
      if (token) {
        await establishSessionCookie(token);
      }
      if (state.sse || state.wsConnected) return;
      // Finding #2: Never pass token in URL query string; relies on HttpOnly voltdm_session cookie
      const url = `${API_BASE}/api/events`;
      const es = new EventSource(url, { withCredentials: true });
      state.sse = es;
      es.onopen = () => {
        setServerStatus(true);
      };
      es.onmessage = (ev) => {
        if (!state.health.online) setServerStatus(true);
        try {
          handleServerEvent(JSON.parse(ev.data));
        } catch {
          // ignore
        }
      };
      es.onerror = () => {
        es.close();
        state.sse = null;
      };
    } catch {
      // fallback polling handles it
    }
  }

  // ---------- Rendering ----------

  function priorityRank(d) {
    const p = String(d?.priority || 'normal').toLowerCase();
    if (p === 'high') return 0;
    if (p === 'low') return 2;
    return 1;
  }

  const SORT_COLUMN_TYPES = {
    filename: 'text',
    category: 'text',
    size: 'numeric',
    progress: 'numeric',
    speed: 'numeric',
    eta: 'numeric'
  };

  function getDownloadCreatedTs(d) {
    const raw = d?.createdAt ?? d?.addedAt;
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string' && raw) {
      const parsed = Date.parse(raw);
      if (Number.isFinite(parsed)) return parsed;
    }
    return 0;
  }

  function compareDefaultNewestFirst(a, b, indexMap) {
    const tsDiff = getDownloadCreatedTs(b) - getDownloadCreatedTs(a);
    if (tsDiff !== 0) return tsDiff;
    const hasOrderA = typeof a.queueOrder === 'number' && Number.isFinite(a.queueOrder);
    const hasOrderB = typeof b.queueOrder === 'number' && Number.isFinite(b.queueOrder);
    if (hasOrderA && hasOrderB && a.queueOrder !== b.queueOrder) {
      return b.queueOrder - a.queueOrder;
    }
    if (indexMap) {
      return (indexMap.get(b.id) ?? 0) - (indexMap.get(a.id) ?? 0);
    }
    return 0;
  }

  function getProgressStatusRank(status) {
    if (status === 'downloading' || status === 'muxing' || status === 'probing') return 5;
    if (status === 'queued') return 4;
    if (status === 'paused') return 3;
    if (status === 'completed') return 2;
    return 1;
  }

  function getSortMetricValue(d, key) {
    if (key === 'filename') {
      const name = String(d.filename || d.mediaInfo?.title || '').trim();
      return name || null;
    }
    if (key === 'category') {
      const cat = String(getCategoryMeta(d.categoryId || d.category).label || d.category || '').trim();
      return cat || null;
    }
    if (key === 'size') {
      const total = Number(d.totalBytes || 0);
      if (Number.isFinite(total) && total > 0) return total;
      const dl = Number(d.downloadedBytes || 0);
      if (Number.isFinite(dl) && dl > 0) return dl;
      return null;
    }
    if (key === 'progress') {
      if (d.status === 'completed') return 100;
      const pct = Number(d.progress);
      return Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : null;
    }
    if (key === 'speed') {
      if (!isActiveStatus(d.status)) return null;
      const bps = Number(d.speedBps);
      return Number.isFinite(bps) && bps >= 0 ? bps : 0;
    }
    if (key === 'eta') {
      if (isActiveStatus(d.status)) {
        const eta = d.etaSeconds;
        return Number.isFinite(eta) && eta >= 0 ? eta : null;
      }
      const durMs = getCompletedDurationMs(d);
      return durMs !== null ? durMs / 1000 : null;
    }
    return null;
  }

  function toggleColumnSort(key) {
    const colType = SORT_COLUMN_TYPES[key];
    if (!colType) return;
    const firstDir = colType === 'text' ? 'asc' : 'desc';
    const secondDir = colType === 'text' ? 'desc' : 'asc';
    if (state.sortKey !== key) {
      state.sortKey = key;
      state.sortDir = firstDir;
    } else if (state.sortDir === firstDir) {
      state.sortDir = secondDir;
    } else {
      state.sortKey = null;
      state.sortDir = null;
    }
    syncSortHeaderIndicators();
    renderDownloadTable();
  }

  function syncSortHeaderIndicators() {
    for (const th of $$('th[data-sort-key]')) {
      const key = th.dataset.sortKey;
      const active = Boolean(state.sortKey && state.sortKey === key && (state.sortDir === 'asc' || state.sortDir === 'desc'));
      th.classList.toggle('is-sorted-asc', active && state.sortDir === 'asc');
      th.classList.toggle('is-sorted-desc', active && state.sortDir === 'desc');
      th.setAttribute('aria-sort', active ? (state.sortDir === 'asc' ? 'ascending' : 'descending') : 'none');
      const ind = th.querySelector?.('.sort-indicator');
      if (ind) {
        ind.textContent = active ? (state.sortDir === 'asc' ? '\u25B2' : '\u25BC') : '';
      }
    }
  }

  function getFilteredDownloads() {
    const q = state.searchQuery.trim().toLowerCase();
    const indexMap = new Map();
    for (let i = 0; i < state.downloads.length; i++) {
      indexMap.set(state.downloads[i].id, i);
    }
    const locale = state.lang === 'tr' ? 'tr' : 'en';
    const sortKey = state.sortKey;
    const sortDir = state.sortDir;
    const colType = sortKey ? SORT_COLUMN_TYPES[sortKey] : null;

    return state.downloads
      .filter((d) => {
        if (state.filterType === 'status') {
          if (state.filterValue === 'active' && !isActiveStatus(d.status)) return false;
          if (state.filterValue === 'paused_queued' && !['paused', 'queued', 'expired_url'].includes(d.status)) return false;
          if (state.filterValue === 'completed' && d.status !== 'completed') return false;
          if (state.filterValue === 'failed' && !['failed', 'canceled'].includes(d.status)) return false;
        } else if (state.filterType === 'category') {
          const catFolder = getCategoryMeta(d.categoryId || d.category).folder;
          if (catFolder.toLowerCase() !== state.filterValue.toLowerCase()) return false;
        }

        if (q) {
          const hay = `${d.filename || ''} ${d.url || ''} ${d.category || ''} ${d.mediaInfo?.title || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (colType && (sortDir === 'asc' || sortDir === 'desc')) {
          const va = getSortMetricValue(a, sortKey);
          const vb = getSortMetricValue(b, sortKey);
          const aMissing = va === null || va === undefined;
          const bMissing = vb === null || vb === undefined;
          if (aMissing && bMissing) return compareDefaultNewestFirst(a, b, indexMap);
          if (aMissing) return 1;
          if (bMissing) return -1;

          let cmp = 0;
          if (colType === 'text') {
            cmp = String(va).localeCompare(String(vb), locale, { numeric: true, sensitivity: 'base' });
          } else {
            cmp = Number(va) - Number(vb);
            if (cmp === 0 && sortKey === 'progress') {
              cmp = getProgressStatusRank(a.status) - getProgressStatusRank(b.status);
            }
          }
          if (cmp !== 0) return sortDir === 'asc' ? cmp : -cmp;
        }
        return compareDefaultNewestFirst(a, b, indexMap);
      });
  }

  function getVisibleSelectedIds() {
    if (state.filterType === 'view' && state.filterValue === 'sniffed') return [];
    const visibleSet = new Set(getFilteredDownloads().map((d) => d.id));
    return Array.from(state.selectedIds).filter((id) => visibleSet.has(id));
  }

  function pruneHiddenSelections() {
    if (state.filterType === 'view' && state.filterValue === 'sniffed') {
      state.selectedIds.clear();
      return;
    }
    const visibleSet = new Set(getFilteredDownloads().map((d) => d.id));
    for (const id of Array.from(state.selectedIds)) {
      if (!visibleSet.has(id)) state.selectedIds.delete(id);
    }
  }

  function renderAll() {
    pruneSpeedHistory();
    renderSidebarCounts();
    renderGlobalSpeedometer();
    syncSpeedLimiterSelect();

    const isSniffedView = state.filterType === 'view' && state.filterValue === 'sniffed';
    $('#downloads-view').classList.toggle('hidden', isSniffedView);
    $('#sniffed-view').classList.toggle('hidden', !isSniffedView);

    if (isSniffedView) {
      $('#current-view-title').textContent = t('sniffed.viewTitle');
      $('#current-view-subtitle').textContent = t('table.streamsCount', { count: state.sniffedStreams.length });
      $('#bulk-actions-bar').classList.add('hidden');
      renderSniffedView();
    } else {
      renderDownloadTable();
    }

    renderDrawer();
    syncStream();
  }

  function renderSidebarCounts() {
    const all = state.downloads.length;
    let active = 0;
    let paused = 0;
    let completed = 0;
    let failed = 0;
    const catCounts = {};
    CATEGORIES.forEach((c) => { catCounts[c.folder] = 0; });

    for (const d of state.downloads) {
      if (isActiveStatus(d.status)) active++;
      else if (d.status === 'paused' || d.status === 'queued' || d.status === 'expired_url') paused++;
      else if (d.status === 'completed') completed++;
      else if (d.status === 'failed' || d.status === 'canceled') failed++;

      const folder = getCategoryMeta(d.categoryId || d.category).folder;
      catCounts[folder] = (catCounts[folder] || 0) + 1;
    }

    $('#count-status-all').textContent = all;
    $('#count-status-active').textContent = active;
    $('#count-status-paused').textContent = paused;
    $('#count-status-completed').textContent = completed;
    $('#count-status-failed').textContent = failed;
    $('#count-sniffed').textContent = state.sniffedStreams.length;

    for (const c of CATEGORIES) {
      const badge = $(`#count-cat-${c.folder}`);
      if (badge) badge.textContent = catCounts[c.folder] || 0;
    }

    if (state.settings.baseDownloadDir) {
      const parts = state.settings.baseDownloadDir.split(/[\\/]/).filter(Boolean);
      $('#base-dir-hint').textContent = parts[parts.length - 1] || 'Downloads';
      $('#base-dir-hint').title = state.settings.baseDownloadDir;
    }
  }

  function renderGlobalSpeedometer(allowPush = true) {
    let totalSpeed = 0;
    let totalConns = 0;
    for (const d of state.downloads) {
      if (isActiveStatus(d.status)) {
        totalSpeed += Number(d.speedBps || 0);
        const segActive = Array.isArray(d.segments)
          ? d.segments.filter((s) => s.status === 'downloading').length
          : 0;
        totalConns += Number(d.activeConnections || segActive || (d.status === 'downloading' ? 1 : 0));
      }
    }

    const now = Date.now();
    if (allowPush && (now - state.lastGlobalSparkSampleTs >= 450)) {
      state.lastGlobalSparkSampleTs = now;
      state.globalSpeedHistory.push(totalSpeed);
      if (state.globalSpeedHistory.length > 32) state.globalSpeedHistory.shift();
    } else if (state.globalSpeedHistory.length > 0) {
      state.globalSpeedHistory[state.globalSpeedHistory.length - 1] = totalSpeed;
    }

    $('#global-speed-text').textContent = totalSpeed > 0 ? `${formatBytes(totalSpeed)}/s` : '0.00 B/s';
    $('#global-conn-count').textContent = t('sidebar.connections', { count: totalConns });
    const pct = Math.min(100, Math.round((totalSpeed / (50 * 1024 * 1024)) * 100));
    $('#global-speed-bar').style.width = `${totalSpeed > 0 ? Math.max(4, pct) : 0}%`;

    const gLine = $('#global-spark-line');
    const gArea = $('#global-spark-area');
    if (gLine && gArea) {
      const peak = Math.max(...state.globalSpeedHistory, 1024);
      const w = 190;
      const h = 22;
      const step = w / (state.globalSpeedHistory.length - 1);
      const pts = state.globalSpeedHistory.map((v, i) => [
        (i * step).toFixed(1),
        (h - Math.max(1, (v / peak) * (h - 3))).toFixed(1)
      ]);
      const lineD = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ');
      gLine.setAttribute('d', lineD);
      gArea.setAttribute('d', `${lineD} L${w},${h} L0,${h} Z`);
    }
  }

  function renderEnginePills() {
    const yt = $('#pill-ytdlp');
    const ff = $('#pill-ffmpeg');
    const ws = $('#pill-ws');

    yt.className = `engine-pill ${state.health.ytDlpAvailable ? 'ready' : 'missing'}`;
    yt.title = state.health.ytDlpAvailable
      ? t('sidebar.ytdlpReady', { ver: state.health.ytDlpVersion || 'ok' })
      : t('sidebar.ytdlpMissing');

    ff.className = `engine-pill ${state.health.ffmpegAvailable ? 'ready' : 'missing'}`;
    ff.title = state.health.ffmpegAvailable ? t('sidebar.ffmpegReady') : t('sidebar.ffmpegMissing');

    ws.className = `engine-pill ${state.wsConnected || state.health.online ? 'ready' : ''}`;
  }

  function formatSpeedLimitRate(bps) {
    const num = Number(bps) || 0;
    if (num <= 0) return t('sidebar.unlimited');
    if (num >= 1048576) {
      const mb = num / 1048576;
      return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB/s`;
    }
    return `${Math.max(1, Math.round(num / 1024))} KB/s`;
  }

  function syncSpeedPresetChips(kbps) {
    const val = Math.max(0, Math.round(Number(kbps) || 0));
    document.querySelectorAll('#set-speed-presets .speed-preset-chip').forEach((btn) => {
      const preset = Number(btn.dataset.speedPresetKbps || 0);
      btn.classList.toggle('active', preset === val);
    });
  }

  function syncSpeedLimiterSelect() {
    const sel = $('#quick-speed-limit');
    if (!sel) return;
    const customWrap = $('#quick-speed-custom-wrap');
    const customInput = $('#quick-speed-custom-input');
    const bps = Math.max(0, Math.round(Number(state.settings.speedLimitBps || 0)));
    syncSpeedPresetChips(Math.round(bps / 1024));
    if (
      customWrap &&
      !customWrap.classList.contains('hidden') &&
      (document.activeElement === customInput || document.activeElement === $('#btn-apply-custom-speed'))
    ) {
      return;
    }
    const bpsStr = String(bps);
    const hasPreset = Array.from(sel.options).some((o) => o.value === bpsStr && o.value !== 'custom');
    if (hasPreset) {
      sel.value = bpsStr;
      customWrap?.classList.add('hidden');
    } else if (bps > 0) {
      sel.value = 'custom';
      if (customInput) customInput.value = String(Math.max(1, Math.round(bps / 1024)));
      customWrap?.classList.remove('hidden');
    } else {
      sel.value = '0';
      customWrap?.classList.add('hidden');
    }
  }

  function updateViewHeaderTitle(count) {
    const titleEl = $('#current-view-title');
    if (state.filterType === 'category') {
      const cat = getCategoryMeta(state.filterValue);
      titleEl.textContent = `${cat.label} (${cat.folder})`;
    } else {
      const map = {
        all: t('filter.all'),
        active: t('filter.activeTitle'),
        paused_queued: t('filter.pausedTitle'),
        completed: t('filter.completed'),
        failed: t('filter.failedTitle')
      };
      titleEl.textContent = map[state.filterValue] || t('filter.all');
    }
    $('#current-view-subtitle').textContent = t('table.itemsCount', { count });
  }

  function isExpiredLink(task) {
    if (task.status === 'expired_url') return true;
    if (task.status !== 'failed') return false;
    const message = [task.error?.message || task.error, task.errorCode, task.statusText, task.httpStatus].join(' ');
    return /(?:^|\D)(?:403|410)(?!\d)|expired|süresi\s+dol/i.test(message);
  }

  function buildRowActionsHtml(d) {
    const expired = isExpiredLink(d);
    const canPause = isActiveStatus(d.status);
    const canResume = ['paused', 'queued', 'failed', 'expired_url', 'canceled'].includes(d.status);
    const isCompleted = d.status === 'completed';
    const canExtract = isArchiveExtractable(d);
    const canReorder = !expired && !isCompleted && d.status !== 'canceled';
    const curPriority = ['high', 'normal', 'low'].includes(d.priority) ? d.priority : 'normal';
    return `
      ${expired ? `<button class="row-btn row-refresh" type="button" data-act="refresh-url" data-id="${escapeHtml(d.id)}">${escapeHtml(t('confirm.refreshBtn'))}</button>` : ''}
      <div class="row-actions">
        ${canReorder ? `
          <select class="row-priority-select" data-priority-id="${escapeHtml(d.id)}" title="${escapeHtml(t('addModal.priorityLabel'))}">
            <option value="high" ${curPriority === 'high' ? 'selected' : ''}>${escapeHtml(t('priority.high'))}</option>
            <option value="normal" ${curPriority === 'normal' ? 'selected' : ''}>${escapeHtml(t('priority.normal'))}</option>
            <option value="low" ${curPriority === 'low' ? 'selected' : ''}>${escapeHtml(t('priority.low'))}</option>
          </select>
          <button class="row-btn" type="button" data-act="move-up" data-id="${escapeHtml(d.id)}" title="${escapeHtml(t('act.moveUp'))}">${iconSvg('arrowUp', 13)}</button>
          <button class="row-btn" type="button" data-act="move-down" data-id="${escapeHtml(d.id)}" title="${escapeHtml(t('act.moveDown'))}">${iconSvg('arrowDown', 13)}</button>
        ` : ''}
        ${canPause ? `<button class="row-btn" type="button" data-act="pause" data-id="${escapeHtml(d.id)}" title="${escapeHtml(t('act.pause'))}">${iconSvg('pause', 13)}</button>` : ''}
        ${canResume ? `<button class="row-btn" type="button" data-act="resume" data-id="${escapeHtml(d.id)}" title="${escapeHtml(t('act.resumeStart'))}">${iconSvg('play', 13)}</button>` : ''}
        ${isCompleted ? `<button class="row-btn" type="button" data-act="open-file" data-id="${escapeHtml(d.id)}" title="${escapeHtml(t('act.openFile'))}">${iconSvg('external', 13)}</button>` : ''}
        ${canExtract ? `<button class="row-btn" type="button" data-act="extract" data-id="${escapeHtml(d.id)}" title="${escapeHtml(t('act.extract'))}">${iconSvg('archive', 13)}</button>` : ''}
        <button class="row-btn" type="button" data-act="open-folder" data-id="${escapeHtml(d.id)}" title="${escapeHtml(t('act.openFolder'))}">${iconSvg('folderOpen', 13)}</button>
        <button class="row-btn danger" type="button" data-act="delete" data-id="${escapeHtml(d.id)}" title="${escapeHtml(t('act.delete'))}">${iconSvg('trash', 13)}</button>
      </div>
    `;
  }

  function getRowViewData(d) {
    const cat = getCategoryMeta(d.categoryId || d.category);
    const st = getStatusInfo(d.status);
    const pct = Math.max(0, Math.min(100, Number(d.progress || 0)));
    const host = extractHost(d.finalUrl || d.url);
    const activeSegs = Array.isArray(d.segments) ? d.segments.filter((s) => s.status === 'downloading').length : 0;
    const extBadge = getExtensionBadge(d);

    const sizeText = d.totalBytes
      ? (d.status === 'completed' ? formatBytes(d.totalBytes) : `${formatBytes(d.downloadedBytes)} / ${formatBytes(d.totalBytes)}`)
      : (d.downloadedBytes > 0 ? `${formatBytes(d.downloadedBytes)} / ?` : t('common.unknown'));

    const isConnecting = Boolean(
      d._optimistic ||
      (isActiveStatus(d.status) && pct === 0 && Number(d.downloadedBytes || 0) === 0 && d.status !== 'muxing')
    );

    const fillClass = d.status === 'completed'
      ? 'completed'
      : d.status === 'paused' || d.status === 'queued'
        ? 'paused'
        : d.status === 'failed' || d.status === 'canceled' || d.status === 'expired_url'
          ? 'failed'
          : d.status === 'muxing'
            ? 'muxing'
            : isConnecting
              ? 'connecting'
              : '';

    const metaParts = [host];
    if (d.priority && d.priority !== 'normal') metaParts.push(t(`priority.${d.priority}`));
    if (d.scheduledAt && Number(d.scheduledAt) > Date.now()) {
      try {
        metaParts.push(new Date(Number(d.scheduledAt)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
      } catch {}
    }
    if (d.quality) metaParts.push(d.quality);
    if (activeSegs > 1) metaParts.push(t('table.parts', { count: activeSegs }));
    if (d.workStealCount > 0) metaParts.push(t('table.splits', { count: d.workStealCount }));

    return { cat, st, pct, extBadge, sizeText, fillClass, subText: metaParts.filter(Boolean).join(' / ') };
  }

  function buildRowSparklineSvg(taskId, currentBps) {
    const raw = speedSamples(taskId);
    const samples = raw.length >= 2 ? raw.slice(-16) : [0, Number(currentBps || 0)];
    const peak = Math.max(...samples, 1024);
    const w = 44;
    const h = 16;
    const step = w / Math.max(1, samples.length - 1);
    const pts = samples.map((v, i) => [
      (i * step).toFixed(1),
      (h - Math.max(1.5, (v / peak) * (h - 2.5))).toFixed(1)
    ]);
    const lineD = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ');
    return `<svg class="row-sparkline" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><path fill="none" stroke="var(--accent-primary)" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" d="${lineD}"/></svg>`;
  }

  function buildSpeedCellHtml(d) {
    if (!isActiveStatus(d.status)) {
      return '<span class="speed-badge idle">-</span>';
    }
    const bps = Number(d.speedBps || 0);
    const label = bps > 0 ? formatSpeed(bps) : '0 B/s';
    const tierCls = bps >= 1048576 ? 'mb' : 'kb';
    return `<div class="speed-cell-wrap">${buildRowSparklineSvg(d.id, bps)}<span class="speed-badge ${tierCls}">${escapeHtml(label)}</span></div>`;
  }

  function renderDownloadTable() {
    const rows = getFilteredDownloads();
    updateViewHeaderTitle(rows.length);

    const tbody = $('#downloads-tbody');
    const emptyEl = $('#empty-state');

    if (rows.length === 0) {
      tbody.innerHTML = '';
      emptyEl.classList.remove('hidden');
    } else {
      emptyEl.classList.add('hidden');

      const existingRows = Array.from(tbody.querySelectorAll('tr[data-id]'));
      const orderMatches = existingRows.length === rows.length &&
        existingRows.every((tr, idx) => tr.dataset.id === rows[idx].id);

      if (orderMatches) {
        // Patch rows in-place so active buttons/checkboxes are never destroyed mid-click
        for (let i = 0; i < rows.length; i++) {
          const d = rows[i];
          const tr = existingRows[i];
          const v = getRowViewData(d);
          const isSelected = state.selectedIds.has(d.id);
          const isDrawerActive = state.activeDrawerId === d.id;

          tr.classList.toggle('selected', isDrawerActive);
          tr.classList.toggle('is-optimistic', Boolean(d._optimistic));
          const cb = tr.querySelector('.row-checkbox');
          if (cb && cb.checked !== isSelected) cb.checked = isSelected;

          const titleEl = tr.querySelector('.file-title');
          const newTitle = d.filename || d.mediaInfo?.title || t('table.untitled');
          if (titleEl && titleEl.textContent !== newTitle) titleEl.textContent = newTitle;

          const hostEl = tr.querySelector('.file-host');
          if (hostEl && hostEl.textContent !== v.subText) hostEl.textContent = v.subText;

          const sizeEl = tr.querySelector('.col-size');
          if (sizeEl && sizeEl.textContent !== v.sizeText) sizeEl.textContent = v.sizeText;

          const statusPill = tr.querySelector('.status-pill');
          const statusLabel = (state.lang === 'tr' ? stripPictographs(d.statusText) : '') || v.st.label;
          if (statusPill) {
            statusPill.className = `status-pill ${v.st.cls}`;
            if (statusPill.textContent !== statusLabel) statusPill.textContent = statusLabel;
          }

          const pctEl = tr.querySelector('.progress-top .tabular');
          const pctText = `${v.pct.toFixed(1)}%`;
          if (pctEl && pctEl.textContent !== pctText) pctEl.textContent = pctText;

          const fillEl = tr.querySelector('.progress-bar-fill');
          if (fillEl) {
            fillEl.className = `progress-bar-fill ${v.fillClass}`;
            fillEl.style.width = pctText;
          }

          const speedEl = tr.querySelector('.col-speed');
          const speedHtml = buildSpeedCellHtml(d);
          if (speedEl && speedEl.dataset.speedHtml !== speedHtml) {
            speedEl.dataset.speedHtml = speedHtml;
            speedEl.innerHTML = speedHtml;
          }

          const etaEl = tr.querySelector('.col-eta');
          if (etaEl) {
            const time = getTimeCellData(d);
            if (etaEl.textContent !== time.text) etaEl.textContent = time.text;
            if (etaEl.title !== time.title) etaEl.title = time.title;
            etaEl.classList.toggle('is-duration', time.isDuration);
          }

          const actionsKey = `${d.status}|${d.priority || 'normal'}|${isArchiveExtractable(d)}|${isExpiredLink(d)}|${state.lang}`;
          if (tr.dataset.actionsKey !== actionsKey) {
            tr.dataset.status = d.status;
            tr.dataset.actionsKey = actionsKey;
            const actCell = tr.querySelector('.col-actions');
            if (actCell) actCell.innerHTML = buildRowActionsHtml(d);
          }
        }
      } else {
        tbody.innerHTML = rows.map((d) => {
          const v = getRowViewData(d);
          const time = getTimeCellData(d);
          const isSelected = state.selectedIds.has(d.id);
          const isDrawerActive = state.activeDrawerId === d.id;
          const actionsKey = `${d.status}|${d.priority || 'normal'}|${isArchiveExtractable(d)}|${isExpiredLink(d)}|${state.lang}`;
          const statusLabel = (state.lang === 'tr' ? stripPictographs(d.statusText) : '') || v.st.label;

          return `
            <tr data-id="${escapeHtml(d.id)}" data-status="${escapeHtml(d.status)}" data-actions-key="${escapeHtml(actionsKey)}" class="${isDrawerActive ? 'selected' : ''} ${d._optimistic ? 'is-optimistic' : ''}">
              <td class="col-check">
                <input type="checkbox" class="row-checkbox" data-check-id="${escapeHtml(d.id)}" ${isSelected ? 'checked' : ''} />
              </td>
              <td class="col-name" title="${escapeHtml(d.savePath || d.url)}">
                <div class="file-cell">
                  <span class="fmt-badge" style="background:${v.cat.color}1a; border-color:${v.cat.color}40; color:${v.cat.color}">${escapeHtml(v.extBadge)}</span>
                  <div class="file-meta">
                    <span class="file-title">${escapeHtml(d.filename || d.mediaInfo?.title || t('table.untitled'))}</span>
                    <span class="file-host">${escapeHtml(v.subText)}</span>
                  </div>
                </div>
              </td>
              <td class="col-size tabular">${escapeHtml(v.sizeText)}</td>
              <td class="col-progress">
                <div class="progress-cell">
                  <div class="progress-top">
                    <span class="status-pill ${v.st.cls}">${escapeHtml(statusLabel)}</span>
                    <span class="tabular">${v.pct.toFixed(1)}%</span>
                  </div>
                  <div class="progress-bar-bg">
                    <div class="progress-bar-fill ${v.fillClass}" style="width: ${v.pct}%"></div>
                  </div>
                </div>
              </td>
              <td class="col-speed tabular">${buildSpeedCellHtml(d)}</td>
              <td class="col-eta tabular${time.isDuration ? ' is-duration' : ''}" title="${escapeHtml(time.title)}">${escapeHtml(time.text)}</td>
              <td class="col-cat">
                <span class="cat-pill">
                  <span class="cat-dot" style="background:${v.cat.color}"></span>
                  <span>${escapeHtml(v.cat.folder)}</span>
                </span>
              </td>
              <td class="col-actions">${buildRowActionsHtml(d)}</td>
            </tr>
          `;
        }).join('');
      }
    }

    // Finding #15: Sync select-all & bulk actions ONLY against currently visible rows
    const visibleSelectedIds = rows.filter((d) => state.selectedIds.has(d.id)).map((d) => d.id);
    const selectAllCb = $('#select-all-checkbox');
    if (selectAllCb) {
      selectAllCb.checked = rows.length > 0 && visibleSelectedIds.length === rows.length;
      selectAllCb.indeterminate = visibleSelectedIds.length > 0 && visibleSelectedIds.length < rows.length;
    }

    const bulkBar = $('#bulk-actions-bar');
    if (visibleSelectedIds.length > 0) {
      bulkBar.classList.remove('hidden');
      $('#bulk-selected-count').textContent = t('bulk.selected', { count: visibleSelectedIds.length });
    } else {
      bulkBar.classList.add('hidden');
    }
  }

  function renderSniffedView() {
    const grid = $('#sniffed-list');
    const empty = $('#sniffed-empty');
    if (!state.sniffedStreams.length) {
      grid.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');
    grid.innerHTML = state.sniffedStreams.map((s) => {
      const badge = (s.streamType || 'MEDIA').toUpperCase();
      return `
        <div class="sniffed-card">
          <div class="sniffed-card-top">
            <span class="sniffed-title" title="${escapeHtml(s.pageTitle || s.url)}">${escapeHtml(s.pageTitle || extractHost(s.url) || t('sniffed.cardFallback'))}</span>
            <span class="meta-badge badge-violet">${escapeHtml(badge)}${s.qualityHint ? ` / ${escapeHtml(s.qualityHint)}` : ''}</span>
          </div>
          <div class="sniffed-url" title="${escapeHtml(s.url)}">${escapeHtml(s.url)}</div>
          <div class="muted" style="font-size:11px; display:flex; justify-content:space-between;">
            <span>${escapeHtml(s.mimeType || 'video/mp4')}</span>
            <span class="tabular">${s.size ? formatBytes(s.size) : t('sniffed.liveStream')}</span>
          </div>
          <div class="sniffed-card-actions">
            <button class="btn btn-xs btn-secondary" data-sniff-probe="${escapeHtml(s.id || s.url)}">
              ${iconSvg('search', 12)}<span>${escapeHtml(t('sniffed.probeBtn'))}</span>
            </button>
            <button class="btn btn-xs btn-primary-solid" data-sniff-download="${escapeHtml(s.id || s.url)}">
              ${iconSvg('download', 12)}<span>${escapeHtml(t('sniffed.downloadBtn'))}</span>
            </button>
          </div>
        </div>
      `;
    }).join('');
  }

  // ---------- Precision Engineering Inspector Drawer ----------

  function renderDrawer() {
    const drawer = $('#segment-drawer');
    const task = state.downloads.find((d) => d.id === state.activeDrawerId);
    if (!task) {
      drawer.classList.add('hidden');
      return;
    }
    drawer.classList.remove('hidden');

    const cat = getCategoryMeta(task.categoryId || task.category);
    const fmtBadge = $('#drawer-format-badge');
    fmtBadge.textContent = getExtensionBadge(task);
    fmtBadge.style.background = `${cat.color}1a`;
    fmtBadge.style.borderColor = `${cat.color}40`;
    fmtBadge.style.color = cat.color;

    const st = getStatusInfo(task.status);
    $('#drawer-filename').textContent = task.filename || task.mediaInfo?.title || t('drawer.defaultTitle');
    const pill = $('#drawer-status-pill');
    pill.textContent = (state.lang === 'tr' ? stripPictographs(task.statusText) : '') || st.label;
    pill.className = `status-pill ${st.cls}`;

    const rangeBadge = $('#drawer-range-badge');
    if (task.supportsRanges || task.resumable) {
      rangeBadge.textContent = t('drawer.rangeSupported');
      rangeBadge.style.color = '#10B981';
    } else {
      rangeBadge.textContent = t('drawer.rangeSingle');
      rangeBadge.style.color = '#F59E0B';
    }

    const stealBadge = $('#drawer-steal-badge');
    if (Number(task.workStealCount || 0) > 0) {
      stealBadge.classList.remove('hidden');
      $('#drawer-steal-text').textContent = t('drawer.stealCount', { count: task.workStealCount });
    } else {
      stealBadge.classList.add('hidden');
    }

    $('#drawer-path').textContent = task.savePath || task.dirPath || '';
    $('#drawer-bytes').textContent = task.totalBytes
      ? `${formatBytes(task.downloadedBytes)} / ${formatBytes(task.totalBytes)}`
      : `${formatBytes(task.downloadedBytes)} / ${t('common.unknown')}`;
    const speedLabelEl = $('#drawer-speed-label');
    const etaLabelEl = $('#drawer-eta-label');
    if (task.status === 'completed') {
      const durMs = getCompletedDurationMs(task);
      const totalBytes = Number(task.totalBytes || task.downloadedBytes || 0);
      if (etaLabelEl) etaLabelEl.textContent = t('drawer.duration');
      $('#drawer-eta').textContent = formatElapsedDuration(durMs);
      if (speedLabelEl) speedLabelEl.textContent = t('drawer.avgSpeed');
      $('#drawer-speed').textContent = totalBytes > 0 && durMs !== null && durMs > 0
        ? formatSpeed(totalBytes / (durMs / 1000))
        : '-';
    } else {
      if (etaLabelEl) etaLabelEl.textContent = t('drawer.eta');
      $('#drawer-eta').textContent = isActiveStatus(task.status) ? formatEta(task.etaSeconds) : '-';
      if (speedLabelEl) speedLabelEl.textContent = t('drawer.liveSpeed');
      $('#drawer-speed').textContent = isActiveStatus(task.status) ? formatSpeed(task.speedBps) : '-';
    }

    const segs = Array.isArray(task.segments) ? task.segments : [];
    const activeCount = segs.filter((s) => s.status === 'downloading').length || (isActiveStatus(task.status) ? 1 : 0);
    $('#drawer-connections').textContent = `${activeCount} / ${task.connections || segs.length || 1}`;
    $('#drawer-sha').textContent = task.sha256 ? `${task.sha256.slice(0, 14)}...` : (task.status === 'completed' ? t('drawer.verified') : t('common.waiting'));
    $('#drawer-sha').title = task.sha256 || '';

    const toggleBtn = $('#btn-drawer-toggle');
    if (isActiveStatus(task.status)) {
      toggleBtn.textContent = t('drawer.pause');
      toggleBtn.disabled = false;
    } else if (task.status === 'completed') {
      toggleBtn.textContent = t('drawer.completed');
      toggleBtn.disabled = true;
    } else {
      toggleBtn.textContent = t('drawer.resume');
      toggleBtn.disabled = false;
    }
    $('#btn-drawer-open-file').disabled = task.status !== 'completed';
    $('#btn-drawer-extract').classList.toggle('hidden', !isArchiveExtractable(task));
    $('#btn-drawer-share').disabled = task.status !== 'completed';
    $('#btn-drawer-refresh-url').disabled = task.status === 'completed';
    $('#btn-drawer-cancel').disabled = task.status === 'completed' || task.status === 'canceled';

    renderSparkline(task.id);
    renderChunkMapAndSegments(task);
  }

  function renderSparkline(taskId) {
    const hist = speedSamples(taskId);
    const lineEl = $('#spark-line');
    const areaEl = $('#spark-area');
    const peakEl = $('#drawer-peak-speed');

    const peak = Math.max(0, ...hist);
    peakEl.textContent = t('drawer.peak', { speed: peak ? formatSpeed(peak) : '0 B/s' });
    if (hist.length < 2 || !peak) {
      lineEl.setAttribute('d', 'M0,42 L320,42');
      areaEl.setAttribute('d', '');
      return;
    }

    const w = 320;
    const h = 42;
    const stepX = w / (hist.length - 1);
    const pts = hist.map((val, i) => [
      (i * stepX).toFixed(1),
      (h - (val / peak) * (h - 5)).toFixed(1)
    ]);

    const linePath = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ');
    lineEl.setAttribute('d', linePath);
    areaEl.setAttribute('d', `${linePath} L${w},${h} L0,${h} Z`);
  }

  function render64BlockMatrix(task, segs) {
    const BLOCKS = 64;
    const track = $('#chunk-map-track');
    if (!track) return;
    const total = Number(task.totalBytes || 0);

    const classes = new Array(BLOCKS);
    if (!segs.length || total <= 0) {
      const pct = Math.max(0, Math.min(100, Number(task.progress || 0)));
      const filledCount = Math.round((pct / 100) * BLOCKS);
      const activeCls = task.status === 'completed'
        ? 'completed'
        : task.status === 'paused' || task.status === 'queued'
          ? 'paused'
          : 'active';
      for (let i = 0; i < BLOCKS; i++) {
        classes[i] = i < filledCount ? activeCls : '';
      }
    } else {
      const blockSize = total / BLOCKS;
      for (let i = 0; i < BLOCKS; i++) {
        const bStart = i * blockSize;
        const bEnd = (i + 1) * blockSize;
        let cellCls = '';

        for (const seg of segs) {
          const sStart = Number(seg.startByte ?? 0);
          const sEnd = Number(seg.endByte ?? total - 1);
          if (sEnd < bStart || sStart > bEnd) continue;

          const cur = Number(seg.currentByte ?? (sStart + (seg.downloadedBytes || 0)));
          if (seg.status === 'completed' || cur >= bEnd) {
            cellCls = 'completed';
            break;
          }
          if (cur > bStart) {
            if (seg.stolenFrom) cellCls = 'stolen';
            else if (seg.status === 'paused') cellCls = 'paused';
            else cellCls = 'active';
          } else if (seg.stolenFrom && !cellCls) {
            cellCls = 'stolen';
          } else if (seg.status === 'downloading' && !cellCls) {
            cellCls = 'active';
          } else if (seg.status === 'paused' && !cellCls) {
            cellCls = 'paused';
          }
        }
        classes[i] = cellCls;
      }
    }

    if (track.children.length !== BLOCKS) {
      let html = '';
      for (let i = 0; i < BLOCKS; i++) {
        const nextCls = classes[i] ? `block-cell ${classes[i]}` : 'block-cell';
        html += `<div class="${nextCls}" title="${escapeHtml(t('drawer.blockTitle', { n: i + 1 }))}"></div>`;
      }
      track.innerHTML = html;
      return;
    }

    for (let i = 0; i < BLOCKS; i++) {
      const cell = track.children[i];
      const nextCls = classes[i] ? `block-cell ${classes[i]}` : 'block-cell';
      if (cell.className !== nextCls) cell.className = nextCls;
    }
  }

  function renderChunkMapAndSegments(task) {
    const segs = Array.isArray(task.segments) ? task.segments : [];
    const grid = $('#segments-visual-grid');
    const stageBox = $('#media-stage-box');

    if (task.isMedia || task.type === 'media') {
      stageBox.classList.remove('hidden');
      const sProbe = $('#stage-probe');
      const sDown = $('#stage-download');
      const sMux = $('#stage-mux');
      const sDone = $('#stage-done');
      [sProbe, sDown, sMux, sDone].forEach((el) => el.classList.remove('active', 'done'));

      if (task.status === 'probing') {
        sProbe.classList.add('active');
      } else if (task.status === 'downloading') {
        sProbe.classList.add('done');
        sDown.classList.add('active');
      } else if (task.status === 'muxing' || task.status === 'verifying') {
        sProbe.classList.add('done');
        sDown.classList.add('done');
        sMux.classList.add('active');
      } else if (task.status === 'completed') {
        [sProbe, sDown, sMux, sDone].forEach((el) => el.classList.add('done'));
      }
    } else {
      stageBox.classList.add('hidden');
    }

    render64BlockMatrix(task, segs);

    if (segs.length === 0) {
      const pct = Math.max(0, Math.min(100, Number(task.progress || 0)));
      $('#drawer-segment-summary').textContent = task.isMedia ? t('drawer.mediaStream') : t('drawer.singleStream');
      grid.dataset.mode = 'single';
      grid.innerHTML = `
        <div class="segment-card">
          <div class="segment-card-top">
            <span class="seg-id">T#01</span>
            <span class="tabular">${pct.toFixed(1)}%</span>
          </div>
          <div class="seg-bar-track"><div class="seg-bar-fill ${task.status === 'completed' ? 'completed' : ''}" style="width:${pct}%"></div></div>
          <div class="segment-card-bottom tabular">
            <span>${formatBytes(task.downloadedBytes)}</span>
            <span>${formatSpeed(task.speedBps)}</span>
          </div>
        </div>
      `;
      return;
    }

    $('#drawer-segment-summary').textContent = t('drawer.threadCount', { count: segs.length });

    const canPatchInPlace = grid.dataset.mode === 'segs' && grid.children.length === segs.length;
    if (canPatchInPlace) {
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i];
        const card = grid.children[i];
        const span = seg.totalBytes || (seg.endByte >= seg.startByte ? (seg.endByte - seg.startByte + 1) : 0);
        const segPct = seg.status === 'completed'
          ? 100
          : Math.max(0, Math.min(100, Number(seg.progress ?? (span > 0 ? ((seg.downloadedBytes || 0) / span) * 100 : 0))));
        const stCls = seg.status === 'completed' ? 'completed' : seg.status === 'paused' ? 'paused' : seg.status === 'error' ? 'error' : '';
        const stLabel = seg.status === 'completed'
          ? t('legend.done')
          : seg.status === 'downloading'
            ? formatSpeed(seg.speedBps)
            : seg.status === 'paused'
              ? t('state.paused')
              : seg.status === 'error'
                ? t('state.failed')
                : t('common.waiting');
        const rangeText = (seg.startByte !== undefined && seg.endByte !== undefined && seg.endByte >= 0)
          ? `${formatBytes(seg.startByte)} - ${formatBytes(seg.endByte)}`
          : `T#${String(seg.id).padStart(2, '0')}`;

        const nextCardCls = seg.stolenFrom ? 'segment-card stolen' : 'segment-card';
        if (card.className !== nextCardCls) card.className = nextCardCls;

        const idWrap = card.querySelector('.seg-id');
        const safeSegId = escapeHtml(String(seg.id).padStart(2, '0'));
        const expectedIdHtml = `<span class="tabular">T#${safeSegId}</span>${seg.stolenFrom ? `<span class="seg-steal-tag">${escapeHtml(t('drawer.stolenTag', { id: seg.stolenFrom }))}</span>` : ''}`;
        if (idWrap && idWrap.dataset.key !== `${seg.id}|${seg.stolenFrom || ''}|${state.lang}`) {
          idWrap.dataset.key = `${seg.id}|${seg.stolenFrom || ''}|${state.lang}`;
          idWrap.innerHTML = expectedIdHtml;
        }

        const pctEl = card.querySelector('.segment-card-top > span:last-child');
        const nextPctCls = `tabular ${stCls === 'completed' ? 'text-green' : 'text-blue'}`;
        const nextPctText = `${segPct.toFixed(1)}%`;
        if (pctEl) {
          if (pctEl.className !== nextPctCls) pctEl.className = nextPctCls;
          if (pctEl.textContent !== nextPctText) pctEl.textContent = nextPctText;
        }

        const fillEl = card.querySelector('.seg-bar-fill');
        const nextFillCls = stCls ? `seg-bar-fill ${stCls}` : 'seg-bar-fill';
        if (fillEl) {
          if (fillEl.className !== nextFillCls) fillEl.className = nextFillCls;
          fillEl.style.width = `${segPct}%`;
        }

        const bottomSpans = card.querySelectorAll('.segment-card-bottom > span');
        if (bottomSpans[0] && bottomSpans[0].textContent !== rangeText) bottomSpans[0].textContent = rangeText;
        if (bottomSpans[1] && bottomSpans[1].textContent !== stLabel) bottomSpans[1].textContent = stLabel;
      }
      return;
    }

    grid.dataset.mode = 'segs';
    grid.innerHTML = segs.map((seg) => {
      const span = seg.totalBytes || (seg.endByte >= seg.startByte ? (seg.endByte - seg.startByte + 1) : 0);
      const segPct = seg.status === 'completed'
        ? 100
        : Math.max(0, Math.min(100, Number(seg.progress ?? (span > 0 ? ((seg.downloadedBytes || 0) / span) * 100 : 0))));
      const stCls = seg.status === 'completed' ? 'completed' : seg.status === 'paused' ? 'paused' : seg.status === 'error' ? 'error' : '';
      const stLabel = seg.status === 'completed'
        ? t('legend.done')
        : seg.status === 'downloading'
          ? formatSpeed(seg.speedBps)
          : seg.status === 'paused'
            ? t('state.paused')
            : seg.status === 'error'
              ? t('state.failed')
              : t('common.waiting');
      const rangeText = (seg.startByte !== undefined && seg.endByte !== undefined && seg.endByte >= 0)
        ? `${formatBytes(seg.startByte)} - ${formatBytes(seg.endByte)}`
        : `T#${String(seg.id).padStart(2, '0')}`;

      return `
        <div class="segment-card ${seg.stolenFrom ? 'stolen' : ''}">
          <div class="segment-card-top">
            <span class="seg-id" data-key="${escapeHtml(`${seg.id}|${seg.stolenFrom || ''}|${state.lang}`)}">
              <span class="tabular">T#${escapeHtml(String(seg.id).padStart(2, '0'))}</span>
              ${seg.stolenFrom ? `<span class="seg-steal-tag">${escapeHtml(t('drawer.stolenTag', { id: seg.stolenFrom }))}</span>` : ''}
            </span>
            <span class="tabular ${stCls === 'completed' ? 'text-green' : 'text-blue'}">${segPct.toFixed(1)}%</span>
          </div>
          <div class="seg-bar-track">
            <div class="seg-bar-fill ${stCls}" style="width:${segPct}%"></div>
          </div>
          <div class="segment-card-bottom tabular">
            <span title="${escapeHtml(t('drawer.rangeTooltip'))}">${escapeHtml(rangeText)}</span>
            <span>${escapeHtml(stLabel)}</span>
          </div>
        </div>
      `;
    }).join('');
  }

  // ---------- Pure-JS ISO/IEC 18004 QR Code Generator (Byte Mode, v1-v9) ----------

  const QR_VERSIONS = [
    // [ver, size, dataCap, ecPerBlk, g1Blocks, g1Data, g2Blocks, g2Data, align, ecBits(0=M,1=L)]
    [1, 21, 16, 10, 1, 16, 0, 0, [], 0],
    [2, 25, 28, 16, 1, 28, 0, 0, [6, 18], 0],
    [3, 29, 44, 26, 1, 44, 0, 0, [6, 22], 0],
    [4, 33, 64, 18, 2, 32, 0, 0, [6, 26], 0],
    [5, 37, 86, 24, 2, 43, 0, 0, [6, 30], 0],
    [6, 41, 108, 16, 4, 27, 0, 0, [6, 34], 0],
    [7, 45, 124, 18, 4, 31, 0, 0, [6, 22, 38], 0],
    [8, 49, 154, 22, 2, 38, 2, 39, [6, 24, 42], 0],
    [9, 53, 182, 22, 3, 36, 2, 37, [6, 26, 46], 0],
    [9, 53, 232, 30, 2, 116, 0, 0, [6, 26, 46], 1]
  ];

  const QR_GF_EXP = new Uint8Array(512);
  const QR_GF_LOG = new Uint8Array(256);
  (() => {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      QR_GF_EXP[i] = x;
      QR_GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) QR_GF_EXP[i] = QR_GF_EXP[i - 255];
  })();

  function qrGfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return QR_GF_EXP[QR_GF_LOG[a] + QR_GF_LOG[b]];
  }

  function qrRsEcBytes(data, ecLen) {
    let gen = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = new Array(gen.length + 1).fill(0);
      const root = QR_GF_EXP[i];
      for (let j = 0; j < gen.length; j++) {
        next[j] ^= gen[j];
        next[j + 1] ^= qrGfMul(gen[j], root);
      }
      gen = next;
    }
    const rem = new Array(ecLen).fill(0);
    for (const byte of data) {
      const factor = byte ^ rem[0];
      rem.shift();
      rem.push(0);
      if (factor !== 0) {
        for (let j = 0; j < ecLen; j++) {
          rem[j] ^= qrGfMul(gen[j + 1], factor);
        }
      }
    }
    return rem;
  }

  function qrBchDigit(val) {
    let d = 0;
    while (val !== 0) {
      d++;
      val >>>= 1;
    }
    return d;
  }

  function qrFormatWord(ecBits, mask) {
    const data = (ecBits << 3) | mask;
    let rem = data << 10;
    const g = 0x537;
    while (qrBchDigit(rem) - qrBchDigit(g) >= 0) {
      rem ^= g << (qrBchDigit(rem) - qrBchDigit(g));
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function qrVersionWord(ver) {
    let rem = ver << 12;
    const g = 0x1f25;
    while (qrBchDigit(rem) - qrBchDigit(g) >= 0) {
      rem ^= g << (qrBchDigit(rem) - qrBchDigit(g));
    }
    return (ver << 12) | rem;
  }

  function encodeQrMatrix(text) {
    const bytes = new TextEncoder().encode(String(text || ''));
    const needed = bytes.length + 2;
    const spec = QR_VERSIONS.find((v) => v[2] >= needed);
    if (!spec) return null;

    const [ver, size, dataCap, ecPerBlk, g1Blocks, g1Data, g2Blocks, g2Data, align, ecBits] = spec;

    // Bit stream: mode 0100 (4b) + byte len (8b) + bytes + terminator + padding
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };
    pushBits(0b0100, 4);
    pushBits(bytes.length, 8);
    for (const b of bytes) pushBits(b, 8);
    const maxDataBits = dataCap * 8;
    for (let i = 0; i < 4 && bits.length < maxDataBits; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    let padToggle = 0;
    while (bits.length < maxDataBits) {
      pushBits(padToggle === 0 ? 0xec : 0x11, 8);
      padToggle ^= 1;
    }

    const dataCodewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i + b];
      dataCodewords.push(byte);
    }

    // Split into RS blocks & compute EC
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (let i = 0; i < g1Blocks; i++) {
      const blk = dataCodewords.slice(offset, offset + g1Data);
      offset += g1Data;
      dataBlocks.push(blk);
      ecBlocks.push(qrRsEcBytes(blk, ecPerBlk));
    }
    for (let i = 0; i < g2Blocks; i++) {
      const blk = dataCodewords.slice(offset, offset + g2Data);
      offset += g2Data;
      dataBlocks.push(blk);
      ecBlocks.push(qrRsEcBytes(blk, ecPerBlk));
    }

    // Interleave data & EC codewords
    const finalBytes = [];
    const maxDataLen = Math.max(g1Data, g2Data);
    for (let i = 0; i < maxDataLen; i++) {
      for (const blk of dataBlocks) {
        if (i < blk.length) finalBytes.push(blk[i]);
      }
    }
    for (let i = 0; i < ecPerBlk; i++) {
      for (const ec of ecBlocks) finalBytes.push(ec[i]);
    }

    const totalBits = [];
    for (const cw of finalBytes) {
      for (let b = 7; b >= 0; b--) totalBits.push((cw >>> b) & 1);
    }
    while (totalBits.length < (ver >= 2 && ver <= 6 ? finalBytes.length * 8 + 7 : finalBytes.length * 8)) {
      totalBits.push(0);
    }

    const createEmpty = () => Array.from({ length: size }, () => new Int8Array(size).fill(-1));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
    const base = createEmpty();

    const setFunc = (r, c, val) => {
      if (r < 0 || r >= size || c < 0 || c >= size) return;
      base[r][c] = val ? 1 : 0;
      isFunc[r][c] = 1;
    };

    const drawFinder = (tr, tc) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = tr + dr;
          const c = tc + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          const on = (dr >= 0 && dr <= 6 && (dc === 0 || dc === 6)) ||
            (dc >= 0 && dc <= 6 && (dr === 0 || dr === 6)) ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
          setFunc(r, c, on ? 1 : 0);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      const bit = i % 2 === 0 ? 1 : 0;
      if (!isFunc[6][i]) setFunc(6, i, bit);
      if (!isFunc[i][6]) setFunc(i, 6, bit);
    }

    // Alignment patterns
    for (const ar of align) {
      for (const ac of align) {
        if (isFunc[ar][ac]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const on = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
            setFunc(ar + dr, ac + dc, on ? 1 : 0);
          }
        }
      }
    }

    // Reserve format areas + dark module
    for (let i = 0; i < 9; i++) {
      if (i !== 6) {
        setFunc(8, i, 0);
        setFunc(i, 8, 0);
      }
    }
    for (let i = 0; i < 8; i++) {
      setFunc(8, size - 1 - i, 0);
      if (i < 7) setFunc(size - 1 - i, 8, 0);
    }
    setFunc(size - 8, 8, 1);

    // Version info for v >= 7
    if (ver >= 7) {
      const vw = qrVersionWord(ver);
      for (let i = 0; i < 18; i++) {
        const bit = (vw >>> i) & 1;
        const r = Math.floor(i / 3);
        const c = size - 11 + (i % 3);
        setFunc(r, c, bit);
        setFunc(c, r, bit);
      }
    }

    // Place data bits in zig-zag order
    let bitIdx = 0;
    let dir = -1;
    for (let col = size - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (let step = 0; step < size; step++) {
        const r = dir === -1 ? size - 1 - step : step;
        for (const c of [col, col - 1]) {
          if (!isFunc[r][c]) {
            base[r][c] = bitIdx < totalBits.length ? totalBits[bitIdx++] : 0;
          }
        }
      }
      dir = -dir;
    }

    const maskPred = (m, r, c) => {
      switch (m) {
        case 0: return (r + c) % 2 === 0;
        case 1: return r % 2 === 0;
        case 2: return c % 3 === 0;
        case 3: return (r + c) % 3 === 0;
        case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
        case 5: return ((r * c) % 2 + (r * c) % 3) === 0;
        case 6: return (((r * c) % 2 + (r * c) % 3) % 2) === 0;
        case 7: return (((r + c) % 2 + (r * c) % 3) % 2) === 0;
        default: return false;
      }
    };

    const penaltyScore = (mat) => {
      let score = 0;
      for (let r = 0; r < size; r++) {
        let run = 1;
        for (let c = 1; c < size; c++) {
          if (mat[r][c] === mat[r][c - 1]) {
            run++;
          } else {
            if (run >= 5) score += run - 2;
            run = 1;
          }
        }
        if (run >= 5) score += run - 2;
      }
      for (let c = 0; c < size; c++) {
        let run = 1;
        for (let r = 1; r < size; r++) {
          if (mat[r][c] === mat[r - 1][c]) {
            run++;
          } else {
            if (run >= 5) score += run - 2;
            run = 1;
          }
        }
        if (run >= 5) score += run - 2;
      }
      for (let r = 0; r < size - 1; r++) {
        for (let c = 0; c < size - 1; c++) {
          const v = mat[r][c];
          if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) score += 3;
        }
      }
      const checkPat = (arr) => {
        let hits = 0;
        for (let i = 0; i <= arr.length - 11; i++) {
          const p1 = arr[i] === 1 && arr[i + 1] === 0 && arr[i + 2] === 1 && arr[i + 3] === 1 && arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1 && arr[i + 7] === 0 && arr[i + 8] === 0 && arr[i + 9] === 0 && arr[i + 10] === 0;
          const p2 = arr[i] === 0 && arr[i + 1] === 0 && arr[i + 2] === 0 && arr[i + 3] === 0 && arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1 && arr[i + 7] === 1 && arr[i + 8] === 1 && arr[i + 9] === 0 && arr[i + 10] === 1;
          if (p1 || p2) hits++;
        }
        return hits * 40;
      };
      for (let r = 0; r < size; r++) score += checkPat(mat[r]);
      for (let c = 0; c < size; c++) {
        const col = [];
        for (let r = 0; r < size; r++) col.push(mat[r][c]);
        score += checkPat(col);
      }
      let dark = 0;
      for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (mat[r][c]) dark++;
      const pct = (dark * 100) / (size * size);
      score += Math.floor(Math.abs(pct - 50) / 5) * 10;
      return score;
    };

    let bestMat = null;
    let bestScore = Infinity;
    for (let m = 0; m < 8; m++) {
      const mat = base.map((row, r) => row.map((v, c) => (isFunc[r][c] ? v : (maskPred(m, r, c) ? v ^ 1 : v))));
      const fw = qrFormatWord(ecBits, m);
      const tlH = [0, 1, 2, 3, 4, 5, 7, 8];
      for (let i = 0; i < 8; i++) mat[8][tlH[i]] = (fw >>> (14 - i)) & 1;
      const tlV = [7, 5, 4, 3, 2, 1, 0];
      for (let i = 0; i < 7; i++) mat[tlV[i]][8] = (fw >>> (6 - i)) & 1;
      for (let i = 0; i < 7; i++) mat[size - 1 - i][8] = (fw >>> (14 - i)) & 1;
      for (let i = 0; i < 8; i++) mat[8][size - 8 + i] = (fw >>> (7 - i)) & 1;
      const sc = penaltyScore(mat);
      if (sc < bestScore) {
        bestScore = sc;
        bestMat = mat;
      }
    }
    return bestMat;
  }

  function encodeQrSvg(text) {
    const mat = encodeQrMatrix(text);
    if (!mat) return '';
    const n = mat.length;
    let paths = '';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (mat[r][c]) paths += `M${c},${r}h1v1h-1z`;
      }
    }
    return `<svg viewBox="0 0 ${n} ${n}" xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#FFFFFF"/><path d="${paths}" fill="#09090B"/></svg>`;
  }

  function parseClipTimeToSeconds(raw) {
    const val = String(raw || '').trim();
    if (!val) return null;
    if (/^\d+$/.test(val)) return Number(val);
    const m = val.match(/^(?:(\d{1,2}):)?([0-5]?\d):([0-5]?\d)$/);
    if (!m) return NaN;
    const h = m[1] ? Number(m[1]) : 0;
    const min = Number(m[2]);
    const sec = Number(m[3]);
    return h * 3600 + min * 60 + sec;
  }

  // ---------- Modals & Actions ----------

  // Live events and HTTP responses can arrive in either order.
  let pendingConfirmQueue = [];
  let pendingRevision = 0;
  const notifiedPopupIds = new Set();
  let pendingRequest = 0;
  let pendingInitialSyncDone = false;
  let displayedPendingId = null;
  let submittingPendingId = null;
  let folderEdited = false;
  let previousFocus = null;

  function renderPendingDownload() {
    // The desktop main window delegates confirmation to ConfirmPopupForm.
    if (!isConfirmPopupMode && isDesktopWebView()) return;
    const item = pendingConfirmQueue[0];
    const modal = $('#confirmDownloadModal');
    if (!item) {
      if (displayedPendingId) {
        setPendingBusy(false);
        closeModal(modal.id);
        displayedPendingId = null;
        previousFocus?.focus();
        previousFocus = null;
      }
      if (isConfirmPopupMode && pendingInitialSyncDone) {
        try { window.chrome?.webview?.postMessage({ type: 'confirmPopupEmpty' }); } catch {}
      }
      return;
    }
    const count = $('#confirmDownloadCount');
    count.classList.toggle('hidden', pendingConfirmQueue.length < 2);
    count.textContent = '1 / ' + pendingConfirmQueue.length;
    if (displayedPendingId === item.id) return;

    if (!displayedPendingId) previousFocus = document.activeElement;
    displayedPendingId = item.id;
    folderEdited = false;
    const url = $('#confirmDownloadUrl');
    url.textContent = url.title = item.url;
    $('#confirmDownloadSize').textContent = item.totalSize > 0 ? formatBytes(item.totalSize) : t('common.unknown');
    $('#confirmDownloadFilename').value = item.filename;
    $('#confirmDownloadSaveDir').value = item.saveDir;
    const select = $('#confirmDownloadCategory');
    const options = categoryList().map(cat => {
      const standard = CATEGORIES.find(c => c.id === categoryKey(cat));
      return new Option(standard ? t('cat.' + standard.folder) : cat.folder, cat.folder);
    });
    if (!options.some(opt => opt.value === item.category)) {
      options.unshift(new Option(item.category, item.category));
    }
    select.replaceChildren(...options);
    select.value = item.category;
    setPendingBusy(false);
    modal.classList.remove('hidden');
    $('#confirmDownloadFilename').focus();
    if (isConfirmPopupMode) {
      try { window.chrome?.webview?.postMessage({ type: 'confirmPopupReady' }); } catch {}
    }
  }

  function setPendingBusy(busy) {
    submittingPendingId = busy ? displayedPendingId : null;
    $$('#confirmDownloadModal :is(button, input, select)').forEach(el => { el.disabled = busy; });
    $('#confirmDownloadModal').setAttribute('aria-busy', String(busy));
  }

  function removePendingDownload(id) {
    notifiedPopupIds.delete(id);
    pendingRevision++;
    pendingConfirmQueue = pendingConfirmQueue.filter(item => item.id !== id);
    renderPendingDownload();
  }

  async function syncPendingDownloads() {
    const request = ++pendingRequest;
    const revision = pendingRevision;
    let raced = false;
    try {
      const { items } = await apiFetch('/api/pending-downloads');
      if (request !== pendingRequest) return;
      // A live event raced the snapshot. Fetch again to include older waiting items.
      if (revision !== pendingRevision) {
        raced = true;
        return syncPendingDownloads();
      }
      pendingConfirmQueue = items;
      pendingInitialSyncDone = true;
      if (!isConfirmPopupMode && isDesktopWebView()) {
        if (items.length > 0 && !notifiedPopupIds.has(items[0].id)) {
          notifiedPopupIds.add(items[0].id);
          try { window.chrome.webview.postMessage({ type: 'openConfirmPopup', id: items[0].id }); } catch {}
        } else if (items.length === 0) {
          notifiedPopupIds.clear();
        }
      }
      renderPendingDownload();
    } catch {
      if (request === pendingRequest && !state.authPromptOpen) showToast(t('downloadInfo.loadError'), 'error');
    } finally {
      if (!raced && request === pendingRequest) {
        pendingInitialSyncDone = true;
      }
    }
  }

  function updatePendingFolder() {
    const item = pendingConfirmQueue[0];
    if (!item || folderEdited) return;
    const folder = $('#confirmDownloadCategory').value;
    const base = state.settings.baseDownloadDir || state.paths.baseDownloadDir;
    const dir = $('#confirmDownloadSaveDir');
    if (folder === item.category) dir.value = item.saveDir;
    else if (base) {
      const separator = base.includes('\\') ? '\\' : '/';
      dir.value = categoryList().find(c => c.folder === folder)?.enabled === false
        ? base : base.replace(/[\\/]+$/, '') + separator + folder;
    }
  }

  async function submitPendingDownload(mode) {
    const item = pendingConfirmQueue[0];
    if (!item || submittingPendingId) return;
    const cancel = mode === 'cancel';
    const filename = $('#confirmDownloadFilename').value.trim();
    const category = $('#confirmDownloadCategory').value;
    const saveDir = $('#confirmDownloadSaveDir').value.trim();
    if (!cancel && (!filename || !saveDir)) {
      showToast(t('downloadInfo.required'), 'error');
      return;
    }
    setPendingBusy(true);
    try {
      await apiFetch('/api/pending-downloads/' + encodeURIComponent(item.id) + (cancel ? '/cancel' : '/confirm'), {
        method: 'POST',
        body: cancel ? undefined : JSON.stringify({ mode, filename, category, saveDir })
      });
      removePendingDownload(item.id);
    } catch {
      if (displayedPendingId === item.id) {
        setPendingBusy(false);
        showToast(t('downloadInfo.actionError'), 'error');
        syncPendingDownloads();
      }
    }
  }

  function bindPendingDownloads() {
    $('#confirmDownloadSaveDir').addEventListener('input', () => { folderEdited = true; });
    $('#confirmDownloadCategory').addEventListener('change', updatePendingFolder);
    $('#confirmDownloadStart').addEventListener('click', () => submitPendingDownload('start'));
    $('#confirmDownloadLater').addEventListener('click', () => submitPendingDownload('later'));
    $('#confirmDownloadCancel').addEventListener('click', () => submitPendingDownload('cancel'));
  }

  function openModal(id) {
    if (id !== 'modal-confirm' && id !== 'modal-auth') {
      $$('.modal-backdrop:not(.hidden)').forEach((m) => {
        if (m.id !== id && m.id !== 'modal-auth' && m.id !== 'confirmDownloadModal') {
          if (m.id === 'modal-share') clearShareTimer();
          if (m.id === 'modal-playlist') playlistProbe?.abort();
          m.classList.add('hidden');
        }
      });
    }
    $(`#${id}`)?.classList.remove('hidden');
  }

  function closeModal(id) {
    if (id === 'modal-playlist') playlistProbe?.abort();
    $(`#${id}`)?.classList.add('hidden');
  }

  function renderTraffic(days) {
    const dates = new Intl.DateTimeFormat(state.lang, { day: 'numeric', month: 'short' });
    const max = Math.max(1, ...days.map(day => day.bytes));
    const bars = days.map(({ date, bytes, count }, index) => {
      const x = 42 + index * 84;
      const height = bytes ? Math.max(3, bytes / max * 90) : 0;
      const label = dates.format(new Date(date + 'T12:00:00'));
      const value = formatBytes(bytes);
      const tip = escapeHtml(`${label} · ${value} · ${t('analytics.files', { count })}`);
      return `<g tabindex="0" role="img" aria-label="${tip}">
        <title>${tip}</title>
        <rect x="${x - 40}" width="80" height="144" fill="transparent"/>
        <rect x="${x - 17}" y="${116 - height}" width="34" height="${height}" rx="4" fill="url(#traffic-fill)"/>
        <text x="${x}" y="${107 - height}">${value}</text>
        <text x="${x}" y="136" fill="var(--text-muted)">${label}</text>
      </g>`;
    }).join('');
    return `<svg class="analytics-chart" viewBox="0 0 588 144" text-anchor="middle" fill="currentColor">
      <defs><linearGradient id="traffic-fill" x2="0" y2="1">
        <stop stop-color="var(--accent-primary)"/>
        <stop offset="1" stop-color="var(--accent-secondary)" stop-opacity=".45"/>
      </linearGradient></defs>
      <path d="M0 26H588M0 71H588M0 116H588" stroke="var(--border-subtle)" stroke-dasharray="3 4"/>
      ${bars}</svg>`;
  }

  async function openAnalytics() {
    const content = $('#analytics-content');
    content.textContent = t('analytics.loading');
    openModal('modal-analytics');
    $('#modal-analytics .modal-close').focus();
    try {
      const data = await apiFetch('/api/stats/analytics');
      const { totalBytesDownloaded, totalCompletedCount, peakSpeedBps, last7Days, byCategory } = data;
      const metrics = [
        ['analytics.total', formatBytes(totalBytesDownloaded)],
        ['analytics.completed', totalCompletedCount.toLocaleString(state.lang)],
        ['analytics.peak', formatSpeed(peakSpeedBps)]
      ];
      const totals = new Map(CATEGORIES.map(c => [c.folder, { bytes: 0, count: 0 }]));
      for (const item of byCategory) {
        const row = totals.get(getCategoryMeta(item.category).folder);
        row.bytes += item.bytes;
        row.count += item.count;
      }
      const rows = CATEGORIES.map(({ folder, color }) => {
        const { bytes, count } = totals.get(folder);
        const share = 100 * bytes / (totalBytesDownloaded || 1);
        return `<div class="analytics-row" title="${escapeHtml(t('analytics.files', { count }))}">
          <span>${t('cat.' + folder)}</span>
          <div><i style="width:${share}%;background:${color}"></i></div>
          <span>${formatBytes(bytes)}</span>
        </div>`;
      });
      const week = last7Days.reduce((sum, day) => sum + day.bytes, 0);
      content.innerHTML = `
        <div class="analytics-metrics">${metrics.map(([key, value]) =>
          `<div>${t(key)}<strong>${value}</strong></div>`).join('')}</div>
        <section>
          <h3>${t('analytics.week')}<span>${formatBytes(week)}</span></h3>
          ${renderTraffic(last7Days)}
        </section>
        <section><h3>${t('analytics.categories')}</h3>${rows.join('')}</section>`;
    } catch {
      content.textContent = t('analytics.error');
    }
  }

  async function openExtStatusModal() {
    renderExtensionPaths();
    renderExtensionStatusUI();
    openModal('modal-ext-status');
    await fetchExtensionStatus();
  }

  const SPECULATIVE_PROBE_TTL_MS = 60000;
  const speculativeProbeCache = new Map(); // url -> { ts, data, promise }
  let urlInputDebounceTimer = null;
  let addModalUserTyped = false;

  function isLikelyCompleteHttpUrl(raw) {
    const s = String(raw || '').trim();
    if (!/^https?:\/\/[^\s]+$/i.test(s)) return false;
    try {
      const u = new URL(s);
      const h = u.hostname.toLowerCase();
      return Boolean(h && (h.includes('.') || h === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(h)));
    } catch {
      return false;
    }
  }

  function sanitizeHttpImageUrl(raw) {
    if (!raw || typeof raw !== 'string') return '';
    try {
      const u = new URL(raw.trim());
      if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
    } catch {}
    return '';
  }

  function guessFileMetaFromUrl(rawUrl) {
    let filename = '';
    let category = 'Other';
    try {
      const u = new URL(rawUrl);
      const host = u.hostname.toLowerCase();
      if (/(youtube\.com|youtu\.be|twitch\.tv|kick\.com|vimeo\.com|tiktok\.com|instagram\.com|x\.com|twitter\.com|reddit\.com)$/i.test(host)) {
        return { filename: '', category: guessCategoryByExt('mp4', rawUrl) };
      }
      const seg = decodeURIComponent((u.pathname.split('/').pop() || '').trim());
      if (seg && seg.includes('.')) {
        filename = seg.slice(0, 180);
        const ext = seg.split('.').pop().toLowerCase();
        category = guessCategoryByExt(ext, rawUrl);
      }
    } catch {}
    return { filename, category };
  }

  function setSpeculativeProbeCache(url, entry) {
    if (speculativeProbeCache.size >= 40) {
      const firstKey = speculativeProbeCache.keys().next().value;
      if (firstKey !== undefined) speculativeProbeCache.delete(firstKey);
    }
    speculativeProbeCache.set(url, entry);
  }

  function openAddModal(prefillUrl = '', autoProbe = true) {
    activeProbeSeq += 1;
    addModalUserTyped = false;
    if (urlInputDebounceTimer) {
      clearTimeout(urlInputDebounceTimer);
      urlInputDebounceTimer = null;
    }
    state.probeResult = null;
    state.selectedQuality = null;
    $('#add-media-preview').classList.add('hidden');
    $('#add-quality-section').classList.add('hidden');
    $('#add-clip-section').classList.add('hidden');
    $('#add-sponsor-badge').classList.add('hidden');
    $('#add-clip-start').value = '';
    $('#add-clip-end').value = '';
    $('#add-tracks').open = false;
    $('#add-sub-tr').checked = $('#add-sub-en').checked = false;
    $('#add-embed-subs').checked = false;
    $('#add-embed-subs').disabled = true;
    $('#add-audio-lang').value = '';
    $('#add-sponsorblock').checked = Boolean(state.settings.defaultSponsorBlock);
    $('#add-file-info').classList.add('hidden');
    $('#probe-status-bar').classList.add('hidden');
    $('#add-filename-input').value = '';
    $('#add-referer-input').value = '';
    $('#add-cookie-input').value = '';
    $('#add-ua-input').value = '';
    $('#add-connections-slider').value = String(state.settings.defaultConnections || 8);
    $('#add-connections-val').textContent = String(state.settings.defaultConnections || 8);
    $('#add-connections-slider').disabled = false;
    if ($('#add-priority-select')) $('#add-priority-select').value = 'normal';
    if ($('#add-schedule-enabled')) $('#add-schedule-enabled').checked = false;
    if ($('#add-schedule-at')) {
      $('#add-schedule-at').value = '';
      $('#add-schedule-at').disabled = true;
    }

    const categorySelect = $('#add-category-select');
    categorySelect.innerHTML = '<option value="">' + escapeHtml(t('tracks.auto')) + '</option>' +
      categoryList().filter(c => c.enabled !== false || categoryKey(c) === 'other')
        .map(c => `<option value="${escapeHtml(c.folder)}">${escapeHtml(c.folder)}</option>`).join('');
    const initialUrl = String(prefillUrl || '').trim();
    $('#add-url-input').value = initialUrl;
    updatePlaylistAction(initialUrl);
    updateAddPathPreview();

    // Open modal instantaneously (0ms) — never block on clipboard I/O
    openModal('modal-add');
    setTimeout(() => $('#add-url-input').focus(), 20);

    if (initialUrl && autoProbe) {
      probeUrlInModal({ silent: true, speculative: true });
    } else if (!initialUrl && state.clipboardMonitorEnabled && navigator.clipboard?.readText) {
      const openSeq = activeProbeSeq;
      Promise.race([
        navigator.clipboard.readText(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 250))
      ])
        .then((clip) => {
          const trimmed = String(clip || '').trim();
          const urlInput = $('#add-url-input');
          if (
            !state.clipboardMonitorEnabled ||
            openSeq !== activeProbeSeq ||
            addModalUserTyped ||
            $('#modal-add').classList.contains('hidden') ||
            !urlInput ||
            urlInput.value.trim() !== ''
          ) {
            return;
          }
          if (isLikelyCompleteHttpUrl(trimmed)) {
            urlInput.value = trimmed;
            updatePlaylistAction(trimmed);
            updateAddPathPreview();
            if (autoProbe) probeUrlInModal({ silent: true, speculative: true });
          }
        })
        .catch(() => {
          // clipboard access denied or timed out silently
        });
    }
  }

  function updateAddPathPreview() {
    const base = (state.settings.baseDownloadDir || 'Downloads').replace(/[\\/]+$/, '');
    const url = $('#add-url-input').value.trim();
    const filename = $('#add-filename-input').value.trim();
    const cat = $('#add-category-select').value ||
      (filename.includes('.') ? guessCategoryByExt(filename.split('.').pop(), url) : guessFileMetaFromUrl(url).category);
    const fname = $('#add-filename-input').value.trim() || t('common.file');
    $('#add-path-preview').textContent = `${base}\\${cat}\\${fname}`;
  }

  let activeProbeSeq = 0;

  async function probeUrlInModal(opts = {}) {
    const isSilent = Boolean(opts && opts.silent);
    const url = $('#add-url-input').value.trim();
    if (playlistUrlKind(url) === 'playlist') {
      if (!isSilent) openPlaylist(url);
      return;
    }
    if (!/^https?:\/\//i.test(url)) {
      if (!isSilent) showToast(t('toast.invalidHttpUrl'), 'error');
      return;
    }

    const seq = ++activeProbeSeq;
    const statusBar = $('#probe-status-bar');
    const statusText = $('#probe-status-text');
    statusBar.classList.remove('hidden');
    statusText.textContent = t('addModal.probing');

    try {
      const headers = {};
      if ($('#add-referer-input').value.trim()) headers.referer = $('#add-referer-input').value.trim();
      if ($('#add-cookie-input').value.trim()) headers.cookie = $('#add-cookie-input').value.trim();
      if ($('#add-ua-input').value.trim()) headers.userAgent = $('#add-ua-input').value.trim();
      const hasCustomHeaders = Object.keys(headers).length > 0;

      let res = null;
      const cached = !hasCustomHeaders ? speculativeProbeCache.get(url) : null;
      if (cached && cached.data && Date.now() - cached.ts < SPECULATIVE_PROBE_TTL_MS) {
        res = cached.data;
      } else if (cached && cached.promise) {
        res = await cached.promise;
      } else {
        const reqPromise = apiFetch('/api/probe', {
          method: 'POST',
          body: JSON.stringify({ url, headers })
        });
        if (!hasCustomHeaders) {
          setSpeculativeProbeCache(url, { ts: Date.now(), data: null, promise: reqPromise });
        }
        try {
          res = await reqPromise;
          if (!hasCustomHeaders) {
            setSpeculativeProbeCache(url, { ts: Date.now(), data: res, promise: null });
          }
        } catch (probeErr) {
          if (!hasCustomHeaders) speculativeProbeCache.delete(url);
          throw probeErr;
        }
      }

      if (seq !== activeProbeSeq || $('#add-url-input').value.trim() !== url || $('#modal-add').classList.contains('hidden')) {
        return;
      }

      state.probeResult = res;
      statusBar.classList.add('hidden');

      const isMedia = Boolean(res.isMedia || res.type === 'media');
      $('#add-clip-section').classList.toggle('hidden', !isMedia);
      const sponsorSegs = Array.isArray(res.sponsorSegments) ? res.sponsorSegments : [];
      const sponsorBadge = $('#add-sponsor-badge');
      if (isMedia && sponsorSegs.length > 0) {
        sponsorBadge.textContent = t('clip.sponsorsDetected', { count: sponsorSegs.length });
        sponsorBadge.classList.remove('hidden');
      } else {
        sponsorBadge.classList.add('hidden');
      }

      if (isMedia) {
        $('#add-file-info').classList.add('hidden');
        $('#add-media-preview').classList.remove('hidden');
        const safeThumb = sanitizeHttpImageUrl(res.thumbnail);
        const thumbEl = $('#add-media-thumb');
        if (thumbEl) {
          thumbEl.src = safeThumb;
          thumbEl.classList.toggle('hidden', !safeThumb);
        }
        $('#add-media-extractor').textContent = (res.extractor || 'MEDIA').toUpperCase();
        $('#add-media-duration').textContent = res.duration ? formatDuration(res.duration) : 'Video';
        $('#add-media-title').textContent = res.title || 'Video';
        $('#add-media-uploader').textContent = res.uploader || extractHost(url);

        if (res.title && !$('#add-filename-input').value.trim()) {
          $('#add-filename-input').value = `${res.title}.mp4`;
        }

        const qualities = Array.isArray(res.qualities) && res.qualities.length
          ? res.qualities
          : (Array.isArray(res.formats) ? res.formats : []);

        if (qualities.length > 0) {
          $('#add-quality-section').classList.remove('hidden');
          const grid = $('#add-quality-grid');
          const prefQ = String(state.settings.defaultMediaQuality || 'best').toLowerCase();
          let defaultIdx = qualities.findIndex((q) =>
            String(q.id || '').toLowerCase() === prefQ || String(q.resolution || '').toLowerCase() === prefQ
          );
          if (defaultIdx < 0) defaultIdx = 0;
          state.selectedQuality = qualities[defaultIdx];
          grid.innerHTML = qualities.map((q, idx) => {
            const size = q.filesize || q.estimatedSize;
            const cleanLabel = stripPictographs(q.label || q.id || q.resolution);
            return `
              <div class="quality-card ${idx === defaultIdx ? 'selected' : ''}" data-q-idx="${idx}">
                <span class="quality-label">${escapeHtml(cleanLabel)}</span>
                <span class="quality-sub">${escapeHtml((q.ext || 'mp4').toUpperCase())} ${size ? `/ ~${formatBytes(size)}` : ''}</span>
              </div>
            `;
          }).join('');

          const selQ = state.selectedQuality;
          if (selQ && (selQ.audioOnly || defaultIdx > 0)) {
            const baseTitle = (res.title || (selQ.audioOnly ? 'audio' : 'video')).replace(/\.(mp4|mkv|webm|mp3|m4a)$/i, '');
            $('#add-filename-input').value = `${baseTitle}.${selQ.ext || (selQ.audioOnly ? 'mp3' : 'mp4')}`;
          }

          $$('.quality-card', grid).forEach((card) => {
            card.addEventListener('click', () => {
              $$('.quality-card', grid).forEach((c) => c.classList.remove('selected'));
              card.classList.add('selected');
              const q = qualities[Number(card.dataset.qIdx)];
              state.selectedQuality = q;
              const baseTitle = (res.title || (q.audioOnly ? 'audio' : 'video')).replace(/\.(mp4|mkv|webm|mp3|m4a)$/i, '');
              $('#add-filename-input').value = `${baseTitle}.${q.ext || (q.audioOnly ? 'mp3' : 'mp4')}`;
              updateAddPathPreview();
            });
          });
        } else {
          $('#add-quality-section').classList.add('hidden');
        }
      } else {
        $('#add-media-preview').classList.add('hidden');
        $('#add-quality-section').classList.add('hidden');
        $('#add-file-info').classList.remove('hidden');

        $('#add-probe-size').textContent = res.totalBytes ? formatBytes(res.totalBytes) : t('common.unknown');
        const supportsRange = Boolean(res.supportsRanges || res.resumable);
        $('#add-probe-range').textContent = supportsRange ? t('addModal.rangeMulti') : t('addModal.rangeSingle');
        $('#add-probe-range').className = supportsRange ? 'text-green' : 'text-amber';
        $('#add-probe-mime').textContent = res.contentType || 'application/octet-stream';

        if (res.filename || res.suggestedFilename) {
          $('#add-filename-input').value = res.filename || res.suggestedFilename;
        }
        if (!supportsRange) {
          $('#add-connections-slider').value = '1';
          $('#add-connections-val').textContent = '1';
        }
      }

      updateAddPathPreview();
    } catch (err) {
      if (seq !== activeProbeSeq) return;
      statusBar.classList.add('hidden');
      if (!isSilent) showToast(t('toast.probeErr', { err: err.message }), 'error');
    }
  }

  function dispatchOptimisticDownload(payload, optimisticMeta = {}) {
    const tempId = `opt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const reqPayload = { ...payload, clientJobId: payload.clientJobId || tempId };
    const guess = guessFileMetaFromUrl(reqPayload.url);
    const optimisticFilename =
      reqPayload.filename ||
      reqPayload.title ||
      optimisticMeta.filename ||
      guess.filename ||
      extractHost(reqPayload.url) ||
      t('table.untitled');
    const starting = reqPayload.autoStart !== false && !(reqPayload.scheduledAt > Date.now());
    const optimisticTask = {
      id: tempId,
      clientJobId: reqPayload.clientJobId,
      _optimistic: true,
      url: reqPayload.url,
      filename: optimisticFilename,
      category: reqPayload.category || guess.category || 'Other',
      status: starting ? 'downloading' : 'queued',
      statusText: starting ? t('status.connecting') : t('state.queued'),
      progress: 0,
      downloadedBytes: 0,
      totalBytes: Number(optimisticMeta.totalBytes || 0),
      speedBps: 0,
      activeConnections: starting ? Number(reqPayload.connections || state.settings.defaultConnections || 8) : 0,
      connections: Number(reqPayload.connections || state.settings.defaultConnections || 8),
      priority: reqPayload.priority || 'normal',
      scheduledAt: reqPayload.scheduledAt,
      quality: reqPayload.quality,
      isMedia: Boolean(reqPayload.isMedia),
      createdAt: Date.now()
    };

    upsertDownload(optimisticTask);
    state.activeDrawerId = tempId;
    if (state.pendingClipboardUrl === payload.url) hideClipboard();
    renderAll();
    showToast(starting ? t('toast.started') : t('toast.queued'), 'success');

    apiFetch('/api/downloads', {
      method: 'POST',
      body: JSON.stringify(reqPayload)
    })
      .then((res) => {
        if (res && res.download) {
          handledLinks.add(reqPayload.url);
          reconcileOptimisticDownload(tempId, res.download);
          renderAll();
        }
      })
      .catch((err) => {
        state.downloads = state.downloads.filter((d) => d.id !== tempId);
        if (state.activeDrawerId === tempId) state.activeDrawerId = null;
        renderAll();
        showToast(t('toast.startFail', { err: err.message }), 'error');
      });
  }

  function submitAddDownload(autoStart = true) {
    const url = $('#add-url-input').value.trim();
    if (playlistUrlKind(url) === 'playlist') return openPlaylist(url);
    if (!/^https?:\/\//i.test(url)) {
      showToast(t('toast.invalidUrl'), 'error');
      return;
    }

    const headers = {};
    if ($('#add-referer-input').value.trim()) headers.referer = $('#add-referer-input').value.trim();
    if ($('#add-cookie-input').value.trim()) headers.cookie = $('#add-cookie-input').value.trim();
    if ($('#add-ua-input').value.trim()) headers.userAgent = $('#add-ua-input').value.trim();

    const scheduleEnabled = Boolean($('#add-schedule-enabled')?.checked);
    const scheduleVal = $('#add-schedule-at')?.value || '';
    const scheduledAt = scheduleEnabled && scheduleVal ? new Date(scheduleVal).getTime() : undefined;
    if (scheduleEnabled && (!Number.isFinite(scheduledAt) || scheduledAt <= Date.now())) {
      showToast(state.lang === 'tr' ? 'Gelecekte bir tarih ve saat seçin.' : 'Choose a future date and time.', 'error');
      $('#add-schedule-at')?.focus();
      return;
    }

    const payload = {
      url,
      filename: $('#add-filename-input').value.trim() || undefined,
      category: $('#add-category-select').value || undefined,
      connections: Number($('#add-connections-slider').value || 8),
      priority: $('#add-priority-select')?.value || 'normal',
      scheduledAt,
      headers,
      autoStart: scheduleEnabled || autoStart,
      source: 'ui'
    };

    if (state.probeResult?.isMedia || state.probeResult?.type === 'media') {
      payload.title = state.probeResult.title;
      payload.isMedia = true;
      if (state.selectedQuality) {
        payload.quality = state.selectedQuality.id || state.selectedQuality.resolution;
        payload.formatId = state.selectedQuality.formatId || state.selectedQuality.id;
        payload.audioOnly = Boolean(state.selectedQuality.audioOnly);
      }

      const rawStart = $('#add-clip-start').value.trim();
      const rawEnd = $('#add-clip-end').value.trim();
      const startSec = parseClipTimeToSeconds(rawStart);
      const endSec = parseClipTimeToSeconds(rawEnd);
      if (Number.isNaN(startSec) || Number.isNaN(endSec)) {
        showToast(t('clip.invalidTime'), 'error');
        return;
      }
      if (startSec !== null && endSec !== null && endSec <= startSec) {
        showToast(t('clip.invalidRange'), 'error');
        return;
      }
      if (startSec !== null) payload.clipStart = startSec;
      if (endSec !== null) payload.clipEnd = endSec;
      const subtitleLangs = selectedSubtitles();
      if (subtitleLangs.length) {
        payload.subtitleLangs = subtitleLangs;
        payload.embedSubtitles = $('#add-embed-subs').checked;
      }
      const audioLang = $('#add-audio-lang').value;
      if (audioLang) payload.audioLang = audioLang;
      if ($('#add-sponsorblock').checked) payload.sponsorBlock = true;
    }

    const totalBytesEst = Number(
      state.probeResult?.totalBytes ||
      state.selectedQuality?.filesize ||
      state.selectedQuality?.estimatedSize ||
      0
    );

    // 0ms Optimistic Click: close modal immediately and paint live connecting row before network returns
    closeModal('modal-add');
    dispatchOptimisticDownload(payload, {
      filename: state.probeResult?.filename || state.probeResult?.suggestedFilename || state.probeResult?.title,
      totalBytes: totalBytesEst
    });
  }

  function playlistUrlKind(raw) {
    let url;
    try { url = new URL(raw); } catch { return null; }
    if (!/^https?:$/.test(url.protocol)) return null;
    const list = url.searchParams.get('list')?.trim();
    const path = url.pathname;
    if (list && (url.searchParams.get('v') || /^\/(watch|shorts|live|embed|video)\b/i.test(path) ||
        /(^|\.)youtu\.be$/i.test(url.hostname) && path.length > 1)) return 'mixed';
    if (/\/(playlists?|sets)(\/|$)/i.test(path)) return 'playlist';
    if (!list) return null;
    return path === '/' ? 'playlist' : 'mixed';
  }

  function updatePlaylistAction(url) {
    const button = $('#btn-load-playlist');
    const detected = Boolean(playlistUrlKind(url));
    const label = button.querySelector('span');
    label.dataset.i18n = detected ? 'playlist.detected' : 'playlist.load';
    label.textContent = t(label.dataset.i18n);
    button.classList.toggle('btn-primary-solid', detected);
    button.classList.toggle('btn-ghost', !detected);
  }

  let playlistProbe = null;

  function selectedSubtitles() {
    return [$('#add-sub-tr'), $('#add-sub-en')].filter(input => input?.checked).map(input => input.value);
  }

  let playlistBusy = false;
  let failedPlaylistUrl = null;

  function resetPlaylist() {
    playlistProbe?.abort();
    playlistProbe = null;
    $('#playlist-fetch').disabled = false;
    $('#playlist-status').textContent = '';
    $('#playlist-results').classList.add('hidden');
    $('#playlist-items').hidden = false;
    $('#playlist-items').replaceChildren();
    $('#playlist-search').value = '';
  }

  function openPlaylist(url = '') {
    openModal('modal-playlist');
    if (playlistBusy) return;
    if (failedPlaylistUrl && (!url || url === failedPlaylistUrl)) {
      $('#playlist-url').value = failedPlaylistUrl;
      $('#playlist-queue').focus();
      return;
    }
    if (!failedPlaylistUrl) resetPlaylist();
    $('#playlist-url').value = url;
    $('#playlist-url').focus();
    if (url) probePlaylist();
  }

  function updatePlaylistSelection() {
    const n = $$('#playlist-items input:checked').length;
    $('#playlist-queue').textContent = t('playlist.queue', { n });
    $('#playlist-queue').disabled = !n;
  }

  function filterPlaylist() {
    const query = $('#playlist-search').value.trim().toLocaleLowerCase(state.lang);
    let matches = 0;
    for (const row of $$('#playlist-items label')) {
      row.hidden = !row.textContent.toLocaleLowerCase(state.lang).includes(query);
      if (!row.hidden) matches++;
    }
    $('#playlist-items').hidden = !matches;
    $('#playlist-status').textContent = matches ? '' : t('playlist.none');
  }

  async function probePlaylist() {
    const url = $('#playlist-url').value.trim();
    const status = $('#playlist-status');
    if (!isValidHttpUrlStrict(url)) {
      status.textContent = t('toast.invalidUrl');
      return;
    }
    failedPlaylistUrl = null;
    resetPlaylist();
    const controller = new AbortController();
    playlistProbe = controller;
    $('#playlist-fetch').disabled = true;
    status.textContent = t('playlist.loading');
    try {
      const data = await apiFetch('/api/media/playlist/probe', {
        method: 'POST', body: JSON.stringify({ url }), signal: controller.signal
      });
      if (controller.signal.aborted) return;
      const playlist = data.playlist || data;
      const items = playlist.entries || playlist.items || [];
      const seen = new Set();
      const rows = document.createDocumentFragment();
      for (const item of items) {
        const link = item?.webpage_url || item?.url;
        if (!isValidHttpUrlStrict(link) || seen.has(link)) continue;
        seen.add(link);
        const row = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = true;
        input.value = link;
        const title = document.createElement('span');
        title.textContent = item.title || link;
        const badge = document.createElement('span');
        badge.className = 'meta-badge tabular';
        const duration = Number(item.duration ?? item.durationSeconds);
        badge.textContent = duration > 0 ? formatDuration(duration) : '--:--';
        row.append(input, title, badge);
        rows.append(row);
      }
      if (!seen.size) {
        status.textContent = t('playlist.empty');
        return;
      }
      status.textContent = '';
      $('#playlist-name').textContent = playlist.title || extractHost(url);
      $('#playlist-count').textContent = t(playlist.limitReached ? 'playlist.limit' : 'playlist.count', { n: seen.size });
      $('#playlist-items').replaceChildren(rows);
      $('#playlist-results').classList.remove('hidden');
      updatePlaylistSelection();
      $('#playlist-search').focus();
    } catch (err) {
      if (!controller.signal.aborted) status.textContent = t('playlist.error', { err: err.message });
    } finally {
      if (playlistProbe === controller) {
        playlistProbe = null;
        $('#playlist-fetch').disabled = false;
      }
    }
  }

  async function queuePlaylist() {
    const selected = $$('#playlist-items input:checked');
    if (playlistBusy || !selected.length) return;
    playlistBusy = true;
    const sourceUrl = failedPlaylistUrl || $('#playlist-url').value.trim();
    const quality = $('#playlist-quality').value || 'best';
    const audioOnly = quality === 'audio-mp3' || quality === 'audio-m4a';
    const subtitleLangs = audioOnly ? [] : selectedSubtitles();
    const subtitles = subtitleLangs.length
      ? { subtitleLangs, embedSubtitles: $('#add-embed-subs').checked }
      : {};
    const button = $('#playlist-queue');
    const controls = $$('#modal-playlist input, #modal-playlist select, #modal-playlist .modal-body button');
    controls.forEach(el => { el.disabled = true; });
    let failed = 0;
    let error = '';
    try {
      // The batch fast path skips media options. Keep quality on each request.
      for (const [index, input] of selected.entries()) {
        button.textContent = t('playlist.progress', { n: index + 1, total: selected.length });
        try {
          const res = await apiFetch('/api/downloads', {
            method: 'POST',
            body: JSON.stringify({
              url: input.value, title: input.nextElementSibling.textContent, isMedia: true,
              quality, audioOnly, ...subtitles, autoStart: true, source: 'ui'
            })
          });
          input.checked = false;
          if (res.download) upsertDownload(res.download);
        } catch (err) {
          failed++;
          error = err.message;
        }
      }
      renderAll();
      failedPlaylistUrl = failed ? sourceUrl : null;
      if (failed) {
        const message = t('playlist.partial', { n: failed, err: error });
        $('#playlist-status').textContent = message;
        showToast(message, 'error');
      } else {
        closeModal('modal-playlist');
        showToast(t('toast.batchQueued', { count: selected.length }), 'success');
      }
    } finally {
      playlistBusy = false;
      controls.forEach(el => { el.disabled = false; });
      updatePlaylistSelection();
    }
  }

  function bindMediaOptions() {
    for (const id of ['#add-sub-tr', '#add-sub-en']) {
      $(id).addEventListener('change', () => {
        const embed = $('#add-embed-subs');
        embed.disabled = !selectedSubtitles().length;
        if (embed.disabled) embed.checked = false;
      });
    }
    $('#btn-load-playlist').addEventListener('click', () => openPlaylist($('#add-url-input').value.trim()));
    $('#playlist-form').addEventListener('submit', event => {
      event.preventDefault();
      if (!playlistBusy) probePlaylist();
    });
    $('#playlist-url').addEventListener('input', () => { if (!failedPlaylistUrl) resetPlaylist(); });
    $('#playlist-search').addEventListener('input', filterPlaylist);
    $('#playlist-items').addEventListener('change', updatePlaylistSelection);
    for (const action of ['all', 'clear']) {
      $('#playlist-' + action).addEventListener('click', () => {
        for (const input of $$('#playlist-items label:not([hidden]) input')) input.checked = action === 'all';
        updatePlaylistSelection();
      });
    }
    $('#playlist-queue').addEventListener('click', queuePlaylist);
  }

  const MAX_BATCH_ITEMS = 500;

  function createBatchRequestId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `batch_${crypto.randomUUID()}`;
    }
    return `batch_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }

  function resetBatchRequestId() {
    state.batchRequestId = createBatchRequestId();
  }

  function expandWildcardPatternClient(pattern, maxBudget = MAX_BATCH_ITEMS) {
    const trimmed = String(pattern || '').trim();
    if (!trimmed) return { expanded: [], truncated: false, totalEstimate: 0 };
    const results = [];
    let truncated = false;

    const expandRec = (current) => {
      if (results.length >= maxBudget) {
        truncated = true;
        return;
      }
      const numMatch = current.match(/\[(\d+)-(\d+)\]/);
      if (numMatch) {
        const startStr = numMatch[1];
        const endStr = numMatch[2];
        const start = parseInt(startStr, 10);
        const end = parseInt(endStr, 10);
        const width = Math.max(startStr.length, endStr.length);
        const step = start <= end ? 1 : -1;
        const count = Math.abs(end - start) + 1;
        const matchWidth = startStr.length > 1 && startStr.startsWith('0') ? startStr.length : (endStr.length > 1 && endStr.startsWith('0') ? width : startStr.length);
        for (let i = 0; i < count; i++) {
          if (results.length >= maxBudget) {
            truncated = true;
            return;
          }
          const numVal = start + i * step;
          const valStr = matchWidth > 1 ? String(numVal).padStart(matchWidth, '0') : String(numVal);
          expandRec(current.replace(numMatch[0], valStr));
        }
        return;
      }

      const alphaMatch = current.match(/\[([a-zA-Z])-([a-zA-Z])\]/);
      if (alphaMatch) {
        const startCode = alphaMatch[1].charCodeAt(0);
        const endCode = alphaMatch[2].charCodeAt(0);
        const step = startCode <= endCode ? 1 : -1;
        const count = Math.abs(endCode - startCode) + 1;
        for (let i = 0; i < count; i++) {
          if (results.length >= maxBudget) {
            truncated = true;
            return;
          }
          const ch = String.fromCharCode(startCode + i * step);
          expandRec(current.replace(alphaMatch[0], ch));
        }
        return;
      }

      results.push(current);
    };

    expandRec(trimmed);
    return { expanded: results, truncated, totalEstimate: results.length };
  }

  function isValidHttpUrlStrict(raw) {
    try {
      const u = new URL(String(raw || '').trim());
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }

  function collectBatchPreviewClient({ urls = [], pattern = '' } = {}) {
    const candidates = [];
    let truncated = false;
    if (pattern) {
      const res = expandWildcardPatternClient(pattern, MAX_BATCH_ITEMS);
      candidates.push(...res.expanded);
      if (res.truncated) truncated = true;
    }
    if (Array.isArray(urls)) {
      for (const rawLine of urls) {
        const line = String(rawLine || '').trim();
        if (!line) continue;
        const res = expandWildcardPatternClient(line, Math.max(1, MAX_BATCH_ITEMS - candidates.length + 1));
        candidates.push(...res.expanded);
        if (res.truncated || candidates.length > MAX_BATCH_ITEMS) {
          truncated = true;
          break;
        }
      }
    }
    const seen = new Set();
    const valid = [];
    const invalidItems = [];
    for (const item of candidates) {
      const clean = String(item || '').trim();
      if (!clean) continue;
      if (!isValidHttpUrlStrict(clean)) {
        invalidItems.push(clean);
        continue;
      }
      if (valid.length >= MAX_BATCH_ITEMS) {
        truncated = true;
        continue;
      }
      if (!seen.has(clean)) {
        seen.add(clean);
        valid.push(clean);
      }
    }
    return { urls: valid, invalidItems, validCount: valid.length, truncated, maxItems: MAX_BATCH_ITEMS };
  }

  function extractLinksLocally(rawText) {
    const matches = String(rawText || '').match(/https?:\/\/[^\s"'<>()]+/gi) || [];
    const seen = new Set();
    const out = [];
    for (const raw of matches) {
      const clean = raw.replace(/[.,;!?]+$/, '');
      if (!isValidHttpUrlStrict(clean) || seen.has(clean)) continue;
      seen.add(clean);
      let filename = 'file';
      let ext = '';
      let domain = '';
      try {
        const u = new URL(clean);
        domain = u.hostname;
        const tail = u.pathname.split('/').filter(Boolean).pop() || '';
        filename = tail || u.hostname;
        const dot = tail.lastIndexOf('.');
        if (dot > 0) ext = tail.slice(dot + 1).toLowerCase();
      } catch {}
      const cat = guessCategoryByExt(ext, clean);
      out.push({ url: clean, filename, extension: ext, category: cat, domain });
    }
    return out;
  }

  function categoryList() {
    return state.settings.categories?.length ? state.settings.categories : DEFAULT_CATEGORIES_CONFIG;
  }

  function categoryKey(cat) {
    return String(cat.id || cat.folder).toLowerCase();
  }

  function matchCategory(ext, list, url = '') {
    const key = String(ext).toLowerCase().replace(/^\./, '');
    let host = '';
    try { if (url) host = new URL(url).hostname.toLowerCase(); } catch {}
    for (const rule of state.settings.customCategoryRules || []) {
      if (!rule || rule.enabled === false) continue;
      const domain = String(rule.domainPattern || rule.hostPattern || rule.domain || rule.host || '').toLowerCase();
      const pattern = rule.extensionPattern || rule.extensions || rule.extPattern || rule.ext;
      if (!domain && !pattern) continue;
      if (domain && (!host || !(domain === '*' || host === domain || (domain.startsWith('*.') && host.endsWith(domain.slice(1)))))) continue;
      const exts = String(pattern || '*').toLowerCase().split(/[,;|\s]+/).map(x => x.replace(/^\*?\./, ''));
      if (!exts.includes('*') && !exts.includes(key)) continue;
      const ref = String(rule.category || rule.categoryId || rule.folder || rule.targetFolder || '').toLowerCase();
      const target = list.find(c => categoryKey(c) === ref || c.folder.toLowerCase() === ref);
      if (target && target.enabled !== false) return { ...target, folder: rule.folder || rule.targetFolder || target.folder };
    }
    return list.find(c => categoryKey(c) !== 'other' && c.enabled !== false &&
      c.extensions?.some(x => String(x).toLowerCase().replace(/^\./, '') === key))
      || list.find(c => categoryKey(c) === 'other') || { id: 'other', folder: 'Other' };
  }

  function guessCategoryByExt(ext, url = '') {
    return matchCategory(ext, categoryList(), url).folder;
  }

  function renderGrabberLinks() {
    const listEl = $('#grabber-links-list');
    const countEl = $('#grabber-selected-count');
    if (!listEl) return;
    const catFilter = $('#grabber-cat-filter')?.value || 'all';
    const q = ($('#grabber-search-input')?.value || '').trim().toLowerCase();

    const filtered = state.grabbedLinks.filter((item) => {
      if (catFilter !== 'all' && String(item.category || 'Other').toLowerCase() !== catFilter.toLowerCase()) {
        return false;
      }
      if (q) {
        const hay = `${item.filename || ''} ${item.url || ''} ${item.domain || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const visibleSelected = filtered.filter((it) => state.grabberSelectedUrls.has(it.url)).length;
    if (countEl) countEl.textContent = String(visibleSelected);
    const selectAllEl = $('#grabber-select-all');
    if (selectAllEl) {
      selectAllEl.checked = filtered.length > 0 && visibleSelected === filtered.length;
      selectAllEl.indeterminate = visibleSelected > 0 && visibleSelected < filtered.length;
    }

    if (state.grabbedLinks.length === 0) {
      listEl.textContent = t('grabber.emptyHint');
      return;
    }
    if (filtered.length === 0) {
      listEl.textContent = t('grabber.noMatches');
      return;
    }

    listEl.innerHTML = filtered.map((item) => {
      const checked = state.grabberSelectedUrls.has(item.url);
      const catMeta = getCategoryMeta(item.category);
      return `
        <label class="grabber-item">
          <input type="checkbox" class="grabber-item-cb" data-grab-url="${escapeHtml(item.url)}" ${checked ? 'checked' : ''} />
          <span class="fmt-badge" style="background:${catMeta.color}1a; border-color:${catMeta.color}40; color:${catMeta.color}">${escapeHtml((item.extension || catMeta.folder).toUpperCase().slice(0, 4))}</span>
          <div class="grabber-item-meta">
            <span class="grabber-item-name">${escapeHtml(item.filename || item.url)}</span>
            <span class="grabber-item-url">${escapeHtml(item.url)}</span>
          </div>
        </label>
      `;
    }).join('');
  }

  async function handleGrabLinks() {
    const raw = $('#grabber-source-text')?.value || '';
    if (!raw.trim()) {
      state.grabbedLinks = [];
      state.grabberSelectedUrls.clear();
      renderGrabberLinks();
      return;
    }
    try {
      const res = await apiFetch('/api/links/grab', {
        method: 'POST',
        body: JSON.stringify({ text: raw, html: raw })
      });
      state.grabbedLinks = Array.isArray(res.links) ? res.links : extractLinksLocally(raw);
    } catch {
      state.grabbedLinks = extractLinksLocally(raw);
    }
    state.grabberSelectedUrls = new Set(state.grabbedLinks.map((l) => l.url));
    renderGrabberLinks();
  }

  async function submitBatchDownload() {
    const activeTab = $('.tab-btn.active[data-batch-tab]')?.dataset.batchTab || 'urls';
    const category = $('#batch-category-select').value || undefined;
    const connections = Number($('#batch-connections-input').value || 8);
    if (!state.batchRequestId) resetBatchRequestId();

    let body;
    if (activeTab === 'urls') {
      const lines = $('#batch-urls-text').value
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const preview = collectBatchPreviewClient({ urls: lines });
      if (!preview.urls.length) {
        showToast(t('toast.batchNeedUrl'), 'error');
        return;
      }
      body = { urls: lines, category, connections, batchRequestId: state.batchRequestId, autoStart: true };
    } else if (activeTab === 'pattern') {
      const pattern = $('#batch-pattern-input').value.trim();
      const preview = collectBatchPreviewClient({ pattern });
      if (!preview.urls.length) {
        showToast(t('toast.batchBadPattern'), 'error');
        return;
      }
      body = { urls: preview.urls, pattern, category, connections, batchRequestId: state.batchRequestId, autoStart: true };
    } else {
      const catFilter = $('#grabber-cat-filter')?.value || 'all';
      const q = ($('#grabber-search-input')?.value || '').trim().toLowerCase();
      const urls = state.grabbedLinks
        .filter((it) => {
          if (!state.grabberSelectedUrls.has(it.url)) return false;
          if (catFilter !== 'all' && String(it.category || 'Other').toLowerCase() !== catFilter.toLowerCase()) return false;
          if (q && !`${it.filename || ''} ${it.url || ''} ${it.domain || ''}`.toLowerCase().includes(q)) return false;
          return true;
        })
        .map((it) => it.url);
      if (!urls.length) {
        showToast(t('grabber.needSelect'), 'error');
        return;
      }
      body = { urls, category, connections, batchRequestId: state.batchRequestId, autoStart: true };
    }

    const submitBtn = $('#btn-submit-batch');
    if (submitBtn) submitBtn.disabled = true;

    try {
      const res = await apiFetch('/api/downloads/batch', {
        method: 'POST',
        body: JSON.stringify(body)
      });
      resetBatchRequestId();
      $('#batch-urls-text').value = '';
      $('#batch-pattern-input').value = '';
      if ($('#batch-urls-preview-info')) $('#batch-urls-preview-info').textContent = '';
      if ($('#pattern-invalid-info')) $('#pattern-invalid-info').classList.add('hidden');
      $('#pattern-count').textContent = '0';
      $('#pattern-preview-list').textContent = t('batchModal.patternHint');
      closeModal('modal-batch');
      if (Array.isArray(res.downloads)) {
        res.downloads.forEach(upsertDownload);
        renderAll();
      }
      if (res.deduplicated) {
        showToast(t('toast.batchDeduplicated', { count: res.count || 0 }), 'info');
      } else {
        showToast(t('toast.batchQueued', { count: res.count ?? 0 }), 'success');
      }
    } catch (err) {
      showToast(t('toast.batchErr', { err: err.message }), 'error');
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  // ---------- Task Action Handlers ----------

  async function runTaskAction(id, action, body = null) {
    try {
      const res = await apiFetch(`/api/downloads/${encodeURIComponent(id)}/${action}`, {
        method: 'POST',
        body: body ? JSON.stringify(body) : undefined
      });
      if (res.download) {
        upsertDownload(res.download);
        renderAll();
      }
      if (action === 'open-folder') showToast(t('toast.openFolder'), 'info');
      else if (action === 'open-file') showToast(t('toast.openFile'), 'info');
      else if (action === 'cancel') showToast(t('toast.canceled'), 'info');
      else if (action === 'retry') showToast(t('toast.retrying'), 'info');
      return res;
    } catch (err) {
      showToast(t('toast.actionFail', { err: err.message }), 'error');
      return null;
    }
  }

  async function handleExtractArchive(id) {
    try {
      const res = await apiFetch(`/api/downloads/${encodeURIComponent(id)}/extract`, { method: 'POST' });
      if (res.download) {
        upsertDownload(res.download);
        renderAll();
      }
      showToast(t('toast.extracted', { path: res.destDir || '' }), 'success', 4200);
    } catch (err) {
      showToast(t('toast.extractFail', { err: err.message }), 'error');
    }
  }

  function clearShareTimer() {
    if (state.shareTimer) {
      clearInterval(state.shareTimer);
      state.shareTimer = null;
    }
  }

  async function openShareModal(task) {
    if (!task || task.status !== 'completed') return;
    try {
      const res = await apiFetch(`/api/downloads/${encodeURIComponent(task.id)}/share`, { method: 'POST' });
      clearShareTimer();
      state.activeShareId = task.id;
      $('#share-filename').textContent = task.filename || t('common.file');
      $('#share-filesize').textContent = task.totalBytes ? formatBytes(task.totalBytes) : '';
      $('#share-qr-wrap').innerHTML = encodeQrSvg(res.shareUrl);
      $('#share-url-code').textContent = res.shareUrl;
      $('#btn-stop-share').disabled = false;

      const expiresAt = Number(res.expiresAt || (Date.now() + 600000));
      const updateCountdown = () => {
        const remSec = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
        if (remSec <= 0) {
          clearShareTimer();
          $('#share-countdown').textContent = t('share.expired');
          return;
        }
        const mins = Math.floor(remSec / 60);
        const secs = remSec % 60;
        $('#share-countdown').textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
      };
      updateCountdown();
      state.shareTimer = setInterval(updateCountdown, 1000);
      openModal('modal-share');
    } catch (err) {
      showToast(t('share.failed', { err: err.message }), 'error');
    }
  }

  async function stopActiveShare() {
    const id = state.activeShareId;
    clearShareTimer();
    state.activeShareId = null;
    closeModal('modal-share');
    if (!id) return;
    try {
      await apiFetch(`/api/downloads/${encodeURIComponent(id)}/share`, { method: 'DELETE' });
      showToast(t('share.stopped'), 'info');
    } catch {
      // ignore if already expired
    }
  }

  const handledLinks = new Set();
  let clipboardRequest = 0;

  function readClipboardPreference() {
    try { return localStorage.getItem('clipboardMonitorEnabled') === 'true'; }
    catch { return false; }
  }

  function hideClipboard() {
    state.pendingClipboardUrl = '';
    $('#clipboard-banner').classList.add('hidden');
    $('#clipboard-url-text').textContent = '';
    $('#clipboard-url-text').title = '';
  }

  function setClipboardMonitor(enabled) {
    state.clipboardMonitorEnabled = enabled;
    $('#set-clipboard-monitor').checked = enabled;
    clipboardRequest++;
    if (!enabled) hideClipboard();
    try { localStorage.setItem('clipboardMonitorEnabled', String(enabled)); }
    catch { showToast(t('clip.storage'), 'error'); }
  }

  async function checkClipboardForUrl() {
    if (!state.clipboardMonitorEnabled) return;
    const request = ++clipboardRequest;
    try {
      if (!navigator.clipboard?.readText) return;
      const text = await navigator.clipboard.readText();
      if (request !== clipboardRequest || !state.clipboardMonitorEnabled) return;
      hideClipboard();
      const url = text.trim();
      if (!/^https?:\/\/[^\s]+$/i.test(url)) return;
      const parsed = new URL(url);
      if (!parsed.hostname || parsed.username || parsed.password || handledLinks.has(url)) return;
      if (state.downloads.some(d => d.url === url || d.url === parsed.href)) return;
      state.pendingClipboardUrl = url;
      $('#clipboard-url-text').textContent = url;
      $('#clipboard-url-text').title = url;
      $('#clipboard-banner').classList.remove('hidden');
    } catch {
      // Clipboard access can be denied by the browser or OS.
    }
  }

  async function handleOpenFile(task) {
    if (!task) return;
    const ext = String(task.extension || '').toLowerCase();
    if (EXECUTABLE_EXTS.has(ext)) {
      showConfirmDialog({
        title: t('confirm.execTitle'),
        message: t('confirm.execMsg', { cat: task.category, name: task.filename }),
        buttons: [
          { label: t('common.giveUp'), cls: 'btn-ghost', onClick: () => closeModal('modal-confirm') },
          {
            label: t('confirm.execRun'),
            cls: 'btn-primary-solid',
            onClick: async () => {
              closeModal('modal-confirm');
              await runTaskAction(task.id, 'open-file');
            }
          }
        ]
      });
      return;
    }
    await runTaskAction(task.id, 'open-file');
  }

  function handleDeletePrompt(ids) {
    const rawList = Array.isArray(ids) ? ids : [ids];
    const tasks = rawList
      .map((id) => state.downloads.find((d) => d.id === id))
      .filter(Boolean);
    if (!tasks.length) return;
    const idList = tasks.map((d) => d.id);
    const namesPreview = tasks
      .slice(0, 4)
      .map((d) => d.filename || d.mediaInfo?.title || t('table.untitled'))
      .join(', ');
    const moreSuffix = tasks.length > 4 ? ` (+${tasks.length - 4})` : '';
    const label = tasks.length === 1
      ? t('confirm.delSingle', { name: tasks[0].filename || tasks[0].mediaInfo?.title || t('table.untitled') })
      : `${t('confirm.delMulti', { count: tasks.length })} (${namesPreview}${moreSuffix})`;

    showConfirmDialog({
      title: t('confirm.delTitle'),
      message: t('confirm.delMsg', { label }),
      buttons: [
        { label: t('common.cancel'), cls: 'btn-ghost', onClick: () => closeModal('modal-confirm') },
        {
          label: t('confirm.delList'),
          cls: 'btn-secondary',
          onClick: async () => {
            closeModal('modal-confirm');
            await executeDelete(idList, false);
          }
        },
        {
          label: t('confirm.delDisk'),
          cls: 'btn-danger',
          onClick: async () => {
            closeModal('modal-confirm');
            await executeDelete(idList, true);
          }
        }
      ]
    });
  }

  async function executeDelete(idList, deleteFile) {
    const deletedIds = [];
    const failedErrors = [];
    let diskFailedCount = 0;
    for (const id of idList) {
      try {
        const res = await apiFetch(`/api/downloads/${encodeURIComponent(id)}?deleteFile=${deleteFile}`, {
          method: 'DELETE'
        });
        if (!res || res.ok === false) {
          failedErrors.push(res?.error || 'Silinemedi');
          continue;
        }
        if (deleteFile && res.deletedFile === false) {
          diskFailedCount += 1;
        }
        state.downloads = state.downloads.filter((d) => d.id !== id);
        state.selectedIds.delete(id);
        if (state.activeDrawerId === id) state.activeDrawerId = null;
        deletedIds.push(id);
      } catch (err) {
        failedErrors.push(err.message);
      }
    }
    renderAll();

    if (deletedIds.length === 0 && failedErrors.length > 0) {
      showToast(t('toast.deleteFail', { err: failedErrors[0] }), 'error');
      return;
    }
    if (deletedIds.length > 0 && failedErrors.length > 0) {
      showToast(t('toast.deletedPartial', { ok: deletedIds.length, fail: failedErrors.length }), 'error', 4200);
      return;
    }
    if (deletedIds.length > 0) {
      if (deleteFile && diskFailedCount > 0) {
        showToast(t('toast.deletedDiskPartial', { count: diskFailedCount }), 'info', 4200);
        return;
      }
      if (deletedIds.length === 1) {
        showToast(deleteFile ? t('toast.deletedDisk') : t('toast.removedList'), 'info');
      } else {
        showToast(
          deleteFile
            ? t('toast.deletedCount', { count: deletedIds.length })
            : t('toast.removedCount', { count: deletedIds.length }),
          'info'
        );
      }
    }
  }

  function handleRefreshUrlModal(task) {
    if (!task) return;
    showConfirmDialog({
      title: t('confirm.refreshTitle'),
      message: t('confirm.refreshMsg', { name: task.filename }),
      showUrlInput: true,
      initialUrl: task.url || '',
      buttons: [
        { label: t('common.giveUp'), cls: 'btn-ghost', onClick: () => closeModal('modal-confirm') },
        {
          label: t('confirm.refreshBtn'),
          cls: 'btn-primary-solid',
          onClick: async () => {
            const newUrl = $('#confirm-url-input').value.trim();
            if (!/^https?:\/\//i.test(newUrl)) {
              showToast(t('toast.invalidUrl'), 'error');
              return;
            }
            try {
              const res = await apiFetch(`/api/tasks/${encodeURIComponent(task.id)}/refresh-url`, {
                method: 'POST',
                body: JSON.stringify({ newUrl })
              });
              closeModal('modal-confirm');
              if (res.download) {
                upsertDownload(res.download);
                renderAll();
              }
              if (res.objectChanged || res.resetProgress) {
                showToast(t('toast.urlRefreshedReset'), 'info', 4200);
              } else {
                showToast(t('toast.urlRefreshed'), 'success');
              }
            } catch (err) {
              showToast(t('toast.actionFail', { err: err.message }), 'error');
            }
          }
        }
      ]
    });
  }

  async function updateTaskPriority(id, priority) {
    try {
      const res = await apiFetch(`/api/tasks/${encodeURIComponent(id)}/priority`, {
        method: 'POST',
        body: JSON.stringify({ priority })
      });
      if (res.download) {
        upsertDownload(res.download);
        renderAll();
      }
      showToast(t('toast.priorityUpdated'), 'info', 1800);
    } catch (err) {
      showToast(t('toast.actionFail', { err: err.message }), 'error');
    }
  }

  async function reorderTaskQueue(id, direction) {
    try {
      const res = await apiFetch(`/api/tasks/${encodeURIComponent(id)}/reorder`, {
        method: 'POST',
        body: JSON.stringify({ direction })
      });
      if (res.download) {
        upsertDownload(res.download);
      }
      await refreshAll();
      showToast(t('toast.reordered'), 'info', 1600);
    } catch (err) {
      showToast(t('toast.actionFail', { err: err.message }), 'error');
    }
  }

  function showConfirmDialog({ title, message, showUrlInput = false, initialUrl = '', buttons = [] }) {
    $('#confirm-title').textContent = title;
    $('#confirm-message').textContent = message;
    const inputWrap = $('#confirm-input-wrap');
    const urlInput = $('#confirm-url-input');
    inputWrap.classList.toggle('hidden', !showUrlInput);
    urlInput.value = initialUrl;

    const footer = $('#confirm-footer');
    footer.innerHTML = '';
    buttons.forEach((b) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btn ${b.cls}`;
      btn.textContent = b.label;
      btn.addEventListener('click', b.onClick);
      footer.appendChild(btn);
    });

    openModal('modal-confirm');
  }

  const DEFAULT_CATEGORIES_CONFIG = [
    { id: 'video', folder: 'Video', enabled: true, extensions: ['mp4', 'mkv', 'webm', 'avi', 'mov', 'flv', 'm4v', 'wmv', 'ts', 'm3u8'] },
    { id: 'compressed', folder: 'Compressed', enabled: true, extensions: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'cab'] },
    { id: 'programs', folder: 'Programs', enabled: true, extensions: ['exe', 'msi', 'msix', 'dmg', 'pkg', 'deb', 'rpm', 'appimage', 'apk', 'bat'] },
    { id: 'documents', folder: 'Documents', enabled: true, extensions: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'csv', 'epub', 'json'] },
    { id: 'music', folder: 'Music', enabled: true, extensions: ['mp3', 'flac', 'wav', 'aac', 'ogg', 'm4a', 'opus', 'wma'] },
    { id: 'images', folder: 'Images', enabled: true, extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif'] },
    { id: 'other', folder: 'Other', enabled: true, extensions: [] }
  ];

  function renderCategorySettings(categoriesInput = null) {
    const list = $('#settings-categories-list');
    if (!list) return;
    const rawList = Array.isArray(categoriesInput) && categoriesInput.length
      ? categoriesInput
      : (Array.isArray(state.settings.categories) && state.settings.categories.length ? state.settings.categories : DEFAULT_CATEGORIES_CONFIG);

    const byId = new Map(rawList.map((c) => [String(c.id || c.folder || '').toLowerCase(), c]));
    list.innerHTML = DEFAULT_CATEGORIES_CONFIG.map((def) => {
      const item = byId.get(def.id) || def;
      const meta = getCategoryMeta(def.id);
      const enabled = item.enabled !== false;
      const folder = item.folder || def.folder;
      const isOther = def.id === 'other';
      const exts = Array.isArray(item.extensions) ? item.extensions.join(', ') : String(item.extensions || '');
      return `
        <div class="cat-setting-row ${enabled ? '' : 'disabled-cat'}" data-cat-id="${escapeHtml(def.id)}">
          <label class="switch">
            <input type="checkbox" class="cat-enabled-input" ${enabled ? 'checked' : ''} />
            <span class="slider"></span>
          </label>
          <div class="cat-setting-name">
            <span class="cat-dot" style="background:${meta.color}"></span>
            <span>${escapeHtml(meta.label)}</span>
          </div>
          <input type="text" class="cat-folder-input" value="${escapeHtml(folder)}" ${isOther ? '' : ''} />
          <input type="text" class="cat-exts-input" value="${escapeHtml(isOther ? '' : exts)}" ${isOther ? `disabled placeholder="${escapeHtml(t('settings.categoriesAllOthers'))}"` : 'placeholder="mp4, mkv, ..."' } />
        </div>
      `;
    }).join('');
  }

  function renderCustomCategoryRules(rulesInput = null) {
    const list = $('#settings-custom-rules-list');
    if (!list) return;
    const rules = Array.isArray(rulesInput) ? rulesInput : [];
    if (!rules.length) {
      list.innerHTML = '';
      return;
    }
    list.innerHTML = rules.map((r, idx) => {
      const enabled = r.enabled !== false;
      const folder = r.folder === r.category ? '' : (r.folder || '');
      const catOptions = categoryList().map((c) => {
        const selected = [c.folder.toLowerCase(), categoryKey(c)].includes(String(r.category || 'Other').toLowerCase()) ? 'selected' : '';
        return `<option value="${escapeHtml(c.folder)}" ${selected}>${escapeHtml(c.folder)}</option>`;
      }).join('');
      return `
        <div class="custom-rule-row" data-rule-id="${escapeHtml(r.id || `rule_${idx}`)}">
          <label class="switch">
            <input type="checkbox" class="rule-enabled-input" ${enabled ? 'checked' : ''} />
            <span class="slider"></span>
          </label>
          <input type="text" class="rule-domain-input" value="${escapeHtml(r.domainPattern || r.pattern || '')}" placeholder="${escapeHtml(t('settings.ruleDomainPlaceholder'))}" />
          <input type="text" class="rule-ext-input" value="${escapeHtml(Array.isArray(r.extensions) ? r.extensions.join(', ') : (r.extensionPattern || ''))}" placeholder="${escapeHtml(t('settings.ruleExtPlaceholder'))}" />
          <select class="rule-category-select">${catOptions}</select>
          <input type="text" class="rule-folder-input" aria-label="${escapeHtml(t('settings.ruleFolder'))}" placeholder="${escapeHtml(t('settings.ruleFolder'))} (ISOs/Linux)" value="${escapeHtml(folder)}" />
          <input type="text" class="rule-tag-input" value="${escapeHtml(r.tag || '')}" placeholder="${escapeHtml(t('settings.ruleTagPlaceholder'))}" />
          <button type="button" class="row-btn danger rule-delete-btn" title="${escapeHtml(t('act.delete'))}">${iconSvg('trash', 12)}</button>
        </div>
      `;
    }).join('');
  }

  function appendBlankCustomRuleRow() {
    const list = $('#settings-custom-rules-list');
    if (!list) return;
    const current = collectCustomRulesFromDom();
    if (!current) return;
    current.push({
      id: `rule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      enabled: true,
      domainPattern: '',
      extensionPattern: '',
      category: 'Other',
      tag: ''
    });
    renderCustomCategoryRules(current);
  }

  function collectCustomRulesFromDom() {
    const rows = Array.from($$('#settings-custom-rules-list .custom-rule-row') || []);
    for (const row of rows) {
      const input = row.querySelector('.rule-folder-input');
      if (input?.value?.trim() && !sanitizeCustomRuleFolder(input.value)) {
        switchSettingsTab('categories');
        input.focus();
        showToast(t('settings.ruleFolderError'), 'error');
        return null;
      }
    }
    return rows.map((row, idx) => {
      const id = row.dataset.ruleId || `rule_${idx}`;
      const enabled = row.querySelector('.rule-enabled-input')?.checked !== false;
      const domainPattern = row.querySelector('.rule-domain-input')?.value?.trim() || '';
      const extensionPattern = row.querySelector('.rule-ext-input')?.value?.trim() || '';
      const category = row.querySelector('.rule-category-select')?.value || 'Other';
      const tag = row.querySelector('.rule-tag-input')?.value?.trim() || '';
      const folder = sanitizeCustomRuleFolder(row.querySelector('.rule-folder-input')?.value || '') || category;
      return { id, enabled, domainPattern, extensionPattern, category, folder, tag };
    }).filter((r) => r.domainPattern || r.extensionPattern);
  }

  function isTimeInScheduleWindow(startStr, endStr) {
    const parseHm = (raw) => {
      const m = String(raw || '').match(/^(\d{1,2}):(\d{2})$/);
      if (!m) return null;
      const h = Number(m[1]);
      const min = Number(m[2]);
      if (h < 0 || h > 23 || min < 0 || min > 59) return null;
      return h * 60 + min;
    };
    const start = parseHm(startStr);
    const end = parseHm(endStr);
    if (start === null || end === null || start === end) return true;
    const d = new Date();
    const cur = d.getHours() * 60 + d.getMinutes();
    if (start < end) return cur >= start && cur < end;
    return cur >= start || cur < end;
  }

  function updateSchedulerStatusBadge() {
    const badge = $('#set-scheduler-status-badge');
    if (!badge) return;
    const enabled = Boolean($('#set-scheduler-enabled')?.checked);
    if (!enabled) {
      badge.classList.add('hidden');
      return;
    }
    const startVal = $('#set-scheduler-start')?.value || '01:00';
    const endVal = $('#set-scheduler-end')?.value || '08:00';
    const inWin = isTimeInScheduleWindow(startVal, endVal);
    badge.classList.remove('hidden');
    badge.textContent = inWin ? t('settings.schedulerInWindow') : t('settings.schedulerOutsideWindow');
    badge.style.color = inWin ? 'var(--status-success)' : 'var(--status-warning)';
  }

  let domainDraft = [];

  function renderDomainRules(updatedIndex) {
    const list = $('#domain-list');
    const existing = list.children?.[updatedIndex];
    if (!existing) list.textContent = '';
    domainDraft.forEach((rule, index) => {
      if (existing && index !== updatedIndex) return;
      const row = existing || document.createElement('div');
      row.className = 'domain-row';
      const label = document.createElement('label');
      const toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.checked = rule.enabled;
      toggle.setAttribute('aria-label', t('domain.toggle', { host: rule.host }));
      toggle.onchange = () => { rule.enabled = toggle.checked; };
      label.append(toggle, rule.host);
      const count = document.createElement('span');
      count.textContent = t('domain.count', { n: rule.maxConnections });
      const speed = document.createElement('span');
      speed.textContent = rule.speedLimitKBps ? t('domain.rate', { n: rule.speedLimitKBps }) : t('domain.unlimited');
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn btn-xs btn-ghost';
      remove.textContent = t('domain.delete');
      remove.onclick = () => {
        domainDraft.splice(index, 1);
        renderDomainRules();
      };
      row.textContent = '';
      row.append(label, count, speed, remove);
      if (!existing) list.append(row);
    });
  }

  function addDomainRule() {
    const host = $('#domain-host');
    const rules = normalizeDomainRules([{
      host: host.value, maxConnections: $('#domain-connections').valueAsNumber,
      speedLimitKBps: $('#domain-speed').valueAsNumber, enabled: true
    }]);
    if (!rules) return showToast(t('domain.invalid'), 'error');
    const size = domainDraft.length;
    const index = upsertDomainRule(domainDraft, rules[0]);
    if (index < 0) return showToast(t('domain.full'), 'error');
    host.value = '';
    renderDomainRules(index);
    host.focus();
    if (index < size) {
      showToast(t('domain.duplicate'), 'success');
      const row = $('#domain-list').children?.[index];
      row?.scrollIntoView({ block: 'nearest' });
      row?.animate?.([
        { backgroundColor: 'var(--accent-primary-soft)' },
        { backgroundColor: 'transparent' }
      ], 1500);
    }
  }

  async function openSettingsModal(initialTab = 'general') {
    try {
      const [setRes, statusRes, pathsRes, pairRes] = await Promise.all([
        apiFetch('/api/settings').catch(() => null),
        apiFetch('/api/status').catch(() => apiFetch('/api/health').catch(() => null)),
        apiFetch('/api/paths').catch(() => null),
        fetchPairedClientsRaw().catch(() => null),
        ensureApiToken(false).catch(() => null)
      ]);
      if (setRes?.settings) state.settings = { ...state.settings, ...setRes.settings };
      if (statusRes) updateHealthState(statusRes);
      if (pairRes) applyPairedClientsPayload(pairRes);
      if (pathsRes?.paths) {
        state.paths = { ...state.paths, ...pathsRes.paths };
        renderExtensionPaths();
      }
    } catch {
      // use cached
    }

    const kbps = Number.isFinite(Number(state.settings.globalSpeedLimitKbps))
      ? Number(state.settings.globalSpeedLimitKbps)
      : Math.round((state.settings.speedLimitBps || 0) / 1024);

    $('#set-base-dir').value = state.settings.baseDownloadDir || state.paths.baseDownloadDir || '';
    $('#set-collision').value = state.settings.collisionPolicy || 'rename';
    $('#set-default-conn').value = String(state.settings.defaultConnections || 8);
    $('#set-max-concurrent').value = String(state.settings.maxConcurrentDownloads || 3);
    $('#set-speed-limit').value = String(kbps);
    $('#set-language').value = state.lang;
    if ($('#set-launch-startup')) $('#set-launch-startup').checked = state.settings.launchOnStartup !== false;
    $('#set-clipboard-monitor').checked = state.clipboardMonitorEnabled;
    const bandwidth = state.settings.bandwidthSchedule || {};
    $('#set-bandwidth-enabled').checked = !!bandwidth.enabled;
    $('#set-bandwidth-start').value = bandwidth.startHour ?? 0;
    $('#set-bandwidth-end').value = bandwidth.endHour ?? 8;
    $('#set-bandwidth-inside').value = bandwidth.insideSpeedLimitKBps ?? 0;
    $('#set-bandwidth-outside').value = bandwidth.outsideSpeedLimitKBps ?? 2048;
    $('#set-post-download-action').value = state.settings.postDownloadAction || 'none';
    $('#set-auto-extract').checked = Boolean(state.settings.autoExtractArchives);
    $('#set-sound-notify').checked = state.settings.soundOnComplete !== false;
    $('#set-desktop-notify').checked = state.settings.desktopNotify !== false;

    const sched = state.settings.scheduler || {};
    if ($('#set-scheduler-enabled')) $('#set-scheduler-enabled').checked = Boolean(sched.enabled);
    if ($('#set-scheduler-start')) $('#set-scheduler-start').value = sched.startTime || '01:00';
    if ($('#set-scheduler-end')) $('#set-scheduler-end').value = sched.endTime || '08:00';
    if ($('#set-scheduler-autostop')) $('#set-scheduler-autostop').checked = Boolean(sched.autoStopOutsideWindow);
    updateSchedulerStatusBadge();

    $('#set-proxy-url').value = state.settings.proxyUrl || '';
    domainDraft = (state.settings.domainRules || []).map(rule => ({ ...rule }));
    $('#domain-host').value = '';
    $('#domain-connections').value = '4';
    $('#domain-speed').value = '0';
    renderDomainRules();
    $('#set-connect-timeout').value = String(state.settings.connectTimeoutSec ?? 15);
    $('#set-max-retries').value = String(state.settings.maxRetries ?? 4);
    $('#set-user-agent').value = state.settings.userAgent || '';

    renderCategorySettings(state.settings.categories);
    renderCustomCategoryRules(state.settings.customCategoryRules);

    $('#set-auto-capture').checked = state.settings.autoCapture !== false;
    $('#settingConfirmBeforeDownload').checked = state.settings.confirmBeforeDownload !== false;
    if ($('#ext-pair-code-display')) $('#ext-pair-code-display').textContent = '-';
    renderExtensionPaths();
    renderExtensionStatusUI();

    $('#set-default-media-quality').value = state.settings.defaultMediaQuality || 'best';
    $('#set-default-sponsorblock').checked = Boolean(state.settings.defaultSponsorBlock);

    $('#media-ytdlp-info').textContent = state.health.ytDlpAvailable
      ? t('settings.ytdlpInstalled', { ver: state.health.ytDlpVersion || 'OK', path: state.health.engines?.ytDlpPath || 'bin/yt-dlp.exe' })
      : t('settings.ytdlpMissing');

    $('#media-ffmpeg-info').textContent = state.health.ffmpegAvailable
      ? t('settings.ffmpegInstalled', { path: state.health.engines?.ffmpegPath || 'bin/ffmpeg.exe' })
      : t('settings.ffmpegMissing');

    switchSettingsTab(initialTab);
    openModal('modal-settings');
  }

  function switchSettingsTab(tab) {
    $$('[data-settings-tab]').forEach((b) => b.classList.toggle('active', b.dataset.settingsTab === tab));
    ['general', 'automation', 'network', 'categories', 'extensions', 'media'].forEach((pane) => {
      const el = $(`#settings-pane-${pane}`);
      if (el) el.classList.toggle('hidden', pane !== tab);
    });
    const content = $('#modal-settings .settings-content');
    if (content) content.scrollTop = 0;
  }

  let pendingAction = null;
  let postActionRevision = 0;

  function restorePostAction(snapshot) {
    if (snapshot?.pendingAction) showPostAction(snapshot.pendingAction);
    else if (snapshot?.pendingAction === null) clearPostAction();
  }

  function clearPostAction() {
    postActionRevision++;
    clearInterval(pendingAction?.timer);
    pendingAction = null;
    $('#post-action-banner').classList.add('hidden');
  }

  function renderPostAction() {
    if (!pendingAction) return;
    const seconds = Math.ceil((pendingAction.deadline - Date.now()) / 1000);
    if (seconds <= 0) return clearPostAction();
    const message = t('post.' + pendingAction.action + 'Alert', { n: seconds });
    const label = $('#post-action-text');
    if (label.textContent !== message) label.textContent = message;
    const error = $('#post-action-error');
    const detail = pendingAction.failed ? t('post.failed') : '';
    if (error.textContent !== detail) error.textContent = detail;
    $('#btn-cancel-post-action').disabled = !!pendingAction.busy;
  }

  function showPostAction({ action, countdownSec = 30, token, deadline }, timestamp) {
    if (token && token === pendingAction?.token) return;
    clearPostAction();
    if (action === 'notify') return showToast(t('post.finished'), 'info');
    if (action !== 'sleep' && action !== 'shutdown') return;
    const now = Date.now();
    deadline ??= (Number.isFinite(timestamp) ? Math.min(timestamp, now) : now) + countdownSec * 1000;
    if (!Number.isFinite(deadline) || deadline <= now) return;
    pendingAction = { action, token, deadline, timer: setInterval(renderPostAction, 250) };
    $('#post-action-banner').classList.remove('hidden');
    renderPostAction();
  }

  async function cancelPostAction() {
    const current = pendingAction;
    if (!current || current.busy) return;
    current.busy = true;
    current.failed = false;
    renderPostAction();
    try {
      const result = await apiFetch('/api/system/post-action/cancel', {
        method: 'POST', body: JSON.stringify({ token: current.token })
      });
      if (result?.canceled === false) throw new Error(t('post.failed'));
      if (current === pendingAction) clearPostAction();
    } catch {
      if (current !== pendingAction) return;
      current.busy = false;
      current.failed = true;
      renderPostAction();
    }
  }

  const palette = { open: false, index: 0, matches: [], previous: null };

  function paletteCommands() {
    const click = id => () => $('#' + id).click();
    const commands = [
      ['palette.add', click('btn-add-url'), 'Ctrl N'],
      ['playlist.load', () => openPlaylist()],
      ['palette.batch', click('btn-batch-modal'), 'Ctrl B'],
      ['list.export', click('btn-export-list')],
      ['list.import', click('btn-import-list')],
      ['topbar.pauseAll', click('btn-pause-all')],
      ['topbar.resumeAll', click('btn-resume-all')],
      ['palette.clear', click('btn-clear-completed')],
      ['analytics.title', openAnalytics],
      ['palette.settings', click('btn-settings')],
      ['palette.scheduler', async () => {
        await openSettingsModal('automation');
        $('#bandwidth-schedule').scrollIntoView({ block: 'center' });
        $('#set-bandwidth-start').focus({ preventScroll: true });
      }],
      [state.clipboardMonitorEnabled ? 'palette.disable' : 'palette.enable',
        () => setClipboardMonitor(!state.clipboardMonitorEnabled)],
      ['palette.lang', click('btn-lang-toggle')]
    ].map(([key, run, hint]) => ({ label: t(key), run, hint }));
    for (const value of ['all', ...CATEGORIES.map(c => c.folder)]) {
      const name = t(value === 'all' ? 'filter.all' : 'cat.' + value);
      commands.push({
        label: t('palette.filter', { name }),
        run: () => $('.nav-item[data-filter-value="' + value + '"]').click()
      });
    }
    return commands;
  }

  function searchKey(text) {
    return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i');
  }

  function selectCommand(index) {
    const rows = $('#command-results').children;
    if (!rows.length) return;
    palette.index = (index + rows.length) % rows.length;
    for (const row of rows) row.setAttribute('aria-selected', String(row === rows[palette.index]));
    const selected = rows[palette.index];
    $('#command-search').setAttribute('aria-activedescendant', selected.id);
    selected.scrollIntoView({ block: 'nearest' });
  }

  function filterCommands() {
    const input = $('#command-search');
    const query = searchKey(input.value.trim());
    const direct = [], fuzzy = [];
    for (const command of paletteCommands()) {
      const key = searchKey(command.label);
      if (key.includes(query)) direct.push(command);
      else {
        let i = 0;
        for (const letter of key) if (letter === query[i]) i++;
        if (i === query.length) fuzzy.push(command);
      }
    }
    palette.matches = direct.concat(fuzzy);
    const list = $('#command-results');
    list.replaceChildren();
    if (!palette.matches.length) {
      input.removeAttribute('aria-activedescendant');
      list.textContent = t('palette.empty');
      return;
    }
    palette.matches.forEach(({ label, hint, run }, i) => {
      const row = document.createElement('div');
      row.id = 'command-option-' + i;
      row.setAttribute('role', 'option');
      row.textContent = label;
      if (hint) {
        const key = document.createElement('kbd');
        key.textContent = hint;
        row.append(key);
      }
      row.addEventListener('mousedown', e => e.preventDefault());
      row.addEventListener('click', () => { closePalette(); run(); });
      list.append(row);
    });
    selectCommand(0);
  }

  function closePalette() {
    palette.open = false;
    $('#command-palette').classList.add('hidden');
    palette.previous?.focus?.();
  }

  function togglePalette() {
    if (palette.open) return closePalette();
    if (state.authPromptOpen || $('.modal-backdrop:not(.hidden)')) return;
    palette.previous = document.activeElement;
    palette.open = true;
    $('#command-palette').classList.remove('hidden');
    $('#command-search').value = '';
    $('#command-search').focus();
    filterCommands();
  }

  function handlePaletteKey(e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (!e.repeat) togglePalette();
      return true;
    }
    if (!palette.open) return false;
    if (e.isComposing) return true;
    if (['Escape', 'ArrowDown', 'ArrowUp', 'Enter', 'Tab'].includes(e.key)) e.preventDefault();
    if (e.key === 'Escape') closePalette();
    if (e.key === 'ArrowDown') selectCommand(palette.index + 1);
    if (e.key === 'ArrowUp') selectCommand(palette.index - 1);
    if (e.key === 'Enter' && palette.matches.length) {
      const command = palette.matches[palette.index];
      closePalette();
      command.run();
    }
    return true;
  }

  function bindPalette() {
    if (/Mac/i.test(navigator.platform)) $('#command-hint').textContent = 'Cmd K';
    $('#btn-command-palette').addEventListener('click', togglePalette);
    $('#command-search').addEventListener('input', filterCommands);
    $('#command-palette').addEventListener('click', e => {
      if (e.target === e.currentTarget) closePalette();
      else if (palette.open) $('#command-search').focus();
    });
  }

  // ---------- Event Wiring ----------

  function validListUrl(value) {
    return typeof value === 'string' && /^https?:\/\/[^\s/\\?#][^\s\\]*$/i.test(value) &&
      isValidHttpUrlStrict(value);
  }

  function extractListUrls(text) {
    const matches = text.replace(/^[ \t]*#.*$/gm, '').match(/\bhttps?:\/\/[^\s<>"']+/gi) || [];
    const urls = matches.map(match => {
      let url = match.replace(/[.,;]+$/, '');
      if (url.endsWith(')') && !url.includes('(')) url = url.slice(0, -1);
      return url;
    });
    return [...new Set(urls.filter(validListUrl))];
  }

  function importListUrls(name, text) {
    if (/\.(txt|urls)$/i.test(name)) return extractListUrls(text);
    if (!/\.json$/i.test(name)) return [];
    const rows = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!Array.isArray(rows)) return [];
    return [...new Set(rows.map(row => typeof row?.url === 'string' ? row.url.trim() : '')
      .filter(validListUrl))];
  }

  function exportListRows(downloads) {
    const field = value => typeof value === 'string' ? value : '';
    const rows = [];
    for (const task of downloads) {
      if (!validListUrl(task.url)) continue;
      // Signed query strings, fragments and userinfo can all carry credentials.
      const parsed = new URL(task.url);
      // Skip explicitly credential-bearing paths instead of exporting a partial link.
      let path;
      try { path = decodeURIComponent(parsed.pathname); } catch { continue; }
      if (/(?:^|[/;?&])(?:(?:access[-_]?|refresh[-_]?)?token|api[-_]?key|auth(?:orization)?|cookie|signature|session(?:id)?)[=/:]/i.test(path) ||
          /\/eyJ[\w-]+\.[\w-]+\.[\w-]+(?:\/|$)/.test(path)) continue;
      const added = task.addedAt ?? task.createdAt;
      rows.push({
        url: parsed.origin + parsed.pathname,
        filename: field(task.filename),
        category: field(task.category),
        status: field(task.status),
        addedAt: typeof added === 'string' || Number.isFinite(added) ? added : null
      });
    }
    return rows;
  }

  function exportDownloadList() {
    const rows = exportListRows(state.downloads);
    const count = state.downloads.length - rows.length;
    if (count) showToast(t('list.skipped', { count }), 'info');
    const json = JSON.stringify(rows, null, 2);
    const href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = href;
    link.download = 'siphra-downloads-export.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }

  function reviewList(urls, fromDrop) {
    if (!urls.length) return showToast(t('list.empty'), 'info');
    if (fromDrop && urls.length === 1) return openAddModal(urls[0], false);
    $('[data-batch-tab="urls"]').click();
    const field = $('#batch-urls-text');
    field.value = urls.join('\n');
    field.dispatchEvent(new Event('input'));
    $('#btn-batch-modal').click();
  }

  async function readListFiles(files, fromDrop) {
    const urls = new Set();
    try {
      for (const file of files) {
        if (fromDrop && !/\.(txt|urls)$/i.test(file.name)) continue;
        for (const url of importListUrls(file.name, await file.text())) urls.add(url);
      }
    } catch {
      return showToast(t('list.error'), 'error');
    }
    reviewList([...urls], fromDrop);
  }

  function bindListActions() {
    const picker = $('#list-file');
    $('#btn-export-list').addEventListener('click', exportDownloadList);
    $('#btn-import-list').addEventListener('click', () => picker.click());
    picker.addEventListener('change', () => {
      const files = Array.from(picker.files);
      picker.value = '';
      if (files.length) readListFiles(files, false);
    });

    const overlay = $('#url-dropzone');
    let depth = 0;
    function resetDrop() {
      depth = 0;
      overlay.classList.add('hidden');
    }
    window.addEventListener('dragenter', event => {
      event.preventDefault();
      if (++depth === 1) overlay.classList.remove('hidden');
    });
    window.addEventListener('dragover', event => {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', () => {
      if (--depth <= 0) resetDrop();
    });
    window.addEventListener('blur', resetDrop);
    window.addEventListener('dragend', resetDrop);
    window.addEventListener('drop', event => {
      event.preventDefault();
      resetDrop();
      const data = event.dataTransfer;
      if (data.files.length) return readListFiles(Array.from(data.files), true);
      const links = extractListUrls(data.getData('text/uri-list'));
      reviewList(links.length ? links : extractListUrls(data.getData('text/plain')), true);
    });
  }

  function bindEvents() {
    bindPendingDownloads();
    bindListActions();
    for (const th of $$('th[data-sort-key]')) {
      const key = th.dataset.sortKey;
      th.addEventListener('click', () => toggleColumnSort(key));
      th.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggleColumnSort(key);
        }
      });
    }
    syncSortHeaderIndicators();
    $('#btn-toggle-sidebar').addEventListener('click', () => {
      const sidebar = $('#sidebar');
      if (window.matchMedia?.('(max-width: 860px)').matches) {
        sidebar.classList.remove('collapsed');
        sidebar.classList.toggle('narrow-open');
      } else {
        sidebar.classList.toggle('collapsed');
      }
    });

    $('#btn-lang-toggle')?.addEventListener('click', async () => {
      const next = state.lang === 'tr' ? 'en' : 'tr';
      state.settings._langUserChanged = true;
      state.settings.language = next;
      applyLanguage(next, true);
      try {
        const res = await apiFetch('/api/settings', {
          method: 'POST',
          body: JSON.stringify({ language: next })
        });
        if (!res || res.ok === false) {
          showToast(t('toast.saveFail', { err: res?.error || 'Kayıt hatası' }), 'error');
        }
      } catch (err) {
        if (state.health.online) {
          showToast(t('toast.saveFail', { err: err.message }), 'error');
        }
      }
    });

    $('#btn-clip-probe')?.addEventListener('click', () => {
      const url = state.pendingClipboardUrl;
      hideClipboard();
      if (url) openAddModal(url, true);
    });

    $('#btn-clip-download')?.addEventListener('click', () => {
      const url = state.pendingClipboardUrl;
      hideClipboard();
      if (!url) return;
      dispatchOptimisticDownload({ url, autoStart: true, source: 'clipboard' });
    });

    $('#btn-clip-dismiss')?.addEventListener('click', () => {
      if (state.pendingClipboardUrl) handledLinks.add(state.pendingClipboardUrl);
      hideClipboard();
    });

    window.addEventListener('focus', checkClipboardForUrl);
    window.addEventListener('blur', () => { clipboardRequest++; });
    bindPalette();
    bindMediaOptions();
    $('#btn-cancel-post-action').addEventListener('click', cancelPostAction);

    $$('.nav-item[data-filter-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('.nav-item[data-filter-type]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.filterType = btn.dataset.filterType;
        state.filterValue = btn.dataset.filterValue;
        pruneHiddenSelections();
        renderAll();
      });
    });

    $$('[data-open-cat]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const cat = btn.dataset.openCat;
        try {
          await apiFetch(`/api/categories/${encodeURIComponent(cat)}/open-folder`, { method: 'POST' });
          showToast(t('toast.folderOpen', { cat }), 'info', 2000);
        } catch (err) {
          showToast(t('toast.folderFail', { err: err.message }), 'error');
        }
      });
    });

    $('#search-input').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      pruneHiddenSelections();
      renderDownloadTable();
    });

    async function applyQuickSpeedLimitBps(bps) {
      const cleanBps = Math.max(0, Math.round(Number(bps) || 0));
      const cleanKbps = Math.round(cleanBps / 1024);
      try {
        await apiFetch('/api/settings', {
          method: 'POST',
          body: JSON.stringify({ speedLimitBps: cleanBps, globalSpeedLimitKbps: cleanKbps })
        });
        state.settings.speedLimitBps = cleanBps;
        state.settings.globalSpeedLimitKbps = cleanKbps;
        const setInput = $('#set-speed-limit');
        if (setInput) setInput.value = String(cleanKbps);
        syncSpeedLimiterSelect();
        showToast(
          cleanBps === 0
            ? t('toast.speedUnlimited')
            : t('toast.speedLimited', { rate: formatSpeedLimitRate(cleanBps) }),
          'info'
        );
      } catch (err) {
        showToast(t('toast.speedFail', { err: err.message }), 'error');
      }
    }

    $('#quick-speed-limit').addEventListener('change', async (e) => {
      const val = e.target.value;
      const customWrap = $('#quick-speed-custom-wrap');
      const customInput = $('#quick-speed-custom-input');
      if (val === 'custom') {
        customWrap?.classList.remove('hidden');
        if (customInput) {
          const curKbps = Math.round((state.settings.speedLimitBps || 0) / 1024);
          if (!customInput.value && curKbps > 0) customInput.value = String(curKbps);
          customInput.focus();
        }
        return;
      }
      customWrap?.classList.add('hidden');
      await applyQuickSpeedLimitBps(Number(val || 0));
    });

    $('#btn-apply-custom-speed')?.addEventListener('click', async () => {
      const kbps = Math.round(Number($('#quick-speed-custom-input')?.value || 0));
      if (!Number.isFinite(kbps) || kbps <= 0) {
        showToast(t('toast.invalidSpeedLimit'), 'error');
        return;
      }
      await applyQuickSpeedLimitBps(kbps * 1024);
    });

    $('#quick-speed-custom-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        $('#btn-apply-custom-speed')?.click();
      }
    });

    $('#set-speed-presets')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.speed-preset-chip');
      if (!btn) return;
      const kbps = Math.max(0, Math.round(Number(btn.dataset.speedPresetKbps || 0)));
      const input = $('#set-speed-limit');
      if (input) input.value = String(kbps);
      syncSpeedPresetChips(kbps);
    });

    $('#set-speed-limit')?.addEventListener('input', (e) => {
      syncSpeedPresetChips(Number(e.target.value || 0));
    });

    $('#btn-add-url').addEventListener('click', () => openAddModal());
    $('#btn-empty-add').addEventListener('click', () => openAddModal());
    $('#btn-batch-modal').addEventListener('click', () => {
      resetBatchRequestId();
      openModal('modal-batch');
      setTimeout(() => $('#batch-urls-text')?.focus(), 40);
    });
    $('#btn-analytics').addEventListener('click', openAnalytics);
    $('#btn-settings').addEventListener('click', () => openSettingsModal('general'));
    $('#btn-empty-ext').addEventListener('click', () => openExtStatusModal());
    $('#btn-sniffed-setup').addEventListener('click', () => openExtStatusModal());
    $('#btn-ext-status-pill')?.addEventListener('click', () => openExtStatusModal());
    $('#btn-ext-modal-refresh')?.addEventListener('click', () => fetchExtensionStatus());
    $('#btn-refresh-paired-clients')?.addEventListener('click', () => fetchExtensionStatus());
    $('#btn-ext-modal-open-settings')?.addEventListener('click', () => openSettingsModal('extensions'));

    $('#btn-pause-all').addEventListener('click', async () => {
      try {
        const res = await apiFetch('/api/downloads/pause-all', { method: 'POST' });
        showToast(t('toast.pausedCount', { count: res.pausedCount ?? 0 }), 'info');
        refreshAll();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    $('#btn-resume-all').addEventListener('click', async () => {
      try {
        const res = await apiFetch('/api/downloads/resume-all', { method: 'POST' });
        const count = Math.max(Number(res.resumedCount || 0), Number(res.queuedCount ?? res.startedCount ?? 0));
        showToast(t('toast.resumedCount', { count }), 'success');
        refreshAll();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    $('#btn-clear-completed').addEventListener('click', async () => {
      try {
        const res = await apiFetch('/api/downloads/clear-completed', { method: 'POST' });
        state.downloads = state.downloads.filter((d) => d.status !== 'completed');
        renderAll();
        showToast(t('toast.clearedCount', { count: res.clearedCount ?? 0 }), 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    $('#select-all-checkbox').addEventListener('change', (e) => {
      const checked = e.target.checked;
      const visible = getFilteredDownloads();
      if (checked) visible.forEach((d) => state.selectedIds.add(d.id));
      else visible.forEach((d) => state.selectedIds.delete(d.id));
      renderDownloadTable();
    });

    $('#btn-bulk-resume').addEventListener('click', async () => {
      const targets = getVisibleSelectedIds().filter((id) => {
        const d = state.downloads.find((x) => x.id === id);
        return d && ['paused', 'queued', 'failed', 'expired_url', 'canceled'].includes(d.status);
      });
      await Promise.allSettled(targets.map((id) => runTaskAction(id, 'resume')));
    });
    $('#btn-bulk-pause').addEventListener('click', async () => {
      const targets = getVisibleSelectedIds().filter((id) => {
        const d = state.downloads.find((x) => x.id === id);
        return d && isActiveStatus(d.status);
      });
      await Promise.allSettled(targets.map((id) => runTaskAction(id, 'pause')));
    });
    $('#btn-bulk-delete').addEventListener('click', () => {
      handleDeletePrompt(getVisibleSelectedIds());
    });

    const tbody = $('#downloads-tbody');
    tbody.addEventListener('change', async (e) => {
      const prioSel = e.target.closest('.row-priority-select');
      if (prioSel) {
        const id = prioSel.dataset.priorityId;
        if (id) await updateTaskPriority(id, prioSel.value);
      }
    });

    tbody.addEventListener('click', async (e) => {
      if (e.target.closest('.row-priority-select')) return;
      const cb = e.target.closest('.row-checkbox');
      if (cb) {
        const id = cb.dataset.checkId;
        if (cb.checked) state.selectedIds.add(id);
        else state.selectedIds.delete(id);
        renderDownloadTable();
        return;
      }

      const actBtn = e.target.closest('[data-act]');
      if (actBtn) {
        const id = actBtn.dataset.id;
        const act = actBtn.dataset.act;
        const task = state.downloads.find((d) => d.id === id);
        if (act === 'pause') await runTaskAction(id, 'pause');
        else if (act === 'refresh-url') handleRefreshUrlModal(task);
        else if (act === 'resume') await runTaskAction(id, 'resume');
        else if (act === 'move-up') await reorderTaskQueue(id, 'up');
        else if (act === 'move-down') await reorderTaskQueue(id, 'down');
        else if (act === 'open-folder') await runTaskAction(id, 'open-folder');
        else if (act === 'open-file') await handleOpenFile(task);
        else if (act === 'extract') await handleExtractArchive(id);
        else if (act === 'delete') handleDeletePrompt(id);
        return;
      }

      if (e.target.closest('.col-check') || e.target.closest('.col-actions')) return;

      const row = e.target.closest('tr[data-id]');
      if (row) {
        state.activeDrawerId = row.dataset.id;
        renderDownloadTable();
        renderDrawer();
      }
    });

    tbody.addEventListener('dblclick', async (e) => {
      if (e.target.closest('.col-check') || e.target.closest('.col-actions')) return;
      const row = e.target.closest('tr[data-id]');
      if (!row) return;
      const task = state.downloads.find((d) => d.id === row.dataset.id);
      if (task && task.status === 'completed') {
        await handleOpenFile(task);
      }
    });

    tbody.addEventListener('contextmenu', (e) => {
      const row = e.target.closest('tr[data-id]');
      if (!row) return;
      e.preventDefault();
      const id = row.dataset.id;
      const task = state.downloads.find((d) => d.id === id);
      if (!task) return;
      state.contextMenuId = id;
      const menu = $('#context-menu');

      const toggleBtn = menu.querySelector('[data-ctx="toggle"]');
      const retryBtn = menu.querySelector('[data-ctx="retry"]');
      const openFileBtn = menu.querySelector('[data-ctx="open-file"]');
      const extractBtn = menu.querySelector('[data-ctx="extract"]');
      const shareBtn = menu.querySelector('[data-ctx="share"]');
      const refreshBtn = menu.querySelector('[data-ctx="refresh-url"]');
      const moveUpBtn = menu.querySelector('[data-ctx="move-up"]');
      const moveDownBtn = menu.querySelector('[data-ctx="move-down"]');

      if (toggleBtn) {
        const isComp = task.status === 'completed';
        const toggleAct = isActiveStatus(task.status) ? 'pause' : 'resume';
        toggleBtn.classList.toggle('hidden', isComp);
        toggleBtn.dataset.toggleAction = toggleAct;
        const lbl = toggleBtn.querySelector('.ctx-label');
        if (lbl) lbl.textContent = toggleAct === 'pause' ? t('act.pause') : t('act.resume');
        else toggleBtn.textContent = toggleAct === 'pause' ? t('act.pause') : t('act.resume');
      }
      if (retryBtn) {
        const canRetry = ['failed', 'canceled', 'expired_url'].includes(task.status);
        retryBtn.classList.toggle('hidden', !canRetry);
      }
      if (openFileBtn) openFileBtn.disabled = task.status !== 'completed';
      if (extractBtn) extractBtn.classList.toggle('hidden', !isArchiveExtractable(task));
      if (shareBtn) shareBtn.disabled = task.status !== 'completed';
      if (refreshBtn) refreshBtn.disabled = task.status === 'completed';
      const disableReorder = task.status === 'completed' || task.status === 'canceled';
      if (moveUpBtn) moveUpBtn.disabled = disableReorder;
      if (moveDownBtn) moveDownBtn.disabled = disableReorder;

      const curPrio = ['high', 'normal', 'low'].includes(task.priority) ? task.priority : 'normal';
      ['high', 'normal', 'low'].forEach((p) => {
        const chk = menu.querySelector(`[data-ctx="priority-${p}"] .ctx-check`);
        if (chk) chk.classList.toggle('hidden', curPrio !== p);
      });

      menu.classList.remove('hidden');
      const mw = menu.offsetWidth || 222;
      const mh = menu.offsetHeight || 310;
      const x = Math.max(8, Math.min(window.innerWidth - mw - 8, e.clientX));
      const y = Math.max(8, Math.min(window.innerHeight - mh - 8, e.clientY));
      menu.style.left = `${x}px`;
      menu.style.top = `${y}px`;
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('#context-menu')) {
        $('#context-menu').classList.add('hidden');
      }
    });
    document.addEventListener('contextmenu', (e) => {
      if (!e.target.closest('#downloads-tbody tr[data-id]')) {
        $('#context-menu').classList.add('hidden');
      }
    });
    window.addEventListener('blur', () => $('#context-menu').classList.add('hidden'));
    $('#downloads-view')?.addEventListener('scroll', () => $('#context-menu').classList.add('hidden'));

    $('#context-menu').addEventListener('click', async (e) => {
      const item = e.target.closest('[data-ctx]');
      if (!item || item.disabled) return;
      const act = item.dataset.ctx;
      const id = state.contextMenuId;
      const task = state.downloads.find((d) => d.id === id);
      $('#context-menu').classList.add('hidden');
      if (!task) return;

      if (act === 'toggle') {
        const intended = item.dataset.toggleAction || (isActiveStatus(task.status) ? 'pause' : 'resume');
        await runTaskAction(id, intended);
      } else if (act === 'retry') {
        await runTaskAction(id, 'retry');
      } else if (act === 'open-folder') {
        await runTaskAction(id, 'open-folder');
      } else if (act === 'open-file') {
        await handleOpenFile(task);
      } else if (act === 'extract') {
        await handleExtractArchive(id);
      } else if (act === 'share') {
        await openShareModal(task);
      } else if (act === 'refresh-url') {
        handleRefreshUrlModal(task);
      } else if (act === 'copy-url') {
        copyToClipboard(task.url, t('toast.linkCopied'));
      } else if (act === 'details') {
        state.activeDrawerId = id;
        renderAll();
      } else if (act === 'priority-high') {
        await updateTaskPriority(id, 'high');
      } else if (act === 'priority-normal') {
        await updateTaskPriority(id, 'normal');
      } else if (act === 'priority-low') {
        await updateTaskPriority(id, 'low');
      } else if (act === 'move-up') {
        await reorderTaskQueue(id, 'up');
      } else if (act === 'move-down') {
        await reorderTaskQueue(id, 'down');
      } else if (act === 'remove') {
        await executeDelete([id], false);
      } else if (act === 'delete-file') {
        handleDeletePrompt([id]);
      }
    });

    $('#btn-drawer-close').addEventListener('click', () => {
      state.activeDrawerId = null;
      renderAll();
    });
    $('#btn-drawer-copy-path').addEventListener('click', () => {
      copyToClipboard($('#drawer-path').textContent, t('toast.pathCopied'));
    });
    $('#btn-drawer-toggle').addEventListener('click', async () => {
      const task = state.downloads.find((d) => d.id === state.activeDrawerId);
      if (!task) return;
      await runTaskAction(task.id, isActiveStatus(task.status) ? 'pause' : 'resume');
    });
    $('#btn-drawer-open-folder').addEventListener('click', async () => {
      if (state.activeDrawerId) await runTaskAction(state.activeDrawerId, 'open-folder');
    });
    $('#btn-drawer-open-file').addEventListener('click', async () => {
      const task = state.downloads.find((d) => d.id === state.activeDrawerId);
      await handleOpenFile(task);
    });
    $('#btn-drawer-extract')?.addEventListener('click', async () => {
      if (state.activeDrawerId) await handleExtractArchive(state.activeDrawerId);
    });
    $('#btn-drawer-share')?.addEventListener('click', async () => {
      const task = state.downloads.find((d) => d.id === state.activeDrawerId);
      await openShareModal(task);
    });
    $('#btn-drawer-refresh-url').addEventListener('click', () => {
      const task = state.downloads.find((d) => d.id === state.activeDrawerId);
      handleRefreshUrlModal(task);
    });
    $('#btn-drawer-cancel').addEventListener('click', async () => {
      if (state.activeDrawerId) await runTaskAction(state.activeDrawerId, 'cancel');
    });

    $('#btn-copy-share-url')?.addEventListener('click', () => {
      const shareUrl = $('#share-url-code')?.textContent?.trim();
      if (shareUrl && shareUrl !== '-') copyToClipboard(shareUrl, t('toast.linkCopied'));
    });
    $('#btn-stop-share')?.addEventListener('click', stopActiveShare);

    $('#btn-refresh-sniffed').addEventListener('click', refreshAll);
    $('#btn-clear-sniffed').addEventListener('click', async () => {
      try {
        await apiFetch('/api/ext/sniffed', { method: 'DELETE' });
        state.sniffedStreams = [];
        renderAll();
        showToast(t('toast.sniffedCleared'), 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    $('#sniffed-list').addEventListener('click', async (e) => {
      const probeBtn = e.target.closest('[data-sniff-probe]');
      const dlBtn = e.target.closest('[data-sniff-download]');
      const key = probeBtn?.dataset.sniffProbe || dlBtn?.dataset.sniffDownload;
      if (!key) return;
      const stream = state.sniffedStreams.find((s) => s.id === key || s.url === key);
      if (!stream) return;

      if (probeBtn) {
        openAddModal(stream.url, true);
      } else if (dlBtn) {
        try {
          const isAudioStream = String(stream.mimeType || '').toLowerCase().startsWith('audio/');
          const res = await apiFetch('/api/downloads', {
            method: 'POST',
            body: JSON.stringify({
              url: stream.url,
              pageUrl: stream.pageUrl,
              title: stream.pageTitle,
              headers: stream.headers || {},
              fallbackCategory: isAudioStream ? 'Music' : 'Video',
              source: 'ui',
              autoStart: true
            })
          });
          if (res.download) {
            upsertDownload(res.download);
            state.activeDrawerId = res.download.id;
          }
          showToast(t('toast.started'), 'success');
          renderAll();
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });

    $('#btn-probe-url').addEventListener('click', () => probeUrlInModal({ silent: false }));
    $('#add-url-input').addEventListener('input', () => {
      addModalUserTyped = true;
      activeProbeSeq += 1;
      state.probeResult = null;
      state.selectedQuality = null;
      $('#add-media-preview').classList.add('hidden');
      $('#add-quality-section').classList.add('hidden');
      $('#add-clip-section').classList.add('hidden');
      $('#add-sponsor-badge').classList.add('hidden');
      $('#add-file-info').classList.add('hidden');
      $('#probe-status-bar').classList.add('hidden');
      $('#add-connections-slider').disabled = false;

      if (urlInputDebounceTimer) {
        clearTimeout(urlInputDebounceTimer);
        urlInputDebounceTimer = null;
      }

      const rawVal = $('#add-url-input').value.trim();
      updatePlaylistAction(rawVal);
      if (isLikelyCompleteHttpUrl(rawVal)) {
        updateAddPathPreview();
        urlInputDebounceTimer = setTimeout(() => {
          urlInputDebounceTimer = null;
          if ($('#modal-add').classList.contains('hidden')) return;
          if ($('#add-url-input').value.trim() === rawVal) {
            probeUrlInModal({ silent: true, speculative: true });
          }
        }, 120);
      }
    });
    $('#add-url-input').addEventListener('paste', () => {
      addModalUserTyped = true;
      if (urlInputDebounceTimer) {
        clearTimeout(urlInputDebounceTimer);
        urlInputDebounceTimer = null;
      }
      setTimeout(() => {
        const rawVal = $('#add-url-input').value.trim();
        if (isLikelyCompleteHttpUrl(rawVal)) {
          updateAddPathPreview();
          probeUrlInModal({ silent: true, speculative: true });
        }
      }, 0);
    });
    $('#add-filename-input').addEventListener('input', updateAddPathPreview);
    $('#add-category-select').addEventListener('change', updateAddPathPreview);
    $('#add-connections-slider').addEventListener('input', (e) => {
      $('#add-connections-val').textContent = e.target.value;
    });
    $('#form-add-download').addEventListener('submit', (e) => {
      e.preventDefault();
      submitAddDownload(true);
    });
    $('#btn-add-queue').addEventListener('click', () => submitAddDownload(false));

    $('#add-schedule-enabled')?.addEventListener('change', (e) => {
      const dateInput = $('#add-schedule-at');
      if (dateInput) dateInput.disabled = !e.target.checked;
    });

    $$('[data-batch-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.batchTab;
        $$('[data-batch-tab]').forEach((b) => b.classList.toggle('active', b.dataset.batchTab === tab));
        $('#batch-tab-urls').classList.toggle('hidden', tab !== 'urls');
        $('#batch-tab-pattern').classList.toggle('hidden', tab !== 'pattern');
        $('#batch-tab-grabber')?.classList.toggle('hidden', tab !== 'grabber');
      });
    });

    const renderPreviewData = (data) => {
      const urls = Array.isArray(data.urls) ? data.urls : [];
      const invalidCount = Array.isArray(data.invalidItems) ? data.invalidItems.length : 0;
      $('#pattern-count').textContent = String(urls.length);
      const infoEl = $('#pattern-invalid-info');
      if (infoEl) {
        const parts = [];
        if (data.truncated) {
          parts.push(t('batchModal.truncatedWarn', { max: data.maxItems || MAX_BATCH_ITEMS, total: data.totalExpanded || urls.length }));
        }
        if (invalidCount > 0) {
          parts.push(t('batchModal.invalidCount', { count: invalidCount }));
        }
        infoEl.textContent = parts.join(' ');
        infoEl.classList.toggle('hidden', parts.length === 0);
      }
      $('#pattern-preview-list').innerHTML = urls.length
        ? urls.map((u) => `<div>${escapeHtml(u)}</div>`).join('')
        : escapeHtml(t('batchModal.noMatches'));
    };

    const updatePatternPreview = async () => {
      resetBatchRequestId();
      const pattern = $('#batch-pattern-input').value.trim();
      const localPreview = collectBatchPreviewClient({ pattern });
      renderPreviewData(localPreview);
      if (pattern && state.health.online) {
        try {
          const srv = await apiFetch('/api/batch/preview', {
            method: 'POST',
            body: JSON.stringify({ pattern })
          });
          if ($('#batch-pattern-input').value.trim() === pattern && srv && Array.isArray(srv.urls)) {
            renderPreviewData(srv);
          }
        } catch {}
      }
    };

    $('#batch-urls-text')?.addEventListener('input', () => {
      resetBatchRequestId();
      const lines = $('#batch-urls-text').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const preview = collectBatchPreviewClient({ urls: lines });
      const infoEl = $('#batch-urls-preview-info');
      if (infoEl) {
        const parts = [`${preview.validCount} URL`];
        if (preview.invalidItems.length) parts.push(t('batchModal.invalidCount', { count: preview.invalidItems.length }));
        if (preview.truncated) parts.push(t('batchModal.truncatedWarn', { max: MAX_BATCH_ITEMS, total: preview.validCount }));
        infoEl.textContent = lines.length ? parts.join(' · ') : '';
      }
    });

    $('#btn-expand-pattern').addEventListener('click', updatePatternPreview);
    $('#batch-pattern-input').addEventListener('input', updatePatternPreview);
    $('#batch-pattern-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        updatePatternPreview();
      }
    });

    $('#btn-grab-links')?.addEventListener('click', handleGrabLinks);
    $('#grabber-cat-filter')?.addEventListener('change', renderGrabberLinks);
    $('#grabber-search-input')?.addEventListener('input', renderGrabberLinks);
    $('#grabber-select-all')?.addEventListener('change', (e) => {
      const checked = e.target.checked;
      const catFilter = $('#grabber-cat-filter')?.value || 'all';
      const q = ($('#grabber-search-input')?.value || '').trim().toLowerCase();
      for (const it of state.grabbedLinks) {
        if (catFilter !== 'all' && String(it.category || 'Other').toLowerCase() !== catFilter.toLowerCase()) continue;
        if (q && !`${it.filename || ''} ${it.url || ''} ${it.domain || ''}`.toLowerCase().includes(q)) continue;
        if (checked) state.grabberSelectedUrls.add(it.url);
        else state.grabberSelectedUrls.delete(it.url);
      }
      renderGrabberLinks();
    });
    $('#grabber-links-list')?.addEventListener('change', (e) => {
      const cb = e.target.closest('.grabber-item-cb');
      if (!cb) return;
      const u = cb.dataset.grabUrl;
      if (!u) return;
      if (cb.checked) state.grabberSelectedUrls.add(u);
      else state.grabberSelectedUrls.delete(u);
      renderGrabberLinks();
    });

    $('#btn-submit-batch').addEventListener('click', submitBatchDownload);

    $$('[data-settings-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchSettingsTab(btn.dataset.settingsTab));
    });

    $('#set-desktop-notify')?.addEventListener('change', (e) => {
      if (e.target.checked && 'Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }
    });

    $('#settings-categories-list')?.addEventListener('change', (e) => {
      const cb = e.target.closest('.cat-enabled-input');
      if (cb) {
        const row = cb.closest('.cat-setting-row');
        if (row) row.classList.toggle('disabled-cat', !cb.checked);
      }
    });

    $('#btn-reset-categories')?.addEventListener('click', () => {
      renderCategorySettings(DEFAULT_CATEGORIES_CONFIG);
      showToast(t('settings.categoriesReset'), 'info');
    });

    $('#btn-add-custom-rule')?.addEventListener('click', () => {
      appendBlankCustomRuleRow();
    });

    $('#settings-custom-rules-list')?.addEventListener('click', (e) => {
      const delBtn = e.target.closest('.rule-delete-btn');
      if (delBtn) {
        delBtn.closest('.custom-rule-row')?.remove();
      }
    });

    $$('[data-open-target]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const target = btn.dataset.openTarget;
        try {
          await apiFetch('/api/system/open-path', {
            method: 'POST',
            body: JSON.stringify({ target })
          });
          showToast(t('settings.pathOpened'), 'info', 2000);
        } catch (err) {
          showToast(t('settings.pathOpenFail', { err: err.message }), 'error');
        }
      });
    });

    $('#set-scheduler-enabled')?.addEventListener('change', updateSchedulerStatusBadge);
    $('#set-scheduler-start')?.addEventListener('change', updateSchedulerStatusBadge);
    $('#set-scheduler-end')?.addEventListener('change', updateSchedulerStatusBadge);

    document.addEventListener('click', async (e) => {
      const revokeBtn = e.target.closest('.ext-revoke-btn[data-revoke-client]');
      if (revokeBtn) {
        const clientId = revokeBtn.dataset.revokeClient;
        if (!clientId) return;
        revokeBtn.disabled = true;
        try {
          await apiFetch(`/api/pair/clients/${encodeURIComponent(clientId)}`, { method: 'DELETE' });
          state.pairedClients = state.pairedClients.filter((c) => c.clientId !== clientId);
          state.pairedClientsCount = state.pairedClients.length;
          state.pairedActiveCount = state.pairedClients.filter(c => c.recentlyActive).length;
          renderExtensionStatusUI();
          showToast(t('extModal.revoked'), 'info');
        } catch (err) {
          revokeBtn.disabled = false;
          showToast(t('extModal.revokeFail', { err: err.message }), 'error');
        }
      }
    });

    $('#domain-add').addEventListener('click', addDomainRule);
    $('#btn-save-settings').addEventListener('click', async () => {
      const clamp = (val, min, max, fallback) => {
        const n = Number(val);
        return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
      };
      const proxyUrl = $('#set-proxy-url').value.trim();
      if (proxyUrl && !/^(https?|socks4a?|socks5h?):\/\/.+$/i.test(proxyUrl)) {
        showToast(t('toast.invalidProxy'), 'error');
        return;
      }
      const nextLang = $('#set-language').value === 'en' ? 'en' : 'tr';
      const speedKbps = Math.max(0, Math.round(Number($('#set-speed-limit').value || 0)));
      const categories = $$('#settings-categories-list .cat-setting-row').map((row) => {
        const id = row.dataset.catId;
        const enabled = row.querySelector('.cat-enabled-input')?.checked !== false;
        const folder = row.querySelector('.cat-folder-input')?.value?.trim();
        const rawExts = row.querySelector('.cat-exts-input')?.value || '';
        const extensions = id === 'other'
          ? []
          : rawExts.split(/[,\s]+/).map((x) => x.trim().replace(/^\./, '').toLowerCase()).filter(Boolean);
        return { id, enabled, folder, extensions };
      });

      const customCategoryRules = collectCustomRulesFromDom();
      if (!customCategoryRules) return;
      for (const field of $$('#bandwidth-schedule input[type="number"]')) {
        if (field.validity && !field.validity.valid) {
          switchSettingsTab('general');
          field.reportValidity();
          return;
        }
      }
      const bandwidthSchedule = {
        enabled: $('#set-bandwidth-enabled').checked,
        startHour: Number($('#set-bandwidth-start').value),
        endHour: Number($('#set-bandwidth-end').value),
        insideSpeedLimitKBps: Number($('#set-bandwidth-inside').value),
        outsideSpeedLimitKBps: Number($('#set-bandwidth-outside').value)
      };
      const scheduler = {
        enabled: Boolean($('#set-scheduler-enabled')?.checked),
        startTime: $('#set-scheduler-start')?.value || '01:00',
        endTime: $('#set-scheduler-end')?.value || '08:00',
        autoStopOutsideWindow: Boolean($('#set-scheduler-autostop')?.checked)
      };

      const patch = {
        baseDownloadDir: $('#set-base-dir').value.trim(),
        collisionPolicy: $('#set-collision').value,
        defaultConnections: clamp($('#set-default-conn').value, 1, 16, 8),
        maxConcurrentDownloads: clamp($('#set-max-concurrent').value, 1, 10, 3),
        speedLimitBps: speedKbps * 1024,
        globalSpeedLimitKbps: speedKbps,
        domainRules: domainDraft,
        language: nextLang,
        proxyUrl,
        connectTimeoutSec: clamp($('#set-connect-timeout').value, 3, 300, 15),
        maxRetries: clamp($('#set-max-retries').value, 0, 20, 4),
        userAgent: $('#set-user-agent').value.trim(),
        categories,
        customCategoryRules,
        scheduler,
        bandwidthSchedule,
        postDownloadAction: $('#set-post-download-action').value,
        autoCapture: $('#set-auto-capture').checked,
        confirmBeforeDownload: $('#settingConfirmBeforeDownload').checked,
        launchOnStartup: $('#set-launch-startup') ? $('#set-launch-startup').checked : true,
        clipboardMonitor: $('#set-clipboard-monitor').checked,
        autoExtractArchives: $('#set-auto-extract').checked,
        soundOnComplete: $('#set-sound-notify').checked,
        desktopNotify: $('#set-desktop-notify').checked,
        defaultMediaQuality: $('#set-default-media-quality').value || 'best',
        defaultSponsorBlock: $('#set-default-sponsorblock').checked
      };
      try {
        const res = await apiFetch('/api/settings', {
          method: 'POST',
          body: JSON.stringify(patch)
        });
        if (!res || res.ok === false) {
          throw new Error(res?.error || 'Kayıt başarısız');
        }
        state.settings = { ...state.settings, ...(res.settings || patch) };
        setClipboardMonitor(patch.clipboardMonitor);
        if (nextLang !== state.lang) {
          state.settings._langUserChanged = true;
          applyLanguage(nextLang, false);
        }
        syncSpeedLimiterSelect();
        renderAll();
        closeModal('modal-settings');
        showToast(t('toast.settingsSaved'), 'success');
      } catch (err) {
        showToast(t('toast.saveFail', { err: err.message }), 'error');
      }
    });

    $$('.copy-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.copyText) {
          copyToClipboard(btn.dataset.copyText.trim(), t('toast.copied'));
          return;
        }
        const target = $(`#${btn.dataset.copyTarget}`);
        if (target) copyToClipboard(target.textContent.trim(), t('toast.folderPathCopied'));
      });
    });

    $('#btn-test-bridge').addEventListener('click', async () => {
      const out = $('#ext-bridge-test-result');
      out.textContent = t('toast.testing');
      try {
        const h = await apiFetch('/api/health');
        out.textContent = t('toast.bridgeOk', { app: h.app || h.product || 'Siphra', ver: h.version || h.protocolVersion || '1.0.0', count: h.totalCount ?? 0 });
        out.className = 'text-green';
      } catch (err) {
        out.textContent = t('toast.bridgeFail', { err: err.message });
        out.className = 'text-red';
      }
    });

    $('#btn-generate-pair-code')?.addEventListener('click', async () => {
      const out = $('#ext-pair-code-display');
      try {
        const res = await apiFetch('/api/bridge/pair-code', { method: 'POST' });
        const code = res.pairingCode || res.code || '';
        if (out && code) out.textContent = code;
        showToast(t('toast.pairCodeReady'), 'success');
      } catch (err) {
        showToast(t('toast.pairCodeFail', { err: err.message }), 'error');
      }
    });

    const submitAuthToken = async () => {
      const tokenVal = ($('#auth-token-input')?.value || '').trim();
      const errEl = $('#auth-error-msg');
      if (!tokenVal) {
        if (errEl) {
          errEl.textContent = t('auth.invalid');
          errEl.classList.remove('hidden');
        }
        return;
      }
      try {
        const res = await fetch(`${API_BASE}/api/auth/session`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Siphra-Token': tokenVal },
          credentials: 'include',
          cache: 'no-store'
        });
        if (!res.ok) {
          throw new Error(t('auth.invalid'));
        }
        state.apiToken = tokenVal;
        state.sessionEstablished = true;
        state.authPromptOpen = false;
        try {
          if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('siphra_api_token', tokenVal);
        } catch {}
        if ($('#auth-token-input')) $('#auth-token-input').value = '';
        closeModal('modal-auth');
        await refreshAll();
        syncPendingDownloads();
        connectLiveStream();
      } catch (err) {
        if (errEl) {
          errEl.textContent = err.message || t('auth.invalid');
          errEl.classList.remove('hidden');
        }
      }
    };
    $('#btn-auth-submit')?.addEventListener('click', submitAuthToken);
    $('#auth-token-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitAuthToken();
      }
    });

    $('#btn-check-ytdlp-update').addEventListener('click', async (event) => {
      const btn = event.currentTarget;
      btn.disabled = true;
      $('#btn-update-ytdlp').disabled = true;
      state.ytdlpCheck = { key: 'settings.checking' };
      renderYtdlpCheck();
      try {
        const result = await apiFetch('/api/media/ytdlp/check-update?force=1');
        state.ytdlpCheck = {
          key: result.updateAvailable ? 'settings.ytdlpAvailable' : 'settings.ytdlpCurrent',
          current: result.currentVersion, latest: result.latestVersion
        };
      } catch (err) {
        state.ytdlpCheck = { key: err.message === 'YTDLP_VERSION_UNKNOWN'
          ? 'settings.ytdlpUnknown' : 'settings.ytdlpCheckFailed' };
      } finally {
        btn.disabled = false;
        $('#btn-update-ytdlp').disabled = false;
        renderYtdlpCheck();
      }
    });

    $('#btn-update-ytdlp').addEventListener('click', async () => {
      const btn = $('#btn-update-ytdlp');
      $('#btn-check-ytdlp-update').disabled = true;
      btn.disabled = true;
      btn.textContent = t('settings.updatingYtdlp');
      try {
        const res = await apiFetch('/api/engine/update-ytdlp', { method: 'POST' });
        state.ytdlpCheck = null;
        renderYtdlpCheck();
        showToast(res.message || t('toast.ytdlpUpdated', { ver: res.version || '' }), 'success');
        const healthRes = await apiFetch('/api/health').catch(() => null);
        if (healthRes) updateHealthState(healthRes);
        $('#media-ytdlp-info').textContent = state.health.ytDlpAvailable
          ? t('settings.ytdlpInstalled', { ver: state.health.ytDlpVersion || 'OK', path: state.health.engines?.ytDlpPath || 'bin/yt-dlp.exe' })
          : t('settings.ytdlpMissing');
      } catch (err) {
        showToast(t('toast.ytdlpFail', { err: err.message }), 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = t('settings.updateYtdlpBtn');
        $('#btn-check-ytdlp-update').disabled = false;
      }
    });

    $$('.modal-close').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.close === 'modal-share') clearShareTimer();
        if (btn.dataset.close === 'modal-auth') state.authPromptOpen = false;
        closeModal(btn.dataset.close);
      });
    });
    $$('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop && backdrop.id !== 'confirmDownloadModal') {
          if (backdrop.id === 'modal-share') clearShareTimer();
          if (backdrop.id === 'modal-auth') state.authPromptOpen = false;
          closeModal(backdrop.id);
        }
      });
    });

    $('#btn-shortcuts')?.addEventListener('click', () => { closeModal('modal-settings'); openModal('modal-shortcuts'); });
    $('#btn-replay-onboarding')?.addEventListener('click', () => openOnboarding());
    $('#btn-settings-replay-onboarding')?.addEventListener('click', () => {
      closeModal('modal-settings');
      openOnboarding();
    });

    $$('[data-accent-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        applyAccentTheme(btn.dataset.accentTheme, true);
      });
    });

    document.addEventListener('keydown', (e) => {
      if (isConfirmPopupMode && !displayedPendingId && e.key === 'Escape') {
        if (pendingInitialSyncDone && pendingConfirmQueue.length === 0) {
          try { window.chrome?.webview?.postMessage({ type: 'confirmPopupEmpty' }); } catch {}
        }
        return;
      }
      if (displayedPendingId && !state.authPromptOpen) {
        if (e.isComposing) return;
        if (e.key === 'Escape' || (e.key === 'Enter' && e.target.tagName !== 'SELECT')) {
          e.preventDefault();
          if (!e.repeat) {
            if (e.key === 'Escape') submitPendingDownload('cancel');
            else if (e.target.tagName === 'BUTTON' && $('#confirmDownloadModal').contains(e.target)) e.target.click();
            else submitPendingDownload('start');
          }
        } else if (e.key === 'Tab') {
          const first = $('#confirmDownloadFilename');
          const last = $('#confirmDownloadStart');
          if (e.target === (e.shiftKey ? first : last)) {
            e.preventDefault();
            (e.shiftKey ? last : first).focus();
          }
        }
        return;
      }
      const obOverlay = $('#onboarding-overlay');
      const isOnboardingOpen = obOverlay && !obOverlay.classList.contains('hidden');

      if (isOnboardingOpen && obState.saving) return;
      if (!isOnboardingOpen && handlePaletteKey(e)) return;
      if (e.key === 'Escape') {
        if (isOnboardingOpen) {
          closeOnboarding(true);
          return;
        }
        clearShareTimer();
        playlistProbe?.abort();
        state.authPromptOpen = false;
        $$('.modal-backdrop').forEach((m) => m.classList.add('hidden'));
        $('#context-menu').classList.add('hidden');
        return;
      }

      if (isOnboardingOpen) {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (/^[1-4]$/.test(e.key)) {
          e.preventDefault();
          setOnboardingStep(Number(e.key));
          return;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          if (obState.step < 4) setOnboardingStep(obState.step + 1);
          return;
        }
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          if (obState.step > 1) setOnboardingStep(obState.step - 1);
          return;
        }
        if (e.key === 'Enter') {
          const activeEl = document.activeElement;
          if (activeEl && activeEl.tagName === 'BUTTON' && activeEl.closest?.('#onboarding-overlay')) {
            return;
          }
          e.preventDefault();
          if (obState.step < 4) setOnboardingStep(obState.step + 1);
          else finishOnboarding();
          return;
        }
        return;
      }

      const activeTag = document.activeElement?.tagName;
      const isTyping = ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeTag) || Boolean(document.activeElement?.isContentEditable);
      const hasOpenModal = Boolean($('.modal-backdrop:not(.hidden)'));

      if (e.ctrlKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        openAddModal();
        return;
      }
      if (e.ctrlKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        resetBatchRequestId();
        openModal('modal-batch');
        setTimeout(() => $('#batch-urls-text')?.focus(), 40);
        return;
      }
      if (e.ctrlKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        $('#search-input').focus();
        return;
      }

      if (isTyping) return;

      if (e.key === '?' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        const modal = $('#modal-shortcuts');
        if (modal) modal.classList.toggle('hidden');
        return;
      }

      if (hasOpenModal) return;

      const lower = e.key.toLowerCase();
      if (lower === 'n' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        openAddModal();
      } else if (lower === 'b' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        resetBatchRequestId();
        openModal('modal-batch');
        setTimeout(() => $('#batch-urls-text')?.focus(), 40);
      } else if (e.key === '/' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        $('#search-input').focus();
      } else if (e.key === ' ' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (document.activeElement?.closest?.('button, a, [role="button"], summary')) return;
        e.preventDefault();
        const visibleSelected = getVisibleSelectedIds();
        const targetIds = visibleSelected.length > 0
          ? visibleSelected
          : (state.activeDrawerId ? [state.activeDrawerId] : []);
        if (targetIds.length > 0) {
          targetIds.forEach((id) => {
            const task = state.downloads.find((d) => d.id === id);
            if (!task || task.status === 'completed') return;
            runTaskAction(id, isActiveStatus(task.status) ? 'pause' : 'resume');
          });
        }
      } else if (e.key === 'Delete') {
        const visibleSelected = getVisibleSelectedIds();
        if (visibleSelected.length > 0) {
          handleDeletePrompt(visibleSelected);
        }
      } else if (e.key === '0' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const allBtn = $('.nav-item[data-filter-type="status"][data-filter-value="all"]');
        if (allBtn) allBtn.click();
      } else if (/^[1-7]$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const idx = Number(e.key) - 1;
        const cat = CATEGORIES[idx];
        if (cat) {
          const catBtn = $(`.nav-item[data-filter-type="category"][data-filter-value="${cat.folder}"]`);
          if (catBtn) catBtn.click();
        }
      }
    });
  }

  // ---------- Setup tour ----------

  const ONBOARDING_STORAGE_KEY = 'siphra_onboarding_v4_seen';
  const OB_PROFILES = {
    standard: { connections: 8, maxConcurrent: 3, speedLimitBps: 0 },
    turbo: { connections: 16, maxConcurrent: 4, speedLimitBps: 0 },
    gaming: { connections: 4, maxConcurrent: 2, speedLimitBps: 10 * 1024 * 1024 }
  };

  const obState = {
    step: 1,
    profile: null,
    language: null,
    saving: false,
    highlightedCat: 'compressed',
    highlightedSample: 'release.zip',
    categoryEnabled: {}
  };

  function markOnboardingSeen() {
    try {
      localStorage.setItem(ONBOARDING_STORAGE_KEY, '1');
      localStorage.setItem('siphra_onboarding_done', '1');
      localStorage.setItem('voltdm_onboarding_v2_done', '1');
    } catch {}
  }

  function draftCategories(list = categoryList()) {
    return list.map(cat => {
      const enabled = obState.categoryEnabled[categoryKey(cat)];
      return enabled === undefined ? cat : { ...cat, enabled };
    });
  }

  function highlightOnboardingCategory(sampleName = '') {
    if (sampleName) obState.highlightedSample = sampleName;
    const match = matchCategory(obState.highlightedSample.split('.').pop(), draftCategories());
    const cleanId = categoryKey(match);
    obState.highlightedCat = cleanId;

    const chipsWrap = $('#ob-ext-chips');
    if (chipsWrap) {
      $$('.ob-ext-chip', chipsWrap).forEach((chip) => {
        const isMatch = chip.dataset.extSample === obState.highlightedSample;
        chip.classList.toggle('active', isMatch);
      });
    }

    const grid = $('#ob-cat-grid');
    if (grid) {
      $$('.ob-cat-item', grid).forEach((row) => {
        row.classList.toggle('is-highlighted', row.dataset.obCatRow === cleanId);
      });
    }

    const routeEl = $('#ob-route-preview');
    if (routeEl) {
      const base = (state.settings.baseDownloadDir || 'Downloads').replace(/[\\/]+$/, '');
      const sample = obState.highlightedSample || 'archive.zip';
      routeEl.textContent = `${sample}  →  ${base}\\${match.folder}\\${sample}`;
    }
  }

  function renderOnboardingCategories() {
    const grid = $('#ob-cat-grid');
    if (!grid) return;
    const baseLabel = $('#ob-base-dir-label');
    if (baseLabel) {
      const base = (state.settings.baseDownloadDir || 'Downloads').replace(/[\\/]+$/, '');
      baseLabel.textContent = `${base}\\`;
    }
    const visibleDefs = draftCategories().filter(c => categoryKey(c) !== 'other');
    grid.innerHTML = visibleDefs.map((cat, idx) => {
      const def = { ...cat, id: categoryKey(cat) };
      const meta = getCategoryMeta(def.id);
      const isOn = def.enabled !== false;
      const isHi = obState.highlightedCat === def.id;
      const branch = idx === visibleDefs.length - 1 ? '└─' : '├─';
      const extsPreview = (def.extensions || []).slice(0, 5).map((x) => `.${x}`).join(' ');
      return `
        <div class="ob-cat-item ${isOn ? '' : 'disabled'} ${isHi ? 'is-highlighted' : ''}" data-ob-cat-row="${escapeHtml(def.id)}">
          <div class="ob-cat-left">
            <span class="ob-tree-branch">${branch}</span>
            <span class="ob-cat-badge" style="background:${meta.color}"></span>
            <div class="ob-cat-info">
              <strong>${escapeHtml(def.name || (meta.id === def.id ? meta.label : def.id))} <span class="ob-cat-folder-code">${escapeHtml(def.folder)}/</span></strong>
              <span class="ob-cat-exts">${escapeHtml(extsPreview)}</span>
            </div>
          </div>
          <label class="switch">
            <input type="checkbox" class="ob-cat-toggle" aria-label="${escapeHtml(def.folder)}" data-ob-cat="${escapeHtml(def.id)}" ${isOn ? 'checked' : ''} />
            <span class="slider"></span>
          </label>
        </div>
      `;
    }).join('');
    highlightOnboardingCategory();
  }

  function refreshWizard() {
    if ($('#onboarding-overlay')?.classList.contains('hidden')) return;
    if (obState.step === 2) renderOnboardingCategories();
    if (obState.step === 3) renderOnboardingPairedList();
    if (obState.step === 4) renderOnboardingSummary();
  }

  function pairSummary() {
    if (!state.health.online) return t('ob.bridgeOffline');
    if (state.pairUnavailable) return state.lang === 'tr' ? 'Eşleşme durumu alınamadı' : 'Pairing status unavailable';
    if (state.pairedActiveCount == null) return t('ob.pairChecking');
    return t('ob.pairActiveCount', { count: state.pairedClientsCount, active: state.pairedActiveCount });
  }

  function renderOnboardingPairedList() {
    const pulse = $('#ob-bridge-pulse');
    const title = $('#ob-bridge-title');
    const metaEl = $('#ob-pair-status-meta');
    const ytChip = $('#ob-chip-ytdlp');
    const ffChip = $('#ob-chip-ffmpeg');
    const listEl = $('#ob-paired-live-list');

    if (pulse) pulse.classList.toggle('offline', !state.health.online);
    if (title) title.textContent = state.health.online ? t('ob.bridgeOnline') : t('ob.bridgeOffline');

    if (metaEl) metaEl.textContent = pairSummary();

    if (ytChip) {
      ytChip.textContent = state.health.ytDlpAvailable ? 'yt-dlp · OK' : 'yt-dlp';
      ytChip.classList.toggle('is-ok', Boolean(state.health.ytDlpAvailable));
    }
    if (ffChip) {
      ffChip.textContent = state.health.ffmpegAvailable ? 'FFmpeg · OK' : 'FFmpeg';
      ffChip.classList.toggle('is-ok', Boolean(state.health.ffmpegAvailable));
    }

    if (listEl) {
      if (!state.health.online || state.pairUnavailable) {
        listEl.textContent = '';
      } else if (state.pairedClients.length > 0) {
        listEl.innerHTML = state.pairedClients.slice(0, 4).map((c) => {
          const browser = escapeHtml(c.browserLabel || c.browser || 'Extension');
          const ver = c.extensionVersion ? ` v${escapeHtml(c.extensionVersion)}` : '';
          const seen = escapeHtml(formatRelativeSeen(c.lastSeenAt));
          return `<span class="ob-paired-chip">${c.recentlyActive ? '<i></i>' : ''}${browser}${ver} · ${seen}</span>`;
        }).join('');
      } else {
        listEl.innerHTML = `<span class="ob-paired-wait">${escapeHtml(t('ob.pairNone'))}</span>`;
      }
    }
  }

  async function updateOnboardingBridgeStatus(liveFetch = false) {
    renderExtensionPaths();
    renderOnboardingPairedList();
    if (liveFetch) {
      try {
        const pairRes = await apiFetch('/api/pair/status');
        if (pairRes) {
          applyPairedClientsPayload(pairRes);
          renderExtensionStatusUI();
          renderOnboardingPairedList();
          if (obState.step === 4) renderOnboardingSummary();
        }
      } catch {
        state.pairUnavailable = true;
        renderExtensionStatusUI();
        state.pairedActiveCount = null;
        refreshWizard();
      }
    }
  }

  function renderOnboardingSummary() {
    const profile = OB_PROFILES[obState.profile];
    const connections = profile?.connections ?? state.settings.defaultConnections;
    const concurrent = profile?.maxConcurrent ?? state.settings.maxConcurrentDownloads;
    const limit = profile?.speedLimitBps ?? state.settings.speedLimitBps;
    const tr = state.lang === 'tr';
    $('#ob-sum-engine').textContent = connections + (tr ? ' bağlantı' : ' connections');
    $('#ob-sum-engine-sub').textContent = concurrent + (tr ? ' eşzamanlı' : ' concurrent') +
      (limit ? ' · ' + (limit / 1024).toLocaleString() + ' KB/s' : '');
    const enabled = draftCategories().filter(c => categoryKey(c) !== 'other' && c.enabled !== false);
    $('#ob-sum-folders').textContent = t('ob.sumFoldersCount', { count: enabled.length });
    $('#ob-sum-folders-sub').textContent = state.settings.baseDownloadDir || 'Downloads';
    $('#ob-sum-bridge').textContent = t(state.health.online ? 'ob.bridgeOnline' : 'ob.bridgeOffline');
    $('#ob-sum-bridge-sub').textContent = state.health.online ? pairSummary() : '—';
  }

  function syncStream() {
    if (isConfirmPopupMode) return;
    if (!window.SiphraStream) return;
    const overlay = $('#onboarding-overlay');
    const wizard = !overlay.classList.contains('hidden');
    $('#ob-seg-bars').classList.toggle('hidden', state.downloads.length > 0);
    let host = null;
    if (!state.downloads.length && !document.hidden && !overlay.classList.contains('ob-closing')) {
      if (wizard && obState.step === 1) host = $('#ob-seg-bars');
      if (!wizard && !$('#downloads-view').classList.contains('hidden') && !$('#empty-state').classList.contains('hidden')) {
        host = $('#empty-state .stream-host');
      }
    }
    window.SiphraStream.mount(host);
  }

  function startOnboardingDemo(play = false) {
    syncStream();
    $('#ob-demo-ttfb').textContent = '11';
    $('#ob-demo-steal-pill').textContent = '04';
    $('#ob-demo-lanes').textContent = '16';
    const progress = $('#ob-demo-speed');
    const update = percent => { progress.textContent = percent + '%'; };
    if (!window.SiphraStream?.preview(play, update)) update(play ? 100 : 0);
  }

  function setOnboardingStep(stepNum, immediate = false) {
    const prev = obState.step;
    const next = Math.max(1, Math.min(4, Number(stepNum) || 1));
    obState.step = next;
    const dir = next >= prev ? 'forward' : 'backward';

    const cards = $$('.ob-step-card');
    cards.forEach((card) => {
      const isMatch = Number(card.dataset.obStep) === next;
      card.classList.toggle('hidden', !isMatch);
      card.classList.toggle('active', isMatch);
      card.classList.remove('ob-enter-fwd', 'ob-enter-bwd');
      if (isMatch && !immediate) {
        void card.offsetWidth;
        card.classList.add(dir === 'forward' ? 'ob-enter-fwd' : 'ob-enter-bwd');
      }
    });

    $$('.ob-step-tab').forEach((tab) => {
      const n = Number(tab.dataset.obGoto);
      tab.classList.toggle('active', n === next);
      tab.classList.toggle('done', n < next);
      tab.setAttribute('aria-selected', n === next ? 'true' : 'false');
    });

    const progFill = $('#ob-progress-fill');
    if (progFill) {
      progFill.style.transform = `scaleX(${(next / 4).toFixed(2)})`;
    }

    $('#ob-prev-btn')?.classList.toggle('hidden', next === 1);
    $('#ob-next-btn')?.classList.toggle('hidden', next === 4);
    $('#ob-finish-btn')?.classList.toggle('hidden', next !== 4);

    if (next === 1) {
      startOnboardingDemo();
    } else {
      syncStream();
    }

    if (next === 2) renderOnboardingCategories();
    if (next === 3) updateOnboardingBridgeStatus(true);
    if (next === 4) {
      renderOnboardingSummary();
      updateOnboardingBridgeStatus(true);
    }
  }

  function closeOnboarding(markCompleted = true) {
    if (obState.saving) return;
    if (markCompleted) markOnboardingSeen();
    const overlay = $('#onboarding-overlay');
    overlay.classList.add('ob-closing');
    window.SiphraStream?.mount(null);
    obState.language = null;
    $('#app').inert = false;
    setTimeout(() => {
      if (!overlay.classList.contains('ob-closing')) return;
      overlay.classList.add('hidden');
      overlay.classList.remove('ob-closing');
      syncStream();
    }, 260);
  }

  async function finishOnboarding() {
    if (obState.saving || $('#onboarding-overlay').classList.contains('ob-closing')) return;
    const status = $('#ob-save-status');
    const wizard = $('#ob-phase-wizard');
    const tr = state.lang === 'tr';
    obState.saving = true;
    wizard.inert = true;
    status.textContent = tr ? 'Kaydediliyor…' : 'Saving…';
    try {
      // Categories are replaced as a collection by the API. Merge toggles into a fresh snapshot.
      const options = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
        ? { signal: AbortSignal.timeout(12000) } : {};
      const { settings } = await apiFetch('/api/settings', options);
      if (!settings) throw new Error('Missing settings');
      const patch = {};
      if (obState.language) patch.language = obState.language;
      const profile = OB_PROFILES[obState.profile];
      if (profile) {
        patch.defaultConnections = profile.connections;
        patch.maxConcurrentDownloads = profile.maxConcurrent;
        patch.speedLimitBps = profile.speedLimitBps;
        patch.globalSpeedLimitKbps = profile.speedLimitBps / 1024;
      }
      const changes = Object.keys(obState.categoryEnabled);
      if (changes.length) {
        if (!changes.every(id => settings.categories?.some(c => categoryKey(c) === id))) {
          throw new Error('Categories changed');
        }
        patch.categories = draftCategories(settings.categories);
      }
      const result = Object.keys(patch).length
        ? await apiFetch('/api/settings', { ...options, method: 'POST', body: JSON.stringify(patch) })
        : { settings };
      if (!result?.settings) throw new Error('Unconfirmed save');
      state.settings = { ...state.settings, ...result.settings };
    } catch {
      status.textContent = tr ? 'Kayıt doğrulanamadı. Bağlantıyı kontrol edip tekrar deneyin.'
        : 'Save unconfirmed. Check your connection and retry.';
      $('#ob-finish-btn span').textContent = tr ? 'Tekrar dene' : 'Retry';
      return;
    } finally {
      wizard.inert = false;
      obState.saving = false;
    }
    renderAll();
    closeOnboarding(true);
  }

  function renderProfileSelection() {
    $$('[data-ob-profile]').forEach(card => {
      const selected = card.dataset.obProfile === obState.profile;
      card.classList.toggle('active', selected);
      card.setAttribute('aria-pressed', String(selected));
    });
  }

  function openOnboarding() {
    const overlay = $('#onboarding-overlay');
    const wizard = $('#ob-phase-wizard');
    if (!overlay || !wizard) return;

    obState.categoryEnabled = Object.create(null);
    obState.profile = null;
    obState.language = null;
    $('#ob-save-status').textContent = '';
    $('#ob-finish-btn span').textContent = t('ob.finish');
    $('#app').inert = true;
    overlay.classList.remove('hidden', 'ob-closing');
    wizard.classList.remove('hidden');

    $$('[data-ob-lang]').forEach((b) => b.classList.toggle('active', b.dataset.obLang === state.lang));
    applyAccentTheme(state.accentTheme, false);

    renderProfileSelection();

    renderExtensionPaths();
    setOnboardingStep(1, true);
    $('#ob-btn-sim-burst')?.focus?.();
  }

  function bindOnboardingEvents() {
    $('#ob-skip-btn')?.addEventListener('click', () => closeOnboarding(true));
    $('#ob-prev-btn')?.addEventListener('click', () => setOnboardingStep(obState.step - 1));
    $('#ob-next-btn')?.addEventListener('click', () => setOnboardingStep(obState.step + 1));
    $('#ob-finish-btn')?.addEventListener('click', finishOnboarding);
    $('#ob-btn-sim-burst')?.addEventListener('click', () => startOnboardingDemo(true));
    $('#ob-btn-refresh-pair')?.addEventListener('click', () => updateOnboardingBridgeStatus(true));

    $$('[data-ob-goto]').forEach((btn) => {
      btn.addEventListener('click', () => setOnboardingStep(Number(btn.dataset.obGoto)));
    });

    $$('[data-ob-lang]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.obLang === 'en' ? 'en' : 'tr';
        obState.language = next;
        applyLanguage(next, true);
        if (obState.step === 2) renderOnboardingCategories();
        if (obState.step === 3) renderOnboardingPairedList();
        if (obState.step === 4) renderOnboardingSummary();
      });
    });

    $$('[data-ob-profile]').forEach((card) => {
      card.addEventListener('click', () => {
        const prof = card.dataset.obProfile;
        if (!OB_PROFILES[prof]) return;
        obState.profile = obState.profile === prof ? null : prof;
        renderProfileSelection();
        if (obState.step === 1) startOnboardingDemo();
        if (obState.step === 4) renderOnboardingSummary();
      });
    });

    const extChips = $('#ob-ext-chips');
    if (extChips) {
      const handleChip = (e) => {
        const chip = e.target?.closest?.('.ob-ext-chip');
        if (!chip) return;
        highlightOnboardingCategory(chip.dataset.extSample);
      };
      extChips.addEventListener('click', handleChip);
      extChips.addEventListener('mouseover', handleChip);
    }

    $('#ob-cat-grid')?.addEventListener('change', (e) => {
      const cb = e.target.closest('.ob-cat-toggle');
      if (!cb) return;
      const id = cb.dataset.obCat;
      obState.categoryEnabled[id] = cb.checked;
      highlightOnboardingCategory();
      cb.closest('.ob-cat-item')?.classList.toggle('disabled', !cb.checked);
    });
  }

  // ---------- Bootstrap ----------
  function init() {
    if (isConfirmPopupMode) document.body.classList.add('popup-confirm');
    applyAccentTheme(state.accentTheme, false);
    applyLanguage(state.lang, false);
    bindEvents();
    if (isConfirmPopupMode) {
      refreshAll().then(syncPendingDownloads);
      connectLiveStream();
      return;
    }
    bindOnboardingEvents();
    $('#btn-check-app-update').addEventListener('click', () => checkAppUpdate(true));
    $('#btn-export-diagnostics')?.addEventListener('click', async () => {
      const btn = $('#btn-export-diagnostics');
      const statusEl = $('#diagnostics-export-status');
      if (btn) btn.disabled = true;
      if (statusEl) statusEl.textContent = t('settings.exportingDiagnostics');
      try {
        const res = await apiFetch('/api/diagnostics');
        const report = res && res.diagnostics ? res.diagnostics : res;
        const ver = (report && report.app && report.app.version) ? report.app.version : '0.2.0-beta';
        const fileName = `siphra-diagnostics-v${ver}.json`;
        const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        if (statusEl) statusEl.textContent = t('settings.diagnosticsExported', { file: fileName });
        showToast(t('settings.diagnosticsExported', { file: fileName }), 'success');
      } catch (err) {
        const msg = t('settings.diagnosticsFailed', { err: err.message || 'error' });
        if (statusEl) statusEl.textContent = msg;
        showToast(msg, 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
    });
    checkAppUpdate(false);
    document.addEventListener('visibilitychange', syncStream);
    window.addEventListener?.('pagehide', () => window.SiphraStream?.mount(null));
    window.addEventListener?.('pageshow', syncStream);
    refreshAll().then(syncPendingDownloads);
    connectLiveStream();
    const params = new URLSearchParams(window.location.search);
    const addParam = params.get('add');
    if (addParam && /^https?:\/\//i.test(addParam.trim())) {
      openAddModal(addParam.trim(), true);
      if (window.history && window.history.replaceState) {
        window.history.replaceState({}, document.title, window.location.pathname);
      }
    } else if (params.get('noOnboarding') !== '1') {
      let seen = false;
      try {
        seen = Boolean(localStorage.getItem(ONBOARDING_STORAGE_KEY));
      } catch {}
      if (!seen) {
        openOnboarding();
      }
    }
    setInterval(() => {
      renderGlobalSpeedometer(true);
    }, 1000);
    setInterval(() => {
      const sseOpen = Boolean(state.sse && typeof EventSource !== 'undefined' && state.sse.readyState === EventSource.OPEN);
      if (!state.wsConnected && !sseOpen) refreshAll();
    }, 5000);
    setInterval(() => {
      if ($('#modal-ext-status') && !$('#modal-ext-status').classList.contains('hidden')) {
        fetchExtensionStatus();
      }
    }, 8000);
    setInterval(() => {
      const sseOpen = Boolean(state.sse && typeof EventSource !== 'undefined' && state.sse.readyState === EventSource.OPEN);
      if (!state.wsConnected && !sseOpen) refreshAll();
    }, 20000);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
