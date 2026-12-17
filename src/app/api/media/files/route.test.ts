import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const api = vi.hoisted(() => ({
  authorizeMedia: vi.fn(), findFirst: vi.fn(), sign: vi.fn(), start: vi.fn(), cancel: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/mediaAuth', () => ({ authorizeMedia: api.authorizeMedia }));
vi.mock('@/lib/prisma', () => ({ prisma: { mediaAsset: { findFirst: api.findFirst } } }));
vi.mock('@/lib/mediaFeed', async () => import('../../../../lib/mediaFeed'));
vi.mock('@/lib/mediaStorage', async () => ({
  ...await import('../../../../lib/mediaStorage'),
  signMediaFile: api.sign, startMediaUpload: api.start, cancelMediaUpload: api.cancel,
}));
import { MediaFileError } from '../../../../lib/mediaStorage';
import { DELETE, GET, POST } from './route';

const origin = 'https://portal.test';
const endpoint = origin + '/api/media/files';
const id = 'cf521ac7-ab31-4371-9280-cd67fe44dfef';
const viewer = { id: 'viewer', editor: false };
const editor = { id: 'editor', editor: true };
const file = { name: 'photo.jpg', mime: 'image/jpeg', size: 1024, cover: true };
const url = new URL('https://example.test/storage/short?token=signed');
const get = (query = '?id=' + id) => GET(new NextRequest(endpoint + query));
const edit = (body: unknown, method = 'POST', from = origin, type = 'application/json', size = '200') => {
  const request = new NextRequest(endpoint, {
    method, headers: { origin: from, 'Content-Type': type, 'Content-Length': size }, body: JSON.stringify(body),
  });
  return method === 'POST' ? POST(request) : DELETE(request);
};

describe('media file authorization', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.authorizeMedia.mockResolvedValue(viewer);
    api.findFirst.mockResolvedValue({ name: file.name, path: 'server-path' });
    api.sign.mockResolvedValue(url);
  });

  it('requires an active account with media access on every request', async () => {
    api.authorizeMedia.mockResolvedValue(NextResponse.json({ error: 'Disabled' }, { status: 404 }));
    expect((await get()).status).toBe(404);
    expect((await edit(file)).status).toBe(404);
    expect((await edit({ id }, 'DELETE')).status).toBe(404);
    expect(api.start).not.toHaveBeenCalled();
    expect(api.findFirst).not.toHaveBeenCalled();
    expect(api.cancel).not.toHaveBeenCalled();
  });

  it('checks the published post, event expiry and actual audience before signing', async () => {
    const response = await get('?id=' + id + '&path=arbitrary&download=1');
    expect(api.findFirst).toHaveBeenCalledWith({
      where: { id, post: { is: {
        published: true,
        AND: [{ OR: [{ recipientIds: { isEmpty: true } }, { recipientIds: { has: viewer.id } }] }],
        OR: [{ kind: { not: 'event' } }, { end: { gt: expect.any(Date) } }],
      } } },
      select: { name: true, path: true },
    });
    expect(api.sign).toHaveBeenCalledWith({ name: file.name, path: 'server-path' }, true);
    expect(response.status).toBe(307);
    expect(response.headers.get('Location')).toBe(url.href);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
  });

  it('allows inline previews for authorized viewers, including draft posts for editors', async () => {
    api.authorizeMedia.mockResolvedValue(editor);
    expect((await get()).status).toBe(307);
    expect(api.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id, post: { is: {} } } }));
    expect(api.sign).toHaveBeenCalledWith({ name: file.name, path: 'server-path' }, false);
  });

  it('never signs unlinked drafts, invalid IDs or inaccessible files', async () => {
    api.findFirst.mockResolvedValue(null);
    expect((await get('?id=../private')).status).toBe(404);
    expect((await get('?path=known')).status).toBe(404);
    expect((await get()).status).toBe(404);
    expect(api.findFirst).toHaveBeenCalledOnce();
    expect(api.sign).not.toHaveBeenCalled();
  });

  it.each(['POST', 'DELETE'])('checks editor rights, same origin and JSON metadata for %s', async method => {
    expect((await edit(file, method)).status).toBe(403);
    api.authorizeMedia.mockResolvedValue(editor);
    expect((await edit(file, method, 'https://other.test')).status).toBe(403);
    expect((await edit(file, method, origin, 'image/jpeg')).status).toBe(415);
    expect((await edit(file, method, origin, 'application/json', '5000')).status).toBe(413);
    expect(api.start).not.toHaveBeenCalled();
    expect(api.cancel).not.toHaveBeenCalled();
  });

  it('issues upload details and records cancellation only for the signed-in editor', async () => {
    api.authorizeMedia.mockResolvedValue(editor);
    const upload = { file: { ...file, id }, uploadUrl: url.href };
    api.start.mockResolvedValue(upload);
    const response = await edit(file);
    expect(await response.json()).toEqual(upload);
    expect(api.start).toHaveBeenCalledWith(file, editor.id);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    api.cancel.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect((await edit({ id, editorId: 'other' }, 'DELETE')).status).toBe(204);
    expect(api.cancel).toHaveBeenCalledWith(id, editor.id);
    expect((await edit({ id }, 'DELETE')).status).toBe(404);
    expect((await edit({ id: 'bad' }, 'DELETE')).status).toBe(404);
    expect(api.cancel).toHaveBeenCalledTimes(2);
  });

  it('reports invalid files without leaking storage errors or signed links', async () => {
    api.authorizeMedia.mockResolvedValue(editor);
    api.start.mockRejectedValueOnce(new MediaFileError('Bad file.')).mockRejectedValueOnce(new Error('secret'));
    expect((await edit(file)).status).toBe(400);
    const response = await edit(file);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('secret');
    api.sign.mockRejectedValueOnce(new Error('secret'));
    expect((await get()).status).toBe(503);
  });
});
