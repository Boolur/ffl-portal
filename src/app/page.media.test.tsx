import { UserRole } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { directoryRoles } from '../lib/teamAccess';
import { hasUiPilot } from '../lib/mediaPilot';
import Home from './page';

const db = vi.hoisted(() => ({
  session: vi.fn(), account: vi.fn(), feed: vi.fn(), summary: vi.fn(), recent: vi.fn(), officers: vi.fn(), lenders: vi.fn(),
}));
vi.mock('next-auth', () => ({ getServerSession: db.session }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw new Error(url); } }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/perf', () => ({ startPerfTimer: () => vi.fn() }));
vi.mock('@/lib/prisma', () => ({ prisma: {
  user: { findUnique: db.account, findMany: db.officers }, lender: { findMany: db.lenders },
} }));
vi.mock('@/lib/mediaPilot', async () => import('../lib/mediaPilot'));
vi.mock('@/lib/ariveSyncState', async () => import('../lib/ariveSyncState'));
vi.mock('@/lib/dashboardQueries', () => ({ getDashboardSummary: db.summary, getRecentDashboardRequests: db.recent }));
vi.mock('@/lib/mediaFeed', () => ({ loadMediaFeed: db.feed }));
vi.mock('@/components/dashboard/DashboardWrapper', () => ({ DashboardWrapper: () => null }));
vi.mock('@/components/media/PortalMedia', () => ({ PortalMedia: () => null }));

function login(role: UserRole, roles: UserRole[] = [role]) {
  const account = {
    id: 'staff', active: true, role: roles[0], roles,
    loanOfficerPilotEnabled: false, pilotViewEnabled: false, loQcTwoRowPilot: false,
    loDisclosureSubmissionEnabled: false, loQcSubmissionEnabled: false,
  };
  db.session.mockResolvedValue({ user: { id: 'staff', name: 'Staff', activeRole: role, role: roles[0], roles } });
  db.account.mockResolvedValue(account);
  return account;
}

describe('Overview media access', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('BISU_MEDIA_ENABLED', undefined);
    vi.stubEnv('PILOT_VIEW_ENABLED', 'false');
    db.feed.mockResolvedValue({ items: [] });
    db.summary.mockResolvedValue({ requests: { total: 0 } });
    db.recent.mockResolvedValue({ items: [], nextCursor: null });
    db.officers.mockResolvedValue([]);
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([UserRole.LOAN_OFFICER, UserRole.LOA])('loads only the officer directory for %s submissions', async role => {
    login(role);
    const officers = [{ id: 'officer', name: 'Test Officer' }];
    db.officers.mockResolvedValue(officers);
    for (const mediaEnabled of [true, false]) {
      vi.stubEnv('BISU_MEDIA_ENABLED', String(mediaEnabled));
      const { props } = await Home();
      expect(props.loanOfficerOptions).toEqual(officers);
      expect(props).not.toHaveProperty('lenderOptions');
      expect(db.recent).toHaveBeenCalledTimes(mediaEnabled ? 0 : 1);
    }
    expect(db.lenders).not.toHaveBeenCalled();
    expect(db.officers).toHaveBeenCalledTimes(2);
  });

  it.each(directoryRoles.filter(role => role !== UserRole.MEDIA))(
    'preloads published media for %s with no change to Pilot or submission permissions', async role => {
      const account = login(role);
      const { props } = await Home();
      expect(db.account).toHaveBeenCalledWith(expect.objectContaining({ where: { id: account.id } }));
      expect(db.feed).toHaveBeenCalledWith({ id: account.id, editor: false });
      expect(props.mediaEnabled).toBe(true);
      await expect(props.initialFeed).resolves.toEqual({ items: [] });
      expect(props.user).toMatchObject({
        role, officerSubmissionPilot: false, loQcTwoRowPilot: false,
        loDisclosureSubmissionEnabled: false, loQcSubmissionEnabled: false,
      });
      expect(hasUiPilot(account, role)).toBe(false);
    },
  );

  it('checks the selected role separately for Media editing, shell Pilot and officer submissions', async () => {
    vi.stubEnv('PILOT_VIEW_ENABLED', 'true');
    const roles = [UserRole.MEDIA, UserRole.ADMIN_III, UserRole.LOAN_OFFICER];
    const account = { ...login(UserRole.LOAN_OFFICER, roles), pilotViewEnabled: true };
    db.account.mockResolvedValue(account);
    const staff = await Home();
    expect(staff.props.mediaEnabled).toBe(true);
    expect(staff.props.user.officerSubmissionPilot).toBe(false);
    expect(db.feed).toHaveBeenLastCalledWith({ id: 'staff', editor: false });
    expect(hasUiPilot(account, UserRole.LOAN_OFFICER)).toBe(false);
    expect(hasUiPilot(account, UserRole.ADMIN_III)).toBe(true);
    expect(hasUiPilot(account, UserRole.MEDIA)).toBe(true);
    db.account.mockResolvedValue({ ...account, loanOfficerPilotEnabled: true });
    expect((await Home()).props.user.officerSubmissionPilot).toBe(true);
    login(UserRole.MEDIA, roles);
    const editor = await Home();
    expect(editor.props.editor).toBe(true);
    expect(db.feed).toHaveBeenLastCalledWith({ id: 'staff', editor: true });
    expect(db.summary).toHaveBeenCalledTimes(2);
  });

  it('does not preload for a missing, inactive or revoked account or an unselected role', async () => {
    const account = login(UserRole.LOAN_OFFICER);
    for (const unavailable of [null, { ...account, active: false }, { ...account, roles: [UserRole.LOA] }]) {
      db.account.mockResolvedValueOnce(unavailable);
      expect((await Home()).props.mediaEnabled).toBe(false);
    }
    db.session.mockResolvedValue({ user: { id: 'staff' } });
    expect((await Home()).props.mediaEnabled).toBe(false);
    expect(db.feed).not.toHaveBeenCalled();
  });

  it('redirects onboarding before reading any dashboard data', async () => {
    login(UserRole.ONBOARDING, [UserRole.MEDIA, UserRole.ONBOARDING]);
    await expect(Home()).rejects.toThrow('/onboarding');
    expect(db.account).not.toHaveBeenCalled();
    expect(db.summary).not.toHaveBeenCalled();
    expect(db.feed).not.toHaveBeenCalled();
  });

  it('keeps the previous dashboard and no feed during an emergency stop', async () => {
    vi.stubEnv('PILOT_VIEW_ENABLED', 'true');
    vi.stubEnv('BISU_MEDIA_ENABLED', 'false');
    const account = { ...login(UserRole.MANAGER), pilotViewEnabled: true };
    db.account.mockResolvedValue(account);
    const { props } = await Home();
    expect(props.mediaEnabled).toBe(false);
    expect(props.initialFeed).toBeUndefined();
    expect(db.recent).toHaveBeenCalledOnce();
    expect(db.feed).not.toHaveBeenCalled();
    expect(hasUiPilot(account, UserRole.MANAGER)).toBe(false);
  });
});
