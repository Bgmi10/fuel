
import {
  createMemberToken,
  setMemberAuthCookie,
} from "@/app/utils/memberAuth";

import { prisma } from "@/prisma";
import { NextRequest, NextResponse } from "next/server";

// ==========================================
// REVIEW ACCOUNT CONFIGURATION
// ==========================================

const REVIEW_PHONE_NUMBER = "8888888888";
const REVIEW_STATIC_OTP = "123456";

// ==========================================
// VERIFY OTP API
// ==========================================

export const POST = async (req: NextRequest) => {
  try {
    const { otp, email, phone } = await req.json();

    // ==========================================
    // VALIDATION
    // ==========================================

    if (!otp || (!email && !phone)) {
      return NextResponse.json(
        {
          success: false,
          message: "OTP and email or phone are required",
        },
        { status: 400 }
      );
    }

    // ==========================================
    // FIND MEMBER
    // ==========================================

    const normalizedEmail =
      typeof email === "string"
        ? email.trim().toLowerCase()
        : undefined;

    const cleanPhone =
      typeof phone === "string"
        ? phone.replace(/\D/g, "").slice(-10)
        : undefined;

    const member = await prisma.member.findFirst({
      where: {
        OR: [
          ...(normalizedEmail
            ? [{ email: normalizedEmail }]
            : []),

          ...(cleanPhone
            ? [{ phone: cleanPhone }]
            : []),
        ],
      },
    });

    if (!member) {
      return NextResponse.json(
        {
          success: false,
          message: "Member not found",
        },
        { status: 404 }
      );
    }

    // ==========================================
    // REVIEW ACCOUNT CHECK
    // ==========================================

    const memberPhone = String(
      member.phone ?? ""
    )
      .replace(/\D/g, "")
      .slice(-10);

    const isReviewAccount =
      memberPhone === REVIEW_PHONE_NUMBER;

    // ==========================================
    // VERIFY OTP
    // ==========================================

    if (isReviewAccount) {
      // Static OTP verification.
      // No database OTP or expiry required.

      if (
        !REVIEW_STATIC_OTP ||
        String(otp) !== REVIEW_STATIC_OTP
      ) {
        return NextResponse.json(
          {
            success: false,
            message: "Invalid OTP",
          },
          { status: 400 }
        );
      }

      console.log("Review account verified successfully");

    } else {
      // Normal member OTP verification.

      if (
        !member.otpCode ||
        String(otp) !== String(member.otpCode)
      ) {
        return NextResponse.json(
          {
            success: false,
            message: "Invalid OTP",
          },
          { status: 400 }
        );
      }

      // OTP expiry check.

      if (
        !member.otpExpiresAt ||
        new Date(member.otpExpiresAt) < new Date()
      ) {
        return NextResponse.json(
          {
            success: false,
            message: "OTP expired",
          },
          { status: 400 }
        );
      }

      // Clear OTP after successful verification.

      await prisma.member.update({
        where: {
          id: member.id,
        },
        data: {
          otpCode: null,
          otpExpiresAt: null,
        },
      });
    }

    // ==========================================
    // CREATE AUTH TOKEN
    // ==========================================

    const token = await createMemberToken({
      id: member.id,
      email: member.email,
      phone: member.phone,
      name: member.name,
    });

    // ==========================================
    // SET AUTH COOKIE
    // ==========================================

    await setMemberAuthCookie(token);

    // ==========================================
    // PROFILE COMPLETION CHECK
    // ==========================================

    const profileFilled = Boolean(
      member.dob &&
      member.gender &&
      member.emergencyContact &&
      member.profileImage &&
      member.address
    );

    // ==========================================
    // SUCCESS RESPONSE
    // ==========================================

    return NextResponse.json({
      success: true,
      message: "Login successful",
      reviewBypass: isReviewAccount,
      member,
      token,
      profileFilled,
    });

  } catch (error) {
    console.error("VERIFY OTP ERROR:", error);

    return NextResponse.json(
      {
        success: false,
        message: "Something went wrong",
      },
      { status: 500 }
    );
  }
};
