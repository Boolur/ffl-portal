import React from 'react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { redirect } from 'next/navigation';
import { getDirectoryActor } from '@/lib/directoryActor';
import { canAccessTeamPage } from '@/lib/adminTiers';
import { staffDirectoryWhere } from '@/lib/teamAccess';
import { prisma } from '@/lib/prisma';
import { TeamDirectory } from '@/components/admin/TeamDirectory';
import { getTeamMembers } from '@/app/actions/teamActions';
import { TeamManagement } from '@/components/admin/TeamManagement';
import { TeamProfilesProvider } from '../../components/admin/TeamProfilesProvider';
import { TeamPortraitSetup } from '../../components/admin/TeamPortraitSetup';
import { loadTeamProfiles } from '../../lib/teamProfiles';
import { hasTeamOfficePhones } from '../../lib/teamOfficePhones';
import { TeamOfficePhoneSetup } from '../../components/admin/TeamOfficePhoneSetup';

async function OfficePhoneSetup() {
  return await hasTeamOfficePhones() ? null : <TeamOfficePhoneSetup />;
}

export default async function TeamPage() {
  const actor = await getDirectoryActor();
  if (!actor) redirect('/');
  const user = { name: actor.name, role: actor.role };
  if (canAccessTeamPage([actor.role])) {
    const members = await getTeamMembers();
    const panel = <TeamManagement members={members} currentUserId={actor.id} />;
    return (
      <DashboardShell user={user}>
        <TeamProfilesProvider feed={loadTeamProfiles(members, actor.uiPilot)} portraits={actor.uiPilot}>
          {panel}
          {actor.uiPilot && <TeamPortraitSetup />}
          <React.Suspense fallback={null}><OfficePhoneSetup /></React.Suspense>
        </TeamProfilesProvider>
      </DashboardShell>
    );
  }

  // Keep staff contact data separate from the administrative workload query,
  // including in the serialized React Server Component response.
  const members = await prisma.user.findMany({
    where: staffDirectoryWhere,
    orderBy: [{ name: 'asc' }, { email: 'asc' }],
    select: { name: true, email: true, role: true },
  });
  const directory = <TeamDirectory members={members} />;
  return (
    <DashboardShell user={user}>
      <TeamProfilesProvider feed={loadTeamProfiles(members, actor.uiPilot)} portraits={actor.uiPilot}>
        {directory}
      </TeamProfilesProvider>
    </DashboardShell>
  );
}
