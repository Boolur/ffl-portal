import { UserRole } from '@prisma/client';

const ROLE_LABEL_OVERRIDES: Partial<Record<UserRole, string>> = {
  [UserRole.MEDIA]: 'Media',
  [UserRole.ONBOARDING]: 'Onboarding',
  [UserRole.VA_APPRAISAL]: 'Appraisal Specialist',
  [UserRole.PROCESSOR_JR]: 'Jr Processor',
  [UserRole.PROCESSOR_SR]: 'Sr Processor',
  [UserRole.PROCESSING_MANAGER]: 'Processing Manager',
  [UserRole.QC]: 'QC (Legacy)',
  [UserRole.VA]: 'VA (Legacy)',
  [UserRole.VA_TITLE]: 'VA Title (Legacy)',
  [UserRole.VA_PAYOFF]: 'VA Payoff (Legacy)',
  [UserRole.VA_HOI]: 'VA HOI (Legacy)',
  // Any lingering legacy ADMIN row renders as Admin III for visual parity
  // with the backfill migration.
  [UserRole.ADMIN]: 'Admin III',
  [UserRole.ADMIN_I]: 'Admin I',
  [UserRole.ADMIN_II]: 'Admin II',
  [UserRole.ADMIN_III]: 'Admin III',
};

export function getRoleDisplayLabel(role: string | UserRole | null | undefined) {
  const normalized = String(role || '').trim().toUpperCase() as UserRole;
  if (!normalized) return '';
  if (ROLE_LABEL_OVERRIDES[normalized]) {
    return ROLE_LABEL_OVERRIDES[normalized] as string;
  }
  return normalized.replace(/_/g, ' ');
}
