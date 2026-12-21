'use client';

import React from 'react';
import { Sidebar } from './Sidebar';
import { TopNav } from './TopNav';
import { useImpersonation } from '@/lib/impersonation';
import { UserRole } from '@prisma/client';
import { usePathname, useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import dynamic from 'next/dynamic';
import { RsvpReminder } from '../media/RsvpReminder';
import { PortalLiveProvider } from './PortalLiveProvider';
import { PortalLoadingState } from './PortalLoadingState';
import { DashboardShellContext, useDashboardShellMode } from './DashboardShellContext';
import { dashboardShellIdentity, isPortalWorkspacePath } from '@/lib/dashboardShellRoutes';
import { MEDIA_WORKSPACE_PATHS } from '@/lib/mediaWorkspaceRoutes';
import { isAdminIII } from '@/lib/adminTiers';
import { canViewTeamDirectory } from '@/lib/teamAccess';
import { invalidateSupportSummary } from '@/lib/supportSummaryLoader';
import { resetPortalIdentity } from '@/lib/portalLiveUpdates';

const SupportChatWidget = dynamic(
  () =>
    import('@/components/support/SupportChatWidget').then(
      (module) => module.SupportChatWidget
    ),
  { ssr: false }
);

type DashboardShellProps = {
  children: React.ReactNode;
  user: { name: string; role: string };
};

function DashboardContent({ children, user, uiPilot = false }: DashboardShellProps & { uiPilot?: boolean }) {
  const { activeRole, availableRoles, setActiveRole } = useImpersonation();
  const [sidebarCollapsed, setSidebarCollapsed] = React.useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = React.useState(false);
  const pathname = usePathname();
  const router = useRouter();
  const { update } = useSession();
  const [loadingRoute, setLoadingRoute] = React.useState(false);
  const routeTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const mainRef = React.useRef<HTMLElement | null>(null);
  const scrollPositions = React.useRef(new Map<string, number>());

  React.useEffect(() => {
    const onNavigationIntent = (event: Event) => {
      const href = (event as CustomEvent<{ href?: string }>).detail?.href;
      if (!href || href === pathname) return;
      if (routeTimer.current) clearTimeout(routeTimer.current);
      routeTimer.current = setTimeout(() => setLoadingRoute(true), 180);
    };
    window.addEventListener('ffl:navigation-intent', onNavigationIntent);
    return () => {
      window.removeEventListener('ffl:navigation-intent', onNavigationIntent);
      if (routeTimer.current) clearTimeout(routeTimer.current);
    };
  }, [pathname]);

  React.useEffect(() => {
    setLoadingRoute(false);
    setMobileSidebarOpen(false);
  }, [pathname]);

  React.useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const target = scrollPositions.current.get(pathname) ?? 0;
    let restoring = true;
    let resizeObserver: ResizeObserver | undefined;
    const restore = () => {
      if (!restoring) return;
      main.scrollTop = target;
      if (main.scrollHeight - main.clientHeight >= target) {
        restoring = false;
        resizeObserver?.disconnect();
      }
    };
    const rememberScroll = () => {
      if (restoring) return;
      const positions = scrollPositions.current;
      positions.delete(pathname);
      positions.set(pathname, main.scrollTop);
      while (positions.size > 8) positions.delete(positions.keys().next().value!);
    };
    const stopRestoring = () => { restoring = false; resizeObserver?.disconnect(); };
    // A streamed route may initially contain only its short loading panel.
    // Restore after content arrives instead of replacing the saved position with 0.
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(restore);
      if (main.firstElementChild) resizeObserver.observe(main.firstElementChild);
    }
    restore();
    main.addEventListener('scroll', rememberScroll, { passive: true });
    main.addEventListener('wheel', stopRestoring, { passive: true });
    main.addEventListener('touchstart', stopRestoring, { passive: true });
    main.addEventListener('pointerdown', stopRestoring);
    main.addEventListener('keydown', stopRestoring);
    return () => {
      resizeObserver?.disconnect();
      main.removeEventListener('scroll', rememberScroll);
      main.removeEventListener('wheel', stopRestoring);
      main.removeEventListener('touchstart', stopRestoring);
      main.removeEventListener('pointerdown', stopRestoring);
      main.removeEventListener('keydown', stopRestoring);
    };
  }, [pathname]);

  // Create a display user that reflects the impersonated role
  const displayUser = {
    name: user.name,
    role: activeRole,
  };

  const handleRoleChange = React.useCallback(
    async (nextRole: UserRole) => {
      if (nextRole === activeRole) return;
      resetPortalIdentity();
      invalidateSupportSummary();
      const updatedSession = await update({ activeRole: nextRole });
      const confirmedRole = updatedSession?.user?.activeRole || updatedSession?.user?.role;
      if (confirmedRole && confirmedRole !== activeRole &&
        (confirmedRole === UserRole.MEDIA || activeRole === UserRole.MEDIA)) {
        // Clear cached pages and avoid refreshing a now-inaccessible workspace.
        window.location.replace('/');
        return;
      }
      if (confirmedRole) setActiveRole(confirmedRole as UserRole);
      router.refresh();
    },
    [activeRole, router, setActiveRole, update]
  );

  const handleToggleSidebar = React.useCallback(() => {
    if (window.matchMedia('(max-width: 767px)').matches) {
      setMobileSidebarOpen((prev) => !prev);
      return;
    }
    setSidebarCollapsed((prev) => !prev);
  }, []);

  return (
    <div className="portal-shell h-[100dvh] overflow-hidden app-shell-bg" data-ui-pilot={uiPilot ? 'on' : undefined}>
      <Sidebar
        collapsed={sidebarCollapsed}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
      />
      <div
        className={`flex h-full min-h-0 flex-col transition-all duration-300 ml-0 ${
          sidebarCollapsed ? 'md:ml-20' : 'md:ml-64'
        }`}
      >
        <TopNav
          pilot={uiPilot}
          user={displayUser}
          availableRoles={availableRoles}
          onRoleChange={handleRoleChange}
          onToggleSidebar={handleToggleSidebar}
        />
        <main ref={mainRef} id="app-main-scroll" className="min-h-0 flex-1 overflow-y-auto">
          <div className="relative min-h-full w-full p-3 sm:p-4 md:p-6">
            {loadingRoute && (
              <div className="pointer-events-none absolute inset-x-0 top-2 z-30 flex justify-center">
                <PortalLoadingState variant="navigation" label="Opening workspace" />
              </div>
            )}
            {children}
          </div>
        </main>
      </div>
      {activeRole !== UserRole.MEDIA && <SupportChatWidget activeRole={activeRole} />}
    </div>
  );
}

