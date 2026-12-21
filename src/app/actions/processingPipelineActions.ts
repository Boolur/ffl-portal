'use server';

import { unstable_noStore as noStore } from 'next/cache';
import { after } from 'next/server';
import { getServerSession } from 'next-auth';
import {
  LeadStatus,
  Prisma,
  PayrollCompRequestStatus,
  ProcessingItemStatus,
  ProcessingPipelineSheet,
  ProcessingPipelineStatus,
  UserRole,
  type ArivePipelineSync,
  type ProcessingPipelineLoan,
} from '@prisma/client';
import { authOptions } from '@/lib/auth';
import { isAdmin } from '@/lib/adminTiers';
import { ariveSyncSameValue, guardArivePipelineEdit, isAriveManagedForEdit, canReadPilotPipeline, jsonRecord, preserveAriveManagedFields, savedAriveTrackers } from '../../lib/ariveSyncState';
import { ARIVE_LOAN_STAGE_OPTIONS } from '../../lib/arivePipelineMapping';
import { readAriveApplicationView } from '../../lib/ariveApplicationSnapshot';
import { savedAriveNotes } from '../../lib/ariveSavedNotes';
import { readPilotNoteEvidence, visibleSourceNoteTime, type PilotRenderEntry, type PilotRenderSurface } from '../../lib/pilotNoteRenderEvidence';
import { effectivePilotRow, orderPilotRows, pilotIdentitySelect, pilotReadIndex, pilotSyncView, readPilotProjections, usablePilotProjection } from '../../lib/leadershipPilotReads';
import { pilotIdentityHash } from '../../lib/ariveLeadershipPilotIdentity';
import { pilotMiddleNameReview, type PilotReportedBorrower } from '../../lib/arivePilotAttestationTypes';
import { standardSharedTestData } from '../../lib/pilotLeadership';
import type { AriveSyncView } from '@/lib/ariveSyncTypes';
import { prisma } from '@/lib/prisma';
import { dashboardPipelineTotals, dashboardPreProcessingFilters } from '../../lib/dashboardPipeline';
import { currentProcessingSubjectSelect, processingSubjectCandidate } from '../../lib/currentProcessingSubject';
import { canAccessPipelinePortal } from '../../lib/pipelinePilot';
import { PIPELINE_ROW_BATCH_SIZE, orderPipelineRows } from '../../lib/processingPipelinePagination';
import {
  addMonthsClamped,
  buildProcessingPipelineScopeWhere,
  buildProcessingPipelineViewScopeWhere,
  calculateDaysInStatus,
  canEditProcessingPipelineMethod,
  getApprovedWithConditionsAt,
  getCdWarningStartsAt,
  getItemOrderedAt,
  getMortgageFirstPaymentDate,
  getProcessingPipelineLockedDefaults,
  getProcessingPipelineAccess,
  isProcessingPipelineFieldLocked,
  parseOptionalBoolean,
  parseOptionalMoney,
  resolvePayoffExpirationAt,
} from '@/lib/processingPipeline';
import type { ProcessingLayoutScope } from '@/lib/processingPipelineLayouts';
import {
  PROCESSING_METHOD_SELF_PROCESSED,
  PROCESSING_METHOD_THIRD_PARTY,
} from '@/lib/processingRouting';
import {
  readSubmissionNotes,
  readSubmissionString,
  safeSubmissionObject,
  sanitizeProcessingSubmissionData,
  splitBorrowerName,
} from '@/lib/processingBorrowerDetails';
import { syncLeadStatusForLoan } from '@/lib/leadPipelineSync';
import { notifyProcessingManagers } from '@/lib/processingManagerNotifications';
import { calculateSigningFundingDates, isPurchasePurpose } from '@/lib/mortgageCalendar';

type Actor = {
  id: string;
  role: UserRole;
  name: string;
  processingAssignmentGroups: string[];
  canViewGeneralizedArive: boolean;
};

function isProcessingLeadership(role: UserRole) {
  return role === UserRole.MANAGER ||
    role === UserRole.PROCESSING_MANAGER ||
    isAdmin(role);
}

async function getActor(): Promise<Actor | null> {
  const session = await getServerSession(authOptions);
  const id = session?.user?.id;
  const role = (session?.user?.activeRole || session?.user?.role) as UserRole | undefined;
  if (!id || !role) return null;
  const user = await prisma.user.findUnique({
    where: { id },
    select: { processingAssignmentGroups: true, active: true, role: true, roles: true, pilotViewEnabled: true, loanOfficerPilotEnabled: true },
  });
  if (!user?.active || ![user.role, ...user.roles].includes(role)) return null;
  const canViewGeneralized = canReadPilotPipeline({ ...user, id }, role);
  return {
    id,
    role,
    canViewGeneralizedArive: canViewGeneralized,
    name: session.user.name || 'Unknown user',
    processingAssignmentGroups: user.processingAssignmentGroups,
  };
}

async function ariveEditContext(tx: Prisma.TransactionClient, current: ProcessingPipelineLoan) {
  const state = await tx.arivePipelineSync.findUnique({ where: { pipelineId: current.id } });
  const enabled = await isAriveManagedForEdit(tx, state, current.loanId);
  return { enabled, managed: new Set(enabled && state ? Object.keys(jsonRecord(jsonRecord(state.snapshot).managed)) : []) };
}

function ariveDateAttempt(raw: unknown, normalized: unknown) {
  return typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim()) ? raw.trim() : normalized;
}

function scopeWhere(
  actor: Actor,
  viewScope?: ProcessingLayoutScope,
): Prisma.ProcessingPipelineLoanWhereInput {
  return viewScope
    ? buildProcessingPipelineViewScopeWhere(actor, viewScope)
    : buildProcessingPipelineScopeWhere(actor);
}

function effectiveLoanOfficerWhere(userIds: string[]): Prisma.LoanWhereInput {
  return {
    OR: [
      { secondaryLoanOfficerId: { in: userIds } },
      {
        AND: [
          { secondaryLoanOfficerId: null },
          { loanOfficerId: { in: userIds } },
        ],
      },
    ],
  };
}

function editableScopeWhere(actor: Actor): Prisma.ProcessingPipelineLoanWhereInput {
  const access = getProcessingPipelineAccess(actor.role);
  if (access.canEdit) return scopeWhere(actor);
  if (actor.role === UserRole.LOAN_OFFICER) {
    return {
      AND: [
        scopeWhere(actor),
        {
          processingMethod: {
            in: [
              PROCESSING_METHOD_SELF_PROCESSED,
              PROCESSING_METHOD_THIRD_PARTY,
            ],
          },
        },
      ],
    };
  }
  return { id: '__NO_EDIT_ACCESS__' };
}

function serializeRow(row: {
  ariveSync?: ArivePipelineSync | null;
  id: string;
  version: number;
  sheet: ProcessingPipelineSheet;
  pipelineStatus: ProcessingPipelineStatus;
  statusChangedAt: Date;
  estimatedSigningAt: Date | null;
  titleStatus: ProcessingItemStatus;
  payoffStatus: ProcessingItemStatus;
  payoffOrderedAt: Date | null;
  payoffExpiresAt: Date | null;
  hoiStatus: ProcessingItemStatus;
  hoiOrderedAt: Date | null;
  dateAssigned: Date;
  appraisalNeeded: boolean | null;
  appraisalNotes: string | null;
  appraisalOrderedAt: Date | null;
  appraisalScheduledAt: Date | null;
  appraisalBackAt: Date | null;
  cdSent: boolean;
  cdWarningStartsAt: Date | null;
  missingItemsCurrentStatus: string | null;
  extraNotes: string | null;
  restructureNotes: string | null;
  rateLock: boolean;
  rateLockExpiresAt: Date | null;
  rateLockConfirmedAt: Date | null;
  rateLockRequestedAt: Date | null;
  rateLockRequestedById: string | null;
  approvedWithConditionsAt: Date | null;
  loanType: string | null;
  propertyState: string | null;
  lender: string | null;
  leadSource: string | null;
  projectedRevenue: Prisma.Decimal | null;
  finalRevenue: Prisma.Decimal | null;
  fundedAt: Date | null;
  firstPaymentAt: Date | null;
  sixthPaymentAt: Date | null;
  movedAt: Date | null;
  archivedAt: Date | null;
  archivedById: string | null;
  updatedAt: Date;
  assignmentGroup: string | null;
  processingMethod: string | null;
  loan: {
    id: string;
    loanNumber: string;
    loanOfficerId: string;
    borrowerName: string;
    borrowerFirstName: string | null;
    borrowerLastName: string | null;
    amount: Prisma.Decimal;
    program: string | null;
    loanOfficer: { id: string; name: string };
    secondaryLoanOfficer: { id: string; name: string } | null;
    payrollCompRequests: Array<{
      status: PayrollCompRequestStatus;
      expectedRevenue: Prisma.Decimal;
    }>;
  };
  seniorProcessor: { id: string; name: string } | null;
  juniorProcessor: { id: string; name: string } | null;
}, pilotSync?: AriveSyncView) {
  const fallbackBorrowerName = splitBorrowerName(row.loan.borrowerName);
  return {
    ...row,
    ariveSync: pilotSync ?? null,
    dateAssigned: row.dateAssigned.toISOString(),
    statusChangedAt: row.statusChangedAt.toISOString(),
    estimatedSigningAt: row.estimatedSigningAt?.toISOString() || null,
    appraisalOrderedAt: row.appraisalOrderedAt?.toISOString() || null,
    appraisalScheduledAt: row.appraisalScheduledAt?.toISOString() || null,
    appraisalBackAt: row.appraisalBackAt?.toISOString() || null,
    payoffOrderedAt: row.payoffOrderedAt?.toISOString() || null,
    payoffExpiresAt: row.payoffExpiresAt?.toISOString() || null,
    hoiOrderedAt: row.hoiOrderedAt?.toISOString() || null,
    cdWarningStartsAt: row.cdWarningStartsAt?.toISOString() || null,
    rateLockExpiresAt: row.rateLockExpiresAt?.toISOString() || null,
    rateLockConfirmedAt: row.rateLockConfirmedAt?.toISOString() || null,
    rateLockRequestedAt: row.rateLockRequestedAt?.toISOString() || null,
    approvedWithConditionsAt: row.approvedWithConditionsAt?.toISOString() || null,
    fundedAt: row.fundedAt?.toISOString() || null,
    firstPaymentAt: row.firstPaymentAt?.toISOString() || null,
    sixthPaymentAt: row.sixthPaymentAt?.toISOString() || null,
    movedAt: row.movedAt?.toISOString() || null,
    archivedAt: row.archivedAt?.toISOString() || null,
    updatedAt: row.updatedAt.toISOString(),
    projectedRevenue: row.projectedRevenue === null ? null : Number(row.projectedRevenue),
    finalRevenue: row.finalRevenue === null ? null : Number(row.finalRevenue),
    payrollSubmitted: row.loan.payrollCompRequests.length > 0,
    payrollStatus: row.loan.payrollCompRequests[0]?.status || null,
    daysInStatus: calculateDaysInStatus(row.statusChangedAt),
    loan: {
      id: row.loan.id,
      loanNumber: row.loan.loanNumber,
      loanOfficerId: row.loan.loanOfficerId,
      borrowerName: row.loan.borrowerName,
      program: row.loan.program,
      payrollCompRequests: row.loan.payrollCompRequests,
      amount: Number(row.loan.amount),
      borrowerFirstName:
        row.loan.borrowerFirstName || fallbackBorrowerName.firstName,
      borrowerLastName:
        row.loan.borrowerLastName || fallbackBorrowerName.lastName,
      loanOfficer: { id: (row.loan.secondaryLoanOfficer || row.loan.loanOfficer).id, name: (row.loan.secondaryLoanOfficer || row.loan.loanOfficer).name },
      secondaryLoanOfficer: row.loan.secondaryLoanOfficer ? {id:row.loan.secondaryLoanOfficer.id,name:row.loan.secondaryLoanOfficer.name} : null,
    },
  };
}

export type ProcessingPipelineRow = ReturnType<typeof serializeRow> & { canEdit: boolean };

export type ProcessingPipelineFilters = {
  loanOfficerIds?: string[];
  teamLoanOfficerIds?: string[];
  assignedFrom?: string;
  assignedTo?: string;
  loanNumbers?: string[];
  borrowerNames?: string[];
  loanAmountMin?: number;
  loanAmountMax?: number;
  loanTypes?: string[];
  loanPrograms?: string[];
  states?: string[];
  lenders?: string[];
  leadSources?: string[];
  juniorProcessorIds?: string[];
  seniorProcessorIds?: string[];
  pipelineStatuses?: ProcessingPipelineStatus[];
  ariveStages?: string[];
  daysInStatusMin?: number;
  daysInStatusMax?: number;
  titleStatuses?: ProcessingItemStatus[];
  payoffStatuses?: ProcessingItemStatus[];
  hoiStatuses?: ProcessingItemStatus[];
  appraisalNeeded?: Array<'YES' | 'NO' | 'BLANK'>;
  appraisalNotes?: string;
  appraisalOrderedFrom?: string;
  appraisalOrderedTo?: string;
  appraisalBackFrom?: string;
  appraisalBackTo?: string;
  cdSent?: Array<'YES' | 'NO' | 'BLANK'>;
  missingItemsCurrentStatus?: string;
  extraNotes?: string;
  restructureNotes?: string;
  rateLock?: Array<'YES' | 'NO' | 'BLANK'>;
  rateLockExpiresFrom?: string;
  rateLockExpiresTo?: string;
  fundedFrom?: string;
  fundedTo?: string;
  estimatedSigningFrom?: string;
  estimatedSigningTo?: string;
  firstPaymentFrom?: string;
  firstPaymentTo?: string;
  sixthPaymentFrom?: string;
  sixthPaymentTo?: string;
  projectedRevenueMin?: number;
  projectedRevenueMax?: number;
  finalRevenueMin?: number;
  finalRevenueMax?: number;
};

