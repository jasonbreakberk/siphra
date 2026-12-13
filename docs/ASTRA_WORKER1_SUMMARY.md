Motor, sunucu ve Windows masaüstü düzeltmelerini uyguladım. Yalnızca bana ayrılan dosyaları değiştirdim.

### Tamamlanan düzeltmeler

- **P0 #01–03** — Geçici dosya sahipliği, kalıcı tarayıcı devri ve dosya yayımlama sırasında iptal/duraklatma yarışları.
- **#04, #14** — Zamanlanmış indirmelerin otomatik başlaması ve kuyruk davranışı.
- **#07–13** — HLS yazma hataları, kalıcı eşleşme iptali, Windows başlangıç doğrulaması, port/token uyumu ve güvenli motor yeniden başlatma.
- **#15–20** — Bellek temizliği, başarısız devirlerin yeniden denenmesi ve kategori eşleştirme tutarlılığı.
- **#23–24** — Pencere aktivasyonu, tema uyumlu açılış ve `0.1.0-alpha.1` sürümü.

### Test sonuçları

| Kontrol | Sonuç |
|---|---|
| JavaScript sözdizimi | ✅ 6/6 |
| Yeni regresyon testleri | ✅ 11/11 |
| HTTP motor test grupları | ✅ 17/17 |
| Windows Release derlemesi | ✅ 0 hata, 0 uyarı |
| Tam Node test paketi | ⚠️ 42/46 |
| Bağımsız native testler | ⚠️ 9/10 |
| Harici npm bağımlılığı | ✅ 0 |

Kalan dört Node hatası eklenti kontrolleri, güncel olmayan paketlerin SHA-256 doğrulaması ve masaüstü test çalıştırıcısıyla ilgili. Native testte eski, 16 karakterden kısa token beklentisi sunucunun mevcut minimum uzunluk kuralıyla çelişiyor.

**Bellek:** Aynı koşullarda önceki sürüm 59,5 MiB, yeni sürüm 59,7 MiB RSS ölçüldü. Kayda değer artış gözlemlemedim ancak 48,5 MB hedefini doğrulayamadım.

Gerçek Windows Registry ve WebView2 görsel davranışı henüz uçtan uca doğrulanmadı. UI, eklenti ve site dosyalarına dokunmadım.