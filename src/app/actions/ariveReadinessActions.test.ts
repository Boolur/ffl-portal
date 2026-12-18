import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAriveReadiness } from './ariveReadinessActions';

const h = vi.hoisted(() => ({
  session: vi.fn(), transaction: vi.fn(), user: vi.fn(), clock: vi.fn(), execute: vi.fn(), read: vi.fn(),
}));
vi.mock('next-auth', () => ({ getServerSession: h.session }));
vi.mock('next/cache', () => ({ unstable_noStore: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/adminTiers', async () => import('../../lib/adminTiers'));
vi.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: h.user }, $transaction: h.transaction } }));
vi.mock('@/lib/ariveReadiness', () => ({ readAriveReadiness: h.read, validReadinessQuery: () => true }));

const actor = { role: 'LOAN_OFFICER', roles: ['ADMIN_III'], active: true };
const now = new Date();
const denied = { success: false, denied: true };
describe('readiness action', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('VERCEL_ENV', 'production');
    h.session.mockResolvedValue({ user: { id: 'admin', activeRole: 'ADMIN_III' } });
    h.user.mockResolvedValue(actor);
    h.clock.mockResolvedValue([{ now }]);
    h.transaction.mockImplementation(cb => cb({ user: { findUnique: h.user }, $executeRaw: h.execute, $queryRaw: h.clock }));
    h.read.mockResolvedValue({ scope: 3 });
  });
  afterEach(() => vi.unstubAllEnvs());
  it.each(['LOAN_OFFICER', 'PROCESSOR_JR', 'PROCESSOR', 'MANAGER', 'ADMIN_I', 'ADMIN_II'])('rejects active %s before loading any records', async role => {
    h.session.mockResolvedValue({ user: { id: 'admin', activeRole: role, role: 'ADMIN_III' } });
    expect(await getAriveReadiness()).toMatchObject(denied);
    expect(h.transaction).not.toHaveBeenCalled();
  });
  it('rejects signed-out, preview and revoked sessions', async () => {
    h.session.mockResolvedValueOnce(null);
    expect(await getAriveReadiness()).toMatchObject(denied);
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect(await getAriveReadiness()).toMatchObject(denied);
    vi.stubEnv('VERCEL_ENV', 'production');
    h.user.mockResolvedValueOnce({ ...actor, roles: [] });
    expect(await getAriveReadiness()).toMatchObject(denied);
    expect(h.read).not.toHaveBeenCalled();
  });
  it('pins the report to one database time and rejects a revoked account after the read', async () => {
    expect(await getAriveReadiness()).toMatchObject({ success: true, data: { scope: 3 } });
    expect(h.execute.mock.calls[0][0][0]).toBe('SET TRANSACTION READ ONLY');
    expect(h.transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ isolationLevel: 'RepeatableRead' }));
    expect(h.read).toHaveBeenCalledWith(expect.anything(), now, {});
    h.user.mockResolvedValueOnce(actor).mockResolvedValueOnce(null);
    expect(await getAriveReadiness()).toMatchObject(denied);
  });
  it('does not expose raw database errors', async () => {
    h.read.mockRejectedValueOnce(new Error('private error'));
    const result = await getAriveReadiness();
    expect(result).toMatchObject({ success: false, denied: false });
    expect(JSON.stringify(result)).not.toContain('private error');
  });
});
