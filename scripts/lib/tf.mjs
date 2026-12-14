/* Zaman dilimi dönüşümleri ve "o gün bilinebilen" RSI serileri.
   Bar: {t:epoch ms UTC, open, high, low, close} — kronolojik. */

export const DAY = 864e5;
export const dayKey   = t => Math.floor(t / DAY);
export const monthKey = t => { const d = new Date(t); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
export function weekKey(t) {                       // ISO hafta (Pazartesi başlangıç)
  return Math.floor((Math.floor(t / DAY) + 3) / 7); // 1970-01-01 Perşembe
}
export const ymd = t => new Date(t).toISOString().slice(0, 10);

function emptyBar(b) { return { t: b.t, open: b.open, high: b.high, low: b.low, close: b.close }; }
function extend(acc, b) {
  if (b.high > acc.high) acc.high = b.high;
  if (b.low  < acc.low)  acc.low  = b.low;
  acc.close = b.close;
}

/** N saatlik barlar (epoch hizalı: UTC 00/04/08… ). */
export function rollupHours(bars, hours) {
  const span = hours * 36e5, out = [];
  let key = null;
  for (const b of bars) {
    const k = Math.floor(b.t / span);
    if (k !== key) { out.push({ ...emptyBar(b), t: k * span }); key = k; }
    else extend(out[out.length - 1], b);
  }
  return out;
}

/** Takvim bazlı toplama: "W" haftalık, "M" aylık. */
export function rollupCalendar(bars, mode) {
  const kf = mode === "W" ? weekKey : monthKey;
  const out = [];
  let key = null;
  for (const b of bars) {
    const k = kf(b.t);
    if (k !== key) { out.push(emptyBar(b)); key = k; }
    else extend(out[out.length - 1], b);
  }
  return out;
}

/** Saatlik barlardan bugünün (UTC) günlük barını kurar. */
export function synthesizeDailyFromHourly(hourly) {
  if (!hourly.length) return null;
  const lastKey = dayKey(hourly[hourly.length - 1].t);
  const todays = hourly.filter(b => dayKey(b.t) === lastKey);
  if (!todays.length) return null;
  const acc = { ...emptyBar(todays[0]), t: lastKey * DAY, synthetic: true, hours: todays.length };
  for (let i = 1; i < todays.length; i++) extend(acc, todays[i]);
  return acc;
}

/** Geçmiş günlük seriye bugünün barını ekler/günceller. */
export function mergeDaily(history, todayBar) {
  if (!todayBar) return history.slice();
  const out = history.slice();
  const k = dayKey(todayBar.t);
  while (out.length && dayKey(out[out.length - 1].t) >= k) out.pop();
  out.push(todayBar);
  return out;
}

/** Wilder RSI'ın artımlı hali — tarihsel "as of" serileri için. */
export class WilderRSI {
  constructor(period = 14) { this.p = period; this.n = 0; this.prev = null; this.ag = 0; this.al = 0; this.val = null; }
  push(close) {
    if (this.prev == null) { this.prev = close; this.n = 0; return this.val; }
    const d = close - this.prev; this.prev = close; this.n++;
    const gain = d > 0 ? d : 0, loss = d < 0 ? -d : 0;
    if (this.n <= this.p) {
      this.ag += gain / this.p; this.al += loss / this.p;
      if (this.n === this.p) this.val = calc(this.ag, this.al);
    } else {
      this.ag = (this.ag * (this.p - 1) + gain) / this.p;
      this.al = (this.al * (this.p - 1) + loss) / this.p;
      this.val = calc(this.ag, this.al);
    }
    return this.val;
  }
}
function calc(ag, al) { if (al === 0) return ag === 0 ? 50 : 100; return 100 - 100 / (1 + ag / al); }

/** Her günlük bar için, O GÜN bilinebilen RSI değerleri.
 *  Günlük: o günün kapanışı dahil. Haftalık/aylık: yalnızca KAPANMIŞ barlar
 *  (içinde bulunulan hafta/ay hariç) — look-ahead ve repaint engellenir. */
export function asOfRsi(daily, period = 14) {
  const n = daily.length;
  const d = new Array(n).fill(null), w = new Array(n).fill(null), m = new Array(n).fill(null);
  const rd = new WilderRSI(period), rw = new WilderRSI(period), rm = new WilderRSI(period);
  let wk = null, mk = null, wClose = null, mClose = null, wVal = null, mVal = null;
  for (let i = 0; i < n; i++) {
    const b = daily[i];
    const nw = weekKey(b.t), nm = monthKey(b.t);
    if (wk !== null && nw !== wk) { wVal = rw.push(wClose); }
    if (mk !== null && nm !== mk) { mVal = rm.push(mClose); }
    wk = nw; mk = nm; wClose = b.close; mClose = b.close;
    d[i] = rd.push(b.close);
    w[i] = wVal; m[i] = mVal;
  }
  return { d, w, m };
}

/** Kapanmış barları döndürür (son bar oluşum hâlindeyse atılır). */
export function dropForming(bars, mode, nowMs = Date.now()) {
  if (!bars.length) return bars;
  const kf = mode === "W" ? weekKey : mode === "M" ? monthKey : dayKey;
  const out = bars.slice();
  if (kf(out[out.length - 1].t) === kf(nowMs)) out.pop();
  return out;
}

/** Hedef tarihte veya sonrasındaki ilk barın indeksi (yoksa -1). */
export function indexAtOrAfter(bars, targetMs, from = 0) {
  for (let i = from; i < bars.length; i++) if (bars[i].t >= targetMs) return i;
  return -1;
}

/** Bir seride, eşiğin altında/üstünde kesintisiz kaç bar geçtiği. */
export function barsInState(series, test) {
  let c = 0;
  for (let i = series.length - 1; i >= 0; i--) {
    if (series[i] == null) break;
    if (test(series[i])) c++; else break;
  }
  return c;
}
