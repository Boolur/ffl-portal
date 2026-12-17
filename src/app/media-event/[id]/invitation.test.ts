import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestInvitation } from './invitation';

const fetchInvitation = vi.fn();
const event = { id: 'single-event', kind: 'event', published: true, reply: null };

describe('Event invitation', () => {
  beforeEach(() => { vi.stubGlobal('fetch', fetchInvitation); });
  afterEach(() => { vi.unstubAllGlobals(); fetchInvitation.mockReset(); });

  it('reads only the selected event without caching', async () => {
    fetchInvitation.mockResolvedValue(Response.json({ items: [event] }));
    await expect(requestInvitation(event.id)).resolves.toEqual(event);
    expect(fetchInvitation).toHaveBeenCalledWith('/api/media?invitation=single-event',
      expect.objectContaining({ method: 'GET', cache: 'no-store', body: undefined }));
  });

  it.each(['going', 'maybe', 'declined', null] as const)('posts an explicit %s RSVP to the same event', async reply => {
    const updated = { ...event, reply };
    fetchInvitation.mockResolvedValue(Response.json({ items: [updated] }));
    await expect(requestInvitation(event.id, reply)).resolves.toEqual(updated);
    expect(fetchInvitation).toHaveBeenCalledWith('/api/media?invitation=single-event', expect.objectContaining({
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'rsvp', id: event.id, reply }),
    }));
  });

  it('handles an expired session separately from a network failure', async () => {
    fetchInvitation.mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(requestInvitation(event.id)).resolves.toBe('signin');
    await expect(requestInvitation(event.id)).rejects.toThrow();
  });

  it('hides expired, deleted, inaccessible, or mismatched events', async () => {
    for (const response of [
      new Response(null, { status: 404 }), new Response(null, { status: 403 }),
      Response.json({ items: [] }), Response.json({ items: [{ ...event, id: 'another' }] }),
      Response.json({ items: [{ ...event, published: false }] }),
    ]) {
      fetchInvitation.mockResolvedValueOnce(response);
      await expect(requestInvitation(event.id)).resolves.toBe('unavailable');
    }
  });
});
