import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import { TopNav } from './TopNav';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next-auth/react', () => ({ signOut: vi.fn() }));
vi.mock('@/app/actions/notificationActions', () => ({
  getMyNotifications: vi.fn(), markAllNotificationsRead: vi.fn(), markNotificationRead: vi.fn(),
}));
vi.mock('@/lib/roleLabels', async () => import('../../lib/roleLabels'));
vi.mock('@/lib/portalLiveUpdates', () => ({ resetPortalIdentity: vi.fn() }));
vi.mock('@/lib/supportSummaryLoader', () => ({ invalidateSupportSummary: vi.fn() }));
vi.mock('./PilotModeToggle', () => ({ PilotModeToggle: () => <button role="switch" aria-checked="true">Pilot</button> }));
vi.mock('./PortalLoadingState', () => ({ PortalLoadingState: () => null }));

function header(pilot: boolean, role: UserRole = UserRole.LOAN_OFFICER) {
  return renderToStaticMarkup(
    <TopNav pilot={pilot} user={{ name: 'Sam Lee Jones', role }} availableRoles={[role]}
      onToggleSidebar={() => {}} onRoleChange={async () => {}} />
  );
}

describe('portal header', () => {
  it.each([false, true])('keeps the control set intact with Pilot %s', pilot => {
    const html = header(pilot);
    expect(html).toContain('aria-label="Toggle sidebar"');
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-label="Open notifications"');
    expect(html).toContain('aria-label="Open user menu"');
  });

  it('adds a local date and the current identity only in Pilot', () => {
    const standard = header(false);
    expect(standard).not.toContain('portal-date');
    expect(standard).not.toContain('Sam Lee Jones');
    const pilot = header(true);
    expect(pilot).toContain('portal-date');
    expect(pilot).toContain('>SJ</span>');
    expect(pilot).toContain('Sam Lee Jones<small>Loan Officer</small>');
    expect(header(true, UserRole.LOA)).toContain('<small>LOA</small>');
  });

  it('keeps Media free of the Pilot switch and task notifications', () => {
    const html = header(true, UserRole.MEDIA);
    expect(html).not.toContain('role="switch"');
    expect(html).not.toContain('Open notifications');
    expect(html).toContain('<small>Media</small>');
  });
});
