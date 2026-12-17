import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  beginTeamsSignIn, createTeamsLink, finishTeamsSignIn, MediaTeamsError, organizer, signInSeconds, teamsStatus,
} from './mediaTeams';

const connection = vi.hoisted(() => ({
  findUnique: vi.fn(), upsert: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(),
}));
vi.mock('./prisma', () => ({ prisma: { mediaTeamsConnection: connection } }));

const request = vi.fn();
const authority = 'https://login.microsoftonline.com/mock-tenant/oauth2/v2.0/';
const me = 'https://graph.microsoft.com/v1.0/me';
const callback = 'https://bisuportal.com/api/media/teams/callback';
const scope = 'offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/OnlineMeetings.ReadWrite';
const meeting = {
  subject: 'Team meeting', externalId: 'bisu-media-example',
  startDateTime: '2099-04-11T18:00:00.000Z', endDateTime: '2099-04-11T19:00:00.000Z',
};
const joinWebUrl = 'https://teams.microsoft.com/meet/123456789?p=sample';
const key = 'mock-tenant/mock-client/noreply@bisuhomeloans.com';

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('MS_TENANT_ID', 'mock-tenant');
  vi.stubEnv('MS_CLIENT_ID', 'mock-client');
  vi.stubEnv('MS_CLIENT_SECRET', 'mock-secret');
  vi.stubEnv('NEXTAUTH_SECRET', 'mock-session-key');
  vi.stubGlobal('fetch', request);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function start() {
  const { url, cookie } = beginTeamsSignIn('editor');
  const params = new URLSearchParams({ code: 'sample-code', state: url.searchParams.get('state')! });
  return { url, cookie, params };
}

async function connect() {
  const { url, cookie, params } = start();
  request.mockResolvedValueOnce(Response.json({ access_token: 'mock-access', refresh_token: 'mock-refresh' }))
    .mockResolvedValueOnce(Response.json({ userPrincipalName: organizer.toUpperCase() }));
  expect(await finishTeamsSignIn('editor', cookie, params)).toBe('connected');
  const { encryptedGrant } = connection.upsert.mock.calls[0][0].create;
  connection.findUnique.mockResolvedValue({ encryptedGrant });
  return { url, cookie, encryptedGrant };
}

