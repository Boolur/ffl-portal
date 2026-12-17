-- Forward-only. The release installs quota readers before an operator enables
-- compaction. No work runs here, and older request history remains intact.
CREATE TABLE bisu_pilot_private.compaction_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false,
  start_at timestamp NOT NULL,
  cursor_at timestamp NOT NULL CHECK (cursor_at >= start_at),
  last_run_at timestamp,
  last_batch integer NOT NULL DEFAULT 0,
  moved_count bigint NOT NULL DEFAULT 0
);
INSERT INTO bisu_pilot_private.compaction_state(start_at,cursor_at)
  SELECT t,t FROM (SELECT date_trunc('milliseconds',clock_timestamp() AT TIME ZONE 'UTC') t) s;

-- Only completed, ordinary 200 Pilot reads. 60,000 possible millisecond
-- offsets fit into two bytes with a signed bias, including duplicates.
CREATE TABLE bisu_pilot_private.request_minutes (
  connection_id text NOT NULL CHECK (connection_id='company'),
  key_fingerprint text NOT NULL,
  bucket timestamp NOT NULL CHECK (bucket=date_trunc('minute',bucket)),
  sample_count integer NOT NULL CHECK (sample_count>0),
  first_start timestamp NOT NULL,
  last_start timestamp NOT NULL,
  response_ms_total bigint NOT NULL,
  response_ms_max integer NOT NULL,
  elapsed_ms_total bigint NOT NULL,
  elapsed_ms_max integer NOT NULL,
  offsets smallint[] NOT NULL CHECK (cardinality(offsets)=sample_count),
  CHECK (bucket<=first_start AND first_start<=last_start AND last_start<bucket+interval '1 minute'),
  PRIMARY KEY(connection_id,key_fingerprint,bucket)
);
CREATE INDEX request_minutes_expiry ON bisu_pilot_private.request_minutes(bucket);

-- One statement snapshot sees each request on exactly one side of the move.
-- The boundary minute alone requires decoding. Full minutes use their counts.
CREATE FUNCTION bisu_pilot_private.request_usage(p_connection text,p_key text,p_since timestamp)
RETURNS TABLE(used bigint,oldest timestamp)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $usage$
  SELECT coalesce(sum(n),0)::bigint, min(first_at)
  FROM (
    SELECT count(*) AS n,min(r."startedAt") AS first_at
      FROM public."AriveTransportRequest" r
      WHERE r."connectionId"=p_connection AND r."keyFingerprint"=p_key AND r."startedAt">p_since
    UNION ALL
    SELECT sum(m.sample_count)::bigint,min(m.first_start)
      FROM bisu_pilot_private.request_minutes m
      WHERE m.connection_id=p_connection AND m.key_fingerprint=p_key AND m.bucket>date_trunc('minute',p_since)
    UNION ALL
    SELECT count(*),min(m.bucket+(d.ms::integer+30000)*interval '1 millisecond')
      FROM bisu_pilot_private.request_minutes m
      CROSS JOIN LATERAL unnest(m.offsets) d(ms)
      WHERE m.connection_id=p_connection AND m.key_fingerprint=p_key AND m.bucket=date_trunc('minute',p_since)
        AND m.bucket+(d.ms::integer+30000)*interval '1 millisecond'>p_since
  ) totals;
$usage$;

-- Independent of admission and publication. A missed maintenance tick only
-- leaves more raw data for the next run. Never wait behind another compactor.
CREATE FUNCTION bisu_pilot_private.compact_requests()
RETURNS TABLE(moved integer)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog SET lock_timeout='150ms' AS $compact$
DECLARE
  stamp timestamp := clock_timestamp() AT TIME ZONE 'UTC';
  lo timestamp;
  hi timestamp;
  newest timestamp;
  expected integer;
  saved integer;
