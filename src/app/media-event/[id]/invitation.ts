import type { MediaFeed, Reply } from '@/lib/media';

// No reply means read. An explicit null clears the response.
export async function requestInvitation(id: string, reply?: Reply | null) {
  const saving = reply !== undefined;
  const response = await fetch('/api/media?invitation=' + encodeURIComponent(id), {
    method: saving ? 'POST' : 'GET',
    headers: saving ? { 'Content-Type': 'application/json' } : undefined,
    body: saving ? JSON.stringify({ action: 'rsvp', id, reply }) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(20000),
  });
  if (response.status === 401) return 'signin';
  if ([403, 404, 410].includes(response.status)) return 'unavailable';
  if (!response.ok) throw new Error('Invitation request failed.');
  const feed: MediaFeed = await response.json();
  if (!Array.isArray(feed.items)) throw new Error('Invalid invitation response.');
  const [item] = feed.items;
  return item?.id === id && item.kind === 'event' && item.published ? item : 'unavailable';
}
