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

function links(role: string, collapsed = false) {
  state.role = role;
  const markup = renderToStaticMarkup(
    <Sidebar collapsed={collapsed} mobileOpen={false} onCloseMobile={() => {}} />
  );
  return Array.from(markup.matchAll(/<a [^>]*href="([^"]+)"/g), match => match[1]);
}

describe('active role navigation', () => {
  it.each([false, true])('shows only the console and four shared pages for Media (collapsed %s)', collapsed => {
    expect(links('MEDIA', collapsed)).toEqual(['/', '/leaderboard', '/lenders', '/team', '/resources']);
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
