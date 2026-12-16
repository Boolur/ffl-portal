'use client';

import { useEffect, useRef, useState } from 'react';
import { Link2, LoaderCircle } from 'lucide-react';
import { correctPilotAriveNumber } from '@/app/actions/processingPipelineActions';
import type { AriveSyncView } from '@/lib/ariveSyncTypes';

export function PilotNumberReview({ pipelineId, review, onVerified }: {
  pipelineId: string;
  review: NonNullable<AriveSyncView['pilotNumberReview']>;
  onVerified: () => void;
}) {
  const [number, setNumber] = useState(review.currentNumber);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []);

  async function verify() {
    if (checking) return;
    const attempt = ++request.current;
    setChecking(true);
    setError('');
    try {
      const result = await correctPilotAriveNumber({ pipelineId, number });
      if (attempt !== request.current) return;
      if (result.success) onVerified();
      else setError(result.error);
    } catch {
      if (attempt === request.current) setError('Could not confirm the result. Reopen this file before retrying.');
    } finally {
      if (attempt === request.current) setChecking(false);
    }
  }

  return (
    <details className="mb-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-800">
      <summary className="cursor-pointer font-semibold text-blue-700">
        {review.pinned ? 'Reverify Arive #' : 'Verify or correct Arive #'}
      </summary>
      <p className="mt-2 text-xs text-slate-600">
        {review.pinned
          ? 'This file is linked to a permanent Arive ID. You can recheck the same file here.'
          : 'Pilot checks the exact number, borrower, officer and supporting details. The Standard loan stays unchanged.'}
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-xs font-semibold">
          Arive #
          <input inputMode="numeric" maxLength={15} value={number} disabled={checking} readOnly={review.pinned}
            onChange={e => { setNumber(e.target.value.trim()); setError(''); }}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm read-only:bg-slate-100" />
        </label>
        <button type="button" disabled={checking || !/^[1-9]\d{0,14}$/.test(number)} onClick={verify}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
          {checking ? <LoaderCircle aria-hidden className="size-4 animate-spin" /> : <Link2 aria-hidden className="size-4" />}
          {checking ? 'Checking Arive…' : review.pinned ? 'Reverify file' : 'Verify and link in Pilot'}
        </button>
      </div>
      {error && <p className="mt-2 text-xs font-medium text-rose-700" role="alert">{error}</p>}
    </details>
  );
}
