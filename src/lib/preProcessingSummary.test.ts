import { describe, expect, it } from 'vitest';
import type { PipelineMilestoneKey, PipelineMilestoneRow } from '../app/actions/pipelineReportingActions';
import { summarizePreProcessing } from './preProcessingSummary';

const now = new Date('2026-12-18T12:00:00Z');
const both = { disclosures: true, processing: true };

function row(loanId: string, milestone: PipelineMilestoneKey, patch: Partial<PipelineMilestoneRow> = {}, type?: string): PipelineMilestoneRow {
  const funded = milestone === 'fundings';
  return {
    id: milestone + loanId, loanId, milestone, milestoneLabel: milestone,
    loanNumber: 'AR-' + loanId, borrowerName: 'Same borrower', loanOfficerName: 'Officer',
    amount: funded ? 1200 : 100000, revenue: 1200, leadSource: null, lender: null,
    status: 'ACTIVE', occurredAt: now.toISOString(), sharedLoanOfficerNames: [], updateSignal: null,
    availableSubmissions: { disclosures: false, processing: false },
    fileDetails: {
      loan: { program: 'Purchase', stage: null, borrowerPhone: null, borrowerEmail: null,
        propertyAddress: null, createdAt: null, updatedAt: null },
      task: funded ? null : {
        title: null, queueStage: { label: '', description: '', tone: 'neutral' },
        submittedFields: type ? [{ label: 'Loan Type', value: type }] : [], notes: [], checklistItems: [],
      },
      payroll: funded ? {
        loanType: type ?? null, lender: null, loanChannel: null, processingType: null,
        expectedRevenue: 1200, submittedAt: null, paidAt: null,
      } : null,
    },
    ...patch,
  };
}

describe('Pre-Processing report', () => {
  it('distinguishes an empty board from a known loan amount', () => {
    const summary = summarizePreProcessing([], now);
    expect(summary).toMatchObject({
      count: 0, totalVolume: null, averageAmount: null, loansWithAmount: 0,
      stages: [], types: [], pendingCount: 0, actionableLoans: 0,
    });
    expect(summary.ages.map(age => age.count)).toEqual([0, 0, 0, 0]);
    expect(summary.submissions.map(group => group.count)).toEqual([0, 0]);
  });

  it('counts each loan at its furthest milestone, with open STP and shortcut eligibility tracked separately', () => {
    const rows = [
      row('1', 'plusOne', { availableSubmissions: both }),
      row('2', 'plusOne', { id: 'same-task', availableSubmissions: both }),
      row('2', 'pendingStp', { id: 'same-task', availableSubmissions: both }),
      row('3', 'pendingStp'), row('3', 'disclosures', { availableSubmissions: { disclosures: false, processing: true } }),
      row('4', 'plusOne', { availableSubmissions: both }), row('4', 'disclosures'), row('4', 'processing'),
      row('5', 'fundings'), row('5', 'processing'), row('5', 'plusOne', { availableSubmissions: both }),
    ];
    const summary = summarizePreProcessing(rows, now);
    expect(summary).toEqual(summarizePreProcessing([...rows].reverse(), now));
    expect(summary).toMatchObject({ count: 5, totalVolume: 500000, pendingCount: 2, actionableLoans: 3 });
    expect(summary.stages).toEqual(['+1s', 'Disclosures', 'Funded', 'Pending STP', 'Processing'].map(label => ({ label, count: 1 })));
    expect(summary.submissions).toEqual([{ label: 'Disclosures', count: 2 }, { label: 'Processing', count: 3 }]);
  });

  it('links orphan payroll by a reliable unique number and keeps unrelated files separate', () => {
    const rows = [
      row('1', 'fundings', { loanId: null, loanNumber: ' ar- 1 ' }),
      row('1', 'processing'),
      row('2', 'fundings', { loanId: null, loanNumber: 'N/A' }),
      row('3', 'fundings', { loanId: null, loanNumber: 'N/A' }),
      row('4', 'plusOne', { loanNumber: 'AR-456' }),
      row('5', 'plusOne', { loanNumber: 'AR-456' }),
      row('6', 'fundings', { loanId: null, loanNumber: 'AR-456' }),
    ];
    expect(summarizePreProcessing(rows, now)).toMatchObject({ count: 6, loansWithAmount: 3, totalVolume: 300000 });
  });

  it('uses funding principal, never expected revenue, and excludes unpriced loans from the average', () => {
    const summary = summarizePreProcessing([
      row('1', 'fundings', { principalAmount: 80000.02 }),
      row('2', 'fundings', { principalAmount: null }),
      row('3', 'fundings'),
      row('4', 'disclosures', { amount: 100000.01 }),
      row('5', 'processing', { amount: -4 }), row('6', 'plusOne', { amount: 0 }),
      row('7', 'pendingStp', { amount: NaN }),
    ], now);
    expect(summary).toMatchObject({ count: 7, loansWithAmount: 2, totalVolume: 180000.03, averageAmount: 90000.02 });
  });

  it('counts the supplied loans beyond the 100-card presentation limit', () => {
    const rows = Array.from({ length: 127 }, (_, i) => row(String(i), 'plusOne'));
    expect(summarizePreProcessing(rows, now)).toMatchObject({
      count: 127, totalVolume: 12700000, stages: [{ label: '+1s', count: 127 }],
    });
  });

  it('uses Pacific days since the oldest open +1 and preserves unknown dates', () => {
    const rows = [0, 3, 4, 7, 8, 14, 15, 28].map(days =>
      row(String(days), 'pendingStp', { occurredAt: new Date(now.getTime() - days * 86400000).toISOString() }));
    rows.push(row('15', 'pendingStp', { id: 'newer' }), row('99', 'pendingStp', { occurredAt: 'invalid' }),
      row('10', 'pendingStp', { occurredAt: '2026-12-19T19:00:00Z' }), row('00', 'plusOne'));
    const summary = summarizePreProcessing(rows, now);
    expect(summary.pendingCount).toBe(10);
    expect(summary.ages).toEqual([
      { label: '0–3 days', count: 2 }, { label: '4–7 days', count: 2 },
      { label: '8–14 days', count: 2 }, { label: '15+ days', count: 2 },
      { label: 'Unknown', count: 2 },
    ]);
    // Just before midnight on March 6 through just after midnight March 10, across spring DST.
    const dst = summarizePreProcessing([row('a', 'pendingStp', { occurredAt: '2026-03-07T07:59:00Z' })],
      new Date('2026-03-10T07:01:00Z'));
    expect(dst.ages[1].count).toBe(1);
  });

  it('normalizes approved type labels, uses payroll evidence, and never returns free text or program as a type', () => {
    const summary = summarizePreProcessing([
      row('1', 'plusOne', {}, 'home equity line of credit'), row('1', 'disclosures', {}, 'HELOC'),
      row('2', 'pendingStp', {}, 'home equity loan'), row('3', 'fundings', {}, 'VA IRRRL'),
      row('4', 'plusOne', {}, 'Conv.'), row('4', 'processing', {}, 'FHA'),
      row('5', 'plusOne'), row('6', 'processing', {}, 'private note'),
      row('7', 'processing', {}, 'FHA'), row('7', 'fundings', {}, 'Conv.'),
    ], now);
    expect(Object.fromEntries(summary.types.map(group => [group.label, group.count]))).toEqual({
      HELOC: 1, HELOAN: 1, VA: 1, Unknown: 2, Other: 1, Conventional: 1,
    });
    expect(JSON.stringify(summary)).not.toMatch(/Same borrower|private note|Purchase/);
  });
});
