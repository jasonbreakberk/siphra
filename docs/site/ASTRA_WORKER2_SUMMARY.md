# Siphra v0.1.0-alpha.1 (Public Alpha) · Worker 2

11 Aralık 2026

- Chromium ve Firefox/Zen için çift şevron simgesi, 28 px video düğmesi, tek bağlantı rozeti ve klavyeyle kullanılabilen kalite seçici eklendi. Manifestlerin sayısal sürümü `0.1.0.1`.
- Video menüsü mevcut satırları güncelliyor. Sunucu boyutları tahminlerin yerini alıyor. YouTube ön ayarları diğer sitelerde gösterilmiyor.
- Denetim #02 düzeltildi. İlk yanıt ve zaman aşımı sorgusu geçerli bir `download.id` gerektiriyor. Kimlik yoksa tarayıcı indirmeye devam ediyor.
- Türkçe ve İngilizce tanıtım sayfasında 16 kanallı Three.js demosu, Canvas 2D yedeği, görünürlük kontrolü ve azaltılmış hareket desteği var.

## Doğrulama

Sekiz JS dosyası `node --check` kontrolünden geçti. İki paketin manifest dışındaki dosyaları ve üç overlay kopyası SHA-256 ile eşleşti. Eklenti ve site metinlerinde emoji bulunmadı.

Chrome’da WebGL, CDN hatasında Canvas, azaltılmış hareket ve 320–1280 px ekranlar denendi. Örnek sayfa ve eklenti yanıtlarıyla klavye, sürükleme kaybı, satır odağı ve boyut değişimi kontrol edildi. Bellekte uyarlanan denetim testinde her iki paket de kimliksiz yanıtlar için sürdürme, geçerli kimlik için iptal ve silme çağrıları yaptı.

## Kalan doğrulama

Gerçek masaüstü sunucusuyla uçtan uca devir ve Firefox/Zen kurulumu denenmedi. Kapsam dışındaki ZIP/XPI dosyaları ve eski test beklentileri değiştirilmedi. Paketlemeden önce eski sürümden güncelleme yolunu kontrol edin. Önceki manifest sürümü sayısal olarak daha yüksekti.
