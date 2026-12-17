import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { claimExpedited, confirmationDue, finishUnchanged, pilotSource, pilotTiming, scheduledPilotLanes } from './arivePilotScheduler';

vi.mock('server-only', () => ({}));

const date = new Date('2026-04-09T07:08:09.123Z');
const offset = (ms: number) => new Date(+date + ms);
const fixture = () => ({
  projection: { pipelineId: 'test', collectedAt: '2026-04-09T07:08:09.123', watchedUntil: null,
    snapshot: { updatedAt: 'leave alone' }, notes: [{ createdAt: '2026-04-09T07:08:09' }],
    connectionRevision: '2026-04-09T07:08:09.123', fastLeaseUntil: '2026-04-09T07:08:09.123',
    borrowerAttestation: { signedAt: '2026-04-09T07:08:09.123' } },
  pipeline: { dateAssigned: '2026-04-09T07:08:09.123', projectedRevenue: 101.42, finalRevenue: null,
    rateLockConfirmedAt: '2026-04-09T07:08:09.123', archivedAt: null, extraNotes: '2026-04-09T07:08:09.123' },
  loan: { amount: '123456.78', payrollCompRequests: [{ id: 'paid' }] },
  canonical: { everFunded: true }, revision: date, generation: 9, ordinary: true,
});
const reservation = { outcome: 'claimed', file_id: 'test', started: date, generation_id: 9, config_at: date,
  manual_at: offset(-1200), hint_at: offset(-100), reason: 'MANUAL' };
function mockDb() {
  const query = vi.fn();
  const update = vi.fn();
  const execute = vi.fn();
  const db = { $queryRaw: query, $executeRaw: execute, pilotAriveProjection: { updateMany: update } } as unknown as Prisma.TransactionClient;
  return { db, query, update, execute };
}

