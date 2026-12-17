export type MediaKind = 'event' | 'announcement' | 'resource' | 'contact';
// A single versioned announcement backs the editable first slide. Its identity
// stays stable when the Media team changes its headline, artwork or visibility.
export const WELCOME_PANEL_ID = 'e68b8c4c-6f8e-4634-8449-e072efdeee13';
export type Reply = 'going' | 'maybe' | 'declined';

export type MediaInput = {
  kind: MediaKind;
  title: string;
  description: string;
  category: string;
  image: string;
  url: string;
  email: string;
  location: string;
  start: string;
  end: string;
  published: boolean;
  featured: boolean;
};

export type MediaItem = MediaInput & {
  id: string;
  updatedAt: string;
  reply: Reply | null;
  going: number;
  responses?: { name: string; reply: Reply }[];
};

export type MediaFeed = { items: MediaItem[]; loadedAt?: number };
export type MediaCommand =
  | { action: 'save'; id?: string; updatedAt?: string; input: MediaInput }
  | { action: 'delete'; id: string; updatedAt: string }
  | { action: 'rsvp'; id: string; reply: Reply | null };

export function safeMediaLink(value: string): boolean {
  if (typeof value !== 'string' || value.length > 2048 || !/^https:\/\//i.test(value) || /[\s\\]/.test(value)) return false;
  try {
    const url = new URL(value);
    return Boolean(url.hostname && !url.username && !url.password);
  } catch {
    return false;
  }
}

export function safeMediaImage(value: string): boolean {
  if (typeof value !== 'string') return false;
  if (safeMediaLink(value)) return !/\.svgz?$/i.test(new URL(value).pathname);
  if (/^\/api\/media\?cover=[\da-f-]{36}&v=\d+$/.test(value)) return true;
  // A 450 KiB upload encoded in base64. Check the container signature too.
  if (value.length > 614423 || !/^data:image\/(jpeg|webp);base64,[a-zA-Z0-9+/]+={0,2}$/.test(value)) return false;
  const bytes = value.slice(23);
  if (bytes.length < 24 || bytes.length % 4 !== 0) return false;
  if (value.startsWith('data:image/jpeg;')) return bytes.startsWith('/9j/');
  const header = atob(bytes.slice(0, 16));
  return header.startsWith('RIFF') && header.endsWith('WEBP');
}

export function isMediaInstant(value: string): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return false;
  const time = Date.parse(value);
  const normalized = value.includes('.') ? value : value.slice(0, -1) + '.000Z';
  return Number.isFinite(time) && new Date(time).toISOString() === normalized;
}

// Shared by the editor and the API. The latter receives untrusted JSON, so
// validate runtime types even when TypeScript checks the client call site.
export function validateMediaInput(input: MediaInput): string | null {
  if (!input || !['event', 'announcement', 'resource', 'contact'].includes(input.kind) ||
      typeof input.published !== 'boolean' || typeof input.featured !== 'boolean') return 'Choose a valid content type.';
  const { title, description, category, image, url, email, location, start, end, published, kind } = input;
  if ([title, description, category, image, url, email, location, start, end].some(
    value => typeof value !== 'string' || value.includes('\0')
  )) return 'Check the content fields.';
  if (!title.trim() || title.length > 120) return 'Enter a title of up to 120 characters.';
  if (description.length > 4000) return 'Keep the description to 4,000 characters or fewer.';
  if (category.length > 60) return 'Keep the category to 60 characters or fewer.';
  if (location.length > 300) return 'Keep the location to 300 characters or fewer.';
  if (url && !safeMediaLink(url)) return 'Use a valid HTTPS link of up to 2,048 characters.';
  if (image && !safeMediaImage(image)) return 'Use an HTTPS image link or a JPEG or WebP up to 450 KB.';
  if (email && (email.length > 254 || !/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(email))) return 'Enter a valid email address.';
  if (published && kind === 'contact' && !email) return 'Enter a contact email before publishing.';
  if (published && kind === 'resource' && !url) return 'Add a resource link before publishing.';
  if (published && kind === 'event' && (!start || !end)) return 'Set an event start and end before publishing.';
  if ((start && !isMediaInstant(start)) || (end && !isMediaInstant(end))) return 'Check the dates and times.';
  if (start && end && Date.parse(start) >= Date.parse(end)) return 'The end must be after the start.';
  return null;
}
