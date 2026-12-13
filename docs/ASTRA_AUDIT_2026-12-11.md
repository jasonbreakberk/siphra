# Siphra — Alpha/Beta öncesi mühendislik denetimi

**İncelenen commit:** `d4dbd3c`  
**Tarih:** 11 Aralık 2026  
**Karar:** 🔴 **Şu haliyle herkese açık Beta yayımlamazdım.**

Siphra'nın temel mimarisi ciddi emek verilmiş bir seviyede. Özellikle segment yönetimi, SHA-256 doğrulaması, atomik dosya işlemleri ve masaüstü motorunun kimlik kontrolü iyi düşünülmüş. Ancak gerçek kullanıcıların karşılaşabileceği veri kaybı, sessiz ayar kaybı, çalışmayan zamanlama ve indirme devri sorunları bulunuyor.

| Öncelik | Bulgu | Yayın kriteri |
|---|---:|---|
| 🔴 P0 — Kritik | 3 | Public Alpha öncesinde çözülmeli |
| 🟠 P1 — Yüksek | 10 | Beta öncesinde çözülmeli |
| 🟡 P2 — Orta | 10 | Alpha sürecinde çözülmeli |
| 🔵 P3 — Sürüm ve marka | 3 | İlk paketlemeden önce ele alınmalı |
| **Toplam** | **26** | |

**Doğrulama yöntemi:** Kaynak kodu incelemesi, bileşenler arası kontrol, 13 JavaScript dosyasının sözdizimi testi, SHA-256 dosya karşılaştırmaları ve bellekte izole davranış testleri yaptım. Gerçek tarayıcı, WebView2, Windows Registry ve ağ üzerinden uçtan uca test yapmadım. Yarış koşullarını kod üzerinden tespit ettim.

Aşağıdaki bütün yollar proje köküne göredir. Hiçbir dosyayı değiştirmedim.

---

# 🔴 P0 — Kritik yayın engelleri

## 01. İptal işlemi başka bir indirmenin geçici dosyasını silebiliyor

**Dosya:** `src/engine/store.js:2153–2155, 2306–2357, 2364–2379`

**Durum:** ✅ İzole testle doğrulandı.

Temizlik fonksiyonu görev kimliğine bağlı geçici dosyaları sildikten sonra aşağıdaki genel isimleri de silme listesine ekliyor.

```js
candidates.add(`${task.savePath}.voltdm.part`);
candidates.add(`${task.savePath}.voltdm.json`);
candidates.add(`${task.savePath}.part`);
candidates.add(`${task.savePath}.ytdl`);
```

Bu dosyaların gerçekten ilgili göreve ait olduğu doğrulanmıyor. `isPathReserved()` yalnızca Siphra'nın bildiği rezervasyonları kontrol ediyor.

**Gerçek senaryo**

1. Siphra `sample.iso` indirmesine başlıyor.
2. Başka bir program aynı klasörde `sample.iso.part` oluşturuyor.
3. Kullanıcı Siphra indirmesini iptal ediyor.
4. Diğer programa ait geçici dosya da silinebiliyor.

Bellekte yaptığım temizlik testinde `sample.iso.part` ve `sample.iso.ytdl` gerçekten silme listesine girdi. Fiziksel silme işlemi gerçekleştirilmedi.

**Düzeltme planı**

- Yalnızca görev kimliğine bağlı dosyaları otomatik temizle.
- Eski formatlı geçici dosyalarda sahiplik işaretini doğrula.
- Sahipliği kanıtlanamayan komşu dosyalara dokunma.
- Harici `.part` dosyasının iptal sonrasında korunduğunu test et.

---

## 02. Tarayıcı indirmesi, Siphra görevi kesinleşmeden iptal edilebiliyor

**Dosyalar**

- `extensions/chromium/background.js:1562–1577`
- `extensions/firefox-zen/background.js:1562–1577`
- `src/server/index.js:3904–3927, 4915–4949`
- `src/engine/store.js:1828–1845`

Uzantı, masaüstüne gönderilen istek zaman aşımına uğradığında görev durumunu kontrol ediyor.

```js
if (jobCheck && jobCheck.ok &&
    (jobCheck.accepted || jobCheck.exists || jobCheck.download)) {
  await cancelAndEraseBrowserDownload(item.id);
}
```

