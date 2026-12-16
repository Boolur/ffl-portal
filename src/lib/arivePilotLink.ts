import type { Prisma } from '@prisma/client';
import type { PilotAriveCandidate } from './arivePilotCandidate';

type Candidate = Extract<PilotAriveCandidate, {matched: true}>;
type Pin = { ariveLoanId: string; ariveGuid: string | null; enrollmentStatus: string };

export function pilotLinkIssue(reason: Extract<PilotAriveCandidate, {matched: false}>['reason']) {
  switch (reason) {
    case 'AMBIGUOUS': return 'More than one Arive file could match. Verify the exact Arive number.';
    case 'INCOMPLETE': return 'Arive returned incomplete search results. Verify the exact Arive number.';
    case 'NO_APPLICANT': return 'Arive returned possible files, but none had the exact applicant name. Verify the legal name and loan number.';
    case 'NO_MATCH': return 'No matching file was found through the branch connection. Check the number and branch access.';
    case 'INVALID_NUMBER': return 'Enter a valid numeric Arive loan number.';
    case 'IDENTITY': return 'The permanent file ID, borrower, or assigned originator did not match.';
    case 'CORROBORATION': return 'The contact details, property, or loan amount could not confirm the match.';
  }
}

// Call under the same advisory lock as Pilot publication. A corrected number
// cannot claim someone else's Standard loan, Pilot link, or historical sync.
export async function availablePilotLink(
  db: Pick<Prisma.TransactionClient, 'loan' | 'pilotAriveProjection' | 'arivePipelineSync' | 'arivePracticeLoan'>,
  pipelineId: string,
  loanId: string,
  proposed: Candidate,
  existing: Pin | null,
  canonical: Pin | null,
) {
  const { ariveLoanId, ariveGuid } = proposed;
  if ([existing, canonical].some(pin => pin && (pin.ariveGuid || pin.enrollmentStatus === 'VERIFIED') &&
    (ariveLoanId !== pin.ariveLoanId || ariveGuid !== pin.ariveGuid))) return false;

  const key = { OR: [{ ariveLoanId }, { ariveGuid }] };
  const other = { ...key, pipelineId: { not: pipelineId } };
  return !(await db.loan.count({ where: { loanNumber: ariveLoanId, id: { not: loanId } } }) ||
    await db.pilotAriveProjection.count({ where: other }) ||
    await db.arivePipelineSync.count({ where: other }) ||
    await db.arivePracticeLoan.count({ where: key }));
}
