import { describe, expect, it, vi } from 'vitest';
import { findPilotAriveCandidate, verifyPilotAriveCandidate } from './arivePilotCandidate';
import type { AriveOneTimeLoan } from './ariveOneTimeReconciliation';

const loan: AriveOneTimeLoan = {
  id: 'synthetic', loanNumber: '831002', borrowerName: 'Sample Example', borrowerFirstName: 'Sample', borrowerLastName: 'Example',
  borrowerEmail: 'Sample+pilot@example.test', borrowerPhone: '+1 (202) 555-0102', amount: '240000.00', program: null,
  propertyAddress: '1 Demo St., Apt 2, Example City, CA 90000', loanOfficer: { email: 'originator@example.test' }, secondaryLoanOfficer: null,
};
const applicant = {
  firstName: 'Sample', lastName: 'Example', applicantType: 'Borrower', emailAddressText: 'sample+pilot@example.test',
  mobilePhone10digit: '2025550102',
};
const address = { addressLineText: '1 Demo Street', addressUnitIdentifier: '#2', city: 'Example City', state: 'CA', postalCode: '90000-9999' };
const details = {
  sysGUID: 'synthetic-guid', ariveLoanId: 831001, loanOriginatorEmail: 'originator@example.test',
  loanBorrowers: [applicant], subjectProperty: address, baseLoanAmount: 240000,
};
const number = String(details.ariveLoanId);
const target = { ...loan, loanNumber: number };
const alternate = { ...details, sysGUID: 'other-guid', ariveLoanId: 831003 };
const accepted = { matched: true, ariveLoanId: number, ariveGuid: details.sysGUID, verifiedOriginatorEmail: details.loanOriginatorEmail };
const page = (...rows: unknown[]) => ({ count: rows.length, rows });
const reader = (mock: Record<string, unknown> = {}) => vi.fn(async (path: string): Promise<unknown> => {
  if (path === '/loans/' + details.sysGUID) return mock.detail ?? details;
  if (path === '/loans/previous-guid') return mock.previousDetail;
  const params = new URL(path, 'https://example.test').searchParams;
  if (params.get('searchField') === 'DISPLAY_ID') {
    return params.get('searchValue') === number ? mock.exact ?? page(details) : mock.previous ?? page();
  }
  return mock[params.get('searchField') ?? ''] ?? page(details);
});

