import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
vi.mock('node:timers/promises', async importOriginal => {
  const timers = await importOriginal<typeof import('node:timers/promises')>();
  return { ...timers, setTimeout: vi.fn(timers.setTimeout) };
});
import { setTimeout as waitForHint } from 'node:timers/promises';
vi.mock('./prisma', () => ({ prisma: {} }));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/ariveCrypto', () => ({ decryptAriveCredentials: vi.fn() }));
import { runLeadershipPilotCollection } from './ariveLeadershipPilotWorker';
import { AriveTransportError } from './ariveTransport';
import { AriveError } from './ariveClient';
import { previousPilotReview } from './ariveLeadershipPilotReview';
import { stableAriveValue } from './ariveRollout';
import { createHash } from 'node:crypto';
import type { DiagnosticSource } from './ariveDiagnosticSource';
import { parsePilotChangeHints } from './ariveLeadershipPilotHints';
import { newNoteEvidence } from './ariveLeadershipPilotProjection';
import { effectivePilotRow, usablePilotProjection } from './leadershipPilotReads';
import { makePilotBorrowerAttestation } from './arivePilotBorrowerMatch';
import { requestFileReview } from './arivePilotFileReview';
import { correctedPilotIdentityHash } from './ariveLeadershipPilotIdentity';

// No live-work mutation methods are supplied. The worker can only update the
// Pilot row and Pilot revision, even when a remote stage would move a loan.
function harness() {
  const revision = new Date('2026-04-01');
  let clock = new Date('2026-04-15T12:00:00Z');
  const control = { enabled: true, generation: 1, cohortLimit: 10 };
  const loan = {
    id: 'test-loan',
    loanNumber: '801',
    borrowerName: 'Synthetic Borrower',
    borrowerFirstName: 'Synthetic',
    borrowerLastName: 'Borrower',
    loanOfficer: { email: 'officer@example.test' },
    secondaryLoanOfficer: null,
    payrollCompRequests: [],
    amount: 150000,
    program: 'Original',
    propertyAddress: null,
    borrowerPhone: null,
    borrowerEmail: null,
  };
  const pipeline = {
    id: 'file',
    loanId: loan.id,
    loan,
    ariveSync: null,
    sheet: 'PIPELINE',
    pipelineStatus: 'PENDING_APPROVAL',
    version: 4,
    statusChangedAt: revision,
    archivedAt: null,
    archivedById: null,
    movedAt: null,
    fundedAt: null,
    firstPaymentAt: null,
    sixthPaymentAt: null,
    rateLockRequestedAt: null,
    rateLockRequestedById: null,
    estimatedSigningAt: null,
    payoffExpiresAt: null,
  };
  const row: Record<string, unknown> = {
    pipelineId: 'file',
    pipeline,
    ariveLoanId: '801',
    ariveGuid: null,
    snapshot: {},
    notes: [],
    routingProvenance: {},
    projectionVersion: 0,
    collectedAt: null,
    leaseToken: null,
    leaseUntil: null,
    failureCount: 0,
    manualRefreshRequestedAt: null,
    watchedUntil: null,
  };
  function patch(data: Record<string, unknown>) {
    for (const [key, value] of Object.entries(data))
      row[key] =
        value && typeof value === 'object' && 'increment' in value
          ? Number(row[key] ?? 0) + Number(value.increment)
          : value;
  }
  const pilotAriveProjection = {
    count: vi.fn(async () => 0),
    findFirst: vi.fn(async (): Promise<typeof row | null> => structuredClone(row)),
    findUnique: vi.fn(async () => structuredClone(row)),
    update: vi.fn(async ({ data }) => patch(data)),
    updateMany: vi.fn(async ({ data }) => {
      patch(data);
      return { count: 1 };
    }),
  };
  const db = {
    pilotAriveProjection,
    pilotAriveControl: { findUnique: vi.fn(async () => control), update: vi.fn() },
    ariveIntegrationConfig: { findUnique: vi.fn(async () => ({ updatedAt: revision })) },
    loan: { count: vi.fn(async () => 1) },
    arivePracticeLoan: { findFirst: vi.fn().mockResolvedValue(null), count: vi.fn(async () => 0) },
    arivePipelineSync: { count: vi.fn(async () => 0) },
    task: { findUnique: vi.fn() },
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(async (parts: TemplateStringsArray): Promise<Record<string, unknown>[]> => {
      const sql = parts.join('?');
      if (sql.includes('slots.active')) return control.enabled
        ? [{ generation: control.generation, cohortLimit: control.cohortLimit, revision, active: 0, reserved: 0 }]
        : [];
      if (sql.includes('FOR SHARE OF a,p,l')) return control.enabled ? [{ generation: control.generation, revision }] : [];
      return [];
    }),
    $transaction: vi.fn(async (work) => work(db)),
  };
  const details = {
    ariveLoanId: '801',
    sysGUID: 'test-guid',
    loanOriginatorEmail: loan.loanOfficer.email,
    loanBorrowers: [{ applicantType: 'Borrower', firstName: 'Synthetic', lastName: 'Borrower' }],
    archiveIndicator: false,
    currentLoanStatus: { status: 'SUSPENDED', date: '2026-04-10' },
    loanStatusHistory: [],
    totalLoanAmount: 153000,
    modifiedDateTime: '2026-04-14T00:00:00Z',
  };
  const providerNotes = [
    {
      id: 'note1',
      text: 'Pending Items: paystub',
      createdAt: '2026-04-14T00:00:00Z',
      updatedAt: '2026-04-14T00:00:00Z',
      nestedNotes: [],
    },
  ];
  const api = vi.fn(async (path: string) => {
    if (path.startsWith('/loans?')) return { count: 1, rows: [{ ariveLoanId: '801', sysGUID: 'test-guid' }] };
    if (path.endsWith('/trackers')) return { loanTrackers: [] };
    if (path.includes('/notes?')) return { loanNotes: providerNotes, count: providerNotes.length };
    return details;
  });
  const run = () =>
    runLeadershipPilotCollection({
      pipelineId: 'file',
      db: db as never,
      session: async () => api as never,
      now: () => new Date(clock),
    });
  return {
    db,
    row,
    control,
    pipeline,
    details,
    providerNotes,
    api,
    run,
    advance: () => {
      clock = new Date(+clock + 60_000);
    },
    advanceMs: (milliseconds: number) => { clock = new Date(+clock + milliseconds); },
  };
}
describe('accelerated leadership collector', () => {
  async function accelerated(duringRead?: (h: ReturnType<typeof harness>) => void, ordinary=true, stamp?:string,
    reason:'MANUAL'|'ACTIVE'='MANUAL') {
    const h = harness();
    expect((await h.run()).succeeded).toBe(1);
    h.advance();
    h.api.mockClear();
    h.db.task.findUnique.mockClear();
    h.db.loan.count.mockClear();
    const started = new Date('2026-04-15T12:00:58Z');
    const revision = new Date('2026-04-01');
    Object.assign(h.control,{cohortLimit:null,accelerated:true});
    let loads = 0;
    h.db.$queryRaw.mockImplementation(async (parts: TemplateStringsArray,...params: unknown[]) => {
      if (parts.join('?').includes('bisu_pilot.claim_file')) {
        Object.assign(h.row,{leaseToken:params[1],leaseUntil:new Date(+started+180_000),lastAttemptAt:started});
        return [{outcome:'claimed',file_id:'file',generation_id:1,config_at:revision,started,
          manual_at:reason==='MANUAL' ? new Date(+started-500) : null,hint_at:null,reason}];
      }
      if (parts.join('?').includes('AS projection')) {
        if (++loads === 2) duringRead?.(h);
        if (!h.control.enabled) return [];
        const {pipeline,...projection} = JSON.parse(JSON.stringify(h.row));
        const {loan,ariveSync:canonical,...file} = pipeline;
        return [{projection,pipeline:file,loan,canonical,generation:h.control.generation,revision,ordinary,stamp}];
      }
      throw new Error('Unexpected operation');
    });
    return h;
  }
  it('rechecks pinned files in four reads, keeps a newly arriving hint and never writes staff tables', async () => {
    const h = await accelerated(({row}) => { row.hintRequestedAt = new Date('2026-04-15T12:00:59Z'); });
    expect(await h.run()).toMatchObject({checked:1,succeeded:1});
    expect(h.api).toHaveBeenCalledTimes(4);
    expect(h.db.task.findUnique).not.toHaveBeenCalled();
    expect(h.db.loan.count).not.toHaveBeenCalled();
    expect(h.row).toMatchObject({lastQueueMs:500,lastReadMs:2000,lastIntervalMs:60_000,
      lastRefreshReason:'MANUAL',fastFailureCount:0,hintRequestedAt:new Date('2026-04-15T12:00:59Z')});
    expect(h.pipeline.sheet).toBe('PIPELINE');
  });
  it('shares the fence for a verified nonordinary pin but still rechecks practice eligibility and ownership',async()=>{
    const h = await accelerated(undefined,false);
    h.db.$executeRaw.mockClear();
    h.db.arivePracticeLoan.findFirst.mockClear();
    expect((await h.run()).succeeded).toBe(1);
    expect(h.db.arivePracticeLoan.findFirst).toHaveBeenCalledTimes(3);
    expect(h.db.loan.count).toHaveBeenCalled();
    expect(h.db.$executeRaw.mock.calls[0][0].join('')).toContain('pg_advisory_xact_lock_shared');
  });
  it.each(['ariveGuid','ariveLoanId','identityHash','enrollmentStatus','connectionRevision'])(
    'holds a nonordinary publication when the verified %s changes',async field=>{
      const h = await accelerated(({row})=>{row[field] = field === 'connectionRevision' ? '2026-05-01' : 'changed';},false);
      const before = h.row.collectedAt;
      expect((await h.run()).succeeded).toBe(0);
      expect(h.row.collectedAt).toEqual(before);
      expect(h.row.leaseToken).toBeNull();
    });
  it('retries a missed unchanged write once before starting a long transaction',async()=>{
    const h = await accelerated(undefined,true,'stamp');
    h.db.$executeRaw.mockClear().mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    h.db.$transaction.mockClear();
    expect((await h.run()).succeeded).toBe(1);
    expect(h.db.$executeRaw).toHaveBeenCalledTimes(2);
    expect(h.db.$transaction).not.toHaveBeenCalled();
  });
  it.each(['BUSY','COOLDOWN'] as const)('retains queue position only on an unissued local wait (%s)', async code=>{
    const h=await accelerated(undefined,true,undefined,'ACTIVE');
    Object.assign(h.control,{capacityLevel:3});
    const last=h.row.collectedAt;
    const due=h.row.nextAttemptAt;
    const retry=new Date('2026-04-15T12:01:12Z');
    h.api.mockRejectedValueOnce(new AriveTransportError(code,'Wait',retry));
    expect((await h.run()).deferred).toBe(1);
    expect(h.row.collectedAt).toEqual(last);
    expect(h.row.nextAttemptAt).toEqual(code==='BUSY' ? due : retry);
    expect(h.row.leaseToken).toBeNull();
  });
  it.each(['pause','version','identity','generation'])('holds a publication after a %s change',async action=>{
    const h = await accelerated(({control,row,pipeline})=>{
      if(action==='pause') control.enabled=false;
      if(action==='generation') control.generation++;
      if(action==='version') row.projectionVersion=100;
      if(action==='identity') pipeline.loan.loanNumber='909';
    });
    const before=h.row.collectedAt;
    expect((await h.run()).succeeded).toBe(0);
    expect(h.row.collectedAt).toEqual(before);
    expect(h.row.leaseToken).toBeNull();
  });
});

