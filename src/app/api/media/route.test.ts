import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const db = vi.hoisted(() => ({
  token: vi.fn(),
  user: { findUnique: vi.fn() },
  mediaPost: {
    findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), createMany: vi.fn(),
    updateMany: vi.fn(), deleteMany: vi.fn(),
  },
  mediaRsvp: { upsert: vi.fn(), deleteMany: vi.fn(), findMany: vi.fn() },
  mediaInvite: { findMany: vi.fn() },
  mediaAsset: { createMany: vi.fn(), deleteMany: vi.fn() },
  mediaUpload: { createMany: vi.fn() },
  queue: vi.fn(), resolve: vi.fn(), prepare: vi.fn(), claim: vi.fn(), remove: vi.fn(), sender: vi.fn(),
  $queryRaw: vi.fn(), $transaction: vi.fn(), teamsLink: vi.fn(), TeamsError: class extends Error {},
}));
vi.mock('next-auth/jwt', async original => ({
  ...await original<typeof import('next-auth/jwt')>(), getToken: db.token,
}));
vi.mock('@/lib/prisma', () => ({ prisma: db }));
vi.mock('@/lib/sessionGeneration', async () => import('../../../lib/sessionGeneration'));
vi.mock('@/lib/media', async () => import('../../../lib/media'));
vi.mock('@/lib/mediaFeed', async () => import('../../../lib/mediaFeed'));
vi.mock('@/lib/mediaFeature', async () => import('../../../lib/mediaFeature'));
vi.mock('@/lib/mediaPilot', async () => import('../../../lib/mediaPilot'));
vi.mock('@/lib/mediaAuth', async () => import('../../../lib/mediaAuth'));
vi.mock('@/lib/mediaAudience', () => ({ resolveMediaAudience: db.resolve, MediaAudienceError: class extends Error {} }));
vi.mock('@/lib/mediaStorage', () => ({
  prepareMediaFiles: db.prepare, claimMediaFiles: db.claim, removeMediaFiles: db.remove, MediaFileError: class extends Error {},
}));
vi.mock('@/lib/mediaInvites', () => ({ queueMediaInvites: db.queue, inviteSenderReady: db.sender }));
vi.mock('@/lib/mediaTeams', () => ({ createTeamsLink: db.teamsLink, MediaTeamsError: db.TeamsError }));
const claim = vi.hoisted(() => vi.fn());
vi.mock('@/lib/mediaReminders', () => ({ claimMediaReminder: claim }));
import { GET, POST } from './route';
import { decodePortalSession } from '../../../lib/sessionGeneration';
import { WELCOME_PANEL_ID } from '../../../lib/media';

