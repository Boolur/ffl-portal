import { createHash } from 'node:crypto';
import { normalizeAriveIdentity, type AriveLoanIdentity } from './ariveIdentity';

/** Invalidate saved data when a loan is reassigned, renumbered or replaced. */
export function pilotIdentityHash(loan: AriveLoanIdentity): string {
  const fields = [
    loan.id,
    loan.loanNumber,
    loan.borrowerName,
    loan.borrowerFirstName,
    loan.borrowerLastName,
    loan.loanOfficer.email,
    loan.secondaryLoanOfficer?.email,
  ];
  return createHash('sha256')
    .update(JSON.stringify(fields.map(normalizeAriveIdentity)))
    .digest('hex');
}

type CorroboratingFields = { amount?: unknown; propertyAddress?: string | null; borrowerPhone?: string | null; borrowerEmail?: string | null };
const middleNamePrefix = 'middle-name:v1:';
export const isMiddleNamePilotLink = (hash: string | null | undefined) => !!hash?.startsWith(middleNamePrefix);

/** A privately corroborated link also depends on the Standard facts used to prove it. */
export function corroboratedPilotIdentityHash(loan: AriveLoanIdentity & CorroboratingFields) {
  const fields = [pilotIdentityHash(loan), String(loan.amount ?? ''), loan.propertyAddress, loan.borrowerEmail, loan.borrowerPhone];
  return middleNamePrefix + createHash('sha256').update(JSON.stringify(fields.map(normalizeAriveIdentity))).digest('hex');
}

type PilotSource = AriveLoanIdentity & CorroboratingFields;
const correctionPrefix = 'corrected:v1:';
export const isCorrectedPilotLink = (hash?: string | null) => !!hash?.startsWith(correctionPrefix);

// Bind a Pilot-only correction to BOTH numbers and the provider's permanent ID.
// A Standard edit, another borrower, or a substituted GUID invalidates it.
export function correctedPilotIdentityHash(loan: PilotSource, number: string, guid: string) {
  return correctionPrefix + createHash('sha256')
    .update(JSON.stringify([corroboratedPilotIdentityHash(loan), number, guid])).digest('hex');
}

export function pilotLinkMatches(loan: PilotSource, link: { ariveLoanId: string; ariveGuid: string | null; identityHash: string | null }) {
  if (isCorrectedPilotLink(link.identityHash)) {
    return !!link.ariveGuid && /^\d{1,15}$/.test(link.ariveLoanId) &&
      link.identityHash === correctedPilotIdentityHash(loan, link.ariveLoanId, link.ariveGuid);
  }
  return link.ariveLoanId === loan.loanNumber && pilotIdentityMatches(loan, link.identityHash);
}

export function pilotIdentityMatches(loan: AriveLoanIdentity & CorroboratingFields, hash: string | null) {
  return hash === (isMiddleNamePilotLink(hash) ? corroboratedPilotIdentityHash(loan) : pilotIdentityHash(loan));
}
