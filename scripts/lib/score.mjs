/* Çoklu zaman dilimi RSI skoru, ekstrem radar ve dönüş durumu.
   Skorlar RSI uçluğunu ölçer; başarı olasılığı veya işlem sinyali değildir. */
import { findPivots } from "./ta.mjs";

export const TFS = ["h1", "h4", "d1", "w1", "mn"];
export const TF_LABEL = { h1: "1S", h4: "4S", d1: "1G", w1: "1H", mn: "1A" };
export const WEIGHTS = { h1: 0.05, h4: 0.10, d1: 0.20, w1: 0.30, mn: 0.35 };

/** Aşırı satım puan tablosu. Aşırı alımda 100-RSI ile aynısı kullanılır. */
export function points(rsi) {
  if (rsi == null) return null;
  if (rsi <= 15) return 100;
  if (rsi <= 20) return 95;
  if (rsi <= 25) return 85;
  if (rsi <= 30) return 70;
  if (rsi <= 35) return 50;
  if (rsi <= 40) return 30;
  if (rsi <= 45) return 15;
  return 0;
}

export const CLASSES = [
  { min: 90, key: "ekstrem",   label: "Ekstrem" },
  { min: 75, key: "cokguclu",  label: "Çok güçlü" },
  { min: 60, key: "guclu",     label: "Güçlü" },
  { min: 40, key: "orta",      label: "Orta" },
  { min: 0,  key: "normal",    label: "Normal" }
];
export function classify(score, complete = true) {
  if (score == null) return { key: "yok", label: "Veri yok" };
  for (const c of CLASSES) {
    if (score >= c.min) {
      // eksik zaman dilimi varsa "Ekstrem" sınıfı verilmez
      if (c.key === "ekstrem" && !complete) return CLASSES[1];
      return c;
    }
  }
  return CLASSES[CLASSES.length - 1];
}

/** Ağırlıklı aşırı satım / aşırı alım skorları. Eksik dilimler ağırlıktan düşülür. */
export function mtfScore(rsi) {
  let wSum = 0, osSum = 0, obSum = 0;
  const missing = [];
  for (const tf of TFS) {
    const v = rsi[tf];
    if (v == null) { missing.push(tf); continue; }
    const w = WEIGHTS[tf];
    wSum += w;
    osSum += w * points(v);
    obSum += w * points(100 - v);
  }
  if (wSum === 0) {
    return { os: null, ob: null, coverage: 0, complete: false, missing,
             osClass: classify(null), obClass: classify(null) };
  }
  const os = Math.round((osSum / wSum) * 10) / 10;
  const ob = Math.round((obSum / wSum) * 10) / 10;
  const complete = missing.length === 0;
  return {
    os, ob,
    coverage: Math.round(wSum * 100),
    complete, missing,
    osClass: classify(os, complete),
    obClass: classify(ob, complete)
  };
}

/* ---------------- Ekstrem radar ---------------- */

const under = (rsi, tf, x) => rsi[tf] != null && rsi[tf] < x;
const over  = (rsi, tf, x) => rsi[tf] != null && rsi[tf] > x;
const countU = (rsi, x) => TFS.filter(tf => under(rsi, tf, x)).length;
const countO = (rsi, x) => TFS.filter(tf => over(rsi, tf, x)).length;
const avail  = rsi => TFS.filter(tf => rsi[tf] != null).length;

/** Koşul listesi — her biri kullanıcının görebileceği bir kuralı temsil eder. */
export function extremeFlags(rsi) {
  const nA = avail(rsi);
  const os = {
    all5:    nA === 5 && countU(rsi, 30) === 5,
    four5:   countU(rsi, 30) >= 4,
    three25: countU(rsi, 25) >= 3,
    macro:   under(rsi, "d1", 30) && under(rsi, "w1", 30) && under(rsi, "mn", 30),
    w25:     under(rsi, "w1", 25),
    m30:     under(rsi, "mn", 30),
    m25:     under(rsi, "mn", 25),
    any15:   TFS.some(tf => under(rsi, tf, 15))
  };
  const ob = {
    all5:    nA === 5 && countO(rsi, 70) === 5,
    four5:   countO(rsi, 70) >= 4,
    three75: countO(rsi, 75) >= 3,
    macro:   over(rsi, "d1", 70) && over(rsi, "w1", 70) && over(rsi, "mn", 70),
    w75:     over(rsi, "w1", 75),
    m70:     over(rsi, "mn", 70),
    m75:     over(rsi, "mn", 75),
    any85:   TFS.some(tf => over(rsi, tf, 85))
  };
  return { os, ob, available: nA };
}

