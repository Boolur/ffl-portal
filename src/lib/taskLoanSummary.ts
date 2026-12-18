import 'server-only';
import { Prisma, TaskStatus, UserRole } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { isPilotLeadershipRole } from './pilotLeadership';
import { getTaskBucketSpecsForRole } from './taskBucketQueries';

type LoanGroup = { label: string; count: number };

export type TaskLoanSummary = {
  totalLoans: number;
  openLoans: number;
  /** All visible requests are complete. This is not a loan funding status. */
  completedLoans: number;
  totalVolume: number | null;
  averageAmount: number | null;
  loansWithAmount: number;
  programs: LoanGroup[];
  amounts: LoanGroup[];
};

// Shared test submissions can use real loans. Exclude the request and its
// follow-ups, retaining any ordinary work on the same loan. Older JSON can
// have no leadershipPilotTest key, or be SQL NULL.
const nonTest: Prisma.TaskWhereInput = {
  OR: [
    { submissionData: { path: ['leadershipPilotTest'], equals: Prisma.AnyNull } },
    { submissionData: { path: ['leadershipPilotTest'], not: true } },
  ],
};

function realRequests(scope: Prisma.TaskWhereInput): Prisma.TaskWhereInput {
  return {
    AND: [
      scope,
      nonTest,
      { OR: [{ parentTaskId: null }, { parentTask: { is: nonTest } }] },
      { OR: [{ kind: { not: null } }, { title: { not: 'Processing submission pilot — documents' } }] },
    ],
  };
}

function requestScopes(role: UserRole, userId: string) {
  if (!userId?.trim() || (role !== UserRole.LOAN_OFFICER && !isPilotLeadershipRole(role))) return null;

  // Processing managers use the unpaged, assigned-role list in TasksPage.
  if (role === UserRole.PROCESSING_MANAGER) {
    return {
      all: realRequests({ assignedRole: role }),
      open: realRequests({ assignedRole: role, status: { not: TaskStatus.COMPLETED } }),
    };
  }

  // The bucket filters include LO ownership. A completed parent with a
  // pending LO follow-up can still be in an open processing bucket.
  const specs = getTaskBucketSpecsForRole(role, userId);
  if (!specs.length) return null;
  return {
    all: realRequests({ OR: specs.map(spec => spec.where) }),
    open: realRequests({ OR: specs.filter(spec => !spec.isCompleted).map(spec => spec.where) }),
  };
}

// Loan.program is editable. Only the submission form's known labels may
// leave the server, even when older files contain free-form details.
function programLabel(program: string | null) {
  switch (program?.trim().toLowerCase().replace(/[\s-]+/g, '')) {
    case 'cashout': return 'Cash out';
    case 'rateandterm':
    case 'rate&term': return 'Rate and Term';
    case 'irrrl': return 'IRRRL';
    case 'streamline': return 'Streamline';
    case 'purchase': return 'Purchase';
    case undefined:
    case '': return 'Unspecified';
    default: return 'Other';
  }
}

const bands = [
  { label: 'Under $250K', upper: 250_000 },
  { label: '$250K–<$500K', upper: 500_000 },
  { label: '$500K–<$1M', upper: 1_000_000 },
  { label: '$1M+', upper: Infinity },
];

type SummaryRow = { amount: Prisma.Decimal; program: string | null; _count: { tasks: number } };

function summarize(loans: SummaryRow[]): TaskLoanSummary {
  let openLoans = 0;
  let loansWithAmount = 0;
  let totalCents = 0;
  const programs = new Map<string, number>();
  const amounts = bands.map(({ label }) => ({ label, count: 0 }));

  for (const loan of loans) {
    if (loan._count.tasks > 0) openLoans++;
    const label = programLabel(loan.program);
    programs.set(label, (programs.get(label) ?? 0) + 1);

    const amount = Number(loan.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    loansWithAmount++;
    totalCents += Math.round(amount * 100);
    amounts[bands.findIndex(band => amount < band.upper)].count++;
  }

  return {
    totalLoans: loans.length,
    openLoans,
    completedLoans: loans.length - openLoans,
    totalVolume: loansWithAmount ? totalCents / 100 : null,
    averageAmount: loansWithAmount ? Math.round(totalCents / loansWithAmount) / 100 : null,
    loansWithAmount,
    programs: Array.from(programs, ([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    amounts,
  };
}

/** Called by TasksPage only after verifying Pilot for the active user and role. */
export async function getTaskLoanSummary(role: UserRole, userId: string): Promise<TaskLoanSummary | null> {
  const scopes = requestScopes(role, userId);
  if (!scopes) return null;

  try {
    // Query loans once, not task pages. Multiple requests on either desk
    // contribute one loan and one amount, with no borrower or task payload.
    const loans = await prisma.loan.findMany({
      where: { tasks: { some: scopes.all } },
      select: {
        amount: true,
        program: true,
        _count: { select: { tasks: { where: scopes.open } } },
      },
    });
    return summarize(loans);
  } catch {
    // Optional report. A query failure must never disable task queues or
    // imply that the user has no loans.
    return null;
  }
}
