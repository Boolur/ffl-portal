import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ReadinessData } from '../../lib/ariveReadinessTypes';
import { AriveReadinessDashboard, ReadinessReport } from './AriveReadinessDashboard';

const { session, request } = vi.hoisted(() => ({
  session: { user: { id: 'fixture', activeRole: 'LOAN_OFFICER', role: 'ADMIN_III' } },
  request: vi.fn(),
}));
vi.mock('@/app/actions/ariveReadinessActions', () => ({ getAriveReadiness: request }));
vi.mock('@/lib/portalLiveUpdates', () => ({ onPortalIdentityReset: vi.fn() }));
vi.mock('@/lib/adminTiers', async () => import('../../lib/adminTiers'));
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: session, status: 'authenticated' }) }));

const data: ReadinessData = {
  asOf: '2026-01-01T00:00:00Z',
  metrics: {
    pilotEnabled: true, staffCollection: false, staffApplication: false, staffEnrollment: false,
    staffWritesAllowed: false, staffLimitPerMinute: 120, providerLimit: null, providerWindowSeconds: null,
    cooldownUntil: null, requestsMinute: 1200, requests24h: 28400, throttles24h: 2, errors5xx24h: 0,
    p50Seconds: 25, p95Seconds: 50, worstSeconds: 60.1, measuredNotes24h: 0,
    lateNotes24h: 0, worstNoteSeconds: null, untimedRenders24h: 12,
  },
  scope: 6, verified: 5, active: 4, activeVerified: 3, activeFresh: 2, moves: 1,
  fields: [{ field: 'pipelineStatus', label: 'Loan stage', area: 'STAGE', total: 2, held: 1 }],
  areas: {
    STAGE: { total: 4, held: 2 }, SERVICES: { total: 3, held: 1 }, LOAN: { total: 0, held: 0 },
    NOTES: { total: 2, held: 1 }, LOCK: { total: 1, held: 0 }, PAYMENTS: { total: 1, held: 1 },
  },
  groups: { CHANGED: 2, UNCHANGED: 1, REVIEW: 2, STALE: 1, EXCLUDED: 1 },
  matrix: [
    { from: 'PIPELINE', total: 4, unmatched: 1, targets: { PIPELINE: 2, RESTRUCTURE: 0, FUNDING: 1, ARCHIVED: 0 } },
    { from: 'RESTRUCTURE', total: 1, unmatched: 0, targets: { PIPELINE: 0, RESTRUCTURE: 1, FUNDING: 0, ARCHIVED: 0 } },
    { from: 'FUNDING', total: 1, unmatched: 0, targets: { PIPELINE: 0, RESTRUCTURE: 0, FUNDING: 1, ARCHIVED: 0 } },
  ],
  rows: [{
    id: 'fixture', borrower: 'Example Borrower', loanNumber: '99999999', from: 'PIPELINE', to: 'FUNDING',
    group: 'REVIEW', verified: true, reasons: ['Review folder change'], lastCheck: '2026-01-01T00:00:00Z',
    stage: 'Funded', changes: [{ field: 'stage', label: 'Stage', before: 'Processing', after: 'Funded' }],
  }],
  page: 1, pageSize: 20, total: 1,
};

describe('Arive rollout preview', () => {
  it('keeps the panel hidden when an administrator is serving as an LO', () => {
    expect(renderToStaticMarkup(createElement(AriveReadinessDashboard))).toBe('');
    expect(request).not.toHaveBeenCalled();
  });

  it('separates check cadence from measured note timings and keeps borrowers hidden until requested', () => {
    const html = renderToStaticMarkup(createElement(ReadinessReport, { data, busy: false, query: {}, request }));
    expect(html).toContain('No note timings');
    expect(html).toContain('60.1s');
    expect(html).toContain('all require review');
    expect(html).toContain('Pipeline to Fundings');
    expect(html).toContain('Pipeline unmatched, 1 loan');
    expect(html).not.toContain('Example Borrower');
    expect(html).not.toContain('99999999');
    expect(request).not.toHaveBeenCalled();
  });

  it('shows held destinations in a requested comparison and removes old rows while waiting', () => {
    const props = { data, query: { to: 'FUNDING' as const }, request };
    const html = renderToStaticMarkup(createElement(ReadinessReport, { ...props, busy: false }));
    expect(html).toContain('Example Borrower');
    expect(html).toContain('Needs review');
    expect(html).toContain('On hold');
    const pending = renderToStaticMarkup(createElement(ReadinessReport, { ...props, busy: true }));
    expect(pending).not.toContain('Example Borrower');
    expect(pending).not.toContain('99999999');
  });

  it('shows overlapping field groups with held counts and opens the selected loan comparison', () => {
    const html = renderToStaticMarkup(createElement(ReadinessReport, { data, busy: false, query: { area: 'STAGE' }, request }));
    expect(html).toContain('Loan stage, 4 loans, 2 on hold" aria-pressed="true"');
    expect(html).toContain('Services, 3 loans, 1 on hold" aria-pressed="false"');
    expect(html).toContain('Structured notes, 2 loans, 1 on hold');
    expect(html).toContain('Status and stage date');
    expect(html).toContain('2 have a different BISU stage');
    expect(html).toContain('Loan stage (2 · 1 held)');
    expect(html).toContain('Example Borrower');
  });
});
