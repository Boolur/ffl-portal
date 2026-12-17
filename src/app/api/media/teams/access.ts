import { NextRequest, NextResponse } from 'next/server';
import { authorizeMedia } from '@/lib/mediaAuth';
import { isAdminIII } from '@/lib/adminTiers';
import { prisma } from '@/lib/prisma';

export const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
export const cookieName = '__Host-bisu-teams-setup';
export const cookieFlags = { httpOnly: true, secure: true, sameSite: 'lax' as const, path: '/' };
export const forbidden = () => NextResponse.json({ error: 'Access denied.' }, { status: 403, headers });

export async function editor(req: NextRequest) {
  const viewer = await authorizeMedia(req);
  if (viewer instanceof NextResponse) return viewer;
  if (!viewer.editor) return forbidden();
  const user = await prisma.user.findUnique({
    where: { id: viewer.id }, select: { active: true, role: true, roles: true },
  });
  if (!user?.active) return forbidden();
  const roles = user.roles.length ? user.roles : [user.role];
  if (!roles.includes('MEDIA')) return forbidden();
  return { id: viewer.id, canConnect: roles.some(isAdminIII) };
}
