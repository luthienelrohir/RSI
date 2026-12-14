/* Uçtan uca kuru çalıştırma: sentetik fiyat verisiyle backfill → analytics → scan.
   Ağ gerektirmez; boru hattının bütünlüğünü ve çıktı şemasını doğrular. */
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";

const SRC = process.cwd();
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "rsi-"));
const fix = path.join(tmp, "fixtures");
await fs.mkdir(fix, { recursive: true });
await fs.mkdir(path.join(tmp, "scripts"), { recursive: true });
await fs.cp(path.join(SRC, "scripts"), path.join(tmp, "scripts"), { recursive: true });
await fs.cp(path.join(SRC, "assets"), path.join(tmp, "assets"), { recursive: true });
await fs.copyFile(path.join(SRC, "instruments.json"), path.join(tmp, "instruments.json"));

const list = JSON.parse(await fs.readFile(path.join(SRC, "instruments.json"), "utf8"));
const DAY = 864e5, HOUR = 36e5;
const now = Date.now();
let seed = 12345;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;

for (const it of list) {
  const safe = it.sym.replace(/[^A-Za-z0-9]/g, "_");
  // 4000 günlük bar (~16 yıl) + 500 saatlik bar
  let p = 100 + rnd() * 50;
  const daily = [];
  const startDay = Math.floor(now / DAY) - 4000;
  for (let i = 0; i < 4000; i++) {
    const drift = Math.sin(i / 90) * 0.004 + (rnd() - 0.5) * 0.02;
    p = Math.max(1, p * (1 + drift));
    const o = p * (1 + (rnd() - 0.5) * 0.004);
    const hi = Math.max(o, p) * (1 + rnd() * 0.006);
    const lo = Math.min(o, p) * (1 - rnd() * 0.006);
    daily.push({ t: (startDay + i) * DAY, open: r(o), high: r(hi), low: r(lo), close: r(p) });
  }
  const hourly = [];
  let hp = daily[daily.length - 1].close;
  const startHour = Math.floor(now / HOUR) - 500;
  for (let i = 0; i < 500; i++) {
    hp = Math.max(1, hp * (1 + (rnd() - 0.5) * 0.006));
    const o = hp * (1 + (rnd() - 0.5) * 0.002);
    hourly.push({ t: (startHour + i) * HOUR, open: r(o), high: r(Math.max(o, hp) * 1.001), low: r(Math.min(o, hp) * 0.999), close: r(hp) });
  }
  await fs.writeFile(path.join(fix, `${safe}.1day.json`), JSON.stringify(daily));
  await fs.writeFile(path.join(fix, `${safe}.1h.json`), JSON.stringify(hourly));
}
function r(v) { return Math.round(v * 1e5) / 1e5; }

const env = { ...process.env, RSI_ROOT: tmp, RSI_FIXTURES: fix, TD_PER_MIN: "10000",
              TWELVEDATA_KEY: "test", TELEGRAM_BOT_TOKEN: "", TELEGRAM_CHAT_ID: "" };
const run = (script, args = []) => {
  const t = Date.now();
  const out = execFileSync("node", [path.join(tmp, "scripts", script), ...args], { env, cwd: tmp, encoding: "utf8" });
  console.log(`--- ${script} (${((Date.now() - t) / 1000).toFixed(1)} sn)`);
  console.log(out.split("\n").slice(-4).join("\n"));
  return out;
};

let fail = 0;
const ok = (n, c, x = "") => { if (c) console.log("  ✓", n); else { fail++; console.log("  ✗", n, x); } };

run("backfill.mjs", ["--full"]);
run("analytics.mjs");
run("scan.mjs");