describe('private reviewed files', () => {
  function reviewed(alias = false, differentOfficer = false) {
    const h = harness();
    const borrower = h.details.loanBorrowers[0];
    Object.assign(h.pipeline.loan, { loanNumber: alias ? '810' : '801', propertyAddress:'1 Example St, Example City, CA 90000',
      borrowerEmail:'test@example.test', borrowerPhone:'2025550111' });
    Object.assign(h.details, { orgUnitDisplayName:'Test Branch', subjectProperty:{
      addressLineText:'1 Example Street',city:'Example City',state:'CA',postalCode:'90000'} });
    Object.assign(borrower, { mobilePhone10digit:'2025550111', emailAddressText:'test@example.test' });
    if (differentOfficer) h.details.loanOriginatorEmail = 'other@example.test';
    const scope = {pipelineId:'file', revision:new Date('2026-04-01')};
    const predecessor = alias ? {pipelineId:'prior',loanId:'original',archivedAt:'2026-04-01T00:00:00.000Z',version:4,projectionVersion:2} : null;
    const request = requestFileReview(h.pipeline.loan, scope, '801', alias || !differentOfficer ? 'test-guid' : null,
      predecessor, 'fixture-review', new Date('2026-04-15T11:30:00Z'));
    Object.assign(h.row, {ariveLoanId:h.pipeline.loan.loanNumber, enrollmentStatus:'REVIEW',connectionRevision:scope.revision,
      ariveGuid:alias ? null : request.ariveGuid, borrowerAttestation: request});
    const raw = h.db.$queryRaw.getMockImplementation()!;
    let ownership = true;
    h.db.$queryRaw.mockImplementation(async parts => parts.join('?').includes('AS valid') ? [{ valid: ownership }] : raw(parts));
    function approve() {
      const receipt = h.row.borrowerAttestation as typeof request;
      expect(receipt).toMatchObject({state:'PROPOSED', evidence:{eligible:true}});
      Object.assign(h.row, {enrollmentStatus:'PENDING',ariveLoanId:'801',ariveGuid:'test-guid',
        identityHash:correctedPilotIdentityHash(h.pipeline.loan,'801','test-guid'),
        borrowerAttestation:{...receipt,state:'APPROVED',approvedAt:'2026-04-15T12:00:15Z',approvedDigest:receipt.evidence!.digest}});
      h.advance();
    }
    return { ...h, borrower, approve, restore: () => { ownership = false; } };
  }
  it('collects evidence first, preserves Standard and keeps syncing despite a reviewed spelling and phone difference', async () => {
    const h = reviewed();
    Object.assign(h.borrower, {firstName:'Syntheticc', mobilePhone10digit:'2025550122'});
    h.details.loanBorrowers.push({applicantType:'CoBorrower', firstName:'Another', lastName:'Applicant'});
    const original=structuredClone(h.pipeline);
    expect(await h.run()).toMatchObject({succeeded:0});
    expect(h.row).toMatchObject({enrollmentStatus:'REVIEW', snapshot:{}, notes:[]});
    expect(JSON.stringify(h.row.borrowerAttestation)).not.toContain('test@example.test');
    expect(h.api.mock.calls.some(([path])=>path.includes('notes'))).toBe(false);
    h.approve();
    expect(await h.run()).toMatchObject({succeeded:1});
    expect(effectivePilotRow(h.pipeline, h.row as never).loan.borrowerName).toBe('Syntheticc Borrower');
    expect(h.row).toMatchObject({snapshot:{borrowerIdentityMethod:'REVIEWED_FILE'}});
    h.advance();
    h.details.totalLoanAmount=159000;
    expect(await h.run()).toMatchObject({succeeded:1});
    expect(h.pipeline).toEqual(original);
    h.advance();
    Object.assign(h.borrower,{mobilePhone10digit:'2025550199'});
    expect(await h.run()).toMatchObject({succeeded:0});
    expect(h.row.enrollmentStatus).toBe('REVIEW');
    expect(effectivePilotRow(h.pipeline, h.row as never)).toBe(h.pipeline);
  });
  it('pins the actual source officer without reassigning the portal and rejects changes in branch', async () => {
    const h=reviewed(false,true);
    await h.run();
    h.approve();
    expect(await h.run()).toMatchObject({succeeded:1});
    expect(h.row.verifiedOriginatorEmail).toBe('other@example.test');
    expect(h.pipeline.loan.loanOfficer.email).toBe('officer@example.test');
    h.advance();
    Object.assign(h.details,{orgUnitDisplayName:'New Branch'});
    expect(await h.run()).toMatchObject({succeeded:0});
    expect(h.row.enrollmentStatus).toBe('REVIEW');
  });
  it('limits the archived number to the approved resubmission and holds on restoration',async()=>{
    const h=reviewed(true);
    await h.run();
    h.approve();
    expect(await h.run()).toMatchObject({succeeded:1});
    expect(effectivePilotRow(h.pipeline,h.row as never).loan.loanNumber).toBe('801');
    expect(h.pipeline.loan.loanNumber).toBe('810');
    h.advance();
    h.restore();
    expect(await h.run()).toMatchObject({succeeded:0});
    expect(h.row.enrollmentStatus).toBe('REVIEW');
  });
  it('rejects a borrowed receipt, missing contact, or replay after portal changes', async()=>{
    const h=reviewed();
    Object.assign(h.borrower,{emailAddressText:'other@example.test'});
    await h.run();
    expect(h.row.borrowerAttestation).toMatchObject({state:'PROPOSED',evidence:{eligible:false}});
    const second = reviewed();
    await second.run();
    second.approve();
    Object.assign(second.pipeline.loan,{borrowerPhone:'2025550119'});
    expect(await second.run()).toMatchObject({succeeded:0});
    expect(second.row.enrollmentStatus).toBe('REVIEW');
    const third = reviewed();
    await third.run();
    third.approve();
    Object.assign(third.row.borrowerAttestation as object,{reviewId:'another'});
    expect(await third.run()).toMatchObject({succeeded:0});
    expect(third.row.enrollmentStatus).toBe('REVIEW');
  });
});

