// Run from the project root:  node apply-sessions.mjs "path/to/broadcasts/page.tsx"
// Nothing is written unless every edit finds its place.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const PAGE = process.argv[2];
if (!PAGE) throw new Error("Pass the path of the broadcasts page.tsx");
const SERVICE = "src/lib/tv/broadcast-service.ts";
const CONTRACTS = "src/lib/tv/contracts.ts";
const SERVER = "server.ts";

const files = {};
for (const f of [PAGE, SERVICE, CONTRACTS, SERVER]) files[f] = readFileSync(f, "utf8").replace(/\r\n/g, "\n");
if (files[SERVICE].includes("rollSessions")) throw new Error("Already applied.");

function edit(file, anchor, make) {
  const pattern = anchor.trim().split(/\s+/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  const found = files[file].match(new RegExp(pattern, "g"));
  if (!found || found.length !== 1) throw new Error(file + ": expected one match for: " + anchor);
  files[file] = files[file].replace(new RegExp(pattern), (m) => make(m));
}
const before = (f, a, code) => edit(f, a, (m) => code + "\n" + m);
const after = (f, a, code) => edit(f, a, (m) => m + "\n" + code);
const swap = (f, a, code) => edit(f, a, () => code);

// ---------------- Dashboard ----------------
after(PAGE, 'import { toDateKey } from "@/src/lib/tv/date-key";', String.raw`import { SessionTimings, loadSavedSessions, saveSessions } from "@/src/components/tv/session-timings";
import { sessionsProblem, type Session } from "@/src/lib/tv/sessions";`);
before(PAGE, "exercises: BroadcastExercise[];", "  sessions: Session[] | null;");
after(PAGE, "nextSession: string;", "  sessions: Session[];");
after(PAGE, 'nextSession: "",', "    sessions: [],");
after(PAGE, "nextSession: toLocalInput(broadcast.nextSessionStartsAt),", "    sessions: broadcast.sessions ?? [],");
swap(PAGE, "setDraft(blankDraft(dateKey));", "setDraft({ ...blankDraft(dateKey), sessions: loadSavedSessions(branchId) });");
swap(PAGE, 'window.confirm("Stop this broadcast on all TVs?")',
  'window.confirm(broadcast.sessions?.length ? "Stop all remaining sessions for this day?" : "Stop this broadcast on all TVs?")');
before(PAGE, "const selectedTvIds = Object.keys(draft.tvSelections);", String.raw`const timingProblem = sessionsProblem(draft.sessions);
    if (timingProblem) {
      setError(timingProblem);
      return;
    }
`);
swap(PAGE, "nextSessionStartsAt: fromLocalInput(draft.nextSession),", String.raw`sessions: draft.sessions.length ? draft.sessions : null,
      nextSessionStartsAt: draft.sessions.length ? null : fromLocalInput(draft.nextSession),`);
before(PAGE, "setSelectedDate(draft.dateKey);", "      saveSessions(branchId, draft.sessions);");
before(PAGE, '<Section title="Timer Settings">', String.raw`                  <Section title="Session timings">
                    <SessionTimings value={draft.sessions} onChange={(sessions) => patch({ sessions })} />
                  </Section>
`);
swap(PAGE, "value={draft.nextSession}", "value={draft.nextSession} disabled={draft.sessions.length > 0}");
before(PAGE, "The broadcast starts on its own at this exact time.",
  '                            {draft.sessions.length > 0 && <strong>Ignored while session timings are set. </strong>}');
before(PAGE, '<div className="mb-3 space-y-1.5">', String.raw`      {broadcast.sessions?.length ? (
        <p className="mb-3 text-[11px] text-zinc-500">
          Sessions: {broadcast.sessions.map((s) => s.start + " to " + s.stop).join(", ")}
        </p>
      ) : null}
`);

// ---------------- Input validation ----------------
files[CONTRACTS] = 'import { sessionsSchema } from "./sessions";\n' + files[CONTRACTS];
// Only the broadcast schema has this exact line (the schedule one also has .min()).
after(CONTRACTS, "exercises: z.array(exerciseInputSchema).max(MAX_EXERCISES),", "    sessions: sessionsSchema,");

// ---------------- Service ----------------
after(SERVICE, 'import { prewarmMosaics } from "./mosaic-service";', 'import { parseSessions, sessionWindow, type Session } from "./sessions";');
swap(SERVICE, "tvs: { tvDeviceId: string }[]; }): Promise<boolean> {", String.raw`tvs: { tvDeviceId: string }[];
  sessions?: unknown;
}): Promise<boolean> {
  if (parseSessions(broadcast.sessions).length > 0) {
    return true; // loops until the session's stop time
  }
`);
before(SERVICE, "function baseData(input: BroadcastInput) {", String.raw`function firstStart(sessions: Session[], dateKey: string): Date {
  const slot = sessionWindow(sessions, dateKey, Date.now());
  if (!slot) {
    throw new HttpError(400, "All session stop times are already past.");
  }
  return new Date(slot.startMs);
}
`);
swap(SERVICE, "nextSessionStartsAt: input.nextSessionStartsAt ? new Date(input.nextSessionStartsAt) : null,", String.raw`sessions: input.sessions?.length ? input.sessions : Prisma.DbNull,
    nextSessionStartsAt: input.sessions?.length
      ? firstStart(input.sessions, input.dateKey)
      : input.nextSessionStartsAt
      ? new Date(input.nextSessionStartsAt)
      : null,`);
after(SERVICE, "buildTvPlans(broadcast); // throws PlanError if unplayable", String.raw`
  const sessions = parseSessions(broadcast.sessions);
  const slot = sessionWindow(sessions, broadcast.dateKey, now);
  if (sessions.length > 0 && (!slot || now < slot.startMs - 10 * 60_000)) {
    throw new HttpError(409, "Start now works during a session or up to 10 minutes before it.");
  }`);
after(SERVICE, "startedAt: new Date(now),", "        ...(slot ? { nextSessionStartsAt: new Date(slot.startMs) } : {}),");
swap(SERVICE, "nextSessionStartsAt: { lte: new Date(now), gt: new Date(now - LATE_START_GRACE_MS), },", String.raw`OR: [
        { nextSessionStartsAt: { lte: new Date(now), gt: new Date(now - LATE_START_GRACE_MS) } },
        // A session still in progress is joined even after a long server restart.
        { sessions: { not: Prisma.DbNull }, nextSessionStartsAt: { lte: new Date(now) } },
      ],`);
files[SERVICE] += String.raw`
/**
 * Ends sessions whose stop time has passed: back to SCHEDULED for the next
 * one, or COMPLETED after the last. Returns those that were on a TV.
 */
export async function rollSessions(now: number = Date.now()): Promise<FullBroadcast[]> {
  const rows = await prisma.workoutBroadcast.findMany({
    where: { status: { in: ["SCHEDULED", "LIVE", "PAUSED"] }, sessions: { not: Prisma.DbNull } },
    select: { id: true, status: true, version: true, dateKey: true, sessions: true, nextSessionStartsAt: true },
  });
  const cleared: FullBroadcast[] = [];

  for (const row of rows) {
    if (!row.nextSessionStartsAt) continue;
    const sessions = parseSessions(row.sessions);
    const current = sessionWindow(sessions, row.dateKey, row.nextSessionStartsAt.getTime());
    if (current && now < current.stopMs) continue;

    const next = sessionWindow(sessions, row.dateKey, now);
    const result = await prisma.workoutBroadcast.updateMany({
      where: { id: row.id, status: row.status, version: row.version },
      data: {
        ...(next
          ? { status: "SCHEDULED", nextSessionStartsAt: new Date(next.startMs), startedAt: null, endedAt: null }
          : { status: "COMPLETED", endedAt: new Date(now) }),
        pausedAt: null,
        pausedTotalMs: 0,
        version: { increment: 1 },
      },
    });

    if (result.count > 0 && row.status !== "SCHEDULED") {
      cleared.push(await loadBroadcast(row.id));
    }
  }

  return cleared;
}
`;

// ---------------- Sweeper ----------------
swap(SERVER, "completeFinishedBroadcasts,", "completeFinishedBroadcasts,\n  rollSessions,");
before(SERVER, "const { started, replaced } = await startDueBroadcasts();", String.raw`for (const ended of await rollSessions()) {
          publishBroadcastClear(io, ended, "STOPPED");
        }
`);

// ---------------- New files ----------------
files["src/lib/tv/sessions.ts"] = String.raw`import { z } from "zod";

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
`;

files["src/components/tv/session-timings.tsx"] = String.raw`"use client";

import { Plus, Trash2 } from "lucide-react";

import type { Session } from "@/src/lib/tv/sessions";

const key = (branchId: string) => "tv-sessions:" + branchId;

export function loadSavedSessions(branchId: string): Session[] {
  try {
    const saved = JSON.parse(localStorage.getItem(key(branchId)) ?? "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

export function saveSessions(branchId: string, sessions: Session[]) {
  try {
    if (sessions.length) localStorage.setItem(key(branchId), JSON.stringify(sessions));
  } catch {
    /* storage blocked: nothing to remember */
  }
}

const input =
  "rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-lime-400";

export function SessionTimings({ value, onChange }: { value: Session[]; onChange: (next: Session[]) => void }) {
  const set = (index: number, changes: Partial<Session>) =>
    onChange(value.map((s, i) => (i === index ? { ...s, ...changes } : s)));

  return (
    <div className="space-y-2">
      {value.map((session, index) => (
        <div key={index} className="flex flex-wrap items-center gap-2">
          <span className="w-20 text-xs text-zinc-400">Session {index + 1}</span>
          {(["start", "stop"] as const).map((field) => (
            <label key={field} className="flex items-center gap-2 text-xs text-zinc-500">
              {field === "start" ? "Start" : "Stop"}
              <input
                type="time"
                style={{ colorScheme: "dark" }}
                value={session[field]}
                onChange={(e) => set(index, { [field]: e.target.value })}
                className={input}
              />
            </label>
          ))}
          <button
            type="button"
            aria-label={"Remove session " + (index + 1)}
            onClick={() => onChange(value.filter((_, i) => i !== index))}
            className="rounded-md p-2 text-zinc-500 hover:text-red-400"
          >
            <Trash2 size={14} />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => onChange([...value, { start: "", stop: "" }])}
        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 px-3 py-2 text-xs text-zinc-300 hover:border-lime-400/40"
      >
        <Plus size={14} /> Add session
      </button>
      <p className="text-[11px] text-zinc-600">
        Times are IST. The workout restarts at each start time and loops until that stop time.
      </p>
    </div>
  );
}
`;

for (const f of ["src/lib/tv/sessions.ts", "src/components/tv/session-timings.tsx"])
  if (existsSync(f)) throw new Error(f + " already exists.");
for (const [path, content] of Object.entries(files)) writeFileSync(path, content);
console.log("Done. Updated:\n" + Object.keys(files).join("\n"));