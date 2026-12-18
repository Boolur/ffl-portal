import 'server-only';
import { Prisma, TaskStatus, UserRole } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { jrNewProcessingWhere } from './jrProcessingVisibility';
import { canUsePagedTaskBuckets, getTaskBucketSpecsForRole } from './taskBucketQueries';

type LoanGroup = { label: string; count: number };
type PurposeExample = { initials: string; ending: string; date: string; purpose: string | null; type: string };

export type TaskLoanSummary = {
  totalLoans: number;
  openLoans: number;
  /** All visible requests are complete. This is not a loan funding status. */
  completedLoans: number;
  totalVolume: number | null;
  averageAmount: number | null;
  loansWithAmount: number;
  programs: LoanGroup[];
  /** Null when the supplementary task lookup failed. */
  purposesFromTasks: number | null;
  types: LoanGroup[];
  amounts: LoanGroup[];
  purposeExamples?: PurposeExample[];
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

async function requestScopes(role: UserRole, userId: string) {
  const unpaged = role === UserRole.PROCESSING_MANAGER || role === UserRole.PROCESSOR_SR;
  if (!userId?.trim() || (!unpaged && !canUsePagedTaskBuckets(role))) return null;

  // Recheck current assignments in case the session predates a role change.
  const account = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true, active: true, role: true, roles: true,
      processingAssignmentGroups: role === UserRole.PROCESSOR_JR,
    },
  });
  if (!account?.active || account.id !== userId) return null;
  const assigned = account.roles.length ? account.roles : [account.role];
  if (!assigned.includes(role)) return null;

  // These processing roles use the unpaged, assigned-role list in TasksPage.
  if (unpaged) {
    return {
      all: realRequests({ assignedRole: role }),
      open: realRequests({ assignedRole: role, status: { not: TaskStatus.COMPLETED } }),
    };
  }

  let specs = getTaskBucketSpecsForRole(role, userId);
  if (!specs.length) return null;

  // The Jr new queue additionally applies routing outside the static bucket
  // spec. Restrict that bucket in both scopes, even when no IDs qualify.
  if (role === UserRole.PROCESSOR_JR) {
    const rows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT "id" FROM "Task" WHERE ${jrNewProcessingWhere(account.processingAssignmentGroups)}
    `);
    const routed = { id: { in: rows.map(row => row.id) } };
    specs = specs.map(spec => spec.id === 'qc-new'
      ? { ...spec, where: { AND: [spec.where, routed] } }
      : spec);
  }

  // The bucket filters include LO ownership. A completed parent with a
  // pending LO follow-up can still be in an open processing bucket.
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

type SummaryRow = {
  amount: Prisma.Decimal;
  program: string | null;
  _count: { tasks: number };
  tasks: { id: string }[];
};

type Evidence = {
  id: string;
  submittedType: string | null;
  pipelineType: string | null;
  submittedProgram: string | null;
  // Only selected for the active loan officer's own missing-purpose loans.
  initials?: string | null;
  ending?: string | null;
  createdAt?: Date;
};

/** Never load whole submission JSON, loan numbers or borrower names into the report. */
async function readEvidence(loans: SummaryRow[], officerId: string | null) {
  const ids = loans.flatMap(loan => loan.tasks.map(task => task.id));
  const byTask = new Map<string, Evidence>();
  // Match the exact authorized tasks, including the report's test exclusions.
  // Only accept a pipeline field from its own visible source request.
  const ownership = officerId ? Prisma.sql`
    LEFT JOIN "Loan" l ON l.id = t."loanId" AND l."loanOfficerId" = ${officerId}
      AND COALESCE(l.program, '') !~ '[^[:space:]-]'
  ` : Prisma.empty;
  const exampleFields = officerId ? Prisma.sql`,
    CASE WHEN l.id IS NOT NULL THEN upper(
      left(COALESCE(NULLIF(btrim(l."borrowerFirstName"), ''), btrim(l."borrowerName")), 1) ||
      left(COALESCE(NULLIF(btrim(l."borrowerLastName"), ''),
        CASE WHEN btrim(l."borrowerName") LIKE '% %' THEN split_part(btrim(l."borrowerName"), ' ', -1) ELSE '' END), 1)
    ) END AS initials,
    right(regexp_replace(l."loanNumber", '[^0-9]', '', 'g'), 4) AS ending,
    CASE WHEN l.id IS NOT NULL THEN t."createdAt" END AS "createdAt"
  ` : Prisma.empty;
  // A visible request for more information may be the only visible task for
  // its original submission. Its parent is included in the same desk view.
  for (let i = 0; i < ids.length; i += 2000) {
    const rows = await prisma.$queryRaw<Evidence[]>(Prisma.sql`
      SELECT t.id, t."submissionData"->>'loanType' AS "submittedType", p."loanType" AS "pipelineType",
        COALESCE(
          NULLIF(btrim(original."submissionData"->>'loanProgram'), ''),
          NULLIF(btrim(t."submissionData"->>'loanProgram'), ''),
          NULLIF(btrim(original."submissionData"->>'loanPurpose'), ''),
          NULLIF(btrim(t."submissionData"->>'loanPurpose'), '')
        ) AS "submittedProgram"
      ${exampleFields}
      FROM "Task" t
      LEFT JOIN "Task" original ON t.kind = 'LO_NEEDS_INFO'
        AND original.id = t."parentTaskId" AND original."loanId" = t."loanId"
      LEFT JOIN "ProcessingPipelineLoan" p ON p."sourceTaskId" = t.id AND p."loanId" = t."loanId"
      ${ownership}
      WHERE t.id IN (${Prisma.join(ids.slice(i, i + 2000))})
    `);
    for (const row of rows) byTask.set(row.id, row);
  }
  return byTask;
}

// The form stores loanType separately from loanProgram (purpose). Also accept
// legacy spellings used by pipeline backfills, without returning free text.
function typeLabel(raw: string | null) {
  switch (raw?.toLowerCase().replace(/[^a-z0-9]/g, '')) {
    case 'conventional': case 'conv': return 'Conventional';
    case 'fha': case 'fhastreamline': return 'FHA';
    case 'va': case 'vacashout': case 'vairrrl': case 'irrrl': return 'VA';
    case 'usda': case 'usdard': case 'ruraldevelopment': return 'USDA';
    case 'heloc': case 'homeequitylineofcredit': return 'HELOC';
    case 'heloan': case 'homeequityloan': return 'HELOAN';
    case 'nonqm': case 'cashoutnonqm': return 'Non-QM';
    case 'reverse': case 'reversemortgage': case 'hecm': return 'Reverse';
    case undefined: case '': case 'na': case 'unknown': case 'unspecified': return null;
    default: return 'Other';
  }
}

function loanType(rows: Evidence[]) {
  const submitted = new Set<string>();
  for (const row of rows) {
    const current = typeLabel(row.pipelineType);
    if (current) return current;
    const request = typeLabel(row.submittedType);
    if (request) submitted.add(request);
  }
  return submitted.size === 1 ? [...submitted][0] : 'Unspecified';
}

const pacific = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', month: '2-digit', day: '2-digit', year: 'numeric',
});

// Blank requests contribute no vote. Count a loan only once and never
// infer a specific purpose from a generic refinance or conflicting requests.
function taskPurpose(rows: Evidence[]) {
  let purpose: string | null = null;
  for (const row of rows) {
    const label = programLabel(row.submittedProgram);
    if (label === 'Unspecified') continue;
    if (label === 'Other' || (purpose && purpose !== label)) return null;
    purpose = label;
  }
  return purpose;
}

function purposeExample(rows: Evidence[], type: string, purpose: string | null) {
  const owned = rows.filter(row => row.createdAt && row.initials && row.ending);
  const { initials, ending } = owned[0] ?? {};
  if (!initials || !/^[A-Z]{1,2}$/.test(initials) || !ending || !/^\d{4}$/.test(ending)) return null;
  const first = Math.min(...owned.map(row => row.createdAt!.getTime()));
  return { first, example: { initials, ending, date: pacific.format(first), purpose, type } };
}

function ranked(counts: Map<string, number>): LoanGroup[] {
  return Array.from(counts, ([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

function summarize(loans: SummaryRow[], byTask: Map<string, Evidence> | null, officer: boolean): TaskLoanSummary {
  let openLoans = 0;
  let loansWithAmount = 0;
  let totalCents = 0;
  let purposesFromTasks = 0;
  const programs = new Map<string, number>();
  const types = new Map<string, number>();
  const examples: { first: number; example: PurposeExample }[] = [];
  const amounts = bands.map(({ label }) => ({ label, count: 0 }));

  for (const loan of loans) {
    if (loan._count.tasks > 0) openLoans++;
    let label = programLabel(loan.program);
    if (byTask) {
      const rows = loan.tasks.map(task => byTask.get(task.id)).filter((row): row is Evidence => !!row);
      const type = loanType(rows);
      types.set(type, (types.get(type) ?? 0) + 1);
      if (label === 'Unspecified' && rows.length === loan.tasks.length) {
        const purpose = taskPurpose(rows);
        if (purpose) {
          label = purpose;
          purposesFromTasks++;
        }
        if (officer) {
          const match = purposeExample(rows, type, purpose);
          if (match) examples.push(match);
        }
      }
    }
    programs.set(label, (programs.get(label) ?? 0) + 1);

    const amount = Number(loan.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    loansWithAmount++;
    totalCents += Math.round(amount * 100);
    amounts[bands.findIndex(band => amount < band.upper)].count++;
  }

  examples.sort((a, b) => a.first - b.first || a.example.ending.localeCompare(b.example.ending));
  const sample = examples.length <= 6 ? examples : [...examples.slice(0, 3), ...examples.slice(-3)];
  return {
    totalLoans: loans.length,
    openLoans,
    completedLoans: loans.length - openLoans,
    totalVolume: loansWithAmount ? totalCents / 100 : null,
    averageAmount: loansWithAmount ? Math.round(totalCents / loansWithAmount) / 100 : null,
    loansWithAmount,
    programs: ranked(programs),
    purposesFromTasks: byTask ? purposesFromTasks : null,
    types: ranked(types),
    ...(sample.length ? { purposeExamples: sample.map(row => row.example) } : {}),
    amounts,
  };
}

/** TasksPage supplies the authenticated user and active role. */
export async function getTaskLoanSummary(role: UserRole, userId: string): Promise<TaskLoanSummary | null> {
  try {
    const scopes = await requestScopes(role, userId);
    if (!scopes) return null;

    // Each loan contributes once, regardless of desk or pagination.
    const loans = await prisma.loan.findMany({
      where: { tasks: { some: scopes.all } },
      select: {
        amount: true,
        program: true,
        tasks: { where: scopes.all, select: { id: true } },
        _count: { select: { tasks: { where: scopes.open } } },
      },
    });
    const officer = role === UserRole.LOAN_OFFICER;
    // If any batch fails, keep the original report with no partial breakdown.
    const byTask = await readEvidence(loans, officer ? userId : null).catch(() => null);
    return summarize(loans, byTask, officer);
  } catch {
    // Optional report. A query failure must never disable task queues or
    // imply that the user has no loans.
    return null;
  }
}
