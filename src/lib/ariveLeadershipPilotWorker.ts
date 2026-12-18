import 'server-only';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { AriveError, ariveLeadershipPilotReadSession } from './ariveClient';
import { collectAriveLoan } from './ariveSyncCollection';
import { AriveTransportError } from './ariveTransport';
import { ariveRolloutCohortWhere, ariveRolloutJson, rolloutLoanSelect, stableAriveValue } from './ariveRollout';
import { jsonRecord } from './ariveSyncState';
import { isPilotFileAccessError, PILOT_FILE_ACCESS_ERROR } from './ariveSyncTypes';
import { corroboratedPilotIdentityHash, correctedPilotIdentityHash, isCorrectedPilotLink, isMiddleNamePilotLink, pilotIdentityHash, pilotLinkMatches } from './ariveLeadershipPilotIdentity';
import { findPilotAriveCandidate, verifyPilotAriveCandidate } from './arivePilotCandidate';
import { availablePilotLink, pilotLinkIssue } from './arivePilotLink';
import { inspectPilotBorrower } from './arivePilotBorrowerMatch';
import { fileReview, proposeFileReview, reviewedSourceLoan, reviewInScope } from './arivePilotFileReview';
import { reviewedOwnerValid } from './arivePilotReviewedOwner';
import { normalizeAriveIdentity } from './ariveIdentity';
import { leadershipPilotProjection, pilotProjectionChanged, PilotMatchReview } from './ariveLeadershipPilotProjection';
import { collectPilotChangeHints, FULL_PILOT_HINT_INTERVAL_MS } from './ariveLeadershipPilotHints';
import { parseArivePipelineDate } from './arivePipelineMapping';
import { readPilotPackage } from './submissionPilot';
import { diagnosticSourceSelect } from './ariveDiagnosticSource';
import { previousPilotReview, priorPilotDiagnostics } from './ariveLeadershipPilotReview';

import { claimExpedited, confirmationDue, finishUnchanged, scheduledPilotLanes, pilotSource, pilotTiming, type PilotLane } from './arivePilotScheduler';
import { pilotQuery, setPilotPoolCapacity } from './arivePilotDatabase';

