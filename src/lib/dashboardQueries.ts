import { Prisma, UserRole } from '@prisma/client';
import { prisma } from './prisma';
import { withPerfMetric } from './perf';
import { dashboardRequestWhere, dashboardTaskWhere, summarizeDashboardGroups, type DashboardActor, type DashboardRequestCursor, type DashboardRequestPage, type DashboardTaskGroup } from './dashboardSummary';
import { jrNewProcessingWhere } from './jrProcessingVisibility';

export const DASHBOARD_REQUEST_PAGE_SIZE = 30;

export async function getRecentDashboardRequests(actor: DashboardActor, cursor?: DashboardRequestCursor | null): Promise<DashboardRequestPage> {
  if (actor.role !== UserRole.LOAN_OFFICER && actor.role !== UserRole.LOA) return { items: [], nextCursor: null };
  const rows = await prisma.task.findMany({
    where: dashboardRequestWhere(actor, cursor),
    select: { id: true, title: true, createdAt: true, loan: { select: { loanNumber: true, borrowerName: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: DASHBOARD_REQUEST_PAGE_SIZE + 1,
  });
  const items = rows.slice(0, DASHBOARD_REQUEST_PAGE_SIZE);
  const last = items[items.length - 1];
  return { items, nextCursor: rows.length > DASHBOARD_REQUEST_PAGE_SIZE && last ? { id: last.id, createdAt: last.createdAt.toISOString() } : null };
}

async function jrDashboardGroups(userId: string): Promise<DashboardTaskGroup[]> {
  if (!userId) return [];
  const user = await prisma.user.findUnique({
    where: { id: userId, active: true },
    select: { processingAssignmentGroups: true },
  });
  if (!user) return [];

  // Read the routed queue and personal work in one snapshot so that a claim
  // cannot move between two counts. Completed history is shared across Jr staff.
  type Group = Omit<DashboardTaskGroup, '_count'> & { count: number };
  const rows = await prisma.$queryRaw<Group[]>(Prisma.sql`
    SELECT "kind", "status", "workflowState",
      CASE WHEN "status" <> 'COMPLETED' THEN "assignedUserId" END AS "assignedUserId",
      COUNT(*)::int AS "count"
    FROM "Task"
    WHERE ${jrNewProcessingWhere(user.processingAssignmentGroups)}
       OR ("kind" = 'SUBMIT_PROCESSING' AND ("assignedUserId" = ${userId} OR "status" = 'COMPLETED'))
    GROUP BY 1, 2, 3, 4
  `);
  return rows.map(({ count, ...group }) => ({ ...group, _count: { _all: count } }));
}

export async function getDashboardSummary(actor: DashboardActor) {
  return withPerfMetric('query.dashboard.summary', async () => {
    if (new Set<UserRole>([UserRole.PROCESSOR_SR, UserRole.PROCESSING_MANAGER, UserRole.VA, UserRole.VA_TITLE, UserRole.VA_PAYOFF, UserRole.VA_APPRAISAL]).has(actor.role)) {
      return summarizeDashboardGroups([], actor);
    }
    if (actor.role === UserRole.PROCESSOR_JR) {
      return summarizeDashboardGroups(await jrDashboardGroups(actor.id), actor);
    }
    const groups = await prisma.task.groupBy({
      by: ['kind', 'status', 'workflowState', 'assignedUserId'],
      where: dashboardTaskWhere(actor),
      _count: { _all: true },
    });
    return summarizeDashboardGroups(groups, actor);
  }, { role: actor.role });
}
