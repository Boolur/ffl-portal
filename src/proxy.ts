import { withAuth } from 'next-auth/middleware';
import { getToken } from 'next-auth/jwt';
import { NextResponse } from 'next/server';
import { UserRole } from '@prisma/client';
import { decodePortalSession } from './lib/sessionGeneration';
import { mediaWorkspaceAvailable } from './lib/mediaFeature';
import { MEDIA_WORKSPACE_PATHS } from './lib/mediaWorkspaceRoutes';
import { canAccessTeamPage } from './lib/adminTiers';
import { canViewTeamDirectory } from './lib/teamAccess';

const RETIRED_WORKFLOW_ROLES = new Set<UserRole>([
  UserRole.QC,
  UserRole.VA,
  UserRole.VA_TITLE,
  UserRole.VA_HOI,
  UserRole.VA_PAYOFF,
  UserRole.VA_APPRAISAL,
]);

// Path allowlists for each admin tier. Admin III is '*' (super-admin).
// Admin II gets: Overview, Tasks, Payroll, Lead Distribution, Lender Mgmt,
// User Management, plus the common /lenders and /resources pages.
// Admin I gets: the same list MINUS Lead Distribution and Payroll.
// The legacy UserRole.ADMIN value is still mapped to the Admin III
// allowlist so any stray rows behave like super admins.
const ADMIN_III_PATHS = ['*'];
const ADMIN_II_PATHS = [
  '/',
  '/tasks',
  '/pipeline',
  '/resources',
  '/lenders',
  '/admin/support',
  '/admin/users',
  '/admin/lenders',
  '/admin/payroll',
  '/admin/leads',
];
const ADMIN_I_PATHS = ADMIN_II_PATHS.filter(
  (p) => !p.startsWith('/admin/leads') && !p.startsWith('/admin/payroll')
);

const roleAllowedPaths: Record<UserRole, readonly string[]> = {
  [UserRole.ADMIN]: ADMIN_III_PATHS,
  [UserRole.ADMIN_III]: ADMIN_III_PATHS,
  [UserRole.ADMIN_II]: ADMIN_II_PATHS,
  [UserRole.ADMIN_I]: ADMIN_I_PATHS,
  // Root is a safe routing bridge: the server page immediately redirects
  // onboarding-only accounts into their restricted workspace.
  [UserRole.ONBOARDING]: ['/', '/onboarding'],
  [UserRole.MEDIA]: MEDIA_WORKSPACE_PATHS,
  [UserRole.MANAGER]: ['/', '/pipeline', '/tasks', '/reports', '/resources', '/lenders', '/payroll', '/admin/support', '/admin/users/onboarding'],
  [UserRole.LOAN_OFFICER]: ['/', '/pipeline', '/tasks', '/resources', '/lenders', '/leads', '/payroll', '/admin/support'],
  [UserRole.LOA]: ['/', '/pipeline', '/tasks', '/resources', '/lenders', '/leads', '/admin/support'],
  [UserRole.DISCLOSURE_SPECIALIST]: ['/', '/tasks', '/resources', '/lenders', '/admin/support'],
  [UserRole.VA]: [],
  [UserRole.VA_TITLE]: [],
  [UserRole.VA_HOI]: [],
  [UserRole.VA_PAYOFF]: [],
  [UserRole.VA_APPRAISAL]: [],
  [UserRole.QC]: [],
  [UserRole.PROCESSOR_JR]: ['/', '/tasks', '/pipeline', '/resources', '/lenders', '/admin/support'],
  [UserRole.PROCESSOR_SR]: ['/', '/pipeline', '/payroll', '/leaderboard', '/resources', '/lenders', '/admin/support'],
  [UserRole.PROCESSING_MANAGER]: ['/', '/pipeline', '/resources', '/lenders', '/admin/support'],
};

