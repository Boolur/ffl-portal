BEGIN;
-- AlterTable
ALTER TABLE "MediaPost" ADD COLUMN "audience" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN "eventType" TEXT NOT NULL DEFAULT 'event',
ADD COLUMN "inviteOnPublish" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "phone" TEXT NOT NULL DEFAULT '',
ADD COLUMN "preset" TEXT NOT NULL DEFAULT '',
ADD COLUMN "recipientIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "MediaAsset" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "cover" BOOLEAN NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "MediaAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaUpload" (
    "id" TEXT NOT NULL,
    "editorId" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "cover" BOOLEAN NOT NULL,
    "cancelled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaUpload_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaBranchMember" (
    "userId" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MediaBranchMember_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "MediaInvite" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'queued',
    "method" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MediaInvite_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MediaAsset_path_key" ON "MediaAsset"("path");

-- CreateIndex
CREATE INDEX "MediaAsset_postId_position_idx" ON "MediaAsset"("postId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "MediaUpload_path_key" ON "MediaUpload"("path");

-- CreateIndex
CREATE INDEX "MediaUpload_createdAt_idx" ON "MediaUpload"("createdAt");

-- CreateIndex
CREATE INDEX "MediaInvite_state_nextAttemptAt_idx" ON "MediaInvite"("state", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "MediaInvite_postId_userId_revision_key" ON "MediaInvite"("postId", "userId", "revision");

-- AddForeignKey
ALTER TABLE "MediaAsset" ADD CONSTRAINT "MediaAsset_postId_fkey" FOREIGN KEY ("postId") REFERENCES "MediaPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE "MediaAsset" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MediaUpload" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MediaBranchMember" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MediaInvite" ENABLE ROW LEVEL SECURITY;

-- Classify existing categories for the calendar without scheduling invitations.
UPDATE "MediaPost" SET "eventType" = 'holiday' WHERE kind = 'event' AND lower(category) = 'holiday';
UPDATE "MediaPost" SET "eventType" = 'social' WHERE kind = 'event' AND lower(category) IN ('social', 'team social');
COMMIT;
