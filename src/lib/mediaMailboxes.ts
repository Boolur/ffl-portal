import { eligibleMediaMailbox, isMediaStaff } from './mediaStaff';
import { verifiedTeamAliases } from './teamProfiles';

export const mediaMailboxFields = {
  id: true, name: true, email: true, active: true, role: true, roles: true, emailNotificationsEnabled: true,
} as const;

type Member = {
  id: string; name: string; email: string; active: boolean; role: string; roles: string[];
  emailNotificationsEnabled: boolean;
};

const normalizedName = (name: string) => name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

// A legacy onboarding-only record can coexist with the employee's direct
// BISU login. Never grant that record access or convert its login to an alias.
function uniqueOwner<T extends Member>(group: T[]): T | null {
  if (group.length === 1) return group[0];
  if (group.length !== 2) return null;
  const staff = group.find(u => u.email.trim().toLowerCase().endsWith('@bisuhomeloans.com'));
  const legacy = group.find(u => u.email.trim().toLowerCase().endsWith('@federalfirstlending.com'));
  if (!staff || !legacy || staff.id === legacy.id ||
      staff.role === 'ONBOARDING' || staff.roles.includes('ONBOARDING') ||
      legacy.role !== 'ONBOARDING' || legacy.roles.some(role => role !== 'ONBOARDING') ||
      normalizedName(staff.name) !== normalizedName(legacy.name)) return null;
  return staff;
}

// Pass the whole active roster. An old login may map to another current
// account, even if the other account is outside the selected audience.
export function eligibleMediaStaff<T extends Member>(users: T[]): T[] {
  const groups = new Map<string, T[]>();
  for (const user of users) {
    if (!user.active) continue;
    const email = user.email.trim().toLowerCase();
    if (!/^[^@]+@(?:bisuhomeloans|federalfirstlending)\.com$/.test(email)) continue;
    const key = email.split('@')[0];
    const group = groups.get(key);
    if (group) group.push(user);
    else groups.set(key, [user]);
  }
  return [...groups.values()].map(uniqueOwner)
    .filter((user): user is T => !!user && isMediaStaff(user) && !!eligibleMediaMailbox(user));
}

export async function mediaMailboxes(users: Member[], selected?: Set<string>) {
  const eligible = eligibleMediaStaff(users).filter(user =>
    user.emailNotificationsEnabled && (!selected || selected.has(user.id)));
  const aliases = await verifiedTeamAliases(eligible);
  const addresses = new Map<string, string>();
  for (const user of eligible) {
    const login = user.email.trim().toLowerCase();
    const current = login.endsWith('@bisuhomeloans.com') ? login : aliases.get(login);
    if (current) addresses.set(user.id, current);
  }
  return addresses;
}
