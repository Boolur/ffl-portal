-- One numeric health sample, shared by Pilot workers under the existing request
-- lock. No key, token, URL, person or file data. The table grants no capacity
-- by itself. Every request still checks the live control and provider limits.
CREATE TABLE bisu_pilot_private.read_health (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  generation integer NOT NULL,
  config_revision timestamp NOT NULL,
  authorized_at timestamp NOT NULL,
  accelerated_at timestamp NOT NULL,
  capacity_level integer NOT NULL,
  checked_at timestamp NOT NULL,
  healthy_slots integer NOT NULL CHECK (healthy_slots BETWEEN 2 AND 14)
);
REVOKE ALL ON TABLE bisu_pilot_private.read_health FROM PUBLIC;
DO $privileges$
DECLARE api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
      EXECUTE format('REVOKE ALL ON TABLE bisu_pilot_private.read_health FROM %I',api_role);
    END IF;
  END LOOP;
END;
$privileges$;

CREATE OR REPLACE FUNCTION bisu_pilot_private.reserve_read(
  p_id text, p_key text, p_credentials text, p_generation integer, p_revision timestamp, p_retry boolean
) RETURNS TABLE(result text, generation_number integer, token_cipher text)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog AS $fn$
DECLARE
  c public."PilotAriveControl"%ROWTYPE;
  r public."AriveConnectionRuntime"%ROWTYPE;
  n timestamp;
  recent_successes bigint;
  observed interval;
  ceiling integer;
  staff_busy boolean;
  stalled boolean;
  sampled_at timestamp;
  since_start timestamp;
  oldest_success timestamp;
  latest_success timestamp;
  measured integer;
  p95_ms integer;
  slots integer := 2;
  running integer;
