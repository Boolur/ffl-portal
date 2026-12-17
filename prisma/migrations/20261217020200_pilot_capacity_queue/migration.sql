-- Only Pilot tables and routines are modified. The partial indexes keep slot
-- accounting proportional to the number of files in flight.
CREATE INDEX "PilotAriveProjection_live_full_idx" ON "PilotAriveProjection" ("leaseUntil")
  WHERE "leaseToken" IS NOT NULL;
CREATE INDEX "PilotAriveProjection_live_probe_idx" ON "PilotAriveProjection" ("fastLeaseUntil")
  WHERE "fastLeaseToken" IS NOT NULL;

CREATE OR REPLACE FUNCTION bisu_pilot.claim_file(requested text, token text, lane text)
RETURNS TABLE(outcome text, file_id text, started timestamp, generation_id int, config_at timestamp,
              manual_at timestamp, hint_at timestamp, reason text)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog,public AS $$
DECLARE
  jobs int; quiet_jobs int; budget int; choice record; started_fast timestamp; capacity int;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtext('arive-leadership-pilot'));
  PERFORM pg_advisory_xact_lock(hashtext('bisu-pilot-admission'));
  started := date_trunc('milliseconds',clock_timestamp() AT TIME ZONE 'UTC');
  SELECT c.generation,c."acceleratedAt",a."updatedAt",c."capacityLevel"
    INTO generation_id,started_fast,config_at,capacity
    FROM "PilotAriveControl" c JOIN "AriveIntegrationConfig" a ON a.id=c.id
    WHERE c.id='company' AND c.enabled AND c.accelerated AND c."cohortLimit" IS NULL;
  IF NOT FOUND OR token IS NULL OR token='' THEN RETURN; END IF;
  IF NOT EXISTS (SELECT FROM "AriveConnectionRuntime" WHERE id='company' AND enabled AND
    ("cooldownUntil" IS NULL OR "cooldownUntil"<=started)) THEN RETURN; END IF;
  budget := CASE WHEN started_fast IS NULL OR started_fast>started-interval '1 minute' THEN 4
    WHEN started_fast>started-interval '2 minutes' THEN 6
    WHEN capacity=1 THEN 12 WHEN capacity=2 THEN 16 WHEN capacity=3 THEN 22 ELSE 8 END;
  SELECT count(*),count(*) FILTER (WHERE p."lastRefreshReason"='QUIET')
    INTO jobs,quiet_jobs FROM "PilotAriveProjection" p
    WHERE p."leaseToken" IS NOT NULL AND p."leaseUntil">started;
  -- Two additional file slots exclusively for interactive or changed files.
  -- All HTTP calls still share the same global provider admission checks.
  IF jobs>=budget+2 THEN outcome:='occupied'; RETURN NEXT; RETURN; END IF;
  -- Score a projection in place. Lock that same row, never the staff loan.
  -- A competing probe may reserve a file after this statement starts; the
  -- row lock and recheck keep ordinary reads from stealing that live probe.
  SELECT p."pipelineId" AS pid,p."manualRefreshRequestedAt" AS manual,p."hintRequestedAt" AS hint,
         work.category AS category
    INTO choice
    FROM "PilotAriveProjection" p JOIN "ProcessingPipelineLoan" s ON s.id=p."pipelineId"
    CROSS JOIN LATERAL (
      SELECT s.sheet='PIPELINE' AND s."archivedAt" IS NULL
          AND p."enrollmentStatus"='VERIFIED' AND p."failureCount"=0 AND capacity BETWEEN 1 AND 3
          AND (p.sheet='FUNDING' OR p."archivedAt" IS NOT NULL) AS routed,
        s.sheet='PIPELINE' AND p."enrollmentStatus"='VERIFIED' AND p."failureCount"=0
          AND p."collectedAt"<started_fast AS first_pass
    ) gates
    CROSS JOIN LATERAL (
      SELECT CASE
        WHEN p."manualRefreshRequestedAt" IS NOT NULL THEN 'MANUAL'
        WHEN p."hintRequestedAt" IS NOT NULL THEN 'CHANGE'
        WHEN p."enrollmentStatus"='VERIFIED' AND p."followupAt"<=started THEN 'FOLLOWUP'
        WHEN p."watchedUntil">started THEN 'WATCH'
        WHEN p."enrollmentStatus"='PENDING' AND s.sheet='PIPELINE' THEN 'NEW'
        WHEN gates.first_pass OR gates.routed THEN 'ACTIVE'
        WHEN p.sheet='FUNDING' OR p."archivedAt" IS NOT NULL OR (p.sheet IS NULL AND s.sheet='FUNDING') THEN 'QUIET'
        ELSE 'ACTIVE' END AS category,
        -- The ordinary worker still stores an hourly nextAttemptAt on files
        -- routed to Fundings or archive. Give healthy Standard pipeline files
        -- the same effective due time as an active file for the capacity run.
        CASE WHEN p."nextAttemptAt" IS NULL THEN NULL
             WHEN gates.routed THEN least(p."nextAttemptAt",coalesce(p."lastAttemptAt",p."collectedAt")+interval '30 seconds',
               CASE WHEN gates.first_pass THEN started_fast END)
             WHEN gates.first_pass THEN least(p."nextAttemptAt",started_fast)
             ELSE p."nextAttemptAt" END AS due
    ) work
    WHERE (requested IS NULL OR p."pipelineId"=requested)
      AND p."enrollmentStatus" IN ('VERIFIED','PENDING','REVIEW')
      AND (p."leaseUntil" IS NULL OR p."leaseUntil"<=started)
      AND (p."fastLeaseToken" IS NULL OR p."fastLeaseUntil" IS NULL OR p."fastLeaseUntil"<=started
        OR p."manualRefreshRequestedAt" IS NOT NULL OR p."watchedUntil">started OR p."hintRequestedAt" IS NOT NULL)
      AND (work.due IS NULL OR work.due<=started OR
        (p."failureCount"=0 AND (p."manualRefreshRequestedAt" IS NOT NULL OR p."hintRequestedAt" IS NOT NULL
          OR (p."enrollmentStatus"='VERIFIED' AND (p."followupAt"<=started OR p."watchedUntil">started)))))
      AND (p."lastAttemptAt" IS NULL OR p."lastAttemptAt"<=started-interval '10 seconds')
      AND (p."manualRefreshRequestedAt" IS NOT NULL OR
        (p."enrollmentStatus"='VERIFIED' AND p."routingProvenance"->>'kind'='ARCHIVE') OR
        (s."archivedAt" IS NULL AND (s.sheet IN ('PIPELINE','RESTRUCTURE') OR
          (s.sheet='FUNDING' AND (s."fundedAt" IS NULL OR s."fundedAt">=started-interval '90 days')))))
      AND (jobs<budget OR work.category IN ('MANUAL','WATCH','CHANGE','FOLLOWUP'))
      AND (work.category<>'QUIET' OR quiet_jobs < CASE WHEN budget>=8 THEN 2 ELSE 1 END)
  ORDER BY CASE
    WHEN work.category='MANUAL' THEN 0
    WHEN lane='quiet' AND work.category='QUIET' THEN 1
    WHEN lane='sweep' AND work.category='ACTIVE' THEN 1
    WHEN work.category IN ('CHANGE','FOLLOWUP') THEN 2 WHEN work.category='WATCH' THEN 3
    WHEN lane='admit' AND work.category='NEW' THEN 4
    WHEN work.category='QUIET' THEN 6 ELSE 5 END,
    p."manualRefreshRequestedAt" NULLS LAST,p."hintRequestedAt" NULLS LAST,work.due NULLS FIRST,p."createdAt",p."pipelineId"
  LIMIT 1 FOR UPDATE OF p SKIP LOCKED;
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