Sunucu ise henüz görev oluşturulmamışken bile aşağıdaki yanıtı verebiliyor.

```js
accepted: !inflight.canceled,
status: inflight.status,
download: null
```

Üstelik başarısız olmuş ancak iptal edilmemiş bir `bridgeEntry` de `accepted: true` döndürebiliyor.

Normal başarılı yanıt yolunda da görev `sync: false` ile oluşturuluyor. Disk kaydı sonradan gerçekleştiriliyor.

**Sonuç:** Tarayıcının indirmesi iptal edilip geçmişten silinirken Siphra tarafında kalıcı ve çalışabilir bir görev bulunmayabilir. Tek kullanımlık indirme bağlantılarında kullanıcı dosyaya tekrar erişemeyebilir.

**Düzeltme planı**

- `accepting`, `persisted`, `failed`, `canceled` durumlarını açıkça ayır.
- Tarayıcı indirmesini yalnızca kalıcı kayıt tamamlandığında ve gerçek `download.id` mevcutken iptal et.
- Başarısız görevlerde `accepted: false` döndür.
- Zaman aşımında belirsiz durumları sınırlı süre boyunca tekrar sorgula.

---

## 03. HTTP doğrulama ve dosya yayımlama sırasında pause/cancel yarışı

**Dosya:** `src/engine/httpDownloader.js:5289–5437, 5518–5531, 5588–5611, 5953–5987`

Dosya doğrulandıktan sonra nihai konumuna taşınıyor.

```js
const publishedPath = await this._publishTempFileSafely(sha256);

if (!publishedPath || this._isAbortedOrPaused()) {
  return this.getSnapshot();
}

this._published = true;
```

İşletim sistemi dosyayı başarıyla taşıdıktan sonra JavaScript'in kontrolü tekrar almasına kadar geçen aralıkta kullanıcı duraklatma veya iptal işlemi başlatabiliyor.

**Olası sonuçlar**

- Dosya tamamen indirilmiş olmasına rağmen görev duraklatılmış görünüyor.
- Geçici dosya artık mevcut olmadığı için devam ettirme başarısız oluyor.
- Tekrar denemede ikinci bir dosya oluşturulabiliyor.
- İptal edilmiş görev nihai dosyayı klasörde bırakabiliyor.

**Düzeltme planı**

- Dosyanın nihai konuma taşınmasını ayrı bir `publishing` durumu olarak yönet.
- Bu kritik aşamada pause/cancel işlemlerini sıraya al.
- Başarılı dosya taşınmasını geri alınamaz tamamlanma noktası olarak kabul et.
- `rename`, `link` ve kopyalama yollarının tamamında aynı durum geçişini uygula.

Bu yarış koşulunun kod yolu doğrulandı. Gerçek disk üzerinde zamanlama testi gerekiyor.

---

# 🟠 P1 — Yüksek öncelikli hatalar

## 04. Zamanlanmış indirmeler otomatik başlamıyor

**Dosyalar**

- `src/ui/app.js:3688–3701`
- `src/server/index.js:3666–3670, 3785–3788, 3865–3868, 4033–4042`
- `src/engine/store.js:2691–2694, 2821–2825`

**Durum:** ✅ İzole testle doğrulandı.

UI gelecek tarih seçildiğinde şunu yapıyor.

```js
const effectiveAutoStart =
  scheduledAt && Number.isFinite(scheduledAt)
    ? false
    : autoStart;
```

Sunucu da `autoStart: false` geldiğinde görevi `paused` durumuna getiriyor.

Zamanlayıcı ise yalnızca `queued` görevleri inceliyor.

**Sonuç:** İndirme zamanı geldiğinde hiçbir şey olmuyor.

Yaptığım testte zamanı geçmiş `paused` görev için oluşan çalışma kuyruğu `[]` oldu.

**Düzeltme:** Gelecekte başlayacak görevleri `queued` durumunda, `scheduledAt` alanıyla sakla. Kullanıcının özellikle duraklattığı görevleri ayrı tut. Mevcut hatalı kayıtlar için kontrollü bir geçiş planla.

---

## 05. Kurulum sihirbazı ayarları kaydetmeden başarıyla kapanıyor

**Dosyalar**

