import { hasMediaAudience, validMediaAudience } from './mediaAudienceRules';
import { bisuPresets } from './bisuArtwork';

export type MediaKind = 'event' | 'announcement' | 'resource' | 'contact';
// A single versioned announcement backs the editable first slide. Its identity
// stays stable when the Media team changes its headline, artwork or visibility.
export const WELCOME_PANEL_ID = 'e68b8c4c-6f8e-4634-8449-e072efdeee13';
export type Reply = 'going' | 'maybe' | 'declined';
export type MediaFile = { id: string; name: string; mime: string; size: number; cover: boolean };
export type MediaAudience = { roles: string[]; teams: string[]; branches: string[]; people: string[] };
export const eventTypes = ['event', 'meeting', 'holiday', 'training', 'social'] as const;
export const reminderIntervals = [0, 1, 2, 4, 8, 12, 24] as const;
export type MediaEventType = typeof eventTypes[number];
export const mediaPresets = [
  'teams', 'microsoft', 'meeting', 'christmas', 'halloween', 'holiday', 'federal',
  'dinner', 'awards', 'gift', 'camera', 'city', 'celebrate', ...bisuPresets,
];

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
  phone?: string;
  preset?: string;
  eventType?: MediaEventType;
  audience?: MediaAudience;
  recipientIds?: string[];
  emailIds?: string[];
  inviteOnPublish?: boolean;
  reminderHours?: number;
  files?: MediaFile[];
  coverFile?: MediaFile | null;
};

export type MediaItem = MediaInput & {
  id: string;
  updatedAt: string;
  reply: Reply | null;
  going: number;
  responses?: { name: string; reply: Reply }[];
  inviteStatus?: { pending: number; sent: number; skipped: number; failed: number };
};

export type MediaFeed = { items: MediaItem[]; loadedAt?: number };
export type MediaCommand =
  | { action: 'save'; id?: string; updatedAt?: string; input: MediaInput; teamsRequestId?: string }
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

export function isTeamsJoinLink(value: string): boolean {
  if (!safeMediaLink(value)) return false;
  const { hostname, port, pathname } = new URL(value);
  if (port || !['teams.microsoft.com', 'teams.cloud.microsoft', 'teams.live.com'].includes(hostname)) return false;
  return /^\/(?:meet\/[a-z0-9_-]+|l\/meetup-join\/[^/]+(?:\/\d+)?)\/?$/i.test(pathname);
}

export function safeMediaImage(value: string): boolean {
  if (typeof value !== 'string') return false;
  if (safeMediaLink(value)) return !/\.svgz?$/i.test(new URL(value).pathname);
  if (/^\/api\/media\/files\?id=[\da-f-]{36}$/.test(value)) return true;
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
export function validateMediaInput(input: MediaInput, teamsRequestId?: string): string | null {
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
  if (image && (!safeMediaImage(image) || image.startsWith('/api/media/files'))) return 'Choose an image or use an HTTPS image link.';
  const { files = [], coverFile, preset = '', phone = '', audience, eventType = 'event', inviteOnPublish = false } = input;
  if (!Array.isArray(files) || files.length > 100 || (kind !== 'resource' && files.length) ||
      files.some(f => f?.cover !== false) || (coverFile != null && coverFile.cover !== true)) return 'Check your cover photo and album files.';
  if (typeof preset !== 'string' || (preset && !mediaPresets.includes(preset))) return 'Choose a thumbnail.';
  if (Number(!!image) + Number(!!coverFile) + Number(!!preset) > 1) return 'Choose only one cover.';
  if (typeof phone !== 'string' || (phone && (phone.length > 40 || !/^\+?[\d(][\d(). -]{5,29}(?: (?:ext\.?|x) ?\d{1,6})?$/i.test(phone) ||
    phone.replace(/\D/g, '').length < 7))) return 'Enter a valid phone number.';
  if (!eventTypes.includes(eventType) || typeof inviteOnPublish !== 'boolean') return 'Choose an event type.';
  if (input.reminderHours !== undefined && (kind !== 'event' || !reminderIntervals.some(h => h === input.reminderHours)))
    return 'Choose a valid RSVP reminder frequency.';
  if (audience !== undefined && !validMediaAudience(audience)) return 'Check your audience selection.';
  for (const ids of [input.recipientIds, input.emailIds]) {
    if (ids !== undefined && (!Array.isArray(ids) || ids.length > 5000 || new Set(ids).size !== ids.length ||
        ids.some(id => typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)))) return 'Check your recipients.';
  }
  if (published && kind === 'event' && (inviteOnPublish || eventType === 'meeting') &&
      (!audience || !hasMediaAudience(audience))) return 'Choose who should receive calendar invitations.';
  const publishMeeting = published && kind === 'event' && eventType === 'meeting';
  if (teamsRequestId !== undefined) {
    if (!publishMeeting || url || typeof teamsRequestId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(teamsRequestId)) {
      return 'Check the request to create a Teams meeting.';
    }
  } else if (publishMeeting && !isTeamsJoinLink(url)) {
    return 'Choose automatic link creation or enter a valid Microsoft Teams join link.';
  }
  if (email && (email.length > 254 || !/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(email))) return 'Enter a valid email address.';
  if (published && kind === 'contact' && !email) return 'Enter a contact email before publishing.';
  if (published && kind === 'resource' && !url && !files.length) return 'Upload photos or videos, or add a resource link before publishing.';
  if (published && kind === 'event' && (!start || !end)) return 'Set an event start and end before publishing.';
  if ((start && !isMediaInstant(start)) || (end && !isMediaInstant(end))) return 'Check the dates and times.';
  if (start && end && Date.parse(start) >= Date.parse(end)) return 'The end must be after the start.';
  return null;
}
