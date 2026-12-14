/* Tarihsel koşul testi, yüzdelikler ve benzer senaryolar.
   Kurallar: yalnız o tarihte bilinebilen veri, kapanmamış bar yok,
   giriş sinyalden SONRAKİ barın açılışı, aynı dönemdeki tekrarlar tek olay. */
import { asOfRsi, rollupCalendar, dropForming, DAY, ymd } from "./tf.mjs";
import { rsiSeries, median, mean, quantile, percentileOf, round1, round2 } from "./ta.mjs";

export const HORIZONS = [1, 3, 7, 14, 30, 60, 90, 180, 365];

/* --- koşullar: tarihsel geçmişte yalnız 1G / 1H / 1A bilinir --- */
const lt = (v, x) => v != null && v < x;
const gt = (v, x) => v != null && v > x;
const cnt = (vals, f) => vals.filter(f).length;

export const CONDITIONS = [
  { key: "d_lt30",  side: "os", label: "Günlük RSI < 30",                test: (d, w, m) => lt(d, 30) },
  { key: "d_lt25",  side: "os", label: "Günlük RSI < 25",                test: (d, w, m) => lt(d, 25) },
  { key: "d_lt20",  side: "os", label: "Günlük RSI < 20",                test: (d, w, m) => lt(d, 20) },
  { key: "w_lt30",  side: "os", label: "Haftalık RSI < 30",              test: (d, w, m) => lt(w, 30) },
  { key: "w_lt25",  side: "os", label: "Haftalık RSI < 25",              test: (d, w, m) => lt(w, 25) },
  { key: "m_lt30",  side: "os", label: "Aylık RSI < 30",                 test: (d, w, m) => lt(m, 30) },
  { key: "m_lt25",  side: "os", label: "Aylık RSI < 25",                 test: (d, w, m) => lt(m, 25) },
  { key: "dw_lt25", side: "os", label: "Günlük + haftalık RSI < 25",     test: (d, w, m) => lt(d, 25) && lt(w, 25) },
  { key: "two_lt30",side: "os", label: "3 dilimin 2'sinde RSI < 30",     test: (d, w, m) => cnt([d, w, m], v => lt(v, 30)) >= 2 },
  { key: "all_lt30",side: "os", label: "Günlük + haftalık + aylık < 30", test: (d, w, m) => lt(d, 30) && lt(w, 30) && lt(m, 30) },
  { key: "any_lt15",side: "os", label: "Bir dilimde RSI < 15",           test: (d, w, m) => [d, w, m].some(v => lt(v, 15)) },

  { key: "d_gt70",  side: "ob", label: "Günlük RSI > 70",                test: (d, w, m) => gt(d, 70) },
  { key: "d_gt75",  side: "ob", label: "Günlük RSI > 75",                test: (d, w, m) => gt(d, 75) },
  { key: "d_gt80",  side: "ob", label: "Günlük RSI > 80",                test: (d, w, m) => gt(d, 80) },
  { key: "w_gt70",  side: "ob", label: "Haftalık RSI > 70",              test: (d, w, m) => gt(w, 70) },
  { key: "w_gt75",  side: "ob", label: "Haftalık RSI > 75",              test: (d, w, m) => gt(w, 75) },
  { key: "m_gt70",  side: "ob", label: "Aylık RSI > 70",                 test: (d, w, m) => gt(m, 70) },
  { key: "m_gt75",  side: "ob", label: "Aylık RSI > 75",                 test: (d, w, m) => gt(m, 75) },
  { key: "dw_gt75", side: "ob", label: "Günlük + haftalık RSI > 75",     test: (d, w, m) => gt(d, 75) && gt(w, 75) },
  { key: "two_gt70",side: "ob", label: "3 dilimin 2'sinde RSI > 70",     test: (d, w, m) => cnt([d, w, m], v => gt(v, 70)) >= 2 },
  { key: "all_gt70",side: "ob", label: "Günlük + haftalık + aylık > 70", test: (d, w, m) => gt(d, 70) && gt(w, 70) && gt(m, 70) },
  { key: "any_gt85",side: "ob", label: "Bir dilimde RSI > 85",           test: (d, w, m) => [d, w, m].some(v => gt(v, 85)) }
];

/** Koşulun ilk kez sağlandığı barlar. Koşuldan çıkıp tekrar girmeden yeni olay sayılmaz. */
export function findEvents(asof, cond) {
  const { d, w, m } = asof;
  const ev = [];
  let inside = false;
  for (let i = 0; i < d.length; i++) {
    const on = cond.test(d[i], w[i], m[i]);
    if (on && !inside) ev.push(i);
    inside = on;
  }
  return ev;
}

