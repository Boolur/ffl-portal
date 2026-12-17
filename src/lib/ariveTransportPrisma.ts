import 'server-only';
import { prisma } from '@/lib/prisma';
import { decryptAriveCredentials, encryptAriveCredentials } from '@/lib/ariveCrypto';
import { pilotExecute, pilotQuery } from './arivePilotDatabase';
import {
  AriveTransportError, ariveTransportFingerprint, assertAriveTransportReady, createAriveTransportSession,
  validateAriveProviderAllowance, validateAriveOperatorBudget, type AriveRuntime, type AriveTransportOptions, type AriveTransportStore, type TransportCredentials,
} from './ariveTransport';

const CONNECTION = 'company';
const STANDARD_LANE = { kind: { notIn: ['PILOT_FAST_GET', 'PILOT_FAST_GET_RETRY'] } };
// Keep the largest configurable rolling window so changing the allowance cannot
// erase previously consumed requests. Each reservation removes only a small batch.
const REQUEST_RETENTION_MS = 31_536_000_000;
const REQUEST_CLEANUP_BATCH = 1000;
type Database = typeof prisma;
export function sharedAriveTransportEnabled() { return process.env.ARIVE_SHARED_TRANSPORT_ENABLED === 'true'; }

// The collector keeps at least five minutes of individual Pilot requests.
// Short windows have a safety margin for clock drift. Only true provider
// budgets span both lanes. An unspecified window must include all history.
async function requestUsage(db: Pick<Database, 'ariveTransportRequest' | '$queryRaw'>, key: string, since: Date,
  localOperatorOnly?: boolean, windowSeconds?: number) {
  if (localOperatorOnly || (windowSeconds !== undefined && windowSeconds > 0 && windowSeconds <= 180)) {
    const result = await db.ariveTransportRequest.aggregate({
      where: { connectionId: CONNECTION, keyFingerprint: key, startedAt: { gt: since }, ...(localOperatorOnly && STANDARD_LANE) },
      _count: { _all: true }, _min: { startedAt: true },
    });
    return { count: result._count._all, oldest: result._min.startedAt };
  }
  // Read the two representations in the same database snapshot. Falling
  // back to a raw-only count after a migration or query failure is unsafe.
  try {
    const rows = await db.$queryRaw<Array<{ used: bigint; oldest: Date | null }>>`
      SELECT used, oldest FROM bisu_pilot_private.request_usage(${CONNECTION}::text, ${key}::text, ${since.toISOString()}::timestamp)`;
    if (rows.length === 1) {
      const { used, oldest } = rows[0];
      const count = Number(used);
      if (typeof used === 'bigint' && Number.isSafeInteger(count) && count >= 0 &&
          (count === 0 ? oldest === null : oldest instanceof Date && oldest > since)) {
        return { count, oldest };
      }
    }
  } catch { /* Never expose the database error or API key fingerprint. */ }
  throw new AriveTransportError('USAGE_UNAVAILABLE', 'Arive request usage could not be verified. Please retry later.');
}

