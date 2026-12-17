import { eligibleMediaMailbox, isMediaStaff } from './mediaStaff';
import { verifiedTeamAliases } from './teamProfiles';

export const mediaMailboxFields = {
  id: true, name: true, email: true, active: true, role: true, roles: true, emailNotificationsEnabled: true,
} as const;

type Member = {
  id: string; name: string; email: string; active: boolean; role: string; roles: string[];
  emailNotificationsEnabled: boolean;
};

// Pass the whole active roster. An old login may map to another current
// account, even if the other account is outside the selected audience.
export function eligibleMediaStaff<T extends Member>(users: T[]): T[] {
  const owners = new Map<string, T | null>();
  for (const user of users) {
    if (!user.active) continue;
    const email = user.email.trim().toLowerCase();
    if (!/^[^@]+@(?:bisuhomeloans|federalfirstlending)\.com$/.test(email)) continue;
    const key = email.split('@')[0];
    owners.set(key, owners.has(key) ? null : user);
  }
  return [...owners.values()].filter((user): user is T => !!user && isMediaStaff(user) && !!eligibleMediaMailbox(user));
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