export const FLAG_TEXT = {
  os: { all5: "5/5 zaman diliminde RSI < 30", four5: "4/5 zaman diliminde RSI < 30",
        three25: "3/5 zaman diliminde RSI < 25", macro: "Günlük + haftalık + aylık RSI < 30",
        w25: "Haftalık RSI < 25", m30: "Aylık RSI < 30", m25: "Aylık RSI < 25",
        any15: "Bir zaman diliminde RSI < 15" },
  ob: { all5: "5/5 zaman diliminde RSI > 70", four5: "4/5 zaman diliminde RSI > 70",
        three75: "3/5 zaman diliminde RSI > 75", macro: "Günlük + haftalık + aylık RSI > 70",
        w75: "Haftalık RSI > 75", m70: "Aylık RSI > 70", m75: "Aylık RSI > 75",
        any85: "Bir zaman diliminde RSI > 85" }
};

/** Rozetler. historical: yüzdelik motorundan gelen "tarihsel ekstrem" işareti. */
export function badges({ flags, divergences = [], reversal, historical }) {
  const out = [];
  const push = (key, label, tone) => out.push({ key, label, tone });
  if (flags.os.all5) push("os5", "5/5 Aşırı Satım", "os");
  else if (flags.os.four5) push("os4", "4/5 Aşırı Satım", "os");
  if (flags.os.macro) push("osmacro", "Makro Aşırı Satım", "os");
  if (flags.os.any15 || flags.os.three25) push("osx", "Ekstrem Aşırı Satım", "os");
  if (flags.ob.all5) push("ob5", "5/5 Aşırı Alım", "ob");
  else if (flags.ob.four5) push("ob4", "4/5 Aşırı Alım", "ob");
  if (flags.ob.macro) push("obmacro", "Makro Aşırı Alım", "ob");
  if (flags.ob.any85 || flags.ob.three75) push("obx", "Ekstrem Aşırı Alım", "ob");
  if (historical?.extreme) push("hist", "Tarihsel Ekstrem", historical.side === "ob" ? "ob" : "os");
  if (divergences.some(d => d.dir === "bull")) push("divp", "Pozitif Uyumsuzluk", "os");
  if (divergences.some(d => d.dir === "bear")) push("divn", "Negatif Uyumsuzluk", "ob");
  if (String(reversal?.state || "").startsWith("donus_teyidi")) push("rev", "Dönüş Teyidi", reversal.side === "ob" ? "ob" : "os");
  return out;
}

/** Ekstrem sıralama skoru — radar sekmesinin varsayılan sırası. */
export function extremeRank(item) {
  const s = Math.max(item.score?.os ?? 0, item.score?.ob ?? 0);
  const bonus = (item.badges?.length ?? 0) * 2;
  const histB = item.historical?.extreme ? 8 : 0;
  return s + bonus + histB;
}

/* ---------------- Dönüş teyidi ---------------- */

export const REV_STATE = {
  asiri_satim:   "Aşırı Satım",
  momentum_zayif:"Satış Momentumu Zayıflıyor",
  olasi_donus:   "Olası Dönüş",
  donus_teyidi:  "Dönüş Teyidi",
  devam:         "Düşüş Devam Ediyor",
  asiri_alim:    "Aşırı Alım",
  alim_zayif:    "Alış Momentumu Zayıflıyor",
  olasi_donus_a: "Olası Dönüş",
  donus_teyidi_a:"Dönüş Teyidi",
  devam_a:       "Yükseliş Devam Ediyor",
  notr:          "Nötr"
};

/** Aşırılık ile trend dönüşünü ayırır. daily: kapanmış günlük barlar.
 *  rsiD: aynı uzunlukta günlük RSI serisi. weeklyRsi: kapanmış haftalık RSI serisi. */
