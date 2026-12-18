import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma, TaskStatus, UserRole } from '@prisma/client';

const findLoans = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('@/lib/prisma', () => ({ prisma: { loan: { findMany: findLoans } } }));
vi.mock('@/lib/leadershipTestSubmission', () => ({ projectSharedTestTasks: vi.fn() }));
vi.mock('@/lib/adminTiers', async () => import('./adminTiers'));
vi.mock('@/lib/loanOfficerVisibility', async () => import('./loanOfficerVisibility'));
vi.mock('@/lib/processingRouting', async () => import('./processingRouting'));
vi.mock('@/lib/concurrencyLimit', () => ({ ConcurrencyKeys: {}, withConcurrencyLimit: vi.fn() }));

import { getTaskBucketSpecsForRole } from './taskBucketQueries';
import { getTaskLoanSummary } from './taskLoanSummary';

const officerId = 'current-officer';
const loan = (amount: number, program: string | null, openTasks: number) => ({
  amount: new Prisma.Decimal(amount), program, _count: { tasks: openTasks },
});

beforeEach(() => {
  findLoans.mockReset().mockResolvedValue([]);
});

describe('all-time Tasks report visibility', () => {
  it.each([UserRole.LOAN_OFFICER, UserRole.MANAGER, UserRole.ADMIN_I, UserRole.ADMIN_II, UserRole.ADMIN_III])(
    'uses all visible buckets, with only open buckets driving the open count for %s', async role => {
      await getTaskLoanSummary(role, officerId);
      expect(findLoans).toHaveBeenCalledOnce();
      const [query] = findLoans.mock.calls[0];
      expect(Object.keys(query).sort()).toEqual(['select', 'where']);
      expect(Object.keys(query.select).sort()).toEqual(['_count', 'amount', 'program']);
      const specs = getTaskBucketSpecsForRole(role, officerId);
      const open = specs.filter(spec => !spec.isCompleted);
      expect(specs.length - open.length).toBe(2);
      const allWhere = query.where.tasks.some;
      const openWhere = query.select._count.select.tasks.where;
      expect(allWhere.AND).toContainEqual({ OR: specs.map(spec => spec.where) });
      expect(openWhere.AND).toContainEqual({ OR: open.map(spec => spec.where) });

      if (role === UserRole.LOAN_OFFICER) {
        for (const spec of specs) {
          expect(spec.where.AND).toContainEqual({ OR: [{ loan: { OR: [
            { loanOfficerId: officerId }, { secondaryLoanOfficerId: officerId }, { visibilitySubmitterUserId: officerId },
          ] } }] });
        }
      }
    }
  );

  it('matches the unpaged Processing Manager queue without broad manager access', async () => {
    await getTaskLoanSummary(UserRole.PROCESSING_MANAGER, officerId);
    const [query] = findLoans.mock.calls[0];
    expect(query.where.tasks.some.AND).toContainEqual({ assignedRole: UserRole.PROCESSING_MANAGER });
    expect(query.select._count.select.tasks.where.AND).toContainEqual({
      assignedRole: UserRole.PROCESSING_MANAGER, status: { not: TaskStatus.COMPLETED },
    });
  });

  it('excludes test submissions, their follow-ups and document-only rows from both scopes', async () => {
    await getTaskLoanSummary(UserRole.LOAN_OFFICER, officerId);
    const [query] = findLoans.mock.calls[0];
    const ordinary = { OR: [
      { submissionData: { path: ['leadershipPilotTest'], equals: Prisma.AnyNull } },
      { submissionData: { path: ['leadershipPilotTest'], not: true } },
    ] };
    for (const scope of [query.where.tasks.some, query.select._count.select.tasks.where]) {
      expect(scope.AND).toContainEqual(ordinary);
      expect(scope.AND).toContainEqual({ OR: [{ parentTaskId: null }, { parentTask: { is: ordinary } }] });
      expect(scope.AND).toContainEqual({
        OR: [{ kind: { not: null } }, { title: { not: 'Processing submission pilot — documents' } }],
      });
    }
  });

  it('fails closed for an empty actor or role outside the Pilot switch', async () => {
    expect(await getTaskLoanSummary(UserRole.LOAN_OFFICER, '  ')).toBeNull();
    expect(await getTaskLoanSummary(UserRole.MANAGER, '')).toBeNull();
    expect(await getTaskLoanSummary(UserRole.LOA, officerId)).toBeNull();
    expect(await getTaskLoanSummary(UserRole.PROCESSOR_JR, officerId)).toBeNull();
    expect(await getTaskLoanSummary(UserRole.MEDIA, officerId)).toBeNull();
    expect(findLoans).not.toHaveBeenCalled();
  });
});

describe('loan-level reporting', () => {
  it('counts each loan once even when multiple visible requests are open', async () => {
    findLoans.mockResolvedValue([
      loan(249999.99, 'Purchase', 4), loan(250000, 'purchase ', 0),
      loan(500000, 'IRRRL', 1), loan(1000000, 'Cash-out', 0),
      loan(0, 'Rate & Term', 0), loan(-1, 'Streamline', 3),
    ]);
    const summary = await getTaskLoanSummary(UserRole.LOAN_OFFICER, officerId);
    expect(summary).toEqual({
      totalLoans: 6, openLoans: 3, completedLoans: 3,
      totalVolume: 1999999.99, averageAmount: 500000, loansWithAmount: 4,
      programs: [
        { label: 'Purchase', count: 2 }, { label: 'Cash out', count: 1 },
        { label: 'IRRRL', count: 1 }, { label: 'Rate and Term', count: 1 },
        { label: 'Streamline', count: 1 },
      ],
      amounts: [
        { label: 'Under $250K', count: 1 }, { label: '$250K–<$500K', count: 1 },
        { label: '$500K–<$1M', count: 1 }, { label: '$1M+', count: 1 },
      ],
    });
  });

  it('never returns editable text and does not treat missing amounts as zero-dollar loans', async () => {
    findLoans.mockResolvedValue([loan(0, 'unrecognized private text', 0), loan(0, ' ', 0), loan(0, null, 0)]);
    const summary = await getTaskLoanSummary(UserRole.MANAGER, officerId);
    expect(summary).toMatchObject({
      totalLoans: 3, openLoans: 0, completedLoans: 3,
      totalVolume: null, averageAmount: null, loansWithAmount: 0,
      programs: [{ label: 'Unspecified', count: 2 }, { label: 'Other', count: 1 }],
    });
    expect(summary?.amounts.map(group => group.count)).toEqual([0, 0, 0, 0]);
    expect(JSON.stringify(summary)).not.toContain('private text');
  });

  it('distinguishes no visible loans from an unavailable query', async () => {
    expect(await getTaskLoanSummary(UserRole.ADMIN_III, officerId)).toMatchObject({
      totalLoans: 0, openLoans: 0, completedLoans: 0, programs: [], totalVolume: null, averageAmount: null,
    });
    findLoans.mockRejectedValueOnce(new Error('report unavailable'));
    expect(await getTaskLoanSummary(UserRole.ADMIN_III, officerId)).toBeNull();
  });
});
