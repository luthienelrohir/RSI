/* Karar makinesi — "How to Find an Edge in the Options Market" primer'indeki
   araçların bu veri setine uygulanmış hâli.
   Hiçbiri AL/SAT sinyali üretmez; bir kurulumun hangi filtreleri geçip
   geçmediğini ölçer. */
import { DAY } from "./tf.mjs";
import { median, mean, round2, round1 } from "./ta.mjs";

/* ---------- 06: örneklem ve çoklu test ---------- */

/** Örtüşen olaylar bağımsız kanıt değildir: Neff = N / (1 + (N-1)ρ). */
export function effectiveN(n, rho) {
  if (!n || n <= 0) return 0;
  const r = Math.max(0, Math.min(0.99, rho ?? 0));
  return n / (1 + (n - 1) * r);
}

/** Olay pencerelerinin ortalama ÇİFT örtüşmesi — Neff formülünün istediği
 *  ortalama korelasyonun vekili. İki olayın ileri pencereleri ne kadar ortak
 *  gün paylaşıyorsa getirileri o oranda aynı veriyi taşır.
 *  Ardışık olayların kümelenmesi değil, bütün çiftlerin ortalaması alınır. */
export function pairOverlapRho(daily, events, horizonDays) {
  const t = events.map(i => (daily[i + 1] ?? daily[i])?.t).filter(v => v != null);
  const n = t.length;
  if (n < 2) return 0;
  const H = horizonDays * DAY;
  let sum = 0, pairs = 0;
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) {
    const gap = Math.abs(t[b] - t[a]);
    sum += gap >= H ? 0 : (H - gap) / H;
    pairs++;
  }
  return pairs ? sum / pairs : 0;
}

/** m test yapıldığında en az bir yanlış pozitif görme olasılığı: P = 1-(1-α)^m. */
export const familywiseP = (alpha, m) => 1 - Math.pow(1 - alpha, m);

/** Šidák düzeltmesi: tek testin geçmesi gereken eşik. */
export const sidakAlpha = (alpha, m) => (m > 0 ? 1 - Math.pow(1 - alpha, 1 / m) : alpha);

/** t ≈ SR·√T */
export const tFromSharpe = (sr, years) => (sr == null || years == null ? null : sr * Math.sqrt(years));

/** Standart normal kümülatif (Abramowitz-Stegun 7.1.26). */
export function normCdf(z) {
  const s = z < 0 ? -1 : 1, x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return 0.5 * (1 + s * y);
}

/** Koşullu isabet oranının baz orandan farkı için iki yanlı test (Neff ile). */
export function winRateTest({ wins, n, rho = 0, base }) {
  const ne = effectiveN(n, rho);
  if (!ne || ne < 2 || base == null || base <= 0 || base >= 1) return null;
  const w = wins / n;
  const se = Math.sqrt(base * (1 - base) / ne);
  if (!(se > 0)) return null;
  const z = (w - base) / se;
  return { z: round2(z), p: round2(2 * (1 - normCdf(Math.abs(z)))), w: round1(w * 100), base: round1(base * 100), nEff: round1(ne) };
}

/* ---------- 03 + 07: edge ve maliyet ---------- */

/** Edge = Σ payoff × (p − q). Burada p koşullu, q koşulsuz dağılımdır. */
export function edgeFromDistributions(payoff, buckets, p, q) {
  let e = 0;
  for (let i = 0; i < buckets.length; i++) e += payoff(buckets[i]) * ((p[i] ?? 0) - (q[i] ?? 0));
  return e;
}

/** Net = Edge − (spread + komisyon + kayma). Hepsi yüzde cinsinden. */
export const netEdge = (edge, costs) => (edge == null ? null : round2(edge - (costs ?? 0)));

/* ---------- 08: boyut ---------- */

/** Kelly oranı: f* = (b·p − (1−p)) / b. b = kazançta risk başına kazanç. */
export function kelly(b, p) {
  if (!(b > 0) || p == null || p < 0 || p > 1) return null;
  const f = (b * p - (1 - p)) / b;
  return { full: round2(f * 100), half: round2(f * 50), positive: f > 0 };
}

