import 'server-only';
import { DomUtils } from 'htmlparser2';
import { visiblePage } from './bisuPublicDirectory';

export type BisuProfileDetails = {
  phone?: string;
  nmls?: string;
  bio?: string;
  city?: string;
  specialties?: string[];
  languages?: string[];
  licensedStates?: string[];
};

const profilePage = /^https:\/\/www\.bisuhomeloans\.com\/(officer|operations)\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/;
const { getElementsByTagName: elements, nextElementSibling: next, textContent } = DomUtils;
const normalize = (text: string) => text.trim().replace(/\s+/g, ' ');
const label = (node: Parameters<typeof textContent>[0]) => normalize(textContent(node));

function readDetails(html: string, officer: boolean, email: string, name: string): BisuProfileDetails {
  const main = elements('main', visiblePage(html));
  if (main.length !== 1) return {};
  const headings = elements('h1', main[0].children);
  if (headings.length !== 1 || !headings[0].parent) return {};

  // Only use the contact block beside the person's name. The site also
  // displays a central number and a company NMLS outside this block.
  const hero = headings[0].parent.children;
  const links = elements('a', hero).map(link => (link.attribs.href || '').trim().toLowerCase());
  const mail = links.filter(link => link.startsWith('mailto:'));
  if (mail.some(link => link !== 'mailto:' + email)) return {};
  if (officer ? !mail.length : label(headings[0]).toLowerCase() !== normalize(name).toLowerCase()) return {};

  const details: BisuProfileDetails = {};
  const numbers = new Set(links.filter(link => link.startsWith('tel:')));
  if (numbers.size === 1) {
    const digits = [...numbers][0].match(/^tel:(?:\+?1)?(\d{10})$/)?.[1];
    if (digits) details.phone = digits;
  }
  if (officer) {
    const badges = elements('span', hero).map(label);
    const nmls = badges.map(b => b.match(/^NMLS\s*#\s*(\d{1,10})$/i)?.[1]).filter(Boolean);
    if (nmls.length === 1) details.nmls = nmls[0];
    // The other two optional badges are experience and loan counts, both numeric.
    const cities = badges.filter(b => /^[\p{L}][\p{L}\p{M} ,.'’-]{1,95}$/u.test(b));
    if (cities.length === 1) details.city = cities[0];
  }

  const about = elements('h2', main[0].children).find(h => /^About\s/i.test(label(h)));
  const paragraph = about && next(about);
  const bio = paragraph?.name === 'p' ? label(paragraph) : '';
  if (bio && bio.length <= 3000) details.bio = bio;
  for (const heading of elements('h3', main[0].children)) {
    const title = label(heading).toLowerCase();
    const items = next(heading);
    if (items?.name !== 'div') continue;
    const values = elements('span', items.children).map(label).filter(v => v && v.length <= 100);
    if (!values.length || values.length > 60) continue;
    if (title === 'specialties' || title === 'focus areas') details.specialties = values;
    if (title === 'languages') details.languages = values;
    if (title === 'licensed states') details.licensedStates = values;
  }
  return details;
}

export async function fetchBisuProfileDetails(
  profileUrl: string, expectedEmail: string, expectedName: string,
): Promise<BisuProfileDetails> {
  const match = profilePage.exec(profileUrl);
  const email = expectedEmail.trim().toLowerCase();
  if (!match || !/^[a-z0-9._+-]+@bisuhomeloans\.com$/.test(email) || !expectedName.trim()) return {};
  try {
    const response = await fetch(profileUrl, {
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(3000), next: { revalidate: 600 },
    });
    if (!response.ok || !/^text\/html(?:;|$)/i.test(response.headers.get('content-type') || '')) return {};
    return readDetails(await response.text(), match[1] === 'officer', email, expectedName);
  } catch {
    // An unavailable public page must not block the portal's member dialog.
    return {};
  }
}
