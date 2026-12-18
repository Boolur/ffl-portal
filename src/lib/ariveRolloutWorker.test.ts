import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
vi.mock('./prisma', () => ({ prisma: {} }));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('./ariveTransportPrisma', () => ({ isAriveBudgetReady: vi.fn() }));
vi.mock('@/lib/ariveCrypto', () => ({ decryptAriveCredentials: vi.fn() }));
import { AriveError } from './ariveClient';
import { AriveTransportError } from './ariveTransport';
import { syncAriveRolloutLoan, runDueAriveRolloutSyncs } from './ariveRolloutWorker';
import { enrollAriveRolloutBatch, verifyAriveRolloutIdentity, type AriveRolloutDeps } from './ariveRollout';

type Data = Record<string, unknown>;
const clone = <T,>(v: T): T => structuredClone(v);
const date = (value: string) => new Date(value);
const tracker = (name: string, status: string, at: string | null = null) => ({ name, currentTrackerStatus: { name: status, date: at }, trackerStatusesHistory: [] });
function harness() {
  vi.stubEnv('ARIVE_ROLLOUT_ENABLED', 'true'); vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('ARIVE_CANONICAL_APPLY_ENABLED', 'true');
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Tests must not use the network'); }));
  let time = date('2026-11-12T20:00:00Z');
  const initial = {
    row: { id: 'pipeline-other', loanId: 'loan-other', sourceTaskId: 'ordinary-task', version: 1,
      sheet: 'PIPELINE', pipelineStatus: 'PENDING_APPROVAL', statusChangedAt: date('2026-10-01'), movedAt: null as Date | null, archivedAt: null as Date | null, archivedById: null as string | null,
      titleStatus: 'NOT_STARTED', payoffStatus: 'NOT_STARTED', hoiStatus: 'NOT_STARTED', payoffOrderedAt: null, hoiOrderedAt: null,
      appraisalNeeded: null, appraisalOrderedAt: null, appraisalScheduledAt: null, appraisalBackAt: null,
      cdSent: false, cdWarningStartsAt: null, rateLock: false, rateLockExpiresAt: null, rateLockConfirmedAt: null,
      rateLockRequestedAt: null as Date | null, rateLockRequestedById: null as string | null, approvedWithConditionsAt: null, fundedAt: null as Date | null,
      estimatedSigningAt: null as Date | null, payoffExpiresAt: null as Date | null, missingItemsCurrentStatus: null,
      seniorProcessorId: 'senior', juniorProcessorId: 'junior', finalRevenue: 2000, projectedRevenue: 2100,
      firstPaymentAt: null as Date | null, sixthPaymentAt: null as Date | null,
      loan: { id: 'loan-other', loanNumber: '99999123', borrowerName: 'Synthetic Borrower', borrowerFirstName: 'Synthetic', borrowerLastName: 'Borrower',
        loanOfficer: { email: 'other@example.test' }, secondaryLoanOfficer: null as { email: string } | null, payrollCompRequests: [] as { id: string }[] },
    },
    sync: { id: 'sync-other', pipelineId: 'pipeline-other', enabled: true, enabledById: 'admin', workerOwner: 'GENERALIZED', workerGeneration: 1,
      connectionId: 'company', ariveLoanId: '99999123', ariveGuid: 'remote-other', verifiedOriginatorEmail: 'other@example.test', verifiedAt: date('2026-11-12'),
      enrollmentStatus: 'VERIFIED', enrollmentIssue: null as string | null, sourceStage: null as string | null, everFunded: false, operatorPaused: false,
      routingProvenance: {} as Data, snapshot: {} as Data, fieldSources: {} as Data, issues: [] as Data[], conflicts: [] as Data[], snapshotHash: null as string | null,
      collectedSnapshot: {} as Data, collectedAt: null as Date | null, manualRefreshRequestedAt: null as Date | null,
      lastAttemptAt: null as Date | null, lastSuccessAt: null as Date | null, nextAttemptAt: null as Date | null, lastError: null as string | null, failureCount: 0,
      leaseToken: null as string | null, leaseUntil: null as Date | null,
    },
    control: { id: 'company', collectionEnabled: true, applicationEnabled: true, enrollmentEnabled: true, enabledById: 'admin', generation: 1, enrollmentCursor: null as string | null, cohortLimit: 10 as number | null },
    notes: null as { contentHash: string; notes: unknown; syncedAt: Date } | null,
    audits: [] as Data[], practice: false,
  };
  let store = clone(initial); let transactionCount = 0; let beforeApply: (() => void) | undefined; let failNotesWrite = false; let activeLeases = 0; let enrolledCount = 0;
  type EnrollmentRow = typeof store.row & { ariveSync: typeof store.sync | null };
  const cursorRows = vi.fn(async (): Promise<EnrollmentRow[]> => [{ ...clone(store.row), ariveSync: clone(store.sync) }]);
  const newRows = vi.fn(async (): Promise<EnrollmentRow[]> => []);
  const mutate = (target: object, data: Data) => { for (const [key, value] of Object.entries(data)) (target as Data)[key] = value && typeof value === 'object' && 'increment' in value ? Number((target as Data)[key]) + Number(value.increment) : clone(value); };
  const client = {
    $executeRaw: vi.fn().mockResolvedValue(1),
    pilotAriveControl: { findUnique: vi.fn(async () => ({ enabled: false })) },
    ariveRolloutControl: { findUnique: vi.fn(async () => clone(store.control)), updateMany: vi.fn(async ({ data }: { data: Data }) => { mutate(store.control, data); return { count: 1 }; }) },
    arivePracticeLoan: { findFirst: vi.fn(async () => store.practice ? { ariveLoanId: store.sync.ariveLoanId } : null) },
    processingPipelineLoan: {
      findUnique: vi.fn(async (args?: { where: { id?: string; loanId?: string } }): Promise<EnrollmentRow | null> => { void args; return { ...clone(store.row), ariveSync: clone(store.sync) }; }),
      findMany: vi.fn(async (args?: { orderBy?: unknown }) => Array.isArray(args?.orderBy) ? newRows() : cursorRows()),
      updateMany: vi.fn(async ({ where, data }: { where: { version: number }; data: Data }) => { if (where.version !== store.row.version) return { count: 0 }; mutate(store.row, data); return { count: 1 }; }),
    },
    arivePipelineSync: {
      count: vi.fn(async ({ where }: { where: Data }) => 'leaseUntil' in where ? activeLeases : enrolledCount),
      findMany: vi.fn(async ({ where }: { where: { pipelineId: { notIn: string[] } } }) => where.pipelineId.notIn.includes(store.row.id) ? [] : [{ pipelineId: store.row.id }]),
      update: vi.fn(async ({ data }: { data: Data }) => { mutate(store.sync, data); return clone(store.sync); }),
      updateMany: vi.fn(async ({ where, data }: { where: { leaseToken?: string; workerOwner?: string; workerGeneration?: number; manualRefreshRequestedAt?: null }; data: Data }) => {
        if (where.leaseToken && where.leaseToken !== store.sync.leaseToken
          || where.workerOwner && where.workerOwner !== store.sync.workerOwner
          || where.workerGeneration !== undefined && where.workerGeneration !== store.sync.workerGeneration
          || where.manualRefreshRequestedAt === null && store.sync.manualRefreshRequestedAt !== null) return { count: 0 };
        mutate(store.sync, data); return { count: 1 };
      }),
      upsert: vi.fn(async ({ update }: { where?: { pipelineId: string }; create?: Data; update: Data }) => { mutate(store.sync, update); return clone(store.sync); }),
    },
    ariveLoanNotes: {
      findUnique: vi.fn(async () => clone(store.notes)),
      upsert: vi.fn(async ({ create }: { create: { notes: unknown; contentHash: string; syncedAt: Date } }) => { if (failNotesWrite) throw new Error('synthetic DB failure'); store.notes = clone(create); return create; }),
    },
    auditLog: { create: vi.fn(async ({ data }: { data: Data }) => { store.audits.push(clone(data)); return data; }) },
    task: { update: vi.fn(), create: vi.fn() }, loan: { create: vi.fn() }, notificationOutbox: { create: vi.fn() },
  };
  const db = { ...client, $transaction: vi.fn(async (work: (tx: typeof client) => Promise<unknown>) => {
    transactionCount++; if (transactionCount % 2 === 0) beforeApply?.(); const backup = clone(store);
    try { return await work(client); } catch (error) { store = backup; throw error; }
  }) };
  const remote = {
    details: { ariveLoanId: 99999123, sysGUID: 'remote-other', loanOriginatorEmail: 'other@example.test', loanBorrowers: [{ applicantType: 'Borrower', firstName: 'Synthetic', lastName: 'Borrower' }],
      currentLoanStatus: { status: 'APPLICATION_INTAKE', date: '2026-11-10', adverseReason: '' }, loanStatusHistory: [] as Data[], archiveIndicator: false, modifiedDateTime: '2026-11-12T19:00:00Z', keyDates: {}, lockDate: null as string | null },
    trackers: [tracker('TITLE', 'NOT_ORDERED'), tracker('HOI', 'NOT_ORDERED'), tracker('PAYOFFS', 'NOT_ORDERED'), tracker('APPRAISAL', 'NOT_ORDERED'), tracker('CD', 'NOT_SENT'), tracker('RATE_LOCK', 'None')],
    notes: [] as Data[], notesFailure: false, transportFailure: false,
  };
  const api = vi.fn(async (path: string, body?: object, method?: 'PATCH'): Promise<Data> => {
    if (body || method) throw new Error('Unexpected Arive write');
    if (remote.transportFailure) throw new AriveTransportError('BUDGET_EXHAUSTED', 'Synthetic budget exhausted', date('2026-11-12T21:00:00Z'));
    if (path.includes('searchField=')) return { rows: [{ ariveLoanId: 99999123, sysGUID: 'remote-other' }] };
    if (path.endsWith('/trackers')) return { loanTrackers: clone(remote.trackers) };
    if (path.includes('/notes?')) { if (remote.notesFailure) throw new AriveError('Synthetic notes failure'); return { count: remote.notes.length, loanNotes: clone(remote.notes) }; }
    if (path === '/loans/remote-other') return clone(remote.details);
    throw new Error('Unexpected path');
  });
  const session = vi.fn(async () => api); const budgetReady = vi.fn(async () => ({ ready: true, reason: null as string | null }));
  const deps: AriveRolloutDeps = { db: db as unknown as AriveRolloutDeps['db'], session, budgetReady, now: () => new Date(time) };
  return { get store() { return store; }, remote, db, client, session, api, deps, budgetReady, cursorRows, newRows,
    run: () => syncAriveRolloutLoan(store.row.id, deps), advance: () => { time = new Date(time.getTime() + 61 * 60_000); },
    beforeApply: (fn: () => void) => { beforeApply = fn; }, failNotes: () => { failNotesWrite = true; }, leases: (n: number) => { activeLeases = n; }, enrolled: (n: number) => { enrolledCount = n; },
  };
}
const note = (text: string) => ({ id: 1, text, createdByName: 'Synthetic processor', createdAt: '2026-11-12T19:00:00Z', updatedAt: '2026-11-12T19:00:00Z', nestedNotes: [] });

