/**
 * Builds ONE 1280x646 H.264 video out of N exercise clips (a tile grid), so a weak TV only has
 * to decode a single easy stream. 1280x646 matches the TV area between header and progress bar.
 *
 *  - Grid maths as in gridColumns(); thin gap between tiles only, a short last row stretches to full width.
 *  - A number badge (1, 2, 3 ...) in the top right corner of every tile. No titles on video tiles.
 *  - Every clip is retimed by a few percent so each one ends exactly when the mosaic ends:
 *    the mosaic loops with no visible jump.
 *  - No audio. H.264 Main level 3.1 (the profile your TV already plays).
 *  - A stall watchdog kills ffmpeg when it stops producing frames.
 *
 * Pure Node: no Next.js, no Prisma. Needs ffmpeg + ffprobe on the PATH and a bold font.
 *   Ubuntu:  sudo apt install -y ffmpeg fonts-dejavu-core
 *   Windows: Arial Bold is used. MOSAIC_FONT in .env overrides the font on both.
 */
import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const MOSAIC_W = 1280;
export const MOSAIC_H = 646;

const FPS = 30;
// Half of the line between two tiles, in px (keep it even). Outer edges have no gap.
const HALF_GAP = 4;
const BG = "0x0b0b0d"; // canvas colour
const TILE_BG = "0x1b1b1f"; // behind clips that do not fill their tile
const FONT =
  process.env.MOSAIC_FONT ||
  (process.platform === "win32"
    ? "C:/Windows/Fonts/arialbd.ttf"
    : "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf");

// Loop length search window (seconds). Shorter = faster render, longer = less retiming.
const MIN_LOOP_S = 6;
const MAX_LOOP_S = 24;

// Temp files older than this are leftovers of a crashed or killed render.
const STALE_MS = 60 * 60 * 1000;
const WORK_PREFIX = "fuel-mosaic-";

/** Bump to force every cached mosaic to render again (layout or encoder change). */
const PROFILE_VERSION = 6;

export interface MosaicItem {
  /** null => name-only tile */
  videoUrl: string | null;
  name: string;
}

export interface MosaicClip {
  /** local mp4; omit for a name-only tile */
  file?: string;
  name: string;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

// ---- Layout ----------------------------------------------------------------------------
export function gridColumns(count: number, widthPx: number, heightPx: number): number {
  if (count <= 1) return 1;

  const target = 16 / 9;
  let best = 1;
  let bestScore = Infinity;

  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);
    const ratio = widthPx / columns / (heightPx / rows);
    const score = Math.abs(Math.log(ratio / target));

    if (score < bestScore - 1e-4) {
      bestScore = score;
      best = columns;
    }
  }

  return best;
}

const even = (n: number) => Math.max(0, Math.floor(n / 2) * 2);

/** Rectangles, edge to edge on the outside, of every tile (all even numbers, as H.264 needs). */
export function layout(count: number): Rect[] {
  const columns = gridColumns(count, MOSAIC_W, MOSAIC_H);
  const rows = Math.ceil(count / columns);
  const cellH = MOSAIC_H / rows;

  return Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / columns);
    const column = i % columns;
    const inRow = row === rows - 1 ? count - row * columns : columns;
    const cellW = MOSAIC_W / inRow;
    const x = even(cellW * column);
    const y = even(cellH * row);

    const left = column > 0 ? HALF_GAP : 0;
    const right = column < inRow - 1 ? HALF_GAP : 0;
    const top = row > 0 ? HALF_GAP : 0;
    const bottom = row < rows - 1 ? HALF_GAP : 0;

    return {
      x: x + left,
      y: y + top,
      w: even(cellW * (column + 1)) - x - left - right,
      h: even(cellH * (row + 1)) - y - top - bottom,
    };
  });
}

// ---- Cache key -------------------------------------------------------------------------
/** Same tiles in the same order => same hash => the finished video is reused. */
export function mosaicHash(items: MosaicItem[]): string {
  const payload = JSON.stringify({
    v: PROFILE_VERSION,
    W: MOSAIC_W,
    H: MOSAIC_H,
    items: items.map((item) => ({ u: item.videoUrl, n: item.name })),
  });

  return crypto.createHash("sha1").update(payload).digest("hex");
}

// ---- Loop fitting ----------------------------------------------------------------------
/**
 * Picks the mosaic length D and, for every clip, a speed factor f so that n whole loops of the
 * retimed clip equal D exactly (so every tile ends together with the mosaic).
 */
