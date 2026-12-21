'use client';

import React, { useDeferredValue, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  ChevronDown,
  CircleDollarSign,
  ClipboardCheck,
  Edit3,
  FileText,
  Home,
  Landmark,
  Loader2,
  MapPin,
  MessageSquare,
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
  getPreProcessingSubjectAddress,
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
import { CurrentSubjectAddress, useCurrentSubjectAddress } from './CurrentSubjectAddress';
import board from './PipelineBoardPilot.module.css';

type Props = {
  pilotMode?: boolean;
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

const BUCKETS: PipelineMilestoneKey[] = ['plusOne', 'disclosures', 'pendingStp', 'processing', 'fundings'];

const MILESTONE_TONES: Record<PipelineMilestoneKey, string> = {
  plusOne: 'border-emerald-300 bg-emerald-100 text-emerald-800',
  disclosures: 'border-blue-300 bg-blue-100 text-blue-800',
  pendingStp: 'border-[#2DE2E6]/60 bg-[#2DE2E6]/15 text-slate-900',
  processing: 'border-purple-300 bg-purple-100 text-purple-800',
  fundings: 'border-amber-300 bg-amber-100 text-amber-800',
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
  if (!value || !Number.isFinite(Date.parse(value))) return 'Not provided';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: PORTAL_TIME_ZONE,
  }).format(new Date(value));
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

export function PipelinePage({ initialReport, submissionConfig, active = true, pilotMode = false, pilotRole = 'LOAN_OFFICER' }: Props) {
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
      acc[bucket] = (report.bucketRows[bucket] || []).filter((row) =>
        pipelineSearchText(row).includes(deferredPipelineSearch)
      );
      return acc;
    }, {} as PipelineReport['bucketRows']);
  }, [deferredPipelineSearch, report.bucketRows]);
  const filteredPipelineClientCount = useMemo(
    () => BUCKETS.reduce((total, bucket) => total + (filteredBucketRows[bucket] || []).length, 0),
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
    if (!row.loanId) {
      setShortcutError('This pipeline record is not linked to a loan.');
      return;
    }
    setShortcutLoading(`${row.id}:${target}`);
    setShortcutError(null);
    const result = await getSubmissionPrefillContext({ loanId: row.loanId, target })
      .catch(() => ({ success: false as const, error: 'Could not open the submission. Please try again.' }));
    setShortcutLoading(null);
    if (!result.success) {
      setShortcutError(result.error);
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
            <span>{formatNumber(filteredPipelineClientCount)} matching card{filteredPipelineClientCount === 1 ? '' : 's'}</span>
          ) : (
            <span>{formatNumber(filteredPipelineClientCount)} visible card{filteredPipelineClientCount === 1 ? '' : 's'}</span>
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
    <div data-pipeline-board="pre-processing" className={board.page}>
      <PreProcessingPilotHeader
        pilotMode={pilotMode}
        role={pilotRole}
        report={report}
        matches={boardView === 'pipeline' && deferredPipelineSearch ? filteredBucketRows : null}
        updating={isPending || (boardView === 'pipeline' && isPipelineSearchPending)}
        failed={Boolean(error)}
      />
      <div className={board.heading}>
        <div>
          <span className={board.dates}><CalendarDays size={14} />{formatDate(report.filters.startDate)} – {formatDate(report.filters.endDate)}</span>
        </div>
        <div className="rounded-2xl border border-border bg-card p-3 shadow-sm">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <div className="flex flex-wrap gap-2">
              {PRESETS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => handlePresetChange(option.value)}
                  aria-pressed={preset === option.value}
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
                  aria-label="Start date"
                  onChange={(event) => setStartDate(event.target.value)}
                  className="h-9 rounded-lg border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
                <span className="text-xs font-semibold text-muted-foreground">to</span>
                <input
                  type="date"
                  value={endDate}
                  aria-label="End date"
                  onChange={(event) => setEndDate(event.target.value)}
                  className="h-9 rounded-lg border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>
            )}
            {report.canViewAll && (
              <select
                value={loanOfficerId}
                aria-label="Filter by loan officer"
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

      <div className={board.toolbar}>
        <PipelineBoardViewSwitch view={boardView} onChange={setBoardView} />
        {boardView === 'pipeline' && clientSearch}
      </div>

      <section
        className={boardView === 'pipeline' ? board.content : 'relative rounded-[28px] border border-slate-200 bg-white p-5 shadow-sm shadow-slate-200/70'}
      >
        <div className={boardView === 'pipeline' ? 'sr-only' : 'flex flex-col gap-3 px-1 pb-5 sm:flex-row sm:items-end sm:justify-between'}>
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
          <div className={board.columns}>
            {BUCKETS.map((stage) => {
              const rows = filteredBucketRows[stage] || [];
              return (
                <div key={stage} data-stage={stage} className={board.column}>
                  <BucketHeading stage={stage} report={report} matches={deferredPipelineSearch ? rows.length : null} />
                  <div className={board.clients}>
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

      <p className={board.note}>Shared loans appear for both assigned loan officers. Changes affect the same loan or task.</p>

      {/* Release the dialog's top layer while the Pending STP confirmation is open. */}
      {selectedCard && !actioningRow && (
        <ClientDetailsModal
          shortcutError={shortcutError}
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
          row={actioningRow}
          onSubmit={handlePendingStpAction}
          onClose={() => setActioningRow(null)}
        />
      )}
      <NewTaskModal
        livePipelineSubmission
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

const MILESTONES = {
  plusOne: { label: '+1s', Icon: Home },
  disclosures: { label: 'Disclosures', Icon: ClipboardCheck },
  pendingStp: { label: 'Pending STP', Icon: FileText },
  processing: { label: 'Submitted to Processing', Icon: ShieldCheck },
  fundings: { label: 'Fundings', Icon: CircleDollarSign },
};

function BucketHeading({ stage, report, matches }: {
  stage: PipelineMilestoneKey; report: PipelineReport; matches: number | null;
}) {
  const { label, Icon } = MILESTONES[stage];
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

function PipelineBoardViewSwitch({
  view,
  onChange,
}: {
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
            aria-pressed={view === option.value}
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
  row,
  signal,
  onSelect,
}: {
  row: PipelineMilestoneRow;
  signal: PipelineMilestoneRow['updateSignal'];
  onSelect: (row: PipelineMilestoneRow) => void;
}) {
  const queueStage = row.fileDetails.task?.queueStage || null;
  const teamLabel = row.sharedLoanOfficerNames.length > 0
    ? row.sharedLoanOfficerNames.join(' / ')
    : row.loanOfficerName;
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

type LoanDetailFields = Array<readonly [label: string, value: React.ReactNode, wide?: boolean]>;

function LoanFields({ fields }: { fields: LoanDetailFields }) {
  const visible = fields.filter(([, value]) => value != null && value !== '');
  if (!visible.length) return null;
  return (
    <dl className={board.loanFields}>
      {visible.map(([label, value, wide]) => (
        <div key={label} className={wide ? board.wideField : undefined}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function MoreFields({ title, fields }: { title: string; fields: LoanDetailFields }) {
  if (!fields.some(([, value]) => value != null && value !== '')) return null;
  return (
    <details className={board.moreFields}>
      <summary>{title}<ChevronDown size={16} aria-hidden /></summary>
      <LoanFields fields={fields} />
    </details>
  );
}

function contactPhone(phone?: string | null) {
  if (!phone) return null;
  const parts = phone.replace(/\D/g, '').match(/^1?(\d{3})(\d{3})(\d{4})$/);
  if (!parts || !/^[\d +().-]+$/.test(phone)) return phone;
  const [, area, prefix, line] = parts;
  return <a href={'tel:+1' + area + prefix + line}>({area}) {prefix}-{line}</a>;
}

function contactEmail(email?: string | null) {
  if (!email) return null;
  return /^[^@\s?&#]+@[^@\s?&#]+$/.test(email) ? <a href={'mailto:' + email}>{email}</a> : email;
}

function displayTerm(value?: string | null) {
  if (!value) return null;
  const clean = value.trim();
  if (/^true$/i.test(clean)) return 'Yes';
  if (/^false$/i.test(clean)) return 'No';
  if (/^[A-Z]+(_[A-Z]+)*$/.test(clean)) {
    return clean.split('_').map(word => /^(STP|LO|QC|VA|FHA|UW|CD|CTC|HELOC|HELOAN|USDA|ARM|DSCR|AUS|QM|DU|LP|ID|US|CA|NV)$/.test(word)
      ? word : word[0] + word.slice(1).toLowerCase()).join(' ');
  }
  return clean.replace(/([a-z])([A-Z])/g, '$1 $2');
}

function submittedMoney(value?: string) {
  if (!value) return null;
  const number = Number(value.replace(/[$,\s]/g, ''));
  return Number.isFinite(number) && /\d/.test(value) ? formatCurrency(number) : value;
}

function LoanFileBody({ row, signal }: {
  row: PipelineMilestoneRow;
  signal: PipelineMilestoneRow['updateSignal'];
}) {
  const { loan, task, payroll } = row.fileDetails;
  const subject = useCurrentSubjectAddress(
    getPreProcessingSubjectAddress,
    task && row.loanId && row.milestone !== 'fundings' && loan.stage !== 'CLOSED' && !loan.propertyAddress?.trim() ? row.id : null,
    [row.loanId, row.loanNumber, row.borrowerName, row.loanOfficerName],
  );
  const queue = task?.queueStage;
  // Select the fields by name. Even an older cached report must never render a raw submission.
  const fields = new Map(task?.submittedFields.map(({ label, value }) => [label, value.trim()]));
  const value = (label: string) => fields.get(label) || undefined;
  const term = (label: string) => displayTerm(value(label));
  const coName = [value('Co-Borrower First Name'), value('Co-Borrower Last Name')].filter(Boolean).join(' ');
  const coPhone = value('Co-Borrower Phone');
  const coEmail = value('Co-Borrower Email');
  const program = loan.program || value('Loan Program');
  const purpose = value('Loan Purpose');
  const lender = payroll?.lender || row.lender || value('Investor');
  const investor = value('Investor');
  const same = (a?: string | null, b?: string | null) => a?.trim().toLowerCase() === b?.trim().toLowerCase();
  const notes = task?.notes || [];
  const submissionNote = (label: string) => {
    const text = value(label);
    return text && !notes.some(note => note.message.includes(text)) ? text : null;
  };
  const goals = submissionNote('Goals');
  const initial = submissionNote('Submission Notes');
  const status = displayTerm(row.status);
  const milestoneDate = formatDateTime(row.occurredAt);
  const lastChange = loan.updatedAt && formatDateTime(loan.updatedAt);
  return (
    <div className={board.loanBody} tabIndex={0} role="region" aria-label="Loan details">
      <div className={board.fileColumn}>
        <section className={board.fileCard}>
          <h3><Users aria-hidden />Borrower Contact</h3>
          <LoanFields fields={[
            ['Borrower', row.borrowerName],
            ['Phone', contactPhone(loan.borrowerPhone) || 'Not provided'],
            ['Email', contactEmail(loan.borrowerEmail) || 'Not provided'],
            ['Borrower Address', loan.borrowerAddress, true],
            ['Mailing Address', same(loan.borrowerAddress, loan.mailingAddress) ? null : loan.mailingAddress, true],
          ]} />
          {(coName || coPhone || coEmail) && (
            <LoanFields fields={[
              ['Co-Borrower', coName || 'Name not provided'],
              ['Phone', contactPhone(coPhone)], ['Email', contactEmail(coEmail)],
            ]} />
          )}
        </section>
        <section className={board.fileCard}>
          <h3><Home aria-hidden />Subject Property</h3>
          <div className={board.propertyLine}>
            <MapPin size={18} aria-hidden />
            <CurrentSubjectAddress lookup={subject} fallback={loan.propertyAddress?.trim() || 'Property address not provided'} />
          </div>
          <LoanFields fields={[
            ['Estimated Value', submittedMoney(value('Home Value'))],
            ['Occupancy', term('Occupancy')], ['Year Built', value('Year Built')],
            ['Year Acquired', value('Year Acquired')], ['Title Held As', term('Title Held As')],
            ['Title Company', value('Title Company')],
          ]} />
        </section>
        <section className={board.fileCard}>
          <h3><Landmark aria-hidden />Loan Details</h3>
          <LoanFields fields={[
            ['Loan Type', payroll?.loanType || value('Loan Type') || 'Not provided'],
            ['Loan Program', displayTerm(program)], ['Lender', lender],
            ['Loan Purpose', same(purpose, program) ? null : displayTerm(purpose)],
            ['Investor', same(investor, lender) ? null : investor],
            ['Channel', displayTerm(payroll?.loanChannel) || term('Channel')],
            ['Loan Amount', payroll && row.principalAmount != null ? formatCurrency(row.principalAmount) : null],
            ['Lead Source', row.leadSource], ['Next Milestone', term('Next Milestone')],
            ['Projected Revenue', !payroll && row.revenue != null ? formatCurrency(row.revenue) : null],
            ['Cash Back', submittedMoney(value('Cash Back'))], ['Pricing Option', value('Pricing Option')],
          ]} />
          <MoreFields title="Underwriting & credit" fields={[
            ['AUS', value('AUS')], ['Credit Report Type', term('Credit Report Type')],
            ['Qualification', term('Qualification')], ['Pre-Approved', term('Pre-Approved')],
            ['Experian', value('Experian')], ['Equifax', value('Equifax')], ['TransUnion', value('TransUnion')],
          ]} />
          <MoreFields title="Employment" fields={[
            ['Employer', value('Employer')], ['Time in Line of Work', value('Time in Line of Work')],
            ['Employer Address', value('Employer Address'), true],
          ]} />
          <MoreFields title="Processing & appraisal" fields={[
            ['Processing Method', term('Processing Method')], ['Processing Team', value('Processing Team')],
            ['Appraisal Needed', term('Appraisal Needed')], ['Appraisal Waiver', term('Appraisal Waiver')],
            ['Assignment Instructions', value('Assignment Instructions'), true], ['Appraisal Notes', value('Appraisal Notes'), true],
          ]} />
        </section>
      </div>
      <div className={board.fileColumn}>
        <section className={board.fileCard}>
          <h3><FileText aria-hidden />File Overview</h3>
          {(signal || queue) && (
            <div className={board.queue}>
              {signal && signal.label !== queue?.label && <span className={updateSignalClassName(signal.tone)}>{signal.label}</span>}
              {queue && <>
                <span className={updateSignalClassName(queue.tone)}>{queue.label}</span>
                <p>{queue.description}</p>
              </>}
            </div>
          )}
          <LoanFields fields={[
            ['Loan Stage', displayTerm(loan.stage)],
            [payroll ? 'Funding Status' : 'Task Status', same(status, queue?.label) ? null : status],
            ['Milestone Date', milestoneDate],
            ['Last Updated', lastChange === milestoneDate ? null : lastChange],
          ]} />
        </section>
        {payroll && (
          <section className={board.fileCard}>
            <h3><CircleDollarSign aria-hidden />Funding / Payroll Details</h3>
            <LoanFields fields={[
              ['Processing Type', displayTerm(payroll.processingType)],
              ['Submitted At', formatDateTime(payroll.submittedAt)], ['Paid At', payroll.paidAt && formatDateTime(payroll.paidAt)],
            ]} />
          </section>
        )}
        {!!task?.checklistItems.length && (
          <section className={board.fileCard}>
            <h3><ClipboardCheck aria-hidden />File Checklist</h3>
            <ul className={board.checklist}>
              {task.checklistItems.map((item, index) => (
                <li key={index}>
                  <strong>{item.label}</strong>
                  <span className={checklistStatusClassName(item.status)}>{displayTerm(item.status)}</span>
                  {item.note && <p>{item.note}</p>}
                </li>
              ))}
            </ul>
          </section>
        )}
        {(notes.length > 0 || initial || goals) && (
          <section className={board.fileCard}>
            <h3><MessageSquare aria-hidden />Task Notes</h3>
            {goals && <div className={board.taskNote}><strong>Goals</strong><p>{goals}</p></div>}
            {initial && initial !== goals && <div className={board.taskNote}><strong>Submission Notes</strong><p>{initial}</p></div>}
            {notes.map((note, index) => (
              <div className={board.taskNote} key={index}>
                <strong>{note.author}</strong>
                <time dateTime={note.date}>{formatDateTime(note.date)}</time>
                <p>{note.message}</p>
              </div>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}

function LoanDialog({ row, signal, onClose, error, children }: {
  row: PipelineMilestoneRow;
  signal: PipelineMilestoneRow['updateSignal'];
  onClose: () => void;
  error?: string | null;
  children: React.ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = React.useId();
  const { task, payroll } = row.fileDetails;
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
              <span className={board.ariveNumber}><span className="sr-only">ARIVE Loan Number </span><span aria-hidden>Arive #</span>{row.loanNumber}</span>
              <p><span className={board.stageLabel}>{row.milestoneLabel}</span>
                <span>{team.length > 1 ? 'Loan Officers' : 'Loan Officer'} <strong>{team.join(' / ')}</strong></span>
              </p>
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
            <div className={board.actionStrip}>
              <div className={board.loanActions} role="group" aria-label="Loan actions">{children}</div>
              {(pending || canSubmit) && (
                <p className={board.liveNote}>
                  <AlertTriangle size={15} aria-hidden />
                  <span><strong>Live record</strong> · {canSubmit && 'Submissions create real tasks. '}{pending && 'Pending STP actions update this loan.'}</span>
                </p>
              )}
            </div>
          )}
          {error && <p className={board.loanError} role="alert">{error}</p>}
        </header>

        <LoanFileBody row={row} signal={signal} />
      </div>
    </dialog>
  );
}

export function ClientDetailsModal({
  shortcutError,
  row,
  signal,
  onReviewUpdate,
  onActionPendingStp,
  shortcutLoading,
  onSubmissionShortcut,
  onClose,
}: {
  shortcutError?: string | null;
  row: PipelineMilestoneRow;
  signal: PipelineMilestoneRow['updateSignal'];
  onReviewUpdate: () => void;
  onActionPendingStp: () => void;
  shortcutLoading: string | null;
  onSubmissionShortcut: (target: 'DISCLOSURES' | 'QC') => void;
  onClose: () => void;
}) {
  const reviewLabel = row.fileDetails.payroll ? 'Review Payroll' : 'Review Task';
  const pendingAction = row.milestone === 'pendingStp' && (
    <button
      type="button"
      onClick={onActionPendingStp}
      className={board.pendingAction}
    >
      <Edit3 className="h-4 w-4" />
      STP Action
    </button>
  );
  const reviewActions = (signal || row.fileDetails.task || row.fileDetails.payroll) && (
    <>
      <button
        type="button"
        onClick={onReviewUpdate}
        disabled={!row.fileDetails.task && !row.fileDetails.payroll}
        className={board.reviewAction}
      >
        <ArrowUpRight size={17} aria-hidden />
        {reviewLabel}
      </button>
      {(row.availableSubmissions.disclosures ||
        row.availableSubmissions.processing) && (
        <div className={board.submitActions}>
          {row.availableSubmissions.disclosures && (
            <button
              type="button"
              onClick={() => onSubmissionShortcut('DISCLOSURES')}
              disabled={Boolean(shortcutLoading)}
              className={board.disclosureAction}
            >
              {shortcutLoading === `${row.id}:DISCLOSURES` ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : <FileText size={16} aria-hidden />}
              Submit for Disclosures
            </button>
          )}
          {row.availableSubmissions.processing && (
            <button
              type="button"
              onClick={() => onSubmissionShortcut('QC')}
              disabled={Boolean(shortcutLoading)}
              className={board.processingAction}
            >
              {shortcutLoading === `${row.id}:QC` ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : <ClipboardCheck size={16} aria-hidden />}
              Submit for Processing
            </button>
          )}
        </div>
      )}
    </>
  );

  return (
    <LoanDialog row={row} signal={signal} error={shortcutError} onClose={onClose}>
      {reviewActions}
      {pendingAction}
    </LoanDialog>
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
  row,
  onSubmit,
  onClose,
}: {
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
            Apply to live loan
          </button>
        </div>
      </div>
    </div>
  );
}
