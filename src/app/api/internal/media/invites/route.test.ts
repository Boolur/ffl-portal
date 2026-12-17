import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const drain = vi.hoisted(() => vi.fn());
vi.mock('@/lib/mediaInvites', () => ({ drainMediaInvites: drain }));
const request = (authorization: string) => GET(new Request('https://example.test/api/internal/media/invites', {
  headers: { authorization },
}));

afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });
describe('invitation cron', () => {
  it.each([['', 'Bearer undefined'], ['abc', 'Bearer xyz'], ['abc', '']])('requires a configured bearer credential', async (secret, header) => {
    vi.stubEnv('CRON_SECRET', secret);
    expect((await request(header)).status).toBe(401);
    expect(drain).not.toHaveBeenCalled();
  });

  it('reports counts and keeps provider errors out of the response', async () => {
    vi.stubEnv('CRON_SECRET', 'abc');
    drain.mockResolvedValueOnce({ sent: 2 }).mockRejectedValueOnce(new Error('Sensitive mailbox'));
    expect(await (await request('Bearer abc')).json()).toEqual({ sent: 2 });
    const failure = await request('Bearer abc');
    expect(failure.status).toBe(503);
    expect(await failure.text()).not.toContain('Sensitive');
  });
});
