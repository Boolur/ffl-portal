import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { Prisma } from '@prisma/client';
vi.mock('server-only', () => ({}));
vi.mock('./prisma', () => ({ prisma: {} }));
import { collectPilotChangeHints, parsePilotChangeHints } from './ariveLeadershipPilotHints';

const start = new Date('2026-04-15T12:00:00Z');
const modified = new Date(+start - 60_000);
const row = { ariveLoanId: '801', sysGUID: 'synthetic-guid', modifiedDateTime: modified.toISOString(),
  currentLoanStatus: { status: 'Docs out' } };

function setup(limit: number | null = null) {
  const control = { enabled: true, cohortLimit: limit, generation: 1, lastHintScanAt: null as Date | null };
  const connection = { updatedAt: new Date(+start - 86_400_000) };
  const file = { pipelineId: 'synthetic-file', ariveLoanId: row.ariveLoanId, ariveGuid: row.sysGUID,
    sourceModifiedAt: modified, sourceStage: 'UNDERWRITING_SUBMITTED', lastAttemptAt: start,
    lastHintModifiedAt: null as Date | null, hintRequestedAt: null as Date | null };
  let queued = 0;
  const tx = {
    $executeRaw: vi.fn(async (parts: TemplateStringsArray) => { if (parts.join('?').includes('UPDATE "PilotAriveProjection"')) queued++; }),
    pilotAriveControl: { findUnique: vi.fn(async () => ({ ...control })), update: vi.fn(async ({ data }) => Object.assign(control, data)) },
    ariveIntegrationConfig: { findUnique: vi.fn(async () => ({ ...connection })) },
    pilotAriveProjection: { findFirst: vi.fn(async () => ({ pipelineId: file.pipelineId })), findMany: vi.fn(async () => [{ ...file }]) },
  };
  // The shared advisory transaction lock serializes separate cron invocations.
  let prior = Promise.resolve();
  const db = { $transaction: (callback: (locked: typeof tx) => Promise<unknown>) => {
    const result = prior.then(() => callback(tx));
    prior = result.then(() => {}, () => {});
    return result;
  } };
  const api = vi.fn(async () => ({ count: 1, rows: [row] }));
  const scan = (at: Date) => collectPilotChangeHints(db as never, at, async () => api as never);
  return { control, connection, file, tx, api, scan, queued: () => queued };
}

