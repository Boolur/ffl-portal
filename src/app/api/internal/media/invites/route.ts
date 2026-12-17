import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { drainMediaInvites } from '@/lib/mediaInvites';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  const expected = Buffer.from(`Bearer ${secret}`);
  const supplied = Buffer.from(request.headers.get('authorization') ?? '');
  if (!secret || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    return NextResponse.json(await drainMediaInvites());
  } catch {
    return NextResponse.json({ error: 'Unable to process invitations.' }, { status: 503 });
  }
}