/** Bir olay kümesi için ileriye dönük istatistikler. */
export function forwardStats(daily, events, horizons = HORIZONS, opt = {}) {
  const pip = opt.pip && opt.pip > 0 ? opt.pip : null;
  const recentFrom = opt.recentYears ? Date.now() - opt.recentYears * 365.25 * DAY : null;
  const n = daily.length;
  const maxH = horizons[horizons.length - 1];
  const per = Object.fromEntries(horizons.map(h => [h, []]));
  const usable = [];

  for (const i of events) {
    const e = i + 1;                       // sinyalden sonraki ilk işlem barı
    if (e >= n) continue;
    const entry = daily[e].open;
    if (!(entry > 0)) continue;
    usable.push(i);
    const limit = daily[e].t + maxH * DAY;
    let lo = daily[e].low, hi = daily[e].high;
    let firstPos = null, maeIdx = null, maeVal = 0, recovery = null;
    const marks = new Map(horizons.map(h => [h, daily[e].t + h * DAY]));
    const done = new Set();
    for (let j = e; j < n && daily[j].t <= limit; j++) {
      if (daily[j].low  < lo) { lo = daily[j].low; maeIdx = j; }
      if (daily[j].high > hi) hi = daily[j].high;
      const dn = (lo - entry) / entry * 100;
      if (dn < maeVal) maeVal = dn;
      if (firstPos == null && daily[j].close > entry) firstPos = Math.round((daily[j].t - daily[e].t) / DAY);
      if (recovery == null && maeIdx != null && j > maeIdx && daily[j].close >= entry)
        recovery = Math.round((daily[j].t - daily[maeIdx].t) / DAY);
      for (const h of horizons) {
        if (done.has(h)) continue;
        if (daily[j].t >= marks.get(h)) {
          done.add(h);
          per[h].push({
            ret: (daily[j].close - entry) / entry * 100,
            mae: (lo - entry) / entry * 100,
            mfe: (hi - entry) / entry * 100,
            retAbs: daily[j].close - entry, maeAbs: lo - entry, mfeAbs: hi - entry,
            recent: recentFrom != null && daily[e].t >= recentFrom,
            firstPos, recovery
          });
        }
      }
    }
  }

  // örtüşme: bir olay, bir sonraki olaydan 90 günden yakınsa
  let overlap = 0;
  for (let k = 1; k < usable.length; k++)
    if (daily[usable[k]].t - daily[usable[k - 1]].t < 90 * DAY) overlap++;

  const out = {};
  for (const h of horizons) {
    const rows = per[h];
    if (!rows.length) { out[h] = null; continue; }
    const rets = rows.map(r => r.ret);
    const maes = rows.map(r => Math.abs(r.mae)).sort((a, b) => a - b);
    const fp = rows.map(r => r.firstPos).filter(v => v != null);
    const rc = rows.map(r => r.recovery).filter(v => v != null);
    const sorted = [...rets].sort((a, b) => a - b);
    const inPip = v => (pip ? Math.round(v / pip) : null);
    const maeAbsSorted = rows.map(r => Math.abs(r.maeAbs)).sort((a, b) => a - b);
    const rec = rows.filter(r => r.recent);
    out[h] = {
      n: rows.length,
      pos: Math.round(rets.filter(v => v > 0).length / rets.length * 1000) / 10,
      neg: Math.round(rets.filter(v => v < 0).length / rets.length * 1000) / 10,
      avg: round2(mean(rets)), med: round2(median(rets)),
      max: round2(Math.max(...rets)), min: round2(Math.min(...rets)),
      mae: round2(-Math.max(...maes)),
      mfe: round2(Math.max(...rows.map(r => r.mfe))),
      maeMed: round2(-quantile(maes, 0.5)),
      maeP90: round2(-quantile(maes, 0.9)),
      maeP95: round2(-quantile(maes, 0.95)),
      firstPosMed: fp.length ? Math.round(median(fp)) : null,
      recoveryMed: rc.length ? Math.round(median(rc)) : null,
      maes: h === 90 ? rows.map(r => round2(r.mae)).slice(-200) : undefined,
      maesPip: (pip && h === 90) ? rows.map(r => inPip(r.maeAbs)).slice(-200) : undefined,
      pip: pip ? {
        med:     inPip(median(rows.map(r => r.retAbs))),
        avg:     inPip(mean(rows.map(r => r.retAbs))),
        maeMed:  -inPip(quantile(maeAbsSorted, 0.5)),
        maeP90:  -inPip(quantile(maeAbsSorted, 0.9)),
        maeP95:  -inPip(quantile(maeAbsSorted, 0.95)),
        mfeMed:  inPip(median(rows.map(r => Math.abs(r.mfeAbs))))
      } : null,
      recent: rec.length >= 3 ? {
        n: rec.length,
        pos: Math.round(rec.filter(r => r.ret > 0).length / rec.length * 1000) / 10,
        med: round2(median(rec.map(r => r.ret))),
        pipMed: pip ? inPip(median(rec.map(r => r.retAbs))) : null,
        maeMed: round2(-quantile(rec.map(r => Math.abs(r.mae)).sort((a, b) => a - b), 0.5))
      } : null
    };
  }
  return { stats: out, events: usable.length, overlap,
           overlapPct: usable.length ? Math.round(overlap / usable.length * 100) : 0 };
}

