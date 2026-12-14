/* Veri kaynakları: Twelve Data (ücretli olmayan plan) ve Binance (anahtarsız).
   Kredi sınırı dakikada 8 olduğu için istekler sıraya alınır. */

const KEY = process.env.TWELVEDATA_KEY || "";
const FIXTURES = process.env.RSI_FIXTURES || "";   // test kapısı: ağ yerine dosyadan oku
const PER_MIN = Number(process.env.TD_PER_MIN || 8);
const sleep = ms => new Promise(r => setTimeout(r, ms));

let credits = [];
export let creditsUsed = 0;
async function slot() {
  for (;;) {
    const now = Date.now();
    credits = credits.filter(t => now - t < 61000);
    if (credits.length < PER_MIN) { credits.push(now); creditsUsed++; return; }
    await sleep(2000);
  }
}
export function creditReport() { return creditsUsed; }

async function fromFixture(sym, interval) {
  const fs = await import("node:fs/promises");
  const safe = sym.replace(/[^A-Za-z0-9]/g, "_");
  const raw = await fs.readFile(`${FIXTURES}/${safe}.${interval}.json`, "utf8");
  return JSON.parse(raw);
}

async function getJson(url, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { "user-agent": "rsi-radar" } });
      if (r.status === 429) { await sleep(8000 * (i + 1)); last = new Error("429"); continue; }
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
    } catch (e) { last = e; await sleep(1500 * (i + 1)); }
  }
  throw last || new Error("istek başarısız");
}

const toBar = v => {
  let s = v.datetime.replace(" ", "T");
  if (s.length <= 10) s += "T00:00:00";
  return { t: Date.parse(s + "Z"), open: +v.open, high: +v.high, low: +v.low, close: +v.close };
};

/** Twelve Data zaman serisi. interval: 1h | 1day */
export async function tdSeries(sym, interval, outputsize) {
  if (FIXTURES) { creditsUsed++; return (await fromFixture(sym, interval)).slice(-outputsize); }
  if (!KEY) throw new Error("TWELVEDATA_KEY tanımlı değil");
  await slot();
  const u = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(sym)}`
          + `&interval=${interval}&outputsize=${outputsize}&order=ASC&timezone=UTC&apikey=${KEY}`;
  const j = await getJson(u);
  if (j.status === "error") throw new Error(j.message || "Twelve Data hatası");
  if (!j.values?.length) throw new Error("veri yok");
  return j.values.map(toBar).filter(b => Number.isFinite(b.close) && Number.isFinite(b.t));
}

const BN_HOSTS = ["https://data-api.binance.vision", "https://api.binance.com"];
const bnBar = k => ({ t: k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4] });

/** Binance klines. interval: 1h | 1d */
export async function bnSeries(sym, interval, limit, startTime) {
  if (FIXTURES) {
    const all = await fromFixture(sym, interval === "1d" ? "1day" : interval);
    const f = startTime ? all.filter(b => b.t >= startTime) : all;
    return f.slice(0, limit);
  }
  let last;
  for (const h of BN_HOSTS) {
    try {
      let u = `${h}/api/v3/klines?symbol=${sym}&interval=${interval}&limit=${limit}`;
      if (startTime) u += `&startTime=${startTime}`;
      const j = await getJson(u, 2);
      if (!Array.isArray(j)) throw new Error("beklenmeyen yanıt");
      return j.map(bnBar).filter(b => Number.isFinite(b.close));
    } catch (e) { last = e; }
  }
  throw last || new Error("Binance erişilemedi");
}

/** Binance'te mümkün olan en uzun günlük geçmiş (1000'lik sayfalarla). */
export async function bnDailyHistory(sym, fromMs) {
  const out = [];
  let cursor = fromMs ?? Date.UTC(2015, 0, 1);
  for (let page = 0; page < 20; page++) {
    const chunk = await bnSeries(sym, "1d", 1000, cursor);
    if (!chunk.length) break;
    for (const b of chunk) if (!out.length || b.t > out[out.length - 1].t) out.push(b);
    if (chunk.length < 1000) break;
    cursor = chunk[chunk.length - 1].t + 864e5;
    if (cursor > Date.now()) break;
  }
  return out;
}

/** Enstrümanın sağlayıcısına göre saatlik seri. */
export const hourly = (it, n = 500) =>
  it.p === "bn" ? bnSeries(it.sym, "1h", n) : tdSeries(it.sym, "1h", n);

/** Enstrümanın sağlayıcısına göre günlük seri. */
export const daily = (it, n = 1500) =>
  it.p === "bn" ? bnSeries(it.sym, "1d", Math.min(n, 1000)) : tdSeries(it.sym, "1day", n);
