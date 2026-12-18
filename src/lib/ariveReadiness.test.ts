import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { correctedPilotIdentityHash, pilotIdentityHash } from './ariveLeadershipPilotIdentity';
import { previewAriveFeed, validReadinessQuery, type StaffRecord } from './ariveReadiness';
import type { Projection } from './leadershipPilotReads';
import type { ReadinessQuery } from './ariveReadinessTypes';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
const now = new Date('2026-01-12T10:00:00.000Z');
function fixture(index = 0) {
  const row = {
    id: 'row-' + index, sheet: 'PIPELINE', pipelineStatus: 'SUBBED_TO_UW', archivedAt: null, fundedAt: null,
    titleStatus: 'NOT_STARTED', hoiStatus: 'NOT_STARTED', rateLock: false, rateLockRequestedAt: null,
    statusChangedAt: now, firstPaymentAt: null, missingItemsCurrentStatus: 'private pending items', appraisalNotes: null,
    loan: { id: 'loan-' + index, loanNumber: String(90000000 + index), borrowerName: 'Fixture ' + index,
      borrowerFirstName: 'Fixture', borrowerLastName: String(index), borrowerEmail: 'private@example.test',
      borrowerPhone: null, propertyAddress: 'private address', amount: new Prisma.Decimal('230000.00'),
      loanOfficer: { email: 'originator@example.test' }, secondaryLoanOfficer: null, payrollCompRequests: [] },
    ariveSync: null,
  } as unknown as StaffRecord;
  const p: Projection = {
    pipelineId: row.id, ariveLoanId: row.loan.loanNumber, ariveGuid: 'guid-' + index,
    identityHash: pilotIdentityHash(row.loan), enrollmentStatus: 'VERIFIED', reviewConnectionCurrent: true,
    collectedAt: new Date(+now - 60000), sheet: 'PIPELINE', archivedAt: null, projectionVersion: 1,
    sourceStage: 'UNDERWRITING_SUBMITTED', enrollmentIssue: null, lastError: null, lastAttemptAt: now,
    nextAttemptAt: null, manualRefreshRequestedAt: null, lastIntervalMs: 42000,
    snapshot: { managed: { sheet: 'PIPELINE', pipelineStatus: 'SUBBED_TO_UW' }, canonicalLoan: { amount: 230000 } },
  };
  return { row, p };
}
function report(items: ReturnType<typeof fixture>[], query: ReadinessQuery = {}, tests: string[] = []) {
  return previewAriveFeed(items.map(v => v.row), new Map(items.map(v => [v.row.id, v.p])), new Set(tests), now, query);
}

