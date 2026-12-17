import 'server-only';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { pilotExecute, pilotQuery } from './arivePilotDatabase';
import type { PilotFile } from './ariveLeadershipPilotWorker';


/** Only refresh housekeeping for an identical, pinned, ordinary file.
 * The Standard rows are read for less than one SQL statement, never held
 * across application round trips. A concurrent edit or pause returns false.
 */
export async function finishUnchanged(db: Tx, job: {
  row: PilotFile; token: string; generation: number; revision: Date; started: Date;
  stamp: string; reason: Reason;
}, now: Date, next: Date) {
  const {row, started, reason} = job;
  const timing = pilotTiming(row, started, now, reason);
  const result = await pilotExecute(db)`
    WITH safe AS MATERIALIZED (
      SELECT q."pipelineId" AS id
      FROM "PilotAriveProjection" q
      JOIN "ProcessingPipelineLoan" p ON p.id=q."pipelineId" JOIN "Loan" l ON l.id=p."loanId"
      JOIN "User" lo ON lo.id=l."loanOfficerId" LEFT JOIN "User" other ON other.id=l."secondaryLoanOfficerId"
      JOIN "Task" t ON t.id=p."sourceTaskId" LEFT JOIN "ArivePipelineSync" s ON s."pipelineId"=p.id
      JOIN "PilotAriveControl" c ON c.id='company' AND c.enabled AND c.accelerated AND c."cohortLimit" IS NULL
      JOIN "AriveIntegrationConfig" a ON a.id=c.id
      WHERE q."pipelineId"=${row.pipelineId} AND q."leaseToken"=${job.token}
        AND q."leaseUntil">timezone('UTC',clock_timestamp()) AND c.generation=${job.generation}
        AND a."updatedAt"=${job.revision} AND q."connectionRevision"=a."updatedAt"
        AND q."enrollmentStatus"='VERIFIED' AND q."failureCount"=0 AND q."lastError" IS NULL
        AND q."borrowerAttestation" IS NULL AND q."ariveLoanId"=l."loanNumber" AND q."ariveGuid"=${row.ariveGuid}
        AND ${sourceStamp}=${job.stamp}
        AND NOT EXISTS (SELECT FROM "ArivePracticeLoan" x WHERE x."ariveLoanId"=q."ariveLoanId" OR x."ariveGuid"=q."ariveGuid")
        AND pg_try_advisory_xact_lock_shared(hashtext('arive-leadership-pilot'))
      FOR SHARE OF c,a,p,l SKIP LOCKED FOR UPDATE OF q SKIP LOCKED
    )
    UPDATE "PilotAriveProjection" u SET "collectedAt"=${now}, "nextAttemptAt"=${next},
      "followupAt"=${confirmationDue(reason,false,now)}::timestamp,"fastFailureCount"=0,
      "lastQueueMs"=${timing.lastQueueMs}::int,"lastReadMs"=${timing.lastReadMs}::int,
      "lastIntervalMs"=${timing.lastIntervalMs}::int,"leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=${now}
    FROM safe WHERE u."pipelineId"=safe.id AND u."leaseToken"=${job.token}`;
  return result === 1;
}
export type PilotLane = 'quiet' | 'priority' | 'sweep' | 'admit';
export const pilotLanes: PilotLane[] = ['quiet','sweep','priority','admit','priority','sweep','priority','priority'];
// These are callers, not permissions. Every file and every request must first
// get a global lease from the database, including after a live level change.
export function scheduledPilotLanes(level: number): PilotLane[] {
  const extra = level === 3 ? 14 : level === 2 ? 8 : level === 1 ? 4 : 0;
  return [...pilotLanes, ...Array.from({ length: extra }, (_,i): PilotLane => i%2 ? 'priority' : 'sweep')];
}
type Tx = Prisma.TransactionClient;
type Reason = 'MANUAL' | 'CHANGE' | 'WATCH' | 'NEW' | 'ACTIVE' | 'QUIET' | 'FOLLOWUP';
type Reservation = {
  outcome: 'claimed'; file_id: string; started: Date; generation_id: number; config_at: Date;
  manual_at: Date | null; hint_at: Date | null; reason: Reason;
};
type Source = {
  projection: Omit<PilotFile,'pipeline'>;
  pipeline: Omit<PilotFile['pipeline'],'loan' | 'ariveSync'>;
  loan: PilotFile['pipeline']['loan'];
  canonical: PilotFile['pipeline']['ariveSync'];
  generation: number; revision: Date; ordinary: boolean; stamp: string;
};

