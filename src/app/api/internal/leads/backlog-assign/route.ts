import { NextResponse } from 'next/server';
import { LeadStatus } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { evaluateMember } from '@/lib/leadDistribution';
import { runLeadAssignmentEffects } from '@/lib/leadAssignmentEffects';

const MAX_LEADS_PER_REQUEST = 50;

function isAuthorized(request: Request): boolean {
  const allowedSecrets = [
    process.env.NOTIFICATION_OUTBOX_SECRET?.trim(),
    process.env.CRON_SECRET?.trim(),
  ].filter((secret): secret is string => Boolean(secret));
  if (allowedSecrets.length === 0) return false;

  const authHeader = request.headers.get('authorization') || '';
  const bearer = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const headerSecret = request.headers.get('x-cron-secret')?.trim() || '';
  return allowedSecrets.includes(bearer) || allowedSecrets.includes(headerSecret);
}

type BacklogResult = {
  leadId: string;
  assignedTo?: string;
  campaign?: string;
  skipped?: string;
};

// Backlog leads are routed through the same round-robin rotation as live
// distribution, but receive-day and quota gates are ignored: those gates
// are about pacing new inbound volume, and the backlog would otherwise
// stay stuck behind today's caps. Leads-disabled and state licensing
// still apply.
async function assignBacklogLead(leadId: string): Promise<BacklogResult> {
  const lead = await prisma.lead.findUnique({
    where: { id: leadId },
    include: { campaign: true },
  });
  if (!lead) return { leadId, skipped: 'Lead not found' };
  if (lead.assignedUserId) return { leadId, skipped: 'Already assigned' };
  if (!lead.campaign) return { leadId, skipped: 'No campaign' };
  if (lead.campaign.distributionMethod === 'MANUAL') {
    return { leadId, skipped: 'Campaign is manual' };
  }

  const campaign = lead.campaign;
  const members = await prisma.campaignMember.findMany({
    where: { campaignId: campaign.id, active: true },
    orderBy: { roundRobinPosition: 'asc' },
    include: { user: { select: { name: true } } },
  });
  if (members.length === 0) return { leadId, skipped: 'No active members' };

  const quotas = await prisma.userLeadQuota.findMany({
    where: { userId: { in: members.map((m) => m.userId) } },
  });
  const quotaByUserId = new Map(quotas.map((q) => [q.userId, q]));
  const leadState = (lead.propertyState || '').trim().toUpperCase();

  for (const member of members) {
    const quota = quotaByUserId.get(member.userId);
    const skip = evaluateMember(
      {
        distributionMethod: campaign.distributionMethod,
        enableUserQuotas: false,
        defaultUserId: campaign.defaultUserId,
        defaultUserName: null,
      },
      {
        id: member.id,
        userId: member.userId,
        userName: member.user.name,
        roundRobinPosition: member.roundRobinPosition,
        active: member.active,
        licensedStates: member.licensedStates,
        receiveDays: [],
        dailyQuota: 0,
        weeklyQuota: 0,
        monthlyQuota: 0,
        leadsReceivedToday: 0,
        leadsReceivedThisWeek: 0,
        leadsReceivedThisMonth: 0,
      },
      quota
        ? {
            leadsEnabled: quota.leadsEnabled,
            licensedStates: quota.licensedStates,
            globalDailyQuota: 0,
            globalWeeklyQuota: 0,
            globalMonthlyQuota: 0,
            leadsReceivedToday: 0,
            leadsReceivedThisWeek: 0,
            leadsReceivedThisMonth: 0,
          }
        : null,
      { leadState, dayOfWeek: 0 }
    );
    if (skip !== null) continue;

    const maxPos = members.reduce((max, m) => Math.max(max, m.roundRobinPosition), 0);
    const now = new Date();
    const claimed = await prisma.$transaction(async (tx) => {
      const update = await tx.lead.updateMany({
        where: { id: leadId, assignedUserId: null },
        data: { assignedUserId: member.userId, assignedAt: now, status: LeadStatus.NEW },
      });
      if (update.count === 0) return false;
      await tx.campaignMember.update({
        where: { id: member.id },
        data: {
          leadsReceivedToday: { increment: 1 },
          leadsReceivedThisWeek: { increment: 1 },
          leadsReceivedThisMonth: { increment: 1 },
          lastAssignedAt: now,
          roundRobinPosition: maxPos + 1,
        },
      });
      if (quota) {
        await tx.userLeadQuota.update({
          where: { userId: member.userId },
          data: {
            leadsReceivedToday: { increment: 1 },
            leadsReceivedThisWeek: { increment: 1 },
            leadsReceivedThisMonth: { increment: 1 },
          },
        });
      }
      return true;
    });
    if (!claimed) return { leadId, skipped: 'Already assigned' };

    await runLeadAssignmentEffects({
      leadId,
      userId: member.userId,
      firstName: lead.firstName,
      lastName: lead.lastName,
      assignmentLabel: campaign.name,
    });
    return { leadId, assignedTo: member.user.name, campaign: campaign.name };
  }

  return { leadId, skipped: 'No eligible member (leads disabled or state licensing)' };
}

export async function POST(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const leadIds: string[] = Array.isArray(body?.leadIds)
    ? Array.from(
        new Set(
          body.leadIds
            .map((value: unknown) => String(value).trim())
            .filter(Boolean)
        )
      )
    : [];
  if (leadIds.length === 0) {
    return NextResponse.json(
      { success: false, error: 'At least one leadId is required.' },
      { status: 400 }
    );
  }
  if (leadIds.length > MAX_LEADS_PER_REQUEST) {
    return NextResponse.json(
      { success: false, error: `Send at most ${MAX_LEADS_PER_REQUEST} leadIds per request.` },
      { status: 400 }
    );
  }

  const results: BacklogResult[] = [];
  for (const leadId of leadIds) {
    try {
      results.push(await assignBacklogLead(leadId));
    } catch (error) {
      console.error('[backlog-assign] failed:', leadId, error);
      results.push({
        leadId,
        skipped: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  return NextResponse.json({
    success: true,
    assigned: results.filter((r) => r.assignedTo).length,
    skipped: results.filter((r) => r.skipped).length,
    results,
  });
}
