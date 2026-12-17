import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => ({
  config: vi.fn(), runtime: vi.fn(), upsert: vi.fn(), lock: vi.fn(), transaction: vi.fn(), session: vi.fn(), reserve: vi.fn(),
  aggregate: vi.fn(), count: vi.fn(), expired: vi.fn(), remove: vi.fn(), create: vi.fn(), finish: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/prisma', () => ({ prisma: {
  ariveIntegrationConfig: { findUnique: mock.config }, ariveConnectionRuntime: { findUnique: mock.runtime, upsert: mock.upsert },
  ariveTransportRequest: { aggregate: mock.aggregate, count: mock.count, updateMany: mock.finish },
  $transaction: mock.transaction, $queryRaw: mock.reserve, $executeRaw: mock.lock,
} }));
vi.mock('@/lib/ariveCrypto', async () => import('./ariveCrypto'));
vi.mock('./ariveTransport', async () => ({ ...await vi.importActual<typeof import('./ariveTransport')>('./ariveTransport'), createAriveTransportSession: mock.session }));
import { encryptAriveCredentials } from './ariveCrypto';
import { ariveTransportFingerprint } from './ariveTransport';
import { configureAriveOperatorBudget, configureAriveTransportQuota, createPrismaAriveTransportStore, getAriveTransportMetrics, isAriveBudgetReady, sharedAriveSessionIfEnabled } from './ariveTransportPrisma';

const secret = 'synthetic-server-encryption-secret-for-tests-only';
const credentials = { clientId: 'synthetic-client', secret: 'synthetic-secret', apiKey: 'synthetic-api-key' };
beforeEach(() => {
  vi.resetAllMocks(); vi.stubEnv('NEXTAUTH_SECRET', secret); vi.stubEnv('ARIVE_SHARED_TRANSPORT_ENABLED', 'true');
  mock.config.mockResolvedValue({ encryptedCredentials: encryptAriveCredentials(JSON.stringify(credentials), secret) });
  mock.runtime.mockResolvedValue({ id: 'company', enabled: true, quotaConfirmedAt: new Date('2026-01-01'), quotaKeyFingerprint: ariveTransportFingerprint(credentials, secret, 'key'), providerRequestLimit: 100, providerWindowSeconds: 60, cooldownUntil: null });
  mock.session.mockResolvedValue(async () => ({ ok: true }));
  mock.aggregate.mockResolvedValue({ _count: { _all: 10 }, _min: { startedAt: new Date('2026-11-12T19:00:00Z') } });
  mock.count.mockResolvedValue(1); mock.expired.mockResolvedValue([]);
  mock.transaction.mockImplementation(async work => work({ $executeRaw: mock.lock, $queryRaw: mock.reserve, ariveConnectionRuntime: { findUnique: mock.runtime, upsert: mock.upsert },
    ariveTransportRequest: { aggregate: mock.aggregate, count: mock.count, findMany: mock.expired, deleteMany: mock.remove, create: mock.create, updateMany: mock.finish } }));
});
afterEach(() => vi.unstubAllEnvs());

