import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma, TaskStatus, UserRole } from '@prisma/client';

const findLoans = vi.hoisted(() => vi.fn());
const findUser = vi.hoisted(() => vi.fn());
const readTypes = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('@/lib/prisma', () => ({
  prisma: { loan: { findMany: findLoans }, user: { findUnique: findUser }, $queryRaw: readTypes },
}));
vi.mock('@/lib/leadershipTestSubmission', () => ({ projectSharedTestTasks: vi.fn() }));
vi.mock('@/lib/adminTiers', async () => import('./adminTiers'));
vi.mock('@/lib/loanOfficerVisibility', async () => import('./loanOfficerVisibility'));
vi.mock('@/lib/processingRouting', async () => import('./processingRouting'));
vi.mock('@/lib/concurrencyLimit', () => ({ ConcurrencyKeys: {}, withConcurrencyLimit: vi.fn() }));

import { getTaskBucketSpecsForRole } from './taskBucketQueries';
import { getTaskLoanSummary } from './taskLoanSummary';

const officerId = 'current-officer';
const account = {
  id: officerId, active: true, role: UserRole.LOAN_OFFICER,
  roles: Object.values(UserRole), processingAssignmentGroups: [],
};
const loan = (amount: number, program: string | null, openTasks: number, ...ids: string[]) => ({
  amount: new Prisma.Decimal(amount), program, _count: { tasks: openTasks }, tasks: ids.map(id => ({ id })),
});

beforeEach(() => {
  findLoans.mockReset().mockResolvedValue([]);
  findUser.mockReset().mockResolvedValue(account);
  readTypes.mockReset().mockResolvedValue([]);
});

