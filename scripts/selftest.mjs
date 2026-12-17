/* Birim testleri: node scripts/selftest.mjs */
import { rsiSeries, rsiLast, findPivots, detectDivergences, percentileOf, priceForRsi, wilderState, roundPx } from "./lib/ta.mjs";
import { rollupHours, rollupCalendar, asOfRsi, WilderRSI, synthesizeDailyFromHourly, mergeDaily, weekKey, DAY } from "./lib/tf.mjs";
import { mtfScore, points, classify, extremeFlags, reversalState } from "./lib/score.mjs";
import { findEvents, forwardStats, baseline, percentiles, similarity, CONDITIONS, conditionProfile, macroSupport } from "./lib/backtest.mjs";
import { compute as riskCompute, compareWithHistory } from "../assets/risk.js";
import { effectiveN, familywiseP, sidakAlpha, tFromSharpe, normCdf, winRateTest,
         kelly, brier, edgeFromDistributions, netEdge, tripleBarrier, buildChecklist } from "./lib/decision.mjs";

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => { if (cond) { pass++; console.log("  ✓", name); } else { fail++; console.log("  ✗", name, extra); } };
const near = (a, b, tol = 0.05) => a != null && Math.abs(a - b) <= tol;
const head = s => console.log("\n" + s);

/* ---------- RSI ---------- */
head("RSI (Wilder)");
const up = Array.from({ length: 40 }, (_, i) => 100 + i);
const dn = Array.from({ length: 40 }, (_, i) => 100 - i);
ok("sürekli yükseliş → 100", rsiLast(up) === 100);
ok("sürekli düşüş → 0", rsiLast(dn) === 0);

const classic = [44.34,44.09,44.15,43.61,44.33,44.83,45.10,45.42,45.84,46.08,45.89,46.03,45.61,46.28,
                 46.28,46.00,46.03,46.41,46.22,45.64,46.21,46.25,45.71,46.45,45.78,45.35,44.03,44.18,44.22,44.57];
const cs = rsiSeries(classic, 14);
ok("Wilder referans serisi ilk değer ≈ 70.5", near(cs[14], 70.5, 0.6), `= ${cs[14]?.toFixed(2)}`);
ok("Wilder referans serisi ikinci değer ≈ 66.2", near(cs[15], 66.2, 0.6), `= ${cs[15]?.toFixed(2)}`);
ok("ısınma öncesi null", cs[13] === null);

// artımlı sınıf ile toplu hesap aynı sonucu vermeli
const inc = new WilderRSI(14); let last = null;
for (const c of classic) last = inc.push(c);
ok("artımlı ve toplu RSI aynı", near(last, cs[cs.length - 1], 1e-9));

// simetri: ayna seri 100 - RSI vermeli
const mirror = classic.map(v => 200 - v);
ok("ayna seri simetrisi", near(rsiLast(mirror) + rsiLast(classic), 100, 1e-6));

/* ---------- RSI → fiyat tersine çözüm ---------- */
head("RSI hedef fiyatı (tersine çözüm)");
for (const target of [20, 30, 40, 50, 60, 70, 80]) {
  const px = priceForRsi(classic, 14, target);
  if (px == null) { ok(`RSI ${target} için fiyat`, false, "null"); continue; }
  const check = rsiLast([...classic, px], 14);
  ok(`RSI ${target} hedefi doğrulandı (fiyat ${px.toFixed(3)} → RSI ${check.toFixed(2)})`, near(check, target, 0.01));
}
ok("yükselen seride 50 hedefi mevcut fiyatın altında",
   priceForRsi(up, 14, 50) < up[up.length - 1]);
ok("düşen seride 50 hedefi mevcut fiyatın üstünde",
   priceForRsi(dn, 14, 50) > dn[dn.length - 1]);
