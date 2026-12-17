import type { MediaFeed } from './media';
import { prisma } from '@/lib/prisma';

export type Viewer = { id: string; editor: boolean };

export function visibility({ editor }: Viewer) {
  return editor ? {} : {
    published: true,
    OR: [{ kind: { not: 'event' as const } }, { end: { gt: new Date() } }],
  };
}

// Both callers verify the active account and its pilot access before reading.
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
      _count: { select: { responses: { where: { reply: 'going' } } } },
      responses: {
        where: viewer.editor ? {} : { userId: viewer.id },
        select: { reply: true, userId: true, user: viewer.editor && { select: { name: true } } },
      },
    },
  });
  const items = rows.map(({ imageType, imageUrl, start, end, updatedAt, responses, _count, ...item }) => ({
    ...item,
    start: start?.toISOString() || '',
    end: end?.toISOString() || '',
    updatedAt: updatedAt.toISOString(),
    image: imageType ? `/api/media?cover=${item.id}&v=${updatedAt.getTime()}` : imageUrl,
    going: _count.responses,
    reply: responses.find(r => r.userId === viewer.id)?.reply ?? null,
    ...(viewer.editor ? { responses: responses.map(r => ({ name: r.user.name, reply: r.reply })) } : {}),
  }));
  return { items, loadedAt: Date.now() };
}