BEGIN
  moved := 0;
  SELECT s.cursor_at INTO lo FROM bisu_pilot_private.compaction_state s
    WHERE s.singleton AND s.enabled FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NEXT; RETURN; END IF;
  hi := least(lo+interval '10 minutes',date_trunc('minute',stamp-interval '5 minutes 5 seconds'));
  IF hi>lo THEN
    -- The (connectionId, startedAt) index bounds every pass, even on the
    -- first run. A full batch revisits its inclusive last millisecond.
    WITH candidates AS MATERIALIZED (
      SELECT r.id FROM public."AriveTransportRequest" r
      WHERE r."connectionId"='company' AND r."kind"='PILOT_FAST_GET'
        AND r."startedAt">=lo AND r."startedAt"<hi
        AND r."statusCode"=200 AND r."responseMs" BETWEEN 0 AND 4999
        AND r."finishedAt">=r."startedAt" AND r."finishedAt"<r."startedAt"+interval '5 seconds'
        AND r."finishedAt"<stamp-interval '5 minutes' AND r."leaseUntil"<stamp
      ORDER BY r."startedAt" LIMIT 4000 FOR UPDATE
    ), shifted AS (
      DELETE FROM public."AriveTransportRequest" r USING candidates c WHERE r.id=c.id
      RETURNING r."connectionId" AS conn,r."keyFingerprint" AS fp,date_trunc('minute',r."startedAt") AS minute_at,
        r."startedAt" AS t,r."responseMs" AS ms,
        (extract(epoch FROM r."finishedAt"-r."startedAt")*1000)::integer AS elapsed
    ), batches AS MATERIALIZED (
      SELECT conn,fp,minute_at,count(*)::integer AS n,min(t) AS first_at,max(t) AS last_at,
        sum(ms) AS total_ms,max(ms) AS max_ms,sum(elapsed) AS total_elapsed,max(elapsed) AS max_elapsed,
        array_agg(((extract(epoch FROM t-minute_at)*1000)::integer-30000)::smallint ORDER BY t) AS starts
      FROM shifted GROUP BY conn,fp,minute_at
    ), written AS (
      INSERT INTO bisu_pilot_private.request_minutes AS m
        (connection_id,key_fingerprint,bucket,sample_count,first_start,last_start,response_ms_total,
          response_ms_max,elapsed_ms_total,elapsed_ms_max,offsets)
      SELECT conn,fp,minute_at,n,first_at,last_at,total_ms,max_ms,total_elapsed,max_elapsed,starts FROM batches
      ON CONFLICT (connection_id,key_fingerprint,bucket) DO UPDATE SET
        sample_count=m.sample_count+excluded.sample_count,
        first_start=least(m.first_start,excluded.first_start),last_start=greatest(m.last_start,excluded.last_start),
        response_ms_total=m.response_ms_total+excluded.response_ms_total,
        response_ms_max=greatest(m.response_ms_max,excluded.response_ms_max),
        elapsed_ms_total=m.elapsed_ms_total+excluded.elapsed_ms_total,
        elapsed_ms_max=greatest(m.elapsed_ms_max,excluded.elapsed_ms_max),
        offsets=m.offsets||excluded.offsets
      RETURNING 1
    )
    SELECT coalesce(sum(n),0)::integer,max(last_at),count(*)::integer,(SELECT count(*) FROM written)::integer
      INTO moved,newest,expected,saved FROM batches;
    IF saved<>expected THEN RAISE EXCEPTION 'Pilot log summary mismatch'; END IF;
    UPDATE bisu_pilot_private.compaction_state SET
      cursor_at=CASE WHEN moved=4000 THEN newest ELSE hi END,
      last_run_at=stamp,last_batch=moved,moved_count=moved_count+moved WHERE singleton;
  END IF;
  -- Keep the full maximum supported provider window, including its first minute.
  DELETE FROM bisu_pilot_private.request_minutes WHERE ctid IN (
    SELECT ctid FROM bisu_pilot_private.request_minutes WHERE bucket<date_trunc('minute',stamp-interval '365 days')
    ORDER BY bucket LIMIT 100
  );
  RETURN NEXT;
END;
$compact$;

REVOKE ALL ON TABLE bisu_pilot_private.compaction_state,bisu_pilot_private.request_minutes FROM PUBLIC;
REVOKE ALL ON FUNCTION bisu_pilot_private.request_usage(text,text,timestamp),bisu_pilot_private.compact_requests() FROM PUBLIC;
DO $privileges$
DECLARE api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=api_role) THEN
      EXECUTE format('REVOKE ALL ON TABLE bisu_pilot_private.compaction_state,bisu_pilot_private.request_minutes FROM %I',api_role);
      EXECUTE format('REVOKE ALL ON FUNCTION bisu_pilot_private.request_usage(text,text,timestamp),bisu_pilot_private.compact_requests() FROM %I',api_role);
    END IF;
  END LOOP;
END;
$privileges$;