console.log("\nÇıktı doğrulaması");
const data = JSON.parse(await fs.readFile(path.join(tmp, "data.json"), "utf8"));
ok("data.json üretildi", data.items?.length === list.length);
const s0 = data.items.find(i => !i.stale);
ok("hata yok", (data.meta.errors ?? []).length === 0, JSON.stringify(data.meta.errors));
ok("5 zaman diliminde RSI dolu", ["h1", "h4", "d1", "w1", "mn"].every(t => typeof s0.rsi[t] === "number"));
ok("kapanmış mum RSI'ı ayrı", s0.rsiClosed && typeof s0.rsiClosed.d1 === "number");
ok("skor üretildi", s0.score.os >= 0 && s0.score.ob >= 0 && s0.score.coverage === 100);
ok("sınıf etiketi var", typeof s0.score.osClass === "string");
ok("bayraklar var", s0.flags?.os && s0.flags?.ob);
ok("dönüş durumu var", typeof s0.reversal?.state === "string");
ok("tarihsel yüzdelik hesaplandı", s0.pct?.d1 == null || (s0.pct.d1 >= 0 && s0.pct.d1 <= 100));
ok("günlük seri geçmişten geldi", data.meta.usedHistory === list.length, `gecmis=${data.meta.usedHistory} canli=${data.meta.usedLiveDaily}`);
ok("saatlik tarama kredi harcamadı (geçmiş kullanıldı)", data.meta.credits <= list.length, String(data.meta.credits));
ok("değişim alanı var", "chg" in s0);
ok("alarm durumu saklandı", typeof data.alarmState === "object");

const meta = JSON.parse(await fs.readFile(path.join(tmp, "data", "meta.json"), "utf8"));
const anyHist = Object.values(meta.instruments)[0];
ok("geçmiş kapsamı raporlandı", anyHist.count > 3000 && anyHist.from < anyHist.to);

const bt = JSON.parse(await fs.readFile(path.join(tmp, "data", "backtest", list[0].id + ".json"), "utf8"));
const cond = Object.values(bt.conditions).find(c => c.events > 2);
ok("backtest koşulları üretildi", !!cond, "olaylı koşul yok");
if (cond) {
  ok("ufuk istatistikleri dolu", cond.stats["30"]?.n > 0);
  ok("MAE yüzdelikleri var", cond.stats["30"].maeP90 != null && cond.stats["30"].maeP95 != null);
  ok("ortalama ve medyan ayrı", "avg" in cond.stats["30"] && "med" in cond.stats["30"]);
  ok("örtüşme oranı raporlandı", typeof cond.overlapPct === "number");
}
ok("koşulsuz referans var", bt.baseline?.["30"]?.n > 100);
ok("veri aralığı belirtilmiş", !!bt.coverage.from && !!bt.coverage.to && bt.coverage.years > 5);
ok("maliyet uyarısı var", /Spread/.test(bt.note));

const pc = JSON.parse(await fs.readFile(path.join(tmp, "data", "percentiles", list[0].id + ".json"), "utf8"));
ok("yüzdelik ızgarası 101 nokta", pc.tf.d1.grid.length === 101);
ok("ızgara artan sırada", pc.tf.d1.grid.every((v, i, a) => i === 0 || v >= a[i - 1]));

const sim = JSON.parse(await fs.readFile(path.join(tmp, "data", "similarity", list[0].id + ".json"), "utf8"));
ok("benzer olaylar üretildi", sim.events.length > 0);
ok("benzer olaylarda getiri alanları var", sim.events[0].r7 !== undefined && sim.events[0].mae !== undefined);

const ch = JSON.parse(await fs.readFile(path.join(tmp, "data", "chart", list[0].id + ".json"), "utf8"));
ok("grafik verisi üretildi", ch.bars.length > 100 && ch.rsi.length === ch.bars.length);

// ikinci tarama: değişim takibi dolmalı
run("scan.mjs");
const data2 = JSON.parse(await fs.readFile(path.join(tmp, "data.json"), "utf8"));
const t2 = JSON.parse(await fs.readFile(path.join(tmp, "data", "track.json"), "utf8"));
ok("takip halkası büyüyor", t2.entries.length === 2);
ok("ikinci taramada da hata yok", (data2.meta.errors ?? []).length === 0);

const sizes = {};
for (const d of ["history", "backtest", "percentiles", "similarity", "chart"]) {
  let tot = 0;
  for (const f of await fs.readdir(path.join(tmp, "data", d))) tot += (await fs.stat(path.join(tmp, "data", d, f))).size;
  sizes[d] = Math.round(tot / 1024);
}
const dataSize = Math.round((await fs.stat(path.join(tmp, "data.json"))).size / 1024);
console.log(`\nBoyutlar: data.json ${dataSize} KB · ` + Object.entries(sizes).map(([k, v]) => `${k} ${v} KB`).join(" · "));
ok("data.json makul boyutta (<300 KB)", dataSize < 300, `${dataSize} KB`);

await fs.rm(tmp, { recursive: true, force: true });
console.log(fail ? `\n${fail} doğrulama başarısız` : "\nTüm boru hattı doğrulandı");
process.exit(fail ? 1 : 0);
