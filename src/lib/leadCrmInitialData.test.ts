import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadInitialLeadCrm } from './leadCrmInitialData';
import { getDistinctLeadSources, getLeads } from '../app/actions/leadActions';

// Exercise the real access checks and query builders without any DB or network calls.
const { db, session } = vi.hoisted(() => ({
  session: vi.fn(),
  db: {
    $transaction: (queries: Promise<unknown>[]) => Promise.all(queries),
    lead: { findMany: vi.fn(), count: vi.fn(), groupBy: vi.fn() },
    leadVendor: { findMany: vi.fn(), findUnique: vi.fn() },
    leadCampaign: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    leadUserTeamManager: { findMany: vi.fn() },
  },
}));

vi.mock('server-only', () => ({}));
vi.mock('next-auth/next', () => ({ getServerSession: session }));
vi.mock('next/cache', () => ({}));
vi.mock('next/server', () => ({}));
vi.mock('@/app/actions/leadActions', async () => import('../app/actions/leadActions'));
vi.mock('@/lib/prisma', () => ({ prisma: db }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/adminTiers', async () => import('./adminTiers'));
vi.mock('@/lib/dateBounds', async () => import('./dateBounds'));
vi.mock('@/lib/bonzoForward', () => ({}));
vi.mock('@/lib/services', () => ({}));
vi.mock('@/lib/militaryFlag', () => ({}));
vi.mock('@/lib/leadDistribution', () => ({}));
vi.mock('@/lib/leadNameMatch', () => ({}));
vi.mock('@/lib/leadMailboxBridge', () => ({}));
vi.mock('@/lib/leadCounts', () => ({}));
vi.mock('@/lib/leadAssignmentEffects', () => ({}));
vi.mock('@/lib/integrationServices/types', () => ({}));

const self = { id: 'self', name: 'Alex' };
const team = [{ team: { members: [{ user: { id: 'other', name: 'Taylor' } }] } }];
const csv = { id: 'csv', name: 'CSV Upload' };
const receivedAt = new Date('2026-01-01T00:00:00Z');

beforeEach(() => {
  vi.resetAllMocks();
  session.mockResolvedValue({ user: { ...self, role: 'LOAN_OFFICER' } });
  db.user.findUnique.mockResolvedValue(self);
  db.leadUserTeamManager.findMany.mockResolvedValue([]);
  db.leadVendor.findUnique.mockResolvedValue(csv);
  db.leadVendor.findMany.mockResolvedValue([csv]);
  db.leadCampaign.findMany.mockResolvedValue([]);
  db.lead.findMany.mockResolvedValue([{ id: 'lead', receivedAt }]);
  db.lead.count.mockResolvedValue(1);
  db.lead.groupBy.mockImplementation(async ({ by }) =>
    by[0] === 'source' ? [{ source: '' }, { source: 'Web' }] : []
  );
});

describe('CRM first page', () => {
  it.each([
    { role: 'ADMIN_II', managed: false, scope: {} },
    { role: 'MANAGER', managed: false, scope: {} },
    { role: 'LOAN_OFFICER', managed: false, scope: { assignedUserId: { in: ['self'] } } },
    { role: 'LOAN_OFFICER', managed: true, scope: { assignedUserId: { in: ['self', 'other'] } } },
  ])('shares the $role total (managed team $managed)', async ({ role, managed, scope }) => {
    session.mockResolvedValue({ user: { ...self, role } });
    db.leadUserTeamManager.findMany.mockResolvedValue(managed ? team : []);
    db.lead.count.mockResolvedValueOnce(461);
    const result = await loadInitialLeadCrm();

    expect(result.initialTotal).toBe(461);
    expect(result.initialTotal).toBe(result.stats.totalLeads);
    expect(result.initialLeads).toEqual([{ id: 'lead', receivedAt: receivedAt.toISOString() }]);
    expect(db.lead.findMany).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      where: scope, take: 200, skip: 0, orderBy: { receivedAt: 'desc' },
    }));
    expect(db.lead.count).toHaveBeenCalledTimes(5); // Only the five existing statistics.
    expect(db.lead.count).toHaveBeenNthCalledWith(1, { where: scope });
    expect(db.lead.groupBy).toHaveBeenCalledWith({
      by: ['source'], where: { ...scope, source: { not: null } }, orderBy: { source: 'asc' },
    });
    expect(result.sources).toEqual(['Web']);
    expect(db.leadVendor.findMany).toHaveBeenCalledWith({
      select: { id: true, name: true }, orderBy: { name: 'asc' },
    });
    expect(result.vendors).toEqual([csv]);
  });

  it('keeps an empty scope empty and displays zero', async () => {
    db.user.findUnique.mockResolvedValue(null);
    db.lead.count.mockResolvedValue(0);
    db.lead.findMany.mockResolvedValue([]);
    const result = await loadInitialLeadCrm();
    const where = { assignedUserId: { in: [] } };
    expect(db.lead.findMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
    expect(db.lead.count).toHaveBeenNthCalledWith(1, { where });
    expect(result.initialTotal).toBe(0);
  });

  it('rejects a missing session without reading any leads', async () => {
    session.mockResolvedValue(null);
    await expect(loadInitialLeadCrm()).rejects.toThrow('Unauthorized');
    expect(db.lead.findMany).not.toHaveBeenCalled();
    expect(db.lead.groupBy).not.toHaveBeenCalled();
    expect(db.lead.count).not.toHaveBeenCalled();
  });

  it('propagates a failed count instead of using the skip-count sentinel', async () => {
    db.lead.count.mockRejectedValueOnce(new Error('count failed'));
    await expect(loadInitialLeadCrm()).rejects.toThrow('count failed');
  });

  it('still counts filtered results and skips the count on subsequent pages', async () => {
    const filters = { source: 'Web', take: 200 };
    expect((await getLeads(filters)).total).toBe(1);
    expect(db.lead.count).toHaveBeenCalledExactlyOnceWith({
      where: { assignedUserId: { in: ['self'] }, source: { contains: 'Web', mode: 'insensitive' } },
    });
    await getLeads({ ...filters, skip: 200, skipCount: true });
    expect(db.lead.count).toHaveBeenCalledTimes(1);
  });

  it('restricts source choices to the team when an outsider is requested', async () => {
    db.leadUserTeamManager.findMany.mockResolvedValue(team);
    await getDistinctLeadSources({ assignedUserId: 'outsider' });
    expect(db.lead.groupBy).toHaveBeenCalledExactlyOnceWith({
      by: ['source'],
      where: { source: { not: null }, assignedUserId: { in: ['self', 'other'] } },
      orderBy: { source: 'asc' },
    });
  });
});