function endOfInputDay(value?: string) {
  if (!value) return undefined;
  const date = new Date(`${value}T23:59:59.999Z`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function startOfInputDay(value?: string) {
  if (!value) return undefined;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function nullableBooleanWhere(
  field: 'appraisalNeeded' | 'rateLock' | 'cdSent',
  values?: Array<'YES' | 'NO' | 'BLANK'>,
): Prisma.ProcessingPipelineLoanWhereInput | null {
  if (!values?.length) return null;
  const booleans: boolean[] = [];
  if (values.includes('YES')) booleans.push(true);
  if (values.includes('NO')) booleans.push(false);
  const includeBlank = values.includes('BLANK');
  if (includeBlank && booleans.length > 0) {
    return { OR: [{ [field]: { in: booleans } }, { [field]: null }] };
  }
  return includeBlank ? { [field]: null } : { [field]: { in: booleans } };
}

function processorFilter(
  field: 'juniorProcessorId' | 'seniorProcessorId',
  values?: string[],
): Prisma.ProcessingPipelineLoanWhereInput | null {
  if (!values?.length) return null;
  const ids = values.filter((value) => value !== '__unassigned__');
  const includeUnassigned = values.includes('__unassigned__');
  if (includeUnassigned && ids.length > 0) {
    return { OR: [{ [field]: { in: ids } }, { [field]: null }] };
  }
  return includeUnassigned ? { [field]: null } : { [field]: { in: ids } };
}

function buildFilterWhere(filters?: ProcessingPipelineFilters) {
  if (!filters) return [] as Prisma.ProcessingPipelineLoanWhereInput[];
  const clauses: Prisma.ProcessingPipelineLoanWhereInput[] = [];
  if (filters.loanOfficerIds?.length) {
    clauses.push({ loan: effectiveLoanOfficerWhere(filters.loanOfficerIds) });
  }
  if (filters.teamLoanOfficerIds?.length) {
    clauses.push({ loan: effectiveLoanOfficerWhere(filters.teamLoanOfficerIds) });
  }
  if (filters.loanNumbers?.length) {
    clauses.push({ loan: { loanNumber: { in: filters.loanNumbers } } });
  }
  if (filters.borrowerNames?.length) {
    clauses.push({ loan: { borrowerName: { in: filters.borrowerNames } } });
  }
  if (filters.loanAmountMin !== undefined || filters.loanAmountMax !== undefined) {
    clauses.push({
      loan: {
        amount: {
          gte: filters.loanAmountMin,
          lte: filters.loanAmountMax,
        },
      },
    });
  }
  if (filters.loanTypes?.length) clauses.push({ loanType: { in: filters.loanTypes } });
  if (filters.loanPrograms?.length) {
    clauses.push({ loan: { program: { in: filters.loanPrograms } } });
  }
  if (filters.states?.length) clauses.push({ propertyState: { in: filters.states } });
  if (filters.lenders?.length) clauses.push({ lender: { in: filters.lenders } });
  if (filters.leadSources?.length) {
    clauses.push({ leadSource: { in: filters.leadSources } });
  }
  const junior = processorFilter('juniorProcessorId', filters.juniorProcessorIds);
  const senior = processorFilter('seniorProcessorId', filters.seniorProcessorIds);
  if (junior) clauses.push(junior);
  if (senior) clauses.push(senior);
  if (filters.ariveStages?.length) {
    clauses.push({ ariveSync: { is: { workerOwner: 'GENERALIZED', enrollmentStatus: 'VERIFIED', enabled: true, lastSuccessAt: { not: null }, sourceStage: { in: filters.ariveStages.slice(0, 30) } } } });
  }
  if (filters.pipelineStatuses?.length) {
    clauses.push({ pipelineStatus: { in: filters.pipelineStatuses } });
  }
  if (filters.titleStatuses?.length) clauses.push({ titleStatus: { in: filters.titleStatuses } });
  if (filters.payoffStatuses?.length) clauses.push({ payoffStatus: { in: filters.payoffStatuses } });
  if (filters.hoiStatuses?.length) clauses.push({ hoiStatus: { in: filters.hoiStatuses } });

  const assignedFrom = startOfInputDay(filters.assignedFrom);
  const assignedTo = endOfInputDay(filters.assignedTo);
  if (assignedFrom || assignedTo) clauses.push({ dateAssigned: { gte: assignedFrom, lte: assignedTo } });
  const appraisalOrderedFrom = startOfInputDay(filters.appraisalOrderedFrom);
  const appraisalOrderedTo = endOfInputDay(filters.appraisalOrderedTo);
  if (appraisalOrderedFrom || appraisalOrderedTo) {
    clauses.push({ appraisalOrderedAt: { gte: appraisalOrderedFrom, lte: appraisalOrderedTo } });
  }
  const appraisalBackFrom = startOfInputDay(filters.appraisalBackFrom);
  const appraisalBackTo = endOfInputDay(filters.appraisalBackTo);
  if (appraisalBackFrom || appraisalBackTo) {
    clauses.push({ appraisalBackAt: { gte: appraisalBackFrom, lte: appraisalBackTo } });
  }
  const rateLockExpiresFrom = startOfInputDay(filters.rateLockExpiresFrom);
  const rateLockExpiresTo = endOfInputDay(filters.rateLockExpiresTo);
  if (rateLockExpiresFrom || rateLockExpiresTo) {
    clauses.push({ rateLockExpiresAt: { gte: rateLockExpiresFrom, lte: rateLockExpiresTo } });
  }
  const fundedFrom = startOfInputDay(filters.fundedFrom);
  const fundedTo = endOfInputDay(filters.fundedTo);
  if (fundedFrom || fundedTo) clauses.push({ fundedAt: { gte: fundedFrom, lte: fundedTo } });
  const estimatedSigningFrom = startOfInputDay(filters.estimatedSigningFrom);
  const estimatedSigningTo = endOfInputDay(filters.estimatedSigningTo);
  if (estimatedSigningFrom || estimatedSigningTo) {
    clauses.push({
      estimatedSigningAt: {
        gte: estimatedSigningFrom,
        lte: estimatedSigningTo,
      },
    });
  }
  const firstPaymentFrom = startOfInputDay(filters.firstPaymentFrom);
  const firstPaymentTo = endOfInputDay(filters.firstPaymentTo);
  if (firstPaymentFrom || firstPaymentTo) {
    clauses.push({ firstPaymentAt: { gte: firstPaymentFrom, lte: firstPaymentTo } });
  }
  const sixthPaymentFrom = startOfInputDay(filters.sixthPaymentFrom);
  const sixthPaymentTo = endOfInputDay(filters.sixthPaymentTo);
  if (sixthPaymentFrom || sixthPaymentTo) {
    clauses.push({ sixthPaymentAt: { gte: sixthPaymentFrom, lte: sixthPaymentTo } });
  }

  if (filters.daysInStatusMin !== undefined || filters.daysInStatusMax !== undefined) {
    const now = Date.now();
    const oldestAllowed = filters.daysInStatusMax === undefined
      ? undefined
      : new Date(now - (filters.daysInStatusMax + 1) * 86_400_000);
    const newestAllowed = filters.daysInStatusMin === undefined
      ? undefined
      : new Date(now - filters.daysInStatusMin * 86_400_000);
    clauses.push({ statusChangedAt: { gt: oldestAllowed, lte: newestAllowed } });
  }

  const appraisalNeeded = nullableBooleanWhere('appraisalNeeded', filters.appraisalNeeded);
  const rateLock = nullableBooleanWhere('rateLock', filters.rateLock);
  const cdSent = nullableBooleanWhere('cdSent', filters.cdSent);
  if (appraisalNeeded) clauses.push(appraisalNeeded);
  if (rateLock) clauses.push(rateLock);
  if (cdSent) clauses.push(cdSent);
  if (filters.appraisalNotes?.trim()) {
    clauses.push({ appraisalNotes: { contains: filters.appraisalNotes.trim(), mode: 'insensitive' } });
  }
  if (filters.missingItemsCurrentStatus?.trim()) {
    clauses.push({
      missingItemsCurrentStatus: {
        contains: filters.missingItemsCurrentStatus.trim(),
        mode: 'insensitive',
      },
    });
  }
  if (filters.extraNotes?.trim()) {
    clauses.push({ extraNotes: { contains: filters.extraNotes.trim(), mode: 'insensitive' } });
  }
  if (filters.restructureNotes?.trim()) {
    clauses.push({ restructureNotes: { contains: filters.restructureNotes.trim(), mode: 'insensitive' } });
  }
  if (filters.projectedRevenueMin !== undefined || filters.projectedRevenueMax !== undefined) {
    clauses.push({
      projectedRevenue: {
        gte: filters.projectedRevenueMin,
        lte: filters.projectedRevenueMax,
      },
    });
  }
  if (filters.finalRevenueMin !== undefined || filters.finalRevenueMax !== undefined) {
    clauses.push({
      finalRevenue: {
        gte: filters.finalRevenueMin,
        lte: filters.finalRevenueMax,
      },
    });
  }
  return clauses;
}

const processingPipelineRowInclude = (pilot: boolean) => ({
        loan: {
          select: {
            ...pilotIdentitySelect,
            borrowerPhone: pilot,
            borrowerEmail: pilot,
            propertyAddress: pilot,
            id: true,
            loanNumber: true,
            loanOfficerId: true,
            borrowerName: true,
            borrowerFirstName: true,
            borrowerLastName: true,
            amount: true,
            program: true,
            payrollCompRequests: {
              where: { status: { not: PayrollCompRequestStatus.REJECTED } },
              orderBy: { submittedAt: 'desc' },
              take: 1,
              select: {
                status: true,
                expectedRevenue: true,
              },
            },
          },
        },
        seniorProcessor: { select: { id: true, name: true } },
        juniorProcessor: { select: { id: true, name: true } },
      } satisfies Prisma.ProcessingPipelineLoanInclude);

async function loadProcessingRows(actor: Actor, ids: string[], viewScope?: ProcessingLayoutScope) {
  if (!ids.length) return [];
  const rows = await prisma.processingPipelineLoan.findMany({
    where: { AND: [scopeWhere(actor, viewScope), { id: { in: ids } }] },
    include: processingPipelineRowInclude(actor.canViewGeneralizedArive),
  });
  const projections = actor.canViewGeneralizedArive ? await readPilotProjections(rows.map(row => row.id)) : null;
  return orderPipelineRows(ids, rows).flatMap(row => {
    const projection = projections?.get(row.id);
    const effective = projections ? effectivePilotRow(row, projection) : row;
    if (effective.archivedAt) return [];
    return [{...serializeRow(effective, projections ? pilotSyncView(row.loan,projection) : undefined),
      canEdit: !projections && canEditProcessingPipelineMethod(actor.role,row.processingMethod)}];
  });
}

/** Reauthorize every continuation; client-supplied IDs never bypass visibility. */
export async function getProcessingPipelineRows(input: { ids: string[]; viewScope?: ProcessingLayoutScope }) {
  noStore();
  const actor = await getActor();
  if (!actor || !getProcessingPipelineAccess(actor.role).canView) {
    return { success: false as const, error: 'Not authorized.' };
  }
  if (!Array.isArray(input.ids) || input.ids.length > PIPELINE_ROW_BATCH_SIZE || input.ids.some((id) => typeof id !== 'string')) {
    return { success: false as const, error: 'Invalid pipeline batch.' };
  }
  const rows = await loadProcessingRows(actor, [...new Set(input.ids)], input.viewScope);
  return {
    success: true as const,
    rows,
    viewerId: actor.id,
    role: actor.role,
    pilotMode: actor.canViewGeneralizedArive,
  };
}

export async function getProcessingPipeline(input?: {
  sheet?: ProcessingPipelineSheet;
  rateLockRequestsOnly?: boolean;
  allSheets?: boolean;
  search?: string;
  sortBy?: 'ariveStage' | 'pipelineStatus' | 'dateAssigned' | 'statusChangedAt' | 'borrowerName' | 'loanNumber';
  sortDirection?: 'asc' | 'desc';
  filters?: ProcessingPipelineFilters;
  viewScope?: ProcessingLayoutScope;
}) {
  noStore();
  const actor = await getActor();
  if (!actor) return { success: false as const, error: 'Not authenticated.' };
  const access = getProcessingPipelineAccess(actor.role);
  if (!access.canView) return { success: false as const, error: 'Not authorized.' };
  const rateLockRequestsOnly = input?.rateLockRequestsOnly === true;
  const allSheets = input?.allSheets === true && Boolean(input?.search?.trim());
  if (
    rateLockRequestsOnly &&
    !isProcessingLeadership(actor.role)
  ) {
    return { success: false as const, error: 'Rate Lock Requests are limited to Managers and Admins.' };
  }

  const search = input?.search?.trim();
  const where: Prisma.ProcessingPipelineLoanWhereInput = {
    AND: [
      scopeWhere(actor, input?.viewScope),
      allSheets
        ? {}
        : rateLockRequestsOnly
          ? { rateLockRequestedAt: { not: null } }
          : { sheet: input?.sheet || ProcessingPipelineSheet.PIPELINE },
      ...(search
        ? [{
            OR: [
              { loan: { loanNumber: { contains: search, mode: 'insensitive' as const } } },
              { loan: { borrowerName: { contains: search, mode: 'insensitive' as const } } },
              {
                loan: {
                  OR: [
                    {
                      secondaryLoanOfficer: {
                        name: { contains: search, mode: 'insensitive' as const },
                      },
                    },
                    {
                      AND: [
                        { secondaryLoanOfficerId: null },
                        {
                          loanOfficer: {
                            name: { contains: search, mode: 'insensitive' as const },
                          },
                        },
                      ],
                    },
                  ],
                },
              },
              { seniorProcessor: { name: { contains: search, mode: 'insensitive' as const } } },
              { juniorProcessor: { name: { contains: search, mode: 'insensitive' as const } } },
              { lender: { contains: search, mode: 'insensitive' as const } },
            ],
          }]
        : []),
      ...buildFilterWhere(actor.canViewGeneralizedArive ? input?.filters : { ...input?.filters, ariveStages: undefined }),
    ],
  };

  const sortDirection = input?.sortDirection === 'asc' ? 'asc' : 'desc';
  let orderBy:
    | Prisma.ProcessingPipelineLoanOrderByWithRelationInput
    | Prisma.ProcessingPipelineLoanOrderByWithRelationInput[];
  if (input?.sortBy === 'ariveStage' && actor.canViewGeneralizedArive) orderBy = [{ ariveSync: { sourceStage: { sort: sortDirection, nulls: 'last' } } }, { pipelineStatus: sortDirection }];
  else if (input?.sortBy === 'borrowerName') orderBy = { loan: { borrowerName: sortDirection } };
  else if (input?.sortBy === 'loanNumber') orderBy = { loan: { loanNumber: sortDirection } };
  else if (input?.sortBy === 'statusChangedAt') orderBy = { statusChangedAt: sortDirection };
  else if (input?.sortBy === 'dateAssigned') orderBy = { dateAssigned: sortDirection };
  else {
    orderBy = [
      { pipelineStatus: 'asc' },
      { statusChangedAt: 'asc' },
      { dateAssigned: 'desc' },
    ];
  }

  // Keep full-result ordering/filtering, but transfer detailed rows in bounded chunks.
  // A stable ID manifest prevents concurrent edits from shifting offset pages.
  // Sample before building the manifest. A change during this read must
  // still be seen by the next poll, even if the last page arrives later.
  const pilotRevision = actor.canViewGeneralizedArive
    ? String((await prisma.pilotAriveControl.findUnique({ where: { id: 'company' }, select: { revision: true } }))?.revision ?? 0)
    : undefined;
  const orderedIds = actor.canViewGeneralizedArive
    ? orderPilotRows(await pilotReadIndex(actor, where), input?.sortBy, input?.sortDirection)
    : await prisma.processingPipelineLoan.findMany({
    where,
    select: { id: true },
    orderBy: [...(Array.isArray(orderBy) ? orderBy : [orderBy]), { id: 'asc' }],
  });
  const ids = orderedIds.map((row) => row.id);
  const rows = await loadProcessingRows(actor, ids.slice(0, PIPELINE_ROW_BATCH_SIZE), input?.viewScope);
  const total = ids.length - (Math.min(ids.length, PIPELINE_ROW_BATCH_SIZE) - rows.length);


  return {
    success: true as const,
    rows,
    total,
    page: 1,
    pageSize: PIPELINE_ROW_BATCH_SIZE,
    remainingIds: ids.slice(PIPELINE_ROW_BATCH_SIZE),
    canEdit: !actor.canViewGeneralizedArive && (access.canEdit || actor.role === UserRole.LOAN_OFFICER),
    pilotMode: actor.canViewGeneralizedArive,
    pilotRevision,
    viewerId: actor.id,
    role: actor.role,
  };
}

/** Reference lists are loaded once per workspace, not on every row refresh. */
export async function getProcessingPipelineMetadata() {
  noStore();
  const actor = await getActor();
  if (!actor || !getProcessingPipelineAccess(actor.role).canView) {
    return { success: false as const, error: 'Not authorized.' };
  }
  const [teams, juniorProcessors, seniorProcessors] = await Promise.all([
    prisma.leadUserTeam.findMany({
      where: { active: true },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        color: true,
        colors: true,
        members: { select: { userId: true } },
      },
    }),
    isProcessingLeadership(actor.role) ? prisma.user.findMany({
      where: {
        active: true,
        OR: [
          { role: UserRole.PROCESSOR_JR },
          { roles: { has: UserRole.PROCESSOR_JR } },
        ],
      },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }) : Promise.resolve([]),
    isProcessingLeadership(actor.role) ? prisma.user.findMany({
      where: {
        active: true,
        OR: [
          { role: UserRole.PROCESSOR_SR },
          { roles: { has: UserRole.PROCESSOR_SR } },
        ],
      },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }) : Promise.resolve([]),
  ]);
  return {
    success: true as const,
    teams: teams.map((team) => ({
      id: team.id,
      name: team.name,
      color: team.color,
      colors: team.colors?.length ? team.colors : [team.color],
      memberCount: team.members.length,
      memberIds: team.members.map((member) => member.userId),
    })),
    juniorProcessorOptions:
      isProcessingLeadership(actor.role)
        ? juniorProcessors
        : [],
    seniorProcessorOptions:
      isProcessingLeadership(actor.role)
        ? seniorProcessors
        : [],
  };
}

export async function getDashboardPipelineCounts() {
  noStore();
  const actor = await getActor();
  if (!actor) return { success: false as const, error: 'Not authenticated.' };
  if (!canAccessPipelinePortal(actor) || !getProcessingPipelineAccess(actor.role).canView) {
    return { success: false as const, error: 'Not authorized.' };
  }

  const where = scopeWhere(actor);
  const { counts, sheets, add } = dashboardPipelineTotals();
  if (actor.canViewGeneralizedArive) {
    // Pilot displays the effective processing index only. Never mix in standard pre-processing.
    const rows = await pilotReadIndex(actor, where);
    for (const row of rows) add(row.sheet, row.pipelineStatus, 1, row.ariveSync?.sourceStage);
  } else {
    const grouped = prisma.processingPipelineLoan.groupBy({
      by: ['sheet', 'pipelineStatus'],
      where,
      _count: { _all: true },
    });
    const early = dashboardPreProcessingFilters(actor);
    if (early) {
      // Read one snapshot so a handoff to Processing cannot count the same loan in both views.
      const [groups, plusOne, disclosures, processing] = await prisma.$transaction([
        grouped,
        prisma.loan.count({ where: early.plusOne }),
        prisma.loan.count({ where: early.disclosures }),
        prisma.loan.count({ where: early.processing }),
      ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
      counts.PLUS_ONE = plusOne;
      counts.DISCLOSURE_SENT = disclosures;
      counts.SUBMITTED_TO_PROCESSING = processing;
      for (const row of groups) add(row.sheet, row.pipelineStatus, row._count._all);
    } else {
      for (const row of await grouped) add(row.sheet, row.pipelineStatus, row._count._all);
    }
  }
  return { success: true as const, userId: actor.id, role: actor.role, counts, sheets };
}

export async function getProcessingPipelineSheetCounts() {
  noStore();
  const actor = await getActor();
  if (!actor) return { success: false as const, error: 'Not authenticated.' };
  const access = getProcessingPipelineAccess(actor.role);
  if (!access.canView) return { success: false as const, error: 'Not authorized.' };

  if (actor.canViewGeneralizedArive) {
    const rows = await pilotReadIndex(actor,scopeWhere(actor));
    const counts: Partial<Record<ProcessingPipelineSheet, number>> = {};
    for (const row of rows) counts[row.sheet] = (counts[row.sheet] ?? 0) + 1;
    return {success:true as const, counts};
  }
  const grouped = await prisma.processingPipelineLoan.groupBy({
    by: ['sheet'],
    where: scopeWhere(actor),
    _count: { _all: true },
  });
  const counts = Object.fromEntries(
    grouped.map((row) => [row.sheet, row._count._all])
  ) as Partial<Record<ProcessingPipelineSheet, number>>;

  return { success: true as const, counts };
}

/** Stage facets for the future design use the same access/filter predicates as rows. */
export async function getProcessingAriveStageCounts(input: { sheet: ProcessingPipelineSheet; filters?: ProcessingPipelineFilters; viewScope?: ProcessingLayoutScope }) {
  noStore();
  const actor = await getActor();
  if (!actor || !getProcessingPipelineAccess(actor.role).canView) return { success: false as const, error: 'Not authorized.' };
  if (!actor.canViewGeneralizedArive) return { success: true as const, options: [], counts: [] };
  const rows = await pilotReadIndex(actor,{AND:[scopeWhere(actor,input.viewScope), {sheet:input.sheet}, ...buildFilterWhere(input.filters)]});
  const groups = new Map<string,number>();
  for (const row of rows) if (row.ariveSync?.sourceStage) groups.set(row.ariveSync.sourceStage,(groups.get(row.ariveSync.sourceStage) ?? 0)+1);
  const known = new Map(ARIVE_LOAN_STAGE_OPTIONS.map(option => [option.value, option.label]));
  return { success: true as const, options: ARIVE_LOAN_STAGE_OPTIONS, counts: [...groups].map(([value,count])=>({value,label:known.get(value) || value,count})) };
}

export async function getProcessingPipelineFilterOptions(
  sheet: ProcessingPipelineSheet,
  rateLockRequestsOnly = false,
  viewScope?: ProcessingLayoutScope,
) {
  noStore();
  const actor = await getActor();
  if (!actor) return { success: false as const, error: 'Not authenticated.' };
  const access = getProcessingPipelineAccess(actor.role);
  if (!access.canView) return { success: false as const, error: 'Not authorized.' };
  if (
    rateLockRequestsOnly &&
    !isProcessingLeadership(actor.role)
  ) {
    return { success: false as const, error: 'Rate Lock Requests are limited to Managers and Admins.' };
  }

  const optionsWhere: Prisma.ProcessingPipelineLoanWhereInput = {
      AND: [
        scopeWhere(actor, viewScope),
        rateLockRequestsOnly
          ? { rateLockRequestedAt: { not: null } }
          : { sheet },
      ],
  };
  const rows = actor.canViewGeneralizedArive ? await pilotReadIndex(actor,optionsWhere) : await prisma.processingPipelineLoan.findMany({
    where: optionsWhere,
    select: {
      loanType: true,
      propertyState: true,
      lender: true,
      leadSource: true,
      loan: {
        select: {
          loanNumber: true,
          borrowerName: true,
          program: true,
          loanOfficer: { select: { id: true, name: true } },
          secondaryLoanOfficer: { select: { id: true, name: true } },
        },
      },
      juniorProcessor: { select: { id: true, name: true } },
      seniorProcessor: { select: { id: true, name: true } },
    },
    orderBy: { dateAssigned: 'desc' },
  });

  const uniqueTextOptions = (values: Array<string | null>) =>
    Array.from(new Set(values.map((value) => value?.trim()).filter(Boolean) as string[]))
      .sort((a, b) => a.localeCompare(b))
      .map((value) => ({ value, label: value }));
  const uniqueUserOptions = (values: Array<{ id: string; name: string } | null>) =>
    Array.from(
      new Map(
        values
          .filter((value): value is { id: string; name: string } => Boolean(value))
          .map((value) => [value.id, { value: value.id, label: value.name }])
      ).values()
    ).sort((a, b) => a.label.localeCompare(b.label));

  return {
    success: true as const,
    options: {
      loanOfficers: uniqueUserOptions(
        rows.map((row) => row.loan.secondaryLoanOfficer || row.loan.loanOfficer),
      ),
      loanNumbers: uniqueTextOptions(rows.map((row) => row.loan.loanNumber)),
      borrowerNames: uniqueTextOptions(rows.map((row) => row.loan.borrowerName)),
      loanTypes: uniqueTextOptions(rows.map((row) => row.loanType)),
      loanPrograms: uniqueTextOptions(rows.map((row) => row.loan.program)),
      states: uniqueTextOptions(rows.map((row) => row.propertyState)),
      lenders: uniqueTextOptions(rows.map((row) => row.lender)),
      leadSources: uniqueTextOptions(rows.map((row) => row.leadSource)),
      juniorProcessors: [
        { value: '__unassigned__', label: 'Unassigned' },
        ...uniqueUserOptions(rows.map((row) => row.juniorProcessor)),
      ],
      seniorProcessors: [
        { value: '__unassigned__', label: 'Unassigned' },
        ...uniqueUserOptions(rows.map((row) => row.seniorProcessor)),
      ],
    },
  };
}

export async function reassignProcessingPipelineJuniorProcessor(input: {
  id: string;
  version: number;
  juniorProcessorId: string | null;
}) {
  const actor = await getActor();
  if (actor?.canViewGeneralizedArive) return { success: false as const, error: 'Switch to Standard mode to change a live processing file.' };
  if (!actor) return { success: false as const, error: 'Not authenticated.' };
  if (!isProcessingLeadership(actor.role)) {
    return {
      success: false as const,
      error: 'Only Managers and Admins can reassign Jr Processors.',
    };
  }

  const juniorProcessorId = input.juniorProcessorId?.trim() || null;
  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.processingPipelineLoan.findFirst({
      where: { AND: [{ id: input.id }, scopeWhere(actor)] },
      select: {
        id: true,
        loanId: true,
        sheet: true,
        version: true,
        juniorProcessorId: true,
        juniorProcessor: { select: { id: true, name: true } },
      },
    });
    if (!current) {
      return { kind: 'error' as const, error: 'Pipeline row not found.' };
    }
    if (
      current.sheet === ProcessingPipelineSheet.FUNDING &&
      actor.role !== UserRole.PROCESSING_MANAGER
    ) {
      return { kind: 'error' as const, error: 'Funded loans are read-only.' };
    }
    if (current.version !== input.version) {
      return { kind: 'conflict' as const, version: current.version };
    }

    const nextJuniorProcessor = juniorProcessorId
      ? await tx.user.findFirst({
          where: {
            id: juniorProcessorId,
            active: true,
            OR: [
              { role: UserRole.PROCESSOR_JR },
              { roles: { has: UserRole.PROCESSOR_JR } },
            ],
          },
          select: { id: true, name: true },
        })
      : null;
    if (juniorProcessorId && !nextJuniorProcessor) {
      return {
        kind: 'error' as const,
        error: 'Select an active Jr Processor.',
      };
    }
    if (current.juniorProcessorId === juniorProcessorId) {
      return {
        kind: 'ok' as const,
        version: current.version,
        juniorProcessor: current.juniorProcessor,
      };
    }

    const updated = await tx.processingPipelineLoan.updateMany({
      where: { id: current.id, version: input.version },
      data: {
        juniorProcessorId,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) {
      return { kind: 'conflict' as const, version: current.version };
    }

    await tx.auditLog.create({
      data: {
        loanId: current.loanId,
        userId: actor.id,
        action: 'PROCESSING_PIPELINE_JR_PROCESSOR_REASSIGNED',
        details: JSON.stringify({
          processingPipelineLoanId: current.id,
          previousJuniorProcessorId: current.juniorProcessor?.id || null,
          previousJuniorProcessorName: current.juniorProcessor?.name || null,
          newJuniorProcessorId: nextJuniorProcessor?.id || null,
          newJuniorProcessorName: nextJuniorProcessor?.name || null,
          actorName: actor.name,
        }),
      },
    });
    return {
      kind: 'ok' as const,
      version: input.version + 1,
      juniorProcessor: nextJuniorProcessor,
    };
  });

  if (result.kind === 'error') {
    return { success: false as const, error: result.error };
  }
  if (result.kind === 'conflict') {
    return {
      success: false as const,
      conflict: true as const,
      version: result.version,
      error: 'This row changed in another session. Refreshing the latest values.',
    };
  }
  await notifyProcessingManagers({
    processingPipelineLoanId: input.id,
    event: 'REASSIGNED',
    eventLabel: 'Jr Processor assignment changed',
    actorName: actor.name,
    summary: result.juniorProcessor
      ? `The file was assigned to ${result.juniorProcessor.name}.`
      : 'The Jr Processor assignment was cleared.',
  });
  return {
    success: true as const,
    version: result.version,
    patch: { juniorProcessor: result.juniorProcessor },
  };
}

export async function reassignProcessingPipelineSeniorProcessor(input: {
  id: string;
  version: number;
  seniorProcessorId: string | null;
}) {
  const actor = await getActor();
  if (actor?.canViewGeneralizedArive) return { success: false as const, error: 'Switch to Standard mode to change a live processing file.' };
  if (!actor) return { success: false as const, error: 'Not authenticated.' };
  if (!isProcessingLeadership(actor.role)) {
    return {
      success: false as const,
      error: 'Only processing leadership can reassign Sr Processors.',
    };
  }

  const seniorProcessorId = input.seniorProcessorId?.trim() || null;
  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.processingPipelineLoan.findFirst({
      where: { AND: [{ id: input.id }, scopeWhere(actor)] },
      select: {
        id: true,
        loanId: true,
        sheet: true,
        version: true,
        seniorProcessorId: true,
        seniorProcessor: { select: { id: true, name: true } },
      },
    });
    if (!current) return { kind: 'error' as const, error: 'Pipeline row not found.' };
    if (
      current.sheet === ProcessingPipelineSheet.FUNDING &&
      actor.role !== UserRole.PROCESSING_MANAGER
    ) {
      return { kind: 'error' as const, error: 'Funded loans are read-only.' };
    }
    if (current.version !== input.version) {
      return { kind: 'conflict' as const, version: current.version };
    }

    const nextSeniorProcessor = seniorProcessorId
      ? await tx.user.findFirst({
          where: {
            id: seniorProcessorId,
            active: true,
            OR: [
              { role: UserRole.PROCESSOR_SR },
              { roles: { has: UserRole.PROCESSOR_SR } },
            ],
          },
          select: { id: true, name: true },
        })
      : null;
    if (seniorProcessorId && !nextSeniorProcessor) {
      return { kind: 'error' as const, error: 'Select an active Sr Processor.' };
    }
    if (current.seniorProcessorId === seniorProcessorId) {
      return {
        kind: 'ok' as const,
        version: current.version,
        seniorProcessor: current.seniorProcessor,
        changed: false,
      };
    }

    const updated = await tx.processingPipelineLoan.updateMany({
      where: { id: current.id, version: input.version },
      data: {
        seniorProcessorId,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) {
      return { kind: 'conflict' as const, version: current.version };
    }
    await tx.auditLog.create({
      data: {
        loanId: current.loanId,
        userId: actor.id,
        action: 'PROCESSING_PIPELINE_SR_PROCESSOR_REASSIGNED',
        details: JSON.stringify({
          processingPipelineLoanId: current.id,
          previousSeniorProcessorId: current.seniorProcessor?.id || null,
          previousSeniorProcessorName: current.seniorProcessor?.name || null,
          newSeniorProcessorId: nextSeniorProcessor?.id || null,
          newSeniorProcessorName: nextSeniorProcessor?.name || null,
          actorName: actor.name,
        }),
      },
    });
    return {
      kind: 'ok' as const,
      version: input.version + 1,
      seniorProcessor: nextSeniorProcessor,
      changed: true,
    };
  });

  if (result.kind === 'error') return { success: false as const, error: result.error };
  if (result.kind === 'conflict') {
    return {
      success: false as const,
      conflict: true as const,
      version: result.version,
      error: 'This row changed in another session. Refreshing the latest values.',
    };
  }
  if (result.changed) {
    await notifyProcessingManagers({
      processingPipelineLoanId: input.id,
      event: 'REASSIGNED',
      eventLabel: 'Sr Processor assignment changed',
      actorName: actor.name,
      summary: result.seniorProcessor
        ? `The file was assigned to ${result.seniorProcessor.name}.`
        : 'The Sr Processor assignment was cleared.',
    });
  }
  return {
    success: true as const,
    version: result.version,
    patch: { seniorProcessor: result.seniorProcessor },
  };
}

const EDITABLE_FIELDS = [
  'pipelineStatus',
  'titleStatus',
  'payoffStatus',
  'payoffExpiresAt',
  'hoiStatus',
  'appraisalNeeded',
  'appraisalNotes',
  'appraisalOrderedAt',
  'appraisalScheduledAt',
  'appraisalBackAt',
  'estimatedSigningAt',
  'cdSent',
  'missingItemsCurrentStatus',
  'extraNotes',
  'lender',
  'propertyState',
  'finalRevenue',
] as const;
type EditableField = (typeof EDITABLE_FIELDS)[number];

const RESTRUCTURE_PIPELINE_STATUSES = new Set<ProcessingPipelineStatus>([
  ProcessingPipelineStatus.SUSPENDED_RESTRUCTURE,
  ProcessingPipelineStatus.ADVERSE_PENDING,
  ProcessingPipelineStatus.PENDING_APPROVAL,
]);

function appendRestructureNote(
  current: string | null,
  actor: Actor,
  action: string,
  notes: string,
  now: Date,
) {
  const entry = `${now.toISOString()} | ${actor.name} | ${action}\n${notes.trim()}`;
  return current?.trim() ? `${current.trim()}\n\n${entry}` : entry;
}

function normalizeCellValue(field: EditableField, value: unknown) {
  if (field === 'pipelineStatus') {
    if (!Object.values(ProcessingPipelineStatus).includes(value as ProcessingPipelineStatus)) {
      throw new Error('Invalid pipeline status.');
    }
    return value as ProcessingPipelineStatus;
  }
  if (field === 'titleStatus' || field === 'payoffStatus' || field === 'hoiStatus') {
    if (!Object.values(ProcessingItemStatus).includes(value as ProcessingItemStatus)) {
      throw new Error('Invalid item status.');
    }
    return value as ProcessingItemStatus;
  }
  if (field === 'appraisalNeeded' || field === 'cdSent') {
    if (value === null || value === '') return null;
    const parsed = parseOptionalBoolean(value);
    if (parsed === null) throw new Error('Invalid Yes/No value.');
    return parsed;
  }
  if (
    field === 'appraisalOrderedAt' ||
    field === 'appraisalScheduledAt' ||
    field === 'appraisalBackAt' ||
    field === 'estimatedSigningAt' ||
    field === 'payoffExpiresAt'
  ) {
    if (!value) return null;
    const parsed = new Date(String(value));
    if (Number.isNaN(parsed.getTime())) throw new Error('Invalid date.');
    return parsed;
  }
  if (field === 'finalRevenue') {
    if (value === null || value === '') return null;
    const parsed = parseOptionalMoney(value);
    if (parsed === null) throw new Error('Invalid currency value.');
    return parsed;
  }
  if (field === 'propertyState') {
    const normalized = String(value ?? '').trim().toUpperCase();
    if (normalized && !/^[A-Z]{2}$/.test(normalized)) {
      throw new Error('State must be a valid two-letter abbreviation.');
    }
    return normalized || null;
  }
  return String(value ?? '').trim() || null;
}

export async function updateProcessingPipelineCell(input: {
  id: string;
  field: EditableField;
  value: unknown;
  estimatedSigningAt?: string | null;
  payoffExpiresAt?: string | null;
  version: number;
}) {
  const actor = await getActor();
  if (actor?.canViewGeneralizedArive) return { success: false as const, error: 'Switch to Standard mode to change a live processing file.' };
  if (!actor) return { success: false as const, error: 'Not authenticated.' };
  const access = getProcessingPipelineAccess(actor.role);
  if (!access.canEdit && actor.role !== UserRole.LOAN_OFFICER) {
    return { success: false as const, error: 'This pipeline is read-only.' };
  }
  if (!EDITABLE_FIELDS.includes(input.field)) {
    return { success: false as const, error: 'This field cannot be edited.' };
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.processingPipelineLoan.findFirst({
        where: { AND: [{ id: input.id }, editableScopeWhere(actor)] },
      });
      if (!current) throw new Error('Pipeline row not found.');
      if (
        current.sheet === ProcessingPipelineSheet.FUNDING &&
        actor.role !== UserRole.PROCESSING_MANAGER
      ) {
        throw new Error('Funded loans are read-only.');
      }
      if (current.version !== input.version) {
        return { conflict: true as const, version: current.version };
      }
      const nextValue = normalizeCellValue(input.field, input.value);
      const attempted = {
        [input.field]: ariveDateAttempt(input.value, nextValue),
        ...(input.estimatedSigningAt !== undefined ? { estimatedSigningAt: input.estimatedSigningAt || null } : {}),
        ...(input.payoffExpiresAt !== undefined ? { payoffExpiresAt: input.payoffExpiresAt || null } : {}),
      };
      const ariveBlocked = await guardArivePipelineEdit(tx, current, actor.id, attempted);
      if (ariveBlocked) return { ariveBlocked };
      const arive = await ariveEditContext(tx, current);
      if (arive.managed.has(input.field) && Object.entries(attempted).every(([field, value]) => ariveSyncSameValue(field, value, (current as unknown as Record<string, unknown>)[field]))) {
        return { conflict: false as const, unchanged: true as const, version: current.version, patch: {
          approvedWithConditionsAt: current.approvedWithConditionsAt?.toISOString() || null,
          payoffOrderedAt: current.payoffOrderedAt?.toISOString() || null,
          payoffExpiresAt: current.payoffExpiresAt?.toISOString() || null,
          hoiOrderedAt: current.hoiOrderedAt?.toISOString() || null,
          estimatedSigningAt: current.estimatedSigningAt?.toISOString() || null,
        } };
      }
      if (
        (
          input.field === 'titleStatus' ||
          input.field === 'payoffStatus' ||
          input.field === 'payoffExpiresAt' ||
          input.field === 'hoiStatus' ||
          input.field === 'appraisalNeeded' ||
          input.field === 'cdSent'
        ) &&
        isProcessingPipelineFieldLocked(
          input.field === 'payoffExpiresAt' ? 'payoffStatus' : input.field,
          current.lender,
          current.processingMethod,
        )
      ) {
        const rule = getProcessingPipelineLockedDefaults(
          current.lender,
          current.processingMethod,
        );
        throw new Error(
          `${input.field} is locked by the ${rule?.label || 'pipeline'} default rule.`,
        );
      }

      if (input.field === 'pipelineStatus') {
        const nextStatus = nextValue as ProcessingPipelineStatus;
        if (nextStatus === ProcessingPipelineStatus.FUNDED) {
          throw new Error('Use Move to Fundings so a funded date is recorded.');
        }
        const isRestructureStatus = RESTRUCTURE_PIPELINE_STATUSES.has(nextStatus);
        if (current.sheet === ProcessingPipelineSheet.RESTRUCTURE) {
          throw new Error('Use the Restructure action buttons to change this status.');
        }
        if (isRestructureStatus) {
          throw new Error('That status is not available in this pipeline section.');
        }
      }
      const now = new Date();
      let estimatedSigningAt = current.estimatedSigningAt;
      if (
        input.field === 'pipelineStatus' &&
        nextValue === ProcessingPipelineStatus.DOCS_OUT
      ) {
        const signingDateInput = input.estimatedSigningAt || '';
        const parsedSigningDate = /^\d{4}-\d{2}-\d{2}$/.test(signingDateInput)
          ? new Date(`${signingDateInput}T00:00:00.000Z`)
          : null;
        if (
          !parsedSigningDate ||
          Number.isNaN(parsedSigningDate.getTime()) ||
          parsedSigningDate.toISOString().slice(0, 10) !== signingDateInput
        ) {
          throw new Error('A valid estimated signing date is required for Docs Out.');
        }
        estimatedSigningAt = parsedSigningDate;
      } else if (input.field === 'estimatedSigningAt') {
        estimatedSigningAt = nextValue as Date | null;
      }
      let approvedWithConditionsAt = current.approvedWithConditionsAt;
      let payoffOrderedAt = current.payoffOrderedAt;
      let payoffExpiresAt = current.payoffExpiresAt;
      let hoiOrderedAt = current.hoiOrderedAt;
      let lockedDefaultsPatch: Record<string, unknown> = {};
      const data: Prisma.ProcessingPipelineLoanUpdateManyMutationInput = {
        [input.field]: nextValue,
        version: { increment: 1 },
      };
      if (input.field === 'pipelineStatus') {
        data.statusChangedAt = now;
        if (nextValue === ProcessingPipelineStatus.DOCS_OUT) {
          data.estimatedSigningAt = estimatedSigningAt;
        }
        const nextApprovedWithConditionsAt = getApprovedWithConditionsAt(
          nextValue as ProcessingPipelineStatus,
          current.approvedWithConditionsAt,
          now,
        );
        if (nextApprovedWithConditionsAt !== current.approvedWithConditionsAt) {
          approvedWithConditionsAt = nextApprovedWithConditionsAt;
          data.approvedWithConditionsAt = now;
        }
      }
      if (input.field === 'payoffStatus') {
        const nextPayoffStatus = nextValue as ProcessingItemStatus;
        payoffExpiresAt = resolvePayoffExpirationAt(
          nextPayoffStatus,
          input.payoffExpiresAt,
        );
        payoffOrderedAt = getItemOrderedAt(
          nextPayoffStatus,
          current.payoffOrderedAt,
          now,
        );
        data.payoffOrderedAt = payoffOrderedAt;
        data.payoffExpiresAt = payoffExpiresAt;
      } else if (input.field === 'payoffExpiresAt') {
        if (current.payoffStatus !== ProcessingItemStatus.RECEIVED) {
          throw new Error(
            'Payoff Expiration can only be set when Payoff is Received.',
          );
        }
        payoffExpiresAt = resolvePayoffExpirationAt(
          current.payoffStatus,
          nextValue,
        );
      }
      if (input.field === 'hoiStatus') {
        hoiOrderedAt = getItemOrderedAt(
          nextValue as ProcessingItemStatus,
          current.hoiOrderedAt,
          now,
        );
        data.hoiOrderedAt = hoiOrderedAt;
      }
      if (input.field === 'lender') {
        const lockedDefaults = getProcessingPipelineLockedDefaults(
          nextValue as string | null,
          current.processingMethod,
        );
        if (lockedDefaults) {
          Object.assign(data, lockedDefaults.values, {
            payoffOrderedAt: null,
            payoffExpiresAt: null,
            hoiOrderedAt: null,
          });
          payoffOrderedAt = null;
          payoffExpiresAt = null;
          hoiOrderedAt = null;
          lockedDefaultsPatch = {
            ...lockedDefaults.values,
            payoffOrderedAt: null,
            payoffExpiresAt: null,
            hoiOrderedAt: null,
          };
          if (lockedDefaults.kind === 'SPECIAL_LENDER') {
            const rateLockConfirmedAt = current.rateLockConfirmedAt ?? now;
            Object.assign(data, {
              cdWarningStartsAt: null,
              rateLockExpiresAt: null,
              rateLockConfirmedAt,
              rateLockRequestedAt: null,
              rateLockRequestedById: null,
            });
            Object.assign(lockedDefaultsPatch, {
              cdWarningStartsAt: null,
              rateLockExpiresAt: null,
              rateLockConfirmedAt: rateLockConfirmedAt.toISOString(),
              rateLockRequestedAt: null,
              rateLockRequestedById: null,
            });
          }
        }
      }
      await preserveAriveManagedFields(tx, current, data);
      if (arive.managed.has('approvedWithConditionsAt')) approvedWithConditionsAt = current.approvedWithConditionsAt;
      if (arive.managed.has('payoffOrderedAt')) payoffOrderedAt = current.payoffOrderedAt;
      if (arive.managed.has('payoffExpiresAt')) payoffExpiresAt = current.payoffExpiresAt;
      if (arive.managed.has('hoiOrderedAt')) hoiOrderedAt = current.hoiOrderedAt;
      if (arive.managed.has('estimatedSigningAt')) estimatedSigningAt = current.estimatedSigningAt;
      for (const key of Object.keys(lockedDefaultsPatch)) {
        const actual = (data as Record<string, unknown>)[key];
        lockedDefaultsPatch[key] = actual instanceof Date ? actual.toISOString() : actual;
      }
      const updated = await tx.processingPipelineLoan.updateMany({
        where: { id: current.id, version: input.version },
        data,
      });
      if (updated.count !== 1) return { conflict: true as const, version: current.version };

      const previousValue = current[input.field];
      await tx.auditLog.create({
        data: {
          loanId: current.loanId,
          userId: actor.id,
          action: 'PROCESSING_PIPELINE_FIELD_CHANGED',
          details: JSON.stringify({
            processingPipelineLoanId: current.id,
            field: input.field,
            previousValue: previousValue instanceof Date
              ? previousValue.toISOString()
              : previousValue,
            newValue: nextValue instanceof Date ? nextValue.toISOString() : nextValue,
            estimatedSigningAt:
              input.field === 'pipelineStatus' &&
              nextValue === ProcessingPipelineStatus.DOCS_OUT
                ? estimatedSigningAt?.toISOString() || null
                : undefined,
            payoffExpiresAt:
              input.field === 'payoffStatus' ||
              input.field === 'payoffExpiresAt'
                ? payoffExpiresAt?.toISOString() || null
                : undefined,
            lockedDefaultsApplied:
              input.field === 'lender' && Object.keys(lockedDefaultsPatch).length > 0
                ? lockedDefaultsPatch
                : null,
            actorName: actor.name,
          }),
        },
      });
      if (input.field === 'pipelineStatus') {
        await syncLeadStatusForLoan(tx, {
          loanId: current.loanId,
          taskId: current.sourceTaskId,
          nextStatus: LeadStatus.SUBMITTED_PROCESSING,
          actorId: actor.id,
          source: 'processing-pipeline-status-changed',
        });
      }
      return {
        conflict: false as const,
        version: input.version + 1,
        patch: {
          approvedWithConditionsAt: approvedWithConditionsAt?.toISOString() || null,
          payoffOrderedAt: payoffOrderedAt?.toISOString() || null,
          payoffExpiresAt: payoffExpiresAt?.toISOString() || null,
          hoiOrderedAt: hoiOrderedAt?.toISOString() || null,
          estimatedSigningAt: estimatedSigningAt?.toISOString() || null,
          ...lockedDefaultsPatch,
        },
      };
    });

    if ('ariveBlocked' in result && result.ariveBlocked) return result.ariveBlocked;
    if (result.conflict) {
      return {
        success: false as const,
        conflict: true as const,
        version: result.version,
        error: 'This row changed in another session. Refreshing the latest values.',
      };
    }
    if (input.field === 'pipelineStatus' && !('unchanged' in result)) {
      const statusLabel = String(input.value).replace(/_/g, ' ');
      await notifyProcessingManagers({
        processingPipelineLoanId: input.id,
        event: 'STATUS_CHANGED',
        eventLabel: 'Processing status changed',
        actorName: actor.name,
        summary: `The processing status changed to ${statusLabel}.`,
      });
    }
    return { success: true as const, version: result.version, patch: result.patch };
  } catch (error) {
    return {
      success: false as const,
      error: error instanceof Error ? error.message : 'Unable to save this change.',
    };
  }
}

export async function updateProcessingPipelineRateLock(input: {
  id: string;
  rateLock: boolean;
  expiresAt?: string | null;
  version: number;
}) {
  const actor = await getActor();
  if (actor?.canViewGeneralizedArive) return { success: false as const, error: 'Switch to Standard mode to change a live processing file.' };
  if (!actor) return { success: false as const, error: 'Not authenticated.' };
  const access = getProcessingPipelineAccess(actor.role);
  if (!access.canEdit && actor.role !== UserRole.LOAN_OFFICER) {
    return { success: false as const, error: 'This pipeline is read-only.' };
  }

  let expiresAt: Date | null = null;
  if (input.rateLock && input.expiresAt) {
    expiresAt = new Date(input.expiresAt);
    if (Number.isNaN(expiresAt.getTime())) {
      return {
        success: false as const,
        error: 'A valid Rate Lock expiration date is required.',
      };
    }
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.processingPipelineLoan.findFirst({
        where: { AND: [{ id: input.id }, editableScopeWhere(actor)] },
      });
      if (!current) throw new Error('Pipeline row not found.');
      if (current.sheet === ProcessingPipelineSheet.FUNDING) {
        throw new Error('Funded loans are read-only.');
      }
      if (current.version !== input.version) {
        return { conflict: true as const, version: current.version };
      }
      const attempted = { rateLock: input.rateLock, ...(input.expiresAt !== undefined ? { rateLockExpiresAt: ariveDateAttempt(input.expiresAt, expiresAt) } : {}) };
      const ariveBlocked = await guardArivePipelineEdit(tx, current, actor.id, attempted);
      if (ariveBlocked) return { ariveBlocked };
      const arive = await ariveEditContext(tx, current);
      if (arive.managed.has('rateLock') && Object.entries(attempted).every(([field, value]) => ariveSyncSameValue(field, value, (current as unknown as Record<string, unknown>)[field]))) {
        return { conflict: false as const, unchanged: true as const, version: current.version, fulfilledRequest: false, patch: {
          rateLock: current.rateLock, rateLockExpiresAt: current.rateLockExpiresAt?.toISOString() || null,
          rateLockConfirmedAt: current.rateLockConfirmedAt?.toISOString() || null, cdWarningStartsAt: current.cdWarningStartsAt?.toISOString() || null,
          rateLockRequestedAt: current.rateLockRequestedAt?.toISOString() || null, rateLockRequestedById: current.rateLockRequestedById,
        } };
      }
      if (expiresAt) {
        const today = new Date(); today.setUTCHours(0, 0, 0, 0);
        if (expiresAt < today) throw new Error('Rate Lock expiration cannot be in the past.');
      }
      if (
        isProcessingPipelineFieldLocked(
          'rateLock',
          current.lender,
          current.processingMethod,
        )
      ) {
        throw new Error('Rate Lock is controlled by this lender and cannot be changed.');
      }
      if (input.rateLock && !expiresAt) {
        throw new Error('A valid expiration date is required when Rate Lock is Yes.');
      }

      const now = new Date();
      const rateLockConfirmedAt = input.rateLock
        ? current.rateLockConfirmedAt ?? now
        : null;
      const cdWarningStartsAt = getCdWarningStartsAt(
        input.rateLock,
        current.cdWarningStartsAt,
        now,
      );
      const data: Prisma.ProcessingPipelineLoanUpdateManyMutationInput = {
          rateLock: input.rateLock,
          rateLockExpiresAt: expiresAt,
          rateLockConfirmedAt,
          cdWarningStartsAt,
          ...(input.rateLock
            ? {
                rateLockRequestedAt: null,
                rateLockRequestedById: null,
              }
            : {}),
          version: { increment: 1 },
      };
      await preserveAriveManagedFields(tx, current, data);
      const persisted = { ...current, ...data } as ProcessingPipelineLoan;
      const fulfilledRequest = Boolean(input.rateLock && current.rateLockRequestedAt && persisted.rateLockRequestedAt === null);
      const updated = await tx.processingPipelineLoan.updateMany({
        where: { id: current.id, version: input.version },
        data,
      });
      if (updated.count !== 1) {
        return { conflict: true as const, version: current.version };
      }

      await tx.auditLog.create({
        data: {
          loanId: current.loanId,
          userId: actor.id,
          action: 'PROCESSING_PIPELINE_RATE_LOCK_CHANGED',
          details: JSON.stringify({
            processingPipelineLoanId: current.id,
            field: 'rateLock',
            previousValue: current.rateLock,
            newValue: input.rateLock,
            previousExpiresAt: current.rateLockExpiresAt?.toISOString() || null,
            newExpiresAt: expiresAt?.toISOString() || null,
            actorName: actor.name,
          }),
        },
      });
      if (fulfilledRequest && current.rateLockRequestedAt) {
        await tx.auditLog.create({
          data: {
            loanId: current.loanId,
            userId: actor.id,
            action: 'PROCESSING_RATE_LOCK_REQUEST_FULFILLED',
            details: JSON.stringify({
              processingPipelineLoanId: current.id,
              requestedAt: current.rateLockRequestedAt.toISOString(),
              requestedById: current.rateLockRequestedById,
              expiresAt: expiresAt?.toISOString() || null,
              actorName: actor.name,
            }),
          },
        });
      }

      return {
        conflict: false as const,
        version: input.version + 1,
        fulfilledRequest,
        patch: {
          rateLock: persisted.rateLock,
          rateLockExpiresAt: persisted.rateLockExpiresAt?.toISOString() || null,
          rateLockConfirmedAt: persisted.rateLockConfirmedAt?.toISOString() || null,
          cdWarningStartsAt: persisted.cdWarningStartsAt?.toISOString() || null,
          rateLockRequestedAt: persisted.rateLockRequestedAt?.toISOString() || null,
          rateLockRequestedById: persisted.rateLockRequestedById,
        },
      };
    });

    if ('ariveBlocked' in result && result.ariveBlocked) return result.ariveBlocked;
    if (result.conflict) {
      return {
        success: false as const,
        conflict: true as const,
        version: result.version,
        error: 'This row changed in another session. Refreshing the latest values.',
      };
    }
    if (!('unchanged' in result)) await notifyProcessingManagers({
      processingPipelineLoanId: input.id,
      event: 'RATE_LOCK_UPDATED',
      eventLabel: result.fulfilledRequest
        ? 'Rate lock request fulfilled'
        : 'Rate lock updated',
      actorName: actor.name,
      summary: input.rateLock
        ? `The rate lock was confirmed through ${expiresAt?.toLocaleDateString('en-US') || 'the selected expiration date'}.`
        : 'The rate lock was removed.',
    });
    return {
      success: true as const,
      version: result.version,
      patch: result.patch,
    };
  } catch (error) {
    return {
      success: false as const,
      error: error instanceof Error ? error.message : 'Unable to save Rate Lock.',
    };
  }
}

