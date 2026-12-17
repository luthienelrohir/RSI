/* Ağır analizler: tarihsel koşul testleri, dağılımlar, benzer senaryolar,
   anlamlılık (çoklu test düzeltmeli) ve stop/hedef ızgarası.
   Günde bir çalışır; API isteği yapmaz, yalnız data/history'yi okur. */
import fs from "node:fs/promises";
import { readHistory, writeJson, paths, ROOT } from "./lib/store.mjs";
import { asOfRsi, ymd, DAY } from "./lib/tf.mjs";
import { CONDITIONS, HORIZONS, findEvents, forwardStats, baseline,
         percentiles, similarity, conditionProfile } from "./lib/backtest.mjs";
import { winRateTest, sidakAlpha, familywiseP, tripleBarrier, effectiveN, pairOverlapRho } from "./lib/decision.mjs";

const PERIOD   = Number(process.env.RSI_PERIOD || 14);
const DO_BT    = process.env.BACKTEST !== "0";
const MIN_BARS = 260;
const ALPHA    = Number(process.env.ALPHA || 0.05);
const STOPS    = [1, 2, 3, 5];
const TARGETS  = [1, 2, 3, 5, 8];
const BARRIER_DAYS = Number(process.env.BARRIER_DAYS || 90);
const SIG_HORIZON  = Number(process.env.SIG_HORIZON || 30);

const list = JSON.parse(await fs.readFile(`${ROOT}/instruments.json`, "utf8"));
const index = { updated: new Date().toISOString(), period: PERIOD, horizons: HORIZONS, instruments: {} };
const t0 = Date.now();
const results = [];
let testCount = 0;

for (const it of list) {
  const h = await readHistory(it.id);
  if (!h?.bars?.length || h.bars.length < MIN_BARS) {
    index.instruments[it.id] = { name: it.name, ok: false,
      reason: h ? `yetersiz geçmiş (${h.bars.length} bar)` : "geçmiş verisi yok" };
    console.log(`${it.name.padEnd(11)} atlandı — ${index.instruments[it.id].reason}`);
    continue;
  }
  const daily = h.bars;
  const asof = asOfRsi(daily, PERIOD);
  const lastIdx = daily.length - 1;
  const refVec = { d1: asof.d[lastIdx], w1: asof.w[lastIdx], mn: asof.m[lastIdx] };
  const pip = it.pip && !it.proxy ? it.pip : null;
  const base = baseline(daily, HORIZONS);
  const conds = {};

  if (DO_BT) for (const c of CONDITIONS) {
    const ev = findEvents(asof, c);
    if (!ev.length) { conds[c.key] = { label: c.label, side: c.side, events: 0, stats: null }; continue; }
    const fs1 = forwardStats(daily, ev, HORIZONS, { pip, recentYears: 5 });
    const entry = {
      label: c.label, side: c.side,
      events: fs1.events, overlapPct: fs1.overlapPct,
      firstDate: ymd(daily[ev[0]].t), lastDate: ymd(daily[ev[ev.length - 1]].t),
      stats: fs1.stats
    };
    entry.profile = conditionProfile(entry, base, HORIZONS, c.side === "os");

    // 06: anlamlılık — örtüşme oranını ortalama korelasyonun vekili olarak kullanıyoruz
    const st = fs1.stats[SIG_HORIZON], bs = base[SIG_HORIZON];
    if (st && bs?.pos != null) {
      const rho = pairOverlapRho(daily, ev, SIG_HORIZON);
      const sig = winRateTest({ wins: Math.round(st.pos / 100 * st.n), n: st.n, rho, base: bs.pos / 100 });
      if (sig) { entry.sig = { ...sig, nRaw: st.n, rho: Number(rho.toPrecision(2)),
                               clusterPct: fs1.overlapPct, horizon: SIG_HORIZON }; testCount++; }
      else entry.sig = { skipped: true, reason: "örtüşmeden sonra 2'den az bağımsız gözlem kalıyor",
                         nRaw: st.n, rho: Number(rho.toPrecision(2)), clusterPct: fs1.overlapPct,
                         nEff: r1(effectiveN(st.n, rho)), horizon: SIG_HORIZON };
    }

    // 03: yol bağımlı stop/hedef sonuçları
    if (ev.length >= 5) {
      const grid = [];
      for (const tgt of TARGETS) for (const stp of STOPS) {
        const r = tripleBarrier(daily, ev, { stopPct: stp, targetPct: tgt, maxDays: BARRIER_DAYS, long: c.side === "os" });
        if (r) grid.push([tgt, stp, r.n, r.hitRate, r.ev, r.daysMed]);
      }
      if (grid.length) entry.barriers = { days: BARRIER_DAYS, long: c.side === "os",
        cols: ["hedef%", "stop%", "n", "hedefOnce%", "ev%", "gunMed"], grid };
    }
    conds[c.key] = entry;
  }

  results.push({ it, conds, daily, base, lastIdx, refVec, pip });
  const active = Object.values(conds).filter(v => v.events > 0).length;
  console.log(`${it.name.padEnd(11)} ${String(daily.length).padStart(5)} bar · ${active} koşulda olay`);
}

