'use client';

import React, { useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { ProcessingPipelineStatus } from '@prisma/client';
import type { ProcessingPipelineFilters } from '@/app/actions/processingPipelineActions';
import styles from './PipelinePilot.module.css';

type StatusSelections = Pick<ProcessingPipelineFilters, 'pipelineStatuses' | 'ariveStages'>;
type Props = {
  statuses: ReadonlyArray<{ value: ProcessingPipelineStatus; label: string }>;
  stages: ReadonlyArray<{ value: string; label: string; count: number }>;
  filters: StatusSelections;
  onChange: (change: StatusSelections) => void;
};

export function toggleChoice<T extends string>(selected: T[] = [], item: T) {
  const next = selected.includes(item) ? selected.filter(value => value !== item) : [...selected, item];
  return next.length ? next : undefined;
}

export function ProcessingStatusBar({ statuses, stages, filters, onChange }: Props) {
  const [showStages, setShowStages] = useState(false);
  const stageCount = stages.length ? filters.ariveStages?.length || 0 : 0;
  if (!statuses.length && !stages.length) return null;
  return (
    <div className={styles.statusBar}>
      <div className={styles.quickFilters} role="group" aria-label="Quick pipeline status filters">
        {statuses.length > 0 && <>
          <button type="button" aria-pressed={!filters.pipelineStatuses?.length && !stageCount}
            onClick={() => onChange({ pipelineStatuses: undefined, ariveStages: undefined })}>
            All
          </button>
          {statuses.map(({ value, label }) => {
            const active = filters.pipelineStatuses?.includes(value) || false;
            return (
              <button key={value} type="button" data-status={value} aria-pressed={active}
                onClick={() => onChange({ pipelineStatuses: toggleChoice(filters.pipelineStatuses, value) })}>
                {active ? <Check size={14} strokeWidth={3} aria-hidden /> : <i aria-hidden />}
                {label}
              </button>
            );
          })}
        </>}
        {stages.length > 0 && (
          <button type="button" className={styles.stageToggle} aria-expanded={showStages}
            onClick={() => setShowStages(open => !open)}>
            Arive stages{stageCount > 0 && ' (' + stageCount + ')'} <ChevronDown size={15} aria-hidden />
          </button>
        )}
      </div>
      {showStages && stages.length > 0 && (
        <div className={styles.quickFilters} role="group" aria-label="Arive stage filters">
          <button type="button" aria-pressed={!stageCount} onClick={() => onChange({ ariveStages: undefined })}>
            All stages
          </button>
          {stages.map(({ value, label, count }) => {
            const active = filters.ariveStages?.includes(value) || false;
            return (
              <button type="button" key={value} data-status={value} aria-pressed={active} disabled={!active && stageCount >= 30}
                onClick={() => onChange({ ariveStages: toggleChoice(filters.ariveStages, value) })}>
                {active && <Check size={14} strokeWidth={3} aria-hidden />}
                {label}{count > 0 && ' (' + count + ')'}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
