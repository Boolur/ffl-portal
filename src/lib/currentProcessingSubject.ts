import type { Prisma } from '@prisma/client';
import { normalizeAriveIdentity, type AriveLoanIdentity } from './ariveIdentity';
import { ARIVE_SYNC_PILOT } from './ariveSyncTypes';
import { readSubmissionString, safeSubmissionObject } from './processingBorrowerDetails';

// Link metadata can veto a lookup. Never return or copy a Pilot snapshot into Standard.
const linkSelect = {
  ariveLoanId: true, ariveGuid: true, verifiedOriginatorEmail: true,
  enrollmentStatus: true, enrollmentIssue: true, everFunded: true,
} as const;
const officerSelect = { id: true, email: true } as const;
export const currentProcessingSubjectSelect = {
  sheet: true, pipelineStatus: true, archivedAt: true, fundedAt: true, propertyState: true,
  ariveSync: { select: { ...linkSelect, operatorPaused: true } },
  pilotArive: { select: { ...linkSelect, sheet: true, archivedAt: true, pipelineStatus: true } },
  loan: { select: {
    id: true, stage: true, loanNumber: true, propertyAddress: true,
    borrowerName: true, borrowerFirstName: true, borrowerLastName: true,
    loanOfficer: { select: officerSelect }, secondaryLoanOfficer: { select: officerSelect },
    payrollCompRequests: { where: { status: 'PAID' }, select: { id: true }, take: 1 },
  } },
  sourceTask: { select: { id: true, loanId: true, title: true, kind: true, submissionData: true } },
} satisfies Prisma.ProcessingPipelineLoanSelect;

export type CurrentProcessingRow = Prisma.ProcessingPipelineLoanGetPayload<{ select: typeof currentProcessingSubjectSelect }>;

export function isEligibleSubjectTask(loan: AriveLoanIdentity, task: { title: string; submissionData: unknown }): boolean {
  const data = safeSubmissionObject(task.submissionData);
  if (!/^[1-9]\d{5,8}$/.test(loan.loanNumber) || !loan.borrowerFirstName?.trim() || !loan.borrowerLastName?.trim() ||
      loan.id === ARIVE_SYNC_PILOT.loanId || loan.loanNumber === ARIVE_SYNC_PILOT.loanNumber ||
      data.leadershipPilotTest || /\b(test|testing|tester|synthetic\w*|bisupilot|practice|dummy|sample)\b/i.test(
        [loan.borrowerName, loan.borrowerFirstName, loan.borrowerLastName, task.title].join(' '))) return false;
  if (readSubmissionString(data, 'propertyAddress', 'subjectPropertyAddress', 'subjectProperty',
    'propertyStreet', 'propertyStreetAddress', 'property_address', 'subject_property_address')) return false;
  for (const key of ['arriveLoanNumber', 'ariveLoanNumber', 'arriveNumber', 'ariveNumber', 'loanNumber']) {
    const submitted = readSubmissionString(data, key);
    if (submitted && submitted !== loan.loanNumber) return false;
  }
  return true;
}

/** Requires a row already scoped to the authenticated caller. */
export function processingSubjectCandidate(row: CurrentProcessingRow | null) {
  if (!row || row.archivedAt || row.fundedAt || row.pipelineStatus === 'FUNDED' ||
      (row.sheet !== 'PIPELINE' && row.sheet !== 'RESTRUCTURE')) return null;
  const { loan, sourceTask: task, ariveSync: sync, pilotArive: pilot } = row;
  if (loan.stage === 'CLOSED' || loan.payrollCompRequests.length || loan.propertyAddress?.trim() ||
      task.loanId !== loan.id || !isEligibleSubjectTask(loan, task) ||
      (task.kind !== 'SUBMIT_PROCESSING' && task.kind !== 'SUBMIT_QC')) return null;

  if (sync?.operatorPaused || pilot?.archivedAt || pilot?.sheet === 'FUNDING' || pilot?.pipelineStatus === 'FUNDED') return null;
  const guids = new Set<string>();
  const originators = new Set<string>();
  for (const link of [sync, pilot]) {
    if (!link) continue;
    if (link.ariveLoanId !== loan.loanNumber || link.everFunded) return null;
    // A historical empty search is not an identity conflict. Any other hold remains in force.
    if (link.enrollmentStatus !== 'VERIFIED') {
      const noResult = link.enrollmentStatus === 'REVIEW' &&
        link.enrollmentIssue?.startsWith('Arive returned zero loans for this portal loan number using the saved branch connection.');
      if (link.ariveGuid || link.verifiedOriginatorEmail || (!noResult && link.enrollmentStatus !== 'PENDING')) return null;
    }
    if (link.ariveGuid) guids.add(link.ariveGuid);
    if (link.verifiedOriginatorEmail) originators.add(normalizeAriveIdentity(link.verifiedOriginatorEmail));
  }
  if (guids.size > 1 || originators.size > 1) return null;
  const [verifiedOriginatorEmail] = originators;
  if (verifiedOriginatorEmail && ![loan.loanOfficer, loan.secondaryLoanOfficer].some(
    officer => normalizeAriveIdentity(officer?.email) === verifiedOriginatorEmail)) return null;
  const state = row.propertyState?.trim().toUpperCase();
  const submittedState = readSubmissionString(safeSubmissionObject(task.submissionData), 'propertyState')?.toUpperCase();
  if (state && submittedState && state !== submittedState) return null;

  const { id, loanNumber, borrowerName, borrowerFirstName, borrowerLastName, loanOfficer, secondaryLoanOfficer } = loan;
  return {
    sourceTaskId: task.id,
    loan: { id, loanNumber, borrowerName, borrowerFirstName, borrowerLastName, loanOfficer, secondaryLoanOfficer },
    saved: { ariveGuid: [...guids][0] ?? null, verifiedOriginatorEmail: verifiedOriginatorEmail ?? null,
      propertyState: state || submittedState || null },
  };
}
