-- CreateEnum
CREATE TYPE "FaceEnrollmentStatus" AS ENUM ('PENDING', 'ACTIVE', 'FAILED', 'DELETION_PENDING');

-- CreateTable
CREATE TABLE "MemberFace" (
    "id" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "faceId" TEXT,
    "collectionId" TEXT,
    "s3ObjectKey" TEXT,
    "status" "FaceEnrollmentStatus" NOT NULL DEFAULT 'PENDING',
    "consentAt" TIMESTAMP(3) NOT NULL,
    "consentVersion" TEXT NOT NULL,
    "lockToken" TEXT,
    "lockedAt" TIMESTAMP(3),
    "enrolledAt" TIMESTAMP(3),
    "lastVerifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MemberFace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FaceCleanup" (
    "id" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "faceId" TEXT,
    "collectionId" TEXT NOT NULL,
    "s3ObjectKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FaceCleanup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MemberFace_memberId_key" ON "MemberFace"("memberId");

-- CreateIndex
CREATE UNIQUE INDEX "MemberFace_faceId_key" ON "MemberFace"("faceId");

-- CreateIndex
CREATE INDEX "FaceCleanup_memberId_idx" ON "FaceCleanup"("memberId");

-- AddForeignKey
ALTER TABLE "MemberFace" ADD CONSTRAINT "MemberFace_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "Member"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
