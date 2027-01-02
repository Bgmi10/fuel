import { NextRequest, NextResponse } from "next/server";
import { createFaceCloud } from "@/src/lib/face/aws";
import { faceConfig } from "@/src/lib/face/config";
import { errors, FaceError } from "@/src/lib/face/errors";
import { getAuthenticatedMemberId } from "@/src/lib/face/member-auth";
import { deleteEnrollment, Deps, enrollFace, getStatus, MAX_IMAGE_BYTES } from "@/src/lib/face/service";
import { faceStore } from "@/src/lib/face/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// In-memory limit: fine for a single EC2 process.
const attempts = new Map<string, number[]>();
function rateLimit(memberId: string) {
  const now = Date.now();
  const recent = (attempts.get(memberId) ?? []).filter((t) => now - t < 10 * 60 * 1000);
  if (recent.length >= 10) {
    throw new FaceError("RATE_LIMITED", 429, "Too many attempts. Please try again in a few minutes.");
  }
  attempts.set(memberId, [...recent, now]);
}

async function handle(req: NextRequest, action: (deps: Deps, memberId: string) => Promise<{ status: string }>) {
  try {
    // Block cross-site requests that would ride on the member's cookie.
    const site = req.headers.get("sec-fetch-site");
    if (req.method !== "GET" && site && site !== "same-origin") {
      throw new FaceError("FORBIDDEN", 403, "Request not allowed.");
    }

    const memberId = await getAuthenticatedMemberId(req);
    if (!memberId) throw new FaceError("UNAUTHORIZED", 401, "Please log in again.");

    const deps: Deps = { store: faceStore, cloud: createFaceCloud(), collectionId: faceConfig().collectionId };
    const data = await action(deps, memberId);
    return NextResponse.json(
      { success: true, data },
      { status: data.status === "DELETION_PENDING" && req.method === "DELETE" ? 202 : 200 },
    );
  } catch (error) {
    if (error instanceof FaceError) {
      return NextResponse.json({ success: false, code: error.code, message: error.message }, { status: error.status });
    }
    console.error("[face] request failed", error instanceof Error ? error.name : "unknown");
    return NextResponse.json(
      { success: false, code: "SERVER_ERROR", message: "Something went wrong. Please try again." },
      { status: 500 },
    );
  }
}

export const GET = (req: NextRequest) => handle(req, getStatus);

export const DELETE = (req: NextRequest) => handle(req, deleteEnrollment);

// multipart/form-data: image (JPEG), consent="true", replace="true" (optional)
export const POST = (req: NextRequest) =>
  handle(req, async (deps, memberId) => {
    rateLimit(memberId);
    const length = Number(req.headers.get("content-length"));
    if (!length || length > MAX_IMAGE_BYTES + 100_000) throw errors.tooLarge();

    const form = await req.formData().catch(() => null);
    const file = form?.get("image");
    if (!(file instanceof File) || file.type !== "image/jpeg") throw errors.fileType();
    if (file.size > MAX_IMAGE_BYTES) throw errors.tooLarge();

    return enrollFace(deps, memberId, new Uint8Array(await file.arrayBuffer()), {
      consent: form?.get("consent") === "true",
      replace: form?.get("replace") === "true",
    });
  });
