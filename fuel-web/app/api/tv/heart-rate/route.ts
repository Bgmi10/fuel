// GET /api/tv/heart-rate?mode=live|summary  (TV token required)
import { NextRequest } from "next/server";

import { prisma } from "@/prisma";
import { toDateKey } from "@/src/lib/tv/date-key";
import { handleError, ok } from "@/src/lib/tv/http";
import { parseSessions } from "@/src/lib/tv/sessions";
import { authenticateTvRequest } from "@/src/lib/tv/tv-service";

const LIVE_MS = 20_000;
const AFTER_LAST_SESSION_MS = 30 * 60_000;
const firstName = (name: string) => name.trim().split(/\s+/)[0];

// Same thresholds as the member app (src/workout/zones.ts).
const zoneOf = (bpm: number, maxHr: number) => {
  const p = bpm / maxHr;
  return p < 0.6 ? 1 : p < 0.7 ? 2 : p < 0.8 ? 3 : p < 0.9 ? 4 : 5;
};

async function live(branchId: string) {
  const sessions = await prisma.heartRateSession.findMany({
    where: { branchId, endedAt: null, lastActivityAt: { gt: new Date(Date.now() - LIVE_MS) } },
    include: {
      member: { select: { name: true } },
      samples: { orderBy: { ts: "desc" }, take: 1 },
    },
  });

  const rows = sessions.flatMap((s) => {
    const sample = s.samples[0];
    if (!sample) return [];
    const maxHr = s.maxHrUsed ?? 190;
    return [{ name: firstName(s.member.name), bpm: sample.bpm, zone: zoneOf(sample.bpm, maxHr), effort: sample.bpm / maxHr }];
  });

  return { label: "Live heart rate", rows: rows.sort((a, b) => b.effort - a.effort) };
}

/** The most recently finished session on this TV, if we are still in its break. */
async function lastWindow(tvDeviceId: string, now: number) {
  const dateKey = toDateKey();
  const broadcasts = await prisma.workoutBroadcast.findMany({
    where: { dateKey, tvs: { some: { tvDeviceId } } },
    select: { sessions: true },
  });

  const windows = broadcasts.flatMap((b) =>
    parseSessions(b.sessions).map((s) => ({
      label: s.start + " to " + s.stop,
      start: Date.parse(dateKey + "T" + s.start + ":00+05:30"),
      stop: Date.parse(dateKey + "T" + s.stop + ":00+05:30"),
    }))
  );

  if (windows.some((w) => w.start <= now && now < w.stop)) return null;

  const last = windows.filter((w) => w.stop <= now).sort((a, b) => b.stop - a.stop)[0];
  if (!last) return null;

  const hasNext = windows.some((w) => w.start > now);
  return hasNext || now - last.stop < AFTER_LAST_SESSION_MS ? last : null;
}

async function summary(branchId: string, tvDeviceId: string) {
  const window = await lastWindow(tvDeviceId, Date.now());
  if (!window) return { label: "", rows: [] };

  const from = new Date(window.start);
  const to = new Date(window.stop);

  const sessions = await prisma.heartRateSession.findMany({
    where: { branchId, startedAt: { lt: to }, lastActivityAt: { gt: from } },
    include: {
      member: { select: { name: true, age: true, weight: true, gender: true } },
      samples: { where: { ts: { gte: from, lte: to } }, orderBy: { ts: "asc" }, select: { ts: true, bpm: true } },
    },
  });

  // One row per member, even if their app started more than one recording.
  const members = new Map<string, { name: string; sum: number; n: number; max: number; kcal: number }>();

  for (const s of sessions) {
    if (s.samples.length === 0) continue;
    const m = members.get(s.memberId) ?? { name: firstName(s.member.name), sum: 0, n: 0, max: 0, kcal: 0 };
    const age = s.member.age || 30;
    const kg = s.member.weight || 70;
    const female = (s.member.gender ?? "").toLowerCase().startsWith("f");
    let previous: number | null = null;

    for (const { ts, bpm } of s.samples) {
      const dt: number = previous === null ? 0 : (ts.getTime() - previous) / 1000;
      previous = ts.getTime();
      m.sum += bpm;
      m.n += 1;
      m.max = Math.max(m.max, bpm);

      if (dt > 0 && dt <= 8) {
        const kj = female
          ? -20.4022 + 0.4472 * bpm - 0.1263 * kg + 0.074 * age
          : -55.0969 + 0.6309 * bpm + 0.1988 * kg + 0.2017 * age;
        m.kcal += (Math.max(0, kj / 4.184) * dt) / 60;
      }
    }
    members.set(s.memberId, m);
  }

  const rows = [...members.values()]
    .map((m) => ({ name: m.name, avgHr: Math.round(m.sum / m.n), maxHr: m.max, calories: Math.round(m.kcal) }))
    .sort((a, b) => b.calories - a.calories);

  return { label: window.label, rows };
}

export async function GET(req: NextRequest) {
  try {
    const device = await authenticateTvRequest(req);
    const mode = req.nextUrl.searchParams.get("mode");
    return ok(mode === "summary" ? await summary(device.branchId, device.id) : await live(device.branchId));
  } catch (error) {
    return handleError(error, "GET /api/tv/heart-rate");
  }
}