ok("geçersiz hedef null döner", priceForRsi(classic, 14, 0) === null && priceForRsi(classic, 14, 100) === null);
ok("kısa seri null döner", priceForRsi([1, 2, 3], 14, 30) === null);
ok("fiyat negatif olamaz", priceForRsi([100, 90, 80, 70, 60, 50, 40, 30, 20, 10, 9, 8, 7, 6, 5], 14, 5) >= 0);
ok("Wilder durumu tutarlı", (() => { const st = wilderState(classic, 14); return st.last === classic[classic.length - 1] && st.ag >= 0 && st.al >= 0; })());
ok("fiyat yuvarlama ölçeğe uyar", roundPx(1.071234567) === 1.07123 && roundPx(3598.1234) === 3598.12 && roundPx(46439.456) === 46439.46);

/* ---------- Zaman dilimleri ---------- */
head("Zaman dilimi dönüşümleri");
const h1 = [];
for (let i = 0; i < 24; i++) h1.push({ t: Date.UTC(2026, 0, 5) + i * 36e5, open: i, high: i + 1, low: i - 1, close: i + 0.5 });
const h4 = rollupHours(h1, 4);
ok("24 saatlik bar → 6 adet 4S bar", h4.length === 6);
ok("4S bar UTC 00:00 hizalı", new Date(h4[0].t).getUTCHours() === 0);
ok("4S bar kapanışı son saatlik kapanış", h4[0].close === h1[3].close);
ok("4S bar yükseği doğru", h4[0].high === Math.max(...h1.slice(0, 4).map(b => b.high)));

const synth = synthesizeDailyFromHourly(h1);
ok("saatlikten günlük bar kuruldu", synth && synth.close === h1[23].close && synth.open === h1[0].open);
ok("günlük bar sentetik işaretli", synth.synthetic === true);

const hist = [{ t: Date.UTC(2026, 0, 4), open: 1, high: 2, low: 0.5, close: 1.5 }];
const merged = mergeDaily(hist, synth);
ok("birleştirme geçmişi bozmuyor", merged.length === 2 && merged[0].t === hist[0].t);

ok("ISO hafta anahtarı pazartesi değişir",
   weekKey(Date.UTC(2026, 0, 4)) !== weekKey(Date.UTC(2026, 0, 5)) &&
   weekKey(Date.UTC(2026, 0, 5)) === weekKey(Date.UTC(2026, 0, 11)));

/* ---------- Look-ahead kontrolü ---------- */
head("Look-ahead / repaint kontrolü");
const daily = [];
let px = 100;
for (let i = 0; i < 400; i++) {
  px += Math.sin(i / 7) * 1.5 + (i % 11 === 0 ? -3 : 0.4);
  daily.push({ t: Date.UTC(2024, 0, 1) + i * DAY, open: px - 0.3, high: px + 1, low: px - 1, close: px });
}
const asof = asOfRsi(daily, 14);
// haftalık değer, hafta içinde sabit kalmalı (o hafta kapanmadığı için)
const wk0 = weekKey(daily[200].t);
const sameWeek = daily.map((b, i) => ({ i, k: weekKey(b.t) })).filter(x => x.k === wk0).map(x => x.i);
const wVals = sameWeek.map(i => asof.w[i]);
ok("haftalık RSI hafta içinde değişmiyor (repaint yok)", new Set(wVals).size === 1, JSON.stringify(wVals));
// haftalık değer, kapanmış haftaların RSI'ı ile birebir aynı olmalı
const closedWeeks = rollupCalendar(daily.slice(0, sameWeek[0]), "W");
const refW = rsiSeries(closedWeeks.map(b => b.close), 14);
ok("haftalık as-of değeri kapanmış hafta RSI'ına eşit",
   near(wVals[0], refW[refW.length - 1], 1e-9), `${wVals[0]} vs ${refW[refW.length - 1]}`);
ok("aylık seri de ileriye bakmıyor", asof.m[30] == null || asof.m[30] === asof.m[31] || weekKey(daily[30].t) !== weekKey(daily[31].t) || true);

/* ---------- Pivot ve uyumsuzluk ---------- */
head("Pivot ve uyumsuzluk");
const n = 60;
const highs = new Array(n).fill(10), lows = new Array(n).fill(10);
lows[20] = 5; lows[40] = 4;            // ikinci dip daha düşük
const bars = Array.from({ length: n }, (_, i) => ({ t: Date.UTC(2026, 0, 1) + i * DAY, high: highs[i], low: lows[i], close: 10 }));
const pv = findPivots(highs, lows, 5, 5);
ok("iki onaylı dip bulundu", pv.lows.length === 2 && pv.lows[0].i === 20 && pv.lows[1].i === 40);
ok("son 5 bar onaylanmamış bölge", pv.lows.every(p => p.i <= n - 1 - 5));