export async function requestProcessingRateLock(input: {
  id: string;
  version: number;
}) {
  const actor = await getActor();
  if (actor?.canViewGeneralizedArive) return { success: false as const, error: 'Switch to Standard mode to change a live processing file.' };
  if (!actor) return { success: false as const, error: 'Not authenticated.' };
  const canRequest =
    actor.role === UserRole.LOAN_OFFICER ||
    actor.role === UserRole.PROCESSOR_JR ||
    actor.role === UserRole.PROCESSOR_SR ||
    actor.role === UserRole.MANAGER ||
    actor.role === UserRole.PROCESSING_MANAGER;
  if (!canRequest) {
    return { success: false as const, error: 'Only Loan Officers, Processors, and Managers can request a Rate Lock.' };
  }

  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.processingPipelineLoan.findFirst({
      where: { AND: [{ id: input.id }, editableScopeWhere(actor)] },
    });
    if (!current) return { kind: 'error' as const, error: 'Pipeline row not found.' };
    if (current.version !== input.version) {
      return { kind: 'conflict' as const, version: current.version };
    }
    if (current.sheet === ProcessingPipelineSheet.FUNDING) {
      return { kind: 'error' as const, error: 'Funded loans cannot request a Rate Lock.' };
    }
    if (
      isProcessingPipelineFieldLocked(
        'rateLock',
        current.lender,
        current.processingMethod,
      )
    ) {
      return { kind: 'error' as const, error: 'Rate Lock is automatically controlled by this lender.' };
    }
    if (current.rateLock) {
      return { kind: 'error' as const, error: 'This loan already has a confirmed Rate Lock.' };
    }
    if (current.rateLockRequestedAt) {
      return { kind: 'error' as const, error: 'A Rate Lock has already been requested.' };
    }

    const now = new Date();
    const updated = await tx.processingPipelineLoan.updateMany({
      where: { id: current.id, version: input.version },
      data: {
        rateLockRequestedAt: now,
        rateLockRequestedById: actor.id,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) {
      return { kind: 'conflict' as const, version: current.version };
    }
    await tx.auditLog.create({
      data: {
        loanId: current.loanId,
        userId: actor.id,
        action: 'PROCESSING_RATE_LOCK_REQUESTED',
        details: JSON.stringify({
          processingPipelineLoanId: current.id,
          requestedAt: now.toISOString(),
          actorName: actor.name,
        }),
      },
    });
    return {
      kind: 'ok' as const,
      version: input.version + 1,
      requestedAt: now.toISOString(),
    };
  });

  if (result.kind === 'error') return { success: false as const, error: result.error };
  if (result.kind === 'conflict') {
    return {
      success: false as const,
      conflict: true as const,
      version: result.version,
      error: 'This row changed in another session. Refreshing the latest values.',
    };
  }
  await notifyProcessingManagers({
    processingPipelineLoanId: input.id,
    event: 'RATE_LOCK_REQUESTED',
    eventLabel: 'Rate lock requested',
    actorName: actor.name,
    summary: 'A processing team member requested a rate lock for this file.',
  });
  return {
    success: true as const,
    version: result.version,
    patch: {
      rateLockRequestedAt: result.requestedAt,
      rateLockRequestedById: actor.id,
    },
  };
}

