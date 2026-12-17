import { getAccessToken } from '@/lib/email';
import { eligibleMediaStaff, mediaMailboxFields } from './mediaMailboxes';
import { prisma } from './prisma';
import { verifiedTeamAliases } from './teamProfiles';

const graph = 'https://graph.microsoft.com';
class DirectoryAccessError extends Error {}
const bisuAddress = /^[^@\s]+@bisuhomeloans\.com$/i;
export const groupIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

// Graph supplies full URLs for subsequent pages. Keep the app token on the
// original collection, and never return a partial list after a failed page.
async function collection(path: string, query: string, token: string, signal: AbortSignal) {
  const items = new Map<string, Record<string, unknown>>();
  const visited = new Set<string>();
  let next: unknown = graph + path + '?' + query;
  while (next != null) {
    if (typeof next !== 'string' || visited.has(next) || visited.size >= 20) throw Error('Invalid page.');
    const url = new URL(next);
    if (url.origin !== graph || url.pathname !== path || url.username || url.password || url.hash) {
      throw Error('Invalid collection.');
    }
    visited.add(next);
    const response = await fetch(next, {
      headers: { Authorization: 'Bearer ' + token, ConsistencyLevel: 'eventual' },
      cache: 'no-store', redirect: 'error', signal,
    });
    if (response.status === 401 || response.status === 403) throw new DirectoryAccessError();
    if (!response.ok) throw Error('Directory unavailable.');
    const page = await response.json();
    if (!Array.isArray(page?.value)) throw Error('Invalid response.');
    for (const item of page.value) {
      if (typeof item?.id !== 'string' || !groupIdPattern.test(item.id)) throw Error('Invalid directory ID.');
      items.set(item.id.toLowerCase(), item);
    }
    next = page['@odata.nextLink'];
  }
  return items;
}

async function matchMembers(members: Map<string, Record<string, unknown>>) {
  const users = await prisma.user.findMany({ where: { active: true }, select: mediaMailboxFields });
  const staff = eligibleMediaStaff(users);
  const aliases = await verifiedTeamAliases(staff);
  const owners = new Map<string, string | null>();
  // Portal eligibility includes people who have turned off email. The existing
  // audience preview and invite outbox enforce those notification preferences.
  for (const user of staff) {
    const login = user.email.trim().toLowerCase();
    const address = bisuAddress.test(login) ? login : aliases.get(login)?.trim().toLowerCase();
    if (address && bisuAddress.test(address)) owners.set(address, owners.has(address) ? null : user.id);
  }
  let unmatched = 0;
  const people = new Set<string>();
  for (const member of members.values()) {
    // transitiveMembers already includes the people inside each nested group.
    if (member['@odata.type'] === '#microsoft.graph.group') continue;
    const owner = member['@odata.type'] === '#microsoft.graph.user' && typeof member.mail === 'string'
      ? owners.get(member.mail.trim().toLowerCase()) : null;
    if (owner) people.add(owner);
    else unmatched++;
  }
  return { people: [...people].sort(), unmatched };
}

export async function distributionAudience(id: string | null) {
  const token = await getAccessToken();
  try {
    return await lookup(id, token);
  } catch (error) {
    // A warm worker may hold an unexpired token from before admin consent.
    // Retry only these reads, once, revalidating the list with the new token.
    if (!(error instanceof DirectoryAccessError)) throw error;
    return lookup(id, await getAccessToken(token));
  }
}

async function lookup(id: string | null, token: string) {
  const signal = AbortSignal.timeout(12_000);
  const lists = await collection('/v1.0/groups',
    '$filter=mailEnabled eq true and securityEnabled eq false&$top=999' +
    '&$select=id,mail,displayName,groupTypes,mailEnabled,securityEnabled,visibility', token, signal);
  // Check the same current set on expansion so a caller can't substitute a
  // security group, Microsoft 365 group, or previously removed list.
  const groups = Array.from(lists).flatMap(([key, group]) =>
    group.mailEnabled === true && group.securityEnabled === false &&
    Array.isArray(group.groupTypes) && !group.groupTypes.length &&
    (group.visibility == null || group.visibility === 'Public') &&
    typeof group.mail === 'string' && bisuAddress.test(group.mail) &&
    typeof group.displayName === 'string' && group.displayName.trim()
      ? [{ id: key, name: group.displayName.trim() }] : []);
  if (id === null) return { groups: groups.sort((a, b) => a.name.localeCompare(b.name)) };
  const selected = groups.find(group => group.id === id.toLowerCase());
  if (!selected) return null;
  const members = await collection('/v1.0/groups/' + selected.id + '/transitiveMembers',
    '$select=id,mail&$count=true&$top=999', token, signal);
  return matchMembers(members);
}
