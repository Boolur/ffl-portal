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
vi.mock('@/components/dashboard/DisclosureOverview', () => ({ DisclosureOverview: () => <div>Disclosure data</div> }));
vi.mock('@/components/dashboard/QcOverview', () => ({ QcOverview: () => <div>Processing data</div> }));
vi.mock('@/components/dashboard/ProcessorPipelineOverview', () => ({ ProcessorPipelineOverview: () => <div>Pipeline data</div> }));
vi.mock('@/components/media/PortalMedia', () => ({ PortalMedia: ({editor}: {editor?: boolean}) => <div>{editor ? 'Editor' : 'Announcements'}</div> }));
import { DashboardWrapper } from './DashboardWrapper';

function render(role: string, enabled: boolean, activeRole = role) {
  scope.role = activeRole;
  const desk = { newCount: 0, startedCount: 0, waitingMissingCount: 0, waitingApprovalCount: 0, loRespondedCount: 0, completedCount: 0 };
  return renderToStaticMarkup(<DashboardWrapper
    user={{role,id:'review', name:'Test User'}} mediaEnabled={enabled}
    recentRequests={{items:[],nextCursor:null}}
    summary={{disclosure:desk,processing:desk, requests:{ pendingCount:1, inProgressCount:2, completedCount:3, total:6 }}}
  />);
}
describe('dashboard rollout', () => {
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

  it.each(['LOAN_OFFICER', 'LOA'])('preserves %s request buttons and counts, replacing only the list', role => {
    const before = render(role, false);
    expect(before).toContain('Recent Task Requests');
    expect(before).not.toContain('Announcements');
    const after = render(role,true);
    expect(after).not.toContain('Recent Task Requests');
    expect(after.match(/Start Request/g)).toHaveLength(3);
    expect(after).toContain('Pending Requests');
    expect(after.indexOf('Announcements')).toBeGreaterThan(after.indexOf('Finished requests'));
  });
  it.each([
    ['PROCESSOR_SR','Pipeline data'], ['PROCESSING_MANAGER','Pipeline data'],
    ['PROCESSOR_JR','Processing data'], ['DISCLOSURE_SPECIALIST','Disclosure data'],
    ['ADMIN_III','Processing data'], ['MANAGER','Processing data'],
  ])('keeps the existing %s workspace above the staff feed', (role, existing) => {
    const after = render(role,true);
    expect(after).toContain(existing);
    expect(after.indexOf('Announcements')).toBeGreaterThan(after.indexOf(existing));
    expect(after).not.toContain('Editor');
    expect(render(role,false)).not.toContain('Announcements');
  });
});