function normalizeRole(role?: string | null): UserRole | null {
  if (!role) return null;
  const normalized = role.trim().toUpperCase();
  const roles = Object.values(UserRole) as string[];
  if (!roles.includes(normalized)) return null;
  return normalized as UserRole;
}

function isAdminRole(role: UserRole | null) {
  return role === UserRole.ADMIN ||
    role === UserRole.ADMIN_I ||
    role === UserRole.ADMIN_II ||
    role === UserRole.ADMIN_III;
}

function canAccessLeaderboard(pathname: string, role?: string | null) {
  if (pathname !== '/leaderboard' && !pathname.startsWith('/leaderboard/')) return false;
  const normalizedRole = normalizeRole(role);
  if (isAdminRole(normalizedRole)) return true;
  return normalizedRole === UserRole.LOAN_OFFICER ||
    normalizedRole === UserRole.LOA ||
    normalizedRole === UserRole.MANAGER ||
    normalizedRole === UserRole.PROCESSOR_SR;
}

function isAllowed(pathname: string, role?: string | null) {
  const normalizedRole = normalizeRole(role);
  if (!normalizedRole) return false;
  if (RETIRED_WORKFLOW_ROLES.has(normalizedRole)) return false;
  const allowed = roleAllowedPaths[normalizedRole];
  if (!allowed) return false;
  if (normalizedRole === UserRole.MEDIA) return allowed.includes(pathname);
  if (allowed.includes('*')) return true;
  return allowed.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

function isSupportPath(pathname: string) {
  return pathname === '/admin/support' || pathname.startsWith('/admin/support/');
}

function isAllowedByAnyRole(pathname: string, roles?: unknown) {
  if (!Array.isArray(roles)) return false;
  return roles.some((role) => isAllowed(pathname, String(role)));
}

const authProxy = withAuth({
  jwt: { decode: decodePortalSession },
  pages: {
    signIn: '/login',
  },
  callbacks: {
    authorized: ({ token, req }) => {
      if (!token) return false;
      const effectiveRole = (token.activeRole as string) || (token.role as string);
      const normalizedRole = normalizeRole(effectiveRole);
      const pageRead = req.method === 'GET' || req.method === 'HEAD';
      if (/^\/media-event\/[\da-f-]{36}\/?$/.test(req.nextUrl.pathname)) {
        return mediaWorkspaceAvailable() && pageRead && canViewTeamDirectory(effectiveRole);
      }
      if (req.nextUrl.pathname === '/api/media' && req.nextUrl.searchParams.has('invitation')) {
        return mediaWorkspaceAvailable() && canViewTeamDirectory(effectiveRole) &&
          (req.method === 'GET' || req.method === 'POST');
      }
      if (['/api/media/groups', '/api/media/teams', '/api/media/teams/callback'].includes(req.nextUrl.pathname)) {
        return mediaWorkspaceAvailable() && normalizedRole === UserRole.MEDIA &&
          (req.method === 'GET' || (req.nextUrl.pathname === '/api/media/teams' && req.method === 'POST'));
      }
      if (['/api/media', '/api/media/files', '/api/media/audience'].includes(req.nextUrl.pathname)) {
        return mediaWorkspaceAvailable() &&
          (req.method === 'GET' || req.method === 'POST' ||
            (req.nextUrl.pathname === '/api/media/files' && req.method === 'DELETE')) &&
          normalizedRole !== UserRole.ONBOARDING && isAllowed('/', effectiveRole);
      }
      // Only the media handler accepts writes. Check page reads before the
      // legacy task, cross-role support and broader leaderboard fallbacks.
      if (normalizedRole === UserRole.MEDIA) {
        return pageRead &&
          (req.nextUrl.pathname === '/' || mediaWorkspaceAvailable()) &&
          isAllowed(req.nextUrl.pathname, effectiveRole);
      }
      if (req.nextUrl.pathname === '/team' || req.nextUrl.pathname.startsWith('/team/')) {
        if (!normalizedRole) return false;
        if (canAccessTeamPage([normalizedRole])) return true;
        // The non-Media shell calls notification, support and pilot actions
        // from the current URL. The header identifies transport only. Every
        // management action still checks the active administrator on the server.
        const shellAction = req.method === 'POST' && Boolean(req.headers.get('next-action'));
        return req.nextUrl.pathname === '/team' && canViewTeamDirectory(normalizedRole) &&
          (pageRead || shellAction);
      }
      if (req.method === 'GET' && req.nextUrl.pathname === '/api/portal/revisions') {
        return normalizedRole !== UserRole.ONBOARDING && isAllowed('/', effectiveRole);
      }
      // These authenticated reads serve the pipeline UI. The handlers additionally
      // enforce pilot membership, loan ownership, and reviewer assignment.
      if (req.method === 'GET' && (req.nextUrl.pathname.startsWith('/api/processing-submission/') || /^\/api\/pilot\/practice\/[^/]+\/files\/[^/]+\/?$/.test(req.nextUrl.pathname))) {
        return isAllowed('/pipeline', effectiveRole);
      }
      if (req.nextUrl.pathname === '/leaderboard' || req.nextUrl.pathname.startsWith('/leaderboard/')) {
        return canAccessLeaderboard(req.nextUrl.pathname, effectiveRole);
      }
      if (isAllowed(req.nextUrl.pathname, effectiveRole)) return true;
      if (isSupportPath(req.nextUrl.pathname) && isAllowedByAnyRole(req.nextUrl.pathname, token.roles)) return true;
      // Fail-soft for older sessions that might have malformed role claims.
      if (
        req.nextUrl.pathname.startsWith('/tasks') &&
        normalizedRole &&
        !RETIRED_WORKFLOW_ROLES.has(normalizedRole)
      ) return true;
      return false;
    },
  },
});

export const proxy: typeof authProxy = async (request, event) => {
  // Public pages also accept Next server action POSTs. Keep them public for
  // signed-out invite/reset flows without letting Media invoke workflow actions.
  const { pathname } = request.nextUrl;
  if (pathname === '/login' || pathname === '/auth' || pathname.startsWith('/auth/')) {
    if (request.method === 'POST') {
      const token = await getToken({ req: request, decode: decodePortalSession });
      if ((token?.activeRole || token?.role) === UserRole.MEDIA) {
        return NextResponse.json({ error: 'Not authorized.' }, { status: 403 });
      }
    }
    return NextResponse.next();
  }
  const response = await authProxy(request, event);
  if ((pathname === '/api/media' || pathname.startsWith('/api/media/')) && response?.headers.has('Location')) {
    return NextResponse.json({ error: 'Media access unavailable.' }, {
      status: 403, headers: { 'Cache-Control': 'private, no-store' },
    });
  }
  // A native file download follows redirects. Keep failed document access from
  // downloading the sign-in page under the document's suggested filename.
  if (
    request.method === 'GET' &&
    /^\/api\/(?:processing-submission|pilot\/practice)\/[^/]+\/files\/[^/]+\/?$/.test(request.nextUrl.pathname) &&
    response && response.status >= 300 && response.status < 400 &&
    response.headers.has('Location')
  ) {
    return NextResponse.json(
      { success: false, error: 'Sign in with an account that can access this document.' },
      { status: 403, headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } },
    );
  }
  return response;
};
export default proxy;

export const config = {
  matcher: [
    '/login',
    '/auth/:path*',
    '/admin/users/onboarding/:caseId',
    '/((?!api/auth|api/internal/arive/sync(?:/|$)|api/internal/arive/leadership-pilot/?$|api/internal/arive/subjects/?$|api/internal/loan-officers|api/internal/notifications|api/internal/media/invites/?$|api/internal/onboarding|api/internal/leads|api/webhooks/arive-pilot/?$|api/webhooks/shape|api/webhooks/esign|api/webhooks/lead-mailbox|api/webhooks/leads|login|auth|_next|favicon.ico|.*\\..*).*)',
  ],
};
