'use server';

import { canAccessTeamPage } from '../../lib/adminTiers';
import { getDirectoryActor } from '../../lib/directoryActor';
import { prisma } from '../../lib/prisma';
import { staffDirectoryWhere } from '../../lib/teamAccess';
import { importTeamOfficePhones } from '../../lib/teamOfficePhones';

export async function initializeTeamOfficePhones(input: string): Promise<{ count?: number; error?: string }> {
  const actor = await getDirectoryActor();
  if (!actor || !canAccessTeamPage([actor.role])) return { error: 'Team administrator access required.' };
  if (typeof input !== 'string' || !input.trim() || input.length > 60_000) return { error: 'Paste up to 500 contacts.' };
  try {
    const members = await prisma.user.findMany({ where: staffDirectoryWhere, select: { email: true } });
    return await importTeamOfficePhones(input, members);
  } catch {
    return { error: 'Could not import office numbers. Check private storage or refresh if already imported.' };
  }
}
