import "server-only";
import type { NextRequest } from "next/server";
// Point this at the file that exports getMemberSession.
import { getMemberSession } from "../../../app/utils/memberAuth";

/** Handles both the web cookie and the mobile Bearer token. */
export async function getAuthenticatedMemberId(req: NextRequest): Promise<string | null> {
  const member = await getMemberSession(req);
  return member?.id ?? null;
}
