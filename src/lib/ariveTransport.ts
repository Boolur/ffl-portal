import { createHmac, randomUUID } from 'node:crypto';

export type TransportCredentials = { clientId: string; secret: string; apiKey: string };
export type AriveRuntime = {
  id: string; enabled: boolean; providerRequestLimit: number | null; providerWindowSeconds: number | null;
  quotaConfirmedAt: Date | null; quotaKeyFingerprint: string | null; cooldownUntil: Date | null;
  encryptedAccessToken: string | null; accessTokenExpiresAt: Date | null; credentialFingerprint: string | null;
  refreshLeaseToken: string | null; refreshLeaseUntil: Date | null;
  // Optional for snapshots created before the additive budget-mode migration.
  allowanceSource?: string;
  operatorRequestLimit?: number | null;
  operatorAuthorizedAt?: Date | null;
  operatorAuthorizedById?: string | null;
  reportedRequestsPerMinute?: number | null;
};
export type AriveRequestReservation = { id: string; connectionId: string; keyFingerprint: string; kind: string; startedAt: Date; leaseUntil: Date; finishedAt: Date | null; statusCode: number | null };
export type AriveTransportTransaction = {
  leadershipPilotGeneration?(): Promise<number | null>;
  pilotAdmission?(now: Date): Promise<{ runtime: AriveRuntime | null; generation: number | null; active: number }>;
  runtime(): Promise<AriveRuntime | null>;
  updateRuntime(patch: Partial<AriveRuntime>): Promise<void>;
  recentRequests(key: string, since: Date, localOperatorOnly?: boolean, windowSeconds?: number): Promise<{ count: number; oldest: Date | null }>;
  activeRequests(now: Date): Promise<number>;
  createRequest(request: AriveRequestReservation): Promise<void>;
};
export type AriveTransportStore = {
  transaction<T>(work: (tx: AriveTransportTransaction) => Promise<T>): Promise<T>;
  // Only offered by a store that verifies the pinned credential revision, Pilot
  // generation and shared token at reservation time. Null uses normal admission.
  reservePilotGet?(input: { id: string; key: string; credentialFingerprint: string; generation: number | null; retry: boolean }):
    Promise<{ generation: number; encryptedToken: string } | null>;
  finishPilotGet?(id: string, finishedAt: Date, status: number | null, responseMs?: number): Promise<void>;
  // Completion only releases this reservation; it does not alter budget history.
  finishRequest(id: string, finishedAt: Date, status: number | null, responseMs?: number): Promise<void>;
};
export class AriveTransportError extends Error {
  constructor(public code: string, message: string, public retryAt: Date | null = null) { super(message); this.name = 'AriveTransportError'; }
}
const BASE = 'https://gwapiconnect.myarive.com/api';
const REQUEST_LEASE_MS = 45_000;
const TOKEN_LEASE_MS = 60_000;
const TOKEN_SKEW_MS = 60_000;
const SLOT_WAIT_MS = 5000;

function pilotBusy(now: Date) {
  return new AriveTransportError('BUSY', 'Arive Pilot reads are busy. Please retry shortly.', new Date(+now + 1000));
}

// A local ticket only permits an attempt at the authoritative database
// reservation. Keep it through BUSY waits, then hand it to the oldest caller
// before starting HTTP. Separate sessions still share all database limits.
function pilotAdmissionQueue(clock: () => Date) {
  const queued = new Set<() => void>();
  const sleeping = new Set<() => void>();
  let active = 0;
  return {
    async run<T>(reserve: () => Promise<T>) {
      if (active < 4) active++;
      else await new Promise<void>((resolve, reject) => {
        const enter = () => { clearTimeout(timer); resolve(); };
        const timer = setTimeout(() => {
          queued.delete(enter);
          reject(pilotBusy(clock()));
        }, SLOT_WAIT_MS);
        queued.add(enter);
      });
      try {
        return await reserve();
      } finally {
        const next = queued.values().next().value;
        if (next) { queued.delete(next); next(); }
        else active--;
      }
    },
    // A completed local read can wake one contender early. The timer is
    // still needed when another worker owns all outstanding requests.
    pause(ms: number) {
      return new Promise<void>(resolve => {
        const wake = () => { clearTimeout(timer); sleeping.delete(wake); resolve(); };
        const timer = setTimeout(wake, ms);
        sleeping.add(wake);
      });
    },
    wake() { sleeping.values().next().value?.(); },
  };
}

