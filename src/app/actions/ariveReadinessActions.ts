'use server';

import { getServerSession } from 'next-auth';
import { unstable_noStore as noStore } from 'next/cache';
import type { UserRole } from '@prisma/client';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { isAdminIII } from '@/lib/adminTiers';
import { readAriveReadiness, validReadinessQuery } from '@/lib/ariveReadiness';
import type { ReadinessQuery, ReadinessResult } from '@/lib/ariveReadinessTypes';

const denied = { success: false, denied: true, error: 'Switch to an active Admin III account to view rollout readiness.' } as const;

export async function getAriveReadiness(query: ReadinessQuery = {}): Promise<ReadinessResult> {
  noStore();
  try {
    const session = await getServerSession(authOptions);
    const id = session?.user?.id;
    const role = (session?.user?.activeRole || session?.user?.role) as UserRole | undefined;
    if (!id || !role || !isAdminIII(role) || process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production') return denied;
    if (!validReadinessQuery(query)) return { success: false, denied: false, error: 'Check the preview filters and try again.' };

    const access = { where: { id }, select: { active: true, role: true, roles: true } } as const;
    const authorized = (user: { active: boolean; role: UserRole; roles: UserRole[] } | null) =>
      !!user?.active && [user.role, ...user.roles].includes(role);
    const data = await prisma.$transaction(async tx => {
      // A database-enforced read-only transaction also protects against accidental
      // writes from future shared helpers. Keep the matrix and totals consistent.
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      if (!authorized(await tx.user.findUnique(access))) return null;
      const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AT TIME ZONE 'UTC' AS now`;
      return readAriveReadiness(tx, clock.now, query);
    }, { isolationLevel: 'RepeatableRead', maxWait: 3000, timeout: 12000 });
    if (!data || !authorized(await prisma.user.findUnique(access))) return denied;
    return { success: true, data };
  } catch {
    return { success: false, denied: false, error: 'The preview could not be loaded. Refresh to try again.' };
  }
}
