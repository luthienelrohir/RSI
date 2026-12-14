/* Kaldıraç ve teminat hesapları. Hem sayfa hem de test bu modülü kullanır.
   Broker sözleşme özellikleri varsayılmaz; eksik girdide sonuç null döner. */

export const DIRS = { buy: 1, sell: -1 };

/** Tüm değerler kotasyon para biriminde hesaplanır. */
export function compute(i) {
  const num = v => (v === "" || v == null || !isFinite(+v) ? null : +v);
  const balance   = num(i.balance);
  const credit    = num(i.credit) ?? 0;
  const lots      = num(i.lots);
  const entry     = num(i.entry);
  const price     = num(i.price);
  const leverage  = num(i.leverage);
  const contract  = num(i.contract);
  const stopOut   = num(i.stopOut);
  const pipSize   = num(i.pipSize);
  const dir       = DIRS[i.dir] ?? 1;
  const marginIn  = num(i.margin);

  const out = {
    units: null, notional: null, margin: null, pnl: null, pipValue: null,
    equity: null, freeMargin: null, marginLevel: null,
    stopOutPrice: null, stopOutDistance: null, stopOutPct: null, stopOutPips: null,
    scenarios: [], missing: []
  };
  const need = (cond, name) => { if (!cond) out.missing.push(name); return cond; };

  const haveSize = need(lots > 0, "lot") && need(contract > 0, "kontrat büyüklüğü");
  const havePx   = need(entry > 0, "giriş fiyatı") && need(price > 0, "güncel fiyat");
  if (!haveSize || !havePx) return out;

  out.units    = lots * contract;
  out.notional = round(out.units * price, 2);
  out.pipValue = pipSize > 0 ? round(out.units * pipSize, 4) : null;
  out.pnl      = round((price - entry) * out.units * dir, 2);

  if (marginIn > 0) out.margin = round(marginIn, 2);
  else if (leverage > 0) out.margin = round(lots * contract * entry / leverage, 2);
  else out.missing.push("kaldıraç veya kullanılan teminat");

  if (balance == null) { out.missing.push("bakiye"); return out; }
  out.equity = round(balance + credit + out.pnl, 2);

  if (out.margin == null || out.margin <= 0) return out;
  out.freeMargin  = round(out.equity - out.margin, 2);
  out.marginLevel = round(out.equity / out.margin * 100, 1);

  if (stopOut == null || stopOut < 0) { out.missing.push("stop-out yüzdesi"); return out; }
  // equity = margin * stopOut/100  →  fiyatı çöz
  const target = out.margin * stopOut / 100;
  const sp = entry + (target - balance - credit) / (out.units * dir);
  if (isFinite(sp) && sp > 0) {
    out.stopOutPrice    = round(sp, 6);
    out.stopOutDistance = round(Math.abs(price - sp), 6);
    out.stopOutPct      = round(Math.abs(price - sp) / price * 100, 2);
    out.stopOutPips     = pipSize > 0 ? Math.round(Math.abs(price - sp) / pipSize) : null;
  }

  for (const pct of [0.1, 0.5, 1, 2, 5]) {
    const p2 = price * (1 - (dir > 0 ? pct : -pct) / 100);
    const pnl2 = (p2 - entry) * out.units * dir;
    const eq2 = balance + credit + pnl2;
    const ml2 = out.margin > 0 ? eq2 / out.margin * 100 : null;
    out.scenarios.push({
      move: pct, price: round(p2, 6), equity: round(eq2, 2),
      marginLevel: ml2 == null ? null : round(ml2, 1),
      stopOut: ml2 != null && ml2 <= stopOut
    });
  }
  return out;
}

/** Tarihsel MAE dağılımı ile mevcut stop-out mesafesini karşılaştırır. */
export function compareWithHistory(stopOutPct, maeList) {
  if (stopOutPct == null || !Array.isArray(maeList) || !maeList.length) return null;
  const worse = maeList.filter(v => Math.abs(v) > stopOutPct).length;
  return { total: maeList.length, worse, pct: Math.round(worse / maeList.length * 1000) / 10 };
}

function round(v, n) { const f = 10 ** n; return Math.round(v * f) / f; }
