/* Tarihsel günlük veri — ilk kurulumda derin backfill, sonra artımlı güncelleme.
   Çalıştırma: node scripts/backfill.mjs [--full]
   Kota: Twelve Data enstrümanı başına 1 kredi. Binance ücretsiz. */
import fs from "node:fs/promises";
import { tdSeries, bnDailyHistory, bnSeries, creditReport } from "./lib/providers.mjs";
import { readHistory, writeHistory, writeJson, readJson, mergeBars, paths, ROOT } from "./lib/store.mjs";
import { asOfRsi, DAY, ymd } from "./lib/tf.mjs";
import { round1, round2 } from "./lib/ta.mjs";

const FULL = process.argv.includes("--full");
const PERIOD = Number(process.env.RSI_PERIOD || 14);
const DEEP = Number(process.env.HISTORY_DEPTH || 5000);
const CHART_BARS = Number(process.env.CHART_BARS || 600);

const list = JSON.parse(await fs.readFile(`${ROOT}/instruments.json`, "utf8"));
const meta = { updated: new Date().toISOString(), period: PERIOD, instruments: {} };
let added = 0, failed = 0;

for (const it of list) {
  try {
    const prev = await readHistory(it.id);
    const haveTo = prev?.bars?.length ? prev.bars[prev.bars.length - 1].t : null;
    const deep = FULL || !prev || !prev.bars?.length;

    let fresh;
    if (it.p === "bn") {
      fresh = deep ? await bnDailyHistory(it.sym)
                   : await bnSeries(it.sym, "1d", 200, haveTo - 7 * DAY);
    } else {
      fresh = await tdSeries(it.sym, "1day", deep ? DEEP : 200);
    }

    const bars = mergeBars(prev?.bars ?? [], fresh);
    if (!bars.length) throw new Error("bar yok");
    const before = prev?.bars?.length ?? 0;
    added += Math.max(0, bars.length - before);
    const unchanged = prev && before === bars.length &&
                      prev.bars[before - 1].close === bars[bars.length - 1].close;

    if (!unchanged) await writeHistory(it.id, {
      name: it.name, sym: it.sym, provider: it.p === "bn" ? "binance" : "twelvedata",
      proxy: !!it.proxy
    }, bars);

    // Detay grafiği için son barlar + günlük RSI
    if (!unchanged) {
    const asof = asOfRsi(bars, PERIOD);
    const slice = bars.slice(-CHART_BARS);
    const off = bars.length - slice.length;
    await writeJson(paths.sub("chart", it.id), {
      id: it.id, name: it.name, sym: it.sym, proxy: !!it.proxy,
      updated: new Date().toISOString(),
      bars: slice.map(b => [ymd(b.t), round2(b.open), round2(b.high), round2(b.low), round2(b.close)]),
      rsi: slice.map((_, i) => round1(asof.d[off + i]))
    });
    }

    meta.instruments[it.id] = {
      name: it.name, sym: it.sym, proxy: !!it.proxy,
      provider: it.p === "bn" ? "binance" : "twelvedata",
      from: ymd(bars[0].t), to: ymd(bars[bars.length - 1].t), count: bars.length,
      years: Math.round((bars[bars.length - 1].t - bars[0].t) / (365.25 * DAY) * 10) / 10
    };
    console.log(`${it.name.padEnd(11)}${unchanged ? " ·" : "  "}${String(bars.length).padStart(5)} bar  ${ymd(bars[0].t)} → ${ymd(bars[bars.length - 1].t)}  (+${Math.max(0, bars.length - before)})`);
  } catch (e) {
    failed++;
    const old = await readJson(paths.hist(it.id));
    meta.instruments[it.id] = old
      ? { ...meta.instruments[it.id], name: it.name, sym: it.sym, from: old.from, to: old.to, count: old.count, error: e.message, stale: true }
      : { name: it.name, sym: it.sym, error: e.message, count: 0 };
    console.error(`${it.name.padEnd(11)} HATA: ${e.message}`);
  }
}

meta.credits = creditReport();
meta.mode = FULL ? "full" : "incremental";
await writeJson(paths.data("meta.json"), meta, true);
console.log(`\n${list.length} enstrüman · +${added} yeni bar · ${failed} hata · ${creditReport()} kredi`);
if (failed === list.length) process.exit(1);
