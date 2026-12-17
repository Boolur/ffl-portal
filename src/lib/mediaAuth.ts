import { UserRole } from '@prisma/client';
import { getToken } from 'next-auth/jwt';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { decodePortalSession } from '@/lib/sessionGeneration';
import { mediaWorkspaceAvailable } from '@/lib/mediaFeature';
import { mediaAccess, mediaAccessFields } from '@/lib/mediaPilot';
import type { Viewer } from './mediaFeed';
import { canViewTeamDirectory } from './teamAccess';

const headers = { 'Cache-Control': 'private, no-store' };
const failure = (status: number, error: string) => NextResponse.json({ error }, { status, headers });
const missing = () => failure(404, 'Content not found.');

export async function authorizeMedia(req: NextRequest, invitationId?: string | null): Promise<Viewer | NextResponse> {
  if (!mediaWorkspaceAvailable()) return missing();
  const token = await getToken({ req, decode: decodePortalSession });
  if (!token?.id) return failure(401, 'Sign in required.');
  const role = (token.activeRole || token.role) as UserRole;
  const user = await prisma.user.findUnique({
    where: { id: token.id }, select: mediaAccessFields,
  });
  const access = mediaAccess(user, role);
  if (invitationId != null) {
    if (!/^[0-9a-f-]{36}$/.test(invitationId) || !user?.active || !canViewTeamDirectory(role) ||
        !(user.roles.length ? user.roles : [user.role]).includes(role)) return missing();
    // This scope always requires an exact, current event match in both feed and RSVP queries.
    return { id: token.id, editor: false, invitationId, restricted: !access };
  }
  if (!access) return failure(403, 'Access denied.');
  return { id: token.id, editor: access === 'editor' };
}
