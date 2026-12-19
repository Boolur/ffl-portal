'use client';

import { Activity, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useSession } from 'next-auth/react';
import { BarChart3, Sheet } from 'lucide-react';
import { PipelineReportProvider } from './PipelineReportVisibility';
import pilotStyles from './PipelinePilot.module.css';
import { UserRole } from '@prisma/client';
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
  return (
    <PipelineReportProvider key={props.cacheScope}>
      <PipelineWorkspaceContent {...props} />
    </PipelineReportProvider>
  );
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
  // Presentation is shared. Pilot data and controls still follow the server scope.
  const pilotTools = pilotMode === true && initialProcessing?.pilotMode === true;

  return (
    <div className={pilotStyles.workspace}>
      {!isProcessingRole && initialReport && (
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
      )}

      {initialReport && (
        <Activity mode={view === 'pre-processing' ? 'visible' : 'hidden'}>
        <PipelinePage
          pilotMode={pilotTools}
          pilotRole={role}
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
          <ProcessingPipelineGrid
            pilotMode={pilotTools}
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