describe('Pilot-only candidate discovery', () => {
  it('joins the same candidate across encoded contact searches and checks number + permanent ID', async () => {
    const read = reader();
    const result = await findPilotAriveCandidate(loan, read);
    expect(result).toEqual(accepted);
    expect(read.mock.calls.map(([path]) => path)).toEqual([
      '/loans?searchField=DISPLAY_ID&searchValue=831002&limit=100&offset=0',
      '/loans?searchField=BORROWER_EMAIL&searchValue=sample%2Bpilot%40example.test&limit=100&offset=0',
      '/loans?searchField=BORROWER_PHONE_NUMBER&searchValue=2025550102&limit=100&offset=0',
      '/loans?searchField=BORROWER_NAME&searchValue=Sample%20Example&limit=100&offset=0',
      '/loans?searchField=LENDER_LOAN_ID&searchValue=831002&limit=100&offset=0',
      '/loans?searchField=DISPLAY_ID&searchValue=831001&limit=100&offset=0',
      '/loans/synthetic-guid',
    ]);
    expect(loan.loanNumber).toBe('831002');
  });

  it('can discover a lender reference but still requires exact Arive confirmation and applicant evidence', async () => {
    const empty = { BORROWER_EMAIL: page(), BORROWER_PHONE_NUMBER: page(), BORROWER_NAME: page() };
    expect(await findPilotAriveCandidate(loan, reader({ ...empty, LENDER_LOAN_ID: page(details) }))).toEqual(accepted);
    expect(await findPilotAriveCandidate(loan, reader({ ...empty, LENDER_LOAN_ID: page() }))).toEqual({ matched: false, reason: 'NO_MATCH' });
    expect(await findPilotAriveCandidate(loan, reader({ ...empty, LENDER_LOAN_ID: page({ ...details,
      loanBorrowers: [{ ...applicant, lastName: 'Different' }] }) }))).toEqual({ matched: false, reason: 'NO_APPLICANT' });
  });

  it('can find a loan missing a number and ignore unrelated applicants in a name search', async () => {
    const unrelated = { ...alternate, loanBorrowers: [{ ...applicant, firstName: 'Different' }] };
    const read = reader({ BORROWER_NAME: page(unrelated), BORROWER_EMAIL: page() });
    expect(await findPilotAriveCandidate({ ...loan, loanNumber: '' }, read)).toEqual(accepted);
  });

  it('does not guess a number when a requested or existing exact match fails verification', async () => {
    const read = reader({ previous: page(details) });
    expect(await findPilotAriveCandidate(loan, read, loan.loanNumber)).toEqual({ matched: false, reason: 'NO_MATCH' });
    expect(read).toHaveBeenCalledTimes(1);
    const conflict = reader({ detail: { ...details, ariveLoanId: alternate.ariveLoanId } });
    expect(await findPilotAriveCandidate(target, conflict)).toEqual({ matched: false, reason: 'IDENTITY' });
    expect(conflict).toHaveBeenCalledTimes(2);
  });

  it('discovers a correction when the unpinned portal number belongs to a different applicant, but never for an explicit lookup', async () => {
    const other = { ...details, sysGUID: 'previous-guid', ariveLoanId: Number(loan.loanNumber),
      loanBorrowers: [{ applicantType: 'Borrower', firstName: 'Unrelated', lastName: 'Applicant' }] };
    const read = reader({ previous: page(other), previousDetail: other });
    expect(await findPilotAriveCandidate(loan, read)).toEqual(accepted);
    expect(await findPilotAriveCandidate(loan, read, loan.loanNumber)).toEqual({ matched: false, reason: 'IDENTITY' });
    for (const previousDetail of [details, { ...other, loanBorrowers: [] },
      { ...other, loanBorrowers: [{ ...other.loanBorrowers[0], emailAddressText: applicant.emailAddressText }] }]) {
      expect(await findPilotAriveCandidate(loan, reader({ previous: page(other), previousDetail }))).toEqual({ matched: false, reason: 'IDENTITY' });
    }
  });

  it('uses only the selected number for an admin correction, validating summary and detail originator roles', async () => {
    const summary = { ...details, loanOriginatorEmail: 'other@example.test' };
    const source = { ...summary, loanTeam: [{ loanRole: 'Originator', emailAddressText: loan.loanOfficer.email }] };
    const read = reader({ exact: page(summary), detail: source });
    expect(await findPilotAriveCandidate(loan, read, number)).toEqual(accepted);
    expect(read).toHaveBeenCalledTimes(2);
    expect((await findPilotAriveCandidate(loan, reader({ exact: page({ ...summary, loanTeam: [] }), detail: source }), number)).matched).toBe(false);
    expect((await findPilotAriveCandidate(loan, reader({ exact: page(summary), detail: { ...source, loanTeam: [
      { loanRole: 'Processor', emailAddressText: loan.loanOfficer.email },
    ] } }), number)).matched).toBe(false);
  });

  it('rejects malformed input without searching', async () => {
    const read = reader();
    for (const value of ['', '1234&searchValue=1', '1.5', 'ABC', '0', '1234567890123456']) {
      expect(await findPilotAriveCandidate(loan, read, value)).toEqual({ matched: false, reason: 'INVALID_NUMBER' });
    }
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    { BORROWER_PHONE_NUMBER: page(alternate) },
    { BORROWER_EMAIL: page(details, details) },
    { BORROWER_EMAIL: page({ ...details, sysGUID: 'other-guid' }) },
    { BORROWER_NAME: page({ ...details, ariveLoanId: alternate.ariveLoanId }) },
    { exact: page(details, details) },
  ])('holds duplicate or competing candidates', async (patch) => {
    expect(await findPilotAriveCandidate(loan, reader(patch))).toEqual({ matched: false, reason: 'AMBIGUOUS' });
  });

  it.each([
    { BORROWER_EMAIL: { rows: [details] } },
    { BORROWER_NAME: { count: 2, rows: [details] } },
    { exact: page({ ...details, sysGUID: '../injected' }) },
    { exact: page({ ...details, ariveLoanId: [number] }) },
    { BORROWER_PHONE_NUMBER: page({ ...details, loanBorrowers: [] }) },
    { BORROWER_NAME: page(...Array(100).fill(details)) },
    { previous: { count: 1, rows: null } },
  ])('refuses incomplete, malformed and truncated responses', async (patch) => {
    expect(await findPilotAriveCandidate(loan, reader(patch))).toEqual({ matched: false, reason: 'INCOMPLETE' });
  });

  it.each([
    { exact: page({ ...details, sysGUID: 'different' }) },
    { BORROWER_EMAIL: page({ ...details, orgUnitId: 1 }), detail: { ...details, orgUnitId: 2 } },
    { exact: page({ ...details, loanOriginatorEmail: 'other@example.test' }) },
    { BORROWER_NAME: page({ ...details, loanBorrowers: [{ ...applicant, firstName: 'Other' }] }) },
    { BORROWER_NAME: page({ ...details, loanBorrowers: [{ ...applicant, emailAddressText: 'other@example.test' }] }) },
    { BORROWER_EMAIL: page({ ...details, subjectProperty: { ...address, addressUnitIdentifier: '#3' } }) },
    { BORROWER_PHONE_NUMBER: page({ ...details, baseLoanAmount: 249999 }) },
  ])('does not override contradictory list and detail evidence', async (patch) => {
    expect((await findPilotAriveCandidate(loan, reader(patch))).matched).toBe(false);
  });

  it('propagates transport cooldowns without falling back to partial matches', async () => {
    const error = new Error('Shared cooldown');
    const read = reader().mockResolvedValueOnce(page()).mockResolvedValueOnce(page(details)).mockRejectedValueOnce(error);
    await expect(findPilotAriveCandidate(loan, read)).rejects.toBe(error);
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe('Pilot worker evidence verification', () => {
  it('requires both exact contacts and a positive exact amount if BISU has no property', () => {
    const missing = { ...target, propertyAddress: null };
    const verify = (patch: Partial<AriveOneTimeLoan>) => verifyPilotAriveCandidate({ ...missing, ...patch }, details, details.sysGUID);
    expect(verify({})).toEqual(accepted);
    expect(verifyPilotAriveCandidate({ ...missing, borrowerPhone: null }, { ...details, subjectProperty: null }, details.sysGUID).matched).toBe(false);
    for (const patch of [{ borrowerPhone: null }, { borrowerEmail: null }, { amount: 249999 }, { borrowerPhone: '0000000000' }]) {
      expect(verify(patch)).toEqual({ matched: false, reason: 'CORROBORATION' });
    }
  });

  it('accepts later amount revisions only for an already confirmed GUID, full property and both contacts', () => {
    const revised = { ...details, baseLoanAmount: 200000 };
    const recheck = { previouslyVerified: true };
    expect(verifyPilotAriveCandidate(target, revised, details.sysGUID).matched).toBe(false);
    expect(verifyPilotAriveCandidate(target, revised, details.sysGUID, recheck)).toEqual(accepted);
    expect(verifyPilotAriveCandidate(target, revised, 'other', recheck).matched).toBe(false);
    for (const patch of [{ propertyAddress: null }, { borrowerEmail: null }, { borrowerPhone: null }]) {
      expect(verifyPilotAriveCandidate({ ...target, ...patch }, revised, details.sysGUID, recheck).matched).toBe(false);
    }
  });

  it('accepts an explicit number without contacts only on full property + exact amount, never a blind name lookup', async () => {
    const missing = { ...loan, borrowerPhone: null, borrowerEmail: null };
    expect(await findPilotAriveCandidate(missing, reader(), number)).toEqual(accepted);
    expect(await findPilotAriveCandidate(missing, reader())).toEqual({ matched: false, reason: 'CORROBORATION' });
    expect(await findPilotAriveCandidate({ ...missing, loanNumber: number }, reader())).toEqual({ matched: false, reason: 'CORROBORATION' });
    const tbd = { ...details, subjectProperty: { ...address, addressLineText: 'TBD' } };
    expect(verifyPilotAriveCandidate({ ...missing, loanNumber: number, propertyAddress: 'TBD #2, Example City, CA 90000' }, tbd, details.sysGUID).matched).toBe(false);
    for (const patch of [{ propertyAddress: null }, { amount: 239999 }, { borrowerEmail: 'unknown@example.test' }]) {
      expect((await findPilotAriveCandidate({ ...missing, ...patch }, reader(), number)).matched).toBe(false);
    }
  });

  it('uses a single matching applicant and never borrows contacts from another applicant', () => {
    const coApplicant = { ...applicant, firstName: 'Other', applicantType: 'CoBorrower' };
    const source = { ...details, loanBorrowers: [{ ...applicant, mobilePhone10digit: '' }, coApplicant] };
    expect(verifyPilotAriveCandidate({ ...target, propertyAddress: null }, source, details.sysGUID).matched).toBe(false);
    expect(verifyPilotAriveCandidate(target, source, details.sysGUID)).toEqual(accepted);
    expect(verifyPilotAriveCandidate(target, { ...details, loanBorrowers: [applicant, applicant] }, details.sysGUID).matched).toBe(false);
  });

  it('fails closed on conflicts or a changed permanent file ID without returning private evidence', () => {
    for (const patch of [
      { sysGUID: 'other' }, { ariveLoanId: 831002 }, { loanOriginatorEmail: 'other@example.test' },
      { loanBorrowers: [{ ...applicant, applicantType: 'NonBorrower' }] },
      { loanBorrowers: [{ ...applicant, firstName: 'Different' }] },
      { loanBorrowers: [{ ...applicant, emailAddressText: 'other@example.test' }] },
      { loanBorrowers: [{ ...applicant, mobilePhone10digit: '2025550111' }] },
      { subjectProperty: { ...address, addressUnitIdentifier: '#8' } }, { subjectTBDIndicator: true },
      { subjectProperty: { ...address, postalCode: null } }, { baseLoanAmount: 150000 },
    ]) {
      const result = verifyPilotAriveCandidate(target, { ...details, ...patch }, details.sysGUID);
      expect(result).toEqual({ matched: false, reason: expect.any(String) });
    }
    expect(verifyPilotAriveCandidate(target, details, '').matched).toBe(false);
  });
});
