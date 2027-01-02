import "server-only";
import { randomUUID } from "node:crypto";
import { prisma } from "@/prisma";
import type { FaceStore } from "./types";
import { Prisma } from "@prisma/client";

const LOCK_MS = 2 * 60 * 1000;

export const faceStore: FaceStore = {
  async isMemberAllowed(memberId) {
    const member = await prisma.member.findUnique({ where: { id: memberId }, select: { status: true } });
    return member?.status === "ACTIVE";
  },

  get(memberId) {
    return prisma.memberFace.findUnique({ where: { memberId } });
  },

  async lock(memberId, consentVersion) {
    const token = randomUUID();
    const now = new Date();
    try {
      await prisma.memberFace.create({
        data: { memberId, consentVersion, consentAt: now, lockToken: token, lockedAt: now },
      });
      return token;
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
    }
    const { count } = await prisma.memberFace.updateMany({
      where: {
        memberId,
        OR: [{ lockedAt: null }, { lockedAt: { lt: new Date(now.getTime() - LOCK_MS) } }],
      },
      data: { lockToken: token, lockedAt: now },
    });
    return count === 1 ? token : null;
  },

  async commit(memberId, token, data) {
    const now = new Date();
    const { count } = await prisma.memberFace.updateMany({
      where: { memberId, lockToken: token },
      data: { ...data, status: "ACTIVE", consentAt: now, enrolledAt: now, lockToken: null, lockedAt: null },
    });
    return count === 1;
  },

  async unlock(memberId, token) {
    // A first attempt that never got a face is marked FAILED.
    await prisma.memberFace.updateMany({
      where: { memberId, lockToken: token, faceId: null, status: "PENDING" },
      data: { status: "FAILED" },
    });
    await prisma.memberFace.updateMany({
      where: { memberId, lockToken: token },
      data: { lockToken: null, lockedAt: null },
    });
  },

  async markDeletionPending(memberId, token) {
    await prisma.memberFace.updateMany({
      where: { memberId, lockToken: token },
      data: { status: "DELETION_PENDING" },
    });
  },

  async remove(memberId, token) {
    await prisma.memberFace.deleteMany({ where: { memberId, lockToken: token } });
  },

  async addCleanup(memberId, item) {
    await prisma.faceCleanup.create({ data: { memberId, ...item } });
  },

  listCleanup(memberId) {
    return prisma.faceCleanup.findMany({ where: { memberId } });
  },

  async removeCleanup(id) {
    await prisma.faceCleanup.deleteMany({ where: { id } });
  },
};
