import { createHash } from 'node:crypto';
import type { AriveOneTimeLoan } from './ariveOneTimeReconciliation';
import { inspectAriveFileIdentity, normalizeAriveIdentity as norm } from './ariveIdentity';
import { pilotAddressKey, pilotContactEvidence } from './arivePilotBorrowerMatch';
import { corroboratedPilotIdentityHash } from './ariveLeadershipPilotIdentity';
import { normalizeProcessingProperty } from './processingBorrowerDetails';
import { jsonRecord } from './ariveSyncState';

// Private operations only. No browser action can create or approve these receipts.
// First pass records a fingerprint, never a snapshot. A separate approval must
// bind that fingerprint before the ordinary collector can publish anything.
type Predecessor = { pipelineId: string; loanId: string; archivedAt: string; version: number; projectionVersion: number };
type Scope = { pipelineId: string; revision: Date };
type Request = {
  version: 2; basis: 'PILOT_FILE_REVIEW'; state: 'REQUESTED' | 'PROPOSED' | 'APPROVED';
  number: string; ariveGuid: string | null; predecessor: Predecessor | null;
  source: string; requestedAt: string; reviewId: string;
  evidence?: ReturnType<typeof evidenceFor>['summary'];
  approvedAt?: string; approvedDigest?: string;
};
const digest = (items: unknown) => createHash('sha256').update(JSON.stringify(items)).digest('hex');
const validGuid = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9-]{1,100}$/.test(value);

export function fileReview(value: unknown) {
  const r = jsonRecord(value);
  return r.version === 2 && r.basis === 'PILOT_FILE_REVIEW' ? r as Request : null;
}

function sourceHash(loan: AriveOneTimeLoan, scope: Scope, number: string, prior: Predecessor | null) {
  return digest(['private-pilot-review-v2', scope.pipelineId, scope.revision.toISOString(),
    corroboratedPilotIdentityHash(loan), number, prior && [prior.pipelineId, prior.loanId, prior.archivedAt, prior.version, prior.projectionVersion]]);
}

export function requestFileReview(loan: AriveOneTimeLoan, scope: Scope, number: string, ariveGuid: string | null,
  predecessor: Predecessor | null, reviewId: string, now: Date): Request {
  return { version: 2, basis: 'PILOT_FILE_REVIEW', state: 'REQUESTED', number, ariveGuid, predecessor,
    source: sourceHash(loan, scope, number, predecessor), requestedAt: now.toISOString(), reviewId };
}

export function reviewInScope(r: Request, loan: AriveOneTimeLoan, scope: Scope) {
  return !!r.reviewId && /^[1-9]\d{0,14}$/.test(r.number) && (r.number === loan.loanNumber
    ? r.predecessor === null : !!r.predecessor && validGuid(r.ariveGuid)) &&
    r.source === sourceHash(loan, scope, r.number, r.predecessor);
}

function evidenceFor(loan: AriveOneTimeLoan, r: Request, details: unknown) {
  const d = jsonRecord(details);
  const primary = Array.isArray(d.loanBorrowers) ? d.loanBorrowers.map(jsonRecord).filter(b => b.applicantType === 'Borrower') : [];
  const b = primary.length === 1 ? primary[0] : {};
  const first = norm(b.firstName), last = norm(b.lastName);
  const property = jsonRecord(d.subjectProperty);
  const address = normalizeProcessingProperty({ street: property.addressLineText, unit: property.addressUnitIdentifier,
    city: property.city, state: property.state, zip: property.postalCode });
  const sameProperty = !!(address.success && loan.propertyAddress && pilotAddressKey(address.address) === pilotAddressKey(loan.propertyAddress)
    && (d.subjectTBDIndicator == null || d.subjectTBDIndicator === false));
  const originator = norm(d.loanOriginatorEmail);
  const branch = norm(d.orgUnitDisplayName);
  const file = inspectAriveFileIdentity(d, { ...loan, loanNumber: r.number }, { ariveGuid: r.ariveGuid });
  const contact = pilotContactEvidence(loan, b);
  const firstMatches = first === norm(loan.borrowerFirstName);
  const lastMatches = last === norm(loan.borrowerLastName);
  const phoneMatches = contact.phoneMatches;
  // A filename, similar name, officer or contact alone cannot establish a match.
  // A phone discrepancy requires an existing permanent pin plus a matching
  // originator. An officer exception requires both phones/emails and exact name.
  const eligible = !!(first && last && (firstMatches || lastMatches) && sameProperty && contact.emailMatches &&
    (phoneMatches || (r.ariveGuid && file.originatorEmail && !r.predecessor)) &&
    (file.originatorEmail || (phoneMatches && firstMatches && lastMatches && !r.predecessor)) &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(originator) && (branch || d.orgUnitId) &&
    file.guid && file.issues.every(issue => issue === 'ORIGINATOR'));
  const evidence = digest([r.source, r.reviewId, r.requestedAt, r.number, d.sysGUID, String(d.orgUnitId ?? ''), branch,
    originator, file.originatorEmail, first, norm(b.middleName), last, b.borrowerPairLoanAppSequence, b.applicantType,
    norm(b.emailAddressText), ...[b.mobilePhone10digit, b.homePhone, b.homePhone10digit, b.workPhone].map(norm),
    address.success ? pilotAddressKey(address.address) : null]);
  return {
    summary: { digest: evidence, eligible, sameProperty, emailMatches: contact.emailMatches, phoneMatches, firstMatches, lastMatches,
      primaryCount: primary.length, originatorMatches: !!file.originatorEmail, branchHash: digest([branch, String(d.orgUnitId ?? '')]),
      officerHash: digest(originator), firstHash: digest(first), lastHash: digest(last) },
    first, last, originator, file,
  };
}

export function proposeFileReview(r: Request, loan: AriveOneTimeLoan, scope: Scope, details: unknown, guid: string, now: Date): Request | null {
  const age = +now - Date.parse(r.requestedAt);
  if (r.state !== 'REQUESTED' || !reviewInScope(r, loan, scope) || !(age >= 0 && age < 24 * 3600_000) ||
      !validGuid(guid) || (r.ariveGuid && guid !== r.ariveGuid)) return null;
  const proof = evidenceFor(loan, r, details);
  if (proof.file.guid !== guid || proof.file.issues.some(issue => issue !== 'ORIGINATOR')) return null;
  return { ...r, state: 'PROPOSED', ariveGuid: guid, evidence: proof.summary };
}

// The returned identity is used only for the pure Pilot reconciliation plan.
// Standard access, assignment, ownership and all stored Loan fields stay intact.
export function reviewedSourceLoan(r: Request, loan: AriveOneTimeLoan, scope: Scope, details: unknown, guid: string) {
  if (!reviewInScope(r, loan, scope) || r.state !== 'APPROVED' || !r.approvedAt || !validGuid(guid) ||
      r.ariveGuid !== guid || !r.evidence?.eligible || r.approvedDigest !== r.evidence.digest) return null;
  const proof = evidenceFor(loan, r, details);
  if (!proof.summary.eligible || proof.summary.digest !== r.approvedDigest || proof.file.guid !== guid) return null;
  return { ...loan, loanNumber: r.number, borrowerFirstName: proof.first, borrowerLastName: proof.last,
    ...(proof.file.originatorEmail ? {} : { loanOfficer: { email: proof.originator }, secondaryLoanOfficer: null }) };
}
