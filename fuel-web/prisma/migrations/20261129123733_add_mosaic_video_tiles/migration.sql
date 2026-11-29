-- CreateEnum
CREATE TYPE "MosaicStatus" AS ENUM ('PENDING', 'RENDERING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "MosaicRender" (
    "hash" TEXT NOT NULL,
    "status" "MosaicStatus" NOT NULL DEFAULT 'PENDING',
    "items" JSONB NOT NULL,
    "durationMs" INTEGER,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MosaicRender_pkey" PRIMARY KEY ("hash")
);
