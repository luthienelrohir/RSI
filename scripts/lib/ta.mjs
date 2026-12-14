/* Teknik gösterge çekirdeği — Wilder RSI, pivotlar, uyumsuzluklar.
   Tüm seriler kronolojik (eski → yeni) sıradadır. */

/** Wilder RSI serisi. Dönüş: closes ile aynı uzunlukta, ısınma bölgesi null. */
export function rsiSeries(closes, period = 14) {
  const n = closes.length;
  const out = new Array(n).fill(null);
  if (n < period + 1) return out;
  let g = 0, l = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) g += d; else l -= d;
  }
  let ag = g / period, al = l / period;
  out[period] = rsiFrom(ag, al);
  for (let i = period + 1; i < n; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + (d > 0 ? d : 0)) / period;
    al = (al * (period - 1) + (d < 0 ? -d : 0)) / period;
    out[i] = rsiFrom(ag, al);
  }
  return out;
}
function rsiFrom(ag, al) {
  if (al === 0) return ag === 0 ? 50 : 100;
  return 100 - 100 / (1 + ag / al);
}

/** Serinin son RSI değeri (yoksa null). */
export function rsiLast(closes, period = 14) {
  const s = rsiSeries(closes, period);
  for (let i = s.length - 1; i >= 0; i--) if (s[i] != null) return s[i];
  return null;
}

/** Onaylanmış pivotlar. left/right kadar komşusundan uç olan barlar.
 *  right bar geleceği gerektirdiği için son `right` bar onaylanmamıştır:
 *  onlar provisional olarak ayrı döner (repaint riski açıkça işaretli). */
export function findPivots(highs, lows, left = 5, right = 5) {
  const n = highs.length;
  const pHigh = [], pLow = [], provHigh = [], provLow = [];
  for (let i = left; i < n; i++) {
    const rAvail = Math.min(right, n - 1 - i);
    if (rAvail < 1) break;
    let isH = true, isL = true;
    for (let k = i - left; k <= i + rAvail; k++) {
      if (k === i) continue;
      if (highs[k] >= highs[i]) isH = false;
      if (lows[k] <= lows[i]) isL = false;
      if (!isH && !isL) break;
    }
    const confirmed = rAvail >= right;
    if (isH) (confirmed ? pHigh : provHigh).push({ i, v: highs[i], rAvail });
    if (isL) (confirmed ? pLow : provLow).push({ i, v: lows[i], rAvail });
  }
  return { highs: pHigh, lows: pLow, provHighs: provHigh, provLows: provLow };
}

const EPS = 1e-12;

/** RSI uyumsuzlukları. bars: {t,high,low,close}[], rsi: aynı uzunlukta seri.
 *  Fiyat pivotunun bulunduğu barın RSI değeri kullanılır (zaman eşlemesi).
 *  Look-ahead yok: onaylı sinyalin doğrulandığı tarih pivot + right bardır. */
