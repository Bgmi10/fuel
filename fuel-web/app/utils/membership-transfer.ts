// app/utils/membership-transfer.ts
//
// Single source of truth for HOW a membership is transferred.
// Used by:
//   1. POST /api/subscriptions/[id]/transfer        (cash / UPI / card)
//   2. Razorpay webhook (payment.captured, TRANSFER) (Razorpay)
//
// Money convention (same as before):
//   - quote amounts are in RUPEES
//   - the database stores PAISE, converted once with toPaise()

import { Prisma } from "@prisma/client";
import { calculateMembershipTransferQuote } from "@/src/lib/membership-transfer-fee";

export class TransferError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "TransferError";
    this.status = status;
  }
}

export const allowedTransferRoles = new Set(["ADMIN", "MANAGER", "STAFF"]);

/**
 * Roles allowed to change the transfer fee away from the configured
 * slab value. Used by both transfer routes.
 */
export const feeOverrideRoles = new Set(["ADMIN", "MANAGER"]);

/**
 * The quote and the modal work in RUPEES. The database stores
 * money in PAISE, so convert once, right before saving.
 */
export const toPaise = (rupees: number | null | undefined) =>
  Math.round(Number(rupees ?? 0) * 100);

export type MembershipTransferQuote = Awaited<
  ReturnType<typeof calculateMembershipTransferQuote>
>;

/**
 * Returns a copy of the quote where the GST-inclusive total is the
 * staff-entered fee. Base, CGST and SGST are re-derived from the
 * configured tax rates so base + cgst + sgst === total exactly.
 *
 * Input is PAISE, output amounts are RUPEES (quote convention).
 * Slab details (remainingDays, slab, percentages) are kept as-is.
 */
export function applyFeeOverrideToQuote(
  quote: MembershipTransferQuote,
  overridePaise: number
): MembershipTransferQuote {
  const cgstRate = Number(quote.cgstPercentage) || 0;
  const sgstRate = Number(quote.sgstPercentage) || 0;

  const totalPaise = overridePaise;

  const basePaise = Math.round(totalPaise / (1 + (cgstRate + sgstRate) / 100));

  const cgstPaise = Math.round((basePaise * cgstRate) / 100);

  const sgstPaise = totalPaise - basePaise - cgstPaise;

  return {
    ...quote,
    baseTransferFee: basePaise / 100,
    cgstAmount: cgstPaise / 100,
    sgstAmount: sgstPaise / 100,
    transferFee: totalPaise / 100,
  };
}

export type ExecuteMembershipTransferArgs = {
  subscriptionId: string;
  toMemberId: string;
  reason: string;
  notes?: string | null;
  paymentMode?: string | null;

  /** PAISE. null when the caller did not provide an amount. */
  amountCollectedPaise: number | null;

  transferredById: string;

  /**
   * Manual flow: omit. The fee is calculated here, inside the
   * transaction, exactly like before.
   *
   * Razorpay flow: pass the quote that was snapshotted when the
   * order was created, so the MembershipTransfer record matches
   * the amount the customer actually paid (the slab can change
   * with the number of remaining days between order and payment).
   *
   * If the fee was overridden, that snapshot already contains the
   * overridden amounts (transfer-order stores them in metadata.quote),
   * so the webhook does NOT need to pass feeOverridePaise.
   */
  quote?: MembershipTransferQuote;

  /**
   * Manual flow: GST-inclusive fee entered by staff, in PAISE.
   * null / undefined -> use the slab quote.
   * The caller is responsible for the permission check.
   */
  feeOverridePaise?: number | null;

  /**
   * PAISE. The configured slab fee at the time of the override,
   * recorded in the notes for the audit trail.
   */
  originalFeePaise?: number | null;

  /** Razorpay flow: the TRANSFER_FEE invoice that holds this payment. */
  transferInvoiceId?: string | null;
};

