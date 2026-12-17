import 'server-only';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { ariveLeadershipPilotReadSession, readAriveNotes, type AriveNote } from './ariveClient';
import { AriveTransportError } from './ariveTransport';
import { pilotLinkMatches } from './ariveLeadershipPilotIdentity';
import { reviewedOwnerCondition } from './arivePilotReviewedOwner';
import { planArivePipelineSync, type ArivePipelineTracker } from './arivePipelineMapping';

// A change is only a scheduling hint. The ordinary collector is the ONLY path
// that can verify identity, publish a complete result or advance collectedAt.
type Claim = {
  pipelineId: string; ariveGuid: string; ariveLoanId: string; identityHash: string;
  generation: number; projectionVersion: number; collectedAt: Date; connectionRevision: Date;
  fastLeaseToken: string; fastLeaseUntil: Date; loan: Parameters<typeof pilotLinkMatches>[0];
  notes: AriveNote[]; trackers: ArivePipelineTracker[]; loanUpdatedAt: Date; pipelineVersion: number;
};
type Session = Awaited<ReturnType<typeof ariveLeadershipPilotReadSession>>;
const utc = Prisma.sql`timezone('UTC', now())`;
const enabled = Prisma.sql`c.id='company' AND c.enabled AND c.accelerated AND c."fastScanEnabled" AND c."cohortLimit" IS NULL`;
const eligible = Prisma.sql`"PilotAriveProjection"."enrollmentStatus"='VERIFIED'
  AND "PilotAriveProjection"."failureCount"=0
  AND ("PilotAriveProjection"."leaseUntil" IS NULL OR "PilotAriveProjection"."leaseUntil"<=${utc})
  AND "PilotAriveProjection"."archivedAt" IS NULL AND "PilotAriveProjection".sheet IN ('PIPELINE','RESTRUCTURE')
  AND o."archivedAt" IS NULL AND o.sheet IN ('PIPELINE','RESTRUCTURE')
  AND EXISTS (SELECT 1 FROM "Task" request WHERE request.id=o."sourceTaskId"
    AND request."submissionData"->>'leadershipPilotTest' IS DISTINCT FROM 'true')
  AND NOT EXISTS (SELECT 1 FROM "ArivePracticeLoan" test
    WHERE test."ariveLoanId" IN (l."loanNumber","PilotAriveProjection"."ariveLoanId")
      OR test."ariveGuid"="PilotAriveProjection"."ariveGuid")
  AND CASE
    WHEN "PilotAriveProjection"."borrowerAttestation"->>'basis'='PILOT_FILE_REVIEW' THEN ${reviewedOwnerCondition()}
    WHEN "PilotAriveProjection"."identityHash" LIKE 'corrected:v1:%' THEN
      "PilotAriveProjection"."borrowerAttestation" IS NULL AND NOT EXISTS (
        SELECT 1 FROM "Loan" other WHERE other."loanNumber"="PilotAriveProjection"."ariveLoanId" AND other.id<>l.id)
    ELSE l."loanNumber"="PilotAriveProjection"."ariveLoanId" END`;