- `src/ui/app.js:1134–1139, 5615–5621, 6013–6061, 6143–6164`
- `src/ui/index.html:1636–1940`

**Durum:** ✅ İzole testle doğrulandı.

`finishOnboarding()` önce yerel durumu değiştiriyor ve turu tamamlanmış olarak işaretliyor. Ardından sunucu çevrimiçiyse kaydetmeye çalışıyor.

```js
closeOnboarding(true);

if (state.health.online) {
  apiFetch('/api/settings', ...)
    .catch(() => {});
}
```

İlk açılışta `refreshAll()` beklenmediğinden bağlantı bilgisi henüz gelmemiş olabilir.

**Test sonucu**

```text
seen: true
posts: 0
```

Kullanıcı ayarlarını seçmiş, tur tamamlanmış, fakat sunucuya hiçbir kayıt isteği gitmemiş.

**Düzeltme:** Kaydetme isteğini `await` ile bekle. Başarısızlık durumunda sihirbazı açık tut ve yeniden deneme sun. Yalnızca başarıdan sonra tamamlanma anahtarını yaz.

---

## 06. Kurulum turunu tekrar çalıştırmak özel ayarları bozabiliyor

**Dosyalar**

- `src/ui/app.js:4388–4396, 5597–5601, 6013–6041, 6076–6081`
- `src/engine/store.js:125–156, 1646–1648`

**Durum:** ✅ Özel kategori kaybı izole testle doğrulandı.

Kurulum sihirbazı kategorileri mevcut liste üzerinden güncellemek yerine sabit yedi kategoriden yeniden oluşturuyor.

```js
const updatedCategories = DEFAULT_CATEGORIES_CONFIG.map(...)
```

Store da bu listenin tamamını mevcut kategori koleksiyonunun yerine koyuyor.

Ek olarak tur yeniden açıldığında özel bağlantı sayısı, eşzamanlı indirme sayısı ve hız limiti üç profilden birine yuvarlanıyor.

**Test sonucu:** Eklediğim `personal` kategorisi sihirbaz tamamlandıktan sonra listeden kayboldu.

**Düzeltme**

- Mevcut kategori listesini temel al.
- Yalnızca değiştirilen kategori alanlarını güncelle.
- Kullanıcının özel hız profilini koru.
- Profil seçilmediyse mevcut motor ayarlarını değiştirme.

---

## 07. HLS birleştirme sırasında disk hatası görevi sonsuza kadar bekletebiliyor

**Dosyalar**

- `src/engine/mediaEngine.js:5389–5422`
- `src/engine/mediaEngine.js:5560–5616`
- `src/server/index.js:6291–6296`

Yazma akışında geri basınç oluştuğunda yalnızca `drain` olayı bekleniyor.

```js
await new Promise((res) =>
  outStream.once('drain', res)
);
```

`error` dinleyicisi ise yazma döngüsü sona erdikten sonra bağlanıyor.

Disk dolması, harici diskin çıkarılması veya yazma izninin kaybedilmesi durumunda `drain` hiç gelmeyebilir.

Sunucunun genel `uncaughtException` işleyicisi hatayı yalnızca kaydettiği için işlem açık kalabilir ve görev takılabilir.

**Düzeltme:** Akış oluşturulduğu anda hata yönetimini kur. `stream.pipeline()`, `finished()` veya hata duyarlı `events.once()` kullan. Hata halinde görev durumunu `failed` yapıp kaynakları kapat.

---

## 08. Eklenti eşleştirmesini kaldırmak kalıcı olmayabiliyor

**Dosyalar**

- `src/server/index.js:1664–1669, 4192–4200, 4612–4620`
- `src/engine/store.js:370`
- `extensions/chromium/background.js:732–754, 791–802, 852–864`
- `extensions/firefox-zen/background.js:732–754, 791–802, 852–864`

Kullanıcı eşleşmiş bir eklentiyi kaldırıyor. Eklenti bir sonraki bağlantı kontrolünde `401` alıyor ve otomatik eşleştirmeyi tekrar çalıştırıyor.

```js
const rePaired = await autoPairExtension(true);
```

Otomatik eşleştirme varsayılan olarak açık.

**Sonuç:** Kullanıcının kaldırdığı tarayıcı tekrar eşleşmiş olarak görünebilir.

