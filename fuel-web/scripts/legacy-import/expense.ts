/**
 * expense.ts - import the legacy Expenses Excel sheet into Fuel Gym.
 *
 * Run from the project root:
 *   npx tsx scripts/legacy-import/expense.ts                 # DRY RUN
 *   npx tsx scripts/legacy-import/expense.ts --commit        # real import
 *   npx tsx scripts/legacy-import/expense.ts --file=./legacy-data/Expenses-2.xlsx
 *
 * Default Excel file: ./legacy-data/Expenses (3).xlsx
 *
 * IMPORTANT:
 * - All rows are imported as ExpenseType.OTHER.
 * - Assigned to Subash and the Purasawalkam branch.
 * - Expense.amount is stored in paise, so Excel rupees are multiplied by 100.
 * - This script refuses to import if the Expense table is not empty. This
 *   protects existing records and prevents an accidental second import.
 * - First run is always a dry run. Review its count and total before --commit.
 */
import { Prisma, PrismaClient } from '@prisma/client';
import * as XLSX from 'xlsx';

const prisma = new PrismaClient();

const DEFAULT_FILE = './legacy-data/Expenses.xlsx';
const fileArg = process.argv.find((arg) => arg.startsWith('--file='));
const FILE = fileArg ? fileArg.slice('--file='.length) : DEFAULT_FILE;
const COMMIT = process.argv.includes('--commit');
const AMOUNT_MULTIPLIER = 100; // Excel is rupees; app/database stores paise.
const EXPENSE_TYPE = 'OTHER' as const;

const BY_USER_ID = 'cmsfuojy80001c8sots2p7nry';
const BRANCH_ID = 'cmsue7qvi0000onjeo7iwxyaa';

const MONTHS: Record<string, number> = {
  JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
  JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11,
};

const str = (value: unknown): string =>
  value === null || value === undefined ? '' : String(value).trim();