function enrollmentLanes() {
  const h = harness();
  type Row = Awaited<ReturnType<typeof h.cursorRows>>[number];
  const records = new Map<string, Row>();
  const candidate = (id: string, number: string, isNew: boolean) => {
    const row: Row = { ...clone(h.store.row), id, loanId: `loan-${id}`,
      loan: { ...clone(h.store.row.loan), id: `loan-${id}`, loanNumber: number },
      ariveSync: isNew ? null : { ...clone(h.store.sync), pipelineId: id, ariveLoanId: number, enabled: false, enrollmentStatus: 'REVIEW' } };
    records.set(id, row); return clone(row);
  };
  h.client.processingPipelineLoan.findUnique.mockImplementation(async args => clone(records.get(args?.where.id ?? '') ?? null));
  h.client.arivePipelineSync.upsert.mockImplementation(async args => {
    const row = records.get(args.where!.pipelineId)!;
    row.ariveSync = { ...clone(h.store.sync), ...(row.ariveSync ?? {}), ...clone(args.update), pipelineId: row.id };
    return clone(row.ariveSync);
  });
  h.client.arivePipelineSync.count.mockImplementation(async () => [...records.values()].filter(row => row.ariveSync?.enabled).length);
  h.api.mockImplementation(async path => {
    const number = path.includes('?') ? new URL(`https://example.test${path}`).searchParams.get('searchValue') : path.replace('/loans/remote-', '');
    const row = [...records.values()].find(row => row.loan.loanNumber === number);
    if (!row) throw new Error('Unexpected synthetic loan read');
    const details = { ...clone(h.remote.details), ariveLoanId: Number(number), sysGUID: `remote-${number}` };
    return path.includes('?') ? { count: 1, rows: [details] } : details;
  });
  return { ...h, records, candidate };
}
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('generalized worker isolation and atomic application', () => {
  it('leaves scheduled, inline and enrollment reads to the active Pilot collector', async () => {
    const h = harness();
    h.client.pilotAriveControl.findUnique.mockResolvedValue({ enabled: true });
    expect(await h.run()).toMatchObject({ skipped: true });
    expect(await runDueAriveRolloutSyncs(h.deps)).toEqual({ checked: 0, succeeded: 0, failed: 0 });
    expect(await enrollAriveRolloutBatch(h.deps)).toMatchObject({ scanned: 0, verified: 0, skipped: true });
    expect(h.session).not.toHaveBeenCalled();
    expect(h.client.arivePipelineSync.update).not.toHaveBeenCalled();
    expect(h.client.arivePipelineSync.upsert).not.toHaveBeenCalled();
    expect(h.client.processingPipelineLoan.updateMany).not.toHaveBeenCalled();
  });
  it('refuses a claim if ownership changes after preflight or cannot be determined', async () => {
    const h = harness();
    h.client.pilotAriveControl.findUnique.mockResolvedValueOnce({ enabled: false }).mockResolvedValue({ enabled: true });
    expect(await h.run()).toMatchObject({ skipped: true });
    h.client.pilotAriveControl.findUnique.mockRejectedValueOnce(new Error('control unavailable'));
    await expect(h.run()).rejects.toThrow('control unavailable');
    expect(h.client.arivePipelineSync.update).not.toHaveBeenCalled();
    expect(h.session).not.toHaveBeenCalled();
  });
  it('does not enroll a newly discovered file if Pilot takes ownership during verification', async () => {
    const h = enrollmentLanes();
    h.cursorRows.mockResolvedValueOnce([h.candidate('new', '99999123', true)]);
    const read = h.api.getMockImplementation()!;
    h.api.mockImplementation(async path => {
      const result = await read(path);
      if (!path.includes('?')) h.client.pilotAriveControl.findUnique.mockResolvedValue({ enabled: true });
      return result;
    });
    expect(await enrollAriveRolloutBatch(h.deps)).toMatchObject({ verified: 0, review: 0 });
    expect(h.api).toHaveBeenCalledTimes(2);
    expect(h.client.arivePipelineSync.upsert).not.toHaveBeenCalled();
  });
  it.each(['reading', 'publishing'])('discards a staff read when Pilot takes ownership during %s', async phase => {
    const h = harness();
    const requestedAt = date('2026-11-12T19:59:00Z');
    h.store.sync.manualRefreshRequestedAt = requestedAt;
    const activate = () => h.client.pilotAriveControl.findUnique.mockResolvedValue({ enabled: true });
    if (phase === 'publishing') h.beforeApply(activate);
    else h.api.mockImplementationOnce(async () => { activate(); return clone(h.remote.details); });
    expect(await h.run()).toMatchObject({ skipped: true });
    expect(h.api).toHaveBeenCalledTimes(phase === 'publishing' ? 4 : 1);
    expect(h.store.sync).toMatchObject({ manualRefreshRequestedAt: requestedAt, leaseToken: null, leaseUntil: null, failureCount: 0, collectedAt: null });
    expect(h.client.processingPipelineLoan.updateMany).not.toHaveBeenCalled();
    expect(h.client.ariveLoanNotes.upsert).not.toHaveBeenCalled();
    expect(h.client.auditLog.create).not.toHaveBeenCalled();
  });
  it('is off by default and never claims legacy-owned rows', async () => {
    const h = harness(); vi.stubEnv('ARIVE_ROLLOUT_ENABLED', 'false'); expect(await h.run()).toMatchObject({ skipped: true }); expect(h.db.$transaction).not.toHaveBeenCalled();
    vi.stubEnv('ARIVE_ROLLOUT_ENABLED', 'true'); h.store.sync.workerOwner = 'LEGACY'; expect(await h.run()).toMatchObject({ skipped: true }); expect(h.session).not.toHaveBeenCalled();
  });
  it('requires the provider budget before reads and globally caps active file leases', async () => {
    const h = harness(); h.budgetReady.mockResolvedValueOnce({ ready: false, reason: 'Quota not confirmed' }); await expect(h.run()).rejects.toThrow('Quota not confirmed');
    h.leases(2); expect(await h.run()).toMatchObject({ skipped: true }); expect(h.api).not.toHaveBeenCalled();
  });
  it('applies a different verified loan and independent notes using GET only, without touching tasks or financial approvals', async () => {
    const h = harness(); h.remote.details.currentLoanStatus.status = 'DOCS_SIGNED'; h.remote.trackers[0] = tracker('TITLE', 'RECEIVED'); h.remote.notes = [note('Pending Items: revised paystub')];
    expect(await h.run()).toMatchObject({ success: true, applied: true });
    expect(h.store.row).toMatchObject({ pipelineStatus: 'DOCS_OUT', titleStatus: 'RECEIVED', missingItemsCurrentStatus: 'revised paystub', finalRevenue: 2000, seniorProcessorId: 'senior' });
    expect(h.store.notes?.notes).toEqual([expect.objectContaining({ id: '1', text: 'Pending Items: revised paystub' })]);
    expect(h.store.sync.sourceStage).toBe('DOCS_SIGNED'); expect(h.store.sync.snapshot.managed).toMatchObject({ sheet: 'PIPELINE', pipelineStatus: 'DOCS_OUT', rateLock: false });
    expect(h.api.mock.calls.every(c => c[1] === undefined && c[2] === undefined)).toBe(true); expect(h.client.task.create).not.toHaveBeenCalled(); expect(h.client.task.update).not.toHaveBeenCalled(); expect(h.client.notificationOutbox.create).not.toHaveBeenCalled();
  });
  it('collects a preview without advancing applied snapshot, ownership, notes or row version', async () => {
    const h = harness(); h.store.control.applicationEnabled = false; h.remote.details.currentLoanStatus.status = 'SUSPENDED'; h.remote.notes = [note('Pending Items: insurance')];
    const before = clone(h.store.row); expect(await h.run()).toMatchObject({ applied: false }); expect(h.store.row).toEqual(before);
    expect(h.store.sync.collectedSnapshot).toMatchObject({ source: { stage: 'SUSPENDED' }, structuredValues: { pendingItems: 'insurance' } });
    for (const key of ['snapshot', 'fieldSources', 'routingProvenance'] as const) expect(h.store.sync[key]).toEqual({});
    expect(h.store.sync.lastSuccessAt).toBeNull(); expect(h.store.sync.sourceStage).toBeNull(); expect(h.store.notes).toBeNull(); expect(h.store.audits).toHaveLength(0);
  });
  it.each([undefined, 'false'])('cannot write shared loans without the explicit production release (%s)', async flag => {
    const h = harness(); vi.stubEnv('ARIVE_CANONICAL_APPLY_ENABLED', flag);
    h.remote.details.currentLoanStatus.status = 'LOAN_FUNDED'; h.remote.notes = [note('Pending Items: pilot only')];
    const before = clone(h.store.row);
    expect(await h.run()).toMatchObject({ success: true, applied: false });
    expect(h.store.row).toEqual(before); expect(h.store.sync.collectedSnapshot).toMatchObject({ source: { stage: 'LOAN_FUNDED' } });
    expect(h.store.sync.lastSuccessAt).toBeNull(); expect(h.store.sync.snapshot).toEqual({});
    expect(h.client.processingPipelineLoan.updateMany).not.toHaveBeenCalled(); expect(h.store.notes).toBeNull();
    expect(h.store.audits).toHaveLength(0); expect(h.client.task.update).not.toHaveBeenCalled(); expect(h.client.notificationOutbox.create).not.toHaveBeenCalled();
  });
  it('rechecks shared-write authorization immediately before committing an in-flight read', async () => {
    const h = harness(); const before = clone(h.store.row);
    h.remote.details.currentLoanStatus.status = 'SUSPENDED';
    h.beforeApply(() => vi.stubEnv('ARIVE_CANONICAL_APPLY_ENABLED', 'false'));
    expect(await h.run()).toMatchObject({ success: true, applied: false });
    expect(h.store.row).toEqual(before); expect(h.store.sync.snapshot).toEqual({});
    expect(h.client.processingPipelineLoan.updateMany).not.toHaveBeenCalled(); expect(h.store.notes).toBeNull();
  });
  it('repeats an identical refresh without additional version, audit or notes write', async () => {
    const h = harness(); await h.run(); const version = h.store.row.version; const auditCount = h.store.audits.length; const noteWrites = h.client.ariveLoanNotes.upsert.mock.calls.length;
    h.advance(); expect(await h.run()).toMatchObject({ changed: false }); expect(h.store.row.version).toBe(version); expect(h.store.audits).toHaveLength(auditCount); expect(h.client.ariveLoanNotes.upsert).toHaveBeenCalledTimes(noteWrites);
  });
  it.each(['pause', 'owner', 'generation', 'control generation', 'practice'])('fences an in-flight read after %s changes', async change => {
    const h = harness(); h.beforeApply(() => {
      if (change === 'pause') h.store.sync.enabled = false;
      if (change === 'owner') h.store.sync.workerOwner = 'LEGACY';
      if (change === 'generation') h.store.sync.workerGeneration++;
      if (change === 'control generation') h.store.control.generation++;
      if (change === 'practice') h.store.practice = true;
    });
    expect(await h.run()).toMatchObject({ skipped: true }); expect(h.client.processingPipelineLoan.updateMany).not.toHaveBeenCalled(); expect(h.store.notes).toBeNull();
  });
  it.each(['identity', 'notes', 'transaction'])('retains applied data on %s failure', async failure => {
    const h = harness(); const before = clone(h.store.row);
    if (failure === 'identity') h.remote.details.loanOriginatorEmail = 'outside@example.test';
    if (failure === 'notes') h.remote.notesFailure = true;
    if (failure === 'transaction') h.failNotes();
    expect(await h.run()).toMatchObject({ success: false }); expect(h.store.row).toEqual(before); expect(h.store.notes).toBeNull(); expect(h.store.sync.lastSuccessAt).toBeNull(); expect(h.store.audits).toHaveLength(0);
  });
  it('remembers collection-only funding after later source history is truncated', async () => {
    const h = harness(); h.store.control.applicationEnabled = false; h.remote.details.currentLoanStatus.status = 'LOAN_FUNDED'; await h.run();
    expect(h.store.sync.everFunded).toBe(false); expect(h.store.sync.collectedSnapshot.everFunded).toBe(true);
    h.advance(); h.store.control.applicationEnabled = true; h.remote.details.currentLoanStatus.status = 'SUSPENDED'; await h.run();
    expect(h.store.row.sheet).toBe('PIPELINE'); expect(h.store.sync.everFunded).toBe(true); expect(h.store.sync.issues).toContainEqual(expect.objectContaining({ code: 'FUNDED_REVERSAL_REVIEW' }));
  });
  it('recognizes existing approved financial history without relying on the current folder', async () => {
    const h = harness(); h.store.row.loan.payrollCompRequests = [{ id: 'approved-finance' }]; h.remote.details.currentLoanStatus = { status: 'APPLICATION_INTAKE', date: '2026-11-10', adverseReason: 'APP_WITHDRAWN_BY_BORROWER' };
    await h.run(); expect(h.store.row.archivedAt).toBeNull(); expect(h.store.sync.everFunded).toBe(true);
  });
  it('fills only missing payment dates and retains final revenue on funding', async () => {
    const h = harness(); h.store.row.firstPaymentAt = date('2027-01-01'); h.remote.details.currentLoanStatus.status = 'LOAN_FUNDED'; await h.run();
    expect(h.store.row).toMatchObject({ sheet: 'FUNDING', firstPaymentAt: date('2027-01-01'), sixthPaymentAt: date('2027-05-10'), finalRevenue: 2000 });
  });
  it('clears a headed date and checks missing information after that clear', async () => {
    const h = harness(); h.store.row.estimatedSigningAt = date('2026-11-15'); h.remote.details.currentLoanStatus.status = 'DOCS_SIGNED'; h.remote.notes = [note('Scheduled Signing: clear')]; await h.run();
    expect(h.store.row.estimatedSigningAt).toBeNull(); expect(h.store.sync.issues).toContainEqual(expect.objectContaining({ code: 'MISSING_SIGNING_DATE' }));
  });
  it('does not let an old lock clear a newer portal request', async () => {
    const h = harness(); h.store.row.rateLockRequestedAt = date('2026-11-12T10:00:00Z'); h.store.row.rateLockRequestedById = 'manager'; h.remote.details.lockDate = '2026-11-10'; h.remote.trackers[5] = tracker('RATE_LOCK', 'Locked'); await h.run();
    expect(h.store.row.rateLockRequestedAt).toEqual(date('2026-11-12T10:00:00Z'));
  });
  it('stops a scheduler wave on global budget exhaustion and does not spin on the same file', async () => {
    const h = harness(); h.remote.transportFailure = true; expect(await runDueAriveRolloutSyncs(h.deps)).toMatchObject({ checked: 1, failed: 1 });
    expect(h.client.arivePipelineSync.findMany).toHaveBeenCalledTimes(1); expect(h.store.sync.nextAttemptAt).toEqual(date('2026-11-12T21:00:00Z'));
  });
  it.each(['PIPELINE', 'RESTRUCTURE'])('makes a successfully read %s file due after one minute', async sheet => {
    const h = harness(); h.store.row.sheet = sheet;
    if (sheet === 'RESTRUCTURE') h.remote.details.currentLoanStatus.status = 'SUSPENDED';
    expect(await h.run()).toMatchObject({ success: true, applied: true });
    expect(h.store.sync.nextAttemptAt).toEqual(date('2026-11-12T20:01:00Z'));
  });
  it('keeps funded files on the hourly schedule', async () => {
    const h = harness(); h.remote.details.currentLoanStatus.status = 'LOAN_FUNDED';
    await h.run();
    expect(h.store.row.sheet).toBe('FUNDING');
    expect(h.store.sync.nextAttemptAt).toEqual(date('2026-11-12T21:00:00Z'));
  });
  it.each([[0, 5], [1, 10], [4, 60], [15, 60]])('preserves failure backoff for %i previous failures', async (failures, minutes) => {
    const h = harness(); h.store.sync.failureCount = failures; h.remote.notesFailure = true;
    expect(await h.run()).toMatchObject({ success: false });
    expect(h.store.sync.nextAttemptAt).toEqual(new Date(date('2026-11-12T20:00:00Z').getTime() + minutes * 60_000));
  });
  it('prioritizes the oldest manual request, then oldest due file, within two-file waves', async () => {
    const h = harness(); await runDueAriveRolloutSyncs(h.deps);
    expect(h.client.arivePipelineSync.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [
        { manualRefreshRequestedAt: { sort: 'asc', nulls: 'last' } },
        { nextAttemptAt: { sort: 'asc', nulls: 'first' } },
        { pipelineId: 'asc' },
      ], take: 2,
    }));
  });
  it('can process more than fifty due files but bounds one invocation at five hundred', async () => {
    const h = harness();
    h.client.arivePipelineSync.findMany.mockImplementation(async ({ where }) => {
      const id = `synthetic-${where.pipelineId.notIn.length}`;
      h.store.row.id = id; h.store.sync.pipelineId = id;
      h.store.sync.lastAttemptAt = null; h.store.sync.nextAttemptAt = null;
      return [{ pipelineId: id }];
    });
    expect(await runDueAriveRolloutSyncs(h.deps)).toEqual({ checked: 500, succeeded: 500, failed: 0 });
    expect(h.client.arivePipelineSync.findMany).toHaveBeenCalledTimes(500);
    expect(h.client.arivePipelineSync.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 1 }));
  });
  it.each([29_000, 74_000, 75_000])('does not start another wave with only %i milliseconds left in the invocation', async remaining => {
    const h = harness();
    expect(await runDueAriveRolloutSyncs({ ...h.deps, deadlineMs: Date.now() + remaining })).toEqual({ checked: 0, succeeded: 0, failed: 0 });
    expect(h.client.arivePipelineSync.findMany).not.toHaveBeenCalled();
    expect(h.api).not.toHaveBeenCalled();
  });
  it('rechecks wave headroom after a delayed due query before claiming any file', async () => {
    const h = harness(); const started = Date.now(); const wallClock = vi.spyOn(Date, 'now').mockReturnValue(started);
    h.client.arivePipelineSync.findMany.mockImplementationOnce(async () => { wallClock.mockReturnValue(started + 76_000); return [{ pipelineId: h.store.row.id }]; });
    expect(await runDueAriveRolloutSyncs({ ...h.deps, deadlineMs: started + 150_000 })).toEqual({ checked: 0, succeeded: 0, failed: 0 });
    expect(h.db.$transaction).not.toHaveBeenCalled(); expect(h.api).not.toHaveBeenCalled();
  });
  it.each([0, 2])('defers a partial read at the shared deadline without changing %i prior failures', async failures => {
    const h = harness(); const started = Date.now(); const wallClock = vi.spyOn(Date, 'now').mockReturnValue(started);
    const pendingAt = date('2026-11-12T19:59:00Z'); h.store.sync.manualRefreshRequestedAt = pendingAt;
    h.store.sync.failureCount = failures; h.store.sync.lastError = failures ? 'Previous provider failure' : null;
    h.store.sync.snapshot = { lastComplete: 'retained' }; h.store.sync.collectedSnapshot = { lastCompleteCollection: 'retained' };
    h.store.sync.lastSuccessAt = date('2026-11-12T19:00:00Z'); h.store.sync.collectedAt = date('2026-11-12T19:00:00Z');
    const before = clone(h.store.row); const previousSync = clone(h.store.sync); let calls = 0;
    const api = h.api.getMockImplementation()!;
    h.api.mockImplementation(async (...args) => { const result = await api(...args); if (++calls === 2) wallClock.mockReturnValue(started + 125_000); return result; });
    expect(await syncAriveRolloutLoan(h.store.row.id, { ...h.deps, deadlineMs: started + 150_000 })).toMatchObject({ success: false, deferred: true, localDeadline: true });
    expect(h.api).toHaveBeenCalledTimes(2); expect(h.store.row).toEqual(before);
    expect(h.store.sync).toMatchObject({ snapshot: previousSync.snapshot, collectedSnapshot: previousSync.collectedSnapshot,
      collectedAt: previousSync.collectedAt, lastSuccessAt: previousSync.lastSuccessAt, failureCount: failures, lastError: previousSync.lastError,
      manualRefreshRequestedAt: pendingAt, nextAttemptAt: date('2026-11-12T20:01:00Z'), leaseToken: null, leaseUntil: null });
    expect(h.store.notes).toBeNull(); expect(h.store.audits).toHaveLength(0);
  });
  it('does not count a local scheduling deferral as a failed provider read', async () => {
    const h = harness(); const started = Date.now(); const wallClock = vi.spyOn(Date, 'now').mockReturnValue(started);
    h.api.mockImplementationOnce(async () => { wallClock.mockReturnValue(started + 125_000); return clone(h.remote.details); });
    expect(await runDueAriveRolloutSyncs({ ...h.deps, deadlineMs: started + 150_000 })).toEqual({ checked: 1, succeeded: 0, failed: 0 });
    expect(h.store.sync.failureCount).toBe(0); expect(h.store.sync.nextAttemptAt).toEqual(date('2026-11-12T20:01:00Z'));
    expect(h.client.arivePipelineSync.findMany).toHaveBeenCalledTimes(1);
  });
  it('keeps an independent overlong loan read on the genuine failure backoff', async () => {
    const h = harness(); h.api.mockImplementationOnce(async () => { h.advance(); return clone(h.remote.details); });
    expect(await h.run()).toMatchObject({ success: false, deferred: false, localDeadline: false });
    expect(h.store.sync).toMatchObject({ failureCount: 1, nextAttemptAt: date('2026-11-12T21:06:00Z'), leaseToken: null, leaseUntil: null });
    expect(h.store.sync.lastError).toContain('exceeded its time budget');
    expect(h.client.processingPipelineLoan.updateMany).not.toHaveBeenCalled();
  });
  it('retains a failed manual request without letting it bypass retry backoff', async () => {
    const h = harness(); h.store.sync.manualRefreshRequestedAt = date('2026-11-12T19:59:00Z'); h.remote.notesFailure = true;
    await h.run(); expect(h.store.sync.manualRefreshRequestedAt).toEqual(date('2026-11-12T19:59:00Z')); const requests = h.api.mock.calls.length;
    expect(await h.run()).toMatchObject({ skipped: true }); expect(h.api).toHaveBeenCalledTimes(requests);
  });
  it.each(['old funding', 'manual archive'])('retries a deferred %s manual refresh after cooldown and consumes it only on success', async kind => {
    const h = harness();
    if (kind === 'old funding') {
      h.store.row.sheet = 'FUNDING'; h.store.row.fundedAt = date('2026-05-10');
      h.remote.details.currentLoanStatus = { status: 'LOAN_FUNDED', date: '2026-05-10', adverseReason: '' };
    } else h.store.row.archivedAt = date('2026-11-10');
    h.store.sync.manualRefreshRequestedAt = date('2026-11-12T19:59:00Z'); h.remote.transportFailure = true;
    expect(await h.run()).toMatchObject({ success: false, deferred: true });
    expect(h.store.sync.manualRefreshRequestedAt).toEqual(date('2026-11-12T19:59:00Z'));
    expect(h.store.sync.nextAttemptAt).toEqual(date('2026-11-12T21:00:00Z'));
    expect(await h.run()).toMatchObject({ skipped: true });
    h.advance(); h.remote.transportFailure = false;
    expect(await h.run()).toMatchObject({ success: true, applied: true });
    expect(h.store.sync.manualRefreshRequestedAt).toBeNull();
    h.advance(); expect(await h.run()).toMatchObject({ skipped: true });
  });
  it('does not overwrite a newer pending request while restoring a failed one', async () => {
    const h = harness(); h.store.sync.manualRefreshRequestedAt = date('2026-11-12T19:59:00Z'); h.remote.notesFailure = true;
    h.beforeApply(() => { h.store.sync.manualRefreshRequestedAt = date('2026-11-12T20:00:01Z'); });
    expect(await h.run()).toMatchObject({ success: false });
    expect(h.store.sync.manualRefreshRequestedAt).toEqual(date('2026-11-12T20:00:01Z'));
  });
  it.each(['pause', 'generation'])('does not restore a failed manual request after %s fences its lease', async change => {
    const h = harness(); h.store.sync.manualRefreshRequestedAt = date('2026-11-12T19:59:00Z'); h.remote.notesFailure = true;
    h.beforeApply(() => { if (change === 'pause') { h.store.sync.enabled = false; h.store.sync.leaseToken = null; } else h.store.sync.workerGeneration++; });
    expect(await h.run()).toMatchObject({ success: false });
    expect(h.store.sync.manualRefreshRequestedAt).toBeNull();
    expect(h.store.sync.failureCount).toBe(0);
  });
  it('preserves a new manual refresh queued after the current read began', async () => {
    const h = harness(); h.beforeApply(() => { h.store.sync.manualRefreshRequestedAt = date('2026-11-12T20:00:01Z'); });
    await h.run(); expect(h.store.sync.manualRefreshRequestedAt).toEqual(date('2026-11-12T20:00:01Z'));
  });
});

