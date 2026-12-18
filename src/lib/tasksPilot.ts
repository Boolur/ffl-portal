import 'server-only';
import type { Session } from 'next-auth';
import { canReadPilotPipeline } from './ariveSyncState';
import { canUseOfficerSubmissionPilot, isPilotLeadershipRole } from './pilotLeadership';
import { prisma } from './prisma';

function hasSwitch(id: string, activeRole: string, roles: string[]) {
  return roles.includes(activeRole) && (isPilotLeadershipRole(activeRole)
    || canUseOfficerSubmissionPilot(id, activeRole, roles));
}

/** Call with the current server session before rendering or querying the Tasks report. */
export async function tasksPilotEnabled(user: Session['user'] | null | undefined): Promise<boolean> {
  const role = user?.activeRole || user?.role;
  if (!user?.id || !role || process.env.PILOT_VIEW_ENABLED !== 'true') return false;
  if (!hasSwitch(user.id, role, user.roles ?? [role])) return false;

  try {
    const account = await prisma.user.findUnique({
      where: { id: user.id },
      select: {
        id: true, active: true, role: true, roles: true,
        pilotViewEnabled: true, loanOfficerPilotEnabled: true,
      },
    });
    if (!account?.active || account.id !== user.id) return false;
    // As in auth.ts, assigned roles supersede the primary role when populated.
    const assigned = account.roles.length ? account.roles : [account.role];
    return hasSwitch(account.id, role, assigned) && canReadPilotPipeline(account, role);
  } catch {
    // A preference lookup failure must leave the existing Tasks screen available.
    return false;
  }
}
