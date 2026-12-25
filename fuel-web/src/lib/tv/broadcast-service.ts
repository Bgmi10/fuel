/**
 * Broadcast lifecycle: create/update/delete, start/pause/resume/stop,
 * auto-start, auto-completion, looping, and per-TV plan building.
 *
 * DB only. Emitting to sockets lives in realtime.ts so routes can
 * decide what to publish after the transaction commits.
 *
 * Status machine:
 *   SCHEDULED --start (button or nextSessionStartsAt)--> LIVE <--pause/resume--> PAUSED
 *   LIVE|PAUSED --stop or timer end (when not looping)--> COMPLETED
 * Only SCHEDULED/DRAFT broadcasts are editable through updateBroadcast.
 * Video layout (order/add/remove) has its own live-safe path: layout-service.ts.
 *
 * Scheduled start time = nextSessionStartsAt (ISO string from the admin form).
 *
 * Looping: when the plan reaches its end, a broadcast LOOPS unless another
 * SCHEDULED broadcast with a start time exists the same day on one of its TVs.
 */
import { Prisma } from "@prisma/client";

import { prisma } from "../../../prisma";
import type { BroadcastInput } from "./contracts";
import { HttpError } from "./errors";
import { prewarmMosaics } from "./mosaic-service";
import { parseSessions, sessionWindow, type Session } from "./sessions";
import {
  buildPhases,
  buildPlan,
  elapsedMs,
  PlanError,
  RestImage,
  runStateFromRow,
  withRestAds,
  type BroadcastPlan,
  type PlanExercise,
} from "./plan";

export const broadcastInclude = {
  branch: { select: { id: true, name: true } },
  schedule: { select: { id: true, dateKey: true, programId: true } },
  exercises: { orderBy: { sortOrder: "asc" } },
  idleItems: { orderBy: { sortOrder: "asc" } },
  tvs: {
    include: {
      tvDevice: {
        select: { id: true, name: true, isOnline: true, lastSeenAt: true },
      },
      exercises: { orderBy: { sortOrder: "asc" } },
    },
  },
} satisfies Prisma.WorkoutBroadcastInclude;

export type FullBroadcast = Prisma.WorkoutBroadcastGetPayload<{
  include: typeof broadcastInclude;
}>;

type Db = Prisma.TransactionClient;

const EDITABLE = ["DRAFT", "SCHEDULED"] as const;
const RUNNING = ["LIVE", "PAUSED"] as const;

/**
 * A scheduled broadcast whose time passed by more than this (server was
 * down, etc.) is NOT auto-started, so old rows never wake up by surprise.
 */
export const LATE_START_GRACE_MS = 10 * 60_000;

export async function loadBroadcast(
  id: string,
  client: Db = prisma
): Promise<FullBroadcast> {
  const broadcast = await client.workoutBroadcast.findUnique({
    where: { id },
    include: broadcastInclude,
  });

  if (!broadcast) {
    throw new HttpError(404, "Broadcast not found.");
  }

  return broadcast;
}

export function listBroadcasts(query: {
  branchId: string;
  from: string;
  to: string;
}) {
  return prisma.workoutBroadcast.findMany({
    where: {
      branchId: query.branchId,
      dateKey: { gte: query.from, lte: query.to },
    },
    orderBy: [{ dateKey: "asc" }, { createdAt: "asc" }],
    include: broadcastInclude,
  });
}

// ------------------------------------------------------------------
// Looping
// ------------------------------------------------------------------

/**
 * true  => restart from scratch after COOLDOWN, forever.
 * false => finish; another timed broadcast is coming later that day.
 * Broadcasts without a start time never auto-start, so they do not count.
 */
export async function shouldLoop(broadcast: {
  id: string;
  dateKey: string;
  tvs: { tvDeviceId: string }[];
  sessions?: unknown;
  nextSessionStartsAt?: Date | null;
}): Promise<boolean> {
  if (parseSessions(broadcast.sessions).length > 0) {
    return true; // loops until the session's stop time
  }

  const tvIds = broadcast.tvs.map((tv) => tv.tvDeviceId);

  if (broadcast.nextSessionStartsAt) {
    return false; // timed session: one run, then the TV waits for the next start
  }

  if (tvIds.length === 0) {
    return false;
  }

  const next = await prisma.workoutBroadcast.findFirst({
    where: {
      id: { not: broadcast.id },
      status: "SCHEDULED",
      dateKey: broadcast.dateKey,
      nextSessionStartsAt: { not: null },
      tvs: { some: { tvDeviceId: { in: tvIds } } },
    },
    select: { id: true },
  });

  return !next;
}

// ------------------------------------------------------------------
// Plans
// ------------------------------------------------------------------

type ExerciseRow = {
  sortOrder: number;
  exerciseName: string;
  videoId: string | null;
  videoUrl: string | null;
  thumbnailUrl: string | null;
  durationSeconds: number | null;
};

