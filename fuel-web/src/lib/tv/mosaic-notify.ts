/**
 * Runs after a mosaic finishes rendering: every LIVE or PAUSED broadcast that uses it gets a
 * new version and is pushed to its TVs, so the TV swaps from "Preparing video" (or from the
 * previous mosaic) to the new one. Timers are not touched.
 *
 * Scheduled broadcasts need nothing: they get their plan, with the mosaic, when they start.
 */
import { prisma } from "../../../prisma";
import type { Server } from "socket.io";

import { broadcastInclude, buildTvPlans, loadBroadcast } from "./broadcast-service";
import { mosaicHashOf } from "./mosaic-service";
import { publishBroadcastState } from "./realtime";

export async function handleMosaicReady(io: Server | null | undefined, hash: string): Promise<void> {
  const running = await prisma.workoutBroadcast.findMany({
    where: { status: { in: ["LIVE", "PAUSED"] } },
    include: broadcastInclude,
  });

  for (const broadcast of running) {
    let uses = false;

    try {
      for (const plan of buildTvPlans(broadcast).values()) {
        if (mosaicHashOf(plan.exercises) === hash) {
          uses = true;
          break;
        }
      }
    } catch {
      continue; // unplayable data: nothing to push
    }

    if (!uses) continue;

    const bumped = await prisma.workoutBroadcast.updateMany({
      where: { id: broadcast.id, status: { in: ["LIVE", "PAUSED"] } },
      data: { version: { increment: 1 } },
    });

    if (bumped.count > 0) {
      await publishBroadcastState(io, await loadBroadcast(broadcast.id));
    }
  }
}