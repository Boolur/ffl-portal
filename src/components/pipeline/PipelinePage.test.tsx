import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PipelineMilestoneRow, PipelineReport } from '@/app/actions/pipelineReportingActions';

const loading = vi.hoisted(() => ({ report: false, deferredSearch: null as string | null }));
vi.mock('react', async () => {
  const original = await vi.importActual<typeof import('react')>('react');
  return {
    ...original,
    useTransition: () => [loading.report, vi.fn()],
    useDeferredValue: (value: string) => loading.deferredSearch ?? value,
  };
});
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('next/link', () => ({ default: 'a' }));
vi.mock('@/lib/adminTiers', async () => import('../../lib/adminTiers'));
vi.mock('@/lib/pipelinePilotSummary', async () => import('../../lib/pipelinePilotSummary'));
vi.mock('@/app/actions/leaderboardActions', () => ({ actionPendingStpLoan: vi.fn() }));
vi.mock('@/app/actions/pipelineReportingActions', () => ({ getPipelineReport: vi.fn(), getPreProcessingSubjectAddress: vi.fn() }));
vi.mock('@/app/actions/taskActions', () => ({ getSubmissionPrefillContext: vi.fn() }));
vi.mock('@/components/loanOfficer/NewTaskModal', () => ({ NewTaskModal: () => null }));
vi.mock('@/components/layout/PortalLoadingState', async () => import('../layout/PortalLoadingState'));
vi.mock('@/lib/portalLiveUpdates', () => ({ publishPortalUpdates: vi.fn(), subscribePortalUpdates: vi.fn() }));
vi.mock('@/lib/pipelineWorkspaceCache', () => ({ pipelineWorkspaceCacheRevision: () => 0 }));
import { ClientDetailsModal, PipelinePage } from './PipelinePage';

const borrower: PipelineMilestoneRow = {
  id: 'loan-1', loanId: 'loan-1', milestone: 'plusOne', milestoneLabel: '+1',
  borrowerName: 'Mindy Example', loanNumber: '12345', loanOfficerName: 'Officer',
  amount: 200000, revenue: null, leadSource: null, lender: null, status: 'ACTIVE',
  occurredAt: '2026-11-06T12:00:00Z', sharedLoanOfficerNames: [], updateSignal: null,
  availableSubmissions: { disclosures: false, processing: false },
  fileDetails: {
    loan: { borrowerPhone: null, borrowerEmail: null, program: null, propertyAddress: null, stage: null, createdAt: null, updatedAt: null },
    task: null, payroll: null,
  },
};
const report: PipelineReport = {
  filters: { preset: 'daily', startDate: '2026-11-06', endDate: '2026-11-06', loanOfficerId: 'all', trendPreset: 'daily', trendStartDate: '2026-11-06', trendEndDate: '2026-11-06' },
  canViewAll: false, loanOfficers: [], summary: [],
  totals: { plusOne: 1, disclosures: 0, pendingStp: 0, processing: 0, fundings: 0 },
  pullThroughRate: null,
  boardMetrics: {
    plusOne: { volumeTotal: 200000, revenueTotal: 0 },
    disclosures: { volumeTotal: 0, units: 0 },
    pendingStp: { volumeTotal: 0, units: 0 },
    processing: { volumeTotal: 0, revenueTotal: 0 },
    fundings: { volumeTotal: 0, revenueTotal: 0 },
  },
  trend: [], teamRows: [], lenderRows: [], leadSourceRows: [], recentRows: [],
  bucketRows: { plusOne: [borrower], disclosures: [], pendingStp: [], processing: [], fundings: [] },
};
const render = () => renderToStaticMarkup(<PipelinePage initialReport={report} submissionConfig={null} />);

beforeEach(() => { loading.report = false; loading.deferredSearch = null; });