/* ---------- 05: kalibrasyon ---------- */

/** Brier skoru: BS = (1/N) Σ (p_i − o_i)². Düşük olan iyi, 0.25 = yazı tura. */
export function brier(records) {
  const rows = (records ?? []).filter(r => r && typeof r.p === "number" && (r.o === 0 || r.o === 1));
  if (!rows.length) return null;
  const bs = rows.reduce((a, r) => a + (r.p - r.o) ** 2, 0) / rows.length;
  // kalibrasyon eğrisi için kovalar
  const bins = Array.from({ length: 10 }, (_, i) => ({ lo: i / 10, hi: (i + 1) / 10, n: 0, hit: 0, sum: 0 }));
  for (const r of rows) {
    const b = bins[Math.min(9, Math.floor(r.p * 10))];
    b.n++; b.hit += r.o; b.sum += r.p;
  }
  return {
    bs: round2(bs), n: rows.length,
    better: bs < 0.25,
    bins: bins.filter(b => b.n > 0).map(b => ({ mid: round2(b.sum / b.n), obs: round2(b.hit / b.n), n: b.n }))
  };
}

/* ---------- 03 uygulaması: üç bariyerli sonuç ---------- */

/** Her olay için, hedef mi stop mu önce geldi? Yol bağımlı, look-ahead yok.
 *  Giriş sinyalden sonraki barın açılışı; bariyerlere gün içi high/low ile bakılır.
 *  Aynı barda ikisi de görülürse sonuç belirsiz sayılır ve stop varsayılır (muhafazakâr). */
export function tripleBarrier(daily, events, { stopPct, targetPct, maxDays = 90, long = true }) {
  const n = daily.length;
  let target = 0, stop = 0, timeout = 0, amb = 0;
  const rets = [], days = [];
  for (const i of events) {
    const e = i + 1;
    if (e >= n) continue;
    const entry = daily[e].open;
    if (!(entry > 0)) continue;
    const up = entry * (1 + (long ? targetPct : stopPct) / 100);
    const dn = entry * (1 - (long ? stopPct : targetPct) / 100);
    const limit = daily[e].t + maxDays * DAY;
    let done = false;
    for (let j = e; j < n && daily[j].t <= limit; j++) {
      const hitUp = daily[j].high >= up, hitDn = daily[j].low <= dn;
      if (hitUp && hitDn) { amb++; stop++; rets.push(long ? -stopPct : -stopPct); days.push(Math.round((daily[j].t - daily[e].t) / DAY)); done = true; break; }
      if (long ? hitUp : hitDn) { target++; rets.push(targetPct); days.push(Math.round((daily[j].t - daily[e].t) / DAY)); done = true; break; }
      if (long ? hitDn : hitUp) { stop++; rets.push(-stopPct); days.push(Math.round((daily[j].t - daily[e].t) / DAY)); done = true; break; }
    }
    if (!done) {
      timeout++;
      let j = e; while (j + 1 < n && daily[j + 1].t <= limit) j++;
      const r = (daily[j].close - entry) / entry * 100;
      rets.push(long ? r : -r); days.push(maxDays);
    }
  }
  const total = target + stop + timeout;
  if (!total) return null;
  return {
    n: total, target, stop, timeout, ambiguous: amb,
    hitRate: round1(target / total * 100),
    ev: round2(mean(rets)),
    evMed: round2(median(rets)),
    daysMed: days.length ? Math.round(median(days)) : null
  };
}

/* ---------- karar fişi ---------- */

export const CHECKS = [
  { key: "dist",  n: "01", label: "Dağılım biliniyor mu" },
  { key: "base",  n: "02", label: "Baz oranı yeniyor mu" },
  { key: "edge",  n: "03", label: "Ağırlıklı edge pozitif mi" },
  { key: "greek", n: "04", label: "Hangi riski aldığın belli mi" },
  { key: "calib", n: "05", label: "Kalibrasyon kaydın var mı" },
  { key: "sample",n: "06", label: "Örneklem çoklu testi geçiyor mu" },
  { key: "cost",  n: "07", label: "Maliyetten sonra kalıyor mu" },
  { key: "size",  n: "08", label: "Taşınabilir boyut var mı" }
];

