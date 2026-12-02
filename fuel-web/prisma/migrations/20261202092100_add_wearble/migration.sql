-- CreateTable
CREATE TABLE "HeartRateSession" (
    "id" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "branchId" TEXT,
    "bandCode" TEXT NOT NULL,
    "dateKey" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "lastActivityAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activeSeconds" INTEGER NOT NULL DEFAULT 0,
    "avgHr" INTEGER NOT NULL DEFAULT 0,
    "maxHr" INTEGER NOT NULL DEFAULT 0,
    "maxHrUsed" INTEGER,
    "calories" INTEGER NOT NULL DEFAULT 0,
    "z1Sec" INTEGER NOT NULL DEFAULT 0,
    "z2Sec" INTEGER NOT NULL DEFAULT 0,
    "z3Sec" INTEGER NOT NULL DEFAULT 0,
    "z4Sec" INTEGER NOT NULL DEFAULT 0,
    "z5Sec" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HeartRateSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HeartRateSample" (
    "sessionId" TEXT NOT NULL,
    "ts" TIMESTAMP(3) NOT NULL,
    "bpm" INTEGER NOT NULL,

    CONSTRAINT "HeartRateSample_pkey" PRIMARY KEY ("sessionId","ts")
);

-- CreateIndex
CREATE INDEX "HeartRateSession_memberId_startedAt_idx" ON "HeartRateSession"("memberId", "startedAt");

-- CreateIndex
CREATE INDEX "HeartRateSession_branchId_dateKey_idx" ON "HeartRateSession"("branchId", "dateKey");

-- CreateIndex
CREATE INDEX "HeartRateSession_bandCode_endedAt_idx" ON "HeartRateSession"("bandCode", "endedAt");

-- AddForeignKey
ALTER TABLE "HeartRateSession" ADD CONSTRAINT "HeartRateSession_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "Member"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HeartRateSession" ADD CONSTRAINT "HeartRateSession_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HeartRateSample" ADD CONSTRAINT "HeartRateSample_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "HeartRateSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
