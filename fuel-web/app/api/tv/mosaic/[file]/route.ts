import fs from "node:fs";
import { Readable } from "node:stream";

import { NextRequest } from "next/server";

import { mosaicFilePath, parseByteRange } from "@/src/lib/tv/mosaic-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Serves a rendered mosaic video (with Range support: ExoPlayer needs it to loop).
 * The file name is the content hash, so the URL never changes meaning and can be cached forever.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  const match = /^([a-f0-9]{40})\.mp4$/.exec(file);

  if (!match) {
    return new Response("Not found", { status: 404 });
  }

  const filePath = mosaicFilePath(match[1]);
  let size: number;

  try {
    size = (await fs.promises.stat(filePath)).size;
  } catch {
    return new Response("Not found", { status: 404 });
  }

  const headers: Record<string, string> = {
    "Content-Type": "video/mp4",
    "Accept-Ranges": "bytes",
    "Cache-Control": "public, max-age=31536000, immutable",
  };

  const rangeHeader = req.headers.get("range");
  const range = parseByteRange(rangeHeader, size);

  if (rangeHeader && !range) {
    return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
  }

  const start = range?.start ?? 0;
  const end = range?.end ?? size - 1;
  const stream = Readable.toWeb(fs.createReadStream(filePath, { start, end })) as unknown as ReadableStream;

  return new Response(stream, {
    status: range ? 206 : 200,
    headers: {
      ...headers,
      "Content-Length": String(end - start + 1),
      ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
    },
  });
}