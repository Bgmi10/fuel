/**
 * reimport-legacy-window.ts
 * Re-imports the invoices / subscriptions / payments of a date window after delete-legacy-window.ts.
 * Reads Memberships_<year>.xlsx and EVERY file with "invoice" in its name in ./legacy-data/
 * (Invoice_1/2/3.xlsx plus oct-invoice.xlsx, nov-invoice.xlsx, dec-invoice.xlsx ...; a payment id found in
 * two files is used once).
 *
 * Unlike the first import, payments that match no membership row (advance renewals) are NOT left out:
 * the membership is built from the payment rows (price assumed = amount paid) and listed in the
 * exceptions file as SUBSCRIPTION_FROM_PAYMENTS, so the monthly collection matches the old reports.
 *
 *   npx tsx scripts/legacy-import/reimport-legacy-window.ts                       -> DRY RUN
 *   npx tsx scripts/legacy-import/reimport-legacy-window.ts --since=2026-10-01 --commit
 *
 * Only invoices whose number is not already in the DB are inserted, so running it twice is harmless.
 */
import fs from "node:fs";
import { PrismaClient } from "@prisma/client";
import { buildPlan, parseTxn } from "./legacy-plan";
import { OUT, chunks, csv, genId, inr, isoDate, istMonth, istStart, readMemberships, readPayments } from "./legacy-io";

const COMMIT = process.argv.includes("--commit");
const since = process.argv.find((a) => a.startsWith("--since="))?.slice(8) ?? "2026-10-01";
if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new Error("--since must look like 2026-10-01");
const sinceUtc = istStart(since);
const sinceDay = new Date(`${since}T00:00:00Z`); // subscription dates are UTC midnight of the calendar date
const prisma = new PrismaClient();

