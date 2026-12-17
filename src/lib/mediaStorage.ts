import 'server-only';

import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { MediaFile } from './media';
import { prisma } from './prisma';
import { getSupabaseAdmin } from './supabaseAdmin';

const BUCKET = 'bisu-media-originals';
const HOUR = 60 * 60 * 1000;
const IMAGE_LIMIT = 50 * 1024 ** 2;
const VIDEO_LIMIT = 1024 ** 3;
const ALBUM_LIMIT = 100;
const PREFIX_SIZE = 128;
const formats = new Map([
  ['image/jpeg', ['jpg', 'jpeg']], ['image/png', ['png']], ['image/webp', ['webp']],
  ['image/gif', ['gif']], ['image/avif', ['avif']], ['image/heic', ['heic']], ['image/heif', ['heif']],
  ['video/mp4', ['mp4', 'm4v']], ['video/x-m4v', ['m4v']], ['video/quicktime', ['mov']], ['video/webm', ['webm']],
]);

export class MediaFileError extends Error {}
type PreparedFile = MediaFile & { path: string; position: number };

export function isMediaFileId(id: unknown): id is string {
  return typeof id === 'string' && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(id);
}

function metadata(input: unknown): Omit<MediaFile, 'id'> {
  if (!input || typeof input !== 'object') throw new MediaFileError('Choose a photo or video.');
  const { name, mime, size, cover } = input as MediaFile;
  if (typeof name !== 'string' || name.length > 255 || /[\\/:<>"|?*\p{Cc}\p{Cf}\p{Cs}]/u.test(name) ||
      name.lastIndexOf('.') <= 0 || !formats.get(mime)?.includes(extension(name)) || typeof cover !== 'boolean') {
    throw new MediaFileError('Choose a supported photo or video with its original file extension.');
  }
  const video = mime.startsWith('video/');
  if (cover && (video || mime === 'image/heic' || mime === 'image/heif')) {
    throw new MediaFileError('Choose a JPEG, PNG, WebP, GIF or AVIF cover image.');
  }
  if (!Number.isSafeInteger(size) || size <= 0 || size > (video ? VIDEO_LIMIT : IMAGE_LIMIT)) {
    throw new MediaFileError('Choose a nonempty photo up to 50 MB or video up to 1 GB.');
  }
  return { name, mime, size, cover };
}

function extension(name: string) {
  return name.slice(name.lastIndexOf('.') + 1).toLowerCase();
}

// Only the server constructs storage keys. Never use an email, a provided
// filename or a client-supplied path in an upload, download or removal.
function storagePath(editorId: string, file: MediaFile) {
  const owner = createHash('sha256').update(editorId).digest('hex');
  return owner + '/' + file.id + '.' + extension(file.name);
}

async function privateBucket(create = false) {
  const storage = getSupabaseAdmin().storage;
  let result = await storage.getBucket(BUCKET);
  const error = result.error;
  if (create && error && (error.status === 404 || Number(error.statusCode) === 404 || error.statusCode === 'NoSuchBucket')) {
    await storage.createBucket(BUCKET, { public: false, allowedMimeTypes: [...formats.keys()] });
    // Multiple editors can race the initial create. Check the actual bucket.
    result = await storage.getBucket(BUCKET);
  }
  if (result.error || result.data.public !== false) throw new Error('Private media storage unavailable.');
  return storage.from(BUCKET);
}

type Bucket = Awaited<ReturnType<typeof privateBucket>>;

// A signed upload can outlive a closed editor. Clean up only after the draft
// window (24 hours), signed token (2 hours) AND any late-started TUS session
// (24 hours) have elapsed. Keep rows for retry if object removal fails.
async function clearExpiredUploads(bucket: Bucket) {
  const expired = await prisma.mediaUpload.findMany({
    where: { createdAt: { lt: new Date(Date.now() - 27 * HOUR) } },
    orderBy: { createdAt: 'asc' }, take: 100, select: { id: true, path: true },
  });
  if (!expired.length) return;
  const { error } = await bucket.remove(expired.map(file => file.path));
  if (!error) await prisma.mediaUpload.deleteMany({ where: { id: { in: expired.map(file => file.id) } } });
}

export async function startMediaUpload(input: unknown, editorId: string) {
  const file = { ...metadata(input), id: randomUUID() };
  const path = storagePath(editorId, file);
  const bucket = await privateBucket(true);
  await clearExpiredUploads(bucket);
  const { data, error } = await bucket.createSignedUploadUrl(path, { upsert: false });
  if (error) throw error;
  await prisma.mediaUpload.create({ data: { ...file, path, editorId } });
  const { hostname } = new URL(data.signedUrl);
  const project = /^([a-z0-9-]+)(?:\.storage)?\.supabase\.co$/.exec(hostname)?.[1];
  const tus = project ? {
    bucket: BUCKET, path,
    endpoint: 'https://' + project + '.storage.supabase.co/storage/v1/upload/resumable/sign',
  } : undefined;
  return { file, uploadUrl: data.signedUrl, tus };
}

export async function cancelMediaUpload(id: string, editorId: string) {
  const result = await prisma.mediaUpload.updateMany({
    where: { id, editorId, cancelled: false }, data: { cancelled: true },
  });
  return result.count > 0;
}

function matchesSignature(prefix: Buffer, mime: string) {
  if (prefix.length < 12) return false;
  const text = prefix.toString('latin1');
  switch (mime) {
    case 'image/jpeg': return text.startsWith('\xff\xd8\xff');
    case 'image/png': return text.startsWith('\x89PNG\r\n\x1a\n');
    case 'image/gif': return /^GIF8[79]a/.test(text);
    case 'image/webp': return text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP';
    case 'video/webm': return text.startsWith('\x1a\x45\xdf\xa3') && text.includes('\x42\x82\x84webm');
  }
  // ISO Base Media formats share an ftyp box. Check the brand list inside
  // that box, skipping the minor version. A random string elsewhere is not a brand.
  const length = prefix.readUInt32BE();
  if (text.slice(4, 8) !== 'ftyp' || length < 16 || length % 4 !== 0) return false;
  const brands = [text.slice(8, 12)];
  for (let i = 16; i + 4 <= Math.min(length, prefix.length); i += 4) brands.push(text.slice(i, i + 4));
  const has = (...allowed: string[]) => brands.some(brand => allowed.includes(brand));
  if (has('avif', 'avis')) return mime === 'image/avif';
  if (has('heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1')) return mime === 'image/heic' || mime === 'image/heif';
  if (has('qt  ')) return mime === 'video/quicktime';
  return (mime === 'video/mp4' || mime === 'video/x-m4v') &&
    (has('isom', 'mp41', 'mp42', 'avc1', 'M4V ', 'M4VH', 'M4VP', 'dash') || brands.some(b => /^iso\d$/.test(b)));
}

// Confirm the stored MIME and total length, then inspect only a tiny prefix,
// even when a storage gateway ignores Range on a large video.
async function verifyOriginal(url: string, file: MediaFile) {
  const length = Math.min(PREFIX_SIZE, file.size);
  const response = await fetch(url, {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { Range: 'bytes=0-' + (length - 1), 'Accept-Encoding': 'identity' },
  });
  const reader = response.body?.getReader();
  try {
    const sizeMatches = response.status === 206
      ? response.headers.get('content-range') === 'bytes 0-' + (length - 1) + '/' + file.size
      : response.status === 200 && Number(response.headers.get('content-length')) === file.size;
    const encoding = response.headers.get('content-encoding');
    if (reader && sizeMatches && (!encoding || encoding === 'identity') &&
        response.headers.get('content-type')?.split(';')[0].trim() === file.mime) {
      const prefix = Buffer.alloc(length);
      let offset = 0;
      while (offset < length) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value.subarray(0, length - offset);
        prefix.set(chunk, offset);
        offset += chunk.length;
      }
      if (offset === length && matchesSignature(prefix, file.mime)) return;
    }
    throw new MediaFileError('Could not verify ' + file.name + '. Check the file and upload it again.');
  } finally {
    await reader?.cancel();
  }
}

