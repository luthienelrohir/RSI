/* Alarm kuralları ve tetikleme mantığı.
   Bir alarm yalnız KAPALI→AÇIK geçişinde gönderilir; kapanınca yeniden kurulur.
   REALERT_HOURS > 0 ise süresi dolan açık alarm yeniden hatırlatılır. */

export const RULES = [
  { key: "os3",      side: "os", label: "3/5 zaman diliminde aşırı satım", test: r => cntU(r, 30) >= 3 },
  { key: "os4",      side: "os", label: "4/5 zaman diliminde aşırı satım", test: r => cntU(r, 30) >= 4 },
  { key: "os5",      side: "os", label: "5/5 zaman diliminde aşırı satım", test: r => avail(r) === 5 && cntU(r, 30) === 5 },
  { key: "w25",      side: "os", label: "Haftalık RSI 25 altına indi",     test: r => lt(r.w1, 25) },
  { key: "m30",      side: "os", label: "Aylık RSI 30 altına indi",        test: r => lt(r.mn, 30) },
  { key: "m25",      side: "os", label: "Aylık RSI 25 altına indi",        test: r => lt(r.mn, 25) },
  { key: "score80os",side: "os", label: "Aşırı satım skoru 80 üzerine çıktı", test: (r, c) => (c.score?.os ?? 0) > 80 },
  { key: "divpos",   side: "os", label: "Pozitif uyumsuzluk oluştu",       test: (r, c) => c.divergences?.some(d => d.dir === "bull" && d.confirmed) },
  { key: "cross30",  side: "os", label: "RSI tekrar 30 üzerine çıktı",     test: (r, c) => !!c.reversal?.flags?.crossUp30 },
  { key: "hist1os",  side: "os", label: "Tarihsel en düşük %1 bölgesine girildi", test: (r, c) => c.historical?.extreme && c.historical.side === "os" },
  { key: "revos",    side: "os", label: "Dönüş teyidi oluştu",             test: (r, c) => c.reversal?.state === "donus_teyidi" },

  { key: "ob3",      side: "ob", label: "3/5 zaman diliminde aşırı alım",  test: r => cntO(r, 70) >= 3 },
  { key: "ob4",      side: "ob", label: "4/5 zaman diliminde aşırı alım",  test: r => cntO(r, 70) >= 4 },
  { key: "ob5",      side: "ob", label: "5/5 zaman diliminde aşırı alım",  test: r => avail(r) === 5 && cntO(r, 70) === 5 },
  { key: "w75",      side: "ob", label: "Haftalık RSI 75 üzerine çıktı",   test: r => gt(r.w1, 75) },
  { key: "m70",      side: "ob", label: "Aylık RSI 70 üzerine çıktı",      test: r => gt(r.mn, 70) },
  { key: "m75",      side: "ob", label: "Aylık RSI 75 üzerine çıktı",      test: r => gt(r.mn, 75) },
  { key: "score80ob",side: "ob", label: "Aşırı alım skoru 80 üzerine çıktı", test: (r, c) => (c.score?.ob ?? 0) > 80 },
  { key: "divneg",   side: "ob", label: "Negatif uyumsuzluk oluştu",       test: (r, c) => c.divergences?.some(d => d.dir === "bear" && d.confirmed) },
  { key: "cross70",  side: "ob", label: "RSI tekrar 70 altına indi",       test: (r, c) => !!c.reversal?.flags?.crossDown70 },
  { key: "hist1ob",  side: "ob", label: "Tarihsel en yüksek %1 bölgesine girildi", test: (r, c) => c.historical?.extreme && c.historical.side === "ob" },
  { key: "revob",    side: "ob", label: "Dönüş teyidi oluştu",             test: (r, c) => c.reversal?.state === "donus_teyidi_a" }
];

const TFS = ["h1", "h4", "d1", "w1", "mn"];
const lt = (v, x) => v != null && v < x;
const gt = (v, x) => v != null && v > x;
const cntU = (r, x) => TFS.filter(t => lt(r[t], x)).length;
const cntO = (r, x) => TFS.filter(t => gt(r[t], x)).length;
const avail = r => TFS.filter(t => r[t] != null).length;

/** Önceki duruma göre yeni tetiklenenleri bulur ve güncel durumu döndürür. */
export function evaluate(item, prevState = {}, { realertHours = 0, now = Date.now() } = {}) {
  const state = {}, fired = [];
  for (const rule of RULES) {
    let on = false;
    try { on = !!rule.test(item.rsi, item); } catch { on = false; }
    const was = prevState[rule.key];
    if (!on) { continue; }                                   // kapalı → kaydetme (yeniden kurulur)
    if (!was) { state[rule.key] = now; fired.push(rule); }
    else {
      state[rule.key] = was;
      if (realertHours > 0 && now - was >= realertHours * 36e5) { state[rule.key] = now; fired.push(rule); }
    }
  }
  return { state, fired };
}

export function formatTelegram(groups, confl) {
  const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const parts = groups.map(g => {
    const icon = g.side === "ob" ? "🔴" : "🔵";
    const rsi = `1S ${f(g.rsi.h1)} · 4S ${f(g.rsi.h4)} · 1G ${f(g.rsi.d1)} · 1H ${f(g.rsi.w1)} · 1A ${f(g.rsi.mn)}`;
    const rules = g.rules.map(r => `   • ${esc(r)}`).join("\n");
    const score = g.side === "ob" ? `Aşırı alım skoru ${g.score?.ob ?? "—"}` : `Aşırı satım skoru ${g.score?.os ?? "—"}`;
    const stat = g.stat ? `\n   ${esc(g.stat)}` : "";
    return `${icon} <b>${esc(g.name)}</b>\n${rules}\n   ${esc(rsi)}\n   ${esc(score)} (${esc(g.cls)})${stat}`;
  });
  return `<b>RSI Radar</b>\n\n${parts.join("\n\n")}\n\n`
    + `<i>Bu bir kurulum bildirimi, işlem sinyali değil. Karar fişini panelde doldur: `
    + `stop, hedef, maliyet ve kendi olasılığın girilmeden edge bilinmiyor.</i>`;
}
const f = v => (v == null ? "—" : v.toFixed(1));
