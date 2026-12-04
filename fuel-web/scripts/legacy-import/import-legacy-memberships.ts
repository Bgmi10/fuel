/**
 * import-legacy-memberships.ts
 * Imports Invoice + Subscription + Payment for members that are ALREADY in the DB (matched by legacyId).
 *
 *   npx tsx scripts/legacy-import/import-legacy-memberships.ts            -> DRY RUN (reads DB, writes nothing)
 *   npx tsx scripts/legacy-import/import-legacy-memberships.ts --commit   -> real import, ONE transaction
 *
 * Files in ./legacy-data/ : Memberships_<year>.xlsx (any name starting with "Memberships" + a 4-digit year)
 *                           and the payment reports Invoice_*.xlsx
 * Money: rupees in Excel -> paise in the DB.  Reports are written to ./legacy-output/
 */
import * as XLSX from "xlsx";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { buildPlan, RawSub, RawPay } from "./legacy-plan";

const DIR = "./legacy-data";
const OUT = "./legacy-output";
const COMMIT = process.argv.includes("--commit");
const prisma = new PrismaClient();

const genId = () => "c" + Date.now().toString(36) + randomBytes(9).toString("hex");
const clean = (v: any) => String(v ?? "").trim().replace(/\s+/g, " ");
const num = (v: any) => Number(clean(v).replace(/,/g, "")) || 0;
const inr = (paise: number) => "₹" + (paise / 100).toLocaleString("en-IN");
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const chunks = <T,>(a: T[], n = 500): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const csv = (rows: Record<string, unknown>[]) => {
  if (!rows.length) return "";
  const heads = Object.keys(rows[0]);
  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  return [heads.join(","), ...rows.map((r) => heads.map((h) => esc(r[h])).join(","))].join("\n");
};

function sheet(file: string): any[][] {
  const wb = XLSX.readFile(path.join(DIR, file));
  return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: "" }) as any[][];
}
const files = (re: RegExp) => fs.readdirSync(DIR).filter((f) => re.test(f)).sort();

