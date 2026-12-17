import { getServerSession } from 'next-auth';
import { UserRole } from '@prisma/client';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { mediaWorkspaceAvailable } from './mediaFeature';
import { canViewTeamDirectory } from './teamAccess';
import { mediaAccess, mediaAccessFields } from './mediaPilot';

// Recheck the selected role against the account. A cached session may outlive a revocation.
export async function getDirectoryActor() {
  const session = await getServerSession(authOptions);
  const id = session?.user?.id;
  const selected = session?.user?.activeRole || session?.user?.role;
  if (!id || !selected || !canViewTeamDirectory(selected)) return null;
  if (selected === UserRole.MEDIA && !mediaWorkspaceAvailable()) return null;
  const user = await prisma.user.findUnique({
    where: { id }, select: mediaAccessFields,
  });
  if (!user?.active) return null;
  const roles = user.roles.length ? user.roles : [user.role];
  const role = roles.find(value => value === selected);
  return role ? { id, role, name: session.user.name || 'Team Member', uiPilot: !!mediaAccess(user, role) } : null;
}
