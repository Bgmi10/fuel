import { prisma } from "@/prisma";

type Filters = {
  branchId: string | null;
  collectedBy: string;
  intent: string;
  paymentType: string;
  paymentMode: string;
  serviceId: string;
  subCategoryId: string;
  packageId: string;
  search: string;
  minAmount: number | null; // paise
  maxAmount: number | null; // paise
};

export type DateRange = { gte?: Date; lt?: Date; lte?: Date } | null;

export const inRange = (value: string, range: DateRange) => {
  if (!range) return true;
  const date = new Date(value);

  return (
    (!range.gte || date >= range.gte) &&
    (!range.lt || date < range.lt) &&
    (!range.lte || date <= range.lte)
  );
};

export const sumAmount = (rows: { amount: number }[]) =>
  rows.reduce((total, row) => total + row.amount, 0);

/** Every filter except the date, so the period cards can reuse the rows. */
export async function getTransferRows(f: Filters) {
  if (f.intent && f.intent !== "TRANSFER_FEE") return [];
  if (f.paymentType && f.paymentType !== "TRANSFER") return [];

  const subscriptionWhere: any = {};
  if (f.branchId) subscriptionWhere.branchId = f.branchId;
  if (f.packageId) subscriptionWhere.packageId = f.packageId;
  if (f.subCategoryId) subscriptionWhere.subCategoryId = f.subCategoryId;
  if (f.serviceId) subscriptionWhere.package = { serviceId: f.serviceId };

  const where: any = {
    // Transfers with an invoice are already counted through Payment
    transferInvoiceId: null,
    subscription: subscriptionWhere,
  };
  if (f.collectedBy) where.transferredById = f.collectedBy;
  if (f.paymentMode) where.paymentMode = f.paymentMode;

  const transfers = await prisma.membershipTransfer.findMany({
    where,
    include: {
      fromMember: { select: { id: true, name: true, phone: true } },
      toMember: { select: { id: true, name: true, phone: true } },
      transferredBy: { select: { id: true, name: true } },
      subscription: {
        include: {
          branch: { select: { id: true, name: true } },
          subCategory: { select: { id: true, name: true } },
        },
      },
    },
  });

  const search = f.search.toLowerCase();

  return transfers
    .map((t) => {
      // Assumed format of the bill number. Match it to your transfer bill code.
      const billNumber = `TRF-${t.id.slice(-8).toUpperCase()}`;
      const date = t.createdAt.toISOString();

      return {
        id: t.id,
        source: "TRANSFER",
        receiptNumber: billNumber,
        amount: t.amountCollected ?? t.transferFee,
        paymentMode: t.paymentMode || "-",
        paymentType: "TRANSFER",
        status: "PAID",
        paidAt: date,
        createdAt: date,
        member: t.toMember,
        invoice: {
          id: "",
          invoiceNumber: billNumber,
          serviceName: t.subscription.serviceName,
          packageName: t.subscription.packageName,
          intent: "TRANSFER_FEE",
          totalTax: (t.cgstAmount ?? 0) + (t.sgstAmount ?? 0),
          subCategory: t.subscription.subCategory,
          salesRep: t.transferredBy,
        },
        branch: t.subscription.branch,
        transferBill: {
          id: t.id,
          reason: t.reason,
          remainingDays: t.remainingDays,
          feeSlabLabel: t.feeSlabLabel,
          baseTransferFee: t.baseTransferFee,
          cgstAmount: t.cgstAmount,
          sgstAmount: t.sgstAmount,
          transferFee: t.transferFee,
          createdAt: date,
          fromMember: t.fromMember,
          toMember: t.toMember,
        },
      };
    })
    .filter((row) => {
      if (row.amount <= 0) return false; // free transfers
      if (f.minAmount !== null && row.amount < f.minAmount) return false;
      if (f.maxAmount !== null && row.amount > f.maxAmount) return false;
      if (!search) return true;

      const { fromMember, toMember } = row.transferBill;

      return [
        row.receiptNumber,
        fromMember.name,
        fromMember.phone,
        toMember.name,
        toMember.phone,
      ].some((value) => value.toLowerCase().includes(search));
    });
}