/** Koşulsuz referans: tüm barlardan ileriye dönük ortalama getiri. */
export function baseline(daily, horizons = HORIZONS) {
  const n = daily.length, out = {};
  for (const h of horizons) {
    const rets = [];
    let j = 0;
    for (let i = 0; i + 1 < n; i++) {
      const e = i + 1, target = daily[e].t + h * DAY;
      if (j < e) j = e;
      while (j < n && daily[j].t < target) j++;
      if (j >= n) break;
      rets.push((daily[j].close - daily[e].open) / daily[e].open * 100);
    }
    out[h] = rets.length ? { n: rets.length, avg: round2(mean(rets)), med: round2(median(rets)),
                             pos: Math.round(rets.filter(v => v > 0).length / rets.length * 1000) / 10 } : null;
  }
  return out;
}

/** Her zaman dilimi için tarihsel RSI dağılımı ve mevcut değerin konumu. */
export function percentiles(daily, period, current) {
  const asof = asOfRsi(daily, period);
  const wk = rsiSeries(dropForming(rollupCalendar(daily, "W"), "W").map(b => b.close), period);
  const mo = rsiSeries(dropForming(rollupCalendar(daily, "M"), "M").map(b => b.close), period);
  const wkBars = dropForming(rollupCalendar(daily, "W"), "W");
  const moBars = dropForming(rollupCalendar(daily, "M"), "M");
  const series = {
    d1: { vals: asof.d, bars: daily },
    w1: { vals: wk,     bars: wkBars },
    mn: { vals: mo,     bars: moBars }
  };
  const now = daily.length ? daily[daily.length - 1].t : Date.now();
  const out = {};
  for (const [tf, s] of Object.entries(series)) {
    const pairs = [];
    for (let i = 0; i < s.vals.length; i++)
      if (s.vals[i] != null && s.bars[i]) pairs.push([s.bars[i].t, s.vals[i]]);
    if (!pairs.length) { out[tf] = null; continue; }
    const sorted = pairs.map(p => p[1]).sort((a, b) => a - b);
    const cur = current?.[tf] ?? null;
    const sinceMin = yrs => {
      const cut = now - yrs * 365.25 * DAY;
      const v = pairs.filter(p => p[0] >= cut).map(p => p[1]);
      return v.length ? { min: round1(Math.min(...v)), max: round1(Math.max(...v)) } : null;
    };
    let lastSeen = null;
    if (cur != null) {
      for (let i = pairs.length - 2; i >= 0; i--) {
        if ((cur <= 50 && pairs[i][1] <= cur) || (cur > 50 && pairs[i][1] >= cur)) { lastSeen = ymd(pairs[i][0]); break; }
      }
    }
    let streak = 0;
    const thr = cur != null && cur <= 50 ? 30 : 70;
    for (let i = pairs.length - 1; i >= 0; i--) {
      const v = pairs[i][1];
      if ((cur != null && cur <= 50) ? v < thr : v > thr) streak++; else break;
    }
    const grid = [];
    for (let q = 0; q <= 100; q++) grid.push(round1(quantile(sorted, q / 100)));
    out[tf] = {
      grid,
      pct: cur != null ? percentileOf(sorted, cur) : null,
      cur: round1(cur),
      n: sorted.length,
      min: round1(sorted[0]), max: round1(sorted[sorted.length - 1]),
      y1: sinceMin(1), y5: sinceMin(5), y10: sinceMin(10),
      lastSeen, streak,
      from: ymd(pairs[0][0]), to: ymd(pairs[pairs.length - 1][0])
    };
  }
  return out;
}