describe('accelerated Pilot scheduler', () => {
  it.each([[0,8],[1,12],[2,16],[3,22],[4,8]])('bounds level %i and keeps every work class', (level, expected) => {
    const lanes = scheduledPilotLanes(level);
    expect(lanes).toHaveLength(expected);
    expect(lanes).toEqual(expect.arrayContaining(['sweep','priority','admit','quiet']));
  });
  it('checks a signal once more when the tracker was not yet visible', () => {
    expect(confirmationDue('CHANGE',false,date)).toEqual(offset(15_000));
    expect(confirmationDue('CHANGE',true,date)).toBeNull();
    expect(confirmationDue('FOLLOWUP',false,date)).toBeNull();
    expect(confirmationDue('ACTIVE',false,date)).toBeNull();
  });
  it('hydrates UTC timestamps and monetary fields without transforming nested JSON, notes or text', async () => {
    const { db, query } = mockDb();
    query.mockResolvedValueOnce([fixture()]);
    const value = await pilotSource(db, 'test', 'token', true);
    expect(value?.row).toMatchObject({ collectedAt: date, watchedUntil: null, connectionRevision: date, fastLeaseUntil: date,
      notes: fixture().projection.notes, snapshot: fixture().projection.snapshot, borrowerAttestation: fixture().projection.borrowerAttestation,
      pipeline: { dateAssigned: date, rateLockConfirmedAt: date, archivedAt: null, extraNotes: fixture().pipeline.extraNotes,
        finalRevenue: null, loan: { payrollCompRequests: [{ id: 'paid' }] }, ariveSync: { everFunded: true } } });
    expect(value?.row.pipeline.loan.amount.toFixed(2)).toBe('123456.78');
    expect(value?.row.pipeline.projectedRevenue?.toFixed(2)).toBe('101.42');
    const [strings, ...values] = query.mock.calls[0];
    const sql = Prisma.sql(strings, ...values);
    expect(sql.text).toMatch(/FOR SHARE OF .*SKIP LOCKED FOR UPDATE OF q SKIP LOCKED/);
    expect(sql.values).toEqual(['test', 'token']);
  });
  it('pins the claim token, preserves the original queue timestamps and carries the source classification', async () => {
    const { db, query, update } = mockDb();
    query.mockResolvedValueOnce([reservation]).mockResolvedValueOnce([{ ...fixture(), ordinary: false }]);
    const job = await claimExpedited(db, undefined, 'priority');
    expect(job).toMatchObject({ generation: 9, revision: date, started: date, reason: 'MANUAL', ordinary: false,
      row: { manualRefreshRequestedAt: reservation.manual_at, hintRequestedAt: reservation.hint_at } });
    expect(query.mock.calls[0].slice(1)).toEqual([null, expect.any(String), 'priority']);
    expect(query.mock.calls[1].at(-2)).toBe(query.mock.calls[0][2]);
    expect(update).not.toHaveBeenCalled();
  });
  it.each(['paused', 'rotated', 'reconfigured'])('drops a %s job before reads can start', async scenario => {
    const { db, query, update, execute } = mockDb();
    query.mockResolvedValueOnce([reservation]).mockResolvedValueOnce(scenario === 'paused' ? [] :
      [{ ...fixture(), ...(scenario === 'rotated' ? { revision: offset(1) } : { generation: 10 }) }]);
    expect(await claimExpedited(db, 'test', 'sweep')).toBeNull();
    const token = query.mock.calls[0][2];
    expect(update).not.toHaveBeenCalled();
    const [strings, ...values] = execute.mock.calls[0];
    const sql = Prisma.sql(strings, ...values);
    expect(sql.values).toEqual([reservation.manual_at, reservation.hint_at, 'test', token]);
    expect(sql.text).toContain('COALESCE("manualRefreshRequestedAt",');
    expect(sql.text).toContain('COALESCE("hintRequestedAt",');
  });
  it('does not fetch or write source data when disabled or at capacity', async () => {
    const { db, query, update, execute } = mockDb();
    query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ outcome: 'occupied' }]);
    expect(await claimExpedited(db, undefined, 'sweep')).toBeNull();
    expect(await claimExpedited(db, undefined, 'quiet')).toBe('occupied');
    expect(query).toHaveBeenCalledTimes(2);
    expect(update).not.toHaveBeenCalled(); expect(execute).not.toHaveBeenCalled();
  });
  it('measures queue time independently from read and cycle time, and bounds every duration', () => {
    const base = { collectedAt: offset(-50000), nextAttemptAt: offset(-10000), createdAt: offset(-20000),
      manualRefreshRequestedAt: null, hintRequestedAt: null };
    expect(pilotTiming(base, date, offset(2000), 'ACTIVE')).toEqual({ lastQueueMs: 10000, lastReadMs: 2000,
      lastIntervalMs: 52000, lastRefreshReason: 'ACTIVE', fastFailureCount: 0 });
    expect(pilotTiming(base, date, date, 'WATCH').lastQueueMs).toBeNull();
    expect(pilotTiming({ ...base, manualRefreshRequestedAt: offset(-300), hintRequestedAt: offset(-500) },
      date, date, 'MANUAL').lastQueueMs).toBe(300);
    expect(pilotTiming({ ...base, hintRequestedAt: offset(-500) }, date, date, 'CHANGE').lastQueueMs).toBe(500);
    expect(pilotTiming({ ...base, collectedAt: null, nextAttemptAt: null }, date, offset(-1), 'NEW'))
      .toMatchObject({ lastQueueMs: 20000, lastReadMs: 0, lastIntervalMs: null });
    expect(pilotTiming({ ...base, nextAttemptAt: offset(8000) }, date, offset(3e9), 'ACTIVE'))
      .toMatchObject({ lastQueueMs: 0, lastReadMs: 2147483647, lastIntervalMs: 2147483647 });
  });
});

