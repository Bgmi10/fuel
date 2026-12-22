import { NextRequest } from "next/server";

import { adInputSchema, adListQuerySchema } from "@/src/lib/tv/ad-contracts";
import { createAd, listAds } from "@/src/lib/tv/ad-service";
import { handleError, ok, readBody, readQuery } from "@/src/lib/tv/http";

/** GET /api/ads?format=&kind=&active= */
export async function GET(req: NextRequest) {
  try {
    return ok(await listAds(readQuery(req, adListQuerySchema)));
  } catch (error) {
    return handleError(error, "GET /api/ads");
  }
}

/** POST /api/ads. The file is already on S3; this saves its details. */
export async function POST(req: NextRequest) {
  try {
    const input = await readBody(req, adInputSchema);
    return ok(await createAd(input), 201);
  } catch (error) {
    return handleError(error, "POST /api/ads");
  }
}