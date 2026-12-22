'use server';

import { getServerSession } from 'next-auth';
import type { UserRole } from '@prisma/client';
import { isAriveBudgetReady } from '@/lib/ariveTransportPrisma';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { isAdminIII } from '@/lib/adminTiers';
import { ARIVE_SYNC_PILOT as pilot } from '@/lib/ariveSyncTypes';
import { checkSyntheticFileFromWest } from '@/lib/ariveLoanAccessDiagnostic';
import { isTestPreview, checkNetwork } from './network';

export async function runCheck(_last: string, form: FormData) {
  if (!isTestPreview()) return 'Inactive preview.';
  try {
    const { user } = await getServerSession(authOptions) || {};
    const role = (user?.activeRole || user?.role) as UserRole | undefined;
    if (!user?.id || !role || !isAdminIII(role)) return 'Select Admin III in the preview.';
    const userId = user.id;
    const admin = await prisma.user.findUnique({ where: { id: userId }, select: { active: true, role: true, roles: true } });
    if (!admin?.active || ![admin.role, ...admin.roles].includes(role)) return 'Admin III required.';
    if (form.get('action') === 'health') {
      // Read existing request metadata only. This includes the diagnostic itself.
      // A normal GET can reuse a token, so keep fresh authentication separate.
      const connection = await prisma.ariveConnectionRuntime.findUnique({
        where: { id: 'company' }, select: { quotaKeyFingerprint: true, cooldownUntil: true },
      });
      if (!connection?.quotaKeyFingerprint) return 'No current request history.';
      const since = new Date(Date.now() - 90 * 60_000);
      const recent = await prisma.ariveTransportRequest.groupBy({
        by: ['kind', 'statusCode'],
        where: {
          connectionId: 'company', keyFingerprint: connection.quotaKeyFingerprint,
          startedAt: { gte: since }, finishedAt: { not: null },
          kind: { in: ['AUTH', 'PILOT_AUTH', 'GET', 'GET_RETRY', 'PILOT_GET', 'PILOT_FAST_GET'] },
        },
        _count: { _all: true }, _max: { finishedAt: true },
      });
      return JSON.stringify({ since, cooldownUntil: connection.cooldownUntil, statuses: recent.map(row => ({
        kind: row.kind, status: row.statusCode, count: row._count._all, latest: row._max.finishedAt,
      })) }, null, 2);
    }
    const before = await checkNetwork();
    if (form.get('action') !== 'check') return JSON.stringify({ before }, null, 2);
    if (!before.approved || before.sample !== form.get('expected')) {
      return JSON.stringify({ before, result: 'Skipped. This instance did not match the requested address.' }, null, 2);
    }
    const budget = await isAriveBudgetReady();
    if (!budget.ready) return 'No requests sent. ' + (budget.reason || 'Shared request controls are not ready.');
    const target = await prisma.processingPipelineLoan.findFirst({
      where: { loanId: pilot.loanId, loan: { loanNumber: pilot.loanNumber, loanOfficerId: pilot.ownerId } },
      select: {
        loan: { select: { id: true, loanNumber: true, borrowerFirstName: true, borrowerLastName: true, borrowerName: true,
          loanOfficer: { select: { email: true } }, secondaryLoanOfficer: { select: { email: true } } } },
        ariveSync: { select: { ariveGuid: true, ariveLoanId: true } },
      },
    });
    if (!target || target.loan.borrowerName.trim().replace(/\s+/g, ' ').toUpperCase() !== pilot.borrowerName ||
        (target.ariveSync && target.ariveSync.ariveLoanId !== pilot.loanNumber)) return 'Synthetic loan unavailable. No request sent.';
    const admitted = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('arive-loan-access-probe'))`;
      if (await tx.auditLog.findFirst({ where: { action: 'ARIVE_LOAN_ACCESS_STARTED',
        createdAt: { gt: new Date(Date.now() - 300_000) } }, select: { id: true } })) return false;
      await tx.auditLog.create({ data: { userId, loanId: target.loan.id,
        action: 'ARIVE_LOAN_ACCESS_STARTED', details: JSON.stringify({ before }) } });
      return true;
    });
    if (!admitted) return 'Wait five minutes between checks.';
    // This adapter uses the existing database-backed shared quota, leases and
    // cooldowns. Preview never enables the production rollout or its workers.
    const test = await checkSyntheticFileFromWest(target.loan, target.ariveSync?.ariveGuid ?? null);
    const after = await checkNetwork();
    const consistent = after.approved && before.sample === after.sample;
    const details = JSON.stringify({ before, test, after, consistent }, null, 2);
    await prisma.auditLog.create({ data: { userId: user.id, loanId: target.loan.id, action: 'ARIVE_LOAN_ACCESS_COMPLETED', details } });
    return details;
  } catch { return 'Unable to finish the check. Verify preview configuration and request allowance.'; }
}
