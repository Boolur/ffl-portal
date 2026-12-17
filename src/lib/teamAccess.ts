import { UserRole } from '@prisma/client';
import { ANY_ADMIN_ROLES } from './adminTiers';

// Directory membership is independent of the existing Team management permission.
export const directoryRoles: UserRole[] = [
  UserRole.ADMIN, UserRole.ADMIN_I, UserRole.ADMIN_II, UserRole.ADMIN_III,
  UserRole.MANAGER, UserRole.LOAN_OFFICER, UserRole.LOA, UserRole.DISCLOSURE_SPECIALIST,
  UserRole.PROCESSOR_JR, UserRole.PROCESSOR_SR, UserRole.PROCESSING_MANAGER, UserRole.MEDIA,
];

export function canViewTeamDirectory(role: string | null | undefined): role is UserRole {
  return !!role && directoryRoles.some(value => value === role);
}

// Listing is separate from access. Use the role shown on the card so an
// officer with additional permissions keeps their loan officer listing.
const hiddenTeamRoles = [...ANY_ADMIN_ROLES, UserRole.DISCLOSURE_SPECIALIST];
export const teamMemberWhere = { role: { notIn: hiddenTeamRoles } };
export const staffDirectoryWhere = {
  active: true,
  role: { in: directoryRoles.filter(role => !hiddenTeamRoles.includes(role)) },
};
