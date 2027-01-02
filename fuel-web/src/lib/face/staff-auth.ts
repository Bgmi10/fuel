import "server-only";
import type { NextRequest } from "next/server";
import { prisma } from "@/prisma";

const ALLOWED = ["ADMIN", "MANAGER", "STAFF"];

/**
 * Reuses your own /api/admin/session check. The URL is fixed to this server
 * (never taken from request headers), and role/branch are read from the database.
 * If you have a server-side admin helper, call it here instead.
 */
export async function getScannerStaff(req: NextRequest) {
  const base = process.env.INTERNAL_APP_URL || `http://127.0.0.1:${process.env.PORT || 3001}`;
  const res = await fetch(`${base}/api/admin/session`, {
    headers: { cookie: req.headers.get("cookie") ?? "" },
    cache: "no-store",
  });
  if (!res.ok) return null;

  const body = await res.json().catch(() => null);
  const session = body?.user ?? body?.data?.user ?? body?.data;
  const where = session?.id ? { id: String(session.id) } : session?.email ? { email: String(session.email) } : null;
  if (!where) return null;

  const user = await prisma.user.findUnique({ where, select: { id: true, role: true, branchId: true } });
  return user && ALLOWED.includes(user.role) ? user : null;
}
