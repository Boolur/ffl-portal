-- Additive and dormant until an operator enables accelerated Pilot collection.
ALTER TABLE "PilotAriveControl"
  ADD COLUMN "accelerated" boolean NOT NULL DEFAULT false,
  ADD COLUMN "acceleratedAt" timestamp(3),
  ADD COLUMN "fastScanEnabled" boolean NOT NULL DEFAULT false,
  ADD COLUMN "webhookEnabled" boolean NOT NULL DEFAULT false,
  ADD COLUMN "webhookState" jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN "webhookCheckedAt" timestamp(3);
ALTER TABLE "PilotAriveProjection"
  ADD COLUMN "fastCheckedAt" timestamp(3),
  ADD COLUMN "fastLeaseUntil" timestamp(3),
  ADD COLUMN "fastLeaseToken" text,
  ADD COLUMN "fastFailureCount" integer NOT NULL DEFAULT 0,
  ADD COLUMN "lastQueueMs" integer,
  ADD COLUMN "lastReadMs" integer,
  ADD COLUMN "lastIntervalMs" integer,
  ADD COLUMN "lastRefreshReason" text,
  ADD COLUMN "lastWebhookAt" timestamp(3);

CREATE SCHEMA IF NOT EXISTS bisu_pilot;
REVOKE ALL ON SCHEMA bisu_pilot FROM PUBLIC;

-- One short transaction to take a lease. No application round trips or
-- remote reads while holding the global admission lock. Refresh the snapshot
-- AFTER locking, then skip busy rows instead of stalling unrelated files.
CREATE FUNCTION bisu_pilot.claim_file(requested text, token text, lane text)
RETURNS TABLE(outcome text, file_id text, started timestamp, generation_id int, config_at timestamp,
              manual_at timestamp, hint_at timestamp, reason text)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog,public AS $$
