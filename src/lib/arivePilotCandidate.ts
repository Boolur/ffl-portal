import { projectAriveApplicationSnapshot } from './ariveApplicationSnapshot';
import { inspectAriveLoanIdentity, isAriveBorrowerApplicant, normalizeAriveIdentity, withAriveDetailTeamEvidence } from './ariveIdentity';
import type { AriveOneTimeLoan } from './ariveOneTimeReconciliation';
import { pilotAddressKey, pilotContactEvidence } from './arivePilotBorrowerMatch';
import { jsonRecord } from './ariveSyncState';
import { normalizeProcessingProperty } from './processingBorrowerDetails';

type Read = (path: string) => Promise<unknown>;
type Row = Record<string, unknown>;
type SearchField = 'DISPLAY_ID' | 'LENDER_LOAN_ID' | 'BORROWER_NAME' | 'BORROWER_PHONE_NUMBER' | 'BORROWER_EMAIL';
type Hold = 'NO_MATCH' | 'NO_APPLICANT' | 'AMBIGUOUS' | 'INCOMPLETE' | 'IDENTITY' | 'CORROBORATION' | 'INVALID_NUMBER';
export type PilotAriveCandidate =
  | { matched: true; ariveLoanId: string; ariveGuid: string; verifiedOriginatorEmail: string }
  | { matched: false; reason: Hold };

const hold = (reason: Hold) => ({ matched: false as const, reason });
const validNumber = /^[1-9]\d{0,14}$/;
const validGuid = /^[a-zA-Z0-9-]{1,100}$/;

function applicants(loan: AriveOneTimeLoan, data: Row) {
  const first = normalizeAriveIdentity(loan.borrowerFirstName);
  const last = normalizeAriveIdentity(loan.borrowerLastName);
  if (!first || !last || !Array.isArray(data.loanBorrowers)) return [];
  return data.loanBorrowers.map(jsonRecord).filter(row => isAriveBorrowerApplicant(row.applicantType)
    && normalizeAriveIdentity(row.firstName) === first && normalizeAriveIdentity(row.lastName) === last);
}

function propertyKey(data: Row) {
  const property = jsonRecord(data.subjectProperty);
  const parsed = normalizeProcessingProperty({
    street: property.addressLineText, unit: property.addressUnitIdentifier,
    city: property.city, state: property.state, zip: property.postalCode,
  });
  if (!parsed.success || /^(tbd|unknown|not provided|n\/a)$/i.test(parsed.street) || parsed.zip.startsWith('00000')) return null;
  return pilotAddressKey(parsed.address);
}

// Re-run against the complete file on each worker read. A stored override cannot
// substitute for continuing agreement between BISU and this permanent file ID.
export function verifyPilotAriveCandidate(loan: AriveOneTimeLoan, details: unknown, expectedGuid: string,
  options?: { previouslyVerified: boolean }): PilotAriveCandidate {
  if (!validNumber.test(loan.loanNumber)) return hold('INVALID_NUMBER');
  if (!expectedGuid || !validGuid.test(expectedGuid)) return hold('IDENTITY');
  const data = jsonRecord(details);
  const identity = inspectAriveLoanIdentity(data, loan, { ariveGuid: expectedGuid });
  const named = applicants(loan, data);
  if (identity.issues.length || !identity.originatorEmail || !named.length
    || (typeof data.ariveLoanId !== 'string' && typeof data.ariveLoanId !== 'number')) return hold('IDENTITY');
  if (named.length !== 1) return hold('AMBIGUOUS');

  // The named applicant must supply all contact evidence. Never combine the
  // primary's email with a co-borrower's phone, or ignore a contradictory field.
  const { emailMatches, phoneMatches } = pilotContactEvidence(loan, named[0]);
  if (emailMatches === false || phoneMatches === false) return hold('CORROBORATION');
  const amount = Number(loan.amount);
  const base = projectAriveApplicationSnapshot(data).loan.baseLoanAmount;
  const sameAmount = amount > 0 && amount === base;
  // A later loan amount revision does not invalidate the same permanent file
  // when the property and both independent contact methods still match.
  const allowAmountRevision = options?.previouslyVerified && loan.propertyAddress?.trim() && emailMatches && phoneMatches;
  if (data.baseLoanAmount != null && !sameAmount && !allowAmountRevision) return hold('CORROBORATION');

  if (loan.propertyAddress?.trim()) {
    if ((data.subjectTBDIndicator != null && data.subjectTBDIndicator !== false)
      || pilotAddressKey(loan.propertyAddress) !== propertyKey(data)) return hold('CORROBORATION');
    // Explicit admin lookup can also verify a file without contacts by exact
    // primary identity, complete property and positive loan amount.
    if (!emailMatches && !phoneMatches && (!sameAmount || named[0].applicantType !== 'Borrower'
      || loan.borrowerEmail?.trim() || loan.borrowerPhone?.trim())) return hold('CORROBORATION');
  } else if (!emailMatches || !phoneMatches || !sameAmount) return hold('CORROBORATION');

  return { matched: true, ariveLoanId: loan.loanNumber, ariveGuid: expectedGuid, verifiedOriginatorEmail: identity.originatorEmail };
}

