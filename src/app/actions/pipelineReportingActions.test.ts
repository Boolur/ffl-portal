import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskKind, UserRole } from '@prisma/client';

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  task: { findMany: vi.fn(), count: vi.fn(), findFirst: vi.fn() },
  lookup: vi.fn(),
  payrollCompRequest: { findMany: vi.fn(), count: vi.fn() },
  user: { findMany: vi.fn(), findUnique: vi.fn() },
  pendingStpDisposition: { findMany: vi.fn() },
  raw: vi.fn(),
}));
vi.mock('next/cache', () => ({ unstable_noStore: vi.fn() }));
vi.mock('../../lib/currentLoanSubject', () => ({ lookupCurrentLoanSubject: mocks.lookup }));
vi.mock('next-auth', () => ({ getServerSession: mocks.session }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/prisma', () => ({ prisma: { ...mocks, $queryRaw: mocks.raw } }));
vi.mock('@/lib/adminTiers', () => ({ isAdmin: (role: string) => role.startsWith('ADMIN') }));
vi.mock('@/lib/pipelinePilot', () => ({ canAccessPipelinePortal: () => true }));
vi.mock('@/lib/loanOfficerVisibility', () => ({ buildLoanOfficerLoanOrClauses: (id: string) => [
  { loanOfficerId: id }, { secondaryLoanOfficerId: id }, { visibilitySubmitterUserId: id },
] }));
vi.mock('@/lib/pipelineSubmissionShortcuts', () => ({ derivePipelineSubmissionShortcuts: () => ({ disclosures: false, processing: false }) }));
import { getPipelineReport, getPreProcessingSubjectAddress } from './pipelineReportingActions';

function task(id: string, loanId = id, submissionData: Record<string, unknown> = {}) {
  return {
    id, kind: TaskKind.SUBMIT_PLUS_ONE as TaskKind, title: '+1', status: 'PENDING', workflowState: 'NONE',
    createdAt: new Date('2025-01-01T12:00:00Z'), completedAt: null, submissionData,
    loan: {
      id: loanId, loanNumber: `LOAN-${loanId}`, borrowerName: `Borrower ${id}`, amount: 100_000,
      borrowerPhone: '555-1234', borrowerEmail: 'borrower@example.com', program: 'Conventional',
      propertyAddress: '123 Main St', stage: 'LEAD', createdAt: new Date('2025-01-01'), updatedAt: new Date('2025-01-01'),
      loanOfficerId: 'officer', secondaryLoanOfficerId: null,
      loanOfficer: { name: 'Officer' }, secondaryLoanOfficer: null,
    },
  };
}
type FixtureTask = ReturnType<typeof task>;
type ReadQuery = {
  select: Record<string, unknown>;
  where?: {
    id?: { in: string[] }; kind?: unknown;
    OR?: Array<{ loanId?: { in: string[] }; loan?: { loanNumber: { in: string[] } } }>;
  };
  take?: number;
};
let candidates: FixtureTask[];
let period: FixtureTask[];
let processed: FixtureTask[];
const loanNumberKeys = ['arriveLoanNumber', 'ariveLoanNumber', 'arriveNumber', 'ariveNumber', 'loanNumber'];

beforeEach(() => {
  vi.clearAllMocks();
  candidates = [];
  period = [];
  processed = [];
  mocks.session.mockResolvedValue({ user: { id: 'officer', role: UserRole.LOAN_OFFICER, name: 'Officer' } });
  mocks.user.findMany.mockResolvedValue([{ id: 'officer', name: 'Officer', email: 'officer@example.com' }]);
  mocks.user.findUnique.mockResolvedValue({ loDisclosureSubmissionEnabled: true, loQcSubmissionEnabled: true });
  mocks.task.count.mockResolvedValue(0);
  mocks.payrollCompRequest.count.mockResolvedValue(0);
  mocks.payrollCompRequest.findMany.mockResolvedValue([]);
  mocks.pendingStpDisposition.findMany.mockResolvedValue([]);
  mocks.task.findMany.mockImplementation(async (query: ReadQuery) => {
    if (query.select.submissionData) {
      return query.where?.id ? candidates.filter(row => query.where!.id!.in.includes(row.id)) : period;
    }
    if (query.where?.kind === TaskKind.SUBMIT_PLUS_ONE) {
      const rows = candidates.map(row => ({ id: row.id, loan: { id: row.loan.id, loanNumber: row.loan.loanNumber } }));
      return query.take ? rows.slice(0, query.take) : rows;
    }
    if (query.select.id && query.select.loanId) {
      const ids = query.where?.OR?.flatMap(clause => clause.loanId?.in || []) || [];
      const numbers = query.where?.OR?.flatMap(clause => clause.loan?.loanNumber.in || []) || [];
      return processed.filter(row => ids.includes(row.loan.id) || numbers.includes(row.loan.loanNumber))
        .map(row => ({ id: row.id, loanId: row.loan.id, loan: { loanNumber: row.loan.loanNumber } }));
    }
    return [];
  });
  mocks.raw.mockImplementation(async (query: { sql: string; values: string[] }) => {
    expect(query.sql).toContain('jsonb_build_object');
    expect(query.sql).not.toContain('notesHistory');
    return [...candidates, ...processed].filter(row => query.values.includes(row.id)).map(row => ({
      id: row.id,
      submissionData: Object.fromEntries(loanNumberKeys.map(key => [key, row.submissionData[key] ?? null])),
    }));
  });
});

const filters = { preset: 'custom' as const, startDate: '2026-11-01', endDate: '2026-11-06' };

describe('Pre-Processing report scope', () => {
  it.each([UserRole.LOA, UserRole.MANAGER, UserRole.ADMIN_III])('returns the report for %s without reading Pilot preferences', async role => {
    mocks.session.mockResolvedValue({ user: { id: 'leader', role } });
    const report = await getPipelineReport(filters);
    expect(report.preProcessing?.summary.count).toBe(0);
    expect(mocks.user.findUnique).not.toHaveBeenCalled();
    expect(mocks.payrollCompRequest.count.mock.calls[0][0].where).toMatchObject({ status: 'PAID', OR: expect.any(Array) });
  });

  it.each([UserRole.LOAN_OFFICER, UserRole.MANAGER])('retains the officer scope and date conditions for %s funding counts, cards and trends', async role => {
    const isOfficer = role === UserRole.LOAN_OFFICER;
    mocks.session.mockResolvedValue({ user: { id: isOfficer ? 'officer' : 'leader', role } });
    const report = await getPipelineReport({ ...filters, loanOfficerId: isOfficer ? 'other' : 'officer' });
    expect(report.filters.loanOfficerId).toBe('officer');
    const scope = { OR: [
      { loanOfficerId: 'officer' },
      { loan: { OR: [
        { loanOfficerId: 'officer' }, { secondaryLoanOfficerId: 'officer' }, { visibilitySubmitterUserId: 'officer' },
      ] } },
    ] };
    const [count] = mocks.payrollCompRequest.count.mock.calls;
    const [cards, trend] = mocks.payrollCompRequest.findMany.mock.calls;
    for (const [query] of [count, cards, trend]) {
      expect(query.where.AND).toEqual([scope, { status: 'PAID', OR: [
        { paidAt: { gte: expect.any(Date), lte: expect.any(Date) } },
        { paidAt: null, submittedAt: { gte: expect.any(Date), lte: expect.any(Date) } },
      ] }]);
    }
    if (isOfficer) {
      expect(mocks.user.findUnique).toHaveBeenCalledWith({
        where: { id: 'officer' }, select: { loDisclosureSubmissionEnabled: true, loQcSubmissionEnabled: true },
      });
    }
  });

  it('counts scoped loans before the 100-card limit, including outstanding historical +1s once', async () => {
    period = Array.from({ length: 103 }, (_, i) => task('current-' + i));
    candidates = [...period.slice(0, 2), task('older')];
    mocks.task.count.mockResolvedValueOnce(period.length);
    const report = await getPipelineReport(filters);
    expect(report.bucketRows.plusOne).toHaveLength(100);
    expect(report.preProcessing).toMatchObject({
      partial: false, summary: { count: 104, pendingCount: 3, totalVolume: 10_400_000 },
    });
  });

  it('projects only named file fields for both the board and recent rows, keeping address types distinct', async () => {
    const file = task('subject', 'subject', {
      autoCreatedFromTaskId: 'private-reference', loanOfficerId: 'private-user', autoCreatedFrom: 'private-source',
      arbitraryNewKey: 'private-metadata', loanType: 'HELOC', creditReportType: 'Soft Check', yearAquired: 2022,
      propertyStreet: '12 Example Rd', propertyUnit: 'A', propertyCity: 'Irvine', propertyState: 'CA', propertyZip: '92614',
      borrowerAddress: '25 Home Lane', employerAddress: '8 Employer Blvd', appraisalNeeded: false,
    });
    file.loan.propertyAddress = '';
    const empty = task('no-subject', 'different', { employerAddress: '12 Work Drive', loanOfficerId: 'private-user' });
    empty.loan.propertyAddress = '';
    period = [file, empty];
    const report = await getPipelineReport(filters);
    for (const rows of [report.bucketRows.plusOne, report.recentRows]) {
      const { loan, task: submitted } = rows.find(row => row.id === 'subject')!.fileDetails;
      expect(loan.propertyAddress).toBe('12 Example Rd, Unit A, Irvine, CA 92614');
      expect(loan.borrowerAddress).toBe('25 Home Lane');
      expect(submitted?.submittedFields).toEqual(expect.arrayContaining([
        { label: 'Year Acquired', value: '2022' }, { label: 'Appraisal Needed', value: 'false' },
        { label: 'Loan Type', value: 'HELOC' }, { label: 'Employer Address', value: '8 Employer Blvd' },
      ]));
      expect(JSON.stringify(rows)).not.toContain('private-');
      expect(rows.find(row => row.id === 'no-subject')?.fileDetails.loan.propertyAddress).toBeNull();
    }
  });

  it('uses the saved subject first and shows payroll address components once on an unlinked funding', async () => {
    period = [task('linked', 'linked', { subjectPropertyAddress: 'Older address' })];
    mocks.payrollCompRequest.findMany.mockResolvedValue([{
      id: 'unlinked', loan: null, loanId: null, loanNumber: '123', borrowerName: 'Example',
      loanOfficer: { name: 'Officer' }, loanType: 'VA', status: 'PAID', expectedRevenue: 1000,
      submittedAt: new Date('2026-11-03T12:00:00Z'),
      mismoDetails: { propertyAddress: '120 Elm St', propertyCity: 'Irvine', propertyState: 'CA', propertyZip: '92614' },
    }]);
    const report = await getPipelineReport(filters);
    expect(report.bucketRows.plusOne[0].fileDetails.loan.propertyAddress).toBe('123 Main St');
    expect(report.bucketRows.fundings[0].fileDetails.loan.propertyAddress).toBe('120 Elm St, Irvine, CA 92614');
  });

  it.each(['RETURN_CLIENT', 'Return Client', null])('groups Return Client submissions and paid loans together with payroll detail %s', async leadSourceDetail => {
    const submitted = task('returning', 'existing', { leadSource: 'Return Client' });
    period = [submitted];
    const { loan } = submitted;
    mocks.payrollCompRequest.findMany.mockResolvedValue([{
      id: 'paid', loan, loanId: loan.id, loanNumber: loan.loanNumber, borrowerName: loan.borrowerName,
      loanOfficer: loan.loanOfficer, loanType: 'VA', status: 'PAID', submittedAt: new Date('2026-11-03T12:00:00Z'),
      leadSource: 'RETURN_CLIENT', leadSourceDetail,
    }]);
    const report = await getPipelineReport(filters);
    expect(mocks.payrollCompRequest.findMany.mock.calls[0][0].select).toMatchObject({ leadSource: true, leadSourceDetail: true });
    expect(report.bucketRows.fundings[0].leadSource).toBe('Return Client');
    expect(report.recentRows.find(row => row.id === 'paid')?.leadSource).toBe('Return Client');
    expect(report.leadSourceRows).toMatchObject([{ label: 'Return Client', plusOne: 1, fundings: 1 }]);
  });

  it('uses principal for Pre-Processing volume while keeping funding revenue on the board', async () => {
    const { loan } = task('loan-1');
    mocks.payrollCompRequest.count.mockResolvedValue(1);
    mocks.payrollCompRequest.findMany.mockResolvedValue([{
      id: 'funding-1', loan, loanId: loan.id, loanNumber: loan.loanNumber, borrowerName: loan.borrowerName,
      loanOfficer: loan.loanOfficer, loanType: 'VA', status: 'PAID', expectedRevenue: 2300,
      leadSource: 'LEAD_BUY', leadSourceDetail: 'Lead Buy - FRU',
      submittedAt: new Date('2026-11-03T12:00:00Z'),
    }]);
    const report = await getPipelineReport(filters);
    expect(report.bucketRows.fundings[0]).toMatchObject({ amount: 2300, principalAmount: 100_000, leadSource: 'Lead Buy - FreeRateUpdate' });
    expect(report.preProcessing?.summary).toMatchObject({
      count: 1, totalVolume: 100_000, types: [{ label: 'VA', count: 1 }],
    });

    for (const activeRole of [UserRole.PROCESSOR_JR, UserRole.PROCESSOR_SR, UserRole.PROCESSING_MANAGER]) {
      mocks.session.mockResolvedValue({ user: { id: 'officer', role: UserRole.LOAN_OFFICER, activeRole } });
      const processingOnly = await getPipelineReport(filters);
      expect(processingOnly).not.toHaveProperty('preProcessing');
      expect(processingOnly.bucketRows.fundings[0]).not.toHaveProperty('principalAmount');
      expect(processingOnly.bucketRows.fundings[0].leadSource).toBeNull();
      expect(processingOnly.recentRows[0].leadSource).toBeNull();
    }
  });

  it('marks a report with missing detail rows as partial', async () => {
    mocks.task.count.mockResolvedValueOnce(5001);
    expect((await getPipelineReport(filters)).preProcessing?.partial).toBe(true);
  });
});

describe('current Pre-Processing subject address', () => {
  const loan = {
    id: 'open', borrowerName: 'Sam Example', borrowerFirstName: 'Sam', borrowerLastName: 'Example',
    loanNumber: '90999121', propertyAddress: null, stage: 'INTAKE', payrollCompRequests: [],
    loanOfficer: { id: 'officer', email: 'officer@example.com' }, secondaryLoanOfficer: null, processingPipeline: null,
  };
  const row = { title: 'Submit +1', submissionData: { arriveLoanNumber: loan.loanNumber, propertyState: 'ca' }, loan };
  const actor = { active: true, role: UserRole.LOAN_OFFICER, roles: [] };
  const read = () => getPreProcessingSubjectAddress('open-task');
  beforeEach(() => {
    mocks.user.findUnique.mockResolvedValue(actor);
    mocks.task.findFirst.mockReset().mockResolvedValue(row);
    mocks.lookup.mockReset().mockResolvedValue('24 Example Ct, Irvine, CA 92618');
  });

  it('scopes the task and current loan before and after the read and returns only an address', async () => {
    expect(await read()).toBe('24 Example Ct, Irvine, CA 92618');
    expect(mocks.task.findFirst).toHaveBeenCalledTimes(2);
    expect(mocks.lookup).toHaveBeenCalledWith(expect.objectContaining({
      id: loan.id, loanNumber: loan.loanNumber, loanOfficer: loan.loanOfficer,
      borrowerFirstName: loan.borrowerFirstName, borrowerLastName: loan.borrowerLastName,
    }), { propertyState: 'CA' });
    for (const [{ where }] of mocks.task.findFirst.mock.calls) {
      expect(where.id).toBe('open-task');
      expect(where.kind.in).toEqual(['SUBMIT_PLUS_ONE','SUBMIT_DISCLOSURES','SUBMIT_PROCESSING','SUBMIT_QC']);
      expect(where.AND[0].loan.OR).toEqual([
        { loanOfficerId: 'officer' }, { secondaryLoanOfficerId: 'officer' }, { visibilitySubmitterUserId: 'officer' },
      ]);
      const clauses = where.AND[1].loan.OR;
      expect(clauses).toHaveLength(4);
      for (const clause of clauses.slice(0, 3)) {
        expect(clause).toMatchObject({
          stage: { not: 'CLOSED' }, processingPipeline: null, payrollCompRequests: { none: { status: 'PAID' } },
          pendingStpDispositions: { none: { reopenedAt: null } },
        });
      }
      expect(clauses[3]).toEqual({ processingPipeline: { isNot: null } });
    }
  });

  it('honors an existing Processing link and stops if its operator pauses it during the read', async () => {
    const linked = (operatorPaused: boolean) => ({ ...row, loan: { ...loan, processingPipeline: {
      sheet: 'PIPELINE', propertyState: 'CA', loan,
      sourceTask: { ...row, loanId: loan.id, id: 'source', kind: 'SUBMIT_PROCESSING' },
      ariveSync: {
        operatorPaused, ariveLoanId: loan.loanNumber, ariveGuid: 'verified-guid',
        enrollmentStatus: 'VERIFIED', verifiedOriginatorEmail: loan.loanOfficer.email,
      },
    } } });
    mocks.task.findFirst.mockResolvedValueOnce(linked(false)).mockResolvedValueOnce(linked(true));
    expect(await read()).toBeNull();
    expect(mocks.lookup).toHaveBeenCalledWith(expect.objectContaining({ id: loan.id }), {
      propertyState: 'CA', ariveGuid: 'verified-guid', verifiedOriginatorEmail: loan.loanOfficer.email,
    });
  });

  it.each([UserRole.MANAGER, UserRole.LOA, UserRole.ADMIN_III])('honors a current %s role', async role => {
    mocks.session.mockResolvedValue({ user: { id: 'manager', activeRole: role } });
    mocks.user.findUnique.mockResolvedValue({ ...actor, roles: [role] });
    expect(await read()).toBe('24 Example Ct, Irvine, CA 92618');
    expect(mocks.task.findFirst.mock.calls[0][0].where.AND[0]).toEqual({});
  });

  it('rejects missing or revoked access, invalid inputs and Processing-only roles before contacting Arive', async () => {
    expect(await getPreProcessingSubjectAddress(' ')).toBeNull();
    mocks.user.findUnique.mockResolvedValueOnce({ ...actor, active: false });
    expect(await read()).toBeNull();
    mocks.user.findUnique.mockResolvedValueOnce({ ...actor, role: UserRole.LOA });
    expect(await read()).toBeNull();
    mocks.session.mockResolvedValueOnce(null).mockResolvedValueOnce({ user: { id: 'officer', role: UserRole.PROCESSOR_JR } });
    expect(await read()).toBeNull();
    expect(await read()).toBeNull();
    expect(mocks.task.findFirst).not.toHaveBeenCalled();
    expect(mocks.lookup).not.toHaveBeenCalled();
  });

  it.each([
    null, { ...row, loan: { ...loan, propertyAddress: 'Already saved' } },
    { ...row, submissionData: { subjectPropertyAddress: 'On this card' } },
    { ...row, submissionData: { ariveLoanNumber: '90999122' } },
    { ...row, submissionData: { leadershipPilotTest: true } },
    { ...row, loan: { ...loan, stage: 'CLOSED' } },
    { ...row, loan: { ...loan, payrollCompRequests: [{ id: 'paid' }] } },
    { ...row, loan: { ...loan, processingPipeline: { archivedAt: new Date() } } },
  ])('skips covered, out-of-scope, or disputed file %#', async value => {
    mocks.task.findFirst.mockResolvedValueOnce(value);
    expect(await read()).toBeNull();
    expect(mocks.lookup).not.toHaveBeenCalled();
  });

  it('discards results after reassignment, a scope change, or a newly saved address', async () => {
    for (const changed of [null, { ...row, loan: { ...loan, propertyAddress: 'Now saved' } },
      { ...row, loan: { ...loan, loanOfficer: { ...loan.loanOfficer, id: 'replacement' } } }]) {
      mocks.task.findFirst.mockResolvedValueOnce(row).mockResolvedValueOnce(changed);
      expect(await read()).toBeNull();
    }
    mocks.lookup.mockRejectedValueOnce(new Error('private provider detail'));
    expect(await read()).toBeNull();
  });
});

describe('pipeline report historical query slimming', () => {
  it('preserves all-time pending rows and their full notes while hydrating only unresolved history', async () => {
    candidates = [
      task('old-pending', 'pending', { ariveLoanNumber: 'A-1', notesHistory: [{ author: 'Officer', message: 'Original note', date: '2025-01-01T00:00:00Z' }] }),
      task('old-processed', 'processed'),
      task('old-actioned', 'actioned'),
    ];
    processed = [{ ...task('processing', 'processed'), kind: TaskKind.SUBMIT_PROCESSING }];
    mocks.pendingStpDisposition.findMany.mockResolvedValue([{ plusOneTaskId: 'old-actioned' }]);
    const report = await getPipelineReport(filters);
    expect(report.totals.pendingStp).toBe(1);
    expect(report.bucketRows.pendingStp[0].id).toBe('old-pending');
    expect(report.bucketRows.pendingStp[0].fileDetails.task?.notes[0].message).toBe('Original note');
    expect(report.boardMetrics.pendingStp).toEqual({ volumeTotal: 100_000, units: 1 });
    const reads = mocks.task.findMany.mock.calls.map(([query]) => query as ReadQuery);
    const historical = reads.find(query => query.where?.kind === TaskKind.SUBMIT_PLUS_ONE)!;
    expect(historical.take).toBeUndefined();
    expect(historical.select.submissionData).toBeUndefined();
    expect(historical.where).toMatchObject({ loan: { OR: [
      { loanOfficerId: 'officer' }, { secondaryLoanOfficerId: 'officer' }, { visibilitySubmitterUserId: 'officer' },
    ] } });
    const hydration = reads.filter(query => query.select.submissionData && query.where?.id);
    expect(hydration).toHaveLength(1);
    expect(hydration[0].where?.id?.in).toEqual(['old-pending']);
  });

  it('preserves legacy alias priority and processing matching across different loan records', async () => {
    candidates = [
      task('legacy', 'first', { arriveLoanNumber: null, ariveLoanNumber: ' A 123 ' }),
      task('type-priority', 'second', { arriveLoanNumber: 123, ariveLoanNumber: 'A123' }),
    ];
    processed = [{ ...task('processing', 'third', { arriveNumber: 'A123' }), kind: TaskKind.SUBMIT_QC }];
    processed[0].loan.loanNumber = 'LOAN-first';
    const report = await getPipelineReport(filters);
    expect(report.bucketRows.pendingStp.map(row => row.id)).toEqual(['type-priority']);
    expect(report.totals.pendingStp).toBe(1);
  });

  it('reuses full selected-period records instead of fetching them again', async () => {
    candidates = [task('current')];
    period = candidates;
    const report = await getPipelineReport(filters);
    expect(report.totals.pendingStp).toBe(1);
    expect(mocks.task.findMany.mock.calls.some(([query]) => query.select.submissionData && query.where?.id)).toBe(false);
  });

  it('keeps a pending record beyond the previous 10,000-row history limit', async () => {
    candidates = Array.from({ length: 10_001 }, (_, index) => task(`old-${index}`));
    mocks.pendingStpDisposition.findMany.mockResolvedValue(candidates.slice(0, 10_000).map(row => ({ plusOneTaskId: row.id })));
    const report = await getPipelineReport(filters);
    expect(report.totals.pendingStp).toBe(1);
    expect(report.bucketRows.pendingStp[0].id).toBe('old-10000');
  });
});
