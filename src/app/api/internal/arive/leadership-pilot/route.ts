import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { runLeadershipPilotCollection } from '@/lib/ariveLeadershipPilotWorker';
import { runPilotFastScan } from '@/lib/arivePilotFastScan';
import { coordinatePilotWebhooks } from '@/lib/arivePilotWebhooks';
import { compactPilotRequestLogs } from '@/lib/arivePilotLogCompaction';

export const dynamic = 'force-dynamic';
export const maxDuration = 240;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  const expected = Buffer.from(`Bearer ${secret}`);
  const supplied = Buffer.from(request.headers.get('authorization') ?? '');
  if (!secret || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (process.env.VERCEL_ENV !== 'production') return NextResponse.json({ skipped: true });
  const deadlineMs = Date.now() + 180_000;
  // Keep the jobs independent, but await them all before Vercel can
  // freeze this invocation. Never expose provider or side-job output here.
  const [collection, , , maintenance] = await Promise.allSettled([
    Promise.resolve().then(() => runLeadershipPilotCollection({ deadlineMs })),
    Promise.resolve().then(() => runPilotFastScan({ deadlineMs })),
    Promise.resolve().then(() => coordinatePilotWebhooks()),
    Promise.resolve().then(() => compactPilotRequestLogs()),
  ]);
  if (maintenance.status === 'rejected') console.warn('Pilot request log maintenance deferred to next tick.');
  if (collection.status === 'rejected') {
    return NextResponse.json({ error: 'Pilot collection could not run.' }, { status: 503 });
  }
  return NextResponse.json(collection.value);
}
