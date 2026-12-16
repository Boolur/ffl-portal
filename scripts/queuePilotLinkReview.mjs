// Read-only by default. Run against the deployed Pilot worker's database.
// After inspecting totals, supply --queue --reviews=N --stale=N to enqueue
// exactly that scope. Never prints identifiers, names, payloads or credentials.
import { Prisma, PrismaClient } from '@prisma/client';

const db = new PrismaClient({ log: [] });
const args = new Set(process.argv.slice(2));
const queue = args.has('--queue');
// Optional follow-up for an earlier active cohort that has changed sheets.
// This mode excludes current Pipeline reviews and the stale-access retry.
const since = [...args].find(arg => arg.startsWith('--moved-since='))?.slice('--moved-since='.length);
try {
  if (since !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(since) || !Number.isFinite(Date.parse(since))))
    throw new Error('Expected a date');
  const moved = since ? new Date(since) : null;
  const result = await db.$transaction(async tx => {
    if (queue) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('arive-leadership-pilot'))`;
    const control = await tx.pilotAriveControl.findUnique({ where: { id: 'company' }, select: { enabled: true, cohortLimit: true } });
    if (!control?.enabled || control.cohortLimit !== null) throw new Error('Inactive cohort');
    const jobs = await tx.$queryRaw`
      SELECT p."pipelineId", f.sheet::text AS bucket, p."ariveGuid" IS NOT NULL AS pinned
      FROM "PilotAriveProjection" p
      JOIN "ProcessingPipelineLoan" f ON f.id=p."pipelineId"
      JOIN "Loan" l ON l.id=f."loanId"
      JOIN "AriveIntegrationConfig" a ON a.id='company'
      WHERE f."archivedAt" IS NULL AND p."connectionRevision"=a."updatedAt"
        AND p."manualRefreshRequestedAt" IS NULL AND p."borrowerAttestation" IS NULL
        AND (p."leaseToken" IS NULL OR p."leaseUntil" <= NOW())
        AND ${moved ? Prisma.sql`(p."enrollmentStatus"='REVIEW' AND p."createdAt" < ${moved} AND f."movedAt" >= ${moved}
            AND (f.sheet='RESTRUCTURE' OR (f.sheet='FUNDING' AND f."fundedAt" >= NOW()-interval '90 days')))`
          : Prisma.sql`((f.sheet='PIPELINE' AND p."enrollmentStatus"='REVIEW')
          OR (f.sheet='FUNDING' AND f."fundedAt" >= NOW()-interval '90 days'
            AND p."enrollmentStatus"='VERIFIED' AND p."ariveLoanId"=l."loanNumber" AND p."ariveGuid" IS NOT NULL
            AND p."collectedAt" < NOW()-interval '7 days' AND p."lastError"='Could not complete this Arive read.'
            AND p."failureCount">=24))`}`;
    const reviews = moved ? jobs : jobs.filter(row => row.bucket === 'PIPELINE');
    const stale = jobs.length - reviews.length;
    const totals = { reviews: reviews.length, pinnedReviews: reviews.filter(row => row.pinned).length, stale };
    if (!queue || !jobs.length) return { ...totals, queued: 0 };
    if (!args.has('--reviews=' + reviews.length) || !args.has('--stale=' + stale)) throw new Error('Changed totals');
    const now = new Date();
    const { count } = await tx.pilotAriveProjection.updateMany({
      where: { pipelineId: { in: jobs.map(job => job.pipelineId) }, manualRefreshRequestedAt: null,
        OR: [{ leaseToken: null }, { leaseUntil: { lte: now } }] },
      data: { manualRefreshRequestedAt: now, nextAttemptAt: now },
    });
    if (count !== jobs.length) throw new Error('Retry race');
    return { ...totals, queued: count, queuedAt: now.toISOString() };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 10000 });
  console.log(JSON.stringify(result));
} catch {
  console.error('Could not confirm the Pilot queue. Check collection settings and rerun without --queue to review eligible totals.');
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
