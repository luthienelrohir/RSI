/* Saatlik tarama: 5 zaman diliminde RSI, skor, uyumsuzluk, dönüş durumu,
   tarihsel konum, değişim takibi ve alarmlar.
   Günlük seri data/history içinden okunur; bugünün barı saatlik barlardan kurulur.
   Böylece her taramada tüm geçmiş yeniden indirilmez. */
import fs from "node:fs/promises";
import { hourly as fetchHourly, daily as fetchDaily, creditReport } from "./lib/providers.mjs";
import { readHistory, readJson, writeJson, paths, ROOT } from "./lib/store.mjs";
import { rollupHours, rollupCalendar, synthesizeDailyFromHourly, mergeDaily,
         dropForming, DAY, ymd, dayKey } from "./lib/tf.mjs";
import { rsiSeries, rsiLast, detectDivergences, findPivots, priceForRsi, roundPx, round1, round2 } from "./lib/ta.mjs";
import { mtfScore, extremeFlags, badges, reversalState, extremeRank, TF_LABEL, FLAG_TEXT } from "./lib/score.mjs";
import { evaluate, formatTelegram, RULES } from "./alarms.mjs";
import { CONDITIONS, macroSupport } from "./lib/backtest.mjs";

const PERIOD   = Number(process.env.RSI_PERIOD || 14);
const CONFL    = Number(process.env.CONFLUENCE || 5);
const OS_NEAR  = Number(process.env.OS_NEAR || 35);
const OB_NEAR  = Number(process.env.OB_NEAR || 65);
const OS_HARD  = Number(process.env.OS_HARD || 30);
const OB_HARD  = Number(process.env.OB_HARD || 70);
const REALERT  = Number(process.env.REALERT_HOURS || 0);
const PIV_L    = Number(process.env.PIVOT_LEFT || 5);
const PIV_R    = Number(process.env.PIVOT_RIGHT || 5);
const TG_T = process.env.TELEGRAM_BOT_TOKEN || "";
// Birden çok hedef: virgülle ayır. Kanal için @kullaniciadi, özel kanal için -100... kimliği.
const TG_LIST = (process.env.TELEGRAM_CHAT_ID || "").split(",").map(x => x.trim()).filter(Boolean);
const NOW = Date.now();

const DIV_CFG = {
  h1: { left: PIV_L, right: PIV_R, maxAge: 60, maxGap: 120 },
  h4: { left: PIV_L, right: PIV_R, maxAge: 40, maxGap: 90 },
  d1: { left: PIV_L, right: PIV_R, maxAge: 40, maxGap: 90 },
  w1: { left: 4, right: 4, maxAge: 20, maxGap: 52 },
  mn: { left: 3, right: 3, maxAge: 12, maxGap: 36 }
};

const list   = JSON.parse(await fs.readFile(`${ROOT}/instruments.json`, "utf8"));
const prev   = await readJson(paths.root("data.json"), null);
const track  = await readJson(paths.data("track.json"), { entries: [] });
const prevById = new Map((prev?.items ?? []).map(i => [i.id, i]));
const alarmState = prev?.alarmState ?? {};
const SEED = !prev || prev.alarmState === undefined;   // yeni alarm sistemi: ilk tur sessiz tohumlama

const items = [], errors = [];
let usedHistory = 0, usedLiveDaily = 0;