export function fitLoop(durations: number[]): { duration: number; factors: number[] } {
  const clips = durations.filter((d) => d > 0.2);

  if (clips.length === 0) {
    return { duration: MIN_LOOP_S, factors: durations.map(() => 1) };
  }

  let bestD = MIN_LOOP_S;
  let bestScore = Infinity;

  for (let D = MIN_LOOP_S; D <= MAX_LOOP_S + 1e-9; D += 0.25) {
    let worst = 0;

    for (const d of clips) {
      const n = Math.max(1, Math.round(D / d));
      worst = Math.max(worst, Math.abs(D / n / d - 1));
    }

    const score = worst + 0.004 * D; // slight preference for shorter, faster renders

    if (score < bestScore) {
      bestScore = score;
      bestD = D;
    }
  }

  const factors = durations.map((d) => {
    if (!(d > 0.2)) return 1;
    const n = Math.max(1, Math.round(bestD / d));
    return bestD / n / d;
  });

  return { duration: bestD, factors };
}

// ---- ffmpeg ----------------------------------------------------------------------------

/**
 * Runs ffmpeg at low priority. Kills it after `timeoutMs` in total, or when the output frame
 * count has not moved for `stallMs`. The args must include "-progress pipe:1".
 */
function runFfmpeg(args: string[], cwd: string, timeoutMs: number, stallMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn("ffmpeg", args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stderr = "";
    let reason = ""; // "timeout" or "stall" when we killed it
    let lastFrame = -1;
    let stallTimer: NodeJS.Timeout | undefined;

    // Keeps the render from starving the live app on the same server (works on Windows too).
    if (child.pid) {
      try {
        os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        // not allowed or already gone: render at normal priority
      }
    }

    const kill = (why: string) => {
      reason = reason || why;
      child.kill("SIGKILL");
    };

    const totalTimer = setTimeout(() => kill("timeout"), timeoutMs);

    const armStall = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => kill("stall"), stallMs);
    };
    armStall();

    child.stdout.on("data", (chunk: Buffer) => {
      for (const match of chunk.toString().matchAll(/^frame=\s*(\d+)/gm)) {
        const frame = Number(match[1]);
        if (frame > lastFrame) {
          lastFrame = frame;
          armStall();
        }
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-8000);
    });

    const stopTimers = () => {
      clearTimeout(totalTimer);
      clearTimeout(stallTimer);
    };

    child.on("error", (error) => {
      stopTimers();
      reject(error);
    });

    child.on("close", (code, signal) => {
      stopTimers();

      const elapsed = ((Date.now() - started) / 1000).toFixed(1);

      console.log(
        `[mosaic] process finished: code=${code}, signal=${signal}, killed=${reason || "no"}, frames=${lastFrame}, elapsed=${elapsed}s`
      );

      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `ffmpeg exited code=${code}, signal=${signal}, killed=${reason || "no"}: ${stderr}`
          )
        );
      }
    });
  });
}

function probeDuration(file: string): Promise<number> {
  return new Promise((resolve) => {
    execFile(
      "ffprobe",
      ["-v", "error", "-select_streams", "v:0", "-show_entries", "format=duration", "-of", "csv=p=0", file],
      { timeout: 30_000, windowsHide: true },
      (error, stdout) => resolve(error ? 0 : parseFloat(stdout) || 0)
    );
  });
}

// ---- Cleanup ---------------------------------------------------------------------------

/** Removes old entries of `dir` that match. Never throws: cleanup must not fail a render. */
function removeStale(dir: string, matches: (name: string) => boolean): void {
  let names: string[];

  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }

  for (const name of names) {
    if (!matches(name)) continue;
    const full = path.join(dir, name);

    try {
      if (Date.now() - fs.statSync(full).mtimeMs > STALE_MS) {
        fs.rmSync(full, { recursive: true, force: true });
      }
    } catch {
      // in use or already removed
    }
  }
}

/** Wrap a long exercise name into short lines for a name-only tile. */
function wrapName(name: string, width = 18): string {
  const lines: string[] = [];
  let line = "";

  for (const word of String(name).split(/\s+/)) {
    if ((line + " " + word).trim().length > width && line) {
      lines.push(line);
      line = word;
    } else {
      line = (line + " " + word).trim();
    }
  }

  if (line) lines.push(line);
  return lines.join("\n");
}

/** drawtext filter for the tile number in the top right corner. */
function numberBadge(number: number, tileHeight: number): string {
  const size = Math.min(64, Math.max(26, Math.round(tileHeight * 0.11)));

  return (
    `drawtext=fontfile=font.ttf:text='${number}':fontsize=${size}:fontcolor=white` +
    `:box=1:boxcolor=black@0.7:boxborderw=${Math.round(size * 0.3)}` +
    `:x=w-tw-${Math.round(size * 0.7)}:y=${Math.round(size * 0.4)}`
  );
}

