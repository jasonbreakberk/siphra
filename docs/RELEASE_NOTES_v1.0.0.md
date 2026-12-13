# Siphra v1.0.0

İlk halka açık portable Windows x64 sürümü.

## Öne Çıkanlar

- **16 Kanallı Dinamik Range Motoru + Work-Stealing:** Çok bağlantılı HTTP/HTTPS indirme, duraklat/devam et, 64 blokluk canlı segment haritası.
- **Evrensel Video & Akış İndirici:** Gömülü `yt-dlp.exe` + `ffmpeg.exe` + native paralel HLS (`.m3u8`), YouTube anlık kalite algılama, video kırpıcı ve SponsorBlock desteği.
- **Zen Browser / Firefox & Chromium Eklentileri:** Otomatik indirme devralma, ağ akış yakalayıcı, taşınabilir Shadow DOM video butonu ve tek tık yerel eşleşme (`127.0.0.1:45780`).
- **Düşük Bellek İzi:** Sıfır npm bağımlılıklı Node.js 24 motoru (~49 MB boşta / 66.2 MB ort., 73.6 MB tepe 16 kanallı indirmede) + native `.NET 8 + WebView2` penceresi (`Siphra.exe`).
- **Doğrulanmış Hız:** 3.68–22.31 ms indirme başlama gecikmesi, 10.0–12.7 ms paralel Range TTFB, yerel 104.88 MB/s (sürekli 120.63 MB/s) paralel aktarım.
- **Ek Araçlar:** Otomatik klasörleme, yerel Wi-Fi QR telefon aktarımı, Zip-Slip korumalı arşiv açıcı, HTTP CONNECT / SOCKS5 proxy, TR / EN arayüz.

## Paket İçeriği (`Siphra-Portable-win-x64.zip`)

- `Siphra.exe`, `Siphra-Baslat.bat`, `Siphra-Silent.vbs`, `Siphra.bat`
- Gömülü `node/node.exe` (`v24.22.3`), `bin/WebView2Loader.dll`, `bin/yt-dlp.exe`, `bin/ffmpeg.exe`, `bin/ffprobe.exe`
- `extensions/dist/siphra-firefox-zen.xpi` ve `extensions/dist/siphra-chromium.zip` (ve paketlenmemiş kaynakları)
- Tüm dosyalar için gömülü `manifest.sha256.json`

## Doğrulama (SHA-256)

<!-- RELEASE_CHECKSUM_START -->
- `Siphra-Portable-win-x64.zip` (`130.97 MB`): `ed69ae29c98ba80b2334cb615076b2e8f372119368d59127fe1712c03787be11`
<!-- RELEASE_CHECKSUM_END -->
