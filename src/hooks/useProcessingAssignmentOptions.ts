'use client';

import { useEffect, useState } from 'react';
import { getProcessingAssignmentOptions } from '@/app/actions/processingAssignmentActions';
import type { ProcessingAssignmentOption } from '@/lib/processingRouting';

export function useProcessingAssignmentOptions(enabled = true) {
  const [options, setOptions] = useState<ProcessingAssignmentOption[] | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    getProcessingAssignmentOptions()
      .then((next) => {
        if (!cancelled) setOptions(next);
      })
      .catch(() => {
        if (!cancelled) setOptions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return options;
}
