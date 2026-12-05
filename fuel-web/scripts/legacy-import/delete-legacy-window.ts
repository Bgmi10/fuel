/**
 * delete-legacy-window.ts
 * Deletes the imported LEGACY- invoices (with their subscriptions and payments) that belong to a date window,
 * so they can be re-imported with reimport-legacy-window.ts.
 *
 * An invoice is in the window when ANY of these is true (all dates are India time):
 *   - one of its payments was paid on/after --since
 *   - its membership starts on/after --since
 *   - the invoice itself was created on/after --since
 * Whole invoices are removed (including earlier instalments), so nothing is left half-deleted.
 *
 *   npx tsx scripts/legacy-import/delete-legacy-window.ts                       -> DRY RUN
 *   npx tsx scripts/legacy-import/delete-legacy-window.ts --since=2026-10-01 --commit
 *
 * Refuses to delete anything that is not pure legacy data (live payments, attendance, bookings, transfers, referrals).
 * Before deleting it saves everything it removes to legacy-output/deleted-<time>.json.
 * Take a database backup first:  sudo docker exec fuel-postgres pg_dump "$URL" > ~/fuel-backup.sql
 */
import fs from "node:fs";
import { PrismaClient } from "@prisma/client";
import { OUT, inr, istMonth, istStart, isoDate } from "./legacy-io";

const COMMIT = process.argv.includes("--commit");
const since = process.argv.find((a) => a.startsWith("--since="))?.slice(8) ?? "2026-10-01";
if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new Error("--since must look like 2026-10-01");
const sinceUtc = istStart(since);
const prisma = new PrismaClient();

async function main() {
  console.log(COMMIT ? "=== COMMIT MODE ===" : "=== DRY RUN (nothing will be deleted) ===");
  console.log(`Window: paid / starting / created on or after ${since} (India time)`);

  const oldStyle = await prisma.invoice.count({ where: { invoiceNumber: { startsWith: "LEG-" } } });
  if (oldStyle) console.warn(`WARNING: ${oldStyle} invoices start with "LEG-" (first draft script). They are NOT touched by this script.`);

  const invoices = await prisma.invoice.findMany({
    where: {
      invoiceNumber: { startsWith: "LEGACY-" },
      OR: [{ createdAt: { gte: sinceUtc } }, { payments: { some: { paidAt: { gte: sinceUtc } } } }, { subscription: { is: { startDate: { gte: sinceUtc } } } }],
    },
    include: { payments: true, subscription: true },
    orderBy: { invoiceNumber: "asc" },
  });
  const invIds = invoices.map((i) => i.id);
  const subs = invoices.map((i) => i.subscription).filter((s): s is NonNullable<typeof s> => !!s);
  const subIds = subs.map((s) => s.id);
  const payments = invoices.flatMap((i) => i.payments);

  // ---- safety checks
  const problems: string[] = [];
  const live = payments.filter((p) => !p.receiptNumber.startsWith("LEGACY-RC-"));
  if (live.length) problems.push(`${live.length} payments on these invoices are not legacy payments (${live.slice(0, 5).map((p) => p.receiptNumber).join(", ")})`);
  const [slot, att, tr1, tr2, tr3, ref] = await Promise.all([
    prisma.slotBooking.count({ where: { subscriptionId: { in: subIds } } }),
    prisma.memberAttendance.count({ where: { subscriptionId: { in: subIds } } }),
    prisma.membershipTransfer.count({ where: { subscriptionId: { in: subIds } } }),
    prisma.membershipTransfer.count({ where: { toSubscriptionId: { in: subIds } } }),
    prisma.membershipTransfer.count({ where: { transferInvoiceId: { in: invIds } } }),
    prisma.referral.count({ where: { claimedInvoiceId: { in: invIds } } }),
  ]);
  const deps = { slotBookings: slot, attendance: att, transfersFrom: tr1, transfersTo: tr2, transferInvoices: tr3, referrals: ref };
  for (const [k, v] of Object.entries(deps)) if (v) problems.push(`${v} ${k} point at these subscriptions/invoices`);
  const noSub = invoices.filter((i) => !i.subscription).length;
  if (noSub) problems.push(`${noSub} invoices have no subscription`);

  // ---- report
  const byMonth: Record<string, number> = {};
  for (const p of payments) byMonth[istMonth(p.paidAt)] = (byMonth[istMonth(p.paidAt)] ?? 0) + p.amount;
  const older = invoices.filter((i) => i.createdAt < sinceUtc).length;
  console.log(`\nInvoices to delete: ${invoices.length}  (subscriptions ${subs.length}, payments ${payments.length})`);
  console.log(`  of which started before the window but had payments inside it: ${older}`);
  console.log(`Paid total on these invoices: ${inr(invoices.reduce((t, i) => t + i.paidAmount, 0))}`);
  console.log("Payments by month (India time):", Object.fromEntries(Object.entries(byMonth).sort().map(([k, v]) => [k, inr(v)])));
  console.log("Dependents:", deps);
  if (invoices.length) console.log(`Invoice numbers: ${invoices[0].invoiceNumber} ... ${invoices[invoices.length - 1].invoiceNumber}`);
  if (problems.length) { console.error("\nSTOPPED, nothing will be deleted:\n  - " + problems.join("\n  - ")); process.exitCode = 1; return; }

  if (!COMMIT) { console.log("\nDry run finished. Re-run with --commit to delete."); return; }
  if (!invoices.length) { console.log("Nothing to delete."); return; }

  fs.mkdirSync(OUT, { recursive: true });
  const file = `${OUT}/deleted-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  fs.writeFileSync(file, JSON.stringify({ since, invoices: invoices.map(({ payments: _p, subscription: _s, ...i }) => i), subscriptions: subs, payments }, null, 1));
  console.log(`Backup of the rows to be deleted: ${file}`);

  await prisma.$transaction(async (tx) => {
    const p = await tx.payment.deleteMany({ where: { invoiceId: { in: invIds } } });
    const s = await tx.subscription.deleteMany({ where: { id: { in: subIds } } });
    const i = await tx.invoice.deleteMany({ where: { id: { in: invIds } } });
    if (p.count !== payments.length || s.count !== subs.length || i.count !== invoices.length)
      throw new Error(`Count mismatch (payments ${p.count}/${payments.length}, subscriptions ${s.count}/${subs.length}, invoices ${i.count}/${invoices.length}). Rolling back.`);
    console.log(`\nDeleted ${i.count} invoices, ${s.count} subscriptions, ${p.count} payments. COMMITTED.`);
  }, { timeout: 5 * 60 * 1000 });
  console.log("Next: npx tsx scripts/legacy-import/reimport-legacy-window.ts --since=" + since);
}

main().catch((e) => { console.error("\nFAILED (nothing was deleted):", e); process.exitCode = 1; }).finally(() => prisma.$disconnect());