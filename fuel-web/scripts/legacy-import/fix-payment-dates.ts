/**
 * fix-payment-dates.ts
 *
 * Sets Payment.paidAt from the TXN column of the old-software Payments report
 * (instead of the membership start date), then moves the legacy Invoice.createdAt
 * (the "Created" date shown on the billing screen) to its earliest payment date.
 *
 * Dry run by default. Nothing is written without --commit.
 *
 *   npx tsx scripts/legacy-import/fix-payment-dates.ts                      # dry run
 *   npx tsx scripts/legacy-import/fix-payment-dates.ts --commit
 *   npx tsx scripts/legacy-import/fix-payment-dates.ts --file legacy-data/new-Payments.xlsx
 *   npx tsx scripts/legacy-import/fix-payment-dates.ts --overrides legacy-data/date-overrides.csv --commit
 *
 * overrides CSV (for payments that are NOT in the payments report, e.g. members 895 and 1214):
 *   receiptNumber,paidAt
 *   LEGACY-RC-xxxx,2026-11-30 18:00
 * paidAt is in IST (India time).
 *
 * Run a backup first:
 *   sudo docker exec fuel-postgres pg_dump -U postgres -d fuel -Fc > ~/fuel_backup_pre_paiddates.dump
 */
import { PrismaClient } from '@prisma/client';
import * as XLSX from 'xlsx';
import * as fs from 'fs';

const prisma = new PrismaClient();
const args = process.argv.slice(2);
const COMMIT = args.includes('--commit');
const argVal = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const FILE = argVal('--file') ?? 'legacy-data/new-Payments.xlsx';
const OVERRIDES = argVal('--overrides');
const IST_MS = (5 * 60 + 30) * 60 * 1000;

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

/** "30-Nov-2026 09:37 PM" (IST) -> UTC Date */
function parseTxn(s: string): Date | null {
  const m = s.trim().match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:\s+(\d{1,2}):(\d{2})\s*(AM|PM)?)?$/i);
  if (!m) return null;
  let h = m[4] ? parseInt(m[4], 10) : 0;
  const min = m[5] ? parseInt(m[5], 10) : 0;
  const ap = m[6]?.toUpperCase();
  if (ap === 'PM' && h < 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  const utc = Date.UTC(+m[3], MONTHS[m[2].toLowerCase()], +m[1], h, min);
  return new Date(utc - IST_MS);
}

/** "2026-11-30 18:00" (IST) -> UTC Date */
function parseIso(s: string): Date | null {
  const m = s.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0)) - IST_MS);
}

const istDay = (d: Date) => new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);
const fmt = (d: Date) => new Date(d.getTime() + IST_MS).toISOString().replace('T', ' ').slice(0, 16);

type Row = {
  paymentId: string; memberId: string; membership: string;
  start: string; amountPaise: number; txn: Date;
};

function readSheet(): Row[] {
  const wb = XLSX.readFile(FILE, { cellDates: false, raw: false });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, raw: false, defval: '' });
  const hi = rows.findIndex((r) => String(r[0]).trim().toUpperCase() === 'PAYMENT ID');
  if (hi < 0) throw new Error('Header row (PAYMENT ID) not found in ' + FILE);
  const out: Row[] = [];
  for (const r of rows.slice(hi + 1)) {
    const memberId = String(r[1]).trim();
    if (!/^\d+$/.test(memberId)) continue; // skips the footer row
    const txn = parseTxn(String(r[8]));
    if (!txn) { console.warn('  ! unreadable TXN, row skipped:', r.join(' | ')); continue; }
    const st = parseTxn(String(r[4]));
    out.push({
      paymentId: String(r[0]).trim(),
      memberId,
      membership: String(r[3]).trim(),
      start: st ? istDay(new Date(st.getTime() + IST_MS)) : '', // calendar date as written
      amountPaise: Math.round(parseFloat(String(r[6]).replace(/,/g, '')) * 100),
      txn,
    });
  }
  return out;
}

type Cand = {
  paymentId: string; receiptNumber: string; invoiceId: string; invoiceNumber: string;
  paidAt: Date; startDate: Date | null;
};