export function reversalState({ rsi, daily, rsiD, weeklyRsi, divergences = [], pivotLeft = 5, pivotRight = 5 }) {
  const reasons = [];
  const d = rsi.d1;
  const n = rsiD.length;
  const val = i => (i >= 0 && i < n ? rsiD[i] : null);
  const cur = val(n - 1), p1 = val(n - 2), p2 = val(n - 3), p3 = val(n - 4);

  const crossedUp = (lvl) => p1 != null && cur != null && p1 < lvl && cur >= lvl;
  const crossedDown = (lvl) => p1 != null && cur != null && p1 > lvl && cur <= lvl;
  const rising3  = [cur, p1, p2, p3].every(v => v != null) && cur > p1 && p1 > p2 && p2 > p3;
  const falling3 = [cur, p1, p2, p3].every(v => v != null) && cur < p1 && p1 < p2 && p2 < p3;

  let wUp = false, wDown = false;
  if (weeklyRsi && weeklyRsi.length >= 2) {
    const a = weeklyRsi[weeklyRsi.length - 1], b = weeklyRsi[weeklyRsi.length - 2];
    if (a != null && b != null) { wUp = a > b; wDown = a < b; }
  }

  // son onaylı düşen tepenin / yükselen dibin kırılması
  let brokeLowerHigh = false, brokeHigherLow = false;
  if (daily.length > pivotLeft + pivotRight + 4) {
    const pv = findPivots(daily.map(b => b.high), daily.map(b => b.low), pivotLeft, pivotRight);
    const lastClose = daily[daily.length - 1].close;
    const hs = pv.highs, ls = pv.lows;
    if (hs.length >= 2) {
      const h2 = hs[hs.length - 1], h1 = hs[hs.length - 2];
      if (h2.v < h1.v && lastClose > h2.v) brokeLowerHigh = true;
    }
    if (ls.length >= 2) {
      const l2 = ls[ls.length - 1], l1 = ls[ls.length - 2];
      if (l2.v > l1.v && lastClose < l2.v) brokeHigherLow = true;
    }
  }

  const posDiv = divergences.some(d2 => d2.dir === "bull" && d2.confirmed);
  const negDiv = divergences.some(d2 => d2.dir === "bear" && d2.confirmed);

  const osActive = d != null && d < 40;
  const obActive = d != null && d > 60;
  const side = osActive && (!obActive || d < 50) ? "os" : obActive ? "ob" : null;
  if (!side) return { side: null, state: "notr", label: REV_STATE.notr, reasons: [] };

  if (side === "os") {
    if (crossedUp(30)) reasons.push("RSI 30'un altından tekrar üstüne çıktı");
    if (crossedUp(20)) reasons.push("RSI 20'nin altından tekrar üstüne çıktı");
    if (rising3) reasons.push("Son 3 kapanmış günlük mumda RSI yükseliyor");
    if (posDiv) reasons.push("Pozitif uyumsuzluk oluştu");
    if (brokeLowerHigh) reasons.push("Fiyat son onaylı düşen tepeyi kırdı");
    if (wUp) reasons.push("Haftalık RSI yukarı döndü");
    const strong = (crossedUp(30) || crossedUp(20)) && (brokeLowerHigh || wUp);
    let state = "devam";
    if (strong) state = "donus_teyidi";
    else if (crossedUp(30) || crossedUp(20) || posDiv) state = "olasi_donus";
    else if (rising3 || wUp) state = "momentum_zayif";
    else if (d < 30) state = "asiri_satim";
    if (state === "devam" && falling3) reasons.push("RSI son 3 mumda düşmeye devam ediyor");
    return { side, state, label: REV_STATE[state], reasons, flags: { crossUp30: crossedUp(30), crossUp20: crossedUp(20), rising3, posDiv, brokeLowerHigh, weeklyUp: wUp } };
  }

  if (crossedDown(70)) reasons.push("RSI 70'in üstünden tekrar altına indi");
  if (crossedDown(80)) reasons.push("RSI 80'in üstünden tekrar altına indi");
  if (falling3) reasons.push("Son 3 kapanmış günlük mumda RSI düşüyor");
  if (negDiv) reasons.push("Negatif uyumsuzluk oluştu");
  if (brokeHigherLow) reasons.push("Fiyat son onaylı yükselen dibi kırdı");
  if (wDown) reasons.push("Haftalık RSI aşağı döndü");
  const strongB = (crossedDown(70) || crossedDown(80)) && (brokeHigherLow || wDown);
  let state = "devam_a";
  if (strongB) state = "donus_teyidi_a";
  else if (crossedDown(70) || crossedDown(80) || negDiv) state = "olasi_donus_a";
  else if (falling3 || wDown) state = "alim_zayif";
  else if (d > 70) state = "asiri_alim";
  return { side, state, label: REV_STATE[state], reasons, flags: { crossDown70: crossedDown(70), crossDown80: crossedDown(80), falling3, negDiv, brokeHigherLow, weeklyDown: wDown } };
}
