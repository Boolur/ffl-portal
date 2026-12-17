import { UserRole } from '@prisma/client';

// Directory membership is independent of the existing Team management permission.
export const directoryRoles: UserRole[] = [
  UserRole.ADMIN, UserRole.ADMIN_I, UserRole.ADMIN_II, UserRole.ADMIN_III,
  UserRole.MANAGER, UserRole.LOAN_OFFICER, UserRole.LOA, UserRole.DISCLOSURE_SPECIALIST,
  UserRole.PROCESSOR_JR, UserRole.PROCESSOR_SR, UserRole.PROCESSING_MANAGER, UserRole.MEDIA,
];

export function canViewTeamDirectory(role: string | null | undefined): role is UserRole {
  return !!role && directoryRoles.some(value => value === role);
}
