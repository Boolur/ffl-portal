import { NextRequest, NextResponse } from 'next/server';
import { authorizeMedia } from '@/lib/mediaAuth';
import { distributionAudience, groupIdPattern } from '../../../../lib/mediaGroups';

const headers = { 'Cache-Control': 'private, no-store' };
const fail = (status: number, error: string) => NextResponse.json({ error }, { status, headers });

export async function GET(req: NextRequest) {
  try {
    const viewer = await authorizeMedia(req);
    if (viewer instanceof NextResponse) return viewer;
    if (!viewer.editor) return fail(403, 'Only Media can view distribution lists.');
    const ids = req.nextUrl.searchParams.getAll('id');
    if (ids.length > 1 || (ids.length && !groupIdPattern.test(ids[0]))) {
      return fail(400, 'Choose a valid distribution list.');
    }
    const result = await distributionAudience(ids[0] ?? null);
    if (!result) return fail(404, 'That distribution list is no longer available.');
    return NextResponse.json(result, { headers });
  } catch {
    return fail(503, 'Microsoft distribution lists are unavailable. Try again or choose people individually.');
  }
}