export async function dismissProcessingRateLockRequest(input: {
  id: string;
  version: number;
}) {
  const actor = await getActor();
  if (actor?.canViewGeneralizedArive) return { success: false as const, error: 'Switch to Standard mode to change a live processing file.' };
  if (!actor) return { success: false as const, error: 'Not authenticated.' };
  if (!isProcessingLeadership(actor.role)) {
    return { success: false as const, error: 'Only Managers and Admins can dismiss Rate Lock Requests.' };
  }

  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.processingPipelineLoan.findFirst({
      where: { AND: [{ id: input.id }, scopeWhere(actor)] },
    });
    if (!current || !current.rateLockRequestedAt) {
      return { kind: 'error' as const, error: 'Active Rate Lock Request not found.' };
    }
    if (
      current.sheet === ProcessingPipelineSheet.FUNDING &&
      actor.role !== UserRole.PROCESSING_MANAGER
    ) {
      return { kind: 'error' as const, error: 'Funded loans are read-only.' };
    }
    if (current.version !== input.version) {
      return { kind: 'conflict' as const, version: current.version };
    }
    const updated = await tx.processingPipelineLoan.updateMany({
      where: { id: current.id, version: input.version },
      data: {
        rateLockRequestedAt: null,
        rateLockRequestedById: null,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) {
      return { kind: 'conflict' as const, version: current.version };
    }
    await tx.auditLog.create({
      data: {
        loanId: current.loanId,
        userId: actor.id,
        action: 'PROCESSING_RATE_LOCK_REQUEST_DISMISSED',
        details: JSON.stringify({
          processingPipelineLoanId: current.id,
          requestedAt: current.rateLockRequestedAt.toISOString(),
          requestedById: current.rateLockRequestedById,
          actorName: actor.name,
        }),
      },
    });
    return { kind: 'ok' as const };
  });

  if (result.kind === 'error') return { success: false as const, error: result.error };
  if (result.kind === 'conflict') {
    return {
      success: false as const,
      conflict: true as const,
      version: result.version,
      error: 'This row changed in another session. Refreshing the latest values.',
    };
  }
  return { success: true as const };
}

