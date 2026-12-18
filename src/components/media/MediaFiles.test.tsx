import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { unzipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaFile } from '@/lib/media';
import { MediaFileEditor, MediaGallery } from './MediaFiles';
import { downloadAlbum, downloadNames, ZIP_LIMIT } from './mediaDownloads';
import { describeUpload, MAX_ALBUM_FILES, mediaFileUrl, uploadMediaFile } from './mediaUploads';

const image: MediaFile = { id: 'photo', name: 'First light.JPG', mime: 'image/jpeg', size: 4, cover: false };
const movie: MediaFile = { id: 'movie', name: 'Awards.mov', mime: 'video/quicktime', size: 3, cover: false };
const url = 'https://storage.example.test/photo?token=signed';
const chunk = 6 * 1024 ** 2;
const tus = { endpoint: 'https://storage.example.test/resumable/sign', bucket: 'album', path: 'movie.mov' };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('album display and validation', () => {
  it('links authorized originals by id and filename and avoids preloading every video', () => {
    const html = renderToStaticMarkup(<MediaGallery files={[image, movie]} />);
    expect(html).toContain('Download all');
    expect(html).toContain('loading="eager"');
    expect(html).toContain('Preview Awards.mov');
    expect(html).not.toContain('<video');
    for (const file of [image, movie]) {
      expect(html).toContain('download="' + file.name + '"');
      expect(html).toContain(mediaFileUrl(file.id, true).replace('&', '&amp;'));
    }
    expect(mediaFileUrl('a&b', false)).toBe('/api/media/files?id=a%26b');
  });

  it('accepts a single compatible cover or multiple album files, including HEIC', () => {
    const props = { files: [], onBusy: vi.fn(), onChange: vi.fn() };
    const cover = renderToStaticMarkup(<MediaFileEditor {...props} cover />);
    const album = renderToStaticMarkup(<MediaFileEditor {...props} />);
    expect(cover).not.toMatch(/multiple|heic|mov,/);
    expect(album).toContain('multiple');
    expect(album).toContain('.heic');
    expect(album).toContain('.mp4');
    expect(album).toContain('Original quality');
    const heic = new File(['x'], 'Untitled.HEIC');
    expect(describeUpload(heic, false).mime).toBe('image/heic');
    expect(() => describeUpload(heic, true)).toThrow(/cover/);
    expect(() => describeUpload(new File(['x'], 'not-safe.svg'), false)).toThrow();
    expect(() => describeUpload(new File(['x'], 'renamed.jpg', { type: 'text/html' }), false)).toThrow(/extension/);
    expect(() => describeUpload(new File([], 'empty.png'), false)).toThrow(/empty/);
    expect(() => describeUpload({ name: 'big.mov', size: 1024 ** 3 + 1 } as File, false)).toThrow('1 GB');
    expect(() => describeUpload({ name: 'big.jpg', size: 50 * 1024 ** 2 + 1 } as File, true)).toThrow('50 MB');
  });

  it('shows every file on open, including the last video and all original downloads', () => {
    const files = Array.from({ length: MAX_ALBUM_FILES - 1 }, (_, i) => ({
      ...image, id: 'photo' + i, name: 'Photo ' + (i + 1) + '.jpg', size: 4 * 1024 ** 2,
    }));
    files.push(movie);
    const html = renderToStaticMarkup(<MediaGallery files={files} />);
    expect(html).not.toContain('Show more');
    expect(html.match(/loading="eager"/g)).toHaveLength(files.length - 1);
    expect(html.match(/aria-label="Preview ([^"]+)"/g)).toEqual(
      files.map(file => 'aria-label="Preview ' + file.name + '"'),
    );
    expect(html).not.toContain('<video');
    expect(html).toContain('Download each original');
    expect(html.match(/download="[^"]+"/g)).toEqual(files.map(file => 'download="' + file.name + '"'));
  });

  it('keeps the upload editor independent from album preview loading', () => {
    const html = renderToStaticMarkup(
      <MediaFileEditor files={[image]} onBusy={vi.fn()} onChange={vi.fn()} />,
    );
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('Remove First light.JPG');
  });
});

