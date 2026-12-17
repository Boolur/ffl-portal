import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { Prisma } from '@prisma/client';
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
  const pgPath = process.env.PILOT_PGLITE_PATH;
  if (pgPath) it('queues only unique verified UUIDs and refuses conflicting, duplicated and paused events in Postgres', async () => {
    expect(isAbsolute(pgPath)).toBe(true);
    expect(JSON.parse(await readFile(join(pgPath, 'package.json'), 'utf8')).name).toBe('@electric-sql/pglite');
    const { PGlite } = createRequire(import.meta.url)(pgPath);
    const pg = new PGlite();
    const db = { $executeRaw: async (parts: TemplateStringsArray, ...args: Prisma.Sql['values']) => {
      const sql = Prisma.sql(parts, ...args);
      return (await pg.query(sql.text, sql.values)).affectedRows;
    } } as unknown as Db;
    const guid = '01234567-89ab-cdef-0123-456789abcdef';
    const signal = { sysGUID: guid.toUpperCase().replaceAll('-', '') };
    try {
      await pg.exec(`
        CREATE TABLE "PilotAriveControl"(id text, enabled boolean, "webhookEnabled" boolean, "webhookState" jsonb, "webhookDelivery" jsonb);
        CREATE TABLE "AriveIntegrationConfig"(id text, "updatedAt" timestamp);
        CREATE TABLE "ProcessingPipelineLoan"(id text, sheet text, "archivedAt" timestamp, "fundedAt" timestamp);
        CREATE TABLE "PilotAriveProjection"("pipelineId" text, "failureCount" int, "connectionRevision" timestamp,
          "enrollmentStatus" text, "ariveGuid" text, "ariveLoanId" text, "collectedAt" timestamp,
          "lastWebhookAt" timestamp, "hintRequestedAt" timestamp, "nextAttemptAt" timestamp);
        INSERT INTO "PilotAriveControl" VALUES ('company',true,true,
          '{"connection":"${revision.toISOString()}","events":{"${stage}":{"state":"CONFIRMED"}}}', '{}');
        INSERT INTO "AriveIntegrationConfig" VALUES ('company','2026-01-01');
        INSERT INTO "ProcessingPipelineLoan" VALUES ('a','PIPELINE',null,null),('b','PIPELINE',null,null);
        INSERT INTO "PilotAriveProjection" VALUES ('a',0,'2026-01-01','VERIFIED','${guid}','42',now(),null,null,now());
      `);
      const deliver = async (body: object = signal) => {
        expect((await receivePilotWebhook(send(callback, body), db)).status).toBe(200);
        return (await pg.query(`SELECT "webhookDelivery"->'${stage}'->>'lastOutcome' AS outcome,
          (SELECT count(*)::int FROM "PilotAriveProjection" WHERE "hintRequestedAt" IS NOT NULL) AS queued
          FROM "PilotAriveControl"`)).rows[0];
      };
      expect(await deliver({ ...signal, LoanId: 43 })).toEqual({ outcome:'NO_MATCH', queued:0 });
      expect(await deliver({ sysGUID: 43 })).toEqual({ outcome:'NO_MATCH', queued:0 });
      expect(await deliver({ sysGUID: '42' })).toEqual({ outcome:'QUEUED', queued:1 });
      await pg.exec(`UPDATE "PilotAriveProjection" SET "lastWebhookAt"=NULL,"hintRequestedAt"=NULL;`);
      expect(await deliver()).toEqual({ outcome:'QUEUED', queued:1 });
      expect(await deliver()).toEqual({ outcome:'COALESCED', queued:1 });
      await pg.exec(`UPDATE "PilotAriveProjection" SET "lastWebhookAt"=NULL,"hintRequestedAt"=NULL;
        INSERT INTO "PilotAriveProjection" VALUES ('b',0,'2026-01-01','VERIFIED','${guid.toUpperCase()}','43',now(),null,null,now());`);
      expect(await deliver()).toEqual({ outcome:'MULTIPLE_MATCHES', queued:0 });
      await pg.exec(`DELETE FROM "PilotAriveProjection" WHERE "pipelineId"='b';
        UPDATE "PilotAriveControl" SET enabled=false,"webhookDelivery"='{}';`);
      expect(await deliver()).toEqual({ outcome:null, queued:0 });
    } finally { await pg.close(); }
  }, 30000);
  it('uses a numeric sysGUID only as a display ID hint and rejects contradictory loan numbers', () => {
    for (const event of [stage, tracker]) {
      expect(parsePilotSignal({ sysGUID: '42' }, event)).toEqual({ number:'42', guid:null });
      expect(parsePilotSignal({ sysGuid: 42, loanId: '42' }, event)).toEqual({ number:'42', guid:null });
      expect(parsePilotSignal({ sysGUID: 42, loanNumber: 43 }, event)).toBeNull();
      expect(parsePilotSignal({ sysGUID: 42, loan: { guid:'opaque' } }, event)).toEqual({ number:'42', guid:'opaque' });
      expect(parsePilotSignal({ loanGuid:'42' }, event)).toEqual({ number:null, guid:'42' });
    }
  });
  it('canonicalizes only UUIDs in tracker signals without accepting ambiguous identities', () => {
    const guid = '01234567-89ab-cdef-0123-456789abcdef';
    const compact = guid.replaceAll('-', '').toUpperCase();
    expect(parsePilotSignal({ sysGUID: compact, loan: { guid } }, tracker)).toEqual({ number: null, guid });
    expect(parsePilotSignal({ sysGUID: guid.toUpperCase() }, stage)).toEqual({ number: null, guid });
    expect(parsePilotSignal({ sysGUID: 'Case-Sensitive' }, tracker)?.guid).toBe('Case-Sensitive');
    expect(parsePilotSignal({ sysGUID: compact, loan: { guid: 'different' } }, tracker)).toBeNull();
  });
  it('never queries on invalid proof and counts only authenticated malformed deliveries', async () => {
    const write = vi.fn();
    const db = { $executeRaw: write } as unknown as Db;
    for (const url of [callback.replace(stage, tracker), callback.replace('proof=', 'proof=0'), callback.replace('rev=1', 'rev=2')]) {
      expect((await receivePilotWebhook(send(url), db)).status).toBe(404);
    }
    expect(write).not.toHaveBeenCalled();
    for (const data of [{ loanId: 42, extra: 'x'.repeat(16_384) }, { event: tracker, loanId: 42 },
      { loanId: 42, data: { loanNumber: 43 } }, { loanId: null }, { id: 42 }]) {
      expect((await receivePilotWebhook(send(callback, data), db)).status).toBe(400);
    }
    expect(write.mock.calls.map(call => call.at(-2))).toEqual([
      'INVALID_PAYLOAD', 'WRONG_EVENT', 'AMBIGUOUS_REFERENCE', 'INVALID_REFERENCE', 'MISSING_REFERENCE',
    ]);
    for (const call of write.mock.calls) {
      expect(call).toContain(false);
      expect(call).not.toContain('42');
    }
    expect(parsePilotSignal({ data: { LoanID: 42, SysGUID: 'abc-def' } }, stage)).toEqual({ number: '42', guid: 'abc-def' });
  });

  it('allows nested loan IDs or GUIDs and never picks an unrelated delivery ID', async () => {
    const payload = { id: 4321, Event: { Type: stage, Data: { Loan: { Id: 'synthetic-guid', Number: 42 } } } };
    expect(parsePilotSignal(payload, stage)).toEqual({ number: '42', guid: 'synthetic-guid' });
    expect(parsePilotSignal({ message: JSON.stringify([{ event_data: { arive_loan_id: 'guid-123' } }]) }, stage))
      .toEqual({ number: null, guid: 'guid-123' });
    expect(parsePilotSignal({ loanId: 42, payload: { LoanDetails: { number: 43 } } }, stage)).toBeNull();
    expect(parsePilotSignal([{ loanId: 42 }, { loanId: 43 }], stage)).toBeNull();
    expect(parsePilotSignal({ data: { id: 42 } }, stage)).toBeNull();
    const write = vi.fn();
    const db = { $executeRaw: write } as unknown as Db;
    const response = await receivePilotWebhook(send(callback, { ...payload, sensitiveKey: 'privateValue' }), db);
    expect(response.status).toBe(200);
    const call = write.mock.calls[0];
    const diagnostic = JSON.parse(call.at(-1));
    expect(diagnostic).toEqual({
      numeric: true, guid: true, unknown: true, object: true, nested: true, array: false, encoded: false,
      fields: ['data', 'event', 'id', 'loan', 'number', 'type'], format: 'OPAQUE',
    });
    expect(JSON.stringify(call)).not.toMatch(/sensitiveKey|privateValue|proof=/);
    expect(call[0].join('?')).toContain('UPDATE "PilotAriveControl" c SET "webhookDelivery"');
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
