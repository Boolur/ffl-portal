'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpRight, BellRing, ChartNoAxesColumn, ChevronDown, CircleDollarSign,
  ClipboardCheck, Clock3, FlaskConical, Layers, ListChecks, PieChart, Settings2, ShieldCheck, UserRound, X,
} from 'lucide-react';
import type { ProcessingPipelineRow } from '@/app/actions/processingPipelineActions';
import type { UserRole } from '@prisma/client';
import { isAdminIII } from '@/lib/adminTiers';
import { isPilotLeadershipRole } from '../../lib/pilotLeadership';
import { summarizePilotPipeline, type PipelinePilotSummary as Summary } from '@/lib/pipelinePilotSummary';
import type { PipelineReport } from '@/app/actions/pipelineReportingActions';
import { summarizePreProcessing, type PreProcessingSummary } from '../../lib/preProcessingSummary';
import { usePipelineReportVisibility } from './PipelineReportVisibility';
import styles from './PipelinePilot.module.css';

type Props = {
  role: UserRole;
  pilotMode: boolean;
  canEdit: boolean;
  rows: ProcessingPipelineRow[];
  now: Date;
  viewName: string;
  ready: boolean;
  failed: boolean;
  updating: boolean;
};
type Group = { label: string; count: number };
const processingCards = [
  { id: 'stages', title: 'Loans by Stage', icon: PieChart },
  { id: 'volume', title: 'Loan Volume', icon: CircleDollarSign },
  { id: 'types', title: 'Loan Type', icon: Layers },
  { id: 'ages', title: 'Days in Status', icon: Clock3 },
  { id: 'alerts', title: 'File Alerts', icon: BellRing },
] as const;
const preCards = [
  ...processingCards.slice(0, 3),
  { id: 'ages', title: 'Pending STP Age', icon: Clock3 },
  { id: 'submissions', title: 'Next Steps', icon: ListChecks },
] as const;
type Card = typeof processingCards[number] | typeof preCards[number];
type Data = Summary | PreProcessingSummary;

function groupsFor(id: Exclude<Card['id'], 'volume'>, data: Data) {
  if (id === 'alerts' || id === 'submissions') return 'submissions' in data ? data.submissions : data.alerts;
  return data[id];
}
const stageColors: Record<string, string> = {
  '+1s': '#16a679', Disclosures: '#3e8dc8', 'Pending STP': '#0eb7bc', Processing: '#8857d5', Funded: '#ef922e',
};
const palette = ['#2864d9', '#10a48d', '#8661d4', '#e8a23a', '#3697ce', '#c96a98'];
const typePalette = ['#7956ce', '#389acb', '#13a58e', '#e4a238', '#4772cf', '#d87f8f'];
const compactLabels: Record<string, string> = {
  'Approved with conditions': 'Conditional',
  'Submitted to underwriting': 'In UW',
  'Disclosures sent': 'Disclosed',
  'Application intake': 'Intake',
  'Clear to close': 'CTC',
  'Broker check received': 'Check received',
  Conventional: 'Conv.',
};
const number = (n: number) => n.toLocaleString('en-US');
const money = (n: number | null, exact = false) => n === null ? '—' : n.toLocaleString('en-US', {
  style: 'currency', currency: 'USD',
  maximumFractionDigits: exact ? 2 : 0, minimumFractionDigits: exact ? 2 : 0,
});
const share = (value: number, total: number) => total > 0 ? value / total * 100 : 0;
const loans = (n: number) => number(n) + (n === 1 ? ' loan' : ' loans');

function slices(groups: Group[], limit: number, colors: string[]) {
  const visible = groups.length <= limit ? groups : [
    ...groups.slice(0, limit - 1),
    { label: 'Remaining', count: groups.slice(limit - 1).reduce((sum, row) => sum + row.count, 0) },
  ];
  return visible.map((item, index) => ({
    ...item, color: ['Unknown', 'Remaining'].includes(item.label) ? '#93a5bd' : colors[index],
  }));
}

