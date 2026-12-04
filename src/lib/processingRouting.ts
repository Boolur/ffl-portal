export const PROCESSING_METHOD_IN_HOUSE = 'IN_HOUSE';
export const PROCESSING_METHOD_THIRD_PARTY = 'THIRD_PARTY';
export const PROCESSING_METHOD_SELF_PROCESSED = 'SELF_PROCESSED';

export const PROCESSING_METHOD_OPTIONS = [
  {
    value: PROCESSING_METHOD_IN_HOUSE,
    label: 'In-House',
    description: 'Route this file to an in-house processor team.',
  },
  {
    value: PROCESSING_METHOD_THIRD_PARTY,
    label: 'Contract/3rd Party',
    description: 'Route this file to the JR processors assigned to third-party processing.',
  },
  {
    value: PROCESSING_METHOD_SELF_PROCESSED,
    label: 'Self Processed',
    description: 'No JR processing queue work is needed for this file.',
  },
] as const;

export type ProcessingMethod = (typeof PROCESSING_METHOD_OPTIONS)[number]['value'];

export const PROCESSING_ASSIGNMENT_KATHY_BUI = 'KATHY_BUI';
export const PROCESSING_ASSIGNMENT_JACK_NGO = 'JACK_NGO';
export const PROCESSING_ASSIGNMENT_MARTIN_SON_BUI = 'MARTIN_SON_BUI';
export const PROCESSING_ASSIGNMENT_MINDY_NAGY = 'MINDY_NAGY';
export const PROCESSING_ASSIGNMENT_THIRD_PARTY = 'THIRD_PARTY';

export const PROCESSING_ASSIGNMENT_OPTIONS = [
  {
    value: PROCESSING_ASSIGNMENT_KATHY_BUI,
    label: 'Kathy Bui',
    method: PROCESSING_METHOD_IN_HOUSE,
  },
  {
    value: PROCESSING_ASSIGNMENT_JACK_NGO,
    label: 'Jack Ngo',
    method: PROCESSING_METHOD_IN_HOUSE,
  },
  {
    value: PROCESSING_ASSIGNMENT_MARTIN_SON_BUI,
    label: 'Martin Son Bui',
    method: PROCESSING_METHOD_IN_HOUSE,
  },
  {
    value: PROCESSING_ASSIGNMENT_MINDY_NAGY,
    label: 'Mindy Nagy',
    method: PROCESSING_METHOD_IN_HOUSE,
  },
  {
    value: PROCESSING_ASSIGNMENT_THIRD_PARTY,
    label: 'Contract/3rd Party',
    method: PROCESSING_METHOD_THIRD_PARTY,
  },
] as const;

type LegacyProcessingAssignmentGroup = (typeof PROCESSING_ASSIGNMENT_OPTIONS)[number]['value'];

// Legacy groups keep their fixed keys; every other Sr Processor is routed by `SR_<userId>`.
export type ProcessingAssignmentGroup = string;

export type ProcessingAssignmentOption = {
  value: ProcessingAssignmentGroup;
  label: string;
  method: typeof PROCESSING_METHOD_IN_HOUSE | typeof PROCESSING_METHOD_THIRD_PARTY;
};

export type SeniorProcessorCandidate = {
  id: string;
  name: string | null;
  role: string;
  roles?: readonly string[] | null;
  active?: boolean;
};

const SENIOR_PROCESSOR_GROUP_PREFIX = 'SR_';
const SENIOR_PROCESSOR_GROUP_PATTERN = /^SR_[A-Za-z0-9_-]{6,64}$/;

const PROCESSING_ASSIGNMENT_SENIOR_NAME_ALIASES: Partial<
  Record<LegacyProcessingAssignmentGroup, readonly string[]>
> = {
  [PROCESSING_ASSIGNMENT_MARTIN_SON_BUI]: ['Martin Bui'],
};

function findLegacyAssignmentOption(value: unknown) {
  return PROCESSING_ASSIGNMENT_OPTIONS.find((option) => option.value === value);
}

export function isProcessingMethod(value: unknown): value is ProcessingMethod {
  return PROCESSING_METHOD_OPTIONS.some((option) => option.value === value);
}

export function getSeniorProcessorUserAssignmentGroup(userId: string) {
  return `${SENIOR_PROCESSOR_GROUP_PREFIX}${userId}`;
}

export function getSeniorProcessorUserIdFromAssignmentGroup(value: unknown) {
  if (typeof value !== 'string' || !SENIOR_PROCESSOR_GROUP_PATTERN.test(value)) return null;
  return value.slice(SENIOR_PROCESSOR_GROUP_PREFIX.length);
}