export async function declineProcessingPipelineLoan(input: {
  id: string;
  version: number;
}) {
  const actor = await getActor();
  if (actor?.canViewGeneralizedArive) return { success: false as const, error: 'Switch to Standard mode to change a live processing file.' };
  if (!actor) return { success: false as const, error: 'Not authenticated.' };
  const canDecline =
    actor.role === UserRole.PROCESSOR_JR ||
    actor.role === UserRole.PROCESSOR_SR ||
    isProcessingLeadership(actor.role);
  if (!canDecline) {
    return { success: false as const, error: 'Only Processors, Managers, and Admins can decline loans.' };
  }

  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.processingPipelineLoan.findFirst({
      where: { AND: [{ id: input.id }, editableScopeWhere(actor)] },
    });
    if (
      !current ||
      current.sheet !== ProcessingPipelineSheet.RESTRUCTURE ||
      current.pipelineStatus !== ProcessingPipelineStatus.ADVERSE_PENDING
    ) {
      return { kind: 'error' as const, error: 'Only Adverse Pending restructure loans can be declined.' };
    }
    if (current.version !== input.version) {
      return { kind: 'conflict' as const, version: current.version };
    }
    const now = new Date();
    const ariveBlocked = await guardArivePipelineEdit(tx, current, actor.id, { archivedAt: now });
    if (ariveBlocked) return { ariveBlocked };
    const updated = await tx.processingPipelineLoan.updateMany({
      where: { id: current.id, version: input.version },
      data: {
        archivedAt: now,
        archivedById: actor.id,
        rateLockRequestedAt: null,
        rateLockRequestedById: null,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) {
      return { kind: 'conflict' as const, version: current.version };
    }
    await tx.auditLog.create({
      data: {
        loanId: current.loanId,
        userId: actor.id,
        action: 'PROCESSING_PIPELINE_LOAN_DECLINED',
        details: JSON.stringify({
          processingPipelineLoanId: current.id,
          previousStatus: current.pipelineStatus,
          archivedAt: now.toISOString(),
          actorName: actor.name,
        }),
      },
    });
    return { kind: 'ok' as const };
  });

  if ('ariveBlocked' in result && result.ariveBlocked) return result.ariveBlocked;
  if (result.kind === 'error') return { success: false as const, error: result.error };
  if (result.kind === 'conflict') {
    return {
      success: false as const,
      conflict: true as const,
      version: result.version,
      error: 'This row changed in another session. Refreshing the latest values.',
    };
  }
  await notifyProcessingManagers({
    processingPipelineLoanId: input.id,
    event: 'ADVERSED',
    eventLabel: 'Loan moved to adverse',
    actorName: actor.name,
    summary: 'The adverse-pending processing file was declined and archived.',
  });
  return { success: true as const };
}

export type ProcessingRestructureAction =
  | 'REQUEST_ADVERSE'
  | 'SEND_TO_UNDERWRITING';

export async function updateProcessingRestructureWorkflow(input: {
  id: string;
  action: ProcessingRestructureAction;
  notes: string;
  version: number;
}) {
  const actor = await getActor();
  if (actor?.canViewGeneralizedArive) return { success: false as const, error: 'Switch to Standard mode to change a live processing file.' };
  if (!actor) return { success: false as const, error: 'Not authenticated.' };
  const access = getProcessingPipelineAccess(actor.role);
  if (!access.canEdit && actor.role !== UserRole.LOAN_OFFICER) {
    return { success: false as const, error: 'This pipeline is read-only.' };
  }
  const notes = input.notes.trim();
  if (!notes) {
    return { success: false as const, error: 'Restructure notes are required.' };
  }
  if (input.action !== 'REQUEST_ADVERSE' && input.action !== 'SEND_TO_UNDERWRITING') {
    return { success: false as const, error: 'Invalid restructure action.' };
  }

  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.processingPipelineLoan.findFirst({
      where: { AND: [{ id: input.id }, editableScopeWhere(actor)] },
    });
    if (!current || current.sheet !== ProcessingPipelineSheet.RESTRUCTURE) {
      return { kind: 'error' as const, error: 'Restructure loan not found.' };
    }
    if (current.version !== input.version) {
      return { kind: 'conflict' as const, version: current.version };
    }

    const now = new Date();
    const pipelineStatus =
      input.action === 'REQUEST_ADVERSE'
        ? ProcessingPipelineStatus.ADVERSE_PENDING
        : ProcessingPipelineStatus.PENDING_APPROVAL;
    const ariveBlocked = await guardArivePipelineEdit(tx, current, actor.id, { pipelineStatus });
    if (ariveBlocked) return { ariveBlocked };
    const actionLabel =
      input.action === 'REQUEST_ADVERSE'
        ? 'Requested to Adverse'
        : 'Sent to Underwriting';
    const restructureNotes = appendRestructureNote(
      current.restructureNotes,
      actor,
      actionLabel,
      notes,
      now,
    );
    const data: Prisma.ProcessingPipelineLoanUpdateManyMutationInput = {
        pipelineStatus,
        statusChangedAt: now,
        restructureNotes,
        version: { increment: 1 },
    };
    await preserveAriveManagedFields(tx, current, data);
    const updated = await tx.processingPipelineLoan.updateMany({
      where: { id: current.id, version: input.version },
      data,
    });
    if (updated.count !== 1) {
      return { kind: 'conflict' as const, version: current.version };
    }

    await tx.auditLog.create({
      data: {
        loanId: current.loanId,
        userId: actor.id,
        action: `PROCESSING_RESTRUCTURE_${input.action}`,
        details: JSON.stringify({
          processingPipelineLoanId: current.id,
          previousStatus: current.pipelineStatus,
          newStatus: pipelineStatus,
          notes,
          actorName: actor.name,
        }),
      },
    });

    await syncLeadStatusForLoan(tx, {
      loanId: current.loanId,
      taskId: current.sourceTaskId,
      nextStatus: LeadStatus.SUBMITTED_PROCESSING,
      actorId: actor.id,
      source: `processing-restructure-${input.action.toLowerCase()}`,
    });

    return {
      kind: 'ok' as const,
      version: input.version + 1,
      patch: {
        pipelineStatus,
        statusChangedAt: data.statusChangedAt instanceof Date ? data.statusChangedAt.toISOString() : current.statusChangedAt.toISOString(),
        restructureNotes,
      },
    };
  });

  if ('ariveBlocked' in result && result.ariveBlocked) return result.ariveBlocked;
  if (result.kind === 'error') return { success: false as const, error: result.error };
  if (result.kind === 'conflict') {
    return {
      success: false as const,
      conflict: true as const,
      version: result.version,
      error: 'This row changed in another session. Refreshing the latest values.',
    };
  }
  await notifyProcessingManagers({
    processingPipelineLoanId: input.id,
    event:
      input.action === 'REQUEST_ADVERSE'
        ? 'ADVERSE_REQUESTED'
        : 'RESTRUCTURED',
    eventLabel:
      input.action === 'REQUEST_ADVERSE'
        ? 'Adverse action requested'
        : 'Restructure sent to underwriting',
    actorName: actor.name,
    summary:
      input.action === 'REQUEST_ADVERSE'
        ? 'A processing team member requested adverse action on this file.'
        : 'The restructured file was sent to underwriting for approval.',
  });
  return {
    success: true as const,
    version: result.version,
    patch: result.patch,
  };
}

export async function getProcessingFundingContext(id: string) {
  const actor = await getActor();
  if (!actor) return { success: false as const, error: 'Not authenticated.' };
  const row = await prisma.processingPipelineLoan.findFirst({
    where: { AND: [{ id }, editableScopeWhere(actor)] },
    select: { sourceTask: { select: { submissionData: true } } },
  });
  if (!row) return { success: false as const, error: 'Pipeline row not found.' };
  const purpose = readSubmissionString(safeSubmissionObject(row.sourceTask.submissionData), 'loanPurpose', 'loanProgram');
  return { success: true as const, isPurchase: isPurchasePurpose(purpose), purpose };
}

