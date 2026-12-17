import { NextRequest, NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(), token: vi.fn(), fetch: vi.fn(), users: vi.fn(), aliases: vi.fn(),
}));
vi.mock('@/lib/mediaAuth', () => ({ authorizeMedia: mocks.authorize }));
vi.mock('@/lib/email', () => ({ getAccessToken: mocks.token }));
vi.mock('../../../../lib/prisma', () => ({ prisma: { user: { findMany: mocks.users } } }));
vi.mock('../../../../lib/teamProfiles', () => ({ verifiedTeamAliases: mocks.aliases }));

const get = (query = '') => GET(new NextRequest('https://portal.test/api/media/groups' + query));
const uuid = (i: number) => '11111111-0000-4000-8000-' + String(i).padStart(12, '0');
const graph = 'https://graph.microsoft.com/v1.0/groups';
const list = {
  id: uuid(1), mail: 'example@bisuhomeloans.com', displayName: 'Example', groupTypes: [],
  mailEnabled: true, securityEnabled: false, visibility: null,
};
const query = '?id=' + list.id;
const page = (value: unknown[], next?: string) => Response.json({ value, '@odata.nextLink': next });
const user = (id: number, mail: string | null, type = 'user') =>
  ({ id: uuid(id), mail, '@odata.type': '#microsoft.graph.' + type });
