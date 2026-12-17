import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { reviewedOwnerCondition } from './arivePilotReviewedOwner';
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
  const writes: Array<Record<string, unknown>> = [];
  const calls: (string | null)[] = [];
  const jobs: (typeof job | null)[] = [job];
  const state = { canFinish: true, loanNotes: [raw] as unknown[], count: 1, trackers: [payoff] as unknown[] };
  const db = {
    $queryRaw: (query: TemplateStringsArray, prior: string | null, token: string | null) => {
      expect(query.join('?')).toContain('bisu_pilot.advance_scan(');
      calls.push(token);
      if (prior) writes.push(JSON.parse(prior));
      return [{ accepted: !!prior && state.canFinish, ...(token && jobs.shift() || { pipelineId: null }) }];
    },
  };
  const api = vi.fn(async (path: string) => path.endsWith('/trackers')
    ? { loanTrackers: state.trackers } : { loanNotes: state.loanNotes, count: state.count });
  const session = vi.fn(async () => api);
  const run = () => runPilotFastScan({ deadlineMs: Date.now()+120_000, db: db as never, session });
  return { state, job, jobs, api, writes, calls, session, run };
}

describe('Pilot-only change hints for changes outside the modified listing', () => {
  it('uses a separate read session per concurrent lane and reuses each for later loans', async () => {
    const h = harness();
    const other = harness().api;
    h.session.mockResolvedValueOnce(h.api).mockResolvedValueOnce(other);
    for (let i = 1; i < 6; i++) {
      h.jobs.push({ ...h.job, pipelineId: 'file-' + i, ariveGuid: 'guid-' + i, fastLeaseToken: 'lease-' + i });
    }
    expect(await h.run()).toEqual({ checked: 6, queued: 0, failed: 0, discarded: 0 });
    expect(h.calls).toHaveLength(8); // six loans plus one initial claim per lane
    expect(h.session).toHaveBeenCalledTimes(2);
    expect(h.api).toHaveBeenCalledTimes(6);
    expect(other).toHaveBeenCalledTimes(6);
    const paths = [...h.api.mock.calls, ...other.mock.calls].map(([path]) => path);
    expect(new Set(paths).size).toBe(12);
  });
  it.each(['generation', 'connectionRevision'])('opens a fresh session after a %s change', async field => {
    const h = harness();
    const replacement = harness().api;
    h.session.mockResolvedValueOnce(h.api).mockResolvedValueOnce(replacement);
    const rotated = field === 'generation' ? { generation: h.job.generation + 1 }
      : { connectionRevision: new Date(+h.job.connectionRevision + 1) };
    // The second lane has no work. Both reads after the change use the new session.
    h.jobs.push(null, { ...h.job, ...rotated, ariveGuid: 'next' }, { ...h.job, ...rotated, ariveGuid: 'last' });
    expect(await h.run()).toMatchObject({ checked: 3, failed: 0 });
    expect(h.session).toHaveBeenCalledTimes(2);
    expect(h.api).toHaveBeenCalledTimes(2);
    expect(replacement.mock.calls).toEqual([
      ['/loans/next/notes?limit=100&offset=0'], ['/loans/next/trackers'],
      ['/loans/last/notes?limit=100&offset=0'], ['/loans/last/trackers'],
    ]);
  });
  it('stops the old session if the new connection is unavailable', async () => {
    const h = harness();
    h.session.mockResolvedValueOnce(h.api).mockRejectedValueOnce(new Error('unavailable'));
    h.jobs.push(null, { ...h.job, generation: 4, ariveGuid: 'reconfigured' }, { ...h.job, generation: 4 });
    expect(await h.run()).toEqual({ checked: 1, queued: 0, failed: 1, discarded: 0 });
    expect(h.session).toHaveBeenCalledTimes(2);
    expect(h.api).toHaveBeenCalledTimes(2);
    expect(h.jobs).toHaveLength(1);
  });
  it('compares complete notes and normalized trackers without rewriting a snapshot', async () => {
    const h = harness();
    h.state.loanNotes.push({ id: '2', text: 'Another' });
    h.state.count = 2;
    h.job.notes.unshift({ ...note, id: '2', text: 'Another' });
    h.state.trackers = [{ ...payoff, currentTrackerStatus: [payoff.currentTrackerStatus] }];
    expect(await h.run()).toEqual({ checked: 1, queued: 0, failed: 0, discarded: 0 });
    expect(h.api.mock.calls).toEqual([['/loans/guid/notes?limit=100&offset=0'], ['/loans/guid/trackers']]);
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0]).toMatchObject({ result: 'same', fastLeaseToken: 'test-token' });
    expect(JSON.stringify(h.writes)).not.toMatch(/notes|trackers|snapshot|borrower|loanOfficer|example.invalid|Pending Items/);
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
    expect(h.writes[0]).toMatchObject({ result: 'changed', pipelineId: 'file' });
    expect(JSON.stringify(h.writes)).not.toMatch(/notes|trackers|snapshot|borrower|loanOfficer|Pending Items/);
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
    expect(h.writes[0]).toMatchObject({ result: 'retry' });
    if (reason==='throttle') expect(h.calls.at(-1)).toBeNull();
  });
  it('discards late results after pause, rotation, replacement, or full read', async () => {
    const h = harness();
    h.state.canFinish=false;
    h.state.loanNotes=[{...raw,text:'edited'}];
    expect(await h.run()).toEqual({ discarded: 1, checked: 0, queued: 0, failed: 0 });
    expect(h.writes[0]).toMatchObject({
      generation: 3, fastLeaseToken: 'test-token', projectionVersion: 2, pipelineVersion: 5,
      connectionRevision: h.job.connectionRevision.toISOString(), identityHash: h.job.identityHash,
      loanId: h.job.loan.id, loanUpdatedAt: h.job.loanUpdatedAt.toISOString(),
    });
  });
  it('keeps the SQL reviewed-file exception aligned with the full collector', () => {
    const sql = readFileSync('prisma/migrations/20261217011420_pilot_scan_admission/migration.sql', 'utf8');
    const normalize = (s: string) => s.replace(/\s+/g, ' ');
    expect(normalize(sql)).toContain(normalize(reviewedOwnerCondition().text));
  });
});