export function planExerciseFromRow(
  row: Pick<
    ExerciseRow,
    "exerciseName" | "videoUrl" | "thumbnailUrl" | "durationSeconds"
  >,
  id: string
): PlanExercise {
  return {
    id,
    name: row.exerciseName,
    videoUrl: row.videoUrl,
    thumbnailUrl: row.thumbnailUrl,
    durationSeconds: row.durationSeconds,
  };
}

/** One plan per selected TV, built from that TV's exercise selection (grid order). */
export function buildTvPlans(
  broadcast: FullBroadcast,
  now: number = Date.now(),
  loop = false
): Map<string, BroadcastPlan> {
  const plans = buildTvPlansBase(broadcast, now, loop);
  const saved = broadcast.restAds as unknown as RestImage[] | null;
  const scalePercent = broadcast.lShapeScalePercent;
  // Broadcasts saved before this change: one image on every rest.
  const legacy =
    !saved && broadcast.lShapeImageUrl
      ? { imageUrl: broadcast.lShapeImageUrl, scalePercent }
      : null;

  for (const [tvId, plan] of plans) {
    plan.lShape = legacy; // keeps the current TV app working for old broadcasts
    if (legacy) {
      plan.phases = plan.phases.map((phase) =>
        phase.type === "REST" || phase.type === "REST_BETWEEN_CYCLE"
          ? { ...phase, lShape: legacy }
          : phase
      );
    } else {
      plans.set(tvId, withRestAds(plan, saved ?? [], scalePercent));
    }
  }

  return plans;
}

function buildTvPlansBase(
  broadcast: FullBroadcast,
  now: number = Date.now(),
  loop = false
): Map<string, BroadcastPlan> {
  const byId = new Map(broadcast.exercises.map((e) => [e.id, e]));
  const all = broadcast.exercises.map((e) => planExerciseFromRow(e, e.id));
  const plans = new Map<string, BroadcastPlan>();

  for (const tv of broadcast.tvs) {
    let exercises: PlanExercise[] = [];

    if (broadcast.mode === "SCHEDULE") {
      exercises =
        tv.exercises.length > 0
          ? tv.exercises.flatMap((mapping) => {
              const exercise = byId.get(mapping.exerciseId);
              return exercise ? [planExerciseFromRow(exercise, exercise.id)] : [];
            })
          : all;
    }

    plans.set(
      tv.tvDeviceId,
      buildPlan(
        {
          broadcastId: broadcast.id,
          version: broadcast.version,
          status: broadcast.status,
          mode: broadcast.mode,
          title: broadcast.title,
          subtitle: broadcast.subtitle,
          intensity: broadcast.intensity,
          nextSessionStartsAt:
            broadcast.nextSessionStartsAt?.toISOString() ?? null,
          timers: broadcast,
          exercises,
          run: runStateFromRow(broadcast),
          loop,
        },
        now
      )
    );
  }

  return plans;
}

/** Saved-broadcast plan for the admin Preview / Edit-layout screens. */
export async function previewPlan(
  id: string,
  tvDeviceId?: string
): Promise<BroadcastPlan> {
  const broadcast = await loadBroadcast(id);
  const now = Date.now();
  const loop = await shouldLoop(broadcast);
  const plans = buildTvPlans(broadcast, now, loop);

  if (tvDeviceId) {
    const plan = plans.get(tvDeviceId);
    if (!plan) {
      throw new HttpError(404, "That TV is not part of this broadcast.");
    }
    return plan;
  }

  const first = plans.values().next().value;
  if (first) {
    return first;
  }

  // No TVs selected yet: preview with every exercise.
  return buildPlan(
    {
      broadcastId: broadcast.id,
      version: broadcast.version,
      status: broadcast.status,
      mode: broadcast.mode,
      title: broadcast.title,
      subtitle: broadcast.subtitle,
      intensity: broadcast.intensity,
      nextSessionStartsAt: broadcast.nextSessionStartsAt?.toISOString() ?? null,
      timers: broadcast,
      exercises:
        broadcast.mode === "SCHEDULE"
          ? broadcast.exercises.map((e) => planExerciseFromRow(e, e.id))
          : [],
      run: runStateFromRow(broadcast),
      loop,
    },
    now
  );
}

/**
 * Admin "Preview" grid: every TV of the branch with the plan it is running
 * right now (null = idle). The admin runs phaseAt() locally on these plans
 * and keeps them fresh from broadcast:status / tv:status socket events.
 */
