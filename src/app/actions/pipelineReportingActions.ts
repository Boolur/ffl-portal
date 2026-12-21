'use server';

import { unstable_noStore as noStore } from 'next/cache';
import { getServerSession } from 'next-auth';
import {
  PayrollCompRequestStatus,
  Prisma,
  TaskKind,
  UserRole,
} from '@prisma/client';
import { authOptions } from '@/lib/auth';
import { isAdmin } from '@/lib/adminTiers';
import { canAccessPipelinePortal } from '@/lib/pipelinePilot';
import { summarizePreProcessing, type PreProcessingSummary } from '../../lib/preProcessingSummary';
import { prisma } from '@/lib/prisma';
import { buildLoanOfficerLoanOrClauses } from '@/lib/loanOfficerVisibility';
import { derivePipelineSubmissionShortcuts } from '@/lib/pipelineSubmissionShortcuts';
import { payrollLeadSourceLabel } from '../../components/admin/payroll/payrollFormat';
import { dashboardPreProcessingFilters } from '../../lib/dashboardPipeline';
import {
  currentProcessingSubjectSelect, isEligibleSubjectTask, processingSubjectCandidate,
} from '../../lib/currentProcessingSubject';

export type PipelineRangePreset = 'daily' | 'weekly' | 'monthly' | 'previousMonth' | 'ytd' | 'allTime' | 'custom';
export type PipelineMilestoneKey = 'plusOne' | 'disclosures' | 'pendingStp' | 'processing' | 'fundings';
type PipelineTrendGranularity = 'monthly' | 'weekly' | 'daily';

export type PipelineReportFilters = {
  preset?: PipelineRangePreset;
  startDate?: string;
  endDate?: string;
  loanOfficerId?: string | 'all' | null;
  trendPreset?: PipelineRangePreset;
  trendStartDate?: string;
  trendEndDate?: string;
};

export type PipelineOfficerOption = {
  id: string;
  name: string;
  email: string;
};

export type PipelineMilestoneSummary = {
  key: PipelineMilestoneKey;
  label: string;
  count: number;
  priorCount: number | null;
  conversionRate: number | null;
};

export type PipelineTrendBucket = {
  label: string;
  startDate: string;
  plusOne: number;
  disclosures: number;
  pendingStp: number;
  processing: number;
  fundings: number;
};

export type PipelineTeamRow = {
  loanOfficerId: string;
  loanOfficerName: string;
  plusOne: number;
  disclosures: number;
  pendingStp: number;
  processing: number;
  fundings: number;
  pullThroughRate: number | null;
};

export type PipelineGroupRow = {
  key: string;
  label: string;
  totalCount: number;
  volumeTotal: number;
  revenueTotal: number;
  plusOne: number;
  disclosures: number;
  pendingStp: number;
  processing: number;
  fundings: number;
  latestActivityAt: string | null;
};

export type PipelineBoardStageMetrics = {
  plusOne: {
    volumeTotal: number;
    revenueTotal: number;
  };
  disclosures: {
    volumeTotal: number;
    units: number;
  };
  pendingStp: {
    volumeTotal: number;
    units: number;
  };
  processing: {
    volumeTotal: number;
    revenueTotal: number;
  };
  fundings: {
    volumeTotal: number;
    revenueTotal: number;
  };
};

export type PipelineMilestoneRow = {
  id: string;
  loanId: string | null;
  milestone: PipelineMilestoneKey;
  milestoneLabel: string;
  borrowerName: string;
  loanNumber: string;
  loanOfficerName: string;
  amount: number | null;
  // A funding card's amount represents revenue, so principal is tracked separately.
  principalAmount?: number | null;
  revenue: number | null;
  leadSource: string | null;
  lender: string | null;
  status: string;
  occurredAt: string;
  sharedLoanOfficerNames: string[];
  updateSignal: {
    label: string;
    tone: 'danger' | 'success' | 'info' | 'neutral';
  } | null;
  availableSubmissions: {
    disclosures: boolean;
    processing: boolean;
  };
  fileDetails: {
    loan: {
      borrowerPhone: string | null;
      borrowerEmail: string | null;
      program: string | null;
      propertyAddress: string | null;
      borrowerAddress?: string | null;
      mailingAddress?: string | null;
      stage: string | null;
      createdAt: string | null;
      updatedAt: string | null;
    };
    task: {
      title: string | null;
      queueStage: {
        label: string;
        description: string;
        tone: 'danger' | 'success' | 'info' | 'neutral';
      };
      submittedFields: Array<{ label: string; value: string }>;
      notes: Array<{
        author: string;
        role: string | null;
        message: string;
        date: string;
        entryType: 'note' | 'qcChecklist' | 'jrChecklist';
      }>;
      checklistItems: Array<{
        label: string;
        status: 'GREEN_CHECK' | 'RED_X' | 'YELLOW' | 'ORDERED' | 'MISSING_ITEMS' | 'COMPLETED' | 'NOT_REQUIRED';
        note: string | null;
      }>;
    } | null;
    payroll: {
      loanType: string | null;
      lender: string | null;
      loanChannel: string | null;
      processingType: string | null;
      expectedRevenue: number | null;
      submittedAt: string | null;
      paidAt: string | null;
    } | null;
  };
};

export type PipelineReport = {
  preProcessing?: { summary: PreProcessingSummary; asOf: string; partial: boolean };
  filters: {
    preset: PipelineRangePreset;
    startDate: string;
    endDate: string;
    loanOfficerId: string | 'all';
    trendPreset: PipelineRangePreset;
    trendStartDate: string;
    trendEndDate: string;
  };
  canViewAll: boolean;
  loanOfficers: PipelineOfficerOption[];
  summary: PipelineMilestoneSummary[];
  totals: Record<PipelineMilestoneKey, number>;
  pullThroughRate: number | null;
  boardMetrics: PipelineBoardStageMetrics;
  trend: PipelineTrendBucket[];
  teamRows: PipelineTeamRow[];
  lenderRows: PipelineGroupRow[];
  leadSourceRows: PipelineGroupRow[];
  recentRows: PipelineMilestoneRow[];
  bucketRows: Record<PipelineMilestoneKey, PipelineMilestoneRow[]>;
};

type PipelineActor = {
  userId: string;
  name: string;
  email: string;
  role: UserRole;
};

const PROCESSING_KINDS = [TaskKind.SUBMIT_PROCESSING, TaskKind.SUBMIT_QC];
const MILESTONE_LABELS: Record<PipelineMilestoneKey, string> = {
  plusOne: '+1s',
  disclosures: 'Disclosures',
  pendingStp: 'Pending STP',
  processing: 'Processing/QC',
  fundings: 'Fundings',
};

function normalizeRole(role?: string | null): UserRole | null {
  const normalized = String(role || '').trim().toUpperCase();
  return (Object.values(UserRole) as string[]).includes(normalized)
    ? (normalized as UserRole)
    : null;
}

async function getPipelineActor(): Promise<PipelineActor | null> {
  const session = await getServerSession(authOptions);
  const role = normalizeRole(session?.user?.activeRole || session?.user?.role);
  if (!session?.user?.id || !role) return null;
  return {
    userId: session.user.id,
    name: session.user.name || 'User',
    email: session.user.email || '',
    role,
  };
}

async function assertPipelineActor() {
  const actor = await getPipelineActor();
  if (
    !actor ||
    !canAccessPipelinePortal({
      role: actor.role,
    })
  ) {
    throw new Error('Unauthorized');
  }
  return actor;
}

const PIPELINE_TIME_ZONE = 'America/Los_Angeles';

type CalendarDateParts = {
  year: number;
  month: number;
  day: number;
};

function parseDateInput(value: string): CalendarDateParts {
  const [year, month, day] = value.split('-').map((part) => Number(part));
  return { year, month, day };
}

function getCalendarDatePartsInPortalTime(date: Date): CalendarDateParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: PIPELINE_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return {
    year: value('year'),
    month: value('month'),
    day: value('day'),
  };
}

function getPortalTimeZoneOffsetMs(date: Date) {
  const roundedDate = new Date(Math.floor(date.getTime() / 1000) * 1000);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: PIPELINE_TIME_ZONE,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(roundedDate);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const portalAsUtc = Date.UTC(
    value('year'),
    value('month') - 1,
    value('day'),
    value('hour'),
    value('minute'),
    value('second')
  );
  return portalAsUtc - roundedDate.getTime();
}

