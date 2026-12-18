import { UserRole } from '@prisma/client';
import React from 'react';
import { renderToReadableStream } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TasksPage from './page';

const page = vi.hoisted(() => ({
  session: vi.fn(), pilot: vi.fn(), summary: vi.fn(), buckets: vi.fn(),
  assignees: vi.fn(), desk: vi.fn<(props: object) => null>(() => null),
}));

vi.mock('next-auth', () => ({ getServerSession: page.session }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw new Error('redirect ' + url); } }));
vi.mock('next/link', () => ({ default: 'a' }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/perf', () => ({ startPerfTimer: () => vi.fn() }));
vi.mock('@/lib/adminTiers', async () => import('../../lib/adminTiers'));
vi.mock('@/lib/taskPermissions', async () => import('../../lib/taskPermissions'));
vi.mock('@/lib/leadershipTestSubmission', () => ({ projectSharedTestTasks: vi.fn() }));
vi.mock('@/lib/loanOfficerVisibility', () => ({ buildLoanOfficerTaskWhere: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ prisma: { user: { findMany: page.assignees } } }));
vi.mock('@/lib/tasksPilot', () => ({ tasksPilotEnabled: page.pilot }));
vi.mock('@/lib/taskLoanSummary', () => ({ getTaskLoanSummary: page.summary }));
vi.mock('@/lib/taskBucketQueries', () => ({
  canUsePagedTaskBuckets: () => true,
  queryInitialTaskBucketsForRole: page.buckets,
}));
vi.mock('@/components/layout/DashboardShell', () => ({ DashboardShell: ({ children }: React.PropsWithChildren) => children }));
vi.mock('@/components/tasks/TaskDeskSection', () => ({ TaskDeskSection: page.desk }));
vi.mock('@/components/tasks/TaskBucketsBoard', () => ({ TaskBucketsBoard: () => null }));
vi.mock('@/components/tasks/TaskList', () => ({ TaskList: () => null }));
vi.mock('@/components/tasks/TasksRouteSyncGate', () => ({
  TasksRouteSyncGate: ({ pilot, children }: React.PropsWithChildren<{ pilot: boolean }>) =>
    <main data-pilot={pilot}>{children}</main>,
}));
vi.mock('@/components/tasks/TasksPilotHeader', () => ({
  TasksPilotHeader: ({ summary }: { summary?: { loans: number } }) =>
    <h1>{summary ? `Pilot report for ${summary.loans} loans` : 'Loading'}</h1>,
}));

describe('Tasks page Pilot rollout', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it.each([UserRole.LOAN_OFFICER, UserRole.ADMIN_III])(
    'keeps both desks and the task deep link intact for %s and only runs the report in Pilot',
    async activeRole => {
      const user = { id: 'staff', role: UserRole.LOAN_OFFICER, activeRole };
      const admin = activeRole === UserRole.ADMIN_III;
      const assignees = [{ id: 'jr', name: 'Jr Processor' }];
      const disclosureBuckets = [{ id: admin ? 'new-disclosure' : 'submitted-disclosures' }];
      const qcBuckets = [{ id: admin ? 'qc-new' : 'submitted-qc' }];
      const bucket = admin ? qcBuckets[0].id : disclosureBuckets[0].id;
      page.session.mockResolvedValue({ user });
      page.assignees.mockResolvedValue(assignees);
      page.buckets.mockResolvedValue({ disclosureBuckets, qcBuckets, totalCount: 9, totalCountIsExact: true });
      page.summary.mockResolvedValue({ loans: 5 });

      for (const pilot of [false, true]) {
        page.desk.mockClear();
        page.pilot.mockResolvedValue(pilot);
        const searchParams = Promise.resolve({ bucket, taskId: ' task-1 ', pilot: 'true' });
        const stream = await renderToReadableStream(await TasksPage({ searchParams }));
        await stream.allReady;
        const html = await new Response(stream).text();

        expect(page.pilot).toHaveBeenCalledWith(user);
        expect(page.buckets).toHaveBeenCalledWith(activeRole, user.id);
        expect(html).toContain(`data-pilot="${pilot}"`);
        if (pilot) {
          expect(page.summary).toHaveBeenCalledExactlyOnceWith(activeRole, user.id);
          expect(html).toContain('Pilot report for 5 loans');
          expect(html).not.toContain('app-page-title');
        } else {
          expect(page.summary).not.toHaveBeenCalled();
          expect(html).not.toContain('Pilot report');
          expect(html).toContain('<h1 class="app-page-title">Tasks</h1>');
          expect(html).toContain('9 Total Tasks');
        }
        const common = {
          currentRole: activeRole, currentUserId: user.id, canDelete: admin,
          initialFocusedTaskId: 'task-1', jrAssigneeOptions: admin ? assignees : [],
          bucketScrollMode: 'fixed',
        };
        expect(page.desk.mock.calls.map(([props]) => props)).toMatchObject([
          { ...common, title: 'Disclosure Requests', buckets: disclosureBuckets, activeBucketId: admin ? null : bucket },
          { ...common, title: 'Jr Processing Task Queue', buckets: qcBuckets, activeBucketId: admin ? bucket : null },
        ]);
      }
    },
  );

  it.each([null, { user: { id: 'staff', role: UserRole.MEDIA } }])(
    'redirects unauthorized sessions before checking Pilot or querying reports', async session => {
      page.session.mockResolvedValue(session);
      await expect(TasksPage({})).rejects.toThrow('redirect /');
      expect(page.pilot).not.toHaveBeenCalled();
      expect(page.buckets).not.toHaveBeenCalled();
      expect(page.summary).not.toHaveBeenCalled();
    },
  );
});