export async function listLivePlans(branchId: string) {
  const now = Date.now();

  const [devices, running] = await Promise.all([
    prisma.tvDevice.findMany({
      where: { branchId, revokedAt: null },
      select: { id: true, name: true, isOnline: true, lastSeenAt: true },
      orderBy: { name: "asc" },
    }),
    prisma.workoutBroadcast.findMany({
      where: { branchId, status: { in: [...RUNNING] } },
      orderBy: { updatedAt: "desc" },
      include: broadcastInclude,
    }),
  ]);

  const byTv = new Map<string, BroadcastPlan>();

  for (const broadcast of running) {
    try {
      const loop = await shouldLoop(broadcast);

      for (const [tvId, plan] of buildTvPlans(broadcast, now, loop)) {
        if (!byTv.has(tvId)) {
          byTv.set(tvId, plan); // newest broadcast wins
        }
      }
    } catch (error) {
      if (!(error instanceof PlanError)) {
        throw error;
      }
    }
  }

  return {
    serverNow: now,
    tvs: devices.map((device) => ({
      tvDeviceId: device.id,
      name: device.name,
      isOnline: device.isOnline,
      lastSeenAt: device.lastSeenAt?.toISOString() ?? null,
      plan: byTv.get(device.id) ?? null,
    })),
  };
}

/**
 * Start rendering the mosaic videos of a saved broadcast right away, so they are ready
 * by the time it goes live. Fire-and-forget; an unplayable setup just has nothing to render.
 */
function prewarmBroadcastMosaics(broadcast: FullBroadcast) {
  try {
    prewarmMosaics(buildTvPlans(broadcast).values());
  } catch {
    /* unplayable setup: nothing to render */
  }
}

// ------------------------------------------------------------------
// Create / update / delete
// ------------------------------------------------------------------

async function resolveExercises(
  items: BroadcastInput["exercises"]
): Promise<ExerciseRow[]> {
  const ids = [
    ...new Set(items.flatMap((item) => ("videoId" in item ? [item.videoId] : []))),
  ];

  const videos = ids.length
    ? await prisma.workoutVideo.findMany({
        where: { id: { in: ids }, isActive: true },
      })
    : [];

  const byId = new Map(videos.map((video) => [video.id, video]));

  if (ids.some((id) => !byId.has(id))) {
    throw new HttpError(
      400,
      "One or more selected library videos are missing or disabled."
    );
  }

  return items.map((item, sortOrder): ExerciseRow => {
    if ("videoId" in item) {
      const video = byId.get(item.videoId)!;
      return {
        sortOrder,
        exerciseName: video.name,
        videoId: video.id,
        videoUrl: video.videoUrl,
        thumbnailUrl: video.thumbnailUrl,
        durationSeconds: video.durationSeconds,
      };
    }

    return {
      sortOrder,
      exerciseName: item.exerciseName,
      videoId: null,
      videoUrl: null,
      thumbnailUrl: null,
      durationSeconds: null,
    };
  });
}

/** Validates everything and resolves the snapshot, before any write. */
async function prepare(input: BroadcastInput) {
  const branch = await prisma.branch.findUnique({
    where: { id: input.branchId },
    select: { id: true },
  });

  if (!branch) {
    throw new HttpError(404, "Branch not found.");
  }

  if (input.mode === "SCHEDULE") {
    if (!input.scheduleId) {
      throw new HttpError(400, "Select a workout schedule.");
    }

    const schedule = await prisma.workoutSchedule.findUnique({
      where: { id: input.scheduleId },
      select: { id: true },
    });

    if (!schedule) {
      throw new HttpError(404, "Workout schedule not found.");
    }
  }

  const tvIds = input.tvs.map((tv) => tv.tvDeviceId);

  if (tvIds.length > 0) {
    const devices = await prisma.tvDevice.findMany({
      where: { id: { in: tvIds }, branchId: input.branchId, revokedAt: null },
      select: { id: true },
    });

    if (devices.length !== tvIds.length) {
      throw new HttpError(
        400,
        "One or more selected TVs do not belong to this branch."
      );
    }
  }

  const exercises =
    input.mode === "SCHEDULE" ? await resolveExercises(input.exercises) : [];

  const tvRows = input.tvs.map((tv) => ({
    tvDeviceId: tv.tvDeviceId,
    orders:
      input.mode === "SCHEDULE"
        ? tv.exerciseSortOrders ?? exercises.map((e) => e.sortOrder)
        : [],
  }));

  // Reject unplayable setups now (throws PlanError -> 400).
  const lists = tvRows.length
    ? tvRows.map((tv) => tv.orders)
    : [exercises.map((e) => e.sortOrder)];

  for (const orders of lists) {
    buildPhases(
      input,
      orders.map((order) => planExerciseFromRow(exercises[order], String(order)))
    );
  }

  return { exercises, tvRows };
}

function firstStart(sessions: Session[], dateKey: string): Date {
  const slot = sessionWindow(sessions, dateKey, Date.now());
  if (!slot) {
    throw new HttpError(400, "All session stop times are already past.");
  }
  return new Date(slot.startMs);
}