export function isProcessingAssignmentGroup(value: unknown): value is ProcessingAssignmentGroup {
  return (
    Boolean(findLegacyAssignmentOption(value)) ||
    getSeniorProcessorUserIdFromAssignmentGroup(value) !== null
  );
}

export function getProcessingMethodLabel(value: unknown) {
  return PROCESSING_METHOD_OPTIONS.find((option) => option.value === value)?.label || '';
}

export function getProcessingAssignmentLabel(
  value: unknown,
  options: readonly ProcessingAssignmentOption[] = PROCESSING_ASSIGNMENT_OPTIONS
) {
  return (
    options.find((option) => option.value === value)?.label ||
    findLegacyAssignmentOption(value)?.label ||
    ''
  );
}

export function getProcessingAssignmentSeniorNames(value: unknown) {
  const option = findLegacyAssignmentOption(value);
  if (!option || option.method !== PROCESSING_METHOD_IN_HOUSE) return [];
  return [
    option.label,
    ...(PROCESSING_ASSIGNMENT_SENIOR_NAME_ALIASES[option.value] || []),
  ];
}

export function getProcessingAssignmentGroupForSeniorName(value: unknown) {
  const normalizedName = String(value || '').trim().toLowerCase();
  if (!normalizedName) return null;
  return PROCESSING_ASSIGNMENT_OPTIONS.find(
    (option) =>
      option.method === PROCESSING_METHOD_IN_HOUSE &&
      getProcessingAssignmentSeniorNames(option.value).some(
        (name) => name.toLowerCase() === normalizedName
      )
  )?.value || null;
}

export function getProcessingAssignmentOptionsForMethod(
  method: unknown,
  options: readonly ProcessingAssignmentOption[] = PROCESSING_ASSIGNMENT_OPTIONS
) {
  return options.filter((option) => option.method === method);
}

export function isInHouseProcessingAssignmentGroup(value: unknown): value is ProcessingAssignmentGroup {
  const legacy = findLegacyAssignmentOption(value);
  if (legacy) return legacy.method === PROCESSING_METHOD_IN_HOUSE;
  return getSeniorProcessorUserIdFromAssignmentGroup(value) !== null;
}

export function normalizeProcessingAssignmentGroups(values: unknown): ProcessingAssignmentGroup[] {
  if (!Array.isArray(values)) return [];
  return Array.from(new Set(values.filter(isProcessingAssignmentGroup)));
}

function candidateRoles(candidate: SeniorProcessorCandidate) {
  return [candidate.role, ...(candidate.roles ?? [])];
}

export function isSeniorProcessorCandidate(candidate: SeniorProcessorCandidate) {
  return candidateRoles(candidate).includes('PROCESSOR_SR');
}

// Users who are also Jr Processors keep their routing groups for their Jr queue,
// so those groups never mean "this Sr owns the group".
export function usesGroupsForSeniorOwnership(candidate: SeniorProcessorCandidate) {
  const roles = candidateRoles(candidate);
  return roles.includes('PROCESSOR_SR') && !roles.includes('PROCESSOR_JR');
}

export function getSeniorProcessorAssignmentGroup(candidate: SeniorProcessorCandidate) {
  return (
    getProcessingAssignmentGroupForSeniorName(candidate.name) ||
    getSeniorProcessorUserAssignmentGroup(candidate.id)
  );
}

export function buildProcessingAssignmentOptions(
  candidates: readonly SeniorProcessorCandidate[]
): ProcessingAssignmentOption[] {
  const inHouse = new Map<string, ProcessingAssignmentOption>();
  for (const candidate of candidates) {
    if (candidate.active === false || !isSeniorProcessorCandidate(candidate)) continue;
    const value = getSeniorProcessorAssignmentGroup(candidate);
    if (inHouse.has(value)) continue;
    inHouse.set(value, {
      value,
      label: findLegacyAssignmentOption(value)?.label || candidate.name?.trim() || 'Sr Processor',
      method: PROCESSING_METHOD_IN_HOUSE,
    });
  }
  return [
    ...Array.from(inHouse.values()).sort((a, b) => a.label.localeCompare(b.label)),
    {
      value: PROCESSING_ASSIGNMENT_THIRD_PARTY,
      label: 'Contract/3rd Party',
      method: PROCESSING_METHOD_THIRD_PARTY,
    },
  ];
}