function readMemberships(): RawSub[] {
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

function readPayments(): RawPay[] {
  const out: RawPay[] = [];
  const seen = new Set<string>();
  for (const f of files(/^invoice.*\.xlsx$/i)) {
    const rows = sheet(f);
    const h = rows.findIndex((r) => clean(r[0]).toUpperCase() === "PAYMENT ID");
    if (h < 0) throw new Error(`Header row not found in ${f}`);
    const heads = rows[h].map((x) => clean(x).toUpperCase());
    const col = (n: string) => { const i = heads.indexOf(n); if (i < 0) throw new Error(`${f}: column ${n} not found`); return i; };
    const c = { id: col("MEMBER ID"), plan: col("MEMBERSHIP"), start: col("START DATE"), end: col("END DATE"), amt: col("AMOUNT"),
      mode: col("PAYMENT MODE"), txn: col("TXN"), staff: col("STAFF"), rem: col("REMARK") };
    let n = 0, total = 0, footerN: number | null = null, footerTotal: number | null = null;
    for (let i = h + 1; i < rows.length; i++) {
      const r = rows[i];
      if (/^number of records/i.test(clean(r[0]))) {
        footerN = Number(/(\d+)/.exec(clean(r[0]))?.[1]);
        footerTotal = Number(/(\d+)/.exec(r.map(clean).find((x) => /^total/i.test(x)) ?? "")?.[1]);
        continue;
      }
      if (!/^\d+$/.test(clean(r[0]))) continue;
      const pid = clean(r[0]);
      if (seen.has(pid)) { console.log(`  duplicate payment id ${pid} in ${f}, ignored`); continue; }
      seen.add(pid);
      n++; total += num(r[c.amt]);
      out.push({ pid, id: clean(r[c.id]), plan: clean(r[c.plan]), start: clean(r[c.start]), end: clean(r[c.end]), amt: num(r[c.amt]),
        mode: clean(r[c.mode]), txn: clean(r[c.txn]), staff: clean(r[c.staff]), rem: clean(r[c.rem]), file: f });
    }
    if (footerN !== null && (footerN !== n || (footerTotal && footerTotal !== total)))
      throw new Error(`${f}: footer says ${footerN} rows / ${footerTotal}, read ${n} rows / ${total}`);
    console.log(`read ${f}: ${n} payments, ${inr(total * 100)}`);
  }
  return out;
}

async function main() {
  console.log(COMMIT ? "=== COMMIT MODE ===" : "=== DRY RUN (nothing will be written) ===");
  const subsRaw = readMemberships(), paysRaw = readPayments();

  const branches = await prisma.branch.findMany({ select: { id: true, name: true } });
  if (branches.length !== 1) throw new Error(`Expected exactly 1 branch, found ${branches.length}`);
  const members = await prisma.member.findMany({ select: { id: true, legacyId: true, name: true, phone: true, email: true } });
  const pkgs = await prisma.servicePackage.findMany({ include: { service: { select: { name: true } } } });
  const cats = await prisma.serviceSubCategory.findMany({ include: { service: { select: { name: true } } } });
  const existing = await prisma.invoice.count({ where: { invoiceNumber: { startsWith: "LEGACY-" } } });
  if (existing > 0) {
    const msg = `${existing} LEGACY- invoices already exist.`;
    if (COMMIT) throw new Error(msg + " Refusing to import twice (use import-delta.ts for new data).");
    console.warn("WARNING: " + msg);
  }

  const istNow = new Date(Date.now() + 330 * 60000);
  const today = new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()));
  const plan = buildPlan({
    subs: subsRaw, pays: paysRaw, members,
    packages: pkgs.map((p) => ({ id: p.id, name: p.name, durationInDays: p.durationInDays, usageType: p.usageType, serviceName: p.service.name })),
    subCats: cats.map((c) => ({ id: c.id, name: c.name, serviceName: c.service.name })),
    branch: branches[0], newId: genId, today, now: new Date(),
  });
  const branch = branches[0];

  const invoices = plan.subs.map((s) => ({
    id: s.invoiceId, invoiceNumber: s.invoiceNumber, memberId: s.memberId, branchId: branch.id, packageId: s.pkg.id,
    subCategoryId: s.subCategoryId, intent: s.intent, serviceName: s.pkg.serviceName, packageName: s.rawPlan,
    packageDurationInDays: s.days, branchName: branch.name, memberName: s.member.name, memberPhone: s.member.phone, memberEmail: s.member.email,
    packageAmount: s.packageAmount, discountAmount: s.discountAmount, finalAmount: s.finalAmount, paidAmount: s.paidAmount,
    balanceAmount: s.balanceAmount, referralDiscountAmount: 0,
    // no GST was charged in the old software: explicit zeros, not empty
    cgstPercentage: 0, sgstPercentage: 0, cgstAmount: 0, sgstAmount: 0, totalTax: 0,
    salesRepName: s.salesRepName, status: s.invoiceStatus, notes: s.notes, createdAt: s.createdAt, updatedAt: s.createdAt,
  }));
  const subscriptions = plan.subs.map((s) => ({
    id: s.subscriptionId, memberId: s.memberId, branchId: branch.id, packageId: s.pkg.id, invoiceId: s.invoiceId,
    subCategoryId: s.subCategoryId, serviceName: s.pkg.serviceName, packageName: s.rawPlan, packageDurationInDays: s.days,
    originalPrice: s.packageAmount, finalPrice: s.finalAmount, branchName: branch.name, usageType: "DURATION_BASED" as const,
    startDate: s.start, endDate: s.end, status: s.status, createdAt: s.createdAt, updatedAt: s.createdAt,
  }));
  const payments = plan.payments.map((p) => ({ ...p, createdAt: p.paidAt }));

  // ---- reports
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, "import-exceptions.csv"), csv(plan.issues));
  fs.writeFileSync(path.join(OUT, "import-unmatched-payments.csv"), csv(plan.orphans.map((o) => ({ paymentId: o.pid, memberId: o.id, plan: o.plan, start: o.start, end: o.end, amount: o.amt, mode: o.mode, txn: o.txn, staff: o.staff }))));
  fs.writeFileSync(path.join(OUT, "import-subscriptions-preview.csv"), csv(plan.subs.map((s) => ({
    legacyId: s.legacyId, plan: s.rawPlan, start: isoDate(s.start), end: isoDate(s.end), status: s.status, intent: s.intent,
    final: s.finalAmount / 100, paid: s.paidAmount / 100, balance: s.balanceAmount / 100, invoice: s.invoiceNumber, invoiceStatus: s.invoiceStatus,
    paymentStatus: s.paymentStatus ?? "", soldOn: isoDate(s.createdAt) }))));

  const counts: Record<string, number> = {};
  plan.issues.forEach((e) => (counts[e.type] = (counts[e.type] ?? 0) + 1));
  const sum = (a: { amount: number }[]) => a.reduce((t, x) => t + x.amount, 0);
  const reportTotal = paysRaw.filter((p) => p.amt > 0).reduce((t, p) => t + p.amt, 0) * 100;
  const orphanTotal = plan.orphans.reduce((t, p) => t + p.amt, 0) * 100;
  const byMode: Record<string, number> = {}, byYear: Record<string, number> = {};
  for (const p of plan.payments) {
    byMode[p.paymentMode] = (byMode[p.paymentMode] ?? 0) + p.amount;
    if (p.status === "PAID") byYear[p.paidAt.getUTCFullYear()] = (byYear[p.paidAt.getUTCFullYear()] ?? 0) + p.amount;
  }
  console.log(`\nMemberships read: ${subsRaw.length}, payments read: ${paysRaw.length}`);
  console.log(`Will create: invoices ${invoices.length}, subscriptions ${subscriptions.length}, payments ${payments.length}`);
  console.log(`Payments in reports ${inr(reportTotal)} = imported ${inr(sum(payments) - plan.payments.filter((p) => p.paymentMode === "Legacy").reduce((t, p) => t + p.amount, 0))} + unmatched ${inr(orphanTotal)}  (placeholder "Legacy" payments: ${plan.stats.placeholders})`);
  console.log(`Membership PAID total (old report) ${inr(plan.stats.membershipPaidPaise)}  vs  invoice paidAmount total ${inr(invoices.reduce((t, i) => t + i.paidAmount, 0))}  vs payments total ${inr(sum(payments))}`);
  console.log("By mode:", Object.fromEntries(Object.entries(byMode).map(([k, v]) => [k, inr(v)])));
  console.log("PAID by year:", Object.fromEntries(Object.entries(byYear).map(([k, v]) => [k, inr(v)])));
  console.log(`Date-only payments (12:00 AM -> noon IST): ${plan.stats.dateOnlyPayments}`);
  console.log("Exceptions:", counts);
  console.log(`NOT imported: ${plan.orphans.length} payments (${inr(orphanTotal)}) match no membership -> ${OUT}/import-unmatched-payments.csv`);
  console.log(`Reports in ${OUT}/`);

  if (!COMMIT) { console.log("\nDry run finished. Review the numbers and CSVs, then re-run with --commit."); return; }
  const blocking = plan.issues.filter((i) => ["MEMBER_NOT_IN_DB", "NO_PACKAGE", "AMBIGUOUS_PACKAGE", "BAD_DATE", "UNKNOWN_STATUS", "UNREADABLE_PAYMENT_ROW"].includes(i.type));
  if (blocking.length) throw new Error(`${blocking.length} rows would be skipped (see import-exceptions.csv). Fix or accept them before committing.`);

  await prisma.$transaction(async (tx) => {
    for (const c of chunks(invoices)) await tx.invoice.createMany({ data: c });
    for (const c of chunks(subscriptions)) await tx.subscription.createMany({ data: c });
    for (const c of chunks(payments)) await tx.payment.createMany({ data: c as any });
    const ids = invoices.map((i) => i.id);
    const sums = await tx.payment.groupBy({ by: ["invoiceId"], where: { invoiceId: { in: ids } }, _sum: { amount: true } });
    const sumBy = new Map(sums.map((x) => [x.invoiceId, x._sum.amount ?? 0]));
    const inv = await tx.invoice.findMany({ where: { id: { in: ids } }, select: { id: true, paidAmount: true } });
    const broken = inv.filter((i) => (sumBy.get(i.id) ?? 0) !== i.paidAmount);
    if (broken.length) throw new Error(`Verification failed: ${broken.length} invoices where payments != paidAmount`);
    const n = await tx.subscription.count({ where: { invoiceId: { in: ids } } });
    if (n !== subscriptions.length || inv.length !== invoices.length) throw new Error(`Verification failed: ${n} subscriptions / ${inv.length} invoices`);
    console.log(`\nVerified inside transaction: ${inv.length} invoices, ${n} subscriptions, ${payments.length} payments; every invoice adds up.`);
  }, { timeout: 10 * 60 * 1000, maxWait: 60 * 1000 });
  console.log("COMMITTED.");
}

main().catch((e) => { console.error("\nFAILED (nothing was written):", e); process.exitCode = 1; }).finally(() => prisma.$disconnect());