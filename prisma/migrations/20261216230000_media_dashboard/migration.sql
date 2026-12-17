ALTER TYPE "UserRole" ADD VALUE 'MEDIA';

CREATE TYPE "MediaKind" AS ENUM ('event', 'announcement', 'resource', 'contact');
CREATE TYPE "MediaReply" AS ENUM ('going', 'maybe', 'declined');

CREATE TABLE "MediaPost" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "kind" "MediaKind" NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "imageUrl" TEXT NOT NULL,
  "imageType" TEXT,
  "imageBytes" BYTEA,
  "url" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "location" TEXT NOT NULL,
  "start" TIMESTAMP(3),
  "end" TIMESTAMP(3),
  "published" BOOLEAN NOT NULL DEFAULT false,
  "featured" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "updatedById" TEXT REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "MediaPost_published_event_dates" CHECK (
    NOT "published" OR "kind" <> 'event' OR ("start" IS NOT NULL AND "end" IS NOT NULL AND "end" > "start")
  )
);

CREATE TABLE "MediaRsvp" (
  "postId" TEXT NOT NULL REFERENCES "MediaPost"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "reply" "MediaReply" NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("postId", "userId")
);

CREATE INDEX "MediaPost_published_kind_end_idx" ON "MediaPost"("published", "kind", "end");
CREATE INDEX "MediaPost_updatedById_idx" ON "MediaPost"("updatedById");
CREATE INDEX "MediaRsvp_userId_idx" ON "MediaRsvp"("userId");

-- All access is through the authenticated, server-side portal connection.
ALTER TABLE "MediaPost" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MediaRsvp" ENABLE ROW LEVEL SECURITY;
