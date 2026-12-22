import { NextRequest } from "next/server";

import { adPatchSchema } from "@/src/lib/tv/ad-contracts";
import { deleteAd, updateAd } from "@/src/lib/tv/ad-service";
import { handleError, ok, readBody, type IdParams } from "@/src/lib/tv/http";

export async function PATCH(req: NextRequest, { params }: IdParams) {
  try {
    const { id } = await params;
    const patch = await readBody(req, adPatchSchema);
    return ok(await updateAd(id, patch));
  } catch (error) {
    return handleError(error, "PATCH /api/ads/[id]");
  }
}

export async function DELETE(_req: NextRequest, { params }: IdParams) {
  try {
    const { id } = await params;
    await deleteAd(id);
    return ok({ deleted: true });
  } catch (error) {
    return handleError(error, "DELETE /api/ads/[id]");
  }
}