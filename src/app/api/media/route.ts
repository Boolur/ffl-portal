import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { authorizeMedia } from '@/lib/mediaAuth';
import { MediaAudienceError, resolveMediaAudience } from '@/lib/mediaAudience';
import { queueMediaInvites, inviteSenderReady } from '@/lib/mediaInvites';
import { createTeamsLink, MediaTeamsError } from '@/lib/mediaTeams';
import { MediaFileError, prepareMediaFiles, claimMediaFiles, removeMediaFiles } from '@/lib/mediaStorage';
import { loadMediaFeed, visibility, type Viewer } from '@/lib/mediaFeed';
import {
  isMediaInstant, isTeamsJoinLink, validateMediaInput, WELCOME_PANEL_ID,
  type MediaCommand, type MediaInput,
} from '@/lib/media';

const headers = { 'Cache-Control': 'private, no-store' };
const failure = (status: number, error: string) => NextResponse.json({ error }, { status, headers });
const unavailable = () => failure(503, 'Media and events are temporarily unavailable. Please try again.');
const missing = () => failure(404, 'Content not found.');
const conflict = () => failure(409, 'This item changed or was removed. Refresh before saving.');
const validId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value);

async function feed(viewer: Viewer) {
  return NextResponse.json(await loadMediaFeed(viewer), { headers });
}

export async function GET(req: NextRequest) {
  try {
    const viewer = await authorizeMedia(req, req.nextUrl.searchParams.get('invitation'));
    if (viewer instanceof NextResponse) return viewer;
    const id = req.nextUrl.searchParams.get('cover');
    if (id === null) return await feed(viewer);
    if (viewer.invitationId || !validId(id)) return missing();
    const cover = await prisma.mediaPost.findFirst({
      where: { id, ...visibility(viewer) },
      select: { imageBytes: true, imageType: true },
    });
    if (!cover?.imageBytes || !['image/jpeg', 'image/webp'].includes(cover.imageType || '')) return missing();
    return new NextResponse(new Uint8Array(cover.imageBytes), {
      headers: { ...headers, 'Content-Type': cover.imageType!, 'X-Content-Type-Options': 'nosniff' },
    });
  } catch {
    return unavailable();
  }
}

function imageFields(image: string) {
  if (image.startsWith('/api/media?')) return {}; // Keep the existing upload on a text-only edit.
  if (!image.startsWith('data:')) return { imageBytes: null, imageType: null, imageUrl: image };
  return {
    imageBytes: Buffer.from(image.slice(image.indexOf(',') + 1), 'base64'),
    imageType: image.slice(5, image.indexOf(';')),
    imageUrl: '',
  };
}

function invitesOnPublish(input: MediaInput) {
  return input.kind === 'event' && (input.eventType === 'meeting' || !!input.inviteOnPublish);
}

function postFields(input: MediaInput, viewer: Viewer, recipientIds: string[]) {
  const event = input.kind === 'event';
  // Whitelist fields so request JSON cannot set authorship or write relations.
  return {
    updatedById: viewer.id, title: input.title.trim(), kind: input.kind,
    description: input.description.trim(), category: input.category.trim(),
    url: input.url, location: input.location.trim(), email: input.email,
    start: input.kind === 'event' && input.start ? new Date(input.start) : null,
    end: input.kind === 'event' && input.end ? new Date(input.end) : null,
    published: input.published, featured: input.featured,
    phone: input.kind === 'contact' ? input.phone?.trim() ?? '' : '',
    preset: input.preset || '', eventType: event && input.eventType || 'event',
    audience: event && input.audience || {}, recipientIds,
    inviteOnPublish: invitesOnPublish(input),
    reminderHours: event ? input.reminderHours : 0,
    imageUrl: '', ...imageFields(input.image),
  };
}

type CalendarEvent = {
  id: string; title: string; description: string; url: string; location: string; start: Date | null; end: Date | null;
};

