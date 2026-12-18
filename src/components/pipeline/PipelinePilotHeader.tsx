'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpRight, BellRing, ChartNoAxesColumn, ChevronDown, CircleDollarSign,
  Clock3, FlaskConical, Layers, PieChart, Settings2, UserRound, X,
} from 'lucide-react';
import type { ProcessingPipelineRow } from '@/app/actions/processingPipelineActions';
import type { UserRole } from '@prisma/client';
import { isAdminIII } from '@/lib/adminTiers';
import { summarizePilotPipeline, type PipelinePilotSummary as Summary } from '@/lib/pipelinePilotSummary';
import styles from './PipelinePilot.module.css';

type Props = {
  role: UserRole;
  rows: ProcessingPipelineRow[];
  now: Date;
  viewName: string;
  ready: boolean;
  failed: boolean;
  updating: boolean;
};
type Group = { label: string; count: number };
const cards = [
  { id: 'stages', title: 'Loans by Stage', icon: PieChart },
  { id: 'volume', title: 'Loan Volume', icon: CircleDollarSign },
  { id: 'types', title: 'Loan Type', icon: Layers },
  { id: 'ages', title: 'Days in Status', icon: Clock3 },
  { id: 'alerts', title: 'File Alerts', icon: BellRing },
] as const;
type Card = typeof cards[number];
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

function CardContent({ id, data }: { id: Card['id']; data: Summary }) {
  if (!data.count) return <span className={styles.empty}>No matching loans</span>;
  if (id === 'stages') {
    const items = slices(data.stages, 4, palette);
    const stops = items.map(({ count, color }, index) => {
      const before = items.slice(0, index).reduce((sum, group) => sum + group.count, 0);
      return color + ' ' + share(before, data.count) + '% ' + share(before + count, data.count) + '%';
    });
    return <span className={styles.stages}>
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
    return <span className={styles.ages}>
      {data.ages.map(({ label, count }, index) => (
        <span key={label}>
          <span>{label}</span>
          <span><i style={{ width: share(count, data.count) + '%', backgroundColor: ['#2563d6', '#4d94e3', '#8a6ad0', '#df9630', '#93a5bd'][index] }} /></span>
          <strong>{number(count)}</strong>
        </span>
      ))}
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
  card: Card; data: Summary; viewName: string; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  const groups = card.id === 'volume' ? null : data[card.id];
  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="pipeline-report-name"
      onClose={event => { if (!event.currentTarget.open) onClose(); }}>
      <div>
        <div className={styles.dialogTitle}>
          <div>
            <p>{viewName} · {loans(data.count)} in this view</p>
            <h2 id="pipeline-report-name">{card.title}</h2>
          </div>
          <button type="button" aria-label="Close report" onClick={() => dialog.current?.close()}><X size={18} /></button>
        </div>
        {card.id === 'alerts' && <p>{loans(data.flaggedLoans)} flagged. A loan can have more than one alert.</p>}
        {card.id === 'ages' && <p>Time in the current status. Unknown means the status date is missing.</p>}
        {groups ? (
          <div className={styles.breakdown}>
            {groups.map(({ label, count }, index) => (
              <div key={label}>
                <span>{label}</span>
                <span><i style={{ width: share(count, data.count) + '%', backgroundColor: palette[index % palette.length] }} /></span>
                <strong>{number(count)}</strong>
                <span>{share(count, data.count).toFixed(1)}%</span>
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

export function PipelinePilotHeader({ role, rows, now, viewName, ready, failed, updating }: Props) {
  const [expanded, setExpanded] = useState(true);
  const [open, setOpen] = useState<Card | null>(null);
  // Partial batches and the previous sheet must never look like a complete report.
  const data = useMemo(() => ready && expanded ? summarizePilotPipeline(rows, now) : null, [ready, expanded, rows, now]);
  const count = ready ? loans(rows.length) : failed ? 'Report unavailable' : 'Loading loans…';
  return (
    <header className={styles.header}>
      <div className={styles.heading}>
        <h1>Pipeline</h1>
        <span className={styles.count} aria-live="polite">{count}{ready && (failed ? ' · Last loaded' : updating ? ' · Updating' : '')}</span>
        <span className={styles.pilot}><FlaskConical size={14} />Pilot · Read only</span>
        <div className={styles.actions}>
          {isAdminIII(role) && <Link href="/admin/arive"><Settings2 size={15} />Arive integration settings</Link>}
          {role !== 'LOAN_OFFICER' && <Link href="/pilot/submission"><UserRound size={15} />Act as Loan Officer</Link>}
          <button type="button" aria-expanded={expanded} aria-controls="pipeline-overview" onClick={() => setExpanded(!expanded)}>
            <ChartNoAxesColumn size={16} /> Pipeline Report <ChevronDown size={15} />
          </button>
        </div>
      </div>
      <div id="pipeline-overview" hidden={!expanded}>
        {data ? (
          <div className={styles.cards} role="group" aria-label={'Loan report for ' + viewName}>
            {cards.map(card => (
              <button type="button" key={card.id} className={styles.card} disabled={!data.count}
                aria-label={'View pipeline report for ' + card.title} aria-describedby={'pipeline-data-' + card.id}
                aria-haspopup="dialog" onClick={() => setOpen(card)}>
                <span className={styles.cardTitle}><card.icon size={17} />{card.title}{data.count > 0 && <ArrowUpRight size={15} />}</span>
                <CardContent id={card.id} data={data} />
                <span className="sr-only" id={'pipeline-data-' + card.id}>
                  {card.id === 'volume'
                    ? money(data.totalVolume, true) + ' total, ' + money(data.averageAmount, true) + ' average'
                    : data[card.id].map(group => group.label + ' ' + number(group.count)).join(', ')}
                </span>
              </button>
            ))}
          </div>
        ) : !failed && expanded && (
          <div className={styles.cards} aria-busy="true" aria-label="Loading pipeline report">
            {cards.map(card => <div className={styles.card} key={card.id}>
              <span className={styles.cardTitle}><card.icon size={17} />{card.title}</span><span className={styles.placeholder} />
            </div>)}
          </div>
        )}
      </div>
      {open && data && <ReportDialog card={open} data={data} viewName={viewName} onClose={() => setOpen(null)} />}
    </header>
  );
}