// A short-lived compare-and-swap stamp, never persisted or sent to clients.
// xmin changes on every row update, including lease changes. Any changed
// dependency falls back to the regular locked read and full projection.
const sourceStamp = Prisma.sql`jsonb_build_array(q.xmin::text,p.xmin::text,l.xmin::text,t.xmin::text,
  lo.xmin::text,other.xmin::text,s.xmin::text,
  EXISTS(SELECT FROM "PayrollCompRequest" r WHERE r."loanId"=l.id AND
    (r."paidAt" IS NOT NULL OR r.status IN ('APPROVED','PAID') OR r."fundedImportKey" IS NOT NULL)))::text`;

// Postgres to_jsonb encodes timestamps without an offset. BISU stores UTC.
// Only convert actual row columns, never a note, an attestation or a snapshot.
function dates<T extends object>(row: T): T {
  for (const [key,value] of Object.entries(row)) {
    if (typeof value === 'string' && /(?:At|Until|connectionRevision|dateAssigned)$/.test(key)) {
      Object.assign(row, { [key]: new Date(value.endsWith('Z') ? value : value + 'Z') });
    }
  }
  return row;
}

// Same authorization inputs and financial protections as includeFile in the
// collector. Join once per read, not once per relation. Re-read at publication
// under a shared collector lock, skipping any Standard row being edited.
export async function pilotSource(tx: Tx, pipelineId: string, token: string, publishing: boolean) {
  const [source] = await pilotQuery<Source>(tx)`
    SELECT to_jsonb(q) AS projection,to_jsonb(p) AS pipeline,${sourceStamp} AS stamp,
      jsonb_build_object('id',l.id,'loanNumber',l."loanNumber",'borrowerName',l."borrowerName",
        'borrowerFirstName',l."borrowerFirstName",'borrowerLastName',l."borrowerLastName",
        'borrowerPhone',l."borrowerPhone",'borrowerEmail',l."borrowerEmail",'propertyAddress',l."propertyAddress",
        'amount',l.amount::text,'program',l.program,'loanOfficer',jsonb_build_object('email',lo.email),
        'secondaryLoanOfficer',CASE WHEN other.id IS NOT NULL THEN jsonb_build_object('email',other.email) END,
        'payrollCompRequests',COALESCE((SELECT jsonb_build_array(jsonb_build_object('id',r.id))
          FROM "PayrollCompRequest" r WHERE r."loanId"=l.id AND
          (r."paidAt" IS NOT NULL OR r.status IN ('APPROVED','PAID') OR r."fundedImportKey" IS NOT NULL)
          LIMIT 1),'[]'::jsonb)) AS loan,
      CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('ariveLoanId',s."ariveLoanId",'ariveGuid',s."ariveGuid",
        'enrollmentStatus',s."enrollmentStatus",'verifiedOriginatorEmail',s."verifiedOriginatorEmail",
        'everFunded',s."everFunded") END AS canonical,
      c.generation,a."updatedAt" AS revision,
      (COALESCE(t."submissionData"->>'leadershipPilotTest','false')<>'true' AND NOT EXISTS
        (SELECT FROM "ArivePracticeLoan" x WHERE x."ariveLoanId" IN (l."loanNumber",q."ariveLoanId")
          OR x."ariveGuid"=q."ariveGuid")) AS ordinary
    FROM "PilotAriveProjection" q
    JOIN "ProcessingPipelineLoan" p ON p.id=q."pipelineId" JOIN "Loan" l ON l.id=p."loanId"
    JOIN "User" lo ON lo.id=l."loanOfficerId" LEFT JOIN "User" other ON other.id=l."secondaryLoanOfficerId"
    JOIN "Task" t ON t.id=p."sourceTaskId" LEFT JOIN "ArivePipelineSync" s ON s."pipelineId"=p.id
    JOIN "PilotAriveControl" c ON c.id='company' AND c.enabled AND c.accelerated AND c."cohortLimit" IS NULL
    JOIN "AriveIntegrationConfig" a ON a.id=c.id
    WHERE q."pipelineId"=${pipelineId} AND q."leaseToken"=${token} AND q."leaseUntil">timezone('UTC',clock_timestamp())
    ${publishing ? Prisma.sql`FOR SHARE OF a,p,l SKIP LOCKED FOR UPDATE OF q SKIP LOCKED` : Prisma.empty}`;
  if (!source) return null;
  const {projection,pipeline,loan,canonical,generation,revision,ordinary} = source;
  loan.amount = new Prisma.Decimal(loan.amount);
  for (const key of ['projectedRevenue','finalRevenue'] as const)
    if (pipeline[key] != null) pipeline[key] = new Prisma.Decimal(pipeline[key]);
  const row: PilotFile = { ...dates(projection), pipeline: { ...dates(pipeline), loan, ariveSync: canonical } };
  return { row, generation, revision, ordinary, stamp: source.stamp };
}

