import type { MediaFeed, MediaEventType, MediaItem } from './media';
import { validMediaAudience } from './mediaAudienceRules';
import { prisma } from '@/lib/prisma';

export type Viewer = { id: string; editor: boolean; invitationId?: string; restricted?: boolean };

export function visibility({ id, editor, invitationId, restricted }: Viewer) {
  if (invitationId) return {
    id: invitationId, published: true, kind: 'event' as const, end: { gt: new Date() },
    OR: [{ recipientIds: { has: id } }, {
      recipientIds: { isEmpty: true },
      ...(restricted ? { responses: { some: { userId: id } } } : {}),
    }],
  };
  return editor ? {} : {
    published: true,
    AND: [{ OR: [{ recipientIds: { isEmpty: true } }, { recipientIds: { has: id } }] }],
    OR: [{ kind: { not: 'event' as const } }, { end: { gt: new Date() } }],
  };
}

async function inviteSummary(ids: string[]) {
  const result = new Map<string, NonNullable<MediaItem['inviteStatus']>>();
  if (!ids.length) return result;
  const deliveries = await prisma.mediaInvite.findMany({
    where: { postId: { in: ids } }, orderBy: { revision: 'desc' }, distinct: ['postId', 'userId'],
    select: { postId: true, userId: true, state: true, method: true },
  });
  for (const { postId, state, method } of deliveries) {
    if (method !== 'REQUEST') continue;
    const stats = result.get(postId) ?? { pending: 0, sent: 0, skipped: 0, failed: 0 };
    if (state === 'queued' || state === 'sending') stats.pending++;
    else if (state === 'sent') stats.sent++;
    else if (state === 'skipped') stats.skipped++;
    else stats.failed++;
    result.set(postId, stats);
  }
  return result;
}

// Callers verify the active account and the staff, editor or single-event scope.
export async function loadMediaFeed(viewer: Viewer): Promise<MediaFeed> {
  // Keep image bytes out of the list, including after each RSVP. Staff queries
  // only read the viewer's own reply and an anonymous count of those attending.
  const rows = await prisma.mediaPost.findMany({
    where: visibility(viewer),
    orderBy: [{ featured: 'desc' }, { updatedAt: 'desc' }, { id: 'asc' }],
    select: {
      id: true, kind: true, title: true, description: true, category: true,
      url: true, location: true, email: true, start: true, end: true, featured: true,
      published: true, updatedAt: true, imageType: true, imageUrl: true,
      phone: true, preset: true, eventType: true, audience: viewer.editor, recipientIds: viewer.editor,
      inviteOnPublish: viewer.editor, reminderHours: viewer.editor,
      assets: {
        orderBy: { position: 'asc' },
        select: { id: true, name: true, mime: true, size: true, cover: true },
      },
      _count: { select: { responses: { where: { reply: 'going' } } } },
      responses: {
        where: viewer.editor ? {} : { userId: viewer.id },
        select: { reply: true, userId: true, user: viewer.editor && { select: { name: true } } },
      },
    },
  });
  const invites = await inviteSummary(viewer.editor ? rows.filter(row => row.kind === 'event').map(row => row.id) : []);
  const items = rows.map(({ imageType, imageUrl, start, end, updatedAt, responses, _count, assets,
    audience, recipientIds, inviteOnPublish, eventType, ...item }) => {
    const coverFile = assets.find(file => file.cover);
    const files = assets.filter(file => !file.cover);
    const fallback = !item.preset && !imageType && !imageUrl &&
      files.find(file => /^image\/(jpeg|png|gif|webp|avif)$/.test(file.mime));
    const photo = coverFile || fallback;
    return {
      ...item,
      ...(eventType && { eventType: eventType as MediaEventType }),
      ...(coverFile && { coverFile }),
      ...(files.length > 0 && { files }),
      start: start?.toISOString() || '',
      end: end?.toISOString() || '',
      updatedAt: updatedAt.toISOString(),
      image: viewer.restricted ? '' : photo ? '/api/media/files?id=' + photo.id :
        imageType ? `/api/media?cover=${item.id}&v=${updatedAt.getTime()}` : imageUrl,
      going: _count.responses,
      reply: responses.find(r => r.userId === viewer.id)?.reply ?? null,
      ...(viewer.editor ? {
        audience: validMediaAudience(audience) ? audience : undefined,
        recipientIds, inviteOnPublish, inviteStatus: invites.get(item.id),
        responses: responses.map(r => ({ name: r.user.name, reply: r.reply })),
      } : {}),
    };
  });
  return { items, loadedAt: Date.now() };
}