export async function executeMembershipTransfer(
  tx: Prisma.TransactionClient,
  args: ExecuteMembershipTransferArgs
) {
  const {
    subscriptionId,
    toMemberId,
    reason,
    transferredById,
    amountCollectedPaise,
  } = args;

  const subscription = await tx.subscription.findUnique({
    where: {
      id: subscriptionId,
    },

    select: {
      id: true,
      memberId: true,
      status: true,
      invoiceId: true,

      member: {
        select: {
          id: true,
          name: true,
          phone: true,
          email: true,
        },
      },
    },
  });

  if (!subscription) {
    throw new TransferError("Subscription was not found.", 404);
  }

  if (subscription.status !== "ACTIVE" && subscription.status !== "FROZEN") {
    throw new TransferError(
      "Only active or frozen memberships can be transferred."
    );
  }

  if (subscription.memberId === toMemberId) {
    throw new TransferError(
      "The membership already belongs to the selected member."
    );
  }

  const receivingMember = await tx.member.findUnique({
    where: {
      id: toMemberId,
    },

    select: {
      id: true,
      name: true,
      phone: true,
      email: true,
      status: true,
    },
  });

  if (!receivingMember) {
    throw new TransferError("The receiving member was not found.", 404);
  }

  if (receivingMember.status !== "ACTIVE") {
    throw new TransferError("A blocked member cannot receive a membership.");
  }

  /*
   * Calculate the fee using the subscription
   * and central settings inside this transaction.
   *
   * The slab fee is always calculated here. The only fee that can
   * come from the frontend is feeOverridePaise, and the route has
   * already checked the caller's permission for it.
   * (quote amounts are in RUPEES)
   */
  let quote: MembershipTransferQuote;

  if (args.quote) {
    quote = args.quote;
  } else {
    try {
      quote = await calculateMembershipTransferQuote(subscriptionId, tx);
    } catch (error) {
      throw new TransferError(
        error instanceof Error
          ? error.message
          : "Unable to calculate the membership transfer fee."
      );
    }
  }

  // Staff-entered fee (manual flow). Replaces the slab amounts but keeps
  // the slab details so the record still shows which slab applied.
  const feeOverridePaise = args.feeOverridePaise ?? null;

  const slabFeePaise = toPaise(quote.transferFee);

  const isFeeOverridden =
    feeOverridePaise !== null && feeOverridePaise !== slabFeePaise;

  if (feeOverridePaise !== null) {
    if (!Number.isFinite(feeOverridePaise) || feeOverridePaise <= 0) {
      throw new TransferError("Transfer fee must be greater than zero.");
    }

    if (isFeeOverridden) {
      quote = applyFeeOverrideToQuote(quote, feeOverridePaise);
    }
  }

  // Manual flow: the amount collected must cover the fee that is
  // actually being charged. (Razorpay flow passes args.quote and is
  // verified by the webhook against the captured amount instead.)
  if (
    !args.quote &&
    amountCollectedPaise !== null &&
    amountCollectedPaise < toPaise(quote.transferFee)
  ) {
    throw new TransferError(
      "The complete transfer fee must be paid before transfer."
    );
  }

  // Audit note, appended to the user's own note.
  const auditNote = isFeeOverridden
    ? `Transfer fee overridden: slab fee ₹${(
        (args.originalFeePaise ?? slabFeePaise) / 100
      ).toFixed(2)} -> charged ₹${(toPaise(quote.transferFee) / 100).toFixed(2)}.`
    : null;

  const transferNotes =
    [args.notes?.trim(), auditNote].filter(Boolean).join("\n") || null;

  const fromMemberId = subscription.memberId;

  /*
   * Update only if the subscription still
   * belongs to the same member.
   *
   * This prevents concurrent transfers.
   */
  const subscriptionUpdate = await tx.subscription.updateMany({
    where: {
      id: subscriptionId,
      memberId: fromMemberId,

      status: {
        in: ["ACTIVE", "FROZEN"],
      },
    },

    data: {
      memberId: receivingMember.id,
    },
  });

  if (subscriptionUpdate.count !== 1) {
    throw new TransferError(
      "This membership was already changed by another admin. Please refresh and try again.",
      409
    );
  }

  /*
   * Transfer the original invoice and
   * payment ownership.
   */
  if (subscription.invoiceId) {
    await tx.invoice.update({
      where: {
        id: subscription.invoiceId,
      },

      data: {
        memberId: receivingMember.id,

        memberName: receivingMember.name,

        memberPhone: receivingMember.phone,

        memberEmail: receivingMember.email,
      },
    });

    await tx.payment.updateMany({
      where: {
        invoiceId: subscription.invoiceId,
      },

      data: {
        memberId: receivingMember.id,
      },
    });
  }

  /*
   * MembershipTransfer.toSubscriptionId is UNIQUE and powers
   * Subscription.incomingTransfer.
   *
   * If this membership was transferred before (A -> B, now
   * B -> C), release the old link first so only the LATEST
   * transfer is the "incoming" one.
   */
  await tx.membershipTransfer.updateMany({
    where: {
      toSubscriptionId: subscriptionId,
    },

    data: {
      toSubscriptionId: null,
    },
  });

  /*
   * Store the complete transfer-fee snapshot, in PAISE.
   *
   * Future changes to central settings will not
   * affect this historical transfer record.
   */
  const transfer = await tx.membershipTransfer.create({
    data: {
      subscriptionId,

      fromMemberId,

      amountCollected: amountCollectedPaise,
      notes: transferNotes,
      paymentMode: args.paymentMode || null,

      toMemberId: receivingMember.id,

      toSubscriptionId: subscriptionId,

      // Razorpay flow links the fee invoice. Manual flow leaves it null.
      transferInvoiceId: args.transferInvoiceId ?? null,

      reason,

      remainingDays: quote.remainingDays,

      feeSlabId: quote.slab.id,

      feeSlabLabel: quote.slab.label,

      feeSlabMinDays: quote.slab.minDays,

      feeSlabMaxDays: quote.slab.maxDays,

      // ---- money: rupees -> paise ----
      baseTransferFee: toPaise(quote.baseTransferFee),

      cgstAmount: toPaise(quote.cgstAmount),

      sgstAmount: toPaise(quote.sgstAmount),

      transferFee: toPaise(quote.transferFee),

      // percentages are NOT money, store as-is
      cgstPercentage: quote.cgstPercentage,

      sgstPercentage: quote.sgstPercentage,

      transferredById,
    },
  });

  return {
    transferId: transfer.id,

    subscriptionId,

    fromMember: {
      id: subscription.member.id,
      name: subscription.member.name,
      phone: subscription.member.phone,
    },

    toMember: {
      id: receivingMember.id,
      name: receivingMember.name,
      phone: receivingMember.phone,
    },

    reason,

    // Response keeps the quote's RUPEE values, so the
    // transfer modal that reads it keeps working.
    fee: {
      remainingDays: quote.remainingDays,

      slab: quote.slab,

      baseTransferFee: quote.baseTransferFee,

      cgstPercentage: quote.cgstPercentage,

      sgstPercentage: quote.sgstPercentage,

      cgstAmount: quote.cgstAmount,

      sgstAmount: quote.sgstAmount,

      transferFee: quote.transferFee,

      overridden: isFeeOverridden,
    },
  };
}