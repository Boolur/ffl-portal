'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { UserRole } from '@prisma/client';
import { ArrowUpRight, Info, Maximize2, X } from 'lucide-react';
import { getDashboardPipelineCounts } from '@/app/actions/processingPipelineActions';
import { usePortalRefresh } from '@/lib/usePortalRefresh';
import type { DashboardSummary } from '../../lib/dashboardSummary';
import { OpenRequests } from './AdminDashboard';
import { DisclosureOverview } from './DisclosureOverview';
import { QcOverview } from './QcOverview';
import { pipelineSheetCards } from './pipelineSheetCards';
import './dashboard-pipeline.css';

type Counts = Record<string, number>;
type Snapshot = {
  counts: Counts;
  sheets: { PIPELINE: number; RESTRUCTURE: number; FUNDING: number };
};
type Props = { userId?: string; role: UserRole; summary: DashboardSummary };
type Stage = { key: string; label: string; color: string; count: number };
const format = (n: number) => n.toLocaleString('en-US');

// Keep colors and ordering stable when a role has only a subset of the stages.
const definitions = [
  ['PLUS_ONE', '+1s', '#2660da'],
  ['APPLICATION_INTAKE', 'Application intake', '#2855a6'],
  ['QUALIFICATION', 'Qualification', '#267f94'],
  ['PREAPPROVED', 'Preapproved', '#5085ad'],
  ['LOAN_SETUP', 'Loan setup', '#56acda'],
  ['DISCLOSURE_SENT', 'Disclosures sent', '#539af5'],
  ['SUBMITTED_TO_PROCESSING', 'Submitted to processing', '#6354db'],
  ['SUBBED_TO_UW', 'Submitted to UW', '#a46ae5'],
  ['APPROVED_WITH_CONDITIONS', 'Approved with conditions', '#009eaa'],
  ['RE_SUB', 'Resubmitted', '#ec9c32'],
  ['CTC', 'Clear to close', '#23a478'],
  ['DOCS_OUT', 'Docs out', '#23517d'],
  ['DOCS_SIGNED', 'Docs signed', '#108494'],
  ['SUSPENDED', 'Suspended', '#e46373'],
  ['PENDING_APPROVAL', 'Pending approval', '#cc6746'],
  ['ADVERSE_PENDING', 'Adverse pending', '#af4464'],
  ['SUSPENDED_RESTRUCTURE', 'Suspended / restructure', '#a86d39'],
] as const;

export function dashboardStages(counts: Counts): Stage[] {
  const rows: Stage[] = [];
  const remaining = new Map(Object.entries(counts));
  for (const [key, label, color] of definitions) {
    if (!remaining.has(key)) continue;
    rows.push({ key, label, color, count: remaining.get(key)! });
    remaining.delete(key);
  }
  const other = Array.from(remaining.values()).reduce((sum, n) => sum + n, 0);
  if (other) rows.push({ key: 'OTHER', label: 'Other', color: '#677891', count: other });
  return rows;
}

function StageRing({ rows, total, selected, focus, toggle, open }: {
  rows: Stage[]; total: number | null; selected?: Stage;
  focus: (key: string | null) => void; toggle: (key: string) => void; open: () => void;
}) {
  // The gap scales down on small slices so a single loan stays visible.
  const visible = rows.filter(row => row.count > 0);
  let offset = 0;
  const value = selected?.count ?? total;
  return <div className="lr-wheel" onMouseLeave={() => focus(null)}>
    <svg viewBox="0 0 160 160" aria-hidden="true">
      {!total && <circle cx="80" cy="80" r="68" fill="none" stroke="#e7edf5" strokeWidth="15" />}
      {!!total && visible.map(row => {
        const part = row.count / total * 100;
        const gap = visible.length === 1 ? 0 : Math.min(.45, part * .12);
        const start = offset;
        offset += part;
        return <circle key={row.key} cx="80" cy="80" r="68" fill="none" pathLength="100"
          stroke={row.color} strokeWidth={selected === row ? 20 : 15}
          strokeDasharray={`${part - gap} ${100 - part + gap}`} strokeDashoffset={-start - gap / 2}
          transform="rotate(-90 80 80)" opacity={!selected || selected === row ? 1 : .28}
          onMouseEnter={() => focus(row.key)} onMouseLeave={() => focus(null)} onClick={() => toggle(row.key)}>
          <title>{row.label} · {format(row.count)} of {format(total)}</title>
        </circle>;
      })}
    </svg>
    <button type="button" className="lr-total" onClick={open} disabled={total === null}
      aria-label={total === null ? 'Pipeline totals unavailable' : 'View breakdown of ' + format(total) + ' active loans'}>
      <strong data-large={value !== null && value >= 1000}>{value === null ? '–' : format(value)}</strong>
      <small>{selected && total ? Math.round(selected.count * 100 / total) + '% of ' + format(total) : 'Active loans'}</small>
    </button>
  </div>;
}

