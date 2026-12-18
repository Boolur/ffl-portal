'use client';

import React, { useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowUpRight, ChartNoAxesColumn, ChevronDown, ChevronUp, CircleDollarSign, Layers, ListChecks, RefreshCw, X } from 'lucide-react';
import type { TaskLoanSummary } from '@/lib/taskLoanSummary';
import './tasks-pilot.css';

type Group = { label: string; count: number };
type Props = {
  role: string;
  totalTaskCountLabel: string;
  summary?: TaskLoanSummary | null;
};

const colors = ['#2763d7', '#13a58e', '#8463d6', '#e7a135', '#389fcc', '#df7781', '#94a3b8'];
const number = new Intl.NumberFormat('en-US');
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const exactMoney = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const ratio = (n: number, total: number) => total > 0 ? (100 * n / total) : 0;
const exact = (amount: number | null) => amount === null ? 'Unavailable' : exactMoney.format(amount);
const dollars = (n: number | null) => n === null ? '—' : n >= 1e9 ? '$' + compact.format(n) : money.format(n);

function ReportCard({ name, icon, open, children }: {
  name: string;
  icon: React.ReactNode;
  open: () => void;
  children: React.ReactNode;
}) {
  return (
    <button type="button" className="tp-card" aria-label={'View all-time loan report for ' + name} aria-haspopup="dialog" onClick={open}>
      <span className="tp-card-title">{icon}{name}<ArrowUpRight size={15} /></span>
      {children}
    </button>
  );
}

function Breakdown({ title, items, total }: { title: string; items: Group[]; total: number }) {
  return (
    <section className="tp-breakdown">
      <h3>{title}</h3>
      {items.map(item => (
        <div key={item.label}>
          <span>{item.label}</span>
          <strong>{number.format(item.count)}</strong>
          <span>{total ? ratio(item.count, total).toFixed(1) + '%' : '—'}</span>
        </div>
      ))}
    </section>
  );
}