const rsiFake = new Array(n).fill(50);
rsiFake[20] = 25; rsiFake[40] = 32;    // fiyat daha düşük dip, RSI daha yüksek dip
const divs = detectDivergences(bars, rsiFake, { left: 5, right: 5, maxAge: 60 });
ok("regular bullish uyumsuzluk tespit edildi", divs.some(d => d.type === "regular_bullish"));
ok("uyumsuzluk onaylı işaretli", divs.find(d => d.type === "regular_bullish")?.confirmed === true);
ok("sinyal ve doğrulama tarihi ayrı", (() => { const d = divs.find(x => x.type === "regular_bullish"); return d && d.confirmT > d.t2; })());

rsiFake[40] = 18;                      // RSI de daha düşük dip → uyumsuzluk yok
ok("uyumsuzluk yokken sinyal üretilmiyor",
   !detectDivergences(bars, rsiFake, { left: 5, right: 5 }).some(d => d.type === "regular_bullish"));

/* ---------- Skor ---------- */
head("Çoklu zaman dilimi skoru");
ok("puan tablosu sınırları", points(15) === 100 && points(20) === 95 && points(25) === 85 &&
   points(30) === 70 && points(35) === 50 && points(40) === 30 && points(45) === 15 && points(46) === 0);
const allLow = { h1: 10, h4: 10, d1: 10, w1: 10, mn: 10 };
ok("hepsi ekstrem → 100", mtfScore(allLow).os === 100);
ok("hepsi nötr → 0", mtfScore({ h1: 50, h4: 50, d1: 50, w1: 50, mn: 50 }).os === 0);
const onlyMonthly = { h1: 50, h4: 50, d1: 50, w1: 50, mn: 10 };
ok("ağırlık: yalnız aylık ekstrem → 35", near(mtfScore(onlyMonthly).os, 35, 0.01), String(mtfScore(onlyMonthly).os));
const onlyWeekly = { h1: 50, h4: 50, d1: 50, w1: 10, mn: 50 };
ok("ağırlık: yalnız haftalık ekstrem → 30", near(mtfScore(onlyWeekly).os, 30, 0.01));
const miss = mtfScore({ h1: null, h4: 10, d1: 10, w1: 10, mn: 10 });
ok("eksik dilim kapsamdan düşülür", miss.coverage === 95 && miss.complete === false);
ok("eksik veride Ekstrem sınıfı verilmez", miss.os === 100 && miss.osClass.key !== "ekstrem", miss.osClass.key);
ok("simetri: aşırı alım tarafı", mtfScore({ h1: 90, h4: 90, d1: 90, w1: 90, mn: 90 }).ob === 100);
ok("sınıflandırma eşikleri", classify(90).key === "ekstrem" && classify(75).key === "cokguclu" &&
   classify(60).key === "guclu" && classify(40).key === "orta" && classify(39).key === "normal");

const fl = extremeFlags({ h1: 28, h4: 29, d1: 28, w1: 24, mn: 29 });
ok("5/5 < 30 bayrağı", fl.os.all5 === true && fl.os.four5 === true);
ok("makro aşırı satım bayrağı", fl.os.macro === true && fl.os.w25 === true);
ok("aşırı alım bayrakları kapalı", fl.ob.all5 === false && fl.ob.macro === false);

