import 'server-only';
import { directoryName, getBisuPublicDirectory, getBisuStaffDirectory, type TeamProfile } from './bisuPublicDirectory';
import { getSupabaseAdmin } from './supabaseAdmin';
import { toBisuPublicEmail } from './websitePublicContact';
import { canViewTeamDirectory } from './teamAccess';

const bucket = 'bisu-team-portraits';
const object = 'directory-v1.json';
export const importLimit = 950_000;
type Contact = { name: string; email: string; role: string; active?: boolean };
type Listing = { email: string; name: string; webp?: string };
const normalize = (email: string) => email.trim().toLowerCase();
const workEmail = /^[a-z0-9._+-]+@bisuhomeloans\.com$/;

// Keep unrelated domains out of the website's legacy alias conversion.
// Never assign an address shared by two active accounts to either one.
function accounts(members: Contact[]) {
  const byEmail = new Map<string, Contact | null>();
  for (const member of members) {
    if (member.active === false || !canViewTeamDirectory(member.role)) continue;
    const raw = normalize(member.email);
    if (!/^[a-z0-9._+-]+@(?:federalfirstlending|bisuhomeloans)\.com$/.test(raw)) continue;
    const email = toBisuPublicEmail(raw);
    byEmail.set(email, byEmail.has(email) ? null : member);
  }
  return byEmail;
}

function validPortrait(webp: string) {
  if (webp.length > 40_000 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(webp)) return false;
  const file = Buffer.from(webp, 'base64');
  return file.length > 24 && file.toString('latin1', 0, 4) === 'RIFF' &&
    file.readUInt32LE(4) === file.length - 8 &&
    /^WEBPVP8[ LX]$/.test(file.toString('latin1', 8, 16));
}

// A snapshot contains only work-directory names, work emails and small WebP
// thumbnails. Never deserialize links or privileges from an import.
function parseListings(text: string) {
  const input: unknown = JSON.parse(text);
  if (!Array.isArray(input) || input.length > 500) throw Error('Invalid directory');
  const rows = new Map<string, Listing>();
  for (const row of input) {
    if (!row || typeof row.email !== 'string' || typeof row.name !== 'string' ||
      !workEmail.test(row.email) || rows.has(row.email) ||
      !/^[\p{L}\p{M} .’'-]{2,100}$/u.test(row.name) ||
      (row.webp !== undefined && (typeof row.webp !== 'string' || !validPortrait(row.webp)))) {
      throw Error('Invalid contact');
    }
    rows.set(row.email, { name: row.name.trim(), email: row.email, webp: row.webp });
  }
  return rows;
}

// For old addresses, require a corroborating name before showing a new contact.
function samePerson(member: Contact, row: Listing) {
  if (normalize(member.email) === row.email) return true;
  const tokens = (s: string) => s.trim().toLowerCase().split(/\s+/);
  const a = tokens(member.name);
  const b = tokens(row.name);
  return a.length > 1 && b.length > 1 && a[0][0] === b[0][0] && a.at(-1) === b.at(-1);
}

async function storage(create: boolean) {
  const client = getSupabaseAdmin().storage;
  let result = await client.getBucket(bucket);
  if (create && !result.data) {
    const created = await client.createBucket(bucket, { public: false, fileSizeLimit: importLimit,
      allowedMimeTypes: ['application/json'] });
    if (created.error) throw Error('Private bucket unavailable');
    result = await client.getBucket(bucket);
  }
  if (result.data?.public !== false) throw Error('Private storage required');
  return client.from(bucket);
}

async function readContacts() {
  try {
    const folder = await storage(false);
    const result = await folder.download(object);
    if (result.data && result.data.size <= importLimit) return parseListings(await result.data.text());
  } catch { /* The public directory and portal contacts remain available. */ }
  return new Map<string, Listing>();
}

// Use only the verified private Microsoft roster for legacy mailbox changes.
// A public profile match or replacing a domain alone cannot establish ownership.
export async function verifiedTeamAliases(members: Contact[]) {
  const legacy = members.filter(member => normalize(member.email).endsWith('@federalfirstlending.com'));
  const aliases = new Map<string, string>();
  if (!legacy.length) return aliases;
  const contacts = await readContacts();
  for (const member of legacy) {
    const original = normalize(member.email);
    const row = contacts.get(toBisuPublicEmail(original));
    if (row && samePerson(member, row)) aliases.set(original, row.email);
  }
  return aliases;
}

export async function importTeamContacts(members: Contact[], text: string) {
  if (Buffer.byteLength(text) > importLimit) throw Error('Directory too large');
  const rows = parseListings(text);
  const matched: Listing[] = [];
  for (const [email, member] of accounts(members)) {
    const row = rows.get(email);
    if (member && row && samePerson(member, row)) matched.push(row);
  }
  const portraits = matched.filter(x => x.webp).length;
  if (!portraits) throw Error('No matches');
  const folder = await storage(true);
  // Bootstrap once. An accidental repeat must never replace a verified roster.
  const { error } = await folder.upload(object, Buffer.from(JSON.stringify(matched)),
    { contentType: 'application/json', upsert: false, cacheControl: '0' });
  if (error) throw Error('Could not create directory');
  return { contacts: matched.length, portraits };
}

export async function loadTeamProfiles(members: Contact[], portraits = true): Promise<Record<string, TeamProfile>> {
  const [published, staff, contacts] = await Promise.all([
    getBisuPublicDirectory(), getBisuStaffDirectory(),
    portraits || members.some(m => normalize(m.email).endsWith('@federalfirstlending.com'))
      ? readContacts() : new Map<string, Listing>(),
  ]);
  const profiles: Record<string, TeamProfile> = {};
  const roster = accounts(members);
  const names = new Map<string, number>();
  for (const m of members) {
    if (m.active === false) continue;
    const name = directoryName(m.name);
    names.set(name, (names.get(name) || 0) + 1);
  }
  for (const [email, member] of roster) {
    if (!member) continue;
    const key = normalize(member.email);
    const row = contacts.get(email);
    const contact = row && samePerson(member, row) ? row : undefined;
    if (key !== email && !contact) continue;
    const officer = published[email];
    const name = directoryName(member.name);
    const staffCard = names.get(name) === 1 && (!officer?.name || directoryName(officer.name) === name)
      ? staff.get(name) : undefined;
    if (!officer && !staffCard && !contact) continue;
    // Use leadership/operations titles and preserve the individual officer
    // link and license for people who are published in both directories.
    const profile: TeamProfile = { ...officer, ...staffCard, email };
    if (officer?.profileUrl) profile.profileUrl = officer.profileUrl;
    if (!profile.name && contact) profile.name = contact.name;
    if (!portraits) delete profile.photoUrl;
    else if (contact?.webp) {
      const fallback = 'data:image/webp;base64,' + contact.webp;
      if (profile.photoUrl) profile.fallbackPhotoUrl = fallback;
      else profile.photoUrl = fallback;
    }
    profiles[key] = profile;
  }
  return profiles;
}
