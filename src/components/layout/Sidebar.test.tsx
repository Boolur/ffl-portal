import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ role: 'MEDIA' }));
vi.mock('next/navigation', () => ({ usePathname: () => '/team', useRouter: () => ({}) }));
vi.mock('next-auth/react', () => ({ useSession: () => ({
  data: { user: { id: 'viewer', role: 'ADMIN_III', activeRole: state.role, roles: ['ADMIN_III', state.role] } },
}) }));
vi.mock('@/lib/impersonation', () => ({ useImpersonation: () => ({ activeRole: state.role }) }));
vi.mock('@/lib/supportSummaryLoader', () => ({ invalidateSupportSummary: vi.fn(), loadSupportSummary: vi.fn() }));
vi.mock('@/lib/adminTiers', async () => import('../../lib/adminTiers'));
vi.mock('@/lib/mediaWorkspaceRoutes', async () => import('../../lib/mediaWorkspaceRoutes'));
vi.mock('@/lib/teamAccess', async () => import('../../lib/teamAccess'));
vi.mock('@/lib/lendersPilot', async () => import('../../lib/lendersPilot'));
vi.mock('@/lib/leadsPilot', async () => import('../../lib/leadsPilot'));
vi.mock('@/lib/payrollPilot', async () => import('../../lib/payrollPilot'));
vi.mock('@/lib/pipelinePilot', async () => import('../../lib/pipelinePilot'));
vi.mock('@/lib/leaderboardAccess', async () => import('../../lib/leaderboardAccess'));
vi.mock('@/lib/onboardingFeature', async () => import('../../lib/onboardingFeature'));
import { Sidebar } from './Sidebar';

function sidebar(role: string, collapsed = false, pilot = false, mobileOpen = false) {
  state.role = role;
  return renderToStaticMarkup(
    <Sidebar pilot={pilot} collapsed={collapsed} mobileOpen={mobileOpen} onCloseMobile={() => {}} />
  );
}

function links(role: string, collapsed = false, pilot = false) {
  const markup = sidebar(role, collapsed, pilot);
  return Array.from(markup.matchAll(/<a [^>]*href="([^"]+)"/g), match => match[1]);
}

describe('active role navigation', () => {
  it.each(['ADMIN', 'ADMIN_I', 'ADMIN_II', 'ADMIN_III', 'MANAGER', 'LOAN_OFFICER', 'LOA',
    'DISCLOSURE_SPECIALIST', 'PROCESSOR_JR', 'PROCESSOR_SR', 'PROCESSING_MANAGER'])(
    'labels home as Dashboard for %s in both navigation layouts', role => {
      for (const pilot of [false, true]) {
        expect(sidebar(role, false, pilot)).toContain('>Dashboard</span>');
        expect(sidebar(role, true, pilot)).toMatch(/<a [^>]*aria-label="Dashboard"[^>]*href="\/"/);
        if (role === 'LOA' || role === 'LOAN_OFFICER') {
          expect(links(role, false, pilot).slice(0, 2)).toEqual(['/', '/tasks']);
        }
      }
    }
  );

  it.each([false, true])('shows only the console and four shared pages for Media (collapsed %s)', collapsed => {
    expect(links('MEDIA', collapsed)).toEqual(['/', '/leaderboard', '/lenders', '/team', '/resources']);
    expect(sidebar('MEDIA', collapsed)).toContain('Media &amp; Events');
  });

  it.each(['ADMIN', 'ADMIN_I', 'ADMIN_II', 'ADMIN_III', 'MANAGER', 'LOAN_OFFICER', 'LOA',
    'DISCLOSURE_SPECIALIST', 'PROCESSOR_JR', 'PROCESSOR_SR', 'PROCESSING_MANAGER'])(
    'shows the Team directory for %s', role => {
      expect(links(role)).toContain('/team');
    }
  );

  it.each(['ONBOARDING', 'VA', 'QC'])('keeps Team hidden for %s', role => {
    expect(links(role)).not.toContain('/team');
  });
});

describe('Pilot sidebar', () => {
  it.each(['ADMIN_III', 'ADMIN_II', 'ADMIN_I', 'MANAGER', 'LOAN_OFFICER', 'LOA', 'PROCESSOR_SR',
    'PROCESSOR_JR', 'DISCLOSURE_SPECIALIST', 'PROCESSING_MANAGER', 'MEDIA'])(
    'keeps exactly the same authorized links for %s', role => {
      const standard = links(role).sort();
      expect(links(role, false, true).sort()).toEqual(standard);
      expect(links(role, true, true).sort()).toEqual(standard);
    }
  );

  it('groups Media links only in Pilot and marks the current page', () => {
    expect(sidebar('MEDIA')).not.toContain('<h2>');
    const markup = sidebar('MEDIA', false, true);
    expect(markup.match(/<h2>[^<]+<\/h2>/g)).toEqual([
      '<h2>Workspace</h2>', '<h2>Performance</h2>', '<h2>Directory</h2>',
    ]);
    expect(markup).toMatch(/<a [^>]*aria-current="page"[^>]*href="\/team"/);
  });

  it('labels collapsed links and restores full text when the mobile drawer opens', () => {
    const collapsed = sidebar('MEDIA', true, true);
    expect(collapsed).not.toContain('<h2>');
    expect(collapsed).toContain('aria-label="Team"');
    const drawer = sidebar('MEDIA', true, true, true);
    expect(drawer).toContain('aria-label="Close navigation"');
    expect(drawer).toContain('>Team</span>');
    expect(drawer).toContain('<h2>Directory</h2>');
  });
});