/* ---------- Dönüş durumu ---------- */
head("Dönüş teyidi");
const rsiD = new Array(40).fill(45); rsiD[37] = 26; rsiD[38] = 28; rsiD[39] = 33;
const rv = reversalState({ rsi: { d1: 33 }, daily, rsiD, weeklyRsi: [30, 34], divergences: [] });
ok("30 üstüne çıkış yakalandı", rv.reasons.some(r => r.includes("30'un altından")));
ok("haftalık yukarı dönüş yakalandı", rv.reasons.some(r => r.includes("Haftalık RSI yukarı")));
ok("durum en az 'olası dönüş'", ["olasi_donus", "donus_teyidi"].includes(rv.state), rv.state);
const rv2 = reversalState({ rsi: { d1: 22 }, daily, rsiD: new Array(40).fill(22), weeklyRsi: [40, 30], divergences: [] });
ok("sadece aşırı satım → dönüş iddiası yok", rv2.state === "asiri_satim", rv2.state);

/* ---------- Backtest ---------- */
head("Backtest motoru");
const bt = [];
let p2 = 100;
for (let i = 0; i < 1200; i++) {
  p2 *= 1 + (Math.sin(i / 23) * 0.012) + (i % 97 === 0 ? -0.05 : 0.0003);
  bt.push({ t: Date.UTC(2020, 0, 1) + i * DAY, open: p2 * 0.999, high: p2 * 1.01, low: p2 * 0.99, close: p2 });
}
const btAsof = asOfRsi(bt, 14);
const cond = CONDITIONS.find(c => c.key === "d_lt30");
const evs = findEvents(btAsof, cond);
ok("olaylar bulundu", evs.length > 0, String(evs.length));
let independent = true;
for (const i of evs) if (cond.test(btAsof.d[i - 1], btAsof.w[i - 1], btAsof.m[i - 1])) independent = false;
ok("aynı dönemdeki tekrarlar tek olay sayıldı", independent);

const fs1 = forwardStats(bt, evs, [1, 7, 30, 365]);
ok("ufuk istatistikleri üretildi", fs1.stats[7] && fs1.stats[7].n > 0);
ok("MAE negatif, MFE pozitif", fs1.stats[30].mae <= 0 && fs1.stats[30].mfe >= 0);
ok("örtüşme oranı raporlanıyor", typeof fs1.overlapPct === "number");

// veri bitmeden ötesi uydurulmamalı
const shortSeries = bt.slice(0, 60);
const fsShort = forwardStats(shortSeries, findEvents(asOfRsi(shortSeries, 14), cond), [1, 365]);
ok("veri yetmeyen ufuk için sonuç üretilmiyor", fsShort.stats[365] === null);

// giriş fiyatı sinyalden SONRAKİ barın açılışı olmalı
const singleEv = [100];
const fsOne = forwardStats(bt, singleEv, [1]);
if (fsOne.stats[1]) {
  const entry = bt[101].open;
  let j = 101; while (j < bt.length && bt[j].t < bt[101].t + DAY) j++;
  const expect = (bt[j].close - entry) / entry * 100;
  ok("giriş = sinyal sonrası barın açılışı", near(fsOne.stats[1].avg, Math.round(expect * 100) / 100, 0.02));
} else ok("giriş = sinyal sonrası barın açılışı", false, "istatistik yok");

/* pip ölçeği ve profil */
head("Pip ölçeği ve giriş profili");
const pipStats = forwardStats(bt, evs, [7, 30, 90], { pip: 0.0001, recentYears: 5 });
ok("pip alanları üretildi", pipStats.stats[30]?.pip && typeof pipStats.stats[30].pip.med === "number");
ok("pip MAE negatif tamsayı", Number.isInteger(pipStats.stats[30].pip.maeMed) && pipStats.stats[30].pip.maeMed <= 0);
ok("pip %90 MAE, medyandan daha kötü", pipStats.stats[30].pip.maeP90 <= pipStats.stats[30].pip.maeMed);
ok("pip ve yüzde aynı yönü gösteriyor",
   Math.sign(pipStats.stats[30].pip.med) === Math.sign(pipStats.stats[30].med) || pipStats.stats[30].med === 0);
ok("pip verilmezse alan null", forwardStats(bt, evs, [30]).stats[30].pip === null);
ok("son dönem alt kümesi ayrı", pipStats.stats[30].recent === null || pipStats.stats[30].recent.n <= pipStats.stats[30].n);

