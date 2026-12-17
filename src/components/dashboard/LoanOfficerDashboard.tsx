import React, { useState } from 'react';
import { ArrowUpRight, ClipboardCheck, ShieldCheck } from 'lucide-react';
import { NewTaskModal } from '@/components/loanOfficer/NewTaskModal';
import type { DashboardSummary, DashboardRequestPage } from '@/lib/dashboardSummary';
import { RecentDashboardRequests } from './RecentDashboardRequests';
import styles from './CompactOverview.module.css';

type RequestType = 'PLUS_ONE' | 'DISCLOSURES' | 'QC';

type LoanOfficerDashboardProps = {
  compactRequests?: boolean;
  pilotOfficer?: { id: string; name: string };
  recentRequests: DashboardRequestPage;
  requestSummary: DashboardSummary['requests'];
  scopeKey: string;
  isLoanOfficerAssistant?: boolean;
  loanOfficerOptions?: Array<{
    id: string;
    name: string;
  }>;
  lenderOptions?: Array<{
    id: string;
    name: string;
  }>;
  disclosureEnabled?: boolean;
  qcEnabled?: boolean;
};

function CompactRequests({
  openTaskModal, disclosureEnabled, qcEnabled, pilotOfficer,
}: Pick<LoanOfficerDashboardProps, 'disclosureEnabled' | 'qcEnabled' | 'pilotOfficer'> & {
  openTaskModal: (type: RequestType) => void;
}) {
  const actions = [
    {
      type: 'PLUS_ONE', title: 'Submit +1', hint: 'Log a new client',
      enabled: true, icon: <b>+1</b>, color: styles.mint,
    },
    {
      type: 'DISCLOSURES', title: 'Submit for Disclosures', hint: 'Send initial documents',
      enabled: disclosureEnabled, icon: <ClipboardCheck size={22} />, color: styles.blue,
    },
    {
      type: 'QC', title: 'Submit for Processing',
      hint: pilotOfficer ? 'Send a Pilot test file' : 'Send a complete file',
      enabled: qcEnabled, icon: <ShieldCheck size={22} />, color: styles.violet,
    },
  ] as const;

  return (
    <div className={`${styles.requests} ${styles.actions}`} role="group" aria-label="Submit a request">
      <div className={styles.grid}>
        {actions.map(({ type, title, hint, enabled, icon, color }) => {
          // Only ordinary helper text may collapse on small screens.
          const showNotice = !enabled || (type === 'QC' && pilotOfficer);
          return (
            <button
              key={type}
              type="button"
              className={styles.tile}
              disabled={!enabled}
              title={enabled ? title : `${title} is disabled for this user by Admin.`}
              onClick={enabled ? () => openTaskModal(type) : undefined}
            >
              <span className={`${styles.icon} ${color}`} aria-hidden="true">{icon}</span>
              <span className={styles.copy}>
                <strong>{title}</strong>
                <span className={showNotice ? undefined : styles.hint}>
                  {enabled ? hint : 'Disabled by Admin'}
                </span>
              </span>
              {enabled && <ArrowUpRight aria-hidden="true" className={styles.arrow} size={17} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function LoanOfficerDashboard({
  compactRequests = false,
  pilotOfficer,
  recentRequests,
  requestSummary,
  scopeKey,
  isLoanOfficerAssistant = false,
  loanOfficerOptions = [],
  lenderOptions = [],
  disclosureEnabled = true,
  qcEnabled = false,
}: LoanOfficerDashboardProps) {
  const [showNewTask, setShowNewTask] = useState(false);
  const [initialTaskType, setInitialTaskType] = useState<RequestType>('DISCLOSURES');
  const { pendingCount, inProgressCount, completedCount } = requestSummary;

  const openTaskModal = (type: RequestType) => {
    setInitialTaskType(type);
    setShowNewTask(true);
  };

  return (
    <div className="space-y-8">
      {/* Primary Action Cards */}
      {compactRequests ? (
        <CompactRequests
          openTaskModal={openTaskModal}
          disclosureEnabled={disclosureEnabled}
          qcEnabled={qcEnabled}
          pilotOfficer={pilotOfficer}
        />
      ) : (
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <button
          type="button"
          onClick={() => openTaskModal('PLUS_ONE')}
          title="Submit +1"
          className="group relative flex flex-col items-start p-6 sm:p-8 rounded-2xl border border-emerald-200 bg-white shadow-sm text-left overflow-hidden transition-all hover:shadow-md hover:border-emerald-300"
        >
          <div className="absolute top-0 right-0 p-8 opacity-10 transition-opacity group-hover:opacity-15">
            <span className="block text-7xl font-black tracking-tight text-emerald-500">+1</span>
          </div>
          <div className="w-14 h-14 rounded-xl flex items-center justify-center mb-6 bg-emerald-500 text-white shadow-sm transition-transform group-hover:scale-105">
            <span className="text-lg font-black tracking-tight">+1</span>
          </div>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <h3 className="text-xl sm:text-2xl font-bold text-slate-900">
              Submit +1
            </h3>
            <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-emerald-700">
              Active
            </span>
          </div>
          <p className="text-slate-500 mb-8 max-w-sm">
            Quickly log originated clients and files getting ready for disclosures or processing.
          </p>
          <div className="mt-auto w-full inline-flex items-center justify-center px-6 py-3 rounded-xl font-semibold bg-emerald-50 text-emerald-700 transition-colors group-hover:bg-emerald-500 group-hover:text-white">
            Start Request
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            if (!disclosureEnabled) return;
            openTaskModal('DISCLOSURES');
          }}
          disabled={!disclosureEnabled}
          title={
            disclosureEnabled
              ? 'Submit for Disclosures'
              : 'Submit for Disclosures is disabled for this user by Admin.'
          }
          className={`group relative flex flex-col items-start p-6 sm:p-8 rounded-2xl border shadow-sm text-left overflow-hidden ${
            disclosureEnabled
              ? 'border-blue-200 bg-white hover:shadow-md hover:border-blue-300 transition-all'
              : 'border-slate-200 bg-slate-50/70 cursor-not-allowed'
          }`}
        >
          <div className={`absolute top-0 right-0 p-8 ${disclosureEnabled ? 'opacity-5 group-hover:opacity-10 transition-opacity' : 'opacity-5'}`}>
            <ClipboardCheck className={`w-32 h-32 ${disclosureEnabled ? 'text-blue-600' : 'text-slate-500'}`} />
          </div>
          <div className={`w-14 h-14 rounded-xl flex items-center justify-center mb-6 shadow-sm ${
            disclosureEnabled ? 'bg-blue-600 text-white group-hover:scale-105 transition-transform' : 'bg-slate-200 text-slate-500'
          }`}>
            <ClipboardCheck className="w-7 h-7" />
          </div>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <h3 className={`text-xl sm:text-2xl font-bold ${disclosureEnabled ? 'text-slate-900' : 'text-slate-700'}`}>
              Submit for Disclosures
            </h3>
            <span className="inline-flex items-center rounded-full border border-slate-300 bg-white px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-slate-500">
              {disclosureEnabled ? 'Active' : 'Disabled'}
            </span>
          </div>
          <p className="text-slate-500 mb-8 max-w-sm">
            Send loan information and initial documents to the Disclosure Team for processing.
          </p>
          <div className={`mt-auto w-full inline-flex items-center justify-center px-6 py-3 rounded-xl font-semibold ${
            disclosureEnabled
              ? 'bg-blue-50 text-blue-700 group-hover:bg-blue-600 group-hover:text-white transition-colors'
              : 'bg-slate-200 text-slate-500'
          }`}>
            {disclosureEnabled ? 'Start Request' : 'Disabled by Admin'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            if (!qcEnabled) return;
            openTaskModal('QC');
          }}
          disabled={!qcEnabled}
          title={qcEnabled ? 'Submit for Processing' : 'Submit for Processing is disabled for this user by Admin.'}
          className={`group relative flex flex-col items-start p-6 sm:p-8 rounded-2xl border shadow-sm text-left overflow-hidden ${
            qcEnabled
              ? 'border-violet-200 bg-white hover:shadow-md hover:border-violet-300 transition-all'
              : 'border-slate-200 bg-slate-50/70 cursor-not-allowed'
          }`}
        >
          <div className={`absolute top-0 right-0 p-8 ${qcEnabled ? 'opacity-10' : 'opacity-5'}`}>
            <ShieldCheck className={`w-32 h-32 ${qcEnabled ? 'text-violet-600' : 'text-slate-500'}`} />
          </div>
          <div
            className={`w-14 h-14 rounded-xl flex items-center justify-center mb-6 shadow-sm ${
              qcEnabled ? 'bg-violet-600 text-white' : 'bg-slate-200 text-slate-500'
            }`}
          >
            <ShieldCheck className="w-7 h-7" />
          </div>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <h3 className={`text-xl sm:text-2xl font-bold ${qcEnabled ? 'text-slate-900' : 'text-slate-700'}`}>
              Submit for Processing
            </h3>
            <span className="inline-flex items-center rounded-full border border-slate-300 bg-white px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-slate-500">
              {qcEnabled ? 'Active' : 'Disabled'}
            </span>
          </div>
          <p className="text-slate-500 mb-8 max-w-sm">
            {pilotOfficer ? 'Submit a Pilot test file with its Arive status and supporting documents.' : 'Send a completed loan file to the Jr Processing team for review and completion.'}
          </p>
          <div
            className={`mt-auto w-full inline-flex items-center justify-center px-6 py-3 rounded-xl font-semibold ${
              qcEnabled
                ? 'bg-violet-50 text-violet-700 group-hover:bg-violet-600 group-hover:text-white transition-colors'
                : 'bg-slate-200 text-slate-500'
            }`}
          >
            {qcEnabled ? 'Start Request' : 'Disabled by Admin'}
          </div>
        </button>
      </div>
      )}

      {!compactRequests && <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between">
            <h3 className="text-slate-500 text-sm font-medium">Pending Requests</h3>
            <span className="bg-amber-50 text-amber-700 text-xs px-2 py-1 rounded-full font-medium border border-amber-100">Open</span>
          </div>
          <p className="text-3xl font-bold text-slate-900 mt-2">{pendingCount}</p>
          <p className="text-xs text-slate-500 mt-1">Awaiting action</p>
        </div>

        <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between">
            <h3 className="text-slate-500 text-sm font-medium">In Progress</h3>
            <span className="bg-blue-50 text-blue-700 text-xs px-2 py-1 rounded-full font-medium border border-blue-100">Working</span>
          </div>
          <p className="text-3xl font-bold text-slate-900 mt-2">{inProgressCount}</p>
          <p className="text-xs text-slate-500 mt-1">Currently being processed</p>
        </div>

        <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between">
            <h3 className="text-slate-500 text-sm font-medium">Completed</h3>
            <span className="bg-green-50 text-green-700 text-xs px-2 py-1 rounded-full font-medium border border-green-100">Done</span>
          </div>
          <p className="text-3xl font-bold text-slate-900 mt-2">{completedCount}</p>
          <p className="text-xs text-slate-500 mt-1">Finished requests</p>
        </div>
      </div>}

      {!compactRequests && <RecentDashboardRequests
        key={scopeKey}
        initialPage={recentRequests}
        total={requestSummary.total}
      />}

      <NewTaskModal
        leadershipTest={Boolean(pilotOfficer && initialTaskType === 'QC')}
        submittingOfficer={initialTaskType === 'QC' ? pilotOfficer : undefined}
        open={showNewTask}
        onClose={() => setShowNewTask(false)}
        isLoanOfficerAssistant={isLoanOfficerAssistant}
        loanOfficerOptions={loanOfficerOptions}
        lenderOptions={lenderOptions}
        initialType={initialTaskType}
        disclosureEnabled={disclosureEnabled}
        qcEnabled={qcEnabled}
      />
    </div>
  );
}
