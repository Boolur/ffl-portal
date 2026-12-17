import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';

const db = vi.hoisted(() => ({
  mediaUpload: { create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(), findMany: vi.fn() },
  mediaAsset: { findMany: vi.fn() },
}));
const storage = vi.hoisted(() => ({
  getBucket: vi.fn(), createBucket: vi.fn(), from: vi.fn(), createSignedUploadUrl: vi.fn(),
  createSignedUrls: vi.fn(), createSignedUrl: vi.fn(), remove: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./supabaseAdmin', () => ({ getSupabaseAdmin: () => ({ storage }) }));
import {
  cancelMediaUpload, claimMediaFiles, MediaFileError, prepareMediaFiles, removeMediaFiles, signMediaFile, startMediaUpload,
} from './mediaStorage';

const tx = db as unknown as Prisma.TransactionClient;
const base = { name: 'Café & awards.JPEG', size: 1024, mime: 'image/jpeg', cover: false };
const editor = 'editor@example.test';
const signed = 'https://project.supabase.co/storage/v1/object/sign/private/object?token=short';
const retrieve = vi.fn();

async function stage(file = base) {
  const result = await startMediaUpload(file, editor);
  const draft = db.mediaUpload.create.mock.calls.at(-1)![0].data;
  db.mediaUpload.findMany.mockResolvedValue([draft]);
  return result.file;
}

function original(prefix = '\xff\xd8\xff', size = base.size, type = base.mime) {
  const bytes = Buffer.alloc(128);
  bytes.write(prefix, 'latin1');
  return new Response(bytes, { status: 206, headers: {
    'Content-Range': 'bytes 0-127/' + size, 'Content-Length': '128', 'Content-Type': type,
  } });
}

describe('private media originals', () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('fetch', retrieve);
    db.mediaUpload.findMany.mockResolvedValue([]);
    db.mediaAsset.findMany.mockResolvedValue([]);
    storage.getBucket.mockResolvedValue({ data: { public: false }, error: null });
    storage.from.mockReturnValue(storage);
    storage.createSignedUploadUrl.mockResolvedValue({ data: { signedUrl: signed }, error: null });
    storage.createSignedUrl.mockResolvedValue({ data: { signedUrl: signed }, error: null });
    storage.createSignedUrls.mockImplementation(async (paths: string[]) => ({
      data: paths.map(path => ({ path, signedUrl: signed })), error: null,
    }));
    storage.remove.mockResolvedValue({ error: null });
  });

  it('creates a private bucket only when missing and binds a unique non-overwriting upload to the editor', async () => {
    storage.getBucket.mockResolvedValueOnce({ data: null, error: { statusCode: '404' } });
    const first = await startMediaUpload({ ...base, path: '../evil', id: 'fake', editorId: 'other' }, editor);
    const second = await startMediaUpload(base, editor);
    expect(storage.createBucket).toHaveBeenCalledExactlyOnceWith('bisu-media-originals', {
      public: false, allowedMimeTypes: expect.arrayContaining(['image/heic', 'video/mp4']),
    });
    expect(first.tus).toEqual({
      bucket: 'bisu-media-originals', path: expect.stringMatching(/^[0-9a-f]{64}\/[0-9a-f-]{36}\.jpeg$/),
      endpoint: 'https://project.storage.supabase.co/storage/v1/upload/resumable/sign',
    });
    expect(first.file).toEqual({ ...base, id: expect.any(String) });
    expect(first.tus?.path).toContain(first.file.id);
    expect(first.tus?.path).not.toEqual(second.tus?.path);
    expect(db.mediaUpload.create).toHaveBeenCalledWith({ data: { ...first.file, editorId: editor, path: first.tus?.path } });
    expect(storage.createSignedUploadUrl).toHaveBeenCalledWith(first.tus?.path, { upsert: false });
  });

  it('fails closed if the bucket is public or inaccessible', async () => {
    storage.getBucket.mockResolvedValueOnce({ data: { public: true }, error: null })
      .mockResolvedValueOnce({ data: null, error: { status: 403 } });
    await expect(startMediaUpload(base, editor)).rejects.toThrow();
    await expect(signMediaFile({ ...base, path: 'private' }, false)).rejects.toThrow();
    expect(storage.createBucket).not.toHaveBeenCalled();
    expect(storage.from).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'fake.pdf' }, { name: '../file.jpg' }, { name: 'line\nbreak.jpg' }, { name: 'a.svg', mime: 'image/svg+xml' },
    { size: 0 }, { size: 1.5 }, { size: 50 * 1024 ** 2 + 1 },
    { name: 'film.mp4', mime: 'video/mp4', size: 1024 ** 3 + 1 },
    { name: 'film.mov', mime: 'video/quicktime', cover: true }, { name: 'img.heic', mime: 'image/heic', cover: true },
  ])('rejects invalid metadata before signing %j', async invalid => {
    await expect(startMediaUpload({ ...base, ...invalid }, editor)).rejects.toBeInstanceOf(MediaFileError);
    expect(storage.getBucket).not.toHaveBeenCalled();
  });

  it.each([
    ['img.jpg', 'image/jpeg', '\xff\xd8\xff'],
    ['img.png', 'image/png', '\x89PNG\r\n\x1a\n'],
    ['img.webp', 'image/webp', 'RIFF1234WEBP'],
    ['img.gif', 'image/gif', 'GIF89a'],
    ['img.avif', 'image/avif', '\0\0\0\x14ftypmif1\0\0\0\0avif'],
    ['img.heic', 'image/heic', '\0\0\0\x10ftypheic'],
    ['img.heif', 'image/heif', '\0\0\0\x10ftypmif1'],
    ['movie.m4v', 'video/x-m4v', '\0\0\0\x10ftypM4V '],
    ['movie.mp4', 'video/mp4', '\0\0\0\x10ftypisom'],
    ['movie.mov', 'video/quicktime', '\0\0\0\x10ftypqt  '],
    ['movie.webm', 'video/webm', '\x1a\x45\xdf\xa3\x42\x82\x84webm'],
  ])('verifies real container bytes and stored size for %s without downloading the original', async (name, mime, prefix) => {
    const size = mime.startsWith('video/') ? 1024 ** 3 : 50 * 1024 ** 2;
    const file = await stage({ name, mime, size, cover: false });
    retrieve.mockResolvedValueOnce(original(prefix, size, mime));
    const [prepared] = await prepareMediaFiles([file], editor);
    expect(prepared).toEqual({ ...file, position: 0, path: expect.stringContaining(file.id) });
    expect(retrieve).toHaveBeenCalledWith(signed, expect.objectContaining({
      headers: { Range: 'bytes=0-127', 'Accept-Encoding': 'identity' },
      cache: 'no-store', redirect: 'error',
    }));
  });

  it('refuses disguised, truncated, missing and mismatched uploads', async () => {
    const file = await stage();
    retrieve.mockResolvedValueOnce(original('<html>')).mockResolvedValueOnce(original(undefined, 101))
      .mockResolvedValueOnce(original(undefined, base.size, 'image/webp'))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    for (let i = 0; i < 4; i++) {
      await expect(prepareMediaFiles([file], editor)).rejects.toThrow('Could not verify');
    }
    storage.createSignedUrls.mockResolvedValueOnce({ data: [], error: null });
    await expect(prepareMediaFiles([file], editor)).rejects.toThrow('missing');
    expect(db.mediaUpload.deleteMany).not.toHaveBeenCalled();
  });

  it('bounds the read and cancels a stream when the provider ignores Range', async () => {
    const file = await stage();
    const cancel = vi.fn();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(Uint8Array.of(0xff, 0xd8));
        controller.enqueue(new Uint8Array(128).fill(0xff));
      }, cancel,
    });
    retrieve.mockResolvedValueOnce(new Response(stream, {
      headers: { 'Content-Length': String(base.size), 'Content-Type': base.mime },
    }));
    await prepareMediaFiles([file], editor);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('checks the current editor, post, expiry and unchanged metadata before signing', async () => {
    const file = await stage();
    await expect(prepareMediaFiles([{ ...file, name: 'rename.jpg' }], editor)).rejects.toThrow('changed');
    db.mediaUpload.findMany.mockResolvedValue([]);
    await expect(prepareMediaFiles([file], 'other', 'new-post')).rejects.toThrow('missing');
    expect(db.mediaUpload.findMany).toHaveBeenLastCalledWith({ where: {
      id: { in: [file.id] }, editorId: 'other', cancelled: false, createdAt: { gte: expect.any(Date) },
    } });
    expect(db.mediaAsset.findMany).toHaveBeenCalledWith({ where: { id: { in: [file.id] }, postId: 'new-post' } });
    expect(storage.createSignedUrls).not.toHaveBeenCalled();
  });

  it('limits albums and refuses duplicate references', async () => {
    const file = await stage();
    await expect(prepareMediaFiles([file, file], editor)).rejects.toThrow('distinct');
    await expect(prepareMediaFiles(Array(102).fill(file), editor)).rejects.toThrow('100');
    await expect(prepareMediaFiles([{ ...file, cover: true }, { ...file, cover: true }], editor)).rejects.toThrow('one cover');
    expect(storage.createSignedUrls).not.toHaveBeenCalled();
  });

  it('retains only assets for this post and consumes fresh uploads exactly once, inside the save', async () => {
    const file = await stage();
    const existing = { ...base, id: crypto.randomUUID(), cover: true };
    db.mediaAsset.findMany.mockResolvedValue([{ ...existing, postId: 'post', path: 'retained' }]);
    retrieve.mockResolvedValueOnce(original());
    const files = await prepareMediaFiles([existing, file], editor, 'post');
    expect(files[0]).toEqual({ ...existing, path: 'retained', position: 0 });
    expect(files[1].position).toBe(1);
    expect(storage.createSignedUrls).toHaveBeenCalledWith([files[1].path], 120);
    db.mediaUpload.deleteMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    await claimMediaFiles(tx, files, editor, 'post');
    expect(db.mediaUpload.deleteMany).toHaveBeenCalledWith({ where: {
      editorId: editor, cancelled: false, id: { in: [file.id] }, createdAt: { gte: expect.any(Date) },
    } });
    await expect(claimMediaFiles(tx, files, editor, 'post')).rejects.toThrow('already used');
  });

  it('leaves a cancellation marker for late uploads and retries cleanup only after object removal succeeds', async () => {
    const { id } = await stage();
    db.mediaUpload.updateMany.mockResolvedValue({ count: 1 });
    expect(await cancelMediaUpload(id, editor)).toBe(true);
    expect(db.mediaUpload.updateMany).toHaveBeenCalledWith({ where: { id, editorId: editor, cancelled: false }, data: { cancelled: true } });
    expect(storage.remove).not.toHaveBeenCalled();
    const path = db.mediaUpload.create.mock.calls[0][0].data.path;
    storage.remove.mockResolvedValueOnce({ error: new Error('offline') });
    await startMediaUpload(base, editor);
    expect(db.mediaUpload.deleteMany).not.toHaveBeenCalled();
    await startMediaUpload(base, editor);
    expect(storage.remove).toHaveBeenCalledWith([path]);
    expect(db.mediaUpload.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [id] } } });
    await removeMediaFiles(['detached']);
    expect(storage.remove).toHaveBeenLastCalledWith(['detached']);
  });

  it('preserves special characters in the original download name and leaves inline media untouched', async () => {
    const file = { ...base, path: 'private' };
    expect((await signMediaFile(file, false)).href).toBe(signed);
    const download = await signMediaFile(file, true);
    expect(storage.createSignedUrl).toHaveBeenCalledWith('private', 300);
    expect([...download.searchParams]).toEqual([['token', 'short'], ['download', base.name]]);
  });
});