describe('modified-loan hints', () => {
  it('uses only a claim and one parameterized enqueue when accelerated', async () => {
    const claimed = { generation: 1, connectionAt: modified, nextScan: new Date(+start+8000), skipped: false };
    const db = { $queryRaw: vi.fn().mockResolvedValueOnce([claimed]).mockResolvedValueOnce([{ ...claimed, skipped: true }]),
      $executeRaw: vi.fn() };
    const api = vi.fn(async () => ({ count: 1, rows: [{ ...row, ignored: 'unsafe-content' }] }));
    for (let i = 0; i < 2; i++)
      expect(await collectPilotChangeHints(db as never, start, async () => api as never, true)).toEqual(claimed.nextScan);
    expect(api).toHaveBeenCalledOnce();
    expect(db.$executeRaw).toHaveBeenCalledOnce();
    const [parts,...params] = db.$executeRaw.mock.calls[0];
    const sql = Prisma.sql(parts,...params);
    expect(sql.text).toContain('FOR UPDATE OF p SKIP LOCKED');
    expect(sql.text).not.toMatch(/synthetic-guid|ProcessingPipelineLoan/);
    expect(sql.values).toContain(row.sysGUID);
    expect(JSON.stringify(sql.values)).not.toContain('unsafe-content');
  });

  const pgPath = process.env.PILOT_PGLITE_PATH;
  if (pgPath) it('fences concurrent listings and only queues verified current matches in Postgres', async () => {
    expect(isAbsolute(pgPath)).toBe(true);
    expect(JSON.parse(await readFile(join(pgPath, 'package.json'), 'utf8')).name).toBe('@electric-sql/pglite');
    const { PGlite } = createRequire(import.meta.url)(pgPath);
    const pg = new PGlite({ parsers: { 1114: (v:string) => new Date(v.replace(' ','T')+'Z') } });
    const run = async (parts: TemplateStringsArray,...args: Prisma.Sql['values']) => {
      const sql = Prisma.sql(parts,...args);
      return (await pg.query(sql.text,sql.values)).rows;
    };
    const db = { $queryRaw:run, $executeRaw:run };
    const api = vi.fn(async () => ({ count:1, rows:[row] }));
    const scan = (at:Date) => collectPilotChangeHints(db as never,at,async () => api as never,true);
    const queued = async () => (await pg.query(`SELECT "pipelineId" AS id FROM "PilotAriveProjection"
      WHERE "hintRequestedAt" IS NOT NULL ORDER BY 1`)).rows.map((v:{id:string})=>v.id);
    try {
      await pg.exec(`
        CREATE TABLE "PilotAriveControl"(id text, enabled boolean, accelerated boolean, "cohortLimit" int,
          "webhookEnabled" boolean, "capacityLevel" int, generation int, "lastHintScanAt" timestamp, "updatedAt" timestamp);
        CREATE TABLE "AriveIntegrationConfig"(id text, "updatedAt" timestamp);
        CREATE TABLE "PilotAriveProjection"("pipelineId" text, "connectionRevision" timestamp, "enrollmentStatus" text,
          "failureCount" int, "ariveLoanId" text, "ariveGuid" text, "sourceModifiedAt" timestamp, "sourceStage" text,
          "lastHintModifiedAt" timestamp, "lastAttemptAt" timestamp, "hintRequestedAt" timestamp, "nextAttemptAt" timestamp);
        INSERT INTO "PilotAriveControl" VALUES ('company',true,true,NULL,true,1,1,NULL,NULL);
        INSERT INTO "AriveIntegrationConfig" VALUES ('company','2026-04-01');
        INSERT INTO "PilotAriveProjection"
          SELECT id,'2026-04-01'::timestamp,'VERIFIED',0,'801','synthetic-guid','2026-04-15 11:59'::timestamp,
            'underwriting',NULL::timestamp,NULL::timestamp,NULL::timestamp,NULL::timestamp
          FROM unnest(ARRAY['stage','modified','same','stale','backoff','guid','connection','held','repeat','later']) AS id;
        UPDATE "PilotAriveProjection" SET "sourceModifiedAt"=NULL WHERE "pipelineId"='modified';
        UPDATE "PilotAriveProjection" SET "sourceStage"='  docs-out ' WHERE "pipelineId"='same';
        UPDATE "PilotAriveProjection" SET "sourceModifiedAt"='2026-04-16' WHERE "pipelineId"='stale';
        UPDATE "PilotAriveProjection" SET "failureCount"=1 WHERE "pipelineId"='backoff';
        UPDATE "PilotAriveProjection" SET "ariveGuid"='other' WHERE "pipelineId"='guid';
        UPDATE "PilotAriveProjection" SET "connectionRevision"='2026-02-01' WHERE "pipelineId"='connection';
        UPDATE "PilotAriveProjection" SET "enrollmentStatus"='REVIEW' WHERE "pipelineId"='held';
        UPDATE "PilotAriveProjection" SET "lastHintModifiedAt"='2026-04-15 11:59',
          "lastAttemptAt"='2026-04-15 11:56' WHERE "pipelineId"='repeat';
        UPDATE "PilotAriveProjection" SET "lastHintModifiedAt"='2026-04-16' WHERE "pipelineId"='later';
      `);
      const next = new Date(+start+8000);
      expect(await Promise.all([scan(start),scan(start)])).toEqual([next,next]);
      expect(api).toHaveBeenCalledOnce();
      expect(await queued()).toEqual(['modified','stage']);
      await pg.exec(`UPDATE "PilotAriveProjection" SET "hintRequestedAt"=NULL, "lastAttemptAt"='2026-04-15 12:00'
        WHERE "pipelineId" IN ('modified','stage')`);
      await scan(next);
      expect(await queued()).toEqual([]);
      await scan(new Date(+start+60_000));
      expect(await queued()).toEqual(['repeat']);
      for (const mutate of [
        'UPDATE "PilotAriveControl" SET generation=2', 'UPDATE "PilotAriveControl" SET enabled=false',
        'UPDATE "PilotAriveControl" SET "capacityLevel"=0', 'UPDATE "PilotAriveControl" SET "lastHintScanAt"=now()',
        'UPDATE "AriveIntegrationConfig" SET "updatedAt"=now()',
      ]) {
        await pg.exec(`BEGIN; UPDATE "PilotAriveProjection" SET "hintRequestedAt"=NULL,"lastHintModifiedAt"=NULL`);
        api.mockImplementationOnce(async () => { await pg.exec(mutate); return { count:1,rows:[row] }; });
        await scan(new Date(+start+90_000));
        expect(await queued()).toEqual([]);
        await pg.exec('ROLLBACK');
      }
      await pg.exec('UPDATE "PilotAriveControl" SET enabled=false');
      expect(await scan(new Date(+start+180_000))).toBeNull();
      expect(api).toHaveBeenCalledTimes(8);
    } finally { await pg.close(); }
  }, 30000);
  it('shares faster fallback checks across accelerated Pilot workers without duplicating a hint', async () => {
    const h = setup();
    Object.assign(h.control, { accelerated: true, webhookEnabled: true });
    await Promise.all([h.scan(start), h.scan(new Date(+start + 7999))]);
    expect(h.api).toHaveBeenCalledTimes(1);
    h.file.hintRequestedAt = start;
    h.file.lastHintModifiedAt = modified;
    await Promise.all([h.scan(new Date(+start + 8000)), h.scan(new Date(+start + 8000))]);
    expect(h.api).toHaveBeenCalledTimes(2);
    expect(h.queued()).toBe(1);
  });
  it('rejects conflicting stage signals for the same identity and source time', () => {
    expect(parsePilotChangeHints({ count: 2, rows: [row, { ...row, currentLoanStatus: { status: 'SUSPENDED' } }] })).toEqual([]);
    expect(parsePilotChangeHints({ count: 1, rows: [row] })[0].stage).toBe('DOCS_OUT');
  });

  it.each([{ limit: null, interval: 20_000 }, { limit: 50, interval: 60_000 }])(
    'limits concurrent listing scans across instances to once every $interval ms', async ({ limit, interval }) => {
      const h = setup(limit);
      await Promise.all([h.scan(start), h.scan(start), h.scan(new Date(+start + interval - 1))]);
      expect(h.api).toHaveBeenCalledTimes(1);
      await h.scan(new Date(+start + interval));
      expect(h.api).toHaveBeenCalledTimes(2);
    },
  );
  it.each(['stage changed', 'small cohort', 'same stage', 'older list', 'older than hint', 'wrong GUID',
    'already queued', 'recently rechecked', 'persistent mismatch', 'newer source'])(
    'queues a complete read only for valid eligible signals (%s)', async scenario => {
      const h = setup(scenario === 'small cohort' ? 10 : null);
      if (scenario === 'same stage') h.file.sourceStage = 'docs-out';
      if (scenario === 'older list') h.file.sourceModifiedAt = new Date(+modified + 1);
      if (scenario === 'older than hint') h.file.lastHintModifiedAt = new Date(+modified + 1);
      if (scenario === 'wrong GUID') h.file.ariveGuid = 'another-guid';
      if (['already queued', 'recently rechecked', 'persistent mismatch'].includes(scenario)) {
        h.file.lastHintModifiedAt = modified;
        if (scenario !== 'recently rechecked') h.file.lastAttemptAt = new Date(+start - 5 * 60_000);
        if (scenario === 'already queued') h.file.hintRequestedAt = start;
      }
      if (scenario === 'newer source') h.file.sourceModifiedAt = new Date(+modified - 1);
      await h.scan(start);
      expect(h.queued()).toBe(['stage changed', 'persistent mismatch', 'newer source'].includes(scenario) ? 1 : 0);
      expect(h.tx.pilotAriveProjection.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { enrollmentStatus: 'VERIFIED', connectionRevision: h.connection.updatedAt, failureCount: 0, ariveLoanId: { in: ['801'] } },
      }));
    },
  );
  it.each(['paused', 'generation changed', 'credentials rotated', 'newer scan claimed'])(
    'discards an in-flight list if %s', async scenario => {
      const h = setup();
      h.api.mockImplementationOnce(async () => {
        if (scenario === 'paused') h.control.enabled = false;
        if (scenario === 'generation changed') h.control.generation++;
        if (scenario === 'credentials rotated') h.connection.updatedAt = start;
        if (scenario === 'newer scan claimed') h.control.lastHintScanAt = new Date(+start + 20_000);
        return { count: 1, rows: [row] };
      });
      await h.scan(start);
      expect(h.queued()).toBe(0);
      expect(h.tx.pilotAriveProjection.findMany).not.toHaveBeenCalled();
    },
  );
});
