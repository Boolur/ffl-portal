import { ProcessingPipelineStatus, type Prisma, type ProcessingPipelineSheet, type UserRole } from '@prisma/client';
import { isAdmin } from './adminTiers';
import { buildLoanOfficerLoanWhere } from './loanOfficerVisibility';

/** Count loans once at their furthest active milestone, regardless of resubmissions or reporting period. */
export function dashboardPreProcessingFilters(actor: { id: string; role: UserRole }) {
  const own = actor.role === 'LOAN_OFFICER';
  if (!own && actor.role !== 'LOA' && actor.role !== 'MANAGER' && !isAdmin(actor.role)) return null;

  const active: Prisma.LoanWhereInput = {
    ...(own ? buildLoanOfficerLoanWhere(actor.id) : {}),
    stage: { not: 'CLOSED' },
    processingPipeline: null, // Including archived records: a former pipeline loan must not reappear as a +1.
    pendingStpDispositions: { none: { reopenedAt: null } },
    payrollCompRequests: { none: { status: 'PAID' } },
  };
  const sent: Prisma.TaskWhereInput = { kind: 'SUBMIT_DISCLOSURES', status: 'COMPLETED' };
  const submitted: Prisma.TaskWhereInput = { kind: { in: ['SUBMIT_PROCESSING', 'SUBMIT_QC'] } };
  return {
    plusOne: { ...active, tasks: { some: { kind: 'SUBMIT_PLUS_ONE' }, none: { OR: [sent, submitted] } } },
    disclosures: { ...active, tasks: { some: sent, none: submitted } },
    processing: { ...active, tasks: { some: { ...submitted, status: { not: 'COMPLETED' } } } },
  } satisfies Record<string, Prisma.LoanWhereInput>;
}

const pilotStages = new Map([
  ['APPLICATION_INTAKE', 'APPLICATION_INTAKE'],
  ['QUALIFICATION', 'QUALIFICATION'],
  ['PREAPPROVED', 'PREAPPROVED'],
  ['LOAN_SETUP', 'LOAN_SETUP'],
  ['DISCLOSURE_SENT', 'DISCLOSURE_SENT'],
  ['UNDERWRITING_SUBMITTED', 'SUBBED_TO_UW'],
  ['APPROVED_WITH_CONDITION', 'APPROVED_WITH_CONDITIONS'],
  ['RE_SUBMITTAL', 'RE_SUB'],
  ['CLEAR_TO_CLOSE', 'CTC'],
  ['DOCS_OUT', 'DOCS_OUT'],
  ['DOCS_SIGNED', 'DOCS_SIGNED'],
  ['SUSPENDED', 'SUSPENDED'],
  ['LOAN_FUNDED', 'FUNDED'],
  ['BROKER_CHECK_RECEIVED', 'FUNDED'],
  ['COMMISSION_PAID', 'FUNDED'],
]);
const portalStatuses = new Set<string>(Object.values(ProcessingPipelineStatus));

export function dashboardPipelineTotals() {
  const sheets = { PIPELINE: 0, RESTRUCTURE: 0, FUNDING: 0 };
  const counts: Record<string, number> = {
    SUBBED_TO_UW: 0, APPROVED_WITH_CONDITIONS: 0, RE_SUB: 0, CTC: 0, DOCS_OUT: 0, SUSPENDED: 0,
  };

  function add(sheet: ProcessingPipelineSheet, status: ProcessingPipelineStatus, quantity: number, sourceStage?: string | null) {
    // Preserve sheet badges exactly, even if a funded file has not yet moved to Fundings.
    sheets[sheet] += quantity;
    if (sheet !== 'PIPELINE' || status === 'FUNDED') return;
    const stage = pilotStages.get(sourceStage ?? '') ?? (portalStatuses.has(status) ? status : 'OTHER');
    if (stage !== 'FUNDED') counts[stage] = (counts[stage] ?? 0) + quantity;
  }
  return { counts, sheets, add };
}