export function ariveTransportFingerprint(credentials: TransportCredentials, encryptionSecret: string, kind: 'key' | 'credentials') {
  if (encryptionSecret.length < 32) throw new AriveTransportError('ENCRYPTION_UNAVAILABLE', 'Server encryption configuration is unavailable.');
  return createHmac('sha256', encryptionSecret).update(JSON.stringify(['arive-transport-v1', kind,
    kind === 'key' ? credentials.apiKey : [credentials.clientId, credentials.secret, credentials.apiKey]])).digest('hex');
}

export function validateAriveProviderAllowance(limit: unknown, seconds: unknown) {
  if (!Number.isSafeInteger(limit) || Number(limit) < 2 || Number(limit) > 2_000_000_000 ||
    !Number.isSafeInteger(seconds) || Number(seconds) < 1 || Number(seconds) > 31_536_000) {
    throw new AriveTransportError('QUOTA_UNCONFIRMED', 'Enter the provider-confirmed request allowance and its window in seconds.');
  }
  return { limit: Number(limit), seconds: Number(seconds), allowance: Math.floor(Number(limit) * 0.8) };
}
export function validateAriveOperatorBudget(limit: unknown) {
  if (!Number.isSafeInteger(limit) || Number(limit) < 10 || Number(limit) > 600) {
    throw new AriveTransportError('INVALID_OPERATOR_BUDGET', 'Choose an operator request ceiling from 10 to 600 requests per minute.');
  }
  return { limit: Number(limit), seconds: 60, allowance: Number(limit) };
}
export function assertAriveTransportReady(runtime: AriveRuntime | null, keyFingerprint: string, now: Date) {
  if (!runtime?.enabled) throw new AriveTransportError('DISABLED', 'Shared Arive request controls are not enabled.');
  const source = runtime.allowanceSource ?? 'PROVIDER_CONFIRMED';
  if (source === 'OPERATOR_AUTHORIZED') {
    if (!runtime.operatorAuthorizedAt || !Number.isFinite(runtime.operatorAuthorizedAt.getTime()) || runtime.operatorAuthorizedAt > now
      || !runtime.operatorAuthorizedById || !/^[a-zA-Z0-9-]{1,100}$/.test(runtime.operatorAuthorizedById) || runtime.quotaKeyFingerprint !== keyFingerprint) {
      throw new AriveTransportError('OPERATOR_BUDGET_UNAUTHORIZED', 'Authorize an operator request ceiling for the current API key before collecting pipeline data.');
    }
    return validateAriveOperatorBudget(runtime.operatorRequestLimit);
  }
  if (source !== 'PROVIDER_CONFIRMED' || !runtime.quotaConfirmedAt || !Number.isFinite(runtime.quotaConfirmedAt.getTime()) || runtime.quotaConfirmedAt > now || runtime.quotaKeyFingerprint !== keyFingerprint) {
    throw new AriveTransportError('QUOTA_UNCONFIRMED', 'Confirm the Arive request allowance for the current API key before enabling broader synchronization.');
  }
  return validateAriveProviderAllowance(runtime.providerRequestLimit, runtime.providerWindowSeconds);
}

