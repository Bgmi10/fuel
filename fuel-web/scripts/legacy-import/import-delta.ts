/**
 * import-delta.ts  -  imports only what is NEW since the first migration
 * (new members, new memberships, new payments, balances paid later).
 *
 *   npx tsx scripts/legacy-import/import-delta.ts            -> DRY RUN (reads DB, writes nothing)
 *   npx tsx scripts/legacy-import/import-delta.ts --commit   -> real import, ONE transaction
 *
 * Files (in ./legacy-data/) are found by name, so a follow-up export is just dropped in:
 *   members      new-Members*.xlsx        (new-Members.xlsx, new-Members-2.xlsx, ...)
 *   memberships  new-Memberships*.xlsx
 *   payments     new-Payments*.xlsx  and the earlier Invoice_1/2/3.xlsx payment reports
 * Safe to run again: anything already in the DB is recognised and skipped, and placeholder
 * ("Legacy") payments are replaced as soon as the real payment shows up in a payment report.
 */
import { PrismaClient, Prisma } from '@prisma/client';
import * as XLSX from 'xlsx';
import fs from 'node:fs';
import path from 'node:path';
import { buildPlan, norm } from './legacy-transform';
import type { ImportPlan, Row } from './legacy-transform';
import { planDeltaPayments } from './legacy-delta-payments';
import type { DbInvoice } from './legacy-payments-transform';

// ------------------------------------------------------------------ CONFIG
const DIR = './legacy-data';
const filesMatching = (re: RegExp) => fs.readdirSync(DIR).filter((f) => re.test(f)).sort();
const MEMBERS_FILES = () => filesMatching(/^new-Members.*\.xlsx$/i);
const MEMBERSHIPS_FILES = () => filesMatching(/^new-Memberships.*\.xlsx$/i);
const PAYMENT_FILES = () => filesMatching(/^(Invoice_\d+|new-Payments.*)\.xlsx$/i);
const BRANCH_ID = 'cmsue7qvi0000onjeo7iwxyaa';
const BRANCH_NAME = 'Purasawalkam';
const INVOICE_YEAR_LABEL = 2026; // invoice numbers continue as LEGACY-2026-0737, 0738, ...
const MODE_MAP: Record<string, string> = {
  'Google Pay': 'GPay', Cash: 'Cash', Card: 'Card', Account: 'Account', PhonePe: 'UPI', Paytm: 'UPI',
};
// ------------------------------------------------------------------------

const COMMIT = process.argv.includes('--commit');
const OUT = './legacy-output';
const prisma = new PrismaClient();