**Düzeltme:** Kullanıcının kaldırdığı `clientInstanceId` için kalıcı bir engel kaydı tut. Yeniden eşleştirme için açık kullanıcı işlemi veya manuel kod iste.

---

## 09. Eşleşmiş tarayıcıların disk kaydında eski veri yeni veriyi ezebiliyor

**Dosya:** `src/server/index.js:1428–1465, 1467–1501, 1597–1598, 1664–1669`

İki bağımsız kayıt mekanizması bulunuyor.

- Heartbeat güncellemeleri asenkron kaydediliyor.
- Yeni eşleştirme ve eşleştirme kaldırma senkron kaydediliyor.

Asenkron işlem eski istemci listesini önceden hazırlayabiliyor. Araya senkron kayıt girdikten sonra eski asenkron işlem tamamlanarak daha yeni dosyanın üzerine yazabiliyor.

**Sonuç:** Uygulama yeniden başlatıldığında kaldırılmış eşleşmeler geri gelebilir veya yeni eşleşmeler kaybolabilir.

**Düzeltme:** Bütün eşleşme kayıtlarını tek yazma kuyruğundan geçir. Her kayıt için artan revizyon numarası kullan ve eski revizyonların kaydedilmesini engelle.

---

## 10. Windows başlangıç ayarı başarısız olsa bile başarılı gösteriliyor

**Dosyalar**

- `src/server/index.js:158–228, 5788–5790, 5862–5883`
- `src/ui/app.js:4551, 5309–5325`
- `native/Siphra.Desktop/MainForm.cs:207–247`

Sunucu ayarı öncelikle uygulama verisine kaydediyor.

```js
store.updateSettings(body);

if (typeof body.launchOnStartup === 'boolean') {
  applyWindowsAutostart(body.launchOnStartup, store);
}
```

`applyWindowsAutostart()` başarısız olduğunda `false` döndürüyor. Çağıran taraf sonucu kontrol etmiyor.

Tray menüsü de Registry yazma hatalarını sessizce yutuyor.

**Sonuç:** Kullanıcı başlangıcı etkinleştirdiğini sanıyor ancak Windows açılışında Siphra çalışmıyor.

**Ek sorun:** `Siphra.exe` ve VBS dosyası bulunamadığında bile sunucu var olmayan EXE yolunu döndürüyor.

**Düzeltme:** Başlangıç komutunun mevcut olduğunu doğrula, Registry sonucunu tekrar oku, başarısızlıkta UI'yi gerçek değere döndür ve kullanıcıya hata göster.

---

## 11. Tarayıcının duraklatılamayan indirmelerinde çift indirme riski

**Dosyalar**

- `extensions/chromium/background.js:1497–1566`
- `extensions/firefox-zen/background.js:1497–1566`

```js
try {
  await callApi(api.downloads, 'pause', item.id);
  didPause = true;
} catch {}
```

Duraklatma başarısız olsa bile işlem masaüstüne gönderilmeye devam ediyor.

Bu sırada küçük veya hızlı bir indirme tarayıcıda tamamlanmış olabilir.

Ardından Siphra aynı dosyayı yeniden indiriyor. Tarayıcı tarafındaki iptal hatası da sessizce yutuluyor.

**Düzeltme:** Duraklatma sonrasında `downloads.search()` ile gerçek durumu kontrol et. Tamamlanmış veya güvenilir biçimde devredilemeyen indirmeyi Siphra'ya yeniden gönderme.

---

## 12. Masaüstü ve sunucu farklı port veya API token kullanabiliyor

**Dosyalar**

- `native/Siphra.Desktop/EngineManager.cs:84–98, 178–179, 528–546`
- `src/server/index.js:14, 1694–1704`
- `extensions/chromium/background.js:7, 14, 555`
- `extensions/firefox-zen/background.js:7, 14, 555`

Node sunucusu yeni isimleri önceliklendiriyor.

```js
process.env.SIPHRA_PORT || process.env.VOLTDM_PORT
```

Native uygulama yalnızca `VOLTDM_PORT` okuyor ve ayarlıyor. API token çözümlemesinde de aynı tutarsızlık var.

