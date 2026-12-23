import React from 'react';
import Link from 'next/link';
import { Database } from 'lucide-react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { LeadsCRM } from '@/components/admin/leads/LeadsCRM';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { loadInitialLeadCrm } from '@/lib/leadCrmInitialData';
import {
  getLeadEligibleUsers,
  getIntegrationServices,
  getSavedCsvMappings,
} from '@/app/actions/leadActions';

export default async function AllLeadsPage() {
  const session = await getServerSession(authOptions);

  const [initialData, eligibleUsers, services, csvMappings] = await Promise.all([
    loadInitialLeadCrm(),
    getLeadEligibleUsers(),
    getIntegrationServices({ activeOnly: true, manualOnly: true }),
    getSavedCsvMappings(),
  ]);

  const user = {
    name: session?.user?.name || 'Admin',
    role: session?.user?.activeRole || session?.user?.role || 'ADMIN',
  };

  return (
    <DashboardShell user={user}>
      <div className="app-page-header">
        <Link
          href="/admin/leads"
          className="text-sm font-medium text-blue-600 hover:text-blue-700 transition-colors mb-1 inline-block"
        >
          &larr; Back to Lead Distribution
        </Link>
        <div className="flex items-center gap-3 mt-1">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-600 shadow-sm">
            <Database className="h-5 w-5 text-white" />
          </div>
          <div>
            <h1 className="app-page-title !mb-0">All Leads</h1>
            <p className="text-sm text-slate-500">
              Browse, filter, and manage your entire lead database.
            </p>
          </div>
        </div>
      </div>
      <LeadsCRM
        {...initialData}
        users={eligibleUsers.map((u) => ({ id: u.id, name: u.name }))}
        services={services.map((s) => ({
          id: s.id,
          slug: s.slug,
          name: s.name,
          description: s.description,
          type: s.type,
        }))}
        savedCsvMappings={csvMappings.map((m) => ({
          csvHeader: m.csvHeader,
          ourField: m.ourField,
          usageCount: m.usageCount,
        }))}
        eligibleUsers={eligibleUsers.map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          role: u.role,
        }))}
      />
    </DashboardShell>
  );
}
