/* RSI Radar — tarayıcı dışı tarama. GitHub Actions içinde saatlik çalışır. */
import fs from "node:fs/promises";

const KEY   = process.env.TWELVEDATA_KEY || "";
const TG_T  = process.env.TELEGRAM_BOT_TOKEN || "";
const TG_C  = process.env.TELEGRAM_CHAT_ID || "";

const RULE = {
  period: num(process.env.RSI_PERIOD, 14),
  obNear: num(process.env.OB_NEAR, 65),
  obHard: num(process.env.OB_HARD, 70),
  osNear: num(process.env.OS_NEAR, 35),
  osHard: num(process.env.OS_HARD, 30),
  confl:  num(process.env.CONFLUENCE, 5)
};
function num(v, d) { const n = parseFloat(v); return Number.isFinite(n) ? n : d; }
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- RSI (Wilder) ---------- */
function rsi(c, p) {
  if (!c || c.length < p + 1) return null;
  let g = 0, l = 0;
  for (let i = 1; i <= p; i++) { const d = c[i] - c[i - 1]; d >= 0 ? g += d : l -= d; }
  let ag = g / p, al = l / p;
  for (let i = p + 1; i < c.length; i++) {
    const d = c[i] - c[i - 1];
    ag = (ag * (p - 1) + (d > 0 ? d : 0)) / p;
    al = (al * (p - 1) + (d < 0 ? -d : 0)) / p;
  }
  if (al === 0) return ag === 0 ? 50 : 100;
  return 100 - 100 / (1 + ag / al);
}
function weekKey(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7) + 3);
  return t.getUTCFullYear() + "-" + Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7);
}
const monthKey = d => d.getUTCFullYear() + "-" + d.getUTCMonth();
/* saatlik barlardan 4 saatlik kapanışlar (UTC 00/04/08/12/16/20) */
function rollup4h(bars) {
  const out = []; let key = null;
  for (const b of bars) {
    const k = Math.floor(b.t.getTime() / 144e5);
    if (k !== key) { out.push(b.c); key = k; } else out[out.length - 1] = b.c;
  }
  return out;
}
function rollup(bars, mode) {
  const kf = mode === "W" ? weekKey : monthKey;
  const out = []; let key = null;
  for (const b of bars) {
    const k = kf(b.t);
    if (k !== key) { out.push(b.c); key = k; } else out[out.length - 1] = b.c;
  }
  return out;
}

/* ---------- veri kaynakları ---------- */
let credits = [];
async function slot() {                       // 8 kredi / dakika
  for (;;) {
    const now = Date.now();
    credits = credits.filter(t => now - t < 61000);
    if (credits.length < 8) { credits.push(now); return; }
    await sleep(2000);
  }
}
async function td(sym, interval, size) {
  if (!KEY) throw new Error("TWELVEDATA_KEY tanımlı değil");
  await slot();
  const u = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(sym)}`
          + `&interval=${interval}&outputsize=${size}&order=ASC&timezone=UTC&apikey=${KEY}`;
  const r = await fetch(u);
  const j = await r.json();
  if (j.status === "error") throw new Error(j.message || "Twelve Data hatası");
  if (!j.values?.length) throw new Error("veri yok");
  return j.values.map(v => {
    let s = v.datetime.replace(" ", "T");
    if (s.length <= 10) s += "T00:00:00";
    return { t: new Date(s + "Z"), c: parseFloat(v.close) };
  }).filter(b => Number.isFinite(b.c));
}
async function bn(sym, interval, limit) {
  const hosts = ["https://data-api.binance.vision", "https://api.binance.com"];
  let err;
  for (const h of hosts) {
    try {
      const r = await fetch(`${h}/api/v3/klines?symbol=${sym}&interval=${interval}&limit=${limit}`);
      if (!r.ok) throw new Error("HTTP " + r.status);
      const j = await r.json();
      if (!Array.isArray(j) || !j.length) throw new Error("veri yok");
      return j.map(k => ({ t: new Date(k[0]), c: parseFloat(k[4]) }));
    } catch (e) { err = e; }
  }
  throw err;
}

/* ---------- tarama ---------- */
async function scanOne(it) {
  const h1 = it.p === "bn" ? await bn(it.sym, "1h", 500)  : await td(it.sym, "1h",   500);
  const d1 = it.p === "bn" ? await bn(it.sym, "1d", 1000) : await td(it.sym, "1day", 1500);
  const p  = RULE.period;
  const cH = h1.map(b => b.c), cD = d1.map(b => b.c);
  const r1 = v => (v == null ? null : Math.round(v * 10) / 10);
  return {
    h1: r1(rsi(cH, p)),
    h4: r1(rsi(rollup4h(h1), p)),
    d1: r1(rsi(cD, p)),
    w1: r1(rsi(rollup(d1, "W"), p)),
    mn: r1(rsi(rollup(d1, "M"), p)),
    last: cD.length ? cD[cD.length - 1] : null,
    bars: { h1: cH.length, d1: cD.length }
  };
}
function alarmOf(x) {
  const vs = [x.h1, x.h4, x.d1, x.w1, x.mn].filter(v => v != null);
  if (vs.length < RULE.confl) return null;
  const up = vs.filter(v => v >= RULE.obNear).length;
  const dn = vs.filter(v => v <= RULE.osNear).length;
  if (up >= RULE.confl) return "asiri_alim";
  if (dn >= RULE.confl) return "asiri_satim";
  return null;
}

async function telegram(text) {
  if (!TG_T || !TG_C) return;
  try {
    await fetch(`https://api.telegram.org/bot${TG_T}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: TG_C, text, parse_mode: "HTML", disable_web_page_preview: true })
    });
  } catch (e) { console.error("telegram:", e.message); }
}