export function createPrismaAriveTransportStore(db: Database = prisma, pinnedRevision?: () => Date | undefined): AriveTransportStore {
  return {
    reservePilotGet: pinnedRevision ? async ({ id, key, credentialFingerprint, generation, retry }) => {
      const revision = pinnedRevision();
      if (!revision) throw new AriveTransportError('NO_CREDENTIALS', 'The Arive connection revision is unavailable.');
      const [row] = await pilotQuery<{ result: string; generation_number: number | null; token_cipher: string | null }>(db)`
        SELECT * FROM bisu_pilot_private.reserve_read(
          ${id}::text, ${key}::text, ${credentialFingerprint}::text, ${generation}::integer,
          ${revision.toISOString()}::timestamp, ${retry}::boolean)`;
      if (row?.result === 'FALLBACK') return null;
      if (row?.result === 'BUSY') throw new AriveTransportError('BUSY', 'Arive Pilot reads are busy. Please retry shortly.', new Date(Date.now() + 1000));
      if (row?.result === 'CREDENTIALS_CHANGED') throw new AriveTransportError('CREDENTIALS_CHANGED', 'The Arive connection changed before the request.');
      if (row?.result === 'TOKEN_REQUIRED') throw new AriveTransportError('TOKEN_REQUIRED', 'A current shared Arive token is required.');
      if (row?.result !== 'OK' || row.generation_number === null || !row.token_cipher) {
        throw new AriveTransportError('DISABLED', 'Leadership collection was paused or reconfigured.');
      }
      return { generation: row.generation_number, encryptedToken: row.token_cipher };
    } : undefined,
    // One autocommit statement. A duplicate completion cannot rewrite history,
    // touch an ordinary request or release a different connection's slot.
    finishPilotGet: pinnedRevision ? async (id, finishedAt, statusCode, responseMs) => {
      await pilotExecute(db)`
        UPDATE "AriveTransportRequest"
        SET "finishedAt"=${finishedAt.toISOString()}::timestamp, "statusCode"=${statusCode}::integer,
            "responseMs"=${responseMs ?? null}::integer
        WHERE id=${id} AND "connectionId"=${CONNECTION} AND "finishedAt" IS NULL
          AND kind IN ('PILOT_FAST_GET','PILOT_FAST_GET_RETRY')`;
    } : undefined,
    // Releasing one completed reservation can only reduce active concurrency.
    // Keep its budget history and first completion intact without taking the
    // global reservation/token lock while other requests are being admitted.
    finishRequest: async (id, finishedAt, statusCode, responseMs) => {
      await db.ariveTransportRequest.updateMany({ where: { id, connectionId: CONNECTION, finishedAt: null }, data: { finishedAt, statusCode, ...(responseMs !== undefined && { responseMs }) } });
    },
    transaction: work => db.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`arive-transport:${CONNECTION}`}))`;
      return work({
        pilotAdmission: async now => {
          const [row] = await tx.$queryRaw<Array<AriveRuntime & { pilotGeneration: number | null; active: number; configRevision: Date | null }>>`
            SELECT r.*,CASE WHEN c.enabled THEN c.generation END AS "pilotGeneration", cfg."updatedAt" AS "configRevision",
              (SELECT COUNT(*)::int FROM "AriveTransportRequest" q WHERE q."connectionId"=r.id
                AND q."finishedAt" IS NULL AND q."leaseUntil">${now}) AS active
            FROM "AriveConnectionRuntime" r LEFT JOIN "PilotAriveControl" c ON c.id=r.id
            LEFT JOIN "AriveIntegrationConfig" cfg ON cfg.id=r.id
            WHERE r.id=${CONNECTION}`;
          if (pinnedRevision && row?.configRevision?.getTime() !== pinnedRevision()?.getTime()) {
            throw new AriveTransportError('CREDENTIALS_CHANGED', 'The Arive connection changed before the request.');
          }
          return { runtime: row ?? null, generation: row?.pilotGeneration ?? null, active: row?.active ?? 0 };
        },
        leadershipPilotGeneration: async () => {
          const row = await tx.pilotAriveControl.findUnique({ where: { id: CONNECTION }, select: { generation: true, enabled: true } });
          return row?.enabled ? row.generation : null;
        },
        runtime: () => tx.ariveConnectionRuntime.findUnique({ where: { id: CONNECTION } }),
        updateRuntime: async patch => { await tx.ariveConnectionRuntime.update({ where: { id: CONNECTION }, data: patch }); },
        recentRequests: (key, since, localOperatorOnly, windowSeconds) =>
          requestUsage(tx, key, since, localOperatorOnly, windowSeconds),
        activeRequests: now => tx.ariveTransportRequest.count({ where: { connectionId: CONNECTION, finishedAt: null, leaseUntil: { gt: now }, ...STANDARD_LANE } }),
        createRequest: async request => {
          const cutoff = new Date(request.startedAt.getTime() - REQUEST_RETENTION_MS);
          // Keep cleanup and reservation under the same admission lock, with
          // one database round trip even when there are old requests to prune.
          await tx.$executeRaw`
            WITH expired AS (
              SELECT id FROM "AriveTransportRequest"
              WHERE "connectionId"=${CONNECTION} AND "startedAt"<${cutoff} AND "leaseUntil"<${request.startedAt}
              ORDER BY "startedAt" LIMIT ${REQUEST_CLEANUP_BATCH}
            ), removed AS (
              DELETE FROM "AriveTransportRequest" r USING expired WHERE r.id=expired.id
            )
            INSERT INTO "AriveTransportRequest"
              (id,"connectionId","keyFingerprint",kind,"startedAt","leaseUntil","finishedAt","statusCode")
            VALUES (${request.id},${request.connectionId},${request.keyFingerprint},${request.kind},
                    ${request.startedAt},${request.leaseUntil},${request.finishedAt},${request.statusCode})`;
        },
      });
    }, { maxWait: 5000, timeout: 10000 }),
  };
}

async function savedCredentials(db: Database, encryptionSecret: string, onRevision?: (revision: Date) => void): Promise<TransportCredentials> {
  const config = await db.ariveIntegrationConfig.findUnique({ where: { id: CONNECTION }, select: { encryptedCredentials: true, updatedAt: true } });
  if (!config) throw new AriveTransportError('NO_CREDENTIALS', 'Connect the branch Arive credentials before enabling synchronization.');
  try {
    const value = JSON.parse(decryptAriveCredentials(config.encryptedCredentials, encryptionSecret)) as TransportCredentials;
    if (typeof value.clientId !== 'string' || !value.clientId || typeof value.secret !== 'string' || !value.secret || typeof value.apiKey !== 'string' || !value.apiKey) throw new Error('Invalid credentials');
    onRevision?.(config.updatedAt);
    return value;
  } catch { throw new AriveTransportError('NO_CREDENTIALS', 'Arive credentials could not be decrypted. Reconnect the branch credentials.'); }
}

/** No network traffic; safe for the broad rollout gate. Never returns tokens or fingerprints.
 * allowCooldown is only for accepting a durable queue entry, never sending a request. */
export async function isAriveBudgetReady(deps: { db?: Database; now?: () => Date; allowCooldown?: boolean } = {}): Promise<{ ready: boolean; reason: string | null; cooldownUntil?: Date }> {
  if (!sharedAriveTransportEnabled()) return { ready: false, reason: 'Shared Arive request controls have not been activated for this deployment.' };
  const db = deps.db ?? prisma; const now = deps.now?.() ?? new Date();
  try {
    const secret = process.env.NEXTAUTH_SECRET ?? '';
    const c = await savedCredentials(db, secret);
    const runtime = await db.ariveConnectionRuntime.findUnique({ where: { id: CONNECTION } });
    assertAriveTransportReady(runtime, ariveTransportFingerprint(c, secret, 'key'), now);
    if (runtime?.cooldownUntil && runtime.cooldownUntil > now) return {
      ready: deps.allowCooldown === true,
      reason: deps.allowCooldown === true ? null : 'Arive requests are paused until the provider cooldown ends.',
      cooldownUntil: runtime.cooldownUntil,
    };
    return { ready: true, reason: null };
  } catch (error) { return { ready: false, reason: error instanceof AriveTransportError ? error.message : 'Arive request controls are unavailable.' }; }
}

/** Caller must enforce Admin III. Display-only counts and deadlines, never token/key metadata.
 * These reads do not reserve capacity; request admission still rechecks under the global lock. */
export async function getAriveTransportMetrics(deps: { db?: Database; now?: () => Date } = {}) {
  const db = deps.db ?? prisma; const now = deps.now?.() ?? new Date();
  const empty = { checkedAt: now.toISOString(), deploymentActive: sharedAriveTransportEnabled(), enabled: false, ready: false,
    reason: null as string | null, providerRequestLimit: null as number | null, windowSeconds: null as number | null,
    allowanceSource: null as 'PROVIDER_CONFIRMED' | 'OPERATOR_AUTHORIZED' | null, operatorRequestLimit: null as number | null,
    allowance: null as number | null, used: null as number | null, remaining: null as number | null,
    activeRequests: null as number | null, cooldownUntil: null as string | null, nextAvailableAt: null as string | null };
  const savedBudget = (runtime: Pick<AriveRuntime, 'enabled' | 'allowanceSource' | 'operatorRequestLimit' | 'quotaConfirmedAt' | 'providerRequestLimit' | 'providerWindowSeconds' | 'cooldownUntil'> | null) => {
    const allowanceSource = runtime?.allowanceSource === 'OPERATOR_AUTHORIZED' ? 'OPERATOR_AUTHORIZED' as const
      : (!runtime?.allowanceSource || runtime.allowanceSource === 'PROVIDER_CONFIRMED') && runtime?.quotaConfirmedAt ? 'PROVIDER_CONFIRMED' as const : null;
    let quota: ReturnType<typeof validateAriveProviderAllowance> | null = null;
    try {
      quota = allowanceSource === 'OPERATOR_AUTHORIZED' ? validateAriveOperatorBudget(runtime?.operatorRequestLimit)
        : allowanceSource === 'PROVIDER_CONFIRMED' ? validateAriveProviderAllowance(runtime?.providerRequestLimit, runtime?.providerWindowSeconds) : null;
    } catch { /* Invalid saved settings remain visible as unconfigured capacity. */ }
    return { enabled: runtime?.enabled ?? false, allowanceSource,
      providerRequestLimit: allowanceSource === 'PROVIDER_CONFIRMED' ? quota?.limit ?? null : null,
      operatorRequestLimit: allowanceSource === 'OPERATOR_AUTHORIZED' ? quota?.limit ?? null : null,
      windowSeconds: quota?.seconds ?? null, allowance: quota?.allowance ?? null, cooldownUntil: runtime?.cooldownUntil?.toISOString() ?? null };
  };
  if (!empty.deploymentActive) {
    try {
      // Allow an operator to verify saved configuration before deploying its gate.
      // This read does not decrypt credentials, validate readiness, or send traffic.
      const runtime = await db.ariveConnectionRuntime.findUnique({ where: { id: CONNECTION }, select: {
        enabled: true, allowanceSource: true, operatorRequestLimit: true, quotaConfirmedAt: true,
        providerRequestLimit: true, providerWindowSeconds: true, cooldownUntil: true,
      } });
      return { ...empty, ...savedBudget(runtime), reason: 'Shared Arive request controls have not been activated for this deployment.' };
    } catch { return { ...empty, reason: 'Saved Arive request controls are unavailable.' }; }
  }
  try {
    const secret = process.env.NEXTAUTH_SECRET ?? ''; const c = await savedCredentials(db, secret);
    const key = ariveTransportFingerprint(c, secret, 'key');
    const runtime = await db.ariveConnectionRuntime.findUnique({ where: { id: CONNECTION } });
    const base = { ...empty, ...savedBudget(runtime) };
    let quota: ReturnType<typeof assertAriveTransportReady>;
    try { quota = assertAriveTransportReady(runtime, key, now); }
    catch (error) { return { ...base, reason: error instanceof AriveTransportError ? error.message : 'Arive request controls are unavailable.' }; }
    const [recent, activeRequests] = await Promise.all([
      requestUsage(db, key, new Date(now.getTime() - quota.seconds * 1000), runtime!.allowanceSource === 'OPERATOR_AUTHORIZED', quota.seconds),
      db.ariveTransportRequest.count({ where: { connectionId: CONNECTION, finishedAt: null, leaseUntil: { gt: now }, ...STANDARD_LANE } }),
    ]);
    const used = recent.count;
    const cooldown = runtime!.cooldownUntil && runtime!.cooldownUntil > now ? runtime!.cooldownUntil.getTime() : 0;
    const reset = used >= quota.allowance ? (recent.oldest?.getTime() ?? now.getTime()) + quota.seconds * 1000 + 1 : 0;
    const busy = activeRequests >= 2 ? now.getTime() + 1000 : 0;
    const next = Math.max(cooldown, reset, busy);
    return { ...base, windowSeconds: quota.seconds, allowance: quota.allowance,
      used, remaining: Math.max(0, quota.allowance - used), activeRequests,
      ready: !next, reason: cooldown ? 'Arive requests are paused until the provider cooldown ends.' : reset ? 'The reserved Arive request allowance has been reached.' : busy ? 'Two Arive requests are already running.' : null,
      nextAvailableAt: next ? new Date(next).toISOString() : null };
  } catch (error) { return { ...empty, reason: error instanceof AriveTransportError ? error.message : 'Arive request controls are unavailable.' }; }
}

/** Caller must enforce Admin III. Configuration does not make an Arive request. */
export async function configureAriveTransportQuota(input: { providerRequestLimit: number; providerWindowSeconds: number; enabled: boolean }, deps: { db?: Database; now?: () => Date } = {}) {
  if (!input || typeof input.enabled !== 'boolean') throw new AriveTransportError('INVALID_SETTINGS', 'Choose whether shared Arive requests are enabled.');
  const quota = validateAriveProviderAllowance(input.providerRequestLimit, input.providerWindowSeconds);
  const db = deps.db ?? prisma; const now = deps.now?.() ?? new Date(); const secret = process.env.NEXTAUTH_SECRET ?? '';
  const c = await savedCredentials(db, secret); const key = ariveTransportFingerprint(c, secret, 'key');
  await db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`arive-transport:${CONNECTION}`}))`;
    const prior = await tx.ariveConnectionRuntime.findUnique({ where: { id: CONNECTION } });
    const changedKey = prior?.quotaKeyFingerprint !== key;
    const data = { enabled: input.enabled, allowanceSource: 'PROVIDER_CONFIRMED', providerRequestLimit: quota.limit, providerWindowSeconds: quota.seconds, quotaKeyFingerprint: key, quotaConfirmedAt: now,
      ...(changedKey && { reportedRequestsPerMinute: null }),
      ...(changedKey || !input.enabled ? { encryptedAccessToken: null, accessTokenExpiresAt: null, credentialFingerprint: null, refreshLeaseToken: null, refreshLeaseUntil: null } : {}) };
    await tx.ariveConnectionRuntime.upsert({ where: { id: CONNECTION }, create: { id: CONNECTION, ...data }, update: data });
  });
  return { enabled: input.enabled, allowance: quota.allowance, windowSeconds: quota.seconds, deploymentActive: sharedAriveTransportEnabled() };
}

