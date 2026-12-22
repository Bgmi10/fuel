// GET /api/tv/heart-rate?mode=live|summary[&from=<ms>&to=<ms>]  (TV token required)
//
//  live     members recording right now (left column during cycle rest)
//  summary  one card per member for a window of the workout:
//             - from/to given: that window. The TV sends it during cool-down, when the broadcast
//               is still running and so is not "finished" yet.
//             - otherwise: the broadcast that finished last on this TV (up to 30 minutes ago).
import { NextRequest } from "next/server";

import { prisma } from "@/prisma";
import { toDateKey } from "@/src/lib/tv/date-key";
import { handleError, ok } from "@/src/lib/tv/http";
import { authenticateTvRequest } from "@/src/lib/tv/tv-service";

const LIVE_MS = 20_000;
const SUMMARY_MS = 30 * 60_000;
const MAX_GAP_SECONDS = 8; // a longer gap between samples is a dropout, not active time
const firstName = (name: string) => name.trim().split(/\s+/)[0];
const clockIST = (ms: number) =>
  new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }).format(ms);

// Same thresholds as the member app (src/workout/zones.ts).
const zoneOf = (bpm: number, maxHr: number) => {
  const p = bpm / maxHr;
  return p < 0.6 ? 1 : p < 0.7 ? 2 : p < 0.8 ? 3 : p < 0.9 ? 4 : 5;
};

async function live(branchId: string) {
  const sessions = await prisma.heartRateSession.findMany({
    where: { branchId, endedAt: null, lastActivityAt: { gt: new Date(Date.now() - LIVE_MS) } },
    include: {
      member: { select: { name: true, profileImage: true } },
      samples: { orderBy: { ts: "desc" }, take: 1 },
    },
  });

  const rows = sessions.flatMap((s) => {
    const sample = s.samples[0];
    if (!sample) return [];
    const maxHr = s.maxHrUsed ?? 190;
    return [
      {
        name: firstName(s.member.name),
        photo: s.member.profileImage ?? "",
        bpm: sample.bpm,
        zone: zoneOf(sample.bpm, maxHr),
        effort: sample.bpm / maxHr,
      },
    ];
  });

  return { label: "Live heart rate", rows: rows.sort((a, b) => b.effort - a.effort) };
}

/** The broadcast that just finished on this TV: from its real start to its real end. */
async function lastWindow(tvDeviceId: string, now: number) {
  const onTv = { tvs: { some: { tvDeviceId } } };

  const running = await prisma.workoutBroadcast.count({ where: { status: { in: ["LIVE", "PAUSED"] }, ...onTv } });
  if (running > 0) return null;

  const done = await prisma.workoutBroadcast.findFirst({
    where: { status: "COMPLETED", dateKey: toDateKey(), startedAt: { not: null }, endedAt: { not: null }, ...onTv },
    orderBy: { endedAt: "desc" },
    select: { startedAt: true, endedAt: true },
  });

  if (!done?.startedAt || !done.endedAt || now - done.endedAt.getTime() > SUMMARY_MS) return null;

  const start = done.startedAt.getTime();
  const stop = done.endedAt.getTime();
  return { label: clockIST(start) + " to " + clockIST(stop), start, stop };
}

async function summary(branchId: string, tvDeviceId: string, range?: { from: number; to: number }) {
  const window = range
    ? { label: clockIST(range.from) + " to " + clockIST(range.to), start: range.from, stop: range.to }
    : await lastWindow(tvDeviceId, Date.now());

  if (!window) return { label: "", rows: [] };

  const from = new Date(window.start);
  const to = new Date(window.stop);

  const sessions = await prisma.heartRateSession.findMany({
    where: { branchId, startedAt: { lt: to }, lastActivityAt: { gt: from } },
    include: {
      member: { select: { name: true, profileImage: true, age: true, weight: true, gender: true } },
      samples: { where: { ts: { gte: from, lte: to } }, orderBy: { ts: "asc" }, select: { ts: true, bpm: true } },
    },
  });

  // One card per member, even if their app started more than one recording.
  const members = new Map<
    string,
    { name: string; photo: string; sum: number; n: number; max: number; kcal: number; zones: number[] }
  >();

  for (const s of sessions) {
    if (s.samples.length === 0) continue;

    const m =
      members.get(s.memberId) ??
      { name: firstName(s.member.name), photo: s.member.profileImage ?? "", sum: 0, n: 0, max: 0, kcal: 0, zones: [0, 0, 0, 0, 0] };
    const age = s.member.age || 30;
    const kg = s.member.weight || 70;
    const female = (s.member.gender ?? "").toLowerCase().startsWith("f");
    const maxHr = s.maxHrUsed ?? 190;
    let previous: number | null = null;

    for (const { ts, bpm } of s.samples) {
      const dt: number = previous === null ? 0 : (ts.getTime() - previous) / 1000;
      previous = ts.getTime();
      m.sum += bpm;
      m.n += 1;
      m.max = Math.max(m.max, bpm);

      if (dt > 0 && dt <= MAX_GAP_SECONDS) {
        const kj = female
          ? -20.4022 + 0.4472 * bpm - 0.1263 * kg + 0.074 * age
          : -55.0969 + 0.6309 * bpm + 0.1988 * kg + 0.2017 * age;
        m.kcal += (Math.max(0, kj / 4.184) * dt) / 60;
        m.zones[zoneOf(bpm, maxHr) - 1] += dt;
      }
    }

    members.set(s.memberId, m);
  }

  const rows = [...members.values()]
    .map((m) => ({
      name: m.name,
      photo: m.photo,
      avgHr: Math.round(m.sum / m.n),
      maxHr: m.max,
      calories: Math.round(m.kcal),
      zones: m.zones.map((seconds) => Math.round(seconds)),
    }))
    .sort((a, b) => b.calories - a.calories);

  return { label: window.label, rows };
}

export async function GET(req: NextRequest) {
  try {
    const device = await authenticateTvRequest(req);
    const params = req.nextUrl.searchParams;
    const mode = params.get("mode");

    // During cool-down the TV asks for the window of the workout that is still running.
    const from = Number(params.get("from"));
    const to = Number(params.get("to"));
    const now = Date.now();
    const range =
      Number.isFinite(from) &&
      Number.isFinite(to) &&
      from > now - 24 * 3_600_000 &&
      to > from &&
      to - from <= 4 * 3_600_000 &&
      to <= now + 60_000
        ? { from, to }
        : undefined;

    return ok(mode === "summary" ? await summary(device.branchId, device.id, range) : await live(device.branchId));
  } catch (error) {
    return handleError(error, "GET /api/tv/heart-rate");
  }
}