const main = async () => {
  const list = JSON.parse(await fs.readFile("instruments.json", "utf8"));
  let prev = {};
  try { prev = JSON.parse(await fs.readFile("data.json", "utf8")); } catch {}
  const prevAlarm = Object.fromEntries((prev.items || []).map(i => [i.id, i.alarm || null]));

  const items = [], fired = [];
  for (const it of list) {
    const row = { id: it.id, name: it.name, sym: it.sym, p: it.p, proxy: !!it.proxy };
    try { Object.assign(row, await scanOne(it)); }
    catch (e) { row.err = e.message; console.error(it.name, "→", e.message); }
    row.alarm = row.err ? null : alarmOf(row);
    if (row.alarm && row.alarm !== prevAlarm[it.id]) fired.push(row);
    items.push(row);
    console.log(`${it.name.padEnd(11)} 1S ${fmt(row.h1)}  4S ${fmt(row.h4)}  1G ${fmt(row.d1)}  1H ${fmt(row.w1)}  1A ${fmt(row.mn)}  ${row.alarm || ""}${row.err ? "HATA: " + row.err : ""}`);
  }

  const log = (prev.log || []).slice(0, 120);
  for (const f of fired) {
    log.unshift({ t: new Date().toISOString(), name: f.name, dir: f.alarm,
                  vals: `1S ${fmt(f.h1)} · 4S ${fmt(f.h4)} · 1G ${fmt(f.d1)} · 1H ${fmt(f.w1)} · 1A ${fmt(f.mn)}` });
  }

  await fs.writeFile("data.json", JSON.stringify({
    updated: new Date().toISOString(), rule: RULE, items,
    alarms: items.filter(i => i.alarm).map(i => ({ name: i.name, dir: i.alarm })),
    log: log.slice(0, 120)
  }, null, 1));

  if (fired.length) {
    const body = fired.map(f =>
      `${f.alarm === "asiri_alim" ? "🔴" : "🔵"} <b>${f.name}</b> — ${f.alarm === "asiri_alim" ? "AŞIRI ALIM" : "AŞIRI SATIM"}\n`
      + `   1S ${fmt(f.h1)} · 4S ${fmt(f.h4)} · 1G ${fmt(f.d1)} · 1H ${fmt(f.w1)} · 1A ${fmt(f.mn)}`).join("\n\n");
    await telegram(`<b>RSI Radar</b> — ${RULE.confl}/5 zaman dilimi uyuştu\n\n${body}`);
  }
  console.log(`\n${items.length} enstrüman · ${fired.length} yeni alarm · ${items.filter(i => i.err).length} hata`);
};
const fmt = v => (v == null ? " — " : String(v).padStart(4));
main().catch(e => { console.error(e); process.exit(1); });
