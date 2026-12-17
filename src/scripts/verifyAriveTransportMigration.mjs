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
  await db.exec(await migration('20261015190000_add_arive_integration_config'));
  await db.exec(await migration('20261113003000_arive_operator_request_budget'));
  const leadership = await migration('20261119200000_isolated_leadership_arive');
  await db.exec(leadership.split('CREATE TABLE "PilotAriveProjection"')[0]);
  const scheduling = await migration('20261217005000_pilot_scheduling');
  await db.exec(scheduling.split('ALTER TABLE "PilotAriveProjection"')[0]);
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
  await db.exec(await migration('20261217010000_pilot_fast_read'));
  for (const role of ['anon', 'authenticated', 'service_role']) {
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
  await db.exec(`UPDATE "PilotAriveControl" SET enabled=false`);
  await reserve('DISABLED');
  assert.equal((await one('SELECT count(*)::int AS n FROM "AriveTransportRequest" WHERE "finishedAt" IS NULL')).n, 6);
  console.log('Pilot transport migration passed: API role denials, authorization, rotation, cooldown, token expiry, 2/4/6 ramp, backoff and pause.');
} finally {
  await db.close();
}