describe('Pre-Processing board', () => {
  const stages = ['+1s', 'Disclosures', 'Pending STP', 'Submitted to Processing', 'Fundings'];
  function client(milestone: PipelineMilestoneRow['milestone'], borrowerName: string, loanNumber: string) {
    return [{ ...borrower, id: milestone, loanId: milestone, milestone, milestoneLabel: milestone, borrowerName, loanNumber }];
  }
  const fullReport: PipelineReport = {
    ...report,
    canViewAll: true,
    loanOfficers: [{ id: 'officer', name: 'Taylor Example', email: '' }],
    totals: { plusOne: 1, disclosures: 1, pendingStp: 1, processing: 1, fundings: 1 },
    bucketRows: {
      plusOne: [borrower],
      disclosures: client('disclosures', 'Alex Example', '20002'),
      pendingStp: client('pendingStp', 'Jules Example', '30003'),
      processing: client('processing', 'Drew Example', '40004'),
      fundings: client('fundings', 'Cameron Example', '50005'),
    },
  };
  const renderPilot = () => renderToStaticMarkup(
    <PipelinePage initialReport={fullReport} submissionConfig={null} pilotMode />,
  );

  it('keeps all five stages, borrower cards, date and officer controls, and alternate boards', () => {
    const html = renderPilot();
    expect(html).toContain('data-pipeline-board="pre-processing"');
    for (const stage of stages) expect(html).toContain('>' + stage + '<');
    for (const [row] of Object.values(fullReport.bucketRows)) {
      expect(html).toContain(row.borrowerName);
      expect(html).toContain(row.loanNumber);
    }
    for (const control of ['Daily', 'Weekly', 'Monthly', 'Previous Month', 'YTD', 'All Time', 'Date Range',
      'Apply', 'All loan officers', 'Taylor Example', 'Pipeline Board', 'Lender Board', 'Lead Source Board']) {
      expect(html).toContain(control);
    }
    expect(html).toContain('aria-label="Search pipeline clients"');
  });

  it('places five live report cards above the date controls and board with separate IDs', () => {
    const html = renderPilot();
    expect(html.match(/View pipeline report for /g)).toHaveLength(5);
    expect(html).toContain('Pilot · Live records');
    expect(html).toContain('aria-controls="pre-pipeline-overview"');
    expect(html).not.toContain('id="pipeline-overview"');
    expect(html.indexOf('id="pre-pipeline-overview"')).toBeLessThan(html.indexOf('>Monthly<'));
    for (const title of ['Loans by Stage', 'Loan Volume', 'Loan Type', 'Pending STP Age', 'Next Steps']) {
      expect(html).toContain('View pipeline report for ' + title);
    }
    expect(html).not.toContain('File Alerts');
    expect(html).not.toContain('Pilot · Read only');
    expect(html).not.toContain('/admin/arive');
  });

  it('labels each full stage count once and keeps search matches separate', () => {
    loading.deferredSearch = 'jules';
    const html = renderToStaticMarkup(
      <PipelinePage submissionConfig={null} initialReport={{
        ...fullReport,
        totals: { plusOne: 1, disclosures: 1234, pendingStp: 10, processing: 7, fundings: 0 },
        bucketRows: { ...fullReport.bucketRows, fundings: [] },
      }} />,
    );
    const headers = [...html.matchAll(/<header\b[^>]*>([\s\S]*?)<\/header>/g)]
      .map(match => match[1]).filter(header => header.includes('<dt>Volume</dt>'));
    expect(headers).toHaveLength(5);
    const counts = ['1 Unit', '1,234 Units', '10 Units', '7 Units', '0 Units'];
    headers.forEach((header, index) => {
      const [title, count] = header.split('<dl>')[0].split('</h3>');
      expect(title).toContain(stages[index]);
      expect(count.replace(/<[^>]*>/g, '').trim()).toBe(counts[index]);
    });
    expect(headers[2]).toContain('1 match in 1 shown');
    expect(headers.join('')).not.toContain('role="img"');
    expect(headers.join('')).not.toContain('<dt>Units</dt>');
    expect(headers.map(header => header.includes('<dt>Revenue</dt>'))).toEqual([true, false, false, true, true]);
  });

  it('preserves full dollar figures in the stage headers', () => {
    const html = renderToStaticMarkup(
      <PipelinePage submissionConfig={null} initialReport={{
        ...fullReport,
        boardMetrics: {
          ...fullReport.boardMetrics,
          processing: { volumeTotal: 3123456789, revenueTotal: 12568190 },
        },
      }} />,
    );
    expect(html).toContain('$3,123,456,789');
    expect(html).toContain('$12,568,190');
  });

  it('shows all five zero counts with no comparison bars on an empty board', () => {
    const empty: PipelineReport = {
      ...report,
      totals: { ...report.totals, plusOne: 0 },
      bucketRows: { ...report.bucketRows, plusOne: [] },
      boardMetrics: { ...report.boardMetrics, plusOne: { volumeTotal: 0, revenueTotal: 0 } },
    };
    const html = renderToStaticMarkup(<PipelinePage submissionConfig={null} initialReport={empty} />);
    expect(html.match(/<strong>0<\/strong> Units/g)).toHaveLength(5);
    expect(html.match(/<\/dl><\/header>/g)).toHaveLength(5);
  });

  it.each(['jules', '30003'])('filters borrower cards locally by %s without dropping a stage', term => {
    loading.deferredSearch = term;
    const html = renderPilot();
    expect(html).toContain('Jules Example');
    expect(html).not.toContain('Mindy Example');
    expect(html).not.toContain('Cameron Example');
    for (const stage of stages) expect(html).toContain('>' + stage + '<');
  });

  it.each([false, true])('keeps activity off the board with pilotMode=%s and keeps the shared-loan notice', (pilotMode) => {
    const withActivity = { ...fullReport, recentRows: client('processing', 'Recent Example', '60006') };
    const html = renderToStaticMarkup(<PipelinePage initialReport={withActivity} submissionConfig={null} pilotMode={pilotMode} />);
    expect(html).not.toContain('Recent Pipeline Activity');
    expect(html).not.toContain('Recent Example');
    expect(html).toContain('Shared loans appear for both assigned loan officers.');
    expect(html).toContain('data-pipeline-board="pre-processing"');
    expect(html.match(/View pipeline report for /g)).toHaveLength(5);
    for (const stage of stages) expect(html).toContain('>' + stage + '<');
  });

  it('renders the full board without Pilot when the mode is absent or false', () => {
    const normal = render();
    expect(normal).toContain('pre-pipeline-overview');
    expect(normal).toContain('Live records');
    expect(normal).not.toContain('Pilot ·');
    expect(normal).not.toContain('/pilot/submission');
    expect(normal).not.toContain('All loan officers');
    expect(normal).not.toContain('No pipeline activity in this range yet.');
    expect(normal).toBe(renderToStaticMarkup(
      <PipelinePage initialReport={report} submissionConfig={null} pilotMode={false} />,
    ));
  });
});

