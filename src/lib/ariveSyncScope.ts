import type { Prisma } from '@prisma/client';

export const ARIVE_ACTIVE_INTERVAL_MS = 60_000;
export const ARIVE_QUIET_INTERVAL_MS = 60 * 60_000;

export function ariveRolloutCohortWhere(now: Date): Prisma.ProcessingPipelineLoanWhereInput {
  return { archivedAt: null, OR: [
    { sheet: { in: ['PIPELINE', 'RESTRUCTURE'] } },
    { sheet: 'FUNDING', fundedAt: { gte: new Date(now.getTime() - 90 * 24 * 60 * 60_000) } },
    // Missing dates need an enrollment exception, not silent exclusion.
    { sheet: 'FUNDING', fundedAt: null },
  ] };
}

export const rolloutLoanSelect = {
  id: true, loanNumber: true, borrowerName: true, borrowerFirstName: true, borrowerLastName: true,
  loanOfficer: { select: { email: true } }, secondaryLoanOfficer: { select: { email: true } },
  payrollCompRequests: { where: { OR: [{ paidAt: { not: null } }, { status: { in: ['APPROVED', 'PAID'] } }, { fundedImportKey: { not: null } }] }, select: { id: true }, take: 1 },
} satisfies Prisma.LoanSelect;
