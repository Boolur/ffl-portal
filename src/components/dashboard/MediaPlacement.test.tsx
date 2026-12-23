import React from 'react';
import { UserRole } from '@prisma/client';
import { DomUtils, parseDocument } from 'htmlparser2';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const scope = vi.hoisted(() => ({
  role: 'LOAN_OFFICER', refresh: vi.fn().mockReturnValue({}), snapshot: vi.fn(),
}));
vi.mock('@/lib/impersonation', () => ({ useImpersonation: () => ({ activeRole: scope.role }) }));
vi.mock('@/lib/adminTiers', async () => import('../../lib/adminTiers'));
vi.mock('@/lib/usePortalRefresh', () => ({ usePortalRefresh: scope.refresh }));
vi.mock('@/app/actions/dashboardActions', () => ({ loadDashboardSnapshot: scope.snapshot }));
vi.mock('@/app/actions/processingPipelineActions', () => ({ getDashboardPipelineCounts: vi.fn() }));
vi.mock('@/components/layout/DashboardShell', () => ({ DashboardShell: ({children}: {children: React.ReactNode}) => children }));
vi.mock('@/components/layout/PortalLoadingState', () => ({ PortalLoadingState: () => null }));
vi.mock('@/components/loanOfficer/NewTaskModal', () => ({ NewTaskModal: () => null }));
vi.mock('./RecentDashboardRequests', () => ({ RecentDashboardRequests: () => <p>Recent Task Requests</p> }));
vi.mock('@/components/dashboard/LoanOfficerDashboard', async () => import('./LoanOfficerDashboard'));
vi.mock('@/components/dashboard/DisclosureOverview', async () => import('./DisclosureOverview'));
vi.mock('@/components/dashboard/QcOverview', async () => import('./QcOverview'));
vi.mock('@/components/dashboard/ProcessorPipelineOverview', () => ({ ProcessorPipelineOverview: ({compact}: {compact?:boolean}) => <div data-compact={compact}>Pipeline data</div> }));
vi.mock('@/components/media/PortalMedia', () => ({ PortalMedia: ({editor}: {editor?: boolean}) => <div>{editor ? 'Editor' : 'Announcements'}</div> }));
import { DashboardWrapper } from './DashboardWrapper';
import { OpenRequests } from './AdminDashboard';
import { canAccessPipelinePortal } from '../../lib/pipelinePilot';

function submissionButtons(html: string) {
  const groups = DomUtils.findAll(
    node => node.attribs.role === 'group' && node.attribs['aria-label'] === 'Submit a request',
    parseDocument(html).children,
  );
  expect(groups).toHaveLength(1);
  return DomUtils.getElementsByTagName('button', groups[0].children).map(button => ({
    text: DomUtils.textContent(button),
    disabled: 'disabled' in button.attribs,
  }));
}