async function search(read: Read, field: SearchField, value: string) {
  const data = jsonRecord(await read('/loans?searchField=' + field + '&searchValue=' + encodeURIComponent(value) + '&limit=100&offset=0'));
  if (!Array.isArray(data.rows) || data.rows.length >= 100 || data.count !== data.rows.length) return hold('INCOMPLETE');
  const rows = data.rows.map(jsonRecord);
  const numbers = new Set<string>();
  const guids = new Set<string>();
  for (const row of rows) {
    const number = String(row.ariveLoanId);
    const guid = row.sysGUID;
    if ((typeof row.ariveLoanId !== 'string' && typeof row.ariveLoanId !== 'number')
      || !validNumber.test(number) || typeof guid !== 'string' || !validGuid.test(guid)) return hold('INCOMPLETE');
    if (numbers.has(number) || guids.has(guid)) return hold('AMBIGUOUS');
    numbers.add(number);
    guids.add(guid);
  }
  return { rows };
}

async function confirm(loan: AriveOneTimeLoan, read: Read, summaries: Row[]): Promise<PilotAriveCandidate> {
  const guid = String(summaries[0].sysGUID);
  const details = jsonRecord(await read('/loans/' + encodeURIComponent(guid)));
  const result = verifyPilotAriveCandidate(loan, details, guid);
  if (!result.matched) return result;
  const applicant = applicants(loan, details)[0];
  for (const summary of summaries) {
    const proof = withAriveDetailTeamEvidence(summary, details);
    const check = inspectAriveLoanIdentity(proof, loan, { ariveGuid: guid, verifiedOriginatorEmail: result.verifiedOriginatorEmail });
    const named = applicants(loan, summary);
    if (check.issues.length || named.length !== 1 || named[0].applicantType !== applicant.applicantType
      || normalizeAriveIdentity(summary.loanOriginatorEmail) !== normalizeAriveIdentity(details.loanOriginatorEmail)
      || (summary.orgUnitId != null && details.orgUnitId != null && String(summary.orgUnitId) !== String(details.orgUnitId))) return hold('IDENTITY');
    const contacts = pilotContactEvidence(loan, named[0]);
    if (contacts.emailMatches === false || contacts.phoneMatches === false
      || (summary.baseLoanAmount != null && projectAriveApplicationSnapshot(summary).loan.baseLoanAmount !== Number(loan.amount))
      || (summary.subjectProperty != null && propertyKey(summary) !== propertyKey(details))) return hold('CORROBORATION');
  }
  return result;
}

// A mistyped number may belong to a completely different applicant. Only
// attempt discovery if the old summary and detail actually agree about that.
// A shared contact or any partial/inconsistent response requires review.
function otherApplicant(loan: AriveOneTimeLoan, data: Row) {
  if (!Array.isArray(data.loanBorrowers) || applicants(loan, data).length) return null;
  const people = data.loanBorrowers.map(jsonRecord).filter(person => isAriveBorrowerApplicant(person.applicantType));
  if (!people.some(person => person.applicantType === 'Borrower')) return null;
  const names: string[] = [];
  for (const person of people) {
    const first = normalizeAriveIdentity(person.firstName);
    const last = normalizeAriveIdentity(person.lastName);
    const contact = pilotContactEvidence(loan, person);
    if (!first || !last || contact.emailMatches || contact.phoneMatches) return null;
    names.push(JSON.stringify([person.applicantType, first, last]));
  }
  return JSON.stringify(names.sort());
}