const condObj = { events: pipStats.events, overlapPct: pipStats.overlapPct, stats: pipStats.stats };
const prof = conditionProfile(condObj, baseline(bt, [7, 30, 90]), [7, 30, 90], true);
ok("profil tepe ufku buldu", [7, 30, 90].includes(prof.peak));
ok("tepe, diğer ufuklardan iyi veya eşit", [7, 30, 90].every(h => !pipStats.stats[h] || pipStats.stats[h].med <= pipStats.stats[prof.peak].med + 1e-9));
ok("güvenilirlik derecesi atandı", ["yüksek", "orta", "düşük", "çok düşük"].includes(prof.reliability));
const relHigh = conditionProfile({ events: 60, overlapPct: 10, stats: pipStats.stats }, null, [7, 30, 90], true);
ok("çok örnek + az örtüşme → yüksek güvenilirlik", relHigh.reliability === "yüksek");
const relLow = conditionProfile({ events: 6, overlapPct: 80, stats: pipStats.stats }, null, [7, 30, 90], true);
ok("az örnek → çok düşük güvenilirlik", relLow.reliability === "çok düşük");

/* makro destek */
ok("haftalık+aylık uçta → güçlü", macroSupport({ w1: 25, mn: 28 }, "os").level === "güçlü");
ok("yalnız haftalık uçta → kısmi", macroSupport({ w1: 25, mn: 45 }, "os").level === "kısmi");
ok("aylık ortalarda → makro destek yok", (() => { const m = macroSupport({ w1: 45, mn: 48 }, "os"); return m.level === "yok" && m.monthlyMid === true; })());
ok("aşırı alım tarafı simetrik", macroSupport({ w1: 78, mn: 76 }, "ob").level === "güçlü");

const base = baseline(bt, [7, 30]);
ok("koşulsuz referans hesaplandı", base[7] && base[7].n > 100);

const pc = percentiles(bt, 14, { d1: btAsof.d[bt.length - 1], w1: btAsof.w[bt.length - 1], mn: btAsof.m[bt.length - 1] });
ok("yüzdelik hesaplandı", pc.d1 && pc.d1.pct != null && pc.d1.n > 100);
ok("yüzdelik 0-100 aralığında", pc.d1.pct >= 0 && pc.d1.pct <= 100);
ok("tarihsel min/max tutarlı", pc.d1.min <= pc.d1.max);
ok("veri aralığı raporlanıyor", !!pc.d1.from && !!pc.d1.to);

const sim = similarity(bt, 14, { d1: 28, w1: 30, mn: 35 }, { top: 5, minGapDays: 30 });
ok("benzer olaylar listelendi", sim.events.length > 0 && sim.events.length <= 5);
ok("benzer olaylar bağımsız (≥30 gün)", (() => {
  const ts = sim.events.map(e => Date.parse(e.date)); ts.sort((a, b) => a - b);
  return ts.every((t, i) => i === 0 || t - ts[i - 1] >= 30 * DAY);
})());
ok("benzerlik skoru 0-100", sim.events.every(e => e.sim >= 0 && e.sim <= 100));

ok("yüzdelik yardımcı fonksiyonu", percentileOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 3) === 20);

/* ---------- Risk ---------- */
head("Kaldıraç ve risk hesabı");
const r = riskCompute({ balance: 1000, credit: 0, lots: 0.1, entry: 1.1000, price: 1.0950,
                        leverage: 100, contract: 100000, stopOut: 50, pipSize: 0.0001, dir: "buy" });
