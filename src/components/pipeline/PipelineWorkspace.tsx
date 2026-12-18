'use client';

import { Activity, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useSession } from 'next-auth/react';
import Link from 'next/link';
import { BarChart3, CheckCircle2, FlaskConical, Settings2, Sheet, UserRound } from 'lucide-react';
import pilotStyles from './PipelinePilot.module.css';
import { UserRole } from '@prisma/client';
import { isAdminIII } from '@/lib/adminTiers';
import type { PipelineReport } from '@/app/actions/pipelineReportingActions';
import { getProcessingPipelineWorkspace, type ProcessingPipelineWorkspaceData } from '@/app/actions/pipelineWorkspaceActions';
import { createPipelineRefresh } from '@/lib/pipelineRefresh';
import { pipelineScopeMatches, readPipelineWorkspaceCache, setPipelineWorkspaceCachedTab } from '@/lib/pipelineWorkspaceCache';
import { PortalLoadingState } from '@/components/layout/PortalLoadingState';
import type { ProcessingPipelineViewSnapshot } from './ProcessingPipelineGrid';
const PipelinePage = dynamic(() => import('@/components/pipeline/PipelinePage').then((module) => module.PipelinePage), {
  loading: () => <PortalLoadingState label="Loading Pre-Processing" />,
});
const ProcessingPipelineGrid = dynamic(() => import('@/components/pipeline/ProcessingPipelineGrid').then((module) => module.ProcessingPipelineGrid), {
  loading: () => <PortalLoadingState label="Loading Processing" variant="compact" preview="table" />,
});

type Props = {
  cacheScope: string;
  pilotMode?: boolean;
  role: UserRole;
  initialReport: PipelineReport | null;
  initialWorkspace: ProcessingPipelineWorkspaceData | null;
  submissionConfig: {
    disclosureEnabled: boolean;
    qcEnabled: boolean;
    loanOfficerOptions: Array<{ id: string; name: string }>;
  } | null;
};

export function PipelineWorkspace(props: Props) {
  const { data: session, status } = useSession();
  if (status !== 'authenticated' || !pipelineScopeMatches(props.cacheScope, session?.user, props.pilotMode)) {
    return <PortalLoadingState label="Loading your pipeline" preview="table" />;
  }
  return <PipelineWorkspaceContent key={props.cacheScope} {...props} />;
}