for (const it of list) {
  const before = prevById.get(it.id);
  try {
    const h1bars = await fetchHourly(it, 500);
    if (!h1bars.length) throw new Error("saatlik veri yok");

    // --- günlük seri: geçmiş + bugünün sentetik barı ---
    const hist = await readHistory(it.id);
    let dailyBars, dsource;
    const todayK = dayKey(h1bars[h1bars.length - 1].t);
    const gap = hist?.bars?.length ? todayK - dayKey(hist.bars[hist.bars.length - 1].t) : Infinity;
    if (hist?.bars?.length && gap <= 5) {
      dailyBars = mergeDaily(hist.bars, synthesizeDailyFromHourly(h1bars));
      dsource = "gecmis+canli"; usedHistory++;
    } else {
      const fresh = await fetchDaily(it, 1500);
      dailyBars = mergeDaily(fresh, synthesizeDailyFromHourly(h1bars));
      dsource = hist ? "canli (gecmis eski)" : "canli"; usedLiveDaily++;
    }
    if (dailyBars.length < PERIOD + 2) throw new Error("günlük veri yetersiz");

    const h4bars  = rollupHours(h1bars, 4);
    const wkBars  = rollupCalendar(dailyBars, "W");
    const moBars  = rollupCalendar(dailyBars, "M");

    const closes = b => b.map(x => x.close);
    const rsi = {
      h1: round1(rsiLast(closes(h1bars), PERIOD)),
      h4: round1(rsiLast(closes(h4bars), PERIOD)),
      d1: round1(rsiLast(closes(dailyBars), PERIOD)),
      w1: round1(rsiLast(closes(wkBars), PERIOD)),
      mn: round1(rsiLast(closes(moBars), PERIOD))
    };
    // kapanmış mum RSI'ı (oluşmakta olan bar hariç)
    const dropH = (bars, spanMs) => (bars.length && NOW - bars[bars.length - 1].t < spanMs ? bars.slice(0, -1) : bars);
    const h1c = dropH(h1bars, 36e5), h4c = dropH(h4bars, 4 * 36e5);
    const dayC = dropForming(dailyBars, "D", NOW), wkC = dropForming(wkBars, "W", NOW), moC = dropForming(moBars, "M", NOW);
    const rsiClosed = {
      h1: round1(rsiLast(closes(h1c), PERIOD)), h4: round1(rsiLast(closes(h4c), PERIOD)),
      d1: round1(rsiLast(closes(dayC), PERIOD)), w1: round1(rsiLast(closes(wkC), PERIOD)),
      mn: round1(rsiLast(closes(moC), PERIOD))
    };

    // --- RSI hedef fiyatları ve yapısal seviyeler ---
    // Kapanmış barların durumundan, OLUŞMAKTA OLAN barın kapanışı hangi fiyatta
    // olursa RSI'ın o seviyeye geleceği hesaplanır. Tahmin değil, formülün tersi.
    const TARGETS = [20, 30, 40, 50, 60, 70, 80];
    const closedByTf = { h1: h1c, h4: h4c, d1: dayC, w1: wkC, mn: moC };
    const allByTf    = { h1: h1bars, h4: h4bars, d1: dailyBars, w1: wkBars, mn: moBars };
    const levels = {}, pivotLv = {};
    for (const tf of ["h1", "h4", "d1", "w1", "mn"]) {
      const cl = closedByTf[tf].map(b => b.close);
      const lv = {};
      for (const t of TARGETS) { const px = priceForRsi(cl, PERIOD, t); if (px != null) lv[t] = roundPx(px); }
      levels[tf] = Object.keys(lv).length ? lv : null;
      const bars = allByTf[tf];
      const cfg = DIV_CFG[tf];
      if (bars.length > cfg.left + cfg.right + 4) {
        const pv = findPivots(bars.map(b => b.high), bars.map(b => b.low), cfg.left, cfg.right);
        const hi = pv.highs[pv.highs.length - 1], lo = pv.lows[pv.lows.length - 1];
        pivotLv[tf] = {
          high: hi ? { px: roundPx(hi.v), date: ymd(bars[hi.i].t) } : null,
          low:  lo ? { px: roundPx(lo.v), date: ymd(bars[lo.i].t) } : null
        };
      } else pivotLv[tf] = null;
    }

    // --- uyumsuzluklar (her zaman dilimi) ---
    const divergences = [];
    for (const [tf, bars] of [["h1", h1bars], ["h4", h4bars], ["d1", dailyBars], ["w1", wkBars], ["mn", moBars]]) {
      const cfg = DIV_CFG[tf];
      if (bars.length < cfg.left + cfg.right + 12) continue;
      const rs = rsiSeries(closes(bars), PERIOD);
      for (const d of detectDivergences(bars, rs, cfg))
        divergences.push({ tf, tfLabel: TF_LABEL[tf], ...d,
          d1: ymd(d.t1), d2: ymd(d.t2), confirmDate: ymd(d.confirmT),
          p1: roundPx(d.p1), p2: roundPx(d.p2) });
    }

    // --- dönüş durumu (kapanmış günlük barlar) ---
    const rsiDClosed = rsiSeries(closes(dayC), PERIOD);
    const rsiWClosed = rsiSeries(closes(wkC), PERIOD);
    const reversal = reversalState({
      rsi: { d1: rsiClosed.d1 }, daily: dayC, rsiD: rsiDClosed,
      weeklyRsi: rsiWClosed, divergences, pivotLeft: PIV_L, pivotRight: PIV_R
    });

    // --- tarihsel konum ---
    const grids = await readJson(paths.sub("percentiles", it.id), null);
    const pct = {}, histSeries = { d1: { vals: rsiDClosed, bars: dayC },
                                   w1: { vals: rsiWClosed, bars: wkC },
                                   mn: { vals: rsiSeries(closes(moC), PERIOD), bars: moC } };
    let histExtreme = null;
    for (const tf of ["d1", "w1", "mn"]) {
      const g = grids?.tf?.[tf]?.grid;
      const v = rsiClosed[tf];
      if (!g || v == null) { pct[tf] = null; continue; }
      pct[tf] = pctFromGrid(g, v);
      if (pct[tf] != null) {
        if (pct[tf] <= 1) histExtreme = { side: "os", tf, pct: pct[tf] };
        else if (pct[tf] >= 99 && !histExtreme) histExtreme = { side: "ob", tf, pct: pct[tf] };
      }
    }
    const historical = histExtreme
      ? { extreme: true, ...histExtreme, label: `${TF_LABEL[histExtreme.tf]} RSI tarihsel ${histExtreme.side === "os" ? "en düşük" : "en yüksek"} %${histExtreme.side === "os" ? pct[histExtreme.tf] : round1(100 - pct[histExtreme.tf])} bölgesinde` }
      : { extreme: false, pct };

    // --- seri/süre bilgileri ---
    const streak = {}, enteredAt = {};
    for (const tf of ["d1", "w1", "mn"]) {
      const s = histSeries[tf]; const cur = rsiClosed[tf];
      if (!s.vals.length || cur == null) { streak[tf] = 0; continue; }
      const osSide = cur <= 50;
      let c = 0, i = s.vals.length - 1;
      for (; i >= 0; i--) {
        const v = s.vals[i];
        if (v == null) break;
        if (osSide ? v < OS_HARD : v > OB_HARD) c++; else break;
      }
      streak[tf] = c;
      if (c > 0 && s.bars[s.vals.length - c]) enteredAt[tf] = ymd(s.bars[s.vals.length - c].t);
    }
    const lastSeen = {};
    for (const tf of ["d1", "w1", "mn"]) {
      const s = histSeries[tf], cur = rsiClosed[tf];
      if (!s.vals.length || cur == null) { lastSeen[tf] = null; continue; }
      const osSide = cur <= 50;
      let k = s.vals.length - 1 - streak[tf];
      let found = null;
      for (let i = k; i >= 0; i--) {
        const v = s.vals[i]; if (v == null) continue;
        if (osSide ? v <= cur : v >= cur) { found = ymd(s.bars[i].t); break; }
      }
      lastSeen[tf] = found;
    }

    const score = mtfScore(rsi);
    const flags = extremeFlags(rsi);
    const conditions = [];
    for (const side of ["os", "ob"])
      for (const [k, on] of Object.entries(flags[side]))
        if (on && FLAG_TEXT[side][k]) conditions.push({ side, key: k, text: FLAG_TEXT[side][k] });
    const bdg = badges({ flags, divergences, reversal, historical });

    // şu an sağlanan tarihsel test koşulları (yalnız 1G/1H/1A ile tanımlıdır)
    const btFile = await readJson(paths.sub("backtest", it.id), null);
    const activeHist = CONDITIONS.filter(c => {
      try { return !!c.test(rsiClosed.d1, rsiClosed.w1, rsiClosed.mn); } catch { return false; }
    }).map(c => {
      const bc = btFile?.conditions?.[c.key];
      return { key: c.key, side: c.side, label: c.label,
               events: bc?.events ?? null,
               sig: bc?.sig ? { verdict: bc.sig.verdict ?? null, p: bc.sig.p ?? null, z: bc.sig.z ?? null,
                                nEff: bc.sig.nEff ?? null, nRaw: bc.sig.nRaw ?? null,
                                skipped: !!bc.sig.skipped, alphaAdj: bc.sig.alphaAdj ?? null } : null };
    });
    const testing = btFile?.testing ?? null;

    const macro = { os: macroSupport(rsiClosed, "os"), ob: macroSupport(rsiClosed, "ob") };
    const verdict = verdictLine(activeHist, testing, btFile, macro);

    const lastClose = dailyBars[dailyBars.length - 1].close;
    const prevClose = dayC.length ? dayC[dayC.length - 1].close : null;
    const dayChange = prevClose && dailyBars[dailyBars.length - 1].synthetic
      ? round2((lastClose - prevClose) / prevClose * 100) : null;

    items.push({
      id: it.id, name: it.name, sym: it.sym, p: it.p, proxy: !!it.proxy,
      pip: it.pip ?? null, unit: it.unit ?? null,
      rsi, rsiClosed, score: {
        os: score.os, ob: score.ob, coverage: score.coverage, complete: score.complete,
        missing: score.missing, osClass: score.osClass.label, osKey: score.osClass.key,
        obClass: score.obClass.label, obKey: score.obClass.key
      },
      flags, conditions, activeHist, testing, macro, verdict, badges: bdg, divergences, reversal, historical, pct,
      streak, enteredAt, lastSeen,
      last: roundPx(lastClose), dayChange, levels, pivotLv,
      source: dsource,
      bars: { h1: h1bars.length, d1: dailyBars.length, w1: wkBars.length, mn: moBars.length },
      histFrom: hist?.from ?? null, histTo: hist?.to ?? null
    });
    console.log(`${it.name.padEnd(11)} ${fmt(rsi.h1)} ${fmt(rsi.h4)} ${fmt(rsi.d1)} ${fmt(rsi.w1)} ${fmt(rsi.mn)}  os${String(score.os).padStart(5)} ob${String(score.ob).padStart(5)}  ${bdg.map(b => b.label).join(", ")}`);
  } catch (e) {
    errors.push(`${it.name}: ${e.message}`);
    console.error(`${it.name.padEnd(11)} HATA: ${e.message}`);
    if (before) items.push({ ...before, err: e.message, stale: true });
    else items.push({ id: it.id, name: it.name, sym: it.sym, p: it.p, proxy: !!it.proxy,
                      rsi: {}, err: e.message, stale: true });
  }
}

