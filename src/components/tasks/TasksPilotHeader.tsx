'use client';

import React, { useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowUpRight, ChartNoAxesColumn, ChevronDown, ChevronUp, CircleDollarSign, House, Layers, ListChecks, RefreshCw, X } from 'lucide-react';
import type { TaskLoanSummary } from '@/lib/taskLoanSummary';
import './tasks-pilot.css';

type Group = { label: string; count: number };
type ReportName = 'Loan Activity' | 'Loan Volume' | 'Loan Purpose' | 'Loan Type' | 'Loans by Amount';
type Props = {
  role: string;
  totalTaskCountLabel: string;
  summary?: TaskLoanSummary | null;
};

const colors = ['#2763d7', '#13a58e', '#8463d6', '#e7a135', '#389fcc', '#df7781', '#94a3b8'];
const typeColors = ['#0a9292', '#506bd9', '#e6a332', '#9869cf', '#3c9de2', '#e27b80'];
const shortLabels: Record<string, string> = {
  Conventional: 'Conv.', 'Rate and Term': 'Rate/term', Unspecified: 'Unspec.',
};
const number = new Intl.NumberFormat('en-US');
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const exactMoney = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const ratio = (n: number, total: number) => total > 0 ? (100 * n / total) : 0;
const exact = (amount: number | null) => amount === null ? 'Unavailable' : exactMoney.format(amount);
const dollars = (n: number | null) => n === null ? '—' : n >= 1e9 ? '$' + compact.format(n) : money.format(n);

function ReportCard({ name, icon, open, children }: {
  name: ReportName;
  icon: React.ReactNode;
  open: (name: ReportName) => void;
  children: React.ReactNode;
}) {
  return (
    <button type="button" className="tp-card" aria-label={'View all-time loan report for ' + name} aria-haspopup="dialog" onClick={() => open(name)}>
      <span className="tp-card-title">{icon}{name}<ArrowUpRight size={15} /></span>
      {children}
    </button>
  );
}

function MixCard({ name, groups, total, open }: {
  name: 'Loan Purpose' | 'Loan Type';
  groups: Group[];
  total: number;
  open: (name: ReportName) => void;
}) {
  // The server orders categories by count. Preserve the total on the card and
  // leave every individual category available in the expanded report.
  const items = groups.length <= 6 ? groups : [
    ...groups.slice(0, 5),
    { label: 'Remaining', count: groups.slice(5).reduce((n, group) => n + group.count, 0) },
  ];
  const palette = name === 'Loan Type' ? typeColors : colors;
  const swatch = (label: string, i: number) => label === 'Unspecified' ? '#94a3b8' : palette[i];
  return (
    <ReportCard name={name} icon={name === 'Loan Type' ? <House size={16} /> : <Layers size={16} />} open={open}>
      <span className="tp-stack" aria-hidden="true">
        {items.map(({ label, count }, i) => <i key={label} style={{ flex: count, background: swatch(label, i) }} />)}
      </span>
      {items.length ? (
        <span className="tp-key tp-mix">
          {items.map(({ label, count }, i) => (
            <span key={label} title={label + ' · ' + number.format(count)}>
              <i style={{ background: swatch(label, i) }} />
              {shortLabels[label] ? (
                <><span className="tp-long-label">{label}</span><span className="tp-short-label">{shortLabels[label]}</span></>
              ) : label}
              <strong>{number.format(count)}</strong>
            </span>
          ))}
        </span>
      ) : <span className="tp-muted">{total ? 'Loan types unavailable' : 'No loans in your queues yet'}</span>}
    </ReportCard>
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

function PurposeExamples({ examples }: { examples: NonNullable<TaskLoanSummary['purposeExamples']> }) {
  return (
    <details className="tp-examples">
      <summary>Examples from your loans with a blank purpose field</summary>
      <p>You’re the primary loan officer on these files. The report uses the task purpose shown below. A dash means the purpose remains Unspecified.</p>
      <div>
        <table aria-label="Task purpose examples">
          <thead>
            <tr><th>Loan</th><th>First task</th><th>Task purpose</th><th>Loan type</th></tr>
          </thead>
          <tbody>
            {examples.map(({ initials, ending, date, purpose, type }, i) => (
              <tr key={i}>
                <th scope="row">{initials} <span>••••{ending}</span></th>
                <td>{date}</td><td>{purpose || '—'}</td><td>{type}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function LoanReport({ data }: { data: TaskLoanSummary }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState<ReportName>('Loan Activity');
  const open = (name: ReportName) => {
    setSelected(name);
    dialog.current?.showModal();
    if (dialog.current) dialog.current.scrollTop = 0;
  };
  const { totalLoans, openLoans, completedLoans, programs, types, totalVolume, loansWithAmount, averageAmount, amounts } = data;
  const activity = [{ label: 'Open tasks', count: openLoans }, { label: 'All tasks complete', count: completedLoans }];
  const largest = Math.max(...amounts.map(a => a.count), 1);
  const openShare = ratio(openLoans, totalLoans);
  const details: Record<ReportName, React.ReactNode> = {
    'Loan Activity': (
      <>
        <Breakdown title={number.format(totalLoans) + (totalLoans === 1 ? ' loan' : ' loans')} items={activity} total={totalLoans} />
        <p>A loan is open if any visible task is open. Completed refers to task completion, regardless of funding status.</p>
      </>
    ),
    'Loan Purpose': !!programs.length && (
      <>
        <Breakdown title="Loan Purpose" items={programs} total={totalLoans} />
        {data.purposesFromTasks === null ? (
          <p>Task purposes are unavailable. This breakdown uses only the loan records.</p>
        ) : data.purposesFromTasks > 0 && (
          <p>For {number.format(data.purposesFromTasks)} {data.purposesFromTasks === 1 ? 'loan' : 'loans'} with a blank purpose field, the report uses the purpose saved on the task.</p>
        )}
        {!!data.purposeExamples?.length && <PurposeExamples examples={data.purposeExamples} />}
      </>
    ),
    'Loan Type': types.length ? <Breakdown title="Loan Type" items={types} total={totalLoans} />
      : !!totalLoans && <p>Loan types unavailable</p>,
    'Loan Volume': (
      <>
        <section className="tp-breakdown">
          <h3>Loan Volume</h3>
          <div><span>Total volume</span><strong>{exact(totalVolume)}</strong></div>
          <div><span>Average loan</span><strong>{exact(averageAmount)}</strong></div>
        </section>
        <p>Volume, average and amount ranges include only loans with a recorded amount above zero ({number.format(loansWithAmount)} of {number.format(totalLoans)}).</p>
      </>
    ),
    'Loans by Amount': <Breakdown title="Loans by Amount" items={amounts} total={loansWithAmount} />,
  };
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
        <MixCard name="Loan Purpose" groups={programs} total={totalLoans} open={open} />
        <MixCard name="Loan Type" groups={types} total={totalLoans} open={open} />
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
        {details[selected]}
        {Object.entries(details).map(([name, detail]) => name !== selected && <React.Fragment key={name}>{detail}</React.Fragment>)}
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
            {[1, 2, 3, 4, 5].map(n => <div className="tp-card motion-safe:animate-pulse" key={n} />)}
          </div>
        ) : summary === null ? (
          <p role="status" className="tp-muted">Loan report unavailable. You can still use your tasks or refresh the report.</p>
        ) : <LoanReport data={summary} />}
      </div>
    </header>
  );
}
