/* Ağır analizler: tarihsel koşul testleri, RSI dağılımları, benzer senaryolar.
   Günde bir kez çalışır; API isteği yapmaz, yalnız data/history içindeki veriyi kullanır. */
import fs from "node:fs/promises";
import { readHistory, writeJson, paths, ROOT } from "./lib/store.mjs";
import { asOfRsi, ymd, DAY } from "./lib/tf.mjs";
import { CONDITIONS, HORIZONS, findEvents, forwardStats, baseline, percentiles, similarity, conditionProfile } from "./lib/backtest.mjs";

const PERIOD = Number(process.env.RSI_PERIOD || 14);
const MIN_BARS = 260;
const DO_BT = process.env.BACKTEST !== "0";   // 0 ise yalnız yüzdelik + benzerlik güncellenir                       // en az ~1 yıl veri yoksa test yapma
const list = JSON.parse(await fs.readFile(`${ROOT}/instruments.json`, "utf8"));
const index = { updated: new Date().toISOString(), period: PERIOD, horizons: HORIZONS, instruments: {} };
const t0 = Date.now();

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

  // --- backtest ---
  const pip = it.pip && !it.proxy ? it.pip : null;
  const base = baseline(daily, HORIZONS);
  const conds = {};
  if (DO_BT) for (const c of CONDITIONS) {
    const ev = findEvents(asof, c);
    if (!ev.length) { conds[c.key] = { label: c.label, side: c.side, events: 0, stats: null }; continue; }
    const fs1 = forwardStats(daily, ev, HORIZONS, { pip, recentYears: 5 });
    conds[c.key] = {
      label: c.label, side: c.side,
      events: fs1.events, overlapPct: fs1.overlapPct,
      firstDate: ymd(daily[ev[0]].t), lastDate: ymd(daily[ev[ev.length - 1]].t),
      stats: fs1.stats
    };
    conds[c.key].profile = conditionProfile(conds[c.key], base, HORIZONS, c.side === "os");
  }

  const pct = percentiles(daily, PERIOD, refVec);
  const sim = similarity(daily, PERIOD, refVec, { top: 10, minGapDays: 30 });

  if (DO_BT) await writeJson(paths.sub("backtest", it.id), {
    id: it.id, name: it.name, sym: it.sym, proxy: !!it.proxy,
    updated: new Date().toISOString(), period: PERIOD, horizons: HORIZONS,
    coverage: { from: ymd(daily[0].t), to: ymd(daily[lastIdx].t), bars: daily.length,
                years: Math.round((daily[lastIdx].t - daily[0].t) / (365.25 * DAY) * 10) / 10 },
    note: "Tarihsel testler yalnız günlük, haftalık ve aylık RSI ile yapılır; saatlik ve 4 saatlik geçmiş yoktur. Spread, swap ve komisyon dahil değildir.",
    pip, unit: it.unit ?? null,
    pipNote: pip ? (daily[daily.length - 1].close / Math.min(...daily.map(b => b.close)) > 3
      ? "Fiyat ölçeği geçmişte çok değiştiği için eski olayların pip değerleri bugünkü fiyat seviyesiyle doğrudan karşılaştırılamaz; son 5 yıl satırına bakın."
      : null) : "Bu enstrüman vekil ETF ile izlendiği için pip/puan değerleri MT5'teki CFD ile aynı ölçekte değildir; yalnız yüzde kullanılır.",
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

  const active = Object.entries(conds).filter(([, v]) => v.events > 0).length;
  if (!DO_BT) console.log(`${it.name.padEnd(11)} yüzdelik + benzerlik güncellendi (backtest atlandı)`); else
  index.instruments[it.id] = {
    name: it.name, ok: true, bars: daily.length,
    from: ymd(daily[0].t), to: ymd(daily[lastIdx].t),
    conditionsWithEvents: active
  };
  console.log(`${it.name.padEnd(11)} ${String(daily.length).padStart(5)} bar · ${active} koşulda olay · yüzdelik ${pct.d1?.pct ?? "—"}`);
}

index.backtest = DO_BT;
index.seconds = Math.round((Date.now() - t0) / 1000);
await writeJson(paths.data("analytics.json"), index, true);
console.log(`\nAnaliz tamam — ${index.seconds} sn`);