describe('private Arive number backfill', () => {
  function queued() {
    const h = harness();
    Object.assign(h.row, { ariveLoanId: '800', enrollmentStatus: 'REVIEW', manualRefreshRequestedAt: new Date() });
    Object.assign(h.pipeline.loan, { loanNumber: '800', borrowerPhone: '2025550102', borrowerEmail: 'test@example.test' });
    Object.assign(h.details.loanBorrowers[0], { mobilePhone10digit: '2025550102', emailAddressText: 'test@example.test' });
    Object.assign(h.details, { baseLoanAmount: 150000 });
    h.db.loan.count.mockResolvedValue(0);
    const defaultRead = h.api.getMockImplementation()!;
    h.api.mockImplementation(async path => {
      if (!path.startsWith('/loans?')) return defaultRead(path);
      const rows = path.includes('searchValue=800&') ? [] : [h.details];
      return { count: rows.length, rows };
    });
    return h;
  }
  it('links a unique alternate file, keeps the private override on later checks and never renumbers Standard', async () => {
    const h = queued();
    const original = structuredClone(h.pipeline);
    expect((await h.run()).succeeded).toBe(1);
    expect(h.row).toMatchObject({ enrollmentStatus: 'VERIFIED', ariveLoanId: '801', ariveGuid: 'test-guid',
      identityHash: expect.stringMatching(/^corrected:/) });
    expect(h.pipeline).toEqual(original);
    expect(effectivePilotRow(h.pipeline, h.row as never).loan.loanNumber).toBe('801');
    expect(effectivePilotRow(h.pipeline, null)).toEqual(original);
    expect(usablePilotProjection(h.pipeline.loan, { ...h.row, ariveGuid: 'changed' } as never)).toBe(false);
    expect(usablePilotProjection(h.pipeline.loan, { ...h.row, ariveLoanId: '802' } as never)).toBe(false);
    h.api.mockClear();
    h.advance();
    expect((await h.run()).succeeded).toBe(1);
    expect(h.api.mock.calls.some(([path]) => path.includes('searchValue'))).toBe(false);
    Object.assign(h.pipeline.loan, { borrowerPhone: '2025550103' });
    expect(effectivePilotRow(h.pipeline, h.row as never)).toBe(h.pipeline);
    expect((await h.run()).succeeded).toBe(0);
    expect(h.row).toMatchObject({ enrollmentStatus: 'REVIEW', ariveLoanId: '801', ariveGuid: 'test-guid' });
  });
  it.each(['RESTRUCTURE', 'FUNDING'])('can follow an earlier review into %s without editing the source', async sheet => {
    const h = queued();
    Object.assign(h.pipeline, { sheet, fundedAt: sheet === 'FUNDING' ? new Date('2026-04-06') : null });
    const source = structuredClone(h.pipeline);
    await h.run();
    expect(h.api.mock.calls.some(([path]) => path.includes('BORROWER_EMAIL'))).toBe(true);
    expect(h.pipeline).toEqual(source);
  });
  it('does not discover a new link on a long-ago funding', async () => {
    const h = queued();
    Object.assign(h.pipeline, { sheet: 'FUNDING', fundedAt: new Date('2025-04-06') });
    await h.run();
    expect(h.api.mock.calls.some(([path]) => path.includes('BORROWER_EMAIL'))).toBe(false);
  });
  it.each(['standard', 'practice', 'pilot', 'sync', 'paused', 'source'] as const)('refuses a conflicting or invalidated %s result', async reason => {
    const h = queued();
    if (reason === 'standard') h.db.loan.count.mockResolvedValue(1);
    if (reason === 'practice') h.db.arivePracticeLoan.count.mockResolvedValue(1);
    if (reason === 'pilot') h.db.pilotAriveProjection.count.mockResolvedValue(1);
    if (reason === 'sync') h.db.arivePipelineSync.count.mockResolvedValue(1);
    if (reason === 'paused') h.db.pilotAriveProjection.findFirst.mockImplementationOnce(async () => {
      h.control.enabled = false;
      return structuredClone(h.row);
    });
    if (reason === 'source') h.db.pilotAriveProjection.findUnique.mockImplementationOnce(async () => {
      Object.assign(h.pipeline.loan, { amount: 999999 });
      return structuredClone(h.row);
    });
    expect((await h.run()).succeeded).toBe(0);
    expect(h.row).toMatchObject({ ariveLoanId: '800', ariveGuid: null, collectedAt: null, snapshot: {} });
  });
  it('requires explicit review, not a routine sync or a pinned loan, to search by contact', async () => {
    for (const change of [{manualRefreshRequestedAt: null}, {ariveGuid: 'old-pin'}, {enrollmentStatus: 'PENDING'}]) {
      const h = queued();
      Object.assign(h.row, change);
      h.db.loan.count.mockResolvedValue(1);
      await h.run();
      expect(h.api.mock.calls.some(([path]) => path.includes('BORROWER_'))).toBe(false);
      expect(h.row.ariveLoanId).toBe('800');
    }
  });
});
describe('leadership-only collection', () => {
  it('holds current review evidence, distinguishes 403 from an empty search, and never treats past verification as Pilot enrollment', () => {
    const source = { id: 'p1', loanId: 'loan1', version: 2, loan: { loanNumber: '801' } } as DiagnosticSource;
    const revision = new Date('2026-04-15T00:00:00Z');
    const canonical = {
      ariveLoanId: '801',
      enrollmentStatus: 'REVIEW',
      enrollmentIssue: 'zero loans',
      updatedAt: revision,
    };
    const prior = {
      pipelineId: 'p1',
      loanId: 'loan1',
      number: '801',
      sourceHash: createHash('sha256').update(stableAriveValue(source)).digest('hex'),
      outcome: 'NO_API_MATCH',
      searchStatus: '200',
      detailStatus: null,
      probeStatus: '403',
    };
    expect(previousPilotReview(source, canonical, prior, revision)).toMatch(/no exact/);
    expect(previousPilotReview(source, canonical, { ...prior, detailStatus: '403' }, revision)).toMatch(/matched loan ID.*403/);
    expect(previousPilotReview(source, canonical, { ...prior, searchStatus: '403' }, revision)).toMatch(/branch loan search.*403/);
    expect(previousPilotReview(source, canonical, { ...prior, probeStatus: null }, revision)).toMatch(/no exact/);
    expect(
      previousPilotReview(source, canonical, { ...prior, outcome: 'MATCHED', probeStatus: null }, revision),
    ).toBeNull();
    expect(previousPilotReview({ ...source, version: 3 }, canonical, prior, revision)).toBeNull();
    expect(previousPilotReview(source, canonical, undefined, revision)).toMatch(/no exact/);
    expect(previousPilotReview(source, { ...canonical, updatedAt: new Date(0) }, undefined, revision)).toBeNull();
  });
  it.each([
    { rows: [], category: 'No exact loan number' },
    { rows: [{ ariveLoanId: '801', sysGUID: 'first' }, { ariveLoanId: '801', sysGUID: 'second' }], category: 'multiple files' },
    { rows: [{ ariveLoanId: '801', sysGUID: '' }], category: 'Missing a valid permanent Arive loan ID' },
  ])('reports the actual branch matching outcome without guessing an identity: $category', async ({ rows, category }) => {
    const h = harness();
    h.api.mockResolvedValueOnce({ count: rows.length, rows });
    expect(await h.run()).toMatchObject({ succeeded: 0 });
    expect(h.row).toMatchObject({ enrollmentStatus: 'REVIEW', enrollmentIssue: expect.stringContaining(category) });
    expect(h.api).toHaveBeenCalledTimes(1);
  });
  it('keeps an unchanged revision and original note evidence through later successful heartbeats', async () => {
    const h = harness();
    expect(await h.run()).toMatchObject({ succeeded: 1 });
    h.advance();
    const createdAt = '2026-04-15T12:00:50Z';
    h.providerNotes.push({ id: 'second', text: 'Synthetic note', createdAt, updatedAt: createdAt, nestedNotes: [] });
    expect(await h.run()).toMatchObject({ succeeded: 1 });
    const snapshot = structuredClone(h.row.snapshot);
    expect(snapshot).toMatchObject({
      noteChangeEvidence: [{ noteId: 'second', createdAt }],
      publishedAt: '2026-04-15T12:01:00.000Z',
    });
    h.advance();
    expect(await h.run()).toMatchObject({ succeeded: 1 });
    expect(h.row).toMatchObject({ snapshot, projectionVersion: 2, collectedAt: new Date('2026-04-15T12:02:00Z') });
    expect(h.db.pilotAriveControl.update).toHaveBeenCalledTimes(2);
  });
  it('retains the legal borrower only in the Pilot and rechecks original facts before publishing each read', async () => {
    const h = harness();
    Object.assign(h.pipeline.loan, { propertyAddress: '1 Example St, Example City, CA 90000', borrowerPhone: '2025550142' });
    Object.assign(h.details, { baseLoanAmount: 150000, subjectProperty: {
      addressLineText: '1 Example Street', city: 'Example City', state: 'CA', postalCode: '90000',
    } });
    const applicant = h.details.loanBorrowers[0];
    Object.assign(applicant, { middleName: 'Borrower', lastName: 'Sample', mobilePhone10digit: '2025550142' });
    expect(await h.run()).toMatchObject({ succeeded: 1 });
    expect(h.row).toMatchObject({ identityHash: expect.stringMatching(/^middle-name:/), enrollmentStatus: 'VERIFIED',
      snapshot: { borrowerIdentityMethod: 'VERIFIED_MIDDLE_NAME', canonicalLoan: {borrowerName: 'Synthetic Sample'} } });
    expect(h.pipeline.loan.borrowerName).toBe('Synthetic Borrower');
    h.advance();
    expect(await h.run()).toMatchObject({ succeeded: 1 });
    h.advance();
    applicant.lastName = 'Different';
    expect(await h.run()).toMatchObject({ succeeded: 0 });
    expect(h.row).toMatchObject({ enrollmentStatus: 'REVIEW', snapshot: { canonicalLoan: {borrowerName:'Synthetic Sample'} } });
    expect(h.pipeline.loan.borrowerLastName).toBe('Borrower');
  });
  it('does not take a lease when the worker has insufficient time for a complete read', async () => {
    const h = harness();
    expect(await runLeadershipPilotCollection({ db: h.db as never, deadlineMs: Date.now() + 5_000 })).toMatchObject({
      checked: 0,
      succeeded: 0,
    });
    expect(h.db.pilotAriveProjection.findFirst).not.toHaveBeenCalled();
  });
  it('rechecks an attested missing middle name before publication and holds subsequent duplicate or conflicting upstream GUIDs', async () => {
    const h = harness();
    Object.assign(h.pipeline.loan, {propertyAddress:'1 Example St, Example City, CA 90000',borrowerPhone:'2025550142'});
    Object.assign(h.details, {baseLoanAmount:150000,orgUnitDisplayName:'Test Branch',subjectProperty:{
      addressLineText:'1 Example Street',city:'Example City',state:'CA',postalCode:'90000'}});
    Object.assign(h.details.loanBorrowers[0], {lastName:'Sample',mobilePhone10digit:'2025550142'});
    const record=makePilotBorrowerAttestation(h.details,h.pipeline.loan,{ariveGuid:'test-guid'},
      {pipelineId:'file',revision:new Date('2026-04-01')},
      {number:'801',name:'Synthetic Borrower Sample',branch:'Test Branch',officerEmail:h.pipeline.loan.loanOfficer.email},'operator',new Date());
    expect(record).toBeTruthy();
    h.row.borrowerAttestation=record;
    expect(await h.run()).toMatchObject({succeeded:1});
    expect(h.row).toMatchObject({enrollmentStatus:'VERIFIED', snapshot:{borrowerIdentityMethod:'ATTESTED_MIDDLE_NAME',
      canonicalLoan:{borrowerName:'Synthetic Sample'}}});
    expect(h.pipeline.loan.borrowerName).toBe('Synthetic Borrower');
    h.advance();
    h.db.loan.count.mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    expect(await h.run()).toMatchObject({succeeded:0});
    expect(h.row.enrollmentStatus).toBe('REVIEW');
    h.advance();
    h.row.ariveGuid='a-different-established-guid';
    expect(await h.run()).toMatchObject({succeeded:0});
    expect(h.row.enrollmentIssue).toMatch(/previously verified permanent loan ID/);
  });
  it('reserves a sweep for scheduled updates while admitting new active files ahead of recent fundings', async () => {
    const h = harness();
    Object.assign(h.control, { cohortLimit: null, lastHintScanAt: new Date() });
    const findFirst = vi.fn().mockResolvedValue(null);
    const db = {
      ...h.db, processingPipelineLoan: { findMany: vi.fn().mockResolvedValue([]) },
      pilotAriveProjection: { ...h.db.pilotAriveProjection, findFirst },
    };
    db.$transaction.mockImplementation(async work => work(db));
    const session = vi.fn();
    await runLeadershipPilotCollection({ db: db as never, session });
    const orders = findFirst.mock.calls.map(([query]) => query.orderBy);
    const tieBreakers = [{ pipeline: { sheet: 'asc' } }, { createdAt: 'asc' }, { pipelineId: 'asc' }];
    const refreshOrder = [{ nextAttemptAt: { sort: 'asc', nulls: 'last' } }, ...tieBreakers];
    expect(orders).toContainEqual(refreshOrder);
    expect(orders).toContainEqual([{ nextAttemptAt: { sort: 'asc', nulls: 'first' } }, ...tieBreakers]);
    expect(orders).toContainEqual([
      { manualRefreshRequestedAt: { sort: 'asc', nulls: 'last' } },
      { hintRequestedAt: { sort: 'asc', nulls: 'last' } },
      ...refreshOrder,
    ]);
    expect(session).not.toHaveBeenCalled();
  });
  it('admits overdue active first-pass retries, new active loans and older work on other sheets without taking a future retry', async () => {
    const h = harness();
    const now = new Date();
    Object.assign(h.control, { cohortLimit: null, lastHintScanAt: now });
    const records = [
      { id: 'due-active', sheet: 'PIPELINE', created: 3, due: new Date(+now - 60_000) },
      { id: 'future-active', sheet: 'PIPELINE', created: 4, due: new Date(+now + 60_000) },
      { id: 'old-funding', sheet: 'FUNDING', created: 0, due: null },
      { id: 'old-restructure', sheet: 'RESTRUCTURE', created: 1, due: null },
      ...Array.from({ length: 10 }, (_, index) => ({ id: 'new-active-' + index, sheet: 'PIPELINE', created: 5 + index, due: null })),
    ];
    const selected: string[] = [];
    type Rule = { collectedAt?: null; enrollmentStatus?: string; pipeline?: unknown; OR?: unknown[] };
    const findFirst = vi.fn(async (query: { where: { AND: Rule[] }; orderBy: Record<string, unknown>[] }) => {
      const active = query.where.AND.find(rule => rule.enrollmentStatus === 'PENDING');
      if (active) {
        expect(active).toMatchObject({ collectedAt: null, pipeline: { sheet: 'PIPELINE', archivedAt: null },
          OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] });
        expect(query.where.AND[0]).toMatchObject({ AND: expect.arrayContaining([
          { OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
          { OR: [{ lastAttemptAt: null }, { lastAttemptAt: { lte: new Date(+now - 10_000) } }] },
        ]) });
      }
      // This fixture has no watched or scheduled refreshes. Leave both
      // priority lanes idle so the actual admission turns drive every claim.
      const order = query.orderBy[0].nextAttemptAt as { nulls: string } | undefined;
      if (!order || (!active && order.nulls === 'last')) return null;
      const nullOrder = order.nulls === 'last' ? Infinity : -Infinity;
      const rank = (date: Date | null) => date ? +date : nullOrder;
      const next = records.filter(r => !selected.includes(r.id) && (!r.due || r.due <= now) && (!active || r.sheet === 'PIPELINE'))
        .sort((a,b) => rank(a.due) - rank(b.due) || a.created - b.created)[0];
      if (!next) return null;
      selected.push(next.id);
      return { ...structuredClone(h.row), pipelineId: next.id };
    });
    const db = { ...h.db, processingPipelineLoan: { findMany: vi.fn(async () => []) },
      pilotAriveProjection: { ...h.db.pilotAriveProjection, findFirst } };
    db.$transaction.mockImplementation(async work => work(db));
    await runLeadershipPilotCollection({ db: db as never, now: () => now, session: async () => h.api as never });
    expect(selected).toHaveLength(13);
    expect(selected.slice(0, 2).sort()).toEqual(['due-active','old-funding']);
    expect(selected.indexOf('old-restructure')).toBeLessThan(selected.indexOf('new-active-9'));
    expect(selected).not.toContain('future-active');
  });
  it('wakes at the database scan deadline while a full-volume file is busy and cancels its timer on completion', async () => {
    const h = harness();
    let now = new Date();
    Object.assign(h.control, { cohortLimit: null, lastHintScanAt: new Date(+now - 15_000) });
    let claimed = false;
    const findFirst = vi.fn(async (query: { select?: { pipelineId: boolean } }) => {
      if (query.select?.pipelineId) return { pipelineId: 'file' };
      if (claimed) return null;
      claimed = true;
      return structuredClone(h.row);
    });
    const db = { ...h.db, processingPipelineLoan: { findMany: vi.fn(async () => []) },
      pilotAriveProjection: { ...h.db.pilotAriveProjection, findFirst } };
    db.$transaction.mockImplementation(async work => work(db));
    let finishFile!: () => void, wake!: () => void;
    const fileGate = new Promise<void>(resolve => { finishFile = resolve; });
    const wakeGate = new Promise<void>(resolve => { wake = resolve; });
    const sleeping = vi.mocked(waitForHint);
    sleeping.mockClear();
    sleeping.mockImplementationOnce(() => wakeGate);
    const api = vi.fn(async (path: string) => {
      if (path.includes('orderBy=updatedAt')) return { count: 0, rows: [] };
      await fileGate;
      return h.api(path);
    });
    const run = runLeadershipPilotCollection({ db: db as never, now: () => now, session: async () => api as never });
    await vi.waitFor(() => expect(sleeping).toHaveBeenCalledWith(5_000, undefined, expect.anything()));
    now = new Date(+now + 5_000);
    wake();
    await vi.waitFor(() => expect(api).toHaveBeenCalledWith('/loans?limit=100&offset=0&orderBy=updatedAt&sort=DESC'));
    finishFile();
    await run;
    expect(sleeping.mock.calls[0][2]?.signal?.aborted).toBe(true);
  });
  it.each([{ limit: 50, slots: 2 }, { limit: null, slots: 4 }])(
    'stages $slots independent file reads at cohort $limit while honoring one lease per file', async ({ limit, slots }) => {
      const h = harness();
      Object.assign(h.control, { cohortLimit: limit, lastHintScanAt: new Date() });
      const db = { ...h.db, processingPipelineLoan: { findMany: vi.fn(async () => []) } };
      db.$transaction.mockImplementation(async work => work(db));
      let claimed = 0;
      h.db.pilotAriveProjection.findFirst.mockImplementation(async () => {
        if (claimed === slots) return null;
        return { ...structuredClone(h.row), pipelineId: 'file-' + ++claimed };
      });
      let release!: () => void;
      const resume = new Promise<void>(resolve => { release = resolve; });
      const session = vi.fn(async () => async (path: string) => {
        await resume;
        return h.api(path);
      });
      const running = runLeadershipPilotCollection({ db: db as never, session: session as never });
      await vi.waitFor(() => expect(session).toHaveBeenCalledTimes(slots));
      const leased = h.db.pilotAriveProjection.update.mock.calls
        .filter(([query]) => query.data.leaseToken).map(([query]) => query.where.pipelineId);
      expect(new Set(leased).size).toBe(slots);
      release();
      await running;
    },
  );
  it.each([
    { limit: 50, active: 2, admitted: false },
    { limit: null, active: 3, admitted: true },
    { limit: null, active: 4, admitted: false },
  ])('rechecks the global file cap against overlapping invocations: $limit / $active', async ({ limit, active, admitted }) => {
    const h = harness();
    const query = h.db.$queryRaw.getMockImplementation()!;
    h.db.$queryRaw.mockImplementation(async parts => parts.join('?').includes('slots.active')
      ? [{ generation: 1, cohortLimit: limit, revision: new Date('2026-04-01'), active, reserved: active }]
      : query(parts));
    expect((await h.run()).checked).toBe(admitted ? 1 : 0);
    expect(h.api.mock.calls.length > 0).toBe(admitted);
  });
  it('lets the other lane finish the queue after a local HTTP slot timeout and reuses its session', async () => {
    const h = harness();
    Object.assign(h.control, { lastHintScanAt: new Date() });
    const db = { ...h.db, processingPipelineLoan: { findMany: vi.fn(async () => []) } };
    db.$transaction.mockImplementation(async work => work(db));
    let claimed = 0;
    h.db.pilotAriveProjection.findFirst.mockImplementation(async () => claimed < 4
      ? { ...structuredClone(h.row), pipelineId: 'queued-' + ++claimed } : null);
    const session = vi.fn()
      .mockResolvedValueOnce(async () => { throw new AriveTransportError('BUSY', 'Both HTTP slots are in use.'); })
      .mockResolvedValue(async (path: string) => {
        await new Promise<void>(resolve => setImmediate(resolve));
        return h.api(path);
      });
    const summary = await runLeadershipPilotCollection({ db: db as never, session });
    expect(summary).toMatchObject({ checked: 4, deferred: 1 });
    expect(session).toHaveBeenCalledTimes(2);
  });
  it('shares one standby and claims the due file as soon as the previous cron releases both leases', async () => {
    const h = harness();
    const db = {
      ...h.db,
      processingPipelineLoan: { findMany: vi.fn(async () => []) },
    };
    Object.assign(h.control, {lastHintScanAt: new Date()});
    let occupied = true, handedOff = false;
    const prior = h.db.$queryRaw.getMockImplementation()!;
    h.db.$queryRaw.mockImplementation(async parts => {
      const sql = parts.join('?');
      if (sql.includes('AS open')) return [{open: !occupied}];
      if (sql.includes('slots.active') && occupied) return [{
        generation: 1, cohortLimit: 10, revision: new Date('2026-04-01'), active: 2, reserved: 10,
      }];
      return prior(parts);
    });
    db.$transaction.mockImplementation(async work => work(db));
    db.pilotAriveProjection.findFirst.mockImplementation(async () => {
      if (occupied || handedOff) return null;
      handedOff = true;
      return structuredClone(h.row);
    });
    // Yield one event-loop turn so both simulated lanes encounter the two
    // old leases before their owner exits. No real timer or network call.
    const sleep = vi.fn(async () => {
      await new Promise<void>(resolve => setImmediate(resolve));
      occupied = false;
    });
    const result = await runLeadershipPilotCollection({db: db as never, session: async () => h.api as never, sleep});
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(6000);
    expect(result).toMatchObject({checked: 1, succeeded: 1});
    expect(h.row.enrollmentStatus).toBe('VERIFIED');
  });
  it('does not wait for occupied slots when no verified active file needs the handoff', async () => {
    const h = harness();
    Object.assign(h.control, { lastHintScanAt: new Date() });
    const db = { ...h.db, processingPipelineLoan: { findMany: vi.fn(async () => []) } };
    db.$transaction.mockImplementation(async work => work(db));
    h.db.$queryRaw.mockImplementation(async parts => parts.join('?').includes('slots.active') ? [{
      generation: 1, cohortLimit: 10, revision: new Date('2026-04-01'), active: 2, reserved: 10,
    }] : []);
    const sleep = vi.fn();
    expect(await runLeadershipPilotCollection({db: db as never, session: async () => h.api as never, sleep})).toMatchObject({checked: 0});
    expect(sleep).not.toHaveBeenCalled();
    expect(h.api).not.toHaveBeenCalled();
  });
  it('records exact note creation times only for new uniquely identifiable notes and replies after baseline', () => {
    const sampledAt = new Date('2026-04-10T12:00:00Z');
    const note = {
      id: 'new',
      author: 'tester',
      text: 'Synthetic note',
      createdAt: '2026-04-10T11:59:53Z',
      updatedAt: '',
      replies: [],
    };
    const old = { ...note, id: 'old' };
    expect(newNoteEvidence(null, [note], sampledAt)).toEqual([]);
    expect(newNoteEvidence([old], [{ ...old, text: 'Changed', replies: [note] }], sampledAt)).toEqual([
      { noteId: 'new', parentNoteId: 'old', createdAt: note.createdAt },
    ]);
    expect(
      newNoteEvidence(
        [],
        [
          note,
          note,
          { ...note, id: 'future', createdAt: '2026-04-15T00:00:00Z' },
          { ...note, id: 'day', createdAt: '2026-04-10' },
        ],
        sampledAt,
      ),
    ).toEqual([]);
  });
  it.each([true, false])('verifies the same-loan test package, registered practice = %s', async (registered) => {
    const h = harness();
    Object.assign(h.pipeline, { sourceTaskId: 'request' });
    h.db.arivePracticeLoan.findFirst.mockResolvedValue(
      registered
        ? {
            enabled: true,
            label: 'Leadership test submission',
            createdById: 'leader',
            ariveLoanId: '801',
            ariveGuid: 'test-guid',
          }
        : null,
    );
    const doc = {
      kind: null,
      title: 'Processing submission pilot — documents',
      loanId: 'test-loan',
      submissionData: {
        submissionPilot: {
          version: 1,
          items: [],
          leadershipTest: true,
          leadershipSubmitterId: 'leader',
          ariveLink: { id: 'test-guid', loanNumber: '801' },
        },
      },
    };
    h.db.task.findUnique.mockImplementation(async ({ where }) =>
      where.id === 'request'
        ? {
            kind: 'SUBMIT_PROCESSING',
            loanId: 'test-loan',
            submissionData: { leadershipPilotTest: true, processingDocumentTaskId: 'document' },
          }
        : doc,
    );
    expect(await h.run()).toMatchObject({ succeeded: 1 });
    h.advance();
    doc.submissionData.submissionPilot.ariveLink.id = 'different';
    expect(await h.run()).toMatchObject({ succeeded: 0 });
    expect(h.row).toMatchObject({ enrollmentStatus: registered ? 'EXCLUDED' : 'REVIEW', projectionVersion: 1 });
  });
  it('only schedules usable, exact number/GUID change hints and rejects ambiguity and incomplete pages', () => {
    const a = { ariveLoanId: '801', sysGUID: 'guid-a', modifiedDateTime: '2026-04-10T11:00:00Z' };
    const b = { ariveLoanId: '802', sysGUID: 'guid-b', modifiedDateTime: '2026-04-10T11:01:00Z' };
    expect(
      parsePilotChangeHints({
        count: 4,
        rows: [a, b, { ...a, sysGUID: 'wrong' }, { ...b, modifiedDateTime: 'invalid' }],
      }),
    ).toEqual([{ number: '802', guid: 'guid-b', modified: new Date(b.modifiedDateTime), stage: null }]);
    expect(parsePilotChangeHints({ count: 0, rows: [a] })).toEqual([]);
    expect(parsePilotChangeHints({ count: 300, rows: [] })).toEqual([]);
  });
  it('persists a complete projection, restores its own restructure next cycle, and preserves staff records', async () => {
    const h = harness(),
      original = structuredClone(h.pipeline);
    expect(await h.run()).toMatchObject({ succeeded: 1 });
    expect(h.row).toMatchObject({
      enrollmentStatus: 'VERIFIED',
      sheet: 'RESTRUCTURE',
      projectionVersion: 1,
      snapshot: { managed: { missingItemsCurrentStatus: 'paystub' }, canonicalLoan: { amount: 153000 } },
      notes: [{ id: 'note1' }],
    });
    h.advance();
    h.details.currentLoanStatus = { status: 'CLEAR_TO_CLOSE', date: '2026-04-15' };
    expect(await h.run()).toMatchObject({ succeeded: 1 });
    expect(h.row).toMatchObject({ sheet: 'PIPELINE', pipelineStatus: 'CTC', projectionVersion: 2 });
    expect(h.pipeline).toEqual(original);
    expect(h.api.mock.calls.every((call) => call.length === 1)).toBe(true);
  });
  it('retains the last complete snapshot on partial reads and honors transport cooldown', async () => {
    const h = harness();
    await h.run();
    const saved = structuredClone(h.row.snapshot);
    h.advance();
    const retry = new Date('2026-04-15T13:00:00Z');
    h.api.mockRejectedValueOnce(new AriveTransportError('COOLDOWN', 'Retry later.', retry));
    expect(await h.run()).toMatchObject({ succeeded: 0 });
    expect(h.row).toMatchObject({ snapshot: saved, projectionVersion: 1, nextAttemptAt: retry, leaseToken: null });
  });
  it('keeps a verified Funding visible after a renewed 401 and resumes normal hourly checks after a complete recovery', async () => {
    const h = harness();
    Object.assign(h.pipeline, { sheet: 'FUNDING', fundedAt: new Date('2026-04-10') });
    h.details.currentLoanStatus = { status: 'FUNDED', date: '2026-04-10' };
    await h.run();
    const original = structuredClone(h.pipeline);
    const { snapshot, notes, collectedAt } = structuredClone(h.row);
    h.advanceMs(3_600_000);
    h.api.mockClear().mockRejectedValueOnce(new AriveError('Arive API request returned HTTP 401. private detail'));
    expect(await h.run()).toMatchObject({ succeeded: 0 });
    const search = '/loans?searchField=DISPLAY_ID&searchValue=801&limit=100&offset=0';
    expect(h.api.mock.calls).toEqual([['/loans/test-guid'], [search]]);
    expect(h.row).toMatchObject({
      enrollmentStatus: 'VERIFIED', ariveGuid: 'test-guid', projectionVersion: 1, sheet: 'FUNDING',
      snapshot, notes, collectedAt, failureCount: 1, leaseToken: null,
      lastError: expect.stringMatching(/HTTP 401.*confirmed the file ID.*details/),
      nextAttemptAt: new Date('2026-04-16T13:00:00Z'),
    });
    expect(h.row.lastError).not.toContain('private detail');
    h.advanceMs(86_400_000);
    h.api.mockClear();
    expect(await h.run()).toMatchObject({ succeeded: 1 });
    expect(h.api.mock.calls[0]).toEqual([search]);
    expect(h.row).toMatchObject({ enrollmentStatus: 'VERIFIED', lastError: null, failureCount: 0,
      collectedAt: new Date('2026-04-16T13:00:00Z'), nextAttemptAt: new Date('2026-04-16T14:00:00Z') });
    expect(h.pipeline).toEqual(original);
  });
  it.each(['trackers', 'notes'])('discards partial data when %s are denied after renewal', async resource => {
    const h = harness();
    await h.run();
    const saved = structuredClone(h.row.snapshot);
    h.advance();
    h.details.totalLoanAmount += 100;
    const provider = h.api.getMockImplementation()!;
    h.api.mockImplementation(async path => {
      if (path.includes('/' + resource)) throw new AriveError('Arive API request returned HTTP 401.');
      return provider(path);
    });
    await h.run();
    expect(h.row).toMatchObject({ snapshot: saved, projectionVersion: 1, enrollmentStatus: 'VERIFIED',
      lastError: expect.stringContaining('loan ' + resource) });
  });
  it('stops repeatedly refreshing the token for a missing file and quarantines a different GUID without following it', async () => {
    const h = harness();
    await h.run();
    h.advance();
    h.api.mockRejectedValueOnce(new AriveError('Arive API request returned HTTP 401.'))
      .mockResolvedValueOnce({ count: 0, rows: [] });
    await h.run();
    expect(h.row).toMatchObject({ enrollmentStatus: 'VERIFIED', lastError: expect.stringContaining('no longer returns') });
    h.advanceMs(86_400_000);
    h.api.mockClear().mockResolvedValueOnce({ count: 0, rows: [] });
    await h.run();
    expect(h.api.mock.calls).toEqual([[expect.stringMatching(/^\/loans\?searchField=DISPLAY_ID/)]]);
    expect(h.row).toMatchObject({ enrollmentStatus: 'VERIFIED', projectionVersion: 1 });
    for (let pass = 0; pass < 2; pass++) {
      h.advanceMs(86_400_000);
      h.api.mockClear().mockResolvedValueOnce({ count: 1, rows: [{ ariveLoanId: '801', sysGUID: 'other-guid' }] });
      await h.run();
      expect(h.row).toMatchObject({ enrollmentStatus: 'REVIEW', ariveGuid: 'test-guid', projectionVersion: 1,
        enrollmentIssue: expect.stringContaining('different permanent ID') });
      expect(h.api.mock.calls).toEqual([[expect.stringMatching(/^\/loans\?searchField=DISPLAY_ID/)]]);
    }
  });
  it('propagates provider cooldowns and never treats a failed branch search as proof of a file authorization problem', async () => {
    const h = harness();
    await h.run();
    h.advance();
    const retry = new Date('2026-04-15T13:00:00Z');
    h.api.mockRejectedValueOnce(new AriveError('Arive API request returned HTTP 401.'))
      .mockRejectedValueOnce(new AriveTransportError('COOLDOWN', 'Retry later.', retry));
    await h.run();
    expect(h.row).toMatchObject({ enrollmentStatus: 'VERIFIED', projectionVersion: 1, nextAttemptAt: retry,
      lastError: expect.stringContaining('COOLDOWN') });
    h.advanceMs(3_600_000);
    h.api.mockClear().mockRejectedValue(new AriveError('Arive API request returned HTTP 401.'));
    await h.run();
    expect(h.api).toHaveBeenCalledTimes(2);
    expect(h.row).toMatchObject({ enrollmentStatus: 'VERIFIED', projectionVersion: 1,
      lastError: 'Could not complete this Arive read.' });
  });
  it('does not attach an access failure to a changed identity', async () => {
    const h = harness();
    await h.run();
    h.advance();
    h.api.mockImplementationOnce(async () => {
      h.pipeline.loan.loanNumber = '802';
      throw new AriveError('Arive API request returned HTTP 401.');
    });
    await h.run();
    expect(h.row).toMatchObject({ failureCount: 0, lastError: null, projectionVersion: 1, leaseToken: null });
  });
  it('does not publish after pause during a multi-request read', async () => {
    const h = harness();
    const original = h.api.getMockImplementation()!;
    h.api.mockImplementation(async (path) => {
      if (path.endsWith('/trackers')) h.control.enabled = false;
      return original(path);
    });
    expect(await h.run()).toMatchObject({ succeeded: 0 });
    expect(h.row).toMatchObject({ snapshot: {}, notes: [], collectedAt: null, leaseToken: null });
  });
  it('counts time spent reading against the watch interval and rereads a concurrent edit promptly', async () => {
    const h = harness();
    h.row.watchedUntil = new Date('2026-04-15T13:00:00Z');
    const provider = h.api.getMockImplementation()!;
    h.api.mockImplementation(async path => {
      if (path.endsWith('/trackers')) h.advanceMs(12_000);
      return provider(path);
    });
    expect(await h.run()).toMatchObject({ succeeded: 1 });
    expect(h.row.nextAttemptAt).toEqual(h.row.collectedAt);
    const previous = structuredClone(h.row.snapshot);
    let reads = 0;
    h.api.mockImplementation(async path => {
      if (path === '/loans/test-guid' && ++reads === 2) return { ...h.details, totalLoanAmount: 160000 };
      return provider(path);
    });
    expect(await h.run()).toMatchObject({ succeeded: 0 });
    expect(h.row).toMatchObject({
      snapshot: previous, projectionVersion: 1,
      lastError: expect.stringContaining('changed during this read'),
      hintRequestedAt: expect.any(Date),
      nextAttemptAt: new Date('2026-04-15T12:00:14Z'),
    });
  });
  it('does not publish another borrower or consume API calls while paused', async () => {
    const h = harness();
    h.control.enabled = false;
    expect(await h.run()).toMatchObject({ checked: 0 });
    expect(h.api).not.toHaveBeenCalled();
    h.control.enabled = true;
    h.details.loanBorrowers[0].lastName = 'Other';
    expect(await h.run()).toMatchObject({ succeeded: 0 });
    expect(h.row).toMatchObject({ enrollmentStatus: 'REVIEW', projectionVersion: 0, notes: [] });
  });
  it.each([403, 404])('records HTTP %s distinctly and retains its last complete version privately', async code => {
    const h = harness();
    await h.run();
    h.advance();
    h.api.mockRejectedValueOnce(new AriveError(`Arive API request returned HTTP ${code}. Request failed.`));
    expect(await h.run()).toMatchObject({ succeeded: 0 });
    expect(h.row).toMatchObject({ enrollmentStatus: 'REVIEW', enrollmentIssue: expect.stringContaining(`HTTP ${code}`), projectionVersion: 1 });
  });
  it('tags an initial denial with its checked identity and revision, never re-labeling a prior snapshot', async () => {
    const h = harness();
    const denied = new AriveError('Arive API request returned HTTP 403.');
    h.api.mockRejectedValueOnce(denied);
    await h.run();
    expect(h.row).toMatchObject({ enrollmentStatus: 'REVIEW', collectedAt: null, identityHash: expect.any(String),
      connectionRevision: new Date('2026-04-01'), ariveLoanId: '801' });
    await h.run();
    const previousConnection = new Date('2026-03-01');
    Object.assign(h.row, { connectionRevision: previousConnection });
    h.api.mockRejectedValueOnce(denied);
    await h.run();
    expect(h.row).toMatchObject({ enrollmentStatus: 'REVIEW', connectionRevision: previousConnection, projectionVersion: 1 });
  });
  it('does not store review evidence when the live identity changed while Arive was responding', async () => {
    const h = harness();
    h.api.mockImplementationOnce(async () => {
      h.pipeline.loan.loanNumber = '802';
      throw new AriveError('Arive API request returned HTTP 403.');
    });
    await h.run();
    expect(h.row.enrollmentIssue).toBeUndefined();
    expect(h.row.identityHash).toBeUndefined();
    expect(h.row).toMatchObject({ collectedAt: null, leaseToken: null });
  });
});
