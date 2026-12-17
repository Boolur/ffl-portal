import { NextRequest, NextResponse } from 'next/server';
import { finishTeamsSignIn, portalOrigin } from '../../../../../lib/mediaTeams';
import { cookieFlags, cookieName, editor, headers } from '../access';

// Redirect to a clean URL even on consent errors. Never echo or log a code,
// OAuth error description, or Microsoft token.
export async function GET(req: NextRequest) {
  let result = 'expired';
  try {
    const cookie = req.cookies.get(cookieName)?.value;
    if (cookie && req.nextUrl.origin === portalOrigin) {
      const viewer = await editor(req);
      if (!(viewer instanceof NextResponse) && viewer.canConnect) {
        result = await finishTeamsSignIn(viewer.id, cookie, req.nextUrl.searchParams);
      }
    }
  } catch {
    result = 'failed';
  }
  const url = new URL('/api/media/teams', portalOrigin);
  url.searchParams.set('result', result);
  const response = NextResponse.redirect(url, { status: 303, headers });
  response.cookies.set(cookieName, '', { ...cookieFlags, maxAge: 0 });
  return response;
}
