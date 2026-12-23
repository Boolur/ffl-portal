-- Keep this concurrent build in its own migration. Match the pressure
-- check in reserve_read without indexing each new, unfinished reservation.
CREATE INDEX CONCURRENTLY "AriveTransportRequest_pressure_idx"
  ON public."AriveTransportRequest" ("connectionId", "keyFingerprint", "finishedAt")
  WHERE "finishedAt" IS NOT NULL
    AND ("statusCode" IS NULL OR "statusCode" IN (408, 429)
         OR "statusCode" >= 500 OR "responseMs" >= 5000);