export function detectDivergences(bars, rsi, opt = {}) {
  const left = opt.left ?? 5, right = opt.right ?? 5;
  const minGap = opt.minGap ?? 5, maxGap = opt.maxGap ?? 90;
  const maxAge = opt.maxAge ?? 60;          // sinyal bu kadar bardan eskiyse gösterme
  const n = bars.length;
  if (n < left + right + minGap + 2) return [];
  const highs = bars.map(b => b.high), lows = bars.map(b => b.low);
  const pv = findPivots(highs, lows, left, right);
  const out = [];

  const pair = (list, kind) => {
    if (list.length < 2) return;
    const b2 = list[list.length - 1], b1 = list[list.length - 2];
    const gap = b2.i - b1.i;
    if (gap < minGap || gap > maxGap) return;
    const r1 = rsi[b1.i], r2 = rsi[b2.i];
    if (r1 == null || r2 == null) return;
    const age = n - 1 - b2.i;
    if (age > maxAge) return;
    const confirmed = (b2.rAvail ?? right) >= right;
    const base = {
      i1: b1.i, i2: b2.i,
      t1: bars[b1.i].t, t2: bars[b2.i].t,
      p1: b1.v, p2: b2.v, r1: round1(r1), r2: round1(r2),
      barsAgo: age, confirmed,
      confirmT: bars[Math.min(n - 1, b2.i + right)].t,
      confirmPending: Math.max(0, right - (b2.rAvail ?? right))
    };
    if (kind === "low") {
      if (b2.v < b1.v - EPS && r2 > r1 + EPS) out.push({ type: "regular_bullish", dir: "bull", ...base });
      else if (b2.v > b1.v + EPS && r2 < r1 - EPS) out.push({ type: "hidden_bullish", dir: "bull", ...base });
    } else {
      if (b2.v > b1.v + EPS && r2 < r1 - EPS) out.push({ type: "regular_bearish", dir: "bear", ...base });
      else if (b2.v < b1.v - EPS && r2 > r1 + EPS) out.push({ type: "hidden_bearish", dir: "bear", ...base });
    }
  };

  pair(pv.lows, "low");
  pair(pv.highs, "high");
  // onaylanmamış: son provisional pivotu son onaylı pivotla eşle
  const lastProvLow = pv.provLows[pv.provLows.length - 1];
  if (lastProvLow && pv.lows.length) pair([pv.lows[pv.lows.length - 1], lastProvLow], "low");
  const lastProvHigh = pv.provHighs[pv.provHighs.length - 1];
  if (lastProvHigh && pv.highs.length) pair([pv.highs[pv.highs.length - 1], lastProvHigh], "high");

  // aynı tip birden fazla kez girdiyse en yenisini tut
  const seen = new Map();
  for (const d of out) {
    const k = d.type;
    const prev = seen.get(k);
    if (!prev || d.i2 > prev.i2) seen.set(k, d);
  }
  return [...seen.values()];
}

/** Son KAPANMIŞ bardan sonraki Wilder durumu. */
export function wilderState(closes, period = 14) {
  if (!closes || closes.length < period + 1) return null;
  let g = 0, l = 0;
  for (let i = 1; i <= period; i++) { const d = closes[i] - closes[i - 1]; if (d >= 0) g += d; else l -= d; }
  let ag = g / period, al = l / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + (d > 0 ? d : 0)) / period;
    al = (al * (period - 1) + (d < 0 ? -d : 0)) / period;
  }
  return { ag, al, last: closes[closes.length - 1] };
}

/** Bir sonraki barın kapanışı hangi fiyat olursa RSI tam olarak `target` olur.
 *  Tahmin değildir: Wilder formülünün tersten çözümüdür.
 *  Dönüş null ise o seviye tek barda ulaşılamaz. */
export function priceForRsi(closes, period = 14, target = 30) {
  const st = wilderState(closes, period);
  if (!st || target <= 0 || target >= 100) return null;
  const { ag, al, last } = st;
  const k = period - 1;
  // yukarı senaryo: kapanış yükselirse
  const dUp = k * (al * target / (100 - target) - ag);
  if (dUp >= 0) return last + dUp;
  // aşağı senaryo: kapanış düşerse
  const dDn = k * (ag * (100 - target) / target - al);
  if (dDn >= 0) return Math.max(0, last - dDn);
  return null;
}

/** Fiyat ölçeğine göre anlamlı yuvarlama. */
export function roundPx(v) {
  if (v == null || !isFinite(v)) return null;
  const a = Math.abs(v);
  const d = a < 10 ? 5 : a < 100 ? 3 : a < 1000 ? 2 : a < 100000 ? 2 : 1;
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

export const round1 = v => (v == null || !isFinite(v) ? null : Math.round(v * 10) / 10);
export const round2 = v => (v == null || !isFinite(v) ? null : Math.round(v * 100) / 100);

/** Yüzdelik konum: dizideki değerlerin yüzde kaçı v'den küçük. */
export function percentileOf(sorted, v) {
  if (!sorted.length || v == null) return null;
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < v) lo = m + 1; else hi = m; }
  return round1((lo / sorted.length) * 100);
}
export function quantile(sortedAsc, q) {
  if (!sortedAsc.length) return null;
  const pos = (sortedAsc.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  if (lo === hi) return sortedAsc[lo];
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (pos - lo);
}
export function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return quantile(s, 0.5);
}
export const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