function LoanReport({ data }: { data: TaskLoanSummary }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const open = () => dialog.current?.showModal();
  const { totalLoans, openLoans, completedLoans, programs, totalVolume, loansWithAmount, averageAmount, amounts } = data;
  const activity = [{ label: 'Open tasks', count: openLoans }, { label: 'All tasks complete', count: completedLoans }];
  const largest = Math.max(...amounts.map(a => a.count), 1);
  const purpose = programs.length <= 6 ? programs : [
    ...programs.slice(0, 5),
    { label: 'Remaining', count: programs.slice(5).reduce((n, group) => n + group.count, 0) },
  ];
  const openShare = ratio(openLoans, totalLoans);
  return (
    <>
      <div className="tp-stats">
        <ReportCard name="Loan Activity" icon={<ListChecks size={17} />} open={open}>
          <span className="tp-activity">
            <span className="tp-ring" style={{ background: totalLoans
              ? 'conic-gradient(' + colors[0] + ' ' + openShare + '%, ' + colors[1] + ' 0)'
              : undefined }}>
              <span><strong>{totalLoans >= 10000 ? compact.format(totalLoans) : number.format(totalLoans)}</strong>Loans</span>
            </span>
            <span className="tp-key">
              {activity.map((item, i) => (
                <span key={item.label} title={item.label}>
                  <i style={{ background: colors[i] }} />{i === 0 ? 'Open' : 'Completed'}<strong>{number.format(item.count)}</strong>
                </span>
              ))}
            </span>
          </span>
        </ReportCard>
        <ReportCard name="Loan Volume" icon={<CircleDollarSign size={17} />} open={open}>
          <span className="tp-volume" title={exact(totalVolume)}>{dollars(totalVolume)}</span>
          <span className="tp-avg" title={exact(averageAmount)}>Average loan<strong>{dollars(averageAmount)}</strong></span>
        </ReportCard>
        <ReportCard name="Loan Purpose" icon={<Layers size={16} />} open={open}>
          <span className="tp-stack">
            {purpose.map((item, i) => <i key={item.label} style={{ flex: item.count, background: colors[i] }} />)}
          </span>
          <span className="tp-key tp-purposes">
            {purpose.map((item, i) => (
              <span key={item.label}><i style={{ background: colors[i] }} />{item.label}<strong>{number.format(item.count)}</strong></span>
            ))}
          </span>
          {!totalLoans && <span className="tp-muted">No loans in your queues yet</span>}
        </ReportCard>
        <ReportCard name="Loans by Amount" icon={<ChartNoAxesColumn size={17} />} open={open}>
          <span className="tp-bands">
            {amounts.map(item => (
              <span key={item.label}>
                {item.label.replace('–<', '–')}
                <span><i style={{ width: ratio(item.count, largest) + '%' }} /></span>
                <strong>{number.format(item.count)}</strong>
              </span>
            ))}
          </span>
        </ReportCard>
      </div>
      <dialog ref={dialog} className="tp-dialog" aria-labelledby="tp-report-title">
        <div className="tp-dialog-head">
          <h2 id="tp-report-title">All-Time Loan Report</h2>
          <button type="button" aria-label="Close report" onClick={() => dialog.current?.close()}><X size={18} /></button>
        </div>
        <p>Each loan with a task you can see counts once across all your queues. This snapshot includes completed work, excludes test requests and stays the same when you search or filter.</p>
        <Breakdown title={number.format(totalLoans) + (totalLoans === 1 ? ' loan' : ' loans')} items={activity} total={totalLoans} />
        <p>A loan is open if any visible task is open. Completed refers to task completion, regardless of funding status.</p>
        {!!programs.length && <Breakdown title="Loan Purpose" items={programs} total={totalLoans} />}
        <section className="tp-breakdown">
          <h3>Loan Volume</h3>
          <div><span>Total volume</span><strong>{exact(totalVolume)}</strong></div>
          <div><span>Average loan</span><strong>{exact(averageAmount)}</strong></div>
        </section>
        <p>Volume, average and amount ranges include only loans with a recorded amount above zero ({number.format(loansWithAmount)} of {number.format(totalLoans)}).</p>
        <Breakdown title="Loans by Amount" items={amounts} total={loansWithAmount} />
      </dialog>
    </>
  );
}

export function TasksPilotHeader({ role, totalTaskCountLabel, summary }: Props) {
  const [visible, setVisible] = useState(true);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  return (
    <header className="tp-header">
      <div className="tp-heading">
        <h1 className="app-page-title">Tasks</h1>
        <span className="tp-count">{totalTaskCountLabel}</span>
        <div className="tp-actions">
          {role === 'ADMIN_III' && <Link href="/admin/arive" className="app-btn-secondary">Arive integration settings</Link>}
          <button type="button" className="app-btn-secondary" aria-expanded={visible} aria-controls="tp-report" onClick={() => setVisible(!visible)}>
            <ChartNoAxesColumn size={16} /> All-Time Loan Report {visible ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {visible && (
            <button type="button" className="app-btn-secondary" title="Refresh tasks and report" aria-label="Refresh tasks and report"
              disabled={pending || summary === undefined} onClick={() => startTransition(() => router.refresh())}>
              <RefreshCw size={14} className={pending ? 'animate-spin' : undefined} />
            </button>
          )}
        </div>
      </div>
      <div id="tp-report" hidden={!visible}>
        {summary === undefined ? (
          <div className="tp-stats" aria-label="Loading loan report" aria-busy="true">
            {[1, 2, 3, 4].map(n => <div className="tp-card motion-safe:animate-pulse" key={n} />)}
          </div>
        ) : summary === null ? (
          <p role="status" className="tp-muted">Loan report unavailable. You can still use your tasks or refresh the report.</p>
        ) : <LoanReport data={summary} />}
      </div>
    </header>
  );
}