function portalDateTimeToUtc(
  parts: CalendarDateParts,
  hour: number,
  minute: number,
  second: number,
  millisecond: number
) {
  const utcGuess = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, hour, minute, second, millisecond));
  const firstPass = new Date(utcGuess.getTime() - getPortalTimeZoneOffsetMs(utcGuess));
  return new Date(utcGuess.getTime() - getPortalTimeZoneOffsetMs(firstPass));
}

function portalStartOfDay(parts: CalendarDateParts) {
  return portalDateTimeToUtc(parts, 0, 0, 0, 0);
}

function portalEndOfDay(parts: CalendarDateParts) {
  return portalDateTimeToUtc(parts, 23, 59, 59, 999);
}

function addCalendarDays(parts: CalendarDateParts, days: number): CalendarDateParts {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  date.setUTCDate(date.getUTCDate() + days);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function previousCalendarMonth(parts: CalendarDateParts) {
  const month = parts.month === 1 ? 12 : parts.month - 1;
  const year = parts.month === 1 ? parts.year - 1 : parts.year;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    start: { year, month, day: 1 },
    end: { year, month, day: lastDay },
  };
}

function endOfDay(date: Date) {
  const next = new Date(date);
  next.setHours(23, 59, 59, 999);
  return next;
}

function resolveDateRange(filters: PipelineReportFilters = {}) {
  const preset = filters.preset || 'monthly';
  const now = new Date();
  const today = getCalendarDatePartsInPortalTime(now);
  const todayStart = portalStartOfDay(today);
  const todayEnd = portalEndOfDay(today);

  if (preset === 'custom' && filters.startDate && filters.endDate) {
    const customStart = parseDateInput(filters.startDate);
    const customEnd = parseDateInput(filters.endDate);
    return {
      preset,
      start: portalStartOfDay(customStart),
      end: portalEndOfDay(customEnd),
    };
  }

  if (preset === 'daily') {
    return { preset, start: todayStart, end: todayEnd };
  }

  if (preset === 'weekly') {
    return { preset, start: portalStartOfDay(addCalendarDays(today, -6)), end: todayEnd };
  }

  if (preset === 'previousMonth') {
    const previousMonth = previousCalendarMonth(today);
    return {
      preset,
      start: portalStartOfDay(previousMonth.start),
      end: portalEndOfDay(previousMonth.end),
    };
  }

  if (preset === 'ytd') {
    return {
      preset,
      start: portalStartOfDay({ year: today.year, month: 1, day: 1 }),
      end: todayEnd,
    };
  }

  if (preset === 'allTime') {
    return {
      preset,
      // Portal history starts well after this, and this keeps all-time charts month-sized.
      start: portalStartOfDay({ year: 2020, month: 1, day: 1 }),
      end: todayEnd,
    };
  }

  return {
    preset: 'monthly' as const,
    start: portalStartOfDay({ year: today.year, month: today.month, day: 1 }),
    end: todayEnd,
  };
}

function percent(numerator: number, denominator: number) {
  if (!denominator) return null;
  return Math.round((numerator / denominator) * 1000) / 10;
}