/* ---------- değişim takibi ---------- */
const ring = (track.entries ?? []).filter(e => NOW - e.t < 8 * 24 * 36e5);
const snap = { t: NOW, v: {} };
for (const i of items) if (!i.stale) snap.v[i.id] = ["h1", "h4", "d1", "w1", "mn"].map(t => i.rsi[t] ?? null);
ring.push(snap);
while (ring.length > 200) ring.shift();

const findBack = hours => {
  const target = NOW - hours * 36e5;
  let best = null;
  for (const e of ring) if (e.t <= target + 20 * 60000 && (!best || e.t > best.t)) best = e;
  return best;
};
const backs = { h1: findBack(1), h4: findBack(4), d24: findBack(24), d7: findBack(168) };
for (const i of items) {
  i.chg = {};
  for (const [key, e] of Object.entries(backs)) {
    if (!e?.v?.[i.id]) { i.chg[key] = null; continue; }
    const old = e.v[i.id];
    i.chg[key] = ["h1", "h4", "d1", "w1", "mn"].map((tf, k) =>
      (i.rsi[tf] == null || old[k] == null) ? null : round1(i.rsi[tf] - old[k]));
  }
}

/* ---------- alarmlar ---------- */
const nextState = {}, groups = [];
for (const i of items) {
  if (i.stale) { if (alarmState[i.id]) nextState[i.id] = alarmState[i.id]; continue; }
  const { state, fired } = evaluate(i, alarmState[i.id] ?? {}, { realertHours: REALERT, now: NOW });
  if (Object.keys(state).length) nextState[i.id] = state;
  i.alarms = Object.keys(state);
  i.alarmLabels = i.alarms.map(k => { const r = RULES.find(x => x.key === k); return r ? { key: k, side: r.side, text: r.label } : null; }).filter(Boolean);
  i.alarmSide = i.alarms.some(k => k.startsWith("o") && k.includes("b")) ? "ob" : i.alarms.length ? "os" : null;
  if (fired.length && !SEED) {
    const side = fired[0].side;
    const ah = (i.activeHist ?? []).find(a => a.sig && !a.sig.skipped);
    const stat = ah
      ? `Tarihsel: "${ah.label}" ${ah.events} olay, p=${ah.sig.p}, ${i.testing?.tests ?? "?"} test için eşik ${ah.sig.alphaAdj} → ${ah.sig.verdict}`
      : (i.activeHist?.length ? `Tarihsel: "${i.activeHist[0].label}" — bağımsız gözlem anlamlı test için yetersiz` : null);
    groups.push({ name: i.name, side, rules: fired.map(r => r.label), rsi: i.rsi,
                  score: i.score, cls: side === "ob" ? i.score.obClass : i.score.osClass, stat });
  }
  // eski sürümle uyum: n/5 aynı uçta
  const vals = ["h1", "h4", "d1", "w1", "mn"].map(t => i.rsi[t]).filter(v => v != null);
  const up = vals.filter(v => v >= OB_NEAR).length, dn = vals.filter(v => v <= OS_NEAR).length;
  i.alarm = vals.length >= CONFL ? (up >= CONFL ? "asiri_alim" : dn >= CONFL ? "asiri_satim" : null) : null;
}

