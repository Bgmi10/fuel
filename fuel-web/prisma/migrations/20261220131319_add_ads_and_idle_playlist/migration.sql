-- CreateEnum
CREATE TYPE "AdKind" AS ENUM ('IMAGE', 'VIDEO');

-- CreateEnum
CREATE TYPE "AdFormat" AS ENUM ('FULLSCREEN', 'L_SHAPE');

-- CreateEnum
CREATE TYPE "IdleItemKind" AS ENUM ('IMAGE', 'VIDEO', 'IDLE_SCREEN');

-- AlterTable
ALTER TABLE "WorkoutBroadcast" ADD COLUMN     "idleScreenSeconds" INTEGER NOT NULL DEFAULT 10,
ADD COLUMN     "lShapeAdId" TEXT,
ADD COLUMN     "lShapeImageUrl" TEXT,
ADD COLUMN     "lShapeScalePercent" INTEGER NOT NULL DEFAULT 75;

-- CreateTable
CREATE TABLE "Ad" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "AdKind" NOT NULL,
    "format" "AdFormat" NOT NULL DEFAULT 'FULLSCREEN',
    "mediaUrl" TEXT NOT NULL,
    "thumbnailUrl" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "durationSeconds" INTEGER,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Ad_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkoutBroadcastIdleItem" (
    "id" TEXT NOT NULL,
    "broadcastId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "kind" "IdleItemKind" NOT NULL,
    "durationSeconds" INTEGER NOT NULL,
    "mediaUrl" TEXT,
    "thumbnailUrl" TEXT,
    "adId" TEXT,

    CONSTRAINT "WorkoutBroadcastIdleItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Ad_format_isActive_idx" ON "Ad"("format", "isActive");

-- CreateIndex
CREATE INDEX "WorkoutBroadcastIdleItem_adId_idx" ON "WorkoutBroadcastIdleItem"("adId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkoutBroadcastIdleItem_broadcastId_sortOrder_key" ON "WorkoutBroadcastIdleItem"("broadcastId", "sortOrder");

-- CreateIndex
CREATE INDEX "WorkoutBroadcast_lShapeAdId_idx" ON "WorkoutBroadcast"("lShapeAdId");

-- AddForeignKey
ALTER TABLE "WorkoutBroadcast" ADD CONSTRAINT "WorkoutBroadcast_lShapeAdId_fkey" FOREIGN KEY ("lShapeAdId") REFERENCES "Ad"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkoutBroadcastIdleItem" ADD CONSTRAINT "WorkoutBroadcastIdleItem_broadcastId_fkey" FOREIGN KEY ("broadcastId") REFERENCES "WorkoutBroadcast"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkoutBroadcastIdleItem" ADD CONSTRAINT "WorkoutBroadcastIdleItem_adId_fkey" FOREIGN KEY ("adId") REFERENCES "Ad"("id") ON DELETE SET NULL ON UPDATE CASCADE;
