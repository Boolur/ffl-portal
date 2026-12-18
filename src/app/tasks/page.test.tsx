import { UserRole } from '@prisma/client';
import React from 'react';
import { renderToReadableStream } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TasksPage from './page';

const page = vi.hoisted(() => ({
  session: vi.fn(), board: vi.fn<(props: object) => null>(() => null), summary: vi.fn(), buckets: vi.fn(),
  assignees: vi.fn(), desk: vi.fn<(props: object) => null>(() => null),
}));

vi.mock('next-auth', () => ({ getServerSession: page.session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), redirect: (url: string) => { throw new Error('redirect ' + url); } }));
vi.mock('next/link', () => ({ default: 'a' }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/perf', () => ({ startPerfTimer: () => vi.fn() }));
vi.mock('@/lib/adminTiers', async () => import('../../lib/adminTiers'));
vi.mock('@/lib/taskPermissions', async () => import('../../lib/taskPermissions'));
vi.mock('@/lib/leadershipTestSubmission', () => ({ projectSharedTestTasks: vi.fn() }));
vi.mock('@/lib/loanOfficerVisibility', () => ({ buildLoanOfficerTaskWhere: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ prisma: { user: { findMany: page.assignees } } }));
vi.mock('@/lib/taskLoanSummary', () => ({ getTaskLoanSummary: page.summary }));
vi.mock('@/lib/taskBucketQueries', () => ({
  canUsePagedTaskBuckets: () => true,
  queryInitialTaskBucketsForRole: page.buckets,
}));
vi.mock('@/components/layout/DashboardShell', () => ({ DashboardShell: ({ children }: React.PropsWithChildren) => children }));
vi.mock('@/components/tasks/TaskDeskSection', () => ({ TaskDeskSection: page.desk }));
vi.mock('@/components/tasks/TaskBucketsBoard', () => ({ TaskBucketsBoard: page.board }));
vi.mock('@/components/tasks/TaskList', () => ({ TaskList: () => null }));
vi.mock('@/components/tasks/TasksRouteSyncGate', async () => import('../../components/tasks/TasksRouteSyncGate'));
vi.mock('@/components/tasks/TasksPilotHeader', async () => import('../../components/tasks/TasksPilotHeader'));

const assignees = [{ id: 'jr', name: 'Jr Processor' }];

async function renderTasks(activeRole: UserRole, bucket: string, pilot = false) {
  const user = {
    id: 'staff', role: UserRole.LOAN_OFFICER, activeRole,
    roles: [UserRole.LOAN_OFFICER, activeRole],
    pilotViewEnabled: pilot, loanOfficerPilotEnabled: pilot,
  };
  page.session.mockResolvedValue({ user });
  const searchParams = Promise.resolve({ bucket, taskId: ' task-1 ', pilot: String(!pilot) });
  const stream = await renderToReadableStream(await TasksPage({ searchParams }));
  await stream.allReady;
  return new Response(stream).text();
}

describe('Tasks rollout for existing staff', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    page.assignees.mockResolvedValue(assignees);
    page.summary.mockResolvedValue({
      totalLoans: 5, openLoans: 3, completedLoans: 2, loansWithAmount: 0,
      purposesFromTasks: 0, averageAmount: null, totalVolume: null,
      programs: [{ label: 'Purchase', count: 5 }],
      types: [{ label: 'VA', count: 5 }], amounts: [],
    });
  });

  it.each([UserRole.LOAN_OFFICER, UserRole.LOA, UserRole.MANAGER, UserRole.ADMIN,
    UserRole.ADMIN_I, UserRole.ADMIN_II, UserRole.ADMIN_III])(
    'keeps both desks, permissions and deep links for %s with either Pilot setting',
    async activeRole => {
      const leadership = activeRole !== UserRole.LOAN_OFFICER && activeRole !== UserRole.LOA;
      const disclosureBuckets = [{ id: leadership ? 'new-disclosure' : 'submitted-disclosures' }];
      const qcBuckets = [{ id: leadership ? 'qc-new' : 'submitted-qc' }];
      const bucket = leadership ? qcBuckets[0].id : disclosureBuckets[0].id;
      page.buckets.mockResolvedValue({ disclosureBuckets, qcBuckets, totalCount: 9, totalCountIsExact: true });

      for (const pilot of [false, true]) {
        vi.clearAllMocks();
        const html = await renderTasks(activeRole, bucket, pilot);
        expect(page.buckets).toHaveBeenCalledWith(activeRole, 'staff');
        expect(page.summary).toHaveBeenCalledExactlyOnceWith(activeRole, 'staff');
        expect(html).toContain('data-tasks-screen="true"');
        expect(html).toContain('9 Total Tasks');
        expect(html).toContain('5 loans');
        expect(html).toContain('Loan Type');
        expect(html.includes('Arive integration settings')).toBe(activeRole === UserRole.ADMIN_III);
        const common = {
          currentRole: activeRole, currentUserId: 'staff', canDelete: leadership,
          initialFocusedTaskId: 'task-1', jrAssigneeOptions: leadership ? assignees : [],
          bucketScrollMode: 'fixed',
        };
        expect(page.desk.mock.calls.map(([props]) => props)).toMatchObject([
          { ...common, title: 'Disclosure Requests', buckets: disclosureBuckets, activeBucketId: leadership ? null : bucket },
          { ...common, title: 'Jr Processing Task Queue', buckets: qcBuckets, activeBucketId: leadership ? bucket : null },
        ]);
      }
    },
  );

  it.each([UserRole.PROCESSOR_JR, UserRole.DISCLOSURE_SPECIALIST])(
    'retains the standalone queue and its existing controls for %s with Pilot off',
    async activeRole => {
      const jr = activeRole === UserRole.PROCESSOR_JR;
      const bucket = jr ? 'qc-new' : 'new-disclosure';
      const roleBuckets = [{ id: bucket }];
      page.buckets.mockResolvedValue({ roleBuckets, totalCount: 7, totalCountIsExact: true });
      const html = await renderTasks(activeRole, bucket);
      expect(html).toContain('7 Total Tasks');
      expect(html).toContain('5 loans');
      expect(page.summary).toHaveBeenCalledExactlyOnceWith(activeRole, 'staff');
      expect(page.desk).not.toHaveBeenCalled();
      expect(page.board.mock.calls.map(([props]) => props)).toMatchObject([{
        buckets: roleBuckets, activeBucketId: bucket, canDelete: false,
        currentRole: activeRole, currentUserId: 'staff', initialFocusedTaskId: 'task-1',
        jrAssigneeOptions: jr ? assignees : [], bucketScrollMode: 'fixed',
      }]);
    },
  );

  it('keeps both desks available when the loan report fails', async () => {
    page.buckets.mockResolvedValue({ totalCount: 9, totalCountIsExact: true });
    page.summary.mockResolvedValue(null);
    const html = await renderTasks(UserRole.LOAN_OFFICER, 'submitted-disclosures');
    expect(html).toContain('Loan report unavailable');
    expect(page.desk).toHaveBeenCalledTimes(2);
  });

  it.each([null, { user: { id: 'staff' } }, { user: { id: 'staff', role: 'UNKNOWN' } },
    { user: { id: 'staff', role: UserRole.MEDIA } },
    { user: { id: 'staff', role: UserRole.LOAN_OFFICER, roles: [UserRole.LOAN_OFFICER], activeRole: UserRole.ADMIN_III } }])(
    'redirects invalid sessions before querying tasks or loan reports', async session => {
      page.session.mockResolvedValue(session);
      await expect(TasksPage({})).rejects.toThrow('redirect /');
      expect(page.buckets).not.toHaveBeenCalled();
      expect(page.summary).not.toHaveBeenCalled();
    },
  );
});