**Sonuç:** `SIPHRA_PORT` özelleştirilmişse sunucu başarıyla çalışırken masaüstü başka bir portu kontrol edebilir. Kullanıcı motor başlatma hatası alabilir.

**Düzeltme:** Bütün bileşenlerde aynı öncelik sırasını kullan. Yeni `SIPHRA_*` değişkenlerini birincil, eski isimleri geriye dönük uyumluluk seçeneği yap.

---

## 13. Geçici motor yavaşlaması aktif indirmelerin zorla sonlandırılmasına yol açabiliyor

**Dosyalar**

- `native/Siphra.Desktop/MainForm.cs:252–285`
- `native/Siphra.Desktop/EngineManager.cs:114–142, 282–304, 378`

Masaüstü her beş saniyede bir motoru kontrol ediyor. Sağlık isteğinin süresi yaklaşık bir saniyeyle sınırlı.

İlk başarısızlık ardından tekrar yapılan kontrol de başarısız olursa motoru durdurma ve yeniden başlatma süreci başlıyor.

Kapanış yedi saniyede tamamlanamazsa süreç ağacı zorla sonlandırılıyor.

`mediaEngine.js:5414, 5581, 5607` gibi senkron dosya okuma noktaları yoğun disk kullanımında Node olay döngüsünü geciktirebilir.

**Düzeltme**

- Art arda en az üç başarısız sağlık kontrolü bekle.
- Motorun gerçekten kapanmasıyla geçici yanıt gecikmesini ayır.
- Aktif doğrulama ve birleştirme işlemlerinde daha uzun tolerans uygula.
- Yeniden başlatmadan önce görevlerin kaydedildiğini doğrula.

---

# 🟡 P2 — Orta öncelikli hatalar

| # | Bulgu ve kök neden | Dosya ve satırlar | Düzeltme |
|---|---|---|---|
| 14 | **Kuyruğa Ekle düğmesi görevi duraklatıyor.** `autoStart:false` doğrudan `paused` olarak yorumlanıyor. | `src/ui/index.html:889`, `src/ui/app.js:3638–3656, 5085`, `src/server/index.js:3785, 3865` | `queued` ve `paused` durumlarını API'de açıkça ayır. |
| 15 | **Kalıcı bellek büyümesi.** `taskClientOwners` ve `bridgeJobClientOwners` map'lerine yeni kayıtlar ekleniyor, görev silindiğinde temizlenmiyor. | `src/server/index.js:1680–1681, 3809–3810, 3893–3914` | Görev silme, geçmiş temizleme ve başarısız kabul yollarında map kayıtlarını kaldır. |
| 16 | **Başarısız köprü işleri bellekte tutuluyor.** Reddedilmiş Promise aynı `clientJobId` ile yeniden kullanılıyor. 500 kayıt sınırı eski aktif işi de silebiliyor. | `src/server/index.js:3586–3597, 3916–3926` | Aktif ve tamamlanmış işleri ayır. Başarısızlığı yeniden denenebilir yap ve tamamlanan kayıtlara TTL uygula. |
| 17 | **Kategori seçimi tutarsız.** Devre dışı bir kategori uzantıyla eşleşince `break` kullanılıyor. Sonraki etkin kategoriye bakılmıyor. | `src/engine/categorizer.js:870–878, 902–915` | Devre dışı kategoriler için `continue` kullan. Dosya adı ve URL eşleştirmesini tek fonksiyonda birleştir. |
| 18 | **Kurulum ekranı çevrimdışı tarayıcıları canlı bağlı gösteriyor.** Sunucu `activeCount` sağlıyor ancak UI toplam eşleşme sayısını kullanıyor. | `src/server/index.js:1607–1647, 4581–4585`, `src/ui/app.js:1607–1619, 5711–5715, 5782–5789` | Eşleşmiş ve yakın zamanda aktif tarayıcı sayılarını ayrı göster. |
| 19 | **Kurulum sırasında yeni eşleşme otomatik görünmeyebiliyor.** Sunucunun gönderdiği `paired_clients:updated` mesajı UI olay işleyicisinde ele alınmıyor. | `src/server/index.js:4289, 4376, 4619`, `src/ui/app.js:1910–2026, 5741–5755` | WebSocket/SSE olayına işleyici ekle ve tur açıkken ilgili listeyi yenile. |
| 20 | **Kategori önizlemesi gerçeği yansıtmıyor.** Özel klasör adı ve devre dışı bırakılan kategoriler önizleme yoluna uygulanmıyor. | `src/ui/app.js:1294–1297, 5651–5657, 5679–5687, 6133–6139` | Önizlemeyi güncel taslak ayarlar ve gerçek kategori kuralları üzerinden üret. |
| 21 | **YouTube gibi SPA sitelerinde yeni video için ön sorgulama atlanıyor.** `prefetchedVideos` aynı HTML video nesnesini sonsuza kadar sorgulanmış sayıyor. | `extensions/shared/content-overlay.js:60, 2126–2149, 2853–2868` | `WeakMap<video, URL>` kullan. URL veya kaynak değiştiğinde ön sorgulamayı yenile. |
| 22 | **Video yakalayıcı eski sekme içeriğini yeni sayfaya taşıyabiliyor.** Asenkron başlık işlemleri sürerken sekme değişirse eski yanıt yeniden listeye ekleniyor. | Her iki `background.js:1273–1316, 1386–1414` | Sekme başına navigasyon sayacı tut. Asenkron işlemin sonunda sayacı tekrar kontrol et. |
| 23 | **İkinci uygulama açılışında pencereyi gösterme sinyali kaybolabiliyor.** İlk pencerenin handle'ı hazır değilken gelen aktivasyon işareti tüketiliyor. | `native/Siphra.Desktop/Program.cs:24–30`, `native/Siphra.Desktop/MainForm.cs:65–69, 541–555` | Bekleyen aktivasyonu sakla ve `OnHandleCreated` veya `Shown` sonrasında uygula. |