function baseData(input: BroadcastInput) {
  return {
    dateKey: input.dateKey,
    mode: input.mode,
    scheduleId: input.mode === "SCHEDULE" ? input.scheduleId ?? null : null,
    title: input.title,
    subtitle: input.subtitle,
    description: input.description,
    intensity: input.intensity,
    demonstrationSeconds: input.demonstrationSeconds,
    warmupSeconds: input.warmupSeconds,
    prepareSeconds: input.prepareSeconds,
    workSeconds: input.workSeconds,
    restSeconds: input.restSeconds,
    sets: input.sets,
    cycles: input.cycles,
    restBetweenCycleSeconds: input.restBetweenCycleSeconds,
    coolDownSeconds: input.coolDownSeconds,
    sessions: input.sessions?.length ? input.sessions : Prisma.DbNull,
    nextSessionStartsAt: input.sessions?.length
      ? firstStart(input.sessions, input.dateKey)
      : input.nextSessionStartsAt
      ? new Date(input.nextSessionStartsAt)
      : null,
  };
}

async function writeChildren(
  tx: Db,
  broadcastId: string,
  prepared: Awaited<ReturnType<typeof prepare>>
) {
  if (prepared.exercises.length > 0) {
    await tx.workoutBroadcastExercise.createMany({
      data: prepared.exercises.map((row) => ({ broadcastId, ...row })),
    });
  }

  const saved = await tx.workoutBroadcastExercise.findMany({
    where: { broadcastId },
    select: { id: true, sortOrder: true },
  });
  const idByOrder = new Map(saved.map((e) => [e.sortOrder, e.id]));

  for (const tv of prepared.tvRows) {
    await tx.workoutBroadcastTV.create({
      data: {
        broadcastId,
        tvDeviceId: tv.tvDeviceId,
        exercises:
          tv.orders.length > 0
            ? {
                create: tv.orders.map((order, index) => ({
                  exerciseId: idByOrder.get(order)!,
                  sortOrder: index,
                })),
              }
            : undefined,
      },
    });
  }
}

type IdleRow = {
  sortOrder: number;
  kind: "IMAGE" | "VIDEO" | "IDLE_SCREEN";
  durationSeconds: number;
  mediaUrl: string | null;
  thumbnailUrl: string | null;
  adId: string | null;
};

/**
 * Resolves the L-shape ad and the idle playlist into snapshots, and rejects a playlist that
 * is longer than the free time between the end of this session and the next one.
 */
