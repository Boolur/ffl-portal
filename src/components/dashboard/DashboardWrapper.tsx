'use client';

import { PortalLoadingState } from '@/components/layout/PortalLoadingState';

import React from 'react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { LoanOfficerDashboard } from '@/components/dashboard/LoanOfficerDashboard';
import { DisclosureOverview } from '@/components/dashboard/DisclosureOverview';
import { QcOverview } from '@/components/dashboard/QcOverview';
import { ProcessorPipelineOverview } from '@/components/dashboard/ProcessorPipelineOverview';
import { useImpersonation } from '@/lib/impersonation';
import { isAdmin } from '@/lib/adminTiers';
import { UserRole } from '@prisma/client';
import type { DashboardSummary, DashboardRequestPage } from '@/lib/dashboardSummary';
import { loadDashboardSnapshot } from '@/app/actions/dashboardActions';
import { usePortalRefresh } from '@/lib/usePortalRefresh';
import { PortalMedia } from '@/components/media/PortalMedia';
import type { MediaFeed } from '@/lib/media';

type DashboardWrapperProps = {
  mediaEnabled?: boolean;
  initialFeed?: Promise<MediaFeed | null>;
  summary: DashboardSummary;
  recentRequests: DashboardRequestPage;
  loanOfficerOptions?: Array<{
    id: string;
    name: string;
  }>;
  lenderOptions?: Array<{
    id: string;
    name: string;
  }>;
  user: {
    id?: string;
    name: string;
    role: string;
    email?: string;
    loQcTwoRowPilot?: boolean;
    officerSubmissionPilot?: boolean;
    loDisclosureSubmissionEnabled?: boolean;
    loQcSubmissionEnabled?: boolean;
  };
};

function RequestStatus({ requests }: { requests: DashboardSummary['requests'] }) {
  const statuses = [
    { label: 'Pending', count: requests.pendingCount, dot: 'bg-amber-500' },
    { label: 'In Progress', count: requests.inProgressCount, dot: 'bg-blue-500' },
    { label: 'Completed', count: requests.completedCount, dot: 'bg-emerald-500' },
  ];
  return (
    <ul aria-label="Request Status" className="grid max-w-full grid-cols-3 divide-x divide-slate-200 rounded-xl border border-slate-200 bg-white py-2 text-xs font-medium text-slate-600 sm:flex">
      {statuses.map(({ label, count, dot }) => (
        <li key={label} className="flex flex-col items-center gap-0.5 px-2 text-center sm:flex-row sm:gap-1.5 sm:px-3.5">
          <span className="flex items-center gap-1.5 text-sm font-bold tabular-nums text-slate-900">
            <span aria-hidden="true" className={`size-1.5 rounded-full ${dot}`} />
            {count}
          </span>
          {label}
        </li>
      ))}
    </ul>
  );
}

