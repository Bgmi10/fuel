import { NextRequest, NextResponse } from "next/server";
import { createFaceCloud } from "@/src/lib/face/aws";
import { faceConfig } from "@/src/lib/face/config";
import { errors, FaceError } from "@/src/lib/face/errors";
import { getAuthenticatedMemberId } from "@/src/lib/face/member-auth";
import { searchFaces } from "@/src/lib/face/search";
import { MAX_IMAGE_BYTES } from "@/src/lib/face/service";
import { faceStore } from "@/src/lib/face/store";
import { verifyFace } from "@/src/lib/face/verify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const lastCall = new Map<string, number>();

// Test route: checks the photo against the LOGGED-IN member only.
export async function POST(req: NextRequest) {
  // Off unless switched on. Leave unset in production.
  if (process.env.FACE_TEST_ENABLED !== "1") return new NextResponse(null, { status: 404 });

  try {
    const site = req.headers.get("sec-fetch-site");
    if (site && site !== "same-origin") throw new FaceError("FORBIDDEN", 403, "Request not allowed.");

    const memberId = await getAuthenticatedMemberId(req);
    if (!memberId) throw new FaceError("UNAUTHORIZED", 401, "Please log in again.");
    if (!(await faceStore.isMemberAllowed(memberId))) throw errors.notAllowed();

    // Every check is a paid AWS call
    if (Date.now() - (lastCall.get(memberId) ?? 0) < 3000) {
      throw new FaceError("RATE_LIMITED", 429, "Wait a few seconds and try again.");
    }
    lastCall.set(memberId, Date.now());

    if (Number(req.headers.get("content-length")) > MAX_IMAGE_BYTES + 100_000) throw errors.tooLarge();
    const file = (await req.formData().catch(() => null))?.get("image");
    if (!(file instanceof File)) throw errors.fileType();
    if (file.size > MAX_IMAGE_BYTES) throw errors.tooLarge();

    const cloud = createFaceCloud();
    const data = await verifyFace(
      {
        row: await faceStore.get(memberId),
        collectionId: faceConfig().collectionId,
        detectFaces: cloud.detectFaces,
        searchFaces,
      },
      new Uint8Array(await file.arrayBuffer()), // not stored anywhere
    );
    return NextResponse.json({ success: true, data });
  } catch (error) {
    if (error instanceof FaceError) {
      return NextResponse.json({ success: false, code: error.code, message: error.message }, { status: error.status });
    }
    console.error("[face-verify] failed:", error instanceof Error ? `${error.name}: ${error.message}` : error);
    return NextResponse.json({ success: false, message: "Something went wrong. Check the server log." }, { status: 500 });
  }
}
