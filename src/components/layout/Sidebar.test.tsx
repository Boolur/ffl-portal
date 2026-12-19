import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ role: 'MEDIA', pathname: '/team' }));
vi.mock('next/navigation', () => ({ usePathname: () => state.pathname, useRouter: () => ({}) }));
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

beforeEach(() => { state.pathname = '/team'; });

function sidebar(role: string, collapsed = false, mobileOpen = false) {
  state.role = role;
  return renderToStaticMarkup(
    <Sidebar collapsed={collapsed} mobileOpen={mobileOpen} onCloseMobile={() => {}} />
  );
}

function links(role: string, collapsed = false) {
  const markup = sidebar(role, collapsed);
  return Array.from(markup.matchAll(/<a [^>]*href="([^"]+)"/g), match => match[1]);
}

describe('active role navigation', () => {
  it.each(['ADMIN', 'ADMIN_I', 'ADMIN_II', 'ADMIN_III', 'MANAGER', 'LOAN_OFFICER', 'LOA',
    'DISCLOSURE_SPECIALIST', 'PROCESSOR_JR', 'PROCESSOR_SR', 'PROCESSING_MANAGER'])(
    'labels home as Dashboard for %s in both navigation layouts', role => {
      expect(sidebar(role)).toContain('>Dashboard</span>');
      expect(sidebar(role, true)).toMatch(/<a [^>]*aria-label="Dashboard"[^>]*href="\/"/);
      if (role === 'LOA' || role === 'LOAN_OFFICER') {
        expect(links(role).slice(0, 2)).toEqual(['/', '/tasks']);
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

describe('shared compact sidebar', () => {
  it.each(['ADMIN_III', 'ADMIN_II', 'ADMIN_I', 'MANAGER', 'LOAN_OFFICER', 'LOA', 'PROCESSOR_SR',
    'PROCESSOR_JR', 'DISCLOSURE_SPECIALIST', 'PROCESSING_MANAGER', 'MEDIA'])(
    'keeps the same groups and authorized links for %s across pages', role => {
      state.pathname = '/';
      const dashboard = links(role);
      const headings = sidebar(role).match(/<h2>[^<]+<\/h2>/g);
      expect(headings).toContain('<h2>Workspace</h2>');
      expect(headings).toContain('<h2>Directory</h2>');
      state.pathname = '/team';
      expect(sidebar(role).match(/<h2>[^<]+<\/h2>/g)).toEqual(headings);
      expect(links(role)).toEqual(dashboard);
      expect(links(role, true)).toEqual(dashboard);
    }
  );

  it('retains the grouped loan officer links on Leads and highlights only Leads', () => {
    state.pathname = '/leads';
    const markup = sidebar('LOAN_OFFICER');
    expect(markup.match(/<h2>[^<]+<\/h2>/g)).toEqual([
      '<h2>Workspace</h2>', '<h2>Performance</h2>', '<h2>Directory</h2>',
    ]);
    expect(markup.match(/aria-current="page"/g)).toHaveLength(1);
    expect(markup).toMatch(/<a [^>]*aria-current="page"[^>]*href="\/leads"/);
    expect(markup).not.toContain('href="/admin/');
  });

  it('groups Media links and marks the current page', () => {
    const markup = sidebar('MEDIA');
    expect(markup.match(/<h2>[^<]+<\/h2>/g)).toEqual([
      '<h2>Workspace</h2>', '<h2>Performance</h2>', '<h2>Directory</h2>',
    ]);
    expect(markup).toMatch(/<a [^>]*aria-current="page"[^>]*href="\/team"/);
  });

  it('labels collapsed links and restores full text when the mobile drawer opens', () => {
    const collapsed = sidebar('MEDIA', true);
    expect(collapsed).not.toContain('<h2>');
    expect(collapsed).toContain('aria-label="Team"');
    const drawer = sidebar('MEDIA', true, true);
    expect(drawer).toContain('aria-label="Close navigation"');
    expect(drawer).toContain('>Team</span>');
    expect(drawer).toContain('<h2>Directory</h2>');
  });
});