const origin = 'https://portal.test';
const endpoint = origin + '/api/media';
const id = 'cf521ac7-ab31-4371-9280-cd67fe44dfef';
const updatedAt = '2026-12-12T18:30:00.000Z';
const input = {
  kind: 'event', title: 'Holiday lunch', category: 'Community', description: 'Join the team.',
  image: '', location: '', email: '', url: '', published: true, featured: false,
  start: '2026-12-23T20:00:00.000Z', end: '2026-12-23T21:00:00.000Z',
};
const post = (payload: unknown, from = origin) => POST(new NextRequest(endpoint, {
  method: 'POST', headers: { origin: from, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
}));
const read = (query = '') => GET(new NextRequest(endpoint + query));

function login(role = 'LOAN_OFFICER', roles = [role, 'ADMIN_III'], overrides = {}) {
  db.token.mockResolvedValue({ id: 'viewer', role: roles[0], activeRole: role });
  db.user.findUnique.mockResolvedValue({ id: 'viewer', email: 'pilot@example.test',
    active: true, role: roles[0], roles, loanOfficerPilotEnabled: true, pilotViewEnabled: true, ...overrides });
}

describe('media API', () => {
  afterEach(() => vi.unstubAllEnvs());

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('BISU_MEDIA_ENABLED', undefined);
    vi.stubEnv('PILOT_VIEW_ENABLED', 'true');
    login();
    db.$transaction.mockImplementation(fn => fn(db));
    db.$queryRaw.mockResolvedValue([{ ...input, id }]);
    db.sender.mockReturnValue(true);
    db.prepare.mockResolvedValue([]);
    db.remove.mockResolvedValue(undefined);
    db.resolve.mockResolvedValue([]);
    db.mediaInvite.findMany.mockResolvedValue([]);
    db.mediaRsvp.findMany.mockResolvedValue([]);
    db.mediaPost.create.mockResolvedValue({ id });
    db.mediaPost.findFirst.mockResolvedValue({ ...input, id, recipientIds: [], assets: [], eventType: 'event' });
    db.mediaPost.findMany.mockResolvedValue([{
      ...input, id, updatedAt: new Date(updatedAt), start: new Date(input.start), end: new Date(input.end),
      imageType: 'image/jpeg', imageUrl: '', assets: [], _count: { responses: 3 },
      responses: [{ userId: 'viewer', reply: 'maybe', user: { name: 'Preview user' } }],
    }]);
  });

  it('keeps the first slide editable, hideable and protected against deletion', async () => {
    const panel = { ...input, kind: 'announcement', title: 'Happy Holidays', start: '', end: '', published: false };
    const save = { action: 'save', id: WELCOME_PANEL_ID, updatedAt, input: panel };
    expect((await post(save)).status).toBe(403);
    login('MEDIA', ['MEDIA']);
    expect((await post({ ...save, action: 'delete' })).status).toBe(400);
    expect((await post({ ...save, input })).status).toBe(400);
    expect(db.mediaPost.deleteMany).not.toHaveBeenCalled();
    db.mediaPost.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    expect((await post(save)).status).toBe(200);
    expect(db.mediaPost.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: WELCOME_PANEL_ID, kind: 'announcement', updatedAt: new Date(updatedAt) },
      data: expect.objectContaining({ title: 'Happy Holidays', published: false }),
    }));
    expect((await post(save)).status).toBe(409);
  });

  it('keeps reads and writes disabled during an emergency stop', async () => {
    vi.stubEnv('BISU_MEDIA_ENABLED', 'false');
    expect((await read()).status).toBe(404);
    expect((await post({ action: 'save', input })).status).toBe(404);
    expect(db.token).not.toHaveBeenCalled();
  });

  it.each([
    'ADMIN', 'ADMIN_I', 'ADMIN_II', 'ADMIN_III', 'MANAGER', 'LOAN_OFFICER', 'LOA',
    'DISCLOSURE_SPECIALIST', 'PROCESSOR_JR', 'PROCESSOR_SR', 'PROCESSING_MANAGER',
  ])('allows %s to read staff media and RSVP with Pilot off, without editing', async role => {
      vi.stubEnv('PILOT_VIEW_ENABLED', 'false');
      login(role, [role], { loanOfficerPilotEnabled: false, pilotViewEnabled: false });
      expect((await read()).status).toBe(200);
      const audience = [{ OR: [{ recipientIds: { isEmpty: true } }, { recipientIds: { has: 'viewer' } }] }];
      expect(db.mediaPost.findMany.mock.calls[0][0]).toMatchObject({
        where: { published: true, AND: audience, OR: [{ kind: { not: 'event' } }, { end: { gt: expect.any(Date) } }] },
        select: {
          recipientIds: false, audience: false, inviteOnPublish: false,
          responses: { where: { userId: 'viewer' }, select: { user: false } },
        },
      });
      db.mediaPost.findFirst.mockResolvedValueOnce({ imageType: 'image/jpeg', imageBytes: Buffer.from([1]) });
      expect((await read('?cover=' + id)).status).toBe(200);
      expect(db.mediaPost.findFirst.mock.calls[0][0].where).toMatchObject({ id, published: true, AND: audience });
      expect((await post({ action: 'rsvp', id, reply: 'maybe' })).status).toBe(200);
      expect(db.mediaRsvp.upsert.mock.calls[0][0].create).toEqual({ postId: id, userId: 'viewer', reply: 'maybe' });
      expect((await post({ action: 'save', input })).status).toBe(403);
      expect((await post({ action: 'delete', id, updatedAt })).status).toBe(403);
      expect(db.mediaPost.create).not.toHaveBeenCalled();
      expect(db.mediaPost.deleteMany).not.toHaveBeenCalled();
    });

  it('allows assigned staff when only the primary role is populated', async () => {
    login('LOAN_OFFICER', ['LOAN_OFFICER'], { roles: [], loanOfficerPilotEnabled: false });
    expect((await read()).status).toBe(200);
  });

  it.each([
    'ONBOARDING', 'QC', 'VA', 'VA_TITLE', 'VA_HOI', 'VA_PAYOFF', 'VA_APPRAISAL', 'UNKNOWN',
  ])('rejects the feed, covers, invitations and RSVP under the %s role', async role => {
    login(role, [role, 'ADMIN_III', 'MEDIA']);
    expect((await read()).status).toBe(403);
    expect((await read('?cover=' + id)).status).toBe(403);
    expect((await read('?invitation=' + id)).status).toBe(404);
    expect((await post({action:'rsvp',id,reply:'going'})).status).toBe(403);
    expect(db.mediaPost.findMany).not.toHaveBeenCalled();
    expect(db.mediaPost.findFirst).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('rechecks assigned roles even after a successful read', async () => {
    const roles = ['LOAN_OFFICER','ADMIN_III'];
    login('ADMIN_III', roles, { pilotViewEnabled: false });
    expect((await read()).status).toBe(200);
    login('LOAN_OFFICER', roles, { loanOfficerPilotEnabled: false });
    expect((await read()).status).toBe(200);
    db.user.findUnique.mockResolvedValue({ active: true, role: 'ADMIN_III', roles: ['ADMIN_III'] });
    expect((await read()).status).toBe(403);
    expect((await read('?invitation=' + id)).status).toBe(404);
    expect((await post({ action: 'rsvp', id, reply: 'going' })).status).toBe(403);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('lets a Media-only account edit without an Arive role or Pilot preference', async () => {
    vi.stubEnv('PILOT_VIEW_ENABLED', 'false');
    login('MEDIA', ['MEDIA'], {email:'editor@example.org', pilotViewEnabled:false, loanOfficerPilotEnabled:false});
    expect((await read()).status).toBe(200);
    expect((await post({action:'save',input})).status).toBe(200);
    expect(db.mediaPost.create).toHaveBeenCalledOnce();
  });

  it('requires a current session, an active account, and a still-assigned role', async () => {
    db.token.mockResolvedValueOnce(null);
    expect((await read()).status).toBe(401);
    expect(db.token).toHaveBeenCalledWith(expect.objectContaining({ decode: decodePortalSession }));
    db.user.findUnique.mockResolvedValueOnce({ active: false, role: 'LOAN_OFFICER', roles: [] });
    expect((await read()).status).toBe(403);
    login('ONBOARDING');
    expect((await read()).status).toBe(403);
    login('MEDIA', ['LOAN_OFFICER']);
    expect((await post({ action: 'save', input })).status).toBe(403);
    expect(db.mediaPost.findMany).not.toHaveBeenCalled();
    expect(db.mediaPost.create).not.toHaveBeenCalled();
  });

  it('limits staff reads to published items and private replies, even for another assigned role', async () => {
    login('MANAGER', ['MEDIA', 'MANAGER']);
    const response = await read();
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(db.mediaPost.findMany.mock.calls[0][0]).toMatchObject({
      where: { published: true }, select: { responses: { where: { userId: 'viewer' }, select: { user: false } } },
    });
    const { items } = await response.json();
    expect(items).toEqual([{ ...input, id, updatedAt, reply: 'maybe', going: 3,
      image: `/api/media?cover=${id}&v=${Date.parse(updatedAt)}` }]);
    expect((await post({ action: 'save', input })).status).toBe(403);
    expect((await post({ action: 'delete', id, updatedAt })).status).toBe(403);
    expect(db.mediaPost.deleteMany).not.toHaveBeenCalled();
  });

  it('uses the same visibility for uploaded images without exposing their data in the feed', async () => {
    db.mediaPost.findFirst.mockResolvedValueOnce({ imageType: 'image/jpeg', imageBytes: Buffer.from([1, 2, 3]) });
    const response = await read('?cover=' + id);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(db.mediaPost.findFirst.mock.calls[0][0].where).toMatchObject({ id, published: true });
    expect((await read('?cover=' + id)).status).toBe(404);
  });

  it('prevents cross-site posts and invalid changes', async () => {
    login('MEDIA');
    expect((await post({ action: 'save', input }, 'https://outside.test')).status).toBe(403);
    expect((await post({ action: 'save', input: { ...input, image: 'javascript:bad' } })).status).toBe(400);
    expect((await post({ action: 'save', input, id })).status).toBe(400);
    expect((await post({ action: 'save', input: { ...input, image: '/api/media?cover=' + id + '&v=123' } })).status).toBe(400);
    expect((await post({ action: 'delete', id })).status).toBe(400);
    expect(db.mediaPost.create).not.toHaveBeenCalled();
    expect(db.mediaPost.updateMany).not.toHaveBeenCalled();
    expect(db.mediaPost.deleteMany).not.toHaveBeenCalled();
  });

  it('allows Media to save, see drafts and names, and protects against stale edits and deletes', async () => {
    login('MEDIA');
    const response = await post({ action: 'save', input: { ...input, published: false, updatedById: 'someone' } });
    expect(response.status).toBe(200);
    expect(db.mediaPost.create.mock.calls[0][0].data).toMatchObject({ published: false, updatedById: 'viewer' });
    expect(db.mediaPost.findMany.mock.calls[0][0].where).toEqual({});
    expect((await response.json()).items[0].responses).toEqual([{ name: 'Preview user', reply: 'maybe' }]);
    db.mediaPost.updateMany.mockResolvedValueOnce({ count: 0 });
    db.mediaPost.deleteMany.mockResolvedValueOnce({ count: 0 });
    expect((await post({ action: 'save', id, updatedAt, input })).status).toBe(409);
    expect(db.mediaPost.updateMany.mock.calls[0][0].where).toEqual({ id, kind: 'event', updatedAt: new Date(updatedAt) });
    expect((await post({ action: 'delete', id, updatedAt })).status).toBe(409);
    expect(db.mediaPost.deleteMany).toHaveBeenCalledWith({ where: { id, updatedAt: new Date(updatedAt) } });
  });

  it('stores uploaded covers once and preserves them on a text edit', async () => {
    login('MEDIA');
    const content = '/9j/' + 'A'.repeat(120);
    const upload = { ...input, image: 'data:image/jpeg;base64,' + content };
    expect((await post({ action: 'save', input: upload })).status).toBe(200);
    const created = db.mediaPost.create.mock.calls[0][0].data;
    expect(created).toMatchObject({ imageUrl: '', imageType: 'image/jpeg' });
    expect(created.imageBytes.toString('base64')).toEqual(content);
    db.mediaPost.updateMany.mockResolvedValue({ count: 1 });
    const edit = { ...input, title: 'Updated', image: '/api/media?cover=' + id + '&v=' + Date.parse(updatedAt) };
    expect((await post({ action: 'save', id, updatedAt, input: edit })).status).toBe(200);
    expect(db.mediaPost.updateMany.mock.calls[0][0].data).not.toHaveProperty('imageBytes');
    expect((await post({ action: 'save', id, updatedAt, input })).status).toBe(200);
    expect(db.mediaPost.updateMany.mock.calls[1][0].data).toMatchObject({ imageType: null, imageBytes: null });
  });

  it('only records or withdraws a reply for the signed-in user on an open event', async () => {
    const command = { action: 'rsvp', id, reply: 'going', userId: 'someone' };
    db.$queryRaw.mockResolvedValueOnce([]);
    expect((await post(command)).status).toBe(409);
    expect((await post({ ...command, reply: 'invalid' })).status).toBe(400);
    expect(db.mediaRsvp.upsert).not.toHaveBeenCalled();
    expect((await post(command)).status).toBe(200);
    expect(db.$queryRaw.mock.calls[0][0].join('')).toContain("published AND kind = 'event' AND \"end\" >");
    const key = { postId: id, userId: 'viewer' };
    expect(db.mediaRsvp.upsert).toHaveBeenCalledWith({
      where: { postId_userId: key }, create: { ...key, reply: 'going' }, update: { reply: 'going' },
    });
    expect((await post({ ...command, reply: null })).status).toBe(200);
    expect(db.mediaRsvp.deleteMany).toHaveBeenCalledWith({ where: key });
    expect(db.queue).toHaveBeenNthCalledWith(1, db, expect.objectContaining({ id }), ['viewer'], 'REQUEST');
    expect(db.queue).toHaveBeenNthCalledWith(2, db, expect.objectContaining({ id }), ['viewer'], 'CANCEL');
    expect(db.$queryRaw.mock.calls[1][0].join('')).toContain('ANY("recipientIds")');
  });

  it('scopes invitation links to one event even for employees outside Pilot', async () => {
    login('PROCESSOR_JR', ['PROCESSOR_JR']);
    const url = endpoint + '?invitation=' + id;
    expect((await read('?invitation=' + id)).status).toBe(200);
    expect(db.mediaPost.findMany.mock.calls[0][0].where).toMatchObject({
      id, kind: 'event', published: true, OR: [
        { recipientIds: { has: 'viewer' } },
        { recipientIds: { isEmpty: true }, responses: { some: { userId: 'viewer' } } },
      ],
    });
    expect((await read('?invitation=' + id + '&cover=' + WELCOME_PANEL_ID)).status).toBe(404);
    const respond = (eventId: string) => POST(new NextRequest(url, {
      method: 'POST', headers: { origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'rsvp', id: eventId, reply: 'going' }),
    }));
    expect((await respond(WELCOME_PANEL_ID)).status).toBe(404);
    expect(db.queue).not.toHaveBeenCalled();
    expect((await respond(id)).status).toBe(200);
    expect(db.queue).toHaveBeenCalledWith(db, expect.anything(), ['viewer'], 'REQUEST');
    login('ONBOARDING', ['ONBOARDING']);
    expect((await read('?invitation=' + id)).status).toBe(404);
  });

  it('checks recipient snapshots and queues meeting invitations only on intentional publication', async () => {
    login('MEDIA');
    const meeting = { ...input, eventType: 'meeting', url: 'https://teams.microsoft.com/meet/123456789?p=sample',
      start: '2099-01-01T19:00:00Z', end: '2099-01-01T20:00:00Z' };
    expect((await post({ action: 'save', input: meeting })).status).toBe(400);
    const targeted = { ...meeting, audience: { roles: ['LOAN_OFFICER'], branches: [], teams: [], people: [] },
      recipientIds: ['one', 'two'], emailIds: ['one'] };
    for (const url of ['', 'https://example.com/meet/123']) {
      expect((await post({ action: 'save', input: { ...targeted, url } })).status).toBe(400);
    }
    db.resolve.mockResolvedValueOnce(['three', 'one']).mockResolvedValue(['one', 'two']);
    expect((await post({ action: 'save', input: targeted })).status).toBe(409);
    expect((await post({ action: 'save', input: { ...targeted, emailIds: ['three'] } })).status).toBe(400);
    expect(db.mediaPost.create).not.toHaveBeenCalled();
    expect((await post({ action: 'save', input: { ...targeted, url: '', published: false } })).status).toBe(200);
    expect(db.queue).not.toHaveBeenCalled();
    expect((await post({ action: 'save', input: targeted })).status).toBe(200);
    expect(db.queue).toHaveBeenCalledWith(db, expect.objectContaining({ id, inviteOnPublish: true, url: meeting.url }), ['one'], 'REQUEST');
    db.sender.mockReturnValue(false);
    expect((await post({ action: 'save', input: targeted })).status).toBe(503);
    expect(db.queue).toHaveBeenCalledTimes(1);
    expect(db.teamsLink).not.toHaveBeenCalled();
    expect((await post({ action: 'rsvp', id, reply: 'going' })).status).toBe(404);
  });

  describe('automatic Teams meetings', () => {
    const url = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_test%40thread.v2/0?context=%7B%7D';
    const meeting = { ...input, eventType: 'meeting', start: '2099-01-01T19:00:00Z', end: '2099-01-01T20:00:00Z',
      audience: { roles: [], branches: [], teams: [], people: ['one', 'two'] }, recipientIds: ['one', 'two'], emailIds: ['one'] };
    const command = { action: 'save', input: meeting, teamsRequestId: 'bb24b352-f123-4953-81d9-b068ec13b986' };
    const draft = { ...meeting, id, assets: [], published: false };

    beforeEach(() => {
      login('MEDIA');
      db.teamsLink.mockResolvedValue(url);
      db.resolve.mockResolvedValue(['one', 'two']);
      db.mediaPost.findFirst.mockResolvedValue(draft);
      db.mediaPost.createMany.mockResolvedValue({ count: 1 });
      db.mediaPost.updateMany.mockResolvedValue({ count: 1 });
    });

    it('creates the link before writing and uses it in the saved post and the Outlook outbox', async () => {
      expect((await post(command)).status).toBe(200);
      expect(db.teamsLink).toHaveBeenCalledOnce();
      expect(db.teamsLink.mock.invocationCallOrder[0]).toBeLessThan(db.$transaction.mock.invocationCallOrder[0]);
      const saved = db.mediaPost.createMany.mock.calls[0][0].data[0];
      expect(saved.id).toMatch(/^[a-f0-9-]{36}$/);
      expect(saved.id).not.toEqual(command.teamsRequestId);
      expect(db.teamsLink).toHaveBeenCalledWith({
        externalId: 'bisu-media-' + saved.id, subject: meeting.title,
        startDateTime: '2099-01-01T19:00:00.000Z', endDateTime: '2099-01-01T20:00:00.000Z',
      });
      expect(saved).toMatchObject({ url, recipientIds: ['one', 'two'], inviteOnPublish: true, published: true });
      expect(db.queue).toHaveBeenCalledWith(db, expect.objectContaining({ id: saved.id, url }), ['one'], 'REQUEST');
      expect(db.mediaPost.create).not.toHaveBeenCalled();
    });

    it('reuses the Graph key after a failure and prevents duplicate posts and sends on racing or repeated requests', async () => {
      db.teamsLink.mockRejectedValueOnce(new db.TeamsError('Reconnect Teams.'));
      const failure = await post(command);
      expect(failure.status).toBe(503);
      expect(await failure.json()).toEqual({ error: 'Reconnect Teams.' });
      expect(db.$transaction).not.toHaveBeenCalled();
      expect((await post(command)).status).toBe(200);
      db.mediaPost.createMany.mockResolvedValueOnce({ count: 0 });
      expect((await post(command)).status).toBe(409);
      db.mediaPost.findUnique.mockResolvedValueOnce({ id });
      expect((await post(command)).status).toBe(409);
      expect(db.teamsLink).toHaveBeenCalledTimes(3);
      expect(new Set(db.teamsLink.mock.calls.map(([arg]) => arg.externalId)).size).toBe(1);
      expect(db.queue).toHaveBeenCalledOnce();
    });

    it('publishes an existing draft only once and keeps its link on a later edit', async () => {
      expect((await post({ ...command, id, updatedAt })).status).toBe(200);
      expect(db.teamsLink).toHaveBeenCalledWith(expect.objectContaining({ externalId: 'bisu-media-' + id }));
      expect(db.mediaPost.updateMany.mock.calls[0][0].data.url).toBe(url);
      db.mediaPost.findFirst.mockResolvedValue({ ...draft, published: true, url });
      expect((await post({ ...command, id, updatedAt })).status).toBe(409);
      expect((await post({ action: 'save', id, updatedAt, input: { ...meeting, url, title: 'Revised' } })).status).toBe(200);
      expect(db.mediaPost.updateMany.mock.calls[1][0].data.url).toBe(url);
      expect(db.teamsLink).toHaveBeenCalledOnce();
      expect(db.mediaPost.createMany).not.toHaveBeenCalled();
    });

    it('does not contact Microsoft for unauthorized, stale, expired or undeliverable requests', async () => {
      login('LOAN_OFFICER');
      expect((await post(command)).status).toBe(403);
      login('MEDIA');
      db.mediaPost.findFirst.mockResolvedValueOnce(null);
      expect((await post({ ...command, id, updatedAt })).status).toBe(409);
      db.resolve.mockResolvedValueOnce(['one']);
      expect((await post(command)).status).toBe(409);
      expect((await post({ ...command, input: { ...meeting, emailIds: ['other'] } })).status).toBe(400);
      expect((await post({ ...command, input: { ...meeting, start: '2000-01-01T19:00:00Z', end: '2000-01-01T20:00:00Z' } })).status).toBe(400);
      db.sender.mockReturnValue(false);
      expect((await post(command)).status).toBe(503);
      expect(db.teamsLink).not.toHaveBeenCalled();
      expect(db.$transaction).not.toHaveBeenCalled();
      expect(db.queue).not.toHaveBeenCalled();
    });

    it('does not save or send if Graph returns a bad URL or the roster changes during creation', async () => {
      db.teamsLink.mockResolvedValueOnce('https://invalid.test/meet/1234');
      expect((await post(command)).status).toBe(503);
      db.resolve.mockResolvedValueOnce(['one', 'two']).mockResolvedValueOnce(['one']);
      expect((await post(command)).status).toBe(409);
      expect(db.mediaPost.createMany).not.toHaveBeenCalled();
      expect(db.queue).not.toHaveBeenCalled();
    });
  });

  it('cancels previously requested invitations on deletion and never invents recipients', async () => {
    login('MEDIA');
    db.mediaInvite.findMany.mockResolvedValue([{ userId: 'one', method: 'REQUEST' }, { userId: 'two', method: 'CANCEL' }]);
    db.mediaPost.deleteMany.mockResolvedValue({ count: 1 });
    expect((await post({ action: 'delete', id, updatedAt })).status).toBe(200);
    expect(db.queue).toHaveBeenCalledWith(db, expect.objectContaining({ id }), ['one'], 'CANCEL');
  });

  it('claims private originals without a link, preserves the first photo and hides internal fields', async () => {
    login('MEDIA');
    const photo = { id, name: 'album.png', size: 8290070, mime: 'image/png', cover: false };
    const prepared = [{ ...photo, path: 'private/object', position: 0 }];
    db.prepare.mockResolvedValue(prepared);
    const album = { ...input, kind: 'resource', start: '', end: '', files: [photo] };
    expect((await post({ action: 'save', input: album })).status).toBe(200);
    expect(db.claim).toHaveBeenCalledWith(db, prepared, 'viewer', undefined);
    expect(db.mediaAsset.createMany).toHaveBeenCalledWith({ data: [{ ...prepared[0], postId: id }] });
    login();
    db.mediaPost.findMany.mockResolvedValue([{
      ...album, start: null, end: null, id, updatedAt: new Date(updatedAt), assets: [photo], imageUrl: '',
      recipientIds: ['private'], audience: { people: ['private'] }, responses: [], _count: { responses: 0 },
    }]);
    const result = (await (await read()).json()).items[0];
    expect(result.image).toBe('/api/media/files?id=' + id);
    expect(result.files).toEqual([photo]);
    expect(result).not.toHaveProperty('recipientIds');
    expect(result).not.toHaveProperty('audience');
  });

  const reminder = (action: string, body: object) => POST(new NextRequest(endpoint + '?reminder=' + action, {
    method: 'POST', headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ viewerId: 'viewer', ...body }),
  }));
  it('allows Media to configure event reminders and rejects unsupported intervals', async () => {
    login('MEDIA', ['MEDIA']);
    for (const reminderHours of [0, 1, 2, 4, 8, 12, 24]) {
      expect((await post({ action:'save', input:{ ...input, published:false, reminderHours } })).status).toBe(200);
      expect(db.mediaPost.create.mock.calls.at(-1)?.[0].data.reminderHours).toBe(reminderHours);
    }
    for (const reminderHours of [-1, 0.1, 3, 100, null, '1']) {
      expect((await post({action:'save',input:{...input,reminderHours}})).status).toBe(400);
    }
  });
  it('scopes claims to the signed-in person and does not send a calendar invite on display',async()=>{
    expect((await reminder('check',{viewerId:'other'})).status).toBe(404);
    expect(claim).not.toHaveBeenCalled();
    claim.mockResolvedValue({id});
    expect(await (await reminder('check',{})).json()).toEqual({event:{id}});
    expect(claim).toHaveBeenCalledWith('viewer',undefined);
    expect(db.queue).not.toHaveBeenCalled();
  });
  it('rejects stale popups and accepts a personal reply only after a recheck',async()=>{
    const cmd={action:'rsvp',id,reply:'maybe'};
    claim.mockResolvedValueOnce(null).mockResolvedValueOnce({id});
    expect((await reminder('reply',cmd)).status).toBe(409);
    expect(db.mediaRsvp.upsert).not.toHaveBeenCalled();
    login('MEDIA',['MEDIA']);
    expect((await reminder('reply',cmd)).status).toBe(200);
    expect(db.mediaRsvp.upsert.mock.calls[0][0].create).toEqual({postId:id,userId:'viewer',reply:'maybe'});
    expect((await reminder('reply',{...cmd,reply:null})).status).toBe(404);
  });
});
