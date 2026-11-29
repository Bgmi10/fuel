/**
 * Mosaic videos: ONE 720p video per TV layout, rendered on the server with ffmpeg.
 *
 *  - attachMosaics(plans)  sets plan.mosaic on every TV plan (and starts a render if needed).
 *  - prewarmMosaics(plans) same, fire-and-forget (call it when a broadcast is saved).
 *  - Same tiles in the same order => same hash => the finished file is reused instantly.
 *  - One render at a time (this server also runs the live app and the database).
 *  - Files live on this server's disk (MOSAIC_DIR) and are served by /api/tv/mosaic/<hash>.mp4.
 *
 * All shared state lives on globalThis: Next.js may load this module more than once
 * (once per route bundle, once for server.ts), but there must be exactly one queue.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { Prisma } from "@prisma/client";

import { prisma } from "../../../prisma";
import { mosaicHash, renderMosaic, type MosaicClip, type MosaicItem } from "./mosaic-render";
import type { BroadcastPlan, PlanExercise, PlanMosaic } from "./plan";

/** Most tiles a mosaic can have (the admin already limits a TV to 8). */
const MAX_TILES = 8;

/** A FAILED render is retried at most this often (admin saves again / TV re-syncs). */
const RETRY_FAILED_MS = 60_000;

interface MosaicState {
  queue: string[];
  working: boolean;
  /** Called after a render finishes so the server can push the new plan to the TVs. */
  notifier: ((hash: string) => Promise<void>) | null;
  warnedBaseUrl: boolean;
}

const globalRef = globalThis as unknown as { __fuelMosaic?: MosaicState };

function getState(): MosaicState {
  if (!globalRef.__fuelMosaic) {
    globalRef.__fuelMosaic = { queue: [], working: false, notifier: null, warnedBaseUrl: false };
  }

  return globalRef.__fuelMosaic;
}

// ------------------------------------------------------------------
// Files + URLs
// ------------------------------------------------------------------

export function mosaicDir(): string {
  const dir = process.env.MOSAIC_DIR || path.join(process.cwd(), ".mosaics");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function mosaicFilePath(hash: string): string {
  return path.join(mosaicDir(), `${hash}.mp4`);
}

function mosaicUrl(hash: string): string {
  // Public address of this server. TV_PUBLIC_URL wins; otherwise reuse the address the app
  // already has configured (server.ts uses NEXT_PUBLIC_APP_URL for CORS in production).
  const base = (process.env.TV_PUBLIC_URL || process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/+$/, "");
  const state = getState();

  if (!base && !state.warnedBaseUrl) {
    state.warnedBaseUrl = true;
    console.warn("[mosaic] No TV_PUBLIC_URL or NEXT_PUBLIC_APP_URL: the TV receives a relative mosaic URL.");
  }

  return `${base}/api/tv/mosaic/${hash}.mp4`;
}

/** Parses an HTTP Range header ("bytes=0-99"). Returns null when it cannot be satisfied. */
export function parseByteRange(
  header: string | null,
  size: number
): { start: number; end: number } | null {
  if (!header) return null;

  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === "" && match[2] === "")) return null;

  let start: number;
  let end: number;

  if (match[1] === "") {
    // suffix range: the last N bytes
    const length = Number(match[2]);
    start = Math.max(0, size - length);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
    return null;
  }

  return { start, end };
}

// ------------------------------------------------------------------
// Items <-> plans
// ------------------------------------------------------------------

/** Tiles of a TV plan, or null when there is nothing to render (timer-only, name-only). */
function itemsOf(exercises: PlanExercise[]): MosaicItem[] | null {
  if (!exercises.some((exercise) => exercise.videoUrl)) {
    return null;
  }

  return exercises.slice(0, MAX_TILES).map((exercise) => ({
    videoUrl: exercise.videoUrl,
    name: exercise.name,
  }));
}

/** Hash of the mosaic a TV with these exercises would play (null = no mosaic). */
export function mosaicHashOf(exercises: PlanExercise[]): string | null {
  const items = itemsOf(exercises);
  return items ? mosaicHash(items) : null;
}

// ------------------------------------------------------------------
// Queue
// ------------------------------------------------------------------

async function download(url: string, file: string): Promise<void> {
  const response = await fetch(url, { signal: AbortSignal.timeout(90_000) });

  if (!response.ok) {
    throw new Error(`Download failed (${response.status}): ${url}`);
  }

  fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
}