async function prepareExtras(
  input: BroadcastInput,
  prepared: { exercises: ExerciseRow[]; tvRows: { tvDeviceId: string; orders: number[] }[] },
  selfId?: string
) {
  let lShapeAdId: string | null = null;
  let lShapeImageUrl: string | null = null;

  if (input.lShapeAdId) {
    const ad = await prisma.ad.findFirst({
      where: { id: input.lShapeAdId, isActive: true, format: "L_SHAPE", kind: "IMAGE" },
    });

    if (!ad) {
      throw new HttpError(400, "The selected L-shape ad is missing or hidden.");
    }

    lShapeAdId = ad.id;
    lShapeImageUrl = ad.mediaUrl;
  }

  const adIds = [...new Set(input.idleItems.flatMap((item) => (item.adId ? [item.adId] : [])))];

  const restIds = [...new Set(input.restAds.map((item) => item.adId))];
  const restImages = restIds.length
    ? await prisma.ad.findMany({
        where: { id: { in: restIds }, isActive: true, format: "L_SHAPE", kind: "IMAGE" },
      })
    : [];
  const imageById = new Map(restImages.map((ad) => [ad.id, ad.mediaUrl]));

  const restAds = input.restAds.map((item) => {
    const imageUrl = imageById.get(item.adId);
    if (!imageUrl) {
      throw new HttpError(400, "One or more L-shape ads are missing or hidden.");
    }
    return { ...item, imageUrl };
  });

  const ads = adIds.length
    ? await prisma.ad.findMany({ where: { id: { in: adIds }, isActive: true, format: "FULLSCREEN" } })
    : [];
  const adById = new Map(ads.map((ad) => [ad.id, ad]));

  const idleItems: IdleRow[] = input.idleItems.map((item, sortOrder) => {
    if (item.kind === "IDLE_SCREEN") {
      return { sortOrder, kind: item.kind, durationSeconds: item.durationSeconds, mediaUrl: null, thumbnailUrl: null, adId: null };
    }

    const ad = item.adId ? adById.get(item.adId) : undefined;

    if (!ad || ad.kind !== item.kind) {
      throw new HttpError(400, "One or more idle screen ads are missing or hidden.");
    }

    return {
      sortOrder,
      kind: item.kind,
      durationSeconds: item.kind === "VIDEO" ? ad.durationSeconds ?? item.durationSeconds : item.durationSeconds,
      mediaUrl: ad.mediaUrl,
      thumbnailUrl: ad.thumbnailUrl,
      adId: ad.id,
      
    };
  });

  const total = idleItems.reduce((sum, item) => sum + item.durationSeconds, 0);

  if (idleItems.length > 0) {
    const startMs = input.nextSessionStartsAt ? Date.parse(input.nextSessionStartsAt) : 0;
    const lists = prepared.tvRows.length
      ? prepared.tvRows.map((tv) => tv.orders)
      : [prepared.exercises.map((e) => e.sortOrder)];

    const lengthMs = Math.max(
      0,
      ...lists.map(
        (orders) =>
          buildPlan(
            {
              broadcastId: "new",
              version: 1,
              status: "LIVE",
              mode: input.mode,
              title: input.title,
              subtitle: input.subtitle,
              nextSessionStartsAt: null,
              intensity: input.intensity,
              loop: false,
              timers: input,
              exercises: orders.map((order) => planExerciseFromRow(prepared.exercises[order], String(order))),
              run: { startedAt: 0, pausedAt: null, pausedTotalMs: 0 },
            },
            0
          ).totalMs
      )
    );

    // Sessions run on the hour: ads may only use the hour minus the workout.
    const hourFree = 3600 - Math.floor(lengthMs / 1000);

    if (total > hourFree) {
      throw new HttpError(
        400,
        "The idle items add up to " + total + " s but only " + Math.max(0, hourFree) + " s are free this hour after the workout."
      );
    }

    const next = !input.nextSessionStartsAt ? null : await prisma.workoutBroadcast.findFirst({ where: { ...(selfId ? { id: { not: selfId } } : {}),
        dateKey: input.dateKey,
        status: "SCHEDULED",
        nextSessionStartsAt: { gt: new Date(startMs) },
        tvs: { some: { tvDeviceId: { in: prepared.tvRows.map((tv) => tv.tvDeviceId) } } },
      },
      orderBy: { nextSessionStartsAt: "asc" },
      select: { nextSessionStartsAt: true },
    });

    if (next?.nextSessionStartsAt) {
      const gap = Math.floor((next.nextSessionStartsAt.getTime() - startMs - lengthMs) / 1000);

      if (total > gap) {
        throw new HttpError(
          400,
          "The idle items add up to " + total + " s but only " + Math.max(0, gap) + " s are free before the next session."
        );
      }
    }
  }

  return {
    lShapeAdId,
    lShapeImageUrl,
    lShapeScalePercent: input.lShapeScalePercent,
    restAds: restAds.length ? restAds : Prisma.DbNull,
    idleScreenSeconds: input.idleScreenSeconds,
    idleItems,
  };
}

async function writeExtras(tx: Db, id: string, extras: Awaited<ReturnType<typeof prepareExtras>>) {
  const { idleItems, ...columns } = extras;

  await tx.workoutBroadcast.update({ where: { id }, data: columns });
  await tx.workoutBroadcastIdleItem.deleteMany({ where: { broadcastId: id } });

  if (idleItems.length > 0) {
    await tx.workoutBroadcastIdleItem.createMany({
      data: idleItems.map((item) => ({ broadcastId: id, ...item })),
    });
  }
}

export async function createBroadcast(
  input: BroadcastInput
): Promise<FullBroadcast> {
  const prepared = await prepare(input);
  const extras = await prepareExtras(input, prepared);

  const id = await prisma.$transaction(async (tx) => {
    const created = await tx.workoutBroadcast.create({
      data: {
        branchId: input.branchId,
        status: "SCHEDULED",
        ...baseData(input),
      },
      select: { id: true },
    });

    await writeChildren(tx, created.id, prepared);
    await writeExtras(tx, created.id, extras);

    return created.id;
  });

  const saved = await loadBroadcast(id);
  prewarmBroadcastMosaics(saved);

  return saved;
}

export async function updateBroadcast(
  id: string,
  input: BroadcastInput
): Promise<FullBroadcast> {
  const existing = await prisma.workoutBroadcast.findUnique({
    where: { id },
    select: { status: true, branchId: true },
  });

  if (!existing) {
    throw new HttpError(404, "Broadcast not found.");
  }

  if (!EDITABLE.includes(existing.status as (typeof EDITABLE)[number])) {
    throw new HttpError(
      409,
      "A live, finished or cancelled broadcast cannot be edited here. Use the live layout editor for videos."
    );
  }

  if (existing.branchId !== input.branchId) {
    throw new HttpError(400, "A broadcast cannot move to another branch.");
  }

  const prepared = await prepare(input);
  const extras = await prepareExtras(input, prepared, id);

  await prisma.$transaction(async (tx) => {
    // Guard against a start that landed between the check and now.
    const claimed = await tx.workoutBroadcast.updateMany({
      where: { id, status: { in: [...EDITABLE] } },
      data: { ...baseData(input), version: { increment: 1 } },
    });

    if (claimed.count === 0) {
      throw new HttpError(409, "This broadcast just changed. Reload and retry.");
    }

    // Replace-all: exercises cascade to TV mappings, TVs cascade too.
    await tx.workoutBroadcastTV.deleteMany({ where: { broadcastId: id } });
    await tx.workoutBroadcastExercise.deleteMany({ where: { broadcastId: id } });

    await writeChildren(tx, id, prepared);
    await writeExtras(tx, id, extras);
  });

  const saved = await loadBroadcast(id);
  prewarmBroadcastMosaics(saved);

  return saved;
}