CREATE OR REPLACE FUNCTION bisu_pilot.advance_scan(previous jsonb, new_token text)
RETURNS TABLE(accepted boolean, "pipelineId" text, "ariveGuid" text, "ariveLoanId" text,
              "identityHash" text, "fastLeaseToken" text, "fastLeaseUntil" timestamp,
              "projectionVersion" int, "collectedAt" timestamp, "connectionRevision" timestamp,
              notes jsonb, trackers jsonb, generation int, "pipelineVersion" int,
              "loanUpdatedAt" timestamp, loan jsonb)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog,public AS $scan$
DECLARE
  stamp timestamp;
  scan_slots int;
  scan_age interval;
  decision text := previous->>'result';
BEGIN
  accepted := false;
  PERFORM pg_advisory_xact_lock_shared(hashtext('arive-leadership-pilot'));
  -- Full and probe slots have independent ceilings. SKIP LOCKED and the
  -- projection lease fields serialize ownership of an individual loan.
  PERFORM pg_advisory_xact_lock(hashtext('bisu-pilot-probe-admission'));
  stamp := date_trunc('milliseconds',clock_timestamp() AT TIME ZONE 'UTC');

  -- Complete only a still-owned probe. A hint makes an ordinary full read due.
  -- It never changes a snapshot, collectedAt, projection version or Standard row.
  IF decision IN ('changed','same','retry') THEN
    UPDATE "PilotAriveProjection" SET
      "fastLeaseToken"=NULL,
      "fastLeaseUntil"=CASE WHEN decision='retry' THEN stamp+interval '30 seconds'*(1<<least(5,"fastFailureCount")) END,
      "fastCheckedAt"=CASE WHEN decision='retry' THEN "fastCheckedAt" ELSE stamp END,
      "fastFailureCount"=CASE WHEN decision='retry' THEN least(6,"fastFailureCount"+1) ELSE 0 END,
      "hintRequestedAt"=CASE WHEN decision='changed' THEN coalesce("hintRequestedAt",stamp) ELSE "hintRequestedAt" END,
      "nextAttemptAt"=CASE WHEN decision='changed' THEN least("nextAttemptAt",stamp) ELSE "nextAttemptAt" END
    FROM "PilotAriveControl" c, "AriveIntegrationConfig" config, "ProcessingPipelineLoan" o JOIN "Loan" l ON l.id=o."loanId"
    WHERE "PilotAriveProjection"."pipelineId"=previous->>'pipelineId'
      AND "PilotAriveProjection"."fastLeaseToken"=previous->>'fastLeaseToken'
      AND "PilotAriveProjection"."fastLeaseUntil">stamp
      AND c.id='company' AND c.enabled AND c.accelerated AND c."fastScanEnabled" AND c."cohortLimit" IS NULL
      AND c.generation=(previous->>'generation')::int
      AND config.id='company' AND config."updatedAt"="PilotAriveProjection"."connectionRevision"
      AND config."updatedAt"=timezone('UTC',(previous->>'connectionRevision')::timestamptz)
      AND "PilotAriveProjection"."ariveGuid"=previous->>'ariveGuid'
      AND "PilotAriveProjection"."ariveLoanId"=previous->>'ariveLoanId'
      AND "PilotAriveProjection"."identityHash"=previous->>'identityHash'
      AND "PilotAriveProjection"."projectionVersion"=(previous->>'projectionVersion')::int
      AND "PilotAriveProjection"."collectedAt"=timezone('UTC',(previous->>'collectedAt')::timestamptz)
      AND o.id="PilotAriveProjection"."pipelineId" AND o.version=(previous->>'pipelineVersion')::int
      AND l.id=previous->>'loanId' AND l."updatedAt"=timezone('UTC',(previous->>'loanUpdatedAt')::timestamptz)
      AND "PilotAriveProjection"."enrollmentStatus"='VERIFIED'
        AND "PilotAriveProjection"."failureCount"=0
        AND ("PilotAriveProjection"."leaseUntil" IS NULL OR "PilotAriveProjection"."leaseUntil"<=stamp)
        AND "PilotAriveProjection"."archivedAt" IS NULL AND "PilotAriveProjection".sheet IN ('PIPELINE','RESTRUCTURE')
        AND o."archivedAt" IS NULL AND o.sheet IN ('PIPELINE','RESTRUCTURE')
        AND EXISTS (SELECT 1 FROM "Task" request WHERE request.id=o."sourceTaskId"
          AND request."submissionData"->>'leadershipPilotTest' IS DISTINCT FROM 'true')
        AND NOT EXISTS (SELECT 1 FROM "ArivePracticeLoan" test
          WHERE test."ariveLoanId" IN (l."loanNumber","PilotAriveProjection"."ariveLoanId")
            OR test."ariveGuid"="PilotAriveProjection"."ariveGuid")
        AND CASE
          WHEN "PilotAriveProjection"."borrowerAttestation"->>'basis'='PILOT_FILE_REVIEW' THEN bisu_pilot.fast_reviewed_owner("PilotAriveProjection"."pipelineId")
          WHEN "PilotAriveProjection"."identityHash" LIKE 'corrected:v1:%' THEN
            "PilotAriveProjection"."borrowerAttestation" IS NULL AND NOT EXISTS (
              SELECT 1 FROM "Loan" other WHERE other."loanNumber"="PilotAriveProjection"."ariveLoanId" AND other.id<>l.id)
          ELSE l."loanNumber"="PilotAriveProjection"."ariveLoanId" END;
    accepted := FOUND;
  END IF;

  IF new_token IS NULL OR new_token='' THEN RETURN NEXT; RETURN; END IF;
  SELECT CASE WHEN c."acceleratedAt"<=stamp-interval '2 minutes' THEN 2 ELSE 1 END,
         CASE WHEN c."capacityLevel" BETWEEN 1 AND 3 THEN interval '50 seconds' ELSE interval '25 seconds' END
    INTO scan_slots,scan_age
    FROM "PilotAriveControl" c JOIN "AriveConnectionRuntime" r ON r.id=c.id
    WHERE c.id='company' AND c.enabled AND c.accelerated AND c."fastScanEnabled" AND c."cohortLimit" IS NULL
      AND r.enabled AND (r."cooldownUntil" IS NULL OR r."cooldownUntil"<=stamp);
  IF NOT FOUND OR (SELECT count(*) FROM "PilotAriveProjection" busy
      WHERE busy."fastLeaseToken" IS NOT NULL AND busy."fastLeaseUntil">stamp)>=scan_slots
    THEN RETURN NEXT; RETURN; END IF;

  -- Order the small scheduling columns BEFORE testing source tasks, practice
  -- exclusions and reviewed identities. No shortlist limit: an invalid owner
  -- must not permanently hide eligible files further down the queue.
  RETURN QUERY WITH ordered AS MATERIALIZED (
    SELECT q."pipelineId" AS id,q.ctid AS row_tid
    FROM "PilotAriveProjection" q
    WHERE q."enrollmentStatus"='VERIFIED' AND q."failureCount"=0
      AND q."archivedAt" IS NULL AND q.sheet IN ('PIPELINE','RESTRUCTURE')
      AND q."manualRefreshRequestedAt" IS NULL AND q."hintRequestedAt" IS NULL
      AND (q."leaseUntil" IS NULL OR q."leaseUntil"<=stamp)
      AND (q."watchedUntil" IS NULL OR q."watchedUntil"<=stamp)
      AND (q."fastLeaseUntil" IS NULL OR q."fastLeaseUntil"<=stamp)
      AND q."collectedAt" IS NOT NULL AND greatest(q."collectedAt",q."fastCheckedAt")<=stamp-scan_age
    ORDER BY q."fastCheckedAt" ASC NULLS FIRST,q."collectedAt" DESC,q."pipelineId"
  ), candidate AS (
    SELECT checked.* FROM ordered i CROSS JOIN LATERAL (
      SELECT "PilotAriveProjection"."pipelineId", c.generation, o.version AS "pipelineVersion",
        l."updatedAt" AS "loanUpdatedAt", l.id AS "sourceId"
      FROM "PilotAriveProjection"
      JOIN "ProcessingPipelineLoan" o ON o.id="PilotAriveProjection"."pipelineId"
      JOIN "Loan" l ON l.id=o."loanId"
      JOIN "AriveIntegrationConfig" config ON config.id='company' AND config."updatedAt"="PilotAriveProjection"."connectionRevision"
      JOIN "PilotAriveControl" c ON c.id='company' AND c.enabled AND c.accelerated AND c."fastScanEnabled" AND c."cohortLimit" IS NULL
      JOIN "AriveConnectionRuntime" r ON r.id='company' AND r.enabled AND (r."cooldownUntil" IS NULL OR r."cooldownUntil"<=stamp)
      JOIN "User" owner ON owner.id=l."loanOfficerId"
      WHERE "PilotAriveProjection"."pipelineId"=i.id AND "PilotAriveProjection".ctid=i.row_tid
        AND "PilotAriveProjection"."enrollmentStatus"='VERIFIED'
        AND "PilotAriveProjection"."failureCount"=0
        AND ("PilotAriveProjection"."leaseUntil" IS NULL OR "PilotAriveProjection"."leaseUntil"<=stamp)
        AND "PilotAriveProjection"."archivedAt" IS NULL AND "PilotAriveProjection".sheet IN ('PIPELINE','RESTRUCTURE')
        AND o."archivedAt" IS NULL AND o.sheet IN ('PIPELINE','RESTRUCTURE')
        AND EXISTS (SELECT 1 FROM "Task" request WHERE request.id=o."sourceTaskId"
          AND request."submissionData"->>'leadershipPilotTest' IS DISTINCT FROM 'true')
        AND NOT EXISTS (SELECT 1 FROM "ArivePracticeLoan" test
          WHERE test."ariveLoanId" IN (l."loanNumber","PilotAriveProjection"."ariveLoanId")
            OR test."ariveGuid"="PilotAriveProjection"."ariveGuid")
        AND CASE
          WHEN "PilotAriveProjection"."borrowerAttestation"->>'basis'='PILOT_FILE_REVIEW' THEN bisu_pilot.fast_reviewed_owner("PilotAriveProjection"."pipelineId")
          WHEN "PilotAriveProjection"."identityHash" LIKE 'corrected:v1:%' THEN
            "PilotAriveProjection"."borrowerAttestation" IS NULL AND NOT EXISTS (
              SELECT 1 FROM "Loan" other WHERE other."loanNumber"="PilotAriveProjection"."ariveLoanId" AND other.id<>l.id)
          ELSE l."loanNumber"="PilotAriveProjection"."ariveLoanId" END
        AND "PilotAriveProjection"."ariveGuid" ~ '^[a-zA-Z0-9-]{1,100}$' AND "PilotAriveProjection"."ariveLoanId" ~ '^[1-9][0-9]{0,14}$' AND "PilotAriveProjection"."identityHash" IS NOT NULL
        AND "PilotAriveProjection"."collectedAt" IS NOT NULL AND "manualRefreshRequestedAt" IS NULL AND "hintRequestedAt" IS NULL
        AND ("watchedUntil" IS NULL OR "watchedUntil"<=stamp)
        AND ("PilotAriveProjection"."fastLeaseUntil" IS NULL OR "PilotAriveProjection"."fastLeaseUntil"<=stamp)
        AND greatest("PilotAriveProjection"."collectedAt","fastCheckedAt")<=stamp-scan_age
      LIMIT 1 FOR UPDATE OF "PilotAriveProjection" SKIP LOCKED
    ) checked
    LIMIT 1
  )
    UPDATE "PilotAriveProjection" p SET "fastLeaseToken"=new_token, "fastLeaseUntil"=stamp+interval '75 seconds'
    FROM candidate j JOIN "Loan" l ON l.id=j."sourceId"
      JOIN "User" lo ON lo.id=l."loanOfficerId" LEFT JOIN "User" secondary ON secondary.id=l."secondaryLoanOfficerId"
    WHERE p."pipelineId"=j."pipelineId"
    RETURNING accepted, p."pipelineId", p."ariveGuid", p."ariveLoanId", p."identityHash", p."fastLeaseToken", p."fastLeaseUntil",
      p."projectionVersion", p."collectedAt", p."connectionRevision", p.notes, p.snapshot#>'{source,trackers}' AS trackers,
      j.generation, j."pipelineVersion", j."loanUpdatedAt",
      jsonb_build_object('id',l.id,'loanNumber',l."loanNumber",'borrowerName',l."borrowerName",
        'borrowerFirstName',l."borrowerFirstName",'borrowerLastName',l."borrowerLastName",
        'loanOfficer',jsonb_build_object('email',lo.email),'secondaryLoanOfficer',jsonb_build_object('email',secondary.email),
        'amount',trim_scale(l.amount)::text,'propertyAddress',l."propertyAddress",
        'borrowerEmail',l."borrowerEmail",'borrowerPhone',l."borrowerPhone") AS loan;
  IF NOT FOUND THEN RETURN NEXT; END IF;
END;
$scan$;
REVOKE ALL ON FUNCTION bisu_pilot.advance_scan(jsonb,text) FROM PUBLIC;