function render(
  role: string,
  enabled: boolean,
  activeRole = role,
  permissions: Partial<React.ComponentProps<typeof DashboardWrapper>['user']> = {},
) {
  scope.role = activeRole;
  const desk = { newCount: 0, startedCount: 0, waitingMissingCount: 0, waitingApprovalCount: 0, loRespondedCount: 0, completedCount: 0 };
  return renderToStaticMarkup(<DashboardWrapper
    user={{role,id:'review', name:'Test User', ...permissions}} mediaEnabled={enabled}
    recentRequests={{items:[],nextCursor:null}}
    summary={{disclosure:desk,processing:desk, requests:{ pendingCount:0, inProgressCount:1, completedCount:90, total:91 }}}
  />);
}
describe('dashboard rollout', () => {
  it.each([UserRole.LOAN_OFFICER, UserRole.LOA, UserRole.ADMIN])(
    'requests recent tasks on live refresh only when the %s dashboard displays them', async role => {
      for (const enabled of [true, false]) {
        scope.refresh.mockClear();
        scope.snapshot.mockClear();
        const html = render(role, enabled);
        for (const [topic, load, , active] of scope.refresh.mock.calls) {
          if (topic === 'overview' && active !== false) await load();
        }
        expect(scope.snapshot).toHaveBeenCalledExactlyOnceWith(html.includes('Recent Task Requests'));
      }
    },
  );

  it.each(Object.values(UserRole))('matches dashboard charts to Pipeline access for %s', role => {
    const html = render(role, true);
    const eligible = canAccessPipelinePortal({ role });
    const links = DomUtils.getElementsByTagName('a', parseDocument(html).children)
      .filter(link => DomUtils.textContent(link).trim() === 'View Pipeline');
    expect(links).toHaveLength(eligible ? 1 : 0);
    expect(render(role, false)).not.toMatch(/Current Pipeline|Loans by Status|View Pipeline/);
    if (!eligible) {
      expect(html).not.toMatch(/Current Pipeline|Loans by Status|View Pipeline|href="\/pipeline"/);
      return;
    }

    expect(links[0].attribs.href).toBe('/pipeline');
    const boundary = role === UserRole.LOAN_OFFICER || role === UserRole.LOA
      ? 'aria-label="Submit a request"' : 'Announcements';
    expect(html).toContain(boundary);
    const top = html.split(boundary)[0];
    expect(top).toContain('Current Pipeline');
    expect(top).toContain('Loans by Status');
    expect(top).toContain('View Pipeline');
    expect(top.indexOf('Current Pipeline')).toBeLessThan(top.indexOf('Loans by Status'));
  });

  it.each([
    ['ADMIN_III', 'DISCLOSURE_SPECIALIST'],
    ['LOAN_OFFICER', 'LOA'],
    ['PROCESSING_MANAGER', 'PROCESSOR_SR'],
  ])('hides the previous %s pipeline while switching to %s', (previous, current) => {
    expect(render(previous, true, current)).not.toMatch(/Current Pipeline|Loans by Status|View Pipeline|href="\/pipeline"/);
  });

  it.each([
    ['ADMIN_I', false, false], ['ADMIN_II', true, false],
    ['ADMIN_III', true, true], ['ADMIN', true, true],
  ] as const)('shows only the active %s management shortcuts', (role, leads, reports) => {
    const html = render(role, true);
    expect(html).toContain('<h1>Dashboard</h1>');
    expect(html).toContain('aria-label="Admin shortcuts"');
    expect(html).toContain('href="/admin/users"');
    expect(html).toContain('href="/admin/support"');
    expect(html.includes('href="/admin/leads"')).toBe(leads);
    expect(html.includes('href="/reports"')).toBe(reports);
    expect(html).toContain('Open Requests');
    expect(render(role, true, 'LOAN_OFFICER')).not.toContain('Admin shortcuts');
  });
  it.each(['MANAGER','LOAN_OFFICER','LOA','PROCESSOR_SR','PROCESSOR_JR','PROCESSING_MANAGER','DISCLOSURE_SPECIALIST'])(
    'keeps %s on the Dashboard without admin tools', role => {
      const html = render(role,true);
      expect(html).toContain('<h1>Dashboard</h1>');
      expect(html).not.toMatch(/Admin shortcuts|href="\/admin\//);
    },
  );
  it('counts blocked files in the open total and excludes completed work', () => {
    const html = renderToStaticMarkup(<OpenRequests requests={{
      total: 265, completedCount: 222, pendingCount: 19, inProgressCount: 22,
    }} />);
    expect(html).toContain('href="/tasks"');
    expect(html).toContain('<span>43</span>');
    expect(html).toContain('Blocked</dt><dd>2</dd>');
    expect(html).not.toContain('222');
    const empty = renderToStaticMarkup(<OpenRequests requests={{
      total: 300, completedCount: 300, pendingCount: 0, inProgressCount: 0,
    }} />);
    expect(empty).not.toMatch(/NaN|Infinity|conic-gradient/);
    expect(empty).toContain('<span>0</span>');
  });
  it.each(['LOAN_OFFICER', 'MANAGER', 'PROCESSOR_SR', 'MEDIA'])(
    'opens only the editor when the active role becomes Media on a %s page', role => {
      for (const pilot of [false, true]) {
        expect(render(role, pilot, 'MEDIA')).toBe('<div>Editor</div>');
      }
    },
  );
  it('does not give another role an editor from a stale Media page', () => {
    expect(render('MEDIA', true, 'LOAN_OFFICER')).not.toContain('Editor');
  });

  it.each(['LOAN_OFFICER', 'LOA'])('places the %s submission row between the desks and announcements', role => {
    const before = render(role, false);
    expect(before).toContain('Recent Task Requests');
    expect(before).toContain('Pending Requests');
    expect(before).toContain('Currently being processed');
    expect(before).toContain('Finished requests');
    expect(before.match(/Start Request/g)).toHaveLength(3);
    expect(before).not.toContain('Log a new client');
    expect(before).not.toContain('aria-label="Request Status"');
    expect(before).not.toContain('aria-label="Request overview"');
    expect(before).not.toContain('Announcements');
    const after = render(role, true);
    expect(after).not.toMatch(/Recent Task Requests|Pending Requests|Currently being processed|Finished requests/);
    expect(submissionButtons(after)).toHaveLength(3);
    expect(after).not.toMatch(/Start Request|>Active<|app-page-subtitle/);
    expect(after).toContain('Log a new client');
    expect(after).toContain('Send initial documents');
    expect(after).toContain('Send a complete file');
    const header = after.slice(0, after.indexOf('aria-label="Submit a request"'));
    expect(after).not.toContain('aria-label="Request Status"');
    expect(header).toContain('aria-label="Request overview"');
    expect(header).toContain('Open Requests');
    expect(header).toContain('>Disclosure Desk</h2>');
    expect(header).toContain('>Jr Processing Desk</h2>');
    expect(header.indexOf('Open Requests')).toBeLessThan(header.indexOf('>Disclosure Desk</h2>'));
    expect(header.indexOf('>Disclosure Desk</h2>')).toBeLessThan(header.indexOf('>Jr Processing Desk</h2>'));
    expect(header.indexOf('>Jr Processing Desk</h2>')).toBeLessThan(header.indexOf('Current Pipeline'));
    expect(header).toContain('href="/tasks"');
    const taskLinks = Array.from(after.matchAll(/href="(\/tasks[^"]*)"/g), match => match[1]);
    const buckets = [
      'submitted-disclosures', 'action-required', 'action-required', 'returned-to-disclosure', 'disclosures-sent-completed',
      'submitted-qc', 'submitted-qc', 'action-required-qc', 'returned-to-qc', 'qc-completed',
    ];
    expect(taskLinks.sort()).toEqual(['/tasks', ...buckets.map(bucket => '/tasks?bucket=' + bucket)].sort());
    expect(after.match(/Announcements/g)).toHaveLength(1);
    expect(after.indexOf('Announcements')).toBeGreaterThan(after.lastIndexOf('</button>'));
  });
  it.each(['LOAN_OFFICER', 'LOA'])('respects %s submission permissions on each compact card', role => {
    for (const disclosures of [false, true]) {
      for (const processing of [false, true]) {
        const html = render(role, true, role, {
          loDisclosureSubmissionEnabled: disclosures,
          loQcSubmissionEnabled: processing,
        });
        const buttons = submissionButtons(html);
        expect(buttons).toHaveLength(3);
        expect(buttons[0].text).toContain('Submit +1');
        expect(buttons[0].disabled).toBe(false);
        expect(buttons[0].text).not.toContain('Disabled by Admin');
        expect(buttons[1].text).toContain('Submit for Disclosures');
        expect(buttons[2].text).toContain('Submit for Processing');
        expect(buttons[1].disabled).toBe(!disclosures);
        expect(buttons[2].disabled).toBe(!processing);
        expect(buttons[1].text.includes('Disabled by Admin')).toBe(!disclosures);
        expect(buttons[2].text.includes('Disabled by Admin')).toBe(!processing);
      }
    }
  });
  it('keeps the Pilot file notice specific to officers in the processing test', () => {
    const flags = { officerSubmissionPilot: true };
    expect(render('LOAN_OFFICER', true, 'LOAN_OFFICER', flags)).toContain('Send a Pilot test file');
    expect(render('LOA', true, 'LOA', flags)).toContain('Send a complete file');
  });
  it.each([
    'PROCESSOR_JR', 'DISCLOSURE_SPECIALIST', 'ADMIN', 'ADMIN_I', 'ADMIN_II', 'ADMIN_III', 'MANAGER',
  ])('shows only the desks for %s above the staff feed', role => {
    const after = render(role, true);
    const before = render(role, false);
    const admin = role.startsWith('ADMIN');
    const leadership = role === 'MANAGER' || admin;
    const header = after.split('Announcements')[0];
    expect(header).toContain('Open Requests');
    expect(header.includes('>Disclosure Desk</h2>')).toBe(leadership || role === 'DISCLOSURE_SPECIALIST');
    expect(header.includes('>Jr Processing Desk</h2>')).toBe(leadership || role === 'PROCESSOR_JR');
    expect(header.includes('Files you already started')).toBe(role === 'PROCESSOR_JR');
    expect(header.includes('href="/tasks?bucket=new-disclosure"')).toBe(role !== 'PROCESSOR_JR');
    expect(header.includes('href="/tasks?bucket=qc-started"')).toBe(role !== 'DISCLOSURE_SPECIALIST');
    expect(header.match(/href="\/tasks\?bucket=/g)).toHaveLength(leadership ? 10 : 5);
    expect(after.match(/Announcements/g)).toHaveLength(1);
    expect(after).not.toContain('app-page-subtitle');
    expect(after).not.toMatch(/Submit a request|Request Status|Pipeline data|Editor/);
    expect(before).not.toContain('Announcements');
    expect(before.includes('aria-label="Request overview"')).toBe(admin);
    if (!admin) {
      expect(before.includes('New Processing Requests in Queue')).toBe(role !== 'DISCLOSURE_SPECIALIST');
      expect(before.includes('My Started Processing Requests')).toBe(role === 'PROCESSOR_JR');
      expect(before.includes('New Requests in Queue')).toBe(role !== 'PROCESSOR_JR');
    }
  });

  it.each(['PROCESSOR_SR', 'PROCESSING_MANAGER'])('keeps %s pipeline totals above announcements without desk links', role => {
    const after = render(role, true);
    const header = after.split('Announcements')[0];
    for (const sheet of ['Active Pipeline', 'Restructures', 'Fundings']) expect(header).toContain(sheet);
    expect(after.match(/Announcements/g)).toHaveLength(1);
    expect(after).not.toMatch(/Open Requests|href="\/tasks|Submit a request|Request Status|Editor|app-page-subtitle|Pipeline data/);
    const before = render(role, false);
    expect(before).toContain('data-compact="false"');
    expect(before).not.toContain('Announcements');
  });
});
