import { z } from "zod";

/** Gym-local (IST) times, "HH:mm". */
export type Session = { start: string; stop: string };

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function sessionsProblem(sessions: Session[]): string | null {
  for (let i = 0; i < sessions.length; i++) {
    const { start, stop } = sessions[i];
    const label = "Session " + (i + 1);
    if (!TIME.test(start) || !TIME.test(stop)) return label + " needs a start and a stop time.";
    if (stop <= start) return label + " must stop after it starts.";
    if (i > 0 && start < sessions[i - 1].stop) return label + " overlaps the one before. List them in time order.";
  }
  return null;
}

export const sessionsSchema = z
  .array(z.object({ start: z.string(), stop: z.string() }))
  .max(24)
  .superRefine((sessions, ctx) => {
    const message = sessionsProblem(sessions);
    if (message) ctx.addIssue({ code: "custom", message });
  })
  .nullable()
  .optional();

export function parseSessions(value: unknown): Session[] {
  return Array.isArray(value) ? (value as Session[]) : [];
}

/** The session running at the given instant, otherwise the next one. */
export function sessionWindow(sessions: Session[], dateKey: string, at: number) {
  const ms = (time: string) => Date.parse(dateKey + "T" + time + ":00+05:30");
  const found = sessions.find((s) => ms(s.stop) > at);
  return found ? { startMs: ms(found.start), stopMs: ms(found.stop) } : null;
}