describe('all-time Tasks report visibility', () => {
  it('rejects missing, inactive, mismatched, revoked or unreadable accounts before reading loans', async () => {
    for (const row of [
      null, { ...account, active: false }, { ...account, id: 'someone-else' },
      { ...account, roles: [UserRole.LOA] },
    ]) {
      findUser.mockResolvedValueOnce(row);
      expect(await getTaskLoanSummary(UserRole.LOAN_OFFICER, officerId)).toBeNull();
    }
    findUser.mockRejectedValueOnce(new Error('account unavailable'));
    expect(await getTaskLoanSummary(UserRole.PROCESSING_MANAGER, officerId)).toBeNull();
    expect(findLoans).not.toHaveBeenCalled();
    expect(readTypes).not.toHaveBeenCalled();
  });

  it('uses the primary role only when no assigned roles exist and rechecks every request', async () => {
    findUser.mockResolvedValue({ ...account, roles: [] });
    expect(await getTaskLoanSummary(UserRole.LOAN_OFFICER, officerId)).not.toBeNull();
    expect(await getTaskLoanSummary(UserRole.MANAGER, officerId)).toBeNull();
    findUser.mockResolvedValue({ ...account, roles: [UserRole.MANAGER] });
    expect(await getTaskLoanSummary(UserRole.LOAN_OFFICER, officerId)).toBeNull();
    expect(findUser).toHaveBeenCalledTimes(3);
    expect(findUser).toHaveBeenCalledWith({
      where: { id: officerId },
      select: { id: true, active: true, role: true, roles: true, processingAssignmentGroups: false },
    });
    expect(findLoans).toHaveBeenCalledOnce();
  });

  it.each([
    UserRole.LOAN_OFFICER, UserRole.LOA, UserRole.DISCLOSURE_SPECIALIST,
    UserRole.MANAGER, UserRole.ADMIN, UserRole.ADMIN_I, UserRole.ADMIN_II, UserRole.ADMIN_III,
  ])(
    'uses all visible buckets, with only open buckets driving the open count for %s', async role => {
      await getTaskLoanSummary(role, officerId);
      expect(findLoans).toHaveBeenCalledOnce();
      const [query] = findLoans.mock.calls[0];
      expect(Object.keys(query).sort()).toEqual(['select', 'where']);
      expect(Object.keys(query.select).sort()).toEqual(['_count', 'amount', 'program', 'tasks']);
      expect(query.select.tasks).toEqual({ where: query.where.tasks.some, select: { id: true } });
      const specs = getTaskBucketSpecsForRole(role, officerId);
      const open = specs.filter(spec => !spec.isCompleted);
      expect(specs.length - open.length).toBe(role === UserRole.DISCLOSURE_SPECIALIST ? 1 : 2);
      if (role === UserRole.DISCLOSURE_SPECIALIST) {
        expect(specs.every(spec => spec.sectionId === 'disclosure')).toBe(true);
      }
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

  it.each([UserRole.PROCESSING_MANAGER, UserRole.PROCESSOR_SR])(
    'matches the unpaged %s queue without broad manager access', async role => {
      await getTaskLoanSummary(role, officerId);
      const [query] = findLoans.mock.calls[0];
      expect(query.where.tasks.some.AND).toContainEqual({ assignedRole: role });
      expect(query.select._count.select.tasks.where.AND).toContainEqual({
        assignedRole: role, status: { not: TaskStatus.COMPLETED },
      });
    }
  );

  it.each([
    { groups: ['THIRD_PARTY'], ids: ['visible'] },
    { groups: [], ids: [] },
  ])('restricts both Jr new-request scopes to routed tasks for $groups', async ({ groups, ids }) => {
    findUser.mockResolvedValueOnce({ ...account, processingAssignmentGroups: groups });
    readTypes.mockResolvedValueOnce(ids.map(id => ({ id })));
    await getTaskLoanSummary(UserRole.PROCESSOR_JR, officerId);
    expect(findUser).toHaveBeenCalledOnce();
    expect(findUser).toHaveBeenCalledWith({
      where: { id: officerId },
      select: { id: true, active: true, role: true, roles: true, processingAssignmentGroups: true },
    });
    const [routing] = readTypes.mock.calls[0];
    expect(routing.text).toContain("->>'processingAssignmentGroup') IS NULL");
    expect(routing.text).toContain("child.\"kind\" = 'LO_NEEDS_INFO'");
    expect(routing.values).toEqual(groups);
    const specs = getTaskBucketSpecsForRole(UserRole.PROCESSOR_JR, officerId);
    expect(specs.some(spec => spec.id === 'qc-new')).toBe(true);
    expect(specs.every(spec => spec.sectionId === 'qc')).toBe(true);
    const routed = specs.map(spec => spec.id === 'qc-new'
      ? { ...spec, where: { AND: [spec.where, { id: { in: ids } }] } }
      : spec);
    const [query] = findLoans.mock.calls[0];
    expect(query.where.tasks.some.AND).toContainEqual({ OR: routed.map(spec => spec.where) });
    expect(query.select.tasks.where).toEqual(query.where.tasks.some);
    expect(query.select._count.select.tasks.where.AND).toContainEqual({
      OR: routed.filter(spec => !spec.isCompleted).map(spec => spec.where),
    });
  });

  it('never falls back to unrestricted Jr requests when the account or routing is unavailable', async () => {
    findUser.mockResolvedValueOnce(null);
    expect(await getTaskLoanSummary(UserRole.PROCESSOR_JR, officerId)).toBeNull();
    expect(readTypes).not.toHaveBeenCalled();
    readTypes.mockRejectedValueOnce(new Error('routing unavailable'));
    expect(await getTaskLoanSummary(UserRole.PROCESSOR_JR, officerId)).toBeNull();
    expect(findLoans).not.toHaveBeenCalled();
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

  it('fails closed for an empty actor, retired roles and roles without workflow access', async () => {
    expect(await getTaskLoanSummary(UserRole.LOAN_OFFICER, '  ')).toBeNull();
    expect(await getTaskLoanSummary(UserRole.MANAGER, '')).toBeNull();
    for (const role of [
      UserRole.ONBOARDING, UserRole.MEDIA, UserRole.QC, UserRole.VA, UserRole.VA_HOI,
      UserRole.VA_TITLE, UserRole.VA_PAYOFF, UserRole.VA_APPRAISAL, 'unknown' as UserRole,
    ]) expect(await getTaskLoanSummary(role, officerId)).toBeNull();
    expect(findUser).not.toHaveBeenCalled();
    expect(findLoans).not.toHaveBeenCalled();
    expect(readTypes).not.toHaveBeenCalled();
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
      purposesFromTasks: 0,
      totalVolume: 1999999.99, averageAmount: 500000, loansWithAmount: 4,
      types: [{ label: 'Unspecified', count: 6 }],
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

describe('loan type and missing purpose evidence', () => {
  it('counts once across desks, prefers the linked pipeline type and handles conflicts safely', async () => {
    findLoans.mockResolvedValue([
      loan(1, 'Cash out', 0, 'a', 'b'), loan(1, null, 0, 'c', 'd'), loan(0, null, 1, 'e', 'f'),
      loan(1, 'IRRRL', 1, 'g'), loan(1, null, 1, 'h'), loan(1, null, 0, 'i'),
    ]);
    readTypes.mockResolvedValue([
      { id: 'a', submittedType: 'Conventional' }, { id: 'b', submittedType: 'conv' },
      { id: 'c', submittedType: 'VA' }, { id: 'd', pipelineType: 'FHA', submittedType: 'VA' },
      { id: 'e', submittedType: 'heloc' }, { id: 'f', submittedType: 'heloan' },
      { id: 'g', submittedType: null }, { id: 'h', submittedType: 'private data' },
      { id: 'i', submittedType: 'non QM' }, { id: 'outside', submittedType: 'USDA' },
    ]);
    const summary = await getTaskLoanSummary(UserRole.MANAGER, officerId);
    expect(summary?.types).toEqual([
      { label: 'Unspecified', count: 2 }, { label: 'Conventional', count: 1 },
      { label: 'FHA', count: 1 }, { label: 'Non-QM', count: 1 }, { label: 'Other', count: 1 },
    ]);
    expect(JSON.stringify(summary)).not.toContain('private data');
    const [sql] = readTypes.mock.calls[0];
    expect(sql.values).toEqual(['a','b','c','d','e','f','g','h','i']);
    expect(sql.text).toContain('p."sourceTaskId" = t.id AND p."loanId" = t."loanId"');
    expect(sql.text).not.toMatch(/borrower|loanNumber/);
    expect(sql.text).toContain('AS "submittedProgram"');
  });

  it.each([
    UserRole.LOAN_OFFICER, UserRole.LOA, UserRole.DISCLOSURE_SPECIALIST, UserRole.PROCESSOR_JR,
    UserRole.MANAGER, UserRole.ADMIN_III, UserRole.PROCESSING_MANAGER, UserRole.PROCESSOR_SR,
  ])(
    'fills only blank purposes from consistent visible requests for %s, independent of masked examples', async role => {
      if (role === UserRole.PROCESSOR_JR) readTypes.mockResolvedValueOnce([]);
      findLoans.mockResolvedValue([
        loan(10, null, 1, 'a', 'b', 'c'), loan(20, '   ', 0, 'd'),
        loan(30, 'IRRRL', 0, 'e'), loan(40, 'custom existing program', 1, 'f'),
      ]);
      readTypes.mockResolvedValue([
        { id: 'a', submittedProgram: '  RATE & TERM ' }, { id: 'b', submittedProgram: 'Rate and Term' },
        { id: 'c', submittedProgram: '' }, { id: 'd', submittedProgram: 'Cash-out' },
        { id: 'e', submittedProgram: 'Purchase' }, { id: 'f', submittedProgram: 'Streamline' },
        { id: 'unrelated', submittedProgram: 'Purchase' },
      ]);
      const report = await getTaskLoanSummary(role, officerId);
      expect(report).toMatchObject({
        totalLoans: 4, totalVolume: 100, purposesFromTasks: 2,
        programs: [
          { label: 'Cash out', count: 1 }, { label: 'IRRRL', count: 1 },
          { label: 'Other', count: 1 }, { label: 'Rate and Term', count: 1 },
        ],
      });
      expect(report?.purposeExamples).toBeUndefined();
      const [sql] = readTypes.mock.calls[readTypes.mock.calls.length - 1];
      if (role !== UserRole.LOAN_OFFICER) expect(sql.text).not.toMatch(/borrower|loanNumber/);
      expect(sql.text).toContain("t.kind = 'LO_NEEDS_INFO'");
      expect(sql.text).toContain('original.id = t."parentTaskId" AND original."loanId" = t."loanId"');
      expect(sql.text).toContain(`t."submissionData"->>'loanProgram'`);
      expect(sql.text).toContain(`t."submissionData"->>'loanPurpose'`);
    },
  );

  it('keeps conflicting, unknown, missing and partially retrieved purposes unspecified', async () => {
    findLoans.mockResolvedValue([
      loan(1, null, 0, 'a', 'b'), loan(1, null, 0, 'c'), loan(1, null, 0, 'd'),
      loan(1, null, 0, 'e', 'missing'), loan(1, null, 0, 'f', 'g'),
    ]);
    readTypes.mockResolvedValue([
      { id: 'a', submittedProgram: 'Purchase' }, { id: 'b', submittedProgram: 'Cash out' },
      { id: 'c', submittedProgram: 'Refinance' }, { id: 'd', submittedProgram: null },
      { id: 'e', submittedProgram: 'IRRRL' }, { id: 'f', submittedProgram: 'Streamline' },
      { id: 'g', submittedProgram: 'unrecognized text' },
    ]);
    const report = await getTaskLoanSummary(UserRole.LOAN_OFFICER, officerId);
    expect(report?.programs).toEqual([{ label: 'Unspecified', count: 5 }]);
    expect(report?.purposesFromTasks).toBe(0);
    expect(JSON.stringify(report)).not.toContain('unrecognized text');
  });

  it('recognizes home equity products, VA, USDA and reverse loans independently of purpose', async () => {
    const types = ['Heloc', 'Home Equity Line of Credit', 'Heloan', 'HELOAN', 'VA', 'USDA', 'Reverse'];
    findLoans.mockResolvedValue(types.map((_, i) => loan(1, null, 1, String(i))));
    readTypes.mockResolvedValue(types.map((submittedType, i) => ({ id: String(i), submittedType })));
    const report = await getTaskLoanSummary(UserRole.LOAN_OFFICER, officerId);
    expect(report?.types).toEqual([
      { label: 'HELOAN', count: 2 }, { label: 'HELOC', count: 2 },
      { label: 'Reverse', count: 1 }, { label: 'USDA', count: 1 }, { label: 'VA', count: 1 },
    ]);
    expect(report?.programs).toEqual([{ label: 'Unspecified', count: 7 }]);
  });

  it('returns only masked primary-officer examples for the earliest and latest loans in Pacific time', async () => {
    const ids = [5, 3, 8, 1, 7, 2, 4, 6].map(i => 'private-task-' + i);
    findLoans.mockResolvedValue(ids.map(id => loan(1, null, 1, id)));
    readTypes.mockResolvedValue(ids.map(id => ({
      id, initials: 'TM', ending: '123' + id.slice(-1), submittedType: 'VA',
      createdAt: new Date('2026-06-0' + id.slice(-1) + 'T03:00:00Z'), submittedProgram: 'Cash Out',
    })));
    const report = await getTaskLoanSummary(UserRole.LOAN_OFFICER, officerId);
    const [sql] = readTypes.mock.calls[0];
    expect(sql.values).toEqual([officerId, ...ids]);
    expect(sql.text).toContain('l."loanOfficerId" = $1');
    expect(sql.text).toContain('right(regexp_replace(l."loanNumber"');
    expect(report?.purposeExamples?.map(row => row.ending)).toEqual(['1231','1232','1233','1236','1237','1238']);
    expect(report?.purposeExamples?.[0]).toEqual({
      initials: 'TM', ending: '1231', date: '05/31/2026', purpose: 'Cash out', type: 'VA',
    });
    expect(report?.programs).toEqual([{ label: 'Cash out', count: 8 }]);
    expect(report?.purposesFromTasks).toBe(8);
    expect(JSON.stringify(report)).not.toMatch(/private-task|current-officer/);
    expect((await getTaskLoanSummary(UserRole.ADMIN_III, officerId))?.purposeExamples).toBeUndefined();
  });

  it('omits unowned, unmasked and populated loans, and never guesses a conflicting purpose', async () => {
    findLoans.mockResolvedValue([
      loan(1, 'Purchase', 0, 'a'), loan(1, null, 0, 'b', 'c'), loan(1, null, 0, 'd'),
      loan(1, null, 0, 'e'), loan(1, null, 0, 'f'), loan(1, null, 0, 'g'),
    ]);
    const sample = { initials: 'TM', createdAt: new Date('2026-07-04T20:00:00Z'), ending: '0111' };
    readTypes.mockResolvedValue([
      { ...sample, id: 'a' }, { ...sample, id: 'b', submittedProgram: 'Purchase' },
      { ...sample, id: 'c', submittedProgram: 'Streamline', createdAt: new Date('2026-06-29T12:00:00Z') },
      { id: 'd', initials: null, ending: null, createdAt: null },
      { ...sample, id: 'e', ending: '12345678' }, { ...sample, id: 'f', initials: 'Taylor' },
      { ...sample, id: 'g', submittedProgram: 'private details', ending: '0222' },
    ]);
    const summary = await getTaskLoanSummary(UserRole.LOAN_OFFICER, officerId);
    expect(summary?.purposeExamples).toEqual([
      { initials: 'TM', ending: '0111', date: '06/29/2026', purpose: null, type: 'Unspecified' },
      { initials: 'TM', ending: '0222', date: '07/04/2026', purpose: null, type: 'Unspecified' },
    ]);
  });

  it('bounds parameters and keeps the existing report if a later batch fails', async () => {
    findLoans.mockResolvedValue([loan(100, 'Purchase', 1, ...Array.from({ length: 2001 }, (_, i) => String(i)))]);
    readTypes.mockResolvedValueOnce([{ id: '0', submittedType: 'VA' }]).mockRejectedValueOnce(new Error('unavailable'));
    const summary = await getTaskLoanSummary(UserRole.MANAGER, officerId);
    expect(readTypes.mock.calls.map(([sql]) => sql.values.length)).toEqual([2000, 1]);
    expect(summary).toMatchObject({ totalLoans: 1, totalVolume: 100, types: [], purposesFromTasks: null, programs: [{ label: 'Purchase', count: 1 }] });
  });
});
