import React from 'react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getDirectoryActor } from '@/lib/directoryActor';
import { redirect } from 'next/navigation';

export default async function ResourcesPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect('/login');
  const user = {
    name: session?.user?.name || 'User',
    role: session?.user?.activeRole || session?.user?.role || 'LOAN_OFFICER',
  };
  if (user.role === 'MEDIA') {
    const actor = await getDirectoryActor();
    if (actor?.role !== 'MEDIA' || actor.id !== session.user.id) redirect('/');
  }

  return (
    <DashboardShell user={user}>
      <div className="app-page-header">
        <h1 className="app-page-title">Resources</h1>
        <p className="app-page-subtitle">
          Shared guides, templates, and process documentation.
        </p>
      </div>
      <div className="app-surface-card">
        <p className="text-sm text-slate-600">
          {user.role === 'MEDIA'
            ? 'Training links, guides, and team references will appear here when available.'
            : 'This section is coming soon. You will be able to manage SOPs, training links, and team references here.'}
        </p>
      </div>
    </DashboardShell>
  );
}