/** Page wrappers are transparent inside the persistent root shell. */
export function DashboardShell({ children, user }: DashboardShellProps) {
  const mode = useDashboardShellMode();
  if (mode !== 'standalone') return <>{children}</>;
  return (
    <DashboardShellContext.Provider value="shared">
      <DashboardContent user={user}>{children}</DashboardContent>
    </DashboardShellContext.Provider>
  );
}

/** Kept in RootLayout so navigation replaces only the workspace contents. */
export function PersistentDashboardShell({ children, initialRevisions, pilotRole }: { children: React.ReactNode; pilotRole?: UserRole; initialRevisions?: Partial<Record<import('@/lib/portalLiveUpdates').PortalTopic, string>> }) {
  const pathname = usePathname();
  const router = useRouter();
  const { data: session, status } = useSession();
  const { activeRole, availableRoles } = useImpersonation();
  const userId = session?.user?.id;
  const identity = userId ? dashboardShellIdentity(userId, activeRole, availableRoles) : '';
  const [readyIdentity, setReadyIdentity] = React.useState(identity);
  React.useLayoutEffect(() => {
    if (identity === readyIdentity) return;
    // Clear the old scope before mounting children that capture a cache epoch.
    // Resetting on initial mount would invalidate that new child's own writes.
    resetPortalIdentity();
    invalidateSupportSummary();
    setReadyIdentity(identity);
  }, [identity, readyIdentity]);
  const portalRoute = isPortalWorkspacePath(pathname);
  const mediaOutsideWorkspace = activeRole === UserRole.MEDIA && !MEDIA_WORKSPACE_PATHS.includes(pathname ?? '');
  // A different tab can update the session before the role context catches up.
  // Never mount cached management or loan data in a newly restricted workspace.
  const [mountedRole] = React.useState(activeRole);
  const sessionRole = (session?.user?.activeRole || session?.user?.role || activeRole) as UserRole;
  const mediaChanged = [activeRole, sessionRole].some(role =>
    (role === UserRole.MEDIA) !== (mountedRole === UserRole.MEDIA)
  );
  const teamModeChanged = pathname === '/team' &&
    [activeRole, sessionRole].some(role => isAdminIII(role) !== isAdminIII(mountedRole));
  React.useEffect(() => {
    if (!portalRoute) return;
    if (status === 'unauthenticated') router.replace('/login');
    else if (userId && activeRole === UserRole.ONBOARDING) router.replace('/onboarding');
    else if (userId && mediaChanged) window.location.replace('/');
    else if (userId && teamModeChanged) window.location.reload();
    else if (mediaOutsideWorkspace) router.replace('/');
  }, [portalRoute, status, userId, activeRole, router, mediaChanged, teamModeChanged, mediaOutsideWorkspace]);
  if (identity !== readyIdentity || (portalRoute && (
    !userId || status === 'unauthenticated' || activeRole === UserRole.ONBOARDING ||
    mediaOutsideWorkspace || mediaChanged || teamModeChanged
  ))) {
    return <DashboardShellContext.Provider value="bare"><div className="grid min-h-[100dvh] w-full place-items-center app-shell-bg"><PortalLoadingState label="Opening your workspace" /></div></DashboardShellContext.Provider>;
  }
  const showShell = Boolean(userId) && status !== 'unauthenticated' &&
    activeRole !== UserRole.ONBOARDING && portalRoute;
  if (!showShell) return <DashboardShellContext.Provider value="bare">{children}</DashboardShellContext.Provider>;
  // Only the top bar varies by route. The shared sidebar always uses the active role's links.
  const dashboard = pathname === '/' && canViewTeamDirectory(activeRole);
  const workspace = (
    <DashboardContent key={identity} uiPilot={dashboard || pilotRole === activeRole} user={{ name: session?.user?.name || 'User', role: activeRole }}>
      {children}
      {userId && canViewTeamDirectory(activeRole) && !pathname?.startsWith('/media-event/') &&
        <RsvpReminder key={identity} viewerId={userId} />}
    </DashboardContent>
  );
  return (
    <DashboardShellContext.Provider value="shared">
      {activeRole === UserRole.MEDIA ? workspace : (
        <PortalLiveProvider key={identity} initialRevisions={initialRevisions}>{workspace}</PortalLiveProvider>
      )}
    </DashboardShellContext.Provider>
  );
}
