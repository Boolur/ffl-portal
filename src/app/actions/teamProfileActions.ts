'use server';

import { getDirectoryActor } from '../../lib/directoryActor';
import { prisma } from '../../lib/prisma';
import { staffDirectoryWhere } from '../../lib/teamAccess';
import { loadTeamProfiles } from '../../lib/teamProfiles';
import { getTeamOfficePhone } from '../../lib/teamOfficePhones';
import { fetchBisuProfileDetails, type BisuProfileDetails } from '../../lib/bisuProfileDetails';

// Resolve the selected account on the server. Never accept a URL, public
// identity, phone number or role from the browser.
export async function getTeamProfileDetails(email: string): Promise<BisuProfileDetails> {
  if (typeof email !== 'string' || !email || email.length > 254 || !await getDirectoryActor()) return {};
  const members = await prisma.user.findMany({
    where: staffDirectoryWhere, select: { name: true, email: true, role: true },
  });
  const member = members.find(person => person.email === email);
  if (!member) return {};
  const key = member.email.trim().toLowerCase();
  const profile = (await loadTeamProfiles(members, false))[key];
  if (!profile?.profileUrl || !profile.email) {
    const phone = await getTeamOfficePhone(key);
    return phone ? { phone } : {};
  }
  const url = profile.profileUrl;
  const [details, record] = await Promise.all([
    fetchBisuProfileDetails(url, profile.email, profile.name || member.name),
    // Match the published profile and the current card. Do not expose drafts,
    // withdrawn pages, or another profile belonging to a recycled slug.
    url.startsWith('https://www.bisuhomeloans.com/officer/') ?
      prisma.websiteLoanOfficerProfile.findFirst({
        where: {
          publishedAt: { not: null }, slug: url.split('/').filter(Boolean).at(-1),
          user: { ...staffDirectoryWhere, email, OR: [{ role:'LOAN_OFFICER' }, { roles:{ has:'LOAN_OFFICER' } }] },
        },
        select: { phone:true, nmls:true, licensedStates:true, specialties:true, languages:true, city:true },
      }).catch(() => null) : null,
  ]);
  const result: BisuProfileDetails = { ...details };
  if (record) {
    const phone = record.phone?.trim().replace(/[\s().+-]/g, '').replace(/^1(?=\d{10}$)/, '');
    if (phone && /^\d{10}$/.test(phone)) result.phone ||= phone;
    if (record.nmls && /^\d{1,10}$/.test(record.nmls)) result.nmls ||= record.nmls;
    if (record.city) result.city ||= record.city;
    if (record.specialties.length) result.specialties ||= record.specialties;
    if (record.languages.length) result.languages ||= record.languages;
    if (record.licensedStates.length) result.licensedStates ||= record.licensedStates;
  }
  if (!result.phone || result.phone === '8555173388') {
    result.phone = await getTeamOfficePhone(key) || result.phone;
  }
  return result;
}