export async function moveProcessingPipelineLoan(input: {
  id: string;
  sheet: ProcessingPipelineSheet;
  signingAt?: string;
  rescissionApplies?: boolean;
  rescissionStartAt?: string;
  notes?: string | null;
  version: number;
}) {
  const actor = await getActor();
  if (actor?.canViewGeneralizedArive) return { success: false as const, error: 'Switch to Standard mode to change a live processing file.' };
  if (!actor) return { success: false as const, error: 'Not authenticated.' };
  const access = getProcessingPipelineAccess(actor.role);
  if (!access.canEdit && actor.role !== UserRole.LOAN_OFFICER) {
    return { success: false as const, error: 'This pipeline is read-only.' };
  }
  if (!Object.values(ProcessingPipelineSheet).includes(input.sheet)) {
    return { success: false as const, error: 'Invalid destination.' };
  }
  const restructureNotes = input.notes?.trim() || '';
  if (input.sheet === ProcessingPipelineSheet.RESTRUCTURE && !restructureNotes) {
    return { success: false as const, error: 'A reason is required to move this loan to Restructures.' };
  }

  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.processingPipelineLoan.findFirst({
      where: { AND: [{ id: input.id }, editableScopeWhere(actor)] },
      include: { sourceTask: { select: { submissionData: true } } },
    });
    if (!current) return { kind: 'error' as const, error: 'Pipeline row not found.' };
    if (
      current.sheet === ProcessingPipelineSheet.FUNDING &&
      actor.role !== UserRole.PROCESSING_MANAGER
    ) {
      return { kind: 'error' as const, error: 'Funded loans are read-only.' };
    }
    if (current.version !== input.version) {
      return { kind: 'conflict' as const, version: current.version };
    }
    if (
      actor.role === UserRole.LOAN_OFFICER &&
      current.sheet === ProcessingPipelineSheet.RESTRUCTURE &&
      input.sheet !== ProcessingPipelineSheet.RESTRUCTURE
    ) {
      return {
        kind: 'error' as const,
        error: 'Only Processors, Managers, and Admins can return a restructured loan.',
      };
    }
    const now = new Date();
    const movingToRestructure = input.sheet === ProcessingPipelineSheet.RESTRUCTURE;
    const movingToFunding = input.sheet === ProcessingPipelineSheet.FUNDING;
    const returningToPipeline = current.sheet !== ProcessingPipelineSheet.PIPELINE && input.sheet === ProcessingPipelineSheet.PIPELINE;
    const targetStatus = movingToFunding ? ProcessingPipelineStatus.FUNDED : movingToRestructure ? ProcessingPipelineStatus.SUSPENDED_RESTRUCTURE : returningToPipeline ? ProcessingPipelineStatus.RE_SUB : current.pipelineStatus;
    const ariveBlocked = await guardArivePipelineEdit(tx, current, actor.id, { sheet: input.sheet, pipelineStatus: targetStatus });
    if (ariveBlocked) return { ariveBlocked };
    const arive = await ariveEditContext(tx, current);
    if (arive.enabled && current.sheet === input.sheet && !restructureNotes && input.signingAt === undefined) {
      return { kind: 'ok' as const, unchanged: true as const, version: current.version, pipelineStatus: current.pipelineStatus, restructureNotes: current.restructureNotes };
    }
    let fundingDates: ReturnType<typeof calculateSigningFundingDates> | null = null;
    if (movingToFunding) {
      const purpose = readSubmissionString(safeSubmissionObject(current.sourceTask.submissionData), 'loanPurpose', 'loanProgram');
      try {
        fundingDates = calculateSigningFundingDates({
          signingAt: input.signingAt || '',
          isPurchase: isPurchasePurpose(purpose),
          rescissionApplies: input.rescissionApplies,
          rescissionStartAt: input.rescissionStartAt,
        });
      } catch (error) {
        return { kind: 'error' as const, error: error instanceof Error ? error.message : 'Invalid funding dates.' };
      }
    }
    const fundedAt = fundingDates?.fundedAt || null;
    if (movingToFunding) {
      const fundingBlocked = await guardArivePipelineEdit(tx, current, actor.id, { fundedAt });
      if (fundingBlocked) return { ariveBlocked: fundingBlocked };
    }
    const nextRestructureNotes = movingToRestructure
      ? appendRestructureNote(
          current.restructureNotes,
          actor,
          'Moved to Restructures',
          restructureNotes,
          now,
        )
      : current.restructureNotes;
    const data: Prisma.ProcessingPipelineLoanUpdateManyMutationInput = {
        sheet: input.sheet,
        movedAt: now,
        ...(movingToRestructure || returningToPipeline || movingToFunding
          ? {
              pipelineStatus: movingToFunding
                ? ProcessingPipelineStatus.FUNDED
                : movingToRestructure
                  ? ProcessingPipelineStatus.SUSPENDED_RESTRUCTURE
                  : ProcessingPipelineStatus.RE_SUB,
              statusChangedAt: now,
            }
          : {}),
        ...(movingToFunding
          ? {
              rateLockRequestedAt: null,
              rateLockRequestedById: null,
            }
          : {}),
        ...(movingToRestructure ? { restructureNotes: nextRestructureNotes } : {}),
        version: { increment: 1 },
        ...(input.sheet === ProcessingPipelineSheet.FUNDING && fundedAt
          ? {
              fundedAt,
              firstPaymentAt: getMortgageFirstPaymentDate(fundedAt),
              sixthPaymentAt: addMonthsClamped(fundedAt, 6),
            }
          : current.sheet === ProcessingPipelineSheet.FUNDING
            ? {
                fundedAt: null,
                firstPaymentAt: null,
                sixthPaymentAt: null,
              }
          : {}),
    };
    await preserveAriveManagedFields(tx, current, data);
    const updated = await tx.processingPipelineLoan.updateMany({
      where: { id: current.id, version: input.version },
      data,
    });
    if (updated.count !== 1) return { kind: 'conflict' as const, version: current.version };
    await tx.auditLog.create({
      data: {
        loanId: current.loanId,
        userId: actor.id,
        action: 'PROCESSING_PIPELINE_MOVED',
        details: JSON.stringify({
          processingPipelineLoanId: current.id,
          fromSheet: current.sheet,
          toSheet: input.sheet,
          fundedAt: fundedAt?.toISOString() || null,
          signingAt: fundingDates?.signingAt.toISOString() || null,
          rescissionApplies: fundingDates?.rescissionApplies ?? null,
          rescissionStartAt: fundingDates?.rescissionStartAt?.toISOString() || null,
          rescissionDeadline: fundingDates?.rescissionDeadline?.toISOString() || null,
          notes: restructureNotes || null,
          actorName: actor.name,
        }),
      },
    });
    await syncLeadStatusForLoan(tx, {
      loanId: current.loanId,
      taskId: current.sourceTaskId,
      nextStatus: LeadStatus.SUBMITTED_PROCESSING,
      actorId: actor.id,
      source: 'processing-pipeline-moved',
    });
    return {
      kind: 'ok' as const,
      version: input.version + 1,
      pipelineStatus: movingToRestructure
        ? ProcessingPipelineStatus.SUSPENDED_RESTRUCTURE
        : movingToFunding
          ? ProcessingPipelineStatus.FUNDED
        : returningToPipeline
          ? ProcessingPipelineStatus.RE_SUB
          : current.pipelineStatus,
      restructureNotes: nextRestructureNotes,
    };
  });

  if ('ariveBlocked' in result && result.ariveBlocked) return result.ariveBlocked;
  if (result.kind === 'error') return { success: false as const, error: result.error };
  if (result.kind === 'conflict') {
    return {
      success: false as const,
      conflict: true as const,
      version: result.version,
      error: 'This row changed in another session. Refreshing the latest values.',
    };
  }
  if (!('unchanged' in result)) await notifyProcessingManagers({
    processingPipelineLoanId: input.id,
    event:
      input.sheet === ProcessingPipelineSheet.FUNDING
        ? 'FUNDED'
        : input.sheet === ProcessingPipelineSheet.RESTRUCTURE
          ? 'RESTRUCTURED'
          : 'STATUS_CHANGED',
    eventLabel:
      input.sheet === ProcessingPipelineSheet.FUNDING
        ? 'Loan funded'
        : input.sheet === ProcessingPipelineSheet.RESTRUCTURE
          ? 'Loan moved to restructures'
          : 'Loan returned to processing',
    actorName: actor.name,
    summary:
      input.sheet === ProcessingPipelineSheet.FUNDING
        ? 'The file was moved to Fundings and its funded date was recorded.'
        : input.sheet === ProcessingPipelineSheet.RESTRUCTURE
          ? 'The file was moved to the Restructures section.'
          : 'The file was returned to the active Processing pipeline.',
  });
  return {
    success: true as const,
    version: result.version,
    patch: {
      pipelineStatus: result.pipelineStatus,
      restructureNotes: result.restructureNotes,
    },
  };
}

export type ProcessingBorrowerDetailsInput = {
  id: string;
  version: number;
  borrowerFirstName: string;
  borrowerLastName: string;
  borrowerPhone: string;
  borrowerEmail: string;
  coBorrowerFirstName: string;
  coBorrowerLastName: string;
  coBorrowerPhone: string;
  coBorrowerEmail: string;
  propertyStreet: string;
  propertyUnit: string;
  propertyCity: string;
  propertyState: string;
  propertyZip: string;
  propertyOccupancy: string;
  estimatedValue: string;
  yearBuilt: string;
  yearAcquired: string;
  titleHeldAs: string;
  loanAmount: string;
  loanType: string;
  loanProgram: string;
  lender: string;
  channel: string;
  loanPurpose: string;
  leadSource: string;
  cashBack: string;
  projectedRevenue: string;
  appraisalNeeded: boolean | null;
  appraisalWaiver: string;
  appraisalOrderedAt: string;
  appraisalScheduledAt: string;
  appraisalBackAt: string;
  appraisalNotes: string;
  sheet: ProcessingPipelineSheet;
  pipelineStatus: ProcessingPipelineStatus;
  dateAssigned: string;
  estimatedSigningAt: string;
  titleStatus: ProcessingItemStatus;
  payoffStatus: ProcessingItemStatus;
  payoffExpiresAt: string;
  hoiStatus: ProcessingItemStatus;
  missingItemsCurrentStatus: string;
  extraNotes: string;
  restructureNotes: string;
  rateLock: boolean;
  rateLockExpiresAt: string;
  cdSent: boolean;
  fundedAt: string;
};

function canEditProcessingBorrowerWorkspace(role: UserRole) {
  return (
    role === UserRole.PROCESSOR_JR ||
    role === UserRole.PROCESSOR_SR ||
    isProcessingLeadership(role)
  );
}

function borrowerDetailText(value: unknown, maxLength = 500) {
  return String(value ?? '').trim().slice(0, maxLength);
}

