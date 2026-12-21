import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import type { CurrentProcessingRow } from '../../lib/currentProcessingSubject';

const mocks = vi.hoisted(() => ({ session: vi.fn(), user: vi.fn(), row: vi.fn(), lookup: vi.fn() }));
vi.mock('next-auth', () => ({ getServerSession: mocks.session }));
vi.mock('next/cache', () => ({ unstable_noStore: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/prisma', () => ({ prisma: {
  user: { findUnique: mocks.user }, processingPipelineLoan: { findFirst: mocks.row },
} }));
vi.mock('@/lib/adminTiers', async () => import('../../lib/adminTiers'));
vi.mock('@/lib/processingPipeline', async () => import('../../lib/processingPipeline'));
vi.mock('@/lib/processingRouting', async () => import('../../lib/processingRouting'));
vi.mock('@/lib/processingBorrowerDetails', async () => import('../../lib/processingBorrowerDetails'));
vi.mock('@/lib/mortgageCalendar', async () => import('../../lib/mortgageCalendar'));
vi.mock('@/lib/leadPipelineSync', () => ({ syncLeadStatusForLoan: vi.fn() }));
vi.mock('@/lib/processingManagerNotifications', () => ({ notifyProcessingManagers: vi.fn() }));
vi.mock('../../lib/currentLoanSubject', () => ({ lookupCurrentLoanSubject: mocks.lookup }));
import { getProcessingSubjectAddress } from './processingPipelineActions';

const email = 'officer@example.test';
const office = { id: 'officer', email };
const link = { ariveLoanId: '12345678', ariveGuid: 'guid-1', verifiedOriginatorEmail: email, enrollmentStatus: 'VERIFIED', enrollmentIssue: null, everFunded: false };
const address = '450 Example Avenue, Unit 6, Oakland, CA 94601';
const example = (): CurrentProcessingRow => ({
  sheet: 'PIPELINE', pipelineStatus: 'SUBBED_TO_UW', archivedAt: null, fundedAt: null, propertyState: 'CA',
  loan: { id: 'loan', loanNumber: link.ariveLoanId, borrowerFirstName: 'Alex', borrowerLastName: 'Morgan',
    borrowerName: 'Alex Morgan', loanOfficer: office, secondaryLoanOfficer: null, stage: 'PROCESSING',
    propertyAddress: null, payrollCompRequests: [] },
  sourceTask: { id: 'source', loanId: 'loan', title: 'Submit for Processing', kind: 'SUBMIT_QC',
    submissionData: { arriveLoanNumber: '12345678', propertyState: 'ca' } },
  ariveSync: { ...link, operatorPaused: false }, pilotArive: null,
});

function signIn(role: UserRole) {
  mocks.session.mockResolvedValue({ user: { id: 'officer', role } });
  mocks.user.mockResolvedValue({ active: true, role, roles: [], processingAssignmentGroups: [] });
}
beforeEach(() => {
  vi.resetAllMocks();
  signIn(UserRole.LOAN_OFFICER);
  mocks.row.mockResolvedValue(example());
  mocks.lookup.mockResolvedValue(address);
});

