import { Prisma } from '@prisma/client';

// The outer "PilotAriveProjection" is the target of a reviewed, private link.
// Recheck ownership at approval, publication and display. A Standard restore
// must invalidate an archived-file exception even before the next collection.
export function reviewedOwnerCondition(lockArchive = false) {
  return Prisma.sql`EXISTS (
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
          ${lockArchive ? Prisma.sql`FOR SHARE OF archived,original,prior` : Prisma.empty}
        ))
      )
  )`;
}

/** Caller holds the Pilot lock. Never accept approval from an in-memory receipt. */
export async function reviewedOwnerValid(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>, pipelineId: string, number: string, guid: string,
): Promise<boolean> {
  const [row] = await tx.$queryRaw<Array<{ valid: boolean }>>`
    SELECT ${reviewedOwnerCondition(true)} AS valid FROM "PilotAriveProjection"
    WHERE "pipelineId"=${pipelineId} AND "ariveLoanId"=${number} AND "ariveGuid"=${guid}`;
  return row?.valid === true;
}