/** Caller must enforce Admin III and pass its freshly authorized account ID.
 * An operator ceiling is not represented as provider confirmation. */
export async function configureAriveOperatorBudget(input: { requestsPerMinute: number; enabled: boolean; authorizedById: string }, deps: { db?: Database; now?: () => Date } = {}) {
  if (!input || typeof input.enabled !== 'boolean' || typeof input.authorizedById !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(input.authorizedById)) throw new AriveTransportError('INVALID_SETTINGS', 'An authorized administrator must choose the operator request ceiling.');
  const quota = validateAriveOperatorBudget(input.requestsPerMinute);
  const db = deps.db ?? prisma; const now = deps.now?.() ?? new Date(); const secret = process.env.NEXTAUTH_SECRET ?? '';
  const c = await savedCredentials(db, secret); const key = ariveTransportFingerprint(c, secret, 'key');
  await db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`arive-transport:${CONNECTION}`}))`;
    const prior = await tx.ariveConnectionRuntime.findUnique({ where: { id: CONNECTION } });
    const changedKey = prior?.quotaKeyFingerprint !== key;
    const data = { enabled: input.enabled, allowanceSource: 'OPERATOR_AUTHORIZED', operatorRequestLimit: quota.limit,
      operatorAuthorizedAt: now, operatorAuthorizedById: input.authorizedById, quotaKeyFingerprint: key, quotaConfirmedAt: changedKey ? null : prior?.quotaConfirmedAt ?? null,
      ...(changedKey && { reportedRequestsPerMinute: null }),
      ...(changedKey || !input.enabled ? { encryptedAccessToken: null, accessTokenExpiresAt: null, credentialFingerprint: null, refreshLeaseToken: null, refreshLeaseUntil: null } : {}) };
    // Keep prior requests, cooldown and historical provider numbers intact.
    await tx.ariveConnectionRuntime.upsert({ where: { id: CONNECTION }, create: { id: CONNECTION, ...data }, update: data });
  });
  return { enabled: input.enabled, allowance: quota.allowance, windowSeconds: 60 as const, deploymentActive: sharedAriveTransportEnabled(), allowanceSource: 'OPERATOR_AUTHORIZED' as const };
}

/** Saved calls switch as one connection; explicit-credential tests remain uncached. */
export async function sharedAriveSessionIfEnabled(parseJson: AriveTransportOptions['parseJson'], options: { provided?: TransportCredentials; readOnly?: boolean; required?: boolean; leadershipPilot?: boolean; beforeSend?: () => Promise<void> } = {}) {
  if (!sharedAriveTransportEnabled()) {
    if (options.required) throw new AriveTransportError('DISABLED', 'Shared Arive request controls have not been activated for this deployment.');
    return null;
  }
  const runtime = await prisma.ariveConnectionRuntime.findUnique({ where: { id: CONNECTION }, select: { enabled: true } });
  if (!runtime?.enabled) {
    throw new AriveTransportError('DISABLED', 'Shared Arive request controls are not enabled.');
  }
  const secret = process.env.NEXTAUTH_SECRET ?? '';
  let revision: Date | undefined;
  return createAriveTransportSession({
    store: createPrismaAriveTransportStore(prisma, options.leadershipPilot ? () => revision : undefined),
    credentials: options.provided ? async () => options.provided! : () => savedCredentials(prisma, secret, stamp => { revision ??= stamp; }),
    encryptionSecret: secret, encrypt: value => encryptAriveCredentials(value, secret), decrypt: value => decryptAriveCredentials(value, secret),
    parseJson, freshAuthentication: Boolean(options.provided), readOnly: options.readOnly, leadershipPilot: options.leadershipPilot, beforeSend: options.beforeSend,
  });
}