describe('shared transport deployment and quota gates', () => {
  it('releases only an active accelerated reservation in one fenced statement, even after credential rotation', async () => {
    const at = new Date('2026-11-12T19:00:00Z');
    const store = createPrismaAriveTransportStore(undefined, () => undefined);
    await store.finishPilotGet!('request-test', at, 200, 125);
    await store.finishPilotGet!('request-failed', at, null);
    expect(mock.lock).toHaveBeenCalledTimes(2);
    const [parts, ...values] = mock.lock.mock.calls[0];
    const sql = parts.join('?');
    expect(sql).toContain('UPDATE "AriveTransportRequest"');
    expect(sql).toContain('WHERE id=? AND "connectionId"=? AND "finishedAt" IS NULL');
    expect(sql).toContain("kind IN ('PILOT_FAST_GET','PILOT_FAST_GET_RETRY')");
    expect(values).toEqual([at.toISOString(), 200, 125, 'request-test', 'company']);
    expect(mock.lock.mock.calls[1].slice(1)).toEqual([at.toISOString(), null, null, 'request-failed', 'company']);
    expect(mock.transaction).not.toHaveBeenCalled();
    expect(mock.finish).not.toHaveBeenCalled();
    expect(createPrismaAriveTransportStore().finishPilotGet).toBeUndefined();
  });
  it('keeps operator capacity separate but counts accelerated Pilot calls against real provider windows', async () => {
    const at = new Date('2026-11-12T19:00:00Z');
    await createPrismaAriveTransportStore().transaction(async tx => {
      await tx.activeRequests(at);
      await tx.recentRequests('test', at, true, 60);
      await tx.recentRequests('test', at, false, 180);
    });
    const separate = { notIn: ['PILOT_FAST_GET','PILOT_FAST_GET_RETRY'] };
    expect(mock.count.mock.calls[0][0].where.kind).toEqual(separate);
    expect(mock.aggregate.mock.calls[0][0].where.kind).toEqual(separate);
    expect(mock.aggregate.mock.calls[1][0].where).not.toHaveProperty('kind');
    expect(mock.reserve).not.toHaveBeenCalled();
  });
  it('counts compact and recent reads together in long provider windows before issuing requests and in metrics', async () => {
    const now = new Date('2026-11-12T19:00:30.123Z');
    const oldest = new Date('2026-11-11T19:00:30.125Z');
    const runtime = await mock.runtime();
    mock.runtime.mockResolvedValue({ ...runtime, providerWindowSeconds: 86400 });
    mock.reserve.mockResolvedValue([{ used: BigInt(80), oldest }]);
    const { createAriveTransportSession } = await vi.importActual<typeof import('./ariveTransport')>('./ariveTransport');
    const fetcher = vi.fn();
    const retryAt = new Date(+now + 3);
    await expect(createAriveTransportSession({
      store: createPrismaAriveTransportStore(), credentials: async () => credentials, encryptionSecret: secret,
      encrypt: value => value, decrypt: value => value, parseJson: response => response.json(),
      now: () => now, freshAuthentication: true, fetch: fetcher,
    })).rejects.toMatchObject({ code: 'BUDGET_EXHAUSTED', retryAt });
    expect(fetcher).not.toHaveBeenCalled();
    expect(mock.lock).toHaveBeenCalledTimes(1);
    const usage = await getAriveTransportMetrics({ now: () => now });
    expect(usage).toMatchObject({ ready: false, used: 80, remaining: 0, nextAvailableAt: retryAt.toISOString() });
    expect(mock.reserve).toHaveBeenCalledTimes(2);
    for (const [sql, ...args] of mock.reserve.mock.calls) {
      expect(sql.join('?')).toContain('bisu_pilot_private.request_usage(?::text, ?::text, ?::timestamp)');
      expect(args).toEqual(['company', runtime.quotaKeyFingerprint, '2026-11-11T19:00:30.123Z']);
    }
    expect(mock.aggregate).not.toHaveBeenCalled();
  });
  it('uses the combined ledger for a 181-second or unspecified provider window and accepts an empty ledger', async () => {
    mock.reserve.mockResolvedValue([{ used: BigInt(0), oldest: null }]);
    const txStore = createPrismaAriveTransportStore();
    for (const seconds of [181, undefined]) {
      expect(await txStore.transaction(tx => tx.recentRequests('test', new Date(), false, seconds)))
        .toEqual({ count: 0, oldest: null });
    }
    expect(mock.reserve).toHaveBeenCalledTimes(2);
    expect(mock.aggregate).not.toHaveBeenCalled();
  });
  it('fails closed without raw fallback when the combined ledger is unavailable or inconsistent', async () => {
    const at = new Date('2026-11-12T19:00:00Z');
    const txStore = createPrismaAriveTransportStore();
    for (const rows of [[], [{ used: null, oldest: null }], [{ used: BigInt(2), oldest: null }],
      [{ used: BigInt(1), oldest: at }], [{ used: BigInt(0), oldest: new Date(+at + 1) }]]) {
      mock.reserve.mockResolvedValueOnce(rows);
      await expect(txStore.transaction(tx => tx.recentRequests('test', at, false, 600)))
        .rejects.toMatchObject({ code: 'USAGE_UNAVAILABLE' });
    }
    mock.runtime.mockResolvedValue({ ...await mock.runtime(), providerWindowSeconds: 86400 });
    mock.reserve.mockRejectedValueOnce(new Error('synthetic-sensitive-database-error'));
    const result = await getAriveTransportMetrics();
    expect(result).toMatchObject({ ready: false, used: null, remaining: null });
    expect(JSON.stringify(result)).not.toContain('synthetic');
    expect(mock.aggregate).not.toHaveBeenCalled();
  });
  it('only binds the database admission function to saved read-only Pilot sessions', async () => {
    const revision = new Date('2026-11-12T19:00:00Z');
    mock.config.mockResolvedValue({ ...await mock.config(), updatedAt: revision });
    await sharedAriveSessionIfEnabled(async r => r.json(), { readOnly: true, leadershipPilot: true });
    const { store, credentials: get } = mock.session.mock.calls[0][0];
    await get();
    mock.reserve.mockResolvedValueOnce([{ result: 'OK', generation_number: 8, token_cipher: 'encrypted' }]);
    const params = { id: 'request', key: 'key-hash', credentialFingerprint: 'credential-hash', generation: 8, retry: false };
    await expect(store.reservePilotGet(params)).resolves.toEqual({ generation: 8, encryptedToken: 'encrypted' });
    expect(mock.reserve.mock.calls[0].slice(1)).toEqual(['request','key-hash','credential-hash',8,revision.toISOString(),false]);
    for (const code of ['CREDENTIALS_CHANGED','DISABLED','TOKEN_REQUIRED','BUSY']) {
      mock.reserve.mockResolvedValueOnce([{ result: code }]);
      await expect(store.reservePilotGet(params)).rejects.toMatchObject({ code });
    }
    mock.reserve.mockResolvedValueOnce([{ result: 'FALLBACK' }]);
    await expect(store.reservePilotGet(params)).resolves.toBeNull();
    expect(mock.transaction).not.toHaveBeenCalled();
    await sharedAriveSessionIfEnabled(async r => r.json(), { required: true });
    expect(mock.session.mock.calls[1][0].store.reservePilotGet).toBeUndefined();
  });
  it('does not touch new tables or credentials when the deployment gate is disabled', async () => {
    vi.stubEnv('ARIVE_SHARED_TRANSPORT_ENABLED', 'false');
    await expect(sharedAriveSessionIfEnabled(async response => response.json())).resolves.toBeNull();
    await expect(isAriveBudgetReady()).resolves.toMatchObject({ ready: false });
    await expect(sharedAriveSessionIfEnabled(async response => response.json(), { required: true })).rejects.toMatchObject({ code: 'DISABLED' });
    expect(mock.runtime).not.toHaveBeenCalled(); expect(mock.config).not.toHaveBeenCalled(); expect(mock.session).not.toHaveBeenCalled();
  });
  it('does not bypass an operator pause with an unbudgeted legacy request', async () => {
    mock.runtime.mockResolvedValue({ enabled: false });
    await expect(sharedAriveSessionIfEnabled(async response => response.json())).rejects.toMatchObject({ code: 'DISABLED' });
    await expect(sharedAriveSessionIfEnabled(async response => response.json(), { required: true })).rejects.toMatchObject({ code: 'DISABLED' });
    await expect(sharedAriveSessionIfEnabled(async response => response.json(), { provided: credentials })).rejects.toMatchObject({ code: 'DISABLED' });
    expect(mock.session).not.toHaveBeenCalled();
  });
  it('does not consider a provider quota confirmed for a different API key', async () => {
    mock.runtime.mockResolvedValue({ enabled: true, quotaConfirmedAt: new Date('2026-01-01'), quotaKeyFingerprint: 'another-key', providerRequestLimit: 100, providerWindowSeconds: 60 });
    await expect(isAriveBudgetReady()).resolves.toMatchObject({ ready: false, reason: expect.stringContaining('current API key') });
  });
  it('reports ready without making an authentication request and returns no secret metadata', async () => {
    expect(await isAriveBudgetReady()).toEqual({ ready: true, reason: null }); expect(mock.session).not.toHaveBeenCalled();
  });
  it('accepts queue readiness during a provider cooldown while ordinary readiness remains blocked', async () => {
    const now = new Date('2026-11-12T19:00:30Z'); const cooldownUntil = new Date('2026-11-12T19:02:00Z');
    const runtime = await mock.runtime(); mock.runtime.mockResolvedValue({ ...runtime, cooldownUntil });
    expect(await isAriveBudgetReady({ now: () => now })).toEqual({ ready: false, reason: 'Arive requests are paused until the provider cooldown ends.', cooldownUntil });
    expect(await isAriveBudgetReady({ now: () => now, allowCooldown: true })).toEqual({ ready: true, reason: null, cooldownUntil });
    expect(mock.session).not.toHaveBeenCalled(); expect(mock.upsert).not.toHaveBeenCalled(); expect(mock.transaction).not.toHaveBeenCalled();
  });
  it.each(['deployment disabled', 'runtime paused', 'missing credentials', 'wrong key', 'unconfirmed quota'])('queue readiness still rejects %s', async scenario => {
    const runtime = await mock.runtime();
    mock.runtime.mockResolvedValue({ ...runtime, cooldownUntil: new Date('2099-01-01') });
    if (scenario === 'deployment disabled') vi.stubEnv('ARIVE_SHARED_TRANSPORT_ENABLED', 'false');
    if (scenario === 'runtime paused') mock.runtime.mockResolvedValue({ ...runtime, enabled: false });
    if (scenario === 'missing credentials') mock.config.mockResolvedValue(null);
    if (scenario === 'wrong key') mock.runtime.mockResolvedValue({ ...runtime, quotaKeyFingerprint: 'another-key' });
    if (scenario === 'unconfirmed quota') mock.runtime.mockResolvedValue({ ...runtime, quotaConfirmedAt: null });
    expect(await isAriveBudgetReady({ allowCooldown: true })).toMatchObject({ ready: false });
    expect(mock.session).not.toHaveBeenCalled(); expect(mock.upsert).not.toHaveBeenCalled();
  });
  it('returns only a generic readiness failure when persistence fails', async () => {
    mock.config.mockRejectedValueOnce(new Error('synthetic-secret or database connection detail'));
    expect(await isAriveBudgetReady()).toEqual({ ready: false, reason: 'Arive request controls are unavailable.' });
  });
  it('uses uncached authentication for explicit credentials and requires limits for the read-only worker', async () => {
    await sharedAriveSessionIfEnabled(async response => response.json(), { provided: credentials });
    const diagnostic = mock.session.mock.calls[0][0];
    expect(diagnostic.freshAuthentication).toBe(true); await expect(diagnostic.credentials()).resolves.toEqual(credentials);
    await sharedAriveSessionIfEnabled(async response => response.json(), { required: true, readOnly: true });
    const worker = mock.session.mock.calls[1][0];
    expect(worker.readOnly).toBe(true); expect(worker.freshAuthentication).toBe(false);
    await expect(worker.credentials()).resolves.toEqual(credentials);
  });
  it('configures an explicitly confirmed quota without resetting usage or cooldown', async () => {
    const result = await configureAriveTransportQuota({ providerRequestLimit: 125, providerWindowSeconds: 60, enabled: true });
    expect(result).toEqual({ enabled: true, allowance: 100, windowSeconds: 60, deploymentActive: true });
    const update = mock.upsert.mock.calls[0][0].update;
    expect(update).toMatchObject({ allowanceSource: 'PROVIDER_CONFIRMED', providerRequestLimit: 125, providerWindowSeconds: 60, enabled: true, quotaKeyFingerprint: ariveTransportFingerprint(credentials, secret, 'key') });
    expect(update).not.toHaveProperty('cooldownUntil'); expect(update).not.toHaveProperty('encryptedAccessToken');
    expect(mock.lock.mock.calls[0][1]).toBe('arive-transport:company'); expect(mock.session).not.toHaveBeenCalled();
  });
  it('clears cached token and lease metadata when explicitly disabling shared transport', async () => {
    await configureAriveTransportQuota({ providerRequestLimit: 100, providerWindowSeconds: 60, enabled: false });
    expect(mock.upsert.mock.calls[0][0].update).toMatchObject({ enabled: false, encryptedAccessToken: null, credentialFingerprint: null, accessTokenExpiresAt: null, refreshLeaseToken: null, refreshLeaseUntil: null });
  });
  it('rejects guessed or invalid quota settings before touching credentials or persistence', async () => {
    await expect(configureAriveTransportQuota({ providerRequestLimit: 0, providerWindowSeconds: 60, enabled: true })).rejects.toThrow('provider-confirmed');
    await expect(configureAriveTransportQuota({ providerRequestLimit: 100, providerWindowSeconds: 60, enabled: 'false' as unknown as boolean })).rejects.toMatchObject({ code: 'INVALID_SETTINGS' });
    expect(mock.config).not.toHaveBeenCalled(); expect(mock.transaction).not.toHaveBeenCalled();
  });
  it('reports bounded operational counts without credentials, fingerprints, or encrypted tokens', async () => {
    const now = new Date('2026-11-12T19:00:30Z');
    const result = await getAriveTransportMetrics({ now: () => now });
    expect(result).toEqual({ checkedAt: now.toISOString(), deploymentActive: true, enabled: true, ready: true, reason: null,
      allowanceSource: 'PROVIDER_CONFIRMED', operatorRequestLimit: null,
      providerRequestLimit: 100, windowSeconds: 60, allowance: 80, used: 10, remaining: 70, activeRequests: 1, cooldownUntil: null, nextAvailableAt: null });
    expect(mock.aggregate.mock.calls[0][0].where).toEqual({ connectionId: 'company', keyFingerprint: ariveTransportFingerprint(credentials, secret, 'key'), startedAt: { gt: new Date('2026-11-12T18:59:30Z') } });
    for (const value of [credentials.apiKey, credentials.secret, secret, ariveTransportFingerprint(credentials, secret, 'key')]) expect(JSON.stringify(result)).not.toContain(value);
    expect(mock.session).not.toHaveBeenCalled();
    expect(mock.transaction).not.toHaveBeenCalled(); expect(mock.lock).not.toHaveBeenCalled();
    expect(mock.upsert).not.toHaveBeenCalled(); expect(mock.create).not.toHaveBeenCalled(); expect(mock.remove).not.toHaveBeenCalled(); expect(mock.finish).not.toHaveBeenCalled();
  });
  it('shows the latest safe retry deadline and never negative remaining capacity', async () => {
    const now = new Date('2026-11-12T19:00:30Z'); const runtime = await mock.runtime();
    mock.runtime.mockResolvedValue({ ...runtime, cooldownUntil: new Date('2026-11-12T19:02:00Z') });
    mock.aggregate.mockResolvedValue({ _count: { _all: 90 }, _min: { startedAt: new Date('2026-11-12T19:00:00Z') } });
    const result = await getAriveTransportMetrics({ now: () => now });
    expect(result).toMatchObject({ ready: false, used: 90, remaining: 0, cooldownUntil: '2026-11-12T19:02:00.000Z', nextAvailableAt: '2026-11-12T19:02:00.000Z' });
  });
  it('shows saved controls before activation without touching credentials, usage or network', async () => {
    vi.stubEnv('ARIVE_SHARED_TRANSPORT_ENABLED', 'false');
    expect(await getAriveTransportMetrics()).toMatchObject({ ready: false, deploymentActive: false, used: null, allowanceSource: 'PROVIDER_CONFIRMED', providerRequestLimit: 100, allowance: 80 });
    expect(mock.runtime).toHaveBeenCalledTimes(1); expect(mock.config).not.toHaveBeenCalled();
    expect(mock.session).not.toHaveBeenCalled(); expect(mock.aggregate).not.toHaveBeenCalled();
    expect(mock.runtime.mock.calls[0][0].select).not.toHaveProperty('encryptedAccessToken');
  });
  it('cleans only a bounded expired batch outside every supported quota window', async () => {
    const now = new Date('2026-11-12T19:00:30Z'); const cutoff = new Date(now.getTime() - 31_536_000_000);
    const request = { id: 'new', connectionId: 'company', keyFingerprint: 'synthetic-hash', kind: 'GET', startedAt: now, leaseUntil: new Date(now.getTime() + 45000), finishedAt: null, statusCode: null };
    await createPrismaAriveTransportStore().transaction(tx => tx.createRequest(request));
    expect(mock.lock).toHaveBeenCalledTimes(2); // advisory lock, then atomic cleanup and insert
    const [parts, ...parameters] = mock.lock.mock.calls[1];
    const sql = parts.join('?');
    expect(sql).toContain('WHERE "connectionId"=? AND "startedAt"<? AND "leaseUntil"<?');
    expect(sql).toContain('ORDER BY "startedAt" LIMIT ?');
    expect(sql).toContain('DELETE FROM "AriveTransportRequest" r USING expired WHERE r.id=expired.id');
    expect(sql).toContain('INSERT INTO "AriveTransportRequest"');
    expect(parameters).toEqual(['company', cutoff, now, 1000, request.id, 'company', request.keyFingerprint, 'GET', now, request.leaseUntil, null, null]);
  });
  it('finishes only the exact active reservation atomically without a global transaction or removing budget history', async () => {
    const finishedAt = new Date('2026-11-12T19:00:30Z');
    const rows = [
      { id: 'request-one', connectionId: 'company', finishedAt: null as Date | null, statusCode: null as number | null },
      { id: 'request-two', connectionId: 'company', finishedAt: null as Date | null, statusCode: null as number | null },
      { id: 'other-connection', connectionId: 'other', finishedAt: null as Date | null, statusCode: null as number | null },
    ];
    mock.finish.mockImplementation(async ({ where, data }) => {
      const row = rows.find(item => item.id === where.id && item.connectionId === where.connectionId && item.finishedAt === where.finishedAt);
      if (row) Object.assign(row, data);
      return { count: row ? 1 : 0 };
    });
    const store = createPrismaAriveTransportStore();
    await store.finishRequest('request-one', finishedAt, 200);
    await store.finishRequest('request-one', new Date(finishedAt.getTime() + 1000), 500);
    await store.finishRequest('other-connection', finishedAt, 200);
    expect(mock.finish.mock.calls[0][0]).toEqual({ where: { id: 'request-one', connectionId: 'company', finishedAt: null }, data: { finishedAt, statusCode: 200 } });
    expect(rows).toHaveLength(3); expect(rows[0]).toMatchObject({ finishedAt, statusCode: 200 });
    expect(rows[1].finishedAt).toBeNull(); expect(rows[2].finishedAt).toBeNull();
    expect(mock.transaction).not.toHaveBeenCalled(); expect(mock.lock).not.toHaveBeenCalled();
    expect(mock.create).not.toHaveBeenCalled(); expect(mock.remove).not.toHaveBeenCalled(); expect(mock.upsert).not.toHaveBeenCalled();
  });
});

