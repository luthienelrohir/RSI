# RSI Radar

Kişisel RSI takip paneli. Seçili enstrümanların **saatlik / günlük / haftalık / aylık**
RSI(14) değerlerini hesaplar; dört zaman dilimi de aynı uçta buluştuğunda alarm verir.

- **Site:** GitHub Pages (`index.html`) — `data.json` dosyasını okur.
- **Tarama:** `.github/workflows/scan.yml`, hafta içi saat başı çalışır.
- **Enstrümanlar:** `instruments.json` içinde; `p: "td"` Twelve Data, `p: "bn"` Binance.

## Gerekli secret'lar

| Secret | Zorunlu | Açıklama |
|---|---|---|
| `TWELVEDATA_KEY` | evet | twelvedata.com ücretsiz API anahtarı |
| `TELEGRAM_BOT_TOKEN` | hayır | @BotFather'dan alınan bot token'ı |
| `TELEGRAM_CHAT_ID` | hayır | Bildirimlerin gideceği sohbet kimliği |

Telegram secret'ları tanımlı değilse bildirim adımı sessizce atlanır.

## Kota

Twelve Data ücretsiz plan: 800 kredi/gün, 8 kredi/dakika.
Twelve Data'dan çekilen her enstrüman tarama başına 2 kredi harcar;
Binance enstrümanları ücretsizdir. Varsayılan liste ve saatlik tempo kotanın altında kalır.

Yatırım tavsiyesi değildir.
