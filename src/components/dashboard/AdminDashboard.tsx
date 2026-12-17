import Link from 'next/link';
import { ArrowUpRight, ChartColumn, Headphones, UsersRound, Workflow } from 'lucide-react';
import type { UserRole } from '@prisma/client';
import {
  canAccessLeadDistribution, canAccessReports, canAccessSupportInbox,
  canAccessUserManagement, isAdmin,
} from '../../lib/adminTiers';
import type { DashboardSummary } from '../../lib/dashboardSummary';
import styles from './AdminDashboard.module.css';

const tools = [
  { label: 'User Management', href: '/admin/users', allowed: canAccessUserManagement, icon: UsersRound },
  { label: 'Support Inbox', href: '/admin/support', allowed: canAccessSupportInbox, icon: Headphones },
  { label: 'Lead Distribution', href: '/admin/leads', allowed: canAccessLeadDistribution, icon: Workflow },
  { label: 'Reports', href: '/reports', allowed: canAccessReports, icon: ChartColumn },
];

export function AdminShortcuts({ role }: { role: UserRole }) {
  if (!isAdmin(role)) return null;
  return <nav className={styles.tools} aria-label="Admin shortcuts">
    {tools.filter(tool => tool.allowed([role])).map(({ href, label, icon: Icon }) =>
      <Link key={href} href={href} prefetch={false}><Icon size={16} aria-hidden />{label}</Link>)}
  </nav>;
}

// The dashboard query covers both desks. Use the status totals, since a
// request waiting on a loan officer can also have an assigned processor.
export function OpenRequests({ requests }: { requests: DashboardSummary['requests'] }) {
  const { total, completedCount, pendingCount, inProgressCount } = requests;
  const open = total - completedCount;
  // BLOCKED is the only remaining non-completed TaskStatus.
  const blocked = open - pendingCount - inProgressCount;
  const pendingEnd = open ? pendingCount / open * 100 : 0;
  const activeEnd = open ? (pendingCount + inProgressCount) / open * 100 : 0;
  const fill = open
    ? `conic-gradient(var(--pending) 0 ${pendingEnd}%, var(--active) ${pendingEnd}% ${activeEnd}%, var(--blocked) ${activeEnd}% 100%)`
    : '#e6edf5';
  return <Link href="/tasks" className={styles.workload} title="View Tasks">
    <h2>Open requests <ArrowUpRight size={16} aria-hidden /></h2>
    <div className={styles.breakdown}>
      <strong className={styles.ring} style={{ background: fill }}>
        <span>{open.toLocaleString('en-US')}</span>
      </strong>
      <dl>
        <div><dt>Pending</dt><dd>{pendingCount}</dd></div>
        <div><dt>In progress</dt><dd>{inProgressCount}</dd></div>
        <div><dt>Blocked</dt><dd>{blocked}</dd></div>
      </dl>
    </div>
  </Link>;
}