async function main() {
  console.log(COMMIT ? 'MODE: COMMIT' : 'MODE: DRY RUN (nothing is written)');
  const sheet = readSheet().sort((a, b) => a.txn.getTime() - b.txn.getTime());
  console.log(`Sheet rows: ${sheet.length} from ${FILE}`);

  const used = new Set<string>();
  const updates: { id: string; invoiceId: string; invoiceNumber: string; receipt: string; from: Date; to: Date; why: string; mode?: string }[] = [];
  const ambiguous: string[] = [];
  const notFound: string[] = [];

  for (const r of sheet) {
    const cands = await prisma.$queryRaw<Cand[]>`
      SELECT p.id AS "paymentId", p."receiptNumber", i.id AS "invoiceId", i."invoiceNumber",
             p."paidAt", s."startDate"
      FROM "Payment" p
      JOIN "Invoice" i ON i.id = p."invoiceId"
      JOIN "Member" m ON m.id = p."memberId"
      LEFT JOIN "Subscription" s ON s."invoiceId" = i.id
      WHERE p."receiptNumber" LIKE 'LEGACY-RC-%'
        AND m."legacyId" = ${r.memberId}
        AND p.amount = ${r.amountPaise}
        AND lower(trim(i."packageName")) = lower(${r.membership})
      ORDER BY p."paidAt", p.id`;
    // start date must be within 1 day (timezone slack) when the sheet gives one
    const near = cands.filter((c) => {
      if (used.has(c.paymentId)) return false;
      if (!r.start || !c.startDate) return true;
      const diff = Math.abs(Date.parse(istDay(c.startDate)) - Date.parse(r.start));
      return diff <= 86400000;
    });
    if (near.length === 0) { notFound.push(`${r.paymentId} member ${r.memberId} ${r.membership} ₹${r.amountPaise / 100}`); continue; }
    if (near.length > 1 && new Set(near.map((c) => c.invoiceId)).size > 1) {
      ambiguous.push(`${r.paymentId} member ${r.memberId} ${r.membership} -> ${near.map((c) => c.invoiceNumber).join(', ')}`);
      continue;
    }
    const c = near[0];
    used.add(c.paymentId);
    if (c.paidAt.getTime() !== r.txn.getTime()) {
      updates.push({ id: c.paymentId, invoiceId: c.invoiceId, invoiceNumber: c.invoiceNumber, receipt: c.receiptNumber, from: c.paidAt, to: r.txn, why: 'sheet ' + r.paymentId });
    }
  }

  // manual overrides for payments that are not in the report
  if (OVERRIDES) {
    const lines = fs.readFileSync(OVERRIDES, 'utf8').split(/\r?\n/).slice(1).filter(Boolean);
    for (const ln of lines) {
      const [receipt, when, mode] = ln.split(',').map((x) => x.trim());
      const to = parseIso(when);
      if (!to) { console.warn('  ! bad override line:', ln); continue; }
      const [p] = await prisma.$queryRaw<Cand[]>`
        SELECT p.id AS "paymentId", p."receiptNumber", i.id AS "invoiceId", i."invoiceNumber", p."paidAt", NULL::timestamp AS "startDate"
        FROM "Payment" p JOIN "Invoice" i ON i.id = p."invoiceId" WHERE p."receiptNumber" = ${receipt}`;
      if (!p) { console.warn('  ! override receipt not found:', receipt); continue; }
      used.add(p.paymentId);
      updates.push({ id: p.paymentId, invoiceId: p.invoiceId, invoiceNumber: p.invoiceNumber, receipt, from: p.paidAt, to, why: 'override' + (mode ? ', mode ' + mode : ''), mode: mode || undefined });
    }
  }

  // legacy payments from the new window that no sheet row or override explained
  const orphans = await prisma.$queryRaw<{ id: string; receiptNumber: string; invoiceNumber: string; name: string; amount: number; paidAt: Date }[]>`
    SELECT p.id, p."receiptNumber", i."invoiceNumber", i."memberName" AS name, p.amount/100 AS amount, p."paidAt"
    FROM "Payment" p JOIN "Invoice" i ON i.id = p."invoiceId"
    WHERE p."receiptNumber" LIKE 'LEGACY-RC-%' AND p."paidAt" >= '2026-11-03'
    ORDER BY p."paidAt"`;
  const unexplained = orphans.filter((o) => !used.has(o.id));

  console.log(`\nPayments to change: ${updates.length}`);
  for (const u of updates.slice(0, 15))
    console.log(`  ${u.invoiceNumber}  ${fmt(u.from)}  ->  ${fmt(u.to)}  (${u.why})`);
  if (updates.length > 15) console.log(`  ... and ${updates.length - 15} more`);
  if (notFound.length) console.log(`\nSheet rows with NO matching payment in DB (${notFound.length}) - these are the known unmatched ones:\n  ` + notFound.join('\n  '));
  if (ambiguous.length) console.log(`\nAmbiguous, skipped (${ambiguous.length}):\n  ` + ambiguous.join('\n  '));

  if (unexplained.length) {
    console.log(`\nLegacy payments from 3 Nov onward that matched NO sheet row (${unexplained.length}). Their paid date is not confirmed by the report:`);
    for (const f of unexplained) console.log(`  ${f.receiptNumber},${fmt(f.paidAt)}   ${f.invoiceNumber} ${f.name} ₹${f.amount}`);
    console.log('  To fix any of them, put the receipt number and the real IST date in the overrides CSV.');
  }

  if (!COMMIT) { console.log('\nDry run only. Re-run with --commit to apply.'); return; }

  await prisma.$transaction(async (tx) => {
    for (const u of updates)
      await tx.$executeRaw`UPDATE "Payment" SET "paidAt" = ${u.to}, "paymentMode" = COALESCE(${u.mode ?? null}::text, "paymentMode") WHERE id = ${u.id}`;
    const invIds = [...new Set(updates.map((u) => u.invoiceId))];
    let moved = 0;
    for (const id of invIds) {
      moved += await tx.$executeRaw`
        UPDATE "Invoice" i SET "createdAt" = x.first_paid
        FROM (SELECT min("paidAt") AS first_paid FROM "Payment" WHERE "invoiceId" = ${id}) x
        WHERE i.id = ${id} AND i."invoiceNumber" LIKE 'LEGACY-%' AND i."createdAt" <> x.first_paid`;
    }
    const [chk] = await tx.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM "Payment" p
      JOIN "Invoice" i ON i.id = p."invoiceId"
      WHERE i."invoiceNumber" LIKE 'LEGACY-%' AND i."paidAmount" <> (SELECT COALESCE(sum(amount),0) FROM "Payment" WHERE "invoiceId" = i.id)`;
    if (Number(chk.n) !== 0) throw new Error('Paid totals changed, rolling back');
    console.log(`\nUpdated ${updates.length} payments, moved ${moved} invoice dates. Verified inside transaction. COMMITTED.`);
  });
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());