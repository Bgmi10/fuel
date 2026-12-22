/** Ads library: DB only. Files live on S3 (uploaded through /api/upload). */
import { prisma } from "@/prisma";

import type { AdInput, AdListQuery, AdPatch } from "./ad-contracts";
import { HttpError } from "./errors";

export function listAds(query: AdListQuery) {
  return prisma.ad.findMany({
    where: {
      ...(query.format ? { format: query.format } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.active ? { isActive: query.active === "true" } : {}),
    },
    orderBy: { createdAt: "desc" },
  });
}

export function createAd(input: AdInput) {
  return prisma.ad.create({
    data: { ...input, durationSeconds: input.durationSeconds ?? 10 },
  });
}

export async function updateAd(id: string, patch: AdPatch) {
  const ad = await prisma.ad.findUnique({ where: { id }, select: { kind: true } });

  if (!ad) {
    throw new HttpError(404, "Ad not found.");
  }

  if (patch.durationSeconds !== undefined && ad.kind === "VIDEO") {
    throw new HttpError(400, "A video ad's length is fixed.");
  }

  return prisma.ad.update({ where: { id }, data: patch });
}

/**
 * Safe while broadcasts use it: they keep their own snapshot (URL and length), and the
 * reference is set to null. The S3 file is NOT deleted, because those snapshots still play it.
 */
export async function deleteAd(id: string): Promise<void> {
  const result = await prisma.ad.deleteMany({ where: { id } });

  if (result.count === 0) {
    throw new HttpError(404, "Ad not found.");
  }
}