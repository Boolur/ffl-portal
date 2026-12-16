'use client';

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BadgeCheck, CircleAlert, Loader2, RefreshCw } from 'lucide-react';
import { checkLeadershipSubmissionNumber, checkLeadershipSubmissionStage } from '@/app/actions/taskActions';

type StageInput = Parameters<typeof checkLeadershipSubmissionStage>[0];
type StageResult = Awaited<ReturnType<typeof checkLeadershipSubmissionStage>>;
type NumberInput = Parameters<typeof checkLeadershipSubmissionNumber>[0];
type NumberResult = Awaited<ReturnType<typeof checkLeadershipSubmissionNumber>>;

function useSubmissionCheck<Input, Result>(input: Input | null, verify: (input: Input) => Promise<Result>) {
  type ReadResult = Result | { success: false; error: string };
  const [state, setState] = useState<{ input: Input; result?: ReadResult } | null>(null);
  const pending = useRef<Promise<ReadResult | null> | null>(null);
  const debounce = useRef<number | undefined>(undefined);
  const currentInput = useRef<Input | null>(null);

  // Navigating back, changing the loan, or closing the form abandons this read.
  useLayoutEffect(() => {
    currentInput.current = input;
    return () => {
      currentInput.current = null;
      window.clearTimeout(debounce.current);
      pending.current = null;
    };
  }, [input]);

  const check = useCallback((): Promise<ReadResult | null> => {
    if (!input || currentInput.current !== input) return Promise.resolve(null);
    window.clearTimeout(debounce.current);
    if (pending.current) return pending.current;
    setState({ input });
    const request: Promise<ReadResult | null> = verify(input)
      .catch(() => ({ success: false as const, error: 'BISU could not reach Arive. Check again before continuing.' }))
      .then(result => {
        if (pending.current !== request) return null;
        pending.current = null;
        setState({ input, result });
        return result;
      });
    pending.current = request;
    return request;
  }, [input, verify]);

  useEffect(() => {
    if (!input) return;
    // Let edits to the borrower or property settle before reading the file again.
    debounce.current = window.setTimeout(() => { void check(); }, 600);
    return () => window.clearTimeout(debounce.current);
  }, [input, check]);

  const current = input && state?.input === input ? state : null;
  return { check, result: current?.result, checking: !!current && !current.result };
}

export function useLeadershipSubmissionStage(input: StageInput | null) {
  return useSubmissionCheck(input, checkLeadershipSubmissionStage);
}

export function useLeadershipSubmissionNumber(input: NumberInput | null) {
  return useSubmissionCheck(input, checkLeadershipSubmissionNumber);
}

export function SubmissionNumberFeedback({ number, officerSelected, result, onRetry }: {
  number: string;
  officerSelected: boolean;
  result?: NumberResult | StageResult;
  onRetry: () => void;
}) {
  const valid = /^\d{1,15}$/.test(number.trim());
  const failed = (!valid && !!number.trim()) || result?.success === false;
  const pending = valid && officerSelected && !result;
  const matched = result?.success && 'eligible' in result;
  const Icon = pending ? Loader2 : matched ? BadgeCheck : CircleAlert;
  return (
    <div id="submission-number-check" role="status"
      className={`mt-1.5 flex items-start gap-1.5 text-xs font-medium ${failed ? 'text-red-700' : matched ? 'text-emerald-700' : 'text-slate-600'}`}>
      <Icon aria-hidden="true" size={14} className={`shrink-0 ${pending ? 'animate-spin' : ''}`} />
      <span>{!valid ? 'Enter the numeric Arive loan number.'
        : !officerSelected ? 'Select the primary loan officer to check this number.'
        : !result ? 'Checking Arive…'
        : !result.success ? result.error
        : matched ? 'Arive file, borrower and property verified.'
        : 'Number found for this officer. Complete the borrower and property to verify the match.'}</span>
      {result?.success === false && <button type="button" className="shrink-0 underline" onClick={onRetry}>Retry</button>}
    </div>
  );
}

export function LeadershipSubmissionStage({ ready, checking, result, onCheck, panelRef }: {
  ready: boolean;
  checking: boolean;
  result?: StageResult;
  onCheck: () => void;
  panelRef: React.RefObject<HTMLElement | null>;
}) {
  const eligible = result?.success && result.eligible;
  const awaitingCorrection = !!result && !eligible;
  const Icon = checking ? Loader2 : eligible ? BadgeCheck : CircleAlert;
  return (
    <section ref={panelRef} tabIndex={-1} aria-label="Arive loan status"
      className={`rounded-xl border p-4 focus:outline-none ${eligible ? 'border-emerald-200 bg-emerald-50' : awaitingCorrection ? 'border-amber-300 bg-amber-50' : 'border-slate-200 bg-slate-50'}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2" role="status">
          <Icon aria-hidden="true" className={`mt-0.5 h-5 w-5 shrink-0 ${checking ? 'animate-spin text-violet-700' : eligible ? 'text-emerald-700' : awaitingCorrection ? 'text-amber-700' : 'text-slate-500'}`} />
          <div>
            <h3 className="text-sm font-bold text-slate-900">Arive loan status</h3>
            <p className="mt-1 text-sm font-semibold text-slate-900">
              {checking ? 'Checking Arive…' : result?.success ? result.stageLabel : result ? 'Unable to verify' : ready ? 'Waiting for verification' : 'Loan details needed'}
            </p>
          </div>
        </div>
        {ready && <button type="button" className="app-btn-secondary inline-flex items-center gap-1.5" disabled={checking}
          onClick={onCheck}><RefreshCw aria-hidden="true" size={14} />{result ? 'Recheck Arive' : 'Check Arive'}</button>}
      </div>
      <p className="mt-2 text-sm text-slate-700" aria-live="polite">
        {!ready ? 'Select the primary loan officer and complete the Arive loan number, borrower name and subject property below.'
          : result?.success === false ? result.error
          : eligible ? 'This stage allows you to continue to Documents.'
          : awaitingCorrection ? 'Update the loan to Preapproved or Submitted to Underwriting in Arive, then select Recheck Arive.'
          : 'Documents unlock when Arive confirms Preapproved or Submitted to Underwriting.'}
      </p>
      {result?.success && <p className="mt-1 text-xs text-slate-500">Checked at <time dateTime={result.checkedAt}>{new Date(result.checkedAt).toLocaleTimeString()}</time></p>}
    </section>
  );
}