function money(value: Prisma.Decimal | number | string | null | undefined) {
  if (value === null || value === undefined) return null;
  const normalized =
    typeof value === 'string'
      ? value.replace(/[$,\s]/g, '').trim()
      : value;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

// Project only the fields used by the Pre-Processing file and its report.
// Task provenance, internal IDs and raw workflow data stay on the server.
const fileFields: Record<string, string[]> = {
  'Co-Borrower First Name': ['coBorrowerFirstName'],
  'Co-Borrower Last Name': ['coBorrowerLastName'],
  'Co-Borrower Phone': ['coBorrowerPhone'],
  'Co-Borrower Email': ['coBorrowerEmail'],
  'Loan Type': ['loanType'],
  'Loan Program': ['loanProgram'],
  'Loan Purpose': ['loanPurpose'],
  'Channel': ['channel', 'loanChannel'],
  'Investor': ['investor', 'investorName'],
  'Cash Back': ['cashBack'],
  'Pricing Option': ['pricingOption'],
  'Home Value': ['homeValue', 'propertyValue'],
  'Occupancy': ['propertyOccupancy', 'occupancy'],
  'Year Built': ['yearBuiltProperty', 'yearBuilt'],
  'Year Acquired': ['yearAcquired', 'yearAquired'],
  'Title Held As': ['mannerInWhichTitleWillBeHeld'],
  'Title Company': ['titleCompany'],
  'Appraisal Needed': ['appraisalNeeded'],
  'Appraisal Waiver': ['appraisalWaiver'],
  'Appraisal Notes': ['appraisalNotes'],
  'Qualification': ['qualificationStatus'],
  'Pre-Approved': ['preApproved'],
  'AUS': ['aus'],
  'Credit Report Type': ['creditReportType'],
  'Experian': ['creditReportNotesExp'],
  'Equifax': ['creditReportNotesEqf'],
  'TransUnion': ['creditReportNotesTui'],
  'Employer': ['employerName'],
  'Employer Address': ['employerAddress'],
  'Time in Line of Work': ['employerDurationLineOfWork'],
  'Processing Method': ['processingMethodLabel', 'processingMethod'],
  'Processing Team': ['processingAssignmentLabel'],
  'Assignment Instructions': ['processorAssignedNote'],
  'Next Milestone': ['nextMilestone'],
  'Goals': ['notesGoals'],
  'Submission Notes': ['notes'],
};

function submittedFieldsFromJson(value: unknown) {
  const data = submissionObject(value);
  if (!data) return [];
  return Object.entries(fileFields).flatMap(([label, keys]) => {
    for (const key of keys) {
      const raw = data[key];
      if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') continue;
      const text = String(raw).trim();
      if (!text || /^(?:n\/a|null|undefined|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/i.test(text)) continue;
      return [{ label, value: text }];
    }
    return [];
  });
}

function submissionObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function firstStringFromSubmission(value: unknown, keys: string[]) {
  const data = submissionObject(value);
  if (!data) return null;
  for (const key of keys) {
    const raw = data[key];
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  return null;
}

function propertyAddressFromSubmission(value: unknown) {
  const direct = firstStringFromSubmission(value, [
    'propertyAddress', 'subjectPropertyAddress', 'subjectProperty',
    'property_address', 'subject_property_address',
  ]);
  const street = firstStringFromSubmission(value, ['propertyStreet', 'propertyStreetAddress']);
  const unit = firstStringFromSubmission(value, ['propertyUnit', 'propertyUnitNumber']);
  const city = firstStringFromSubmission(value, ['propertyCity']);
  const state = firstStringFromSubmission(value, ['propertyState']);
  const zip = firstStringFromSubmission(value, ['propertyZip', 'propertyZipCode']);
  // Processing stores the complete address. Payroll may supply only the street
  // in propertyAddress alongside separate propertyCity, propertyState and ZIP.
  if (direct && (direct.includes(',') || (street && direct !== street))) return direct;
  const line = direct || street;
  if (!line) return null;
  const unitLabel = unit && !/^(?:#|unit\b|apt\b|suite\b)/i.test(unit) ? 'Unit ' + unit : unit;
  return [line, unitLabel, city, [state, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

function parseTaskNotesFromJson(value: unknown): NonNullable<PipelineMilestoneRow['fileDetails']['task']>['notes'] {
  const data = submissionObject(value);
  const notesHistory = Array.isArray(data?.notesHistory) ? data.notesHistory : [];
  return notesHistory
    .flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return [];
      const item = entry as Record<string, unknown>;
      const author = typeof item.author === 'string' && item.author.trim() ? item.author.trim() : 'Team Member';
      const message = typeof item.message === 'string' ? item.message.trim() : '';
      const date = typeof item.date === 'string' ? item.date : '';
      if (!message || !date) return [];
      const entryType: 'note' | 'qcChecklist' | 'jrChecklist' =
        item.entryType === 'qcChecklist'
          ? 'qcChecklist'
          : item.entryType === 'jrChecklist'
            ? 'jrChecklist'
            : 'note';
      return [{
        author,
        role: typeof item.role === 'string' ? item.role : null,
        message,
        date,
        entryType,
      }];
    })
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
    .slice(0, 8);
}

function checklistItemsFromJson(value: unknown) {
  const data = submissionObject(value);
  const notesHistory = Array.isArray(data?.notesHistory) ? data.notesHistory : [];
  const latestChecklistEntry = [...notesHistory].reverse().find((entry) => {
    return (
      entry &&
      typeof entry === 'object' &&
      ((entry as Record<string, unknown>).entryType === 'qcChecklist' ||
        (entry as Record<string, unknown>).entryType === 'jrChecklist')
    );
  }) as Record<string, unknown> | undefined;

  const rawRows = Array.isArray(latestChecklistEntry?.checklist)
    ? latestChecklistEntry.checklist
    : Array.isArray(latestChecklistEntry?.jrChecklist)
      ? latestChecklistEntry.jrChecklist
      : [];

  return rawRows
    .flatMap((row) => {
      if (!row || typeof row !== 'object') return [];
      const item = row as Record<string, unknown>;
      const label = typeof item.label === 'string' ? item.label.trim() : '';
      const rawStatus = typeof item.status === 'string' ? item.status : '';
      if (!label) return [];
      if (
        ![
          'GREEN_CHECK',
          'RED_X',
          'YELLOW',
          'ORDERED',
          'MISSING_ITEMS',
          'COMPLETED',
          'NOT_REQUIRED',
        ].includes(rawStatus)
      ) {
        return [];
      }
      const noteOption = typeof item.noteOption === 'string' ? item.noteOption.replace(/_/g, ' ') : '';
      const noteText = typeof item.noteText === 'string' ? item.noteText.trim() : '';
      const note = [noteOption, noteText].filter(Boolean).join(' - ') || null;
      return [{
        label,
        status: rawStatus as 'GREEN_CHECK' | 'RED_X' | 'YELLOW' | 'ORDERED' | 'MISSING_ITEMS' | 'COMPLETED' | 'NOT_REQUIRED',
        note,
      }];
    })
    .filter((row) => row.status === 'RED_X' || row.status === 'YELLOW' || row.status === 'MISSING_ITEMS' || row.status === 'ORDERED')
    .slice(0, 10);
}

function projectedRevenueFromJson(value: unknown) {
  const data = submissionObject(value);
  if (!data) return null;
  const raw = data.projectedRevenue ?? data.revenue ?? data.expectedRevenue;
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  return money(raw);
}

function leadSourceAliasKey(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function canonicalLeadBuyVendor(value: string | null) {
  if (!value) return null;
  const key = leadSourceAliasKey(value);
  if (key === 'freerateupdate' || key === 'fru') return 'FreeRateUpdate';
  if (key === 'leadpoint') return 'LeadPoint';
  if (key === 'lendingtree') return 'Lending Tree';
  return value.trim();
}

function canonicalLeadSourceLabel(value: string | null) {
  if (!value) return null;
  const trimmed = value.trim();
  const separators = [' - ', ' – ', ' — ', ': ', ' / ', ' | '];
  const leadBuyKey = leadSourceAliasKey('Lead Buy');
  for (const separator of separators) {
    const [source, ...rest] = trimmed.split(separator);
    if (rest.length && leadSourceAliasKey(source) === leadBuyKey) {
      const vendor = canonicalLeadBuyVendor(rest.join(separator).trim());
      return vendor ? `Lead Buy - ${vendor}` : 'Lead Buy';
    }
  }
  return leadSourceAliasKey(trimmed) === leadBuyKey ? 'Lead Buy' : trimmed;
}

function leadSourceFromJson(value: unknown) {
  const data = submissionObject(value);
  if (!data) return null;
  const raw = data.leadSource ?? data.lead_source;
  const vendor = data.leadVendor ?? data.lead_vendor;
  const source = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
  const leadVendor = canonicalLeadBuyVendor(typeof vendor === 'string' && vendor.trim() ? vendor.trim() : null);
  if (source && leadSourceAliasKey(source) === leadSourceAliasKey('Lead Buy') && leadVendor) return `Lead Buy - ${leadVendor}`;
  if (!source && leadVendor) return `Lead Buy - ${leadVendor}`;
  return canonicalLeadSourceLabel(source);
}

function lenderFromJson(value: unknown) {
  const data = submissionObject(value);
  if (!data) return null;
  const raw =
    data.lender ??
    data.investor ??
    data.investorName ??
    data.lenderName ??
    data.productProviderName;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

function loanNumberFromJson(value: unknown) {
  const data = submissionObject(value);
  if (!data) return null;
  const raw =
    data.arriveLoanNumber ??
    data.ariveLoanNumber ??
    data.arriveNumber ??
    data.ariveNumber ??
    data.loanNumber;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

function normalizeAriveNumber(value: string | null | undefined) {
  return String(value || '').trim().toUpperCase().replace(/\s+/g, '');
}

function loanFileDetails(loan: {
  borrowerPhone?: string | null;
  borrowerEmail?: string | null;
  program?: string | null;
  propertyAddress?: string | null;
  stage?: string | null;
  createdAt?: Date | null;
  updatedAt?: Date | null;
}, submissionData?: unknown) {
  return {
    borrowerPhone: loan.borrowerPhone?.trim() || firstStringFromSubmission(submissionData, ['borrowerPhone']),
    borrowerEmail: loan.borrowerEmail?.trim() || firstStringFromSubmission(submissionData, ['borrowerEmail']),
    program: loan.program || null,
    propertyAddress: loan.propertyAddress?.trim() || propertyAddressFromSubmission(submissionData),
    borrowerAddress: firstStringFromSubmission(submissionData, ['borrowerCurrentAddress', 'borrowerResidenceAddress', 'borrowerAddress']),
    mailingAddress: firstStringFromSubmission(submissionData, ['borrowerMailingAddress', 'mailingAddress']),
    stage: loan.stage || null,
    createdAt: loan.createdAt ? loan.createdAt.toISOString() : null,
    updatedAt: loan.updatedAt ? loan.updatedAt.toISOString() : null,
  };
}

function taskUpdateSignal(task: {
  kind: TaskKind | null;
  status: string;
  workflowState?: string | null;
  completedAt?: Date | null;
}) {
  const canNotifyLoanOfficer =
    task.kind === TaskKind.SUBMIT_DISCLOSURES ||
    task.kind === TaskKind.SUBMIT_PROCESSING ||
    task.kind === TaskKind.SUBMIT_QC;
  if (!canNotifyLoanOfficer) return null;

  if (
    task.workflowState === 'WAITING_ON_LO' ||
    task.workflowState === 'WAITING_ON_LO_APPROVAL' ||
    task.workflowState === 'READY_TO_COMPLETE' ||
    task.status === 'BLOCKED'
  ) {
    return { label: 'Action needed', tone: 'danger' as const };
  }
  if (task.completedAt || task.status === 'COMPLETED') {
    return { label: 'New update', tone: 'danger' as const };
  }
  if (task.status === 'IN_PROGRESS') {
    return { label: 'In progress', tone: 'info' as const };
  }
  return null;
}

function taskQueueStage(task: {
  status: string;
  workflowState?: string | null;
  completedAt?: Date | null;
}): NonNullable<PipelineMilestoneRow['fileDetails']['task']>['queueStage'] {
  if (task.workflowState === 'WAITING_ON_LO') {
    return {
      label: 'Waiting on Loan Officer',
      description: 'The Tasks queue is waiting for missing or incomplete items from the loan officer.',
      tone: 'danger',
    };
  }
  if (task.workflowState === 'WAITING_ON_LO_APPROVAL') {
    return {
      label: 'Waiting on LO Approval',
      description: 'The request is ready for the loan officer to review and approve in Tasks.',
      tone: 'danger',
    };
  }
  if (task.workflowState === 'READY_TO_COMPLETE') {
    return {
      label: 'Returned to Specialist',
      description: 'The loan officer response was received and the assigned team can complete the request.',
      tone: 'info',
    };
  }
  if (task.completedAt || task.status === 'COMPLETED') {
    return {
      label: 'Completed in Tasks',
      description: 'This request was completed by the assigned team. Open the task to review final details or history.',
      tone: 'success',
    };
  }
  if (task.status === 'IN_PROGRESS') {
    return {
      label: 'In Progress',
      description: 'The assigned team has started working this request in the Tasks queue.',
      tone: 'info',
    };
  }
  if (task.status === 'BLOCKED') {
    return {
      label: 'Blocked / Needs Attention',
      description: 'The request is blocked in Tasks and likely needs a response before it can move forward.',
      tone: 'danger',
    };
  }
  return {
    label: 'New Request in Queue',
    description: 'The request has been submitted and is waiting in the assigned Tasks queue.',
    tone: 'neutral',
  };
}

function fundingUpdateSignal(status: string) {
  if (status === PayrollCompRequestStatus.REJECTED) return { label: 'Revision needed', tone: 'danger' as const };
  if (status === PayrollCompRequestStatus.APPROVED) return { label: 'Payroll approved', tone: 'danger' as const };
  if (status === PayrollCompRequestStatus.PAID) return { label: 'Payroll paid', tone: 'danger' as const };
  return null;
}

function taskKindToMilestone(kind: TaskKind | null): PipelineMilestoneKey | null {
  if (kind === TaskKind.SUBMIT_PLUS_ONE) return 'plusOne';
  if (kind === TaskKind.SUBMIT_DISCLOSURES) return 'disclosures';
  if (kind === TaskKind.SUBMIT_PROCESSING || kind === TaskKind.SUBMIT_QC) return 'processing';
  return null;
}

function loanOfficerLoanWhere(loanOfficerId: string): Prisma.LoanWhereInput {
  return { OR: buildLoanOfficerLoanOrClauses(loanOfficerId) };
}

function taskScopeWhere(loanOfficerId: string | 'all'): Prisma.TaskWhereInput {
  if (loanOfficerId === 'all') return {};
  return { loan: loanOfficerLoanWhere(loanOfficerId) };
}

function payrollScopeWhere(loanOfficerId: string | 'all'): Prisma.PayrollCompRequestWhereInput {
  if (loanOfficerId === 'all') return {};
  return {
    OR: [
      { loanOfficerId },
      {
        loan: loanOfficerLoanWhere(loanOfficerId),
      },
    ],
  };
}

function fundingDateWhere(start: Date, end: Date): Prisma.PayrollCompRequestWhereInput {
  return {
    status: PayrollCompRequestStatus.PAID,
    OR: [
      { paidAt: { gte: start, lte: end } },
      {
        paidAt: null,
        submittedAt: { gte: start, lte: end },
      },
    ],
  };
}

function trendDateLabel(date: Date) {
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(date);
}

function weeklyTrendLabel(start: Date, end: Date) {
  return `${trendDateLabel(start)} - ${trendDateLabel(end)}`;
}

function trendGranularityForPreset(preset: PipelineRangePreset): PipelineTrendGranularity {
  if (preset === 'daily') return 'daily';
  if (preset === 'weekly') return 'weekly';
  return 'monthly';
}

function buildTrendBuckets(
  start: Date,
  end: Date,
  granularity: PipelineTrendGranularity
): PipelineTrendBucket[] {
  const buckets: PipelineTrendBucket[] = [];
  const cursor = new Date(start);

  while (cursor <= end) {
    const bucketStart = new Date(cursor);
    const bucketEnd = new Date(bucketStart);
    if (granularity === 'weekly') bucketEnd.setDate(bucketEnd.getDate() + 6);
    if (granularity === 'monthly') bucketEnd.setMonth(bucketEnd.getMonth() + 1, 0);
    const cappedBucketEnd = endOfDay(bucketEnd > end ? end : bucketEnd);
    buckets.push({
      label:
        granularity === 'daily'
          ? trendDateLabel(bucketStart)
          : granularity === 'monthly'
          ? new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric' }).format(bucketStart)
          : weeklyTrendLabel(bucketStart, cappedBucketEnd),
      startDate: bucketStart.toISOString(),
      plusOne: 0,
      disclosures: 0,
      pendingStp: 0,
      processing: 0,
      fundings: 0,
    });

    if (granularity === 'monthly') cursor.setMonth(cursor.getMonth() + 1, 1);
    else cursor.setDate(cursor.getDate() + (granularity === 'daily' ? 1 : 7));
  }

  return buckets;
}

function incrementTrend(
  buckets: PipelineTrendBucket[],
  occurredAt: Date,
  milestone: PipelineMilestoneKey
) {
  for (let index = buckets.length - 1; index >= 0; index -= 1) {
    if (occurredAt >= new Date(buckets[index].startDate)) {
      buckets[index][milestone] += 1;
      return;
    }
  }
}

function createSummary(totals: Record<PipelineMilestoneKey, number>) {
  return [
    {
      key: 'plusOne' as const,
      label: MILESTONE_LABELS.plusOne,
      count: totals.plusOne,
      priorCount: null,
      conversionRate: null,
    },
    {
      key: 'disclosures' as const,
      label: MILESTONE_LABELS.disclosures,
      count: totals.disclosures,
      priorCount: totals.plusOne,
      conversionRate: percent(totals.disclosures, totals.plusOne),
    },
    {
      key: 'pendingStp' as const,
      label: MILESTONE_LABELS.pendingStp,
      count: totals.pendingStp,
      priorCount: totals.plusOne,
      conversionRate: percent(totals.pendingStp, totals.plusOne),
    },
    {
      key: 'processing' as const,
      label: MILESTONE_LABELS.processing,
      count: totals.processing,
      priorCount: totals.plusOne,
      conversionRate: percent(totals.processing, totals.plusOne),
    },
    {
      key: 'fundings' as const,
      label: MILESTONE_LABELS.fundings,
      count: totals.fundings,
      priorCount: totals.processing,
      conversionRate: percent(totals.fundings, totals.processing),
    },
  ];
}

function createBoardMetrics(
  taskRows: Array<{
    kind: TaskKind | null;
    submissionData: unknown;
    loan: { amount: Prisma.Decimal | number | string | null };
  }>,
  fundingRows: Array<{
    expectedRevenue: Prisma.Decimal | number | string | null;
    loan: { amount: Prisma.Decimal | number | string | null } | null;
  }>,
  pendingStpRows: Array<{ loan: { amount: Prisma.Decimal | number | string | null } }>
): PipelineBoardStageMetrics {
  const metrics = taskRows.reduce<PipelineBoardStageMetrics>(
    (metrics, task) => {
      const amount = money(task.loan.amount) || 0;
      if (task.kind === TaskKind.SUBMIT_PLUS_ONE) {
        metrics.plusOne.volumeTotal += amount;
        metrics.plusOne.revenueTotal += projectedRevenueFromJson(task.submissionData) || 0;
      } else if (task.kind === TaskKind.SUBMIT_DISCLOSURES) {
        metrics.disclosures.volumeTotal += amount;
        metrics.disclosures.units += 1;
      } else if (task.kind === TaskKind.SUBMIT_PROCESSING || task.kind === TaskKind.SUBMIT_QC) {
        metrics.processing.volumeTotal += amount;
        metrics.processing.revenueTotal += projectedRevenueFromJson(task.submissionData) || 0;
      }
      return metrics;
    },
    fundingRows.reduce<PipelineBoardStageMetrics>(
      (metrics, funding) => {
        metrics.fundings.volumeTotal += money(funding.loan?.amount) || 0;
        metrics.fundings.revenueTotal += money(funding.expectedRevenue) || 0;
        return metrics;
      },
      {
        plusOne: { volumeTotal: 0, revenueTotal: 0 },
        disclosures: { volumeTotal: 0, units: 0 },
        pendingStp: { volumeTotal: 0, units: 0 },
        processing: { volumeTotal: 0, revenueTotal: 0 },
        fundings: { volumeTotal: 0, revenueTotal: 0 },
      }
    )
  );

  for (const task of pendingStpRows) {
    metrics.pendingStp.volumeTotal += money(task.loan.amount) || 0;
    metrics.pendingStp.units += 1;
  }

  return metrics;
}

function uniqueLoanOfficerIds(loan: {
  loanOfficerId: string;
  secondaryLoanOfficerId?: string | null;
}) {
  return Array.from(new Set([loan.loanOfficerId, loan.secondaryLoanOfficerId].filter(Boolean))) as string[];
}

function sharedLoanOfficerNames(loan: {
  loanOfficer: { name: string };
  secondaryLoanOfficer?: { name: string } | null;
}) {
  return Array.from(
    new Set([loan.loanOfficer.name, loan.secondaryLoanOfficer?.name].filter(Boolean))
  ) as string[];
}

function buildPipelineGroupRows(
  rows: PipelineMilestoneRow[],
  groupBy: 'lender' | 'leadSource'
): PipelineGroupRow[] {
  const groups = new Map<string, PipelineGroupRow>();
  for (const row of rows) {
    const rawLabel = groupBy === 'lender' ? row.lender : row.leadSource;
    const label = groupBy === 'leadSource'
      ? canonicalLeadSourceLabel(rawLabel?.trim() || null) || 'Unknown Lead Source'
      : rawLabel?.trim() || 'Unknown Lender';
    const key = groupBy === 'leadSource'
      ? leadSourceAliasKey(label)
      : label.toLowerCase();
    const group =
      groups.get(key) ??
      {
        key,
        label,
        totalCount: 0,
        volumeTotal: 0,
        revenueTotal: 0,
        plusOne: 0,
        disclosures: 0,
        pendingStp: 0,
        processing: 0,
        fundings: 0,
        latestActivityAt: null,
      };

    group.totalCount += 1;
    group[row.milestone] += 1;
    group.volumeTotal += row.amount || 0;
    group.revenueTotal += row.revenue || 0;
    if (
      !group.latestActivityAt ||
      new Date(row.occurredAt).getTime() > new Date(group.latestActivityAt).getTime()
    ) {
      group.latestActivityAt = row.occurredAt;
    }
    groups.set(key, group);
  }

  return Array.from(groups.values()).sort(
    (a, b) =>
      b.volumeTotal - a.volumeTotal ||
      b.totalCount - a.totalCount ||
      a.label.localeCompare(b.label)
  );
}

const reportTaskSelect = {
  id: true,
  kind: true,
  title: true,
  status: true,
  workflowState: true,
  createdAt: true,
  completedAt: true,
  submissionData: true,
  loan: {
    select: {
      loanNumber: true,
      id: true,
      borrowerName: true,
      borrowerPhone: true,
      borrowerEmail: true,
      amount: true,
      program: true,
      propertyAddress: true,
      stage: true,
      createdAt: true,
      updatedAt: true,
      loanOfficerId: true,
      secondaryLoanOfficerId: true,
      loanOfficer: { select: { name: true } },
      secondaryLoanOfficer: { select: { name: true } },
    },
  },
} satisfies Prisma.TaskSelect;

// Historical matching only needs these keys, not every note/checklist/document
// stored in submissionData. Scope the IDs with the existing Prisma permissions first.
async function reportLoanNumberData(taskIds: string[]) {
  const data = new Map<string, Prisma.JsonValue>();
  for (let offset = 0; offset < taskIds.length; offset += 1000) {
    const ids = taskIds.slice(offset, offset + 1000);
    const rows = await prisma.$queryRaw<Array<{ id: string; submissionData: Prisma.JsonValue }>>(Prisma.sql`
      SELECT "id", jsonb_build_object(
        'arriveLoanNumber', "submissionData"->'arriveLoanNumber',
        'ariveLoanNumber', "submissionData"->'ariveLoanNumber',
        'arriveNumber', "submissionData"->'arriveNumber',
        'ariveNumber', "submissionData"->'ariveNumber',
        'loanNumber', "submissionData"->'loanNumber'
      ) AS "submissionData"
      FROM "Task" WHERE "id" IN (${Prisma.join(ids)})
    `);
    for (const row of rows) data.set(row.id, row.submissionData);
  }
  return data;
}

// Resolve an open card from the authenticated user's board. Never accept a
// borrower, loan number or originator supplied by the browser for a provider read.
async function scopedPreProcessingSubject(taskId: string) {
  const actor = await assertPipelineActor();
  const active = dashboardPreProcessingFilters({ id: actor.userId, role: actor.role });
  if (!active) return null;
  const user = await prisma.user.findUnique({
    where: { id: actor.userId }, select: { active: true, role: true, roles: true },
  });
  if (!user?.active || ![user.role, ...user.roles].includes(actor.role)) return null;

  const scope = taskScopeWhere(actor.role === UserRole.LOAN_OFFICER ? actor.userId : 'all');
  const task = await prisma.task.findFirst({
    where: {
      id: taskId,
      kind: { in: [TaskKind.SUBMIT_PLUS_ONE, TaskKind.SUBMIT_DISCLOSURES, ...PROCESSING_KINDS] },
      AND: [scope, { loan: { OR: [
        active.plusOne, active.disclosures, active.processing,
        // A loan may still have a Pre-Processing card after assignment.
        // Validate the active Processing row and its original task below.
        { processingPipeline: { isNot: null } },
      ] } }],
    },
    select: {
      title: true, submissionData: true,
      loan: { select: {
        ...currentProcessingSubjectSelect.loan.select,
        processingPipeline: { select: currentProcessingSubjectSelect },
      } },
    },
  });
  if (!task || propertyAddressFromSubmission(task.submissionData)) return null;
  const { processingPipeline, propertyAddress, stage, payrollCompRequests, ...loan } = task.loan;
  if (propertyAddress?.trim() || stage === 'CLOSED' || payrollCompRequests.length ||
      !isEligibleSubjectTask(loan, task)) return null;
  const linked = processingSubjectCandidate(processingPipeline);
  if (processingPipeline && (!linked || linked.loan.id !== loan.id)) return null;
  const state = firstStringFromSubmission(task.submissionData, ['propertyState'])?.toUpperCase();
  if (state && linked?.saved.propertyState && linked.saved.propertyState !== state) return null;
  return {
    actorId: actor.userId, role: actor.role, loan, sourceTaskId: linked?.sourceTaskId,
    saved: { ...linked?.saved, propertyState: state || linked?.saved.propertyState || null },
  };
}

export async function getPreProcessingSubjectAddress(taskId: string): Promise<string | null> {
  noStore();
  if (typeof taskId !== 'string' || !taskId.trim() || taskId.length > 100) return null;
  try {
    const before = await scopedPreProcessingSubject(taskId);
    if (!before) return null;
    const { lookupCurrentLoanSubject } = await import('../../lib/currentLoanSubject');
    const address = await lookupCurrentLoanSubject(before.loan, before.saved);
    if (!address) return null;
    // Re-read scope and identity after the network request in case of reassignment.
    const current = await scopedPreProcessingSubject(taskId);
    return current && JSON.stringify(current) === JSON.stringify(before) ? address : null;
  } catch {
    return null;
  }
}

export async function getPipelineReport(filters: PipelineReportFilters = {}): Promise<PipelineReport> {
  noStore();
  const actor = await assertPipelineActor();
  const canViewAll =
    actor.role === UserRole.LOA ||
    actor.role === UserRole.MANAGER ||
    isAdmin(actor.role);
  // Processing-only roles do not have the Pre-Processing board.
  const canViewPreProcessing = actor.role === UserRole.LOAN_OFFICER || canViewAll;
  const { preset, start, end } = resolveDateRange(filters);
  const {
    preset: trendPreset,
    start: trendStart,
    end: trendEnd,
  } = resolveDateRange({
    preset: filters.trendPreset || 'weekly',
    startDate: filters.trendStartDate,
    endDate: filters.trendEndDate,
  });
  const trendGranularity = trendGranularityForPreset(trendPreset);
  const loanOfficers = canViewAll
    ? await prisma.user.findMany({
        where: {
          active: true,
          OR: [{ role: UserRole.LOAN_OFFICER }, { roles: { has: UserRole.LOAN_OFFICER } }],
        },
        select: { id: true, name: true, email: true },
        orderBy: { name: 'asc' },
      })
    : await prisma.user.findMany({
        where: { id: actor.userId },
        select: { id: true, name: true, email: true },
      });

  const requestedOfficer = filters.loanOfficerId || 'all';
  const selectedLoanOfficerId =
    canViewAll && requestedOfficer !== 'all'
      ? loanOfficers.some((officer) => officer.id === requestedOfficer)
        ? requestedOfficer
        : 'all'
      : canViewAll
        ? 'all'
        : actor.userId;

  const dateWhere = { createdAt: { gte: start, lte: end } };
  const trendDateWhere = { createdAt: { gte: trendStart, lte: trendEnd } };
  const scopedTaskWhere = taskScopeWhere(selectedLoanOfficerId);
  // Both predicates use OR. Spreading them would discard the officer restriction.
  const scopedFundingWhere = (from: Date, to: Date): Prisma.PayrollCompRequestWhereInput =>
    selectedLoanOfficerId === 'all'
      ? fundingDateWhere(from, to)
      : { AND: [payrollScopeWhere(selectedLoanOfficerId), fundingDateWhere(from, to)] };

  const [
    plusOne,
    disclosures,
    processing,
    fundings,
    taskRows,
    pendingPlusOneTaskRows,
    fundingRows,
    trendTaskRows,
    trendFundingRows,
    comparisonTasks,
    comparisonFundings,
  ] =
    await Promise.all([
      prisma.task.count({
        where: { ...scopedTaskWhere, kind: TaskKind.SUBMIT_PLUS_ONE, ...dateWhere },
      }),
      prisma.task.count({
        where: { ...scopedTaskWhere, kind: TaskKind.SUBMIT_DISCLOSURES, ...dateWhere },
      }),
      prisma.task.count({
        where: { ...scopedTaskWhere, kind: { in: PROCESSING_KINDS }, ...dateWhere },
      }),
      prisma.payrollCompRequest.count({
        where: scopedFundingWhere(start, end),
      }),
      prisma.task.findMany({
        where: {
          ...scopedTaskWhere,
          kind: { in: [TaskKind.SUBMIT_PLUS_ONE, TaskKind.SUBMIT_DISCLOSURES, ...PROCESSING_KINDS] },
          ...dateWhere,
        },
        select: reportTaskSelect,
        orderBy: { createdAt: 'desc' },
        take: 5000,
      }),
      prisma.task.findMany({
        where: {
          ...scopedTaskWhere,
          kind: TaskKind.SUBMIT_PLUS_ONE,
        },
        select: {
          id: true,
          loan: { select: { id: true, loanNumber: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.payrollCompRequest.findMany({
        where: scopedFundingWhere(start, end),
        select: {
          id: true,
          borrowerName: true,
          loanNumber: true,
          expectedRevenue: true,
          leadSource: canViewPreProcessing,
          leadSourceDetail: canViewPreProcessing,
          lender: true,
          loanType: true,
          loanChannel: true,
          processingType: true,
          status: true,
          paidAt: true,
          submittedAt: true,
          mismoDetails: true,
          loanOfficerId: true,
          loanId: true,
          loanOfficer: { select: { name: true } },
          loan: {
            select: {
              borrowerPhone: true,
              borrowerEmail: true,
              amount: true,
              program: true,
              propertyAddress: true,
              stage: true,
              createdAt: true,
              updatedAt: true,
              loanOfficerId: true,
              secondaryLoanOfficerId: true,
              loanOfficer: { select: { name: true } },
              secondaryLoanOfficer: { select: { name: true } },
            },
          },
        },
        orderBy: [{ paidAt: 'desc' }, { submittedAt: 'desc' }],
        take: 5000,
      }),
      prisma.task.findMany({
        where: {
          ...scopedTaskWhere,
          kind: { in: [TaskKind.SUBMIT_PLUS_ONE, TaskKind.SUBMIT_DISCLOSURES, ...PROCESSING_KINDS] },
          ...trendDateWhere,
        },
        select: {
          kind: true,
          createdAt: true,
        },
        take: 10000,
      }),
      prisma.payrollCompRequest.findMany({
        where: scopedFundingWhere(trendStart, trendEnd),
        select: {
          paidAt: true,
          submittedAt: true,
        },
        take: 10000,
      }),
      canViewAll
        ? prisma.task.findMany({
            where: {
              kind: { in: [TaskKind.SUBMIT_PLUS_ONE, TaskKind.SUBMIT_DISCLOSURES, ...PROCESSING_KINDS] },
              ...dateWhere,
            },
            select: {
              kind: true,
              loan: { select: { loanOfficerId: true, secondaryLoanOfficerId: true } },
            },
            take: 5000,
          })
        : Promise.resolve([]),
      canViewAll
        ? prisma.payrollCompRequest.findMany({
            where: fundingDateWhere(start, end),
            select: {
              loanOfficerId: true,
              loan: { select: { loanOfficerId: true, secondaryLoanOfficerId: true } },
            },
            take: 5000,
          })
        : Promise.resolve([]),
    ]);

  const historicalLoanNumberData = await reportLoanNumberData(pendingPlusOneTaskRows.map(task => task.id));
  const pendingCandidateTaskRows = pendingPlusOneTaskRows.map(task => ({
    ...task,
    submissionData: historicalLoanNumberData.get(task.id) ?? null,
  }));
  const pendingCandidateLoanIds = Array.from(new Set(pendingCandidateTaskRows.map((task) => task.loan.id)));
  const plusOneRawNumbers = Array.from(new Set(
    pendingCandidateTaskRows
      .flatMap((task) => [loanNumberFromJson(task.submissionData), task.loan.loanNumber])
      .map((value) => String(value || '').trim())
      .filter(Boolean)
  ));
  const allTimeProcessingRows = pendingCandidateTaskRows.length
    ? await prisma.task.findMany({
        where: {
          kind: { in: PROCESSING_KINDS },
          OR: [
            { loanId: { in: pendingCandidateLoanIds } },
            { loan: { loanNumber: { in: plusOneRawNumbers } } },
          ],
        },
        select: {
          id: true,
          loanId: true,
          loan: { select: { loanNumber: true } },
        },
      })
    : [];
  const processingLoanNumberData = await reportLoanNumberData(allTimeProcessingRows.map(row => row.id));
  const processedLoanIds = new Set(allTimeProcessingRows.map((row) => row.loanId).filter(Boolean));
  const processedLoanNumbers = new Set(
    allTimeProcessingRows
      .flatMap((row) => [
        normalizeAriveNumber(row.loan?.loanNumber),
        normalizeAriveNumber(loanNumberFromJson(processingLoanNumberData.get(row.id))),
      ])
      .filter(Boolean)
  );
  const actionedPendingStpRows = pendingCandidateTaskRows.length
    ? await prisma.pendingStpDisposition.findMany({
        where: {
          plusOneTaskId: { in: pendingCandidateTaskRows.map((task) => task.id) },
          reopenedAt: null,
        },
        select: { plusOneTaskId: true },
      })
    : [];
  const actionedPendingStpTaskIds = new Set(actionedPendingStpRows.map((row) => row.plusOneTaskId));
  const plusOneLoanIdSet = new Set(pendingCandidateTaskRows.map((task) => task.loan.id));
  const plusOneLoanNumberSet = new Set(
    pendingCandidateTaskRows
      .flatMap((task) => [
        normalizeAriveNumber(task.loan.loanNumber),
        normalizeAriveNumber(loanNumberFromJson(task.submissionData)),
      ])
      .filter(Boolean)
  );
  const implicitPlusOneTaskRows = taskRows.filter((task) => (
    (task.kind === TaskKind.SUBMIT_PROCESSING || task.kind === TaskKind.SUBMIT_QC) &&
    !plusOneLoanIdSet.has(task.loan.id) &&
    !plusOneLoanNumberSet.has(normalizeAriveNumber(task.loan.loanNumber)) &&
    !plusOneLoanNumberSet.has(normalizeAriveNumber(loanNumberFromJson(task.submissionData)))
  ));
  const pendingStpCandidates = pendingCandidateTaskRows.filter((task) => {
    const normalizedLoanNumber = normalizeAriveNumber(loanNumberFromJson(task.submissionData) || task.loan.loanNumber);
    return (
      !processedLoanIds.has(task.loan.id) &&
      !processedLoanNumbers.has(normalizedLoanNumber) &&
      !actionedPendingStpTaskIds.has(task.id)
    );
  });

  // Reuse details already loaded for the selected period; hydrate only the
  // historical +1s that are still Pending STP, in batches with no history cap.
  const detailById = new Map(taskRows.map(task => [task.id, task]));
  const missingDetailIds = pendingStpCandidates.map(task => task.id).filter(id => !detailById.has(id));
  for (let offset = 0; offset < missingDetailIds.length; offset += 500) {
    const details = await prisma.task.findMany({
      where: { ...scopedTaskWhere, id: { in: missingDetailIds.slice(offset, offset + 500) } },
      select: reportTaskSelect,
    });
    for (const task of details) detailById.set(task.id, task);
  }
  const pendingStpTaskRows = pendingStpCandidates.flatMap(task => {
    const details = detailById.get(task.id);
    return details ? [details] : [];
  });

  const pendingStp = pendingStpTaskRows.length;
  const totals = { plusOne: plusOne + implicitPlusOneTaskRows.length, disclosures, pendingStp, processing, fundings };
  const boardMetrics = createBoardMetrics(taskRows, fundingRows, pendingStpTaskRows);
  for (const task of implicitPlusOneTaskRows) {
    boardMetrics.plusOne.volumeTotal += money(task.loan.amount) || 0;
    boardMetrics.plusOne.revenueTotal += projectedRevenueFromJson(task.submissionData) || 0;
  }
  const trend = buildTrendBuckets(trendStart, trendEnd, trendGranularity);
  for (const task of trendTaskRows) {
    const milestone = taskKindToMilestone(task.kind);
    if (milestone) incrementTrend(trend, task.createdAt, milestone);
  }
  for (const funding of trendFundingRows) {
    incrementTrend(trend, funding.paidAt || funding.submittedAt, 'fundings');
  }

  const teamMap = new Map<string, PipelineTeamRow>();
  for (const officer of loanOfficers) {
    teamMap.set(officer.id, {
      loanOfficerId: officer.id,
      loanOfficerName: officer.name,
      plusOne: 0,
      disclosures: 0,
      pendingStp: 0,
      processing: 0,
      fundings: 0,
      pullThroughRate: null,
    });
  }

  if (canViewAll) {
    for (const task of comparisonTasks) {
      const milestone = taskKindToMilestone(task.kind);
      if (!milestone) continue;
      for (const officerId of uniqueLoanOfficerIds(task.loan)) {
        const row = teamMap.get(officerId);
        if (row) row[milestone] += 1;
      }
    }
    for (const funding of comparisonFundings) {
      const officerIds = funding.loan
        ? uniqueLoanOfficerIds(funding.loan)
        : [funding.loanOfficerId];
      for (const officerId of officerIds) {
        const row = teamMap.get(officerId);
        if (row) row.fundings += 1;
      }
    }
    for (const task of implicitPlusOneTaskRows) {
      for (const officerId of uniqueLoanOfficerIds(task.loan)) {
        const row = teamMap.get(officerId);
        if (row) row.plusOne += 1;
      }
    }
    for (const task of pendingStpTaskRows) {
      for (const officerId of uniqueLoanOfficerIds(task.loan)) {
        const row = teamMap.get(officerId);
        if (row) row.pendingStp += 1;
      }
    }
  } else {
    const row = teamMap.get(actor.userId);
    if (row) {
      row.plusOne = totals.plusOne;
      row.disclosures = disclosures;
      row.pendingStp = pendingStp;
      row.processing = processing;
      row.fundings = fundings;
    }
  }

  const teamRows = Array.from(teamMap.values())
    .map((row) => ({
      ...row,
      pullThroughRate: percent(row.fundings, row.plusOne),
    }))
    .filter((row) => row.plusOne + row.disclosures + row.pendingStp + row.processing + row.fundings > 0)
    .sort((a, b) => b.fundings - a.fundings || b.plusOne - a.plusOne || a.loanOfficerName.localeCompare(b.loanOfficerName));

  const reportLoanIds = Array.from(
    new Set([
      ...taskRows.map((task) => task.loan.id),
      ...pendingStpTaskRows.map((task) => task.loan.id),
    ]),
  );
  const progressionTasks = reportLoanIds.length
    ? await prisma.task.findMany({
        where: {
          loanId: { in: reportLoanIds },
          kind: {
            in: [
              TaskKind.SUBMIT_PLUS_ONE,
              TaskKind.SUBMIT_DISCLOSURES,
              ...PROCESSING_KINDS,
            ],
          },
        },
        select: {
          loanId: true,
          kind: true,
          status: true,
          completedAt: true,
        },
      })
    : [];
  const shortcutSettings = actor.role === UserRole.LOAN_OFFICER
    ? await prisma.user.findUnique({
        where: { id: actor.userId },
        select: {
          loDisclosureSubmissionEnabled: true,
          loQcSubmissionEnabled: true,
        },
      })
    : { loDisclosureSubmissionEnabled: true, loQcSubmissionEnabled: true };
  const progressionTasksByLoan = new Map<
    string,
    typeof progressionTasks
  >();
  for (const task of progressionTasks) {
    const current = progressionTasksByLoan.get(task.loanId) || [];
    current.push(task);
    progressionTasksByLoan.set(task.loanId, current);
  }
  const canCreateSubmissionShortcuts =
    actor.role === UserRole.LOAN_OFFICER ||
    actor.role === UserRole.LOA ||
    actor.role === UserRole.MANAGER ||
    isAdmin(actor.role);
  const availableSubmissions = (
    loanId: string | null,
    milestone: PipelineMilestoneKey,
  ) => {
    const eligibility = derivePipelineSubmissionShortcuts(
      milestone,
      loanId ? progressionTasksByLoan.get(loanId) || [] : [],
      canCreateSubmissionShortcuts,
    );
    return {
      disclosures:
        eligibility.disclosures &&
        Boolean(shortcutSettings?.loDisclosureSubmissionEnabled),
      processing:
        eligibility.processing && Boolean(shortcutSettings?.loQcSubmissionEnabled),
    };
  };

  const recentTaskRows: PipelineMilestoneRow[] = taskRows.slice(0, 24).flatMap((task) => {
    const milestone = taskKindToMilestone(task.kind);
    if (!milestone) return [];
    return [
      {
        id: task.id,
        loanId: task.loan.id,
        milestone,
        milestoneLabel: MILESTONE_LABELS[milestone],
        borrowerName: task.loan.borrowerName,
        loanNumber: task.loan.loanNumber,
        loanOfficerName: task.loan.loanOfficer.name,
        sharedLoanOfficerNames: sharedLoanOfficerNames(task.loan),
        amount: money(task.loan.amount),
        revenue: projectedRevenueFromJson(task.submissionData),
        leadSource: leadSourceFromJson(task.submissionData),
        lender: lenderFromJson(task.submissionData),
        status: task.status,
        occurredAt: task.createdAt.toISOString(),
        updateSignal: taskUpdateSignal(task),
        availableSubmissions: availableSubmissions(task.loan.id, milestone),
        fileDetails: {
          loan: loanFileDetails(task.loan, task.submissionData),
          task: {
            title: task.title,
            queueStage: taskQueueStage(task),
            submittedFields: submittedFieldsFromJson(task.submissionData),
            notes: parseTaskNotesFromJson(task.submissionData),
            checklistItems: checklistItemsFromJson(task.submissionData),
          },
          payroll: null,
        },
      },
    ];
  });

  function fundingLeadSource(funding: (typeof fundingRows)[number]) {
    if (!canViewPreProcessing) return null;
    // Payroll forms repeat the enum in detail. Imported loans can have a more specific vendor label.
    const detail = funding.leadSourceDetail?.trim();
    if (detail && detail !== funding.leadSource) return canonicalLeadSourceLabel(detail);
    return funding.leadSource ? payrollLeadSourceLabel(funding.leadSource) : null;
  }

  const recentFundingRows: PipelineMilestoneRow[] = fundingRows.slice(0, 12).map((funding) => ({
    id: funding.id,
    loanId: funding.loanId,
    milestone: 'fundings',
    milestoneLabel: MILESTONE_LABELS.fundings,
    borrowerName: funding.borrowerName,
    loanNumber: funding.loanNumber,
    loanOfficerName: funding.loanOfficer.name,
    sharedLoanOfficerNames: funding.loan
      ? sharedLoanOfficerNames(funding.loan)
      : [funding.loanOfficer.name],
    amount: money(funding.expectedRevenue),
    revenue: money(funding.expectedRevenue),
    leadSource: fundingLeadSource(funding),
    lender: funding.lender,
    status: funding.status,
    occurredAt: (funding.paidAt || funding.submittedAt).toISOString(),
    updateSignal: fundingUpdateSignal(funding.status),
    availableSubmissions: availableSubmissions(funding.loanId, 'fundings'),
    fileDetails: {
      loan: loanFileDetails(funding.loan ?? {}, funding.mismoDetails),
      task: null,
      payroll: {
        loanType: funding.loanType,
        lender: funding.lender,
        loanChannel: funding.loanChannel,
        processingType: funding.processingType,
        expectedRevenue: money(funding.expectedRevenue),
        submittedAt: funding.submittedAt.toISOString(),
        paidAt: funding.paidAt ? funding.paidAt.toISOString() : null,
      },
    },
  }));

  const recentRows = [...recentTaskRows, ...recentFundingRows]
    .sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime())
    .slice(0, 24);
  const allTaskRows: PipelineMilestoneRow[] = taskRows.flatMap((task) => {
    const milestone = taskKindToMilestone(task.kind);
    if (!milestone) return [];
    return [
      {
        id: task.id,
        loanId: task.loan.id,
        milestone,
        milestoneLabel: MILESTONE_LABELS[milestone],
        borrowerName: task.loan.borrowerName,
        loanNumber: task.loan.loanNumber,
        loanOfficerName: task.loan.loanOfficer.name,
        sharedLoanOfficerNames: sharedLoanOfficerNames(task.loan),
        amount: money(task.loan.amount),
        revenue: projectedRevenueFromJson(task.submissionData),
        leadSource: leadSourceFromJson(task.submissionData),
        lender: lenderFromJson(task.submissionData),
        status: task.status,
        occurredAt: task.createdAt.toISOString(),
        updateSignal: taskUpdateSignal(task),
        availableSubmissions: availableSubmissions(task.loan.id, milestone),
        fileDetails: {
          loan: loanFileDetails(task.loan, task.submissionData),
          task: {
            title: task.title,
            queueStage: taskQueueStage(task),
            submittedFields: submittedFieldsFromJson(task.submissionData),
            notes: parseTaskNotesFromJson(task.submissionData),
            checklistItems: checklistItemsFromJson(task.submissionData),
          },
          payroll: null,
        },
      },
    ];
  });
  const implicitPlusOneRows: PipelineMilestoneRow[] = implicitPlusOneTaskRows.map((task) => ({
    id: task.id,
    loanId: task.loan.id,
    milestone: 'plusOne',
    milestoneLabel: MILESTONE_LABELS.plusOne,
    borrowerName: task.loan.borrowerName,
    loanNumber: task.loan.loanNumber,
    loanOfficerName: task.loan.loanOfficer.name,
    sharedLoanOfficerNames: sharedLoanOfficerNames(task.loan),
    amount: money(task.loan.amount),
    revenue: projectedRevenueFromJson(task.submissionData),
    leadSource: leadSourceFromJson(task.submissionData),
    lender: lenderFromJson(task.submissionData),
    status: task.status,
    occurredAt: task.createdAt.toISOString(),
    updateSignal: taskUpdateSignal(task),
    availableSubmissions: availableSubmissions(task.loan.id, 'plusOne'),
    fileDetails: {
      loan: loanFileDetails(task.loan, task.submissionData),
      task: {
        title: task.title,
        queueStage: taskQueueStage(task),
        submittedFields: submittedFieldsFromJson(task.submissionData),
        notes: parseTaskNotesFromJson(task.submissionData),
        checklistItems: checklistItemsFromJson(task.submissionData),
      },
      payroll: null,
    },
  }));
  const pendingStpRows: PipelineMilestoneRow[] = pendingStpTaskRows.map((task) => ({
    id: task.id,
    loanId: task.loan.id,
    milestone: 'pendingStp',
    milestoneLabel: MILESTONE_LABELS.pendingStp,
    borrowerName: task.loan.borrowerName,
    loanNumber: task.loan.loanNumber,
    loanOfficerName: task.loan.loanOfficer.name,
    sharedLoanOfficerNames: sharedLoanOfficerNames(task.loan),
    amount: money(task.loan.amount),
    revenue: projectedRevenueFromJson(task.submissionData),
    leadSource: leadSourceFromJson(task.submissionData),
    lender: lenderFromJson(task.submissionData),
    status: task.status,
    occurredAt: task.createdAt.toISOString(),
    updateSignal: taskUpdateSignal(task),
    availableSubmissions: availableSubmissions(task.loan.id, 'pendingStp'),
    fileDetails: {
      loan: loanFileDetails(task.loan, task.submissionData),
      task: {
        title: task.title,
        queueStage: taskQueueStage(task),
        submittedFields: submittedFieldsFromJson(task.submissionData),
        notes: parseTaskNotesFromJson(task.submissionData),
        checklistItems: checklistItemsFromJson(task.submissionData),
      },
      payroll: null,
    },
  }));
  const allFundingRows: PipelineMilestoneRow[] = fundingRows.map((funding) => ({
    id: funding.id,
    loanId: funding.loanId,
    milestone: 'fundings',
    milestoneLabel: MILESTONE_LABELS.fundings,
    borrowerName: funding.borrowerName,
    loanNumber: funding.loanNumber,
    loanOfficerName: funding.loanOfficer.name,
    sharedLoanOfficerNames: funding.loan
      ? sharedLoanOfficerNames(funding.loan)
      : [funding.loanOfficer.name],
    amount: money(funding.expectedRevenue),
    revenue: money(funding.expectedRevenue),
    ...(canViewPreProcessing && { principalAmount: money(funding.loan?.amount) }),
    leadSource: fundingLeadSource(funding),
    lender: funding.lender,
    status: funding.status,
    occurredAt: (funding.paidAt || funding.submittedAt).toISOString(),
    updateSignal: fundingUpdateSignal(funding.status),
    availableSubmissions: availableSubmissions(funding.loanId, 'fundings'),
    fileDetails: {
      loan: loanFileDetails(funding.loan ?? {}, funding.mismoDetails),
      task: null,
      payroll: {
        loanType: funding.loanType,
        lender: funding.lender,
        loanChannel: funding.loanChannel,
        processingType: funding.processingType,
        expectedRevenue: money(funding.expectedRevenue),
        submittedAt: funding.submittedAt.toISOString(),
        paidAt: funding.paidAt ? funding.paidAt.toISOString() : null,
      },
    },
  }));
  const bucketRows = {
    plusOne: [...allTaskRows.filter((row) => row.milestone === 'plusOne'), ...implicitPlusOneRows]
      .sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime())
      .slice(0, 100),
    disclosures: allTaskRows.filter((row) => row.milestone === 'disclosures').slice(0, 100),
    pendingStp: pendingStpRows,
    processing: allTaskRows.filter((row) => row.milestone === 'processing').slice(0, 100),
    fundings: allFundingRows.slice(0, 100),
  };
  const allPipelineRows = [...allTaskRows, ...implicitPlusOneRows, ...pendingStpRows, ...allFundingRows];
  // Summarize the scoped milestones before the per-column display limits.
  const asOf = new Date();
  const preProcessing = canViewPreProcessing ? {
    summary: summarizePreProcessing(allPipelineRows, asOf),
    asOf: asOf.toISOString(),
    partial: plusOne + disclosures + processing > taskRows.length || fundings > fundingRows.length,
  } : undefined;

  return {
    ...(preProcessing && { preProcessing }),
    filters: {
      preset,
      startDate: start.toISOString(),
      endDate: end.toISOString(),
      loanOfficerId: selectedLoanOfficerId,
      trendPreset,
      trendStartDate: trendStart.toISOString(),
      trendEndDate: trendEnd.toISOString(),
    },
    canViewAll,
    loanOfficers,
    summary: createSummary(totals),
    totals,
    pullThroughRate: percent(fundings, plusOne),
    boardMetrics,
    trend,
    teamRows,
    lenderRows: buildPipelineGroupRows(allPipelineRows, 'lender'),
    leadSourceRows: buildPipelineGroupRows(allPipelineRows, 'leadSource'),
    recentRows,
    bucketRows,
  };
}
