import type { MediaFile } from '@/lib/media';
import { mediaFileUrl } from './mediaUploads';

// Keep in-memory archives small. Larger albums stream one original at a time
// into a fresh folder on browsers with File System Access.
export const ZIP_LIMIT = 64 * 1024 * 1024;

type FolderPicker = (options: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
type FolderWindow = Window & { showDirectoryPicker?: FolderPicker };

export function canSaveFolder() {
  return typeof window !== 'undefined' && typeof (window as FolderWindow).showDirectoryPicker === 'function';
}

// A mixture of cameras can give different files the same name. Sanitize paths
// and preserve every original, including on case-insensitive filesystems.
export function downloadNames(files: MediaFile[]) {
  const used = new Set<string>();
  return files.map(file => {
    const name = file.name.normalize().replace(/[<>:"/\\|?*]|\p{Cc}/gu, '_').replace(/^[. ]+|[. ]+$/g, '') || 'media';
    const dot = name.lastIndexOf('.');
    const stem = dot < 0 ? name : name.slice(0, dot);
    const extension = dot < 0 ? '' : name.slice(dot);
    const prefix = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(stem) ? '_' : '';
    let unique = prefix + name;
    for (let n = 2; used.has(unique.toLowerCase()); n++) unique = prefix + stem + ' (' + n + ')' + extension;
    used.add(unique.toLowerCase());
    return unique;
  });
}

async function saveOriginal(file: MediaFile, signal: AbortSignal, destination?: FileSystemFileHandle) {
  const response = await fetch(mediaFileUrl(file.id, true), {
    signal, credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer',
  });
  if (!response.ok || !response.body) throw Error('Original unavailable');
  const writer = await destination?.createWritable();
  const data = writer ? undefined : new Uint8Array(file.size);
  const reader = response.body.getReader();
  let sent = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      signal.throwIfAborted();
      if (sent + value.byteLength > file.size) throw Error('Unexpected file size');
      if (writer) await writer.write(value);
      else data!.set(value, sent);
      sent += value.byteLength;
    }
    if (sent !== file.size) throw Error('Incomplete original');
    await writer?.close();
    return data;
  } catch (error) {
    await reader.cancel().catch(() => {});
    await writer?.abort().catch(() => {});
    throw error;
  }
}

export async function downloadAlbum(files: MediaFile[], signal: AbortSignal, completed: (count: number) => void) {
  let folder: FileSystemDirectoryHandle | undefined;
  if (files.reduce((sum, file) => sum + file.size, 0) > ZIP_LIMIT) {
    const picker = window as FolderWindow;
    if (!picker.showDirectoryPicker) throw Error('Folder downloads unavailable');
    const parent = await picker.showDirectoryPicker({ mode: 'readwrite' });
    signal.throwIfAborted();
    folder = await parent.getDirectoryHandle('BISU Album ' + crypto.randomUUID(), { create: true });
  }
  const names = downloadNames(files);
  const entries: Record<string, Uint8Array> = Object.create(null);
  for (const [index, file] of files.entries()) {
    signal.throwIfAborted();
    const name = names[index];
    const destination = await folder?.getFileHandle(name, { create: true });
    try {
      const bytes = await saveOriginal(file, signal, destination);
      if (bytes) entries[name] = bytes;
      completed(index + 1);
    } catch (error) {
      if (folder) await folder.removeEntry(name).catch(() => {});
      throw error;
    }
  }
  if (folder) return;
  const { zipSync } = await import('fflate');
  signal.throwIfAborted();
  const archive = zipSync(entries, { level: 0 });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([archive], { type: 'application/zip' }));
  link.download = 'BISU Album.zip';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