describe('existing-portal enrollment', () => {
  it('discovers a new UUID behind the cursor without waiting for a backlog wrap', async () => {
    const h = enrollmentLanes(); h.store.control.enrollmentCursor = 'pipeline-500';
    const newest = h.candidate('pipeline-001', '99999001', true);
    const older = h.candidate('pipeline-900', '99999900', false);
    h.newRows.mockResolvedValueOnce([newest]); h.cursorRows.mockResolvedValueOnce([older]);
    expect(await enrollAriveRolloutBatch(h.deps)).toMatchObject({ scanned: 2, verified: 2 });
    expect(h.records.get(newest.id)?.ariveSync).toMatchObject({ enabled: true, enrollmentStatus: 'VERIFIED' });
    expect(h.api.mock.calls[0][0]).toContain('searchValue=99999001');
    expect(h.client.processingPipelineLoan.findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: { AND: expect.arrayContaining([{ ariveSync: { is: null } }]) }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 5,
    }));
    expect(h.client.processingPipelineLoan.findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: { AND: expect.arrayContaining([{ id: { gt: 'pipeline-500' } }]) }, orderBy: { id: 'asc' }, take: 99,
    }));
    expect(h.store.control.enrollmentCursor).toBeNull();
  });
  it('interleaves older retries with new submissions and reserves cursor space within one hundred candidates', async () => {
    const h = enrollmentLanes(); h.store.control.cohortLimit = null;
    const newest = Array.from({ length: 5 }, (_, index) => h.candidate(`new-${index}`, String(99999000 + index), true));
    const older = Array.from({ length: 95 }, (_, index) => h.candidate(`old-${String(index).padStart(3, '0')}`, String(99999100 + index), false));
    h.newRows.mockResolvedValueOnce(newest); h.cursorRows.mockResolvedValueOnce(older);
    expect(await enrollAriveRolloutBatch(h.deps)).toMatchObject({ scanned: 100, verified: 100 });
    const searched = h.api.mock.calls.map(call => call[0]).filter(path => path.includes('searchValue='));
    expect(searched.slice(0, 4)).toEqual([
      expect.stringContaining('searchValue=99999000'), expect.stringContaining('searchValue=99999100'),
      expect.stringContaining('searchValue=99999001'), expect.stringContaining('searchValue=99999101'),
    ]);
    expect(h.client.processingPipelineLoan.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 95 }));
    expect(h.store.control.enrollmentCursor).toBe('old-094');
  });
  it('deduplicates a new row appearing in the cursor batch while advancing only cursor positions', async () => {
    const h = enrollmentLanes(); const newest = h.candidate('pipeline-900', '99999900', true);
    h.newRows.mockResolvedValueOnce([newest]); h.cursorRows.mockResolvedValueOnce([newest]);
    expect(await enrollAriveRolloutBatch(h.deps)).toMatchObject({ scanned: 1, verified: 1 });
    expect(h.api).toHaveBeenCalledTimes(2); expect(h.client.arivePipelineSync.upsert).toHaveBeenCalledTimes(1);
    expect(h.store.control.enrollmentCursor).toBeNull();
  });
  it('does not advance the cursor when a completed priority read consumes the remaining headroom', async () => {
    const h = enrollmentLanes(); const started = Date.now(); const wallClock = vi.spyOn(Date, 'now').mockReturnValue(started);
    h.store.control.enrollmentCursor = 'pipeline-500';
    const newest = h.candidate('pipeline-001', '99999001', true); const older = h.candidate('pipeline-900', '99999900', false);
    h.newRows.mockResolvedValueOnce([newest]); h.cursorRows.mockResolvedValueOnce([older]);
    const api = h.api.getMockImplementation()!;
    h.api.mockImplementation(async (...args) => { const result = await api(...args); wallClock.mockReturnValue(started + 76_000); return result; });
    expect(await enrollAriveRolloutBatch({ ...h.deps, deadlineMs: started + 150_000 })).toMatchObject({ scanned: 1, verified: 1 });
    expect(h.store.control.enrollmentCursor).toBe('pipeline-500');
    expect(h.client.ariveRolloutControl.updateMany).not.toHaveBeenCalled();
    expect(h.records.get(older.id)?.ariveSync?.enrollmentStatus).toBe('REVIEW');
  });
  it('keeps partial cursor progress separate from the number of priority candidates scanned', async () => {
    const h = enrollmentLanes(); const started = Date.now(); const wallClock = vi.spyOn(Date, 'now').mockReturnValue(started);
    const newest = Array.from({ length: 3 }, (_, index) => h.candidate(`new-${index}`, String(99999000 + index), true));
    const older = Array.from({ length: 3 }, (_, index) => h.candidate(`old-${index}`, String(99999100 + index), false));
    h.newRows.mockResolvedValueOnce(newest); h.cursorRows.mockResolvedValueOnce(older);
    const api = h.api.getMockImplementation()!; let reads = 0;
    h.api.mockImplementation(async (...args) => { const result = await api(...args); if (++reads === 6) wallClock.mockReturnValue(started + 76_000); return result; });
    expect(await enrollAriveRolloutBatch({ ...h.deps, deadlineMs: started + 150_000 })).toMatchObject({ scanned: 3, verified: 3 });
    expect(h.store.control.enrollmentCursor).toBe('old-0');
    expect(h.records.get('old-1')?.ariveSync?.enrollmentStatus).toBe('REVIEW');
    expect(h.records.get('new-2')?.ariveSync).toBeNull();
  });
  it('does not reset an exhausted cursor if discovery queries consume the remaining headroom', async () => {
    const h = enrollmentLanes(); const started = Date.now(); const wallClock = vi.spyOn(Date, 'now').mockReturnValue(started);
    h.store.control.enrollmentCursor = 'pipeline-500';
    h.newRows.mockResolvedValueOnce([h.candidate('pipeline-001', '99999001', true)]);
    h.cursorRows.mockImplementationOnce(async () => { wallClock.mockReturnValue(started + 76_000); return []; });
    expect(await enrollAriveRolloutBatch({ ...h.deps, deadlineMs: started + 150_000 })).toMatchObject({ scanned: 0 });
    expect(h.store.control.enrollmentCursor).toBe('pipeline-500'); expect(h.api).not.toHaveBeenCalled();
    expect(h.client.ariveRolloutControl.updateMany).not.toHaveBeenCalled();
  });
  it.each(['transport', 'cohort', 'deadline'])('retains both lanes when %s prevents the first priority read', async cause => {
    const h = enrollmentLanes(); h.store.control.enrollmentCursor = 'pipeline-500';
    const newest = h.candidate('pipeline-001', '99999001', true); const older = h.candidate('pipeline-900', '99999900', false);
    h.newRows.mockResolvedValueOnce([newest]); h.cursorRows.mockResolvedValueOnce([older]);
    if (cause === 'transport') h.api.mockRejectedValueOnce(new AriveTransportError('BUDGET_EXHAUSTED', 'Synthetic budget exhausted'));
    if (cause === 'cohort') h.store.control.cohortLimit = 0;
    const deps = cause === 'deadline' ? { ...h.deps, deadlineMs: Date.now() + 74_000 } : h.deps;
    expect(await enrollAriveRolloutBatch(deps)).toMatchObject({ scanned: 0, verified: 0 });
    expect(h.store.control.enrollmentCursor).toBe('pipeline-500'); expect(h.client.arivePipelineSync.upsert).not.toHaveBeenCalled();
  });
  it.each(['operator pause', 'global pause', 'legacy ownership', 'practice'])('retains priority verification fences after %s changes during a read', async cause => {
    const h = enrollmentLanes(); const newest = h.candidate('pipeline-001', '99999001', true);
    h.newRows.mockResolvedValueOnce([newest]); h.cursorRows.mockResolvedValueOnce([]);
    const api = h.api.getMockImplementation()!;
    h.api.mockImplementationOnce(async (...args) => {
      const row = h.records.get(newest.id)!;
      if (cause === 'operator pause') row.ariveSync = { ...clone(h.store.sync), operatorPaused: true };
      if (cause === 'global pause') { h.store.control.enrollmentEnabled = false; h.store.control.generation++; }
      if (cause === 'legacy ownership') row.ariveSync = { ...clone(h.store.sync), workerOwner: 'LEGACY' };
      if (cause === 'practice') h.store.practice = true;
      return api(...args);
    });
    expect(await enrollAriveRolloutBatch(h.deps)).toMatchObject({ verified: 0 });
    if (cause === 'practice') expect(h.records.get(newest.id)?.ariveSync).toMatchObject({ enabled: false, enrollmentStatus: 'EXCLUDED' });
    else expect(h.client.arivePipelineSync.upsert).not.toHaveBeenCalled();
  });
  it.each([false, true])('retries the same transport-deferred enrollment candidate (prior scanned: %s)', async prior => {
    const h = harness(); h.store.sync.enrollmentStatus = 'PENDING'; h.store.sync.enabled = false;
    h.store.control.enrollmentCursor = 'pipeline-before'; h.remote.transportFailure = true;
    const candidate = { ...clone(h.store.row), ariveSync: clone(h.store.sync) };
    h.cursorRows.mockResolvedValueOnce(prior
      ? [{ ...clone(candidate), id: 'pipeline-checked', ariveSync: { ...clone(h.store.sync), enabled: true, enrollmentStatus: 'VERIFIED' } }, candidate]
      : [candidate]);
    expect(await enrollAriveRolloutBatch(h.deps)).toMatchObject({ scanned: prior ? 1 : 0, verified: 0 });
    expect(h.store.control.enrollmentCursor).toBe(prior ? 'pipeline-checked' : 'pipeline-before');
    expect(h.client.arivePipelineSync.upsert).not.toHaveBeenCalled();
  });
  it('scans one hundred candidates and advances the cursor until the final partial batch', async () => {
    const h = harness();
    const candidates = Array.from({ length: 100 }, (_, index) => ({ ...clone(h.store.row), id: `pipeline-${String(index).padStart(3, '0')}`, ariveSync: clone(h.store.sync) }));
    h.cursorRows.mockResolvedValueOnce(candidates);
    expect(await enrollAriveRolloutBatch(h.deps)).toMatchObject({ scanned: 100, verified: 0 });
    expect(h.client.processingPipelineLoan.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 100 }));
    expect(h.store.control.enrollmentCursor).toBe('pipeline-099');
    h.cursorRows.mockResolvedValueOnce([{ ...clone(h.store.row), id: 'pipeline-100', ariveSync: clone(h.store.sync) }]);
    expect(await enrollAriveRolloutBatch(h.deps)).toMatchObject({ scanned: 1 });
    expect(h.client.processingPipelineLoan.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { AND: expect.arrayContaining([{ id: { gt: 'pipeline-099' } }]) }, take: 100,
    }));
    expect(h.store.control.enrollmentCursor).toBeNull();
    expect(h.api).not.toHaveBeenCalled();
  });
  it('does not take a legacy row or create any new loan/task records', async () => {
    const h = harness(); h.store.sync.workerOwner = 'LEGACY'; expect(await enrollAriveRolloutBatch(h.deps)).toMatchObject({ verified: 0 });
    expect(h.api).not.toHaveBeenCalled(); expect(h.client.loan.create).not.toHaveBeenCalled(); expect(h.client.task.create).not.toHaveBeenCalled();
  });
  it('verifies the loan ID, permanent ID, borrower and assigned originator before enabling', async () => {
    const h = harness(); h.store.sync.enrollmentStatus = 'PENDING'; h.store.sync.enabled = false;
    expect(await enrollAriveRolloutBatch(h.deps)).toMatchObject({ verified: 1 }); expect(h.store.sync).toMatchObject({ enabled: true, enrollmentStatus: 'VERIFIED', verifiedOriginatorEmail: 'other@example.test' });
  });
  it.each([
    { label: 'zero rows', result: { rows: [], count: 0 }, message: 'returned zero loans' },
    { label: 'non-exact rows', result: { rows: [{ ariveLoanId: 11111111, sysGUID: 'unrelated-private-identifier', borrowerName: 'Private unrelated borrower' }], count: 1 }, message: 'returned 1 loan result(s), but none had the exact portal loan number' },
    { label: 'duplicate exact rows', result: { rows: [{ ariveLoanId: 99999123, sysGUID: 'private-first-guid' }, { ariveLoanId: 99999123, sysGUID: 'private-second-guid' }], count: 2 }, message: 'returned 2 exact matches' },
    { label: 'absent GUID', result: { rows: [{ ariveLoanId: 99999123 }], count: 1 }, message: 'missing its permanent sysGUID' },
    { label: 'null GUID', result: { rows: [{ ariveLoanId: 99999123, sysGUID: null }], count: 1 }, message: 'missing its permanent sysGUID' },
    { label: 'empty GUID', result: { rows: [{ ariveLoanId: 99999123, sysGUID: '' }], count: 1 }, message: 'missing its permanent sysGUID' },
    { label: 'non-string GUID', result: { rows: [{ ariveLoanId: 99999123, sysGUID: { secret: 'private-invalid-guid-value' } }], count: 1 }, message: 'invalid permanent sysGUID' },
    { label: 'unsafe GUID', result: { rows: [{ ariveLoanId: 99999123, sysGUID: '../private-invalid-guid-value' }], count: 1 }, message: 'invalid permanent sysGUID' },
    { label: 'whitespace GUID', result: { rows: [{ ariveLoanId: 99999123, sysGUID: ' remote-other ' }], count: 1 }, message: 'invalid permanent sysGUID' },
  ])('distinguishes $label without saving returned personal data or weakening matching', async ({ result, message }) => {
    const h = harness(); h.store.sync.enrollmentStatus = 'PENDING'; h.store.sync.enabled = false;
    h.api.mockImplementationOnce(async () => result);
    expect(await enrollAriveRolloutBatch(h.deps)).toMatchObject({ verified: 0, review: 1 });
    expect(h.store.sync).toMatchObject({ enrollmentStatus: 'REVIEW', enabled: false, ariveGuid: null });
    expect(h.store.sync.enrollmentIssue).toContain(message);
    expect(h.api).toHaveBeenCalledTimes(1);
    expect(h.api).toHaveBeenCalledWith('/loans?searchField=DISPLAY_ID&searchValue=99999123&limit=100&offset=0');
    const persisted = JSON.stringify({ issue: h.store.sync.enrollmentIssue, audits: h.store.audits });
    for (const value of ['unrelated-private-identifier', 'Private unrelated borrower', 'private-first-guid', 'private-second-guid', 'private-invalid-guid-value']) expect(persisted).not.toContain(value);
  });
  it('records practice exclusion and missing funded-date exceptions without remote requests', async () => {
    for (const cause of ['practice', 'funding']) {
      const h = harness(); h.store.sync.enrollmentStatus = 'PENDING'; h.store.sync.enabled = false;
      if (cause === 'practice') h.store.practice = true; else h.store.row.sheet = 'FUNDING';
      await enrollAriveRolloutBatch(h.deps); expect(h.store.sync.enabled).toBe(false); expect(h.store.sync.enrollmentIssue).toBeTruthy(); expect(h.api).not.toHaveBeenCalled();
    }
  });
  it('enforces the cohort limit and never automatically reenables an operator-paused loan', async () => {
    const h = harness(); h.store.sync.enrollmentStatus = 'PENDING'; h.store.sync.enabled = false; h.enrolled(10);
    await enrollAriveRolloutBatch(h.deps); expect(h.store.sync).toMatchObject({ enrollmentStatus: 'PENDING', enabled: false });
    expect(h.api).not.toHaveBeenCalled();
    h.store.sync.operatorPaused = true; h.advance(); h.enrolled(0); await enrollAriveRolloutBatch(h.deps); expect(h.store.sync.enabled).toBe(false);
  });
  it.each([false, true])('retains the next candidate when the cohort is full and resumes when raised (prior scanned: %s)', async prior => {
    const h = harness(); h.store.sync.enrollmentStatus = 'PENDING'; h.store.sync.enabled = false;
    h.store.control.enrollmentCursor = 'pipeline-before'; h.enrolled(10);
    const candidate = { ...clone(h.store.row), ariveSync: clone(h.store.sync) };
    h.cursorRows.mockResolvedValueOnce(prior
      ? [{ ...clone(candidate), id: 'pipeline-checked', ariveSync: { ...clone(h.store.sync), enabled: true, enrollmentStatus: 'VERIFIED' } }, candidate]
      : [candidate]);
    expect(await enrollAriveRolloutBatch(h.deps)).toMatchObject({ scanned: prior ? 1 : 0, verified: 0 });
    expect(h.store.control.enrollmentCursor).toBe(prior ? 'pipeline-checked' : 'pipeline-before');
    expect(h.api).not.toHaveBeenCalled(); expect(h.client.arivePipelineSync.upsert).not.toHaveBeenCalled();
    h.store.control.cohortLimit = 50;
    expect(await enrollAriveRolloutBatch(h.deps)).toMatchObject({ scanned: 1, verified: 1 });
    expect(h.store.sync.enabled).toBe(true);
  });
  it('still verifies an explicitly reviewed candidate while the full cohort keeps it disabled', async () => {
    const h = harness(); h.store.sync.enrollmentStatus = 'PENDING'; h.store.sync.enabled = false; h.enrolled(10);
    expect(await enrollAriveRolloutBatch(h.deps, { pipelineId: h.store.row.id })).toMatchObject({ verified: 1 });
    expect(h.store.sync).toMatchObject({ enrollmentStatus: 'VERIFIED', enabled: false });
    expect(h.store.sync.manualRefreshRequestedAt).toBeNull();
  });
  it('stops within a batch immediately after filling the last cohort slot', async () => {
    const h = harness(); h.store.sync.enrollmentStatus = 'PENDING'; h.store.sync.enabled = false; h.enrolled(9);
    const candidate = { ...clone(h.store.row), ariveSync: clone(h.store.sync) };
    h.cursorRows.mockResolvedValueOnce([candidate, { ...clone(candidate), id: 'pipeline-other-2' }]);
    const upsert = h.client.arivePipelineSync.upsert.getMockImplementation()!;
    h.client.arivePipelineSync.upsert.mockImplementation(async args => { const result = await upsert(args); h.enrolled(10); return result; });
    expect(await enrollAriveRolloutBatch(h.deps)).toMatchObject({ scanned: 1, verified: 1 });
    expect(h.store.control.enrollmentCursor).toBe(candidate.id);
    expect(h.api).toHaveBeenCalledTimes(2);
    expect(h.client.arivePipelineSync.upsert).toHaveBeenCalledTimes(1);
  });
  it('keeps seventy-five seconds for an in-flight candidate instead of starting reads near the deadline', async () => {
    const h = harness(); h.store.sync.enrollmentStatus = 'PENDING'; h.store.sync.enabled = false;
    h.store.control.enrollmentCursor = 'pipeline-before';
    expect(await enrollAriveRolloutBatch({ ...h.deps, deadlineMs: Date.now() + 74_000 })).toMatchObject({ scanned: 0, verified: 0 });
    expect(h.store.control.enrollmentCursor).toBe('pipeline-before'); expect(h.api).not.toHaveBeenCalled();
  });
  it.each(['pause', 'archive', 'new verification'])('fences an enrollment candidate changed by %s during verification', async cause => {
    const h = harness(); h.store.sync.enrollmentStatus = 'PENDING'; h.store.sync.enabled = false;
    h.api.mockImplementationOnce(async () => {
      if (cause === 'pause') h.store.sync.operatorPaused = true;
      if (cause === 'archive') h.store.row.archivedAt = date('2026-11-12');
      if (cause === 'new verification') { h.store.sync.enrollmentStatus = 'VERIFIED'; h.store.sync.enabled = true; }
      return { rows: [{ ariveLoanId: 99999123, sysGUID: 'remote-other' }] };
    });
    expect(await enrollAriveRolloutBatch(h.deps)).toMatchObject({ verified: 0 }); expect(h.client.arivePipelineSync.upsert).not.toHaveBeenCalled();
  });
  it('explicitly enrolls an older existing funding for one queued read without enabling ongoing old-file polling', async () => {
    const h = harness(); h.store.sync.enrollmentStatus = 'PENDING'; h.store.sync.enabled = false; h.store.control.enrollmentEnabled = false;
    h.store.row.sheet = 'FUNDING'; h.store.row.fundedAt = date('2026-05-10');
    h.remote.details.currentLoanStatus = { status: 'LOAN_FUNDED', date: '2026-05-10', adverseReason: '' };
    expect(await enrollAriveRolloutBatch(h.deps, { pipelineId: h.store.row.id })).toMatchObject({ verified: 1 });
    expect(h.client.processingPipelineLoan.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: h.store.row.id, sourceTask: { is: { OR: [
        { submissionData: { path: ['leadershipPilotTest'], equals: expect.anything() } },
        { submissionData: { path: ['leadershipPilotTest'], not: true } },
      ] } } }, take: 1,
    }));
    expect(h.client.processingPipelineLoan.findMany).toHaveBeenCalledTimes(1); expect(h.newRows).not.toHaveBeenCalled();
    expect(h.store.sync.manualRefreshRequestedAt).toBeInstanceOf(Date); expect(await h.run()).toMatchObject({ success: true, applied: true });
    h.advance(); expect(await h.run()).toMatchObject({ skipped: true });
  });
  it('accepts a verified secondary originator and multiple applicant pairs without fuzzy borrower matching', () => {
    const h = harness(); h.store.row.loan.secondaryLoanOfficer = { email: 'secondary@example.test' }; h.remote.details.loanOriginatorEmail = 'secondary@example.test';
    h.remote.details.loanBorrowers.push({ applicantType: 'Borrower', firstName: 'Another', lastName: 'Applicant' });
    expect(verifyAriveRolloutIdentity(h.remote.details, h.store.row.loan)).toMatchObject({ originatorEmail: 'secondary@example.test' });
    h.store.row.loan.borrowerLastName = 'Borrower Jr'; expect(() => verifyAriveRolloutIdentity(h.remote.details, h.store.row.loan)).toThrow('exactly match');
  });
  it('enrolls and reads an exact co-borrower when the expected portal LO is an explicit nonprimary Originator', async () => {
    const h = harness(); h.store.sync.enrollmentStatus = 'PENDING'; h.store.sync.enabled = false;
    h.remote.details.loanOriginatorEmail = 'branch-primary@example.test';
    h.remote.details.loanBorrowers = [{ applicantType: 'Borrower', firstName: 'Another', lastName: 'Person' }, { applicantType: 'CoBorrower', firstName: 'Synthetic', lastName: 'Borrower' }];
    Object.assign(h.remote.details, { loanTeam: [{ loanRole: 'Originator', emailAddressText: 'other@example.test', primary: false }] });
    expect(await enrollAriveRolloutBatch(h.deps)).toMatchObject({ verified: 1 });
    expect(h.store.sync.verifiedOriginatorEmail).toBe('other@example.test');
    expect(await h.run()).toMatchObject({ success: true, applied: true });
    expect(h.store.row.loan.loanOfficer.email).toBe('other@example.test');
    expect(h.store.row.seniorProcessorId).toBe('senior'); expect(h.store.row.juniorProcessorId).toBe('junior');
  });
  it('retains portal values when the previously verified Originator is now only a processor', async () => {
    const h = harness(); const before = clone(h.store.row);
    h.remote.details.loanOriginatorEmail = 'branch-primary@example.test';
    Object.assign(h.remote.details, { loanTeam: [{ loanRole: 'Processor', emailAddressText: 'other@example.test', primary: true }] });
    expect(await h.run()).toMatchObject({ success: false });
    expect(h.store.row).toEqual(before); expect(h.client.processingPipelineLoan.updateMany).not.toHaveBeenCalled();
  });
});


it('quarantines an incomplete search even when its first page contains one exact match', async () => {
  const h = harness(); h.store.sync.enrollmentStatus = 'PENDING'; h.store.sync.enabled = false;
  h.api.mockImplementationOnce(async () => ({ count: 2, rows: [{ ariveLoanId: 99999123, sysGUID: 'remote-other' }] }));
  expect(await enrollAriveRolloutBatch(h.deps)).toMatchObject({ verified: 0, review: 1 });
  expect(h.store.sync.enrollmentStatus).toBe('REVIEW');
  expect(h.store.sync.enabled).toBe(false);
});
