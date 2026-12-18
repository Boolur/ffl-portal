import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { Prisma } from '@prisma/client';
import { afterEach, expect, it, vi } from 'vitest';
import { readAriveReadinessMetrics } from './ariveReadinessMetrics';

const now = new Date('2026-01-02T00:00:30Z');
const empty = {
  requestsMinute: 0, requests24h: 0, throttles24h: 0, errors5xx24h: 0,
  measuredNotes24h: 0, lateNotes24h: 0, worstNoteSeconds: null, untimedRenders24h: 0,
};
const transaction = (runtime: object | null, query: unknown = vi.fn().mockResolvedValueOnce([{ compacted: false }])
  .mockResolvedValueOnce([empty])) => ({
  pilotAriveControl: { findUnique: async () => ({ enabled: true }) },
  ariveRolloutControl: { findUnique: async () => null },
  ariveConnectionRuntime: { findUnique: async () => runtime },
  $queryRaw: query,
} as unknown as Prisma.TransactionClient);

afterEach(() => vi.unstubAllEnvs());

it('separates deployment, controls, staff ceiling, provider window and polling intervals from measured latency', async () => {
  vi.stubEnv('ARIVE_ROLLOUT_ENABLED', 'true');
  vi.stubEnv('ARIVE_CANONICAL_APPLY_ENABLED', 'false');
  const tx = transaction({
    allowanceSource: 'OPERATOR_AUTHORIZED', operatorRequestLimit: 120, quotaConfirmedAt: now,
    providerRequestLimit: 900, providerWindowSeconds: 300, cooldownUntil: new Date(+now + 5000),
    encryptedAccessToken: 'private',
  });
  const samples = [60001, null, -4, Number.NaN, ...Array.from({ length: 19 }, (_, i) => (i + 1) * 1000)];
  expect(await readAriveReadinessMetrics(tx, now, samples)).toEqual({
    ...empty, pilotEnabled: true, staffCollection: false, staffApplication: false,
    staffEnrollment: false, staffWritesAllowed: false, staffLimitPerMinute: 120,
    providerLimit: 900, providerWindowSeconds: 300, cooldownUntil: '2026-01-02T00:00:35.000Z',
    p50Seconds: 10.5, p95Seconds: 19, worstSeconds: 60.1,
  });
});

it('does not invent a cap, delay or active cooldown without evidence', async () => {
  const tx = transaction({ operatorRequestLimit: 120, providerRequestLimit: 10, providerWindowSeconds: 1, cooldownUntil: now });
  expect(await readAriveReadinessMetrics(tx, now, [null])).toMatchObject({
    ...empty, staffLimitPerMinute: null, providerLimit: null, providerWindowSeconds: null,
    cooldownUntil: null, p50Seconds: null, p95Seconds: null, worstSeconds: null,
  });
  expect(await readAriveReadinessMetrics(transaction({ reportedRequestsPerMinute: 45 }), now, []))
    .toMatchObject({ providerLimit: 45, providerWindowSeconds: 60 });
});

// Optional local SQL contract, with no configured database connection.
const pgPath = process.env.PILOT_PGLITE_PATH;
if (pgPath) it('counts raw and compacted Pilot starts exactly and only times source-stamped notes', async () => {
  expect(isAbsolute(pgPath)).toBe(true);
  expect(JSON.parse(await readFile(join(pgPath, 'package.json'), 'utf8')).name).toBe('@electric-sql/pglite');
  const { PGlite } = createRequire(import.meta.url)(pgPath);
  const pg = new PGlite();
  const tx = transaction(null, async (strings: TemplateStringsArray, ...values: Prisma.Sql['values']) => {
    const sql = Prisma.sql(strings, ...values);
    return (await pg.query(sql.text, sql.values)).rows;
  });
  try {
    await pg.exec(`
      CREATE TABLE "AriveTransportRequest" ("connectionId" text, kind text, "startedAt" timestamp, "statusCode" int);
      CREATE TABLE "PilotAriveRenderAck" (surface text, "renderedAt" timestamp, "sourceChangedAt" timestamp);
      INSERT INTO "AriveTransportRequest" VALUES
        ('company', 'PILOT_FAST_GET', '2026-01-01 00:00:30', 429),
        ('company', 'PILOT_FAST_GET', '2026-01-01 23:59:30', 500),
        ('company', 'PILOT_AUTH', '2026-01-01 23:59:31', 429),
        ('company', 'PILOT_GET', '2026-01-02 00:00:30', 200),
        ('company', 'PILOT_GET', '2026-01-02 00:00:31', 503),
        ('company', 'STAFF_GET', '2026-01-02 00:00:01', 503),
        ('other', 'PILOT_GET', '2026-01-02 00:00:01', 503);
      INSERT INTO "PilotAriveRenderAck" VALUES
        ('NOTES', '2026-01-02', '2026-01-01 23:59:00'),
        ('NOTES', '2026-01-02', '2026-01-01 23:58:59.999'),
        ('NOTES', '2026-01-02', '2026-01-02 00:00:01'),
        ('NOTES', '2026-01-02 00:00:31', '2026-01-01'),
        ('GRID', '2026-01-02', NULL),
        ('DETAIL', '2026-01-02', NULL);
      BEGIN READ ONLY;
    `);
    expect(await readAriveReadinessMetrics(tx, now, [])).toMatchObject({
      requestsMinute: 2, requests24h: 3, throttles24h: 1, errors5xx24h: 1,
      measuredNotes24h: 2, lateNotes24h: 1, worstNoteSeconds: 60.1, untimedRenders24h: 3,
    });
    await pg.exec(`
      COMMIT;
      CREATE SCHEMA bisu_pilot_private;
      CREATE TABLE bisu_pilot_private.request_minutes (connection_id text, bucket timestamp, sample_count int,
        first_start timestamp, last_start timestamp, offsets smallint[]);
      INSERT INTO bisu_pilot_private.request_minutes VALUES
        ('company', '2026-01-01', 4, '2026-01-01 00:00:29', '2026-01-01 00:00:30.001', '{-1000,0,1,1}'),
        ('company', '2026-01-01 23:59', 2, '2026-01-01 23:59:30', '2026-01-01 23:59:31', '{0,1000}'),
        ('company', '2026-01-02', 2, '2026-01-02 00:00:30', '2026-01-02 00:00:31', '{0,1000}');
      BEGIN READ ONLY;
    `);
    expect(await readAriveReadinessMetrics(tx, now, [])).toMatchObject({
      requestsMinute: 4, requests24h: 8, throttles24h: 1, errors5xx24h: 1,
    });
  } finally {
    await pg.close();
  }
}, 30000);