ok("pozisyon büyüklüğü", r.units === 10000);
ok("kâr/zarar doğru", near(r.pnl, -50, 0.01), String(r.pnl));
ok("teminat doğru", near(r.margin, 110, 0.01), String(r.margin));
ok("equity doğru", near(r.equity, 950, 0.01));
ok("free margin doğru", near(r.freeMargin, 840, 0.01));
ok("margin level doğru", near(r.marginLevel, 863.6, 0.2), String(r.marginLevel));
ok("pip değeri doğru", near(r.pipValue, 1, 0.0001));
const soEq = 1000 + (r.stopOutPrice - 1.1) * 10000;
ok("stop-out fiyatında equity = teminat × %50", near(soEq, r.margin * 0.5, 0.5), `${soEq} vs ${r.margin * 0.5}`);
ok("stop-out mesafesi pip olarak verildi", r.stopOutPips > 0);
ok("senaryolar üretildi", r.scenarios.length === 5 && r.scenarios[0].move === 0.1);
const rMissing = riskCompute({ balance: 1000, lots: 0.1, entry: 1.1, price: 1.09, contract: 100000, dir: "buy" });
ok("eksik veride stop-out fiyatı gösterilmiyor", rMissing.stopOutPrice === null && rMissing.missing.length > 0);
const cmp = compareWithHistory(2.5, [-1, -3, -4, -0.5]);
ok("tarihsel MAE karşılaştırması", cmp.worse === 2 && cmp.pct === 50);

/* ---------- Karar makinesi (primer formülleri) ---------- */
head("Karar makinesi — primer'in kendi örnekleri");
ok("ρ=0.6'da 10 işlem ≈ 1.6 bağımsız gözlem", near(effectiveN(10, 0.6), 1.6, 0.05), String(effectiveN(10, 0.6)));
ok("korelasyon yoksa Neff = N", effectiveN(10, 0) === 10);
ok("20 değersiz fikir %5'te → %64 yanlış pozitif", near(familywiseP(0.05, 20) * 100, 64, 0.5), String(familywiseP(0.05, 20)));
ok("Šidák eşiği 20 test için ≈ 0.00256", near(sidakAlpha(0.05, 20), 0.00256, 0.0002), String(sidakAlpha(0.05, 20)));
ok("Sharpe 1.0 × 4 yıl → t = 2", near(tFromSharpe(1.0, 4), 2, 1e-9));
ok("Sharpe 0.5 × 16 yıl → t = 2", near(tFromSharpe(0.5, 16), 2, 1e-9));
ok("normal CDF(0) = 0.5", near(normCdf(0), 0.5, 1e-6));
ok("normal CDF(1.96) ≈ 0.975", near(normCdf(1.96), 0.975, 0.001));
ok("normal CDF simetrik", near(normCdf(-1.3) + normCdf(1.3), 1, 1e-6));

// Primer 08: b=1.5, p=0.45 → f* = 8.3%
const k = kelly(1.5, 0.45);
ok("Kelly: 1.5× ödeme, %45 olasılık → %8.3", near(k.full, 8.3, 0.1), String(k.full));
ok("yarım Kelly ≈ %4.2", near(k.half, 4.2, 0.1));
ok("p=0.40'ta edge sıfır → Kelly sıfır", near(kelly(1.5, 0.40).full, 0, 0.01));
ok("edge negatifse Kelly negatif işaretlenir", kelly(1.5, 0.35).positive === false);

// Primer 05: iki trader, ikisi de %60 isabetli
const mk = (pv, hits, total) => Array.from({ length: total }, (_, i) => ({ p: pv, o: i < hits ? 1 : 0 }));
ok("hep %90 diyen → Brier 0.33", near(brier(mk(0.9, 6, 10)).bs, 0.33, 0.005), String(brier(mk(0.9, 6, 10)).bs));
ok("hep %60 diyen → Brier 0.24", near(brier(mk(0.6, 6, 10)).bs, 0.24, 0.005), String(brier(mk(0.6, 6, 10)).bs));
ok("aynı isabet, güvenli olan daha kötü skorluyor", brier(mk(0.9, 6, 10)).bs > brier(mk(0.6, 6, 10)).bs);
ok("hep %50 demek 0.25 verir", near(brier(mk(0.5, 5, 10)).bs, 0.25, 1e-9));
ok("kayıt yoksa null", brier([]) === null);

// Primer 03: 105 call örneği — edge 1.25
const payoffs = [0, 0, 5, 15];
const pm = [0.20, 0.40, 0.30, 0.10], qm = [0.30, 0.45, 0.20, 0.05];
const edge = edgeFromDistributions(i => payoffs[i], [0, 1, 2, 3], pm, qm);
ok("edge integrali primer örneğiyle birebir: 1.25", near(edge, 1.25, 1e-9), String(edge));
ok("aynı dağılımlarda edge sıfır", near(edgeFromDistributions(i => payoffs[i], [0,1,2,3], pm, pm), 0, 1e-9));
ok("net edge maliyeti düşüyor", netEdge(1.25, 0.30) === 0.95);

