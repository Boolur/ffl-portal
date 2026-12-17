import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Disposable PostgreSQL in memory, using the same migration chain as the collector.
const runtime = process.argv[2];
assert(runtime && path.isAbsolute(runtime), 'Pass the absolute path to @electric-sql/pglite');
assert.equal(JSON.parse(await readFile(path.join(runtime, 'package.json'), 'utf8')).name, '@electric-sql/pglite');
const { PGlite } = await import(pathToFileURL(path.join(runtime, 'dist/index.js')).href);
process.env.TZ = 'UTC';
const db = new PGlite();
const migration = name => readFile(new URL('../../prisma/migrations/' + name + '/migration.sql', import.meta.url), 'utf8');
const one = async sql => (await db.query(sql)).rows[0];
const compact = async () => (await one('SELECT moved FROM bisu_pilot_private.compact_requests()')).moved;
const state = () => one('SELECT enabled, start_at, cursor_at FROM bisu_pilot_private.compaction_state WHERE singleton');
const counts = () => one(`SELECT (SELECT count(*)::int FROM "AriveTransportRequest") AS raw,
  (SELECT count(*)::int FROM bisu_pilot_private.request_minutes) AS summaries`);

// Independently count the original ledger for windows that cross a compacted
// minute, exactly touch a duplicate timestamp, or contain only recent reads.
async function verifyUsage() {
  const { wrong } = await one(`
    WITH windows AS (
      SELECT conn, fp, t + ms * interval '1 millisecond' AS cutoff
      FROM fixture_time CROSS JOIN (VALUES
        ('company', 'a'), ('company', 'b'), ('other', 'a'), ('company', 'missing')
      ) AS keys(conn, fp)
      CROSS JOIN unnest(ARRAY[-86400000,-1,0,1,29999,30000,32767,32768,59998,59999,
        60000,60001,119999,120000,120001,1199999,1200000,3540000,3600000]) AS ms
    )
    SELECT count(*)::int AS wrong FROM windows w
    CROSS JOIN LATERAL (
      SELECT count(*) AS used, min("startedAt") AS oldest FROM original
      WHERE "connectionId"=w.conn AND "keyFingerprint"=w.fp AND "startedAt">w.cutoff
    ) baseline
    LEFT JOIN LATERAL bisu_pilot_private.request_usage(w.conn,w.fp,w.cutoff) actual ON true
    WHERE actual.used IS DISTINCT FROM baseline.used OR actual.oldest IS DISTINCT FROM baseline.oldest`);
  assert.equal(wrong, 0, 'Exact counts and oldest timestamps must match the original request ledger');
}

