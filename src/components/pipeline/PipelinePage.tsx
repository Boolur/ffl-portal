'use client';

import React, { useDeferredValue, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  CircleDollarSign,
  ClipboardCheck,
  Edit3,
  FileText,
  Home,
  Loader2,
  Mail,
  MessageSquare,
  Phone,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import {
  actionPendingStpLoan,
  type PendingStpActionInput,
} from '@/app/actions/leaderboardActions';
import {
  getPipelineReport,
  type PipelineMilestoneKey,
  type PipelineMilestoneRow,
  type PipelineReport,
  type PipelineReportFilters,
  type PipelineRangePreset,
} from '@/app/actions/pipelineReportingActions';
import { getSubmissionPrefillContext } from '@/app/actions/taskActions';
import { NewTaskModal } from '@/components/loanOfficer/NewTaskModal';
import { PortalLoadingState } from '@/components/layout/PortalLoadingState';
import { publishPortalUpdates, subscribePortalUpdates } from '@/lib/portalLiveUpdates';
import { pipelineWorkspaceCacheRevision } from '@/lib/pipelineWorkspaceCache';
import type { UserRole } from '@prisma/client';
import { PreProcessingPilotHeader } from './PipelinePilotHeader';
import board from './PipelineBoardPilot.module.css';

type Props = {
  pilotDesign?: boolean;
  pilotRole?: UserRole;
  active?: boolean;
  initialReport: PipelineReport;
  submissionConfig: {
    disclosureEnabled: boolean;
    qcEnabled: boolean;
    loanOfficerOptions: Array<{ id: string; name: string }>;
  } | null;
};

type PipelineBoardView = 'pipeline' | 'lenders' | 'leadSources';

type PipelineChecklistStatus =
  | 'GREEN_CHECK'
  | 'RED_X'
  | 'YELLOW'
  | 'ORDERED'
  | 'MISSING_ITEMS'
  | 'COMPLETED'
  | 'NOT_REQUIRED';

const PRESETS: Array<{ value: PipelineRangePreset; label: string }> = [
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'previousMonth', label: 'Previous Month' },
  { value: 'ytd', label: 'YTD' },
  { value: 'allTime', label: 'All Time' },
  { value: 'custom', label: 'Date Range' },
];

const BUCKETS: Array<{ key: PipelineMilestoneKey; title: string; helper: string }> = [
  { key: 'plusOne', title: '+1s', helper: 'Submitted +1 loans' },
  { key: 'disclosures', title: 'Disclosures', helper: 'Submitted disclosures' },
  { key: 'pendingStp', title: 'Pending STP', helper: 'Awaiting Processing/QC' },
  { key: 'processing', title: 'Processing/QC', helper: 'Processing and legacy QC' },
  { key: 'fundings', title: 'Funded', helper: 'Paid payroll requests' },
];

const MILESTONE_TONES: Record<PipelineMilestoneKey, string> = {
  plusOne: 'border-emerald-300 bg-emerald-100 text-emerald-800',
  disclosures: 'border-blue-300 bg-blue-100 text-blue-800',
  pendingStp: 'border-[#2DE2E6]/60 bg-[#2DE2E6]/15 text-slate-900',
  processing: 'border-purple-300 bg-purple-100 text-purple-800',
  fundings: 'border-amber-300 bg-amber-100 text-amber-800',
};

const MILESTONE_SURFACES: Record<PipelineMilestoneKey, {
  column: string;
  headerIcon: string;
  card: string;
  accent: string;
  glow: string;
}> = {
  plusOne: {
    column: 'border-emerald-100 bg-white',
    headerIcon: 'bg-emerald-100 text-emerald-700 ring-emerald-200',
    card: 'border-emerald-100 bg-white hover:border-emerald-300 hover:bg-emerald-50/40',
    accent: 'bg-emerald-400',
    glow: 'bg-emerald-100',
  },
  disclosures: {
    column: 'border-blue-100 bg-white',
    headerIcon: 'bg-blue-100 text-blue-700 ring-blue-200',
    card: 'border-blue-100 bg-white hover:border-blue-300 hover:bg-blue-50/40',
    accent: 'bg-blue-400',
    glow: 'bg-blue-100',
  },
  pendingStp: {
    column: 'border-[#2DE2E6]/30 bg-white',
    headerIcon: 'bg-[#2DE2E6]/20 text-cyan-700 ring-[#2DE2E6]/40',
    card: 'border-[#2DE2E6]/30 bg-white hover:border-[#2DE2E6] hover:bg-[#2DE2E6]/10',
    accent: 'bg-[#2DE2E6]',
    glow: 'bg-[#2DE2E6]/20',
  },
  processing: {
    column: 'border-purple-100 bg-white',
    headerIcon: 'bg-purple-100 text-purple-700 ring-purple-200',
    card: 'border-purple-100 bg-white hover:border-purple-300 hover:bg-purple-50/40',
    accent: 'bg-purple-400',
    glow: 'bg-purple-100',
  },
  fundings: {
    column: 'border-amber-100 bg-white',
    headerIcon: 'bg-amber-100 text-amber-700 ring-amber-200',
    card: 'border-amber-100 bg-white hover:border-amber-300 hover:bg-amber-50/40',
    accent: 'bg-amber-400',
    glow: 'bg-amber-100',
  },
};

const BOARD_METRIC_SURFACES: Record<PipelineMilestoneKey, {
  border: string;
  panel: string;
  icon: string;
  label: string;
  value: string;
}> = {
  plusOne: {
    border: 'border-emerald-100',
    panel: 'from-emerald-50/90 via-white to-white',
    icon: 'bg-emerald-100 text-emerald-700 ring-emerald-200',
    label: 'text-emerald-700',
    value: 'text-emerald-950',
  },
  disclosures: {
    border: 'border-blue-100',
    panel: 'from-blue-50/90 via-white to-white',
    icon: 'bg-blue-100 text-blue-700 ring-blue-200',
    label: 'text-blue-700',
    value: 'text-blue-950',
  },
  pendingStp: {
    border: 'border-[#2DE2E6]/30',
    panel: 'from-[#2DE2E6]/15 via-white to-white',
    icon: 'bg-[#2DE2E6]/20 text-cyan-700 ring-[#2DE2E6]/40',
    label: 'text-cyan-700',
    value: 'text-slate-950',
  },
  processing: {
    border: 'border-purple-100',
    panel: 'from-purple-50/90 via-white to-white',
    icon: 'bg-purple-100 text-purple-700 ring-purple-200',
    label: 'text-purple-700',
    value: 'text-purple-950',
  },
  fundings: {
    border: 'border-amber-100',
    panel: 'from-amber-50/90 via-white to-white',
    icon: 'bg-amber-100 text-amber-700 ring-amber-200',
    label: 'text-amber-700',
    value: 'text-amber-950',
  },
};

const REVIEWED_UPDATES_STORAGE_KEY = 'ffl:pipeline-reviewed-updates';
const PORTAL_TIME_ZONE = 'America/Los_Angeles';

const BOARD_VIEW_OPTIONS: Array<{ value: PipelineBoardView; label: string }> = [
  { value: 'pipeline', label: 'Pipeline Board' },
  { value: 'lenders', label: 'Lender Board' },
  { value: 'leadSources', label: 'Lead Source Board' },
];

const LEAD_SOURCE_GROUP_LABELS = ['Lead Buy'];

function formatNumber(value: number) {
  return new Intl.NumberFormat('en-US').format(value);
}

function formatCurrency(value: number | null) {
  if (value === null) return 'N/A';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(value);
}

function dateInputValue(value: string) {
  return value.slice(0, 10);
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: PORTAL_TIME_ZONE,
  }).format(new Date(value));
}

function formatDateTime(value: string | null) {
  if (!value) return 'N/A';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: PORTAL_TIME_ZONE,
  }).format(new Date(value));
}

function formatStatus(value: string | null) {
  if (!value) return 'N/A';
  return value.replace(/_/g, ' ');
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('') || 'CL';
}

function cx(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(' ');
}

function normalizeGroupKey(value: string) {
  return value.trim().toLowerCase();
}

function parseLeadSourceGroup(label: string) {
  const trimmed = label.trim() || 'Unknown Lead Source';
  const lower = trimmed.toLowerCase();
  for (const group of LEAD_SOURCE_GROUP_LABELS) {
    const groupLower = group.toLowerCase();
    if (lower === groupLower) return { group, child: null };
    const separators = [' - ', ' – ', ' — ', ': ', ' / ', ' | '];
    for (const separator of separators) {
      const prefix = `${groupLower}${separator}`;
      if (lower.startsWith(prefix)) {
        const child = trimmed.slice(group.length + separator.length).trim();
        return { group, child: child || trimmed };
      }
    }
  }
  return { group: trimmed, child: null };
}

function updateSignalClassName(tone: NonNullable<PipelineMilestoneRow['updateSignal']>['tone']) {
  if (tone === 'danger') return 'border-rose-200 bg-rose-50 text-rose-700';
  if (tone === 'success') return 'border-emerald-200 bg-emerald-50 text-emerald-700';
  if (tone === 'info') return 'border-blue-200 bg-blue-50 text-blue-700';
  return 'border-slate-200 bg-slate-50 text-slate-600';
}

