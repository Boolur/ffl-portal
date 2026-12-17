import { useEffect, useRef } from 'react';
import type { MediaFile } from '@/lib/media';

const MiB = 1024 * 1024;
const CHUNK = 6 * MiB;
export const MAX_ALBUM_FILES = 100;
export class InvalidMediaFile extends Error {}
const types: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  gif: 'image/gif', avif: 'image/avif', heic: 'image/heic', heif: 'image/heif',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', m4v: 'video/x-m4v',
};

export function fileAccept(cover: boolean) {
  const extensions = Object.keys(types).filter(ext => !cover || /^(jpg|jpeg|png|webp|gif|avif)$/.test(ext));
  return [...extensions.map(ext => '.' + ext), ...new Set(extensions.map(ext => types[ext]))].join(',');
}

export function describeUpload(file: File, cover: boolean) {
  const ext = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase();
  const mime = ext === 'm4v' && file.type === 'video/mp4' ? file.type : types[ext];
  if (file.name.lastIndexOf('.') <= 0 || !Object.hasOwn(types, ext) ||
      (cover && (!mime.startsWith('image/') || /^hei[cf]$/.test(ext)))) {
    throw new InvalidMediaFile(cover ? 'Choose a JPEG, PNG, WebP, GIF or AVIF cover.' : 'Choose a supported photo or video format.');
  }
  if (file.type && file.type !== 'application/octet-stream' && !file.type.startsWith(mime.split('/')[0] + '/')) {
    throw new InvalidMediaFile('Check the original file extension.');
  }
  if (!file.size) throw new InvalidMediaFile('This file is empty.');
  const video = mime.startsWith('video/');
  if (file.size > (video ? 1024 : 50) * MiB) {
    throw new InvalidMediaFile(video ? 'Videos can be up to 1 GB.' : 'Photos can be up to 50 MB.');
  }
  return { name: file.name, size: file.size, mime, cover };
}

export function mediaFileUrl(id: string, download = false) {
  return '/api/media/files?id=' + encodeURIComponent(id) + (download ? '&download=1' : '');
}

export function discardStagedMediaFile(id: string) {
  void fetch('/api/media/files', {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id }), keepalive: true,
  }).catch(() => { /* An interrupted cleanup should not block the editor. */ });
}

// Never delete a previously saved original. The server also checks ownership
// and refuses to remove any object attached to a post.
export function useDiscardUnsavedFiles(initial: MediaFile[], current: MediaFile[]) {
  const saved = useRef(new Set(initial.map(file => file.id)));
  const staged = useRef(new Set<string>());
  useEffect(() => {
    const next = new Set(current.map(file => file.id).filter(id => !saved.current.has(id)));
    for (const id of staged.current) if (!next.has(id)) discardStagedMediaFile(id);
    staged.current = next;
  }, [current]);
  useEffect(() => {
    const batch = staged;
    return () => {
      for (const id of batch.current) discardStagedMediaFile(id);
      batch.current.clear();
    };
  }, []);
  return () => {
    for (const id of staged.current) saved.current.add(id);
    staged.current.clear();
  };
}

type Ticket = {
  file: MediaFile;
  uploadUrl: string;
  tus?: { bucket: string; path: string; endpoint: string };
};
type Progress = (sent: number) => void;

function withTimeout(signal: AbortSignal, ms: number) {
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : signal;
}

function uploadError(status: number) {
  if (status === 413) return Error('The storage service rejected this file size.');
  if (status === 402 || status === 507) return Error('Media storage has reached its limit.');
  return Error('Upload interrupted. Check your connection and retry.');
}

