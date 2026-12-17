import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const scope = vi.hoisted(() => ({ role: 'LOAN_OFFICER' }));
vi.mock('@/lib/impersonation', () => ({ useImpersonation: () => ({ activeRole: scope.role }) }));
vi.mock('@/lib/adminTiers', async () => import('../../lib/adminTiers'));
vi.mock('@/lib/usePortalRefresh', () => ({ usePortalRefresh: () => ({}) }));
vi.mock('@/app/actions/dashboardActions', () => ({ loadDashboardSnapshot: vi.fn() }));
vi.mock('@/components/layout/DashboardShell', () => ({ DashboardShell: ({children}: {children: React.ReactNode}) => children }));
vi.mock('@/components/layout/PortalLoadingState', () => ({ PortalLoadingState: () => null }));
vi.mock('@/components/loanOfficer/NewTaskModal', () => ({ NewTaskModal: () => null }));
vi.mock('./RecentDashboardRequests', () => ({ RecentDashboardRequests: () => <p>Recent Task Requests</p> }));
vi.mock('@/components/dashboard/LoanOfficerDashboard', async () => import('./LoanOfficerDashboard'));
type DeskProps = { compact?: boolean; adminDesk?: boolean; personalStarted?: boolean };
vi.mock('@/components/dashboard/DisclosureOverview', () => ({
  DisclosureOverview: ({compact, adminDesk}: DeskProps) => <div data-compact={compact} data-desk={adminDesk}>Disclosure data</div>,
}));
vi.mock('@/components/dashboard/QcOverview', () => ({
  QcOverview: ({compact, adminDesk, personalStarted}: DeskProps) => <div data-compact={compact} data-desk={adminDesk} data-personal={personalStarted}>Processing data</div>,
}));
vi.mock('@/components/dashboard/ProcessorPipelineOverview', () => ({ ProcessorPipelineOverview: ({compact}: {compact?:boolean}) => <div data-compact={compact}>Pipeline data</div> }));
vi.mock('@/components/media/PortalMedia', () => ({ PortalMedia: ({editor}: {editor?: boolean}) => <div>{editor ? 'Editor' : 'Announcements'}</div> }));
import { DashboardWrapper } from './DashboardWrapper';
import { OpenRequests } from './AdminDashboard';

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
    expect(html).toContain('Open requests');
    expect(render(role, true, 'LOAN_OFFICER')).not.toContain('Admin shortcuts');
  });
  it.each(['MANAGER','LOAN_OFFICER','LOA','PROCESSOR_SR','PROCESSOR_JR','PROCESSING_MANAGER','DISCLOSURE_SPECIALIST'])(
    'keeps %s on the Dashboard without admin tools', role => {
      const html = render(role,true);
      expect(html).toContain('<h1>Dashboard</h1>');
      expect(html).not.toMatch(/Admin shortcuts|Open requests|href="\/admin\//);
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

  it.each(['LOAN_OFFICER', 'LOA'])('moves %s counts into the header when the staff feed is enabled', role => {
    const before = render(role, false);
    expect(before).toContain('Recent Task Requests');
    expect(before).toContain('Pending Requests');
    expect(before).toContain('Currently being processed');
    expect(before).toContain('Finished requests');
    expect(before.match(/Start Request/g)).toHaveLength(3);
    expect(before).not.toContain('Log a new client');
    expect(before).not.toContain('aria-label="Request Status"');
    expect(before).not.toContain('Announcements');
    const after = render(role, true);
    expect(after).not.toMatch(/Recent Task Requests|Pending Requests|Currently being processed|Finished requests/);
    expect(after.match(/<button /g)).toHaveLength(3);
    expect(after).not.toMatch(/Start Request|>Active<|app-page-subtitle/);
    expect(after).toContain('Log a new client');
    expect(after).toContain('Send initial documents');
    expect(after).toContain('Send a complete file');
    const header = after.slice(0, after.indexOf('Submit +1'));
    expect(header).toContain('aria-label="Request Status"');
    expect(header).toContain('href="/tasks"');
    expect(header.replace(/<[^>]+>/g, ' ')).toMatch(/0\s+Pending\s+1\s+In Progress\s+90\s+Completed/);
    expect(after.indexOf('Announcements')).toBeGreaterThan(after.lastIndexOf('</button>'));
  });
  it.each(['LOAN_OFFICER', 'LOA'])('respects %s submission permissions on each compact card', role => {
    for (const disclosures of [false, true]) {
      for (const processing of [false, true]) {
        const html = render(role, true, role, {
          loDisclosureSubmissionEnabled: disclosures,
          loQcSubmissionEnabled: processing,
        });
        const buttons = html.match(/<button .*?<\/button>/g) ?? [];
        expect(buttons).toHaveLength(3);
        expect(buttons[0]).toContain('Submit +1');
        expect(buttons[0]).not.toMatch(/disabled=|Disabled by Admin/);
        expect(buttons[1]).toContain('Submit for Disclosures');
        expect(buttons[2]).toContain('Submit for Processing');
        expect(buttons[1].includes('disabled=')).toBe(!disclosures);
        expect(buttons[2].includes('disabled=')).toBe(!processing);
        expect(buttons[1].includes('Disabled by Admin')).toBe(!disclosures);
        expect(buttons[2].includes('Disabled by Admin')).toBe(!processing);
      }
    }
  });
  it('keeps the Pilot file notice specific to officers in the processing test', () => {
    const flags = { officerSubmissionPilot: true };
    expect(render('LOAN_OFFICER', true, 'LOAN_OFFICER', flags)).toContain('Send a Pilot test file');
    expect(render('LOA', true, 'LOA', flags)).toContain('Send a complete file');
  });
  it.each([
    ['PROCESSOR_SR','Pipeline data'], ['PROCESSING_MANAGER','Pipeline data'],
    ['PROCESSOR_JR','Processing data'], ['DISCLOSURE_SPECIALIST','Disclosure data'],
    ['ADMIN','Processing data'], ['ADMIN_I','Processing data'], ['ADMIN_II','Processing data'],
    ['ADMIN_III','Processing data'], ['MANAGER','Processing data'],
  ])('keeps the existing %s workspace above the staff feed', (role, existing) => {
    const after = render(role,true);
    expect(after).toContain(existing);
    const admin = role.startsWith('ADMIN');
    const leadership = role === 'MANAGER' || admin;
    expect(after.match(/data-compact="true"/g) ?? []).toHaveLength(admin ? 0 : leadership ? 2 : 1);
    for (const view of [after, render(role, false)]) {
      expect(view.match(/data-desk="true"/g) ?? []).toHaveLength(admin ? 2 : 0);
    }
    expect(after.includes('data-personal="true"')).toBe(role === 'PROCESSOR_JR');
    expect(after.includes('Disclosure data')).toBe(leadership || role === 'DISCLOSURE_SPECIALIST');
    expect(after.match(/Announcements/g)).toHaveLength(1);
    expect(after).not.toContain('app-page-subtitle');
    expect(render(role,false)).not.toContain('data-compact="true"');
    expect(after).not.toContain('Log a new client');
    expect(after).not.toContain('aria-label="Request Status"');
    expect(after.indexOf('Announcements')).toBeGreaterThan(after.indexOf(existing));
    expect(after).not.toContain('Editor');
    expect(render(role,false)).not.toContain('Announcements');
  });
});
