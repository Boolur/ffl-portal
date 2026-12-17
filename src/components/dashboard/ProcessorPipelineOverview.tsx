'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, FileSpreadsheet, Landmark, RefreshCw } from 'lucide-react';
import { PortalLoadingState } from '@/components/layout/PortalLoadingState';
import { ProcessingPipelineSheet } from '@prisma/client';
import { getProcessingPipelineSheetCounts } from '@/app/actions/processingPipelineActions';
import { usePortalRefresh } from '@/lib/usePortalRefresh';
import overview from './CompactOverview.module.css';
import styles from './ProcessorPipelineOverview.module.css';

type SheetCounts = Partial<Record<ProcessingPipelineSheet, number>>;

const cards = [
  {
    sheet: ProcessingPipelineSheet.PIPELINE,
    label: 'Active Pipeline',
    helper: 'Files currently in Processing',
    icon: FileSpreadsheet,
    color: overview.blue,
  },
  {
    sheet: ProcessingPipelineSheet.RESTRUCTURE,
    label: 'Restructures',
    helper: 'Files moved for restructuring',
    icon: RefreshCw,
    color: overview.violet,
  },
  {
    sheet: ProcessingPipelineSheet.FUNDING,
    label: 'Fundings',
    helper: 'Funded and signing records',
    icon: Landmark,
    color: overview.mint,
  },
] as const;

export function CompactPipelineTotals({ counts, loading, error, refresh }: {
  counts: SheetCounts;
  loading: boolean;
  error: string;
  refresh: () => void;
}) {
  const pending = loading && !error;
  return (
    <section className={overview.requests} aria-label="Processing pipeline totals">
      {pending && <span className="sr-only" role="status">Loading pipeline totals</span>}
      {error && (
        <div className={styles.notice} role="status">
          {error}
          <button type="button" onClick={refresh}><RefreshCw size={14} aria-hidden /> Retry</button>
        </div>
      )}
      <div className={overview.grid} aria-busy={pending}>
        {cards.map(({ sheet, label, helper, color, icon: Icon }) => (
          <Link key={sheet} href="/pipeline" className={overview.tile + ' ' + styles.link}>
            <span className={overview.icon + ' ' + color} aria-hidden="true"><Icon size={22} /></span>
            <div className={overview.copy}>
              <h2 className={styles.label}>{label}</h2>
              <span className={styles.helper}>{helper}</span>
            </div>
            <span className={styles.total}>
              {pending ? <span className={styles.placeholder} aria-hidden="true" /> : counts[sheet] ?? '-'}
              <ArrowUpRight className={overview.arrow} size={17} aria-hidden />
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

export function ProcessorPipelineOverview({ compact = false }: { compact?: boolean }) {
  const [counts, setCounts] = useState<SheetCounts>({});
  const [loading, setLoading] = useState(true);
  const { error, refresh } = usePortalRefresh('overview', async () => {
    const result = await getProcessingPipelineSheetCounts();
    if (!result.success) throw new Error(result.error);
    return result.counts;
  }, nextCounts => { setCounts(nextCounts); setLoading(false); });
  useEffect(() => { refresh(); }, [refresh]);

  if (compact) {
    return <CompactPipelineTotals counts={counts} loading={loading} error={error} refresh={refresh} />;
  }

  return (
    <div className="grid gap-4 md:grid-cols-3">
      {loading && !error && <div className="flex justify-center md:col-span-3"><PortalLoadingState variant="navigation" label="Loading pipeline totals" /></div>}
      {error && <p role="status" className="text-xs text-muted-foreground md:col-span-3">{error} <button type="button" className="app-btn-secondary" onClick={refresh}>Retry</button></p>}
      {cards.map((card) => {
        const Icon = card.icon;
        return (
          <Link
            key={card.sheet}
            href="/pipeline"
            className="app-surface-card group transition hover:-translate-y-0.5 hover:border-blue-300 hover:shadow-md"
          >
            <div className="flex items-start justify-between">
              <div className="rounded-xl bg-blue-50 p-3 text-blue-700">
                <Icon className="h-5 w-5" />
              </div>
              {loading && !error ? (
                <span aria-hidden="true" className="h-8 w-12 rounded-lg bg-muted motion-safe:animate-pulse" />
              ) : (
                <span className="text-3xl font-bold text-slate-950">{counts[card.sheet] ?? '—'}</span>
              )}
            </div>
            <h2 className="mt-5 font-semibold text-slate-950 group-hover:text-blue-700">{card.label}</h2>
            <p className="mt-1 text-sm text-slate-500">{card.helper}</p>
          </Link>
        );
      })}
    </div>
  );
}