const CONNECTION = 'company';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MANUAL_ACCESS_RETRY_MS = 5 * MINUTE;
const COHORT_FILE_SLOTS = 2;
const FULL_PIPELINE_FILE_SLOTS = 4;
const selectLoan = {
  ...rolloutLoanSelect,
  amount: true,
  propertyAddress: true,
  program: true,
  borrowerPhone: true,
  borrowerEmail: true,
} as const;
const includeFile = {
  pipeline: {
    include: {
      loan: { select: selectLoan },
      ariveSync: {
        select: {
          ariveLoanId: true,
          ariveGuid: true,
          enrollmentStatus: true,
          verifiedOriginatorEmail: true,
          everFunded: true,
        },
      },
    },
  },
} as const;
export type PilotFile = Prisma.PilotAriveProjectionGetPayload<{include:typeof includeFile}>;
type Options = {
  pipelineId?: string;
  deadlineMs?: number;
  db?: typeof prisma;
  now?: () => Date;
  sleep?: (milliseconds: number) => Promise<void>;
  session?: typeof ariveLeadershipPilotReadSession;
};
type Tx = Prisma.TransactionClient;
const lock = (tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('arive-leadership-pilot'))`;
const transactionOptions = { maxWait: 10_000, timeout: 20_000 };
const allowedEnvironment = () => !process.env.VERCEL_ENV || process.env.VERCEL_ENV === 'production';
class PilotSourceChanged extends Error {}
class PilotFileAccessError extends Error {
  constructor(detail: string) {
    super(`${PILOT_FILE_ACCESS_ERROR} ${detail} Ask an Arive admin to confirm branch access to this file.`);
  }
}

async function exactMatch(number: string, read: Awaited<ReturnType<typeof ariveLeadershipPilotReadSession>>) {
  const found = await read(`/loans?searchField=DISPLAY_ID&searchValue=${encodeURIComponent(number)}&limit=100&offset=0`);
  if (!Array.isArray(found.rows) || found.rows.length >= 100 ||
      (found.count !== undefined && found.count !== found.rows.length))
    throw new PilotMatchReview('Arive search was incomplete.');
  const matches = found.rows.map(jsonRecord)
    .filter((entry: Record<string, unknown>) => String(entry.ariveLoanId) === number);
  if (!matches.length) return null;
  if (matches.length > 1) throw new PilotMatchReview('Arive returned multiple files with the exact loan number.');
  const guid: unknown = matches[0].sysGUID;
  if (typeof guid !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(guid))
    throw new PilotMatchReview('Missing a valid permanent Arive loan ID.');
  return guid;
}

async function practiceEligibility(
  db: Pick<Tx, 'arivePracticeLoan' | 'task'>,
  row: { sourceTaskId: string; loanId: string },
  number: string,
  guid?: string,
) {
  const registered = await db.arivePracticeLoan.findFirst({
    where: { OR: [{ ariveLoanId: number }, ...(guid ? [{ ariveGuid: guid }] : [])] },
    select: { ariveLoanId: true, ariveGuid: true, enabled: true, label: true, createdById: true },
  });
  const excluded = { allowed: false, guid: null };
  if (
    registered &&
    (!registered.enabled ||
      registered.ariveLoanId !== number ||
      !registered.ariveGuid ||
      (guid && registered.ariveGuid !== guid) ||
      registered.label !== 'Leadership test submission')
  )
    return excluded;
  const request = await db.task.findUnique({
    where: { id: row.sourceTaskId, submissionData: { path: ['leadershipPilotTest'], equals: true } },
    select: { kind: true, loanId: true, submissionData: true },
  });
  if (!request && !registered) return { allowed: true, guid: null };
  const data = jsonRecord(request?.submissionData);
  if (
    request?.kind !== 'SUBMIT_PROCESSING' ||
    request.loanId !== row.loanId ||
    data.leadershipPilotTest !== true ||
    typeof data.processingDocumentTaskId !== 'string'
  )
    return excluded;
  const documentTask = await db.task.findUnique({
    where: { id: data.processingDocumentTaskId },
    select: { kind: true, title: true, loanId: true, submissionData: true },
  });
  const testPackage = readPilotPackage(documentTask?.submissionData);
  if (
    !documentTask ||
    documentTask.kind !== null ||
    documentTask.title !== 'Processing submission pilot — documents' ||
    documentTask.loanId !== row.loanId ||
    !testPackage?.leadershipTest ||
    !testPackage.leadershipSubmitterId ||
    (registered && testPackage.leadershipSubmitterId !== registered.createdById) ||
    !testPackage.ariveLink?.id ||
    (registered && testPackage.ariveLink.id !== registered.ariveGuid) ||
    (guid && testPackage.ariveLink.id !== guid) ||
    testPackage.ariveLink.loanNumber !== number
  )
    return excluded;
  return { allowed: true, guid: testPackage.ariveLink.id };
}

// Seed lightweight private queue rows. Existing Standard tasks, notifications,
// loan rows and enrollment exceptions are only read.
async function discover(db: typeof prisma, now: Date) {
  // Most cron ticks have nothing to enroll. A read-only preflight must never
  // stall already-running files. Actual enrollment still repeats both checks
  // under the exclusive lock, and each claim independently checks the mode.
  if (db.pilotAriveControl && db.processingPipelineLoan) {
    const control = await db.pilotAriveControl.findUnique({ where: { id: CONNECTION },
      select: { enabled: true, accelerated: true, capacityLevel: true, cohortLimit: true } });
    if (control?.enabled && control.accelerated && control.capacityLevel > 0 && control.cohortLimit === null) {
      const candidate = await db.processingPipelineLoan.findFirst({
        where: { ...ariveRolloutCohortWhere(now), pilotArive: null }, select: { id: true },
      });
      if (!candidate) return { capacity: control.capacityLevel };
    }
  }
  return db.$transaction(async (tx) => {
    await lock(tx);
    const control = await tx.pilotAriveControl.findUnique({ where: { id: CONNECTION } });
    if (!control?.enabled) return;
    const candidates = await tx.processingPipelineLoan.findMany({
      where: { ...ariveRolloutCohortWhere(now), pilotArive: null },
      select: {
        ...diagnosticSourceSelect,
        ariveSync: {
          select: {
            ...diagnosticSourceSelect.ariveSync.select,
            enrollmentStatus: true,
            enrollmentIssue: true,
            ariveLoanId: true,
            updatedAt: true,
          },
        },
      },
      // Keep this transaction short while submissions and manual refreshes use the
      // same lock. Later runs pick up the remaining rows through pilotArive: null.
      orderBy: [{ sheet: 'asc' }, { createdAt: 'desc' }, { id: 'asc' }],
      take: 100,
    });
    if (candidates.length) {
      const config = await tx.ariveIntegrationConfig.findUnique({
        where: { id: CONNECTION },
        select: { updatedAt: true },
      });
      const evidence = config
        ? await priorPilotDiagnostics(
            tx,
            candidates.map((row) => row.id),
            config.updatedAt,
          )
        : [];
      const byId = new Map(evidence.map((entry) => [entry.pipelineId, entry]));
      await tx.pilotAriveProjection.createMany({
        data: candidates.map((row) => {
          const source = {
            ...row,
            ariveSync: row.ariveSync
              ? { ariveGuid: row.ariveSync.ariveGuid, verifiedOriginatorEmail: row.ariveSync.verifiedOriginatorEmail }
              : null,
          };
          const issue = config ? previousPilotReview(source, row.ariveSync, byId.get(row.id), config.updatedAt) : null;
          return {
            pipelineId: row.id,
            ariveLoanId: row.loan.loanNumber,
            ...(issue
              ? {
                  enrollmentStatus: 'REVIEW',
                  enrollmentIssue: issue,
                  // The exception is visible immediately. The regular collector can recheck it;
                  // known exceptions do not consume a small cohort's first verification slots.
                  nextAttemptAt: new Date(+now + HOUR),
                  identityHash: pilotIdentityHash(row.loan),
                  connectionRevision: config!.updatedAt,
                }
              : {}),
          };
        }),
        skipDuplicates: true,
      });
      await tx.pilotAriveControl.update({ where: { id: CONNECTION }, data: { revision: { increment: 1 } } });
    }
    return control.cohortLimit === null && control.accelerated
      ? { capacity: control.capacityLevel ?? 0 } : control.cohortLimit === null;
  }, transactionOptions);
}

/** Caller must first authorize the active Pilot role and the underlying loan. */
export async function requestPilotFileRefresh(
  pipelineId: string,
  options: { watch?: boolean; expectedIdentityHash?: string } = {},
  db: typeof prisma = prisma,
) {
  if (!allowedEnvironment()) return { queued: false, reason: 'UNAVAILABLE' } as const;
  return db.$transaction(async (tx) => {
    await lock(tx);
    const control = await tx.pilotAriveControl.findUnique({ where: { id: CONNECTION } });
    if (!control?.enabled) return { queued: false, reason: 'PAUSED' } as const;
    const row = await tx.processingPipelineLoan.findUnique({
      where: { id: pipelineId },
      select: {
        loan: { select: { ...selectLoan, updatedAt: true } },
        pilotArive: { select: { enrollmentStatus: true, manualRefreshRequestedAt: true, leaseToken: true, leaseUntil: true,
          ariveLoanId: true, ariveGuid: true, identityHash: true, connectionRevision: true, lastAttemptAt: true, nextAttemptAt: true, failureCount: true,
          enrollmentIssue: true, lastError: true } },
      },
    });
    if (!row || (options.expectedIdentityHash && options.expectedIdentityHash !== pilotIdentityHash(row.loan)))
      return { queued: false, reason: 'UNAVAILABLE' } as const;
    if (row.pilotArive?.enrollmentStatus === 'EXCLUDED') return { queued: false, reason: 'EXCLUDED' } as const;
    const now = new Date();
    const reading = Boolean(row.pilotArive?.leaseToken && row.pilotArive.leaseUntil && row.pilotArive.leaseUntil > now);
    if (control.cohortLimit !== null && row.pilotArive?.enrollmentStatus !== 'VERIFIED' && !reading) {
      const reserved = await tx.pilotAriveProjection.count({
        where: { OR: [{ enrollmentStatus: 'VERIFIED' }, { leaseToken: { not: null }, leaseUntil: { gt: now } }] },
      });
      if (reserved >= control.cohortLimit) return { queued: false, reason: 'COHORT_FULL' } as const;
    }
    if (reading && !options.watch) return { queued: false, reason: 'IN_PROGRESS' } as const;
    const previous = row.pilotArive;
    let recheckCorrectedFile = false;
    if (!options.watch && previous?.nextAttemptAt && previous.nextAttemptAt > now &&
        (previous.enrollmentStatus === 'REVIEW' || previous.failureCount > 0)) {
      // A prior failure applies to the identity and connection that were checked.
      // An explicit Sync can retry a correction. Ordinary retries, passive
      // watching and all provider-wide limits continue to use their normal gates.
      const identityChanged = previous.identityHash === null
        ? previous.ariveLoanId !== row.loan.loanNumber : !pilotLinkMatches(row.loan, previous);
      recheckCorrectedFile = identityChanged && (!previous.lastAttemptAt || row.loan.updatedAt > previous.lastAttemptAt);
      if (!recheckCorrectedFile) {
        const config = await tx.ariveIntegrationConfig.findUnique({ where: { id: CONNECTION }, select: { updatedAt: true } });
        const lastCheck = previous.lastAttemptAt ?? previous.connectionRevision;
        recheckCorrectedFile = !!config && !!lastCheck && config.updatedAt > lastCheck;
        if (!recheckCorrectedFile && config && previous.enrollmentStatus === 'REVIEW' &&
            (previous.enrollmentIssue === 'Arive loan, borrower or originator did not match.' ||
             previous.enrollmentIssue === 'The borrower name differs. The primary borrower’s middle name, full subject property, loan amount and contact did not verify the link.') &&
            previous.lastError === previous.enrollmentIssue) {
          const [prior] = await priorPilotDiagnostics(tx, [pipelineId], config.updatedAt);
          recheckCorrectedFile = prior?.borrowerOnly === true && prior.loanId === row.loan.id &&
            prior.number === row.loan.loanNumber && prior.outcome === 'IDENTITY_MISMATCH';
        }
      }
    }
    // A branch permission fix need not change the connection credentials.
    // Only an explicit request advances this file's daily retry. Keep a
    // minimum interval even when several leaders press Sync now together.
    const accessRetry = previous?.enrollmentStatus === 'VERIFIED' && previous.lastAttemptAt &&
      previous.nextAttemptAt && isPilotFileAccessError(previous.lastError)
      ? new Date(Math.max(+now, +previous.lastAttemptAt + MANUAL_ACCESS_RETRY_MS))
      : null;
    const nextAttemptAt = recheckCorrectedFile ? now
      : accessRetry && previous?.nextAttemptAt && accessRetry < previous.nextAttemptAt ? accessRetry : null;
    const data = options.watch
      ? { watchedUntil: new Date(+now + 2 * MINUTE) }
      : { manualRefreshRequestedAt: previous?.manualRefreshRequestedAt ?? now, ...(nextAttemptAt && { nextAttemptAt }) };
    await tx.pilotAriveProjection.upsert({
      where: { pipelineId },
      create: { pipelineId, ariveLoanId: row.loan.loanNumber, ...data },
      update: data,
    });
    if (options.watch && !reading && control.accelerated && control.cohortLimit === null &&
        previous?.enrollmentStatus === 'VERIFIED' && !previous.failureCount &&
        (!previous.lastAttemptAt || +now - +previous.lastAttemptAt >= 10_000))
      return { queued: true, kickWatch: true } as const;
    return { queued: true } as const;
  });
}

function isEligible(file: { sheet: string; archivedAt: Date | null; fundedAt: Date | null }, now: Date) {
  return (
    !file.archivedAt &&
    (file.sheet === 'PIPELINE' ||
      file.sheet === 'RESTRUCTURE' ||
      (file.sheet === 'FUNDING' && (!file.fundedAt || +file.fundedAt >= +now - 90 * 24 * HOUR)))
  );
}

const admissionTurns = ['active-retry', 'active-new', 'oldest'] as const;
type AdmissionTurn = typeof admissionTurns[number];
async function claim(db: typeof prisma, now: Date, pipelineId: string | undefined, preferWatched: boolean, turn: AdmissionTurn) {
  return db.$transaction(async (tx) => {
    await lock(tx);
    // Read the cohort slots, global lease slots and connection revision in one
    // snapshot after acquiring the same lock used by the operator and publishers.
    const [capacity] = await tx.$queryRaw<Array<{
      generation: number; cohortLimit: number | null; revision: Date; active: number; reserved: number;
    }>>`
      SELECT c.generation,c."cohortLimit",a."updatedAt" AS revision,slots.active,slots.reserved
      FROM "PilotAriveControl" c JOIN "AriveIntegrationConfig" a ON a.id=c.id
      CROSS JOIN LATERAL (
        SELECT COUNT(*) FILTER (WHERE p."leaseToken" IS NOT NULL AND p."leaseUntil">${now})::int AS active,
               COUNT(*)::int AS reserved
        FROM "PilotAriveProjection" p
        WHERE p."enrollmentStatus"='VERIFIED' OR (p."leaseToken" IS NOT NULL AND p."leaseUntil">${now})
      ) slots
      WHERE c.id=${CONNECTION} AND c.enabled`;
    if (!capacity) return null;
    const fileSlots = capacity.cohortLimit === null ? FULL_PIPELINE_FILE_SLOTS : COHORT_FILE_SLOTS;
    if (capacity.active >= fileSlots) return 'occupied' as const;
    const statuses =
      capacity.cohortLimit !== null && capacity.reserved >= capacity.cohortLimit
        ? ['VERIFIED']
        : ['PENDING', 'VERIFIED', 'REVIEW'];
    const eligible: Prisma.PilotAriveProjectionWhereInput = {
      ...(pipelineId ? { pipelineId } : {}),
      enrollmentStatus: { in: statuses },
      AND: [
        { OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
        {
          OR: [
            { nextAttemptAt: null },
            { nextAttemptAt: { lte: now } },
            { manualRefreshRequestedAt: { not: null }, failureCount: 0 },
            { hintRequestedAt: { not: null }, failureCount: 0 },
          ],
        },
        { OR: [{ lastAttemptAt: null }, { lastAttemptAt: { lte: new Date(+now - 10_000) } }] },
        {
          OR: [
            { pipeline: ariveRolloutCohortWhere(now) },
            { manualRefreshRequestedAt: { not: null } },
            { enrollmentStatus: 'VERIFIED', routingProvenance: { path: ['kind'], equals: 'ARCHIVE' } },
          ],
        },
      ],
    };
    const fullAdmission = capacity.cohortLimit === null && !pipelineId && !preferWatched;
    const order: Prisma.PilotAriveProjectionOrderByWithRelationInput[] = [
      { nextAttemptAt: { sort: 'asc', nulls: preferWatched ? 'last' : 'first' } },
      // A reserved cross-sheet turn uses arrival order for untried files, so
      // an influx of active loans cannot keep an older Restructure or Funding waiting.
      ...(!fullAdmission || turn !== 'oldest' ? [{ pipeline: { sheet: 'asc' as const } }] : []),
      { createdAt: 'asc' },
      { pipelineId: 'asc' },
    ];
    const priority = {
      OR: [
        { manualRefreshRequestedAt: { not: null } },
        { watchedUntil: { gt: now } },
        { hintRequestedAt: { not: null } },
      ],
    };
    let prioritized;
    if (preferWatched && !pipelineId) {
      prioritized = await tx.pilotAriveProjection.findFirst({
        where: { AND: [eligible, priority] },
        orderBy: [
          { manualRefreshRequestedAt: { sort: 'asc', nulls: 'last' } },
          { hintRequestedAt: { sort: 'asc', nulls: 'last' } },
          ...order,
        ],
        include: includeFile,
      });
    } else if (fullAdmission && turn !== 'oldest') {
      // A cron timeout gives a new file a real due date. Without this lane,
      // it sits behind every untried file (NULL due date) on other sheets.
      prioritized = await tx.pilotAriveProjection.findFirst({
        where: { AND: [eligible, {
          enrollmentStatus: 'PENDING', collectedAt: null, pipeline: { sheet: 'PIPELINE', archivedAt: null },
          OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
        }] },
        orderBy: [
          { nextAttemptAt: { sort: 'asc', nulls: turn === 'active-retry' ? 'last' : 'first' } },
          { createdAt: 'asc' }, { pipelineId: 'asc' },
        ],
        include: includeFile,
      });
    }
    const row =
      prioritized ??
      (await tx.pilotAriveProjection.findFirst({ where: eligible, orderBy: order, include: includeFile }));
    if (!row) return null;
    const token = randomUUID();
    await tx.pilotAriveProjection.update({
      where: { pipelineId: row.pipelineId },
      data: {
        leaseToken: token,
        leaseUntil: new Date(+now + 3 * MINUTE),
        lastAttemptAt: now,
        manualRefreshRequestedAt: null,
        hintRequestedAt: null,
      },
    });
    return { row, revision: capacity.revision, started: now, token, generation: capacity.generation };
  }, transactionOptions);
}
type Claim = Exclude<Awaited<ReturnType<typeof claim>>, null | 'occupied'> & {
  reason?: Parameters<typeof pilotTiming>[3]; ordinary?: boolean; stamp?: string;
};

/** Caller holds the collector lock. Both a published snapshot and new review
 * evidence must still describe the same loan, connection and unexpired lease. */
async function currentPilotSource(tx: Tx, job: Claim, matchHash: string, clock: () => Date) {
  const { row, token } = job;
  const fresh = job.reason ? await pilotSource(tx, row.pipelineId, token, true) : null;
  const publication = job.reason ? fresh : (await tx.$queryRaw<Array<{ generation: number; revision: Date }>>`
    SELECT c.generation,a."updatedAt" AS revision
    FROM "AriveIntegrationConfig" a JOIN "PilotAriveControl" c ON c.id=a.id
    CROSS JOIN "ProcessingPipelineLoan" p JOIN "Loan" l ON l.id=p."loanId"
    WHERE a.id=${CONNECTION} AND c.enabled AND p.id=${row.pipelineId} AND l.id=${row.pipeline.loan.id}
    FOR SHARE OF a,p,l`)[0];
  const current = job.reason ? fresh?.row : await tx.pilotAriveProjection.findUnique({ where: { pipelineId: row.pipelineId }, include: includeFile });
  const now = clock();
  if (!publication || publication.generation !== job.generation || +publication.revision !== +job.revision ||
      !current || current.pipeline.loan.id !== row.pipeline.loan.id || current.leaseToken !== token || !current.leaseUntil || current.leaseUntil <= now ||
      current.projectionVersion !== row.projectionVersion || pilotIdentityHash(current.pipeline.loan) !== matchHash ||
      (!isEligible(current.pipeline, now) && !row.manualRefreshRequestedAt && jsonRecord(current.routingProvenance).kind !== 'ARCHIVE')) return null;
  return {current, now, ordinary: fresh?.ordinary};
}

async function collect(db: typeof prisma, job: Claim, options: Options) {
  const { row, started, token } = job;
  const clock = options.now ?? (() => new Date());
  const loan = row.pipeline.loan;
  const corrected = isCorrectedPilotLink(row.identityHash);
  const reviewReceipt = fileReview(row.borrowerAttestation);
  const scope = { pipelineId: row.pipelineId, revision: job.revision };
  let proposal: ReturnType<typeof proposeFileReview> = null;
  let number = reviewReceipt?.number ?? (corrected ? row.ariveLoanId : loan.loanNumber);
  const matchHash = pilotIdentityHash(loan);
  const owner = { pipelineId: row.pipelineId, leaseToken: token };
  const validOld =
    row.collectedAt &&
    pilotLinkMatches(loan, row) &&
    row.connectionRevision?.getTime() === job.revision.getTime();
  let excluded = false;
  let checkedBorrowerEvidence = false;
  try {
    // Only exact, previously verified pins can use the joined practice check.
    // New, reviewed and corrected links keep their full independent checks.
    const ordinary = !!(job.ordinary && validOld && row.enrollmentStatus === 'VERIFIED' && row.ariveGuid &&
      !row.borrowerAttestation && !corrected && loan.loanNumber === row.ariveLoanId);
    const practice = ordinary ? { allowed:true, guid:null } : await practiceEligibility(db, row.pipeline, loan.loanNumber);
    if (!practice.allowed) {
      excluded = true;
      throw new PilotMatchReview('Registered practice file.');
    }
    // Only a queued review of an unlinked eligible loan can search by contact.
    // Ordinary refreshes and previously pinned records never change targets.
    const canonicalLink = row.pipeline.ariveSync;
    const backfill = !corrected && !!row.manualRefreshRequestedAt && row.enrollmentStatus === 'REVIEW' &&
      isEligible(row.pipeline, started) && !practice.guid && !row.collectedAt &&
      !row.ariveGuid && !row.borrowerAttestation && !canonicalLink?.ariveGuid && canonicalLink?.enrollmentStatus !== 'VERIFIED';
    if (reviewReceipt && (!reviewInScope(reviewReceipt, loan, scope) || practice.guid ||
        row.connectionRevision?.getTime() !== +job.revision ||
        (row.ariveGuid && (row.ariveLoanId !== number || row.ariveGuid !== reviewReceipt.ariveGuid)) ||
        ((canonicalLink?.ariveGuid || canonicalLink?.enrollmentStatus === 'VERIFIED') &&
          (canonicalLink.ariveLoanId !== number || canonicalLink.ariveGuid !== reviewReceipt.ariveGuid)) ||
        (reviewReceipt.state === 'REQUESTED' ? row.enrollmentStatus !== 'REVIEW' || corrected :
          reviewReceipt.state !== 'APPROVED' || !corrected)))
      throw new PilotMatchReview('The private Pilot match needs review before another collection.');
    if (corrected && (!pilotLinkMatches(loan, row) || !row.ariveGuid || practice.guid || (row.borrowerAttestation && !reviewReceipt) ||
        row.connectionRevision?.getTime() !== job.revision.getTime()))
      throw new PilotMatchReview('The evidence for the Pilot correction changed. Reverify this file.');
    if (!backfill && !/^\d{1,15}$/.test(number)) throw new PilotMatchReview('Missing a confirmed numeric Arive loan number.');
    if (row.pipeline.sheet === 'FUNDING' && !row.pipeline.fundedAt)
      throw new PilotMatchReview('A funding date is required to verify eligibility.');
    if (!ordinary && !backfill && (await db.loan.count({ where: { loanNumber: number } })) !== (number === loan.loanNumber || reviewReceipt?.predecessor ? 1 : 0))
      throw new PilotMatchReview('Multiple portal records use this Arive number.');
    const session = await (options.session ?? ariveLeadershipPilotReadSession)();
    const retainedGuid = validOld && row.enrollmentStatus === 'VERIFIED' ? row.ariveGuid : null;
    let checkedPin = false;
    function checkRetainedGuid(found: string | null, accessFailed: boolean) {
      if (!found && accessFailed) throw new PilotFileAccessError('The branch search no longer returns this loan number.');
      if (!found) throw new PilotMatchReview('No exact loan number was found on the branch connection.');
      if ((validOld || corrected || (row.enrollmentStatus === 'REVIEW' && row.ariveLoanId === number)) &&
          row.ariveGuid && found !== row.ariveGuid)
        throw new PilotMatchReview('The branch search returned a different permanent ID for the previously verified Arive loan.');
      checkedPin = true;
      return found;
    }
    const api: typeof session = async (path, body, method) => {
      if (body || method || !path.startsWith('/loans')) throw new Error('READ_ONLY');
      if (Date.now() >= (options.deadlineMs ?? Infinity) - 20_000)
        throw new AriveTransportError('WORKER_DEADLINE', 'Retry on the next worker run.', new Date(+clock() + 5_000));
      try {
        return await session(path);
      } catch (error) {
        // Transport has already renewed the token and retried this GET. Check
        // the pinned number once through that same guarded branch session.
        // An unsuccessful branch search request is not proof of a file issue.
        if (retainedGuid && path.startsWith('/loans/') && error instanceof AriveError &&
            /^Arive API request returned HTTP 401\b/.test(error.message)) {
          if (!checkedPin) checkRetainedGuid(await exactMatch(number, api), true);
          const resource = path.endsWith('/trackers') ? 'trackers' : path.includes('/notes?') ? 'notes' : 'details';
          throw new PilotFileAccessError(`The branch search confirmed the file ID, but Arive did not return the loan ${resource}.`);
        }
        if (error instanceof AriveError && /^Arive API request returned HTTP 403\b/.test(error.message))
          throw new PilotMatchReview('Arive returned HTTP 403. The branch connection was denied access to this loan.');
        if (error instanceof AriveError && /^Arive API request returned HTTP 404\b/.test(error.message))
          throw new PilotMatchReview('Arive returned HTTP 404. The requested loan or resource was unavailable.');
        throw error;
      }
    };
    const candidate = backfill ? await findPilotAriveCandidate(loan, api) : null;
    if (candidate && !candidate.matched) throw new PilotMatchReview(pilotLinkIssue(candidate.reason));
    if (candidate) number = candidate.ariveLoanId;
    let linkedLoan: typeof loan = { ...loan, loanNumber: number };
    const pinned = candidate ?? (validOld || corrected
      ? row
      : canonicalLink?.enrollmentStatus === 'VERIFIED' && canonicalLink.ariveLoanId === number
        ? canonicalLink
        : null);
    let guid = practice.guid ?? pinned?.ariveGuid;
    const conflictsWithAttestation = (projection: typeof row) => {
      const receipt = jsonRecord(projection.borrowerAttestation).ariveGuid;
      const canonical = projection.pipeline.ariveSync;
      return projection.borrowerAttestation != null && (
        (projection.ariveLoanId === number && !!projection.ariveGuid && projection.ariveGuid !== receipt) ||
        (canonical?.enrollmentStatus === 'VERIFIED' && canonical.ariveLoanId === number && !!canonical.ariveGuid && canonical.ariveGuid !== receipt));
    };
    if (conflictsWithAttestation(row)) throw new PilotMatchReview('A previously verified permanent loan ID differs from the Pilot approval.');
    if (practice.guid && pinned?.ariveGuid && practice.guid !== pinned.ariveGuid)
      throw new PilotMatchReview('The test package and existing verified loan reference disagree.');
    // Recheck a prior access failure before attempting another protected read.
    // Once quarantined, a mismatched GUID cannot be adopted on the next pass.
    const retryAccess = !!retainedGuid && isPilotFileAccessError(row.lastError);
    if (!guid || row.borrowerAttestation != null || retryAccess || (validOld && row.enrollmentStatus === 'REVIEW')) {
      const found = checkRetainedGuid(await exactMatch(number, api), retryAccess);
      if (row.borrowerAttestation != null && !(reviewReceipt?.state === 'REQUESTED' && reviewReceipt.ariveGuid === null) &&
          found !== jsonRecord(row.borrowerAttestation).ariveGuid)
        throw new PilotMatchReview('The approved Pilot identity has a different permanent file ID.');
      guid = found;
    }
    if (typeof guid !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(guid))
      throw new PilotMatchReview('Missing a valid permanent Arive loan ID.');
    if (reviewReceipt?.state === 'APPROVED' && !await reviewedOwnerValid(db, row.pipelineId, number, guid))
      throw new PilotMatchReview('The reviewed Pilot file owner changed.');
    if (!(ordinary && guid === row.ariveGuid) && !(await practiceEligibility(db, row.pipeline, number, guid)).allowed) {
      excluded = true;
      throw new PilotMatchReview('Registered practice file.');
    }
    const permanentGuid = guid;
    const verify = (details: unknown) => {
      const sourceModifiedAt = parseArivePipelineDate(jsonRecord(details).modifiedDateTime);
      if (validOld && sourceModifiedAt && row.sourceModifiedAt && sourceModifiedAt < row.sourceModifiedAt)
        throw new Error('REGRESSED');
      if (row.collectedAt && isMiddleNamePilotLink(row.identityHash) && number === row.ariveLoanId && permanentGuid !== row.ariveGuid)
        throw new PilotMatchReview('The permanent Arive file ID for the previously corroborated loan changed.');
      if (reviewReceipt?.state === 'REQUESTED') {
        proposal = proposeFileReview(reviewReceipt, loan, scope, details, permanentGuid, clock());
        throw new PilotMatchReview(proposal ? 'Private Pilot evidence collected. Awaiting match review.' : 'The Pilot review request expired or changed.');
      }
      if (reviewReceipt) {
        const reviewed = reviewedSourceLoan(reviewReceipt, loan, scope, details, permanentGuid);
        if (!reviewed) throw new PilotMatchReview('The reviewed borrower, branch or originator evidence changed.');
        linkedLoan = { ...linkedLoan, borrowerFirstName: reviewed.borrowerFirstName, borrowerLastName: reviewed.borrowerLastName,
          loanOfficer: { ...linkedLoan.loanOfficer, email: reviewed.loanOfficer.email },
          secondaryLoanOfficer: reviewed.secondaryLoanOfficer ? linkedLoan.secondaryLoanOfficer : null };
      }
      const legacyAttestation = reviewReceipt ? null : row.borrowerAttestation;
      const proof = !reviewReceipt && (corrected || candidate) ? verifyPilotAriveCandidate(linkedLoan, details, permanentGuid, { previouslyVerified: !!validOld }) : null;
      if (proof && !proof.matched) throw new PilotMatchReview(pilotLinkIssue(proof.reason));
      const { identity, middleName, expected, evidenceIssues } = inspectPilotBorrower(details, linkedLoan, {
        ariveGuid: permanentGuid,
        verifiedOriginatorEmail: pinned?.verifiedOriginatorEmail,
      }, { record: legacyAttestation, scope });
      if (identity.issues.length === 1 && identity.issues[0] === 'BORROWER_NAME') {
        checkedBorrowerEvidence = true;
        const explanation = evidenceIssues.map(issue => issue[0].toUpperCase() + issue.slice(1) + '.').join(' ');
        throw new PilotMatchReview(`The borrower name differs. ${explanation}`);
      }
      if (identity.issues.length) throw new PilotMatchReview('The permanent Arive ID, loan number, or assigned originator did not verify the link.');
      if (middleName && row.collectedAt && isMiddleNamePilotLink(row.identityHash) && row.ariveLoanId === number) {
        const linked = jsonRecord(jsonRecord(row.snapshot).canonicalLoan);
        if (expected !== normalizeAriveIdentity(`${linked.borrowerFirstName ?? ''} ${linked.borrowerLastName ?? ''}`))
          throw new PilotMatchReview('The primary borrower on the previously corroborated Arive file changed.');
      }
      return { sourceModifiedAt, proof, middleName, legacyAttestation };
    };
    const { details, trackers, notes, identity } = await collectAriveLoan({
      guid: permanentGuid, read: api, verify,
      sourceChanged: () => new PilotSourceChanged('Arive loan details changed during this read. The last complete snapshot was retained.'),
    });
    const { sourceModifiedAt, proof, middleName, legacyAttestation } = identity;
    const project = (current: PilotFile, now: Date) => {
      const projected = leadershipPilotProjection({
        current: current.pipeline,
        loan: reviewReceipt ? linkedLoan : { ...current.pipeline.loan, loanNumber: number },
        reviewedStaffLoan: reviewReceipt ? current.pipeline.loan : undefined,
        prior: validOld || (middleName && current.collectedAt && isMiddleNamePilotLink(current.identityHash) && current.ariveGuid === permanentGuid &&
          current.connectionRevision?.getTime() === job.revision.getTime()) ? current : null,
        previousVersion: current.projectionVersion,
        guid: permanentGuid,
        details,
        attestation: { record: legacyAttestation, scope },
        trackers,
        notes,
        now,
        started,
        financialHistoryProtected:
          current.pipeline.loan.payrollCompRequests.length > 0 || current.pipeline.ariveSync?.everFunded === true,
      });
      const quiet = projected.sheet === 'FUNDING' || !!projected.archivedAt;
      const changed = pilotProjectionChanged(validOld ? current : null, projected);
      const next = current.watchedUntil && current.watchedUntil > now ? 10_000 : quiet ? HOUR : 30_000;
      return { projected, changed, next };
    };
    if (ordinary && job.stamp && job.reason && !row.failureCount && !row.lastError &&
        row.identityHash === matchHash && !middleName && !proof &&
        row.sourceModifiedAt?.getTime() === sourceModifiedAt?.getTime() &&
        (isEligible(row.pipeline, started) || !!row.manualRefreshRequestedAt || jsonRecord(row.routingProvenance).kind === 'ARCHIVE')) {
      const sampled = clock();
      const preview = project(row, sampled);
      if (!preview.changed) {
        const unchanged = { ...job, stamp: job.stamp, reason: job.reason };
        const next = new Date(Math.max(+sampled, +started + preview.next));
        if (await finishUnchanged(db, unchanged, sampled, next)) return 'verified' as const;
        // SKIP LOCKED can miss during a short revision bump on another file.
        // Recheck the same stamp once. Never retry an unconfirmed write.
        await wait(50 + Math.floor(Math.random() * 50));
        if (await finishUnchanged(db, unchanged, sampled, next)) return 'verified' as const;
      }
    }
    const pinnedPublication = !!(job.reason && validOld && !candidate && row.enrollmentStatus === 'VERIFIED' &&
      row.ariveGuid === permanentGuid && row.ariveLoanId === number);
    return await db.$transaction(async (tx) => {
      // An existing pin can publish under its own row lock, even when its
      // receipt or test registration still needs the full checks below.
      // Pauses, enrollment and changes to identity are still exclusive.
      if (ordinary || pinnedPublication) await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext('arive-leadership-pilot'))`;
      else await lock(tx);
      const source = await currentPilotSource(tx, job, matchHash, clock);
      const stillPinned = source && source.current.ariveGuid === permanentGuid && source.current.ariveLoanId === number &&
        source.current.enrollmentStatus === 'VERIFIED' && source.current.identityHash === row.identityHash &&
        source.current.connectionRevision?.getTime() === +job.revision && pilotLinkMatches(source.current.pipeline.loan,source.current);
      if (!source || ((ordinary || pinnedPublication) && !stillPinned) ||
          (ordinary ? !source.ordinary : !(await practiceEligibility(tx, source.current.pipeline, number, permanentGuid)).allowed)) {
        await tx.pilotAriveProjection.updateMany({ where: owner, data: { leaseUntil: null, leaseToken: null } });
        return 'held' as const;
      }
      const { current, now } = source;
      if (conflictsWithAttestation(current) || stableAriveValue(current.borrowerAttestation) !== stableAriveValue(row.borrowerAttestation) ||
          (current.borrowerAttestation != null && await tx.loan.count({where: { loanNumber: number }}) !== 1))
        throw new PilotMatchReview('The approved Pilot identity or loan number uniqueness changed before publication.');
      if (reviewReceipt && (current.identityHash !== row.identityHash || current.ariveLoanId !== number ||
          current.ariveGuid !== permanentGuid || !reviewInScope(reviewReceipt, current.pipeline.loan, scope) ||
          !await reviewedOwnerValid(tx, row.pipelineId, number, permanentGuid)))
        throw new PilotMatchReview('The reviewed Pilot link changed before publication.');
      if ((middleName || proof) && corroboratedPilotIdentityHash(loan) !== corroboratedPilotIdentityHash(current.pipeline.loan)) {
        await tx.pilotAriveProjection.updateMany({ where: owner, data: { leaseUntil: null, leaseToken: null } });
        return 'held' as const;
      }
      if (proof && (current.identityHash !== row.identityHash || current.ariveGuid !== row.ariveGuid ||
          current.ariveLoanId !== row.ariveLoanId ||
          !(await availablePilotLink(tx, row.pipelineId, current.pipeline.loan.id, proof, current, current.pipeline.ariveSync))))
        throw new PilotMatchReview('This Arive file is reserved or already linked. Check both loan numbers.');
      const { projected, changed, next } = project(current, now);
      await tx.pilotAriveProjection.update({
        where: { pipelineId: row.pipelineId }, select: { pipelineId:true },
        data: {
          ...(changed
            ? {
                ...projected,
                snapshot: ariveRolloutJson(projected.snapshot),
                notes: ariveRolloutJson(projected.notes),
                routingProvenance: ariveRolloutJson(projected.routingProvenance),
              }
            : {}),
          ariveLoanId: number,
          identityHash: proof || reviewReceipt ? correctedPilotIdentityHash(current.pipeline.loan, number, permanentGuid)
            : middleName ? corroboratedPilotIdentityHash(current.pipeline.loan) : matchHash,
          connectionRevision: job.revision,
          enrollmentStatus: 'VERIFIED',
          enrollmentIssue: null,
          collectedAt: now,
          ...(job.reason ? { ...pilotTiming(row, started, now, job.reason),
            followupAt:confirmationDue(job.reason,changed,now) } : {}),
          sourceModifiedAt,
          lastError: null,
          failureCount: 0,
          leaseUntil: null,
          leaseToken: null,
          // Read duration already consumes the polling interval. Keep the start
          // cadence without imposing a second full interval after publication.
          nextAttemptAt: new Date(Math.max(+now, +started + next)),
        },
      });
      if (changed || current.lastError || current.failureCount) {
        await tx.pilotAriveControl.update({ where: { id: CONNECTION }, data: { revision: { increment: 1 } }, select:{id:true} });
      }
      return 'verified' as const;
    }, transactionOptions);
  } catch (error) {
    const review = error instanceof PilotMatchReview;
    const accessFailure = error instanceof PilotFileAccessError;
    const deferred = error instanceof AriveTransportError;
    const now = clock();
    const changedDuringRead = error instanceof PilotSourceChanged;
    // A local wait for a free HTTP slot never issued this request. Keep an
    // already overdue verified file in its place rather than sending it to the
    // back of another full sweep. Admission still enforces the per-file retry
    // floor, provider cooldown, pause, lease ownership and all request limits.
    const localBusy = deferred && error.code === 'BUSY' && job.reason === 'ACTIVE' &&
      row.enrollmentStatus === 'VERIFIED' && validOld && !row.failureCount && !row.lastError;
    const message = review || changedDuringRead || accessFailure
      ? error.message
      : deferred
        ? `Arive collection deferred (${error.code}).`
        : 'Could not complete this Arive read.';
    const retry =
      deferred && error.retryAt && error.retryAt > now
        ? error.retryAt
        : new Date(+now + (review || accessFailure ? 24 * HOUR : Math.min(HOUR, (changedDuringRead ? 2_000 : 30_000) * 2 ** Math.min(row.failureCount, 6))));
    await db.$transaction(async (tx) => {
      if (localBusy) await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext('arive-leadership-pilot'))`;
      else await lock(tx);
      const control = await tx.pilotAriveControl.findUnique({ where: { id: CONNECTION } });
      if (!control?.enabled || control.generation !== job.generation) {
        await tx.pilotAriveProjection.updateMany({ where: owner, data: { leaseUntil: null, leaseToken: null } });
        return;
      }
      const source = review || accessFailure ? await currentPilotSource(tx, job, matchHash, clock) : null;
      if ((review || accessFailure) && (!source || (checkedBorrowerEvidence && corroboratedPilotIdentityHash(source.current.pipeline.loan) !== corroboratedPilotIdentityHash(loan)))) {
        await tx.pilotAriveProjection.updateMany({ where: owner, data: { leaseUntil: null, leaseToken: null } });
        return;
      }
      if (proposal && (!source || !reviewInScope(proposal, source.current.pipeline.loan, scope) ||
          stableAriveValue(source.current.borrowerAttestation) !== stableAriveValue(row.borrowerAttestation))) {
        await tx.pilotAriveProjection.updateMany({ where: owner, data: { leaseUntil: null, leaseToken: null } });
        return;
      }
      const changed = await tx.pilotAriveProjection.updateMany({
        where: owner,
        data: {
          ...(review ? { enrollmentStatus: excluded ? 'EXCLUDED' : 'REVIEW', enrollmentIssue: message } : {}),
          ...(proposal ? { borrowerAttestation: ariveRolloutJson(proposal) } : {}),
          ...(source && !source.current.collectedAt && !corrected && !reviewReceipt
            ? { ariveLoanId: loan.loanNumber, identityHash: checkedBorrowerEvidence ? corroboratedPilotIdentityHash(loan) : matchHash, connectionRevision: job.revision } : {}),
          lastError: message,
          // One prompt reread when Arive changes mid-collection. Without a hint,
          // even a two-second retry waits behind a complete pipeline scan.
          ...(changedDuringRead && row.failureCount === 0 ? { hintRequestedAt: now } : {}),
          failureCount: { increment: 1 },
          leaseUntil: null,
          leaseToken: null,
          nextAttemptAt: localBusy && control.accelerated && control.capacityLevel > 0 && control.cohortLimit === null
            ? new Date(Math.min(+retry, +(row.nextAttemptAt ?? retry), +row.collectedAt! + 30_000)) : retry,
        },
      });
      if (changed.count) {
        if (row.manualRefreshRequestedAt && deferred)
          await tx.pilotAriveProjection.updateMany({
            where: { pipelineId: row.pipelineId, manualRefreshRequestedAt: null },
            data: { manualRefreshRequestedAt: row.manualRefreshRequestedAt },
          });
        await tx.pilotAriveControl.update({ where: { id: CONNECTION }, data: { revision: { increment: 1 } } });
      }
    });
    if (deferred && error.code === 'BUSY') return 'busy' as const;
    return deferred ? ('deferred' as const) : ('held' as const);
  }
}

/** No viewer is required. One priority lane plus an oldest-due lane preserves
 * progress on quiet files even when several people watch or request refreshes. */
export async function runLeadershipPilotCollection(options: Options = {}) {
  const db = options.db ?? prisma,
    now = options.now ?? (() => new Date());
  let checked = 0,
    succeeded = 0,
    deferred = 0;
  let stopAdmission = false;
  let fullPipeline = false;
  let accelerated = false;
  let capacity = 0;
  // Share the pinned read-only session within this cron invocation. Each GET
  // independently checks the current generation, credentials, token and limits.
  let pinned: ReturnType<typeof ariveLeadershipPilotReadSession> | undefined;
  const openSession = options.session ?? ariveLeadershipPilotReadSession;
  const sharedSession = () => pinned ??= openSession().catch(error => {
    pinned = undefined;
    throw error;
  });
  let nextHintScanMs = 0;
  const deadlineMs = options.deadlineMs ?? Date.now() + 110_000;
  const handoffUntil = Math.min(deadlineMs - 30_000, Date.now() + 55_000);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  let handoff: Promise<boolean> | undefined;
  if (!allowedEnvironment() || Date.now() >= deadlineMs - 30_000) return { checked, succeeded, deferred };
  async function scanRecentChanges() {
    const sampledAt = now();
    nextHintScanMs = +sampledAt + FULL_PILOT_HINT_INTERVAL_MS;
    try {
      const due = await collectPilotChangeHints(db, sampledAt, capacity ? sharedSession : openSession, capacity > 0);
      if (due) nextHintScanMs = +due;
    } catch {
      /* An unavailable hint feed cannot suppress the fair reconciliation sweep. */
    }
  }
  if (!options.pipelineId) {
    const mode = await discover(db, now());
    accelerated = typeof mode === 'object' && mode !== null;
    capacity = typeof mode === 'object' && mode ? mode.capacity : 0;
    if (db === prisma) setPilotPoolCapacity(capacity);
    fullPipeline = accelerated || mode === true;
    await scanRecentChanges();
  } else {
    const control = await db.pilotAriveControl.findUnique({ where: { id: CONNECTION } });
    accelerated = !!control?.accelerated && control.cohortLimit === null;
  }
  // Only a scheduled, full-volume worker scans between cron starts. Stop its
  // timer immediately when the file lanes drain. Each scan still requires the
  // shared database claim across all invocations and both transport slots.
  const hintTimer = new AbortController();
  async function followRecentChanges() {
    while (fullPipeline && !stopAdmission && !hintTimer.signal.aborted) {
      const delay = Math.max(20, nextHintScanMs - +now());
      if (Date.now() + delay >= deadlineMs - 30_000) return;
      try {
        await wait(delay, undefined, { signal: hintTimer.signal });
      } catch (error) {
        if (hintTimer.signal.aborted) return;
        throw error;
      }
      if (stopAdmission || hintTimer.signal.aborted || Date.now() >= deadlineMs - 30_000) return;
      await scanRecentChanges();
    }
  }
  async function waitForHandoff() {
    // A new minute's cron can arrive while the previous lanes are all leased.
    // Keep a single standby shared by this invocation's lanes until one opens.
    // This SELECT is only a wake-up hint. Admission still takes the worker lock.
    // An explicit bounded sample count also handles delayed or stationary clocks.
    for (let sample = 0; sample < 10 && !stopAdmission && Date.now() < handoffUntil; sample++) {
      const sampledAt = now();
      const [state] = await db.$queryRaw<Array<{ open: boolean }>>`
        SELECT (SELECT COUNT(*) FROM "PilotAriveProjection" leased WHERE leased."leaseToken" IS NOT NULL
                  AND leased."leaseUntil">${sampledAt}) <
               CASE WHEN c."cohortLimit" IS NULL THEN ${FULL_PIPELINE_FILE_SLOTS} ELSE ${COHORT_FILE_SLOTS} END AS open
        FROM "PilotAriveControl" c WHERE c.id=${CONNECTION} AND c.enabled
          AND EXISTS (SELECT 1 FROM "PilotAriveProjection" p WHERE p."enrollmentStatus"='VERIFIED'
            AND ((p."archivedAt" IS NULL AND p.sheet IN ('PIPELINE','RESTRUCTURE'))
                 OR p."watchedUntil">${sampledAt} OR p."manualRefreshRequestedAt" IS NOT NULL)
            AND (p."nextAttemptAt"<=${new Date(+sampledAt + 30_000)} OR p."nextAttemptAt" IS NULL))`;
      if (!state) return false;
      if (state.open) return true;
      const delay = Math.min(6000, handoffUntil - Date.now());
      if (delay <= 0) break;
      await sleep(delay);
    }
    return false;
  }
  // One lightweight standby query per invocation when the previous worker is
  // full. Do not queue dozens of claim operations behind a busy scheduler.
  async function waitForScheduledSlot() {
    for (let sample = 0; sample < 19 && !stopAdmission && Date.now() < handoffUntil; sample++) {
      await sleep(Math.min(3000,Math.max(1,handoffUntil-Date.now())));
      const [row] = await pilotQuery<{open: boolean}>(db)`
        SELECT (SELECT count(*) FROM "PilotAriveProjection"
          WHERE "leaseToken" IS NOT NULL AND "leaseUntil">timezone('UTC',clock_timestamp()))
          < CASE c."capacityLevel" WHEN 3 THEN 22 WHEN 2 THEN 16 WHEN 1 THEN 12 ELSE 8 END AS open
        FROM "PilotAriveControl" c WHERE c.id='company' AND c.enabled AND c.accelerated AND c."cohortLimit" IS NULL`;
      if (!row) return false;
      if (row.open) return true;
    }
    return false;
  }
  async function drain(preferWatched: boolean, admissionIndex = 0, lane: PilotLane = 'priority') {
    // The transport checks the saved credentials, current token, generation,
    // global HTTP slots and provider limits at every request. Reuse its session
    // in this sequential lane to avoid starting a new one for each loan.
    let connected: ReturnType<typeof ariveLeadershipPilotReadSession> | undefined;
    const session = capacity ? sharedSession : () => connected ??= openSession().catch(error => {
      connected = undefined;
      throw error;
    });
    const maxChecks = capacity ? 1500 : 500;
    while (!stopAdmission && Date.now() < deadlineMs - 30_000 && checked < maxChecks) {
      const job = accelerated ? await claimExpedited(db, options.pipelineId, lane)
        : await claim(db, now(), options.pipelineId, preferWatched, admissionTurns[admissionIndex]);
      if (job === 'occupied') {
        if (options.pipelineId || Date.now() >= handoffUntil) break;
        handoff ??= (capacity ? waitForScheduledSlot() : accelerated ? sleep(5_000).then(() => true) : waitForHandoff())
          .finally(() => { handoff = undefined; });
        if (!await handoff) break;
        continue;
      }
      if (!job) {
        if (capacity && !options.pipelineId && Date.now()<handoffUntil) {
          handoff ??= waitForScheduledSlot().finally(() => { handoff = undefined; });
          if (await handoff) continue;
        }
        if (accelerated || !preferWatched || options.pipelineId) break;
        // A small cohort can finish every due job between cron ticks. Wake
        // once its next verified file is due instead of waiting a full minute.
        // Overlapping invocations still compete through the same locked claim.
        const sampledAt = now();
        const [upcoming] = await db.$queryRaw<Array<{ due: Date }>>`
          SELECT p."nextAttemptAt" AS due FROM "PilotAriveProjection" p
          JOIN "PilotAriveControl" c ON c.id=${CONNECTION} AND c.enabled
          WHERE p."enrollmentStatus"='VERIFIED' AND p."nextAttemptAt">${sampledAt}
            AND p."nextAttemptAt"<=${new Date(+sampledAt+30_000)}
            AND (p."leaseToken" IS NULL OR p."leaseUntil"<=${sampledAt})
            AND (SELECT COUNT(*) FROM "PilotAriveProjection" active WHERE active."leaseToken" IS NOT NULL
                 AND active."leaseUntil">${sampledAt}) <
                CASE WHEN c."cohortLimit" IS NULL THEN ${FULL_PIPELINE_FILE_SLOTS} ELSE ${COHORT_FILE_SLOTS} END
          ORDER BY p."nextAttemptAt" LIMIT 1`;
        if (!upcoming) break;
        const delay = Math.max(50, +upcoming.due - +now());
        if (Date.now() + delay >= deadlineMs - 30_000) break;
        await sleep(delay);
        continue;
      }
      checked++;
      admissionIndex = (admissionIndex + 1) % admissionTurns.length;
      const result = await collect(db, job, { ...options, deadlineMs, session });
      if (result === 'verified') succeeded++;
      if (result === 'busy') {
        // A local HTTP slot wait timed out. Retire this lane; other lanes may
        // already hold the slots and should finish serving the queue.
        deferred++;
        break;
      }
      if (result === 'deferred') {
        deferred++;
        stopAdmission = true;
      }
      if (options.pipelineId) break;
    }
  }
  // Each cron shares admission with earlier invocations. The database ramps
  // file slots separately from HTTP slots, keeping room for targeted reads.
  const lanes = accelerated && fullPipeline ? scheduledPilotLanes(capacity).map(lane => drain(false, 0, lane)) : [drain(true)];
  if (!accelerated && !options.pipelineId) lanes.push(drain(false));
  if (!accelerated && fullPipeline) lanes.push(drain(true), drain(false, 2));
  const hints = followRecentChanges();
  const completed = await Promise.allSettled(lanes).finally(() => hintTimer.abort());
  await hints;
  const failed = completed.find((lane) => lane.status === 'rejected');
  if (failed) throw failed.reason;
  return { checked, succeeded, deferred };
}
