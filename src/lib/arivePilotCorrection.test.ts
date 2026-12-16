import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyPilotCorrection } from './arivePilotCorrection';
import { correctedPilotIdentityHash } from './ariveLeadershipPilotIdentity';

vi.mock('server-only', () => ({}));
vi.mock('./prisma', () => ({ prisma: {} }));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('./ariveClient', () => ({ ariveLeadershipPilotReadSession: vi.fn() }));

type Actor = Parameters<typeof verifyPilotCorrection>[0];
const admin: Actor = { id: 'admin', role: 'ADMIN_III', canViewGeneralizedArive: true, processingAssignmentGroups: [] };
const details = {
  ariveLoanId: 810002, sysGUID: 'demo-guid', loanOriginatorEmail: 'owner@example.test', baseLoanAmount: 220000,
  loanBorrowers: [{ firstName: 'Avery', lastName: 'Example', applicantType: 'Borrower', emailAddressText: 'avery@example.test' }],
  subjectProperty: { addressLineText: '10 Sample St', city: 'Example', state: 'CA', postalCode: '90001' },
};
const number = String(details.ariveLoanId);
const loan = {
  id: 'loan', loanNumber: '810001', borrowerName: 'Avery Example', borrowerFirstName: 'Avery', borrowerLastName: 'Example',
  borrowerEmail: 'avery@example.test', borrowerPhone: null, amount: '220000.00', propertyAddress: '10 Sample Street, Example, CA 90001',
  loanOfficer: { email: details.loanOriginatorEmail }, secondaryLoanOfficer: null, program: null,
};
const updatedAt = new Date('2026-01-01T00:00:00Z');
const row = {
  id: 'pipeline', loanId: loan.id, sourceTaskId: 'submission', loan, ariveSync: null,
  pilotArive: { ariveLoanId: loan.loanNumber, ariveGuid: null, collectedAt: null, leaseUntil: null,
    enrollmentStatus: 'REVIEW', borrowerAttestation: null, updatedAt },
};
const control = { enabled: true, generation: 4, cohortLimit: null };

// Exercise real exact-search, corroboration, scope and duplicate-link logic.
// The only external dependencies are an in-memory DB and GET-only responses.
function setup() {
  const standardWrite = vi.fn();
  const readOnly = { update: standardWrite, updateMany: standardWrite, create: standardWrite, upsert: standardWrite };
  const db = {
    processingPipelineLoan: { ...readOnly, findFirst: vi.fn().mockResolvedValue(row) },
    pilotAriveControl: { findUnique: vi.fn().mockResolvedValue(control), update: vi.fn() },
    ariveIntegrationConfig: { findUnique: vi.fn().mockResolvedValue({ updatedAt }) },
    arivePracticeLoan: { ...readOnly, findFirst: vi.fn(), count: vi.fn().mockResolvedValue(0) },
    task: { ...readOnly, findFirst: vi.fn() },
    loan: { ...readOnly, count: vi.fn().mockResolvedValue(0) },
    pilotAriveProjection: { count: vi.fn().mockResolvedValue(0), update: vi.fn() },
    arivePipelineSync: { ...readOnly, count: vi.fn().mockResolvedValue(0) },
    user: { findFirst: vi.fn().mockResolvedValue({ id: admin.id }) },
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async callback => callback(db));
  const read = vi.fn(async (path: string) => path === '/loans/demo-guid' ? details : { count: 1, rows: [details] });
  const session = vi.fn().mockResolvedValue(read);
  const reload = vi.fn().mockResolvedValue(admin);
  const run = (actor: Actor = admin, proposed = number) =>
    verifyPilotCorrection(actor, row.id, proposed, reload, db as unknown as Parameters<typeof verifyPilotCorrection>[4], session);
  function expectNoWrite() {
    expect(standardWrite).not.toHaveBeenCalled();
    expect(db.pilotAriveProjection.update).not.toHaveBeenCalled();
    expect(db.pilotAriveControl.update).not.toHaveBeenCalled();
  }
  return { db, read, session, reload, run, expectNoWrite, standardWrite };
}

