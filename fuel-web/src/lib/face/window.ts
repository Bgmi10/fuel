export const OPENS_BEFORE_MIN = 10;
export const CLOSES_AFTER_MIN = 10; // after the session START

const TZ = "Asia/Kolkata";

export const dateKey = (date: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);

export const dayRange = (now: Date) => {
  const start = new Date(`${dateKey(now)}T00:00:00+05:30`);
  return { gte: start, lt: new Date(start.getTime() + 24 * 60 * 60 * 1000) };
};

export const clock = (date: Date) =>
  new Intl.DateTimeFormat("en-IN", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(date);

/** "18:00" or "18:00:00" on the booking's day, in India time. Same format the QR scanner expects. */
export function sessionStart(bookingDate: Date, time: string): Date | null {
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(time.trim());
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null;
  return new Date(`${dateKey(bookingDate)}T${match[1].padStart(2, "0")}:${match[2]}:00+05:30`);
}

type Booking = { bookingDate: Date; status: string; checkedInAt: Date | null; slot: { startTime: string } };

export type Pick<T> =
  | { ok: true; booking: T; start: Date }
  | { ok: false; reason: string; message: string };

/** Which of today's bookings does this scan belong to? */
export function pickBooking<T extends Booking>(bookings: T[], now: Date): Pick<T> {
  const deny = (reason: string, message: string) => ({ ok: false as const, reason, message });
  const list = bookings.flatMap((booking) => {
    const start = sessionStart(booking.bookingDate, booking.slot.startTime);
    if (!start || booking.status === "CANCELLED") return [];
    const from = new Date(start.getTime() - OPENS_BEFORE_MIN * 60_000);
    const until = new Date(start.getTime() + CLOSES_AFTER_MIN * 60_000);
    return [{ booking, start, from, until, used: booking.status === "ATTENDED" || !!booking.checkedInAt }];
  });
  if (list.length === 0) return deny("NO_BOOKING", "No session booked for today.");

  const open = list.filter((i) => now >= i.from && now <= i.until);
  const distance = (d: Date) => Math.abs(d.getTime() - now.getTime());
  const unused = open.filter((i) => !i.used).sort((a, b) => distance(a.start) - distance(b.start))[0];
  if (unused) return { ok: true, booking: unused.booking, start: unused.start };
  if (open.length) return deny("ALREADY_CHECKED_IN", "Already checked in for this session.");

  const next = list.filter((i) => now < i.from).sort((a, b) => a.start.getTime() - b.start.getTime())[0];
  if (next) {
    return deny("SESSION_NOT_OPEN", `Too early. Check-in for the ${clock(next.start)} session opens at ${clock(next.from)}.`);
  }
  return deny("SESSION_PASS_EXPIRED", "The check-in window for today's session has closed.");
}
