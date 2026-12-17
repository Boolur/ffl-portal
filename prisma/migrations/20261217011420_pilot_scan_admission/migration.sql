-- No external call occurs while a file slot is reserved. Use the same admission
-- lock and control generation as the full collector. Both functions run as the
-- caller and the internal schema must not be exposed in PostgREST.
-- Same ownership check as reviewedOwnerCondition(false), only for reviewed links.
CREATE FUNCTION bisu_pilot.fast_reviewed_owner(file_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog,public AS $owner$
  SELECT EXISTS (
    SELECT 1 FROM "ProcessingPipelineLoan" active
    JOIN "Loan" source ON source.id=active."loanId"
    JOIN "Task" request ON request.id=active."sourceTaskId" AND request."loanId"=source.id
    JOIN "PilotAriveProjection" link ON link."pipelineId"=active.id
    JOIN "AriveIntegrationConfig" config ON config.id='company' AND config."updatedAt"=link."connectionRevision"
    WHERE active.id="PilotAriveProjection"."pipelineId" AND active."archivedAt" IS NULL
      AND link."identityHash" LIKE 'corrected:v1:%'
      AND link."borrowerAttestation" @> '{"version":2,"basis":"PILOT_FILE_REVIEW","state":"APPROVED"}'::jsonb
      AND link."borrowerAttestation"->'number'=to_jsonb(link."ariveLoanId")
      AND link."borrowerAttestation"->'ariveGuid'=to_jsonb(link."ariveGuid")
      AND link."ariveLoanId" ~ '^[1-9][0-9]{0,14}$' AND link."ariveGuid" ~ '^[a-zA-Z0-9-]{1,100}$'
      AND request."submissionData"->>'leadershipPilotTest' IS DISTINCT FROM 'true'
      AND NOT EXISTS (
        SELECT 1 FROM "ArivePracticeLoan" test
        WHERE test."ariveLoanId" IN (source."loanNumber",link."ariveLoanId") OR test."ariveGuid"=link."ariveGuid"
      )
      AND NOT EXISTS (
        SELECT 1 FROM "PilotAriveProjection" other
        WHERE (other."ariveLoanId"=link."ariveLoanId" OR other."ariveGuid"=link."ariveGuid")
          AND other."pipelineId"<>active.id
          AND other."pipelineId" IS DISTINCT FROM link."borrowerAttestation"#>>'{predecessor,pipelineId}'
      )
      AND NOT EXISTS (
        SELECT 1 FROM "ArivePipelineSync" canonical
        WHERE (canonical."pipelineId"=active.id
          OR canonical."pipelineId"=link."borrowerAttestation"#>>'{predecessor,pipelineId}'
          OR canonical."ariveLoanId"=link."ariveLoanId" OR canonical."ariveGuid"=link."ariveGuid")
        AND (
          canonical."pipelineId"<>active.id OR source."loanNumber"<>link."ariveLoanId"
          OR canonical."connectionId"<>'company' OR canonical."ariveLoanId"<>link."ariveLoanId"
          OR (canonical."ariveGuid" IS DISTINCT FROM link."ariveGuid"
            AND (canonical."ariveGuid" IS NOT NULL OR canonical.enabled OR canonical."enrollmentStatus"='VERIFIED'))
        )
      )
      AND (
        (source."loanNumber"=link."ariveLoanId" AND link."borrowerAttestation"->'predecessor'='null'::jsonb)
        OR (source."loanNumber"<>link."ariveLoanId" AND EXISTS (
          SELECT 1 FROM "ProcessingPipelineLoan" archived
          JOIN "Loan" original ON original.id=archived."loanId"
          JOIN "Task" submission ON submission.id=archived."sourceTaskId" AND submission."loanId"=original.id
          JOIN "PilotAriveProjection" prior ON prior."pipelineId"=archived.id
          WHERE original."loanNumber"=link."ariveLoanId" AND archived.id<>active.id
            AND archived."archivedAt" IS NOT NULL AND archived.sheet<>'FUNDING'
            AND archived."fundedAt" IS NULL AND archived."pipelineStatus"<>'FUNDED'
            AND submission."submissionData"->>'leadershipPilotTest' IS DISTINCT FROM 'true'
            AND prior."ariveLoanId"=link."ariveLoanId" AND prior."ariveGuid"=link."ariveGuid"
            AND prior."connectionRevision"=link."connectionRevision" AND prior."collectedAt" IS NOT NULL
            AND prior."enrollmentStatus"='EXCLUDED'
            AND prior."enrollmentIssue"='Superseded by a reviewed Pilot resubmission.'
            AND prior."leaseToken" IS NULL AND prior."leaseUntil" IS NULL
            AND NOT prior."everFunded" AND prior.sheet IS DISTINCT FROM 'FUNDING'
            AND prior."pipelineStatus" IS DISTINCT FROM 'FUNDED'
            AND NOT EXISTS (
              SELECT 1 FROM "PayrollCompRequest" pay
              WHERE pay."loanId"=original.id OR pay."loanNumber"=original."loanNumber"
            )
            AND link."borrowerAttestation"->'predecessor'=jsonb_build_object(
              'pipelineId',archived.id,'loanId',original.id,
              'archivedAt',to_char(archived."archivedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
              'version',archived.version,'projectionVersion',prior."projectionVersion"
            )

        ))
      )
  )
  FROM "PilotAriveProjection" WHERE "pipelineId"=file_id;
$owner$;
REVOKE ALL ON FUNCTION bisu_pilot.fast_reviewed_owner(text) FROM PUBLIC;

-- One round trip per iteration. The caller passes only lease identifiers and
-- revision fences, never a note, snapshot, contact detail or provider payload.
-- An empty token finishes the current job without claiming another one.
CREATE FUNCTION bisu_pilot.advance_scan(previous jsonb, new_token text)
RETURNS TABLE(accepted boolean, "pipelineId" text, "ariveGuid" text, "ariveLoanId" text,
              "identityHash" text, "fastLeaseToken" text, "fastLeaseUntil" timestamp,
              "projectionVersion" int, "collectedAt" timestamp, "connectionRevision" timestamp,
              notes jsonb, trackers jsonb, generation int, "pipelineVersion" int,
              "loanUpdatedAt" timestamp, loan jsonb)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog,public AS $scan$
DECLARE
  stamp timestamp;
  decision text := previous->>'result';
BEGIN
  accepted := false;
  PERFORM pg_advisory_xact_lock_shared(hashtext('arive-leadership-pilot'));
  PERFORM pg_advisory_xact_lock(hashtext('bisu-pilot-admission'));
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
  -- New statement after acquiring the lock and finishing the prior lease.
  -- This observes current slot usage, even with overlapping cron invocations.
  RETURN QUERY WITH candidate AS (
      SELECT "PilotAriveProjection"."pipelineId", c.generation, o.version AS "pipelineVersion",
        l."updatedAt" AS "loanUpdatedAt", l.id AS "sourceId"
      FROM "PilotAriveProjection"
      JOIN "ProcessingPipelineLoan" o ON o.id="PilotAriveProjection"."pipelineId"
      JOIN "Loan" l ON l.id=o."loanId"
      JOIN "AriveIntegrationConfig" config ON config.id='company' AND config."updatedAt"="PilotAriveProjection"."connectionRevision"
      JOIN "PilotAriveControl" c ON c.id='company' AND c.enabled AND c.accelerated AND c."fastScanEnabled" AND c."cohortLimit" IS NULL
      JOIN "AriveConnectionRuntime" r ON r.id='company' AND r.enabled AND (r."cooldownUntil" IS NULL OR r."cooldownUntil"<=stamp)
      WHERE "PilotAriveProjection"."enrollmentStatus"='VERIFIED'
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
        AND (SELECT count(*) FROM "PilotAriveProjection" busy
          WHERE busy."fastLeaseToken" IS NOT NULL AND busy."fastLeaseUntil">stamp)
          < CASE WHEN c.accelerated AND c."acceleratedAt"<=stamp-interval '2 minutes' THEN 2 ELSE 1 END
        AND "PilotAriveProjection"."ariveGuid" ~ '^[a-zA-Z0-9-]{1,100}$' AND "PilotAriveProjection"."ariveLoanId" ~ '^[1-9][0-9]{0,14}$' AND "PilotAriveProjection"."identityHash" IS NOT NULL
        AND "PilotAriveProjection"."collectedAt" IS NOT NULL AND "manualRefreshRequestedAt" IS NULL AND "hintRequestedAt" IS NULL
        AND ("watchedUntil" IS NULL OR "watchedUntil"<=stamp)
        AND ("PilotAriveProjection"."fastLeaseUntil" IS NULL OR "PilotAriveProjection"."fastLeaseUntil"<=stamp)
        AND greatest("PilotAriveProjection"."collectedAt","fastCheckedAt")<=stamp-interval '25 seconds'
      -- Oldest independent check first. Start at the other end of the full
      -- queue so both passes don't race to read the same overdue files.
      ORDER BY "fastCheckedAt" ASC NULLS FIRST, "PilotAriveProjection"."collectedAt" DESC, "PilotAriveProjection"."pipelineId"
      LIMIT 1 FOR UPDATE OF "PilotAriveProjection" SKIP LOCKED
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