function checklistStatusClassName(status: PipelineChecklistStatus) {
  if (status === 'RED_X' || status === 'MISSING_ITEMS') return 'border-rose-200 bg-rose-50 text-rose-700';
  if (status === 'YELLOW' || status === 'ORDERED') return 'border-amber-200 bg-amber-50 text-amber-700';
  if (status === 'GREEN_CHECK' || status === 'COMPLETED') return 'border-emerald-200 bg-emerald-50 text-emerald-700';
  return 'border-slate-200 bg-slate-50 text-slate-600';
}

function updateSignalKey(row: PipelineMilestoneRow) {
  if (!row.updateSignal) return null;
  return `${row.milestone}:${row.id}:${row.status}:${row.updateSignal.label}`;
}

function visibleUpdateSignal(row: PipelineMilestoneRow, reviewedUpdates: Set<string>) {
  if (!row.updateSignal) return null;
  if (row.milestone === 'plusOne') return null;
  const key = updateSignalKey(row);
  if (key && reviewedUpdates.has(key)) return null;
  return row.updateSignal;
}

function pipelineSearchText(row: PipelineMilestoneRow) {
  const values = [
    row.borrowerName,
    row.loanNumber,
    row.loanOfficerName,
    ...row.sharedLoanOfficerNames,
    row.milestoneLabel,
    row.leadSource,
    row.lender,
    row.status,
    row.fileDetails.loan.borrowerPhone,
    row.fileDetails.loan.borrowerEmail,
    row.fileDetails.loan.program,
    row.fileDetails.loan.propertyAddress,
    row.fileDetails.loan.stage,
    row.fileDetails.task?.title,
    row.fileDetails.task?.queueStage?.label,
    row.fileDetails.task?.queueStage?.description,
    row.fileDetails.payroll?.lender,
    row.fileDetails.payroll?.loanType,
  ];

  return values
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join(' ')
    .toLowerCase();
}

function loadReviewedUpdates() {
  try {
    const raw = window.localStorage.getItem(REVIEWED_UPDATES_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : []);
  } catch {
    return new Set<string>();
  }
}