async function claim(db: typeof prisma) {
  // Serialize only the slot reservation, never a network call. Count live leases
  // across cron invocations, including when another machine is already running.
  const [, jobs] = await db.$transaction([
    db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('bisu-pilot-admission'))`,
    db.$queryRaw<Claim[]>`WITH candidate AS (
      SELECT "PilotAriveProjection"."pipelineId", c.generation, o.version AS "pipelineVersion",
        l."updatedAt" AS "loanUpdatedAt", l.id AS "sourceId"
      FROM "PilotAriveProjection"
      JOIN "ProcessingPipelineLoan" o ON o.id="PilotAriveProjection"."pipelineId"
      JOIN "Loan" l ON l.id=o."loanId"
      JOIN "AriveIntegrationConfig" config ON config.id='company' AND config."updatedAt"="PilotAriveProjection"."connectionRevision"
      JOIN "PilotAriveControl" c ON ${enabled}
      JOIN "AriveConnectionRuntime" r ON r.id='company' AND r.enabled AND (r."cooldownUntil" IS NULL OR r."cooldownUntil"<=${utc})
      WHERE ${eligible}
        AND (SELECT count(*) FROM "PilotAriveProjection" busy
          WHERE busy."fastLeaseToken" IS NOT NULL AND busy."fastLeaseUntil">${utc})
          < CASE WHEN c.accelerated AND c."acceleratedAt"<=${utc}-interval '2 minutes' THEN 2 ELSE 1 END
        AND "ariveGuid" ~ '^[a-zA-Z0-9-]{1,100}$' AND "ariveLoanId" ~ '^[1-9][0-9]{0,14}$' AND "identityHash" IS NOT NULL
        AND "collectedAt" IS NOT NULL AND "manualRefreshRequestedAt" IS NULL AND "hintRequestedAt" IS NULL
        AND ("watchedUntil" IS NULL OR "watchedUntil"<=${utc})
        AND ("fastLeaseUntil" IS NULL OR "fastLeaseUntil"<=${utc})
        AND greatest("collectedAt","fastCheckedAt")<=${utc}-interval '25 seconds'
      -- Oldest independent check first. Start at the other end of the full
      -- queue so both passes don't race to read the same overdue files.
      ORDER BY "fastCheckedAt" ASC NULLS FIRST, "collectedAt" DESC, "pipelineId"
      LIMIT 1 FOR UPDATE OF "PilotAriveProjection" SKIP LOCKED
    )
    UPDATE "PilotAriveProjection" p SET "fastLeaseToken"=${randomUUID()}, "fastLeaseUntil"=${utc}+interval '75 seconds'
    FROM candidate j JOIN "Loan" l ON l.id=j."sourceId"
      JOIN "User" lo ON lo.id=l."loanOfficerId" LEFT JOIN "User" secondary ON secondary.id=l."secondaryLoanOfficerId"
    WHERE p."pipelineId"=j."pipelineId"
    RETURNING p."pipelineId", p."ariveGuid", p."ariveLoanId", p."identityHash", p."fastLeaseToken", p."fastLeaseUntil",
      p."projectionVersion", p."collectedAt", p."connectionRevision", p.notes, p.snapshot#>'{source,trackers}' AS trackers,
      j.generation, j."pipelineVersion", j."loanUpdatedAt",
      jsonb_build_object('id',l.id,'loanNumber',l."loanNumber",'borrowerName',l."borrowerName",
        'borrowerFirstName',l."borrowerFirstName",'borrowerLastName',l."borrowerLastName",
        'loanOfficer',jsonb_build_object('email',lo.email),'secondaryLoanOfficer',jsonb_build_object('email',secondary.email),
        'amount',trim_scale(l.amount)::text,'propertyAddress',l."propertyAddress",
        'borrowerEmail',l."borrowerEmail",'borrowerPhone',l."borrowerPhone") AS loan`,
  ], { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  return jobs[0];
}

type Outcome = 'retry' | 'changed' | 'same';
async function finish(db: typeof prisma, job: Claim, result: Outcome) {
  const updates = result === 'retry'
    ? Prisma.sql`"fastFailureCount"=least(6,"fastFailureCount"+1),
        "fastLeaseUntil"=${utc}+interval '30 seconds'*(1<<least(5,"fastFailureCount"))`
    : Prisma.sql`"fastFailureCount"=0, "fastCheckedAt"=${utc}, "fastLeaseUntil"=NULL`;
  const enqueue = result === 'changed'
    ? Prisma.sql`, "hintRequestedAt"=coalesce("hintRequestedAt",${utc}), "nextAttemptAt"=least("nextAttemptAt",${utc})`
    : Prisma.empty;
  return db.$executeRaw`UPDATE "PilotAriveProjection" SET "fastLeaseToken"=NULL, ${updates} ${enqueue}
    FROM "PilotAriveControl" c, "AriveIntegrationConfig" config, "ProcessingPipelineLoan" o JOIN "Loan" l ON l.id=o."loanId"
    WHERE "pipelineId"=${job.pipelineId} AND "fastLeaseToken"=${job.fastLeaseToken} AND "fastLeaseUntil">${utc}
      AND ${enabled} AND c.generation=${job.generation}
      AND config.id='company' AND config."updatedAt"=${job.connectionRevision} AND config."updatedAt"="connectionRevision"
      AND "ariveGuid"=${job.ariveGuid} AND "ariveLoanId"=${job.ariveLoanId} AND "identityHash"=${job.identityHash}
      AND "projectionVersion"=${job.projectionVersion} AND "collectedAt"=${job.collectedAt}
      AND o.id="pipelineId" AND o.version=${job.pipelineVersion} AND l.id=${job.loan.id} AND l."updatedAt"=${job.loanUpdatedAt}
      AND ${eligible}`;
}

// The same source mapper as a complete read handles date-only values, tracker
// history and status arrays. Its suggested pipeline edits are never consumed.
function sourceTrackers(trackers: unknown) {
  const now = new Date();
  return planArivePipelineSync({ details: {}, trackers, now, current: {
    sheet: 'PIPELINE', pipelineStatus: 'SUBBED_TO_UW', statusChangedAt: now, movedAt: null, archivedAt: null,
    titleStatus: 'NOT_STARTED', payoffStatus: 'NOT_STARTED', hoiStatus: 'NOT_STARTED',
    payoffOrderedAt: null, hoiOrderedAt: null, appraisalNeeded: null, appraisalOrderedAt: null,
    appraisalScheduledAt: null, appraisalBackAt: null, cdSent: false, cdWarningStartsAt: null,
    rateLock: false, rateLockExpiresAt: null, rateLockConfirmedAt: null, rateLockRequestedAt: null,
    rateLockRequestedById: null, approvedWithConditionsAt: null, fundedAt: null, estimatedSigningAt: null,
    payoffExpiresAt: null,
  } }).source.trackers;
}

function notesKey(notes: AriveNote[]): string[] {
  return notes.map(n => JSON.stringify([n.id,n.author,n.text,n.createdAt,n.updatedAt,notesKey(n.replies)])).sort();
}
function trackerKey(trackers: ArivePipelineTracker[]) {
  return trackers.map(t => JSON.stringify([t.name,t.label,t.status,t.statusLabel,t.date,
    t.history.map(h => JSON.stringify([h.status,h.label,h.date])).sort()])).sort();
}
function equal(a: string[], b: string[]) {
  return a.length === b.length && a.every((v,i) => b[i] === v);
}

async function check(job: Claim, api: Session, deadlineMs: number) {
  const guarded: Session = async path => {
    if (Date.now() + 25_000 >= Math.min(deadlineMs, +job.fastLeaseUntil)) throw new Error('Fast scan lease expiring');
    return api(path);
  };
  const notes = await readAriveNotes(job.ariveGuid, guarded);
  if (!equal(notesKey(notes), notesKey(job.notes))) return 'changed';
  const trackers = await guarded(`/loans/${encodeURIComponent(job.ariveGuid)}/trackers`);
  return equal(trackerKey(sourceTrackers(trackers)), trackerKey(job.trackers)) ? 'same' : 'changed';
}

export async function runPilotFastScan({
  deadlineMs, db = prisma, session = ariveLeadershipPilotReadSession,
}: { deadlineMs: number; db?: typeof prisma; session?: typeof ariveLeadershipPilotReadSession }) {
  const totals = { checked: 0, queued: 0, failed: 0, discarded: 0 };
  if ((process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production') || !Number.isFinite(deadlineMs)) return totals;
  let stop = false;
  async function lane() {
    // Reuse the same read-only transport in a sequential lane. Every GET
    // still reserves its own provider slot and checks credential rotation.
    let connection: { generation: number; revision: number; api: Session } | undefined;
    while (!stop && Date.now() + 30_000 < deadlineMs) {
      const job = await claim(db);
      if (!job) return;
      let result: Outcome = 'retry';
      try {
        if (pilotLinkMatches(job.loan, job)) {
          if (!connection || connection.generation !== job.generation || connection.revision !== +job.connectionRevision) {
            connection = undefined;
            connection = { generation: job.generation, revision: +job.connectionRevision, api: await session() };
          }
          result = await check(job, connection.api, deadlineMs);
        }
      } catch (error) {
        if (!connection || error instanceof AriveTransportError) stop = true;
      }
      if (!(await finish(db, job, result))) totals.discarded++;
      else if (result === 'retry') totals.failed++;
      else {
        totals.checked++;
        if (result === 'changed') totals.queued++;
      }
    }
  }
  const runs = await Promise.allSettled([lane(), lane()]);
  for (const run of runs) if (run.status === 'rejected') throw run.reason;
  return totals;
}
