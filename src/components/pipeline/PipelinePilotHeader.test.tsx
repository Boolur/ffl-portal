import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ProcessingPipelineRow } from '@/app/actions/processingPipelineActions';
import { PipelinePilotHeader } from './PipelinePilotHeader';

vi.mock('next/link', () => ({ default: 'a' }));
vi.mock('@/lib/adminTiers', async () => import('../../lib/adminTiers'));
vi.mock('@/lib/pipelinePilotSummary', async () => import('../../lib/pipelinePilotSummary'));

const props: React.ComponentProps<typeof PipelinePilotHeader> = {
  role: 'LOAN_OFFICER', pilotMode: true, canEdit: false,
  viewName: 'Restructures',
  ready: true, failed: false, updating: false,
  now: new Date('2026-12-18T12:00:00Z'),
  rows: [{ loan: { amount: 125000, borrowerName: 'Example Borrower' }, daysInStatus: 2,
    loanType: 'Conventional', pipelineStatus: 'SUBBED_TO_UW' } as ProcessingPipelineRow],
};
const render = (options: Partial<typeof props>) => renderToStaticMarkup(<PipelinePilotHeader {...props} {...options} />);

describe('Pilot Processing report', () => {
  it('scopes reports to the current sheet and hides borrower identifiers', () => {
    const html = render({});
    expect(html).toContain('Loan report for Restructures');
    expect(html).toContain('Pilot · Read only');
    expect(html).toContain('1 loan');
    expect(html).toContain('$125,000');
    expect(html).not.toContain('Example Borrower');
    expect(html.match(/View pipeline report for /g)).toHaveLength(5);
    expect(html).not.toContain('/admin/arive');
    expect(html).not.toContain('/pilot/submission');
  });

  it.each([false, true])('never reports incomplete rows as totals, including a failed batch (%s)', failed => {
    const html = render({ ready: false, failed });
    expect(html).toContain(failed ? 'Report unavailable' : 'Loading pipeline report');
    expect(html).not.toContain('$125,000');
    expect(html).not.toContain('View pipeline report for');
  });

  it('distinguishes an empty search from a failed refresh of loaded data', () => {
    expect(render({ rows: [], viewName: 'Search results' })).toContain('No matching loans');
    expect(render({ failed: true })).toContain('Last loaded');
  });

  it.each(['PROCESSOR_JR', 'PROCESSOR_SR'] as const)('keeps amounts out of %s reports and loading states', role => {
    const html = render({ role, pilotMode: false, canEdit: true });
    expect(html).toContain('Autosave on');
    expect(html.match(/View pipeline report for /g)).toHaveLength(4);
    expect(html).not.toContain('Loan Volume');
    expect(html).not.toContain('125,000');
    expect(render({ role, pilotMode: false, ready: false })).not.toContain('Loan Volume');
  });

  it('keeps regular controls distinct from Pilot and describes the active access', () => {
    for (const role of ['LOA', 'MANAGER', 'ADMIN_III', 'PROCESSING_MANAGER', 'LOAN_OFFICER'] as const) {
      const html = render({ role, pilotMode: false });
      expect(html).toContain('Read only');
      expect(html).not.toContain('Pilot ·');
      expect(html).not.toContain('/pilot/submission');
      expect(html).not.toContain('/admin/arive');
      expect(html.match(/View pipeline report for /g)).toHaveLength(5);
    }
    expect(render({ pilotMode: false, canEdit: true })).toContain('Eligible loans editable');
    expect(render({ role: 'LOA' })).not.toContain('/pilot/submission');
  });

  it('retains the existing leadership links by active role', () => {
    expect(render({ role: 'MANAGER' })).toContain('/pilot/submission');
    expect(render({ role: 'MANAGER' })).not.toContain('/admin/arive');
    expect(render({ role: 'ADMIN_III' })).toContain('/admin/arive');
  });
});
