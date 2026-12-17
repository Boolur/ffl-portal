import 'server-only';
import { randomUUID } from 'node:crypto';
import { pilotQuery } from './arivePilotDatabase';
import { prisma } from './prisma';
import { ariveLeadershipPilotReadSession, readAriveNotes, type AriveNote } from './ariveClient';
import { AriveTransportError } from './ariveTransport';
import { pilotLinkMatches } from './ariveLeadershipPilotIdentity';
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
type Outcome = 'retry' | 'changed' | 'same';

// Whitelist fencing fields explicitly. Never echo a prior claim's notes,
// borrower details, or tracker payload back to the database.
function receipt(job: Claim, result: Outcome) {
  return {
    result, pipelineId: job.pipelineId, fastLeaseToken: job.fastLeaseToken, generation: job.generation,
    ariveLoanId: job.ariveLoanId, ariveGuid: job.ariveGuid, identityHash: job.identityHash,
    connectionRevision: job.connectionRevision, projectionVersion: job.projectionVersion, collectedAt: job.collectedAt,
    pipelineVersion: job.pipelineVersion, loanId: job.loan.id, loanUpdatedAt: job.loanUpdatedAt,
  };
}
type Receipt = ReturnType<typeof receipt>;
type Step = { accepted: boolean } & (Claim | { pipelineId: null });

// One database round trip closes the previous lease and reserves the next.
// Passing a null token only releases the previous lease on stop or shutdown.
async function advance(db: typeof prisma, previous: Receipt | null, token: string | null) {
  const [step] = await pilotQuery<Step>(db)`
    SELECT * FROM bisu_pilot.advance_scan(${previous ? JSON.stringify(previous) : null}::jsonb, ${token}::text)`;
  return step;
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
    let previous: Receipt | null = null;
    for (;;) {
      const token = !stop && Date.now() + 30_000 < deadlineMs ? randomUUID() : null;
      if (!previous && !token) return;
      const job = await advance(db, previous, token);
      if (previous) {
        if (!job.accepted) totals.discarded++;
        else if (previous.result === 'retry') totals.failed++;
        else {
          totals.checked++;
          if (previous.result === 'changed') totals.queued++;
        }
      }
      if (job.pipelineId === null) return;
      let result: Outcome = 'retry';
      try {
        if (!stop && pilotLinkMatches(job.loan, job)) {
          if (!connection || connection.generation !== job.generation || connection.revision !== +job.connectionRevision) {
            connection = undefined;
            connection = { generation: job.generation, revision: +job.connectionRevision, api: await session() };
          }
          result = await check(job, connection.api, deadlineMs);
        }
      } catch (error) {
        if (!connection || error instanceof AriveTransportError) stop = true;
      }
      previous = receipt(job, result);
    }
  }
  const runs = await Promise.allSettled([lane(), lane()]);
  for (const run of runs) if (run.status === 'rejected') throw run.reason;
  return totals;
}
