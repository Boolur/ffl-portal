import { UserRole } from '@prisma/client';
import { getToken } from 'next-auth/jwt';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { decodePortalSession } from '@/lib/sessionGeneration';
import { mediaWorkspaceAvailable } from '@/lib/mediaFeature';
import { mediaAccess, mediaAccessFields } from '@/lib/mediaPilot';
import { loadMediaFeed, visibility, type Viewer } from '@/lib/mediaFeed';
import {
  isMediaInstant, validateMediaInput, WELCOME_PANEL_ID,
  type MediaCommand, type MediaInput,
} from '@/lib/media';

const headers = { 'Cache-Control': 'private, no-store' };
const failure = (status: number, error: string) => NextResponse.json({ error }, { status, headers });
const unavailable = () => failure(503, 'Media and events are temporarily unavailable. Please try again.');
const missing = () => failure(404, 'Content not found.');
const conflict = () => failure(409, 'This item changed or was removed. Refresh before saving.');
const validId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value);

async function authorize(req: NextRequest): Promise<Viewer | NextResponse> {
  if (!mediaWorkspaceAvailable()) return missing();
  const token = await getToken({ req, decode: decodePortalSession });
  if (!token?.id) return failure(401, 'Sign in required.');
  const role = (token.activeRole || token.role) as UserRole;
  const user = await prisma.user.findUnique({
    where: { id: token.id }, select: mediaAccessFields,
  });
  const access = mediaAccess(user, role);
  if (!access) return failure(403, 'Access denied.');
  return { id: token.id, editor: access === 'editor' };
}

async function feed(viewer: Viewer) {
  return NextResponse.json(await loadMediaFeed(viewer), { headers });
}

export async function GET(req: NextRequest) {
  try {
    const viewer = await authorize(req);
    if (viewer instanceof NextResponse) return viewer;
    const id = req.nextUrl.searchParams.get('cover');
    if (id === null) return await feed(viewer);
    if (!validId(id)) return missing();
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

function postFields(input: MediaInput, viewer: Viewer) {
  // Whitelist fields so request JSON cannot set authorship or write relations.
  return {
    updatedById: viewer.id, title: input.title.trim(), kind: input.kind,
    description: input.description.trim(), category: input.category.trim(),
    url: input.url, location: input.location.trim(), email: input.email,
    start: input.kind === 'event' && input.start ? new Date(input.start) : null,
    end: input.kind === 'event' && input.end ? new Date(input.end) : null,
    published: input.published, featured: input.featured,
    imageUrl: '', ...imageFields(input.image),
  };
}

async function applyCommand(command: MediaCommand, viewer: Viewer) {
  if (!command || typeof command !== 'object') return failure(400, 'Invalid request.');
  const { id } = command;
  if (command.action === 'rsvp') {
    const { reply } = command;
    if (!validId(id) || (reply !== null && !['going', 'maybe', 'declined'].includes(reply))) {
      return failure(400, 'Choose a valid response.');
    }
    // A concurrent unpublish, reschedule or deletion must not slip between
    // checking the event and committing the response.
    return prisma.$transaction(async tx => {
      const event = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "MediaPost"
        WHERE id = ${id} AND published AND kind = 'event' AND "end" > ${new Date()} FOR SHARE
      `;
      if (!event.length) return failure(409, 'This event is no longer accepting responses.');
      const key = { postId: id, userId: viewer.id };
      if (reply === null) {
        await tx.mediaRsvp.deleteMany({ where: key });
      } else {
        await tx.mediaRsvp.upsert({
          where: { postId_userId: key }, create: { ...key, reply }, update: { reply },
        });
      }
    });
  }

  if (!viewer.editor) return failure(403, 'Only Media can edit this dashboard.');
  if (command.action !== 'save' && command.action !== 'delete') return failure(400, 'Invalid action.');
  if (id === WELCOME_PANEL_ID && command.action === 'delete') {
    return failure(400, 'Hide the Welcome Panel to remove it from Announcements.');
  }
  if (command.action === 'save') {
    const error = validateMediaInput(command.input);
    if (error) return failure(400, error);
    if (id === WELCOME_PANEL_ID && (command.input.kind !== 'announcement' || command.input.featured)) {
      return failure(400, 'The Welcome Panel has its own spot in Highlights.');
    }
    if (command.input.image.startsWith('/') && (!id || !command.input.image.startsWith(`/api/media?cover=${id}&`))) {
      return failure(400, 'Upload the cover for this item.');
    }
    if (id === undefined && command.updatedAt === undefined) {
      await prisma.mediaPost.create({ data: postFields(command.input, viewer), select: { id: true } });
      return;
    }
  }

  if (!validId(id) || !command.updatedAt || !isMediaInstant(command.updatedAt)) return failure(400, 'Invalid item version.');
  const where = { id, updatedAt: new Date(command.updatedAt) };
  const result = command.action === 'delete'
    ? await prisma.mediaPost.deleteMany({ where })
    : await prisma.mediaPost.updateMany({
        where: { ...where, kind: command.input.kind }, data: postFields(command.input, viewer),
      });
  if (!result.count) return conflict();
}

export async function POST(req: NextRequest) {
  try {
    const viewer = await authorize(req);
    if (viewer instanceof NextResponse) return viewer;
    if (req.headers.get('origin') !== req.nextUrl.origin) return failure(403, 'Invalid request origin.');
    if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return failure(415, 'Expected JSON.');
    }
    if (Number(req.headers.get('content-length')) > 700000) return failure(413, 'Upload a smaller image.');
    const command = await req.json().catch(() => null);
    const error = await applyCommand(command, viewer);
    if (error) return error;
    return await feed(viewer);
  } catch {
    return unavailable();
  }
}