/** Her filtre için geç / kaldı / bilinmiyor üretir. Toplam bir skor vermez:
 *  tek bir "sinyal" rakamına indirgemek primer'in 03 ve 05 kurallarına aykırıdır. */
export function buildChecklist({ cond, sig, barrier, costs, kellyRes, calib, hasDistribution }) {
  const out = {};
  const set = (k, state, text) => { out[k] = { state, text }; };

  set("dist", hasDistribution ? "pass" : "unknown",
    hasDistribution
      ? "Koşullu ve koşulsuz getiri dağılımları geçmişten çıkarıldı."
      : "Opsiyon zinciri yok; piyasanın fiyatladığı dağılım bilinmiyor. Spot pozisyonda bu filtre uygulanamıyor.");

  if (!cond || !cond.events) set("base", "unknown", "Bu koşulun geçmiş örneği yok.");
  else if (sig?.w != null && sig.base != null)
    set("base", sig.w > sig.base ? "pass" : "fail",
      `Koşullu isabet %${sig.w}, koşulsuz %${sig.base}.`);
  else set("base", "unknown", "Baz oran hesaplanamadı.");

  if (barrier) {
    const ok = barrier.ev != null && barrier.ev > 0;
    set("edge", ok ? "pass" : "fail",
      `Stop/hedef bariyerleriyle ${barrier.n} olayda beklenen değer %${barrier.ev} (hedef önce: %${barrier.hitRate}).`);
  } else set("edge", "unknown", "Stop ve hedef girilmeden ağırlıklı edge hesaplanamaz.");

  set("greek", "pass",
    "Spot/CFD pozisyonunda tek maruziyet yön (delta). Gamma, theta ve vega yok — bu riskler için ödenmiyorsun.");

  if (calib?.n >= 20) set("calib", calib.better ? "pass" : "fail",
    `${calib.n} tahmin, Brier ${calib.bs} (yazı tura 0.25).`);
  else set("calib", "unknown",
    `Puanlanmış tahmin sayısı ${calib?.n ?? 0}. En az 20 kayıt olmadan olasılıklarına güvenilmez.`);

  if (sig) {
    const pass = sig.p != null && sig.alphaAdj != null && sig.p < sig.alphaAdj && sig.nEff >= 10;
    set("sample", pass ? "pass" : "fail",
      `Neff ${sig.nEff} (ham ${sig.nRaw}, örtüşme %${Math.round((sig.rho ?? 0) * 100)}), p=${sig.p}, `
      + `${sig.m} test için düzeltilmiş eşik ${sig.alphaAdj}. Harvey eşiği |t|>3: t=${sig.z}.`);
  } else set("sample", "unknown", "Anlamlılık hesaplanamadı.");

  if (costs?.net != null) set("cost", costs.net > 0 ? "pass" : "fail",
    `Brüt %${costs.gross} − maliyet %${costs.total} = net %${costs.net}.`);
  else set("cost", "unknown", "Spread ve komisyon girilmeden net edge bilinmiyor.");

  if (kellyRes) set("size", kellyRes.positive ? "pass" : "fail",
    kellyRes.positive
      ? `Kelly %${kellyRes.full}, yarım Kelly %${kellyRes.half}.`
      : `Kelly negatif (%${kellyRes.full}) — bu olasılık ve ödeme oranında doğru boyut sıfır.`);
  else set("size", "unknown", "Olasılık ve ödeme oranı girilmeden boyut hesaplanamaz.");

  const states = CHECKS.map(c => out[c.key]?.state);
  return {
    checks: out,
    passed: states.filter(s => s === "pass").length,
    failed: states.filter(s => s === "fail").length,
    unknown: states.filter(s => s === "unknown").length
  };
}
