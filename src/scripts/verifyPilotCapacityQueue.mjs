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
const scan = (token = 'probe-' + ++counter, prior = null) =>
  one('SELECT * FROM bisu_pilot.advance_scan($1::jsonb,$2::text)', [prior ? JSON.stringify(prior) : null, token]);
const clear = () => db.exec('DELETE FROM "ProcessingPipelineLoan"; DELETE FROM "Task"; DELETE FROM "Loan";');
const addLoans = n => db.exec(`
  INSERT INTO "Task" SELECT i::text,i::text,'{}' FROM generate_series(1,${n}) i;
  INSERT INTO "Loan"(id,"loanNumber","loanOfficerId","updatedAt",amount)
    SELECT i::text,i::text,'lo',now(),100 FROM generate_series(1,${n}) i;
  INSERT INTO "ProcessingPipelineLoan"(id,sheet,"loanId","sourceTaskId")
    SELECT i::text,'PIPELINE',i::text,i::text FROM generate_series(1,${n}) i;
  INSERT INTO "PilotAriveProjection" ("pipelineId","ariveLoanId","ariveGuid","identityHash","enrollmentStatus",
    "updatedAt","connectionRevision",sheet,"collectedAt","lastAttemptAt","nextAttemptAt")
    SELECT i::text,i::text,'guid-'||i,'validated','VERIFIED',now(),'2001-01-01','PIPELINE',
      now()-interval '90 seconds'+i*interval '1 millisecond',
      now()-interval '92 seconds'+i*interval '1 millisecond',
      now()-interval '62 seconds'+i*interval '1 millisecond'
    FROM generate_series(1,${n}) i;`);