async function runJob(hash: string): Promise<void> {
  const row = await prisma.mosaicRender.findUnique({ where: { hash } });

  if (!row || (row.status === "READY" && fs.existsSync(mosaicFilePath(hash)))) {
    return;
  }

  await prisma.mosaicRender.update({ where: { hash }, data: { status: "RENDERING", error: null } });

  const items = row.items as unknown as MosaicItem[];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mosaic-src-"));
  const started = Date.now();

  try {
    const downloaded = new Map<string, string>();
    const clips: MosaicClip[] = [];

    for (let i = 0; i < items.length; i++) {
      const item = items[i];

      if (!item.videoUrl) {
        clips.push({ name: item.name });
        continue;
      }

      let file = downloaded.get(item.videoUrl);

      if (!file) {
        file = path.join(dir, `clip-${i}.mp4`);
        await download(item.videoUrl, file);
        downloaded.set(item.videoUrl, file);
      }

      clips.push({ file, name: item.name });
    }

    const info = await renderMosaic(clips, mosaicFilePath(hash));

    await prisma.mosaicRender.update({
      where: { hash },
      data: { status: "READY", error: null, durationMs: info.durationMs },
    });

    console.log(`[mosaic] ${hash.slice(0, 8)} ready in ${((Date.now() - started) / 1000).toFixed(1)}s`);

    const notifier = getState().notifier;

    if (notifier) {
      await notifier(hash).catch((error) => console.error("[mosaic] notify failed", error));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[mosaic] ${hash.slice(0, 8)} failed: ${message}`);

    await prisma.mosaicRender.update({
      where: { hash },
      data: { status: "FAILED", error: message.slice(0, 500) },
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function drain(): Promise<void> {
  const state = getState();

  if (state.working) return;
  state.working = true;

  try {
    for (let hash = state.queue.shift(); hash; hash = state.queue.shift()) {
      try {
        await runJob(hash);
      } catch (error) {
        console.error("[mosaic] job crashed", error);
      }
    }
  } finally {
    state.working = false;
  }
}

function enqueue(hash: string): void {
  const state = getState();

  if (!state.queue.includes(hash)) {
    state.queue.push(hash);
  }

  void drain();
}

// ------------------------------------------------------------------
// Public API
// ------------------------------------------------------------------

async function ensure(items: MosaicItem[]): Promise<PlanMosaic> {
  const hash = mosaicHash(items);
  let row = await prisma.mosaicRender.findUnique({ where: { hash } });

  if (!row) {
    row = await prisma.mosaicRender.create({
      data: { hash, items: items as unknown as Prisma.InputJsonValue, status: "PENDING" },
    });
    enqueue(hash);
  } else if (row.status === "READY" && !fs.existsSync(mosaicFilePath(hash))) {
    // The file is gone (new server folder, cleanup): render it again.
    row = await prisma.mosaicRender.update({ where: { hash }, data: { status: "PENDING" } });
    enqueue(hash);
  } else if (row.status === "FAILED" && Date.now() - row.updatedAt.getTime() > RETRY_FAILED_MS) {
    row = await prisma.mosaicRender.update({ where: { hash }, data: { status: "PENDING" } });
    enqueue(hash);
  } else if (row.status === "PENDING" || row.status === "RENDERING") {
    // Safety net: a restart may have dropped the in-memory queue.
    if (!getState().queue.includes(hash) && !getState().working) {
      enqueue(hash);
    }
  }

  return { status: row.status, url: row.status === "READY" ? mosaicUrl(hash) : null };
}

/**
 * Sets plan.mosaic on every plan. Never throws: a mosaic problem must not stop a TV from
 * getting its plan (it just falls back to the tile grid).
 */
export async function attachMosaics(plans: Iterable<BroadcastPlan>): Promise<void> {
  const cache = new Map<string, PlanMosaic>();

  for (const plan of plans) {
    plan.mosaic = null;

    const items = itemsOf(plan.exercises);
    if (!items) continue;

    try {
      const hash = mosaicHash(items);
      let mosaic = cache.get(hash);

      if (!mosaic) {
        mosaic = await ensure(items);
        cache.set(hash, mosaic);
      }

      plan.mosaic = mosaic;
    } catch (error) {
      console.error("[mosaic] attach failed", error);
    }
  }
}

/** Start rendering now (admin saved a broadcast) without waiting for a TV to ask. */
export function prewarmMosaics(plans: Iterable<BroadcastPlan>): void {
  void attachMosaics([...plans]).catch((error) => console.error("[mosaic] prewarm failed", error));
}

/** server.ts registers this once, so a finished render can be pushed to the TVs. */
export function setMosaicNotifier(notifier: (hash: string) => Promise<void>): void {
  getState().notifier = notifier;
}

/** Call once at startup: re-queue renders interrupted by a restart. */
export async function resumeMosaicJobs(): Promise<void> {
  try {
    const rows = await prisma.mosaicRender.findMany({
      where: { status: { in: ["PENDING", "RENDERING"] } },
      select: { hash: true },
    });

    rows.forEach((row) => enqueue(row.hash));
  } catch (error) {
    // Never stop the server from starting (for example: the migration has not run yet).
    console.error("[mosaic] could not resume pending renders:", error);
  }
}