export function PipelineCharts({ counts, loading }: { counts: Counts | null; loading: boolean }) {
  const [pointed, focus] = useState<string | null>(null);
  const [chosen, select] = useState<string | null>(null);
  const popup = useRef<HTMLDialogElement>(null);
  const caption = useId();
  const rows = dashboardStages(counts ?? {});
  const total = counts ? rows.reduce((sum, row) => sum + row.count, 0) : null;
  const max = Math.max(1, ...rows.map(row => row.count));
  const selected = rows.find(row => row.key === (pointed ?? chosen));
  function open() { focus(null); popup.current?.showModal(); }
  function toggle(key: string) { select(previous => previous === key ? null : key); }
  return <>
    <section className="lr-panel lr-pipeline" aria-label="Current Pipeline" aria-busy={loading}>
      <header><h2>Current Pipeline</h2>
        <button type="button" aria-label="View pipeline breakdown" className="lr-more" disabled={!counts} onClick={open}>
          <Info size={16} aria-hidden />
        </button>
      </header>
      <div className="lr-ring-body">
        <StageRing {...{rows, total, selected, focus, toggle, open}} />
        <Link className="lr-pipeline-link" href="/pipeline" prefetch={false}>
          View Pipeline <ArrowUpRight size={15} aria-hidden />
        </Link>
      </div>
    </section>
    <section className="lr-panel lr-graph" aria-label="Loans by Status" aria-busy={loading}>
      <header><h2>Loans by Status</h2>
        <button type="button" className="lr-more" aria-label="Expand loan status chart" disabled={!counts} onClick={open}>
          <Maximize2 size={15} aria-hidden />
        </button>
      </header>
      {rows.length ? <div className="lr-bars" onMouseLeave={() => focus(null)}>
        {rows.map(row =>
          <button type="button" key={row.key} className="lr-bar" aria-label={row.label + ', ' + format(row.count) + (row.count === 1 ? ' loan' : ' loans')}
            data-highlight={selected === row} data-dimmed={!!selected && selected !== row}
            aria-pressed={chosen === row.key}
            onMouseEnter={() => focus(row.key)} onFocus={() => focus(row.key)} onBlur={() => focus(null)}
            onClick={() => toggle(row.key)} onKeyDown={e => { if (e.key === 'Escape') { select(null); focus(null); } }}>
            <span>{row.label}</span>
            <span aria-hidden="true" className="lr-track">
              <span style={{ width: row.count / max * 100 + '%', background: row.color }} />
            </span>
            <b>{format(row.count)}</b>
          </button>)}
      </div> : <div className="lr-pending" role="status">
        {loading ? 'Loading pipeline…' : counts ? 'No active loans' : 'Pipeline unavailable'}
      </div>}
    </section>
    <dialog className="lr-modal" aria-labelledby={caption} ref={popup}
      onClick={e => { if (e.target === popup.current) e.currentTarget.close(); }}>
      <div>
        <header><h2 id={caption}>Current Pipeline</h2>
          <button type="button" aria-label="Close breakdown" onClick={() => popup.current?.close()}><X size={20} aria-hidden /></button>
        </header>
        <p>Each active loan appears once, at its current stage.</p>
        <table><thead><tr><th>Loan status</th><th>Loans</th><th>Share</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.key}>
            <td><i aria-hidden style={{ background: row.color }} />{row.label}</td>
            <td>{format(row.count)}</td><td>{total ? (100 * row.count / total).toFixed(1) : 0}%</td>
          </tr>)}</tbody>
          <tfoot><tr><th>Active pipeline</th><th>{format(total ?? 0)}</th><th>{total ? 100 : 0}%</th></tr></tfoot>
        </table>
      </div>
    </dialog>
  </>;
}

export function DashboardPipeline({ userId, role, summary }: Props) {
  const [data, setData] = useState<Snapshot | null>(null);
  const sheets = role === UserRole.PROCESSOR_SR || role === UserRole.PROCESSING_MANAGER;
  const junior = role === UserRole.PROCESSOR_JR;
  const deskView = role === UserRole.LOAN_OFFICER || role === UserRole.LOA ? 'officer' : 'team';
  const { error, refresh } = usePortalRefresh('overview', getDashboardPipelineCounts, result => {
    if (!result.success || result.userId !== userId || result.role !== role) {
      setData(null);
      throw new Error('Pipeline scope unavailable.');
    }
    setData({ counts: result.counts, sheets: result.sheets });
  });
  useEffect(() => { refresh(); }, [refresh]);
  return <div className="lr-wrap">
    {error && <div className="lr-warning" role="status">{error} <button type="button" onClick={refresh}>Retry</button></div>}
    <div className={'lr-grid' + (junior ? ' lr-junior' : sheets ? ' lr-sheets' : '')}>
      {sheets ? <section className="lr-queues" aria-label="Processing pipeline totals">
        {pipelineSheetCards.map(({ sheet, label, helper, icon: Icon }) =>
          <Link key={sheet} href="/pipeline" prefetch={false} className="lr-sheet">
            <header><Icon size={18} aria-hidden /><h2>{label}</h2></header>
            <strong>{data ? format(data.sheets[sheet]) : '–'}</strong>
            <span>{helper}</span>
          </Link>)}
      </section> : <section className="lr-queues" aria-label="Request overview">
        <div className="lr-requests"><OpenRequests requests={summary.requests} /></div>
        {!junior && <div className="lr-desk"><DisclosureOverview summary={summary.disclosure} deskView={deskView} /></div>}
        <div className="lr-desk"><QcOverview summary={summary.processing} deskView={deskView} personalStarted={junior} /></div>
      </section>}
      <div className="lr-charts">
        <PipelineCharts counts={data?.counts ?? null} loading={!data && !error} />
      </div>
    </div>
  </div>;
}