async function verifyUploads(files: PreparedFile[]) {
  if (!files.length) return;
  const bucket = await privateBucket();
  const { data, error } = await bucket.createSignedUrls(files.map(file => file.path), 120);
  if (error) throw error;
  const urls = new Map(data.filter(row => !row.error).map(row => [row.path, row.signedUrl]));
  // Bound simultaneous connections without serializing an entire album.
  for (let offset = 0; offset < files.length; offset += 8) {
    await Promise.all(files.slice(offset, offset + 8).map(file => {
      const url = urls.get(file.path);
      if (!url) throw new MediaFileError('Upload missing for ' + file.name + '. Please upload it again.');
      return verifyOriginal(url, file);
    }));
  }
}

function activeDrafts(editorId: string, ids: string[]) {
  return { editorId, id: { in: ids }, cancelled: false, createdAt: { gte: new Date(Date.now() - 24 * HOUR) } };
}

// Perform remote I/O before taking database locks. Only immutable server
// records supply paths and file metadata for the final write.
export async function prepareMediaFiles(files: MediaFile[], editorId: string, postId?: string): Promise<PreparedFile[]> {
  if (!Array.isArray(files) || files.length > ALBUM_LIMIT + 1) throw new MediaFileError('Add up to 100 album files and one cover.');
  if (!files.length) return [];
  const ids = files.map(file => {
    if (!isMediaFileId(file?.id)) throw new MediaFileError('Choose a valid file.');
    metadata(file);
    return file.id;
  });
  const covers = files.filter(file => file.cover).length;
  if (covers > 1 || files.length - covers > ALBUM_LIMIT || new Set(ids).size !== files.length) {
    throw new MediaFileError('Add up to 100 distinct album files and one cover.');
  }
  const [retained, drafts] = await Promise.all([
    postId ? prisma.mediaAsset.findMany({ where: { postId, id: { in: ids } } }) : [],
    prisma.mediaUpload.findMany({ where: activeDrafts(editorId, ids) }),
  ]);
  const stored = new Map([...retained, ...drafts].map(row => [row.id, row]));
  const fresh: PreparedFile[] = [];
  const prepared = files.map((file, position) => {
    const row = stored.get(file.id);
    if (!row || row.name !== file.name || row.mime !== file.mime || row.size !== file.size || row.cover !== file.cover) {
      throw new MediaFileError('A file is missing or has changed. Please select it again.');
    }
    const { id, name, mime, size, cover, path } = row;
    const result = { id, name, mime, size, cover, path, position };
    if ('editorId' in row) {
      if (path !== storagePath(editorId, file)) throw new MediaFileError('Choose a valid upload.');
      fresh.push(result);
    }
    return result;
  });
  await verifyUploads(fresh);
  return prepared;
}