async function main() {
  console.log(COMMIT ? "=== COMMIT MODE ===" : "=== DRY RUN (nothing will be written) ===");
  const subsRaw = readMemberships(), paysRaw = readPayments();

  const branches = await prisma.branch.findMany({ select: { id: true, name: true } });
  if (branches.length !== 1) throw new Error(`Expected exactly 1 branch, found ${branches.length}`);
  const branch = branches[0];
  const members = await prisma.member.findMany({ select: { id: true, legacyId: true, name: true, phone: true, email: true } });
  const pkgs = await prisma.servicePackage.findMany({ include: { service: { select: { name: true } } } });
  const cats = await prisma.serviceSubCategory.findMany({ include: { service: { select: { name: true } } } });

  const istNow = new Date(Date.now() + 330 * 60000);
  const today = new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()));
  const plan = buildPlan({
    subs: subsRaw, pays: paysRaw, members,
    packages: pkgs.map((p) => ({ id: p.id, name: p.name, durationInDays: p.durationInDays, usageType: p.usageType, serviceName: p.service.name })),
    subCats: cats.map((c) => ({ id: c.id, name: c.name, serviceName: c.service.name })),
    branch, newId: genId, today, now: new Date(), fromPayments: true,
  });

  // ---- keep only what belongs to the window, and only what is not already in the DB
  const payBy = new Map<string, typeof plan.payments>();
  for (const p of plan.payments) payBy.set(p.invoiceId, [...(payBy.get(p.invoiceId) ?? []), p]);
  const inWindow = plan.subs.filter((s) => s.start >= sinceDay || s.createdAt >= sinceUtc || (payBy.get(s.invoiceId) ?? []).some((p) => p.paidAt >= sinceUtc));
  const existing = new Set((await prisma.invoice.findMany({ where: { invoiceNumber: { in: inWindow.map((s) => s.invoiceNumber) } }, select: { invoiceNumber: true } })).map((i) => i.invoiceNumber));
  const todo = inWindow.filter((s) => !existing.has(s.invoiceNumber));
  const ids = new Set(todo.map((s) => s.invoiceId));
  const toPay = plan.payments.filter((p) => ids.has(p.invoiceId));

  const receipts = new Set((await prisma.payment.findMany({ where: { receiptNumber: { in: toPay.map((p) => p.receiptNumber) } }, select: { receiptNumber: true } })).map((p) => p.receiptNumber));
  const problems: string[] = [];
  if (receipts.size) problems.push(`${receipts.size} receipt numbers already exist in the DB (e.g. ${[...receipts].slice(0, 3).join(", ")}). Run delete-legacy-window.ts first.`);
  const blocking = plan.issues.filter((i) => ["MEMBER_NOT_IN_DB", "NO_PACKAGE", "AMBIGUOUS_PACKAGE", "BAD_DATE", "UNKNOWN_STATUS", "UNREADABLE_PAYMENT_ROW"].includes(i.type));

  const invoices = todo.map((s) => ({
    id: s.invoiceId, invoiceNumber: s.invoiceNumber, memberId: s.memberId, branchId: branch.id, packageId: s.pkg.id,
    subCategoryId: s.subCategoryId, intent: s.intent, serviceName: s.pkg.serviceName, packageName: s.rawPlan,
    packageDurationInDays: s.days, branchName: branch.name, memberName: s.member.name, memberPhone: s.member.phone, memberEmail: s.member.email,
    packageAmount: s.packageAmount, discountAmount: s.discountAmount, finalAmount: s.finalAmount, paidAmount: s.paidAmount,
    balanceAmount: s.balanceAmount, referralDiscountAmount: 0,
    cgstPercentage: 0, sgstPercentage: 0, cgstAmount: 0, sgstAmount: 0, totalTax: 0,
    salesRepName: s.salesRepName, status: s.invoiceStatus, notes: s.notes, createdAt: s.createdAt, updatedAt: s.createdAt,
  }));
  const subscriptions = todo.map((s) => ({
    id: s.subscriptionId, memberId: s.memberId, branchId: branch.id, packageId: s.pkg.id, invoiceId: s.invoiceId,
    subCategoryId: s.subCategoryId, serviceName: s.pkg.serviceName, packageName: s.rawPlan, packageDurationInDays: s.days,
    originalPrice: s.packageAmount, finalPrice: s.finalAmount, branchName: branch.name, usageType: "DURATION_BASED" as const,
    startDate: s.start, endDate: s.end, status: s.status, createdAt: s.createdAt, updatedAt: s.createdAt,
  }));
  const payments = toPay.map((p) => ({ ...p, createdAt: p.paidAt }));

  // ---- reports
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(`${OUT}/reimport-exceptions.csv`, csv(plan.issues));
  fs.writeFileSync(`${OUT}/reimport-unmatched-payments.csv`, csv(plan.orphans.map((o) => ({ paymentId: o.pid, memberId: o.id, plan: o.plan, amount: o.amt, txn: o.txn }))));
  fs.writeFileSync(`${OUT}/reimport-preview.csv`, csv(todo.map((s) => ({ invoice: s.invoiceNumber, legacyId: s.legacyId, plan: s.rawPlan, start: isoDate(s.start), end: isoDate(s.end),
    status: s.status, final: s.finalAmount / 100, paid: s.paidAmount / 100, balance: s.balanceAmount / 100, invoiceStatus: s.invoiceStatus, fromPayments: s.notes.includes("built from payment rows") ? "yes" : "" }))));

  // monthly check: imported payments (without placeholders) vs the payment reports, by India month of TXN
  const imported: Record<string, number> = {}, reports: Record<string, number> = {};
  for (const p of payments) if (p.paymentMode !== "Legacy") imported[istMonth(p.paidAt)] = (imported[istMonth(p.paidAt)] ?? 0) + p.amount;
  for (const r of paysRaw) { const t = parseTxn(r.txn); if (t && t.at >= sinceUtc && r.amt > 0) reports[istMonth(t.at)] = (reports[istMonth(t.at)] ?? 0) + r.amt * 100; }
  const sum = (a: { amount: number }[]) => a.reduce((t, x) => t + x.amount, 0);
  const fromPay = todo.filter((s) => s.notes.includes("built from payment rows")).length;

  console.log(`\nWindow ${since}: ${inWindow.length} invoices belong to it, ${existing.size} already in the DB, ${todo.length} to create`);
  console.log(`Will create: invoices ${invoices.length}, subscriptions ${subscriptions.length}, payments ${payments.length}  (memberships built from payments only: ${fromPay})`);
  console.log(`Payments total ${inr(sum(payments))}, invoice paid total ${inr(invoices.reduce((t, i) => t + i.paidAmount, 0))}`);
  console.log("Monthly check (imported payments vs payment reports):");
  for (const m of [...new Set([...Object.keys(imported), ...Object.keys(reports)])].sort())
    console.log(`  ${m}  imported ${inr(imported[m] ?? 0).padEnd(14)} report ${inr(reports[m] ?? 0).padEnd(14)} ${(imported[m] ?? 0) === (reports[m] ?? 0) ? "MATCH" : "DIFFERENT (instalments of invoices outside the window can explain it)"}`);
  console.log(`Unmatched payments left out: ${plan.orphans.length}`);
  console.log(`Exceptions: ${JSON.stringify(plan.issues.reduce((a: Record<string, number>, i) => ((a[i.type] = (a[i.type] ?? 0) + 1), a), {}))}`);
  console.log(`Reports in ${OUT}/ (reimport-*.csv)`);
  if (existing.size) console.warn(`NOTE: ${existing.size} in-window invoices already exist and were skipped. If you expected a clean slate, run delete-legacy-window.ts first.`);
  if (problems.length) { console.error("\nSTOPPED:\n  - " + problems.join("\n  - ")); process.exitCode = 1; return; }

  if (!COMMIT) { console.log("\nDry run finished. Review, then re-run with --commit."); return; }
  if (blocking.length) throw new Error(`${blocking.length} rows would be skipped (see reimport-exceptions.csv). Fix them first.`);
  if (!todo.length) { console.log("Nothing to import."); return; }

  await prisma.$transaction(async (tx) => {
    for (const c of chunks(invoices)) await tx.invoice.createMany({ data: c });
    for (const c of chunks(subscriptions)) await tx.subscription.createMany({ data: c });
    for (const c of chunks(payments)) await tx.payment.createMany({ data: c as any });
    const all = invoices.map((i) => i.id);
    const sums = await tx.payment.groupBy({ by: ["invoiceId"], where: { invoiceId: { in: all } }, _sum: { amount: true } });
    const sumBy = new Map(sums.map((x) => [x.invoiceId, x._sum.amount ?? 0]));
    const inv = await tx.invoice.findMany({ where: { id: { in: all } }, select: { id: true, paidAmount: true } });
    const broken = inv.filter((i) => (sumBy.get(i.id) ?? 0) !== i.paidAmount);
    if (broken.length) throw new Error(`Verification failed: ${broken.length} invoices where payments != paidAmount`);
    const n = await tx.subscription.count({ where: { invoiceId: { in: all } } });
    if (n !== subscriptions.length || inv.length !== invoices.length) throw new Error(`Verification failed: ${n} subscriptions / ${inv.length} invoices`);
    console.log(`\nVerified: ${inv.length} invoices, ${n} subscriptions, ${payments.length} payments; every invoice adds up. COMMITTED.`);
  }, { timeout: 10 * 60 * 1000, maxWait: 60 * 1000 });
}

main().catch((e) => { console.error("\nFAILED (nothing was written):", e); process.exitCode = 1; }).finally(() => prisma.$disconnect());