async function syncInvitations(tx: Prisma.TransactionClient, event: CalendarEvent,
  published: boolean, audience: string[], notify: string[]) {
  const postId = event.id;
  const previous = await tx.mediaInvite.findMany({
    where: { postId }, distinct: ['userId'], orderBy: { revision: 'desc' },
    select: { userId: true, method: true },
  });
  const invited = previous.filter(row => row.method === 'REQUEST').map(row => row.userId);
  const next = new Set<string>();
  if (published && event.end && event.end > new Date()) {
    const responses = await tx.mediaRsvp.findMany({ where: { postId }, select: { userId: true, reply: true } });
    const declined = new Set(responses.filter(row => row.reply !== 'going').map(row => row.userId));
    for (const id of notify) if (!declined.has(id)) next.add(id);
    // Carry forward requested calendars on reschedule, without mailing historical RSVPs on an edit.
    const going = new Set(responses.filter(row => row.reply === 'going').map(row => row.userId));
    for (const id of invited) if (going.has(id) && (!audience.length || audience.includes(id))) next.add(id);
  }
  const removed = invited.filter(id => !next.has(id));
  if (removed.length) await queueMediaInvites(tx, event, removed, 'CANCEL');
  if (next.size) await queueMediaInvites(tx, event, [...next], 'REQUEST');
}

