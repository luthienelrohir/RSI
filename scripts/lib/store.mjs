/* Tarihsel veri deposu — data/history/<ID>.json
   Satırlar ["YYYY-MM-DD", o, h, l, c] biçiminde tutulur (kompakt ve okunur). */
import fs from "node:fs/promises";
import path from "node:path";

export const ROOT = process.env.RSI_ROOT || process.cwd();
const HIST = () => path.join(ROOT, "data", "history");

export async function ensureDir(p) { await fs.mkdir(p, { recursive: true }); }

export async function readJson(p, fallback = null) {
  try { return JSON.parse(await fs.readFile(p, "utf8")); } catch { return fallback; }
}
export async function writeJson(p, obj, pretty = false) {
  await ensureDir(path.dirname(p));
  await fs.writeFile(p, pretty ? JSON.stringify(obj, null, 1) : JSON.stringify(obj));
}

const r6 = v => Math.round(v * 1e6) / 1e6;
const toRow = b => [new Date(b.t).toISOString().slice(0, 10), r6(b.open), r6(b.high), r6(b.low), r6(b.close)];
const fromRow = r => ({ t: Date.parse(r[0] + "T00:00:00Z"), open: r[1], high: r[2], low: r[3], close: r[4] });

export async function readHistory(id) {
  const j = await readJson(path.join(HIST(), `${id}.json`));
  if (!j?.rows?.length) return null;
  return { ...j, bars: j.rows.map(fromRow) };
}

export async function writeHistory(id, meta, bars) {
  const rows = bars.map(toRow);
  await writeJson(path.join(HIST(), `${id}.json`), {
    id, ...meta,
    from: rows[0]?.[0] ?? null,
    to: rows[rows.length - 1]?.[0] ?? null,
    count: rows.length,
    updated: new Date().toISOString(),
    rows
  });
  return rows.length;
}

/** Eski ve yeni barları birleştirir; aynı güne ait kayıtta yenisi kazanır. */
export function mergeBars(oldBars = [], newBars = []) {
  const map = new Map();
  for (const b of oldBars) map.set(Math.floor(b.t / 864e5), b);
  for (const b of newBars) map.set(Math.floor(b.t / 864e5), b);
  return [...map.values()].sort((a, b) => a.t - b.t);
}

export const paths = {
  hist: id => path.join(HIST(), `${id}.json`),
  data: name => path.join(ROOT, "data", name),
  sub: (dir, id) => path.join(ROOT, "data", dir, `${id}.json`),
  root: name => path.join(ROOT, name)
};