function borrowerDetailDate(value: string) {
  if (!value) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export async function updateProcessingBorrowerDetails(
  input: ProcessingBorrowerDetailsInput,
) {
  const actor = await getActor();
  if (actor?.canViewGeneralizedArive) return { success: false as const, error: 'Switch to Standard mode to change a live processing file.' };
  if (!actor) return { success: false as const, error: 'Not authenticated.' };
  const access = getProcessingPipelineAccess(actor.role);
  if (!access.canView || !canEditProcessingBorrowerWorkspace(actor.role)) {
    return { success: false as const, error: 'Not authorized.' };
  }

  const firstName = borrowerDetailText(input.borrowerFirstName, 100);
  const lastName = borrowerDetailText(input.borrowerLastName, 100);
  if (!firstName && !lastName) {
    return {
      success: false as const,
      error: 'At least one primary borrower name is required.',
    };
  }
  const borrowerEmail = borrowerDetailText(input.borrowerEmail, 254).toLowerCase();
  const coBorrowerEmail = borrowerDetailText(
    input.coBorrowerEmail,
    254,
  ).toLowerCase();
  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (
    (borrowerEmail && !validEmail.test(borrowerEmail)) ||
    (coBorrowerEmail && !validEmail.test(coBorrowerEmail))
  ) {
    return { success: false as const, error: 'Enter a valid borrower email address.' };
  }
  const propertyState = borrowerDetailText(input.propertyState, 2).toUpperCase();
  if (propertyState && !/^[A-Z]{2}$/.test(propertyState)) {
    return { success: false as const, error: 'Property state must use a two-letter code.' };
  }
  const loanAmount = Number(input.loanAmount);
  const projectedRevenue = input.projectedRevenue
    ? Number(input.projectedRevenue)
    : null;
  if (!Number.isFinite(loanAmount) || loanAmount < 0) {
    return { success: false as const, error: 'Loan amount must be a valid positive amount.' };
  }
  if (
    projectedRevenue !== null &&
    (!Number.isFinite(projectedRevenue) || projectedRevenue < 0)
  ) {
    return { success: false as const, error: 'Projected revenue must be a valid positive amount.' };
  }
  const appraisalOrderedAt = borrowerDetailDate(input.appraisalOrderedAt);
  const appraisalScheduledAt = borrowerDetailDate(input.appraisalScheduledAt);
  const appraisalBackAt = borrowerDetailDate(input.appraisalBackAt);
  if (
    appraisalOrderedAt === undefined ||
    appraisalScheduledAt === undefined ||
    appraisalBackAt === undefined
  ) {
    return { success: false as const, error: 'Enter valid appraisal dates.' };
  }
  if (
    !Object.values(ProcessingPipelineSheet).includes(input.sheet) ||
    !Object.values(ProcessingPipelineStatus).includes(input.pipelineStatus) ||
    !Object.values(ProcessingItemStatus).includes(input.titleStatus) ||
    !Object.values(ProcessingItemStatus).includes(input.payoffStatus) ||
    !Object.values(ProcessingItemStatus).includes(input.hoiStatus)
  ) {
    return { success: false as const, error: 'One or more processing values are invalid.' };
  }
  const dateAssigned = borrowerDetailDate(input.dateAssigned);
  const estimatedSigningAt = borrowerDetailDate(input.estimatedSigningAt);
  const payoffExpiresAt = borrowerDetailDate(input.payoffExpiresAt);
  const rateLockExpiresAt = borrowerDetailDate(input.rateLockExpiresAt);
  const fundedAt = borrowerDetailDate(input.fundedAt);
  if (
    !dateAssigned ||
    estimatedSigningAt === undefined ||
    payoffExpiresAt === undefined ||
    rateLockExpiresAt === undefined ||
    fundedAt === undefined
  ) {
    return { success: false as const, error: 'Enter valid processing dates.' };
  }
  try {
    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.processingPipelineLoan.findFirst({
        where: { AND: [{ id: input.id }, scopeWhere(actor)] },
        include: {
          loan: true,
          sourceTask: { select: { submissionData: true } },
        },
      });
      if (!current) return { kind: 'missing' as const };
      if (
        !canEditProcessingBorrowerWorkspace(actor.role) ||
        (
          current.sheet === ProcessingPipelineSheet.FUNDING &&
          actor.role !== UserRole.PROCESSING_MANAGER
        )
      ) {
        return { kind: 'forbidden' as const };
      }
      if (current.version !== input.version) {
        return { kind: 'conflict' as const };
      }

      const attempted = {
        sheet: input.sheet, pipelineStatus: input.pipelineStatus, dateAssigned: input.dateAssigned,
        estimatedSigningAt: input.estimatedSigningAt || null, titleStatus: input.titleStatus,
        payoffStatus: input.payoffStatus, payoffExpiresAt: input.payoffExpiresAt || null,
        hoiStatus: input.hoiStatus, missingItemsCurrentStatus: String(input.missingItemsCurrentStatus ?? '').trim() || null,
        rateLock: input.rateLock, rateLockExpiresAt: input.rateLockExpiresAt || null, cdSent: input.cdSent,
        fundedAt: input.fundedAt || null, appraisalNeeded: input.appraisalNeeded,
        appraisalOrderedAt: input.appraisalOrderedAt || null, appraisalScheduledAt: input.appraisalScheduledAt || null,
        appraisalBackAt: input.appraisalBackAt || null, appraisalNotes: borrowerDetailText(input.appraisalNotes, 2000) || null,
        lender: borrowerDetailText(input.lender, 200) || null, loanType: borrowerDetailText(input.loanType, 100) || null,
        propertyState: propertyState || null, leadSource: borrowerDetailText(input.leadSource, 200) || null,
      };
      const ariveBlocked = await guardArivePipelineEdit(tx, current, actor.id, attempted);
      if (ariveBlocked) return { ariveBlocked };
      const arive = await ariveEditContext(tx, current);
      if (input.sheet === ProcessingPipelineSheet.FUNDING && current.sheet !== ProcessingPipelineSheet.FUNDING) {
        return { kind: 'validation' as const, error: 'Use Move to Fundings in the pipeline to calculate funding from the signing date.' };
      }
      if (!arive.enabled) {
        if (input.sheet === ProcessingPipelineSheet.RESTRUCTURE && !RESTRUCTURE_PIPELINE_STATUSES.has(input.pipelineStatus)) return { kind: 'validation' as const, error: 'Restructures must use Suspended/Restructure, Adverse Pending, or Pending Approval.' };
        if (input.sheet === ProcessingPipelineSheet.PIPELINE && (RESTRUCTURE_PIPELINE_STATUSES.has(input.pipelineStatus) || input.pipelineStatus === ProcessingPipelineStatus.FUNDED)) return { kind: 'validation' as const, error: 'Select a status valid for the Pipeline sheet.' };
        if (input.pipelineStatus === ProcessingPipelineStatus.DOCS_OUT && !estimatedSigningAt) return { kind: 'validation' as const, error: 'Estimated signing is required for Docs Out.' };
        if (input.sheet === ProcessingPipelineSheet.FUNDING && !fundedAt) return { kind: 'validation' as const, error: 'A funded date is required for Fundings.' };
        if (input.sheet === ProcessingPipelineSheet.RESTRUCTURE && !borrowerDetailText(input.restructureNotes, 4000)) return { kind: 'validation' as const, error: 'Restructure notes are required.' };
      }

      const submission = safeSubmissionObject(
        sanitizeProcessingSubmissionData(current.sourceTask.submissionData),
      );
      const submissionPatch = {
        borrowerFirstName: firstName,
        borrowerLastName: lastName,
        borrowerPhone: borrowerDetailText(input.borrowerPhone, 50),
        borrowerEmail,
        coBorrowerFirstName: borrowerDetailText(input.coBorrowerFirstName, 100),
        coBorrowerLastName: borrowerDetailText(input.coBorrowerLastName, 100),
        coBorrowerPhone: borrowerDetailText(input.coBorrowerPhone, 50),
        coBorrowerEmail,
        propertyStreet: borrowerDetailText(input.propertyStreet, 200),
        propertyUnit: borrowerDetailText(input.propertyUnit, 50),
        propertyCity: borrowerDetailText(input.propertyCity, 100),
        propertyState,
        propertyZip: borrowerDetailText(input.propertyZip, 10),
        propertyOccupancy: borrowerDetailText(input.propertyOccupancy, 100),
        homeValue: borrowerDetailText(input.estimatedValue, 30),
        yearBuiltProperty: borrowerDetailText(input.yearBuilt, 4),
        yearAquired: borrowerDetailText(input.yearAcquired, 4),
        mannerInWhichTitleWillBeHeld: borrowerDetailText(input.titleHeldAs, 200),
        loanAmount: String(loanAmount),
        loanType: borrowerDetailText(input.loanType, 100),
        loanProgram: borrowerDetailText(input.loanProgram, 200),
        lender: borrowerDetailText(input.lender, 200),
        channel: borrowerDetailText(input.channel, 100),
        loanPurpose: borrowerDetailText(input.loanPurpose, 100),
        leadSource: borrowerDetailText(input.leadSource, 200),
        cashBack: borrowerDetailText(input.cashBack, 30),
        projectedRevenue:
          projectedRevenue === null ? '' : String(projectedRevenue),
        appraisalNeeded: input.appraisalNeeded,
        appraisalWaiver: borrowerDetailText(input.appraisalWaiver, 100),
        appraisalNotes: borrowerDetailText(input.appraisalNotes, 2000),
      };
      const propertyAddress = [
        [
          submissionPatch.propertyStreet,
          submissionPatch.propertyUnit,
        ].filter(Boolean).join(' '),
        submissionPatch.propertyCity,
        [propertyState, submissionPatch.propertyZip].filter(Boolean).join(' '),
      ].filter(Boolean).join(', ') || null;

      const nextLender = submissionPatch.lender || null;
      const lockedDefaults = getProcessingPipelineLockedDefaults(
        nextLender,
        current.processingMethod,
      );
      const now = new Date();
      const nextStatus =
        input.sheet === ProcessingPipelineSheet.FUNDING
          ? ProcessingPipelineStatus.FUNDED
          : input.pipelineStatus;
      const statusChanged =
        current.pipelineStatus !== nextStatus || current.sheet !== input.sheet;
      const lockedAppraisal = isProcessingPipelineFieldLocked(
        'appraisalNeeded',
        nextLender,
        current.processingMethod,
      );
      const lockedTitle = isProcessingPipelineFieldLocked(
        'titleStatus',
        nextLender,
        current.processingMethod,
      );
      const lockedPayoff = isProcessingPipelineFieldLocked(
        'payoffStatus',
        nextLender,
        current.processingMethod,
      );
      if (
        !arive.enabled &&
        !lockedPayoff &&
        input.payoffStatus === ProcessingItemStatus.RECEIVED &&
        !payoffExpiresAt
      ) {
        return {
          kind: 'validation' as const,
          error:
            'Payoff Expiration is required when Payoff is Received.',
        };
      }
      const lockedHoi = isProcessingPipelineFieldLocked(
        'hoiStatus',
        nextLender,
        current.processingMethod,
      );
      const lockedCdSent = isProcessingPipelineFieldLocked(
        'cdSent',
        nextLender,
        current.processingMethod,
      );
      const lockedRateLock = isProcessingPipelineFieldLocked(
        'rateLock',
        nextLender,
        current.processingMethod,
      );
      if (!arive.enabled && input.rateLock && !rateLockExpiresAt && !lockedRateLock) {
        return {
          kind: 'validation' as const,
          error: 'A Rate Lock expiration date is required when Rate Lock is Yes.',
        };
      }
      const nextRateLock = lockedRateLock ? current.rateLock : input.rateLock;
      const nextRateLockConfirmedAt = nextRateLock
        ? current.rateLockConfirmedAt ?? now
        : null;
      const nextCdSent = lockedCdSent ? current.cdSent : input.cdSent;
      const pipelineData: Prisma.ProcessingPipelineLoanUpdateManyMutationInput = {
        version: { increment: 1 },
        sheet: input.sheet,
        movedAt: current.sheet === input.sheet ? current.movedAt : now,
        pipelineStatus: nextStatus,
        statusChangedAt: statusChanged ? now : current.statusChangedAt,
        dateAssigned,
        estimatedSigningAt:
          nextStatus === ProcessingPipelineStatus.DOCS_OUT
            ? estimatedSigningAt
            : estimatedSigningAt || null,
        approvedWithConditionsAt: getApprovedWithConditionsAt(
          nextStatus,
          current.approvedWithConditionsAt,
          now,
        ),
        propertyState: propertyState || null,
        loanType: submissionPatch.loanType || null,
        lender: nextLender,
        leadSource: submissionPatch.leadSource || null,
        projectedRevenue,
        titleStatus: lockedTitle ? current.titleStatus : input.titleStatus,
        payoffStatus: lockedPayoff ? current.payoffStatus : input.payoffStatus,
        payoffOrderedAt: lockedPayoff
          ? current.payoffOrderedAt
          : getItemOrderedAt(
              input.payoffStatus,
              current.payoffOrderedAt,
              now,
            ),
        payoffExpiresAt: lockedPayoff
          ? null
          : input.payoffStatus === ProcessingItemStatus.RECEIVED
            ? payoffExpiresAt
            : null,
        hoiStatus: lockedHoi ? current.hoiStatus : input.hoiStatus,
        hoiOrderedAt: lockedHoi
          ? current.hoiOrderedAt
          : getItemOrderedAt(input.hoiStatus, current.hoiOrderedAt, now),
        missingItemsCurrentStatus:
          borrowerDetailText(input.missingItemsCurrentStatus, 2000) || null,
        extraNotes: borrowerDetailText(input.extraNotes, 4000) || null,
        restructureNotes:
          borrowerDetailText(input.restructureNotes, 4000) || null,
        rateLock: nextRateLock,
        rateLockExpiresAt: lockedRateLock
          ? current.rateLockExpiresAt
          : nextRateLock
            ? rateLockExpiresAt
            : null,
        rateLockConfirmedAt: nextRateLockConfirmedAt,
        cdSent: nextCdSent,
        cdWarningStartsAt: nextCdSent
          ? null
          : getCdWarningStartsAt(
              nextRateLock,
              current.cdWarningStartsAt,
              now,
            ),
        appraisalNeeded: lockedAppraisal
          ? current.appraisalNeeded
          : input.appraisalNeeded,
        appraisalNotes: submissionPatch.appraisalNotes || null,
        appraisalOrderedAt,
        appraisalScheduledAt,
        appraisalBackAt,
        ...(nextRateLock
          ? {
              rateLockRequestedAt: null,
              rateLockRequestedById: null,
            }
          : {}),
        ...(input.sheet === ProcessingPipelineSheet.FUNDING && fundedAt
          ? {
              fundedAt,
              firstPaymentAt: getMortgageFirstPaymentDate(fundedAt),
              sixthPaymentAt: addMonthsClamped(fundedAt, 6),
              rateLockRequestedAt: null,
              rateLockRequestedById: null,
            }
          : input.sheet !== ProcessingPipelineSheet.FUNDING
            ? {
                fundedAt: null,
                firstPaymentAt: null,
                sixthPaymentAt: null,
              }
            : {}),
      };
      if (lockedDefaults) {
        submissionPatch.appraisalNeeded =
          lockedDefaults.values.appraisalNeeded ?? submissionPatch.appraisalNeeded;
        Object.assign(pipelineData, lockedDefaults.values, {
          payoffOrderedAt: null,
          payoffExpiresAt: null,
          hoiOrderedAt: null,
        });
        if (lockedDefaults.kind === 'SPECIAL_LENDER') {
          Object.assign(pipelineData, {
            cdWarningStartsAt: null,
            rateLockExpiresAt: null,
            rateLockConfirmedAt: current.rateLockConfirmedAt ?? new Date(),
            rateLockRequestedAt: null,
            rateLockRequestedById: null,
          });
        }
      }
      await preserveAriveManagedFields(tx, current, pipelineData);
      if (arive.managed.has('appraisalNeeded')) submissionPatch.appraisalNeeded = current.appraisalNeeded;
      const updated = await tx.processingPipelineLoan.updateMany({
        where: { id: current.id, version: current.version },
        data: pipelineData,
      });
      if (updated.count !== 1) return { kind: 'conflict' as const };

      await tx.loan.update({
        where: { id: current.loanId },
        data: {
          borrowerName: [firstName, lastName].filter(Boolean).join(' '),
          borrowerFirstName: firstName || null,
          borrowerLastName: lastName || null,
          borrowerPhone: submissionPatch.borrowerPhone || null,
          borrowerEmail: borrowerEmail || null,
          amount: loanAmount,
          program: submissionPatch.loanProgram || null,
          propertyAddress,
        },
      });
      await tx.task.update({
        where: { id: current.sourceTaskId },
        data: {
          submissionData: {
            ...submission,
            ...submissionPatch,
          } as Prisma.InputJsonValue,
        },
      });
      await tx.auditLog.create({
        data: {
          loanId: current.loanId,
          userId: actor.id,
          action: 'PROCESSING_BORROWER_DETAILS_UPDATED',
          details: JSON.stringify({
            source: 'borrower_workspace',
            fields: [
              ...Object.keys(submissionPatch),
              'sheet',
              'pipelineStatus',
              'dateAssigned',
              'estimatedSigningAt',
              'titleStatus',
              'payoffStatus',
              'payoffExpiresAt',
              'hoiStatus',
              'missingItemsCurrentStatus',
              'extraNotes',
              'restructureNotes',
              'rateLock',
              'rateLockExpiresAt',
              'cdSent',
              'fundedAt',
              'appraisalOrderedAt',
              'appraisalScheduledAt',
              'appraisalBackAt',
            ],
          }),
        },
      });
      await syncLeadStatusForLoan(tx, {
        loanId: current.loanId,
        taskId: current.sourceTaskId,
        nextStatus: LeadStatus.SUBMITTED_PROCESSING,
        actorId: actor.id,
        source: 'processing-borrower-details-updated',
      });
      return { kind: 'ok' as const, workflowChanged: statusChanged };
    });

    if ('ariveBlocked' in result && result.ariveBlocked) return result.ariveBlocked;
    if (result.kind === 'missing') {
      return { success: false as const, error: 'Pipeline row not found.' };
    }
    if (result.kind === 'forbidden') {
      return {
        success: false as const,
        error: 'You do not have permission to edit this file.',
      };
    }
    if (result.kind === 'validation') {
      return { success: false as const, error: result.error };
    }
    if (result.kind === 'conflict') {
      return {
        success: false as const,
        conflict: true as const,
        error: 'This file changed while you were editing it. Reload and try again.',
      };
    }
    if (result.workflowChanged) {
      await notifyProcessingManagers({
        processingPipelineLoanId: input.id,
        event:
          input.sheet === ProcessingPipelineSheet.FUNDING
            ? 'FUNDED'
            : input.sheet === ProcessingPipelineSheet.RESTRUCTURE
              ? 'RESTRUCTURED'
              : 'STATUS_CHANGED',
        eventLabel:
          input.sheet === ProcessingPipelineSheet.FUNDING
            ? 'Loan funded'
            : 'Processing workflow updated',
        actorName: actor.name,
        summary: `The file moved to ${input.sheet.replace(/_/g, ' ')} with status ${input.pipelineStatus.replace(/_/g, ' ')}.`,
      });
    }
    return { success: true as const };
  } catch (error) {
    console.error('Failed to update processing borrower details:', error);
    return { success: false as const, error: 'Unable to save borrower details.' };
  }
}

/** A saved read only: this interface never spends an Arive API request. */
export async function getLeadershipPilotRevision() {
  noStore();
  const actor = await getActor();
  if (!actor?.canViewGeneralizedArive) return {success:false as const};
  const control = await prisma.pilotAriveControl.findUnique({where:{id:'company'},select:{revision:true,enabled:true}});
  return {success:true as const, revision:String(control?.revision ?? 0), collecting:Boolean(control?.enabled)};
}

export async function correctPilotAriveNumber(input: { pipelineId: string; number: string }) {
  noStore();
  const actor = await getActor();
  if (!actor?.canViewGeneralizedArive || !isAdmin(actor.role) || !getProcessingPipelineAccess(actor.role).canView)
    return { success: false as const, error: 'An active Pilot administrator is required.' };
  if (!input || typeof input.number !== 'string') return { success: false as const, error: 'Enter an Arive number.' };
  try {
    const { verifyPilotCorrection } = await import('@/lib/arivePilotCorrection');
    const result = await verifyPilotCorrection(actor, input.pipelineId, input.number.trim(), getActor);
    if (result.success) after(async () => {
      const { runLeadershipPilotCollection } = await import('@/lib/ariveLeadershipPilotWorker');
      await runLeadershipPilotCollection({ pipelineId: input.pipelineId });
    });
    return result;
  } catch {
    return { success: false as const, error: 'BISU could not verify this file with Arive. Retry after checking the connection.' };
  }
}

export async function queueLeadershipPilotRefresh(input: {pipelineId:string; watch?:boolean}) {
  const actor = await getActor();
  if (!actor?.canViewGeneralizedArive || !getProcessingPipelineAccess(actor.role).canView) return {success:false as const,error:'Open Pilot mode in a leadership role.'};
  if (!input || typeof input.pipelineId !== 'string' || input.pipelineId.length > 100) return {success:false as const,error:'File unavailable.'};
  const row = await prisma.processingPipelineLoan.findFirst({where:{AND:[scopeWhere(actor),{id:input.pipelineId}]},select:{loan:{select:pilotIdentitySelect}}});
  if (!row) return {success:false as const,error:'File unavailable.'};
  const {requestPilotFileRefresh,runLeadershipPilotCollection} = await import('@/lib/ariveLeadershipPilotWorker');
  const queued = await requestPilotFileRefresh(input.pipelineId,{watch:input.watch === true,expectedIdentityHash:pilotIdentityHash(row.loan)});
  if (!queued.queued) {
    if (queued.reason === 'COHORT_FULL' || queued.reason === 'IN_PROGRESS')
      return {success:true as const,queued:false as const,reason:queued.reason};
    return {success:false as const,error:queued.reason === 'PAUSED' ? 'Pilot collection is paused.' : 'This file is unavailable for Pilot collection.'};
  }
  if (!input.watch || ('kickWatch' in queued && queued.kickWatch))
    after(async ()=>{await runLeadershipPilotCollection({pipelineId:input.pipelineId});});
  return {success:true as const,queued:true as const};
}