export async function deleteBroadcast(id: string): Promise<void> {
  const existing = await prisma.workoutBroadcast.findUnique({
    where: { id },
    select: { status: true },
  });

  if (!existing) {
    throw new HttpError(404, "Broadcast not found.");
  }

  if (RUNNING.includes(existing.status as (typeof RUNNING)[number])) {
    throw new HttpError(409, "Stop the broadcast before deleting it.");
  }

  await prisma.workoutBroadcast.delete({ where: { id } });
}

// ------------------------------------------------------------------
// Control
// ------------------------------------------------------------------

/** True once a running broadcast has played its full plan at least once. */
function hasFinishedFirstPass(broadcast: FullBroadcast, now: number): boolean {
  try {
    let longest = 0;
    for (const plan of buildTvPlans(broadcast, now).values()) {
      longest = Math.max(longest, plan.totalMs);
    }

    const elapsed = elapsedMs(runStateFromRow(broadcast), now);
    return longest > 0 && elapsed !== null && elapsed >= longest;
  } catch {
    return true; // unplayable data: safe to replace
  }
}

/**
 * Admin "Start now". Starts immediately regardless of nextSessionStartsAt.
 *
 * If a TV is currently LOOPING an earlier broadcast (it already finished one
 * full pass), that broadcast is completed and replaced. A broadcast that is
 * still mid first pass is protected and the start is rejected.
 */
export async function startBroadcastReplacing(
  id: string,
  now: number = Date.now()
): Promise<{ started: FullBroadcast; replaced: FullBroadcast[] }> {
  const broadcast = await loadBroadcast(id);

  if (!EDITABLE.includes(broadcast.status as (typeof EDITABLE)[number])) {
    throw new HttpError(
      409,
      `This broadcast is ${broadcast.status.toLowerCase()} and cannot be started.`
    );
  }

  if (broadcast.tvs.length === 0) {
    throw new HttpError(400, "Select at least one TV before starting.");
  }

  buildTvPlans(broadcast); // throws PlanError if unplayable

  const sessions = parseSessions(broadcast.sessions);
  const slot = sessionWindow(sessions, broadcast.dateKey, now);
  if (sessions.length > 0 && (!slot || now < slot.startMs - 10 * 60_000)) {
    throw new HttpError(409, "Start now works during a session or up to 10 minutes before it.");
  }

  const tvIds = broadcast.tvs.map((tv) => tv.tvDeviceId);

  const running = await prisma.workoutBroadcast.findMany({
    where: {
      id: { not: id },
      status: { in: [...RUNNING] },
      tvs: { some: { tvDeviceId: { in: tvIds } } },
    },
    include: broadcastInclude,
  });

  for (const other of running) {
    if (!hasFinishedFirstPass(other, now)) {
      const tvName =
        other.tvs.find((tv) => tvIds.includes(tv.tvDeviceId))?.tvDevice.name ??
        "A selected TV";
      throw new HttpError(
        409,
        `${tvName} is already running another broadcast.`
      );
    }
  }

  await prisma.$transaction(async (tx) => {
    const result = await tx.workoutBroadcast.updateMany({
      where: { id, status: { in: [...EDITABLE] } },
      data: {
        status: "LIVE",
        startedAt: new Date(now),
        ...(slot ? { nextSessionStartsAt: new Date(slot.startMs) } : {}),
        pausedAt: null,
        pausedTotalMs: 0,
        endedAt: null,
        version: { increment: 1 },
      },
    });

    if (result.count === 0) {
      throw new HttpError(409, "This broadcast just changed. Reload and retry.");
    }

    if (running.length > 0) {
      await tx.workoutBroadcast.updateMany({
        where: { id: { in: running.map((r) => r.id) }, status: { in: [...RUNNING] } },
        data: {
          status: "COMPLETED",
          endedAt: new Date(now),
          version: { increment: 1 },
        },
      });
    }
  });

  return {
    started: await loadBroadcast(id),
    replaced: await Promise.all(running.map((r) => loadBroadcast(r.id))),
  };
}

