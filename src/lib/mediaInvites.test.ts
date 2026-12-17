import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { drainMediaInvites, inviteSenderReady, queueMediaInvites } from './mediaInvites';
import { eligibleMediaStaff, mediaMailboxes } from './mediaMailboxes';

const db = vi.hoisted(() => {
  vi.stubEnv('MS_TENANT_ID', 'mock-tenant');
  vi.stubEnv('MS_CLIENT_ID', 'mock-client');
  vi.stubEnv('MS_CLIENT_SECRET', 'mock-secret');
  vi.stubEnv('MS_SENDER_NOREPLY_EMAIL', 'noreply@bisuhomeloans.com');
  return {
    $executeRaw: vi.fn(), user: { findMany: vi.fn() }, mediaPost: { findFirst: vi.fn() },
    mediaInvite: { findMany: vi.fn(), findFirst: vi.fn(), createMany: vi.fn(), updateMany: vi.fn() },
  };
});
const storage = vi.hoisted(() => ({ getBucket: vi.fn(), download: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./supabaseAdmin', () => ({ getSupabaseAdmin: () => ({ storage: { ...storage, from: () => storage } }) }));

const tx = db as unknown as Prisma.TransactionClient;
const graph = vi.fn();
const user = {
  id: '1', email: 'jdoe@bisuhomeloans.com', active: true, name: 'Jane Doe',
  role: 'PROCESSOR_SR', roles: [], emailNotificationsEnabled: true,
};
const second = { ...user, id: '2', email: 'mmay@bisuhomeloans.com', name: 'Mara May' };
const event = {
  id: 'meeting', title: 'Launch 🎁', description: 'Bring notes.', location: 'Irvine, CA',
  start: new Date('2099-06-01T19:00:00Z'), end: new Date('2099-06-01T20:00:00Z'), url: 'https://example.com/',
};
const sender = 'media@bisuhomeloans.com';
const row = {
  id: 'delivery', postId: event.id, userId: user.id, state: 'queued', method: 'REQUEST',
  attempts: 0, revision: 0, createdAt: new Date('2099-05-30T01:02:00Z'),
  payload: {
    sender, login: user.email, title: event.title, description: event.description, location: event.location,
    url: event.url, start: event.start.toISOString(), end: event.end.toISOString(),
  },
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('BISU_MEDIA_ENABLED', 'true');
  vi.stubEnv('MS_SENDER_MEDIA_EMAIL', sender);
  db.user.findMany.mockResolvedValue([user, second]);
  db.mediaPost.findFirst.mockResolvedValue({ id: event.id });
  db.mediaInvite.findMany.mockResolvedValue([]);
  db.mediaInvite.createMany.mockResolvedValue({ count: 1 });
  db.mediaInvite.updateMany.mockImplementation(async ({ where }) => ({ count: where.updatedAt ? 0 : 1 }));
  graph.mockImplementation(() => new Response(null, { status: 202 }));
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    if (url.startsWith('https://login.microsoftonline.com/')) return Response.json({ access_token: 'mock', expires_in: 1 });
    return graph(url, init);
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('media delivery roster', () => {
  const onboarding = {
    ...user, id: 'onboarding', email: 'JDoe@FederalFirstLending.com', name: '  JANE   DOE ',
    role: 'ONBOARDING', roles: ['ONBOARDING'],
  };

  it('keeps only the direct active staff login alongside one same-name legacy onboarding record', async () => {
    for (const legacy of [onboarding, { ...onboarding, roles: [] }]) {
      for (const roster of [[user, legacy], [legacy, user]]) {
        expect(eligibleMediaStaff(roster)).toEqual([user]);
        expect(await mediaMailboxes(roster)).toEqual(new Map([[user.id, user.email]]));
        expect(await mediaMailboxes(roster, new Set([legacy.id]))).toEqual(new Map());
      }
    }
    expect(await mediaMailboxes([onboarding, { ...user, emailNotificationsEnabled: false }])).toEqual(new Map());
    expect(await mediaMailboxes([onboarding, { ...user, active: false }])).toEqual(new Map());
    expect(storage.download).not.toHaveBeenCalled();
    db.user.findMany.mockResolvedValue([onboarding, user]);
    expect(await queueMediaInvites(tx, event, [onboarding.id], 'REQUEST')).toBe(0);
    expect(db.mediaInvite.createMany).not.toHaveBeenCalled();
    expect(await queueMediaInvites(tx, event, [user.id, onboarding.id], 'REQUEST')).toBe(1);
    expect(db.mediaInvite.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ userId: user.id, payload: expect.objectContaining({ login: user.email }) })],
    });
    expect(graph).not.toHaveBeenCalled();
  });

  it('blocks ambiguous pairs and all larger collisions regardless of input order', async () => {
    const anotherCurrent = { ...user, id: 'other-current', email: user.email.toUpperCase() };
    const anotherLegacy = { ...onboarding, id: 'other-legacy', email: onboarding.email.toLowerCase() };
    for (const [a, b] of [
      [user, { ...onboarding, name: 'Joan Doe' }],
      [user, { ...onboarding, id: user.id }],
      [user, { ...onboarding, role: 'LOAN_OFFICER' }],
      [user, { ...onboarding, roles: ['ONBOARDING', 'MEDIA'] }],
      [user, { ...onboarding, email: user.email.toUpperCase() }],
      [user, anotherCurrent],
      [{ ...user, role: 'ONBOARDING', roles: ['MEDIA'] }, onboarding],
      [{ ...user, roles: ['MEDIA', 'ONBOARDING'] }, onboarding],
      [{ ...user, email: onboarding.email }, anotherLegacy],
      [{ ...user, email: onboarding.email }, { ...onboarding, email: user.email }],
    ]) {
      for (const roster of [[a, b], [b, a]]) {
        expect(eligibleMediaStaff(roster)).toEqual([]);
        expect(await mediaMailboxes(roster, new Set([user.id]))).toEqual(new Map());
      }
    }
    for (const extra of [anotherCurrent, anotherLegacy]) {
      for (const roster of [[user, onboarding, extra], [onboarding, extra, user], [extra, user, onboarding]]) {
        expect(eligibleMediaStaff(roster)).toEqual([]);
        expect(eligibleMediaStaff([...roster].reverse())).toEqual([]);
      }
    }
    expect(storage.download).not.toHaveBeenCalled();
  });

  it('only uses a private verified current alias for legacy logins and rejects collisions', async () => {
    const legacy = { ...user, email: 'JDoe@FederalFirstLending.com' };
    storage.getBucket.mockResolvedValue({ data: { public: false } });
    storage.download.mockResolvedValue({ data: new Blob([JSON.stringify([{ name: user.name, email: user.email }])]) });
    expect(await mediaMailboxes([legacy])).toEqual(new Map([[user.id, user.email]]));
    expect(await mediaMailboxes([legacy, { ...user, id: 'collision' }])).toEqual(new Map());
    expect(await mediaMailboxes([{ ...legacy, name: 'Jane Banks' }])).toEqual(new Map());
    storage.getBucket.mockResolvedValue({ data: { public: true } });
    expect(await mediaMailboxes([legacy])).toEqual(new Map());
  });

  it('excludes inactive, personal, opted-out and test mailboxes', async () => {
    for (const change of [
      { active: false }, { email: 'jdoe@example.com' }, { emailNotificationsEnabled: false },
      { email: 'test.user@bisuhomeloans.com' }, { role: 'ONBOARDING' },
    ]) expect(await mediaMailboxes([{ ...user, ...change }])).toEqual(new Map());
    expect(storage.download).not.toHaveBeenCalled();
  });
});

