import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JWT } from 'next-auth/jwt';

const mocks = vi.hoisted(() => ({ findUser: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: mocks.findUser } } }));
vi.mock('@/lib/loginAudit', async () => import('./loginAudit'));
vi.mock('@/lib/requestContext', async () => import('./requestContext'));
import { authOptions } from './auth';
import { CURRENT_SESSION_GENERATION, decodePortalSession } from './sessionGeneration';

const jwtCallback = authOptions.callbacks!.jwt!;
type CallbackInput = Parameters<typeof jwtCallback>[0];
const runCallback = (input: Partial<CallbackInput>) => jwtCallback(input as CallbackInput);

describe('session reset during authentication', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findUser.mockResolvedValue({ role: 'LOAN_OFFICER', roles: ['LOAN_OFFICER'], name: 'Viewer', active: true });
  });

  it('uses the generation decoder for server sessions and the session endpoint', () => {
    expect(authOptions.jwt?.decode).toBe(decodePortalSession);
  });

  it('issues the current generation after a successful sign-in', async () => {
    const token = await runCallback({ token: {}, user: { id: 'viewer', name: 'Viewer' }, trigger: 'signIn' });
    expect(token.id).toBe('viewer');
    expect(token.sessionGeneration).toBe(CURRENT_SESSION_GENERATION);
    expect(mocks.findUser).not.toHaveBeenCalled();
  });

  it('keeps new sessions valid when refreshed', async () => {
    const token: JWT = { id: 'viewer', role: 'LOAN_OFFICER', sessionGeneration: CURRENT_SESSION_GENERATION, dbSyncedAt: Date.now() };
    expect((await runCallback({ token })).sessionGeneration).toBe(CURRENT_SESSION_GENERATION);
  });

  it('keeps Media sessions restricted and supports switching only to assigned roles', async () => {
    const user = { role: 'MEDIA', roles: ['MEDIA'], name: 'Editor', active: true };
    mocks.findUser.mockResolvedValue(user);
    const token = await runCallback({ token: {}, user: { id: 'editor', ...user }, trigger: 'signIn' });
    expect(token.activeRole).toBe('MEDIA');
    const switchTo = (activeRole: string) => runCallback({
      token, trigger: 'update', session: { activeRole, roles: ['ADMIN_III'] },
    });
    expect((await switchTo('ADMIN_III')).activeRole).toBe('MEDIA');
    mocks.findUser.mockResolvedValue({ ...user, roles: ['MEDIA', 'LOAN_OFFICER'] });
    await switchTo('MEDIA');
    expect((await switchTo('LOAN_OFFICER')).activeRole).toBe('LOAN_OFFICER');
    expect((await switchTo('MEDIA')).activeRole).toBe('MEDIA');
  });

  it('does not reclassify a deactivated editor as a loan officer', async () => {
    mocks.findUser.mockResolvedValue({ active: false });
    const token = await runCallback({ token: { id: 'editor', role: 'MEDIA', roles: ['MEDIA'] } });
    const sessionCallback = authOptions.callbacks!.session!;
    const session = await sessionCallback({ token, session: { user: {} } } as Parameters<typeof sessionCallback>[0]);
    expect(session.user).toMatchObject({ id: undefined, roles: [], role: undefined });
  });

  it('cannot upgrade an old session through client-supplied session updates', async () => {
    const token: JWT = { id: 'viewer', role: 'LOAN_OFFICER', dbSyncedAt: Date.now() };
    const updated = await runCallback({ token, trigger: 'update', session: { activeRole: 'LOAN_OFFICER', sessionGeneration: CURRENT_SESSION_GENERATION } });
    expect(updated.sessionGeneration).toBeUndefined();
  });
});
