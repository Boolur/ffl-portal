import 'server-only';
import { Prisma } from '@prisma/client';
import { isAdmin } from './adminTiers';
import { ariveLeadershipPilotReadSession } from './ariveClient';
import { findPilotAriveCandidate } from './arivePilotCandidate';
import { availablePilotLink, pilotLinkIssue } from './arivePilotLink';
import { corroboratedPilotIdentityHash, correctedPilotIdentityHash } from './ariveLeadershipPilotIdentity';
import { pilotIdentitySelect } from './leadershipPilotReads';
import { prisma } from './prisma';
import { buildProcessingPipelineScopeWhere, type ProcessingPipelineScopeActor } from './processingPipeline';

type Actor = ProcessingPipelineScopeActor & { canViewGeneralizedArive: boolean };
const select = {
  id: true, loanId: true, sourceTaskId: true, loan: { select: { ...pilotIdentitySelect, program: true } },
  ariveSync: { select: { ariveGuid: true, ariveLoanId: true, enrollmentStatus: true } },
  pilotArive: { select: { ariveGuid: true, ariveLoanId: true, collectedAt: true, updatedAt: true, leaseUntil: true,
    enrollmentStatus: true, borrowerAttestation: true } },
} as const;
const denied = (error: string) => ({ success: false as const, error });
const changed = 'The file or Pilot access changed. Reopen the borrower before retrying.';
const protectedLink = 'This file already has a permanent link or is reserved for testing. It cannot be reassigned.';
const controlQuery = { where: { id: 'company' }, select: { enabled: true, generation: true, cohortLimit: true } } as const;
const configQuery = { where: { id: 'company' }, select: { updatedAt: true } } as const;

type File = Prisma.ProcessingPipelineLoanGetPayload<{ select: typeof select }>;
function canCorrect(row: File, number: string) {
  const prior = row.pilotArive;
  return prior?.enrollmentStatus === 'REVIEW' && !prior.borrowerAttestation &&
    (!prior.leaseUntil || prior.leaseUntil <= new Date()) &&
    (!(prior.ariveGuid || prior.collectedAt) || prior.ariveLoanId === number) &&
    (!(row.ariveSync?.ariveGuid || row.ariveSync?.enrollmentStatus === 'VERIFIED') || row.ariveSync.ariveLoanId === number);
}

async function isTest(db: Prisma.TransactionClient, row: File) {
  return !!(await db.arivePracticeLoan.findFirst({ where: { ariveLoanId: row.loan.loanNumber }, select: { ariveLoanId: true } }) ||
    await db.task.findFirst({ where: { id: row.sourceTaskId, submissionData: { path: ['leadershipPilotTest'], equals: true } }, select: { id: true } }));
}

/** A proposed number is never saved before a fresh exact branch check. Only
 * the private Pilot worker can publish its data after a full second check. */
export async function verifyPilotCorrection(actor: Actor, pipelineId: string, number: string,
  reloadActor: () => Promise<Actor | null>, db = prisma, session = ariveLeadershipPilotReadSession) {
  if ((process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production') ||
      !actor.canViewGeneralizedArive || !isAdmin(actor.role) ||
      typeof pipelineId !== 'string' || !pipelineId || pipelineId.length > 100) return denied(changed);
  if (typeof number !== 'string' || !/^[1-9]\d{0,14}$/.test(number)) return denied(pilotLinkIssue('INVALID_NUMBER'));
  const where = { AND: [{ id: pipelineId }, buildProcessingPipelineScopeWhere(actor)] };
  const [row, config, control] = await Promise.all([
    db.processingPipelineLoan.findFirst({ where, select }),
    db.ariveIntegrationConfig.findUnique(configQuery),
    db.pilotAriveControl.findUnique(controlQuery),
  ]);
  if (!control?.enabled || !config) return denied('Pilot collection is paused or unavailable.');
  if (!row?.pilotArive || row.pilotArive.enrollmentStatus !== 'REVIEW') return denied(changed);
  if (!canCorrect(row, number) || await isTest(db, row)) return denied(protectedLink);
  const read = await session();
  const candidate = await findPilotAriveCandidate(row.loan, read, number);
  if (!candidate.matched) return denied(pilotLinkIssue(candidate.reason));
  const live = await reloadActor();
  if (!live?.canViewGeneralizedArive || actor.id !== live.id || actor.role !== live.role) return denied(changed);

  return db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('arive-leadership-pilot'))`;
    const user = await tx.user.findFirst({ where: { id: actor.id, active: true, pilotViewEnabled: true,
      OR: [{ role: actor.role }, { roles: { has: actor.role } }] }, select: { id: true } });
    const latest = await tx.pilotAriveControl.findUnique(controlQuery);
    const connection = await tx.ariveIntegrationConfig.findUnique(configQuery);
    const current = await tx.processingPipelineLoan.findFirst({ where, select });
    if (!user || !latest?.enabled || latest.generation !== control.generation ||
        !connection || +connection.updatedAt !== +config.updatedAt ||
        !current?.pilotArive || !canCorrect(current, number) ||
        current.sourceTaskId !== row.sourceTaskId || current.loanId !== row.loanId ||
        +current.pilotArive.updatedAt !== +row.pilotArive!.updatedAt ||
        corroboratedPilotIdentityHash(current.loan) !== corroboratedPilotIdentityHash(row.loan)) return denied(changed);
    if (await isTest(tx, current) || !(await availablePilotLink(tx, pipelineId, row.loanId,
        candidate, current.pilotArive, current.ariveSync))) return denied(protectedLink);
    if (latest.cohortLimit !== null && await tx.pilotAriveProjection.count({
      where: { OR: [{ enrollmentStatus: 'VERIFIED' }, { leaseToken: { not: null }, leaseUntil: { gt: new Date() } }] },
    }) >= latest.cohortLimit) return denied('Pilot collection is at capacity.');
    const now = new Date();
    await tx.pilotAriveProjection.update({ where: { pipelineId }, data: {
      ariveLoanId: candidate.ariveLoanId, ariveGuid: candidate.ariveGuid, verifiedOriginatorEmail: candidate.verifiedOriginatorEmail,
      identityHash: correctedPilotIdentityHash(current.loan, number, candidate.ariveGuid),
      connectionRevision: connection.updatedAt, enrollmentStatus: 'PENDING', enrollmentIssue: null,
      manualRefreshRequestedAt: now, nextAttemptAt: now, failureCount: 0, lastError: null,
    } });
    await tx.pilotAriveControl.update({ where: { id: 'company' }, data: { revision: { increment: 1 } } });
    return { success: true as const };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