const log = (prev?.log ?? []).slice(0, 150);
for (const g of groups)
  log.unshift({ t: new Date(NOW).toISOString(), name: g.name, dir: g.side === "ob" ? "asiri_alim" : "asiri_satim",
                rules: g.rules, vals: `1S ${fmt(g.rsi.h1)} · 4S ${fmt(g.rsi.h4)} · 1G ${fmt(g.rsi.d1)} · 1H ${fmt(g.rsi.w1)} · 1A ${fmt(g.rsi.mn)}` });

items.sort((a, b) => extremeRank(b) - extremeRank(a));

const analytics = await readJson(paths.data("analytics.json"), null);
await writeJson(paths.root("data.json"), {
  updated: new Date(NOW).toISOString(),
  period: PERIOD,
  rule: { period: PERIOD, obNear: OB_NEAR, obHard: OB_HARD, osNear: OS_NEAR, osHard: OS_HARD, confl: CONFL },
  pivots: { left: PIV_L, right: PIV_R },
  items,
  alarms: items.filter(i => i.alarm).map(i => ({ name: i.name, dir: i.alarm })),
  fired: groups.map(g => ({ name: g.name, side: g.side, rules: g.rules })),
  alarmState: nextState,
  log: log.slice(0, 150),
  meta: { credits: creditReport(), errors, usedHistory, usedLiveDaily,
          analyticsUpdated: analytics?.updated ?? null }
}, true);
await writeJson(paths.data("track.json"), { entries: ring });

