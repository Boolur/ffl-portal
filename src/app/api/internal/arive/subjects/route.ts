import { timingSafeEqual } from 'node:crypto';
import { runSubjectRecovery } from '@/lib/subjectRecovery';

export const maxDuration = 180;
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  const supplied = Buffer.from(request.headers.get('authorization') || '');
  const expected = Buffer.from('Bearer ' + secret);
  if (!secret || supplied.length !== expected.length || !timingSafeEqual(supplied,expected))
    return new Response(null,{ status:401 });
  if (process.env.VERCEL_ENV !== 'production') return new Response(null,{ status:204 });
  try {
    await runSubjectRecovery();
    return new Response(null,{ status:204 });
  } catch {
    return new Response(null,{ status:503 });
  }
}
