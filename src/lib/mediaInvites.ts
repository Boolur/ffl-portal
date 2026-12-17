import type { MediaInvite, Prisma } from '@prisma/client';
import { createTransport } from 'nodemailer';
import { display, eventFile, eventPortalUrl } from '../components/media/dates';
import { resolveSenderEmail, sendGraphMime } from './email';
import { mediaWorkspaceAvailable } from './mediaFeature';
import { eligibleMediaStaff, mediaMailboxFields, mediaMailboxes } from './mediaMailboxes';
import { prisma } from './prisma';

type Event = {
  id: string; title: string; description: string; location: string; url: string;
  start: Date | null; end: Date | null;
};
type Method = 'REQUEST' | 'CANCEL';
type Snapshot = {
  sender: string; login: string; title: string; description: string; location: string;
  url: string; start: string; end: string;
};

function configuredSender() {
  if (!mediaWorkspaceAvailable() || process.env.VERCEL_ENV !== 'production' ||
      !process.env.MS_TENANT_ID || !process.env.MS_CLIENT_ID || !process.env.MS_CLIENT_SECRET) return null;
  try {
    const email = (process.env.MS_SENDER_MEDIA_EMAIL?.trim() || resolveSenderEmail('noreply')).toLowerCase();
    return /^[a-z0-9._+-]+@(?:bisuhomeloans|federalfirstlending)\.com$/.test(email) ? email : null;
  } catch {
    return null;
  }
}

export function inviteSenderReady() {
  return !!configuredSender();
}

function snapshot(value: Prisma.JsonValue): Snapshot | null {
  if (!value || Array.isArray(value) || typeof value !== 'object') return null;
  const { sender, login, title, description, location, url, start, end } = value;
  if (typeof sender !== 'string' || typeof login !== 'string' || typeof title !== 'string' ||
      typeof description !== 'string' || typeof location !== 'string' || typeof url !== 'string' ||
      typeof start !== 'string' || typeof end !== 'string' || !(Date.parse(start) < Date.parse(end))) return null;
  return { sender, login, title, description, location, url, start, end };
}

const activeRoster = (db: Prisma.TransactionClient) =>
  db.user.findMany({ where: { active: true }, select: mediaMailboxFields });

