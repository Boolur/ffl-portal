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

// A request waiting on an officer can also have an assigned processor.
// Use the role's actual status totals instead of adding workflow stages.
export function OpenRequests({ requests }: { requests: DashboardSummary['requests'] }) {
  const { total, completedCount, pendingCount, inProgressCount } = requests;
  const open = total - completedCount;
  // BLOCKED is the only remaining non-completed TaskStatus.
  const blocked = open - pendingCount - inProgressCount;
  return <Link href="/tasks" className={styles.workload} title="View Tasks">
    <h2>Open Requests <ArrowUpRight size={16} aria-hidden /></h2>
    <div className={styles.breakdown}>
      <WorkloadRing counts={[pendingCount, inProgressCount, blocked]} />
      <dl>
        <div><dt>Pending</dt><dd>{pendingCount.toLocaleString('en-US')}</dd></div>
        <div><dt>In progress</dt><dd>{inProgressCount.toLocaleString('en-US')}</dd></div>
        <div><dt>Blocked</dt><dd>{blocked.toLocaleString('en-US')}</dd></div>
      </dl>
    </div>
  </Link>;
}

// The adjacent labels provide the same breakdown without relying on color.
export function WorkloadRing({ counts }: { counts: [number, number, number] | null }) {
  const [first, second, third] = counts ?? [0, 0, 0];
  const total = first + second + third;
  const end = total ? first / total * 100 : 0;
  const next = total ? (first + second) / total * 100 : 0;
  const background = total
    ? `conic-gradient(var(--segment-one) 0 ${end}%, var(--segment-two) ${end}% ${next}%, var(--segment-three) ${next}% 100%)`
    : '#e6edf5';
  return <strong className={styles.ring} data-large={total >= 1000} style={{ background }}>
    <span>{counts ? total.toLocaleString('en-US') : '–'}</span>
  </strong>;
}
