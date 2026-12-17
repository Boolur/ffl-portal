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
import { TeamProfilesProvider } from '../../components/admin/TeamProfilesProvider';
import { TeamPortraitSetup } from '../../components/admin/TeamPortraitSetup';
import { loadTeamProfiles } from '../../lib/teamProfiles';

export default async function TeamPage() {
  const actor = await getDirectoryActor();
  if (!actor) redirect('/');
  const user = { name: actor.name, role: actor.role };
  if (canAccessTeamPage([actor.role])) {
    const members = await getTeamMembers();
    const panel = <TeamManagement members={members} currentUserId={actor.id} />;
    return (
      <DashboardShell user={user}>
        {actor.uiPilot ? (
          <TeamProfilesProvider feed={loadTeamProfiles(members)}>
            {panel}
            <TeamPortraitSetup />
          </TeamProfilesProvider>
        ) : panel}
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
  const directory = <TeamDirectory members={members} />;
  return (
    <DashboardShell user={user}>
      {actor.uiPilot ? (
        <TeamProfilesProvider feed={loadTeamProfiles(members)}>{directory}</TeamProfilesProvider>
      ) : directory}
    </DashboardShell>
  );
}
