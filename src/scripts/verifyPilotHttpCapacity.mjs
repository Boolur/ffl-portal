import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Local PostgreSQL only. Pass an absolute path to @electric-sql/pglite.
const runtime = process.argv[2];
assert(runtime && path.isAbsolute(runtime));
assert.equal(JSON.parse(await readFile(path.join(runtime, 'package.json'), 'utf8')).name, '@electric-sql/pglite');
const { PGlite } = await import(pathToFileURL(path.join(runtime, 'dist/index.js')).href);
process.env.TZ = 'UTC';
const db = new PGlite();
const migration = name => readFile(new URL('../../prisma/migrations/' + name + '/migration.sql', import.meta.url), 'utf8');
const one = async sql => (await db.query(sql)).rows[0];
try {
  const base = await migration('20261112190000_pilot_rollout_infrastructure');
  await db.exec(base.slice(base.indexOf('CREATE TABLE "AriveConnectionRuntime"'), base.indexOf('CREATE TABLE "PilotPracticeTask"')));
  await db.exec(base.slice(base.indexOf('CREATE INDEX "AriveTransportRequest_'), base.indexOf('CREATE INDEX "PilotPracticeTask_')));
  await db.exec(await migration('20261015190000_add_arive_integration_config'));
  await db.exec(await migration('20261113003000_arive_operator_request_budget'));
  const leadership = await migration('20261119200000_isolated_leadership_arive');
  await db.exec(leadership.split('CREATE TABLE "PilotAriveProjection"')[0]);
  const scheduling = await migration('20261217005000_pilot_scheduling');
  await db.exec(scheduling.split('ALTER TABLE "PilotAriveProjection"')[0]);
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
  await db.exec(await migration('20261217010000_pilot_fast_read'));
  await db.exec(await migration('20261217020000_pilot_capacity'));
  await db.exec(await migration('20261217020100_pilot_capacity_http'));
  await db.exec(await migration('20261223210100_arive_pressure_index'));
  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.equal((await one(`SELECT has_table_privilege('${role}','bisu_pilot_private.read_health','SELECT') AS access`)).access,false);
    assert.deepEqual(await one(`SELECT has_schema_privilege('${role}','bisu_pilot_private','USAGE') AS access,
      has_function_privilege('${role}','bisu_pilot_private.reserve_read(text,text,text,integer,timestamp,boolean)','EXECUTE') AS execute`),
    { access: false, execute: false });
  }
  await db.exec(`INSERT INTO "PilotAriveControl" (enabled,generation,"updatedAt") VALUES (true,7,now());
    INSERT INTO "AriveIntegrationConfig" VALUES ('company','fixture','test','2001-01-01');
    INSERT INTO "AriveConnectionRuntime" (id,enabled,"quotaKeyFingerprint","credentialFingerprint","encryptedAccessToken",
      "accessTokenExpiresAt","allowanceSource","operatorAuthorizedAt","operatorAuthorizedById","operatorRequestLimit","updatedAt")
    VALUES ('company',true,'key','credentials','fixture',now()+interval '1 hour','OPERATOR_AUTHORIZED',
      now()-interval '1 day','admin-test',120,now());`);
  let id = 0;
  async function reserve(expected, generation = 7, revision = '2001-01-01') {
    const row = await one(`SELECT * FROM bisu_pilot_private.reserve_read('${++id}','key','credentials',${generation},'${revision}',false)`);
    assert.equal(row.result, expected);
    assert.equal(row.token_cipher, expected === 'OK' ? 'fixture' : null);
    assert.equal(row.generation_number, expected === 'OK' ? 7 : null);
  }
  await reserve('FALLBACK');
  await db.exec(`UPDATE "PilotAriveControl" SET accelerated=true,"acceleratedAt"=now()-interval '1 hour'`);
  await reserve('DISABLED', 6);
  await reserve('CREDENTIALS_CHANGED', 7, '2001-01-02');
  for (const [patch, expected] of [
    ['"quotaConfirmedAt"=now()', 'FALLBACK'], ['"reportedRequestsPerMinute"=100', 'FALLBACK'],
    ['"cooldownUntil"=now()+interval \'1 minute\'', 'FALLBACK'], ['"operatorAuthorizedById"=NULL', 'FALLBACK'],
    ['"operatorRequestLimit"=0', 'FALLBACK'], ['"quotaKeyFingerprint"=NULL', 'FALLBACK'],
    ['enabled=false', 'DISABLED'], ['"credentialFingerprint"=NULL', 'TOKEN_REQUIRED'],
    ['"accessTokenExpiresAt"=now()+interval \'45 seconds\'', 'TOKEN_REQUIRED'],
  ]) {
    await db.exec('BEGIN; UPDATE "AriveConnectionRuntime" SET ' + patch);
    await reserve(expected);
    await db.exec('ROLLBACK');
  }
  assert.equal((await one('SELECT count(*)::int AS n FROM "AriveTransportRequest"')).n, 0);
  await reserve('OK', 'NULL'); await reserve('OK'); await reserve('BUSY');
  async function successes(count, start) {
    await db.exec(`INSERT INTO "AriveTransportRequest"(id,"connectionId","keyFingerprint",kind,"startedAt","leaseUntil","finishedAt","statusCode")
      SELECT 'seed-'||i,'company','key','PILOT_FAST_GET',now()-i*interval '1 second',
        now()-i*interval '1 second'+interval '45 seconds',now()-i*interval '1 second',200
      FROM generate_series(${start},${start + count - 1}) i`);
  }
  await successes(35, 1);
  await reserve('BUSY');
  await successes(35, 36);
  await reserve('OK'); await reserve('OK'); await reserve('BUSY');
  await successes(70, 71);
  for (const status of [null, 429, 503]) {
    await db.exec(`BEGIN; UPDATE "AriveTransportRequest" SET "statusCode"=${status} WHERE id='seed-3'`);
    await reserve('BUSY');
    await db.exec('ROLLBACK');
  }
  await reserve('OK'); await reserve('OK'); await reserve('BUSY');
  // Use a volume large enough to span more than a bounded 192-success sample.
  // Keep every operation local to the disposable PGlite instance.
  await db.exec(`UPDATE "PilotAriveControl" SET "cohortLimit"=NULL;
    DELETE FROM "AriveTransportRequest";
    INSERT INTO "AriveTransportRequest"(id,"connectionId","keyFingerprint",kind,"startedAt","leaseUntil","finishedAt","statusCode","responseMs")
      SELECT 'bulk-'||i,'company','key','PILOT_FAST_GET',now()-i*interval '50 milliseconds'-interval '200 milliseconds',
        now()-i*interval '50 milliseconds'+interval '45 seconds',now()-i*interval '50 milliseconds',200,200
      FROM generate_series(1,3500) i;
    ANALYZE "AriveTransportRequest"`);
  async function fill(limit) {
    const { n } = await one('SELECT count(*)::int AS n FROM "AriveTransportRequest" WHERE "finishedAt" IS NULL');
    for (let i=n; i<limit; i++) await reserve('OK');
    await reserve('BUSY');
  }
  for (const [level,limit] of [[0,6],[1,8],[2,10],[3,14]]) {
    await db.exec(`UPDATE "PilotAriveControl" SET "capacityLevel"=${level}`);
    await fill(limit);
    assert.equal((await one('SELECT healthy_slots AS n FROM bisu_pilot_private.read_health')).n,limit);
  }
  await db.exec(`DELETE FROM "AriveTransportRequest" WHERE "finishedAt" IS NULL`);
  await reserve('OK'); await reserve('OK');
  const pressure = async (patch, expected='BUSY') => {
    await db.exec('BEGIN; ' + patch);
    await reserve(expected);
    await db.exec('ROLLBACK');
  };
  // Outstanding staff work and recent failures must preempt even a warm sample.
  await pressure(`UPDATE "AriveTransportRequest" SET kind='GET' WHERE "finishedAt" IS NULL`);
  await pressure(`UPDATE "AriveTransportRequest" SET "startedAt"=now()-interval '6 seconds' WHERE "finishedAt" IS NULL`);
  for (const status of [null,408,429,500,503]) {
    await pressure(`UPDATE "AriveTransportRequest" SET "finishedAt"=now(),"statusCode"=${status} WHERE id='bulk-1'`);
  }
  await pressure(`UPDATE "AriveTransportRequest" SET "finishedAt"=now(),"responseMs"=5500 WHERE id='bulk-1'`);
  await pressure(`UPDATE "AriveTransportRequest" SET "finishedAt"=null,"statusCode"=null,"leaseUntil"=now()-interval '30 seconds' WHERE id='bulk-1200'`);
  await pressure(`DELETE FROM bisu_pilot_private.read_health;
    UPDATE "AriveTransportRequest" SET "statusCode"=503 WHERE id='bulk-2000'`);
  await pressure(`UPDATE "AriveConnectionRuntime" SET "quotaConfirmedAt"=now()`,'FALLBACK');
  await pressure(`UPDATE "AriveConnectionRuntime" SET "cooldownUntil"=now()+interval '1 minute'`,'FALLBACK');
  await pressure(`UPDATE "AriveConnectionRuntime" SET "cooldownUntil"=now()-interval '1 minute'`);
  await pressure(`UPDATE "AriveConnectionRuntime" SET "accessTokenExpiresAt"=now()`,'TOKEN_REQUIRED');
  await pressure(`UPDATE "PilotAriveControl" SET enabled=false`,'DISABLED');
  await pressure(`UPDATE "PilotAriveControl" SET generation=8`,'DISABLED');
  await pressure(`UPDATE "PilotAriveControl" SET "acceleratedAt"=now()`);
  await pressure(`UPDATE "AriveConnectionRuntime" SET "operatorAuthorizedAt"=now()`);
  await reserve('CREDENTIALS_CHANGED',7,'2001-01-02');
  await db.exec('BEGIN; UPDATE "PilotAriveControl" SET "cohortLimit"=10');
  await fill(6);
  await db.exec('ROLLBACK');
  for (const [seconds,ms,limit] of [[65,200,4],[115,200,4],[124,200,8],[134,200,10],[160,200,14],
    [160,1000,6],[160,2000,4],[160,null,6]]) {
    await db.exec(`BEGIN;
      UPDATE "PilotAriveControl" SET "acceleratedAt"=now()-interval '${seconds} seconds';
      UPDATE "AriveTransportRequest" SET "responseMs"=${ms} WHERE "finishedAt" IS NOT NULL`);
    await fill(limit);
    await db.exec('ROLLBACK');
  }
  await db.exec(`UPDATE "PilotAriveControl" SET "capacityLevel"=0`);
  await fill(6);
  await db.exec('UPDATE "PilotAriveControl" SET enabled=false');
  await reserve('DISABLED');
  console.log('Pilot capacity passed: private health state, 2/4/6/8/10/14 ramp, staff priority, pressure, rollback, provider controls, credentials and pause.');
} finally {
  await db.close();
}