try {
  const base = await migration('20261112190000_pilot_rollout_infrastructure');
  await db.exec(base.slice(base.indexOf('CREATE TABLE "AriveConnectionRuntime"'), base.indexOf('CREATE TABLE "PilotPracticeTask"')));
  await db.exec(base.slice(base.indexOf('CREATE INDEX "AriveTransportRequest_'), base.indexOf('CREATE INDEX "PilotPracticeTask_')));
  await db.exec(await migration('20261015190000_add_arive_integration_config'));
  await db.exec(await migration('20261113003000_arive_operator_request_budget'));
  await db.exec((await migration('20261119200000_isolated_leadership_arive')).split('CREATE TABLE "PilotAriveProjection"')[0]);
  await db.exec((await migration('20261217005000_pilot_scheduling')).split('ALTER TABLE "PilotAriveProjection"')[0]);
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
  for (const name of ['20261217010000_pilot_fast_read', '20261217020000_pilot_capacity',
    '20261217020100_pilot_capacity_http', '20261217023000_pilot_log_compaction']) {
    await db.exec(await migration(name));
  }
  for (const role of ['anon', 'authenticated', 'service_role']) {
    const rights = await one(`SELECT
      has_schema_privilege('${role}','bisu_pilot_private','USAGE') AS access,
      has_table_privilege('${role}','bisu_pilot_private.compaction_state','UPDATE') AS configure,
      has_table_privilege('${role}','bisu_pilot_private.request_minutes','SELECT') AS read,
      has_function_privilege('${role}','bisu_pilot_private.compact_requests()','EXECUTE') AS compact,
      has_function_privilege('${role}','bisu_pilot_private.request_usage(text,text,timestamp)','EXECUTE') AS usage`);
    assert.deepEqual(rights, { access:false, configure:false, read:false, compact:false, usage:false });
  }

  await db.exec(`
    INSERT INTO "PilotAriveControl" (enabled,accelerated,"acceleratedAt","cohortLimit","capacityLevel","updatedAt")
      VALUES (true,true,now()-interval '2 hours',NULL,3,now());
    INSERT INTO "AriveIntegrationConfig" VALUES ('company','fixture','test','2001-01-01');
    INSERT INTO "AriveConnectionRuntime" (id,enabled,"quotaKeyFingerprint","allowanceSource",
      "operatorAuthorizedAt","operatorAuthorizedById","operatorRequestLimit","updatedAt")
      SELECT x,true,'a','OPERATOR_AUTHORIZED',now()-interval '1 day','admin-test',120,now()
      FROM unnest(ARRAY['company','other']) x;
    CREATE TEMP TABLE fixture_time AS SELECT date_trunc('minute',timezone('UTC',now())) - interval '1 hour' AS t;
    INSERT INTO "AriveTransportRequest" (id,"connectionId","keyFingerprint",kind,"startedAt",
      "leaseUntil","finishedAt","statusCode","responseMs")
      SELECT 'move-'||n,'company',CASE WHEN n=3 THEN 'b' ELSE 'a' END,'PILOT_FAST_GET',
        t + ms * interval '1 millisecond', t + ms * interval '1 millisecond'+interval '45 seconds',
        t + ms * interval '1 millisecond'+interval '200 milliseconds',200,200
      FROM fixture_time CROSS JOIN unnest(ARRAY[0,1,10,29999,30000,32767,32768,59999,59999,60000,60001,1200000])
        WITH ORDINALITY AS x(ms,n);
    -- More than one batch at a single millisecond. Advancing past it early
    -- would leave successful reads behind or undercount the next quota check.
    INSERT INTO "AriveTransportRequest" (id,"connectionId","keyFingerprint",kind,"startedAt",
      "leaseUntil","finishedAt","statusCode","responseMs")
      SELECT 'move-burst-'||n,'company','a','PILOT_FAST_GET',t+interval '2 minutes',
        t+interval '165 seconds',t+interval '2 minutes'+n%1000*interval '1 millisecond',200,n%1000
      FROM fixture_time CROSS JOIN generate_series(1,4210) n;
    INSERT INTO "AriveTransportRequest" (id,"connectionId","keyFingerprint",kind,"startedAt",
      "leaseUntil","finishedAt","statusCode","responseMs")
      SELECT tag,'company','a','PILOT_FAST_GET',t+interval '3 minutes',
        t+interval '3 minutes 45 seconds',t+interval '3 minutes 1 second',200,1000
      FROM fixture_time CROSS JOIN unnest(ARRAY['prior','recent','late','other','live','unresolved',
        'slow','unmeasured','invalid','long','reversed','error','throttle','empty',
        'GET','PILOT_FAST_GET_RETRY','AUTH','PILOT_GET']) tag;
    UPDATE "AriveTransportRequest" SET "startedAt"=t-interval '1 millisecond',
      "leaseUntil"=t+interval '45 seconds',"finishedAt"=t+interval '1 second' FROM fixture_time WHERE id='prior';
    UPDATE "AriveTransportRequest" SET "startedAt"=now()-interval '2 minutes',
      "leaseUntil"=now()-interval '75 seconds',"finishedAt"=now()-interval '119 seconds' WHERE id='recent';
    UPDATE "AriveTransportRequest" SET "finishedAt"=now()-interval '1 second' WHERE id='late';
    UPDATE "AriveTransportRequest" SET "connectionId"='other' WHERE id='other';
    UPDATE "AriveTransportRequest" SET "leaseUntil"=now()+interval '1 minute' WHERE id='live';
    UPDATE "AriveTransportRequest" SET "finishedAt"=NULL WHERE id='unresolved';
    UPDATE "AriveTransportRequest" SET "responseMs"=5000 WHERE id='slow';
    UPDATE "AriveTransportRequest" SET "responseMs"=NULL WHERE id='unmeasured';
    UPDATE "AriveTransportRequest" SET "responseMs"=-1 WHERE id='invalid';
    UPDATE "AriveTransportRequest" SET "finishedAt"="startedAt"+interval '5 seconds' WHERE id='long';
    UPDATE "AriveTransportRequest" SET "finishedAt"="startedAt"-interval '1 millisecond' WHERE id='reversed';
    UPDATE "AriveTransportRequest" SET "statusCode"=CASE id WHEN 'error' THEN 503 WHEN 'throttle' THEN 429 END
      WHERE id IN ('error','throttle','empty');
    UPDATE "AriveTransportRequest" SET kind=id WHERE id IN ('GET','PILOT_FAST_GET_RETRY','AUTH','PILOT_GET');
    CREATE TEMP TABLE original AS TABLE "AriveTransportRequest";
    CREATE INDEX ON original ("connectionId","keyFingerprint","startedAt");
    ANALYZE original;`);

  const start = await state();
  assert.equal(start.enabled,false);
  assert.equal(await compact(),0);
  assert.deepEqual(await state(),start);
  await verifyUsage();
  await db.exec(`UPDATE bisu_pilot_private.compaction_state SET enabled=true,start_at=t,cursor_at=t FROM fixture_time`);
  const initial = await counts();
  const enabled = await state();
  // The summary write and the removal of the raw rows must be atomic.
  await db.exec(`CREATE FUNCTION pg_temp.reject_summary() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'forced summary failure'; END $$;
    CREATE TRIGGER reject_summary BEFORE INSERT ON bisu_pilot_private.request_minutes
      FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_summary();`);
  await assert.rejects(compact,/forced summary failure/);
  assert.deepEqual(await counts(),initial);
  assert.deepEqual(await state(),enabled);
  await db.exec('DROP TRIGGER reject_summary ON bisu_pilot_private.request_minutes');
  await db.exec('BEGIN');
  const batch = await compact();
  assert(batch > 0 && batch <= 4000);
  assert.equal(initial.raw-(await counts()).raw,batch);
  await verifyUsage();
  await db.exec('ROLLBACK');
  assert.deepEqual(await counts(),initial);
  assert.deepEqual(await state(),enabled);

  let moved = 0;
  for (let run=0; run<16; run++) {
    const n = await compact();
    assert(n>=0 && n<=4000);
    moved += n;
    if (run===0) {
      assert.equal((await one(`SELECT count(*)::int AS n FROM "AriveTransportRequest" WHERE id='move-12'`)).n,1);
      await verifyUsage();
      await db.exec('UPDATE bisu_pilot_private.compaction_state SET enabled=false');
      const paused = await state();
      assert.equal(await compact(),0);
      assert.deepEqual(await state(),paused);
      await verifyUsage();
      await db.exec('UPDATE bisu_pilot_private.compaction_state SET enabled=true');
    }
  }
  assert.equal(moved,4222);
  const done = await counts();
  assert.equal(done.raw,initial.raw-moved);
  assert.equal(done.summaries,5);
  assert.equal(Number((await one('SELECT moved_count FROM bisu_pilot_private.compaction_state')).moved_count),moved);
  const history = await one(`WITH expected AS (
      SELECT "connectionId","keyFingerprint",date_trunc('minute',"startedAt"),count(*)::int,
        min("startedAt"),max("startedAt"),sum("responseMs"),max("responseMs"),
        sum((extract(epoch FROM "finishedAt"-"startedAt")*1000)::integer),
        max((extract(epoch FROM "finishedAt"-"startedAt")*1000)::integer)
      FROM original WHERE id LIKE 'move-%' GROUP BY 1,2,3
    ), actual AS (
      SELECT connection_id,key_fingerprint,bucket,sample_count,first_start,last_start,
        response_ms_total,response_ms_max,elapsed_ms_total,elapsed_ms_max
      FROM bisu_pilot_private.request_minutes
    )
    SELECT count(*)::int AS n FROM (
      (TABLE expected EXCEPT ALL TABLE actual) UNION ALL (TABLE actual EXCEPT ALL TABLE expected)
    ) diff`);
  assert.equal(history.n,0,'Minute totals, maxima, timestamps and counts survive batch splits');
  const { differences } = await one(`WITH expected AS (SELECT * FROM original WHERE id NOT LIKE 'move-%')
    SELECT count(*)::int AS differences FROM (
      (SELECT * FROM expected EXCEPT ALL TABLE "AriveTransportRequest")
      UNION ALL
      (TABLE "AriveTransportRequest" EXCEPT ALL SELECT * FROM expected)
    ) diff`);
  assert.equal(differences,0,'All ineligible rows must remain byte-for-byte equivalent');
  await verifyUsage();
  assert.equal(await compact(),0);
  assert.deepEqual(await counts(),done);
  // A summary still relevant to the largest provider window must survive.
  await db.exec(`INSERT INTO bisu_pilot_private.request_minutes
      (connection_id,key_fingerprint,bucket,sample_count,first_start,last_start,
       response_ms_total,response_ms_max,elapsed_ms_total,elapsed_ms_max,offsets)
    SELECT 'company','retention',minute_at,1,minute_at,minute_at,100,100,110,110,ARRAY[-30000]::smallint[]
    FROM (SELECT date_trunc('minute',timezone('UTC',now()))-interval '365 days'+delta AS minute_at
      FROM unnest(ARRAY[interval '-2 minutes',interval '2 minutes']) delta) fixture`);
  assert.equal(await compact(),0);
  assert.deepEqual(await one(`SELECT count(*)::int AS n,
    bool_and(bucket>timezone('UTC',now())-interval '365 days') AS current
    FROM bisu_pilot_private.request_minutes WHERE key_fingerprint='retention'`),{ n:1, current:true });
  console.log('Pilot log compaction passed: exact quota windows, latency summaries, retention, private access, exclusions, bounded batches, duplicate timestamps, pause, rollback and replay.');
} finally {
  await db.close();
}
