import 'server-only';
import { Prisma } from '@prisma/client';
import type { MediaEventType } from './media';
import { prisma } from './prisma';

type Reminder = {
  id: string;
  title: string;
  location: string;
  start: Date;
  eventType: MediaEventType;
  reminderHours: number;
  description: string;
};

/** The caller supplies the authenticated staff user's id, never a preview audience. */
export async function claimMediaReminder(userId: string, openId?: string, db: Pick<Prisma.TransactionClient, '$queryRaw'> = prisma): Promise<Reminder | null> {
  if (!userId || openId === '') return null;
  const eligible = Prisma.sql`
    SELECT p.id, p.title, p.location, p."start", p."eventType", p."reminderHours", p.description
    FROM public."MediaPost" p
    LEFT JOIN bisu_media.reminder_views v ON v.post_id = p.id AND v.user_id = ${userId}
    WHERE p.published AND p.kind = 'event' AND p."reminderHours" IN (1, 2, 4, 8, 12, 24)
      AND p."start" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AND p."end" > p."start"
      AND (cardinality(p."recipientIds") = 0 OR ${userId} = ANY(p."recipientIds"))
      AND NOT EXISTS (
        SELECT 1 FROM public."MediaRsvp" r WHERE r."postId" = p.id AND r."userId" = ${userId}
      )`;

  // Recheck the visible dialog without consuming a second interval or another event.
  if (openId !== undefined) {
    const [current] = await db.$queryRaw<Reminder[]>`
      ${eligible} AND p.id = ${openId} AND v.shown_at IS NOT NULL
    `;
    return current ?? null;
  }

  // A concurrent tab may see the same due row. Only the upsert winner can
  // return it. SKIP LOCKED defers events while an RSVP or edit holds the post.
  const [claimed] = await db.$queryRaw<Reminder[]>`
    WITH due AS (
      ${eligible}
        AND (v.shown_at IS NULL OR v.shown_at <= CURRENT_TIMESTAMP - p."reminderHours" * INTERVAL '1 hour')
      ORDER BY p."start", p.id
      LIMIT 1 FOR SHARE OF p SKIP LOCKED
    ), claimed AS (
      INSERT INTO bisu_media.reminder_views AS seen (post_id, user_id, shown_at)
      SELECT id, ${userId}, CURRENT_TIMESTAMP FROM due
      ON CONFLICT (post_id, user_id) DO UPDATE SET shown_at = EXCLUDED.shown_at
      WHERE seen.shown_at <= EXCLUDED.shown_at - (SELECT "reminderHours" FROM due) * INTERVAL '1 hour'
      RETURNING post_id
    )
    SELECT due.* FROM due JOIN claimed ON claimed.post_id = due.id
  `;
  return claimed ?? null;
}
