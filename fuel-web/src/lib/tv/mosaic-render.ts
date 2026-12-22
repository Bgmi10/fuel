/**
 * Builds ONE 1280x646 H.264 video out of N exercise clips (a tile grid), so a weak TV only has
 * to decode a single easy stream. 1280x646 matches the TV area between header and progress bar.
 *
 *  - Grid maths as in gridColumns(); thin gap between tiles only, a short last row stretches to full width.
 *  - No title or number overlay on video tiles.
 *  - Every clip is retimed by a few percent so each one ends exactly when the mosaic ends:
 *    the mosaic loops with no visible jump.
 *  - No audio. H.264 Main level 3.1 (the profile your TV already plays).
 *
 * Pure Node: no Next.js, no Prisma. Needs ffmpeg + ffprobe on the PATH and the DejaVu font
 * (sudo apt install -y ffmpeg fonts-dejavu-core).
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
  process.env.MOSAIC_FONT || "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";

// Loop length search window (seconds). Shorter = faster render, longer = less retiming.
const MIN_LOOP_S = 6;
const MAX_LOOP_S = 24;

/** Bump to force every cached mosaic to render again (layout or encoder change). */
const PROFILE_VERSION = 5;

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

function run(cmd: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-8000);
    });

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });

    child.on("close", (code, signal) => {
      clearTimeout(timer);

      const elapsed = ((Date.now() - started) / 1000).toFixed(1);

      console.log(
        `[mosaic] process finished: code=${code}, signal=${signal}, timeout=${timedOut}, elapsed=${elapsed}s`
      );

      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `${cmd} exited code=${code}, signal=${signal}, timeout=${timedOut}: ${stderr}`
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
      (error, stdout) => resolve(error ? 0 : parseFloat(stdout) || 0)
    );
  });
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

export interface RenderInfo {
  width: number;
  height: number;
  durationMs: number;
}

/** Renders `clips` (tile order) into outFile (written atomically). */
export async function renderMosaic(
  clips: MosaicClip[],
  outFile: string,
  options: { timeoutMs?: number; threads?: number } = {}
): Promise<RenderInfo> {
  const { timeoutMs = 240_000, threads = 2 } = options;

  if (clips.length === 0) throw new Error("No tiles to render");

  const rects = layout(clips.length);
  const durations = await Promise.all(clips.map((clip) => (clip.file ? probeDuration(clip.file) : 0)));
  const { duration, factors } = fitLoop(durations);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "mosaic-"));
  const inputArgs: string[] = [];
  const chains: string[] = [];
  let overlayChain = `color=c=${BG}:s=${MOSAIC_W}x${MOSAIC_H}:r=${FPS}:d=${duration}[bg]`;
  let last = "bg";

  try {
    clips.forEach((clip, i) => {
      const r = rects[i];
      const textFile = path.join(workDir, `name-${i}.txt`);

      if (clip.file) {
        inputArgs.push("-stream_loop", "-1", "-i", clip.file);

        // Fill (crop) only when little gets cut off, otherwise show the whole video.
        const fill = Math.abs(Math.log(r.w / r.h / (16 / 9))) < 0.2;
        const fit = fill
          ? `scale=${r.w}:${r.h}:force_original_aspect_ratio=increase,crop=${r.w}:${r.h}`
          : `scale=${r.w}:${r.h}:force_original_aspect_ratio=decrease,` +
            `pad=${r.w}:${r.h}:(ow-iw)/2:(oh-ih)/2:color=${TILE_BG}`;

        chains.push(
          `[${i}:v]setpts=PTS*${factors[i].toFixed(5)},fps=${FPS},${fit},setsar=1[t${i}]`
        );
      } else {
        fs.writeFileSync(textFile, wrapName(clip.name));
        inputArgs.push("-f", "lavfi", "-i", `color=c=${TILE_BG}:s=${r.w}x${r.h}:r=${FPS}`);
        chains.push(
          `[${i}:v]drawtext=fontfile=${FONT}:textfile=${textFile}:expansion=none` +
            `:fontsize=${Math.round(r.h * 0.09)}:fontcolor=white:line_spacing=8` +
            `:x=(w-text_w)/2:y=(h-text_h)/2[t${i}]`
        );
      }

      overlayChain += `;[${last}][t${i}]overlay=${r.x}:${r.y}[o${i}]`;
      last = `o${i}`;
    });

    const filter = `${chains.join(";")};${overlayChain};[${last}]format=yuv420p[v]`;
    const tmpOut = `${outFile}.part.mp4`;

    const args = [
      "-n", "10", "ffmpeg",
      "-nostdin", "-y", "-loglevel", "error",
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

    // `nice` keeps the render from starving the live app on the same server.
    await run("nice", args, timeoutMs);
    fs.renameSync(tmpOut, outFile);

    return { width: MOSAIC_W, height: MOSAIC_H, durationMs: Math.round(duration * 1000) };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}