/** Retry-After is seconds or an HTTP date; supported reset conventions are delay / X epoch. */
export function ariveResponseCooldown(headers: Headers, now: Date): Date {
  const candidates: number[] = [];
  const retry = headers.get('retry-after')?.trim();
  if (retry) {
    const value = /^\d+(?:\.\d+)?$/.test(retry) ? now.getTime() + Number(retry) * 1000 : Date.parse(retry);
    if (Number.isFinite(value) && value >= now.getTime() && value <= 8.64e15) candidates.push(value);
  }
  const standard = headers.get('ratelimit-reset')?.trim();
  if (standard && /^\d+(?:\.\d+)?$/.test(standard)) candidates.push(now.getTime() + Number(standard) * 1000);
  const vendor = headers.get('x-ratelimit-reset')?.trim();
  if (vendor && /^\d+(?:\.\d+)?$/.test(vendor)) candidates.push(Number(vendor) * 1000);
  const valid = candidates.filter(value => Number.isFinite(value) && value >= now.getTime() && value <= 8.64e15);
  return new Date(valid.length ? Math.max(...valid) : now.getTime() + 60_000);
}

export type AriveTransportOptions = {
  store: AriveTransportStore;
  credentials: () => Promise<TransportCredentials>;
  encryptionSecret: string;
  encrypt: (token: string) => string;
  decrypt: (ciphertext: string) => string;
  parseJson: (response: Response, operation?: string, validationSecrets?: readonly string[]) => ReturnType<Response['json']>;
  fetch?: typeof fetch;
  now?: () => Date;
  sleep?: (milliseconds: number) => Promise<void>;
  freshAuthentication?: boolean;
  readOnly?: boolean;
  leadershipPilot?: boolean;
  beforeSend?: () => Promise<void>;
};

