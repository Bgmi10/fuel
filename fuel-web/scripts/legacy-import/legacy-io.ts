// Shared helpers for the legacy window scripts: Excel readers + small utilities.
import * as XLSX from "xlsx";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { RawSub, RawPay } from "./legacy-plan";

export const DIR = "./legacy-data";
export const OUT = "./legacy-output";
export const genId = () => "c" + Date.now().toString(36) + randomBytes(9).toString("hex");
export const clean = (v: any) => String(v ?? "").trim().replace(/\s+/g, " ");
export const num = (v: any) => Number(clean(v).replace(/,/g, "")) || 0;
export const inr = (paise: number) => "₹" + (paise / 100).toLocaleString("en-IN");
export const isoDate = (d: Date) => d.toISOString().slice(0, 10);
export const istMonth = (d: Date) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 7);
export const chunks = <T,>(a: T[], n = 500): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
export const csv = (rows: Record<string, unknown>[]) => {
  if (!rows.length) return "";
  const heads = Object.keys(rows[0]);
  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  return [heads.join(","), ...rows.map((r) => heads.map((h) => esc(r[h])).join(","))].join("\n");
};
/** IST calendar date "YYYY-MM-DD" -> the UTC instant of 00:00 IST */
export const istStart = (day: string) => new Date(`${day}T00:00:00+05:30`);

function sheet(file: string): any[][] {
  const wb = XLSX.readFile(path.join(DIR, file));
  return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: "" }) as any[][];
}
const files = (re: RegExp) => fs.readdirSync(DIR).filter((f) => re.test(f)).sort();

export function readMemberships(): RawSub[] {
  const out: RawSub[] = [];
  for (const f of files(/^memberships.*\.xlsx$/i)) {
    const year = Number(/(\d{4})/.exec(f)?.[1]);
    if (!year) throw new Error(`No 4-digit year in file name ${f}`);
    const rows = sheet(f);
    const h = rows.findIndex((r) => clean(r[0]).toUpperCase() === "MEMBER ID");
    if (h < 0) throw new Error(`Header row not found in ${f}`);
    const heads = rows[h].map((x) => clean(x).toUpperCase());
    const col = (n: string) => { const i = heads.indexOf(n); if (i < 0) throw new Error(`${f}: column ${n} not found`); return i; };
    const c = { plan: col("MEMBERSHIP"), start: col("START DATE"), end: col("END DATE"), bal: col("BALANCE"), status: col("STATUS"),
      act: col("ACTUAL AMT"), disc: col("DISCOUNTED AMT"), paid: heads.includes("PAID AMP") ? col("PAID AMP") : col("PAID AMT") };
    let seq = 0, footer: number | null = null;
    for (let i = h + 1; i < rows.length; i++) {
      const r = rows[i];
      if (/^number of records/i.test(clean(r[0]))) { footer = Number(/(\d+)/.exec(clean(r[0]))?.[1]); continue; }
      if (!/^\d+$/.test(clean(r[0]))) continue;
      seq++;
      out.push({ year, seq, rowNo: i + 1, id: clean(r[0]), plan: clean(r[c.plan]), start: clean(r[c.start]), end: clean(r[c.end]),
        bal: num(r[c.bal]), status: clean(r[c.status]), act: num(r[c.act]), disc: num(r[c.disc]), paid: num(r[c.paid]) });
    }
    if (footer !== null && footer !== seq) throw new Error(`${f}: footer says ${footer} rows, read ${seq}`);
    console.log(`read ${f}: ${seq} memberships`);
  }
  return out;
}

/** Every file with "invoice" in its name (Invoice_1.xlsx ... oct-invoice.xlsx). A payment id seen twice is kept once. */
export function readPayments(): RawPay[] {
  const out: RawPay[] = [];
  const seen = new Map<string, string>();
  for (const f of files(/invoice.*\.xlsx$/i)) {
    const rows = sheet(f);
    const h = rows.findIndex((r) => clean(r[0]).toUpperCase() === "PAYMENT ID");
    if (h < 0) throw new Error(`Header row not found in ${f}`);
    const heads = rows[h].map((x) => clean(x).toUpperCase());
    const col = (n: string) => { const i = heads.indexOf(n); if (i < 0) throw new Error(`${f}: column ${n} not found`); return i; };
    const c = { id: col("MEMBER ID"), plan: col("MEMBERSHIP"), start: col("START DATE"), end: col("END DATE"), amt: col("AMOUNT"),
      mode: col("PAYMENT MODE"), txn: col("TXN"), staff: col("STAFF"), rem: col("REMARK") };
    let n = 0, total = 0, dup = 0, footerN: number | null = null, footerTotal: number | null = null;
    for (let i = h + 1; i < rows.length; i++) {
      const r = rows[i];
      if (/^number of records/i.test(clean(r[0]))) {
        footerN = Number(/(\d+)/.exec(clean(r[0]))?.[1]);
        footerTotal = Number((/(\d+)/.exec(r.map(clean).find((x) => /^total/i.test(x)) ?? "") ?? [])[1]);
        continue;
      }
      if (!/^\d+$/.test(clean(r[0]))) continue;
      n++; total += num(r[c.amt]);
      const pid = clean(r[0]);
      if (seen.has(pid)) { dup++; continue; }
      seen.set(pid, f);
      out.push({ pid, id: clean(r[c.id]), plan: clean(r[c.plan]), start: clean(r[c.start]), end: clean(r[c.end]), amt: num(r[c.amt]),
        mode: clean(r[c.mode]), txn: clean(r[c.txn]), staff: clean(r[c.staff]), rem: clean(r[c.rem]), file: f });
    }
    if (footerN !== null && (footerN !== n || (footerTotal && footerTotal !== total)))
      throw new Error(`${f}: footer says ${footerN} rows / ${footerTotal}, read ${n} rows / ${total}`);
    console.log(`read ${f}: ${n} payments, ${inr(total * 100)}${dup ? ` (${dup} already in an earlier file)` : ""}`);
  }
  return out;
}