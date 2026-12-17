import { UserRole } from '@prisma/client';
import { encode } from 'next-auth/jwt';
import type { NextRequestWithAuth } from 'next-auth/middleware';
import { NextRequest, type NextFetchEvent } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assignableRolesFor, canAccessTasks, canAssignRole, canManageRole } from './lib/adminTiers';
import { getRoleDisplayLabel } from './lib/roleLabels';
import { CURRENT_SESSION_GENERATION } from './lib/sessionGeneration';
import proxy, { config } from './proxy';

const origin = 'https://bisuportal.com';
const secret = 'media-access-test-secret';

async function run(path: string, method = 'GET', activeRole: string | null = 'MEDIA', role = activeRole) {
  const token = activeRole && await encode({
    secret,
    token: { id: 'viewer', role: role!, activeRole, roles: [...new Set([role!, activeRole])], sessionGeneration: CURRENT_SESSION_GENERATION },
  });
  const url = origin + path;
  expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
  const request = new NextRequest(url, { method, headers: token ? { Cookie: '__Secure-next-auth.session-token=' + token } : {} });
  return proxy(request as NextRequestWithAuth, {} as NextFetchEvent);
}

describe('Media role', () => {
  beforeEach(() => {
    vi.stubEnv('NEXTAUTH_URL', origin);
    vi.stubEnv('NEXTAUTH_SECRET', secret);
    vi.stubEnv('BISU_MEDIA_ENABLED', undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('allows admins to assign the new role when enabled', () => {
    expect(getRoleDisplayLabel(UserRole.MEDIA)).toBe('Media');
    expect(assignableRolesFor([UserRole.ADMIN_I])).toContain(UserRole.MEDIA);
    expect(canAssignRole([UserRole.MEDIA], UserRole.ADMIN_I)).toBe(false);
    expect(canAssignRole([UserRole.MANAGER], UserRole.MEDIA)).toBe(false);
    expect(canAccessTasks([UserRole.MEDIA])).toBe(false);
    expect(canAccessTasks([UserRole.MEDIA, UserRole.LOAN_OFFICER])).toBe(true);
  });

  it('hides Media assignments and blocks both API methods during an emergency stop', async () => {
    vi.stubEnv('BISU_MEDIA_ENABLED', 'false');
    expect(assignableRolesFor([UserRole.ADMIN_III])).not.toContain(UserRole.MEDIA);
    expect(canAssignRole([UserRole.ADMIN_III], UserRole.MEDIA)).toBe(false);
    expect(canManageRole([UserRole.ADMIN_III], UserRole.MEDIA)).toBe(true);
    expect((await run('/api/media'))?.status).toBe(403);
    expect((await run('/api/media', 'POST', 'ADMIN_III'))?.status).toBe(403);
  });

  it('allows the dashboard and routes media actions to the handler only', async () => {
    expect(await run('/')).toBeUndefined();
    expect(await run('/api/media?cover=example&v=1')).toBeUndefined();
    expect(await run('/api/media', 'POST')).toBeUndefined();
    expect((await run('/api/media', 'DELETE'))?.status).toBe(403);
    expect((await run('/api/media/private'))?.status).toBe(307);
    expect((await run('/', 'POST'))?.status).toBe(307);
  });

  it.each(['/tasks', '/tasks/123', '/pipeline', '/leads', '/admin/leads', '/admin/leads/all',
    '/payroll', '/resources', '/lenders', '/admin/users',
    '/admin/support', '/admin/users/onboarding/example.case', '/leaderboard', '/api/portal/revisions', '/api/processing-submission/request'])(
    'denies %s before broader role fallbacks', async path => {
      expect((await run(path))?.status).toBe(307);
      expect((await run(path, 'GET', 'MEDIA', 'ADMIN_III'))?.status).toBe(307);
    }
  );

  it.each(['/auth/reset', '/auth/invite/example', '/login'])('keeps %s public without allowing editor actions', async path => {
    expect((await run(path, 'POST', null))?.status).toBe(200);
    expect((await run(path, 'POST'))?.status).toBe(403);
  });

  it.each(['LOAN_OFFICER', 'LOA', 'MANAGER', 'PROCESSOR_JR', 'PROCESSOR_SR', 'PROCESSING_MANAGER', 'DISCLOSURE_SPECIALIST', 'ADMIN_I', 'ADMIN_II', 'ADMIN_III'])(
    'lets active %s reach handler-level checks and RSVP', async role => {
      expect(await run('/api/media', 'GET', role)).toBeUndefined();
      expect(await run('/api/media', 'POST', role)).toBeUndefined();
    }
  );

  it.each([null, 'ONBOARDING', 'VA', 'QC', 'UNKNOWN'])('rejects access as %s', async role => {
    expect((await run('/api/media', 'GET', role))?.status).toBe(403);
    expect((await run('/api/media', 'POST', role))?.status).toBe(403);
  });
});