const readSheet = (file: string): Row[] => {
  const wb = XLSX.readFile(path.join(DIR, file));
  return XLSX.utils.sheet_to_json<Row>(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' });
};
const isoDate = (d: Date) =>
  `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
const inr = (paise: number) => '₹' + (paise / 100).toLocaleString('en-IN');
const chunks = <T,>(a: T[], n = 500): T[][] =>
  Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const csv = (rows: Record<string, unknown>[]) => {
  if (!rows.length) return '';
  const heads = Object.keys(rows[0]);
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return [heads.join(','), ...rows.map((r) => heads.map((h) => esc(r[h])).join(','))].join('\n');
};
const table = (rec: Record<string, number>) =>
  Object.entries(rec).sort().forEach(([k, v]) => console.log('  ', k.padEnd(14), inr(v)));

type Db = PrismaClient | Prisma.TransactionClient;

// ------------------------------------------------- catalog (matches names loosely)
async function resolveCatalog(db: Db, plan: ImportPlan, commit: boolean) {
  const svc = new Map<string, string>();
  const sub = new Map<string, string>();
  const pkg = new Map<string, string>();
  const created = { services: [] as string[], subs: [] as string[], packages: [] as string[] };

  for (const name of plan.catalog.services) {
    let s = await db.service.findFirst({ where: { name } });
    if (!s) {
      created.services.push(name);
      s = commit ? await db.service.create({ data: { name, isActive: false, sortOrder: 90 } }) : ({ id: `NEW:${name}` } as any);
    }
    svc.set(name, s!.id);
  }
  for (const sc of plan.catalog.subs) {
    const serviceId = svc.get(sc.service)!;
    let row = serviceId.startsWith('NEW:') ? null : await db.serviceSubCategory.findFirst({ where: { serviceId, name: sc.name } });
    if (!row) {
      created.subs.push(`${sc.service} / ${sc.name}`);
      row = commit
        ? await db.serviceSubCategory.create({ data: { serviceId, name: sc.name, isActive: false, sortOrder: 90 } })
        : ({ id: `NEW:${sc.service}|${sc.name}` } as any);
    }
    sub.set(`${sc.service}|${sc.name}`, row!.id);
  }
  // packages: compare by normalised name, so "12 MONTHS YOGA OFFLINE -5 DAYS" and "... - 5 DAYS" are the same plan
  const existing = await db.servicePackage.findMany({ select: { id: true, name: true, serviceId: true } });
  for (const p of plan.catalog.packages) {
    const serviceId = svc.get(p.service)!;
    let row: { id: string } | undefined = existing.find((e) => e.serviceId === serviceId && norm(e.name) === norm(p.name));
    if (!row) {
      created.packages.push(`${p.service} / ${p.name}`);
      if (commit) {
        const subId = p.sub ? sub.get(`${p.service}|${p.sub}`) : undefined;
        row = await db.servicePackage.create({
          data: {
            serviceId, name: p.name, durationInDays: p.days, price: p.pricePaise, isActive: false,
            usageType: 'DURATION_BASED', description: 'Legacy plan (imported from old software)', sortOrder: 90,
            ...(subId ? { subCategories: { create: { subCategoryId: subId } } } : {}),
          },
        });
      } else row = { id: `NEW:${p.key}` };
    }
    pkg.set(p.key, row.id);
  }
  return { svc, sub, pkg, created };
}

// ----------------------------------------------------------------------- main
async function main() {
  console.log(COMMIT ? '=== COMMIT MODE ===' : '=== DRY RUN (nothing will be written) ===');

  const branch = await prisma.branch.findUnique({ where: { id: BRANCH_ID } });
  if (!branch || branch.name !== BRANCH_NAME) throw new Error('Branch id/name does not match the DB');

  // ---- what is already in the DB
  const dbMembers = await prisma.member.findMany({ select: { id: true, name: true, phone: true, email: true, legacyId: true } });
  const existingByLegacyId = new Map(
    dbMembers.filter((m) => m.legacyId).map((m) => [m.legacyId as string, { id: m.id, name: m.name, phone: m.phone, email: m.email }]),
  );

  const invRows = await prisma.invoice.findMany({
    where: { invoiceNumber: { startsWith: 'LEGACY-' } },
    select: {
      id: true, invoiceNumber: true, memberId: true, packageName: true, packageAmount: true, finalAmount: true,
      paidAmount: true, balanceAmount: true, status: true,
      member: { select: { legacyId: true } },
      subscription: { select: { id: true, startDate: true, endDate: true, status: true } },
      payments: { select: { id: true, status: true, amount: true, paidAt: true, notes: true, receiptNumber: true } },
    },
  });
  const dbInvoices: DbInvoice[] = [];
  const existingSubKeys = new Set<string>();
  const dbSubByKey = new Map<string, { subId: string; invId: string; status: string; paid: number; pkg: number }>();
  const invoiceSeqStart: Record<number, number> = {};
  const priorMaxEnd = new Map<string, number>();
  for (const r of invRows) {
    const m = /^LEGACY-(\d{4})-(\d+)$/.exec(r.invoiceNumber);
    if (m) invoiceSeqStart[Number(m[1])] = Math.max(invoiceSeqStart[Number(m[1])] ?? 0, Number(m[2]));
    if (!r.subscription || !r.member.legacyId) continue;
    const key = `${r.member.legacyId}|${norm(r.packageName)}|${isoDate(r.subscription.startDate)}|${isoDate(r.subscription.endDate)}`;
    existingSubKeys.add(key);
    dbSubByKey.set(key, { subId: r.subscription.id, invId: r.id, status: r.subscription.status, paid: r.paidAmount, pkg: r.packageAmount });
    priorMaxEnd.set(r.member.legacyId, Math.max(priorMaxEnd.get(r.member.legacyId) ?? 0, r.subscription.endDate.getTime()));
    dbInvoices.push({
      invoiceId: r.id, subscriptionId: r.subscription.id, memberId: r.memberId, legacyId: r.member.legacyId,
      packageName: r.packageName, startDate: r.subscription.startDate, endDate: r.subscription.endDate,
      finalAmount: r.finalAmount, paidAmount: r.paidAmount, balanceAmount: r.balanceAmount, invoiceStatus: r.status,
      payments: r.payments, memberHasLiveInvoices: false,
    });
  }
  const existingReceipts = new Set(
    (await prisma.payment.findMany({ where: { receiptNumber: { startsWith: 'LEGACY-RC-' } }, select: { receiptNumber: true } })).map((p) => p.receiptNumber),
  );
  console.log(`DB now: ${existingByLegacyId.size} migrated members, ${dbInvoices.length} migrated memberships, ${existingReceipts.size} migrated payments`);

  const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
  const today = new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()));
  const now = new Date();

  // ---- plan
  const memberFiles = MEMBERS_FILES(), membershipFiles = MEMBERSHIPS_FILES(), paymentFiles = PAYMENT_FILES();
  if (!memberFiles.length || !membershipFiles.length || !paymentFiles.length) throw new Error(`Missing files in ${DIR}: need new-Members*.xlsx, new-Memberships*.xlsx and payment reports`);
  console.log('Reading:', { members: memberFiles, memberships: membershipFiles, payments: paymentFiles });
  const plan = buildPlan(memberFiles.flatMap(readSheet), [{ year: INVOICE_YEAR_LABEL, rows: membershipFiles.flatMap(readSheet) }], {
    branchId: BRANCH_ID, branchName: BRANCH_NAME, today,
    existingMembers: dbMembers.map((m) => ({ id: m.id, phone: m.phone, name: m.name, legacyId: m.legacyId, email: m.email })),
    cancelledPaymentStatus: 'PAID', cancelledAsPaid: true, paymentMode: 'Legacy',
    delta: { existingByLegacyId, existingSubKeys, invoiceSeqStart, priorMaxEndByLegacyId: priorMaxEnd },
  });
  const pay = planDeltaPayments(plan, paymentFiles.map((f) => ({ name: f, rows: readSheet(f) })), dbInvoices, { modeMap: MODE_MAP, existingReceipts, now });

  // safety: no phone/email clash with the DB
  const livePhones = new Set(dbMembers.map((m) => m.phone));
  const liveEmails = new Set(dbMembers.map((m) => m.email));
  const clash = plan.members.filter((m) => livePhones.has(m.phone) || liveEmails.has(m.email));
  if (clash.length) throw new Error(`Phone/email clash with existing members: ${clash.map((c) => c.legacyId).join(', ')}`);

  // ---- memberships already in the DB whose status changed in the old software since
  const cancelSync: { subId: string; invId: string; paid: number; pkg: number; legacyId: string; key: string }[] = [];
  const otherDrift: Record<string, string>[] = [];
  for (const r of plan.existingRows) {
    const db = dbSubByKey.get(r.key);
    if (!db) continue;
    const endISO = r.key.split('|')[3];
    const mapped = r.rawStatus === 'CANCELLED' || r.rawStatus === 'REFUNDED' ? 'CANCELLED'
      : r.rawStatus === 'ACTIVE' ? (endISO >= isoDate(today) ? 'ACTIVE' : 'EXPIRED') : 'EXPIRED';
    if (mapped === db.status) continue;
    if (mapped === 'CANCELLED' && r.rawStatus === 'CANCELLED') cancelSync.push({ ...db, legacyId: r.legacyId, key: r.key });
    else otherDrift.push({ legacyId: r.legacyId, key: r.key, fileStatus: r.rawStatus, dbStatus: db.status });
  }

  // ---- reports
  fs.mkdirSync(OUT, { recursive: true });
  const allEx = [...plan.exceptions.map((e) => ({ ...e })), ...pay.exceptions.map((e) => ({ type: e.type, legacyId: e.legacyId, name: '', detail: e.detail }))];
  fs.writeFileSync(path.join(OUT, 'delta-exceptions.csv'), csv(allEx));
  fs.writeFileSync(path.join(OUT, 'delta-unmatched-payments.csv'), csv(pay.orphans));
  fs.writeFileSync(path.join(OUT, 'delta-status-changes.csv'), csv([...cancelSync.map((c) => ({ legacyId: c.legacyId, key: c.key, change: 'now CANCELLED in old software' })), ...otherDrift]));
  fs.writeFileSync(
    path.join(OUT, 'delta-subscriptions-preview.csv'),
    csv(plan.subs.map((s) => ({
      legacyId: s.legacyId, member: s.memberName, plan: s.rawPlan, service: s.serviceName, start: isoDate(s.startDate), end: isoDate(s.endDate),
      status: s.status, intent: s.intent, final: s.finalAmount / 100, paid: s.paidAmount / 100, balance: s.balanceAmount / 100,
      invoice: s.invoiceNumber, invoiceStatus: s.invoiceStatus, soldOn: isoDate(s.createdAt), rep: s.salesRepName ?? '',
    }))),
  );

  const cat = await resolveCatalog(prisma, plan, false);
  const ec: Record<string, number> = {};
  allEx.forEach((e) => (ec[e.type] = (ec[e.type] ?? 0) + 1));
  const revenue: Record<string, number> = {};
  for (const p of pay.newPayments) if (p.status === 'PAID') revenue[isoDate(p.paidAt).slice(0, 7)] = (revenue[isoDate(p.paidAt).slice(0, 7)] ?? 0) + p.amount;

  console.log(`\nMembers to create: ${plan.members.length}  (same person as an existing member, not created again: ${plan.stats.membersTotal - plan.stats.membersNew})`);
  console.log(`Memberships to create: ${plan.subs.length}  (already in DB, skipped: ${plan.existingRows.length})`);
  console.log(`Payments to create: ${pay.stats.newPaymentsCount} = ${inr(pay.stats.newPaymentsTotalPaise)}  (already in DB: ${pay.stats.alreadyInDb})`);
  console.log(`  of which balance payments added to existing invoices: ${pay.stats.topUpCount} = ${inr(pay.stats.topUpTotalPaise)}`);
  console.log(`  placeholder ("Legacy") payments replaced by the real ones: ${pay.stats.replacedCount}`);
  console.log('  by mode:'); table(pay.stats.byModePaise);
  console.log('New collection by month:'); table(revenue);
  console.log(`Outstanding balance on new memberships: ${inr(plan.subs.reduce((t, s) => t + s.balanceAmount, 0))}`);
  console.log('Will create -> services:', cat.created.services, '\n  sub-categories:', cat.created.subs, '\n  packages:', cat.created.packages);
  console.log('Status changes to apply to existing memberships (cancelled since the first export):', cancelSync.length, '| other differences (report only):', otherDrift.length);
  console.log('Exceptions:', ec);
  console.log(`\nNOT imported: ${pay.stats.orphanCount} payments (${inr(pay.stats.orphanTotalPaise)}) match no membership -> delta-unmatched-payments.csv`);
  console.log(`Reports written to ${OUT}/ (delta-*.csv)`);

  if (!COMMIT) {
    console.log('\nDry run finished. Review the numbers and CSVs, then re-run with --commit.');
    return;
  }

  // ------------------------------------------------------------- COMMIT
  await prisma.$transaction(
    async (tx) => {
      const c = await resolveCatalog(tx, plan, true);

      for (const u of plan.memberUpdates) await tx.member.update({ where: { id: u.id }, data: { legacyId: u.legacyId, legacyPhone: u.legacyPhone } });
      for (const part of chunks(plan.members)) await tx.member.createMany({ data: part as Prisma.MemberCreateManyInput[] });

      const subCatId = (s: (typeof plan.subs)[number]) => (s.subName ? c.sub.get(`${s.serviceName}|${s.subName}`) ?? null : null);

      const invoices: Prisma.InvoiceCreateManyInput[] = plan.subs.map((s) => ({
        id: s.invoiceId, invoiceNumber: s.invoiceNumber, memberId: s.memberId, branchId: BRANCH_ID,
        packageId: c.pkg.get(s.packageKey)!, subCategoryId: subCatId(s), intent: s.intent,
        serviceName: s.serviceName, packageName: s.rawPlan, packageDurationInDays: s.durationDays, branchName: BRANCH_NAME,
        memberName: s.memberName, memberPhone: s.memberPhone, memberEmail: s.memberEmail,
        packageAmount: s.packageAmount, discountAmount: s.discountAmount, finalAmount: s.finalAmount,
        paidAmount: s.paidAmount, balanceAmount: s.balanceAmount, referralDiscountAmount: 0,
        // no GST was charged in the old software: explicit zeros, not empty
        cgstPercentage: 0, sgstPercentage: 0, cgstAmount: 0, sgstAmount: 0, totalTax: 0,
        salesRepName: s.salesRepName ?? null,
        status: s.invoiceStatus, notes: s.notes, createdAt: s.createdAt, updatedAt: s.createdAt,
      }));
      for (const part of chunks(invoices)) await tx.invoice.createMany({ data: part });

      const subscriptions: Prisma.SubscriptionCreateManyInput[] = plan.subs.map((s) => ({
        id: s.subscriptionId, memberId: s.memberId, branchId: BRANCH_ID, packageId: c.pkg.get(s.packageKey)!,
        invoiceId: s.invoiceId, subCategoryId: subCatId(s), serviceName: s.serviceName, packageName: s.rawPlan,
        packageDurationInDays: s.durationDays, originalPrice: s.packageAmount, finalPrice: s.finalAmount, branchName: BRANCH_NAME,
        usageType: 'DURATION_BASED', startDate: s.startDate, endDate: s.endDate, status: s.status,
        createdAt: s.createdAt, updatedAt: s.createdAt,
      }));
      for (const part of chunks(subscriptions)) await tx.subscription.createMany({ data: part });

      // placeholder payments are removed before the real ones go in
      const placeholderIds = pay.replacements.flatMap((r) => r.deletePaymentIds);
      if (placeholderIds.length) await tx.payment.deleteMany({ where: { id: { in: placeholderIds } } });

      for (const part of chunks(pay.newPayments)) {
        await tx.payment.createMany({
          data: part.map((p) => ({
            id: p.id, receiptNumber: p.receiptNumber, invoiceId: p.invoiceId, memberId: p.memberId, amount: p.amount,
            paymentMode: p.paymentMode, paymentType: p.paymentType, status: p.status as Prisma.PaymentCreateManyInput['status'],
            notes: p.notes, paidAt: p.paidAt, createdAt: p.paidAt,
          })),
        });
      }

      // invoices / memberships / members now carry the real payment date
      for (const r of pay.replacements) {
        if (r.setInvoiceDate) {
          await tx.invoice.update({ where: { id: r.invoiceId }, data: { createdAt: r.firstPaidAt, updatedAt: r.firstPaidAt, ...(r.staff ? { salesRepName: r.staff } : {}) } });
          await tx.subscription.update({ where: { id: r.subscriptionId }, data: { createdAt: r.firstPaidAt, updatedAt: r.firstPaidAt } });
          const mem = await tx.member.findUnique({ where: { id: r.memberId }, select: { createdAt: true } });
          if (mem && mem.createdAt.getTime() > r.firstPaidAt.getTime()) {
            await tx.member.update({ where: { id: r.memberId }, data: { createdAt: r.firstPaidAt, updatedAt: r.firstPaidAt } });
          }
        }
      }

      // balance paid later on an existing invoice
      for (const t of pay.topUps) {
        await tx.invoice.update({
          where: { id: t.invoiceId },
          data: { paidAmount: t.newPaid, balanceAmount: t.newBalance, status: t.newStatus },
        });
      }

      // memberships cancelled in the old software after the first export: same rule as before
      // (membership CANCELLED, the money stays, invoice shown as paid)
      for (const x of cancelSync) {
        await tx.subscription.update({ where: { id: x.subId }, data: { status: 'CANCELLED', ...(x.paid > 0 ? { finalPrice: x.paid } : {}) } });
        await tx.invoice.update({
          where: { id: x.invId },
          data: x.paid > 0
            ? { status: 'FULLY_PAID', finalAmount: x.paid, discountAmount: x.pkg - x.paid, balanceAmount: 0 }
            : { status: 'CANCELLED', balanceAmount: 0 },
        });
      }

      // ---- verify inside the transaction; any failure rolls everything back
      const touched = [...plan.subs.map((s) => s.invoiceId), ...pay.topUps.map((t) => t.invoiceId), ...pay.replacements.map((r) => r.invoiceId)];
      const sums = await tx.payment.groupBy({ by: ['invoiceId'], where: { invoiceId: { in: touched } }, _sum: { amount: true } });
      const sumBy = new Map(sums.map((x) => [x.invoiceId, x._sum.amount ?? 0]));
      const inv = await tx.invoice.findMany({ where: { id: { in: touched } }, select: { id: true, paidAmount: true } });
      const broken = inv.filter((i) => (sumBy.get(i.id) ?? 0) !== i.paidAmount);
      if (broken.length) throw new Error(`Verification failed: ${broken.length} invoices where payments != paidAmount`);
      const nSubs = await tx.subscription.count({ where: { invoiceId: { in: plan.subs.map((s) => s.invoiceId) } } });
      if (nSubs !== plan.subs.length) throw new Error(`Verification failed: ${nSubs}/${plan.subs.length} subscriptions`);
      console.log(`\nVerified inside transaction: ${plan.members.length} members, ${nSubs} memberships, ${pay.newPayments.length} payments; every touched invoice adds up.`);
      console.log('Created ->', c.created);
    },
    { timeout: 10 * 60 * 1000, maxWait: 60 * 1000 },
  );
  console.log('\nCOMMITTED.');
}

main()
  .catch((e) => {
    console.error('\nFAILED (nothing was written):', e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());