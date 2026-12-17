import React from 'react';
import { redirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { LeaderboardPage } from '@/components/leaderboard/LeaderboardPage';
import { getLeaderboardReport } from '@/app/actions/leaderboardActions';
import { authOptions } from '@/lib/auth';
import { canAccessLeaderboardPortal } from '@/lib/leaderboardAccess';
import { leaderboardQueryFilters } from '@/lib/leaderboardQuery';

export const dynamic = 'force-dynamic';

export default async function LeaderboardRoute({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect('/login');

  const role = session.user.activeRole || session.user.role;
  if (
    !canAccessLeaderboardPortal({
      role,
      email: session.user.email,
      name: session.user.name,
    })
  ) {
    redirect('/');
  }

  const filters = role === 'MEDIA' ? leaderboardQueryFilters(await searchParams) : undefined;
  const initialReport = await getLeaderboardReport(filters).catch((error: unknown) => {
    if (error instanceof Error && error.message === 'Unauthorized') redirect('/');
    throw error;
  });
  const user = {
    name: session.user.name || 'User',
    role: role || 'LOAN_OFFICER',
  };

  return (
    <DashboardShell user={user}>
      <LeaderboardPage key={initialReport.summaryOnly ? initialReport.generatedAt : 'standard'} initialReport={initialReport} />
    </DashboardShell>
  );
}