export async function claimExpedited(db: Tx, pipelineId: string | undefined, lane: PilotLane) {
  const token = randomUUID();
  const [job] = await pilotQuery<Reservation | {outcome:'occupied'}>(db)`
    SELECT * FROM bisu_pilot.claim_file(${pipelineId ?? null}::text,${token}::text,${lane}::text)`;
  if (!job) return null;
  if (job.outcome === 'occupied') return 'occupied' as const;
  const current = await pilotSource(db,job.file_id,token,false);
  if (!current || current.generation !== job.generation_id || +current.revision !== +job.config_at) {
    await db.$executeRaw`UPDATE "PilotAriveProjection" SET "leaseToken"=NULL,"leaseUntil"=NULL,
      "manualRefreshRequestedAt"=COALESCE("manualRefreshRequestedAt",${job.manual_at}::timestamp),
      "hintRequestedAt"=COALESCE("hintRequestedAt",${job.hint_at}::timestamp)
      WHERE "pipelineId"=${job.file_id} AND "leaseToken"=${token}`;
    return null;
  }
  current.row.manualRefreshRequestedAt = job.manual_at;
  current.row.hintRequestedAt = job.hint_at;
  return { ...current, token, started: job.started, reason:job.reason };
}

export function confirmationDue(reason: Reason, changed: boolean, now: Date) {
  // A loan-list timestamp may reflect opening a tracker before saving it.
  // Only one extra read for an inconclusive signal, never a repeating timer.
  return reason === 'CHANGE' && !changed ? new Date(+now + 15_000) : null;
}

const elapsed = (end: Date,start: Date) => Math.min(2_147_483_647, Math.max(0,+end - +start));
export function pilotTiming(row: Pick<PilotFile,'collectedAt'|'manualRefreshRequestedAt'|'hintRequestedAt'|'nextAttemptAt'|'createdAt'> & {followupAt?: Date | null},
  started: Date, now: Date, reason: Reason) {
  const queued = row.manualRefreshRequestedAt ?? row.hintRequestedAt ??
    (reason === 'WATCH' ? null : reason === 'FOLLOWUP' ? row.followupAt : row.nextAttemptAt ?? row.createdAt);
  return {
    lastQueueMs: queued ? elapsed(started,queued) : null,
    lastReadMs: elapsed(now,started),
    lastIntervalMs: row.collectedAt ? elapsed(now,row.collectedAt) : null,
    lastRefreshReason: reason,
    fastFailureCount: 0,
  };
}