/** Mevcut RSI bileşimine en benzeyen bağımsız tarihsel günler. */
export function similarity(daily, period, current, { top = 10, minGapDays = 30, weights = { d1: 0.20, w1: 0.35, mn: 0.45 } } = {}) {
  const asof = asOfRsi(daily, period);
  const n = daily.length;
  const cur = { d1: current?.d1, w1: current?.w1, mn: current?.mn };
  if ([cur.d1, cur.w1, cur.mn].some(v => v == null)) return { events: [], note: "mevcut RSI eksik" };
  const wSum = weights.d1 + weights.w1 + weights.mn;
  const cand = [];
  for (let i = 0; i + 1 < n; i++) {
    const d = asof.d[i], w = asof.w[i], m = asof.m[i];
    if (d == null || w == null || m == null) continue;
    const dist = Math.sqrt((weights.d1 * (d - cur.d1) ** 2 + weights.w1 * (w - cur.w1) ** 2 + weights.mn * (m - cur.mn) ** 2) / wSum);
    cand.push({ i, dist, d, w, m });
  }
  cand.sort((a, b) => a.dist - b.dist);
  const picked = [];
  for (const c of cand) {
    if (picked.length >= top) break;
    if (picked.some(p => Math.abs(daily[p.i].t - daily[c.i].t) < minGapDays * DAY)) continue;
    picked.push(c);
  }
  const fwd = (i, h) => {
    const e = i + 1; if (e >= n) return null;
    const target = daily[e].t + h * DAY;
    let j = e; while (j < n && daily[j].t < target) j++;
    if (j >= n) return null;
    return round2((daily[j].close - daily[e].open) / daily[e].open * 100);
  };
  const excursion = (i, h) => {
    const e = i + 1; if (e >= n) return null;
    const entry = daily[e].open, target = daily[e].t + h * DAY;
    let lo = entry, hi = entry;
    for (let j = e; j < n && daily[j].t <= target; j++) { if (daily[j].low < lo) lo = daily[j].low; if (daily[j].high > hi) hi = daily[j].high; }
    return { mae: round2((lo - entry) / entry * 100), mfe: round2((hi - entry) / entry * 100) };
  };
  const events = picked.map(c => {
    const ex = excursion(c.i, 90);
    return {
      date: ymd(daily[c.i].t), price: round2(daily[c.i].close),
      rsi: { d1: round1(c.d), w1: round1(c.w), mn: round1(c.m) },
      sim: round1(Math.max(0, 100 - c.dist)),
      r7: fwd(c.i, 7), r30: fwd(c.i, 30), r90: fwd(c.i, 90),
      mae: ex?.mae ?? null, mfe: ex?.mfe ?? null
    };
  });
  return { events, note: null };
}


/** Bir koşulun "giriş riski profili": nerede tepe yapıyor, ne zaman sönüyor,
 *  istatistik ne kadar güvenilir, tipik ters hareket ne kadar.
 *  Kazanma olasılığı değil; geçmiş frekansların özetidir. */
export function conditionProfile(cond, baselineStats, horizons = HORIZONS, longSide = true) {
  const st = cond.stats;
  if (!st) return null;
  const sign = longSide ? 1 : -1;
  const val = h => (st[h] ? sign * st[h].med : null);
  let peak = null;
  for (const h of horizons) if (st[h] && (peak == null || val(h) > val(peak))) peak = h;
  if (peak == null) return null;
  const peakMed = val(peak);
  const later = horizons.filter(h => h > peak && st[h]);
  const decayAt = later.find(h => val(h) < peakMed * 0.5) ?? null;
  const lastH = horizons.filter(h => st[h]).pop();
  const turnsNegative = lastH != null && val(lastH) < 0;

  const n = cond.events ?? 0, ov = cond.overlapPct ?? 0;
  let reliability = "çok düşük";
  if (n >= 40 && ov < 40) reliability = "yüksek";
  else if (n >= 25 && ov < 60) reliability = "orta";
  else if (n >= 10) reliability = "düşük";

  const base = baselineStats?.[peak];
  const edge = base?.med != null && st[peak] ? round2(sign * (st[peak].med - base.med)) : null;

  return {
    peak, peakMed: round2(peakMed),
    peakPos: st[peak]?.pos ?? null,
    peakN: st[peak]?.n ?? null,
    peakPip: st[peak]?.pip?.med ?? null,
    maeMed: st[peak]?.maeMed ?? null,
    maeP90: st[peak]?.maeP90 ?? null,
    maePipMed: st[peak]?.pip?.maeMed ?? null,
    maePipP90: st[peak]?.pip?.maeP90 ?? null,
    decayAt, turnsNegative,
    edge, reliability, n, overlapPct: ov
  };
}

/** Üst zaman dilimleri bu yönü destekliyor mu? */
export function macroSupport(rsi, side) {
  const v = tf => rsi?.[tf];
  const extreme = (x, lo) => x != null && (side === "os" ? x < lo : x > 100 - lo);
  const w = extreme(v("w1"), 30), m = extreme(v("mn"), 30);
  const mid = v("mn") != null && v("mn") > 40 && v("mn") < 60;
  return {
    weekly: w, monthly: m, monthlyMid: mid,
    level: w && m ? "güçlü" : w || m ? "kısmi" : "yok",
    text: w && m ? "haftalık ve aylık da aynı uçta"
        : w ? "haftalık uçta, aylık değil"
        : m ? "aylık uçta, haftalık değil"
        : mid ? `aylık RSI ${v("mn") == null ? "—" : v("mn").toFixed(1)} ile ortalarda — makro destek yok`
        : "üst zaman dilimlerinde uç yok"
  };
}
