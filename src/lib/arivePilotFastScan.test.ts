import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
vi.mock('server-only', () => ({}));
vi.mock('./prisma', () => ({ prisma: {} }));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/ariveCrypto', () => ({}));
vi.mock('./ariveTransportPrisma', () => ({}));
import { runPilotFastScan } from './arivePilotFastScan';
import { pilotIdentityHash } from './ariveLeadershipPilotIdentity';
import { AriveTransportError } from './ariveTransport';

const loan = { id: 'test', loanNumber: '123', borrowerName: 'Synthetic Test', borrowerFirstName: 'Synthetic',
  borrowerLastName: 'Test', loanOfficer: { email: 'synthetic@example.invalid' }, secondaryLoanOfficer: null };
const note = { id: '1', author: 'Arive user', text: 'Pending Items: example', createdAt: '', updatedAt: '', replies: [] };
const raw = { id: '1', text: note.text };
const payoff = { name: 'PAYOFFS', currentTrackerStatus: { name: 'ORDERED', date: '2026-01-01' } };
const saved = { name: 'PAYOFFS', label: 'Payoffs', status: 'ORDERED', statusLabel: 'Ordered', date: '2026-01-01', history: [] };

function harness() {
  const time = new Date();
  const job = {
    pipelineId: 'file', generation: 3, projectionVersion: 2, ariveLoanId: '123', ariveGuid: 'guid',
    identityHash: pilotIdentityHash(loan), loan, pipelineVersion: 5, loanUpdatedAt: time,
    fastLeaseToken: 'test-token', fastLeaseUntil: new Date(+time+60_000), connectionRevision: time, collectedAt: time,
    notes: [note], trackers: [saved],
  };
  const writes: string[] = [];
  let claimed = false;
  const state = { canFinish: true, loanNotes: [raw] as unknown[], count: 1, trackers: [payoff] as unknown[] };
  const db = {
    $executeRaw: (strings: TemplateStringsArray, ...values: Prisma.Sql[]) => {
      const query = Prisma.sql(strings,...values).text;
      if (query.startsWith('UPDATE')) writes.push(query);
      return state.canFinish ? 1 : 0;
    },
    $queryRaw: () => { if (claimed) return []; claimed = true; return [job]; },
    $transaction: (values: unknown[]) => values,
  };
  const api = vi.fn(async (path: string) => path.endsWith('/trackers')
    ? { loanTrackers: state.trackers } : { loanNotes: state.loanNotes, count: state.count });
  const session = vi.fn(async () => api);
  const run = () => runPilotFastScan({ deadlineMs: Date.now()+120_000, db: db as never, session });
  return { state, job, api, writes, session, run };
}

describe('Pilot-only change hints for changes outside the modified listing', () => {
  it('compares complete notes and normalized trackers without rewriting a snapshot', async () => {
    const h = harness();
    h.state.loanNotes.push({ id: '2', text: 'Another' });
    h.state.count = 2;
    h.job.notes.unshift({ ...note, id: '2', text: 'Another' });
    h.state.trackers = [{ ...payoff, currentTrackerStatus: [payoff.currentTrackerStatus] }];
    expect(await h.run()).toEqual({ checked: 1, queued: 0, failed: 0, discarded: 0 });
    expect(h.api.mock.calls).toEqual([['/loans/guid/notes?limit=100&offset=0'], ['/loans/guid/trackers']]);
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0].split('FROM')[0]).not.toMatch(/notes|snapshot|hintRequestedAt|nextAttemptAt|collectedAt|updatedAt/);
  });
  it.each([
    ['reply', [{ ...raw, nestedNotes: [{ id: '2', text: 'Changed' }] }]],
    ['edit', [{ ...raw, text: 'Pending Items: edited' }]],
    ['deletion', []],
  ] as const)('queues exactly one full read for a note %s', async (_, rows) => {
    const h = harness();
    h.state.loanNotes = [...rows]; h.state.count = rows.length;
    expect(await h.run()).toMatchObject({ checked: 1, queued: 1 });
    expect(h.api).toHaveBeenCalledTimes(1);
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0]).toContain('"hintRequestedAt"=coalesce(');
    expect(h.writes[0].split('FROM')[0]).not.toMatch(/notes|snapshot|collectedAt|updatedAt/);
  });
  it.each([
    { currentTrackerStatus: { name: 'RECEIVED' } },
    { currentTrackerStatus: { name: 'ORDERED', date: '2026-01-02' } },
    { trackerStatusesHistory: [{ name: 'RECEIVED' }] },
  ])('queues changed payoff status, date and history %j', async updates => {
    const h = harness();
    h.state.trackers = [{ ...payoff, ...updates }];
    expect(await h.run()).toMatchObject({ checked: 1, queued: 1 });
  });
  it.each(['malformed notes','malformed tracker','throttle','invalid mapping','expired lease'])('does not publish on %s', async reason => {
    const h = harness();
    if (reason==='malformed notes') h.state.count = 2;
    if (reason==='malformed tracker') h.state.trackers = [null];
    if (reason==='throttle') h.api.mockRejectedValueOnce(new AriveTransportError('COOLDOWN','paused'));
    if (reason==='invalid mapping') h.job.identityHash='changed';
    if (reason==='expired lease') h.job.fastLeaseUntil=new Date(0);
    expect(await h.run()).toMatchObject({ failed: 1, queued: 0, checked: 0 });
    if (reason==='invalid mapping' || reason==='expired lease') expect(h.api).not.toHaveBeenCalled();
    expect(h.writes[0].split('FROM')[0]).not.toMatch(/fastCheckedAt|hintRequestedAt|nextAttemptAt|collectedAt|updatedAt/);
  });
  it('discards late results after pause, rotation, replacement, or full read', async () => {
    const h = harness();
    h.state.canFinish=false;
    h.state.loanNotes=[{...raw,text:'edited'}];
    expect(await h.run()).toEqual({ discarded: 1, checked: 0, queued: 0, failed: 0 });
    for (const key of ['c.enabled','c.generation','"connectionRevision"','"fastLeaseToken"','"projectionVersion"','"leaseUntil"','"archivedAt"']) {
      expect(h.writes[0]).toContain(key);
    }
  });
});
