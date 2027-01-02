/** Face box as fractions of the visible camera picture. */
export type Box = { x: number; y: number; width: number; height: number };

export type Framing = { ok: boolean; present: boolean; hint: string };

/** Decides, free and in the browser, whether a frame is worth sending to AWS. */
export function assessFraming(boxes: Box[]): Framing {
  const no = (hint: string, present = true) => ({ ok: false, present, hint });
  const near = boxes.filter((b) => b.width >= 0.15); // ignore people far behind
  if (near.length === 0) return boxes.length ? no("Move closer") : no("Look at the camera", false);
  if (near.length > 1) return no("One person at a time");
  const f = near[0];
  if (f.width < 0.3 || f.height < 0.27) return no("Move closer");
  if (f.width > 0.85) return no("Move back a little");
  if (Math.abs(f.x + f.width / 2 - 0.5) > 0.18 || Math.abs(f.y + f.height / 2 - 0.47) > 0.2) {
    return no("Center your face in the oval");
  }
  return { ok: true, present: true, hint: "Hold still" };
}

/** The part of the video that object-cover actually shows. */
export function visibleRegion(videoW: number, videoH: number, boxW: number, boxH: number) {
  const aspect = boxW / boxH;
  const width = videoW / videoH > aspect ? videoH * aspect : videoW;
  const height = videoW / videoH > aspect ? videoH : videoW / aspect;
  return { x: (videoW - width) / 2, y: (videoH - height) / 2, width, height };
}

export type Outcome = "granted" | "warning" | "denied" | "retry" | "error" | "auth";

export function classify(status: number, body: { allowed?: boolean; reason?: string; code?: string }): Outcome {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "retry";
  if (status >= 500) return "error";
  if (body.allowed) return "granted";
  if (body.reason === "ALREADY_CHECKED_IN") return "warning";
  if (["NO_FACE", "MULTIPLE_FACES", "POOR_QUALITY"].includes(body.code ?? "")) return "retry";
  return status >= 400 ? "error" : "denied";
}
