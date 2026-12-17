BEGIN;
CREATE TABLE "MediaTeamsConnection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "encryptedGrant" TEXT NOT NULL,
    "connectedById" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
ALTER TABLE "MediaTeamsConnection" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "MediaTeamsConnection" FROM PUBLIC;
COMMIT;