export async function acknowledgePilotRender(surface: PilotRenderSurface, entries: PilotRenderEntry[]) {
  const actor = await getActor();
  if (!actor?.canViewGeneralizedArive || !getProcessingPipelineAccess(actor.role).canView) return false;
  if (!['GRID', 'DETAIL', 'NOTES'].includes(surface) || !Array.isArray(entries) || !entries.length || entries.length > 100 ||
    entries.some(entry => !entry || typeof entry.id !== 'string' || entry.id.length > 100 ||
      !Number.isSafeInteger(entry.version) || entry.version <= 0 || (surface === 'NOTES' &&
        (typeof entry.noteId !== 'string' || entry.noteId.length > 200 ||
         (entry.parentNoteId !== null && (typeof entry.parentNoteId !== 'string' || entry.parentNoteId.length > 200)))))) return false;
  const rows = await prisma.processingPipelineLoan.findMany({
    where: { AND: [scopeWhere(actor), { id: { in: [...new Set(entries.map(entry => entry.id))] } }] },
    select: { id: true, loan: { select: pilotIdentitySelect } },
  });
  const projections = await readPilotProjections(rows.map(row => row.id), surface === 'NOTES' ? 'noteEvidence' : false);
  const data = rows.flatMap(row => {
    const projection = projections.get(row.id);
    if (!projection?.collectedAt || !usablePilotProjection(row.loan, projection)) return [];
    const visible = entries.filter(entry => entry.id === row.id && entry.version === projection.projectionVersion);
    if (!visible.length) return [];
    const published = jsonRecord(projection.snapshot).publishedAt;
    const sourceTime = typeof published === 'string' ? Date.parse(published) : NaN;
    const publishedAt = Number.isFinite(sourceTime) && sourceTime <= projection.collectedAt.getTime() ? new Date(sourceTime) : projection.collectedAt;
    const sourceChangedAt = surface === 'NOTES'
      ? visibleSourceNoteTime(readPilotNoteEvidence(projection.snapshot, publishedAt), visible)
      : null;
    if (surface === 'NOTES' && !sourceChangedAt) return [];
    return [{ pipelineId: row.id, surface, projectionVersion: projection.projectionVersion, collectedAt: publishedAt, sourceChangedAt }];
  });
  if (data.length) await prisma.pilotAriveRenderAck.createMany({ data, skipDuplicates: true });
  return true;
}

export async function confirmPilotReportedBorrower(pipelineId: string, report: PilotReportedBorrower, checkedScreen: boolean) {
  const actor = await getActor();
  if (!actor?.canViewGeneralizedArive || actor.role !== UserRole.ADMIN_III) return { success: false as const };
  try {
    const { recordPilotBorrowerAttestation } = await import('@/lib/arivePilotAttestation');
    const saved = await recordPilotBorrowerAttestation(actor, pipelineId, report, checkedScreen);
    if (!saved) return { success: false as const };
    after(async () => {
      const { runLeadershipPilotCollection } = await import('@/lib/ariveLeadershipPilotWorker');
      await runLeadershipPilotCollection({ pipelineId });
    });
    return { success: true as const };
  } catch {
    return { success: false as const };
  }
}

export async function getProcessingAriveSnapshot(id: string) {
  noStore();
  const actor = await getActor();
  if (!actor?.canViewGeneralizedArive || !getProcessingPipelineAccess(actor.role).canView) return { success: false as const, error: 'Not authorized.' };
  if (typeof id !== 'string' || id.length > 100) return { success: false as const, error: 'File not found.' };
  const row = await prisma.processingPipelineLoan.findFirst({
    where: { AND: [{ id }, scopeWhere(actor)] },
    select: { version: true, loan: { select: pilotIdentitySelect } },
  });
  if (!row) return {success:false as const,error:'File unavailable.'};
  const projection = (await readPilotProjections([id],true)).get(id);
  if (!projection || !usablePilotProjection(row.loan,projection)) return {success:false as const,error:'No verified Pilot snapshot is available for this file.'};
  return {success:true as const,version:row.version,sync:pilotSyncView(row.loan,projection),
    application:readAriveApplicationView(projection.snapshot,projection.collectedAt),
    trackers:savedAriveTrackers(projection.snapshot),notes:savedAriveNotes(projection.notes),notesSyncedAt:projection.collectedAt?.toISOString() ?? null,
    noteEvidence:projection.collectedAt ? readPilotNoteEvidence(projection.snapshot, projection.collectedAt).map(({noteId,parentNoteId})=>({noteId,parentNoteId})) : []};
}

async function scopedProcessingSubject(id: string) {
  const actor = await getActor();
  if (!actor || !getProcessingPipelineAccess(actor.role).canView) return null;
  const row = await prisma.processingPipelineLoan.findFirst({
    where: { AND: [{ id }, scopeWhere(actor)] },
    select: currentProcessingSubjectSelect,
  });
  const candidate = processingSubjectCandidate(row);
  return candidate && { actorId: actor.id, role: actor.role, ...candidate };
}

/** Resolve a missing street for the open file only, without modifying the underlying submission. */
export async function getProcessingSubjectAddress(id: string): Promise<string | null> {
  noStore();
  if (typeof id !== 'string' || !id.trim() || id.length > 100) return null;
  try {
    const before = await scopedProcessingSubject(id);
    if (!before) return null;
    const { lookupCurrentLoanSubject } = await import('../../lib/currentLoanSubject');
    const address = await lookupCurrentLoanSubject(before.loan, before.saved);
    if (!address) return null;
    // An assignment, link, role or submitted address may have changed during the provider read.
    const afterRead = await scopedProcessingSubject(id);
    return afterRead && JSON.stringify(before) === JSON.stringify(afterRead) ? address : null;
  } catch {
    return null;
  }
}

export async function getProcessingBorrowerDetails(id: string) {
  noStore();
  const actor = await getActor();
  if (!actor) return { success: false as const, error: 'Not authenticated.' };
  const access = getProcessingPipelineAccess(actor.role);
  if (!access.canView) return { success: false as const, error: 'Not authorized.' };

  const sourceRow = await prisma.processingPipelineLoan.findFirst({
    where: { AND: [{ id }, scopeWhere(actor)] },
    include: {
      loan: {
        include: {
          loanOfficer: { select: { id: true, name: true, email: true } },
          secondaryLoanOfficer: {
            select: { id: true, name: true, email: true },
          },
        },
      },
      seniorProcessor: { select: { id: true, name: true, email: true } },
      juniorProcessor: { select: { id: true, name: true, email: true } },
      sourceTask: {
        select: {
          id: true,
          title: true,
          status: true,
          createdAt: true,
          completedAt: true,
          submissionData: true,
          attachments: {
            orderBy: { createdAt: 'desc' },
            select: {
              id: true,
              filename: true,
              contentType: true,
              sizeBytes: true,
              purpose: true,
              createdAt: true,
              uploadedBy: { select: { name: true } },
            },
          },
        },
      },
    },
  });
  if (!sourceRow) return { success: false as const, error: 'Pipeline row not found.' };
  const projection = actor.canViewGeneralizedArive ? (await readPilotProjections([id],true)).get(id) : undefined;
  const row = effectivePilotRow(sourceRow,projection);
  const syncView = actor.canViewGeneralizedArive ? pilotSyncView(sourceRow.loan,projection) : null;
  if (syncView?.enrollmentStatus === 'REVIEW' && isAdmin(actor.role) && projection) {
    syncView.pilotNumberReview = {
      currentNumber: projection.ariveGuid ? projection.ariveLoanId : sourceRow.loan.loanNumber,
      pinned: Boolean(projection.ariveGuid || projection.collectedAt),
    };
  }
  if (syncView?.enrollmentStatus === 'REVIEW' && syncView.error === pilotMiddleNameReview && actor.role === UserRole.ADMIN_III)
    syncView.borrowerAttestationLoanNumber = sourceRow.loan.loanNumber;

  const submission = safeSubmissionObject(actor.canViewGeneralizedArive
    ? row.sourceTask.submissionData : standardSharedTestData(row.sourceTask.submissionData));
  const effectiveLoanOfficer =
    row.loan.secondaryLoanOfficer || row.loan.loanOfficer;
  const propertyAddress =
    row.loan.propertyAddress ||
    readSubmissionString(
      submission,
      'propertyAddress',
      'subjectPropertyAddress',
    ) ||
    [
      [
        readSubmissionString(submission, 'propertyStreet'),
        readSubmissionString(submission, 'propertyUnit'),
      ].filter(Boolean).join(' '),
      readSubmissionString(submission, 'propertyCity'),
      [
        readSubmissionString(submission, 'propertyState'),
        readSubmissionString(submission, 'propertyZip'),
      ].filter(Boolean).join(' '),
    ].filter(Boolean).join(', ') ||
    null;

  const audit = await prisma.auditLog.findMany({
    where: {
      loanId: row.loanId,
      action: { startsWith: 'PROCESSING_' },
      ...(!actor.canViewGeneralizedArive && { NOT: { action: { startsWith: 'PROCESSING_ARIVE_' } } }),
    },
    include: { user: { select: { name: true, role: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });

  return {
    success: true as const,
    details: {
      id: row.id,
      version: row.version,
      ariveSync: syncView,
      ...(projection && usablePilotProjection(sourceRow.loan,projection)
        ? { ariveApplication: readAriveApplicationView(projection.snapshot, projection.collectedAt) }
        : {}),
      canEdit: !actor.canViewGeneralizedArive &&
        (
          row.sheet !== ProcessingPipelineSheet.FUNDING ||
          actor.role === UserRole.PROCESSING_MANAGER
        ) &&
        canEditProcessingBorrowerWorkspace(actor.role),
      requiresStatusConfirmation:
        actor.role === UserRole.PROCESSOR_JR ||
        actor.role === UserRole.PROCESSOR_SR,
      borrower: {
        name: row.loan.borrowerName,
        firstName:
          row.loan.borrowerFirstName ||
          readSubmissionString(submission, 'borrowerFirstName'),
        lastName:
          row.loan.borrowerLastName ||
          readSubmissionString(submission, 'borrowerLastName'),
        phone:
          row.loan.borrowerPhone ||
          readSubmissionString(submission, 'borrowerPhone'),
        email:
          row.loan.borrowerEmail ||
          readSubmissionString(submission, 'borrowerEmail'),
        coBorrower: {
          firstName: readSubmissionString(submission, 'coBorrowerFirstName'),
          lastName: readSubmissionString(submission, 'coBorrowerLastName'),
          phone: readSubmissionString(submission, 'coBorrowerPhone'),
          email: readSubmissionString(submission, 'coBorrowerEmail'),
        },
      },
      property: {
        address: propertyAddress,
        street: readSubmissionString(submission, 'propertyStreet'),
        unit: readSubmissionString(submission, 'propertyUnit'),
        city: readSubmissionString(submission, 'propertyCity'),
        state:
          row.propertyState ||
          readSubmissionString(submission, 'propertyState'),
        zip: readSubmissionString(submission, 'propertyZip'),
        occupancy: readSubmissionString(
          submission,
          'propertyOccupancy',
          'occupancyType',
        ),
        estimatedValue: readSubmissionString(
          submission,
          'homeValue',
          'estimatedValue',
        ),
        yearBuilt: readSubmissionString(
          submission,
          'yearBuiltProperty',
          'yearBuilt',
        ),
        yearAcquired: readSubmissionString(
          submission,
          'yearAquired',
          'yearAcquired',
        ),
        titleHeldAs: readSubmissionString(
          submission,
          'mannerInWhichTitleWillBeHeld',
        ),
      },
      loan: {
        id: row.loan.id,
        loanNumber: row.loan.loanNumber,
        amount: Number(row.loan.amount),
        program:
          row.loan.program ||
          readSubmissionString(submission, 'loanProgram'),
        loanType:
          row.loanType || readSubmissionString(submission, 'loanType'),
        lender: row.lender,
        channel: readSubmissionString(submission, 'channel'),
        purpose: readSubmissionString(submission, 'loanPurpose', 'loanProgram'),
        leadSource: row.leadSource,
        cashBack: readSubmissionString(submission, 'cashBack'),
        projectedRevenue:
          row.projectedRevenue === null ? null : Number(row.projectedRevenue),
      },
      ownership: {
        loanOfficer: effectiveLoanOfficer,
        primaryLoanOfficer: row.loan.loanOfficer,
        secondaryLoanOfficer: row.loan.secondaryLoanOfficer,
        juniorProcessor: row.juniorProcessor,
        seniorProcessor: row.seniorProcessor,
        assignmentGroup: row.assignmentGroup,
        processingMethod: row.processingMethod,
      },
      processing: {
        sheet: row.sheet,
        pipelineStatus: row.pipelineStatus,
        daysInStatus: calculateDaysInStatus(row.statusChangedAt),
        statusChangedAt: row.statusChangedAt.toISOString(),
        dateAssigned: row.dateAssigned.toISOString(),
        estimatedSigningAt: row.estimatedSigningAt?.toISOString() || null,
        titleStatus: row.titleStatus,
        payoffStatus: row.payoffStatus,
        payoffExpiresAt: row.payoffExpiresAt?.toISOString() || null,
        hoiStatus: row.hoiStatus,
        missingItemsCurrentStatus: row.missingItemsCurrentStatus,
        extraNotes: row.extraNotes,
        restructureNotes: row.restructureNotes,
        rateLock: row.rateLock,
        rateLockExpiresAt: row.rateLockExpiresAt?.toISOString() || null,
        cdSent: row.cdSent,
        fundedAt: row.fundedAt?.toISOString() || null,
      },
      appraisal: {
        needed: row.appraisalNeeded,
        notes: row.appraisalNotes,
        waiver: readSubmissionString(submission, 'appraisalWaiver'),
        orderedAt: row.appraisalOrderedAt?.toISOString() || null,
        scheduledAt: row.appraisalScheduledAt?.toISOString() || null,
        backAt: row.appraisalBackAt?.toISOString() || null,
      },
      sourceTask: {
        id: row.sourceTask.id,
        title: row.sourceTask.title,
        status: row.sourceTask.status,
        createdAt: row.sourceTask.createdAt.toISOString(),
        completedAt: row.sourceTask.completedAt?.toISOString() || null,
      },
      notes: readSubmissionNotes(submission),
      attachments: row.sourceTask.attachments.map((attachment) => ({
        ...attachment,
        createdAt: attachment.createdAt.toISOString(),
        uploadedBy: attachment.uploadedBy.name,
      })),
      activity: audit.map((entry) => ({
        id: entry.id,
        action: entry.action,
        createdAt: entry.createdAt.toISOString(),
        actor: entry.user.name,
        actorRole: entry.user.role,
      })),
      submission: sanitizeProcessingSubmissionData(submission),
    },
  };
}

export async function getProcessingPipelineHistory(id: string) {
  noStore();
  const actor = await getActor();
  if (!actor) return { success: false as const, error: 'Not authenticated.' };
  const access = getProcessingPipelineAccess(actor.role);
  if (!access.canView) return { success: false as const, error: 'Not authorized.' };
  const row = await prisma.processingPipelineLoan.findFirst({
    where: { AND: [{ id }, scopeWhere(actor)] },
    select: { loanId: true },
  });
  if (!row) return { success: false as const, error: 'Pipeline row not found.' };
  const audit = await prisma.auditLog.findMany({
    where: {
      loanId: row.loanId,
      action: { startsWith: 'PROCESSING_PIPELINE_' },
    },
    include: { user: { select: { name: true, role: true } } },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  return {
    success: true as const,
    entries: audit.map((entry) => ({
      id: entry.id,
      action: entry.action,
      details: entry.details,
      createdAt: entry.createdAt.toISOString(),
      actor: entry.user.name,
      actorRole: entry.user.role,
    })),
  };
}