// Call inside the parent post transaction BEFORE replacing any assets.
// Exactly one save or cancellation can win. A rollback restores every draft.
export async function claimMediaFiles(tx: Prisma.TransactionClient, files: PreparedFile[], editorId: string, postId?: string) {
  if (!files.length) return;
  const ids = files.map(file => file.id);
  const existing = postId ? await tx.mediaAsset.findMany({
    where: { postId, id: { in: ids } }, select: { id: true },
  }) : [];
  const retained = new Set(existing.map(row => row.id));
  const fresh = ids.filter(id => !retained.has(id));
  if (!fresh.length) return;
  const result = await tx.mediaUpload.deleteMany({ where: activeDrafts(editorId, fresh) });
  if (result.count !== fresh.length) throw new MediaFileError('An upload expired or was already used. Refresh before saving.');
}

export async function removeMediaFiles(paths: string[]) {
  if (!paths.length) return;
  const bucket = await privateBucket();
  const { error } = await bucket.remove(paths);
  if (error) throw error;
}

export async function signMediaFile(file: { path: string; name: string }, download: boolean) {
  const bucket = await privateBucket();
  const { data, error } = await bucket.createSignedUrl(file.path, 300);
  if (error) throw error;
  const url = new URL(data.signedUrl);
  if (download) url.searchParams.set('download', file.name);
  return url;
}