const staff = (id: string, domain = 'bisuhomeloans.com') => ({
  id, email: id + '@' + domain, name: 'Alpha Person', role: 'LOAN_OFFICER', roles: [],
  active: true, emailNotificationsEnabled: true,
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', mocks.fetch);
  mocks.authorize.mockResolvedValue({ editor: true, id: 'editor' });
  mocks.token.mockResolvedValue('fake-token');
  mocks.users.mockResolvedValue([]);
  mocks.aliases.mockResolvedValue(new Map());
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('Microsoft distribution lists', () => {
  it('authorizes both paths before requesting Graph or accessing staff', async () => {
    mocks.authorize.mockResolvedValueOnce(NextResponse.json({}, { status: 401 }))
      .mockResolvedValueOnce({ editor: false });
    expect((await get()).status).toBe(401);
    expect((await get(query)).status).toBe(403);
    for (const invalid of ['?id=', '?id=bad', '?id=../users', query + '&id=' + uuid(2)]) {
      expect((await get(invalid)).status).toBe(400);
    }
    expect(mocks.token).not.toHaveBeenCalled();
    expect(mocks.users).not.toHaveBeenCalled();
  });

  it('lists only ordinary BISU distribution lists across pages and rechecks the list on expansion', async () => {
    const second = graph + '?$skiptoken=more';
    mocks.fetch.mockResolvedValueOnce(page([list], second)).mockResolvedValueOnce(page([
      { ...list, id: uuid(2), displayName: 'Alpha', visibility: 'Public' },
      { ...list, id: uuid(3), groupTypes: ['Unified'] },
      { ...list, id: uuid(4), mailEnabled: false },
      { ...list, id: uuid(5), securityEnabled: true },
      { ...list, id: uuid(6), mail: 'example@other.test' },
      { ...list, id: uuid(7), visibility: 'HiddenMembership' },
      { ...list, id: uuid(8), groupTypes: ['DynamicMembership'] },
    ]));
    const result = await get();
    expect(result.headers.get('cache-control')).toBe('private, no-store');
    expect(await result.json()).toEqual({
      groups: [{ id: uuid(2), name: 'Alpha' }, { id: list.id, name: list.displayName }],
    });
    expect(mocks.fetch).toHaveBeenNthCalledWith(2, second, expect.objectContaining({
      cache: 'no-store', redirect: 'error', headers: expect.objectContaining({ Authorization: 'Bearer fake-token' }),
    }));
    mocks.fetch.mockResolvedValueOnce(page([{ ...list, securityEnabled: true }]));
    expect((await get(query)).status).toBe(404);
    expect(mocks.fetch).toHaveBeenCalledTimes(3);
    expect(mocks.users).not.toHaveBeenCalled();
  });

  it('returns only eligible staff IDs including portal-only staff and verified aliases, once each', async () => {
    const legacy = staff('legacy', 'federalfirstlending.com');
    mocks.users.mockResolvedValue([staff('one'), { ...staff('two'), emailNotificationsEnabled: false },
      legacy, staff('unverified', 'federalfirstlending.com'), { ...staff('former'), active: false },
      staff('noreply'), staff('ambiguous'), staff('ambiguous', 'federalfirstlending.com')]);
    mocks.aliases.mockResolvedValue(new Map([[legacy.email, 'legacy@bisuhomeloans.com']]));
    const path = graph + '/' + list.id + '/transitiveMembers';
    mocks.fetch.mockResolvedValueOnce(page([list])).mockResolvedValueOnce(page([
      user(1, 'ONE@bisuhomeloans.com'), user(2, 'two@bisuhomeloans.com'),
      user(3, 'nested@bisuhomeloans.com', 'group'), user(4, 'legacy@bisuhomeloans.com'),
    ], path + '?$skiptoken=more')).mockResolvedValueOnce(page([
      user(1, 'ONE@bisuhomeloans.com'), user(5, 'unverified@bisuhomeloans.com'),
      user(6, 'former@bisuhomeloans.com'), user(7, 'noreply@bisuhomeloans.com'),
      user(8, 'ambiguous@bisuhomeloans.com'), user(9, null), user(10, 'one@bisuhomeloans.com', 'orgContact'),
      user(11, 'one@other.test'),
    ]));
    const result = await get(query);
    expect(await result.json()).toEqual({ people: ['legacy', 'one', 'two'], unmatched: 7 });
    expect(result.headers.get('cache-control')).toBe('private, no-store');
    expect(mocks.fetch.mock.calls[1][0]).toContain(path + '?');
    expect(mocks.users).toHaveBeenCalledWith(expect.objectContaining({ where: { active: true } }));
  });

  it.each([401, 403])('refreshes a rejected app token once after a %i and revalidates the list', async status => {
    mocks.token.mockResolvedValueOnce('old').mockResolvedValueOnce('fresh');
    mocks.fetch.mockResolvedValueOnce(page([list])).mockResolvedValueOnce(new Response(null, { status }))
      .mockResolvedValueOnce(page([list])).mockResolvedValueOnce(page([]));
    expect(await (await get(query)).json()).toEqual({ people: [], unmatched: 0 });
    expect(mocks.token).toHaveBeenNthCalledWith(2, 'old');
    expect(mocks.fetch.mock.calls.map(call => call[1].headers.Authorization))
      .toEqual(['Bearer old', 'Bearer old', 'Bearer fresh', 'Bearer fresh']);
    expect(mocks.fetch.mock.calls[2][0]).toEqual(mocks.fetch.mock.calls[0][0]);
  });

  it('refuses unsafe or circular continuations and never exposes partial data or provider details', async () => {
    for (const unsafe of ['https://example.org/v1.0/groups', graph + '/other', 'http://graph.microsoft.com/v1.0/groups']) {
      mocks.fetch.mockResolvedValueOnce(page([list], unsafe));
      expect((await get()).status).toBe(503);
    }
    expect(mocks.fetch).toHaveBeenCalledTimes(3);
    const next = graph + '?$skiptoken=repeat';
    mocks.fetch.mockResolvedValueOnce(page([list], next)).mockResolvedValueOnce(page([list], next));
    expect((await get()).status).toBe(503);
    expect(mocks.fetch).toHaveBeenCalledTimes(5);
    mocks.token.mockClear();
    mocks.fetch.mockResolvedValueOnce(page([list])).mockResolvedValueOnce(new Response('private', { status: 403 }))
      .mockResolvedValueOnce(new Response('private', { status: 403 }));
    const denied = await get(query);
    expect(mocks.token).toHaveBeenCalledTimes(2);
    expect(denied.status).toBe(503);
    expect(await denied.text()).not.toMatch(/private|token|Example/);
    expect(mocks.users).not.toHaveBeenCalled();
  });
});