### 17 numaralı bulgunun test sonucu

Aynı `.abc` uzantısını önce devre dışı video kategorisine, ardından etkin müzik kategorisine ekledim.

| Girdi | Gerçek sonuç |
|---|---|
| Dosya adı `clip.abc` | `other` |
| URL `https://example.org/clip.abc` | `music` |

Aynı uzantı iki farklı kod yolunda farklı kategorilere yönlendiriliyor.

---

# 🔵 P3 — Versiyon ve marka kalıntıları

## 24. Ürün hâlâ kararlı `1.0.0` olarak tanımlanıyor

| Dosya | Satır | Mevcut değer |
|---|---:|---|
| `package.json` | 4 | `1.0.0` |
| `src/server/index.js` | 16 | `1.0.0` |
| `src/ui/index.html` | 1378 | `Siphra v1.0.0` |
| `src/ui/app.js` | 5355 | `1.0.0` fallback |
| `extensions/chromium/manifest.json` | 5 | `1.0.0` |
| `extensions/firefox-zen/manifest.json` | 5 | `1.0.0` |
| Her iki `background.js` | 309, 315 | `1.0.0` fallback |
| `native/Siphra.Desktop/Siphra.Desktop.csproj` | 21–23 | `1.0.0` / `1.0.0.0` |

### Önerdiğim sürüm şeması

| Bileşen | Public Alpha |
|---|---|
| Ürün adı | **Siphra Alpha** |
| SemVer | `0.1.0-alpha.1` |
| Windows FileVersion | `0.1.0.1` |
| Extension version | `0.1.0.1` |
| Kullanıcıya gösterilen sürüm | `v0.1.0 Alpha 1` |
| Portable paket | `Siphra-0.1.0-alpha.1-win-x64.zip` |

Tarayıcı manifestlerinin sayısal sürüm alanlarına doğrudan `-alpha` eklenmemeli. Yayın kanalı gösterimini ayrı yönetmek daha doğru.

Daha önce `1.0.0` paketini yüklemiş kullanıcılar varsa sürüm düşürmenin güncelleme davranışı ayrıca ele alınmalı.

---

## 25. VoltDM iç isimleri çok sayıda bileşende yaşamaya devam ediyor