BEGIN
  -- Use a separate statement *after* acquiring the same lock as all existing
  -- workers. A CTE sharing the lock statement's snapshot could oversubscribe.
  PERFORM pg_advisory_xact_lock(hashtext('arive-transport:company'));
  SELECT * INTO c FROM public."PilotAriveControl" WHERE id = 'company' FOR SHARE;
  IF NOT FOUND OR NOT c.enabled OR (p_generation IS NOT NULL AND c.generation <> p_generation) THEN
    result := 'DISABLED'; RETURN NEXT; RETURN;
  END IF;
  PERFORM 1 FROM public."AriveIntegrationConfig" WHERE id = 'company' AND "updatedAt" = p_revision FOR SHARE;
  IF NOT FOUND THEN result := 'CREDENTIALS_CHANGED'; RETURN NEXT; RETURN; END IF;
  SELECT * INTO r FROM public."AriveConnectionRuntime" WHERE id = 'company';
  n := clock_timestamp() AT TIME ZONE 'UTC';
  IF NOT FOUND OR NOT r.enabled THEN result := 'DISABLED'; RETURN NEXT; RETURN; END IF;
  -- Fall back to the existing full admission procedure when a real provider
  -- window applies, a cooldown is active, or the operator controls are invalid.
  -- Fallback never reserves a request or returns token material.
  IF NOT c.accelerated OR c."acceleratedAt" IS NULL OR c."acceleratedAt" > n
     OR r."allowanceSource" IS DISTINCT FROM 'OPERATOR_AUTHORIZED'
     OR r."quotaConfirmedAt" IS NOT NULL OR r."reportedRequestsPerMinute" IS NOT NULL
     OR r."cooldownUntil" > n OR r."quotaKeyFingerprint" IS DISTINCT FROM p_key
     OR p_key IS NULL OR r."operatorAuthorizedAt" IS NULL OR r."operatorAuthorizedAt" > n
     OR COALESCE(r."operatorAuthorizedById",'') !~ '^[a-zA-Z0-9-]{1,100}$'
     OR COALESCE(r."operatorRequestLimit",0) NOT BETWEEN 10 AND 600 THEN
    result := 'FALLBACK'; RETURN NEXT; RETURN;
  END IF;
  IF p_credentials IS NULL OR r."credentialFingerprint" IS DISTINCT FROM p_credentials
     OR COALESCE(r."encryptedAccessToken",'') = '' OR r."accessTokenExpiresAt" IS NULL
     OR r."accessTokenExpiresAt" <= n + interval '60 seconds' THEN
    result := 'TOKEN_REQUIRED'; RETURN NEXT; RETURN;
  END IF;

  ceiling := CASE WHEN c."cohortLimit" IS NOT NULL THEN 6 ELSE
    CASE c."capacityLevel" WHEN 1 THEN 8 WHEN 2 THEN 10 WHEN 3 THEN 14 ELSE 6 END END;
  -- This lookup uses the unfinished-lease index. Active ordinary traffic takes
  -- priority and an abandoned or stalled lease brings the pool back to two.
  SELECT count(*) FILTER (WHERE "leaseUntil" > n),
         bool_or("leaseUntil" > n AND kind NOT IN ('PILOT_FAST_GET','PILOT_FAST_GET_RETRY')),
         bool_or("keyFingerprint"=p_key AND ("leaseUntil" <= n OR "startedAt" <= n - interval '5 seconds'))
    INTO running, staff_busy, stalled FROM public."AriveTransportRequest"
    WHERE "connectionId"='company' AND "finishedAt" IS NULL AND "leaseUntil" >= n - interval '120 seconds';
  IF running >= 2 THEN
    IF running >= ceiling OR staff_busy OR stalled OR r."cooldownUntil" > n - interval '120 seconds' THEN
      result := 'BUSY'; RETURN NEXT; RETURN;
    END IF;
    SELECT checked_at, healthy_slots INTO sampled_at, slots
      FROM bisu_pilot_private.read_health WHERE singleton
        AND generation=c.generation AND config_revision=p_revision
        AND authorized_at=r."operatorAuthorizedAt" AND accelerated_at=c."acceleratedAt"
        AND capacity_level=c."capacityLevel" AND checked_at BETWEEN n - interval '1 second' AND n;

    -- No cache of provider pressure. Check new completions on every reservation,
    -- overlapping the sample boundary for clock skew and commit latency. At
    -- least once per second recheck the full trailing window across all lanes.
    IF EXISTS (
      SELECT FROM public."AriveTransportRequest" WHERE "connectionId"='company' AND "keyFingerprint"=p_key
        AND "finishedAt" >= CASE WHEN sampled_at IS NULL THEN n - interval '120 seconds'
                                ELSE sampled_at - interval '3 seconds' END
        AND ("statusCode" IS NULL OR "statusCode" IN (408,429) OR "statusCode" >= 500 OR "responseMs" >= 5000)
    ) THEN
      DELETE FROM bisu_pilot_private.read_health WHERE singleton;
      result := 'BUSY'; RETURN NEXT; RETURN;
    END IF;

    IF sampled_at IS NULL THEN
      since_start := greatest(n - interval '180 seconds',c."acceleratedAt",p_revision,r."operatorAuthorizedAt");
      -- Indexed reads at both ends preserve the time requirement under load.
      -- At high rates the latest 192 successes span only a few seconds.
      SELECT "finishedAt" INTO oldest_success FROM public."AriveTransportRequest"
        WHERE "connectionId"='company' AND "keyFingerprint"=p_key AND "startedAt" >= since_start
          AND kind IN ('PILOT_FAST_GET','PILOT_FAST_GET_RETRY')
          AND "finishedAt" IS NOT NULL AND "statusCode" BETWEEN 200 AND 299
        ORDER BY "startedAt" LIMIT 1;
      SELECT count(*),max(finished),count(ms),percentile_disc(0.95) WITHIN GROUP (ORDER BY ms)
        INTO recent_successes, latest_success, measured, p95_ms
        FROM (
          SELECT "finishedAt" AS finished, "responseMs" AS ms FROM public."AriveTransportRequest"
          WHERE "connectionId"='company' AND "keyFingerprint"=p_key AND "startedAt" >= since_start
            AND kind IN ('PILOT_FAST_GET','PILOT_FAST_GET_RETRY')
            AND "finishedAt" IS NOT NULL AND "statusCode" BETWEEN 200 AND 299
          ORDER BY "startedAt" DESC LIMIT 192
        ) AS recent;
      observed := latest_success - oldest_success;
      slots := CASE
        WHEN recent_successes >= 180 AND observed >= interval '140 seconds' THEN 14
        WHEN recent_successes >= 150 AND observed >= interval '130 seconds' THEN 10
        WHEN recent_successes >= 120 AND observed >= interval '120 seconds' THEN 8
        WHEN recent_successes >= 90 AND observed >= interval '120 seconds' THEN 6
        WHEN recent_successes >= 30 AND observed >= interval '60 seconds' THEN 4
        ELSE 2 END;
      -- A stale or incomplete latency sample cannot expand the original pool.
      IF measured < 90 OR latest_success < n - interval '10 seconds' THEN slots := least(slots,6); END IF;
      IF p95_ms >= 1500 THEN slots := least(slots,4);
      ELSIF p95_ms >= 900 THEN slots := least(slots,6);
      END IF;
      slots := least(slots,ceiling);
      IF recent_successes >= 180 THEN
        INSERT INTO bisu_pilot_private.read_health
            (generation, config_revision, authorized_at, accelerated_at, capacity_level, checked_at, healthy_slots)
          VALUES (c.generation,p_revision,r."operatorAuthorizedAt",c."acceleratedAt",c."capacityLevel",n,slots)
          ON CONFLICT (singleton) DO UPDATE SET generation=excluded.generation, config_revision=excluded.config_revision,
            authorized_at=excluded.authorized_at, accelerated_at=excluded.accelerated_at, capacity_level=excluded.capacity_level,
            checked_at=excluded.checked_at, healthy_slots=excluded.healthy_slots;
      END IF;
    END IF;
    IF running >= least(slots,ceiling) THEN result := 'BUSY'; RETURN NEXT; RETURN; END IF;
  END IF;
  -- Same retention as normal reservations. Amortize cleanup on this hot path.
  IF random() < 0.015625 THEN
    DELETE FROM public."AriveTransportRequest" WHERE id IN (
      SELECT id FROM public."AriveTransportRequest" WHERE "connectionId" = 'company'
        AND "startedAt" < n - interval '31536000 seconds' AND "leaseUntil" < n ORDER BY "startedAt" LIMIT 1000
    );
  END IF;
  INSERT INTO public."AriveTransportRequest"(id,"connectionId","keyFingerprint",kind,"startedAt","leaseUntil")
    VALUES (p_id,'company',p_key,CASE WHEN p_retry THEN 'PILOT_FAST_GET_RETRY' ELSE 'PILOT_FAST_GET' END,
      n,n + interval '45 seconds');
  result := 'OK';
  generation_number := c.generation;
  token_cipher := r."encryptedAccessToken";
  RETURN NEXT;
END;
$fn$;

REVOKE ALL ON FUNCTION bisu_pilot_private.reserve_read(text,text,text,integer,timestamp,boolean) FROM PUBLIC;
