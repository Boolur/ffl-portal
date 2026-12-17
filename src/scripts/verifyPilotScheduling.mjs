import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Disposable in-memory PostgreSQL. Only synthetic data, no application connection.
const runtime = process.argv[2];
assert(runtime && path.isAbsolute(runtime), 'Pass the absolute path to @electric-sql/pglite');
assert.equal(JSON.parse(await readFile(path.join(runtime, 'package.json'), 'utf8')).name, '@electric-sql/pglite');
const { PGlite } = await import(pathToFileURL(path.join(runtime, 'dist/index.js')).href);
process.env.TZ = 'UTC';
const db = new PGlite();
const migration = name => readFile(new URL('../../prisma/migrations/' + name + '/migration.sql', import.meta.url), 'utf8');
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
let counter = 0;
const claim = (id = null, lane = 'default', token = 'lease-' + ++counter) =>
  one('SELECT * FROM bisu_pilot.claim_file($1,$2,$3)', [id, token, lane]);
async function add(id, patch = '', sheet = 'PIPELINE') {
  await db.query('INSERT INTO "ProcessingPipelineLoan"(id,sheet) VALUES ($1,$2)', [id, sheet]);
  await db.query(`INSERT INTO "PilotAriveProjection" ("pipelineId","ariveLoanId","enrollmentStatus","updatedAt")
    VALUES ($1,'1001','VERIFIED',now())`, [id]);
  if (patch) await db.query('UPDATE "PilotAriveProjection" SET ' + patch + ' WHERE "pipelineId"=$1', [id]);
}
async function expectNext(id, reason, lane = 'default') {
  const row = await claim(null, lane);
  assert.equal(row?.outcome, 'claimed', 'Expected ' + id + ' in ' + lane);
  assert.equal(row.file_id, id);
  assert.equal(row.reason, reason);
  assert.equal(row.generation_id, 9);
  assert.equal(row.config_at.toISOString(), '2001-01-01T00:00:00.000Z');
  const lease = await one('SELECT * FROM "PilotAriveProjection" WHERE "pipelineId"=$1', [id]);
  assert.equal(lease.lastRefreshReason, reason);
  assert.equal(lease.leaseToken, 'lease-' + counter);
  assert.equal(lease.leaseUntil - row.started, 180000);
  assert.equal(lease.manualRefreshRequestedAt, null);
  assert.equal(lease.hintRequestedAt, null);
  return row;
}
const clear = () => db.exec('DELETE FROM "ProcessingPipelineLoan"');
try {
  await db.exec(`
    CREATE TYPE "ProcessingPipelineSheet" AS ENUM ('PIPELINE','FUNDING','RESTRUCTURE');
    CREATE TYPE "ProcessingPipelineStatus" AS ENUM ('FUNDED','PENDING_APPROVAL');
    CREATE TABLE "ProcessingPipelineLoan" (id text primary key, sheet "ProcessingPipelineSheet" not null,
      "fundedAt" timestamp(3), "archivedAt" timestamp(3), version integer not null default 3);
    CREATE TABLE "AriveTransportRequest" (id text primary key);
    CREATE TABLE "AriveConnectionRuntime" (id text primary key, enabled boolean not null, "cooldownUntil" timestamp(3));
    CREATE ROLE anon; CREATE ROLE authenticated;
  `);
  await db.exec(await migration('20261015190000_add_arive_integration_config'));
  await db.exec(await migration('20261119200000_isolated_leadership_arive'));
  await db.exec(await migration('20261217005000_pilot_scheduling'));
  await db.exec(await migration('20261217011200_pilot_followup'));
  for (const role of ['anon', 'authenticated']) {
    assert.deepEqual(await one(`SELECT has_schema_privilege('${role}','bisu_pilot','USAGE') AS access,
      has_function_privilege('${role}','bisu_pilot.claim_file(text,text,text)','EXECUTE') AS execute`),
    { access: false, execute: false });
  }
  await db.exec(`
    INSERT INTO "AriveIntegrationConfig" VALUES ('company','fixture','test','2001-01-01');
    INSERT INTO "AriveConnectionRuntime" VALUES ('company',true,NULL);
    INSERT INTO "PilotAriveControl" (enabled,generation,"cohortLimit","updatedAt") VALUES (true,9,NULL,now());
  `);
  const manual = '"manualRefreshRequestedAt"=now()';
  const hint = '"hintRequestedAt"=now()';
  const watch = '"watchedUntil"=now()+interval \'10 minutes\'';
  const future = '"nextAttemptAt"=now()+interval \'1 minute\'';
  await add('first-pass', '"collectedAt"=now()-interval \'1 hour\',sheet=\'FUNDING\',' + future);
  await db.exec('UPDATE "PilotAriveControl" SET accelerated=true,"acceleratedAt"=now()');
  await expectNext('first-pass','ACTIVE','sweep');
  await db.exec('UPDATE "PilotAriveProjection" SET "leaseToken"=NULL,"leaseUntil"=NULL,"lastAttemptAt"=NULL,"collectedAt"=now()');
  assert.equal(await claim(), undefined);
  await db.exec(`UPDATE "PilotAriveProjection" SET "followupAt"=now()-interval '1 second',"failureCount"=1`);
  assert.equal(await claim(), undefined);
  await db.exec(`UPDATE "PilotAriveProjection" SET "failureCount"=0`);
  await expectNext('first-pass','FOLLOWUP','priority');
  await db.exec('UPDATE "PilotAriveControl" SET accelerated=false,"acceleratedAt"=NULL');
  await clear();
  await add('manual', manual + ',' + future);
  await add('hint', hint + ',' + future);
  await add('watched', watch + ',' + future);
  await add('active');
  await add('quiet', '', 'FUNDING');
  await add('new', '"enrollmentStatus"=\'PENDING\'');
  assert.equal(await claim(), undefined);
  await db.exec(`UPDATE "PilotAriveControl" SET accelerated=true,"acceleratedAt"=now()-interval '5 minutes'`);
  assert.equal(await claim(null, 'default', ''), undefined);
  for (const statement of [
    'UPDATE "PilotAriveControl" SET enabled=false',
    'UPDATE "PilotAriveControl" SET "cohortLimit"=10',
    'UPDATE "AriveConnectionRuntime" SET enabled=false',
    'DELETE FROM "AriveConnectionRuntime"',
    'UPDATE "AriveConnectionRuntime" SET "cooldownUntil"=now()+interval \'1 minute\'',
    'DELETE FROM "AriveIntegrationConfig"',
  ]) {
    await db.exec('BEGIN; ' + statement);
    assert.equal(await claim('manual'), undefined, statement);
    assert.equal(await claim('hint'), undefined, statement);
    await db.exec('ROLLBACK');
  }
  assert.ok((await expectNext('manual', 'MANUAL', 'sweep')).manual_at);
  assert.equal(await claim('manual'), undefined);
  assert.ok((await expectNext('hint', 'CHANGE')).hint_at);
  await expectNext('watched', 'WATCH');
  await expectNext('quiet', 'QUIET', 'quiet');
  await expectNext('new', 'NEW', 'admit');
  await expectNext('active', 'ACTIVE');
  assert.equal(await claim(), undefined);
  assert.equal((await one('SELECT count(*)::int n FROM "ProcessingPipelineLoan" WHERE version=3')).n, 6);

  await clear();
  await add('watched', watch);
  await add('hint', hint);
  await add('recent', '"nextAttemptAt"=now()-interval \'5 minutes\'');
  await add('older', '"nextAttemptAt"=now()-interval \'10 minutes\'', 'RESTRUCTURE');
  await expectNext('older', 'ACTIVE', 'sweep');
  await expectNext('recent', 'ACTIVE', 'sweep');
  await expectNext('hint', 'CHANGE');
  await expectNext('watched', 'WATCH');

  await clear();
  for (const [id, patch] of [
    ['retry-manual', manual + ',' + future + ',"failureCount"=1'],
    ['retry-hint', hint + ',' + future + ',"failureCount"=2'],
    ['ten-second', manual + ',"lastAttemptAt"=now()'],
    ['lease', '"leaseToken"=\'existing\',"leaseUntil"=now()+interval \'1 minute\''],
    ['fast', '"fastLeaseToken"=\'existing\',"fastLeaseUntil"=now()+interval \'1 minute\''],
    ['inactive', '"enrollmentStatus"=\'EXCLUDED\''],
    ['future', future],
  ]) await add(id, patch);
  await add('old-funding', '', 'FUNDING');
  await db.exec(`UPDATE "ProcessingPipelineLoan" SET "fundedAt"=now()-interval '91 days' WHERE id='old-funding'`);
  assert.equal(await claim(), undefined);
  await db.exec(`UPDATE "PilotAriveProjection" SET "leaseUntil"=now()-interval '1 minute' WHERE "pipelineId"='lease'`);
  await expectNext('lease', 'ACTIVE');
  await db.exec(`UPDATE "PilotAriveProjection" SET "manualRefreshRequestedAt"=now() WHERE "pipelineId"='old-funding'`);
  await expectNext('old-funding', 'MANUAL');

  for (const [age, budget] of [[0,4],[90,6],[150,8]]) {
    await clear();
    await db.exec(`UPDATE "PilotAriveControl" SET "acceleratedAt"=now()-interval '${age} seconds'`);
    for (let i = 0; i <= budget; i++) await add('file-' + i);
    for (let i = 0; i < budget; i++) await expectNext('file-' + i, 'ACTIVE');
    assert.equal((await claim()).outcome, 'occupied');
    await add('manual', manual); await add('hint', hint); await add('watch', watch);
    await expectNext('manual', 'MANUAL'); await expectNext('hint', 'CHANGE');
    assert.equal((await claim('watch')).outcome, 'occupied');
  }
  for (const [age, quietBudget] of [[0,1],[150,2]]) {
    await clear();
    await db.exec(`UPDATE "PilotAriveControl" SET "acceleratedAt"=now()-interval '${age} seconds'`);
    for (let i = 0; i < 3; i++) await add('quiet-' + i, '', 'FUNDING');
    for (let i = 0; i < quietBudget; i++) await expectNext('quiet-' + i, 'QUIET', 'quiet');
    assert.equal(await claim(null, 'quiet'), undefined);
  }
  console.log('Pilot scheduling migration passed: gates, priority, cooldown, backoff, leases, sweep and quiet budgets, reserved slots.');
} finally {
  await db.close();
}