describe('operator-authorized capacity persistence', () => {
  it('records the actor and current key without asserting provider confirmation or resetting existing limits', async () => {
    const now = new Date('2026-11-12T20:00:00Z');
    const result = await configureAriveOperatorBudget({ requestsPerMinute: 120, enabled: true, authorizedById: 'admin-test' }, { now: () => now });
    expect(result).toEqual({ enabled: true, allowance: 120, windowSeconds: 60, deploymentActive: true, allowanceSource: 'OPERATOR_AUTHORIZED' });
    const update = mock.upsert.mock.calls[0][0].update;
    expect(update).toEqual({ enabled: true, allowanceSource: 'OPERATOR_AUTHORIZED', operatorRequestLimit: 120,
      operatorAuthorizedAt: now, operatorAuthorizedById: 'admin-test', quotaKeyFingerprint: ariveTransportFingerprint(credentials, secret, 'key'), quotaConfirmedAt: new Date('2026-01-01') });
    for (const untouched of ['providerRequestLimit', 'providerWindowSeconds', 'cooldownUntil', 'encryptedAccessToken']) expect(update).not.toHaveProperty(untouched);
    expect(mock.lock.mock.calls[0][1]).toBe('arive-transport:company');
    expect(mock.remove).not.toHaveBeenCalled(); expect(mock.session).not.toHaveBeenCalled(); expect(mock.create).not.toHaveBeenCalled();
  });
  it.each(['disabled', 'key rotation'])('invalidates cached authentication on %s while preserving cooldown and request history', async scenario => {
    if (scenario === 'key rotation') {
      const prior = await mock.runtime(); mock.runtime.mockResolvedValue({ ...prior, quotaKeyFingerprint: 'old-key' });
    }
    await configureAriveOperatorBudget({ requestsPerMinute: 120, enabled: scenario !== 'disabled', authorizedById: 'admin-test' });
    const update = mock.upsert.mock.calls[0][0].update;
    expect(update).toMatchObject({ encryptedAccessToken: null, accessTokenExpiresAt: null, credentialFingerprint: null, refreshLeaseToken: null, refreshLeaseUntil: null });
    expect(update).not.toHaveProperty('cooldownUntil'); expect(mock.remove).not.toHaveBeenCalled();
  });
  it.each([
    { requestsPerMinute: 9, enabled: true, authorizedById: 'admin-test' },
    { requestsPerMinute: 601, enabled: true, authorizedById: 'admin-test' },
    { requestsPerMinute: 120, enabled: true, authorizedById: '' },
    { requestsPerMinute: 120, enabled: true, authorizedById: 'invalid actor' },
    { requestsPerMinute: 120, enabled: 'true' as unknown as boolean, authorizedById: 'admin-test' },
  ])('rejects invalid capacity or actor before database access: %j', async input => {
    await expect(configureAriveOperatorBudget(input)).rejects.toThrow();
    expect(mock.config).not.toHaveBeenCalled(); expect(mock.transaction).not.toHaveBeenCalled(); expect(mock.upsert).not.toHaveBeenCalled();
  });
  it('allows an authorized operator budget without a provider confirmation and rejects key rotation', async () => {
    const prior = await mock.runtime();
    const runtime = { ...prior, allowanceSource: 'OPERATOR_AUTHORIZED', operatorRequestLimit: 120,
      operatorAuthorizedAt: new Date('2026-01-01'), operatorAuthorizedById: 'admin-test', quotaConfirmedAt: null };
    mock.runtime.mockResolvedValue(runtime);
    expect(await isAriveBudgetReady()).toEqual({ ready: true, reason: null });
    mock.runtime.mockResolvedValue({ ...runtime, quotaKeyFingerprint: 'another-key' });
    expect(await isAriveBudgetReady()).toMatchObject({ ready: false, reason: expect.stringContaining('current API key') });
    expect(mock.session).not.toHaveBeenCalled();
  });
  it.each([true, false])('reports operator capacity truthfully with deployment enabled: %s', async active => {
    vi.stubEnv('ARIVE_SHARED_TRANSPORT_ENABLED', String(active));
    const prior = await mock.runtime();
    mock.runtime.mockResolvedValue({ ...prior, allowanceSource: 'OPERATOR_AUTHORIZED', operatorRequestLimit: 120,
      operatorAuthorizedAt: new Date('2026-01-01'), operatorAuthorizedById: 'admin-test', quotaConfirmedAt: null });
    const result = await getAriveTransportMetrics();
    expect(result).toMatchObject({ deploymentActive: active, ready: active, allowanceSource: 'OPERATOR_AUTHORIZED',
      providerRequestLimit: null, operatorRequestLimit: 120, allowance: 120, windowSeconds: 60, used: active ? 10 : null, remaining: active ? 110 : null });
    for (const hidden of ['quotaConfirmedAt', 'quotaKeyFingerprint', 'operatorAuthorizedById', 'encryptedAccessToken', 'credentialFingerprint']) expect(result).not.toHaveProperty(hidden);
    expect(JSON.stringify(result)).not.toContain('synthetic'); expect(mock.session).not.toHaveBeenCalled();
    if (!active) { expect(mock.config).not.toHaveBeenCalled(); expect(mock.aggregate).not.toHaveBeenCalled(); }
  });
  it('fails safely when pre-activation migration or saved controls are unavailable', async () => {
    vi.stubEnv('ARIVE_SHARED_TRANSPORT_ENABLED', 'false'); mock.runtime.mockRejectedValue(new Error('sensitive database detail'));
    expect(await getAriveTransportMetrics()).toMatchObject({ ready: false, allowanceSource: null, operatorRequestLimit: null, reason: 'Saved Arive request controls are unavailable.' });
    expect(mock.config).not.toHaveBeenCalled(); expect(mock.session).not.toHaveBeenCalled();
  });
});