beforeEach(() => { vi.stubEnv('VERCEL_ENV', ''); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('Admin corrections in the Pilot pipeline', () => {
  it('requires the current Admin role, Pilot enabled, a valid number and a visible file before contacting Arive', async () => {
    const { run, session, db, expectNoWrite } = setup();
    for (const role of ['MANAGER', 'PROCESSING_MANAGER', 'LOAN_OFFICER', 'PROCESSOR_JR'] as const) {
      expect(await run({ ...admin, role })).toMatchObject({ success: false });
    }
    expect(await run({ ...admin, canViewGeneralizedArive: false })).toMatchObject({ success: false });
    for (const value of ['', '0', '01', 'abc', '1234567890123456']) {
      expect(await run(admin, value)).toMatchObject({ success: false });
    }
    expect(db.processingPipelineLoan.findFirst).not.toHaveBeenCalled();
    db.processingPipelineLoan.findFirst.mockResolvedValueOnce(null);
    expect(await run()).toMatchObject({ success: false });
    expect(db.processingPipelineLoan.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { AND: [{ id: row.id }, { archivedAt: null }] },
    }));
    expect(session).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it('does not replace a permanent link, a test registration, an attestation or a lease', async () => {
    const { run, db, session, expectNoWrite } = setup();
    for (const patch of [{ ariveGuid: 'prior' }, { collectedAt: updatedAt }, { enrollmentStatus: 'VERIFIED' },
      { borrowerAttestation: { approved: true } }, { leaseUntil: new Date(Date.now() + 60000) }]) {
      db.processingPipelineLoan.findFirst.mockResolvedValueOnce({ ...row, pilotArive: { ...row.pilotArive, ...patch } });
      expect(await run()).toMatchObject({ success: false });
    }
    db.arivePracticeLoan.findFirst.mockResolvedValueOnce({ ariveLoanId: loan.loanNumber });
    expect(await run()).toMatchObject({ success: false });
    db.task.findFirst.mockResolvedValueOnce({ id: row.sourceTaskId });
    expect(await run()).toMatchObject({ success: false });
    expect(session).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it('rejects a missing or duplicate number, a changed GUID and contradictory identity evidence before opening a transaction', async () => {
    const { run, read, db, expectNoWrite } = setup();
    for (const rows of [[], [details, { ...details, sysGUID: 'other' }]]) {
      read.mockResolvedValueOnce({ count: rows.length, rows });
      expect(await run()).toMatchObject({ success: false });
    }
    for (const patch of [{ sysGUID: 'other' }, { loanOriginatorEmail: 'other@example.test' }, { baseLoanAmount: 1 },
      { loanBorrowers: [{ ...details.loanBorrowers[0], lastName: 'Different' }] }]) {
      read.mockResolvedValueOnce({ count: 1, rows: [details] }).mockResolvedValueOnce({ ...details, ...patch });
      expect(await run()).toMatchObject({ success: false });
    }
    expect(db.$transaction).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it.each([null, { ...admin, id: 'other' }, { ...admin, role: 'ADMIN_II' }, { ...admin, canViewGeneralizedArive: false }])(
    'requires the same active Pilot admin after the branch lookup (%j)', async live => {
      const { run, read, reload, db, expectNoWrite } = setup();
      reload.mockResolvedValueOnce(live);
      expect(await run()).toMatchObject({ success: false });
      expect(read).toHaveBeenCalledTimes(2);
      expect(reload.mock.invocationCallOrder[0]).toBeGreaterThan(read.mock.invocationCallOrder[1]);
      expect(db.$transaction).not.toHaveBeenCalled();
      expectNoWrite();
    });

  it('rechecks account, controls, connection and borrower evidence under the transaction lock', async () => {
    const { run, db, expectNoWrite } = setup();
    db.user.findFirst.mockResolvedValueOnce(null);
    expect(await run()).toMatchObject({ success: false });
    expect(db.user.findFirst).toHaveBeenCalledWith({ where: { id: admin.id, active: true, pilotViewEnabled: true,
      OR: [{ role: admin.role }, { roles: { has: admin.role } }] }, select: { id: true } });
    for (const patch of [{ enabled: false }, { generation: 5 }]) {
      db.pilotAriveControl.findUnique.mockResolvedValueOnce(control).mockResolvedValueOnce({ ...control, ...patch });
      expect(await run()).toMatchObject({ success: false });
    }
    db.ariveIntegrationConfig.findUnique.mockResolvedValueOnce({ updatedAt }).mockResolvedValueOnce({ updatedAt: new Date(+updatedAt + 1) });
    expect(await run()).toMatchObject({ success: false });
    for (const patch of [{ sourceTaskId: 'other' }, { loanId: 'other' }, { loan: { ...loan, borrowerEmail: 'changed@example.test' } },
      { pilotArive: { ...row.pilotArive, updatedAt: new Date(+updatedAt + 1) } }]) {
      db.processingPipelineLoan.findFirst.mockResolvedValueOnce(row).mockResolvedValueOnce({ ...row, ...patch });
      expect(await run()).toMatchObject({ success: false });
    }
    expectNoWrite();
  });

  it.each(['loan', 'pilotAriveProjection', 'arivePipelineSync', 'arivePracticeLoan'] as const)(
    'prevents a competing number or GUID claim by %s', async model => {
      const { run, db, expectNoWrite } = setup();
      db[model].count.mockResolvedValueOnce(1);
      expect(await run()).toMatchObject({ success: false });
      expect(db[model].count).toHaveBeenCalledWith({ where: model === 'loan'
        ? { loanNumber: number, id: { not: loan.id } }
        : { OR: [{ ariveLoanId: number }, { ariveGuid: details.sysGUID }],
          ...(model === 'arivePracticeLoan' ? {} : { pipelineId: { not: row.id } }) } });
      expectNoWrite();
    });

  it('queues a private recheck for the verified number without changing Standard or publishing partial data', async () => {
    const { run, db, read, standardWrite } = setup();
    expect(await run()).toEqual({ success: true });
    expect(read.mock.calls).toEqual([['/loans?searchField=DISPLAY_ID&searchValue=810002&limit=100&offset=0'], ['/loans/demo-guid']]);
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
    expect(db.$executeRaw.mock.calls[0][0][0]).toContain('pg_advisory_xact_lock');
    expect(db.pilotAriveProjection.update).toHaveBeenCalledWith({ where: { pipelineId: row.id }, data: {
      ariveLoanId: number, ariveGuid: details.sysGUID, verifiedOriginatorEmail: details.loanOriginatorEmail,
      identityHash: correctedPilotIdentityHash(loan, number, details.sysGUID), connectionRevision: updatedAt,
      enrollmentStatus: 'PENDING', enrollmentIssue: null, manualRefreshRequestedAt: expect.any(Date),
      nextAttemptAt: expect.any(Date), failureCount: 0, lastError: null,
    } });
    expect(db.pilotAriveControl.update).toHaveBeenCalledWith({ where: { id: 'company' }, data: { revision: { increment: 1 } } });
    expect(standardWrite).not.toHaveBeenCalled();
    expect(loan.loanNumber).toBe('810001');
  });
});
