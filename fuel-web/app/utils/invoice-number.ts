// app/utils/invoice-number.ts
import type { Prisma } from "@prisma/client";

/** Financial year that continues your current numbering, and its first number. */
const FIRST_FY = "26-27";
const FIRST_NUMBER = 44;

/** Indian financial year (1 April - 31 March, IST), e.g. "26-27". */
function financialYear(date: Date) {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  const month = ist.getUTCMonth(); // 0 = January
  const start = month >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return `${String(start).slice(2)}-${String(start + 1).slice(2)}`;
}

/**
 * Returns the next invoice number. Call it inside the SAME transaction that
 * creates the invoice: if the create fails, the counter rolls back too,
 * so no number is skipped.
 *
 * FY 26-27 : INV-44, INV-45, ...
 * Later    : INV/27-28/1, INV/27-28/2, ... (restarts every 1 April)
 */
export async function nextInvoiceNumber(tx: Prisma.TransactionClient) {
  const series = financialYear(new Date());
  const first = series === FIRST_FY ? FIRST_NUMBER : 1;

  const row = await tx.invoiceSequence.upsert({
    where: { series },
    create: { series, lastNumber: first },
    update: { lastNumber: { increment: 1 } },
  });

  return series === FIRST_FY
    ? `INV-${row.lastNumber}`
    : `INV/${series}/${row.lastNumber}`;
}

/** Placeholder for online checkouts that are not paid yet. Not a tax invoice number. */
export const tempInvoiceNumber = () => `TMP-${crypto.randomUUID()}`;

/**
 * Gives a paid online invoice its real number. Does nothing if it already
 * has one. The invoice date moves to the same moment, so dates and numbers
 * stay in the same order.
 */
export async function assignInvoiceNumber(
  tx: Prisma.TransactionClient,
  invoiceId: string
) {
  const invoice = await tx.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    select: { invoiceNumber: true },
  });

  if (!invoice.invoiceNumber.startsWith("TMP-")) return;

  await tx.invoice.update({
    where: { id: invoiceId },
    data: {
      invoiceNumber: await nextInvoiceNumber(tx),
      createdAt: new Date(),
    },
  });
}