| Dosya | Satırlar | Kalıntı |
|---|---|---|
| `src/engine/httpDownloader.js` | 2311–2320 | `.voltdm` geçici dosyaları |
| `src/engine/mediaEngine.js` | 4315, 4830–4831 | `.voltdm-staging`, `.voltdm.hls` |
| `src/engine/mediaEngine.js` | 5752–5754, 5859–5912 | `VOLTDM_PROG`, `VOLTDM_POST`, `VOLTDM_FILE` |
| `src/engine/store.js` | 808 | `voltdm.lock` |
| `native/Siphra.Desktop/EngineManager.cs` | 572 | `voltdm-engine.log` |
| `native/Siphra.Desktop/MainForm.cs` | 315 | `voltdm-ui.log` |
| `extensions/shared/content-overlay.js` | 5–6, 1427–1433 | `__VOLTDM_OVERLAY_LOADED__`, `voltdm-overlay-root` |
| Her iki `background.js` | 343–379, 404–420 | `voltdmSettings`, `voltdmExtensionToken` |
| `src/ui/app.js` | 1088, 1400–1420, 5619 | Eski depolama anahtarları |

**Önemli:** Bunların tamamı işlevsel hata sayılmaz. Bazıları mevcut indirmelere devam edebilmek ve eski ayarları okuyabilmek için gerekli.

Toplu `VoltDM → Siphra` değiştirmesi yapılmamalı.

Yeni kayıtları Siphra adıyla oluşturup eski kayıtları okuyabilen, sürümlendirilmiş bir geçiş uygulanmalı. Özellikle `.voltdm` dosyaları ve eşleştirme bilgileri korunmalı.

`Strata` kullanımlarını da inceledim. İncelenen çalışma kodunda karşılaştığım kullanımlar eski Windows başlangıç kayıtlarını temizleme amaçlıydı.

---

## 26. Alpha için fazla iddialı kullanıcı metinleri

**Dosyalar**

- `extensions/chromium/manifest.json:6`
- `extensions/firefox-zen/manifest.json:6`
- `src/ui/app.js:529–530, 1037–1038, 5597–5601`
- `src/ui/index.html:1703–1711`

Manifestlerde “IDM seviyesinde” ve “evrensel video yakalayıcı” ifadeleri kullanılıyor. Kurulum ekranında da sabit simülasyon hızları ve otomatik eşleşmenin her durumda aktif olduğu izlenimini veren açıklamalar bulunuyor.

Örneğin Turbo profilinde gösterilebilecek hız değeri önceden tanımlanmış.

```js
turbo: {
  connections: 16,
  maxConcurrent: 4,
  demoMaxSpeed: 128
}
```

**Düzeltme planı**

- Simülasyonu açıkça **Demo / Simülasyon** olarak etiketle.
- Hızın internet bağlantısı ve kaynak sunucuya bağlı olduğunu belirt.
- Otomatik eşleşme kapalıysa doğru açıklamayı göster.
- Desteklenmeyen video kaynaklarını ve Alpha sınırlamalarını açıkça ifade et.

---

# Tarayıcı eklentileri — Parite denetimi

Dosyaları SHA-256 üzerinden karşılaştırdım.

| Dosya | Chromium ↔ Firefox/Zen |
|---|---|
| `background.js` | ✅ Birebir aynı |
| `popup.js` | ✅ Birebir aynı |
| `popup.html` | ✅ İçerik aynı |
| `content-overlay.js` | ✅ Birebir aynı |
| Shared overlay ↔ iki paket | ✅ Birebir aynı |

### Manifest farklılıkları

| Özellik | Chromium | Firefox / Zen |
|---|---|---|
| Manifest | V3 | V2 |
| Background | Service worker | Persistent script |
| Downloads | ✅ | ✅ |
| WebRequest | ✅ | ✅ |
| Cookies | ✅ | ✅ |
| Storage | ✅ | ✅ |
| Alarms | ✅ | ✅ |
| All frames | ✅ | ✅ |
| Firefox minimum sürüm | — | 109.0 |

İzin listelerinde belirgin eksiklik veya kopyalar arasında sürüm kayması bulmadım.

### Yayın öncesinde gerçek tarayıcıda doğrulanması gerekenler

Aşağıdakileri kesinleşmiş hata sayısına dahil etmedim.

