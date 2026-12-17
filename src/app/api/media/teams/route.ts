import { NextRequest, NextResponse } from 'next/server';
import { beginTeamsSignIn, organizer, portalOrigin, signInSeconds, teamsStatus } from '../../../../lib/mediaTeams';
import { cookieFlags, cookieName, editor, forbidden, headers } from './access';

const unavailable = () => NextResponse.json({ error: 'Teams setup is unavailable. Try again.' }, { status: 503, headers });

function setupResult(result: string, connected: boolean) {
  const success = result === 'connected' && connected;
  const detail = success ? 'Return to your meeting. All Media editors can now generate Teams links when publishing.'
    : result === 'account' ? 'You selected a different Microsoft account. Start again and sign in as ' + organizer + '.'
    : result === 'denied' ? 'Microsoft did not approve access. Sign in as ' + organizer + ' and allow meeting access.'
    : 'Return to your meeting and start the connection again.';
  const title = success ? 'Microsoft Teams connected' : 'Teams was not connected';
  return new NextResponse(`<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} | BISU</title>
    <style>body{background:#f4f6fa;color:#172640;font:16px/1.6 system-ui;margin:0;padding:6vh 20px}
    main{max-width:32rem;margin:auto;background:white;border:1px solid #dde2eb;border-radius:20px;padding:30px}
    h1{font-size:1.5rem;line-height:1.2}b{color:#425baa;font-size:13px;letter-spacing:.06em}p{overflow-wrap:anywhere}</style>
    </head><body><main><b>BISU &nbsp; / &nbsp; MEDIA</b><h1>${title}</h1><p>${detail}</p>
    <p>You can close this tab.</p></main></body></html>`, {
    headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" },
  });
}

export async function GET(req: NextRequest) {
  try {
    const viewer = await editor(req);
    if (viewer instanceof NextResponse) return viewer;
    const status = await teamsStatus();
    const result = req.nextUrl.searchParams.get('result');
    if (result && viewer.canConnect) return setupResult(result, status.connected);
    return NextResponse.json({ ...status, canConnect: viewer.canConnect }, { headers });
  } catch {
    return unavailable();
  }
}

export async function POST(req: NextRequest) {
  try {
    if (req.nextUrl.origin !== portalOrigin || req.headers.get('origin') !== portalOrigin) return forbidden();
    const viewer = await editor(req);
    if (viewer instanceof NextResponse) return viewer;
    if (!viewer.canConnect) return forbidden();
    const { url, cookie } = beginTeamsSignIn(viewer.id);
    const redirect = NextResponse.redirect(url, { status: 303, headers });
    redirect.cookies.set(cookieName, cookie, { ...cookieFlags, maxAge: signInSeconds });
    return redirect;
  } catch {
    return unavailable();
  }
}
