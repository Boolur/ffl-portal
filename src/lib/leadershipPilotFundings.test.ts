import type { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { pilotIdentityHash } from './ariveLeadershipPilotIdentity';
import { matchesPilotWhere, pilotReadIndex } from './leadershipPilotReads';

const db = vi.hoisted(() => ({ processingPipelineLoan: { findMany: vi.fn() }, $queryRaw: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ prisma: db }));

const actor = { role: 'LOAN_OFFICER', id: 'owner', processingAssignmentGroups: [] } as const;
const from = new Date('2026-12-01T00:00:00Z');
const to = new Date('2026-12-31T23:59:59.999Z');
const old = new Date('2023-01-01T00:00:00Z');
const loan = {
  id: 'fixture', loanNumber: '12345', borrowerName: 'Fixture Borrower', borrowerFirstName: 'Fixture',
  borrowerLastName: 'Borrower', loanOfficer: { email: 'owner@example.test' }, secondaryLoanOfficer: null,
  loanOfficerId: actor.id, secondaryLoanOfficerId: null,
};
const verified = {
  enrollmentStatus: 'VERIFIED', collectedAt: from, ariveGuid: 'test-guid', ariveLoanId: loan.loanNumber,
  sheet: 'FUNDING', identityHash: pilotIdentityHash(loan), enrollmentIssue: null, lastError: null,
  snapshot: { managed: { sheet: 'FUNDING', fundedAt: from.toISOString() } },
};
const base = { loan, sheet: 'FUNDING', archivedAt: null, lender: 'Example', fundedAt: old, pilotArive: null };
const rows = [
  { ...base, id: 'old' },
  { ...base, id: 'start', fundedAt: from },
  { ...base, id: 'end', fundedAt: to },
  { ...base, id: 'corrected', pilotArive: verified },
  { ...base, id: 'rerouted', sheet: 'PIPELINE', fundedAt: null, pilotArive: verified },
  { ...base, id: 'stale', fundedAt: to, pilotArive: { ...verified, identityHash: 'outdated' } },
  { ...base, id: 'moved-out', fundedAt: to, pilotArive: { ...verified, snapshot: { managed: { fundedAt: old.toISOString() } } } },
  { ...base, id: 'old-verified', pilotArive: { ...verified, snapshot: { managed: { fundedAt: old.toISOString() } } } },
  { ...base, id: 'pending', pilotArive: { ...verified, enrollmentStatus: 'PENDING', collectedAt: null } },
  { ...base, id: 'other-lender', fundedAt: from, lender: 'Other' },
  { ...base, id: 'other-owner', loan: { ...loan, loanOfficerId: 'elsewhere' }, pilotArive: verified },
  { ...base, id: 'archived', archivedAt: from, pilotArive: verified },
];

async function read(...predicates: Prisma.ProcessingPipelineLoanWhereInput[]) {
  let candidates: typeof rows = [];
  let overrideIds: string[] = [];
  db.processingPipelineLoan.findMany.mockImplementation(({ where, select }) => {
    candidates = rows.filter((row) => matchesPilotWhere(row, where));
    if (select) overrideIds = candidates.map((row) => row.id);
    return candidates;
  });
  db.$queryRaw.mockImplementation((query: TemplateStringsArray) => {
    if (query[0].includes('{managed,fundedAt}')) {
      return candidates.map(({ id, pilotArive }) => ({ id, date: pilotArive?.snapshot.managed.fundedAt ?? null }));
    }
    return candidates.flatMap(({ id, pilotArive }) => pilotArive ? [{ ...pilotArive, pipelineId: id }] : []);
  });
  const results = await pilotReadIndex({ ...actor, processingAssignmentGroups: [] }, { AND: [{ sheet: 'FUNDING' }, ...predicates] });
  return { candidates: candidates.map((row) => row.id), results, overrideIds };
}

describe('Pilot funding date candidates', () => {
  it('skips unrelated historical records before hydration and checks dates, scope and filters after projection', async () => {
    const { candidates, results, overrideIds } = await read({ fundedAt: { gte: from, lte: to } }, { lender: 'Example' });
    expect(overrideIds).toEqual(['corrected', 'rerouted', 'old-verified']);
    expect(candidates).toEqual(['start', 'end', 'corrected', 'rerouted', 'stale', 'moved-out', 'other-lender']);
    expect(results.map((row) => row.id)).toEqual(['start', 'end', 'corrected', 'rerouted', 'stale']);
    expect(results.find((row) => row.id === 'stale')?.fundedAt).toEqual(to);
  });

  it('keeps all-history and optional date predicates unrestricted and supports one-sided ranges', async () => {
    expect((await read()).candidates).toContain('old');
    expect((await read({ OR: [{ fundedAt: { gte: from } }, { lender: 'Example' }] })).candidates).toContain('old');
    expect((await read({ fundedAt: { gte: from } })).candidates).not.toContain('old');
    expect((await read({ fundedAt: { lte: from } })).candidates).not.toContain('end');
  });
});
