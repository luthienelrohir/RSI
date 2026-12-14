# RSI Radar

Kişisel çoklu zaman dilimi RSI radarı. Seçili enstrümanların **1 saatlik, 4 saatlik,
günlük, haftalık ve aylık** RSI(14) değerlerini hesaplar; uç bölgeleri, uyumsuzlukları,
dönüş sinyallerini ve bu koşulların geçmişte nasıl sonuçlandığını gösterir.

Site: `index.html` → GitHub Pages. Tüm hesaplama sunucu tarafında (GitHub Actions)
yapılır, sayfa yalnız hazır JSON okur.

## Ne hesaplanır

| Konu | Yöntem |
|---|---|
| RSI | Wilder, periyot 14. Oluşan mum dahil (MT5 ile aynı) ve yalnız kapanmış mum ayrı ayrı. |
| 4 saatlik | Saatlik barlardan UTC 00/04/08… hizasında türetilir (ek API kotası harcamaz). |
| Haftalık / aylık | Günlük barlardan takvim bazlı toplanır. |
| MTF skoru | Ağırlıklar 1S %5, 4S %10, 1G %20, 1H %30, 1A %35. Eksik dilim ağırlıktan düşülür ve "Ekstrem" sınıfı verilmez. |
| Uyumsuzluk | Pivot tabanlı (varsayılan sol 5 / sağ 5). Sinyal tarihi ile doğrulama tarihi ayrı tutulur; onaylanmamış pivotlar ayrı gösterilir. |
| Dönüş teyidi | 30/20 geri kırılımı, 3 mumluk yön, pozitif uyumsuzluk, düşen tepenin kırılması, haftalık RSI dönüşü. |
| Tarihsel yüzdelik | Her zaman dilimi için tüm geçmişin RSI dağılımındaki konum. |
| Backtest | Koşul bazlı, look-ahead'siz; giriş sinyalden sonraki barın açılışı. |

## Dosya düzeni

```
index.html                 panel (sekmeler, detay ekranı, risk simülatörü)
assets/risk.js             kaldıraç/teminat hesapları (sayfa ve testler ortak kullanır)
instruments.json           enstrüman listesi (p: "td" Twelve Data, "bn" Binance)
data.json                  canlı tarama çıktısı (saatlik)
data/history/<ID>.json     günlük OHLC geçmişi (artımlı güncellenir)
data/chart/<ID>.json       detay grafiği için son barlar + günlük RSI
data/backtest/<ID>.json    koşul bazlı tarihsel testler
data/percentiles/<ID>.json RSI dağılımı ve 101 noktalı kuantil ızgarası
data/similarity/<ID>.json  benzer tarihsel senaryolar
data/track.json            son 7 günün RSI anlık görüntüleri (değişim takibi)
data/meta.json             geçmiş veri kapsamı
scripts/lib/               RSI, zaman dilimi, skor, backtest, sağlayıcı modülleri
scripts/selftest.mjs       birim testleri
scripts/offline-test.mjs   ağsız uçtan uca boru hattı testi
```

## İşler

| Workflow | Ne zaman | Ne yapar | Kota |
|---|---|---|---|
| `scan.yml` | saat başı (cron-job.org tetikler) | saatlik veri çeker, 5 dilimde RSI + skor + uyumsuzluk + alarm | 13 kredi |
| `history.yml` | her gün UTC 03:40 | günlük geçmişi artımlı günceller, yüzdelik + benzerlik üretir; pazar günleri ve elle çalıştırmada backtest de | 13 kredi |

Twelve Data ücretsiz plan: 800 kredi/gün, 8 kredi/dakika.
Günlük toplam ≈ 330 kredi. Saatlik tarama günlük seriyi `data/history` içinden okuduğu
için her taramada geçmiş yeniden indirilmez.

İlk kurulumda geçmişi doldurmak için: Actions → **Tarihsel veri** → Run workflow →
`full` kutusunu işaretle.

## Secret'lar

| Secret | Zorunlu | Açıklama |
|---|---|---|
| `TWELVEDATA_KEY` | evet | twelvedata.com ücretsiz API anahtarı |
| `TELEGRAM_BOT_TOKEN` | hayır | alarm bildirimleri için bot token'ı |
| `TELEGRAM_CHAT_ID` | hayır | bildirimlerin gideceği sohbet |

Hiçbir gizli bilgi sayfaya yazılmaz.

## Alarm kuralları

3/5, 4/5, 5/5 aşırı satım veya alım · haftalık RSI < 25 / > 75 · aylık RSI < 30, < 25 (ve simetrikleri) ·
skor > 80 · pozitif/negatif uyumsuzluk · RSI'ın 30 üstüne / 70 altına dönmesi ·
tarihsel %1 bölgesine giriş · dönüş teyidi.

Bir alarm yalnız **kapalı → açık** geçişinde gönderilir; koşul kapanınca yeniden kurulur.
`REALERT_HOURS` sıfırdan büyükse açık alarm o süre sonunda hatırlatılır.

## Bilinen veri sınırları

- Endeks ve emtia CFD'leri ücretsiz planda bulunmadığı için aynı piyasayı izleyen **ETF**
  vekilleri kullanılır (arayüzde `ETF` etiketiyle). RSI çok yakındır, birebir değildir.
- Saatlik ve 4 saatlik **geçmiş** veri saklanmaz; bu yüzden backtest, yüzdelik ve benzerlik
  analizleri yalnız günlük/haftalık/aylık RSI ile yapılır. Günlük veriden saatlik RSI üretilmez.
- Backtest sonuçlarına spread, swap ve komisyon dahil değildir.
- Forex, kripto, emtia ve endekslerin işlem saatleri farklıdır; günlük barlar UTC gününe göre gruplanır.

## Testler

```bash
node scripts/selftest.mjs      # 68 birim testi: RSI, pivot, uyumsuzluk, skor, backtest, risk
node scripts/offline-test.mjs  # sentetik veriyle backfill → analytics → scan boru hattı
```

Yatırım tavsiyesi değildir. Skorlar RSI uçluğunu ölçer, başarı olasılığı göstermez.
