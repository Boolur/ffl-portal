import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  canReadPilot: vi.fn(),
  pilotReadIndex: vi.fn(),
  db: {
    user: { findUnique: vi.fn() },
    processingPipelineLoan: { groupBy: vi.fn() },
    loan: { count: vi.fn() },
    $transaction: vi.fn(),
  },
}));
vi.mock('next-auth', () => ({ getServerSession: mocks.session }));
vi.mock('next/cache', () => ({ unstable_noStore: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/prisma', () => ({ prisma: mocks.db }));
vi.mock('@/lib/adminTiers', async () => import('../../lib/adminTiers'));
vi.mock('@/lib/processingPipeline', async () => import('../../lib/processingPipeline'));
vi.mock('@/lib/processingRouting', async () => import('../../lib/processingRouting'));
vi.mock('@/lib/processingBorrowerDetails', async () => import('../../lib/processingBorrowerDetails'));
vi.mock('@/lib/mortgageCalendar', async () => import('../../lib/mortgageCalendar'));
vi.mock('@/lib/leadPipelineSync', () => ({ syncLeadStatusForLoan: vi.fn() }));
vi.mock('@/lib/processingManagerNotifications', () => ({ notifyProcessingManagers: vi.fn() }));
vi.mock('../../lib/ariveSyncState', () => ({ canReadPilotPipeline: mocks.canReadPilot }));
vi.mock('../../lib/leadershipPilotReads', () => ({ pilotReadIndex: mocks.pilotReadIndex }));
import { getDashboardPipelineCounts } from './processingPipelineActions';

const { db } = mocks;
const empty = { SUBBED_TO_UW: 0, APPROVED_WITH_CONDITIONS: 0, RE_SUB: 0, CTC: 0, DOCS_OUT: 0, SUSPENDED: 0 };
function signIn(role: UserRole) {
  // A more privileged secondary role must never expand the active view.
  mocks.session.mockResolvedValue({ user: { id: 'actor', role: 'ADMIN_III', activeRole: role } });
  db.user.findUnique.mockResolvedValue({ active: true, role: 'ADMIN_III', roles: [role], processingAssignmentGroups: ['West'] });
}

beforeEach(() => {
  vi.resetAllMocks();
  signIn(UserRole.LOAN_OFFICER);
  db.processingPipelineLoan.groupBy.mockResolvedValue([]);
  db.loan.count.mockResolvedValue(0);
  db.$transaction.mockImplementation((queries) => Promise.all(queries));
});

describe('dashboard pipeline counts', () => {
  it('requires a current account, an assigned role and processing access before any counts', async () => {
    mocks.session.mockResolvedValueOnce(null);
    expect(await getDashboardPipelineCounts()).toMatchObject({ success: false });
    db.user.findUnique.mockResolvedValueOnce({ active: true, role: 'ADMIN_III', roles: [] });
    expect(await getDashboardPipelineCounts()).toMatchObject({ success: false });
    signIn(UserRole.DISCLOSURE_SPECIALIST);
    expect(await getDashboardPipelineCounts()).toMatchObject({ success: false });
    expect(db.processingPipelineLoan.groupBy).not.toHaveBeenCalled();
    expect(db.loan.count).not.toHaveBeenCalled();
    expect(mocks.pilotReadIndex).not.toHaveBeenCalled();
  });

  it('counts distinct early loans in one snapshot with their own visibility and exclusive milestone filters', async () => {
    db.loan.count.mockResolvedValueOnce(3).mockResolvedValueOnce(2).mockResolvedValueOnce(1);
    db.processingPipelineLoan.groupBy.mockResolvedValue([
      { sheet: 'PIPELINE', pipelineStatus: 'SUBBED_TO_UW', _count: { _all: 7 } },
      { sheet: 'PIPELINE', pipelineStatus: 'FUNDED', _count: { _all: 1 } },
      { sheet: 'RESTRUCTURE', pipelineStatus: 'SUSPENDED', _count: { _all: 2 } },
      { sheet: 'FUNDING', pipelineStatus: 'DOCS_OUT', _count: { _all: 3 } },
    ]);
    expect(await getDashboardPipelineCounts()).toEqual({
      success: true, userId: 'actor', role: 'LOAN_OFFICER',
      counts: { ...empty, PLUS_ONE: 3, DISCLOSURE_SENT: 2, SUBMITTED_TO_PROCESSING: 1, SUBBED_TO_UW: 7 },
      sheets: { PIPELINE: 8, RESTRUCTURE: 2, FUNDING: 3 },
    });
    expect(db.$transaction.mock.calls[0][1]).toEqual({ isolationLevel: 'RepeatableRead' });
    const group = db.processingPipelineLoan.groupBy.mock.calls[0][0];
    expect(group.by).toEqual(['sheet', 'pipelineStatus']);
    expect(group.where).toMatchObject({ archivedAt: null, loan: { OR: expect.arrayContaining([{ secondaryLoanOfficerId: 'actor' }]) } });
    const queries = db.loan.count.mock.calls.map(([query]) => query.where);
    for (const where of queries) {
      expect(where).toMatchObject({
        OR: [{ loanOfficerId: 'actor' }, { secondaryLoanOfficerId: 'actor' }, { visibilitySubmitterUserId: 'actor' }],
        stage: { not: 'CLOSED' }, processingPipeline: null,
        pendingStpDispositions: { none: { reopenedAt: null } }, payrollCompRequests: { none: { status: 'PAID' } },
      });
    }
    const submitted = { kind: { in: ['SUBMIT_PROCESSING', 'SUBMIT_QC'] } };
    const sent = { kind: 'SUBMIT_DISCLOSURES', status: 'COMPLETED' };
    expect(queries.map((where) => where.tasks)).toEqual([
      { some: { kind: 'SUBMIT_PLUS_ONE' }, none: { OR: [sent, submitted] } },
      { some: sent, none: submitted },
      { some: { ...submitted, status: { not: 'COMPLETED' } } },
    ]);
  });

  it.each([UserRole.LOA, UserRole.MANAGER, UserRole.ADMIN_I, UserRole.ADMIN_II, UserRole.ADMIN_III])(
    'includes the company pre-processing view for %s, even when empty', async (role) => {
      signIn(role);
      expect(await getDashboardPipelineCounts()).toMatchObject({
        counts: { ...empty, PLUS_ONE: 0, DISCLOSURE_SENT: 0, SUBMITTED_TO_PROCESSING: 0 },
      });
      expect(db.processingPipelineLoan.groupBy.mock.calls[0][0].where).toEqual({ archivedAt: null });
      for (const [query] of db.loan.count.mock.calls) expect(query.where).not.toHaveProperty('OR');
    },
  );

  it.each([UserRole.PROCESSOR_JR, UserRole.PROCESSOR_SR, UserRole.PROCESSING_MANAGER])(
    'preserves %s scope and does not read any pre-processing data', async (role) => {
      signIn(role);
      const result = await getDashboardPipelineCounts();
      expect(result.success && result.counts).toEqual(empty);
      expect(db.loan.count).not.toHaveBeenCalled();
      const where = db.processingPipelineLoan.groupBy.mock.calls[0][0].where;
      if (role === 'PROCESSOR_JR') {
        expect(where.OR).toEqual(expect.arrayContaining([{ juniorProcessorId: 'actor' }, { assignmentGroup: { in: ['West'] } }]));
      } else if (role === 'PROCESSOR_SR') {
        expect(where).toEqual({ seniorProcessorId: 'actor', archivedAt: null });
      } else {
        expect(where).toEqual({ archivedAt: null });
      }
    },
  );

  it('uses only authorized effective pilot rows and folds known stages without returning any raw fields', async () => {
    mocks.canReadPilot.mockReturnValue(true);
    mocks.pilotReadIndex.mockResolvedValue([
      { sheet: 'PIPELINE', pipelineStatus: 'CTC', ariveSync: { sourceStage: 'CLEAR_TO_CLOSE' } },
      { sheet: 'PIPELINE', pipelineStatus: 'CTC', ariveSync: { sourceStage: 'unknown source' } },
      { sheet: 'PIPELINE', pipelineStatus: 'CTC', ariveSync: { sourceStage: 'DOCS_SIGNED' } },
      { sheet: 'PIPELINE', pipelineStatus: 'CTC', ariveSync: { sourceStage: 'LOAN_FUNDED' } },
      { sheet: 'PIPELINE', pipelineStatus: 'PENDING_APPROVAL', loan: { borrowerName: 'Private' } },
      { sheet: 'PIPELINE', pipelineStatus: 'unknown status' },
      { sheet: 'RESTRUCTURE', pipelineStatus: 'CTC' },
    ]);
    expect(await getDashboardPipelineCounts()).toEqual({
      success: true, userId: 'actor', role: 'LOAN_OFFICER',
      sheets: { PIPELINE: 6, RESTRUCTURE: 1, FUNDING: 0 },
      counts: { ...empty, CTC: 2, DOCS_SIGNED: 1, PENDING_APPROVAL: 1, OTHER: 1 },
    });
    expect(mocks.pilotReadIndex.mock.calls[0][1]).toMatchObject({ archivedAt: null, loan: { OR: expect.any(Array) } });
    expect(db.processingPipelineLoan.groupBy).not.toHaveBeenCalled();
    expect(db.loan.count).not.toHaveBeenCalled();
  });
});