// Serialize edits and RSVPs for a post without making any network requests
// inside the transaction. The snapshot survives event deletion for cancellations.
export async function queueMediaInvites(tx: Prisma.TransactionClient, event: Event, userIds: string[], method: Method) {
  if (!userIds.length || process.env.VERCEL_ENV !== 'production' || !mediaWorkspaceAvailable()) return 0;
  const sender = configuredSender();
  const { id: postId, title, description, location, url, start, end } = event;
  if (method === 'REQUEST' && (!sender || !start || !end || start >= end || +end <= Date.now())) return 0;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'media-invites:' + postId}))`;
  const distinct = [...new Set(userIds)];
  const where = { postId, userId: { in: distinct } };
  const previous = await tx.mediaInvite.findMany({
    where, distinct: ['userId'], orderBy: { revision: 'desc' },
    select: { userId: true, method: true, revision: true, state: true, payload: true },
  });
  const latest = new Map(previous.map(row => [row.userId, row]));
  const rows: Prisma.MediaInviteCreateManyInput[] = [];
  if (method === 'REQUEST' && sender && start && end) {
    const selected = new Set(distinct);
    for (const user of eligibleMediaStaff(await activeRoster(tx))) {
      if (!selected.has(user.id) || !user.emailNotificationsEnabled) continue;
      const last = latest.get(user.id);
      const payload: Snapshot = {
        sender, login: user.email.trim().toLowerCase(), title, description, location, url,
        start: start.toISOString(), end: end.toISOString(),
      };
      // Normalize JSON keys after reading JSONB before comparing snapshots.
      if (last?.method === method && last.state !== 'skipped' &&
          JSON.stringify(snapshot(last.payload)) === JSON.stringify(payload)) continue;
      rows.push({ postId, userId: user.id, revision: (last?.revision ?? -1) + 1, method, payload });
    }
  }

  // Stop pending work first. A row already claimed may have reached Outlook,
  // so a later change needs to carry a higher SEQUENCE for that recipient.
  const superseded = method === 'REQUEST' ? rows.map(row => row.userId) :
    previous.filter(row => row.method === 'REQUEST').map(row => row.userId);
  if (!superseded.length) return 0;
  await tx.mediaInvite.updateMany({
    where: { postId, userId: { in: superseded }, state: 'queued' },
    data: { state: 'skipped', lastError: 'Superseded' },
  });
  if (method === 'CANCEL') {
    const submitted = await tx.mediaInvite.findMany({
      where: { postId, userId: { in: superseded }, state: { in: ['sent', 'sending', 'uncertain'] } },
      distinct: ['userId'], orderBy: { revision: 'desc' },
      select: { userId: true, method: true, payload: true },
    });
    for (const row of submitted) {
      const payload = snapshot(row.payload);
      if (!payload || row.method !== 'REQUEST') continue;
      rows.push({ postId, userId: row.userId, revision: latest.get(row.userId)!.revision + 1, method, payload });
    }
  }
  if (!rows.length) return 0;
  return (await tx.mediaInvite.createMany({ data: rows })).count;
}

// Stream transport only builds RFC 5322 bytes in memory. Microsoft Graph
// receives one private iMIP multipart/alternative message for each recipient.
const composer = createTransport({
  streamTransport: true, buffer: true, newline: 'windows', disableFileAccess: true, disableUrlAccess: true,
});

async function compose(row: MediaInvite, data: Snapshot, attendee: string, method: Method) {
  const cancel = method === 'CANCEL';
  const subject = (cancel ? 'Canceled: ' : '') + data.title.replace(/[\r\n]+/g, ' ');
  const description = cancel ? 'This invitation has been canceled.' :
    ['RSVP in the BISU portal at ' + eventPortalUrl(row.postId), data.description, data.url].filter(Boolean).join('\n\n');
  const content = eventFile({
    ...data, id: row.postId, description, url: '', updatedAt: row.createdAt.toISOString(),
  }, { method, sender: data.sender, attendee, revision: row.revision });
  const dateTime = (iso: string) => display(iso, { dateStyle: 'medium', timeStyle: 'short' });
  const range = dateTime(data.start) + ' – ' + dateTime(data.end) + ' PT';
  const { message } = await composer.sendMail({
    from: data.sender, to: attendee, subject, messageId: '<' + row.id + '@bisuportal.com>',
    text: [subject, range, data.location, description].filter(Boolean).join('\n\n'),
    alternatives: [{
      contentType: 'text/calendar; charset=utf-8; method=' + method,
      contentTransferEncoding: 'base64', content,
    }],
  });
  if (!Buffer.isBuffer(message)) throw new Error('Missing invite');
  return message;
}

type Outcome = { state: 'sent' | 'failed' | 'uncertain' | 'skipped' | 'queued'; lastError: string | null; nextAttemptAt?: Date };

async function deliver(row: MediaInvite, sender: string, login?: string, attendee?: string): Promise<Outcome> {
  const data = snapshot(row.payload);
  const { method, postId, userId } = row;
  if (!data || (method !== 'REQUEST' && method !== 'CANCEL') || data.sender !== sender) {
    return { state: 'failed', lastError: 'Invalid invitation or changed organizer' };
  }
  if (!attendee || login !== data.login || attendee === sender) {
    return { state: 'skipped', lastError: 'No eligible verified mailbox' };
  }
  const newer = await prisma.mediaInvite.findFirst({
    where: { postId, userId, revision: { gt: row.revision } }, select: { id: true },
  });
  if (newer) return { state: 'skipped', lastError: 'Superseded' };
  if (method === 'REQUEST') {
    const current = await prisma.mediaPost.findFirst({
      where: {
        id: postId, published: true, kind: 'event',
        start: new Date(data.start), end: { equals: new Date(data.end), gt: new Date() },
        title: data.title, description: data.description, location: data.location, url: data.url,
        OR: [
          {
            inviteOnPublish: true, recipientIds: { has: userId },
            responses: { none: { userId, reply: 'declined' } },
          },
          {
            OR: [{ recipientIds: { isEmpty: true } }, { recipientIds: { has: userId } }],
            responses: { some: { userId, reply: 'going' } },
          },
        ],
      },
      select: { id: true },
    });
    if (!current) return { state: 'skipped', lastError: 'No current invitation' };
  }

  const message = await compose(row, data, attendee, method);
  const result = await sendGraphMime(sender, message, row.id);
  const status = result.status;
  if (status === 202) return { state: 'sent', lastError: null };
  const lastError = 'Graph ' + status;
  if (status === 'unknown' || status === 408 || (typeof status === 'number' && status >= 500)) {
    return { state: 'uncertain', lastError };
  }
  if ((status === 'token' || status === 401 || status === 429) && row.attempts < 4) {
    const seconds = Math.max(60 * 2 ** row.attempts, Number(result.retryAfter) || 0);
    return { state: 'queued', lastError, nextAttemptAt: new Date(Date.now() + seconds * 1000) };
  }
  return { state: 'failed', lastError };
}

export async function drainMediaInvites() {
  const totals = { sent: 0, skipped: 0, queued: 0, failed: 0, uncertain: 0 };
  const sender = configuredSender();
  if (!sender) return { ...totals, paused: true };
  const deadline = Date.now() + 25_000;
  // A worker may have stopped after Graph accepted its message. Never replay
  // such a send automatically, even if the worker failed to record a receipt.
  totals.uncertain = (await prisma.mediaInvite.updateMany({
    where: { state: 'sending', updatedAt: { lt: new Date(Date.now() - 5 * 60_000) } },
    data: { state: 'uncertain', lastError: 'Interrupted after claim' },
  })).count;
  const pending = await prisma.mediaInvite.findMany({
    where: { state: 'queued', nextAttemptAt: { lte: new Date() } },
    orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }], take: 24,
  });
  if (!pending.length) return totals;
  const users = await activeRoster(prisma);
  const addresses = await mediaMailboxes(users, new Set(pending.map(row => row.userId)));
  const logins = new Map(users.map(user => [user.id, user.email.trim().toLowerCase()]));

  for (let i = 0; i < pending.length && Date.now() < deadline; i += 3) {
    const batch = await Promise.allSettled(pending.slice(i, i + 3).map(async row => {
      const claimed = await prisma.mediaInvite.updateMany({
        where: { id: row.id, state: 'queued', attempts: row.attempts },
        data: { state: 'sending', attempts: { increment: 1 } },
      });
      if (!claimed.count) return;
      const result = await deliver(row, sender, logins.get(row.userId), addresses.get(row.userId));
      await prisma.mediaInvite.updateMany({ where: { id: row.id, state: 'sending' }, data: result });
      totals[result.state]++;
    }));
    // Finish all in-flight writes before returning an error to the scheduler.
    if (batch.some(result => result.status === 'rejected')) throw new Error('Invite worker interrupted');
  }
  return totals;
}
