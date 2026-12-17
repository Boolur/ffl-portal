'use client';

import React from 'react';
import { isAdminIII } from '@/lib/adminTiers';
import {
  Users,
  CheckSquare,
  BarChart,
  Banknote,
  GitBranch,
  HelpCircle,
  Shield,
  Mail,
  Building2,
  LayoutGrid,
  Megaphone,
  Inbox,
  Trophy,
  MessageCircle,
  ClipboardCheck,
  X,
} from 'lucide-react';
import Link from 'next/link';
import Image from 'next/image';
import { useImpersonation } from '@/lib/impersonation';
import { UserRole } from '@prisma/client';
import { usePathname, useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { canAccessLendersDirectory } from '@/lib/lendersPilot';
import { canAccessLeadsTab } from '@/lib/leadsPilot';
import { canAccessPayrollPortal } from '@/lib/payrollPilot';
import { canAccessPipelinePortal } from '@/lib/pipelinePilot';
import { canAccessLeaderboardPortal } from '@/lib/leaderboardAccess';
import { MEDIA_WORKSPACE_PATHS } from '@/lib/mediaWorkspaceRoutes';
import { canViewTeamDirectory } from '@/lib/teamAccess';
import {
  canAccessEmailSettings,
  canAccessLeadDistribution,
  canAccessLeadMailbox,
  canAccessLenderManagement,
  canAccessPayroll,
  canAccessReports,
  canAccessSupportInbox,
  canAccessOnboardingManagement,
  canAccessUserManagement,
  isAdmin,
} from '@/lib/adminTiers';
import { invalidateSupportSummary, loadSupportSummary } from '@/lib/supportSummaryLoader';
import { isOnboardingEnabled } from '@/lib/onboardingFeature';
import './pilot-navigation.css';

type SidebarProps = {
  pilot?: boolean;
  collapsed: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
};

export function Sidebar({ collapsed: desktopCollapsed, mobileOpen, onCloseMobile, pilot = false }: SidebarProps) {
  const collapsed = desktopCollapsed && !(pilot && mobileOpen);
  const closeButton = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    if (!pilot || !mobileOpen) return;
    const previousFocus = document.activeElement;
    closeButton.current?.focus();
    return () => {
      if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
    };
  }, [pilot, mobileOpen]);

  const { activeRole } = useImpersonation();
  const { data: session } = useSession();
  const [hasSupportDeskDesignation, setHasSupportDeskDesignation] = React.useState(false);
  const [supportInboxUnreadCount, setSupportInboxUnreadCount] = React.useState(0);
  const pathname = usePathname();
  const router = useRouter();
  const supportSummaryKey = JSON.stringify([session?.user?.id, activeRole, session?.user?.activeRole, session?.user?.role, session?.user?.roles]);
  const canSeeLendersDirectory = canAccessLendersDirectory({
    role: activeRole,
    email: session?.user?.email || '',
    name: session?.user?.name || '',
  });
  const canSeeLeadsTab = canAccessLeadsTab({
    role: activeRole,
    email: session?.user?.email || '',
  });
  const canSeePayrollTab = canAccessPayrollPortal({
    role: activeRole,
    email: session?.user?.email || '',
    name: session?.user?.name || '',
  });
  const canSeePipelineTab = canAccessPipelinePortal({
    role: activeRole,
  });
  const canSeeLeaderboardTab = canAccessLeaderboardPortal({
    role: activeRole,
    email: session?.user?.email || '',
    name: session?.user?.name || '',
  });

  React.useEffect(() => {
    if (!session?.user?.id || activeRole === UserRole.MEDIA) {
      invalidateSupportSummary();
      setHasSupportDeskDesignation(false);
      setSupportInboxUnreadCount(0);
      return;
    }
    let cancelled = false;
    const loadSupportAccess = (force = false) => {
      loadSupportSummary(supportSummaryKey, force)
        .then((result) => {
          if (cancelled) return;
          setHasSupportDeskDesignation(result.success && result.hasAccess);
          setSupportInboxUnreadCount(result.success ? result.unreadCount : 0);
        })
        .catch(() => {
          if (!cancelled) {
            setHasSupportDeskDesignation(false);
            setSupportInboxUnreadCount(0);
          }
        });
    };

    loadSupportAccess();
    const intervalId = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      loadSupportAccess(true);
    }, 120000);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [activeRole, session?.user?.id, supportSummaryKey]);

  const supportInboxBadgeCount = supportInboxUnreadCount > 99 ? '99+' : String(supportInboxUnreadCount);

  const emitNavigationIntent = React.useCallback((href: string, name: string) => {
    window.dispatchEvent(
      new CustomEvent('ffl:navigation-intent', {
        detail: { href, name, at: Date.now() },
      })
    );
  }, []);

  const warmRoute = React.useCallback(
    (href: string) => {
      if (href === '/' || href === '/tasks') {
        router.prefetch(href);
      }
    },
    [router]
  );

  // A nav item is visible if its `roles` list matches the active role OR the
  // item's `visible` predicate returns true for the active role. The
  // predicate form is used for admin-tier items so Admin I/II/III each get
  // the right subset without having to hardcode every tier into `roles`.
  const activeRoleArr: UserRole[] = activeRole ? [activeRole] : [];
  const navItems = [
    {
      name: activeRole === UserRole.MEDIA
        ? 'Media & Events'
        : activeRole === UserRole.PROCESSOR_SR || activeRole === UserRole.PROCESSING_MANAGER
          ? 'Dashboard'
          : 'Overview',
      icon: activeRole === UserRole.MEDIA ? Megaphone : LayoutGrid,
      href: '/',
      roles: ['all'] as const,
    },
    {
      name: 'Tasks',
      icon: CheckSquare,
      href: '/tasks',
      roles: [
        UserRole.LOAN_OFFICER,
        UserRole.LOA,
        UserRole.DISCLOSURE_SPECIALIST,
        UserRole.PROCESSOR_JR,
        UserRole.MANAGER,
      ] as UserRole[],
      visible: () => isAdmin(activeRole),
    },
    {
      name: 'Pipeline',
      icon: GitBranch,
      href: '/pipeline',
      roles: [
        UserRole.LOAN_OFFICER,
        UserRole.LOA,
        UserRole.MANAGER,
        UserRole.PROCESSOR_JR,
        UserRole.PROCESSOR_SR,
        UserRole.PROCESSING_MANAGER,
      ] as UserRole[],
      visible: () => isAdmin(activeRole),
    },
    {
      name: 'Leads',
      icon: Inbox,
      href: '/leads',
      // LO-only bucket. Admins have "Lead Distribution" (/admin/leads)
      // for the same data; letting admins into the LO page routed them
      // through a proxy guard that logged Admin I/II out. Only LO and
      // LOA accounts need this screen.
      roles: [UserRole.LOAN_OFFICER, UserRole.LOA] as UserRole[],
    },
    {
      name: 'Payroll',
      icon: Banknote,
      href: '/payroll',
      roles: [
        UserRole.LOAN_OFFICER,
        UserRole.MANAGER,
        UserRole.PROCESSOR_SR,
      ] as UserRole[],
    },
    {
      name: 'Leaderboard',
      icon: Trophy,
      href: '/leaderboard',
      roles: [
        UserRole.LOAN_OFFICER,
        UserRole.LOA,
        UserRole.MANAGER,
        UserRole.PROCESSOR_SR,
      ] as UserRole[],
      visible: () => canSeeLeaderboardTab,
    },
    {
      name: 'Lenders',
      icon: Building2,
      href: '/lenders',
      roles: ['all'] as const,
    },
    {
      name: 'Team',
      icon: Users,
      href: '/team',
      roles: [] as UserRole[],
      visible: () => canViewTeamDirectory(activeRole),
    },
    {
      name: 'Reports',
      icon: BarChart,
      href: '/reports',
      roles: [] as UserRole[],
      visible: () => canAccessReports(activeRoleArr),
    },
    {
      name: 'Payroll',
      icon: Banknote,
      href: '/admin/payroll',
      roles: [] as UserRole[],
      visible: () => canAccessPayroll(activeRoleArr),
    },
    {
      name: 'Onboarding',
      icon: ClipboardCheck,
      href: '/admin/users/onboarding',
      roles: [] as UserRole[],
      visible: () => isOnboardingEnabled() && canAccessOnboardingManagement(activeRoleArr),
    },
    {
      name: 'User Management',
      icon: Shield,
      href: '/admin/users',
      roles: [] as UserRole[],
      visible: () => canAccessUserManagement(activeRoleArr),
    },
    {
      name: 'Arive Integration',
      icon: GitBranch,
      href: '/admin/arive',
      roles: [] as UserRole[],
      visible: () => activeRoleArr.some(isAdminIII),
    },
    {
      name: 'Support Inbox',
      icon: MessageCircle,
      href: '/admin/support',
      roles: [] as UserRole[],
      visible: () => canAccessSupportInbox(activeRoleArr) || hasSupportDeskDesignation,
      badgeCount: supportInboxUnreadCount,
    },
    {
      name: 'Email Settings',
      icon: Mail,
      href: '/admin/email',
      roles: [] as UserRole[],
      visible: () => canAccessEmailSettings(activeRoleArr),
    },
    {
      name: 'Lead Mailbox',
      icon: Mail,
      href: '/admin/lead-mailbox',
      roles: [] as UserRole[],
      visible: () => canAccessLeadMailbox(activeRoleArr),
    },
    {
      name: 'Lead Distribution',
      icon: Megaphone,
      href: '/admin/leads',
      roles: [] as UserRole[],
      visible: () => canAccessLeadDistribution(activeRoleArr),
    },
    {
      name: 'Lender Mgmt',
      icon: Building2,
      href: '/admin/lenders',
      roles: [] as UserRole[],
      visible: () => canAccessLenderManagement(activeRoleArr),
    },
    {
      name: 'Resources',
      icon: HelpCircle,
      href: '/resources',
      roles: ['all'] as const,
    },
  ];

  type NavItem = (typeof navItems)[number];
  const isVisible = (item: NavItem) => {
    if (activeRole === UserRole.MEDIA) return MEDIA_WORKSPACE_PATHS.includes(item.href);
    if ((item.roles as readonly string[]).includes('all')) return true;
    if (activeRole && (item.roles as UserRole[]).includes(activeRole)) return true;
    const v = (item as { visible?: () => boolean }).visible;
    return v ? v() : false;
  };

  const MANAGEMENT_NAMES = ['Onboarding', 'User Management', 'Arive Integration', 'Support Inbox', 'Email Settings', 'Lead Mailbox', 'Lender Mgmt'];
  const mainNavItems = navItems.filter(
    (item) =>
      isVisible(item) &&
      (item.name !== 'Lenders' || canSeeLendersDirectory) &&
      (item.name !== 'Leads' || canSeeLeadsTab) &&
      (item.href !== '/pipeline' || canSeePipelineTab) &&
      (item.href !== '/leaderboard' || canSeeLeaderboardTab) &&
      (item.href !== '/payroll' || canSeePayrollTab) &&
      !MANAGEMENT_NAMES.includes(item.name)
  );

  // Keep Tasks visible for LO/LOA even under role switching edge cases
  if (activeRole === UserRole.LOAN_OFFICER || activeRole === UserRole.LOA) {
    const taskItem = navItems.find((i) => i.name === 'Tasks');
    if (taskItem && !mainNavItems.find((i) => i.name === 'Tasks')) {
      const overviewIndex = mainNavItems.findIndex((i) => i.name === 'Overview');
      if (overviewIndex !== -1) {
        mainNavItems.splice(overviewIndex + 1, 0, taskItem);
      } else {
        mainNavItems.push(taskItem);
      }
    }
  }

  const adminNavItems = navItems.filter(
    (item) => isVisible(item) && MANAGEMENT_NAMES.includes(item.name)
  );

  // Group only the links already authorized for the current role.
  const pilotSection = ({ href }: NavItem) => {
    if (['/payroll', '/leaderboard', '/reports', '/admin/payroll'].includes(href)) return 'Performance';
    if (['/lenders', '/team', '/resources'].includes(href)) return 'Directory';
    return href.startsWith('/admin/') ? 'Management' : 'Workspace';
  };
  const groups = pilot
    ? ['Workspace', 'Performance', 'Directory', 'Management'].map(title => ({
        title, items: [...mainNavItems, ...adminNavItems].filter(item => pilotSection(item) === title),
      }))
    : [{ title: '', items: mainNavItems }, { title: 'Management', items: adminNavItems }];

  const linkClasses = (isActive: boolean) =>
    `group relative flex items-center ${collapsed ? 'justify-center px-2.5' : 'px-3.5'} py-2.5 rounded-xl transition-all ${
      isActive
        ? 'bg-gradient-to-r from-blue-600/15 to-indigo-600/10 text-blue-700 shadow-sm ring-1 ring-blue-100'
        : 'text-slate-500 hover:bg-slate-100/80 hover:text-slate-900'
    }`;

  const renderLink = (item: NavItem) => {
    const isActive = pathname === item.href;
    const badgeCount = (item as { badgeCount?: number }).badgeCount ?? 0;
    return (
      <Link
        key={item.href}
        aria-current={isActive ? 'page' : undefined}
        aria-label={collapsed ? item.name : undefined}
        href={item.href}
        prefetch={false}
        onClick={() => {
          emitNavigationIntent(item.href, item.name);
          if (window.matchMedia('(max-width: 767px)').matches) {
            onCloseMobile();
          }
        }}
        onMouseEnter={() => warmRoute(item.href)}
        onFocus={() => warmRoute(item.href)}
        className={linkClasses(isActive)}
        title={collapsed ? item.name : undefined}
      >
        <item.icon
          className={`h-5 w-5 ${collapsed ? '' : 'mr-3'} transition-colors ${
            isActive ? 'text-blue-600' : 'text-slate-400 group-hover:text-slate-700'
          }`}
        />
        {!collapsed && <span className="text-sm font-medium">{item.name}</span>}
        {badgeCount > 0 && (
          <span
            className={
              collapsed
                ? 'absolute right-1.5 top-1.5 min-w-4 rounded-full bg-red-500 px-1 text-center text-[9px] font-extrabold leading-4 text-white ring-2 ring-white'
                : 'ml-auto min-w-5 rounded-full bg-red-500 px-1.5 py-0.5 text-center text-[10px] font-extrabold leading-none text-white'
            }
          >
            {item.name === 'Support Inbox' ? supportInboxBadgeCount : badgeCount > 99 ? '99+' : badgeCount}
          </span>
        )}
      </Link>
    );
  };

  return (
    <>
      {mobileOpen && (
        <button
          type="button"
          aria-label="Close sidebar"
          className="fixed inset-0 z-40 bg-slate-900/30 backdrop-blur-[1px] md:hidden"
          onClick={onCloseMobile}
        />
      )}
      <aside
        data-collapsed={collapsed}
        data-mobile-open={mobileOpen}
        onKeyDown={event => {
          if (pilot && mobileOpen && event.key === 'Escape') onCloseMobile();
        }}
        className={`portal-sidebar fixed left-0 top-0 z-50 flex h-screen flex-col overflow-y-auto border-r border-slate-200/80 bg-gradient-to-b from-white to-slate-50 shadow-sm transition-all duration-300 w-64 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        } ${collapsed ? 'md:w-20' : 'md:w-64'} md:translate-x-0`}
      >
        <div className={`portal-brand border-b border-slate-200/80 ${collapsed ? 'p-3' : 'p-4'}`}>
          <div className="flex items-center justify-center">
            <div className={`portal-brand-mark relative overflow-hidden ${collapsed ? 'h-10 w-10' : 'h-20 w-full'}`}>
              <Image
                src="/logo.png"
                alt="BISU Home Loans"
                fill
                className={collapsed ? 'object-cover object-left' : 'object-contain object-left'}
                priority
              />
            </div>
          </div>
          {pilot && mobileOpen && (
            <button ref={closeButton} className="p-2 md:hidden" type="button" aria-label="Close navigation" onClick={onCloseMobile}>
              <X size={18} />
            </button>
          )}
        </div>

        <nav aria-label="Portal" className={`flex-1 ${collapsed ? 'p-3' : 'p-4'} space-y-1.5`}>
          {groups.map(({ title, items }) => {
            if (!items.length) return null;
            if (pilot) {
              return (
                <div className="portal-nav-group" key={title}>
                  {!collapsed && <h2>{title}</h2>}
                  {items.map(renderLink)}
                </div>
              );
            }
            return (
              <React.Fragment key={title}>
                {title && !collapsed && (
                  <div className="px-3.5 pt-5 pb-2">
                    <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">
                      {title}
                    </p>
                  </div>
                )}
                {items.map(renderLink)}
              </React.Fragment>
            );
          })}
        </nav>
      </aside>
    </>
  );
}

