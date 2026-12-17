'use server';

import { prisma } from '@/lib/prisma';
import { UserRole } from '@prisma/client';
import { revalidatePath } from 'next/cache';
import { getDirectoryActor } from '../../lib/directoryActor';
import { teamMemberWhere } from '../../lib/teamAccess';
import { canAccessTeamPage } from '@/lib/adminTiers';

// Internal document packages are subordinate to the real processing request.
const staffWorkload = { NOT: { kind: null, title: 'Processing submission pilot — documents' } };
async function authorizedTeamPage() {
  const actor = await getDirectoryActor();
  return Boolean(actor && canAccessTeamPage([actor.role]));
}

export type TeamMemberSummary = {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  active: boolean;
  canReceiveLoans: boolean;
  loanCount: number;
  taskCount: number;
};

export type MemberDetails = {
  user: {
    id: string;
    name: string;
    email: string;
    role: UserRole;
    createdAt: Date;
  };
  loans: Array<{
    id: string;
    loanNumber: string;
    borrowerName: string;
    amount: number;
    stage: string;
    updatedAt: Date;
  }>;
  tasks: Array<{
    id: string;
    title: string;
    kind?: string | null;
    status: string;
    priority: string;
    createdAt: Date;
    attachments?: Array<{
      id: string;
      filename: string;
      purpose: string;
      createdAt: Date;
    }>;
    loan: {
      loanNumber: string;
      borrowerName: string;
    };
  }>;
};

function eligibleOfficer(user: { role: UserRole; roles: UserRole[]; active: boolean }) {
  return user.active && (user.roles.length ? user.roles : [user.role]).includes(UserRole.LOAN_OFFICER);
}

export async function getTeamMembers(): Promise<TeamMemberSummary[]> {
  if (!await authorizedTeamPage()) return [];
  const users = await prisma.user.findMany({
    where: teamMemberWhere,
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      roles: true,
      active: true,
      _count: {
        select: {
          loansAsLO: true,
          assignedTasks: { where: staffWorkload },
        },
      },
    },
  });

  return users.map((u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    active: u.active,
    canReceiveLoans: eligibleOfficer(u),
    loanCount: u._count.loansAsLO,
    taskCount: u._count.assignedTasks,
  }));
}

export async function getMemberDetails(userId: string): Promise<MemberDetails | null> {
  if (!await authorizedTeamPage()) return null;
  const user = await prisma.user.findUnique({
    where: { id: userId, ...teamMemberWhere },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      createdAt: true,
    },
  });

  if (!user) return null;

  const loans = await prisma.loan.findMany({
    where: { loanOfficerId: userId },
    orderBy: { updatedAt: 'desc' },
    select: {
      id: true,
      loanNumber: true,
      borrowerName: true,
      amount: true,
      pipelineStage: {
        select: { name: true },
      },
      updatedAt: true,
    },
  });

  const tasks = await prisma.task.findMany({
    where: { assignedUserId: userId, ...staffWorkload },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      title: true,
      kind: true,
      status: true,
      priority: true,
      createdAt: true,
      attachments: {
        select: { id: true, filename: true, purpose: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      },
      loan: {
        select: {
          loanNumber: true,
          borrowerName: true,
        },
      },
    },
  });

  return {
    user,
    loans: loans.map((l) => ({
      ...l,
      amount: Number(l.amount),
      stage: l.pipelineStage?.name || 'Unassigned',
    })),
    tasks,
  };
}

export async function reassignLoans(oldUserId: string, newUserId: string) {
  if (!await authorizedTeamPage()) return { success: false, error: 'Not authorized.' };
  if (!oldUserId || !newUserId || oldUserId === newUserId) {
    return { success: false, error: 'Select a different loan officer.' };
  }

  try {
    const destination = await prisma.user.findUnique({
      where: { id: newUserId }, select: { role: true, roles: true, active: true },
    });
    if (!destination || !eligibleOfficer(destination)) {
      return { success: false, error: 'Select an active loan officer.' };
    }
    await prisma.loan.updateMany({
      where: { loanOfficerId: oldUserId },
      data: { loanOfficerId: newUserId },
    });
    revalidatePath('/team');
    return { success: true };
  } catch (error) {
    console.error('Failed to reassign loans', error);
    return { success: false, error: 'Failed to reassign loans.' };
  }
}
