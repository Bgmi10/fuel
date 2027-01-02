import type { PrismaClient } from "@prisma/client";
import { clock, dateKey, dayRange, pickBooking } from "./window";

class Denied extends Error {
  constructor(public reason: string, message: string) {
    super(message);
  }
}

/** Same rules as /api/slot/scanner, starting from a member instead of a booking id. */
export async function checkInMember(
  db: PrismaClient,
  memberId: string,
  branchId: string | null, // the scanner's branch; null = any branch
  now = new Date(),
) {
  const member = await db.member.findUnique({
    where: { id: memberId },
    select: { name: true, phone: true, profileImage: true, status: true },
  });
  if (!member) return { allowed: false as const, reason: "NOT_FOUND", message: "Member not found." };

  const person = { name: member.name, phone: member.phone, profileImage: member.profileImage };
  const deny = (reason: string, message: string) => ({ allowed: false as const, reason, message, member: person });
  if (member.status === "BLOCKED") return deny("BLOCKED", "Member account is blocked.");

  try {
    return await db.$transaction(async (tx) => {
      const bookings = await tx.slotBooking.findMany({
        where: { memberId, bookingDate: dayRange(now), ...(branchId ? { branchId } : {}) },
        include: { slot: true, package: true, subscription: true },
      });
      const picked = pickBooking(bookings, now);
      if (!picked.ok) return deny(picked.reason, picked.message);

      const { booking } = picked;
      const sub = booking.subscription;

      if (sub.status !== "ACTIVE") {
        throw new Denied("SUBSCRIPTION_INACTIVE", sub.status === "FROZEN" ? "Membership is currently frozen." : "Membership is not active.");
      }
      if (sub.startDate > now) throw new Denied("SUBSCRIPTION_NOT_STARTED", "Membership has not started yet.");
      if (sub.endDate < now) throw new Denied("SUBSCRIPTION_EXPIRED", "Membership has expired.");
      if (booking.memberId !== sub.memberId) throw new Denied("MEMBER_MISMATCH", "Booking does not belong to this membership.");
      if (booking.branchId !== sub.branchId) throw new Denied("BRANCH_MISMATCH", "Booking is not valid for this branch.");
      if (booking.packageId !== sub.packageId) throw new Denied("PACKAGE_MISMATCH", "Booking package does not match the membership.");
      if (booking.slot.serviceId !== booking.package.serviceId) {
        throw new Denied("SERVICE_MISMATCH", "This membership cannot be used for the selected session.");
      }

      const sessionBased = sub.usageType === "SESSION_BASED";
      if (sessionBased && (sub.remainingSessions ?? 0) <= 0) {
        throw new Denied("NO_SESSIONS_REMAINING", "No sessions remaining in this membership.");
      }

      // Atomic claim: also protects against the QR scanner using the same booking.
      const claim = await tx.slotBooking.updateMany({
        where: { id: booking.id, status: "BOOKED", checkedInAt: null },
        data: { status: "ATTENDED", checkedInAt: now },
      });
      if (claim.count === 0) throw new Denied("ALREADY_CHECKED_IN", "Already checked in for this session.");

      if (sessionBased) {
        const deducted = await tx.subscription.updateMany({
          where: { id: sub.id, status: "ACTIVE", remainingSessions: { gt: 0 } },
          data: { remainingSessions: { decrement: 1 } },
        });
        // Throwing rolls back the claim as well
        if (deducted.count === 0) throw new Denied("NO_SESSIONS_REMAINING", "No sessions remaining in this membership.");
      }

      await tx.memberAttendance.create({
        data: {
          memberId,
          branchId: booking.branchId,
          subscriptionId: booking.subscriptionId,
          slotBookingId: booking.id,
          slotId: booking.slotId,
          checkInAt: now,
          dateKey: dateKey(now),
          sessionDeducted: sessionBased,
        },
      });

      return {
        allowed: true as const,
        message: sessionBased ? "Checked in. One session deducted." : "Checked in.",
        member: person,
        session: {
          name: booking.slot.name,
          startsAt: clock(picked.start),
          remainingSessions: sessionBased ? (sub.remainingSessions as number) - 1 : null,
        },
      };
    });
  } catch (error) {
    if (error instanceof Denied) return deny(error.reason, error.message);
    if ((error as { code?: string }).code === "P2002") return deny("ALREADY_CHECKED_IN", "Already checked in for this session.");
    throw error;
  }
}