/**
 * Pass the authorized, GET-only Pilot transport. No search values, paths or
 * raw responses go into diagnostics. The caller owns the revision, saved GUID,
 * duplicate portal link and practice-file checks before saving any result.
 * An explicit number can never silently resolve to a different loan.
 */
export async function findPilotAriveCandidate(loan: AriveOneTimeLoan, read: Read, requestedNumber?: string): Promise<PilotAriveCandidate> {
  const explicit = requestedNumber !== undefined;
  const number = explicit ? requestedNumber : loan.loanNumber;
  const { email, phone } = pilotContactEvidence(loan, {});
  if (!explicit && !email && !phone) return hold('CORROBORATION');
  let otherGuid: string | undefined;
  if (validNumber.test(number)) {
    const exact = await search(read, 'DISPLAY_ID', number);
    if ('reason' in exact) return exact;
    const rows = exact.rows.filter(row => String(row.ariveLoanId) === number);
    if (rows.length) {
      if (explicit || applicants(loan, rows[0]).length) return confirm({ ...loan, loanNumber: number }, read, rows);
      const other = otherApplicant(loan, rows[0]);
      if (!other) return hold('IDENTITY');
      otherGuid = String(rows[0].sysGUID);
      const detail = jsonRecord(await read('/loans/' + encodeURIComponent(otherGuid)));
      if (detail.sysGUID !== otherGuid || String(detail.ariveLoanId) !== number
        || otherApplicant(loan, detail) !== other) return hold('IDENTITY');
    } else if (explicit) return hold('NO_MATCH');
  } else if (explicit) return hold('INVALID_NUMBER');

  const first = loan.borrowerFirstName?.trim();
  const last = loan.borrowerLastName?.trim();
  if (!first || !last) return hold('CORROBORATION');

  const queries: [SearchField, string][] = [
    ['BORROWER_EMAIL', email], ['BORROWER_PHONE_NUMBER', phone], ['BORROWER_NAME', first + ' ' + last],
  ];
  // A portal user may have supplied the lender's reference instead of
  // Arive's display number. This is discovery only, never a substitute for
  // the exact number and full borrower verification below.
  if (/^[a-zA-Z0-9-]{5,30}$/.test(number) && /\d/.test(number)) queries.push(['LENDER_LOAN_ID', number]);
  const byNumber = new Map<string, Row[]>();
  const byGuid = new Map<string, string>();
  for (const [field, value] of queries) {
    if (!value) continue;
    const found = await search(read, field, value);
    if ('reason' in found) return found;
    for (const row of found.rows) {
      if (!Array.isArray(row.loanBorrowers) || !row.loanBorrowers.length) return hold('INCOMPLETE');
      const id = String(row.ariveLoanId);
      const guid = String(row.sysGUID);
      const prior = byNumber.get(id);
      if ((prior && prior[0].sysGUID !== guid) || (byGuid.has(guid) && byGuid.get(guid) !== id)) return hold('AMBIGUOUS');
      byNumber.set(id, [...(prior ?? []), row]);
      byGuid.set(guid, id);
    }
  }
  const candidates = [...byNumber].filter(([, rows]) => rows.some(row => applicants(loan, row).length > 0));
  if (!candidates.length) return hold(byNumber.size ? 'NO_APPLICANT' : 'NO_MATCH');
  if (candidates.length !== 1) return hold('AMBIGUOUS');
  const [id, summaries] = candidates[0];
  if (id === number || summaries[0].sysGUID === otherGuid) return hold('IDENTITY');
  const exact = await search(read, 'DISPLAY_ID', id);
  if ('reason' in exact) return exact;
  const row = exact.rows.find(entry => String(entry.ariveLoanId) === id);
  if (!row || row.sysGUID !== summaries[0].sysGUID) return hold('IDENTITY');
  return confirm({ ...loan, loanNumber: id }, read, [...summaries, row]);
}
