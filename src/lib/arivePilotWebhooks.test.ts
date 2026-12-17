import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coordinatePilotWebhooks, decodeSubscriptions } from './arivePilotWebhooks';
import { parsePilotSignal, pilotHookEvents, pilotHookUrl, receivePilotWebhook } from './arivePilotWebhookReceiver';
import { sharedAriveSessionIfEnabled } from './ariveTransportPrisma';

vi.mock('server-only', () => ({}));
vi.mock('./prisma', () => ({ prisma: {} }));
vi.mock('./ariveTransportPrisma', () => ({ sharedAriveSessionIfEnabled: vi.fn() }));

const secret = 'synthetic-test-only'.repeat(2);
const revision = new Date('2026-01-01T00:00:00.000Z');
const [stage, tracker] = pilotHookEvents;
const callback = pilotHookUrl(stage, revision, secret);
const send = (url = callback, data: unknown = { Event: stage, LoanId: 42 }) =>
  new Request(url, { method: 'POST', body: JSON.stringify(data) });
const claim = { checked: new Date(), generation: 5, connection: revision };
type Db = NonNullable<Parameters<typeof coordinatePilotWebhooks>[0]>;
function fakeDatabase() {
  let state = {};
  const write = vi.fn(async (_sql: TemplateStringsArray, next: string) => { state = JSON.parse(next); return 1; });
  const read = vi.fn(async (sql: TemplateStringsArray): Promise<unknown[]> =>
    sql.join('').includes('RETURNING') ? [{ ...claim, prior: state }] : [{ ok: true }]);
  const db = { $queryRaw: read, $executeRaw: write } as unknown as Db;
  return { db, read, write, snapshot: () => state };
}

beforeEach(() => {
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('NEXTAUTH_SECRET', secret);
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe('Pilot ARIVE subscription coordinator', () => {
  it('avoids all provider calls in previews and when the enabled, due claim fails', async () => {
    const { db, read } = fakeDatabase();
    vi.stubEnv('VERCEL_ENV', 'preview');
    await coordinatePilotWebhooks(db);
    expect(read).not.toHaveBeenCalled();
    vi.stubEnv('VERCEL_ENV', 'production');
    read.mockResolvedValue([]);
    await coordinatePilotWebhooks(db);
    expect(sharedAriveSessionIfEnabled).not.toHaveBeenCalled();
  });

  it('subscribes once, verifies by listing and persists no callback proof', async () => {
    const { db, snapshot } = fakeDatabase();
    const hooks: object[] = [];
    const request = vi.fn(async (path: string, body?: object) => {
      if (path === '/hooks') return { data: { rows: hooks, count: hooks.length } };
      expect(path).toBe('/hooks/subscribe');
      hooks.push(body!);
      return { created: true };
    });
    vi.mocked(sharedAriveSessionIfEnabled).mockResolvedValue(request);
    await coordinatePilotWebhooks(db);
    await coordinatePilotWebhooks(db);
    expect(hooks).toEqual(pilotHookEvents.map(Event => ({ Event, WebhookUrl: pilotHookUrl(Event, revision, secret) })));
    expect(snapshot()).toMatchObject({ status: 'READY', connection: revision.toISOString() });
    expect(JSON.stringify(snapshot())).not.toContain('proof');
    const [parse, opts] = vi.mocked(sharedAriveSessionIfEnabled).mock.calls[0];
    await expect(parse(new Response('not JSON', { status: 201 }))).resolves.toEqual({ created: true });
    await expect(parse(new Response('secret', { status: 403 }))).rejects.toMatchObject({ http: 403 });
    await opts!.beforeSend!();
  });

  it('never replaces a conflicting subscription or retries an ambiguous create', async () => {
    const { db, snapshot } = fakeDatabase();
    const request = vi.fn(async (path: string) => {
      if (path === '/hooks') return [{ event: stage, webhookUrl: 'https://example.invalid/existing' }];
      throw new Error('sensitive provider error');
    });
    vi.mocked(sharedAriveSessionIfEnabled).mockResolvedValue(request);
    await coordinatePilotWebhooks(db);
    await coordinatePilotWebhooks(db);
    expect(request.mock.calls.filter(([path]) => path !== '/hooks')).toHaveLength(1);
    expect(snapshot()).toMatchObject({ status: 'REVIEW', events: {
      [stage]: { state: 'CONFLICT' }, [tracker]: { state: 'UNCONFIRMED' },
    } });
    expect(JSON.stringify(snapshot())).not.toMatch(/sensitive|example.invalid/);
  });

  it('refuses incomplete or ambiguous lists before any mutation', () => {
    for (const response of [undefined, { rows: [], count: 2 }, { hooks: [], next: 'more' }, { rows: [], data: [] },
      { data: [{}] }, { items: [{ Event: tracker }] }]) expect(decodeSubscriptions(response)).toBeNull();
  });

  it('stops if pause, revision or concurrent claim invalidates the reservation', async () => {
    const { db, read, write } = fakeDatabase();
    write.mockResolvedValue(0);
    const request = vi.fn(async () => []);
    vi.mocked(sharedAriveSessionIfEnabled).mockResolvedValue(request);
    await coordinatePilotWebhooks(db);
    expect(request).toHaveBeenCalledExactlyOnceWith('/hooks');
    read.mockResolvedValue([]);
    await expect(vi.mocked(sharedAriveSessionIfEnabled).mock.calls[0][1]!.beforeSend!()).rejects.toThrow();
  });
});

describe('Pilot webhook receiver', () => {
  it('rejects tampered event, proof or revision and oversized or ambiguous payloads before querying', async () => {
    const write = vi.fn();
    const db = { $executeRaw: write } as unknown as Db;
    for (const url of [callback.replace(stage, tracker), callback.replace('proof=', 'proof=0'), callback.replace('rev=1', 'rev=2')]) {
      expect((await receivePilotWebhook(send(url), db)).status).toBe(404);
    }
    for (const data of [{ loanId: 42, extra: 'x'.repeat(16_384) }, { event: tracker, loanId: 42 },
      { loanId: 42, data: { loanNumber: 43 } }, { loanId: null }, { id: 42 }]) {
      expect((await receivePilotWebhook(send(callback, data), db)).status).toBe(400);
    }
    expect(write).not.toHaveBeenCalled();
    expect(parsePilotSignal({ data: { LoanID: 42, SysGUID: 'abc-def' } }, stage)).toEqual({ number: '42', guid: 'abc-def' });
  });

  it('acknowledges unknown and known loans identically and queues only scoped, deduplicated Pilot hints', async () => {
    const write = vi.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    const db = { $executeRaw: write } as unknown as Db;
    for (const loanId of [42, 43]) {
      expect((await receivePilotWebhook(send(callback, { loanId, stage: 'UNTRUSTED' }), db)).status).toBe(200);
    }
    const sql = write.mock.calls[0][0].join('?');
    expect(sql).toContain('UPDATE "PilotAriveProjection"');
    expect(sql).not.toContain('UPDATE "ProcessingPipelineLoan"');
    for (const guard of ['webhookEnabled', 'connectionRevision', 'VERIFIED', 'lastWebhookAt', 'failureCount', 'HAVING count(*)=1']) {
      expect(sql).toContain(guard);
    }
    expect(JSON.stringify(write.mock.calls)).not.toContain('UNTRUSTED');
    expect(sharedAriveSessionIfEnabled).not.toHaveBeenCalled();
  });
});