function Legend({ items }: { items: ReturnType<typeof slices> }) {
  return <span className={styles.legend}>
    {items.map(({ label, count, color }) => (
      <span key={label} title={label + ' · ' + number(count)}>
        <i style={{ backgroundColor: color }} />
        <span>{Object.hasOwn(compactLabels, label) ? compactLabels[label] : label}</span>
        <strong>{number(count)}</strong>
      </span>
    ))}
  </span>;
}

function CardContent({ id, data }: { id: Card['id']; data: Data }) {
  if (!data.count) return <span className={styles.empty}>No matching loans</span>;
  if (id === 'stages') {
    const items = 'pendingCount' in data
      ? data.stages.map(group => ({ ...group, color: stageColors[group.label] }))
      : slices(data.stages, 4, palette);
    const stops = items.map(({ count, color }, index) => {
      const before = items.slice(0, index).reduce((sum, group) => sum + group.count, 0);
      return color + ' ' + share(before, data.count) + '% ' + share(before + count, data.count) + '%';
    });
    return <span className={styles.stages} data-dense={items.length === 5 || undefined}>
      <span className={styles.ring} style={{ background: 'conic-gradient(' + stops.join(', ') + ')' }}>
        <span><strong>{number(data.count)}</strong>{data.count === 1 ? 'Loan' : 'Loans'}</span>
      </span>
      <Legend items={items} />
    </span>;
  }
  if (id === 'volume') {
    return <span className={styles.volume}>
      <strong title={money(data.totalVolume, true)}>{money(data.totalVolume)}</strong>
      {data.loansWithAmount !== data.count && <span>{number(data.loansWithAmount)} of {loans(data.count)} with amounts</span>}
      <span>Average loan <strong>{money(data.averageAmount)}</strong></span>
    </span>;
  }
  if (id === 'types') {
    const items = slices(data.types, 6, typePalette);
    return <span className={styles.types}>
      <span className={styles.segments} aria-hidden="true">
        {items.map(({ label, count, color }) =>
          <i key={label} style={{ flexGrow: count, backgroundColor: color }} />)}
      </span>
      <Legend items={items} />
    </span>;
  }
  if (id === 'ages') {
    const total = 'pendingCount' in data ? data.pendingCount : data.count;
    if (!total) return <span className={styles.empty}>No loans pending STP</span>;
    return <span className={styles.ages}>
      {data.ages.map(({ label, count }, index) => (
        <span key={label}>
          <span>{label}</span>
          <span><i style={{ width: share(count, total) + '%', backgroundColor: ['#2563d6', '#4d94e3', '#8a6ad0', '#df9630', '#93a5bd'][index] }} /></span>
          <strong>{number(count)}</strong>
        </span>
      ))}
    </span>;
  }
  if ('submissions' in data) {
    return <span className={styles.nextSteps}>
      <span><strong>{number(data.actionableLoans)}</strong> {data.actionableLoans === 1 ? 'loan' : 'loans'} with actions</span>
      {data.submissions.map(({ label, count }) => {
        const Icon = label === 'Disclosures' ? ClipboardCheck : ShieldCheck;
        return <span key={label}><Icon size={15} aria-hidden />{label}<strong>{number(count)}</strong></span>;
      })}
    </span>;
  }
  return <span className={styles.alerts}>
    <span><strong>{number(data.flaggedLoans)}</strong> {data.flaggedLoans === 1 ? 'loan flagged' : 'loans flagged'}</span>
    <span>{data.alerts.map(({ label, count }) => <span key={label} data-active={count > 0}>
      <span>{label}</span><strong>{number(count)}</strong>
    </span>)}</span>
  </span>;
}

