import { Prisma } from '@prisma/client';
import type { ReadinessMetrics } from './ariveReadinessTypes';
import { ariveCanonicalWritesEnabled } from './ariveRolloutFlags';
import { validateAriveOperatorBudget, validateAriveProviderAllowance } from './ariveTransport';

type Activity = Pick<ReadinessMetrics, 'requestsMinute' | 'requests24h' | 'throttles24h' | 'errors5xx24h'
  | 'measuredNotes24h' | 'lateNotes24h' | 'worstNoteSeconds' | 'untimedRenders24h'>;

// Compaction atomically moves only successful Pilot reads. Sum both sources in
// the same snapshot, across credential rotations. Decode only boundary buckets
// to count every start in (since, now], including duplicate millisecond offsets.
const compactedActivity = Prisma.sql`
  SELECT COALESCE(SUM(n) FILTER (WHERE NOT daily), 0) AS recent,
         COALESCE(SUM(n) FILTER (WHERE daily), 0) AS total
  FROM (
    SELECT w.daily, CASE WHEN m.first_start > w.since AND m.last_start <= b.hi THEN m.sample_count
      ELSE (SELECT COUNT(*) FROM unnest(m.offsets) d(ms)
            WHERE m.bucket + (d.ms::integer + 30000) * interval '1 millisecond' > w.since
              AND m.bucket + (d.ms::integer + 30000) * interval '1 millisecond' <= b.hi)
      END AS n
    FROM bounds b
    CROSS JOIN LATERAL (VALUES (b.minute_at, false), (b.day_at, true)) AS w(since, daily)
    JOIN bisu_pilot_private.request_minutes m ON m.connection_id = 'company'
      AND m.bucket BETWEEN date_trunc('minute', w.since) AND date_trunc('minute', b.hi)
  ) minutes`;

async function pilotActivity(tx: Prisma.TransactionClient, now: Date): Promise<Activity> {
  // Before the additive compaction migration all starts live in the raw table.
  const [storage] = await tx.$queryRaw<{ compacted: boolean }[]>`
    SELECT to_regclass('bisu_pilot_private.request_minutes') IS NOT NULL AS compacted`;
  const [counts] = await tx.$queryRaw<Activity[]>`
    WITH endpoint AS (SELECT ${now.toISOString()}::timestamp AS hi),
    bounds AS (SELECT hi, hi - interval '1 minute' AS minute_at, hi - interval '24 hours' AS day_at FROM endpoint),
    raw AS (
      SELECT COUNT(*) FILTER (WHERE r."startedAt" > b.minute_at) AS recent,
             COUNT(*) AS total,
             COUNT(*) FILTER (WHERE r."statusCode" = 429)::int AS throttles,
             COUNT(*) FILTER (WHERE r."statusCode" BETWEEN 500 AND 599)::int AS errors
      FROM public."AriveTransportRequest" r CROSS JOIN bounds b
      WHERE r."connectionId" = 'company' AND left(r.kind, 6) = 'PILOT_'
        AND r."startedAt" > b.day_at AND r."startedAt" <= b.hi
    ), rolled AS (
      ${storage.compacted ? compactedActivity : Prisma.sql`SELECT 0 AS recent, 0 AS total`}
    ), renders AS (
      SELECT CASE WHEN a.surface = 'NOTES' AND a."sourceChangedAt" <= a."renderedAt"
        THEN a."renderedAt" - a."sourceChangedAt" END AS elapsed
      FROM public."PilotAriveRenderAck" a CROSS JOIN bounds b
      WHERE a."renderedAt" > b.day_at AND a."renderedAt" <= b.hi
    ), timing AS (
      SELECT COUNT(elapsed)::int AS measured,
             COUNT(*) FILTER (WHERE elapsed > interval '60 seconds')::int AS late,
             (CEIL(MAX(EXTRACT(EPOCH FROM elapsed)) * 10) / 10)::float8 AS worst,
             COUNT(*) FILTER (WHERE elapsed IS NULL)::int AS untimed
      FROM renders
    )
    SELECT (raw.recent + rolled.recent)::float8 AS "requestsMinute",
           (raw.total + rolled.total)::float8 AS "requests24h",
           raw.throttles AS "throttles24h", raw.errors AS "errors5xx24h",
           timing.measured AS "measuredNotes24h", timing.late AS "lateNotes24h",
           timing.worst AS "worstNoteSeconds", timing.untimed AS "untimedRenders24h"
    FROM raw CROSS JOIN rolled CROSS JOIN timing`;
  return counts;
}

function configuredLimit<T>(validate: () => T) {
  try { return validate(); } catch { return null; }
}

export async function readAriveReadinessMetrics(
  tx: Prisma.TransactionClient, now: Date, activeIntervals: (number | null)[],
): Promise<ReadinessMetrics> {
  const where = { id: 'company' };
  const [pilot, staff, runtime, activity] = await Promise.all([
    tx.pilotAriveControl.findUnique({ where, select: { enabled: true } }),
    tx.ariveRolloutControl.findUnique({ where, select: {
      collectionEnabled: true, applicationEnabled: true, enrollmentEnabled: true,
    } }),
    tx.ariveConnectionRuntime.findUnique({ where, select: {
      allowanceSource: true, operatorRequestLimit: true, quotaConfirmedAt: true,
      providerRequestLimit: true, providerWindowSeconds: true, reportedRequestsPerMinute: true, cooldownUntil: true,
    } }),
    pilotActivity(tx, now),
  ]);
  const operator = runtime?.allowanceSource === 'OPERATOR_AUTHORIZED'
    ? configuredLimit(() => validateAriveOperatorBudget(runtime.operatorRequestLimit)) : null;
  const confirmed = runtime?.quotaConfirmedAt && runtime.quotaConfirmedAt <= now
    ? configuredLimit(() => validateAriveProviderAllowance(runtime.providerRequestLimit, runtime.providerWindowSeconds)) : null;
  const reported = runtime?.reportedRequestsPerMinute;
  const provider = confirmed ?? (reported && reported > 0 ? { limit: reported, seconds: 60 } : null);

  // Median and nearest-rank P95 over each verified active file's latest interval.
  // Round up to tenths so a miss by even one millisecond remains visible.
  const samples = activeIntervals.filter((n): n is number => n !== null && Number.isFinite(n) && n >= 0)
    .sort((a, b) => a - b);
  const n = samples.length;
  const seconds = (ms: number) => Math.ceil(ms / 100) / 10;
  return {
    pilotEnabled: pilot?.enabled ?? false,
    staffCollection: staff?.collectionEnabled ?? false,
    staffApplication: staff?.applicationEnabled ?? false,
    staffEnrollment: staff?.enrollmentEnabled ?? false,
    staffWritesAllowed: ariveCanonicalWritesEnabled() && !pilot?.enabled && !!staff?.collectionEnabled && staff.applicationEnabled,
    staffLimitPerMinute: operator?.limit ?? null,
    providerLimit: provider?.limit ?? null,
    providerWindowSeconds: provider?.seconds ?? null,
    cooldownUntil: runtime?.cooldownUntil && runtime.cooldownUntil > now ? runtime.cooldownUntil.toISOString() : null,
    ...activity,
    p50Seconds: n ? seconds((samples[Math.floor((n - 1) / 2)] + samples[Math.floor(n / 2)]) / 2) : null,
    p95Seconds: n ? seconds(samples[Math.ceil(n * 0.95) - 1]) : null,
    worstSeconds: n ? seconds(samples[n - 1]) : null,
  };
}
