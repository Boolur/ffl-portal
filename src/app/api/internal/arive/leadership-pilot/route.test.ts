import { afterEach, describe, expect, it, vi } from 'vitest';
const { worker, fastScan, webhooks } = vi.hoisted(() => ({ worker: vi.fn(), fastScan: vi.fn(), webhooks: vi.fn() }));
vi.mock('@/lib/ariveLeadershipPilotWorker', () => ({ runLeadershipPilotCollection: worker }));
vi.mock('@/lib/arivePilotFastScan', () => ({ runPilotFastScan: fastScan }));
vi.mock('@/lib/arivePilotWebhooks', () => ({ coordinatePilotWebhooks: webhooks }));
const compact = vi.hoisted(() => vi.fn());
vi.mock('@/lib/arivePilotLogCompaction', () => ({ compactPilotRequestLogs: compact }));
import { GET } from './route';

const url = 'https://example.test/api/internal/arive/leadership-pilot';
const tick = () => GET(new Request(url, { headers: { authorization: 'Bearer fixture-scheduler' } }));
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });
describe('leadership collection route', () => {
  it.each(['', 'Bearer invalid'])('refuses a request without the scheduled credential', async authorization => {
    vi.stubEnv('CRON_SECRET', 'fixture-scheduler');
    const response = await GET(new Request(url, { headers: { authorization } }));
    expect(response.status).toBe(401);
    for (const job of [worker, fastScan, webhooks, compact]) expect(job).not.toHaveBeenCalled();
  });
  it('never runs any jobs outside production', async () => {
    vi.stubEnv('CRON_SECRET', 'fixture-scheduler'); vi.stubEnv('VERCEL_ENV', 'preview');
    expect(await (await tick()).json()).toEqual({ skipped: true });
    for (const job of [worker, fastScan, webhooks, compact]) expect(job).not.toHaveBeenCalled();
  });
  it('runs collection on an authenticated production tick', async () => {
    vi.stubEnv('CRON_SECRET', 'fixture-scheduler'); vi.stubEnv('VERCEL_ENV', 'production');
    worker.mockResolvedValue({ verified: 1 });
    fastScan.mockResolvedValue({ internal: 1 });
    webhooks.mockResolvedValue({ internal: 2 });
    const response = await tick();
    expect(await response.json()).toEqual({ verified: 1 });
    for (const job of [worker, fastScan, webhooks, compact]) expect(job).toHaveBeenCalledOnce();
    expect(fastScan).toHaveBeenCalledWith({ deadlineMs: worker.mock.calls[0][0].deadlineMs });
    expect(worker.mock.calls[0][0].deadlineMs).toBeGreaterThan(Date.now());
    expect(webhooks).toHaveBeenCalledWith();
  });
  it('isolates failed side jobs from the main result and from each other', async () => {
    vi.stubEnv('CRON_SECRET', 'fixture-scheduler'); vi.stubEnv('VERCEL_ENV', 'production');
    worker.mockResolvedValue({ verified: 2 });
    fastScan.mockImplementation(() => { throw new Error('internal'); });
    webhooks.mockRejectedValue(new Error('provider failure'));
    const response = await tick();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ verified: 2 });
    for (const job of [worker, fastScan, webhooks]) expect(job).toHaveBeenCalledOnce();
  });
  it('keeps collecting after a failed cleanup and logs no sensitive error data', async () => {
    vi.stubEnv('CRON_SECRET', 'fixture-scheduler'); vi.stubEnv('VERCEL_ENV', 'production');
    worker.mockResolvedValue({ verified: 3 });
    compact.mockRejectedValue(new Error('sensitive private data'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await (await tick()).json()).toEqual({ verified: 3 });
      expect(warn.mock.calls).toEqual([['Pilot request log maintenance deferred to next tick.']]);
      expect(fastScan).toHaveBeenCalledOnce();
      expect(webhooks).toHaveBeenCalledOnce();
    } finally { warn.mockRestore(); }
  });
  it('still runs the independent jobs when collection fails and returns a generic error', async () => {
    vi.stubEnv('CRON_SECRET', 'fixture-scheduler'); vi.stubEnv('VERCEL_ENV', 'production');
    worker.mockRejectedValue(new Error('sensitive provider response'));
    const response = await tick();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Pilot collection could not run.' });
    for (const job of [worker, fastScan, webhooks]) expect(job).toHaveBeenCalledOnce();
  });
});
