import 'server-only';
import { DomUtils, parseDocument } from 'htmlparser2';

export type TeamProfile = {
  photoUrl?: string;
  profileUrl?: string;
  title?: string;
  nmls?: string;
};

const origin = 'https://www.bisuhomeloans.com';
const hiddenTags = new Set(['script', 'style', 'head', 'template', 'noscript', 'iframe', 'svg', 'object']);
const portrait = /^\/officers\/[a-z0-9_-]+\.(?:png|jpe?g|webp|avif)$/i;

function websitePath(url: string) {
  return url.replace(/^https:\/\/(?:www\.)?bisuhomeloans\.com(?=\/)/i, '');
}

// Only the website's own headshots, never arbitrary URLs from an image proxy.
function photoUrl(src: string) {
  const path = websitePath(src);
  if (portrait.test(path)) return origin + path;
  if (!path.startsWith('/_next/image?')) return undefined;
  const params = new URLSearchParams(path.slice(path.indexOf('?') + 1));
  const file = websitePath(params.get('url') || '');
  const width = params.get('w') || '';
  const quality = params.get('q') || '';
  if (!portrait.test(file) || params.getAll('url').length !== 1) return undefined;
  if (!/^\d{2,4}$/.test(width) || !/^(?:[1-9]\d?|100)$/.test(quality)) return origin + file;
  return origin + '/_next/image?' + new URLSearchParams({ url: file, w: width, q: quality });
}

// The published directory includes website-only profiles and photo overrides.
// Only consume rendered contact cards. Never read scripts, drafts or app state.
function readCards(html: string): Record<string, TeamProfile> {
  const { children } = parseDocument(html);
  const hidden = DomUtils.findAll(({ name, attribs }) =>
    hiddenTags.has(name) || 'hidden' in attribs || attribs['aria-hidden'] === 'true' ||
    /(?:^|\s)hidden(?:\s|$)/.test(attribs.class || '') ||
    /(?:display:\s*none|visibility:\s*hidden)/i.test(attribs.style || ''), children);
  hidden.forEach(DomUtils.removeElement);

  const entries = new Map<string, TeamProfile>();
  const seen = new Set<string>();
  for (const card of DomUtils.getElementsByTagName('a', children)) {
    const path = websitePath(card.attribs.href || '');
    if (!/^\/officer\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/.test(path)) continue;
    const paragraphs = DomUtils.getElementsByTagName('p', card.children)
      .map(node => DomUtils.textContent(node).trim());
    const [title, contact] = paragraphs;
    const email = contact?.toLowerCase();
    if (!email || !/^[a-z0-9_.+-]+@bisuhomeloans\.com$/.test(email)) continue;
    if (seen.has(email)) {
      entries.delete(email);
      continue;
    }
    seen.add(email);
    const image = DomUtils.getElementsByTagName('img', card.children)[0];
    const photo = photoUrl(image?.attribs.src || '');
    const nmls = DomUtils.textContent(card).match(/NMLS\s*#\s*(\d{1,10})(?!\d)/i)?.[1];
    entries.set(email, {
      profileUrl: origin + path,
      ...(photo && { photoUrl: photo }),
      ...(title && title.length <= 100 && { title }),
      ...(nmls && { nmls }),
    });
  }
  return Object.fromEntries(entries);
}

export async function getBisuPublicDirectory(): Promise<Record<string, TeamProfile>> {
  try {
    const response = await fetch(origin + '/officer', {
      redirect: 'error',
      credentials: 'omit',
      next: { revalidate: 600 },
      signal: AbortSignal.timeout(1800),
    });
    if (!response.ok || !response.headers.get('content-type')?.toLowerCase().startsWith('text/html')) return {};
    return readCards(await response.text());
  } catch {
    // Team remains fully usable with portal contact details and initials.
    return {};
  }
}
