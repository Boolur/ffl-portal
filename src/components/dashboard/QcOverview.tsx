'use client';

import Link from 'next/link';
import type { DeskSummary } from '@/lib/dashboardSummary';
import { AdminDesk } from './AdminDesk';
import {
  Inbox,
  Clock,
  MessageSquareWarning,
  CheckCircle2,
  ArrowRight,
  BellRing,
} from 'lucide-react';

export function QcOverview({ summary, personalStarted = false, deskView }: {
  summary: DeskSummary;
  personalStarted?: boolean;
  deskView?: 'team' | 'officer';
}) {
  const { newCount, startedCount, waitingMissingCount, loRespondedCount, completedCount } = summary;

  const officer = deskView === 'officer';
  const active = [
    {
      id: 'qc-new',
      deskLabel: officer ? 'Submitted' : 'New requests',
      title: officer ? 'Submitted for Processing' : 'New Processing Requests',
      chipLabel: 'New',
      chipClassName: 'border-blue-200 bg-blue-50 text-blue-700 shadow-sm',
      icon: Inbox,
      iconClassName: 'bg-blue-100 text-blue-600',
      subtitle: 'Newly submitted processing files ready for first review.',
      count: newCount,
      href: officer ? '/tasks?bucket=submitted-qc' : '/tasks?bucket=qc-new',
    },
    {
      id: 'qc-started',
      deskLabel: personalStarted ? 'My active files' : 'In progress',
      title: personalStarted ? 'My Started Processing Requests' : 'Started Processing Requests',
      chipLabel: personalStarted ? 'My Started' : 'Started',
      chipClassName: 'border-sky-200 bg-sky-50 text-sky-700 shadow-sm',
      icon: Clock,
      iconClassName: 'bg-sky-100 text-sky-600',
      subtitle: personalStarted
        ? 'Files you already started and need to continue working.'
        : 'Files claimed by Jr Processing and currently in progress.',
      count: startedCount,
      href: officer ? '/tasks?bucket=submitted-qc' : '/tasks?bucket=qc-started',
    },
    {
      id: 'qc-waiting-missing',
      deskLabel: officer ? 'Action required' : 'Waiting on LO',
      title: 'Waiting Missing/Incomplete',
      chipLabel: 'Pending LO',
      chipClassName: 'border-amber-200 bg-amber-50 text-amber-700 shadow-sm',
      icon: Clock,
      iconClassName: 'bg-amber-100 text-amber-600',
      subtitle: 'Waiting for the loan officer to send missing or corrected items.',
      count: waitingMissingCount,
      href: officer ? '/tasks?bucket=action-required-qc' : '/tasks?bucket=qc-waiting-missing',
    },
    {
      id: 'qc-lo-responded',
      deskLabel: officer ? 'Returned to desk' : 'LO replied',
      title: officer ? 'Returned to Processing' : 'LO Responded (Review)',
      chipLabel: 'Needs Review',
      chipClassName: 'border-violet-200 bg-violet-50 text-violet-700 shadow-sm',
      icon: MessageSquareWarning,
      iconClassName: 'bg-violet-100 text-violet-600',
      subtitle: officer ? 'The updated file is back with Jr Processing for review.' : 'The loan officer replied. Review the updated file.',
      count: loRespondedCount,
      href: officer ? '/tasks?bucket=returned-to-qc' : '/tasks?bucket=qc-lo-responded',
    },
  ];
  const completed = {
    id: 'qc-completed-requests',
    title: 'Completed Processing Requests',
    chipLabel: 'Completed',
    chipClassName: 'border-emerald-200 bg-emerald-50 text-emerald-700 shadow-sm',
    icon: CheckCircle2,
    iconClassName: 'bg-emerald-100 text-emerald-600',
    subtitle: 'Processing flow finished and marked complete.',
    count: completedCount,
    href: officer ? '/tasks?bucket=qc-completed' : '/tasks?bucket=qc-completed-requests',
  };

  if (deskView) return <AdminDesk title="Jr Processing Desk" active={active} completed={completed} />;
  const cards = [...active, completed];

  return (
    <div className="space-y-6">
      <Link
        href={startedCount > 0 ? '/tasks?bucket=qc-started' : '/tasks?bucket=qc-new'}
        className="group relative flex items-center justify-between overflow-hidden rounded-2xl border border-violet-200 bg-gradient-to-r from-violet-50 to-indigo-50/50 p-5 shadow-sm transition-all hover:shadow-md hover:border-violet-300"
      >
        <div className="absolute -left-6 -top-6 h-24 w-24 rounded-full bg-violet-400 opacity-10 blur-2xl group-hover:opacity-20 transition-opacity"></div>
        <div className="relative flex items-center gap-4">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-white shadow-sm ring-1 ring-violet-100">
            <BellRing
              className={`h-6 w-6 ${newCount > 0 ? 'text-violet-600 animate-pulse' : 'text-slate-400'}`}
            />
          </div>
          <div>
            <p className="text-lg font-extrabold tracking-tight text-violet-950">New Processing Requests in Queue</p>
            <p className="text-sm font-medium text-violet-800/80">
              {startedCount > 0
                ? personalStarted
                  ? `${startedCount} started request${startedCount === 1 ? '' : 's'} waiting in your personal queue.`
                  : `${startedCount} started request${startedCount === 1 ? '' : 's'} currently in progress.`
                : newCount > 0
                ? `${newCount} request${newCount === 1 ? '' : 's'} ready for first review.`
                : 'No new processing requests waiting right now.'}
            </p>
          </div>
        </div>
        <div className="relative flex items-center gap-4">
          <span className="inline-flex h-10 min-w-10 items-center justify-center rounded-full bg-white px-3 text-lg font-black text-violet-700 shadow-sm ring-1 ring-violet-100">
            {startedCount > 0 ? startedCount : newCount}
          </span>
          <div className="flex h-8 w-8 items-center justify-center rounded-full bg-violet-100 text-violet-600 opacity-0 transition-all group-hover:opacity-100 group-hover:translate-x-1">
            <ArrowRight className="h-4 w-4" />
          </div>
        </div>
      </Link>

      <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-5">
        {cards.map((card) => (
          <Link
            key={card.id}
            href={card.href}
            className="group relative flex flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-lg hover:border-violet-300 hover:ring-1 hover:ring-violet-100"
          >
            <div className="absolute -right-8 -top-8 h-32 w-32 rounded-full bg-slate-50 opacity-50 blur-3xl group-hover:bg-violet-50 transition-colors"></div>

            <div className="relative mb-4 flex items-start justify-between gap-3">
              <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${card.iconClassName} shadow-sm ring-1 ring-black/5`}>
                <card.icon className="h-5 w-5" />
              </div>
              <span className="inline-flex h-8 min-w-8 items-center justify-center rounded-full bg-slate-50 px-2.5 text-sm font-bold text-slate-700 ring-1 ring-slate-200/60 group-hover:bg-white group-hover:text-violet-700 group-hover:ring-violet-200 transition-colors">
                {card.count}
              </span>
            </div>

            <div className="relative flex-1">
              <h3 className="mb-2 text-sm font-extrabold leading-snug tracking-tight text-slate-900 group-hover:text-violet-950 transition-colors">
                {card.title}
              </h3>
              <span
                className={`mb-3 inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${card.chipClassName}`}
              >
                {card.chipLabel}
              </span>
              <p className="text-xs font-medium leading-relaxed text-slate-500 line-clamp-2">
                {card.subtitle}
              </p>
            </div>

            <div className="relative mt-5 flex items-center text-xs font-bold text-violet-600 opacity-0 transition-all group-hover:opacity-100">
              Open in Tasks
              <ArrowRight className="ml-1.5 h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
