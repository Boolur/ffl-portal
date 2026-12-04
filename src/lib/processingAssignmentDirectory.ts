import { Prisma, UserRole } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import {
  buildProcessingAssignmentOptions,
  getProcessingAssignmentLabel,
  isInHouseProcessingAssignmentGroup,
  PROCESSING_ASSIGNMENT_OPTIONS,
  type ProcessingAssignmentOption,
} from '@/lib/processingRouting';

type DirectoryClient = Pick<Prisma.TransactionClient, 'user'>;

export const ACTIVE_SENIOR_PROCESSOR_WHERE = {
  active: true,
  OR: [
    { role: UserRole.PROCESSOR_SR },
    { roles: { has: UserRole.PROCESSOR_SR } },
  ],
} satisfies Prisma.UserWhereInput;

export async function listProcessingAssignmentOptions(
  db: DirectoryClient = prisma
): Promise<ProcessingAssignmentOption[]> {
  const seniors = await db.user.findMany({
    where: ACTIVE_SENIOR_PROCESSOR_WHERE,
    select: { id: true, name: true, role: true, roles: true, active: true },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  return buildProcessingAssignmentOptions(seniors);
}

// New in-house submissions must target a Sr Processor who is active right now.
export async function findSelectableInHouseAssignment(
  group: unknown,
  db: DirectoryClient = prisma
) {
  if (!isInHouseProcessingAssignmentGroup(group)) return null;
  const options = await listProcessingAssignmentOptions(db);
  return options.find((option) => option.value === group) || null;
}

export async function resolveProcessingAssignmentLabel(
  group: unknown,
  db: DirectoryClient = prisma
) {
  if (!group) return '';
  const legacyLabel = getProcessingAssignmentLabel(group, PROCESSING_ASSIGNMENT_OPTIONS);
  if (legacyLabel) return legacyLabel;
  const options = await listProcessingAssignmentOptions(db);
  return getProcessingAssignmentLabel(group, options);
}