try {
  const base = await migration('20261112190000_pilot_rollout_infrastructure');
  await db.exec(base.slice(base.indexOf('CREATE TABLE "AriveConnectionRuntime"'), base.indexOf('CREATE TABLE "PilotPracticeTask"')));
  await db.exec(`
    CREATE TYPE "ProcessingPipelineSheet" AS ENUM ('PIPELINE','FUNDING','RESTRUCTURE');
    CREATE TYPE "ProcessingPipelineStatus" AS ENUM ('FUNDED','PENDING_APPROVAL');
    CREATE TABLE "ProcessingPipelineLoan" (id text primary key,sheet "ProcessingPipelineSheet", "sourceTaskId" text,
      "loanId" text, "fundedAt" timestamp(3), "archivedAt" timestamp(3), "pipelineStatus" "ProcessingPipelineStatus",
      version int DEFAULT 1);
    CREATE TABLE "User" (id text primary key, email text);
    CREATE TABLE "Loan" (id text primary key,"loanNumber" text,"borrowerName" text,"borrowerFirstName" text,
      "borrowerLastName" text,"borrowerPhone" text,"borrowerEmail" text,"propertyAddress" text,amount decimal(12,2),
      program text,"loanOfficerId" text,"secondaryLoanOfficerId" text,"updatedAt" timestamp(3));
    CREATE TABLE "Task" (id text primary key,"loanId" text,"submissionData" jsonb);
    CREATE TABLE "ArivePipelineSync" (id text primary key,"pipelineId" text,"ariveLoanId" text,"ariveGuid" text,
      "enrollmentStatus" text,"connectionId" text,enabled boolean);
    CREATE TABLE "PayrollCompRequest" (id text primary key,"loanId" text,"loanNumber" text);
    CREATE TABLE "ArivePracticeLoan" ("ariveLoanId" text primary key,"ariveGuid" text);
    CREATE ROLE anon; CREATE ROLE authenticated;
  `);
  for (const m of [
    '20261015190000_add_arive_integration_config','20261113003000_arive_operator_request_budget',
    '20261119200000_isolated_leadership_arive','20261119225500_pilot_borrower_attestation',
    '20261217005000_pilot_scheduling','20261217010000_pilot_fast_read','20261217011200_pilot_followup',
    '20261217011420_pilot_scan_admission','20261217020000_pilot_capacity',
    '20261217020100_pilot_capacity_http','20261217020200_pilot_capacity_queue',
  ]) await db.exec(await migration(m));
  await db.exec(`
    INSERT INTO "AriveIntegrationConfig" VALUES ('company','fixture','test','2001-01-01');
    INSERT INTO "AriveConnectionRuntime" (id,enabled,"updatedAt") VALUES ('company',true,now());
    INSERT INTO "PilotAriveControl" (enabled,generation,"cohortLimit","updatedAt",accelerated,"acceleratedAt","fastScanEnabled")
      VALUES (true,9,NULL,now(),true,now()-interval '10 minutes',true);
    INSERT INTO "User" VALUES ('lo','lo@example.invalid');
  `);
  for (const [level, slots] of [[0,8],[1,12],[2,16],[3,22]]) {
    await clear();
    await db.exec(`UPDATE "PilotAriveControl" SET "capacityLevel"=${level}`);
    await addLoans(slots+3);
    for (let i=1; i<=slots; i++) assert.equal((await claim(null,'sweep')).file_id, String(i));
    assert.equal((await claim()).outcome,'occupied');
    await db.exec(`UPDATE "PilotAriveProjection" SET "manualRefreshRequestedAt"=now() WHERE "pipelineId"='${slots+1}';
      UPDATE "PilotAriveProjection" SET "hintRequestedAt"=now() WHERE "pipelineId"='${slots+2}';
      UPDATE "PilotAriveProjection" SET "watchedUntil"=now()+interval '1 minute' WHERE "pipelineId"='${slots+3}'`);
    assert.equal((await claim()).reason,'MANUAL');
    assert.equal((await claim()).reason,'CHANGE');
    assert.equal((await claim()).outcome,'occupied');
  }
  await clear();
  await addLoans(6);
  await db.exec(`
    UPDATE "PilotAriveProjection" SET sheet='FUNDING',"nextAttemptAt"=now()+interval '1 hour' WHERE "pipelineId" IN ('1','3','4','5');
    UPDATE "PilotAriveProjection" SET "archivedAt"=now(),"nextAttemptAt"=now()+interval '1 hour' WHERE "pipelineId"='2';
    UPDATE "ProcessingPipelineLoan" SET sheet='FUNDING',"fundedAt"=now() WHERE id='3';
    UPDATE "PilotAriveProjection" SET "failureCount"=1 WHERE "pipelineId"='4';
    UPDATE "PilotAriveProjection" SET "lastAttemptAt"=now()-interval '15 seconds' WHERE "pipelineId"='5';
    UPDATE "ProcessingPipelineLoan" SET sheet='RESTRUCTURE' WHERE id='6';
    UPDATE "PilotAriveControl" SET "capacityLevel"=0;`);
  assert.equal(await claim('1'), undefined);
  await db.exec('UPDATE "PilotAriveControl" SET "capacityLevel"=3');
  for (const id of ['1','2','6']) {
    const job=await claim(null,'sweep');
    assert.equal(job.file_id,id);
    assert.equal(job.reason,'ACTIVE');
  }
  assert.equal(await claim(),undefined);
  await db.exec(`UPDATE "PilotAriveProjection" SET "nextAttemptAt"=now() WHERE "pipelineId"='3'`);
  assert.equal((await claim(null,'quiet')).reason,'QUIET');
  await clear();
  await addLoans(40);
  await db.exec(`UPDATE "Task" SET "submissionData"='{"leadershipPilotTest":true}' WHERE id::int>5;
    UPDATE "PilotAriveProjection" SET "collectedAt"=now()-interval '35 seconds' WHERE "pipelineId"='5';
    UPDATE "PilotAriveProjection" SET "identityHash"='corrected:v1:test',
      "borrowerAttestation"='{"basis":"PILOT_FILE_REVIEW"}' WHERE "pipelineId"='4';
    UPDATE "Loan" SET "loanNumber"='other' WHERE id='3';
    UPDATE "PilotAriveControl" SET enabled=false`);
  assert.equal((await scan()).pipelineId,null); assert.equal(await claim(),undefined);
  await db.exec(`UPDATE "PilotAriveControl" SET enabled=true;
    UPDATE "AriveConnectionRuntime" SET "cooldownUntil"=now()+interval '1 hour'`);
  assert.equal((await scan()).pipelineId,null); assert.equal(await claim(),undefined);
  await db.exec('UPDATE "AriveConnectionRuntime" SET "cooldownUntil"=NULL');
  const first=await scan();
  assert.equal(first.pipelineId,'2');
  assert.equal(await claim('2'),undefined);
  assert.equal((await scan()).pipelineId,'1');
  assert.equal((await scan()).pipelineId,null);
  const prior={...first,loanId:first.loan.id,result:'changed'};
  assert.equal((await scan(null,prior)).accepted,true);
  assert.equal((await scan(null,prior)).accepted,false);
  assert.equal((await claim()).reason,'CHANGE');
  assert.equal((await scan()).pipelineId,null);
  await db.exec(`UPDATE "PilotAriveControl" SET "capacityLevel"=0`);
  assert.equal((await scan()).pipelineId,'5');
  await db.exec(`UPDATE "PilotAriveProjection" SET "manualRefreshRequestedAt"=now() WHERE "pipelineId"='5'`);
  assert.equal((await claim('5')).reason,'MANUAL');
  assert.equal((await one('SELECT count(*)::int AS n FROM "ProcessingPipelineLoan" WHERE version<>1')).n,0);
  // Whole synthetic pass. Pilot-routed files belong in the same oldest-due
  // order as active files. A resubmission cannot be starved by the active queue.
  await clear();
  await addLoans(405);
  await db.exec(`
    UPDATE "PilotAriveControl" SET "capacityLevel"=3;
    UPDATE "ProcessingPipelineLoan" SET sheet='RESTRUCTURE' WHERE id::int>316;
    UPDATE "PilotAriveProjection" SET sheet='FUNDING',"nextAttemptAt"=now()+interval '1 hour'
      WHERE "pipelineId"::int BETWEEN 101 AND 140;
    UPDATE "PilotAriveProjection" SET "archivedAt"=now(),"nextAttemptAt"=now()+interval '1 hour'
      WHERE "pipelineId"::int BETWEEN 201 AND 211;
    DO $pass$
    DECLARE job record;
    BEGIN
      FOR n IN 1..405 LOOP
        SELECT * INTO job FROM bisu_pilot.claim_file(NULL,'claim-'||n,'sweep');
        IF job.file_id IS DISTINCT FROM n::text OR job.reason IS DISTINCT FROM 'ACTIVE' THEN
          RAISE EXCEPTION 'Expected oldest file %, received % with category %', n,job.file_id,job.reason;
        END IF;
        UPDATE "PilotAriveProjection" SET "leaseUntil"=NULL, "leaseToken"=NULL,
          "collectedAt"=now(), "nextAttemptAt"=now()+interval '30 seconds' WHERE "pipelineId"=job.file_id;
      END LOOP;
    END;
    $pass$;`);
  assert.equal((await one('SELECT count(*)::int AS n FROM "ProcessingPipelineLoan" WHERE version=1')).n,405);
  console.log('Pilot capacity queue passed: budgets, priority reservations, routing, backoff, scan ownership, eligibility and pause.');
} finally {
  await db.close();
}