describe('processing subject property display', () => {
  it.each(['PIPELINE', 'RESTRUCTURE'] as const)('scopes the %s file twice and returns just a string', async sheet => {
    mocks.row.mockResolvedValue({ ...example(), sheet });
    expect(await getProcessingSubjectAddress('file')).toBe(address);
    expect(mocks.lookup).toHaveBeenCalledWith(expect.objectContaining({ id: 'loan', loanNumber: '12345678' }),
      { ariveGuid: link.ariveGuid, verifiedOriginatorEmail: email, propertyState: 'CA' });
    expect(mocks.user).toHaveBeenCalledTimes(2);
    expect(mocks.row).toHaveBeenCalledTimes(2);
    for (const [query] of mocks.row.mock.calls) {
      expect(query.where.AND[0]).toEqual({ id: 'file' });
      expect(query.where.AND[1]).toMatchObject({ archivedAt: null,
        loan: { OR: expect.arrayContaining([{ secondaryLoanOfficerId: 'officer' }, { visibilitySubmitterUserId: 'officer' }]) } });
      expect(JSON.stringify(query.select)).not.toContain('snapshot');
    }
  });

  it('allows only a scoped processor read and skips the provider if the file is unavailable', async () => {
    signIn(UserRole.PROCESSOR_SR);
    mocks.row.mockResolvedValue(null);
    expect(await getProcessingSubjectAddress('file')).toBeNull();
    expect(mocks.row.mock.calls[0][0].where.AND[1]).toEqual({ archivedAt: null, seniorProcessorId: 'officer' });
    expect(mocks.lookup).not.toHaveBeenCalled();
  });

  it('rejects invalid requests, disabled or signed-out users and ineligible roles', async () => {
    expect(await getProcessingSubjectAddress(' ')).toBeNull();
    mocks.session.mockResolvedValueOnce(null);
    expect(await getProcessingSubjectAddress('file')).toBeNull();
    mocks.user.mockResolvedValueOnce({ active: false });
    expect(await getProcessingSubjectAddress('file')).toBeNull();
    signIn(UserRole.MEDIA);
    expect(await getProcessingSubjectAddress('file')).toBeNull();
    expect(mocks.row).not.toHaveBeenCalled();
    expect(mocks.lookup).not.toHaveBeenCalled();
  });

  const row = example();
  it.each([
    { archivedAt: new Date() }, { fundedAt: new Date() }, { sheet: 'FUNDING' }, { pipelineStatus: 'FUNDED' },
    { loan: { ...row.loan, stage: 'CLOSED' } }, { loan: { ...row.loan, payrollCompRequests: [{ id: 'paid' }] } },
    { loan: { ...row.loan, propertyAddress: 'Saved' } }, { loan: { ...row.loan, borrowerName: 'SyntheticReview' } },
    { sourceTask: { ...row.sourceTask, loanId: 'other' } }, { sourceTask: { ...row.sourceTask, title: 'Test submission' } },
    { ariveSync: { ...row.ariveSync, operatorPaused: true } }, { ariveSync: { ...row.ariveSync, ariveLoanId: '65432100' } },
    { ariveSync: { ...row.ariveSync, verifiedOriginatorEmail: 'other@example.test' } },
    { ariveSync: { ...row.ariveSync, enrollmentStatus: 'REVIEW', ariveGuid: null, verifiedOriginatorEmail: null, enrollmentIssue: 'Identity mismatch' } },
    { pilotArive: { ...link, ariveGuid: 'other' } }, { pilotArive: { ...link, enrollmentStatus: 'REVIEW' } },
    { pilotArive: { ...link, everFunded: true } },
    ...[{ propertyStreet: 'Saved' }, { subjectPropertyAddress: 'Saved' }, { propertyAddress: 'Saved' },
      { leadershipPilotTest: true }, { propertyState: 'NV' }, { arriveLoanNumber: '12345678', ariveLoanNumber: '65432100' }]
      .map(submissionData => ({ sourceTask: { ...row.sourceTask, submissionData } })),
  ])('skips inactive, populated, practice or inconsistent files (%#)', async change => {
    mocks.row.mockResolvedValue({ ...row, ...change });
    expect(await getProcessingSubjectAddress('file')).toBeNull();
    expect(mocks.lookup).not.toHaveBeenCalled();
  });

  it('does not require sync enrollment', async () => {
    mocks.row.mockResolvedValue({ ...row, ariveSync: null });
    expect(await getProcessingSubjectAddress('file')).toBe(address);
    expect(mocks.lookup).toHaveBeenCalledWith(expect.anything(), { ariveGuid: null, verifiedOriginatorEmail: null, propertyState: 'CA' });
  });

  it('allows fresh verification after a previous empty branch search, with matching permanent ID constraints', async () => {
    mocks.row.mockResolvedValue({ ...row,
      ariveSync: { ...row.ariveSync, enrollmentStatus: 'REVIEW', ariveGuid: null, verifiedOriginatorEmail: null,
        enrollmentIssue: 'Arive returned zero loans for this portal loan number using the saved branch connection. Confirm the loan number and API access scope.' },
      pilotArive: { ...link, sheet: 'PIPELINE' },
    });
    expect(await getProcessingSubjectAddress('file')).toBe(address);
    expect(mocks.lookup).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ ariveGuid: link.ariveGuid, verifiedOriginatorEmail: email }));
  });

  it.each([null, { ...row, loan: { ...row.loan, borrowerName: 'New Borrower' } },
    { ...row, loan: { ...row.loan, loanOfficer: { id: 'new', email } } },
    { ...row, ariveSync: { ...row.ariveSync, ariveGuid: 'new-guid' } },
    { ...row, sourceTask: { ...row.sourceTask, submissionData: { propertyStreet: 'New Address' } } },
  ])('discards results on a changed identity, address, or scope (%#)', async secondRead => {
    mocks.row.mockResolvedValueOnce(row).mockResolvedValueOnce(secondRead);
    expect(await getProcessingSubjectAddress('file')).toBeNull();
    expect(mocks.lookup).toHaveBeenCalledOnce();
  });

  it('rejects a deactivated caller during a pending lookup and hides provider errors', async () => {
    mocks.user.mockResolvedValueOnce({ active: true, role: UserRole.LOAN_OFFICER, roles: [] }).mockResolvedValueOnce(null);
    expect(await getProcessingSubjectAddress('file')).toBeNull();
    mocks.lookup.mockRejectedValueOnce(new Error('private provider error'));
    expect(await getProcessingSubjectAddress('file')).toBeNull();
  });
});