function ReportDialog({ card, data, viewName, onClose }: {
  card: Card; data: Data; viewName: string; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  const groups = card.id === 'volume' ? null : groupsFor(card.id, data);
  const pre = 'pendingCount' in data;
  const titleId = pre ? 'pre-pipeline-report-name' : 'pipeline-report-name';
  const total = pre && card.id === 'ages' ? data.pendingCount : data.count;
  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId}
      onClose={event => { if (!event.currentTarget.open) onClose(); }}>
      <div>
        <div className={styles.dialogTitle}>
          <div>
            <p>{viewName} · {loans(total)} in this view</p>
            <h2 id={titleId}>{card.title}</h2>
          </div>
          <button type="button" aria-label="Close report" onClick={() => dialog.current?.close()}><X size={18} /></button>
        </div>
        {!pre && card.id === 'alerts' && <p>{loans(data.flaggedLoans)} flagged. A loan can have more than one alert.</p>}
        {pre && card.id === 'stages' && <p>Each loan appears once at its furthest milestone in this report. Pending STP includes outstanding +1s from any date. A loan with disclosures appears under Disclosures even if still pending.</p>}
        {pre && card.id === 'volume' && <p>Loan amounts count once per loan, including outstanding Pending STP files. Missing amounts are excluded from the average.</p>}
        {pre && card.id === 'types' && <p>Based on recorded loan types. Missing or conflicting types appear as Unknown.</p>}
        {card.id === 'submissions' && <p>These are the submission options available on loan cards. A loan can have both options. Open the loan to review it before submitting.</p>}
        {card.id === 'ages' && <p>{pre
          ? 'Days since the oldest open +1 for each loan still pending submission to Processing, measured in Pacific time. This includes outstanding loans from earlier dates.'
          : 'Time in the current status. Unknown means the status date is missing.'}</p>}
        {groups ? (
          <div className={styles.breakdown}>
            {groups.map(({ label, count }, index) => (
              <div key={label}>
                <span>{label}</span>
                <span><i style={{ width: share(count, total) + '%', backgroundColor: pre && card.id === 'stages' ? stageColors[label] : palette[index % palette.length] }} /></span>
                <strong>{number(count)}</strong>
                <span>{share(count, total).toFixed(1)}%</span>
              </div>
            ))}
          </div>
        ) : (
          <dl className={styles.totals}>
            <div><dt>Total volume</dt><dd>{money(data.totalVolume, true)}</dd></div>
            <div><dt>Average loan</dt><dd>{money(data.averageAmount, true)}</dd></div>
            <div><dt>Loans with an amount</dt><dd>{number(data.loansWithAmount)}</dd></div>
            <div><dt>Loans without an amount</dt><dd>{number(data.count - data.loansWithAmount)}</dd></div>
          </dl>
        )}
      </div>
    </dialog>
  );
}

export function PipelinePilotHeader({ role, rows, now, viewName, ready, failed, updating, pilotMode, canEdit }: Props) {
  const visibility = usePipelineReportVisibility();
  const [expanded] = visibility;
  // Partial batches and the previous sheet must never look like a complete report.
  // Jr and Sr Processor layouts exclude loan amounts, including aggregate views.
  const showVolume = role !== 'PROCESSOR_JR' && role !== 'PROCESSOR_SR';
  const data = useMemo(() => ready && expanded ? summarizePilotPipeline(rows, now, showVolume) : null,
    [ready, expanded, rows, now, showVolume]);
  const count = ready ? loans(rows.length) : failed ? 'Report unavailable' : 'Loading loans…';
  return <ReportHeader role={role} data={data} viewName={viewName} visibility={visibility}
    pilotMode={pilotMode} canEdit={canEdit} showVolume={showVolume}
    count={count} failed={failed} ready={ready} updating={updating} />;
}

export function PreProcessingPilotHeader({ role, report, matches, failed, updating, pilotMode }: {
  pilotMode: boolean;
  role: UserRole; report: PipelineReport; matches: PipelineReport['bucketRows'] | null;
  failed: boolean; updating: boolean;
}) {
  const visibility = usePipelineReportVisibility();
  const saved = report.preProcessing;
  const data = useMemo(() => {
    if (saved && !matches) return saved.summary;
    // Search is local to the loaded borrower cards, just like the board.
    return summarizePreProcessing(Object.values(matches ?? report.bucketRows).flat(), saved ? new Date(saved.asOf) : new Date());
  }, [matches, report.bucketRows, saved]);
  const limited = (matches || !saved) && Object.entries(report.bucketRows)
    .some(([stage, rows]) => rows.length < report.totals[stage as keyof PipelineReport['totals']]);
  const partial = Boolean(saved?.partial || limited);
  const view = matches ? 'Pre-Processing search' : 'Pre-Processing';
  return <ReportHeader pre pilotMode={pilotMode} role={role} data={data} visibility={visibility} viewName={view + (partial ? ' · Loaded records only' : '')}
    count={loans(data.count)} failed={failed} ready updating={updating} partial={partial} />;
}

