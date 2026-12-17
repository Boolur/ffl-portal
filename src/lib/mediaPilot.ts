import type { User, UserRole } from '@prisma/client';
import { canReadPilotPipeline } from './ariveSyncState';
import { mediaWorkspaceAvailable } from './mediaFeature';
import { canViewTeamDirectory } from './teamAccess';

// Read only on the server. Never use a preference from a client payload.
export const mediaAccessFields = {
  id: true, role: true, roles: true, active: true,
  pilotViewEnabled: true, loanOfficerPilotEnabled: true,
} as const;

type Account = Pick<User, keyof typeof mediaAccessFields>;
export function mediaAccess(user: Account | null, role: string | undefined): 'editor' | 'staff' | null {
  if (!mediaWorkspaceAvailable() || !user?.active || !canViewTeamDirectory(role) ||
      !(user.roles.length ? user.roles : [user.role]).includes(role)) return null;
  return role === 'MEDIA' ? 'editor' : 'staff';
}

// The navigation shell, Team portraits and existing invitation-link restrictions
// still follow the selected role's original Pilot eligibility.
export function hasUiPilot(user: Account | null, role: UserRole): boolean {
  const access = mediaAccess(user, role);
  return !!user && !!access && (access === 'editor' || canReadPilotPipeline(user, role));
}
