import { afterEach, describe, expect, it, vi } from 'vitest';

const query = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('./arivePilotDatabase', () => ({ pilotQuery: () => query }));
vi.mock('./prisma', () => ({ prisma: {} }));
import { compactPilotRequestLogs } from './arivePilotLogCompaction';

describe('scheduled Pilot log maintenance', () => {
  afterEach(() => query.mockReset());
  it.each([0, 1, 3999])('stops after a partial or disabled batch of %i', async moved => {
    query.mockResolvedValue([{ moved }]);
    await compactPilotRequestLogs();
    expect(query).toHaveBeenCalledOnce();
    expect(query.mock.calls[0][0].join('')).toMatch(/bisu_pilot_private\.compact_requests\(\)/);
  });
  it('bounds catch-up to two standalone batches', async () => {
    query.mockResolvedValue([{ moved: 4000 }]);
    await compactPilotRequestLogs();
    expect(query).toHaveBeenCalledTimes(2);
  });
  it('leaves a failed batch for the next cron without immediate retries', async () => {
    query.mockRejectedValue(new Error('deferred'));
    await expect(compactPilotRequestLogs()).rejects.toThrow('deferred');
    expect(query).toHaveBeenCalledOnce();
  });
});