export interface RenderInfo {
  width: number;
  height: number;
  durationMs: number;
}

/** Renders `clips` (tile order) into outFile (written atomically). */
export async function renderMosaic(
  clips: MosaicClip[],
  outFile: string,
  options: { timeoutMs?: number; stallMs?: number; threads?: number } = {}
): Promise<RenderInfo> {
  const { timeoutMs = 240_000, stallMs = 60_000, threads = 2 } = options;

  if (clips.length === 0) throw new Error("No tiles to render");

  const rects = layout(clips.length);
  const durations = await Promise.all(clips.map((clip) => (clip.file ? probeDuration(clip.file) : 0)));
  const { duration, factors } = fitLoop(durations);

  // ffmpeg runs inside workDir, so every path given to it from outside must be absolute.
  const finalOut = path.resolve(outFile);
  const tmpOut = `${finalOut}.${crypto.randomBytes(4).toString("hex")}.part.mp4`;

  removeStale(os.tmpdir(), (name) => name.startsWith(WORK_PREFIX));
  removeStale(path.dirname(finalOut), (name) => name.endsWith(".part.mp4"));

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), WORK_PREFIX));
  const inputArgs: string[] = [];
  const chains: string[] = [];
  let overlayChain = `color=c=${BG}:s=${MOSAIC_W}x${MOSAIC_H}:r=${FPS}:d=${duration}[bg]`;
  let last = "bg";

  try {
    // A local copy means no Windows drive colon or backslash ever appears inside the filter.
    fs.copyFileSync(FONT, path.join(workDir, "font.ttf"));

    clips.forEach((clip, i) => {
      const r = rects[i];
      const badge = numberBadge(i + 1, r.h);

      if (clip.file) {
        inputArgs.push("-stream_loop", "-1", "-i", path.resolve(clip.file));

        // Fill (crop) only when little gets cut off, otherwise show the whole video.
        const fill = Math.abs(Math.log(r.w / r.h / (16 / 9))) < 0.2;
        const fit = fill
          ? `scale=${r.w}:${r.h}:force_original_aspect_ratio=increase,crop=${r.w}:${r.h}`
          : `scale=${r.w}:${r.h}:force_original_aspect_ratio=decrease,` +
            `pad=${r.w}:${r.h}:(ow-iw)/2:(oh-ih)/2:color=${TILE_BG}`;

        chains.push(
          `[${i}:v]setpts=PTS*${factors[i].toFixed(5)},fps=${FPS},${fit},setsar=1,${badge}[t${i}]`
        );
      } else {
        const textFile = `name-${i}.txt`;
        fs.writeFileSync(path.join(workDir, textFile), wrapName(clip.name));
        inputArgs.push("-f", "lavfi", "-i", `color=c=${TILE_BG}:s=${r.w}x${r.h}:r=${FPS}`);
        chains.push(
          `[${i}:v]drawtext=fontfile=font.ttf:textfile=${textFile}:expansion=none` +
            `:fontsize=${Math.round(r.h * 0.09)}:fontcolor=white:line_spacing=8` +
            `:x=(w-text_w)/2:y=(h-text_h)/2,${badge}[t${i}]`
        );
      }

      overlayChain += `;[${last}][t${i}]overlay=${r.x}:${r.y}[o${i}]`;
      last = `o${i}`;
    });

    const filter = `${chains.join(";")};${overlayChain};[${last}]format=yuv420p[v]`;

    const args = [
      "-nostdin", "-y", "-loglevel", "error",
      "-nostats", "-progress", "pipe:1",
      "-threads", String(threads),
      ...inputArgs,
      "-filter_complex", filter,
      "-map", "[v]",
      "-t", duration.toFixed(3),
      "-c:v", "libx264",
      "-threads:v", String(threads),
      "-profile:v", "main", "-level", "3.1",
      "-preset", "veryfast", "-crf", "23", "-maxrate", "2500k", "-bufsize", "5000k",
      "-g", String(FPS * 2), "-keyint_min", String(FPS * 2), "-sc_threshold", "0",
      "-an", "-movflags", "+faststart",
      tmpOut,
    ];

    await runFfmpeg(args, workDir, timeoutMs, stallMs);
    fs.renameSync(tmpOut, finalOut);

    return { width: MOSAIC_W, height: MOSAIC_H, durationMs: Math.round(duration * 1000) };
  } finally {
    // tmpOut only still exists when the render or the rename failed.
    fs.rmSync(tmpOut, { force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}