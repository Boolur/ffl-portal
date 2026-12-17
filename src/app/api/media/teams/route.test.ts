import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from './route';
import { GET as callback } from './callback/route';

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(), find: vi.fn(), start: vi.fn(), finish: vi.fn(), status: vi.fn(),
}));
vi.mock('@/lib/mediaAuth', () => ({ authorizeMedia: mocks.authorize }));
vi.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: mocks.find } } }));
vi.mock('@/lib/adminTiers', () => ({ isAdminIII: (role: string) => role === 'ADMIN_III' }));
vi.mock('../../../../lib/mediaTeams', () => ({
  beginTeamsSignIn: mocks.start, finishTeamsSignIn: mocks.finish, teamsStatus: mocks.status,
  portalOrigin: 'https://bisuportal.com', organizer: 'noreply@example.com', signInSeconds: 600,
}));

const origin = 'https://bisuportal.com';
const path = origin + '/api/media/teams';
const start = (from = origin) => POST(new NextRequest(path, { method: 'POST', headers: { origin: from } }));
const finish = (cookie = '__Host-bisu-teams-setup=opaque') => callback(new NextRequest(
  path + '/callback?code=private-code&state=private-state', { headers: { cookie } },
));
const admin = { active: true, role: 'LOAN_OFFICER', roles: ['ADMIN_III', 'MEDIA'] };
const status = { configured: true, connected: false, organizer: 'noreply@example.com' };

describe('Teams organizer connection', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.authorize.mockResolvedValue({ id: 'editor', editor: true });
    mocks.find.mockResolvedValue(admin);
    mocks.status.mockResolvedValue(status);
    mocks.start.mockReturnValue({ url: new URL('https://login.microsoftonline.com/example'), cookie: 'opaque' });
    mocks.finish.mockResolvedValue('connected');
  });

  it('requires an authenticated active editor even for status', async () => {
    mocks.authorize.mockResolvedValueOnce(new NextResponse(null, { status: 401 }));
    expect((await GET(new NextRequest(path))).status).toBe(401);
    mocks.authorize.mockResolvedValueOnce({ id: 'staff', editor: false });
    expect((await GET(new NextRequest(path))).status).toBe(403);
    mocks.find.mockResolvedValueOnce({ ...admin, active: false });
    expect((await GET(new NextRequest(path))).status).toBe(403);
    expect(mocks.status).not.toHaveBeenCalled();
  });

  it('lets Media see readiness but reserves connection for Admin III', async () => {
    mocks.find.mockResolvedValue({ ...admin, roles: ['MEDIA', 'ADMIN_II'] });
    const response = await GET(new NextRequest(path));
    expect(await response.json()).toEqual({ ...status, canConnect: false });
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect((await start()).status).toBe(403);
    await finish();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.finish).not.toHaveBeenCalled();
  });

  it('starts a same-origin flow with a short-lived secure cookie and a GET redirect', async () => {
    expect((await start('https://another.example')).status).toBe(403);
    expect(mocks.start).not.toHaveBeenCalled();
    const result = await start();
    expect(mocks.start).toHaveBeenCalledWith('editor');
    expect(result.status).toBe(303);
    expect(result.headers.get('location')).toBe('https://login.microsoftonline.com/example');
    expect(result.cookies.get('__Host-bisu-teams-setup')).toMatchObject({
      httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 600,
    });
  });

  it('clears state and never redirects to a supplied URL or echoes a code', async () => {
    const result = await finish();
    expect(mocks.finish).toHaveBeenCalledWith('editor', 'opaque', expect.any(URLSearchParams));
    expect(result.headers.get('location')).toBe(path + '?result=connected');
    expect(result.headers.get('referrer-policy')).toBe('no-referrer');
    expect(result.cookies.get('__Host-bisu-teams-setup')?.maxAge).toBe(0);
    expect((await finish('')).headers.get('location')).toBe(path + '?result=expired');
    expect(mocks.finish).toHaveBeenCalledTimes(1);
    mocks.finish.mockRejectedValueOnce(new Error('private-code'));
    expect((await finish()).headers.get('location')).toBe(path + '?result=failed');
  });

  it('reports success only for an active saved connection and displays no submitted parameters', async () => {
    const result = (label: string) => GET(new NextRequest(path + '?result=' + label)).then(r => r.text());
    expect(await result('connected')).not.toContain('Microsoft Teams connected');
    mocks.status.mockResolvedValue({ ...status, connected: true });
    expect(await result('connected')).toContain('Microsoft Teams connected');
    expect(await result('untrusted')).not.toContain('untrusted');
  });
});
