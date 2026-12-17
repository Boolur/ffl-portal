import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  session: vi.fn(),
  user: { findUnique: vi.fn(), findMany: vi.fn() },
  leadUserTeam: { findMany: vi.fn() },
  leadVendor: { findMany: vi.fn() },
  task: { findMany: vi.fn(), findUnique: vi.fn() },
  pendingStpDisposition: { findMany: vi.fn() },
  payrollCompRequest: { findMany: vi.fn() },
  lender: { findMany: vi.fn(), create: vi.fn() },
}));
vi.mock('next-auth', () => ({ getServerSession: db.session }));
vi.mock('next/cache', () => ({ unstable_noStore: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/prisma', () => ({ prisma: db }));
vi.mock('@/lib/supabaseAdmin', () => ({}));
vi.mock('@/lib/adminTiers', async () => import('../../lib/adminTiers'));
vi.mock('@/lib/directoryActor', async () => import('../../lib/directoryActor'));
vi.mock('@/lib/leaderboardAccess', async () => import('../../lib/leaderboardAccess'));
vi.mock('@/lib/leaderboardQuery', async () => import('../../lib/leaderboardQuery'));
vi.mock('@/lib/lendersPilot', async () => import('../../lib/lendersPilot'));
vi.mock('@/app/actions/leaderboardActions', async () => import('./leaderboardActions'));
vi.mock('@/components/layout/PortalLoadingState', () => ({ PortalLoadingState: () => null }));
vi.mock('@/components/admin/leads/LeadUserTeamManager', () => ({ teamColorClasses: () => ({}) }));
vi.mock('@/components/admin/leads/shared/columnCustomization', async () =>
  import('../../components/admin/leads/shared/columnCustomization'));

import { LeaderboardPage } from '../../components/leaderboard/LeaderboardPage';
import { leaderboardQueryFilters, leaderboardRangeHref } from '../../lib/leaderboardQuery';
import {
  actionPendingStpLoan, getLeaderboardClientMilestoneReport, getLeaderboardDeadDealReport,
  getLeaderboardFallOutReport, getLeaderboardReport, getLeaderboardWaterfallReport,
  updateLeaderboardLoanDetails, type LeaderboardEditInput,
} from './leaderboardActions';
import { createLender, getLenderLogoDownloadUrl, listLendersForAdmin, listLendersForDirectory } from './lenderActions';

function login(activeRole = 'MEDIA', roles = [activeRole]) {
  const user = { id: 'officer', role: roles[0], roles, activeRole, active: true };
  db.session.mockResolvedValue({ user });
  db.user.findUnique.mockResolvedValue(user);
}

afterEach(() => vi.unstubAllEnvs());

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('BISU_MEDIA_ENABLED', 'true');
  login();
  const loan = {
    id: 'privateLoan', loanOfficerId: 'officer', amount: 325000, loanOfficer: { name: 'Test Officer' },
    borrowerName: 'privateBorrower', loanNumber: 'privateNumber', propertyAddress: 'privateAddress',
  };
  const task = {
    id: 'privateTask', loan, kind: 'SUBMIT_PLUS_ONE', createdAt: new Date(),
    submissionData: { lender: 'Example Lender', projectedRevenue: 96321, leadSource: 'Referral' },
  };
  db.user.findMany.mockResolvedValue([{ id: 'officer', name: 'Test Officer', email: 'test@example.org' }]);
  db.leadUserTeam.findMany.mockResolvedValue([]);
  db.leadVendor.findMany.mockResolvedValue([{ id: 'privateVendor' }]);
  db.task.findMany.mockResolvedValueOnce([task]).mockResolvedValueOnce([task]).mockResolvedValue([]);
  db.pendingStpDisposition.findMany.mockResolvedValue([]);
  db.payrollCompRequest.findMany.mockResolvedValue([{ ...loan, loan, paidAt: new Date(), expectedRevenue: 97531 }]);
  db.lender.findMany.mockResolvedValue([{ id: 'lender', name: 'Active Lender', contacts: [], links: [], logoFilename: 'privateFilename' }]);
});

describe('Media directory access', () => {
  it.each([['MEDIA'], ['ADMIN_III', 'MANAGER', 'MEDIA', 'LOAN_OFFICER']])('limits active Media to rankings with primary %s', async (...roles) => {
    login('MEDIA', roles);
    const report = await getLeaderboardReport();
    expect(report).toMatchObject({
      summaryOnly: true, canEdit: false, canExportReports: false, canViewAllDetails: false,
      detailRows: [], loanOfficerOptions: [], leadVendorOptions: [],
      totals: { plusOne: { units: 1, volume: 325000 }, fundings: { units: 1, volume: 325000 } },
    });
    expect(JSON.stringify(report)).not.toMatch(/private|96321|97531/);
    const html = renderToStaticMarkup(<LeaderboardPage initialReport={report} />);
    expect(html).toContain('Test Officer');
    expect(html).not.toMatch(/highlighted|Reports|revenue/i);
    expect(db.leadVendor.findMany).not.toHaveBeenCalled();
    expect(db.task.findMany.mock.calls[0][0].select.loan.select).toMatchObject({
      borrowerName: false, propertyAddress: false,
    });
    expect(db.payrollCompRequest.findMany.mock.calls[0][0].select).toMatchObject({
      borrowerName: false, loanNumber: false, expectedRevenue: false,
    });
  });

  it('denies all exports, edits and loan actions even with other roles', async () => {
    login('MEDIA', ['ADMIN_III', 'MANAGER', 'MEDIA']);
    for (const report of [
      () => getLeaderboardClientMilestoneReport('processing'), getLeaderboardDeadDealReport,
      getLeaderboardFallOutReport, getLeaderboardWaterfallReport,
    ]) await expect(report()).rejects.toThrow('Unauthorized');
    expect(await updateLeaderboardLoanDetails({} as LeaderboardEditInput)).toMatchObject({ success: false });
    expect(await actionPendingStpLoan({ plusOneTaskId: 'privateTask', disposition: 'DNQ' })).toMatchObject({ success: false });
    expect(db.task.findUnique).not.toHaveBeenCalled();
    expect(db.task.findMany).not.toHaveBeenCalled();
  });

  it('keeps the directory read-only and scoped to active lenders', async () => {
    login('MEDIA', ['ADMIN_III', 'MEDIA']);
    const directory = await listLendersForDirectory();
    expect(directory).toMatchObject({ success: true, lenders: [{ name: 'Active Lender', logoFilename: null }] });
    expect(db.lender.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { active: true } }));
    expect(await listLendersForAdmin()).toMatchObject({ success: false });
    expect(await createLender({ name: 'Example' })).toMatchObject({ success: false });
    expect(await getLenderLogoDownloadUrl('lender')).toMatchObject({ success: false });
    expect(db.lender.create).not.toHaveBeenCalled();
  });

  it.each(['disabled', 'revoked', 'inactive'])('rejects %s Media access before reading either dataset', async reason => {
    if (reason === 'disabled') vi.stubEnv('BISU_MEDIA_ENABLED', 'false');
    else db.user.findUnique.mockResolvedValue({
      active: reason !== 'inactive', role: 'MEDIA', roles: [reason === 'revoked' ? 'LOA' : 'MEDIA'],
    });
    await expect(getLeaderboardReport()).rejects.toThrow('Unauthorized');
    expect(await listLendersForDirectory()).toMatchObject({ success: false });
    expect(db.lender.findMany).not.toHaveBeenCalled();
    expect(db.user.findMany).not.toHaveBeenCalled();
  });

  it('retains existing admin access after switching out of Media', async () => {
    login('ADMIN_III', ['MEDIA', 'ADMIN_III']);
    const report = await getLeaderboardReport();
    expect(report).toMatchObject({ canEdit: true, canExportReports: true, canViewAllDetails: true });
    expect(report.rows[0].plusOne.revenue).toBe(96321);
    expect(report.detailRows[0].borrowerName).toBe('privateBorrower');
    expect(renderToStaticMarkup(<LeaderboardPage initialReport={report} />)).toMatch(/Revenue/);
  });

  it('preserves preset and custom date filters without accepting extra controls', () => {
    const filters = { preset: 'custom', startDate: '2026-12-01', endDate: '2026-12-16' } as const;
    expect(leaderboardRangeHref(filters)).toBe('/leaderboard?preset=custom&startDate=2026-12-01&endDate=2026-12-16');
    expect(leaderboardQueryFilters({ ...filters, role: 'ADMIN_III' })).toEqual(filters);
    expect(leaderboardQueryFilters({ preset: 'weekly' })).toEqual({ preset: 'weekly' });
    expect(leaderboardQueryFilters({ ...filters, endDate: '2026-02-31' })).toEqual({ preset: 'monthly' });
    expect(leaderboardRangeHref({ ...filters, endDate: '2026-11-30' })).toBeNull();
  });
});