describe('Pipeline loan details', () => {
  const taskRow: PipelineMilestoneRow = {
    ...borrower,
    sharedLoanOfficerNames: ['Alex Example', 'Drew Example'],
    availableSubmissions: { disclosures: true, processing: true },
    fileDetails: {
      ...borrower.fileDetails,
      task: {
        title: 'Original request',
        queueStage: { label: 'In review', description: 'Verification pending', tone: 'info' },
        notes: [{ message: 'Sample task note', date: borrower.occurredAt, author: 'Reviewer', role: null, entryType: 'note' }],
        checklistItems: [{ label: 'Income verification', status: 'ORDERED', note: 'Awaiting the report' }],
        submittedFields: [{ label: 'Loan Type', value: 'Conventional' }],
      },
    },
  };

  function details(row: PipelineMilestoneRow, overrides: Partial<React.ComponentProps<typeof ClientDetailsModal>> = {}) {
    return renderToStaticMarkup(
      <ClientDetailsModal
        row={row} signal={row.updateSignal} shortcutLoading={null}
        onClose={vi.fn()} onActionPendingStp={vi.fn()} onReviewUpdate={vi.fn()} onSubmissionShortcut={vi.fn()}
        {...overrides}
      />,
    );
  }

  it('puts allowed actions and a live warning before the file and preserves the review information', () => {
    const html = details(taskRow);
    const header = html.split('File Overview')[0];
    expect(html).toContain('File Overview');
    for (const text of ['Review Task', 'Submit for Disclosures', 'Submit for Processing', 'Submissions create real tasks']) {
      expect(header).toContain(text);
    }
    expect(html).not.toContain('STP Action');
    for (const text of ['Alex Example / Drew Example', 'Verification pending', 'Income verification', 'Awaiting the report', 'Sample task note', 'Conventional']) {
      expect(html).toContain(text);
    }
  });

  it('separates contact, property, loan and employment details and ignores old raw fields', () => {
    const html = details({
      ...taskRow, fileDetails: {
        ...taskRow.fileDetails,
        loan: {
          ...taskRow.fileDetails.loan, borrowerPhone: '9495550142', borrowerEmail: 'test@example.com',
          propertyAddress: '10 Property Lane', borrowerAddress: '99 Residence Drive',
        },
        task: {
          ...taskRow.fileDetails.task!,
          submittedFields: [
            { label: 'Auto Created From Task Id', value: 'private-reference' },
            { label: 'Loan Officer Id', value: 'internal-id' },
            { label: 'Employer Address', value: '120 Work Avenue' },
            { label: 'Home Value', value: '235000.00' },
            { label: 'Title Held As', value: 'FeeSimple' },
            { label: 'Co-Borrower First Name', value: 'Sam' },
            { label: 'Co-Borrower Last Name', value: 'Example' },
            { label: 'Appraisal Needed', value: 'false' },
          ],
        },
      },
    });
    for (const text of ['Borrower Contact', '99 Residence Drive', 'tel:+19495550142', 'mailto:test@example.com',
      'Subject Property', '10 Property Lane', 'Sam Example', '$235,000', 'Fee Simple', '120 Work Avenue', '>No<']) {
      expect(html).toContain(text);
    }
    expect(html).not.toMatch(/Auto Created|Loan Officer Id|private-reference|internal-id/);
    expect(html.indexOf('10 Property Lane')).toBeLessThan(html.indexOf('Employment'));
    expect(html.indexOf('Employment')).toBeLessThan(html.indexOf('120 Work Avenue'));
    expect(details(taskRow)).toContain('Checking Arive');
    expect(html).not.toContain('Checking Arive');
    expect(details(taskRow)).not.toContain('Employer Address');
  });

  it('keeps the separate Pending STP action and only the permitted shortcut', () => {
    const html = details({
      ...taskRow, milestone: 'pendingStp', availableSubmissions: { disclosures: false, processing: true },
      fileDetails: {
        ...taskRow.fileDetails, loan: { ...taskRow.fileDetails.loan, propertyAddress: '15 Example Way' },
      },
    }, { shortcutError: 'Cannot open this loan' });
    expect(html).toContain('15 Example Way');
    expect(html).toContain('STP Action');
    expect(html).toContain('Pending STP actions update this loan');
    expect(html).toContain('Submit for Processing');
    expect(html).not.toContain('Submit for Disclosures');
    expect(html).toContain('role="alert">Cannot open this loan');
  });

  it('keeps both submission shortcuts disabled during prefill and does not invent actions for an unlinked record', () => {
    const html = details(taskRow, { shortcutLoading: taskRow.id + ':QC' });
    expect(html.match(/<button[^>]+disabled/g)).toHaveLength(2);
    expect(details(borrower)).not.toContain('Loan actions');
    expect(details(borrower, { signal: { tone: 'info', label: 'Updated' } })).toMatch(/<button[^>]+disabled/);
  });

  it('identifies a funding amount as expected revenue and keeps payroll navigation', () => {
    const html = details({
      ...borrower, milestone: 'fundings', milestoneLabel: 'Fundings',
      fileDetails: {
        ...borrower.fileDetails,
        payroll: {
          expectedRevenue: borrower.amount, submittedAt: borrower.occurredAt, paidAt: null,
          lender: 'Example Lender', loanType: 'VA', loanChannel: 'WHOLESALE', processingType: null,
        },
      },
    });
    expect(html).toContain('Expected Revenue');
    expect(html).toContain('Review Payroll');
    expect(html).toContain('Example Lender');
    expect(html).not.toContain('Review Task');
    expect(html).not.toContain('Submit for Processing');
  });

  it('does not grant a submission action when both shortcuts are disabled for the loan', () => {
    const html = details({ ...taskRow, availableSubmissions: { disclosures: false, processing: false } });
    expect(html).toContain('Review Task');
    expect(html).not.toContain('Submit for Disclosures');
    expect(html).not.toContain('Submit for Processing');
    expect(html).not.toContain('Submissions create real tasks');
  });
});

describe('Pre-Processing loading feedback', () => {
  it('renders ready cards immediately without an artificial search loading state', () => {
    const html = render();
    expect(html).toContain('Mindy Example');
    expect(html).toContain('1 visible card');
    expect(html).not.toContain('Filtering clients');
    expect(html).not.toContain('Loading...');
  });

  it('keeps the previous cards and usable search while a local filter catches up', () => {
    loading.deferredSearch = 'mindy';
    const html = render();
    expect(html).toContain('Mindy Example');
    expect(html).toContain('Filtering clients');
    expect(html.match(/role="status"/g)).toHaveLength(1);
    const input = html.match(/<input[^>]*aria-label="Search pipeline clients"[^>]*>/)?.[0];
    expect(input).toBeDefined();
    expect(input).not.toContain('disabled');
    expect(html).not.toContain('Searching this bucket.');
  });

  it('keeps loaded cards visible during a server refresh and uses one nonblocking shared status', () => {
    loading.report = true;
    const html = render();
    expect(html).toContain('Mindy Example');
    expect(html).toContain('Updating pipeline');
    expect(html).toContain('pointer-events-none absolute inset-x-3 top-3');
    expect(html.match(/role="status"/g)).toHaveLength(1);
  });
});
