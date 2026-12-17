import { NextRequest, NextResponse } from 'next/server';
import { authorizeMedia } from '@/lib/mediaAuth';
import { visibility } from '@/lib/mediaFeed';
import {
  cancelMediaUpload, isMediaFileId, MediaFileError, signMediaFile, startMediaUpload,
} from '@/lib/mediaStorage';
import { prisma } from '@/lib/prisma';

const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
const failure = (status: number, error: string) => NextResponse.json({ error }, { status, headers });
const missing = () => failure(404, 'File not found.');
const unavailable = () => failure(503, 'Media storage is temporarily unavailable. Please try again.');

// Never sign a path supplied by the browser. Every view or download checks
// the current post audience, including draft and event expiration rules.
export async function GET(req: NextRequest) {
  try {
    const viewer = await authorizeMedia(req);
    if (viewer instanceof NextResponse) return viewer;
    const id = req.nextUrl.searchParams.get('id');
    if (!isMediaFileId(id)) return missing();
    const asset = await prisma.mediaAsset.findFirst({
      where: { id, post: { is: visibility(viewer) } },
      select: { path: true, name: true },
    });
    if (!asset) return missing();
    const url = await signMediaFile(asset, req.nextUrl.searchParams.get('download') === '1');
    // Storage handles range requests and streams the untouched original.
    return NextResponse.redirect(url, { status: 307, headers });
  } catch {
    return unavailable();
  }
}

async function editUpload(req: NextRequest, cancel: boolean) {
  try {
    const viewer = await authorizeMedia(req);
    if (viewer instanceof NextResponse) return viewer;
    if (!viewer.editor) return failure(403, 'Only Media can manage uploads.');
    if (req.headers.get('origin') !== req.nextUrl.origin) return failure(403, 'Invalid request origin.');
    if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return failure(415, 'Expected JSON.');
    }
    if (Number(req.headers.get('content-length')) > 4096) return failure(413, 'Send file details only.');
    const input = await req.json().catch(() => null);
    if (cancel) {
      if (!isMediaFileId(input?.id) || !await cancelMediaUpload(input.id, viewer.id)) return missing();
      return new NextResponse(null, { status: 204, headers });
    }
    return NextResponse.json(await startMediaUpload(input, viewer.id), { headers });
  } catch (error) {
    return error instanceof MediaFileError ? failure(400, error.message) : unavailable();
  }
}

export const POST = (req: NextRequest) => editUpload(req, false);
export const DELETE = (req: NextRequest) => editUpload(req, true);
