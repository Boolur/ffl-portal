import { describe, expect, it } from 'vitest';
import type { ProcessingPipelineRow } from '@/app/actions/processingPipelineActions';
import type { AriveSyncView } from './ariveSyncTypes';
import { summarizePilotPipeline } from './pipelinePilotSummary';

const now = new Date('2026-12-18T12:00:00Z');

function synced(overrides: Partial<AriveSyncView> = {}): AriveSyncView {
  return {
    enabled: true, stageLabel: 'Clear to close', stage: 'CLEAR_TO_CLOSE', stageDate: '2026-12-15',
    lastSuccessAt: null, lastAttemptAt: null, nextAttemptAt: null, error: null,
    conflicts: [], issues: [], managedFields: [], missingFields: [], canManage: false, ...overrides,
  };
}

function row(patch: Partial<ProcessingPipelineRow> = {}, amount = 100000): ProcessingPipelineRow {
  return {
    loan: { amount, borrowerName: 'Hidden example' }, loanType: 'Conventional', pipelineStatus: 'SUBBED_TO_UW',
    daysInStatus: 3, ariveSync: synced(), ...patch,
  } as ProcessingPipelineRow;
}

describe('Pilot Pipeline summary', () => {
  it('returns an empty report without implying a known amount or creating alerts', () => {
    const result = summarizePilotPipeline([], now);
    expect(result).toMatchObject({
      count: 0, loansWithAmount: 0, totalVolume: null, averageAmount: null,
      stages: [], types: [], flaggedLoans: 0,
    });
    expect(result.ages.map(group => group.count)).toEqual([0, 0, 0, 0]);
    expect(result.alerts.map(group => group.count)).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('uses only the supplied rows and the displayed stage, retaining legacy status labels', () => {
    const result = summarizePilotPipeline([
      row({ loanType: 'va' }), row({ loanType: ' VA ' }),
      row({ ariveSync: null, loanType: 'NON_QM' }),
      row({ ariveSync: synced({ enabled: false }), pipelineStatus: 'RE_SUB', loanType: 'heloc' }),
    ], now);
    expect(result.count).toBe(4);
    expect(result.stages).toEqual([
      { label: 'Clear to close', count: 2 },
      { label: 'Re-sub', count: 1 },
      { label: 'Subbed to UW', count: 1 },
    ]);
    expect(result.types).toEqual([
      { label: 'VA', count: 2 }, { label: 'HELOC', count: 1 }, { label: 'Non-QM', count: 1 },
    ]);
    expect(JSON.stringify(result)).not.toContain('Hidden example');
  });

  it('omits amounts for roles without volume access', () => {
    const stats = summarizePilotPipeline([row({}, 987654)], now, false);
    expect(stats).toMatchObject({ count: 1, loansWithAmount: 0, totalVolume: null, averageAmount: null });
  });

  it('excludes missing, nonpositive and invalid values from both volume and average', () => {
    const result = summarizePilotPipeline([
      row({}, 100000.01), row({}, 80000.02), row({}, 0), row({}, -1), row({}, NaN),
      row({ ariveSync: synced({ missingFields: ['loanAmount'] }) }),
    ], now);
    expect(result).toMatchObject({ count: 6, loansWithAmount: 2, totalVolume: 180000.03, averageAmount: 90000.02 });
  });

  it('counts every age boundary and shows missing Arive values separately from assigned routing defaults', () => {
    const result = summarizePilotPipeline([
      ...[0, 3, 4, 7, 8, 14, 15, 124].map(daysInStatus => row({ daysInStatus })),
      row({ ariveSync: synced({ stageLabel: null, stageDate: null }), loanType: null }),
      row({ ariveSync: synced({ missingFields: ['pipelineStatus', 'loanType', 'daysInStatus'] }) }),
    ], now);
    expect(result.ages).toEqual([
      { label: '0–3 days', count: 2 }, { label: '4–7 days', count: 2 },
      { label: '8–14 days', count: 2 }, { label: '15+ days', count: 2 },
      { label: 'Unknown', count: 2 },
    ]);
    expect(result.types).toContainEqual({ label: 'Unknown', count: 2 });
    expect(result.stages).toContainEqual({ label: 'Unknown', count: 2 });
  });

  it('counts each flagged loan once, combines reminder causes and honors responsibility exceptions', () => {
    const overdue: Partial<ProcessingPipelineRow> = {
      titleStatus: 'NOT_STARTED', approvedWithConditionsAt: '2026-12-10', payoffStatus: 'NOT_STARTED',
      hoiStatus: 'ORDERED', hoiOrderedAt: '2026-12-10', appraisalOrderedAt: '2026-12-10',
      cdSent: false, cdWarningStartsAt: '2026-12-10', rateLock: true, rateLockExpiresAt: '2026-12-20',
    };
    const result = summarizePilotPipeline([
      row(overdue), row({ ...overdue, lender: 'FIGURE' }),
      row({ payoffStatus: 'RECEIVED', payoffExpiresAt: '2026-12-24', rateLock: false, appraisalBackAt: '2026-12-10' }),
      row({ ...overdue, ariveSync: synced({ missingFields: [
        'titleStatus', 'payoffStatus', 'hoiStatus', 'appraisalBackAt', 'cdSent', 'rateLock',
      ] }) }),
    ], now);
    expect(result.flaggedLoans).toBe(2);
    expect(result.alerts).toEqual([
      { label: 'Title', count: 1 }, { label: 'Payoff', count: 2 }, { label: 'Insurance', count: 1 },
      { label: 'Appraisal', count: 1 }, { label: 'CD', count: 1 }, { label: 'Rate lock', count: 2 },
    ]);
  });
});