export async function startBroadcast(id: string): Promise<FullBroadcast> {
  return (await startBroadcastReplacing(id)).started;
}

export async function pauseBroadcast(id: string): Promise<FullBroadcast> {
  const result = await prisma.workoutBroadcast.updateMany({
    where: { id, status: "LIVE" },
    data: { status: "PAUSED", pausedAt: new Date(), version: { increment: 1 } },
  });

  if (result.count === 0) {
    throw new HttpError(409, "Only a live broadcast can be paused.");
  }

  return loadBroadcast(id);
}

export async function resumeBroadcast(id: string): Promise<FullBroadcast> {
  const existing = await loadBroadcast(id);

  if (existing.status !== "PAUSED" || !existing.pausedAt) {
    throw new HttpError(409, "Only a paused broadcast can be resumed.");
  }

  const pausedFor = Math.max(0, Date.now() - existing.pausedAt.getTime());

  const result = await prisma.workoutBroadcast.updateMany({
    where: { id, status: "PAUSED" },
    data: {
      status: "LIVE",
      pausedAt: null,
      pausedTotalMs: existing.pausedTotalMs + pausedFor,
      version: { increment: 1 },
    },
  });

  if (result.count === 0) {
    throw new HttpError(409, "This broadcast just changed. Reload and retry.");
  }

  return loadBroadcast(id);
}

export async function stopBroadcast(id: string): Promise<FullBroadcast> {
  const result = await prisma.workoutBroadcast.updateMany({
    where: { id, status: { in: [...RUNNING] } },
    data: {
      status: "COMPLETED",
      endedAt: new Date(),
      version: { increment: 1 },
    },
  });

  if (result.count === 0) {
    throw new HttpError(409, "This broadcast is not running.");
  }

  return loadBroadcast(id);
}

// ------------------------------------------------------------------
// Sweeper steps (called by server.ts every second)
// ------------------------------------------------------------------

/**
 * Starts every SCHEDULED broadcast whose nextSessionStartsAt has arrived.
 *
 * - startedAt is set to the SCHEDULED time (not "now") so phases line up to
 *   the second even if the sweep ticks a moment late.
 * - Anything still running on the same TVs (typically the looping
 *   broadcast) is completed: the schedule wins at its exact time.
 * - Claimed atomically, so two server instances cannot double-start.
 */
export async function startDueBroadcasts(
  now: number = Date.now()
): Promise<{ started: FullBroadcast[]; replaced: FullBroadcast[] }> {
  const due = await prisma.workoutBroadcast.findMany({
    where: {
      status: "SCHEDULED",
      OR: [
        { nextSessionStartsAt: { lte: new Date(now), gt: new Date(now - LATE_START_GRACE_MS) } },
        // A session still in progress is joined even after a long server restart.
        { sessions: { not: Prisma.DbNull }, nextSessionStartsAt: { lte: new Date(now) } },
      ],
    },
    orderBy: { nextSessionStartsAt: "asc" },
    include: broadcastInclude,
  });

  const started: FullBroadcast[] = [];
  const replaced: FullBroadcast[] = [];

  for (const broadcast of due) {
    if (broadcast.tvs.length === 0) {
      continue;
    }

    try {
      buildTvPlans(broadcast, now);
    } catch (error) {
      if (error instanceof PlanError) {
        continue; // unplayable: leave it for an admin to fix
      }
      throw error;
    }

    const tvIds = broadcast.tvs.map((tv) => tv.tvDeviceId);

    const running = await prisma.workoutBroadcast.findMany({
      where: {
        id: { not: broadcast.id },
        status: { in: [...RUNNING] },
        tvs: { some: { tvDeviceId: { in: tvIds } } },
      },
      select: { id: true },
    });

    const claimed = await prisma.$transaction(async (tx) => {
      const result = await tx.workoutBroadcast.updateMany({
        where: { id: broadcast.id, status: "SCHEDULED" },
        data: {
          status: "LIVE",
          startedAt: broadcast.nextSessionStartsAt!,
          pausedAt: null,
          pausedTotalMs: 0,
          endedAt: null,
          version: { increment: 1 },
        },
      });

      if (result.count === 0) {
        return false;
      }

      if (running.length > 0) {
        await tx.workoutBroadcast.updateMany({
          where: { id: { in: running.map((r) => r.id) }, status: { in: [...RUNNING] } },
          data: {
            status: "COMPLETED",
            endedAt: new Date(now),
            version: { increment: 1 },
          },
        });
      }

      return true;
    });

    if (!claimed) {
      continue;
    }

    for (const old of running) {
      replaced.push(await loadBroadcast(old.id));
    }

    started.push(await loadBroadcast(broadcast.id));
  }

  return { started, replaced };
}

/**
 * Completes LIVE broadcasts whose plan has run out, unless they loop.
 * (A looping broadcast runs until an admin stops it or the next schedule
 * starts and replaces it.)
 */