function PipelineWorkspaceContent({
  cacheScope,
  pilotMode,
  role,
  initialReport,
  initialWorkspace,
  submissionConfig,
}: Props) {
  const isProcessingRole =
    role === UserRole.PROCESSOR_JR ||
    role === UserRole.PROCESSOR_SR ||
    role === UserRole.PROCESSING_MANAGER;
  const [restored] = useState(() => readPipelineWorkspaceCache<ProcessingPipelineViewSnapshot>(cacheScope));
  const [view, setView] = useState<'pre-processing' | 'processing'>(
    isProcessingRole || !initialReport ? 'processing' : restored?.snapshot.tab || 'pre-processing',
  );
  const [workspace, setWorkspace] = useState(restored?.snapshot.workspace || initialWorkspace);
  useEffect(() => setPipelineWorkspaceCachedTab(cacheScope, view), [cacheScope, view]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [needsReload, setNeedsReload] = useState(false);
  const loaderRef = useRef<ReturnType<typeof createPipelineRefresh<void, Awaited<ReturnType<typeof getProcessingPipelineWorkspace>>>> | null>(null);
  useEffect(() => {
    const loader = createPipelineRefresh<void, Awaited<ReturnType<typeof getProcessingPipelineWorkspace>>>({
      load: getProcessingPipelineWorkspace,
      onStart: () => { setLoading(true); setLoadError(''); },
      onSuccess: (result) => {
        if (result.success) setWorkspace(result);
        else setLoadError(result.error);
      },
      onError: (timedOut) => {
        setNeedsReload(timedOut);
        setLoadError(timedOut ? 'Loading took too long. Reload the page to reconnect.' : 'Unable to load Processing. Please try again.');
      },
      onIdle: () => setLoading(false),
    });
    loaderRef.current = loader;
    return () => { loader.dispose(); loaderRef.current = null; };
  }, []);
  useEffect(() => {
    if (view === 'processing' && !workspace && !loaderRef.current?.isBusy()) loaderRef.current?.request();
  }, [view, workspace]);
  const initialProcessing = workspace?.data;
  // The processing grid also serves non-Pilot staff. Require both the route
  // and its current dataset to be in Pilot before changing its presentation.
  const pilotDesign = pilotMode === true && initialProcessing?.pilotMode === true;

  return (
    <div className={pilotDesign ? pilotStyles.workspace : 'w-full space-y-6'}>
      {!isProcessingRole && initialReport && (
        <>
        <div className="inline-flex rounded-2xl border border-slate-200 bg-slate-50 p-1.5 shadow-sm" role="tablist" aria-label="Pipeline phase">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'pre-processing'}
            onClick={() => setView('pre-processing')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 ${
              view === 'pre-processing'
                ? 'bg-white text-slate-950 shadow-sm'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <BarChart3 className="h-4 w-4" />
            Pre-Processing
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'processing'}
            onClick={() => setView('processing')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 ${
              view === 'processing'
                ? 'bg-white text-slate-950 shadow-sm'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <Sheet className="h-4 w-4" />
            Processing
          </button>
        </div>
        {pilotDesign && view === 'pre-processing' && (
          <div className={pilotStyles.actions}>
            <span className={pilotStyles.pilot}><FlaskConical size={14} />Pilot · Live records</span>
            {isAdminIII(role) && <Link href="/admin/arive"><Settings2 size={15} />Arive integration settings</Link>}
            {role !== UserRole.LOAN_OFFICER && <Link href="/pilot/submission"><UserRound size={15} />Act as Loan Officer</Link>}
          </div>
        )}
        </>
      )}

      {initialReport && (
        <Activity mode={view === 'pre-processing' ? 'visible' : 'hidden'}>
        <PipelinePage
          pilotDesign={pilotDesign}
          active={view === 'pre-processing'}
          initialReport={initialReport}
          submissionConfig={submissionConfig}
        />
        </Activity>
      )}
      {(workspace || view === 'processing') && (
      <Activity mode={view === 'processing' ? 'visible' : 'hidden'}>
      {!initialProcessing ? (
        <div>
          {loading || !loadError ? <PortalLoadingState label="Loading Processing" preview="table" /> : (
            <div className="app-card p-6">
              <p role="alert" className="mb-3 text-muted-foreground">{loadError || 'Open the Processing pipeline.'}</p>
              <button type="button" className="app-btn-secondary" onClick={() => needsReload ? window.location.reload() : loaderRef.current?.request()}>
                {needsReload ? 'Reload page' : 'Try again'}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {!pilotDesign && (
          <header className="app-page-header flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <div className="inline-flex items-center gap-2 rounded-full border border-blue-100 bg-blue-50 px-3 py-1 text-xs font-bold uppercase tracking-[0.14em] text-blue-700">
                <Sheet className="h-3.5 w-3.5" />
                Processing Operations
              </div>
              <h1 className="mt-3 text-3xl font-black tracking-tight text-slate-950">Processing Pipeline</h1>
              <p className="mt-1 max-w-2xl text-sm font-medium text-slate-500">
                {pilotMode && role === UserRole.LOAN_OFFICER
                  ? 'View Arive updates for your assigned loans.'
                  : role === UserRole.LOAN_OFFICER
                  ? 'Manage your Self Processed and Contract/3rd Party loans. In-House loans remain read-only.'
                  : role === UserRole.LOA
                  ? 'Review company-wide processing milestones, restructures, and fundings in a read-only workspace.'
                  : initialProcessing.canEdit
                  ? 'Manage assignments, milestones, restructures, fundings, and audited updates from one workspace.'
                  : 'Track every milestone after your loans enter Processing. This view is read-only.'}
              </p>
            </div>
            <div className="flex items-center gap-3 rounded-2xl border border-emerald-100 bg-emerald-50 px-4 py-3 text-sm font-bold text-emerald-800">
              <CheckCircle2 className="h-5 w-5" />
              {pilotMode ? 'Pilot · Read only' : initialProcessing.canEdit
                ? role === UserRole.LOAN_OFFICER
                  ? 'Audited edits on eligible loans'
                  : 'Audited autosave enabled'
                : 'Live processing visibility'}
            </div>
          {pilotMode && role !== UserRole.LOAN_OFFICER && <Link className="app-btn-secondary" href="/pilot/submission">Act as Loan Officer</Link>}
          {pilotMode && isAdminIII(role) && <Link className="app-btn-secondary" href="/admin/arive">Arive integration settings</Link>}
          </header>
          )}
          <ProcessingPipelineGrid
            pilotDesign={pilotDesign}
            cacheScope={cacheScope}
            active={view === 'processing'}
            restoredView={restored?.snapshot.view}
            restoredObservedAt={restored?.observedAt}
            restoredStale={restored?.stale}
            initialData={initialProcessing}
            initialLayouts={workspace?.layouts || []}
            role={role}
          />
        </div>
      )}
      </Activity>
      )}
    </div>
  );
}