function ReportHeader({ role, data, viewName, visibility, count, ready, failed, updating, pre = false,
  partial, pilotMode, canEdit = false, showVolume = true }: {
  data: Data | null; visibility: ReturnType<typeof usePipelineReportVisibility>; count: string;
  pre?: boolean; partial?: boolean; pilotMode: boolean; canEdit?: boolean; showVolume?: boolean;
} & Pick<Props, 'role' | 'viewName' | 'ready' | 'failed' | 'updating'>) {
  const [expanded, setExpanded] = visibility;
  const [open, setOpen] = useState<Card | null>(null);
  // Both phases remain mounted in the workspace, including the hidden report.
  const prefix = pre ? 'pre-pipeline-' : 'pipeline-';
  const cards = pre ? preCards : showVolume ? processingCards : processingCards.filter(card => card.id !== 'volume');
  const accessLabel = pre ? 'Live records' : !canEdit ? 'Read only'
    : role === 'LOAN_OFFICER' ? 'Eligible loans editable' : 'Autosave on';
  return (
    <header className={styles.header}>
      <div className={styles.heading}>
        <h1>Pipeline</h1>
        <span className={styles.count} aria-live="polite">{count}{ready && (failed ? ' · Last loaded' : updating ? ' · Updating' : '')}</span>
        <span className={styles.pilot} data-live={pre || undefined}>
          {pilotMode && <><FlaskConical size={14} />Pilot · </>}{accessLabel}
        </span>
        <div className={styles.actions}>
          {pilotMode && isAdminIII(role) && <Link href="/admin/arive"><Settings2 size={15} />Arive integration settings</Link>}
          {pilotMode && isPilotLeadershipRole(role) && <Link href="/pilot/submission"><UserRound size={15} />Act as Loan Officer</Link>}
          <button type="button" aria-expanded={expanded} aria-controls={prefix + 'overview'} onClick={() => setExpanded(!expanded)}>
            <ChartNoAxesColumn size={16} /> Pipeline Report <ChevronDown size={15} />
          </button>
        </div>
      </div>
      <div id={prefix + 'overview'} hidden={!expanded}>
        {expanded && data ? (
          <div className={styles.cards} data-count={cards.length} role="group" aria-label={'Loan report for ' + viewName}>
            {cards.map(card => (
              <button type="button" key={card.id} className={styles.card} disabled={!data.count}
                aria-label={'View pipeline report for ' + card.title} aria-describedby={prefix + 'data-' + card.id}
                aria-haspopup="dialog" onClick={() => setOpen(card)}>
                <span className={styles.cardTitle}><card.icon size={17} />{card.title}{data.count > 0 && <ArrowUpRight size={15} />}</span>
                <CardContent id={card.id} data={data} />
                <span className="sr-only" id={prefix + 'data-' + card.id}>
                  {card.id === 'volume'
                    ? money(data.totalVolume, true) + ' total, ' + money(data.averageAmount, true) + ' average'
                    : groupsFor(card.id, data).map(group => group.label + ' ' + number(group.count)).join(', ')}
                </span>
              </button>
            ))}
          </div>
        ) : !failed && expanded && (
          <div className={styles.cards} data-count={cards.length} aria-busy="true" aria-label="Loading pipeline report">
            {cards.map(card => <div className={styles.card} key={card.id}>
              <span className={styles.cardTitle}><card.icon size={17} />{card.title}</span><span className={styles.placeholder} />
            </div>)}
          </div>
        )}
        {partial && <p className={styles.partial}>This report covers loaded records only. Narrow the date range or select a loan officer for more detail.</p>}
      </div>
      {open && data && expanded && <ReportDialog card={open} data={data} viewName={viewName} onClose={() => setOpen(null)} />}
    </header>
  );
}
