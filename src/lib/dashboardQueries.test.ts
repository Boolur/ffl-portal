import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole, type Prisma } from '@prisma/client';
const db = vi.hoisted(() => ({
  task: { groupBy: vi.fn(), findMany: vi.fn() },
  user: { findUnique: vi.fn() },
  $queryRaw: vi.fn(),
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./perf', () => ({ withPerfMetric: (_: string, fn: () => unknown) => fn() }));
import { getDashboardSummary, getRecentDashboardRequests } from './dashboardQueries';
const actor = { id: 'me', role: UserRole.LOA, name: 'Assistant' };
beforeEach(() => vi.resetAllMocks());

describe('bounded dashboard data', () => {
  it('uses only grouped counts for desk cards, never loads task records', async () => {
    db.task.groupBy.mockResolvedValue([]);
    expect((await getDashboardSummary({ ...actor, role: UserRole.ADMIN_III })).requests.total).toBe(0);
    expect(db.task.findMany).not.toHaveBeenCalled();
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });
  it('skips task reads entirely for processing-only dashboards', async () => {
    await getDashboardSummary({ ...actor, role: UserRole.PROCESSOR_SR });
    await getRecentDashboardRequests({ ...actor, role: UserRole.PROCESSOR_SR });
    expect(db.task.groupBy).not.toHaveBeenCalled();
    expect(db.task.findMany).not.toHaveBeenCalled();
  });
  it('returns 30 recent records with a stable continuation instead of transferring the history', async () => {
    db.task.findMany.mockResolvedValue(Array.from({ length: 31 }, (_, i) => ({ id: `task-${i}`, createdAt: new Date('2026-11-06'), title: 'Request', loan: { borrowerName: 'Fixture', loanNumber: '123' } })));
    const result = await getRecentDashboardRequests(actor);
    expect(result.items).toHaveLength(30);
    expect(result.nextCursor?.id).toBe('task-29');
    expect(db.task.findMany.mock.calls[0][0].take).toBe(31);
    const selection = JSON.stringify(db.task.findMany.mock.calls[0][0].select);
    expect(selection).not.toContain('submissionData');
    expect(selection).not.toContain('attachments');
  });
  it('stops scrolling at the end of the real history', async () => {
    db.task.findMany.mockResolvedValue([]);
    expect((await getRecentDashboardRequests(actor)).nextCursor).toBeNull();
  });
});

type TestDatabase = {
  exec(sql: string): void;
  prepare(sql: string): { all(...values: unknown[]): unknown[] };
  close(): void;
};
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (filename: string) => TestDatabase;
};

describe('Jr Processing dashboard groups', () => {
  const jr = { id: 'me', role: UserRole.PROCESSOR_JR };
  let fixture: TestDatabase;
  beforeEach(() => {
    fixture = new DatabaseSync(':memory:');
    fixture.exec(`
      CREATE TABLE Task (id TEXT, kind TEXT, status TEXT, workflowState TEXT,
        assignedUserId TEXT, submissionData TEXT, parentTaskId TEXT);
      INSERT INTO Task VALUES
        ('shared', 'SUBMIT_PROCESSING', 'PENDING', 'NONE', NULL, NULL, NULL),
        ('routed', 'SUBMIT_PROCESSING', 'PENDING', 'NONE', NULL, '{"processingAssignmentGroup":"SR_123456"}', NULL),
        ('other', 'SUBMIT_PROCESSING', 'PENDING', 'NONE', NULL, '{"processingAssignmentGroup":"SR_654321"}', NULL),
        ('blocked', 'SUBMIT_PROCESSING', 'PENDING', 'NONE', NULL, '{}', NULL),
        ('open-child', 'LO_NEEDS_INFO', 'PENDING', 'NONE', NULL, NULL, 'blocked'),
        ('closed-child', 'LO_NEEDS_INFO', 'COMPLETED', 'NONE', NULL, NULL, 'shared'),
        ('mine', 'SUBMIT_PROCESSING', 'IN_PROGRESS', 'NONE', 'me', '{"processingAssignmentGroup":"SR_654321"}', NULL),
        ('assigned', 'SUBMIT_PROCESSING', 'IN_PROGRESS', 'NONE', 'colleague', NULL, NULL),
        ('waiting', 'SUBMIT_PROCESSING', 'BLOCKED', 'WAITING_ON_LO', 'me', NULL, NULL),
        ('replied', 'SUBMIT_PROCESSING', 'IN_PROGRESS', 'READY_TO_COMPLETE', 'me', NULL, NULL),
        ('private', 'SUBMIT_PROCESSING', 'BLOCKED', 'WAITING_ON_LO', 'colleague', NULL, NULL),
        ('done', 'SUBMIT_PROCESSING', 'COMPLETED', 'NONE', 'colleague', NULL, NULL),
        ('mine-done', 'SUBMIT_PROCESSING', 'COMPLETED', 'NONE', 'me', NULL, NULL),
        ('disclosure', 'SUBMIT_DISCLOSURES', 'PENDING', 'NONE', 'me', NULL, NULL),
        ('other-desk', 'SUBMIT_DISCLOSURES', 'COMPLETED', 'NONE', 'colleague', NULL, NULL);
    `);
    db.$queryRaw.mockImplementation(async (query: Prisma.Sql) =>
      fixture.prepare(query.sql.replace('COUNT(*)::int', 'COUNT(*)')).all(...query.values));
  });
  afterEach(() => fixture.close());

  it.each([
    { groups: [], visible: 1 },
    { groups: ['invalid'], visible: 1 },
    { groups: ['SR_123456', 'SR_123456'], visible: 2 },
    { groups: ['SR_123456', 'SR_654321'], visible: 3 },
  ])('counts only claimable new files for $groups alongside personal work and shared history', async ({ groups, visible }) => {
    db.user.findUnique.mockResolvedValue({ processingAssignmentGroups: groups });
    const result = await getDashboardSummary(jr);
    expect(result.requests).toEqual({ total: visible + 5, pendingCount: visible, inProgressCount: 2, completedCount: 2 });
    expect(result.processing).toEqual({
      newCount: visible, startedCount: 1, waitingMissingCount: 1,
      waitingApprovalCount: 0, loRespondedCount: 1, completedCount: 2,
    });
    expect(Object.values(result.disclosure).every(count => count === 0)).toBe(true);
    expect(db.user.findUnique).toHaveBeenCalledWith({
      where: { id: jr.id, active: true }, select: { processingAssignmentGroups: true },
    });
    expect(db.$queryRaw).toHaveBeenCalledOnce();
    expect(db.task.findMany).not.toHaveBeenCalled();
    expect(db.task.groupBy).not.toHaveBeenCalled();
  });

  it('fails closed for missing or inactive identities', async () => {
    expect((await getDashboardSummary({ ...jr, id: '' })).requests.total).toBe(0);
    db.user.findUnique.mockResolvedValue(null);
    expect((await getDashboardSummary(jr)).requests.total).toBe(0);
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
});
