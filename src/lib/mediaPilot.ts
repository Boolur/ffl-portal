import type { User, UserRole } from '@prisma/client';
import { canReadPilotPipeline } from './ariveSyncState';
import { mediaWorkspaceAvailable } from './mediaFeature';

// Read only on the server. Never use a preference from a client payload.
export const mediaAccessFields = {
  id: true, role: true, roles: true, active: true,
  pilotViewEnabled: true, loanOfficerPilotEnabled: true,
} as const;

type Account = Pick<User, keyof typeof mediaAccessFields>;
export function mediaAccess(user: Account | null, role: UserRole): 'editor' | 'pilot' | null {
  if (!mediaWorkspaceAvailable() || !user?.active ||
      !(user.roles.length ? user.roles : [user.role]).includes(role)) return null;
  if (role === 'MEDIA') return 'editor';
  // Respect the same per-role switch as the pipeline, without changing any Arive flags.
  return canReadPilotPipeline(user, role) ? 'pilot' : null;
}