- Firefox `browser.*` API'sinde callback kullanan `tabs.sendMessage()` çağrıları, her iki `background.js:457–463, 1321–1325`.
- Chromium service worker kapandıktan sonra oturum bilgilerinin geri yüklenmesi, `background.js:482–508`.
- Firefox'ta Chromium'a özgü `onDeterminingFilename` desteği bulunmadığı durumda dinamik indirme adreslerinin yakalanması, `background.js:1599–1617`.
- Arka plan sekmelerinde `requestAnimationFrame` gecikmesi sırasında biriken DOM değişiklikleri, `content-overlay.js:2880–2892`.
- Floating button sürüklenirken pencerenin odağını kaybetmesi, `content-overlay.js:2441–2530`.
- Gerçek Firefox/Zen paketinin imza ve normal kurulum davranışı.

---

# Doğrulama özeti

| Kontrol | Sonuç |
|---|---|
| 13 JavaScript dosyasının syntax kontrolü | ✅ Geçti |
| Extension kaynaklarının SHA-256 karşılaştırması | ✅ Geçti |
| UI'daki doğrudan ID seçicilerinin HTML karşılığı | ✅ Eksik ID bulunmadı |
| İptalde yabancı geçici dosya koruması | ❌ Başarısız |
| Zamanlanmış görevin kuyruğa girmesi | ❌ Başarısız |
| Çevrimdışı onboarding kaydı | ❌ Başarısız |
| Onboarding özel kategori koruması | ❌ Başarısız |
| Kategori eşleştirme tutarlılığı | ❌ Başarısız |
| Gerçek HTTP kesinti/devam testi | ⚪ Çalıştırılmadı |
| Gerçek Chrome / Zen / Firefox testi | ⚪ Çalıştırılmadı |
| Native Windows / WebView2 testi | ⚪ Çalıştırılmadı |
| Tam E2E test paketi | ⚪ Çalıştırılmadı |

Tam test paketini çalıştırmadım çünkü bu aşamada dosya oluşturulmamasını istedin. İzole testler bellekte çalıştırıldı.

---

# Önerilen düzeltme sırası

### Sprint 1 — Dosya güvenilirliği

- [ ] #01 Geçici dosya sahipliği
- [ ] #02 Güvenilir tarayıcı indirme devri
- [ ] #03 HTTP publish/pause/cancel yarışı
- [ ] #07 HLS yazma hataları
- [ ] #11 Çift indirme engelleme

### Sprint 2 — Temel kullanıcı deneyimi

- [ ] #04 Zamanlanmış indirmeler
- [ ] #05–06 Onboarding kaydı ve ayar koruması
- [ ] #10 Windows başlangıç ayarı
- [ ] #14 Kuyruk davranışı
- [ ] #17–20 Kategori ve eşleştirme ekranları

### Sprint 3 — Tarayıcı ve masaüstü kararlılığı

- [ ] #08–09 Eşleştirme yaşam döngüsü
- [ ] #12–13 Motor portu ve yeniden başlatma
- [ ] #15–16 Bellek temizliği
- [ ] #21–23 Floating button, video yakalama ve pencere aktivasyonu

### Sprint 4 — Public Alpha

- [ ] #24–26 Sürüm, marka ve dürüst ürün açıklamaları
- [ ] Temiz Windows kurulum testi
- [ ] Gerçek tarayıcı entegrasyon testleri
- [ ] Ağ kesintisi, disk dolması ve uygulama çökmesi testleri
- [ ] En az 24 saatlik uzun süreli çalışma testi

---

## Nihai değerlendirmem

| Yayın seviyesi | Kararım |
|---|---|
| Kişisel kullanım | 🟡 Yedekli ve dikkatli kullanım |
| Kapalı test | 🟡 Kontrollü test yapılabilir |
| Public Alpha | 🔴 Önce kritik hatalar giderilmeli |
| Public Beta | 🔴 Henüz hazır değil |
| Stable v1.0.0 | 🔴 Erken |

Harun, benim en çok önem verdiğim üç konu **başka dosyaların silinme ihtimali, tarayıcıdan indirmenin güvenilir şekilde devralınması ve tamamlanmış dosyanın yanlış görev durumunda kalması**.

Bir indirme yöneticisinde kullanıcının güvenini belirleyen ilk şey, dosyasının güvende olmasıdır. Bunları çözdükten sonra Siphra'yı `0.1.0 Alpha 1` olarak yayımlamak çok daha savunulabilir olur.

**Bu denetimde kaynak koduna, ayarlara, Registry'ye veya Obsidian notlarına hiçbir değişiklik yapmadım.**