if (SEED) console.log("ilk tur: alarm durumu tohumlandı, bildirim gönderilmedi");
if (process.env.TELEGRAM_TEST === "1") {
  if (!TG_T) console.error("TELEGRAM_BOT_TOKEN tanımlı değil");
  else if (!TG_LIST.length) console.error("TELEGRAM_CHAT_ID tanımlı değil");
  else for (const chat of TG_LIST) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${TG_T}/sendMessage`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chat, parse_mode: "HTML",
          text: `<b>RSI Radar — bağlantı testi</b>\nHedef: <code>${chat}</code>\n${new Date().toLocaleString("tr-TR")}\n\nBu mesaj geldiyse alarmlar da buraya düşecek.` })
      });
      const b = await r.json().catch(() => ({}));
      console.log(b.ok ? `TEST BAŞARILI → ${chat}` : `TEST BAŞARISIZ → ${chat}: ${r.status} ${b.description || ""}`);
    } catch (e) { console.error(`TEST HATASI → ${chat}: ${e.message}`); }
  }
}

if (groups.length && TG_T && TG_LIST.length) {
  const text = formatTelegram(groups, CONFL);
  for (const chat of TG_LIST) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${TG_T}/sendMessage`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true })
      });
      const body = await r.json().catch(() => ({}));
      console.log(`telegram → ${chat}: ${r.status}${body.ok === false ? " — " + (body.description || "") : ""}`);
    } catch (e) { console.error(`telegram hatası (${chat}):`, e.message); }
  }
}