describe('staff impact of the saved Pilot feed', () => {
  it('compares current staff fields without stale saved conflicts or protected values', () => {
    const item = fixture();
    expect(report([item]).groups.UNCHANGED).toBe(1);
    item.p.snapshot = {
      managed: { sheet: 'PIPELINE', pipelineStatus: 'CTC', titleStatus: 'ORDERED', hoiStatus: 'RECEIVED', rateLock: true,
        missingItemsCurrentStatus: 'private note', appraisalNotes: 'private comment', seniorProcessorId: 'private id', finalRevenue: 77777 },
      source: { stageLabel: 'Clear to close', stageDate: '2026-01-10' },
      canonicalLoan: { borrowerEmail: 'private2@example.test', propertyAddress: 'private street', amount: 250000 },
      conflicts: [{ field: 'payoffStatus', portalValue: 'private record' }],
    };
    const original = JSON.stringify(item);
    const data = report([item], { area: 'SERVICES' });
    expect(data).toMatchObject({ active: 1, activeVerified: 1, activeFresh: 1, groups: { CHANGED: 1 },
      areas: { STAGE: { total: 1 }, SERVICES: { total: 1, held: 0 }, NOTES: { total: 1 }, LOCK: { total: 1 }, LOAN: { total: 1 } },
      rows: [{ stage: 'Clear to close', group: 'CHANGED' }] });
    expect(data.rows[0].changes).toContainEqual({ field: 'titleStatus', label: 'Title', before: 'Not started', after: 'Ordered' });
    expect(data.fields).toContainEqual({ field: 'titleStatus', label: 'Title', area: 'SERVICES', total: 1, held: 0 });
    expect(report([item], { field: 'pipelineStatus' }).total).toBe(1);
    expect(report([item], { field: 'payoffStatus' }).total).toBe(0);
    expect(JSON.stringify(data)).not.toMatch(/private|@example|250000|77777|payoffStatus|guid-|identityHash/);
    expect(JSON.stringify(item)).toEqual(original);
    item.row.titleStatus = 'ORDERED';
    expect(report([item]).rows[0].changes.map(c => c.field)).not.toContain('titleStatus');
  });

  it('counts each move once and holds all moves, stale snapshots, tests and missing links separately', () => {
    const items = Array.from({ length: 7 }, (_, i) => fixture(i));
    const [funded, adverse, back, stale, unmatched, excluded] = items;
    funded.p.sheet = 'FUNDING';
    funded.p.snapshot = { managed: { sheet: 'FUNDING', pipelineStatus: 'FUNDED', fundedAt: now.toISOString() } };
    adverse.p.archivedAt = now;
    adverse.p.snapshot = { managed: { sheet: 'PIPELINE', pipelineStatus: 'SUBBED_TO_UW', archivedAt: now.toISOString() } };
    back.row.sheet = 'RESTRUCTURE';
    stale.p.collectedAt = new Date(+now - 60001);
    unmatched.p.reviewConnectionCurrent = false;
    const tests = [excluded.row.id];
    const data = report(items, {}, tests);
    expect(data).toMatchObject({ scope: 6, verified: 5, active: 5, activeVerified: 4, activeFresh: 3, moves: 3, total: 6,
      groups: { UNCHANGED: 1, CHANGED: 0, REVIEW: 4, STALE: 1, EXCLUDED: 1 }, areas: { PAYMENTS: { total: 1, held: 1 } } });
    expect(data.matrix[0]).toMatchObject({ total: 5, unmatched: 1, targets: { FUNDING: 1, ARCHIVED: 1, PIPELINE: 2 } });
    expect(report(items, { to: 'UNMATCHED' }, tests).rows).toMatchObject([{ verified: false, changes: [], to: null }]);
    expect(report(items, { group: 'EXCLUDED' }, tests).rows).toMatchObject([{ verified: false, changes: [], to: null }]);
    expect(report(items, { from: 'RESTRUCTURE', to: 'PIPELINE' }, tests).rows[0].reasons.join()).toMatch(/manual/);
    expect(report(items, { from: 'PIPELINE', to: 'FUNDING' }, tests).rows[0].group).toBe('REVIEW');
    expect(data.intervals).toHaveLength(4);
  });

  it('rejects ambiguous, invalid and re-assigned links and retains a safe last result on error', () => {
    const [a, b, c, d, e] = [0, 1, 2, 3, 4].map(fixture);
    a.p.ariveGuid = b.p.ariveGuid;
    c.row.loan.loanOfficer.email = 'changed@example.test';
    d.p.snapshot = {};
    e.p.lastError = 'secret message';
    const result = report([a, b, c, d, e]);
    expect(result).toMatchObject({ verified: 1, groups: { REVIEW: 4, STALE: 1 } });
    expect(result.rows.slice(0, 4).every(r => !r.to && !r.stage && !r.changes.length)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('holds corrected numbers, protected history and newer lock requests', () => {
    const corrected = fixture();
    corrected.p.ariveLoanId = '98989090';
    corrected.p.identityHash = correctedPilotIdentityHash(corrected.row.loan, corrected.p.ariveLoanId, corrected.p.ariveGuid!);
    corrected.p.everFunded = true;
    corrected.row.rateLockRequestedAt = now;
    corrected.p.snapshot = { managed: { sheet: 'PIPELINE', pipelineStatus: 'SUBBED_TO_UW', rateLockRequestedAt: null } };
    const row = report([corrected], { search: '98989090' }).rows[0];
    expect(row.group).toBe('REVIEW');
    for (const reason of ['identity', 'Funding history', 'lock request']) expect(row.reasons.join()).toContain(reason);
  });

  it('clamps paging, searches case-insensitively and rejects arbitrary filters', () => {
    const items = Array.from({ length: 28 }, (_, i) => fixture(i));
    expect(report(items, { search: 'FIXTURE', page: 99 })).toMatchObject({ page: 2, pageSize: 25, total: 28 });
    expect(report(items, { page: 2 }).rows).toHaveLength(3);
    expect(validReadinessQuery({ to: 'UNMATCHED', page: 1 })).toBe(true);
    for (const bad of [null, [], { page: -2 }, { area: 'ALL' }, { apply: true }, { search: 'x'.repeat(121) }]) {
      expect(validReadinessQuery(bad as ReadinessQuery)).toBe(false);
    }
  });
});
