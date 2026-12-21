import { beforeEach, describe, expect, it, vi } from 'vitest';
import { lookupCurrentLoanSubject } from './currentLoanSubject';

const m = vi.hoisted(() => ({ read: vi.fn(), session: vi.fn(), budget: vi.fn(), practice: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('./ariveClient', () => ({ ariveReadOnlySession: m.session, AriveError: class extends Error {} }));
vi.mock('./ariveTransportPrisma', () => ({ isAriveBudgetReady: m.budget }));
vi.mock('./prisma', () => ({ prisma: { arivePracticeLoan: { findFirst: m.practice } } }));

const loan = {
  id: 'portal-1', loanNumber: '99999001', borrowerName: 'Alex Example', borrowerFirstName: 'Alex', borrowerLastName: 'Example',
  loanOfficer: { email: 'officer@example.test' }, secondaryLoanOfficer: null,
};
const summary = {
  ariveLoanId: 99999001, sysGUID: 'example-guid', loanOriginatorEmail: loan.loanOfficer.email,
  loanBorrowers: [{ applicantType: 'Borrower', firstName: 'Alex', lastName: 'EXAMPLE' }],
};
const property = { addressLineText: '100 Example Road', addressUnitIdentifier: '7B', city: 'Example', state: 'CA', postalCode: '900001234' };
const details = { ...summary, subjectProperty: property, subjectTBDIndicator: false, privateData: 'never expose this' };
const expected = '100 Example Road, Unit 7B, Example, CA 90000-1234';
const search = { count: 1, rows: [summary] };

beforeEach(() => {
  vi.resetAllMocks();
  m.budget.mockResolvedValue({ ready: true });
  m.practice.mockResolvedValue(null);
  m.session.mockResolvedValue(m.read);
  m.read.mockImplementation(async (path: string) => path.startsWith('/loans?') ? search : details);
});

describe('current loan subject property reader', () => {
  it('reads only the exact search and GUID detail and returns only a complete formatted subject', async () => {
    m.read.mockResolvedValueOnce({ count: 2, rows: [{ ...summary, ariveLoanId: 99999002, sysGUID: 'other' }, summary] });
    expect(await lookupCurrentLoanSubject(loan, { propertyState: 'ca', ariveGuid: summary.sysGUID })).toBe(expected);
    expect(m.read.mock.calls).toEqual([['/loans?searchField=DISPLAY_ID&searchValue=99999001&limit=100&offset=0'], ['/loans/example-guid']]);
    expect(m.session.mock.calls).toEqual([[]]);
  });

  it('uses a confirmed originator role in the same file when a search omits the team', async () => {
    const primary = { ...summary, loanOriginatorEmail: 'primary@example.test' };
    const team = [{ loanRole: 'Originator', emailAddressText: loan.loanOfficer.email }];
    m.read.mockResolvedValueOnce({ count: 1, rows: [primary] }).mockResolvedValueOnce({ ...details, ...primary, loanTeam: team });
    expect(await lookupCurrentLoanSubject(loan)).toBe(expected);
    m.read.mockResolvedValueOnce({ count: 1, rows: [{ ...primary, loanTeam: [] }] }).mockResolvedValueOnce({ ...details, ...primary, loanTeam: team });
    expect(await lookupCurrentLoanSubject(loan)).toBeNull();
  });

  it('does not read invalid identifiers, incomplete borrowers, practice loans or unavailable budgets', async () => {
    expect(await lookupCurrentLoanSubject({ ...loan, loanNumber: 'abc' })).toBeNull();
    expect(await lookupCurrentLoanSubject({ ...loan, borrowerFirstName: null })).toBeNull();
    m.practice.mockResolvedValueOnce({ ariveLoanId: loan.loanNumber });
    expect(await lookupCurrentLoanSubject(loan)).toBeNull();
    m.budget.mockResolvedValueOnce({ ready: false, reason: 'COOLDOWN' });
    expect(await lookupCurrentLoanSubject(loan)).toBeNull();
    expect(m.session).not.toHaveBeenCalled();
  });

  it.each([
    { rows: [summary] }, { count: 2, rows: [summary] }, { count: 2, rows: [summary, summary] },
    { count: 2, rows: [summary, { ...summary, ariveLoanId: 99999002 }] },
    { count: 1, rows: [{ ...summary, ariveLoanId: [99999001] }] },
    { count: 1, rows: [{ ...summary, ariveLoanId: 99999002 }] }, { count: 1, rows: [{ ...summary, sysGUID: '../other-file' }] },
    { count: 100, rows: [summary, ...Array(99).fill({ ariveLoanId: 99999002 })] },
  ])('does not follow an incomplete, unsafe or ambiguous search (#%#)', async result => {
    m.read.mockResolvedValueOnce(result);
    expect(await lookupCurrentLoanSubject(loan)).toBeNull();
    expect(m.read).toHaveBeenCalledTimes(1);
  });

  it('never follows a mismatched saved GUID or a practice GUID', async () => {
    expect(await lookupCurrentLoanSubject(loan, { ariveGuid: 'different' })).toBeNull();
    m.practice.mockResolvedValueOnce(null).mockResolvedValueOnce({ ariveLoanId: 'different-number' });
    expect(await lookupCurrentLoanSubject(loan)).toBeNull();
    expect(m.read).toHaveBeenCalledTimes(2);
    expect(m.practice.mock.calls.at(-1)?.[0].where.OR).toContainEqual({ ariveGuid: summary.sysGUID });
  });

  it.each([
    { ariveLoanId: 99999002 }, { sysGUID: 'different' }, { loanOriginatorEmail: 'different@example.test' },
    { loanBorrowers: [{ ...summary.loanBorrowers[0], lastName: 'Examples' }] }, { subjectTBDIndicator: true },
  ])('rejects inconsistent search or detail identity and TBD subjects (#%#)', async conflict => {
    m.read.mockResolvedValueOnce({ count: 1, rows: [{ ...summary, ...conflict }] });
    expect(await lookupCurrentLoanSubject(loan)).toBeNull();
    m.read.mockResolvedValueOnce(search).mockResolvedValueOnce({ ...details, ...conflict });
    expect(await lookupCurrentLoanSubject(loan)).toBeNull();
  });

  it('requires saved originator and property state to agree when supplied', async () => {
    expect(await lookupCurrentLoanSubject(loan, { verifiedOriginatorEmail: 'prior@example.test' })).toBeNull();
    expect(await lookupCurrentLoanSubject(loan, { propertyState: 'NV' })).toBeNull();
  });

  it('accepts a matching partial summary but rejects a conflicting unit', async () => {
    m.read.mockResolvedValueOnce({ count: 1, rows: [{ ...summary, subjectProperty: { state: 'ca', postalCode: '90000' } }] });
    expect(await lookupCurrentLoanSubject(loan)).toBe(expected);
    m.read.mockResolvedValueOnce({ count: 1, rows: [{ ...summary, subjectProperty: { addressUnitIdentifier: '5' } }] });
    expect(await lookupCurrentLoanSubject(loan)).toBeNull();
  });

  it.each([null, { ...property, addressLineText: 'TBD 123' }, { ...property, city: '' }, { ...property, state: '' },
    { ...property, postalCode: '123' }, { ...property, addressUnitIdentifier: { unexpected: true } }])(
    'never substitutes residence or employment for an invalid subject (#%#)', async subjectProperty => {
      m.read.mockResolvedValueOnce(search).mockResolvedValueOnce({ ...details, subjectProperty,
        loanBorrowers: [{ ...summary.loanBorrowers[0], currentResidence: property }], employment: [property] });
      expect(await lookupCurrentLoanSubject(loan)).toBeNull();
    },
  );

  it('coalesces only simultaneous identical reads and releases capacity after errors', async () => {
    const reads = await Promise.all([lookupCurrentLoanSubject(loan), lookupCurrentLoanSubject(loan),
      lookupCurrentLoanSubject(loan, { propertyState: 'NV' }), lookupCurrentLoanSubject({ ...loan, id: 'other' })]);
    expect(reads).toEqual([expected, expected, null, null]);
    expect(m.session).toHaveBeenCalledTimes(2);
    m.read.mockRejectedValueOnce(new Error('provider detail'));
    expect(await lookupCurrentLoanSubject(loan)).toBeNull();
    expect(await lookupCurrentLoanSubject(loan)).toBe(expected);
    expect(m.session).toHaveBeenCalledTimes(4);
  });
});
