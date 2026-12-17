'use server';

import { prisma } from '@/lib/prisma';
import { canAccessTeamPage } from '@/lib/adminTiers';
import { getDirectoryActor } from '../../lib/directoryActor';
import { directoryRoles } from '../../lib/teamAccess';
import { importLimit, importTeamContacts } from '../../lib/teamProfiles';

export async function initializeTeamPortraits(data: FormData) {
  const actor = await getDirectoryActor();
  if (!actor?.uiPilot || !canAccessTeamPage([actor.role])) return { error: 'Pilot administrator access required.' };
  const file = data.get('directory');
  if (!(file instanceof File) || !file.size || file.size > importLimit) return { error: 'Select a directory file under 950 KB.' };
  try {
    const members = await prisma.user.findMany({
      where: { active: true, role: { in: directoryRoles } },
      select: { name: true, email: true, role: true },
    });
    const result = await importTeamContacts(members, await file.text());
    return { message: 'Matched ' + result.contacts + ' active contacts and saved ' + result.portraits + ' portraits.' };
  } catch {
    return { error: 'Could not initialize the private directory. Check the file and storage, or refresh if the directory was already imported.' };
  }
}