export async function createAriveTransportSession(options: AriveTransportOptions) {
  if (options.leadershipPilot && (!options.readOnly || options.freshAuthentication)) {
    throw new AriveTransportError('READ_ONLY', 'Pilot collection requires the saved read-only connection.');
  }
  let pilotGeneration: number | undefined;
  const clock = options.now ?? (() => new Date());
  const admissions = options.leadershipPilot && options.store.reservePilotGet ? pilotAdmissionQueue(clock) : null;
  const fetcher = options.fetch ?? fetch;
  const sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const fingerprint = (c: TransportCredentials, kind: 'key' | 'credentials') => ariveTransportFingerprint(c, options.encryptionSecret, kind);

  async function request<T>(c: TransportCredentials, kind: string, run: (recordStatus: (response: Response) => Promise<void>, reservedToken: string | null) => Promise<T>): Promise<T> {
    const key = fingerprint(c, 'key');
    const id = randomUUID();
    let accelerated = false;
    const finish = (status: number | null, responseMs?: number) => accelerated && options.store.finishPilotGet
      ? options.store.finishPilotGet(id, clock(), status, responseMs)
      : options.store.finishRequest(id, clock(), status, responseMs);
    const reserveStandard = () => options.store.transaction(async tx => {
      const now = clock();
      const admission = options.leadershipPilot && tx.pilotAdmission ? await tx.pilotAdmission(now) : null;
      const runtime = admission ? admission.runtime : await tx.runtime();
      const quota = assertAriveTransportReady(runtime, key, now);
      const quotas: (typeof quota)[] = [];
      if (options.leadershipPilot) {
        const generation = admission ? admission.generation : await tx.leadershipPilotGeneration?.();
        if (generation == null || (pilotGeneration !== undefined && generation !== pilotGeneration)) {
          throw new AriveTransportError('DISABLED', 'Leadership collection was paused or reconfigured.');
        }
        pilotGeneration = generation;
      }
      if (!options.leadershipPilot || runtime!.allowanceSource !== 'OPERATOR_AUTHORIZED') quotas.push(quota);
      if (runtime!.allowanceSource === 'OPERATOR_AUTHORIZED' && runtime!.quotaConfirmedAt) {
        quotas.push(validateAriveProviderAllowance(runtime!.providerRequestLimit, runtime!.providerWindowSeconds));
      }
      const reported = runtime!.reportedRequestsPerMinute;
      if (reported && Number.isSafeInteger(reported) && reported > 0) {
        quotas.push({ limit: reported, seconds: 60, allowance: Math.max(1, Math.floor(reported * 0.8)) });
      }
      if (runtime!.cooldownUntil && runtime!.cooldownUntil > now) throw new AriveTransportError('COOLDOWN', 'Arive requests are paused until the provider cooldown ends.', runtime!.cooldownUntil);
      if ((admission ? admission.active : await tx.activeRequests(now)) >= 2) throw new AriveTransportError('BUSY', 'Two Arive requests are already running. Please retry shortly.', new Date(now.getTime() + 1000));
      for (const rollingQuota of quotas) {
        // Only the local operator ceiling has a separate Pilot lane. Every
        // provider-confirmed or header-reported window includes both lanes.
        const local = rollingQuota === quota && runtime!.allowanceSource === 'OPERATOR_AUTHORIZED';
        const recent = await tx.recentRequests(key, new Date(now.getTime() - rollingQuota.seconds * 1000), local, rollingQuota.seconds);
        if (recent.count >= rollingQuota.allowance) throw new AriveTransportError('BUDGET_EXHAUSTED', 'The reserved Arive request allowance has been reached. Please retry after the window resets.', new Date((recent.oldest?.getTime() ?? now.getTime()) + rollingQuota.seconds * 1000 + 1));
      }
      let reservedToken: string | null = null;
      if (options.leadershipPilot && kind !== 'AUTH') {
        // The locked runtime used for admission also holds the current token.
        // Validate its exact credential fingerprint and expiry at the actual
        // reservation, including after a busy wait or a credential rotation.
        if (runtime!.credentialFingerprint === fingerprint(c, 'credentials') && runtime!.encryptedAccessToken
          && runtime!.accessTokenExpiresAt && +runtime!.accessTokenExpiresAt > +now + TOKEN_SKEW_MS) {
          try { reservedToken = options.decrypt(runtime!.encryptedAccessToken); } catch { /* Use coordinated refresh. */ }
        }
        if (!reservedToken) throw new AriveTransportError('TOKEN_REQUIRED', 'A current shared Arive token is required.');
      }
      await tx.createRequest({ id, connectionId: 'company', keyFingerprint: key, kind: options.leadershipPilot ? 'PILOT_' + kind : kind, startedAt: now, leaseUntil: new Date(now.getTime() + REQUEST_LEASE_MS), finishedAt: null, statusCode: null });
      return { source: runtime!.allowanceSource, operatorLimit: runtime!.operatorRequestLimit, authorizedAt: runtime!.operatorAuthorizedAt?.getTime() ?? null, reservedToken };
    });
    const reserve = async () => {
      if (options.leadershipPilot && options.store.reservePilotGet && (kind === 'GET' || kind === 'GET_RETRY')) {
        const slot = await options.store.reservePilotGet({
          id, key, credentialFingerprint: fingerprint(c, 'credentials'), generation: pilotGeneration ?? null, retry: kind === 'GET_RETRY',
        });
        if (slot) {
          accelerated = true;
          // Parallel first reads can race on session initialization.
          if (pilotGeneration !== undefined && slot.generation !== pilotGeneration) {
            await finish(null);
            throw new AriveTransportError('DISABLED', 'Leadership collection was paused or reconfigured.');
          }
          pilotGeneration = slot.generation;
          let reservedToken = '';
          try { reservedToken = options.decrypt(slot.encryptedToken); } catch { /* Fail closed. */ }
          if (!reservedToken) {
            await finish(null);
            throw new AriveTransportError('INVALID_TOKEN', 'The shared Arive token could not be read.');
          }
          return { reservedToken, source: undefined, operatorLimit: undefined, authorizedAt: null };
        }
      }
      return reserveStandard();
    };
    const waitStarted = clock().getTime();
    const pilotRead = (kind === 'GET' || kind === 'GET_RETRY') ? admissions : null;
    const reserveWhenAvailable = async () => {
      let refreshed = false;
      for (let attempt = 0; ; attempt++) {
        // Include time spent in the local queue. Never abandon a reservation
        // already sent to the database, which might have charged the request.
        if (pilotRead && +clock() - waitStarted >= SLOT_WAIT_MS) throw pilotBusy(clock());
        try { return await reserve(); }
        catch (error) {
          if (error instanceof AriveTransportError && error.code === 'TOKEN_REQUIRED' && !refreshed) {
            refreshed = true;
            if (fingerprint(await options.credentials(), 'credentials') !== fingerprint(c, 'credentials'))
              throw new AriveTransportError('CREDENTIALS_CHANGED', 'The Arive connection changed before the request.');
            await token(c);
            continue;
          }
          // Wait only for an unreserved slot. Nothing was sent or charged, so
          // this never retries a write or bypasses cooldown/key/budget checks.
          const elapsed = clock().getTime() - waitStarted;
          if (!(error instanceof AriveTransportError) || error.code !== 'BUSY' || elapsed >= SLOT_WAIT_MS || attempt >= (pilotRead ? 36 : 12)) throw error;
          // Stagger only unissued Pilot GETs. Retries of sent requests and all
          // provider cooldown rules are independent of this local wait.
          const delay = pilotRead ? 90 + Math.floor(Math.random() * 100) : 400;
          const duration = Math.min(delay, Math.max(1, SLOT_WAIT_MS - elapsed));
          if (pilotRead && !options.sleep) await pilotRead.pause(duration);
          else await sleep(duration);
        }
      }
    };
    const authorization = await (pilotRead ? pilotRead.run(reserveWhenAvailable) : reserveWhenAvailable());
    let status: number | null = null;
    let responseMs: number | undefined;
    const started = clock().getTime();
    try {
      if (options.beforeSend) await options.beforeSend();
      return await run(async response => {
        status = response.status;
        responseMs = Math.max(0, clock().getTime() - started);
        {
          const limit = response.headers.get('x-ratelimit-limit')?.trim();
          const exhausted = response.headers.get('x-ratelimit-remaining')?.trim() === '0';
          const announced = limit && /^\d{1,9}$/.test(limit) && Number(limit) > 0 ? Number(limit) : null;
          const retryService = response.status === 503 && response.headers.has('retry-after');
          if (exhausted || announced || retryService) {
            await options.store.transaction(async tx => {
              const runtime = await tx.runtime();
              if (runtime?.quotaKeyFingerprint !== key) return;
              const now = clock();
              const until = (exhausted && response.status !== 429) || retryService ? ariveResponseCooldown(response.headers, now) : null;
              const patch: Partial<AriveRuntime> = {};
              if (until && (!runtime.cooldownUntil || runtime.cooldownUntil < until)) patch.cooldownUntil = until;
              if (announced && runtime.reportedRequestsPerMinute !== announced) patch.reportedRequestsPerMinute = announced;
              if (Object.keys(patch).length) await tx.updateRuntime(patch);
            });
          }
        }
        if (response.status === 429) {
          const retryAt = await options.store.transaction(async tx => {
            const runtime = await tx.runtime(); const now = clock(); const until = ariveResponseCooldown(response.headers, now);
            // A response from an old key must not pause or reconfigure its replacement.
            if (!runtime || runtime.quotaKeyFingerprint !== key) return until;
            const patch: Partial<AriveRuntime> = {};
            if (!runtime.cooldownUntil || runtime.cooldownUntil < until) patch.cooldownUntil = until;
            // Back off once per cooldown episode, without overwriting a newer
            // operator authorization or halving twice for concurrent 429 responses.
            if (!options.leadershipPilot && runtime.allowanceSource === 'OPERATOR_AUTHORIZED' && authorization.source === 'OPERATOR_AUTHORIZED'
              && runtime.operatorAuthorizedAt?.getTime() === authorization.authorizedAt
              && runtime.operatorRequestLimit === authorization.operatorLimit
              && (!runtime.cooldownUntil || runtime.cooldownUntil <= now)
              && Number.isSafeInteger(runtime.operatorRequestLimit)) {
              patch.operatorRequestLimit = Math.max(10, Math.floor(runtime.operatorRequestLimit! / 2));
            }
            if (Object.keys(patch).length) await tx.updateRuntime(patch);
            return runtime.cooldownUntil && runtime.cooldownUntil > until ? runtime.cooldownUntil : until;
          });
          await response.body?.cancel().catch(() => { /* The status and shared cooldown are already recorded. */ });
          // Keep provider throttling typed before a client's generic HTTP parser
          // can mistake it for an identity/matching failure or a failed loan read.
          throw new AriveTransportError('COOLDOWN', 'Arive requests are paused until the provider cooldown ends.', retryAt);
        }
      }, authorization.reservedToken);
    } catch (error) {
      // HTTP headers can arrive before an interrupted or malformed JSON body.
      // An incomplete Pilot read is not a success for the concurrency ramp.
      if (options.leadershipPilot && kind !== 'AUTH' && status !== null && status >= 200 && status < 300) status = null;
      throw error;
    } finally {
      await finish(status, responseMs);
      if (accelerated) pilotRead?.wake();
    }
  }

  async function authenticate(c: TransportCredentials) {
    return request(c, 'AUTH', async status => {
      const response = await fetcher(`${BASE}/auth/access-token`, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-API-KEY': c.apiKey }, body: JSON.stringify(c), cache: 'no-store', signal: AbortSignal.timeout(20_000), redirect: 'error' });
      await status(response);
      const auth = await options.parseJson(response, 'authentication');
      if (typeof auth.AccessToken !== 'string' || !auth.AccessToken || auth.AccessToken.length > 32768 ||
        !Number.isFinite(auth.ExpiresIn) || auth.ExpiresIn <= 60 || auth.ExpiresIn > 86400) {
        throw new AriveTransportError('INVALID_TOKEN', 'Arive did not issue a token with a valid expiration.');
      }
      return { token: auth.AccessToken as string, expiresAt: new Date(clock().getTime() + auth.ExpiresIn * 1000) };
    });
  }

  async function token(c: TransportCredentials): Promise<string> {
    if (options.freshAuthentication) return (await authenticate(c)).token;
    const credentialFingerprint = fingerprint(c, 'credentials');
    const waitStarted = clock().getTime();
    for (;;) {
      const lease = randomUUID();
      const decision = await options.store.transaction(async tx => {
        const now = clock(); const runtime = await tx.runtime();
        assertAriveTransportReady(runtime, fingerprint(c, 'key'), now);
        if (runtime!.credentialFingerprint !== credentialFingerprint) {
          await tx.updateRuntime({ credentialFingerprint, encryptedAccessToken: null, accessTokenExpiresAt: null, refreshLeaseToken: null, refreshLeaseUntil: null });
        } else {
          if (runtime!.encryptedAccessToken && runtime!.accessTokenExpiresAt && runtime!.accessTokenExpiresAt.getTime() > now.getTime() + TOKEN_SKEW_MS) {
            try { const cached = options.decrypt(runtime!.encryptedAccessToken); if (cached) return { token: cached }; } catch { /* Refresh an unreadable encrypted cache. */ }
          }
          if (runtime!.refreshLeaseToken && runtime!.refreshLeaseUntil && runtime!.refreshLeaseUntil > now) return { wait: true };
        }
        await tx.updateRuntime({ credentialFingerprint, refreshLeaseToken: lease, refreshLeaseUntil: new Date(now.getTime() + TOKEN_LEASE_MS) });
        return { refresh: true };
      });
      if (decision.token) return decision.token;
      if (decision.wait) {
        if (clock().getTime() - waitStarted >= 22_000) throw new AriveTransportError('TOKEN_REFRESH_BUSY', 'Another request is refreshing the Arive connection. Please retry shortly.');
        await sleep(400); continue;
      }
      try {
        const result = await authenticate(c);
        if (fingerprint(await options.credentials(), 'credentials') !== credentialFingerprint) throw new AriveTransportError('CREDENTIALS_CHANGED', 'Arive credentials changed during authentication. Please retry.');
        const committed = await options.store.transaction(async tx => {
          const runtime = await tx.runtime();
          if (!runtime?.enabled || runtime.credentialFingerprint !== credentialFingerprint || runtime.refreshLeaseToken !== lease || !runtime.refreshLeaseUntil || runtime.refreshLeaseUntil <= clock()) return false;
          await tx.updateRuntime({ encryptedAccessToken: options.encrypt(result.token), accessTokenExpiresAt: result.expiresAt, refreshLeaseToken: null, refreshLeaseUntil: null });
          return true;
        });
        if (!committed) throw new AriveTransportError('CREDENTIALS_CHANGED', 'The Arive connection changed during authentication. Please retry.');
        return result.token;
      } finally {
        await options.store.transaction(async tx => {
          const runtime = await tx.runtime();
          if (runtime?.refreshLeaseToken === lease) await tx.updateRuntime({ refreshLeaseToken: null, refreshLeaseUntil: null });
        });
      }
    }
  }

  let initialCredentials = await options.credentials();
  // The first saved Pilot GET already checks the credential revision and
  // acquires a current token inside its reservation. Only a cold or expired
  // cache needs the separate, globally coordinated token transaction.
  const pinnedPilot = options.leadershipPilot && !!options.store.reservePilotGet;
  let initialToken = pinnedPilot ? '' : await token(initialCredentials);
  return async (path: string, body?: object, method?: 'PATCH'): ReturnType<Response['json']> => {
    if (!/^\/(?!\/)[^\r\n#]*$/.test(path)) throw new AriveTransportError('INVALID_PATH', 'Invalid Arive request path.');
    if (options.readOnly && (body !== undefined || method !== undefined)) throw new AriveTransportError('READ_ONLY', 'Broader synchronization only reads from Arive.');
    const c = pinnedPilot ? initialCredentials : await options.credentials();
    const sameCredentials = fingerprint(c, 'credentials') === fingerprint(initialCredentials, 'credentials');
    let accessToken = options.leadershipPilot ? '' : options.freshAuthentication && sameCredentials ? initialToken : await token(c);
    initialCredentials = c; initialToken = accessToken;
    const verb = method ?? (body ? 'POST' : 'GET');
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await request(c, attempt ? 'GET_RETRY' : verb, async (status, reservedToken) => {
        if (reservedToken) accessToken = reservedToken;
        const response = await fetcher(`${BASE}${path}`, { method: verb, headers: { 'Content-Type': 'application/json', 'X-API-KEY': c.apiKey, Authorization: `Bearer ${accessToken}` }, ...(body ? { body: JSON.stringify(body) } : {}), cache: 'no-store', signal: AbortSignal.timeout(25_000), redirect: 'error' });
        await status(response);
        if (response.status === 401 && verb === 'GET' && attempt === 0) { await response.body?.cancel(); return { retry: true as const }; }
        const data = await options.parseJson(response, path === '/loans/document-classifications' ? 'document classification access check' : 'API request', method === 'PATCH' && /^\/loans\/[a-zA-Z0-9-]{1,100}(?:\?sync=true)?$/.test(path) ? [c.clientId, c.secret, c.apiKey, accessToken] : undefined);
        return { retry: false as const, data };
      });
      if (!result.retry) return result.data;
      if (!options.freshAuthentication) await options.store.transaction(async tx => {
        const runtime = await tx.runtime();
        if (runtime?.credentialFingerprint !== fingerprint(c, 'credentials') || !runtime.encryptedAccessToken) return;
        try { if (options.decrypt(runtime.encryptedAccessToken) !== accessToken) return; } catch { /* Clear the unreadable cache. */ }
        await tx.updateRuntime({ encryptedAccessToken: null, accessTokenExpiresAt: null });
      });
      accessToken = await token(c);
      initialToken = accessToken;
    }
    throw new AriveTransportError('UNAUTHORIZED', 'Arive did not accept the refreshed access token.');
  };
}