DECLARE
  jobs int; quiet_jobs int; budget int; choice record; started_fast timestamp;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtext('arive-leadership-pilot'));
  PERFORM pg_advisory_xact_lock(hashtext('bisu-pilot-admission'));
  started := date_trunc('milliseconds',clock_timestamp() AT TIME ZONE 'UTC');
  SELECT c.generation,c."acceleratedAt",a."updatedAt" INTO generation_id,started_fast,config_at
    FROM "PilotAriveControl" c JOIN "AriveIntegrationConfig" a ON a.id=c.id
    WHERE c.id='company' AND c.enabled AND c.accelerated AND c."cohortLimit" IS NULL;
  IF NOT FOUND OR token IS NULL OR token='' THEN RETURN; END IF;
  IF NOT EXISTS (SELECT FROM "AriveConnectionRuntime" WHERE id='company' AND enabled AND
    ("cooldownUntil" IS NULL OR "cooldownUntil"<=started)) THEN RETURN; END IF;
  budget := CASE WHEN started_fast IS NULL OR started_fast>started-interval '1 minute' THEN 4
    WHEN started_fast>started-interval '2 minutes' THEN 6 ELSE 8 END;
  SELECT count(*),count(*) FILTER (WHERE p."lastRefreshReason"='QUIET')
    INTO jobs,quiet_jobs FROM "PilotAriveProjection" p
    WHERE p."leaseToken" IS NOT NULL AND p."leaseUntil">started;
  -- Two additional file slots exclusively for interactive or changed files.
  -- All HTTP calls still share the same global provider admission checks.
  IF jobs>=budget+2 THEN outcome:='occupied'; RETURN NEXT; RETURN; END IF;
  SELECT x.* INTO choice FROM (
    SELECT p."pipelineId" AS pid,p."manualRefreshRequestedAt" AS manual,p."hintRequestedAt" AS hint,
           p."nextAttemptAt" AS due,p."createdAt" AS created,
           CASE WHEN p."manualRefreshRequestedAt" IS NOT NULL THEN 'MANUAL'
             WHEN p."hintRequestedAt" IS NOT NULL THEN 'CHANGE'
             WHEN p."watchedUntil">started THEN 'WATCH'
             WHEN p."enrollmentStatus"='PENDING' AND s.sheet='PIPELINE' THEN 'NEW'
             -- Benchmark the full matched Standard pipeline once at activation,
             -- even if Pilot already routed a file to the hourly queue.
             WHEN s.sheet='PIPELINE' AND p."enrollmentStatus"='VERIFIED' AND p."failureCount"=0
               AND p."collectedAt"<started_fast THEN 'ACTIVE'
             WHEN p.sheet='FUNDING' OR p."archivedAt" IS NOT NULL OR (p.sheet IS NULL AND s.sheet='FUNDING') THEN 'QUIET'
             ELSE 'ACTIVE' END AS category
    FROM "PilotAriveProjection" p JOIN "ProcessingPipelineLoan" s ON s.id=p."pipelineId"
    WHERE (requested IS NULL OR p."pipelineId"=requested)
      AND p."enrollmentStatus" IN ('VERIFIED','PENDING','REVIEW')
      AND (p."leaseUntil" IS NULL OR p."leaseUntil"<=started)
      AND (p."fastLeaseToken" IS NULL OR p."fastLeaseUntil" IS NULL OR p."fastLeaseUntil"<=started
        OR p."manualRefreshRequestedAt" IS NOT NULL OR p."watchedUntil">started OR p."hintRequestedAt" IS NOT NULL)
      AND (p."nextAttemptAt" IS NULL OR p."nextAttemptAt"<=started OR
        (p."failureCount"=0 AND (p."manualRefreshRequestedAt" IS NOT NULL OR p."hintRequestedAt" IS NOT NULL
          OR (s.sheet='PIPELINE' AND p."enrollmentStatus"='VERIFIED' AND p."collectedAt"<started_fast)
          OR (p."watchedUntil">started AND p."enrollmentStatus"='VERIFIED'))))
      AND (p."lastAttemptAt" IS NULL OR p."lastAttemptAt"<=started-interval '10 seconds')
      AND (p."manualRefreshRequestedAt" IS NOT NULL OR
        (p."enrollmentStatus"='VERIFIED' AND p."routingProvenance"->>'kind'='ARCHIVE') OR
        (s."archivedAt" IS NULL AND (s.sheet IN ('PIPELINE','RESTRUCTURE') OR
          (s.sheet='FUNDING' AND (s."fundedAt" IS NULL OR s."fundedAt">=started-interval '90 days')))))
  ) x JOIN "PilotAriveProjection" target ON target."pipelineId"=x.pid
  WHERE (jobs<budget OR x.category IN ('MANUAL','WATCH','CHANGE'))
    AND (x.category<>'QUIET' OR quiet_jobs < CASE WHEN budget=8 THEN 2 ELSE 1 END)
  ORDER BY CASE
    WHEN x.category='MANUAL' THEN 0
    WHEN lane='quiet' AND x.category='QUIET' THEN 1
    WHEN lane='sweep' AND x.category='ACTIVE' THEN 1
    WHEN x.category='CHANGE' THEN 2 WHEN x.category='WATCH' THEN 3
    WHEN lane='admit' AND x.category='NEW' THEN 4
    WHEN x.category='QUIET' THEN 6 ELSE 5 END,
    x.manual NULLS LAST,x.hint NULLS LAST,x.due NULLS FIRST,x.created,x.pid
  LIMIT 1 FOR UPDATE OF target SKIP LOCKED;
  IF NOT FOUND THEN
    IF jobs>=budget THEN outcome:='occupied'; RETURN NEXT; END IF;
    RETURN;
  END IF;
  file_id:=choice.pid; manual_at:=choice.manual; hint_at:=choice.hint; reason:=choice.category;
  UPDATE "PilotAriveProjection" SET "leaseToken"=token,"leaseUntil"=started+interval '3 minutes',
    "lastAttemptAt"=started,"manualRefreshRequestedAt"=NULL,"hintRequestedAt"=NULL,
    "fastLeaseToken"=NULL,"fastLeaseUntil"=NULL,
    "lastRefreshReason"=reason,"updatedAt"=started WHERE "pipelineId"=file_id;
  outcome:='claimed'; RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION bisu_pilot.claim_file(text,text,text) FROM PUBLIC;