// Optional local PostgreSQL contract test. Set PILOT_PGLITE_PATH to the absolute
// @electric-sql/pglite package path; this never connects to the configured DB.
const pgPath = process.env.PILOT_PGLITE_PATH;
if (pgPath) it('runs the actual Prisma tagged claim and publication queries against in-memory Postgres', async () => {
  expect(isAbsolute(pgPath)).toBe(true);
  expect(JSON.parse(await readFile(join(pgPath, 'package.json'), 'utf8')).name).toBe('@electric-sql/pglite');
  const { PGlite } = createRequire(import.meta.url)(pgPath);
  const pg = new PGlite({ parsers: { 1114:(s:string)=>new Date(s.replace(' ', 'T')+'Z') } });
  let interrupt = false;
  const run = async (strings: TemplateStringsArray, ...values: Prisma.Sql['values']) => {
    const sql = Prisma.sql(strings, ...values);
    const { rows, affectedRows } = await pg.query(sql.text, sql.values);
    if (sql.text.includes('WITH safe AS MATERIALIZED')) return affectedRows;
    if (interrupt && sql.text.includes('claim_file')) {
      await pg.exec(`UPDATE "PilotAriveControl" SET generation=generation+1;
        UPDATE "PilotAriveProjection" SET "hintRequestedAt"='2026-06-30'`);
    }
    return rows;
  };
  const db = { $queryRaw: run, $executeRaw: run } as unknown as Prisma.TransactionClient;
  const migration = (name: string) => readFile(join('prisma', 'migrations', name, 'migration.sql'), 'utf8');
  try {
    await pg.exec(`
      CREATE TYPE "ProcessingPipelineSheet" AS ENUM ('PIPELINE','FUNDING','RESTRUCTURE');
      CREATE TYPE "ProcessingPipelineStatus" AS ENUM ('FUNDED','PENDING_APPROVAL');
      CREATE TABLE "ProcessingPipelineLoan" (id text primary key, sheet "ProcessingPipelineSheet", "sourceTaskId" text,
        "loanId" text, "fundedAt" timestamp(3), "archivedAt" timestamp(3), "dateAssigned" timestamp(3),
        "projectedRevenue" decimal(12,2), "finalRevenue" decimal(12,2));
      CREATE TABLE "AriveTransportRequest" (id text primary key);
      CREATE TABLE "AriveConnectionRuntime" (id text primary key, enabled boolean not null, "cooldownUntil" timestamp(3));
      CREATE TABLE "User" (id text primary key, email text);
      CREATE TABLE "Loan" (id text primary key,"loanNumber" text,"borrowerName" text,"borrowerFirstName" text,
        "borrowerLastName" text,"borrowerPhone" text,"borrowerEmail" text,"propertyAddress" text,amount decimal(12,2),
        program text,"loanOfficerId" text,"secondaryLoanOfficerId" text);
      CREATE TABLE "Task" (id text primary key,"submissionData" jsonb);
      CREATE TABLE "ArivePipelineSync" (id text primary key,"pipelineId" text,"ariveLoanId" text,"ariveGuid" text,
        "enrollmentStatus" text,"verifiedOriginatorEmail" text,"everFunded" boolean);
      CREATE TABLE "PayrollCompRequest" (id text primary key,"loanId" text,"paidAt" timestamp,status text,"fundedImportKey" text);
      CREATE TABLE "ArivePracticeLoan" ("ariveLoanId" text primary key,"ariveGuid" text);
    `);
    await pg.exec(await migration('20261015190000_add_arive_integration_config'));
    await pg.exec(await migration('20261119200000_isolated_leadership_arive'));
    await pg.exec(await migration('20261119225500_pilot_borrower_attestation'));
    await pg.exec(await migration('20261217005000_pilot_scheduling'));
    await pg.exec(await migration('20261217011200_pilot_followup'));
    await pg.exec(`
      INSERT INTO "AriveIntegrationConfig" VALUES ('company','fixture','test','2001-01-01');
      INSERT INTO "AriveConnectionRuntime" VALUES ('company',true,NULL);
      INSERT INTO "PilotAriveControl"(enabled,generation,"cohortLimit","updatedAt",accelerated,"acceleratedAt")
        VALUES (true,9,NULL,now(),true,now());
      INSERT INTO "User" VALUES ('primary','officer@example.test'),('other','secondary@example.test');
      INSERT INTO "Loan"(id,"loanNumber","loanOfficerId",amount) VALUES ('loan','1001','primary',123456.78);
      INSERT INTO "Task" VALUES ('task',NULL);
      INSERT INTO "ProcessingPipelineLoan" VALUES ('test','PIPELINE','task','loan',NULL,NULL,'2026-04-09 07:08:09.123',10.01,NULL);
      INSERT INTO "PilotAriveProjection" ("pipelineId","ariveLoanId","ariveGuid","enrollmentStatus","updatedAt","manualRefreshRequestedAt")
        VALUES ('test','1001','guid','VERIFIED',now(),now());
    `);
    await pg.exec(`UPDATE "PilotAriveProjection" SET "connectionRevision"='2001-01-01'`);
    const unchanged = await claimExpedited(db, 'test', 'priority');
    if (!unchanged || unchanged === 'occupied') throw new Error('Expected an initial lease');
    const checked = new Date(+unchanged.started + 500);
    const finish = () => finishUnchanged(db,unchanged,checked,new Date(+checked + 30_000));
    await pg.exec('BEGIN; UPDATE "PilotAriveControl" SET generation=generation+1');
    expect(await finish()).toBe(false);
    await pg.exec('ROLLBACK; BEGIN; UPDATE "Loan" SET amount=300');
    expect(await finish()).toBe(false);
    await pg.exec(`ROLLBACK; BEGIN; INSERT INTO "ArivePracticeLoan" VALUES ('9999','guid')`);
    expect(await finish()).toBe(false);
    await pg.exec(`ROLLBACK; BEGIN; INSERT INTO "PayrollCompRequest" VALUES ('new','loan',now(),'PAID',NULL)`);
    expect(await finish()).toBe(false);
    await pg.exec('ROLLBACK');
    expect(await finish()).toBe(true);
    expect(await finish()).toBe(false);
    await pg.exec(`UPDATE "PilotAriveProjection" SET "manualRefreshRequestedAt"=now(),"lastAttemptAt"=NULL`);
    const job = await claimExpedited(db, 'test', 'priority');
    if (!job || job === 'occupied') throw new Error('Expected a live lease');
    expect(job.ordinary).toBe(true);
    expect(job.row.pipeline.loan).toMatchObject({ loanOfficer: { email: 'officer@example.test' }, secondaryLoanOfficer: null,
      payrollCompRequests: [] });
    expect(job.row.pipeline.dateAssigned).toEqual(date);
    expect(job.row.pipeline.loan.amount.toFixed(2)).toBe('123456.78');
    expect(job.row.pipeline.ariveSync).toBeNull();
    expect(await pilotSource(db, 'test', 'wrong-lease', true)).toBeNull();
    const reread = () => pilotSource(db, 'test', job.token, true);
    await pg.exec(`
      UPDATE "Loan" SET "secondaryLoanOfficerId"='other';
      INSERT INTO "ArivePipelineSync" VALUES ('sync','test','1001','guid','VERIFIED',NULL,true);
      INSERT INTO "PayrollCompRequest" VALUES ('ignored','loan',NULL,'PENDING',NULL),('paid','loan',NULL,'PAID',NULL);
      UPDATE "Task" SET "submissionData"='{"leadershipPilotTest":true}';
    `);
    expect(await reread()).toMatchObject({ ordinary: false, row: { pipeline: { ariveSync: { everFunded: true },
      loan: { secondaryLoanOfficer: { email: 'secondary@example.test' }, payrollCompRequests: [{ id: 'paid' }] } } } });
    await pg.exec(`UPDATE "Task" SET "submissionData"=NULL; INSERT INTO "ArivePracticeLoan" VALUES ('9999','guid')`);
    expect((await reread())?.ordinary).toBe(false);
    await pg.exec(`UPDATE "PilotAriveControl" SET enabled=false`);
    expect(await reread()).toBeNull();
    await pg.exec(`UPDATE "PilotAriveControl" SET enabled=true;
      UPDATE "PilotAriveProjection" SET "leaseToken"=NULL,"leaseUntil"=NULL,"lastAttemptAt"=NULL,
      "manualRefreshRequestedAt"='2026-05-10',"hintRequestedAt"='2026-05-01'`);
    interrupt = true;
    expect(await claimExpedited(db, 'test', 'priority')).toBeNull();
    const recovered = await pg.query(`SELECT "leaseToken", "leaseUntil", "manualRefreshRequestedAt"::date::text AS manual,
      "hintRequestedAt"::date::text AS hint FROM "PilotAriveProjection"`);
    expect(recovered.rows).toEqual([{ leaseToken: null, leaseUntil: null, manual: '2026-05-10', hint: '2026-06-30' }]);
  } finally {
    await pg.close();
  }
}, 30000);