export function PipelinePage({ initialReport, submissionConfig, active = true, pilotDesign = false, pilotRole = 'LOAN_OFFICER' }: Props) {
  const router = useRouter();
  const [report, setReport] = useState(initialReport);
  const [boardView, setBoardView] = useState<PipelineBoardView>('pipeline');
  const [preset, setPreset] = useState<PipelineRangePreset>(initialReport.filters.preset);
  const [startDate, setStartDate] = useState(dateInputValue(initialReport.filters.startDate));
  const [endDate, setEndDate] = useState(dateInputValue(initialReport.filters.endDate));
  const [loanOfficerId, setLoanOfficerId] = useState<string>(initialReport.filters.loanOfficerId);
  const [selectedCard, setSelectedCard] = useState<PipelineMilestoneRow | null>(null);
  const [actioningRow, setActioningRow] = useState<PipelineMilestoneRow | null>(null);
  const [shortcutPrefill, setShortcutPrefill] = useState<{
    loanId: string;
    target: 'DISCLOSURES' | 'QC';
    data: Record<string, unknown>;
  } | null>(null);
  const [shortcutLoading, setShortcutLoading] = useState<string | null>(null);
  const [shortcutError, setShortcutError] = useState<string | null>(null);
  const [reviewedUpdates, setReviewedUpdates] = useState<Set<string>>(() => new Set());
  const [pipelineSearch, setPipelineSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const pendingLiveRefresh = useRef(false);
  const flushLiveRefresh = useRef<() => void>(() => {});
  const reportRevision = useRef(0);
  const reportRequestRunning = useRef(false);
  const lastReportLoadedAt = useRef(Date.now());
  const lastCacheRevision = useRef(pipelineWorkspaceCacheRevision());
  const reportEditing = useRef<() => boolean>(() => true);
  reportEditing.current = () => !active || document.visibilityState !== 'visible' || Boolean(selectedCard || actioningRow || shortcutPrefill || shortcutLoading) || Boolean(document.activeElement?.matches('input, textarea, select, [contenteditable="true"]'));
  useEffect(() => {
    const unsubscribe = subscribePortalUpdates('pipeline', () => { pendingLiveRefresh.current = true; flushLiveRefresh.current(); });
    const afterBlur = () => window.setTimeout(() => flushLiveRefresh.current(), 0);
    const afterVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastReportLoadedAt.current >= 60_000) pendingLiveRefresh.current = true;
      flushLiveRefresh.current();
    };
    document.addEventListener('focusout', afterBlur);
    document.addEventListener('visibilitychange', afterVisibility);
    window.addEventListener('focus', afterVisibility);
    return () => {
      unsubscribe();
      document.removeEventListener('focusout', afterBlur);
      document.removeEventListener('visibilitychange', afterVisibility);
      window.removeEventListener('focus', afterVisibility);
    };
  }, []);
  useEffect(() => {
    if (Date.now() - lastReportLoadedAt.current >= 60_000 || lastCacheRevision.current !== pipelineWorkspaceCacheRevision()) pendingLiveRefresh.current = true;
    lastCacheRevision.current = pipelineWorkspaceCacheRevision();
    flushLiveRefresh.current();
  }, [active, isPending, selectedCard, actioningRow, shortcutPrefill, shortcutLoading]);
  const deferredPipelineSearch = useDeferredValue(pipelineSearch.trim().toLowerCase());
  const isPipelineSearchPending =
    pipelineSearch.trim().toLowerCase() !== deferredPipelineSearch;
  const filteredBucketRows = useMemo(() => {
    if (!deferredPipelineSearch) return report.bucketRows;
    return BUCKETS.reduce((acc, bucket) => {
      acc[bucket.key] = (report.bucketRows[bucket.key] || []).filter((row) =>
        pipelineSearchText(row).includes(deferredPipelineSearch)
      );
      return acc;
    }, {} as PipelineReport['bucketRows']);
  }, [deferredPipelineSearch, report.bucketRows]);
  const filteredPipelineClientCount = useMemo(
    () => BUCKETS.reduce((total, bucket) => total + (filteredBucketRows[bucket.key] || []).length, 0),
    [filteredBucketRows]
  );

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setReviewedUpdates(loadReviewedUpdates());
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, []);

  const markUpdateReviewed = (row: PipelineMilestoneRow) => {
    const key = updateSignalKey(row);
    if (!key) return;
    setReviewedUpdates((current) => {
      const next = new Set(current);
      next.add(key);
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(REVIEWED_UPDATES_STORAGE_KEY, JSON.stringify(Array.from(next)));
      }
      return next;
    });
  };

  const reviewUpdate = (row: PipelineMilestoneRow) => {
    markUpdateReviewed(row);
    if (row.fileDetails.payroll) {
      router.push(`/payroll?requestId=${encodeURIComponent(row.id)}`);
      return;
    }
    if (!row.fileDetails.task) return;
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem('ffl:tasks-sync-pending', '1');
      window.sessionStorage.setItem('ffl:tasks-sync-pending-at', String(Date.now()));
    }
    router.push(`/tasks?taskId=${encodeURIComponent(row.id)}`);
  };

  async function handlePendingStpAction(input: PendingStpActionInput) {
    const result = await actionPendingStpLoan(input);
    if (result.success) {
      publishPortalUpdates(['pipeline', 'overview', 'tasks']);
      setActioningRow(null);
      setSelectedCard(null);
      loadReport();
    }
    return result;
  }

  const openBorrowerDetails = (row: PipelineMilestoneRow) => {
    markUpdateReviewed(row);
    setShortcutError(null);
    setSelectedCard(row);
  };

  const openSubmissionShortcut = async (
    row: PipelineMilestoneRow,
    target: 'DISCLOSURES' | 'QC',
  ) => {
    const showFailure = pilotDesign ? setShortcutError : setError;
    if (!row.loanId) {
      showFailure('This pipeline record is not linked to a loan.');
      return;
    }
    setShortcutLoading(`${row.id}:${target}`);
    showFailure(null);
    const request = getSubmissionPrefillContext({ loanId: row.loanId, target });
    const result = pilotDesign
      ? await request.catch(() => ({ success: false as const, error: 'Could not open the submission. Please try again.' }))
      : await request;
    setShortcutLoading(null);
    if (!result.success) {
      showFailure(result.error);
      return;
    }
    setSelectedCard(null);
    setShortcutPrefill({
      loanId: result.context.loanId,
      target: result.context.target,
      data: result.context.prefill,
    });
  };

  const loadReport = (nextFilters?: Partial<PipelineReportFilters>, background = false) => {
    const revision = ++reportRevision.current;
    reportRequestRunning.current = true;
    const filters: PipelineReportFilters = {
      preset,
      startDate,
      endDate,
      loanOfficerId,
      ...nextFilters,
    };

    startTransition(async () => {
      setError(null);
      try {
        const nextReport = await getPipelineReport(filters);
        if (revision !== reportRevision.current) return;
        if (background && reportEditing.current()) { pendingLiveRefresh.current = true; return; }
        lastReportLoadedAt.current = Date.now();
        lastCacheRevision.current = pipelineWorkspaceCacheRevision();
        setReport(nextReport);
        setPreset(nextReport.filters.preset);
        setStartDate(dateInputValue(nextReport.filters.startDate));
        setEndDate(dateInputValue(nextReport.filters.endDate));
        setLoanOfficerId(nextReport.filters.loanOfficerId);
        if (!background) setSelectedCard(null);
      } catch (err) {
        console.error(err);
        if (revision === reportRevision.current) setError('Unable to load Pipeline metrics. Please try again.');
      } finally {
        if (revision === reportRevision.current) reportRequestRunning.current = false;
      }
    });
  };

  flushLiveRefresh.current = () => {
    if (!pendingLiveRefresh.current || reportRequestRunning.current || reportEditing.current()) return;
    pendingLiveRefresh.current = false;
    loadReport(undefined, true);
  };

  const handlePresetChange = (nextPreset: PipelineRangePreset) => {
    setPreset(nextPreset);
    if (nextPreset !== 'custom') {
      loadReport({ preset: nextPreset });
    }
  };

  const clientSearch = (
    <div className="mb-5 w-full rounded-2xl border border-slate-200/80 bg-white p-3 shadow-sm sm:w-fit">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <label className="relative w-full sm:w-[420px]">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            value={pipelineSearch}
            onChange={(event) => setPipelineSearch(event.target.value)}
            placeholder="Search clients, loan numbers, lenders..."
            className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-8 pr-3 text-xs font-medium text-slate-700 focus:border-blue-400 focus:outline-none focus:ring-1 focus:ring-blue-300"
            aria-label="Search pipeline clients"
          />
        </label>
        <div className="flex items-center justify-between gap-3 text-xs font-semibold text-slate-500 sm:justify-end">
          {isPipelineSearchPending ? (
            <PortalLoadingState variant="navigation" label="Filtering clients" />
          ) : pipelineSearch.trim() ? (
            <span>{formatNumber(filteredPipelineClientCount)} matching {pilotDesign ? 'card' : 'client'}{filteredPipelineClientCount === 1 ? '' : 's'}</span>
          ) : (
            <span>{formatNumber(filteredPipelineClientCount)} visible {pilotDesign ? 'card' : 'client'}{filteredPipelineClientCount === 1 ? '' : 's'}</span>
          )}
          {pipelineSearch.trim() && (
            <button
              type="button"
              onClick={() => setPipelineSearch('')}
              className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Clear
            </button>
          )}
        </div>
      </div>
    </div>
  );
  return (
    <div data-pipeline-board={pilotDesign ? 'pilot' : undefined} className={pilotDesign ? board.page : 'w-full space-y-6'}>
      {pilotDesign && (
        <PreProcessingPilotHeader
          role={pilotRole}
          report={report}
          matches={boardView === 'pipeline' && deferredPipelineSearch ? filteredBucketRows : null}
          updating={isPending || (boardView === 'pipeline' && isPipelineSearchPending)}
          failed={Boolean(error)}
        />
      )}
      <div className={pilotDesign ? board.heading : 'app-page-header flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between'}>
        <div>
          {!pilotDesign && <h1 className="app-page-title">Pipeline</h1>}
          {pilotDesign ? (
            <span className={board.dates}><CalendarDays size={14} />{formatDate(report.filters.startDate)} – {formatDate(report.filters.endDate)}</span>
          ) : <p className="app-page-subtitle max-w-3xl">
            Track clients by active pipeline milestone. Shared loans appear for both assigned LOs, while edits continue to live on the same underlying loan/task record.
          </p>}
        </div>
        <div className="rounded-2xl border border-border bg-card p-3 shadow-sm">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <div className="flex flex-wrap gap-2">
              {PRESETS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => handlePresetChange(option.value)}
                  aria-pressed={pilotDesign ? preset === option.value : undefined}
                  className={cx(
                    'rounded-full px-3 py-1.5 text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30',
                    preset === option.value
                      ? 'bg-blue-100 text-blue-700 ring-1 ring-blue-200'
                      : 'text-muted-foreground hover:bg-secondary'
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
            {preset === 'custom' && (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="date"
                  value={startDate}
                  aria-label={pilotDesign ? 'Start date' : undefined}
                  onChange={(event) => setStartDate(event.target.value)}
                  className="h-9 rounded-lg border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
                <span className="text-xs font-semibold text-muted-foreground">to</span>
                <input
                  type="date"
                  value={endDate}
                  aria-label={pilotDesign ? 'End date' : undefined}
                  onChange={(event) => setEndDate(event.target.value)}
                  className="h-9 rounded-lg border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>
            )}
            {report.canViewAll && (
              <select
                value={loanOfficerId}
                aria-label={pilotDesign ? 'Filter by loan officer' : undefined}
                onChange={(event) => {
                  const nextLoanOfficerId = event.target.value;
                  setLoanOfficerId(nextLoanOfficerId);
                  loadReport({ loanOfficerId: nextLoanOfficerId });
                }}
                className="h-9 rounded-lg border border-input bg-background px-3 text-sm font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20"
              >
                <option value="all">All loan officers</option>
                {report.loanOfficers.map((officer) => (
                  <option key={officer.id} value={officer.id}>
                    {officer.name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={() => loadReport()}
              disabled={isPending}
              className="app-btn-primary"
            >
              {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              Apply
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
          {error}
        </div>
      )}

      {pilotDesign ? (
        <div className={board.toolbar}>
          <PipelineBoardViewSwitch view={boardView} onChange={setBoardView} pilotDesign />
          {boardView === 'pipeline' && clientSearch}
        </div>
      ) : <PipelineBoardViewSwitch view={boardView} onChange={setBoardView} />}

      <section
        className={pilotDesign && boardView === 'pipeline' ? board.content : 'relative rounded-[28px] border border-slate-200 bg-white p-5 shadow-sm shadow-slate-200/70'}
      >
        <div className={pilotDesign && boardView === 'pipeline' ? 'sr-only' : 'flex flex-col gap-3 px-1 pb-5 sm:flex-row sm:items-end sm:justify-between'}>
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-slate-950">
              {boardView === 'pipeline'
                ? 'Client Pipeline Board'
                : boardView === 'lenders'
                  ? 'Lender Board'
                  : 'Lead Source Board'}
            </h2>
            <p className="mt-1 text-sm font-medium text-slate-500">
              {formatDate(report.filters.startDate)} - {formatDate(report.filters.endDate)}.
              {boardView === 'pipeline'
                ? ' Click a client card to view details.'
                : ' Ranked by the same visible Pipeline activity in this date range.'}
            </p>
          </div>
          <span className="inline-flex items-center justify-center rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.08em] text-slate-600">
            {report.filters.loanOfficerId === 'all' ? 'Team pipeline' : 'My visible pipeline'}
          </span>
        </div>

        {boardView === 'pipeline' ? (
          <>
            {!pilotDesign && <div className="mb-5 grid gap-4 md:grid-cols-2 xl:grid-cols-5">
              <BoardMetricCard
                stage="plusOne"
                title="+1s"
                Icon={Home}
                count={report.totals.plusOne}
                primaryLabel="Volume"
                primaryValue={formatCurrency(report.boardMetrics.plusOne.volumeTotal)}
                secondaryLabel="Revenue"
                secondaryValue={formatCurrency(report.boardMetrics.plusOne.revenueTotal)}
              />
              <BoardMetricCard
                stage="disclosures"
                title="Disclosures"
                Icon={ClipboardCheck}
                count={report.totals.disclosures}
                primaryLabel="Volume"
                primaryValue={formatCurrency(report.boardMetrics.disclosures.volumeTotal)}
                secondaryLabel="Units"
                secondaryValue={formatNumber(report.boardMetrics.disclosures.units)}
              />
              <BoardMetricCard
                stage="pendingStp"
                title="Pending STP"
                Icon={FileText}
                count={report.totals.pendingStp}
                primaryLabel="Volume"
                primaryValue={formatCurrency(report.boardMetrics.pendingStp.volumeTotal)}
                secondaryLabel="Units"
                secondaryValue={formatNumber(report.boardMetrics.pendingStp.units)}
              />
              <BoardMetricCard
                stage="processing"
                title="Submitted to Processing"
                Icon={CheckCircle2}
                count={report.totals.processing}
                primaryLabel="Volume"
                primaryValue={formatCurrency(report.boardMetrics.processing.volumeTotal)}
                secondaryLabel="Revenue"
                secondaryValue={formatCurrency(report.boardMetrics.processing.revenueTotal)}
              />
              <BoardMetricCard
                stage="fundings"
                title="Fundings"
                Icon={CircleDollarSign}
                count={report.totals.fundings}
                primaryLabel="Volume"
                primaryValue={formatCurrency(report.boardMetrics.fundings.volumeTotal)}
                secondaryLabel="Revenue"
                secondaryValue={formatCurrency(report.boardMetrics.fundings.revenueTotal)}
              />
            </div>}

            {!pilotDesign && clientSearch}

            <div className={pilotDesign ? board.columns : 'grid gap-5 xl:grid-cols-5'}>
              {BUCKETS.map((bucket) => {
                const rows = filteredBucketRows[bucket.key] || [];
                const surface = MILESTONE_SURFACES[bucket.key];
                return (
                  <div key={bucket.key} data-stage={pilotDesign ? bucket.key : undefined}
                    className={pilotDesign ? board.column : cx('flex min-h-[360px] flex-col overflow-hidden rounded-[24px] border shadow-sm', surface.column)}>
                    {pilotDesign && <PilotBucketHeading stage={bucket.key} report={report} matches={deferredPipelineSearch ? rows.length : null} />}
                    <div className={pilotDesign ? board.clients : 'max-h-[560px] flex-1 space-y-3 overflow-y-auto p-4'}>
                      {rows.length === 0 ? (
                        <div className="flex min-h-[92px] items-center justify-center rounded-2xl border border-dashed border-white/80 bg-white/70 p-4 text-center text-sm font-medium text-slate-500 shadow-sm">
                          {deferredPipelineSearch
                            ? 'No clients match your current search.'
                            : 'No clients in this bucket for the selected range.'}
                        </div>
                      ) : (
                        rows.map((row) => (
                          <PipelineCard
                            key={`${row.milestone}-${row.id}`}
                            row={row}
                            pilotDesign={pilotDesign}
                            surface={surface}
                            signal={visibleUpdateSignal(row, reviewedUpdates)}
                            onSelect={openBorrowerDetails}
                          />
                        ))
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <PipelineGroupBoard
            rows={boardView === 'lenders' ? report.lenderRows : report.leadSourceRows}
            mode={boardView === 'lenders' ? 'lenders' : 'leadSources'}
            emptyLabel={boardView === 'lenders' ? 'No lender activity in this range yet.' : 'No lead source activity in this range yet.'}
          />
        )}
        {isPending && (
          <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex justify-center">
            <PortalLoadingState variant="navigation" label="Updating pipeline" />
          </div>
        )}
      </section>

      {!pilotDesign && (
        <section className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
          <div className="border-b border-border px-5 py-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-foreground">Recent Pipeline Activity</h2>
                <p className="text-sm text-muted-foreground">Newest submitted milestones and fundings.</p>
              </div>
              <span className="app-count-badge">{report.recentRows.length}</span>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="bg-secondary/70 text-[11px] uppercase tracking-[0.14em] text-muted-foreground">
                <tr>
                  <th className="px-5 py-3 font-bold">Milestone</th>
                  <th className="px-5 py-3 font-bold">Borrower</th>
                  <th className="px-5 py-3 font-bold">Loan</th>
                  <th className="px-5 py-3 font-bold">Assigned LOs</th>
                  <th className="px-5 py-3 font-bold">Amount</th>
                  <th className="px-5 py-3 font-bold">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {report.recentRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-10 text-center text-muted-foreground">
                      No pipeline activity in this range yet.
                    </td>
                  </tr>
                ) : (
                  report.recentRows.map((row) => (
                    <tr
                      key={`${row.milestone}-${row.id}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => openBorrowerDetails(row)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          openBorrowerDetails(row);
                        }
                      }}
                      className="cursor-pointer transition hover:bg-secondary/40 focus-visible:bg-secondary/50 focus-visible:outline-none"
                      aria-label={`Open details for ${row.borrowerName}`}
                    >
                      <td className="px-5 py-3">
                        <span className={cx('inline-flex rounded-full border px-2.5 py-1 text-xs font-bold', MILESTONE_TONES[row.milestone])}>
                          {row.milestoneLabel}
                        </span>
                      </td>
                      <td className="px-5 py-3 font-semibold text-foreground">{row.borrowerName}</td>
                      <td className="px-5 py-3 text-muted-foreground">{row.loanNumber}</td>
                      <td className="px-5 py-3 text-muted-foreground">
                        {row.sharedLoanOfficerNames.length > 0
                          ? row.sharedLoanOfficerNames.join(' / ')
                          : row.loanOfficerName}
                      </td>
                      <td className="px-5 py-3 text-muted-foreground">{formatCurrency(row.amount)}</td>
                      <td className="px-5 py-3 text-muted-foreground">{formatDate(row.occurredAt)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {pilotDesign ? (
        <p className={board.note}>Shared loans appear for both assigned loan officers. Changes affect the same loan or task.</p>
      ) : <div className="rounded-2xl border border-dashed border-border bg-card p-5 text-sm text-muted-foreground">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="flex items-start gap-3">
            <CalendarDays className="mt-0.5 h-5 w-5 text-muted-foreground" />
            <div className="space-y-1">
              <p>
                Disclosure, Processing, and legacy QC history is pulled from shared task records tied to each loan.
              </p>
              <p>
                Lead records are not part of this v1 dashboard. The future Leads-to-Pipeline workflow will let LOs deliberately assign selected leads into pipeline stages.
              </p>
            </div>
          </div>
          <div className="hidden items-center gap-2 text-xs font-bold uppercase tracking-[0.14em] text-muted-foreground md:flex">
            Leads
            <ArrowRight className="h-3.5 w-3.5" />
            Pipeline
          </div>
        </div>
      </div>}

      {/* Release the Pilot dialog's top layer while the Pending STP confirmation is open. */}
      {selectedCard && (!pilotDesign || !actioningRow) && (
        <ClientDetailsModal
          shortcutError={shortcutError}
          livePilot={pilotDesign}
          row={selectedCard}
          signal={visibleUpdateSignal(selectedCard, reviewedUpdates)}
          onReviewUpdate={() => reviewUpdate(selectedCard)}
          onActionPendingStp={() => setActioningRow(selectedCard)}
          shortcutLoading={shortcutLoading}
          onSubmissionShortcut={(target) =>
            void openSubmissionShortcut(selectedCard, target)
          }
          onClose={() => setSelectedCard(null)}
        />
      )}
      {actioningRow && (
        <PipelinePendingStpActionModal
          livePilot={pilotDesign}
          row={actioningRow}
          onSubmit={handlePendingStpAction}
          onClose={() => setActioningRow(null)}
        />
      )}
      <NewTaskModal
        livePipelineSubmission={pilotDesign}
        open={Boolean(shortcutPrefill)}
        onClose={() => setShortcutPrefill(null)}
        initialType={shortcutPrefill?.target || 'DISCLOSURES'}
        disclosureEnabled={submissionConfig?.disclosureEnabled ?? false}
        qcEnabled={submissionConfig?.qcEnabled ?? false}
        loanOfficerOptions={submissionConfig?.loanOfficerOptions || []}
        shortcutPrefill={
          shortcutPrefill
            ? {
                loanId: shortcutPrefill.loanId,
                target: shortcutPrefill.target,
                data: shortcutPrefill.data,
              }
            : null
        }
        onSubmissionSuccess={() => { publishPortalUpdates(['pipeline', 'overview', 'tasks']); pendingLiveRefresh.current = true; flushLiveRefresh.current(); }}
      />
    </div>
  );
}

const pilotMilestones = {
  plusOne: { label: '+1s', Icon: Home },
  disclosures: { label: 'Disclosures', Icon: ClipboardCheck },
  pendingStp: { label: 'Pending STP', Icon: FileText },
  processing: { label: 'Submitted to Processing', Icon: ShieldCheck },
  fundings: { label: 'Fundings', Icon: CircleDollarSign },
};

function PilotBucketHeading({ stage, report, matches }: {
  stage: PipelineMilestoneKey; report: PipelineReport; matches: number | null;
}) {
  const { label, Icon } = pilotMilestones[stage];
  const metrics = report.boardMetrics[stage];
  const count = report.totals[stage];
  const shown = report.bucketRows[stage].length;
  const volume = formatCurrency(metrics.volumeTotal);
  const revenue = 'revenueTotal' in metrics ? formatCurrency(metrics.revenueTotal) : null;
  const longAmounts = revenue !== null && volume.length + revenue.length > 20;
  return (
    <header className={board.bucketHeading} data-long-amounts={longAmounts || undefined}>
      <div>
        <span className={board.stageIcon} aria-hidden="true"><Icon size={20} strokeWidth={1.85} /></span>
        <h3>{label}</h3>
        <span className={board.unitCount} title={stage === 'pendingStp' ? 'All outstanding Pending STP loans' : 'Total in date range'}>
          <strong>{formatNumber(count)}</strong> {count === 1 ? 'Unit' : 'Units'}
        </span>
      </div>
      <dl>
        <div><dt>Volume</dt><dd>{volume}</dd></div>
        {revenue !== null && <div><dt>Revenue</dt><dd>{revenue}</dd></div>}
      </dl>
      {matches !== null
        ? <p>{formatNumber(matches)} {matches === 1 ? 'match' : 'matches'} in {formatNumber(shown)} shown</p>
        : shown < count && <p>Showing the latest {formatNumber(shown)}</p>}
    </header>
  );
}

function BoardMetricCard({
  stage,
  title,
  Icon,
  count,
  primaryLabel,
  primaryValue,
  secondaryLabel,
  secondaryValue,
}: {
  stage: PipelineMilestoneKey;
  title: string;
  Icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  count: number;
  primaryLabel: string;
  primaryValue: string;
  secondaryLabel: string;
  secondaryValue: string;
}) {
  const surface = BOARD_METRIC_SURFACES[stage];
  return (
    <div className={cx('relative overflow-hidden rounded-[20px] border bg-gradient-to-br px-4 py-3 shadow-sm', surface.border, surface.panel)}>
      <div className="absolute -right-8 -top-10 h-28 w-28 rounded-full bg-white/70 blur-2xl" />
      <span className={cx('absolute right-3 top-3 rounded-full border px-2.5 py-1 text-xs font-bold shadow-sm', MILESTONE_TONES[stage])}>
        {formatNumber(count)}
      </span>
      <div className="relative flex flex-col items-center text-center">
        <div className={cx('flex h-9 w-9 items-center justify-center rounded-xl ring-1 shadow-sm', surface.icon)}>
          <Icon className="h-4 w-4" aria-hidden />
        </div>
        <div className="mt-2 min-w-0">
          <p className={cx('text-lg font-bold leading-snug tracking-tight', surface.value)}>
            {title}
          </p>
        </div>
      </div>
      <div className="relative mx-auto mt-3 grid w-full max-w-[260px] grid-cols-2 items-start gap-4 text-center">
        <div className="flex min-w-0 flex-col items-center">
          <p className={cx('text-2xl font-bold tracking-tight', surface.value)}>
            {primaryValue}
          </p>
          <p className={cx('mt-1 text-[10px] font-bold uppercase tracking-[0.12em]', surface.label)}>
            {primaryLabel}
          </p>
        </div>
        <div className="flex min-w-0 flex-col items-center">
          <p className={cx('text-2xl font-bold tracking-tight', surface.value)}>
            {secondaryValue}
          </p>
          <p className={cx('mt-1 text-[10px] font-bold uppercase tracking-[0.12em]', surface.label)}>
            {secondaryLabel}
          </p>
        </div>
      </div>
    </div>
  );
}

function PipelineBoardViewSwitch({
  view,
  onChange,
  pilotDesign,
}: {
  pilotDesign?: boolean;
  view: PipelineBoardView;
  onChange: (view: PipelineBoardView) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-start gap-2">
      <div className="inline-flex rounded-full border border-slate-200 bg-white p-1 shadow-sm shadow-slate-200/60">
        {BOARD_VIEW_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            onClick={() => onChange(option.value)}
            aria-pressed={pilotDesign ? view === option.value : undefined}
            className={cx(
              'rounded-full px-3 py-1.5 text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200',
              view === option.value
                ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-100'
                : 'text-slate-500 hover:bg-slate-50 hover:text-slate-800'
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

type PipelineDisplayGroupRow = PipelineReport['lenderRows'][number] & {
  depth: number;
  isGroup: boolean;
  expandable: boolean;
  childCount?: number;
};

function isKnownLeadSourceGroup(label: string) {
  return LEAD_SOURCE_GROUP_LABELS.some(
    (group) => normalizeGroupKey(group) === normalizeGroupKey(label)
  );
}

function emptyPipelineGroupRow(key: string, label: string): PipelineDisplayGroupRow {
  return {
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
    depth: 0,
    isGroup: true,
    expandable: false,
    childCount: 0,
  };
}

function addPipelineGroupMetrics(target: PipelineDisplayGroupRow, source: PipelineReport['lenderRows'][number]) {
  target.totalCount += source.totalCount;
  target.volumeTotal += source.volumeTotal;
  target.revenueTotal += source.revenueTotal;
  target.plusOne += source.plusOne;
  target.disclosures += source.disclosures;
  target.pendingStp += source.pendingStp;
  target.processing += source.processing;
  target.fundings += source.fundings;
  if (
    source.latestActivityAt &&
    (!target.latestActivityAt ||
      new Date(source.latestActivityAt).getTime() > new Date(target.latestActivityAt).getTime())
  ) {
    target.latestActivityAt = source.latestActivityAt;
  }
}

function buildPipelineLeadSourceDisplayRows(
  rows: PipelineReport['leadSourceRows'],
  expandedGroups: Set<string>
): PipelineDisplayGroupRow[] {
  const grouped = new Map<string, {
    parent: PipelineDisplayGroupRow;
    children: PipelineDisplayGroupRow[];
    directRow: PipelineDisplayGroupRow | null;
  }>();

  for (const row of rows) {
    const parsed = parseLeadSourceGroup(row.label);
    const groupKey = normalizeGroupKey(parsed.group);
    const existing =
      grouped.get(groupKey) ??
      {
        parent: emptyPipelineGroupRow(groupKey, parsed.group),
        children: [],
        directRow: null,
      };
    addPipelineGroupMetrics(existing.parent, row);

    if (parsed.child) {
      existing.children.push({
        ...row,
        key: row.key,
        label: parsed.child,
        depth: 1,
        isGroup: false,
        expandable: false,
      });
    } else {
      const directRow = {
        ...row,
        depth: 0,
        isGroup: false,
        expandable: false,
      };
      if (isKnownLeadSourceGroup(parsed.group)) {
        existing.children.push({
          ...directRow,
          key: `${row.key}:category`,
          label: `${parsed.group} - Uncategorized`,
          depth: 1,
        });
      } else {
        existing.directRow = directRow;
      }
    }
    grouped.set(groupKey, existing);
  }

  return Array.from(grouped.values()).flatMap((group) => {
    const hasChildren = group.children.length > 0;
    if (!hasChildren && group.directRow) return [group.directRow];
    group.parent.expandable = hasChildren;
    group.parent.childCount = group.children.length;
    const rowsForGroup: PipelineDisplayGroupRow[] = [group.parent];
    if (expandedGroups.has(group.parent.key)) {
      rowsForGroup.push(...group.children.sort((a, b) =>
        b.volumeTotal - a.volumeTotal ||
        b.totalCount - a.totalCount ||
        a.label.localeCompare(b.label)
      ));
    }
    return rowsForGroup;
  });
}

function PipelineGroupBoard({
  rows,
  mode,
  emptyLabel,
}: {
  rows: PipelineReport['lenderRows'];
  mode: 'lenders' | 'leadSources';
  emptyLabel: string;
}) {
  const [expandedLeadSourceGroups, setExpandedLeadSourceGroups] = useState<Set<string>>(() => new Set());
  const displayRows: PipelineDisplayGroupRow[] = mode === 'leadSources'
    ? buildPipelineLeadSourceDisplayRows(rows, expandedLeadSourceGroups)
    : rows.map((row) => ({
        ...row,
        depth: 0,
        isGroup: false,
        expandable: false,
        childCount: undefined,
      }));

  if (rows.length === 0) {
    return (
      <div className="flex min-h-[220px] items-center justify-center rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-sm font-medium text-slate-500">
        {emptyLabel}
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[960px] text-left text-sm">
          <thead className="bg-slate-50 text-[11px] uppercase tracking-[0.12em] text-slate-500">
            <tr>
              <th className="px-5 py-3 font-bold">Name</th>
              <th className="px-5 py-3 text-center font-bold">Total</th>
              <th className="px-5 py-3 text-center font-bold">+1s</th>
              <th className="px-5 py-3 text-center font-bold">Disclosures</th>
              <th className="px-5 py-3 text-center font-bold">Pending STP</th>
              <th className="px-5 py-3 text-center font-bold">Processing</th>
              <th className="px-5 py-3 text-center font-bold">Fundings</th>
              <th className="px-5 py-3 text-right font-bold">Volume</th>
              <th className="px-5 py-3 text-right font-bold">Revenue</th>
              <th className="px-5 py-3 text-right font-bold">Latest</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {displayRows.map((row, index) => {
              const isStriped = index % 2 === 1;
              return (
              <tr key={`${row.key}-${row.depth}`} className={cx(isStriped ? 'bg-slate-50/55' : 'bg-white', 'transition hover:bg-blue-50/40')}>
                <td className="px-5 py-4">
                  <div className={cx('flex items-center gap-2', row.depth > 0 && 'pl-7')}>
                    <div className="min-w-0">
                      <p className={cx('flex min-w-0 items-center gap-2 truncate font-bold text-slate-900', row.depth > 0 && 'font-semibold text-slate-700')}>
                        {row.label}
                        {row.expandable && (
                          <button
                            type="button"
                            onClick={() => {
                              setExpandedLeadSourceGroups((current) => {
                                const next = new Set(current);
                                if (next.has(row.key)) next.delete(row.key);
                                else next.add(row.key);
                                return next;
                              });
                            }}
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-blue-200 bg-blue-50 text-blue-700 transition hover:bg-blue-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200"
                            aria-label={`${expandedLeadSourceGroups.has(row.key) ? 'Collapse' : 'Expand'} ${row.label}`}
                            title={`${expandedLeadSourceGroups.has(row.key) ? 'Collapse' : 'Expand'} ${row.label}`}
                          >
                            <ChevronDown className={cx('h-3.5 w-3.5 transition-transform', expandedLeadSourceGroups.has(row.key) && 'rotate-180')} />
                          </button>
                        )}
                      </p>
                    </div>
                  </div>
                  <p className="mt-0.5 text-xs font-medium text-slate-500">
                    {row.isGroup
                      ? `${formatNumber(row.childCount || 0)} lead source${row.childCount === 1 ? '' : 's'}`
                      : `${formatNumber(row.totalCount)} visible milestone${row.totalCount === 1 ? '' : 's'}`}
                  </p>
                </td>
                <td className="px-5 py-4 text-center font-semibold tabular-nums text-slate-700">{formatNumber(row.totalCount)}</td>
                <td className="px-5 py-4 text-center">
                  <span className={cx('inline-flex min-w-8 justify-center rounded-full border px-2 py-0.5 text-xs font-bold', MILESTONE_TONES.plusOne)}>
                    {formatNumber(row.plusOne)}
                  </span>
                </td>
                <td className="px-5 py-4 text-center">
                  <span className={cx('inline-flex min-w-8 justify-center rounded-full border px-2 py-0.5 text-xs font-bold', MILESTONE_TONES.disclosures)}>
                    {formatNumber(row.disclosures)}
                  </span>
                </td>
                <td className="px-5 py-4 text-center">
                  <span className={cx('inline-flex min-w-8 justify-center rounded-full border px-2 py-0.5 text-xs font-bold', MILESTONE_TONES.pendingStp)}>
                    {formatNumber(row.pendingStp)}
                  </span>
                </td>
                <td className="px-5 py-4 text-center">
                  <span className={cx('inline-flex min-w-8 justify-center rounded-full border px-2 py-0.5 text-xs font-bold', MILESTONE_TONES.processing)}>
                    {formatNumber(row.processing)}
                  </span>
                </td>
                <td className="px-5 py-4 text-center">
                  <span className={cx('inline-flex min-w-8 justify-center rounded-full border px-2 py-0.5 text-xs font-bold', MILESTONE_TONES.fundings)}>
                    {formatNumber(row.fundings)}
                  </span>
                </td>
                <td className="px-5 py-4 text-right font-semibold tabular-nums text-slate-700">{formatCurrency(row.volumeTotal)}</td>
                <td className="px-5 py-4 text-right font-semibold tabular-nums text-slate-700">{formatCurrency(row.revenueTotal)}</td>
                <td className="px-5 py-4 text-right text-slate-500">
                  {row.latestActivityAt ? formatDate(row.latestActivityAt) : 'N/A'}
                </td>
              </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PipelineCard({
  pilotDesign,
  row,
  surface,
  signal,
  onSelect,
}: {
  pilotDesign?: boolean;
  row: PipelineMilestoneRow;
  surface: (typeof MILESTONE_SURFACES)[PipelineMilestoneKey];
  signal: PipelineMilestoneRow['updateSignal'];
  onSelect: (row: PipelineMilestoneRow) => void;
}) {
  const queueStage = row.fileDetails.task?.queueStage || null;
  const teamLabel = row.sharedLoanOfficerNames.length > 0
    ? row.sharedLoanOfficerNames.join(' / ')
    : row.loanOfficerName;
  if (pilotDesign) {
    return (
      <button type="button" className={board.client} onClick={() => onSelect(row)}>
        <span className={board.identity}>
          <span className={board.avatar} aria-hidden>{initials(row.borrowerName)}</span>
          <span><strong title={row.borrowerName}>{row.borrowerName}</strong><span>{row.loanNumber}</span></span>
          {signal?.tone === 'danger' ? <span className={board.update} aria-label="New update">1</span> : <ArrowRight size={14} />}
        </span>
        <span className={board.values}>
          <strong>{formatCurrency(row.amount)}</strong>
          <span>{formatDate(row.occurredAt)}</span>
        </span>
        <span className={board.owner} title={teamLabel}>{teamLabel}</span>
        <span className={board.tags}>
          <span>{row.milestoneLabel}</span>
          {queueStage && <span className={updateSignalClassName(queueStage.tone)}>{queueStage.label}</span>}
        </span>
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={() => onSelect(row)}
      className="group relative flex h-[154px] w-full flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-3 text-left shadow-sm transition-all hover:border-blue-300 hover:shadow-md hover:ring-1 hover:ring-blue-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200"
    >
      <div className="absolute -right-6 -top-6 h-20 w-20 rounded-full bg-slate-50 opacity-50 blur-2xl transition-colors group-hover:bg-blue-50" />
      {signal?.tone === 'danger' && (
        <span className="absolute right-3 top-3 z-10 flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-600 px-1.5 text-[10px] font-black leading-none text-white shadow-sm ring-2 ring-white" aria-label="New update">
          1
        </span>
      )}
      <div className="relative flex min-w-0 items-start gap-3">
        <span
          className={cx(
            'mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg shadow-sm ring-1 ring-black/5 transition-all duration-150 group-hover:scale-[1.03]',
            surface.headerIcon
          )}
          aria-hidden
        >
          <FileText className="h-4 w-4" />
        </span>

        <div className="min-w-0 flex-1">
          <div className="mb-0.5 flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center text-[11px] font-medium leading-none text-slate-500">
              <CalendarDays className="mr-1 h-3 w-3 text-slate-400" />
              {formatDate(row.occurredAt)}
            </span>
          </div>
          <p className="truncate text-sm font-bold leading-snug text-slate-900">
            {row.borrowerName}
          </p>
          <p className="truncate text-xs font-medium text-slate-500">
            {row.loanNumber}
          </p>
        </div>
      </div>

      <div className="relative mt-3 border-t border-slate-200/80 pt-3">
        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
          <span className={cx('inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide', MILESTONE_TONES[row.milestone])}>
            {row.milestoneLabel}
          </span>
          {queueStage && (
            <span className={cx('inline-flex min-w-0 max-w-full items-center rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide', updateSignalClassName(queueStage.tone))}>
              <span className="truncate">{queueStage.label}</span>
            </span>
          )}
        </div>

        <div className="mt-2 flex min-w-0 items-center gap-1.5 overflow-hidden">
          <span className="inline-flex shrink-0 items-center rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-bold text-slate-700">
            {formatCurrency(row.amount)}
          </span>
          <span className="inline-flex min-w-0 max-w-full items-center rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-bold text-slate-700">
            <span className="truncate">{teamLabel}</span>
          </span>
        </div>
      </div>

      <div className="relative mt-auto flex items-center justify-between gap-2 pt-3 text-[11px] font-semibold text-slate-400">
        <span className="truncate">
          Click to open borrower details
        </span>
        <ArrowRight className="h-3.5 w-3.5 shrink-0 transition group-hover:translate-x-0.5" />
      </div>
    </button>
  );
}

type LoanDetailFields = Array<readonly [label: string, value: string | null, wide?: boolean]>;

function LoanFields({ fields }: { fields: LoanDetailFields }) {
  return (
    <dl className={board.loanFields}>
      {fields.map(([label, value, wide], index) => (
        <div key={`${label}-${index}`} className={wide ? board.wideField : undefined}>
          <dt>{label}</dt>
          <dd>{value || 'N/A'}</dd>
        </div>
      ))}
    </dl>
  );
}

function PilotLoanDialog({ row, signal, onClose, error, children }: {
  row: PipelineMilestoneRow;
  signal: PipelineMilestoneRow['updateSignal'];
  onClose: () => void;
  error?: string | null;
  children: React.ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = React.useId();
  const { loan, task, payroll } = row.fileDetails;
  const queue = task?.queueStage;
  const canSubmit = row.availableSubmissions.disclosures || row.availableSubmissions.processing;
  const pending = row.milestone === 'pendingStp';
  const team = row.sharedLoanOfficerNames.length ? row.sharedLoanOfficerNames : [row.loanOfficerName];

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className={board.loanDialog}
      data-milestone={row.milestone}
      aria-labelledby={title}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className={board.loanSheet}>
        <header className={board.loanTop}>
          <div className={board.loanIdentity}>
            <span className={board.avatar} aria-hidden>{initials(row.borrowerName)}</span>
            <div className={board.loanName}>
              <h2 id={title}>{row.borrowerName}</h2>
              <span className={board.stageLabel}>{row.milestoneLabel}</span>
              <p>ARIVE Loan Number <strong>{row.loanNumber}</strong></p>
            </div>
            <div className={board.loanAmount}>
              {row.milestone === 'fundings' ? 'Expected Revenue' : 'Loan Amount'}
              <strong>{formatCurrency(row.amount)}</strong>
            </div>
            <button type="button" className={board.closeLoan} aria-label="Close client details" onClick={onClose}>
              <X size={19} />
            </button>
          </div>
          {(signal || task || payroll || pending) && (
            <div className={board.loanActions} role="group" aria-label="Loan actions">{children}</div>
          )}
          {(pending || canSubmit) && (
            <p className={board.liveNote}>
              <AlertTriangle size={15} aria-hidden />
              <span><strong>Live record</strong> · {canSubmit && 'Submissions create real tasks. '}{pending && 'Pending STP actions update this loan.'}</span>
            </p>
          )}
          {error && <p className={board.loanError} role="alert">{error}</p>}
        </header>

        <div className={board.loanBody} tabIndex={0} role="region" aria-label="Loan details">
          {(signal || queue) && (
            <div className={board.queue}>
              {signal && <span className={updateSignalClassName(signal.tone)}>{signal.label}</span>}
              {queue && <>
                <span className={updateSignalClassName(queue.tone)}>{queue.label}</span>
                <p>{queue.description}</p>
              </>}
            </div>
          )}
          <section>
            <h3><FileText />File Overview</h3>
            <LoanFields fields={[
              ['Loan Program', loan.program], ['Loan Stage', formatStatus(loan.stage)], ['Milestone Status', formatStatus(row.status)],
              ['Created in Portal', formatDateTime(loan.createdAt)], ['Last Updated', formatDateTime(loan.updatedAt)], ['Milestone Date', formatDateTime(row.occurredAt)],
            ]} />
          </section>
          <section>
            <h3><Users />Contact &amp; Team</h3>
            <LoanFields fields={[
              ['Phone', loan.borrowerPhone], ['Email', loan.borrowerEmail, true],
              ['Assigned Team', team.join(' / ')], ['Property', loan.propertyAddress, true],
            ]} />
          </section>
          {payroll && (
            <section>
              <h3><CircleDollarSign />Funding / Payroll Details</h3>
              <LoanFields fields={[
                ['Lender', payroll.lender], ['Loan Type', payroll.loanType], ['Channel', formatStatus(payroll.loanChannel)],
                ['Processing Type', formatStatus(payroll.processingType)], ['Submitted At', formatDateTime(payroll.submittedAt)], ['Paid At', formatDateTime(payroll.paidAt)],
              ]} />
            </section>
          )}
          {!!task?.checklistItems.length && (
            <section>
              <h3><ClipboardCheck />File Checklist</h3>
              <ul className={board.checklist}>
                {task.checklistItems.map((item, index) => (
                  <li key={index}>
                    <strong>{item.label}</strong>
                    <span className={checklistStatusClassName(item.status)}>{formatStatus(item.status)}</span>
                    {item.note && <p>{item.note}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {!!task?.notes.length && (
            <section>
              <h3><MessageSquare />Task Notes</h3>
              {task.notes.slice(0, 4).map((note, index) => (
                <div className={board.taskNote} key={index}>
                  <strong>{note.author}</strong>
                  <time dateTime={note.date}>{formatDateTime(note.date)}</time>
                  <p>{note.message}</p>
                </div>
              ))}
            </section>
          )}
          {!!task?.submittedFields.length && (
            <section>
              <h3><FileText />{task.title || 'Submitted File Details'}</h3>
              <LoanFields fields={task.submittedFields.map(field => [field.label, field.value, field.value.length > 55])} />
            </section>
          )}
        </div>
      </div>
    </dialog>
  );
}

export function ClientDetailsModal({
  livePilot,
  shortcutError,
  row,
  signal,
  onReviewUpdate,
  onActionPendingStp,
  shortcutLoading,
  onSubmissionShortcut,
  onClose,
}: {
  livePilot: boolean;
  shortcutError?: string | null;
  row: PipelineMilestoneRow;
  signal: PipelineMilestoneRow['updateSignal'];
  onReviewUpdate: () => void;
  onActionPendingStp: () => void;
  shortcutLoading: string | null;
  onSubmissionShortcut: (target: 'DISCLOSURES' | 'QC') => void;
  onClose: () => void;
}) {
  const submittedFields = row.fileDetails.task?.submittedFields || [];
  const taskNotes = row.fileDetails.task?.notes || [];
  const checklistItems = row.fileDetails.task?.checklistItems || [];
  const taskQueueStage = row.fileDetails.task?.queueStage || null;
  const reviewLabel = row.fileDetails.payroll ? 'Review Payroll' : 'Review Task';
  const pendingAction = row.milestone === 'pendingStp' && (
    <button
      type="button"
      onClick={onActionPendingStp}
      className={livePilot ? board.pendingAction : "inline-flex items-center justify-center gap-2 rounded-full border border-slate-200 bg-white px-4 py-2 text-sm font-extrabold text-slate-900 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-300"}
    >
      <Edit3 className="h-4 w-4" />
      {livePilot ? 'STP Action' : 'Action'}
    </button>
  );
  const reviewActions = (signal || row.fileDetails.task || row.fileDetails.payroll) && (
    <>
      <button
        type="button"
        onClick={onReviewUpdate}
        disabled={!row.fileDetails.task && !row.fileDetails.payroll}
        className={livePilot ? board.reviewAction : "mt-4 inline-flex h-9 w-full items-center justify-center rounded-lg bg-slate-950 px-3 text-sm font-bold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"}
      >
        {livePilot && <ArrowUpRight size={17} aria-hidden />}
        {reviewLabel}
      </button>
      {(row.availableSubmissions.disclosures ||
        row.availableSubmissions.processing) && (
        <div className={livePilot ? board.submitActions : 'mt-2 grid gap-2'}>
          {row.availableSubmissions.disclosures && (
            <button
              type="button"
              onClick={() => onSubmissionShortcut('DISCLOSURES')}
              disabled={Boolean(shortcutLoading)}
              className={livePilot ? board.disclosureAction : "inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white transition hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 disabled:cursor-wait disabled:opacity-60"}
            >
              {shortcutLoading === `${row.id}:DISCLOSURES` ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : livePilot && <FileText size={16} aria-hidden />}
              Submit for Disclosures
            </button>
          )}
          {row.availableSubmissions.processing && (
            <button
              type="button"
              onClick={() => onSubmissionShortcut('QC')}
              disabled={Boolean(shortcutLoading)}
              className={livePilot ? board.processingAction : "inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-violet-600 px-3 text-sm font-bold text-white transition hover:bg-violet-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-300 disabled:cursor-wait disabled:opacity-60"}
            >
              {shortcutLoading === `${row.id}:QC` ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : livePilot && <ClipboardCheck size={16} aria-hidden />}
              Submit for Processing
            </button>
          )}
        </div>
      )}
    </>
  );

  if (livePilot) {
    return (
      <PilotLoanDialog row={row} signal={signal} error={shortcutError} onClose={onClose}>
        {reviewActions}
        {pendingAction}
      </PilotLoanDialog>
    );
  }
  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/45 p-4"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-5xl overflow-y-auto overflow-x-hidden rounded-[24px] border border-slate-200/70 bg-slate-50 p-6 shadow-2xl sm:p-8"
        style={{ scrollbarGutter: 'stable' }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-6 border-b border-slate-200/70 pb-6">
          <div className="flex min-w-0 items-center gap-5">
            <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-blue-600 to-indigo-600 text-xl font-bold text-white shadow-lg shadow-blue-600/20 ring-4 ring-white">
              {initials(row.borrowerName)}
            </div>
            <div className="min-w-0">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <h2 className="text-2xl font-extrabold tracking-tight text-slate-950">
                  {row.borrowerName}
                </h2>
                <span className="inline-flex items-center rounded-md bg-white px-2.5 py-1 font-mono text-sm font-bold text-slate-600 shadow-sm ring-1 ring-inset ring-slate-200">
                  {row.loanNumber}
                </span>
              </div>
              <span className={cx('inline-flex rounded-full border px-2.5 py-1 text-xs font-bold', MILESTONE_TONES[row.milestone])}>
                {row.milestoneLabel}
              </span>
              {signal && (
                <span className={cx('ml-2 inline-flex rounded-full border px-2.5 py-1 text-xs font-bold', updateSignalClassName(signal.tone))}>
                  {signal.label}
                </span>
              )}
              <p className="mt-2 text-sm font-medium text-slate-500">
                {row.sharedLoanOfficerNames.join(' / ') || row.loanOfficerName}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            {pendingAction}
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-400 transition hover:bg-slate-50 hover:text-slate-600 hover:shadow-sm"
              aria-label="Close client details"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="mt-6 grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="space-y-5">
            <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200/70">
              <div className="mb-5 flex items-center gap-3 border-b border-slate-100 pb-4">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-50 text-blue-700 ring-1 ring-blue-100">
                  <FileText className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="font-bold text-slate-950">File Overview</h3>
                  <p className="text-sm text-slate-500">Core details currently captured in the portal.</p>
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <InfoItem label="ARIVE Loan Number" value={row.loanNumber} />
                <InfoItem label="Milestone Status" value={formatStatus(row.status)} />
                <InfoItem label="Loan Amount / Revenue" value={formatCurrency(row.amount)} />
                <InfoItem label="Milestone Date" value={formatDateTime(row.occurredAt)} />
                <InfoItem label="Loan Program" value={row.fileDetails.loan.program || 'N/A'} />
                <InfoItem label="Loan Stage" value={formatStatus(row.fileDetails.loan.stage)} />
                <InfoItem label="Created In Portal" value={formatDateTime(row.fileDetails.loan.createdAt)} />
                <InfoItem label="Last Updated" value={formatDateTime(row.fileDetails.loan.updatedAt)} />
              </div>
            </section>

            {submittedFields.length > 0 && (
              <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200/70">
                <div className="mb-5 flex items-center gap-3 border-b border-slate-100 pb-4">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-violet-50 text-violet-700 ring-1 ring-violet-100">
                    <ClipboardCheck className="h-4 w-4" />
                  </div>
                  <div>
                    <h3 className="font-bold text-slate-950">
                      {row.fileDetails.task?.title || 'Submitted File Details'}
                    </h3>
                    <p className="text-sm text-slate-500">Fields submitted with this milestone request.</p>
                  </div>
                </div>
                <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
                  {submittedFields.map((field) => (
                    <InfoItem key={`${field.label}-${field.value}`} label={field.label} value={field.value} />
                  ))}
                </div>
              </section>
            )}

            {row.fileDetails.payroll && (
              <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200/70">
                <div className="mb-5 flex items-center gap-3 border-b border-slate-100 pb-4">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 ring-1 ring-emerald-100">
                    <CircleDollarSign className="h-4 w-4" />
                  </div>
                  <div>
                    <h3 className="font-bold text-slate-950">Funding / Payroll Details</h3>
                    <p className="text-sm text-slate-500">Compensation request data tied to this funding.</p>
                  </div>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <InfoItem label="Lender" value={row.fileDetails.payroll.lender || 'N/A'} />
                  <InfoItem label="Loan Type" value={row.fileDetails.payroll.loanType || 'N/A'} />
                  <InfoItem label="Channel" value={formatStatus(row.fileDetails.payroll.loanChannel)} />
                  <InfoItem label="Processing Type" value={formatStatus(row.fileDetails.payroll.processingType)} />
                  <InfoItem label="Expected Revenue" value={formatCurrency(row.fileDetails.payroll.expectedRevenue)} />
                  <InfoItem label="Paid At" value={formatDateTime(row.fileDetails.payroll.paidAt)} />
                </div>
              </section>
            )}
          </div>

          <aside className="space-y-5">
            <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200/70">
              <h3 className="font-bold text-slate-950">Client Contact</h3>
              <div className="mt-4 space-y-3">
                <ContactRow icon={Phone} label="Phone" value={row.fileDetails.loan.borrowerPhone || 'N/A'} />
                <ContactRow icon={Mail} label="Email" value={row.fileDetails.loan.borrowerEmail || 'N/A'} />
                <ContactRow icon={Home} label="Property" value={row.fileDetails.loan.propertyAddress || 'N/A'} />
              </div>
            </section>

            <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200/70">
              <h3 className="font-bold text-slate-950">Assigned Team</h3>
              <div className="mt-4 space-y-2">
                {(row.sharedLoanOfficerNames.length > 0
                  ? row.sharedLoanOfficerNames
                  : [row.loanOfficerName]
                ).map((name) => (
                  <div key={name} className="rounded-xl bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-700 ring-1 ring-slate-100">
                    {name}
                  </div>
                ))}
              </div>
            </section>

            {(signal || row.fileDetails.task || row.fileDetails.payroll) && (
              <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200/70">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-bold text-slate-950">
                      {row.fileDetails.payroll ? 'Payroll Review' : 'Task Review'}
                    </h3>
                    <p className="mt-1 text-sm font-medium text-slate-500">
                      {row.fileDetails.payroll
                        ? 'Review manager notes, approval, payment, or revision status.'
                        : 'Latest notes and missing items from the Tasks queue.'}
                    </p>
                  </div>
                  {signal && (
                    <span className={cx('inline-flex shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-bold', updateSignalClassName(signal.tone))}>
                      {signal.label}
                    </span>
                  )}
                </div>

                {taskQueueStage && (
                  <div className={cx('mt-4 rounded-xl border px-3.5 py-3', updateSignalClassName(taskQueueStage.tone))}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-bold">{taskQueueStage.label}</p>
                      <span className="rounded-full bg-white/70 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide">
                        Current Queue
                      </span>
                    </div>
                    <p className="mt-1.5 text-sm font-medium leading-relaxed">
                      {taskQueueStage.description}
                    </p>
                  </div>
                )}

                {checklistItems.length > 0 && (
                  <div className="mt-4 space-y-2">
                    <p className="text-[11px] font-bold uppercase tracking-widest text-slate-400">
                      Missing / Needed
                    </p>
                    {checklistItems.map((item) => (
                      <div key={`${item.label}-${item.status}`} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-800">{item.label}</span>
                          <span className={cx('inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide', checklistStatusClassName(item.status))}>
                            {formatStatus(item.status)}
                          </span>
                        </div>
                        {item.note && (
                          <p className="mt-1.5 text-xs font-medium text-slate-600">{item.note}</p>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {taskNotes.length > 0 ? (
                  <div className="mt-4 space-y-3">
                    <p className="text-[11px] font-bold uppercase tracking-widest text-slate-400">
                      Task Notes
                    </p>
                    {taskNotes.slice(0, 4).map((note) => (
                      <div key={`${note.date}-${note.author}-${note.message}`} className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-bold text-slate-800">{note.author}</p>
                          <span className="text-[11px] font-semibold text-slate-400">{formatDateTime(note.date)}</span>
                        </div>
                        <p className="mt-2 text-sm font-medium leading-relaxed text-slate-700">{note.message}</p>
                      </div>
                    ))}
                  </div>
                ) : null}

                {reviewActions}
              </section>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}

const PIPELINE_PENDING_STP_DISPOSITION_OPTIONS = [
  { value: 'CANCELLED', label: 'Cancelled' },
  { value: 'DNQ', label: 'DNQ' },
  { value: 'GHOSTED', label: 'Ghosted' },
  { value: 'WAITING_FOR_MARKET_IMPROVEMENTS', label: 'Waiting for Market Improvements' },
  { value: 'OTHER', label: 'Other' },
] as const;

function PipelinePendingStpActionModal({
  livePilot,
  row,
  onSubmit,
  onClose,
}: {
  livePilot: boolean;
  row: PipelineMilestoneRow;
  onSubmit: (input: PendingStpActionInput) => Promise<{ success: boolean; error?: string }>;
  onClose: () => void;
}) {
  const [disposition, setDisposition] = useState<(typeof PIPELINE_PENDING_STP_DISPOSITION_OPTIONS)[number]['value']>('CANCELLED');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, startSaving] = useTransition();
  const requiresNote = disposition === 'OTHER';

  function handleSubmit() {
    if (requiresNote && !note.trim()) {
      setError('Please enter a note when using Other.');
      return;
    }
    setError(null);
    startSaving(async () => {
      const result = await onSubmit({
        plusOneTaskId: row.id,
        disposition,
        note: note.trim() || null,
      });
      if (!result.success) {
        setError(result.error || 'Unable to action this Pending STP loan.');
      }
    });
  }

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/50 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Action Pending STP loan for ${row.borrowerName}`}
        className="w-full max-w-xl overflow-hidden rounded-[28px] border border-slate-200 bg-white shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-6 border-b border-slate-200 px-6 py-5">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-cyan-700">Pending STP action</p>
            <h3 className="mt-1 text-2xl font-extrabold tracking-tight text-slate-950">
              Disposition Loan
            </h3>
            <p className="mt-1 text-sm font-medium text-slate-500">
              {row.borrowerName} / {row.loanNumber}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-400 transition hover:bg-slate-50 hover:text-slate-600 hover:shadow-sm"
            aria-label="Close Pending STP action"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 px-6 py-5">
          <div className="grid gap-2">
            {PIPELINE_PENDING_STP_DISPOSITION_OPTIONS.map((option) => (
              <label
                key={option.value}
                className={cx(
                  'flex cursor-pointer items-center gap-3 rounded-2xl border px-4 py-3 text-sm font-bold transition',
                  disposition === option.value
                    ? 'border-cyan-300 bg-cyan-50 text-cyan-900 ring-2 ring-cyan-100'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                )}
              >
                <input
                  type="radio"
                  name="pipeline-pending-stp-disposition"
                  value={option.value}
                  checked={disposition === option.value}
                  onChange={() => setDisposition(option.value)}
                  className="h-4 w-4 border-slate-300 text-cyan-600 focus:ring-cyan-200"
                />
                {option.label}
              </label>
            ))}
          </div>
          <label className="block">
            <span className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-500">
              Note {requiresNote ? '(required)' : '(optional)'}
            </span>
            <textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              rows={4}
              placeholder="Add any context for this disposition"
              className="w-full rounded-2xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-semibold text-slate-800 shadow-sm outline-none transition placeholder:text-slate-300 focus:border-cyan-300 focus:ring-4 focus:ring-cyan-100"
            />
          </label>
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
            This will remove the loan from Pending STP and write the action to the Dead Deal Report.
          </div>
          {error && (
            <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-slate-200 bg-slate-50 px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            className="rounded-full border border-slate-200 bg-white px-4 py-2 text-sm font-bold text-slate-600 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={isSaving}
            className="inline-flex items-center gap-2 rounded-full bg-cyan-600 px-5 py-2 text-sm font-extrabold text-white shadow-lg shadow-cyan-600/20 transition hover:bg-cyan-700 disabled:cursor-not-allowed disabled:opacity-70"
          >
            {isSaving && <Loader2 className="h-4 w-4 animate-spin" />}
            {livePilot ? 'Apply to live loan' : 'Apply Action'}
          </button>
        </div>
      </div>
    </div>
  );
}

function InfoItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <span className="mb-1.5 text-[11px] font-bold uppercase tracking-widest text-slate-400">
        {label}
      </span>
      <span className="break-words text-[15px] font-semibold text-slate-900">
        {value || 'N/A'}
      </span>
    </div>
  );
}

function ContactRow({
  icon: Icon,
  label,
  value,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: string;
}) {
  return (
    <div className="flex gap-3 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-slate-500 ring-1 ring-slate-200">
        <Icon className="h-4 w-4" />
      </div>
      <div className="min-w-0">
        <p className="text-[11px] font-bold uppercase tracking-widest text-slate-400">{label}</p>
        <p className="mt-1 break-words text-sm font-semibold text-slate-800">{value || 'N/A'}</p>
      </div>
    </div>
  );
}