// Derive an editor-specific UUIDv8 for a new meeting. Both Graph and the post
// primary key can then deduplicate a retry even if the first response was lost.
function meetingPostId(editor: string, requestId: string) {
  const bytes = createHash('sha256').update(JSON.stringify(['media', editor, requestId.toLowerCase()])).digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex', 0, 16);
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

async function checkAudience(input: MediaInput, tx?: Prisma.TransactionClient) {
  const recipients = input.kind === 'event' && input.audience ? await resolveMediaAudience(input.audience, tx) : [];
  const preview = input.recipientIds ?? [];
  if (preview.length !== recipients.length || recipients.some(userId => !preview.includes(userId))) {
    return failure(409, 'The audience changed. Reopen this event and check the recipients.');
  }
  if (!input.published || !invitesOnPublish(input)) return { recipients, notify: [] };
  const notify = input.emailIds ?? [];
  if (!notify.length || notify.some(userId => !recipients.includes(userId))) {
    return failure(400, 'Select an audience with eligible Outlook recipients.');
  }
  if (!input.end || new Date(input.end) <= new Date()) return failure(400, 'Choose an event that has not ended.');
  if (!inviteSenderReady()) return failure(503, 'Outlook invitations are unavailable. Save as a draft and check the Microsoft sender.');
  return { recipients, notify };
}

async function applyCommand(command: MediaCommand, viewer: Viewer, reminder = false) {
  if (!command || typeof command !== 'object') return failure(400, 'Invalid request.');
  const { id } = command;
  if (command.action === 'rsvp') {
    const { reply } = command;
    if (!validId(id) || (reply !== null && !['going', 'maybe', 'declined'].includes(reply))) {
      return failure(400, 'Choose a valid response.');
    }
    if (viewer.editor || (viewer.invitationId && id !== viewer.invitationId)) return missing();
    // Serialize against audience edits, cancellations, and simultaneous replies.
    return prisma.$transaction(async tx => {
      const [event] = await tx.$queryRaw<CalendarEvent[]>`
        SELECT id, title, description, location, url, "start", "end" FROM "MediaPost"
        WHERE id = ${id} AND published AND kind = 'event' AND "end" > ${new Date()}
          AND (${viewer.id} = ANY("recipientIds") OR
            (cardinality("recipientIds") = 0 AND (${!viewer.restricted} OR EXISTS (
              SELECT 1 FROM "MediaRsvp" WHERE "postId" = ${id} AND "userId" = ${viewer.id}
            ))))
        FOR UPDATE
      `;
      if (!event) return failure(409, 'This event is no longer accepting responses.');
      if (reminder) {
        // Recheck after the event lock in case a different tab has replied,
        // the event was rescheduled, or Media has switched reminders off.
        const { claimMediaReminder } = await import('@/lib/mediaReminders');
        if (!await claimMediaReminder(viewer.id, id, tx)) return conflict();
      }
      const key = { postId: id, userId: viewer.id };
      if (reply === null) {
        await tx.mediaRsvp.deleteMany({ where: key });
      } else {
        await tx.mediaRsvp.upsert({
          where: { postId_userId: key }, create: { ...key, reply }, update: { reply },
        });
      }
      await queueMediaInvites(tx, event, [viewer.id], reply === 'going' ? 'REQUEST' : 'CANCEL');
    });
  }

  if (!viewer.editor) return failure(403, 'Only Media can edit this dashboard.');
  if (command.action !== 'save' && command.action !== 'delete') return failure(400, 'Invalid action.');
  if (id === WELCOME_PANEL_ID && command.action === 'delete') {
    return failure(400, 'Hide the Welcome Panel to remove it from Announcements.');
  }
  const creating = command.action === 'save' && id === undefined && command.updatedAt === undefined;
  if (!creating && (!validId(id) || !command.updatedAt || !isMediaInstant(command.updatedAt))) {
    return failure(400, 'Invalid item version.');
  }
  const input = command.action === 'save' ? command.input : undefined;
  const teamsRequestId = command.action === 'save' ? command.teamsRequestId : undefined;
  if (command.action === 'save') {
    const error = validateMediaInput(command.input, teamsRequestId);
    if (error) return failure(400, error);
    if (id === WELCOME_PANEL_ID && (command.input.kind !== 'announcement' || command.input.featured)) {
      return failure(400, 'The Welcome Panel has its own spot in Highlights.');
    }
    if (command.input.image.startsWith('/') && (!id || !command.input.image.startsWith(`/api/media?cover=${id}&`))) {
      return failure(400, 'Upload the cover for this item.');
    }
  }

  const where = { id, updatedAt: command.updatedAt ? new Date(command.updatedAt) : undefined };
  const original = async (db: Pick<Prisma.TransactionClient, 'mediaPost'>) => {
    if (!id) return null;
    const old = await db.mediaPost.findFirst({ where, select: {
      id: true, kind: true, published: true, title: true, description: true, location: true, url: true, start: true, end: true,
      assets: true, recipientIds: true, inviteOnPublish: true, preset: true, phone: true, eventType: true,
    } });
    if (!old) return conflict();
    if (!input) return old;
    // An older browser must refresh before editing files or invitation rules it cannot display.
    if ((old.assets.length && (!input.files || input.coverFile === undefined)) ||
        ((old.recipientIds.length || old.inviteOnPublish) && !input.audience) ||
        (old.preset && input.preset === undefined) || (old.phone && input.phone === undefined) ||
        (old.eventType !== 'event' && !input.eventType)) return conflict();
    if (teamsRequestId && (old.kind !== 'event' || old.eventType !== 'meeting' || old.published || isTeamsJoinLink(old.url))) {
      return conflict();
    }
    return old;
  };

  const files = [...(input?.files ?? []), ...(input?.coverFile ? [input.coverFile] : [])];
  const prepared = await prepareMediaFiles(files, viewer.id, id);
  const generatedId = !id && teamsRequestId ? meetingPostId(viewer.id, teamsRequestId) : undefined;
  let teamsUrl = '';
  if (input && teamsRequestId) {
    // Never hold a transaction open across a Microsoft request. Check everything
    // we can first and check again at write time in case the roster or post changed.
    if (generatedId && await prisma.mediaPost.findUnique({ where: { id: generatedId }, select: { id: true } })) return conflict();
    const previous = await original(prisma);
    if (previous instanceof NextResponse) return previous;
    const audience = await checkAudience(input);
    if (audience instanceof NextResponse) return audience;
    teamsUrl = await createTeamsLink({
      externalId: `bisu-media-${id ?? generatedId}`, subject: input.title.trim(),
      startDateTime: new Date(input.start).toISOString(), endDateTime: new Date(input.end).toISOString(),
    });
    if (!isTeamsJoinLink(teamsUrl)) return failure(503, 'Microsoft did not return a valid Teams join link. Try again.');
  }
  const result = await prisma.$transaction(async tx => {
    const old = await original(tx);
    if (old instanceof NextResponse) return old;
    if (!input) {
      if (!old || !(await tx.mediaPost.deleteMany({ where })).count) return conflict();
      if (old.kind === 'event') await syncInvitations(tx, old, false, [], []);
    } else {
      const audience = await checkAudience(input, tx);
      if (audience instanceof NextResponse) return audience;
      const { recipients, notify } = audience;
      const fields = postFields({ ...input, url: teamsUrl || input.url }, viewer, recipients);
      if (id && !(await tx.mediaPost.updateMany({ where: { ...where, kind: input.kind }, data: fields })).count) return conflict();
      if (generatedId && !(await tx.mediaPost.createMany({ data: [{ ...fields, id: generatedId }], skipDuplicates: true })).count) {
        return conflict();
      }
      const postId = id ?? generatedId ?? (await tx.mediaPost.create({ data: fields, select: { id: true } })).id;
      await claimMediaFiles(tx, prepared, viewer.id, id);
      if (old?.assets.length) await tx.mediaAsset.deleteMany({ where: { postId } });
      if (prepared.length) await tx.mediaAsset.createMany({ data: prepared.map(file => ({ ...file, postId })) });
      if (input.kind === 'event') {
        if (recipients.length) await tx.mediaRsvp.deleteMany({ where: { postId, userId: { notIn: recipients } } });
        await syncInvitations(tx, { ...fields, id: postId }, fields.published, recipients, notify);
      }
    }
    // Queue deleted objects for expired-upload cleanup too, in case the immediate removal fails.
    const detached = (old?.assets ?? []).filter(asset => !prepared.some(file => file.id === asset.id));
    if (detached.length) await tx.mediaUpload.createMany({
      data: detached.map(({ id, path, name, size, mime, cover }) =>
        ({ id, path, name, size, mime, cover, editorId: viewer.id, cancelled: true })),
    });
    return detached.map(asset => asset.path);
  }, { timeout: 15000 });
  if (result instanceof NextResponse) return result;
  if (result.length) await removeMediaFiles(result).catch(() => undefined);
}

export async function POST(req: NextRequest) {
  try {
    const viewer = await authorizeMedia(req, req.nextUrl.searchParams.get('invitation'));
    if (viewer instanceof NextResponse) return viewer;
    if (req.headers.get('origin') !== req.nextUrl.origin) return failure(403, 'Invalid request origin.');
    if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return failure(415, 'Expected JSON.');
    }
    if (Number(req.headers.get('content-length')) > 700000) return failure(413, 'Upload a smaller image.');
    const command = await req.json().catch(() => null);
    const reminder = req.nextUrl.searchParams.get('reminder');
    if (reminder !== null) {
      if (viewer.invitationId || command?.viewerId !== viewer.id) return missing();
      if (reminder === 'check') {
        if (command.openId !== undefined && !validId(command.openId)) return missing();
        const { claimMediaReminder } = await import('@/lib/mediaReminders');
        return NextResponse.json({ event: await claimMediaReminder(viewer.id, command.openId) }, { headers });
      }
      if (reminder !== 'reply' || command.action !== 'rsvp' || !command.reply) return missing();
      // Even an editor answers as an individual. An active claim, current
      // audience membership and an unanswered event are required.
      const error = await applyCommand(command, { id: viewer.id, editor: false }, true);
      return error ?? NextResponse.json({ saved: true }, { headers });
    }
    const error = await applyCommand(command, viewer);
    if (error) return error;
    return await feed(viewer);
  } catch (error) {
    if (error instanceof MediaTeamsError) return failure(503, error.message);
    if (error instanceof MediaFileError || error instanceof MediaAudienceError) return failure(400, error.message);
    return unavailable();
  }
}