console.log(`\n${items.length} enstrüman · ${groups.length} yeni alarm · ${errors.length} hata · ${creditReport()} kredi · geçmişten ${usedHistory}, canlı ${usedLiveDaily}`);
if (errors.length === items.length) process.exit(1);

function fmt(v) { return v == null ? "  — " : String(v.toFixed(1)).padStart(5); }

/** Tek satırlık özet: kurulumun yönü, veri desteği ve varsayılan stop/hedefte sonuç.
 *  "Yüksek ihtimal" gibi bir ifade ancak koşul anlamlılık testini geçerse kurulur. */
function verdictLine(activeHist, testing, btFile, macro) {
  if (!activeHist?.length)
    return { tone: "none", head: "Kurulum yok", text: "Bugün tarihsel test koşulu sağlanmıyor." };
  const side = activeHist[0].side;
  const dir = side === "os" ? "alış" : "satış";
  const tested = activeHist.filter(a => a.sig && !a.sig.skipped);
  const passed = tested.filter(a => a.sig.verdict === "geçti");
  const best = tested.length ? tested.reduce((a, b) => (a.sig.p <= b.sig.p ? a : b)) : null;
  const m = macro?.[side];

  // varsayılan %2 hedef / %2 stop hücresi
  let bar = null;
  const ref = (passed[0] ?? best ?? activeHist[0]);
  const grid = btFile?.conditions?.[ref.key]?.barriers?.grid;
  if (grid) { const g = grid.find(x => x[0] === 2 && x[1] === 2); if (g) bar = { n: g[2], hit: g[3], ev: g[4], days: g[5] }; }

  let tone, head, text;
  if (passed.length) {
    tone = "strong";
    head = `${activeHist.length} koşul · veri destekliyor`;
    text = `${dir.charAt(0).toUpperCase() + dir.slice(1)} yönünde kurulum var ve "${passed[0].label}" koşulu `
      + `${passed[0].events} olayda anlamlılık testini geçiyor (p=${passed[0].sig.p}, ${testing?.tests ?? "?"} test için eşik ${passed[0].sig.alphaAdj}).`;
  } else if (best) {
    tone = "weak";
    head = `${activeHist.length} koşul · veri desteklemiyor`;
    text = `${dir.charAt(0).toUpperCase() + dir.slice(1)} yönünde kurulum var, ama geçmişte bu koşul koşulsuz duruma göre `
      + `ayırt edilebilir bir fark üretmemiş (en iyi p=${best.sig.p}, ${testing?.tests ?? "?"} test için eşik ${best.sig.alphaAdj}).`;
  } else {
    tone = "untested";
    head = `${activeHist.length} koşul · test edilemiyor`;
    text = `${dir.charAt(0).toUpperCase() + dir.slice(1)} yönünde kurulum var, ama olay pencereleri örtüştüğü için `
      + `anlamlı bir test yapacak kadar bağımsız gözlem yok.`;
  }
  if (bar) text += ` Varsayılan %2 hedef / %2 stop ile ${bar.n} olayda hedef önce gelme oranı %${bar.hit}, beklenen değer %${bar.ev}.`;
  if (m) text += ` Makro: ${m.text}.`;
  return { tone, head, text, dir, bar, passedCount: passed.length, testedCount: tested.length };
}
function pctFromGrid(grid, v) {
  if (v <= grid[0]) return 0;
  if (v >= grid[100]) return 100;
  for (let i = 0; i < 100; i++) {
    if (v >= grid[i] && v <= grid[i + 1]) {
      const span = grid[i + 1] - grid[i];
      return round1(i + (span > 0 ? (v - grid[i]) / span : 0));
    }
  }
  return null;
}