// Send the original File, including its metadata, without canvas conversion.
function putFile(ticket: Ticket, file: File, signal: AbortSignal, progress: Progress) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const stop = () => xhr.abort();
    xhr.open('PUT', ticket.uploadUrl);
    xhr.setRequestHeader('Content-Type', ticket.file.mime);
    xhr.setRequestHeader('x-upsert', 'false');
    xhr.timeout = 30 * 60 * 1000;
    xhr.upload.onprogress = e => progress(e.loaded);
    xhr.onload = () => xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(uploadError(xhr.status));
    xhr.onerror = xhr.ontimeout = () => reject(uploadError(xhr.status));
    xhr.onabort = () => reject(new DOMException('Canceled', 'AbortError'));
    xhr.onloadend = () => signal.removeEventListener('abort', stop);
    signal.throwIfAborted();
    signal.addEventListener('abort', stop, { once: true });
    xhr.send(file);
  });
}

// Supabase's signed TUS endpoint accepts six-MiB chunks and permits HEAD to
// recover the committed offset after an interrupted request.
async function uploadChunks(ticket: Ticket, file: File, signal: AbortSignal, progress: Progress) {
  const tus = ticket.tus!;
  const token = new URL(ticket.uploadUrl).searchParams.get('token');
  if (!token) throw Error('The upload link expired. Retry this file.');
  const headers = { 'Tus-Resumable': '1.0.0', 'x-signature': token, 'x-upsert': 'false' };
  const metadata = Object.entries({
    bucketName: tus.bucket, objectName: tus.path, contentType: ticket.file.mime, cacheControl: '0',
  }).map(([key, value]) => key + ' ' + btoa(value)).join(',');
  const request = (url: string, init: RequestInit) => fetch(url, {
    ...init, signal: withTimeout(signal, 180000),
    credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
  });
  const start = await request(tus.endpoint, {
    method: 'POST', headers: { ...headers, 'Upload-Length': String(file.size), 'Upload-Metadata': metadata },
  });
  // A gateway may support signed PUT but not signed resumable sessions.
  // Fall back only before any of the file has been transmitted.
  if ([404, 405, 501].includes(start.status)) return putFile(ticket, file, signal, progress);
  const location = start.headers.get('Location');
  if (!start.ok || !location) throw uploadError(start.status);
  const upload = new URL(location, tus.endpoint);
  if (upload.origin !== new URL(tus.endpoint).origin) throw Error('Unexpected storage response.');
  let offset = 0;
  let retries = 0;
  while (offset < file.size) {
    signal.throwIfAborted();
    const end = Math.min(offset + CHUNK, file.size);
    const result = await request(upload.href, {
      method: 'PATCH', headers: { ...headers, 'Upload-Offset': String(offset), 'Content-Type': 'application/offset+octet-stream' },
      body: file.slice(offset, end),
    }).catch(() => null);
    if (result?.ok && Number(result.headers.get('Upload-Offset')) === end) {
      offset = end;
      retries = 0;
    } else {
      signal.throwIfAborted();
      if (++retries > 3 || (result && [400, 401, 403, 404, 413].includes(result.status))) throw uploadError(result?.status ?? 0);
      await new Promise<void>(resolve => setTimeout(resolve, 700 * retries));
      const head = await request(upload.href, { method: 'HEAD', headers });
      const committed = Number(head.headers.get('Upload-Offset') ?? -1);
      if (!head.ok || !Number.isSafeInteger(committed) || committed < offset || committed > end) throw uploadError(head.status);
      offset = committed;
    }
    progress(offset);
  }
}

export async function uploadMediaFile(file: File, cover: boolean, signal: AbortSignal, progress: Progress) {
  const input = describeUpload(file, cover);
  const response = await fetch('/api/media/files', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    signal: withTimeout(signal, 30000),
  });
  const ticket: (Ticket & {error?: string}) | null = await response.json().catch(() => null);
  if (!response.ok || !ticket?.file?.id || !ticket.uploadUrl) {
    const reason = ticket?.error || 'Unable to start this upload. Retry the file.';
    if (response.status === 400) throw new InvalidMediaFile(reason);
    throw Error(reason);
  }
  try {
    if (ticket.tus && file.size > CHUNK) await uploadChunks(ticket, file, signal, progress);
    else await putFile(ticket, file, signal, progress);
    signal.throwIfAborted();
    return ticket.file;
  } catch (error) {
    discardStagedMediaFile(ticket.file.id);
    throw error;
  }
}