const inr = (value: number): string =>
  `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

function parseDate(value: string): Date | null {
  const match = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(value);
  if (!match) return null;
  const month = MONTHS[match[2].toUpperCase()];
  if (month === undefined) return null;

  const day = Number(match[1]);
  const year = Number(match[3]);
  const date = new Date(Date.UTC(year, month, day, 6, 30, 0)); // 12:00 noon IST
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month ||
    date.getUTCDate() !== day
  ) return null;
  return date;
}

async function main() {
  console.log(COMMIT ? '=== COMMIT MODE ===' : '=== DRY RUN (nothing will be written) ===');
  console.log(`Excel file: ${FILE}`);
  console.log(`Expense type: ${EXPENSE_TYPE}`);
  console.log(`Amount multiplier: ${AMOUNT_MULTIPLIER} (rupees -> paise)`);

  // Validate the selected user and branch before reading/importing data.
  const [user, branch] = await Promise.all([
    prisma.user.findUnique({ where: { id: BY_USER_ID }, select: { id: true, name: true, role: true } }),
    prisma.branch.findUnique({ where: { id: BRANCH_ID }, select: { id: true, name: true } }),
  ]);
  if (!user) throw new Error(`User not found: ${BY_USER_ID}`);
  if (!branch) throw new Error(`Branch not found: ${BRANCH_ID}`);
  console.log(`User: ${user.name} (${user.role})`);
  console.log(`Branch: ${branch.name}`);

  // The user emptied Expense before this import. Refuse to mix with other data.
  const existingCount = await prisma.expense.count();
  if (existingCount > 0) {
    throw new Error(
      `Expense table contains ${existingCount} rows. Refusing to import. ` +
      'Check the table before proceeding; this script expects it to be empty.',
    );
  }

  // Read workbook once; locate the header row instead of assuming a fixed row.
  const workbook = XLSX.readFile(FILE);
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) throw new Error('Excel workbook has no worksheets');
  const worksheet = workbook.Sheets[firstSheetName];
  const rows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
    header: 1,
    raw: false,
    defval: '',
  });

  const headerIndex = rows.findIndex((row) => str(row[0]).toUpperCase() === 'DESCRIPTION');
  if (headerIndex < 0) throw new Error('Header row DESCRIPTION / DATETIME / AMOUNT not found');

  const data: Prisma.ExpenseCreateManyInput[] = [];
  const invalidRows: string[] = [];
  let footerCount: number | null = null;
  let footerTotal: number | null = null;
  let sourceCount = 0;
  let sourceTotalRupees = 0;

  for (let i = headerIndex + 1; i < rows.length; i++) {
    const descriptionCell = str(rows[i][0]);
    const dateCell = str(rows[i][1]);
    const amountCell = str(rows[i][2]);

    if (!descriptionCell && !dateCell && !amountCell) continue;

    if (/^number of records\s*:/i.test(descriptionCell)) {
      const countMatch = /(\d+)/.exec(descriptionCell);
      const totalMatch = /(\d[\d,]*(?:\.\d+)?)/.exec(amountCell);
      footerCount = countMatch ? Number(countMatch[1]) : null;
      footerTotal = totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : null;
      continue;
    }

    const date = parseDate(dateCell);
    const amountRupees = Number(amountCell.replace(/,/g, '').replace(/^₹/, ''));
    if (
      !descriptionCell ||
      !date ||
      !Number.isFinite(amountRupees) ||
      !Number.isInteger(amountRupees) ||
      amountRupees <= 0
    ) {
      invalidRows.push(`Excel row ${i + 1}: ${descriptionCell} | ${dateCell} | ${amountCell}`);
      continue;
    }

    sourceCount++;
    sourceTotalRupees += amountRupees;
    const description = descriptionCell.replace(/\s+/g, ' ');

    data.push({
      id: `legacy-exp-${String(data.length + 1).padStart(4, '0')}`,
      description,
      expenseType: EXPENSE_TYPE,
      date,
      byUserId: BY_USER_ID,
      branchId: BRANCH_ID,
      amount: amountRupees * AMOUNT_MULTIPLIER,
      createdAt: date,
      updatedAt: date,
    });
  }

  const expectedDbTotalPaise = sourceTotalRupees * AMOUNT_MULTIPLIER;
  const parsedTotalRupees = data.reduce(
    (sum, row) => sum + Number(row.amount ?? 0) / AMOUNT_MULTIPLIER,
    0,
  );

  console.log('\n=== IMPORT SUMMARY ===');
  console.log(`Valid Excel expenses: ${sourceCount}`);
  console.log(`Excel total: ${inr(sourceTotalRupees)}`);
  console.log(`Footer count: ${footerCount ?? 'not found'}`);
  console.log(`Footer total: ${footerTotal === null ? 'not found' : inr(footerTotal)}`);
  console.log(`Rows to create: ${data.length}`);
  console.log(`Database amount total: ${expectedDbTotalPaise.toLocaleString('en-IN')} paise`);
  console.log(`Displayed amount total: ${inr(parsedTotalRupees)}`);
  console.log(`IDs: ${data[0]?.id ?? 'none'} .. ${data[data.length - 1]?.id ?? 'none'}`);

  if (invalidRows.length) {
    console.log('\nINVALID ROWS:');
    invalidRows.forEach((row) => console.log(`  ${row}`));
  }

  const checksPassed =
    invalidRows.length === 0 &&
    footerCount !== null &&
    footerTotal !== null &&
    sourceCount === footerCount &&
    sourceTotalRupees === footerTotal &&
    data.length === sourceCount;

  console.log(checksPassed
    ? '\nCHECK PASSED: parsed row count and total match the Excel footer.'
    : '\nCHECK FAILED: count/total mismatch or invalid rows found.');

  if (!COMMIT) {
    console.log('\nDry run complete. Nothing was inserted.');
    console.log('If the summary is correct, run again with --commit.');
    return;
  }

  if (!checksPassed) throw new Error('Refusing to commit because Excel validation failed');

  await prisma.$transaction(async (tx) => {
    // Recheck inside the transaction to reduce the chance of importing over new data.
    const countInsideTransaction = await tx.expense.count();
    if (countInsideTransaction !== 0) {
      throw new Error(`Expense table is no longer empty (${countInsideTransaction} rows)`);
    }

    await tx.expense.createMany({ data });

    const aggregate = await tx.expense.aggregate({
      where: { id: { startsWith: 'legacy-exp-' } },
      _count: true,
      _sum: { amount: true },
    });

    if (
      aggregate._count !== data.length ||
      aggregate._sum.amount !== expectedDbTotalPaise
    ) {
      throw new Error(
        `Post-insert verification failed: ${aggregate._count} rows; ` +
        `${aggregate._sum.amount ?? 0} paise; expected ${data.length} rows / ${expectedDbTotalPaise} paise`,
      );
    }

    console.log(
      `\nVerified inside transaction: ${aggregate._count} rows, ` +
      `${(aggregate._sum.amount ?? 0).toLocaleString('en-IN')} paise`,
    );
  }, { timeout: 120000 });

  console.log('\nCOMMITTED successfully.');
}

main()
  .catch((error) => {
    console.error('\nIMPORT FAILED:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
