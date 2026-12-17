import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { Prisma } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { types } from 'pg';

const mock = vi.hoisted(() => ({
  prisma: { $queryRaw: vi.fn(), $executeRaw: vi.fn() },
  options: vi.fn(), connect: vi.fn(), query: vi.fn(), release: vi.fn(), on: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('./prisma', () => ({ prisma: mock.prisma }));
vi.mock('@/lib/prisma', () => ({ prisma: mock.prisma }));
vi.mock('@/lib/ariveCrypto', async () => import('./ariveCrypto'));
vi.mock('pg', async original => ({
  ...await original<typeof import('pg')>(),
  Pool: class {
    constructor(public options: unknown) { mock.options(options); }
    connect = mock.connect;
    on = mock.on;
  },
}));
import { pilotExecute, pilotQuery, setPilotPoolCapacity } from './arivePilotDatabase';

const syntheticUrl = 'postgresql://postgres.abcdefghij1234567890:p%3Aa%2Fb@aws-0-us-east-1.pooler.supabase.com:6543/postgres?pgbouncer=true';
const key = 'bisuPilotPg';
beforeEach(() => {
  Reflect.deleteProperty(globalThis, key);
  vi.resetAllMocks();
  vi.stubEnv('DATABASE_URL', syntheticUrl);
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('ARIVE_SHARED_TRANSPORT_ENABLED', 'true');
  mock.connect.mockResolvedValue({ query: mock.query, release: mock.release });
  mock.query.mockResolvedValue({ rows: [{ ok: true }], rowCount: 1 });
  mock.prisma.$queryRaw.mockResolvedValue([{ original: true }]);
  mock.prisma.$executeRaw.mockResolvedValue(1);
});
afterEach(() => {
  setPilotPoolCapacity(0);
  Reflect.deleteProperty(globalThis, key);
  vi.unstubAllEnvs();
});

describe('Pilot transaction-pooler statements', () => {
  it('shares and shrinks one small pool across overlapping scheduled jobs', async () => {
    setPilotPoolCapacity(1);
    await pilotQuery(mock.prisma)`SELECT 1`;
    const config = mock.options.mock.calls[0][0];
    expect(config.max).toBe(4);
    expect(config.connectionTimeoutMillis).toBe(6000);
    for (const [level, expected] of [[2,5],[3,8],[1,4],[0,2],[999,2]]) {
      setPilotPoolCapacity(level);
      await pilotQuery(mock.prisma)`SELECT 1`;
      expect(config.max).toBe(expected);
      expect(config.connectionTimeoutMillis).toBe(expected > 2 ? 6000 : 1500);
    }
    expect(mock.options).toHaveBeenCalledTimes(1);
  });
  it('uses one small reusable TLS pool with unnamed statements and UTC database timestamps', async () => {
    vi.stubEnv('DATABASE_URL', syntheticUrl + '&sslmode=no-verify&max=500&host=other.invalid');
    const time = new Date('2026-04-15T01:23:45Z');
    const nested = Prisma.sql`AND state=${'test'}`;
    expect(await pilotQuery<{ ok: boolean }>(mock.prisma)`SELECT ${time} FROM example WHERE id=${'key'} ${nested}`).toEqual([{ ok: true }]);
    expect(await pilotExecute(mock.prisma)`UPDATE example SET state=${'changed'}`).toBe(1);
    expect(mock.options).toHaveBeenCalledTimes(1);
    const config = mock.options.mock.calls[0][0];
    expect(config).toMatchObject({ host:'aws-0-us-east-1.pooler.supabase.com', port:6543,
      user: 'postgres.abcdefghij1234567890', database: 'postgres', password: 'p:a/b', max: 2,
      idleTimeoutMillis: 5000, connectionTimeoutMillis: 1500, allowExitOnIdle: true,
      ssl:{ rejectUnauthorized:true, servername:'aws-0-us-east-1.pooler.supabase.com' } });
    expect(config).not.toHaveProperty('connectionString');
    expect(config.types.getTypeParser(types.builtins.TIMESTAMP,'text')('2026-04-15 01:23:45')).toEqual(time);
    expect(config.types.getTypeParser(types.builtins.TIMESTAMP,'text')('2026-04-15 01:23:45.123')).toEqual(new Date(+time + 123));
    expect(config.types.getTypeParser(types.builtins.DATE,'text')('2026-04-15')).toEqual(new Date('2026-04-15T00:00:00Z'));
    expect(config.types.getTypeParser(types.builtins.INT8,'text')('9223372036854775807')).toBe(BigInt('9223372036854775807'));
    expect(config.types.getTypeParser(types.builtins.INT4,'text')('7')).toBe(7);
    expect(mock.query.mock.calls[0][0]).toEqual({
      text:'SELECT $1 FROM example WHERE id=$2 AND state=$3', values:[time.toISOString(),'key','test'] });
    expect(mock.release.mock.calls).toEqual([[false],[false]]);
    expect(mock.prisma.$queryRaw).not.toHaveBeenCalled();
    expect(mock.prisma.$executeRaw).not.toHaveBeenCalled();
  });
  it('passes SQL nulls, bigint and millisecond UTC parameters without coercing precision or timezone', async () => {
    const revision = BigInt('9223372036854775807');
    const at = new Date('2026-04-15T01:23:45.123Z');
    mock.query.mockResolvedValueOnce({ rows: [{ stamp: null, revision, at }], rowCount: 1 });
    const rows = await pilotQuery(mock.prisma)`SELECT ${null}::timestamp stamp, ${revision}::bigint revision, ${at}::timestamp(3) at`;
    expect(rows).toEqual([{ stamp: null, revision, at }]);
    expect(mock.query.mock.calls[0][0].values).toEqual([null, revision, at.toISOString()]);
  });
  it.each([
    'invalid', syntheticUrl.replace('6543','5432'), syntheticUrl.replace('.com:', '.com.other.invalid:'),
    syntheticUrl.replace('postgresql:', 'https:'), syntheticUrl.replace('pgbouncer=true','pgbouncer=false'),
    syntheticUrl.replace('postgres.', 'other.'), syntheticUrl + '&schema=other', syntheticUrl.replace('/postgres?', '/other?'),
  ])('never opens the low-latency pool for an unrecognized configuration (case %#)', async raw => {
    vi.stubEnv('DATABASE_URL', raw);
    expect(await pilotQuery(mock.prisma)`SELECT 1`).toEqual([{ original: true }]);
    expect(mock.connect).not.toHaveBeenCalled();
  });
  it('never escapes a transaction or uses the low-latency pool in previews and disabled deployments', async () => {
    const tx = { $queryRaw: vi.fn().mockResolvedValue([{ transactional: true }]) };
    expect(await pilotQuery(tx)`SELECT 1`).toEqual([{ transactional: true }]);
    vi.stubEnv('VERCEL_ENV','preview');
    await pilotExecute(mock.prisma)`UPDATE example SET state=${'changed'}`;
    vi.stubEnv('VERCEL_ENV','production');
    vi.stubEnv('ARIVE_SHARED_TRANSPORT_ENABLED','false');
    await pilotQuery(mock.prisma)`SELECT 1`;
    expect(mock.connect).not.toHaveBeenCalled();
  });
  it('requeues a saturated collector once without spilling work to the staff pool or duplicating SQL', async () => {
    setPilotPoolCapacity(3);
    mock.connect.mockRejectedValueOnce(new Error('timeout exceeded when trying to connect'));
    expect(await pilotExecute(mock.prisma)`UPDATE example SET state=${'changed'}`).toBe(1);
    expect(mock.connect).toHaveBeenCalledTimes(2);
    expect(mock.query).toHaveBeenCalledTimes(1);
    expect(mock.prisma.$executeRaw).not.toHaveBeenCalled();
  });
  it('bounds repeated queue waits and lets the next Pilot checkout proceed immediately', async () => {
    setPilotPoolCapacity(1);
    const busy = new Error('timeout exceeded when trying to connect');
    mock.connect.mockRejectedValueOnce(busy).mockRejectedValueOnce(busy);
    await expect(pilotQuery(mock.prisma)`SELECT 1`).rejects.toThrow('Pilot database pool is busy');
    expect(mock.connect).toHaveBeenCalledTimes(2);
    expect(mock.query).not.toHaveBeenCalled();
    expect(await pilotQuery(mock.prisma)`SELECT 1`).toEqual([{ ok:true }]);
    expect(mock.prisma.$queryRaw).not.toHaveBeenCalled();
  });
  it.each([0,3])('backs off on a connection refusal at level %i before sending SQL', async level => {
    setPilotPoolCapacity(level);
    mock.connect.mockRejectedValueOnce(new Error('TLS verification failed'));
    expect(await pilotQuery(mock.prisma)`SELECT 1`).toEqual([{ original: true }]);
    expect(await pilotExecute(mock.prisma)`UPDATE example SET state=${'changed'}`).toBe(1);
    expect(mock.connect).toHaveBeenCalledTimes(1);
    expect(mock.query).not.toHaveBeenCalled();
  });
  it('does not replay uncertain reservations or completions, discards the client and redacts failures', async () => {
    mock.query.mockRejectedValue(new Error('test-private-pg-diagnostics'));
    await expect(pilotQuery(mock.prisma)`SELECT 1`).rejects.toThrow('Pilot database statement could not be confirmed.');
    await expect(pilotExecute(mock.prisma)`UPDATE example SET state=${'changed'}`).rejects.toThrow('Pilot database statement could not be confirmed.');
    expect(mock.release.mock.calls).toEqual([[true],[true]]);
    expect(mock.prisma.$queryRaw).not.toHaveBeenCalled();
    expect(mock.prisma.$executeRaw).not.toHaveBeenCalled();
  });
  it('does not reuse the previous pool after connection rotation', async () => {
    await pilotQuery(mock.prisma)`SELECT 1`;
    vi.stubEnv('DATABASE_URL', syntheticUrl.replace('p%3Aa%2Fb','rotated'));
    expect(await pilotQuery(mock.prisma)`SELECT 1`).toEqual([{ original: true }]);
    expect(mock.connect).toHaveBeenCalledTimes(1);
  });
});

const pgPath = process.env.PILOT_PGLITE_PATH;
if (pgPath) it('uses the tagged Pilot SQL against PostgreSQL and releases an accelerated lease only once', async () => {
  expect(isAbsolute(pgPath)).toBe(true);
  expect(JSON.parse(await readFile(join(pgPath,'package.json'),'utf8')).name).toBe('@electric-sql/pglite');
  const { PGlite } = createRequire(import.meta.url)(pgPath);
  const pg = new PGlite();
  try {
    await pg.exec(`CREATE TABLE "AriveTransportRequest" (id text PRIMARY KEY, "connectionId" text, kind text,
      "finishedAt" timestamp(3), "responseMs" integer, "statusCode" integer);
      INSERT INTO "AriveTransportRequest"(id,"connectionId",kind) VALUES
        ('fast','company','PILOT_FAST_GET'),('retry','company','PILOT_FAST_GET_RETRY'),
        ('ordinary','company','GET'),('other','another','PILOT_FAST_GET');`);
    mock.query.mockImplementation(async ({ text, values }) => {
      const result = await pg.query(text,values);
      return { rows: result.rows, rowCount: result.affectedRows };
    });
    const { createPrismaAriveTransportStore } = await import('./ariveTransportPrisma');
    const store = createPrismaAriveTransportStore(mock.prisma as never, () => new Date());
    const finished = new Date('2026-04-15T01:23:45Z');
    await store.finishPilotGet!('fast',finished,200,230);
    await store.finishPilotGet!('fast',finished,500,999);
    await store.finishPilotGet!('retry',finished,null);
    await store.finishPilotGet!('ordinary',finished,200);
    await store.finishPilotGet!('other',finished,200);
    expect(await pilotQuery(mock.prisma)`SELECT id,"statusCode","responseMs" FROM "AriveTransportRequest"
      WHERE "finishedAt"=${finished}::timestamp ORDER BY id`).toEqual([
      { id: 'fast', statusCode:200, responseMs:230 }, { id:'retry', statusCode:null, responseMs:null }]);
    expect(mock.prisma.$executeRaw).not.toHaveBeenCalled();
  } finally { await pg.close(); }
},30000);