describe('meeting and RSVP outbox', () => {
  it('does not enqueue or send in preview, even with Graph credentials', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect(inviteSenderReady()).toBe(false);
    expect(await queueMediaInvites(tx, event, [user.id], 'REQUEST')).toBe(0);
    expect(await drainMediaInvites()).toMatchObject({ paused: true });
    expect(db.mediaInvite.findMany).not.toHaveBeenCalled();
    expect(graph).not.toHaveBeenCalled();
  });

  it('queues once without sending and deduplicates repeated RSVPs across JSON key orders', async () => {
    expect(await queueMediaInvites(tx, event, [user.id, user.id], 'REQUEST')).toBe(1);
    expect(db.mediaInvite.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({
      method: 'REQUEST', revision: 0, userId: user.id, payload: row.payload,
    })] });
    db.mediaInvite.findMany.mockResolvedValue([{ ...row, payload: Object.fromEntries(Object.entries(row.payload).reverse()) }]);
    expect(await queueMediaInvites(tx, event, [user.id], 'REQUEST')).toBe(0);
    expect(await queueMediaInvites(tx, { ...event, title: 'New title' }, [user.id], 'REQUEST')).toBe(1);
    expect(db.mediaInvite.createMany.mock.calls[1][0].data[0].revision).toBe(1);
    expect(graph).not.toHaveBeenCalled();
  });

  it('suppresses an unsent invitation and cancels only previously submitted requests', async () => {
    db.mediaInvite.findMany.mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
    expect(await queueMediaInvites(tx, event, [user.id], 'CANCEL')).toBe(0);
    expect(db.mediaInvite.updateMany.mock.calls[0][0].data.state).toBe('skipped');
    const sent = { ...row, state: 'sent' };
    db.mediaInvite.findMany.mockResolvedValue([sent]);
    expect(await queueMediaInvites(tx, { ...event, title: 'Unpublished draft' }, [user.id], 'CANCEL')).toBe(1);
    expect(db.mediaInvite.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({
      method: 'CANCEL', revision: 1, userId: user.id, payload: row.payload,
    })] });
  });

  it.each(['REQUEST', 'CANCEL'])('builds a private Graph MIME %s with stable UID and sequence', async method => {
    const cancel = method === 'CANCEL';
    db.mediaInvite.findMany.mockResolvedValue([{ ...row, method, revision: 2,
      payload: { ...row.payload, title: 'Launch\r\nBcc: fake@example.com', description: 'Hi\nBEGIN:VALARM' } }]);
    expect(await drainMediaInvites()).toMatchObject({ sent: 1 });
    expect(graph).toHaveBeenCalledTimes(1);
    const [url, init] = graph.mock.calls[0];
    expect(url).toBe('https://graph.microsoft.com/v1.0/users/media%40bisuhomeloans.com/sendMail');
    expect(init.headers['Content-Type']).toBe('text/plain');
    const mime = Buffer.from(init.body, 'base64').toString();
    expect(mime).toContain('To: ' + user.email);
    expect(mime).not.toContain(second.email);
    expect(mime).not.toMatch(/^Bcc:/im);
    expect(mime).toContain('text/calendar; charset=utf-8; method=' + method);
    const calendar = mime.split('Content-Type: text/calendar')[1].split('\r\n\r\n')[1].split('\r\n--')[0];
    const ics = Buffer.from(calendar, 'base64').toString().replace(/\r\n /g, '');
    expect(ics).toContain('UID:meeting@bisuportal.com');
    expect(ics).toContain('METHOD:' + method);
    expect(ics).toContain('STATUS:' + (cancel ? 'CANCELLED' : 'CONFIRMED'));
    expect(ics).toContain('SEQUENCE:2');
    expect(ics).toContain('ORGANIZER:mailto:' + sender);
    expect(ics).toContain('mailto:' + user.email);
    expect(ics).not.toMatch(/^BEGIN:VALARM/m);
    if (cancel) {
      expect(db.mediaPost.findFirst).not.toHaveBeenCalled();
      expect(ics).not.toContain('https://example.com/');
    } else {
      expect(ics).toContain('https://bisuportal.com/media-event/meeting');
      expect(ics).toContain('DTSTART:20990601T190000Z');
    }
  });

  it('does not send a superseded, ineligible or already claimed invitation', async () => {
    db.mediaInvite.findMany.mockResolvedValue([row]);
    db.mediaInvite.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 0 });
    await drainMediaInvites();
    db.mediaInvite.findFirst.mockResolvedValueOnce({ id: 'newer' });
    await drainMediaInvites();
    db.mediaPost.findFirst.mockResolvedValueOnce(null);
    await drainMediaInvites();
    db.user.findMany.mockResolvedValue([{ ...user, email: 'new@bisuhomeloans.com' }]);
    await drainMediaInvites();
    expect(graph).not.toHaveBeenCalled();
  });

  it('respects Graph throttling and avoids replaying ambiguous submissions', async () => {
    db.mediaInvite.findMany.mockResolvedValue([row]);
    const start = Date.now();
    graph.mockResolvedValueOnce(new Response('private provider error', { status: 429, headers: { 'Retry-After': '200' } }));
    expect(await drainMediaInvites()).toMatchObject({ queued: 1 });
    const result = db.mediaInvite.updateMany.mock.calls.at(-1)![0].data;
    expect(result.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(start + 200_000);
    expect(result.lastError).toBe('Graph 429');
    graph.mockRejectedValueOnce(new Error('private exception'));
    expect(await drainMediaInvites()).toMatchObject({ uncertain: 1 });
    expect(db.mediaInvite.updateMany.mock.calls.at(-1)![0].data.lastError).toBe('Graph unknown');
    expect(graph).toHaveBeenCalledTimes(2);
  });
});
