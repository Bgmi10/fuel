/**
 * import-expenses-delta.ts  -  adds only the NEW expenses (after the first expenses import).
 *
 *   npx tsx scripts/legacy-import/import-expenses-delta.ts            -> DRY RUN
 *   npx tsx scripts/legacy-import/import-expenses-delta.ts --commit   -> real import
 *
 * File: ./legacy-data/new-Expenses.xlsx   (or a follow-up file: --file=./legacy-data/new-Expenses-2.xlsx)
 * - amounts are stored in PAISE (x100), same as the rest of the app
 * - rows already in the DB (same description + date + amount) are skipped
 * - new rows continue the ids: legacy-exp-0893, legacy-exp-0894, ...
 * - recorded under the same user as the first import
 */
import { PrismaClient, Prisma } from '@prisma/client';
import * as XLSX from 'xlsx';

const fileArg = process.argv.find((a) => a.startsWith('--file='));
const FILE = fileArg ? fileArg.slice(7) : './legacy-data/new-Expenses.xlsx';
const AMOUNT_MULTIPLIER = 100; // the app stores paise
const COMMIT = process.argv.includes('--commit');
const prisma = new PrismaClient();

const MONTHS: Record<string, number> = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
const inr = (n: number) => '₹' + n.toLocaleString('en-IN');
function parseDate(v: string): Date | null {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(v);
  if (!m || MONTHS[m[2].toUpperCase()] === undefined) return null;
  return new Date(Date.UTC(Number(m[3]), MONTHS[m[2].toUpperCase()], Number(m[1]), 6, 30, 0)); // 12:00 noon IST
}

async function main() {
  console.log(COMMIT ? '=== COMMIT MODE ===' : '=== DRY RUN (nothing will be written) ===');

  const first = await prisma.expense.findUnique({ where: { id: 'legacy-exp-0001' } });
  if (!first) throw new Error('legacy-exp-0001 not found: the first expenses import is missing');
  const byUserId = first.byUserId;

  const existing = await prisma.expense.findMany({ where: { id: { startsWith: 'legacy-exp-' } }, select: { id: true, description: true, date: true, amount: true } });
  const maxN = existing.reduce((m, e) => Math.max(m, Number(e.id.replace('legacy-exp-', '')) || 0), 0);
  const seen = new Map<string, number>(); // description|date|amount -> how many already in DB
  for (const e of existing) {
    const k = `${str(e.description).replace(/\s+/g, ' ')}|${e.date?.toISOString().slice(0, 10)}|${e.amount}`;
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }

  const wb = XLSX.readFile(FILE);
  const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' });
  const hi = rows.findIndex((r) => str(r[0]).toUpperCase() === 'DESCRIPTION');
  if (hi < 0) throw new Error('Header row (DESCRIPTION) not found');

  const data: Prisma.ExpenseCreateManyInput[] = [];
  const duplicates: string[] = [];
  const skipped: string[] = [];
  let fileCount = 0, fileTotal = 0, footerCount: number | null = null, footerTotal: number | null = null;

  for (let i = hi + 1; i < rows.length; i++) {
    const [d0, d1, d2] = [str(rows[i][0]), str(rows[i][1]), str(rows[i][2])];
    if (!d0 && !d1 && !d2) continue;
    if (/^number of records/i.test(d0)) {
      footerCount = Number(/(\d+)/.exec(d0)?.[1]);
      footerTotal = Number(d2.replace(/[^\d]/g, ''));
      continue;
    }
    const date = parseDate(d1);
    const amt = Number(d2.replace(/,/g, ''));
    if (!d0 || !date || !Number.isInteger(amt) || amt <= 0) { skipped.push(`row ${i + 1}: "${d0}" | "${d1}" | "${d2}"`); continue; }
    fileCount++;
    fileTotal += amt;
    const description = d0.replace(/\s+/g, ' ');
    const k = `${description}|${date.toISOString().slice(0, 10)}|${amt * AMOUNT_MULTIPLIER}`;
    if ((seen.get(k) ?? 0) > 0) { seen.set(k, (seen.get(k) ?? 0) - 1); duplicates.push(`${d1}  ${description}  ${inr(amt)}`); continue; }
    data.push({
      id: `legacy-exp-${String(maxN + data.length + 1).padStart(4, '0')}`,
      description, expenseType: 'OTHER', date, byUserId,
      amount: amt * AMOUNT_MULTIPLIER, createdAt: date, updatedAt: date,
    });
  }

  const newTotal = data.reduce((s, r) => s + (r.amount as number), 0) / AMOUNT_MULTIPLIER;
  console.log(`File: ${fileCount} expenses, total ${inr(fileTotal)}   (footer says ${footerCount} / ${footerTotal !== null ? inr(footerTotal) : 'n/a'})`);
  console.log(`Already in DB (skipped): ${duplicates.length}`); duplicates.forEach((d) => console.log('   ', d));
  console.log(`To create: ${data.length} expenses, total ${inr(newTotal)}, ids ${data[0]?.id} .. ${data[data.length - 1]?.id}`);
  if (skipped.length) console.log('UNREADABLE rows:\n' + skipped.join('\n'));

  const ok = skipped.length === 0 && fileCount === footerCount && fileTotal === footerTotal;
  console.log(ok ? '\nCHECK PASSED: file count and total match the file footer.' : '\nCHECK FAILED: the file does not match its footer or has unreadable rows.');
  if (!COMMIT) { console.log('Dry run finished. If this looks right, re-run with --commit.'); return; }
  if (!ok) throw new Error('Refusing to commit while the check fails');

  await prisma.$transaction(async (tx) => {
    await tx.expense.createMany({ data });
    const agg = await tx.expense.aggregate({ where: { id: { in: data.map((d) => d.id as string) } }, _count: true, _sum: { amount: true } });
    if (agg._count !== data.length || agg._sum.amount !== newTotal * AMOUNT_MULTIPLIER) throw new Error(`Verification failed: ${agg._count} rows / ${agg._sum.amount}`);
    console.log(`\nVerified inside transaction: ${agg._count} expenses, sum ${agg._sum.amount} paise`);
  });
  console.log('COMMITTED.');
}

main()
  .catch((e) => { console.error('\nFAILED (nothing was written):', e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());