describe('original uploads', () => {
  it('requests a signed upload with metadata only and sends the exact File directly to storage', async () => {
    const file = new File([new Uint8Array([0, 1, 255, 3])], image.name);
    const ticket = { file: { ...image, cover: true }, uploadUrl: url };
    const request = vi.fn().mockResolvedValue(Response.json(ticket));
    const send = vi.fn();
    const open = vi.fn();
    const header = vi.fn();
    const progress = vi.fn();
    vi.stubGlobal('fetch', request);
    vi.stubGlobal('XMLHttpRequest', class {
      status = 200;
      upload = { onprogress: vi.fn() };
      onload = vi.fn();
      onloadend = vi.fn();
      open = open;
      setRequestHeader = header;
      send(body: File) {
        send(body);
        this.upload.onprogress({ loaded: body.size });
        this.onload();
        this.onloadend();
      }
    });
    await expect(uploadMediaFile(file, true, new AbortController().signal, progress)).resolves.toEqual(ticket.file);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe('/api/media/files');
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({
      name: image.name, size: 4, mime: image.mime, cover: true,
    });
    expect(open).toHaveBeenCalledWith('PUT', url);
    expect(header).toHaveBeenCalledWith('Content-Type', 'image/jpeg');
    expect(header).toHaveBeenCalledWith('x-upsert', 'false');
    expect(send.mock.calls[0][0]).toBe(file);
    expect(progress).toHaveBeenCalledWith(file.size);
  });

  it('resumes a large original at the server-confirmed offset after a dropped response', async () => {
    const file = new File([new Uint8Array(chunk), 'END'], movie.name);
    const ticket = { file: { ...movie, size: file.size }, uploadUrl: url, tus };
    const progress = vi.fn();
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json(ticket))
      .mockResolvedValueOnce(new Response(null, { status: 201, headers: { Location: '/resumable/upload-id' } }))
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(new Response(null, { headers: { 'Upload-Offset': String(chunk) } }))
      .mockResolvedValueOnce(new Response(null, { status: 204, headers: { 'Upload-Offset': String(file.size) } }));
    vi.stubGlobal('fetch', request);
    await expect(uploadMediaFile(file, false, new AbortController().signal, progress)).resolves.toEqual(ticket.file);
    expect(request.mock.calls.map(call => call[1].method)).toEqual(['POST', 'POST', 'PATCH', 'HEAD', 'PATCH']);
    expect(request.mock.calls[1][1].headers['x-signature']).toBe('signed');
    expect(request.mock.calls[2][1].body.size).toBe(chunk);
    expect(request.mock.calls[4][1].headers['Upload-Offset']).toBe(String(chunk));
    expect(await request.mock.calls[4][1].body.text()).toBe('END');
    expect(progress).toHaveBeenLastCalledWith(file.size);
  });

  it('never forwards an upload signature to another origin and discards the invalid session', async () => {
    const file = new File([new Uint8Array(chunk + 1)], movie.name);
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({ file: movie, uploadUrl: url, tus }))
      .mockResolvedValueOnce(new Response(null, { status: 201, headers: { Location: 'https://other.example.test/file' } }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', request);
    await expect(uploadMediaFile(file, false, new AbortController().signal, vi.fn())).rejects.toThrow(/storage response/);
    expect(request.mock.calls.map(call => call[1].method)).toEqual(['POST', 'POST', 'DELETE']);
    expect(request.mock.calls[2][0]).toBe('/api/media/files');
    expect(JSON.parse(request.mock.calls[2][1].body)).toEqual({ id: movie.id });
  });

  it('cancels an in-flight direct upload and discards the staging record', async () => {
    const controller = new AbortController();
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({ file: image, uploadUrl: url }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', request);
    vi.stubGlobal('XMLHttpRequest', class {
      upload = {};
      onabort = vi.fn();
      open = vi.fn();
      setRequestHeader = vi.fn();
      send() { controller.abort(); }
      abort() { this.onabort(); }
    });
    const file = new File(['1234'], image.name);
    await expect(uploadMediaFile(file, false, controller.signal, vi.fn())).rejects.toMatchObject({ name: 'AbortError' });
    expect(request.mock.calls.map(call => call[1].method)).toEqual(['POST', 'DELETE']);
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ id: image.id });
  });
});

describe('album downloads', () => {
  it('preserves duplicate camera names without unsafe paths or overwriting files', () => {
    expect(downloadNames(['first.JPG', 'FIRST.jpg', 'first.jpg', '../a.jpg', 'NUL.mp4'].map(name => ({ ...image, name }))))
      .toEqual(['first.JPG', 'FIRST (2).jpg', 'first (3).jpg', '_a.jpg', '_NUL.mp4']);
  });

  it('saves unchanged bytes to a zip for smaller albums', async () => {
    vi.useFakeTimers();
    const photo = new Uint8Array([0, 255, 3, 8]);
    const video = new Uint8Array([3, 4, 9]);
    const link = { href: '', download: '', click: vi.fn() };
    vi.stubGlobal('document', { createElement: () => link });
    const blob = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:album');
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(photo)).mockResolvedValueOnce(new Response(video)));
    await downloadAlbum([image, movie], new AbortController().signal, vi.fn());
    expect(link.click).toHaveBeenCalledOnce();
    const zip = blob.mock.calls[0][0] as Blob;
    expect(unzipSync(new Uint8Array(await zip.arrayBuffer()))).toEqual({ [image.name]: photo, [movie.name]: video });
    vi.runOnlyPendingTimers();
    expect(revoke).toHaveBeenCalledWith('blob:album');
  });

  it('aborts a truncated large file instead of committing a partial download', async () => {
    const writer = { write: vi.fn(), close: vi.fn(), abort: vi.fn().mockResolvedValue(undefined) };
    const folder = { getFileHandle: async () => ({ createWritable: () => writer }), removeEntry: vi.fn().mockResolvedValue(undefined) };
    vi.stubGlobal('window', { showDirectoryPicker: async () => ({ getDirectoryHandle: () => folder }) });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('incomplete')));
    await expect(downloadAlbum([{ ...movie, size: ZIP_LIMIT + 1 }], new AbortController().signal, vi.fn()))
      .rejects.toThrow('Incomplete original');
    expect(writer.write).toHaveBeenCalledOnce();
    expect(writer.abort).toHaveBeenCalledOnce();
    expect(writer.close).not.toHaveBeenCalled();
    expect(folder.removeEntry).toHaveBeenCalledWith(movie.name);
  });
});
