import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { claimMediaReminder } from './mediaReminders';

const query = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('./prisma', () => ({ prisma: { $queryRaw: query } }));

const event = {
  id: 'post-1', title: 'Team lunch', location: 'Office', start: new Date('2099-01-01T20:00:00Z'),
  eventType: 'event', reminderHours: 1, description: 'Bring a guest.',
};

function statement() {
  const [parts, ...params] = query.mock.calls[0];
  const { text, values } = Prisma.sql(parts, ...params);
  return { text: text.replace(/\s+/g, ' '), values };
}

describe('personal RSVP reminders', () => {
  beforeEach(() => { query.mockReset().mockResolvedValue([]); });

  it.each([undefined, 'post-1'])('applies publication, audience, start time and any-reply checks for %s', async id => {
    expect(await claimMediaReminder('staff-1', id)).toBeNull();
    const { text, values } = statement();
    expect(text).toContain("p.published AND p.kind = 'event'");
    expect(text).toContain('p."reminderHours" IN (1, 2, 4, 8, 12, 24)');
    expect(text).toContain('p."start" > (CURRENT_TIMESTAMP AT TIME ZONE');
    expect(text).toContain('cardinality(p."recipientIds") = 0 OR');
    expect(text).toContain('ANY(p."recipientIds")');
    expect(text).toContain('NOT EXISTS ( SELECT 1 FROM public."MediaRsvp"');
    expect(text).not.toContain('reply');
    expect(text).not.toContain('staff-1');
    expect(values.slice(0, 3)).toEqual(['staff-1', 'staff-1', 'staff-1']);
  });

  it('selects one due event and only returns a successful per-user upsert', async () => {
    query.mockResolvedValueOnce([event]);
    expect(await claimMediaReminder('staff-1')).toEqual(event);
    expect(query).toHaveBeenCalledOnce();
    const { text } = statement();
    expect(text).toContain('v.shown_at IS NULL OR v.shown_at <= CURRENT_TIMESTAMP');
    expect(text).toContain('ORDER BY p."start", p.id LIMIT 1 FOR SHARE OF p SKIP LOCKED');
    expect(text).toContain('ON CONFLICT (post_id, user_id) DO UPDATE');
    expect(text).toContain('WHERE seen.shown_at <= EXCLUDED.shown_at - (SELECT "reminderHours" FROM due)');
    expect(text).toContain('JOIN claimed ON claimed.post_id = due.id');
  });

  it('revalidates an already claimed event for this viewer without refreshing its clock', async () => {
    query.mockResolvedValueOnce([event]);
    expect(await claimMediaReminder('staff-1', event.id)).toEqual(event);
    const { text, values } = statement();
    expect(text).toContain('v.user_id =');
    expect(text).toContain('AND p.id =');
    expect(text).toContain('AND v.shown_at IS NOT NULL');
    expect(values.at(-1)).toBe(event.id);
    expect(text).not.toMatch(/INSERT|UPDATE|DELETE/);
  });

  it('never claims on an empty user or revalidation key', async () => {
    expect(await claimMediaReminder('')).toBeNull();
    expect(await claimMediaReminder('staff-1', '')).toBeNull();
    expect(query).not.toHaveBeenCalled();
  });
});