/** Gap between the end of one run and the next auto-start. *//** Business rule: sessions run in whole-hour slots. Use 5 * 60_000 only while testing. */
const SLOT_MS = 60 * 60_000;

/**
 * Next auto-start = start time + the whole slots the workout needs.
 * 6:00 start, 45 min workout -> 7:00. 6:00 start, 75 min workout -> 8:00.
 * Returns null if the next start would fall on the next day.
 */
function nextRunAt(broadcast: FullBroadcast, totalMs: number, now: number): Date | null {
  if (!broadcast.nextSessionStartsAt || !broadcast.startedAt) return null;
  if (parseSessions(broadcast.sessions).length > 0) return null;

  const slots = Math.max(1, Math.ceil(totalMs / SLOT_MS));
  let nextMs = broadcast.startedAt.getTime() + slots * SLOT_MS;

  // Paused or started late: skip to the next free slot, never a past time
  while (nextMs <= now) nextMs += SLOT_MS;

  const dayEndMs = Date.parse(broadcast.dateKey + "T23:59:59+05:30");
  return nextMs <= dayEndMs ? new Date(nextMs) : null;
}

/**
 * Finishes LIVE broadcasts whose plan has run out.
 * - Has an auto-start time: goes back to SCHEDULED for the next hourly slot
 *   (the TV is told "completed" so it shows the heart rate summary).
 * - No auto-start time: loops, or completes, as before.
 */
export async function completeFinishedBroadcasts(
  now: number = Date.now()
): Promise<FullBroadcast[]> {
  const live = await prisma.workoutBroadcast.findMany({
    where: { status: "LIVE" },
    include: broadcastInclude,
  });

  const finished: FullBroadcast[] = [];

  for (const broadcast of live) {
    let longest = 0;

    try {
      for (const plan of buildTvPlans(broadcast, now).values()) {
        longest = Math.max(longest, plan.totalMs);
      }
    } catch {
      continue; // unplayable data: leave it for an admin to stop
    }

    const elapsed = elapsedMs(runStateFromRow(broadcast), now);

    if (longest > 0 && elapsed !== null && elapsed >= longest) {
      if (await shouldLoop(broadcast)) {
        continue;
      }

      const next = nextRunAt(broadcast, longest, now);

      console.log("[repeat]", broadcast.id, {
        startedAt: broadcast.startedAt,
        longest,
        next,
      });

      const result = await prisma.workoutBroadcast.updateMany({
        where: { id: broadcast.id, status: "LIVE" },
        data: {
          // startedAt and endedAt stay, so the summary screen can use them
          ...(next
            ? { status: "SCHEDULED", nextSessionStartsAt: next }
            : { status: "COMPLETED" }),
          endedAt: new Date(now),
          version: { increment: 1 },
        },
      });

      if (result.count > 0) {
        finished.push({ ...(await loadBroadcast(broadcast.id)), status: "COMPLETED" });
      }
    }
  }

  return finished;
}

/**
 * Someone scheduled (or deleted) a later broadcast while one is running, so
 * "loop or finish" changed. Bump the version of those broadcasts so TVs
 * apply the new plan.loop flag. The first sighting of a broadcast only
 * records its flag; nothing is published for it.
 */
const lastLoop = new Map<string, boolean>();

export async function syncLoopFlags(): Promise<FullBroadcast[]> {
  const running = await prisma.workoutBroadcast.findMany({
    where: { status: { in: [...RUNNING] } },
    include: broadcastInclude,
  });

  const changed: FullBroadcast[] = [];
  const seen = new Set<string>();

  for (const broadcast of running) {
    seen.add(broadcast.id);

    const loop = await shouldLoop(broadcast);
    const previous = lastLoop.get(broadcast.id);
    lastLoop.set(broadcast.id, loop);

    if (previous !== undefined && previous !== loop) {
      const result = await prisma.workoutBroadcast.updateMany({
        where: { id: broadcast.id, status: { in: [...RUNNING] } },
        data: { version: { increment: 1 } },
      });

      if (result.count > 0) {
        changed.push(await loadBroadcast(broadcast.id));
      }
    }
  }

  for (const id of lastLoop.keys()) {
    if (!seen.has(id)) {
      lastLoop.delete(id);
    }
  }

  return changed;
}
/**
 * Ends sessions whose stop time has passed: back to SCHEDULED for the next
 * one, or COMPLETED after the last. Returns those that were on a TV.
 */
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
          ? { status: "SCHEDULED", nextSessionStartsAt: new Date(next.startMs) }
          : { status: "COMPLETED" }),
        // Keep the real run times for the summary screen
        ...(row.status !== "SCHEDULED"
          ? { endedAt: new Date(Math.min(now, current?.stopMs ?? now)) }
          : {}),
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
