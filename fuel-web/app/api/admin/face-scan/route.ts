import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/prisma";
import { createFaceCloud } from "@/src/lib/face/aws";
import { checkInMember } from "@/src/lib/face/checkin";
import { faceConfig } from "@/src/lib/face/config";
import { FaceError } from "@/src/lib/face/errors";
import { searchFaces } from "@/src/lib/face/search";
import { assertUsableFace, MAX_IMAGE_BYTES } from "@/src/lib/face/service";
import { getScannerStaff } from "@/src/lib/face/staff-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PASS = 95;
const lastScan = new Map<string, number>();

const fail = (message: string, status = 200, code?: string) =>
  NextResponse.json({ allowed: false, message, code }, { status });

export async function POST(req: NextRequest) {
  try {
    const site = req.headers.get("sec-fetch-site");
    if (site && site !== "same-origin") return fail("Request not allowed.", 403);

    const staff = await getScannerStaff(req);
    if (!staff) return fail("Please log in as staff.", 401);

    if (Date.now() - (lastScan.get(staff.id) ?? 0) < 2000) return fail("Wait a moment and scan again.", 429);
    lastScan.set(staff.id, Date.now());

    if (Number(req.headers.get("content-length")) > MAX_IMAGE_BYTES + 100_000) return fail("Photo is too large.", 413);
    const file = (await req.formData().catch(() => null))?.get("image");
    if (!(file instanceof File) || file.size > MAX_IMAGE_BYTES) return fail("No valid photo received.", 400);
    const image = new Uint8Array(await file.arrayBuffer()); // not stored

    assertUsableFace(await createFaceCloud().detectFaces(image));

    const candidates = (await searchFaces(image)).filter((c) => c.similarity >= PASS);
    const matches = await prisma.memberFace.findMany({
      where: {
        faceId: { in: candidates.map((c) => c.faceId) },
        status: "ACTIVE",
        collectionId: faceConfig().collectionId,
      },
      select: { memberId: true },
    });
    if (matches.length === 0) return fail("Face not recognised.");
    // Twins or a duplicate registration: let security decide
    if (matches.length > 1) return fail("More than one member matches. Please verify manually.");

    const { memberId } = matches[0];
    const result = await checkInMember(prisma, memberId, staff.branchId);
    if (result.allowed) {
      await prisma.memberFace
        .update({ where: { memberId }, data: { lastVerifiedAt: new Date() } })
        .catch(() => console.error("[face-scan] lastVerifiedAt not saved"));
    }
    return NextResponse.json(result);
  } catch (error) {
    // Photo problems keep status 200; the code tells the scanner to retry
    if (error instanceof FaceError) return fail(error.message, 200, error.code);
    console.error("[face-scan] failed:", error instanceof Error ? `${error.name}: ${error.message}` : error);
    return fail("Something went wrong. Check the server log.", 500);
  }
}