describe('BISU Teams organizer', () => {
  it.each([['VERCEL_ENV', 'preview'], ['MS_TENANT_ID', 'common'], ['NEXTAUTH_SECRET', '']])(
    'does not start sign-in with invalid %s', async (name, value) => {
      vi.stubEnv(name, value);
      expect(await teamsStatus()).toEqual({ configured: false, connected: false, organizer });
      expect(start).toThrow(MediaTeamsError);
      expect(request).not.toHaveBeenCalled();
    });

  it('rejects mismatched state, duplicate parameters, the wrong portal user and expired or tampered cookies before exchange', async () => {
    vi.useFakeTimers();
    const { cookie, params } = start();
    const finish = (query: URLSearchParams) => finishTeamsSignIn('editor', cookie, query);
    expect(await finishTeamsSignIn('other', cookie, params)).toBe('expired');
    expect(await finish(new URLSearchParams({ state: 'wrong', code: 'sample-code' }))).toBe('expired');
    expect(await finish(new URLSearchParams(params + '&state=wrong'))).toBe('expired');
    expect(await finish(new URLSearchParams(params + '&code=other'))).toBe('denied');
    expect(await finish(new URLSearchParams(params + '&error=access_denied'))).toBe('denied');
    await expect(finishTeamsSignIn('editor', cookie.slice(2), params)).rejects.toThrow();
    vi.advanceTimersByTime(signInSeconds * 1000);
    expect(await finish(params)).toBe('expired');
    expect(request).not.toHaveBeenCalled();
    expect(connection.upsert).not.toHaveBeenCalled();
  });

  it('rejects an editor account even when the profile has the no-reply email alias', async () => {
    const { cookie, params } = start();
    request.mockResolvedValueOnce(Response.json({ access_token: 'mock-access', refresh_token: 'mock-refresh' }))
      .mockResolvedValueOnce(Response.json({ userPrincipalName: 'editor@example.test', mail: organizer }));
    expect(await finishTeamsSignIn('editor', cookie, params)).toBe('account');
    expect(connection.upsert).not.toHaveBeenCalled();
  });

  it('binds the authorization code to the tenant and PKCE challenge and stores only the encrypted organizer grant', async () => {
    const { url, cookie, encryptedGrant } = await connect();
    expect(url.origin + url.pathname).toBe(authority + 'authorize');
    expect(request).toHaveBeenCalledTimes(2);
    const [tokenUrl, options] = request.mock.calls[0];
    expect(tokenUrl).toBe(authority + 'token');
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store' });
    const verifier = options.body.get('code_verifier');
    expect(verifier).toMatch(/^[\w-]{43,128}$/);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'mock-client', response_type: 'code', response_mode: 'query', login_hint: organizer,
      scope, redirect_uri: callback, state: expect.any(String), code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    expect(Object.fromEntries(options.body)).toEqual({
      client_id: 'mock-client', client_secret: 'mock-secret', grant_type: 'authorization_code',
      code_verifier: verifier, code: 'sample-code', redirect_uri: callback, scope,
    });
    expect(request.mock.calls[1][0]).toBe(me + '?$select=userPrincipalName');
    expect(cookie).not.toContain(verifier);
    expect(encryptedGrant).not.toMatch(/mock-access|mock-refresh/);
    const data = { connectedById: 'editor', encryptedGrant };
    expect(connection.upsert).toHaveBeenCalledWith({ where: { id: key }, create: { id: key, ...data }, update: data });
    expect(await teamsStatus()).toEqual({ configured: true, connected: true, organizer });
    vi.stubEnv('NEXTAUTH_SECRET', 'rotated-test-key');
    expect((await teamsStatus()).connected).toBe(false);
    await expect(createTeamsLink(meeting)).rejects.toThrow(/Connect/);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('rotates refresh tokens conditionally and creates or reuses a standalone Teams room without sending calendar requests', async () => {
    const { encryptedGrant } = await connect();
    for (const status of [201, 200]) {
      request.mockReset().mockResolvedValueOnce(Response.json({ access_token: 'new-access', refresh_token: 'new-refresh' }))
        .mockResolvedValueOnce(Response.json({ joinWebUrl }, { status }));
      expect(await createTeamsLink(meeting)).toBe(joinWebUrl);
      expect(request).toHaveBeenCalledTimes(2);
      expect(request.mock.calls[0][0]).toBe(authority + 'token');
      expect(Object.fromEntries(request.mock.calls[0][1].body)).toMatchObject({
        grant_type: 'refresh_token', refresh_token: status === 201 ? 'mock-refresh' : 'new-refresh', scope,
      });
      expect(request).toHaveBeenNthCalledWith(2, me + '/onlineMeetings/createOrGet', expect.objectContaining({
        method: 'POST', body: JSON.stringify(meeting), redirect: 'error', cache: 'no-store',
        headers: expect.objectContaining({ Authorization: 'Bearer new-access' }),
      }));
      expect(connection.updateMany).toHaveBeenCalledOnce();
      const update = connection.updateMany.mock.calls[0][0];
      expect(update.where).toEqual({ id: key, encryptedGrant });
      expect(update.data.encryptedGrant).not.toMatch(/new-refresh|new-access/);
      connection.findUnique.mockResolvedValue(update.data);
    }
  });

  it.each(['invalid_grant', 'interaction_required'])('invalidates only the grant used for %s', async error => {
    const { encryptedGrant } = await connect();
    request.mockReset().mockResolvedValueOnce(Response.json({ error }, { status: 400 }));
    await expect(createTeamsLink(meeting)).rejects.toThrow(/Connect/);
    expect(connection.deleteMany).toHaveBeenCalledWith({ where: { id: key, encryptedGrant } });
    expect(request).toHaveBeenCalledOnce();
  });

  it('sanitizes provider and network errors and rejects unexpected join URLs without deleting a valid grant', async () => {
    await connect();
    for (const result of [
      Response.json({ message: 'private details' }, { status: 503 }),
      Response.json({ joinWebUrl: 'https://invalid.test/meet/123' }),
      new Error('private network details'),
    ]) {
      request.mockResolvedValueOnce(Response.json({ access_token: 'mock-access' }));
      if (result instanceof Error) request.mockRejectedValueOnce(result);
      else request.mockResolvedValueOnce(result);
      await expect(createTeamsLink(meeting)).rejects.toThrow('Microsoft could not create the Teams link. Try again or use an existing Teams link.');
    }
    expect(connection.deleteMany).not.toHaveBeenCalled();
  });
});