function DashboardContent({
  mediaEnabled,
  initialFeed,
  summary: initialSummary,
  recentRequests: initialRecentRequests,
  user,
  loanOfficerOptions = [],
  lenderOptions = [],
}: DashboardWrapperProps) {
  const { activeRole } = useImpersonation();
  const [snapshot, setSnapshot] = React.useState({ summary: initialSummary, recentRequests: initialRecentRequests });
  React.useEffect(() => {
    setSnapshot({ summary: initialSummary, recentRequests: initialRecentRequests });
  }, [initialSummary, initialRecentRequests]);
  const { summary, recentRequests } = snapshot;
  const { error, refresh } = usePortalRefresh('overview', loadDashboardSnapshot, result => {
    if (result.userId === user.id && result.role === user.role) setSnapshot(result);
  }, activeRole === user.role && activeRole !== UserRole.PROCESSOR_SR && activeRole !== UserRole.PROCESSING_MANAGER,
  JSON.stringify([initialSummary, initialRecentRequests]));
  const roleContent: Record<string, { title: string; subtitle: string }> = {
    [UserRole.LOAN_OFFICER]: {
      title: 'Overview',
      subtitle: 'Quick snapshot of your active requests and task workload.',
    },
    [UserRole.LOA]: {
      title: 'LO Assistant Overview',
      subtitle: 'Submit requests and monitor pipeline activity across all loan officers.',
    },
    // Admins (all tiers) share the Manager overview verbatim so the Overview
    // screen is one consistent experience for every leadership role.
    [UserRole.ADMIN]: {
      title: 'Desk Overview',
      subtitle: 'Monitor both Disclosure and Jr Processing queues in one view.',
    },
    [UserRole.ADMIN_I]: {
      title: 'Desk Overview',
      subtitle: 'Monitor both Disclosure and Jr Processing queues in one view.',
    },
    [UserRole.ADMIN_II]: {
      title: 'Desk Overview',
      subtitle: 'Monitor both Disclosure and Jr Processing queues in one view.',
    },
    [UserRole.ADMIN_III]: {
      title: 'Desk Overview',
      subtitle: 'Monitor both Disclosure and Jr Processing queues in one view.',
    },
    [UserRole.MANAGER]: {
      title: 'Desk Overview',
      subtitle: 'Monitor both Disclosure and Jr Processing queues in one view.',
    },
    [UserRole.DISCLOSURE_SPECIALIST]: {
      title: 'Disclosure Queue',
      subtitle: 'Focus on disclosure-related tasks and due dates.',
    },
    [UserRole.VA]: {
      title: 'VA Desk',
      subtitle: 'Work all VA queues (Title, Payoff, Appraisal) in one view.',
    },
    [UserRole.VA_TITLE]: {
      title: 'VA Queue (Title)',
      subtitle: 'Complete Title tasks and upload proof before finishing.',
    },
    [UserRole.VA_PAYOFF]: {
      title: 'VA Queue (Payoff)',
      subtitle: 'Complete Payoff tasks and upload proof before finishing.',
    },
    [UserRole.VA_APPRAISAL]: {
      title: 'Appraisal Specialist Queue',
      subtitle: 'Complete Appraisal Specialist tasks and upload proof before finishing.',
    },
    [UserRole.QC]: {
      title: 'Retired QC Queue',
      subtitle: 'QC has been retired from active task queues.',
    },
    [UserRole.PROCESSOR_JR]: {
      title: 'Jr Processing Queue',
      subtitle: 'Review and complete processing requests.',
    },
    [UserRole.PROCESSOR_SR]: {
      title: 'Sr Processor Dashboard',
      subtitle: 'Monitor your assigned pipeline, restructures, and fundings.',
    },
    [UserRole.PROCESSING_MANAGER]: {
      title: 'Processing Management',
      subtitle: 'Oversee every Jr and Sr Processor file from submission through funding or adverse action.',
    },
  };

  const currentRoleContent = roleContent[activeRole] || {
    title: 'Overview',
    subtitle: 'Manage your assigned work and activity.',
  };
  if (activeRole !== user.role) return <PortalLoadingState label="Opening your workspace" />;
  const isLoanDashboard = activeRole === UserRole.LOAN_OFFICER || activeRole === UserRole.LOA;
  const compactRequests = isLoanDashboard && mediaEnabled;
  const heading = (
    <>
      <h1 className="app-page-title">{currentRoleContent.title}</h1>
      <p className="app-page-subtitle">{currentRoleContent.subtitle}</p>
    </>
  );
  return (
    <>
      <div className="app-page-header">
        {compactRequests ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>{heading}</div>
            <RequestStatus requests={summary.requests} />
          </div>
        ) : heading}
      </div>
      {error && <p role="status" className="text-xs text-muted-foreground">{error} <button type="button" className="app-btn-secondary" onClick={refresh}>Retry</button></p>}

      {isLoanDashboard && (
        <LoanOfficerDashboard
          compactRequests={compactRequests}
          key={JSON.stringify([user.id, activeRole, Boolean(user.officerSubmissionPilot)])}
          pilotOfficer={user.officerSubmissionPilot && user.id && activeRole === UserRole.LOAN_OFFICER ? { id: user.id, name: user.name } : undefined}
          recentRequests={recentRequests}
          requestSummary={summary.requests}
          scopeKey={`${user.id}:${activeRole}`}
          isLoanOfficerAssistant={activeRole === UserRole.LOA}
          loanOfficerOptions={loanOfficerOptions}
          lenderOptions={lenderOptions}
          disclosureEnabled={user.loDisclosureSubmissionEnabled ?? true}
          qcEnabled={user.loQcSubmissionEnabled ?? true}
        />
      )}

      {(activeRole === UserRole.MANAGER || isAdmin(activeRole)) && (
        <div className="space-y-8">
          <section className="space-y-4">
            <div className="app-page-header">
              <h2 className="app-page-title">Disclosure Desk</h2>
              <p className="app-page-subtitle">Live disclosure request workload and status mix.</p>
            </div>
            <DisclosureOverview summary={summary.disclosure} />
          </section>
          <section className="space-y-4">
            <div className="app-page-header">
              <h2 className="app-page-title">Jr Processing Desk</h2>
              <p className="app-page-subtitle">Live processing request workload and status mix.</p>
            </div>
            <QcOverview summary={summary.processing} />
          </section>
        </div>
      )}

      {activeRole === UserRole.PROCESSOR_JR && (
        <QcOverview summary={summary.processing} personalStarted />
      )}

      {(activeRole === UserRole.PROCESSOR_SR ||
        activeRole === UserRole.PROCESSING_MANAGER) && (
        <ProcessorPipelineOverview />
      )}

      {activeRole === UserRole.DISCLOSURE_SPECIALIST && (
        <DisclosureOverview summary={summary.disclosure} />
      )}

      {activeRole === UserRole.QC && <QcOverview summary={summary.processing} />}
      {mediaEnabled && <div className="mt-8"><PortalMedia initialFeed={initialFeed} /></div>}
    </>
  );
}

export function DashboardWrapper(props: DashboardWrapperProps) {
  const { activeRole } = useImpersonation();
  // A session refresh can switch an open dashboard to Media before the server
  // page is replaced. Unmount the loan workspace and its refresh subscriptions.
  if (activeRole === UserRole.MEDIA) return <PortalMedia editor />;

  return (
    <DashboardShell user={props.user}>
      <DashboardContent key={`${props.user.id}:${props.user.role}`} {...props} />
    </DashboardShell>
  );
}
