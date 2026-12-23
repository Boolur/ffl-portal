import 'server-only';

import {
  getDistinctLeadSources,
  getLeadCampaignOptions,
  getLeadCrmStats,
  getLeads,
} from '@/app/actions/leadActions';
import { prisma } from '@/lib/prisma';

export async function loadInitialLeadCrm() {
  const [{ leads }, stats, vendors, campaigns, sources] = await Promise.all([
    // Only the unfiltered first page shares the stats query's exact user/team
    // scope and all-time total. Filter changes still count their own matches.
    getLeads({ take: 200, skip: 0, skipCount: true }),
    getLeadCrmStats(),
    // Include system vendors such as CSV upload without counting related rows.
    prisma.leadVendor.findMany({
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    getLeadCampaignOptions(),
    getDistinctLeadSources(),
  ]);

  return {
    initialLeads: leads.map((lead) => ({
      ...lead,
      receivedAt: lead.receivedAt.toISOString(),
    })),
    initialTotal: stats.totalLeads,
    stats,
    vendors,
    campaigns,
    sources,
  };
}