/* ---- çoklu test düzeltmesi: ancak tüm testler sayıldıktan sonra ---- */
const alphaAdj = sidakAlpha(ALPHA, Math.max(1, testCount));
const fwP = familywiseP(ALPHA, Math.max(1, testCount));
console.log(`\nToplam ${testCount} anlamlılık testi · düzeltilmiş eşik ${alphaAdj.toExponential(2)} · düzeltmesiz yanlış pozitif olasılığı %${Math.round(fwP * 100)}`);

for (const r of results) {
  for (const c of Object.values(r.conds)) {
    if (!c.sig || c.sig.skipped) continue;
    c.sig.m = testCount;
    c.sig.alpha = ALPHA;
    c.sig.alphaAdj = Number(alphaAdj.toPrecision(3));
    c.sig.passesRaw = c.sig.p < ALPHA;
    c.sig.passesAdjusted = c.sig.p < alphaAdj;
    c.sig.passesHarvey = Math.abs(c.sig.z) > 3.0;
    c.sig.verdict = c.sig.passesAdjusted && c.sig.nEff >= 10 ? "geçti"
                  : c.sig.passesRaw ? "düzeltmeden sonra kalmıyor" : "anlamlı değil";
  }
  const { it, conds, daily, base, lastIdx, refVec, pip } = r;
  const pct = percentiles(daily, PERIOD, refVec);
  const sim = similarity(daily, PERIOD, refVec, { top: 10, minGapDays: 30 });

  if (DO_BT) await writeJson(paths.sub("backtest", it.id), {
    id: it.id, name: it.name, sym: it.sym, proxy: !!it.proxy,
    updated: new Date().toISOString(), period: PERIOD, horizons: HORIZONS,
    coverage: { from: ymd(daily[0].t), to: ymd(daily[lastIdx].t), bars: daily.length,
                years: r1((daily[lastIdx].t - daily[0].t) / (365.25 * DAY)) },
    pip, unit: it.unit ?? null,
    pipNote: pip ? (daily[lastIdx].close / Math.min(...daily.map(b => b.close)) > 3
      ? "Fiyat ölçeği geçmişte çok değiştiği için eski olayların pip değerleri bugünkü seviyeyle doğrudan karşılaştırılamaz."
      : null) : "Vekil ETF ile izlendiği için pip değerleri MT5'teki CFD ile aynı ölçekte değil; yalnız yüzde kullanılır.",
    note: "Tarihsel testler yalnız günlük, haftalık ve aylık RSI ile yapılır; saatlik ve 4 saatlik geçmiş yoktur. Spread, swap ve komisyon dahil değildir.",
    testing: { alpha: ALPHA, tests: testCount, alphaAdj: Number(alphaAdj.toPrecision(3)),
               familywise: r2(fwP), sigHorizon: SIG_HORIZON,
               note: "ρ, olay pencerelerinin ortalama çift örtüşmesidir; Neff = N/(1+(N-1)ρ). Eşik Šidák ile düzeltilir." },
    baseline: base,
    conditions: conds
  });
  await writeJson(paths.sub("percentiles", it.id), {
    id: it.id, name: it.name, updated: new Date().toISOString(),
    ref: { date: ymd(daily[lastIdx].t), rsi: refVec }, tf: pct
  });
  await writeJson(paths.sub("similarity", it.id), {
    id: it.id, name: it.name, updated: new Date().toISOString(),
    ref: { date: ymd(daily[lastIdx].t), rsi: refVec },
    note: "Benzerlik yalnız günlük/haftalık/aylık RSI üzerinden ölçülür ve yükselme ihtimali değildir.",
    ...sim
  });

  const survived = Object.values(conds).filter(c => c.sig?.verdict === "geçti").length;
  index.instruments[it.id] = {
    name: it.name, ok: true, bars: daily.length,
    from: ymd(daily[0].t), to: ymd(daily[lastIdx].t),
    conditionsWithEvents: Object.values(conds).filter(v => v.events > 0).length,
    survivingConditions: survived
  };
  if (DO_BT) console.log(`${it.name.padEnd(11)} düzeltmeden sonra ayakta kalan koşul: ${survived}`);
}

index.backtest = DO_BT;
index.testing = { alpha: ALPHA, tests: testCount, alphaAdj: Number(alphaAdj.toPrecision(3)), familywise: r2(fwP) };
index.seconds = Math.round((Date.now() - t0) / 1000);
await writeJson(paths.data("analytics.json"), index, true);
console.log(`\nAnaliz tamam — ${index.seconds} sn`);

function r1(v) { return Math.round(v * 10) / 10; }
function r2(v) { return Math.round(v * 100) / 100; }
