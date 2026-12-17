-- Internal, invoker-only database primitive. Never expose this schema in PostgREST.
CREATE SCHEMA IF NOT EXISTS bisu_pilot_private;
REVOKE ALL ON SCHEMA bisu_pilot_private FROM PUBLIC;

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
  stressed boolean;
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

  SELECT count(*) INTO running FROM public."AriveTransportRequest"
    WHERE "connectionId" = 'company' AND "finishedAt" IS NULL AND "leaseUntil" > n;
  IF running >= 6 THEN result := 'BUSY'; RETURN NEXT; RETURN; END IF;
  IF running >= 2 THEN
    -- Pilot yields to active operator traffic. Count only completed successful
    -- accelerated reads under this authorization and configuration for ramp-up.
    SELECT count(*) FILTER (WHERE ok),
           max(finished) FILTER (WHERE ok) - min(finished) FILTER (WHERE ok),
           bool_or(failure AND COALESCE(finished, expiry) >= n - interval '120 seconds')
      INTO recent_successes, observed, stressed
      FROM (
        SELECT "finishedAt" AS finished, "leaseUntil" AS expiry,
          (kind IN ('PILOT_FAST_GET','PILOT_FAST_GET_RETRY')
            AND "finishedAt" IS NOT NULL AND "statusCode" BETWEEN 200 AND 299) AS ok,
          ("statusCode" IN (408,429) OR "statusCode" >= 500 OR
            ("statusCode" IS NULL AND ("finishedAt" IS NOT NULL OR "leaseUntil" <= n))) AS failure
        FROM public."AriveTransportRequest" WHERE "connectionId" = 'company'
          AND "keyFingerprint" = p_key AND "startedAt" >= greatest(n - interval '3 minutes',
            c."acceleratedAt", p_revision, r."operatorAuthorizedAt")
      ) AS history;
    IF NOT COALESCE(stressed,false) AND (r."cooldownUntil" IS NULL OR r."cooldownUntil" <= n - interval '120 seconds') THEN
      IF recent_successes >= 90 AND observed >= interval '120 seconds' THEN slots := 6;
      ELSIF recent_successes >= 30 AND observed >= interval '60 seconds' THEN slots := 4;
      END IF;
    END IF;
    IF running >= slots THEN result := 'BUSY'; RETURN NEXT; RETURN; END IF;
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
DO $privileges$
DECLARE api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
      EXECUTE format('REVOKE ALL ON SCHEMA bisu_pilot_private FROM %I',api_role);
      EXECUTE format('REVOKE ALL ON FUNCTION bisu_pilot_private.reserve_read(text,text,text,integer,timestamp,boolean) FROM %I',api_role);
    END IF;
  END LOOP;
END;
$privileges$;