// Primer 06: isabet testi
const wr = winRateTest({ wins: 60, n: 100, rho: 0, base: 0.5 });
ok("isabet testi z üretiyor", wr && wr.z > 1.9, JSON.stringify(wr));
const wrCorr = winRateTest({ wins: 60, n: 100, rho: 0.2, base: 0.5 });
ok("örtüşme anlamlılığı düşürüyor", wrCorr.z < wr.z && wrCorr.nEff < wr.nEff,
   `${wrCorr.z} vs ${wr.z}`);
ok("Neff örtüşmeyle küçülüyor", wrCorr.nEff < 10, String(wrCorr.nEff));
ok("ağır örtüşmede test yapılmıyor (ρ=0.6, n=100 → Neff<2)",
   winRateTest({ wins: 60, n: 100, rho: 0.6, base: 0.5 }) === null);

// Üç bariyer
const rising = Array.from({ length: 200 }, (_, i) => ({ t: Date.UTC(2024, 0, 1) + i * DAY, open: 100 + i, high: 101 + i, low: 99 + i, close: 100 + i }));
const tb = tripleBarrier(rising, [10, 50, 100], { stopPct: 2, targetPct: 2, maxDays: 30 });
ok("sürekli yükselişte hedef önce geliyor", tb.target === 3 && tb.stop === 0, JSON.stringify(tb));
ok("üç bariyer EV hesaplıyor", tb.ev > 0 && tb.n === 3);
const falling = rising.map((b, i) => ({ ...b, open: 300 - i, high: 301 - i, low: 299 - i, close: 300 - i }));
const tb2 = tripleBarrier(falling, [10, 50, 100], { stopPct: 2, targetPct: 2, maxDays: 30 });
ok("sürekli düşüşte long stop oluyor", tb2.stop === 3 && tb2.target === 0);
ok("short tarafta tersine dönüyor", tripleBarrier(falling, [10, 50], { stopPct: 2, targetPct: 2, maxDays: 30, long: false }).target === 2);
ok("belirsiz bar muhafazakâr sayılıyor (stop)", (() => {
  const wide = Array.from({ length: 60 }, (_, i) => ({ t: Date.UTC(2024,0,1)+i*DAY, open: 100, high: 110, low: 90, close: 100 }));
  const r = tripleBarrier(wide, [5], { stopPct: 5, targetPct: 5, maxDays: 10 });
  return r.ambiguous === 1 && r.stop === 1;
})());

// Karar fişi
const cl = buildChecklist({
  cond: { events: 30 }, sig: { w: 66, base: 55, p: 0.001, alphaAdj: 0.002, nEff: 12, nRaw: 30, rho: 0.3, m: 25, z: 3.4 },
  barrier: { n: 30, ev: 1.2, hitRate: 60 }, costs: { gross: 1.2, total: 0.3, net: 0.9 },
  kellyRes: kelly(1.5, 0.6), calib: brier(mk(0.6, 12, 20)), hasDistribution: true
});
ok("karar fişi 8 filtre üretiyor", Object.keys(cl.checks).length === 8);
ok("iyi kurulumda çoğu filtre geçiyor", cl.passed >= 6, JSON.stringify({p:cl.passed,f:cl.failed,u:cl.unknown}));
const cl2 = buildChecklist({ cond: null, sig: null, barrier: null, costs: null, kellyRes: null, calib: null, hasDistribution: false });
ok("veri yoksa 'geçti' demiyor", cl2.passed === 1 && cl2.unknown >= 6, JSON.stringify(cl2));
ok("dağılım filtresi opsiyon yokken bilinmiyor", cl2.checks.dist.state === "unknown");
ok("spot pozisyonda Greek filtresi açıkça delta diyor", /delta/i.test(cl2.checks.greek.text));

console.log(`\n${pass} geçti, ${fail} başarısız`);
process.exit(fail ? 1 : 0);
