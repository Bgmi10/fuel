
import axios from "axios";
import { sendEmail } from "@/src/lib/services/email";
import { prisma } from "@/prisma";
import { NextRequest, NextResponse } from "next/server";

// =========================================================
// ANDROID APP STORE REVIEW CONFIGURATION
// =========================================================

const REVIEW_PHONE_NUMBER = "8888888888";

// =========================================================
// FAST2SMS DLT SMS HELPER
// =========================================================

async function sendOtpSms(
  phone: string,
  otp: string
): Promise<boolean> {
  try {
    const apiKey = process.env.FAST2SMS_API_KEY;
    const senderId = process.env.FAST2SMS_SENDER_ID;
    const messageId = process.env.FAST2SMS_DLT_MESSAGE_ID;

    if (!apiKey || !senderId || !messageId) {
      throw new Error(
        "FAST2SMS configuration is missing"
      );
    }

    const response = await axios.get(
      "https://www.fast2sms.com/dev/bulkV2",
      {
        headers: {
          authorization: apiKey,
        },
        params: {
          route: "dlt",
          sender_id: senderId,
          message: messageId,
          variables_values: otp,
          flash: 0,
          numbers: phone,
        },
        timeout: 10000,
      }
    );

    if (response.data?.return !== true) {
      console.error("FAST2SMS ERROR:", response.data);
      return false;
    }

    return true;
  } catch (error: any) {
    console.error(
      "SMS OTP ERROR:",
      error.response?.data || error.message
    );

    return false;
  }
}

// =========================================================
// EMAIL OTP HELPER
// =========================================================

async function sendOtpEmail(
  email: string,
  name: string,
  otp: string
): Promise<boolean> {
  try {
    await sendEmail({
      to: email.trim().toLowerCase(),
      templateId: 2,
      name,
      params: {
        otp,
        name,
      },
    });

    return true;
  } catch (error) {
    console.error("EMAIL OTP ERROR:", error);
    return false;
  }
}

// =========================================================
// SEND OTP API
// =========================================================

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();

    const { type, value } = body;

    // =====================================================
    // VALIDATION
    // =====================================================

    if (!type || !value) {
      return NextResponse.json(
        {
          success: false,
          message: "Type and value are required",
        },
        { status: 400 }
      );
    }

    if (type !== "PHONE" && type !== "EMAIL") {
      return NextResponse.json(
        {
          success: false,
          message: "Invalid type",
        },
        { status: 400 }
      );
    }

    if (typeof value !== "string") {
      return NextResponse.json(
        {
          success: false,
          message: "Invalid value",
        },
        { status: 400 }
      );
    }

    const normalizedValue =
      value.trim().toLowerCase();

    if (!normalizedValue) {
      return NextResponse.json(
        {
          success: false,
          message: "Invalid value",
        },
        { status: 400 }
      );
    }

    // =====================================================
    // FIND MEMBER
    // =====================================================

    let member = null;

    if (type === "PHONE") {
      const cleanPhone = normalizedValue.replace(
        /\D/g,
        ""
      );

      if (!cleanPhone) {
        return NextResponse.json(
          {
            success: false,
            message: "Invalid phone number",
          },
          { status: 400 }
        );
      }

      const phone =
        cleanPhone.length > 10
          ? cleanPhone.slice(-10)
          : cleanPhone;

      member = await prisma.member.findUnique({
        where: {
          phone,
        },
      });
    } else {
      member = await prisma.member.findUnique({
        where: {
          email: normalizedValue,
        },
      });
    }

    if (!member) {
      return NextResponse.json(
        {
          success: false,
          message: "Member not found",
        },
        { status: 404 }
      );
    }

    // =====================================================
    // ANDROID APP STORE REVIEW ACCOUNT BYPASS
    // IMPORTANT:
    // No OTP generation.
    // No database update.
    // No SMS or email.
    // =====================================================

    if (type === "PHONE") {
      const cleanPhone = String(
        member.phone ?? ""
      ).replace(/\D/g, "");

      const memberPhone = cleanPhone.slice(-10);

      if (memberPhone === REVIEW_PHONE_NUMBER) {
        console.log("Android review account bypass");

        return NextResponse.json({
          success: true,
          message: "Review account verified successfully",
          reviewBypass: true,
          redirect: true,
          redirectTo: "/dashboard",
          channels: {
            sms: false,
            email: false,
          },
        });
      }
    }

    // =====================================================
    // GENERATE OTP
    // =====================================================

    const otp = Math.floor(
      100000 + Math.random() * 900000
    ).toString();

    const otpExpiresAt = new Date(
      Date.now() + 5 * 60 * 1000
    );

    // =====================================================
    // STORE OTP
    // =====================================================

    await prisma.member.update({
      where: {
        id: member.id,
      },
      data: {
        otpCode: otp,
        otpExpiresAt,
      },
    });

    // =====================================================
    // SEND OTP ON BOTH CHANNELS
    // =====================================================

    const memberPhone = member.phone
      ? String(member.phone)
          .replace(/\D/g, "")
          .slice(-10)
      : "";

    const [smsSent, emailSent] = await Promise.all([
      memberPhone.length === 10
        ? sendOtpSms(memberPhone, otp)
        : Promise.resolve(false),

      member.email
        ? sendOtpEmail(
            member.email,
            member.name,
            otp
          )
        : Promise.resolve(false),
    ]);

    // =====================================================
    // CHECK DELIVERY STATUS
    // =====================================================

    if (!smsSent && !emailSent) {
      return NextResponse.json(
        {
          success: false,
          message: "Failed to send OTP",
          reviewBypass: false,
          channels: {
            sms: false,
            email: false,
          },
        },
        { status: 500 }
      );
    }

    // =====================================================
    // SUCCESS RESPONSE
    // =====================================================

    return NextResponse.json({
      success: true,
      message: "OTP sent successfully",
      reviewBypass: false,
      redirect: false,
      channels: {
        sms: smsSent,
        email: emailSent,
      },
    });

  } catch (error) {
    console.error(
      "SEND OTP ROUTE ERROR:",
      error
    );

    return NextResponse.json(
      {
        success: false,
        message: "Something went wrong",
      },
      { status: 500 }
    );
  }
}
