import React from 'react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { redirect } from 'next/navigation';
import { getDirectoryActor } from '@/lib/directoryActor';
import { canAccessTeamPage } from '@/lib/adminTiers';
import { directoryRoles } from '@/lib/teamAccess';
import { prisma } from '@/lib/prisma';
import { TeamDirectory } from '@/components/admin/TeamDirectory';
import { getTeamMembers } from '@/app/actions/teamActions';
import { TeamManagement } from '@/components/admin/TeamManagement';

export default async function TeamPage() {
  const actor = await getDirectoryActor();
  if (!actor) redirect('/');
  const user = { name: actor.name, role: actor.role };
  if (canAccessTeamPage([actor.role])) {
    return (
      <DashboardShell user={user}>
        <TeamManagement members={await getTeamMembers()} currentUserId={actor.id} />
      </DashboardShell>
    );
  }

  // Keep staff contact data separate from the administrative workload query,
  // including in the serialized React Server Component response.
  const members = await prisma.user.findMany({
    where: { active: true, role: { in: directoryRoles } },
    orderBy: [{ name: 'asc' }, { email: 'asc' }],
    select: { name: true, email: true, role: true },
  });
  return (
    <DashboardShell user={user}>
      <TeamDirectory members={members} />
    </DashboardShell>
  );
}
