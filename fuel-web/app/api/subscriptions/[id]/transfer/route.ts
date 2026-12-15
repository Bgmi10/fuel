// app/api/subscriptions/[id]/transfer/route.ts
//
// Manual transfers (CASH / UPI / CARD).
// The transfer itself lives in executeMembershipTransfer so Razorpay
// uses the exact same logic.
//
// The fee can be overridden by staff (body.transferFee). When it differs
// from the configured slab quote, the override is validated here and
// passed down to executeMembershipTransfer as `feeOverridePaise`.

import { getUserFromRequest } from "@/app/utils/auth";
import {
  TransferError,
  allowedTransferRoles,
  executeMembershipTransfer,
  toPaise,
} from "@/app/utils/membership-transfer";
import { calculateMembershipTransferQuote } from "@/src/lib/membership-transfer-fee";
import { prisma } from "@/prisma";
import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";

// Roles allowed to change the fee away from the configured slab value.
// Adjust these to match the role names used in your app.
const feeOverrideRoles = new Set(["ADMIN", "MANAGER", "OWNER"]);

type RequestBody = {
  toMemberId?: string;
  paymentMode?: string;
  /** RUPEES, GST-inclusive total. Optional: falls back to the slab quote. */
  transferFee?: number | string | null;
  /** RUPEES, as entered in the transfer modal. Converted to paise below. */
  paidAmount?: number;
  notes?: string;
  reason?: string;
};

type RouteContext = {
  params: Promise<{
    id: string;
  }>;
};

/**
 * Returns the override in paise, or null when none was sent.
 * Throws on anything that is not a positive, finite amount.
 */
function parseFeeOverridePaise(value: unknown): number | null {
  if (value === undefined || value === null || value === "") {
    return null;
  }

  const rupees = Number(value);

  if (!Number.isFinite(rupees) || rupees <= 0) {
    throw new TransferError("Transfer fee must be greater than zero.");
  }

  return toPaise(rupees);
}

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const { id: subscriptionId } = await context.params;

    const user = await getUserFromRequest(request);

    if (!user?.id) {
      throw new TransferError(
        "You must be logged in to transfer a membership.",
        401
      );
    }

    if (user.role && !allowedTransferRoles.has(user.role)) {
      throw new TransferError(
        "You do not have permission to transfer memberships.",
        403
      );
    }

    if (!subscriptionId) {
      throw new TransferError("Subscription ID is required.");
    }

    const body = (await request.json()) as RequestBody;

    const toMemberId = body.toMemberId?.trim();

    const reason = body.reason?.trim();

    if (!toMemberId) {
      throw new TransferError("Please select the receiving member.");
    }

    if (!reason) {
      throw new TransferError("Please enter the reason for the transfer.");
    }

    // Amount collected: rupees from the modal -> paise for the DB.
    const amountCollectedPaise =
      typeof body.paidAmount === "number" &&
      Number.isFinite(body.paidAmount) &&
      body.paidAmount >= 0
        ? toPaise(body.paidAmount)
        : null;

    // ---------------------------------------------------------
    // FEE OVERRIDE
    // Compare the entered fee with the configured slab quote.
    // Only a fee that actually differs is treated as an override.
    // ---------------------------------------------------------

    const requestedFeePaise = parseFeeOverridePaise(body.transferFee);

    let feeOverridePaise: number | null = null;
    let originalFeePaise: number | null = null;

    if (requestedFeePaise !== null) {
      let quote;

      try {
        quote = await prisma.$transaction((tx) =>
          calculateMembershipTransferQuote(subscriptionId, tx)
        );
      } catch (error) {
        throw new TransferError(
          error instanceof Error
            ? error.message
            : "Unable to calculate the membership transfer fee."
        );
      }

      originalFeePaise = toPaise(quote.transferFee);

      if (requestedFeePaise !== originalFeePaise) {
        if (user.role && !feeOverrideRoles.has(user.role)) {
          throw new TransferError(
            "You do not have permission to change the transfer fee.",
            403
          );
        }

        feeOverridePaise = requestedFeePaise;
      }
    }

    // The collected amount must cover the fee that will actually be
    // charged (override if present, otherwise the slab quote which
    // executeMembershipTransfer calculates itself).
    if (
      feeOverridePaise !== null &&
      (amountCollectedPaise === null || amountCollectedPaise < feeOverridePaise)
    ) {
      throw new TransferError(
        "The complete transfer fee must be paid before transfer."
      );
    }

    const result = await prisma.$transaction(
      (tx) =>
        executeMembershipTransfer(tx, {
          subscriptionId,
          toMemberId,
          reason,
          notes: body.notes,
          paymentMode: body.paymentMode,
          amountCollectedPaise,
          transferredById: user.id,

          // null -> use the slab quote (previous behaviour)
          feeOverridePaise,
          originalFeePaise,
        }),
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,

        timeout: 20_000,
      }
    );

    return NextResponse.json({
      success: true,
      message: "Membership transferred successfully.",
      data: result,
    });
  } catch (error) {
    console.error("Membership transfer failed:", error);

    if (error instanceof TransferError) {
      return NextResponse.json(
        {
          success: false,
          message: error.message,
        },
        {
          status: error.status,
        }
      );
    }

    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2034"
    ) {
      return NextResponse.json(
        {
          success: false,
          message:
            "The membership was changed by another request. Please refresh and try again.",
        },
        {
          status: 409,
        }
      );
    }

    return NextResponse.json(
      {
        success: false,
        message:
          "Unable to transfer the membership. No records were changed.",
      },
      {
        status: 500,
      }
    );
  }
}