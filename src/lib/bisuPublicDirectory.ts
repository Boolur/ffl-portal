import 'server-only';
import { DomUtils, parseDocument } from 'htmlparser2';

export type TeamProfile = {
  name?: string;
  email?: string;
  bio?: string;
  phone?: string;
  photoUrl?: string;
  fallbackPhotoUrl?: string;
  profileUrl?: string;
  title?: string;
  nmls?: string;
};

const origin = 'https://www.bisuhomeloans.com';
const hiddenTags = new Set(['script', 'style', 'head', 'template', 'noscript', 'iframe', 'svg', 'object']);
const portrait = /^\/(?:officers|team|operations)\/[a-z0-9_-]+\.(?:png|jpe?g|webp|avif)$/i;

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
  return origin + '/_next/image?' + new URLSearchParams({ url: file, w: Number(width) > 640 ? '640' : width, q: quality });
}

// The published directory includes website-only profiles and photo overrides.
// Only consume rendered contact cards. Never read scripts, drafts or app state.
export function visiblePage(html: string) {
  const { children } = parseDocument(html);
  const hidden = DomUtils.findAll(({ name, attribs }) =>
    hiddenTags.has(name) || 'hidden' in attribs || attribs['aria-hidden'] === 'true' ||
    /(?:^|\s)hidden(?:\s|$)/.test(attribs.class || '') ||
    /(?:display:\s*none|visibility:\s*hidden)/i.test(attribs.style || ''), children);
  hidden.forEach(DomUtils.removeElement);
  return children;
}

function readCards(html: string): Record<string, TeamProfile> {
  const children = visiblePage(html);
  const entries = new Map<string, TeamProfile>();
  const seen = new Set<string>();
  for (const card of DomUtils.getElementsByTagName('a', children)) {
    const path = websitePath(card.attribs.href || '');
    if (!/^\/officer\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/.test(path)) continue;
    const paragraphs = DomUtils.getElementsByTagName('p', card.children)
      .map(node => DomUtils.textContent(node).trim());
    const [title, contact, bio] = paragraphs;
    const name = DomUtils.getElementsByTagName('h3', card.children).map(h => DomUtils.textContent(h).trim())[0];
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
      email,
      ...(name && name.length <= 100 && { name }),
      ...(bio && bio.length <= 3000 && { bio }),
      ...(photo && { photoUrl: photo }),
      ...(title && title.length <= 100 && { title }),
      ...(nmls && { nmls }),
    });
  }
  return Object.fromEntries(entries);
}

export function directoryName(name: string) {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

// The operations and leadership pages do not publish work emails on the cards.
// Index only complete, unambiguous names with a corresponding website slug.
function readStaff(html: string, leadership: boolean) {
  const entries = new Map<string, TeamProfile | null>();
  const cards = DomUtils.getElementsByTagName(leadership ? 'button' : 'a', visiblePage(html));
  for (const card of cards) {
    const headings = DomUtils.getElementsByTagName('h3', card.children);
    if (headings.length !== 1) continue;
    const name = DomUtils.textContent(headings[0]).trim();
    const key = directoryName(name);
    if (!key.includes(' ') || key.length > 100) continue;
    const slug = key.replace(/[^a-z0-9]+/g, '-');
    const image = DomUtils.getElementsByTagName('img', card.children)[0];
    const photo = photoUrl(image?.attribs.src || '');
    const paragraphs = DomUtils.getElementsByTagName('p', card.children).map(p => DomUtils.textContent(p).trim());
    let profileUrl, title, bio;
    if (leadership) {
      let section = card.parent;
      while (section && (!('attribs' in section) || !['leadership', 'founders'].includes(section.attribs.id))) {
        section = section.parent;
      }
      if (!section || !('attribs' in section) || !photo || directoryName(image?.attribs.alt || '') !== key) continue;
      const src = new URL(photo);
      const file = src.searchParams.get('url') || src.pathname;
      if (file.slice(0, file.lastIndexOf('.')) !== '/team/' + slug) continue;
      profileUrl = origin + '/team#' + section.attribs.id;
      // A single text badge beside the heading contains the title.
      const badges = DomUtils.getElementsByTagName('div', card.children)
        .filter(div => div.children.every(child => child.type === 'text' || child.type === 'comment'))
        .map(div => DomUtils.textContent(div).trim()).filter(Boolean);
      if (badges.length !== 1) continue;
      title = badges[0];
      bio = paragraphs[0];
    } else {
      const path = websitePath(card.attribs.href || '').replace(/\/$/, '');
      if (path !== '/operations/' + slug) continue;
      profileUrl = origin + path;
      [title, bio] = paragraphs;
    }
    if (!title || title.length > 100) continue;
    entries.set(key, entries.has(key) ? null : {
      name, title, profileUrl,
      ...(photo && { photoUrl: photo }),
      ...(bio && bio.length <= 3000 && { bio }),
    });
  }
  return entries;
}

async function readWebsite(path: '/officer' | '/operations' | '/team') {
  try {
    const response = await fetch(origin + path, {
      redirect: 'error',
      credentials: 'omit',
      next: { revalidate: 600 },
      signal: AbortSignal.timeout(1800),
    });
    if (!response.ok || !response.headers.get('content-type')?.toLowerCase().startsWith('text/html')) return '';
    return await response.text();
  } catch {
    // Team remains fully usable with portal contact details and initials.
    return '';
  }
}

export async function getBisuPublicDirectory(): Promise<Record<string, TeamProfile>> {
  return readCards(await readWebsite('/officer'));
}

export async function getBisuStaffDirectory() {
  const [team, operations] = await Promise.all([readWebsite('/team'), readWebsite('/operations')]);
  const staff = readStaff(operations, false);
  for (const [key, leader] of readStaff(team, true)) {
    const operator = staff.get(key);
    // Retain the individual operations profile when the same leader has both.
    if (operator && leader && operator.title === leader.title) continue;
    staff.set(key, staff.has(key) ? null : leader);
  }
  return staff;
}
