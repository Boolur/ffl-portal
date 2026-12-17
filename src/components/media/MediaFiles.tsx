'use client';

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ChevronLeft, ChevronRight, CloudUpload, Download, FileImage, Film, Maximize2,
  Play, RotateCcw, X,
} from 'lucide-react';
import type { MediaFile } from '@/lib/media';
import { canSaveFolder, downloadAlbum, ZIP_LIMIT } from './mediaDownloads';
import {
  discardStagedMediaFile, fileAccept, InvalidMediaFile, MAX_ALBUM_FILES, mediaFileUrl, uploadMediaFile,
} from './mediaUploads';
import './media-files.css';

function sizeLabel(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  const unit = bytes < 1024 ** 2 ? 1 : bytes < 1024 ** 3 ? 2 : 3;
  return Number((bytes / 1024 ** unit).toFixed(1)) + ' ' + ['', 'KB', 'MB', 'GB'][unit];
}

function DownloadLink({ file, full }: { file: MediaFile; full?: boolean }) {
  return (
    <a className="mf-action" href={mediaFileUrl(file.id, true)} download={file.name}
      aria-label={'Download original ' + file.name} title={'Download original ' + file.name}>
      <Download size={17} aria-hidden />{full && 'Download original'}
    </a>
  );
}

function Preview({ file, src, full }: { file: MediaFile; src: string; full?: boolean }) {
  const [failed, setFailed] = useState(false);
  const video = file.mime.startsWith('video/');
  if (failed || (!full && video)) {
    const Icon = video ? Film : FileImage;
    return (
      <span className="mf-fallback">
        <Icon size={full ? 40 : 24} aria-hidden />
        {full ? 'This browser can’t preview this file.' : file.name.split('.').pop()?.toUpperCase()}
      </span>
    );
  }
  if (video) {
    return <video src={src} controls playsInline preload="metadata" aria-label={file.name} onError={() => setFailed(true)} />;
  }
  // Both local object URLs and authenticated original downloads must bypass the image optimizer.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={full ? file.name : ''} loading={full ? 'eager' : 'lazy'} decoding="async"
    referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

type Files = { files: MediaFile[]; previews?: Record<string, string>; editing?: boolean };

function Viewer({ files, index, change, previews, editing }: Files & {
  index: number; change: (index: number | null) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const file = files[index];
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const step = (amount: number) => change((index + amount + files.length) % files.length);
  return (
    <dialog className="mf-viewer" ref={dialog} aria-label="Album preview"
      onCancel={event => { event.preventDefault(); event.stopPropagation(); change(null); }}
      onClick={event => { if (event.target === event.currentTarget) change(null); }}
      onKeyDown={event => {
        if (event.target instanceof HTMLVideoElement || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          event.stopPropagation();
          step(event.key === 'ArrowLeft' ? -1 : 1);
        }
      }}>
      <div className="mf-view-bar">
        <span className="mf-name" title={file.name} aria-live="polite">{file.name}</span>
        <span>{sizeLabel(file.size)}</span>
        <button className="mf-action" type="button" aria-label="Close preview" onClick={() => change(null)}>
          <X size={20} aria-hidden />
        </button>
      </div>
      <div className="mf-stage">
        <Preview key={file.id} file={file} src={previews?.[file.id] || mediaFileUrl(file.id)} full />
      </div>
      <div className="mf-view-bar">
        {files.length > 1 && (
          <div className="mf-step">
            <button className="mf-action" type="button" aria-label="Previous file" onClick={() => step(-1)}>
              <ChevronLeft size={20} aria-hidden />
            </button>
            <span>{index + 1} / {files.length}</span>
            <button className="mf-action" type="button" aria-label="Next file" onClick={() => step(1)}>
              <ChevronRight size={20} aria-hidden />
            </button>
          </div>
        )}
        {!editing && <DownloadLink file={file} full />}
      </div>
    </dialog>
  );
}

function FileGrid({ files, previews, editing, remove, disabled }: Files & {
  remove?: (file: MediaFile) => void; disabled?: boolean;
}) {
  const [index, setIndex] = useState<number | null>(null);
  // Limit initial reads of high-resolution originals, even on browsers with
  // aggressive lazy-image prefetching. The viewer can step through all files.
  const [limit, setLimit] = useState(12);
  const visible = editing ? files : files.slice(0, limit);
  return (
    <>
      <div className="mf-grid">
        {visible.map((file, position) => {
          const Icon = file.mime.startsWith('video/') ? Play : Maximize2;
          return (
            <div key={file.id} className="mf-card">
              <button type="button" className="mf-thumb" aria-label={'Preview ' + file.name}
                onClick={() => setIndex(position)}>
                <Preview file={file} src={previews?.[file.id] || mediaFileUrl(file.id)} />
                <span className="mf-zoom"><Icon size={14} aria-hidden /></span>
              </button>
              <div className="mf-caption">
                <span className="mf-name" title={file.name}>{file.name}<small>{sizeLabel(file.size)}</small></span>
                {remove ? (
                  <button type="button" className="mf-action" disabled={disabled} aria-label={'Remove ' + file.name}
                    title={'Remove ' + file.name} onClick={() => remove(file)}><X size={16} aria-hidden /></button>
                ) : <DownloadLink file={file} />}
              </div>
            </div>
          );
        })}
      </div>
      {visible.length < files.length && (
        <button type="button" className="mf-action" onClick={() => setLimit(count => count + 12)}>
          Show more ({files.length - visible.length} remaining)
        </button>
      )}
      {index !== null && files[index] && (
        <Viewer files={files} previews={previews} index={index} change={setIndex} editing={editing} />
      )}
    </>
  );
}

const subscribeOnce = () => () => {};

export function MediaGallery({ files }: { files: MediaFile[] }) {
  const folderSupported = useSyncExternalStore(subscribeOnce, canSaveFolder, () => false);
  const [progress, setProgress] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  if (!files.length) return null;
  const total = files.reduce((sum, file) => sum + file.size, 0);
  const large = total > ZIP_LIMIT;
  const individualOnly = large && !folderSupported && files.length > 1;
  async function download() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setProgress(0);
    setMessage('');
    try {
      await downloadAlbum(files, controller.signal, setProgress);
      setMessage(large ? 'Originals saved to a new BISU Album folder.' : 'Your ZIP download has started.');
    } catch (error) {
      if (!controller.signal.aborted && !(error instanceof Error && error.name === 'AbortError')) {
        setMessage('Couldn’t save the entire album. You can download each original below.');
      }
    } finally {
      active.current = null;
      setProgress(null);
    }
  }
  return (
    <section className="mf-gallery" aria-label="Album files">
      <div className="mf-header">
        <strong>{files.length === 1 ? '1 file' : files.length + ' files'} · {sizeLabel(total)}</strong>
        {files.length > 1 && !individualOnly && (progress === null ? (
          <button type="button" className="mf-action" onClick={download}>
            <Download size={16} aria-hidden />{large ? 'Save all to folder' : 'Download all'}
          </button>
        ) : (
          <button type="button" className="mf-action" onClick={() => active.current?.abort()}>
            <X size={16} aria-hidden />Cancel ({progress}/{files.length})
          </button>
        ))}
      </div>
      {individualOnly && <small>Download each original below, or use desktop Edge or Chrome to save the entire album to a folder.</small>}
      {message && <small role="status">{message}</small>}
      <FileGrid files={files} />
    </section>
  );
}

type UploadProps = {
  files: MediaFile[];
  onChange: (files: MediaFile[]) => void;
  onBusy: (busy: boolean) => void;
  onPreview?: (url: string) => void;
  cover?: boolean;
  disabled?: boolean;
};

type Failure = { file: File; message: string; retry: boolean };
type Transfer = { name: string; percent: number; current: number; count: number };

export function MediaFileEditor({ files, onChange, onBusy, onPreview, cover = false, disabled }: UploadProps) {
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const local = useRef(new Map<string, string>());
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [transfer, setTransfer] = useState<Transfer | null>(null);
  const [failures, setFailures] = useState<Failure[]>([]);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState('');
  const blocked = disabled || Boolean(transfer);
  const full = !cover && files.length >= MAX_ALBUM_FILES;

  useEffect(() => {
    const urls = local.current;
    return () => {
      active.current?.abort();
      active.current = null;
      urls.forEach(url => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);
  useEffect(() => {
    for (const [id, url] of local.current) {
      if (!files.some(file => file.id === id)) {
        URL.revokeObjectURL(url);
        local.current.delete(id);
      }
    }
  }, [files]);

  async function add(selection: File[], retry?: Failure) {
    if (blocked || active.current || !selection.length) return;
    if (selection.length > (cover ? 1 : MAX_ALBUM_FILES - files.length)) {
      setNotice(cover ? 'Choose one photo.' : 'Albums can have up to 100 files. Select fewer files or remove some first.');
      return;
    }
    if (cover) setFailures([]);
    else if (retry) setFailures(previous => previous.filter(failure => failure !== retry));
    const controller = new AbortController();
    active.current = controller;
    onBusy(true);
    setNotice('');
    let completed = files;
    try {
      for (const [index, file] of selection.entries()) {
        if (controller.signal.aborted) break;
        const progress = (sent: number) => setTransfer({
          name: file.name, current: index + 1, count: selection.length,
          percent: Math.min(100, Math.round(sent * 100 / (file.size || 1))),
        });
        progress(0);
        try {
          const uploaded = await uploadMediaFile(file, cover, controller.signal, progress);
          if (controller.signal.aborted) {
            discardStagedMediaFile(uploaded.id);
            break;
          }
          const url = URL.createObjectURL(file);
          local.current.set(uploaded.id, url);
          setPreviews(Object.fromEntries(local.current));
          completed = cover ? [uploaded] : [...completed, uploaded];
          onChange(completed);
          if (cover) onPreview?.(url);
        } catch (error) {
          if (controller.signal.aborted) break;
          const message = error instanceof Error && !(error instanceof TypeError) ? error.message : 'Upload interrupted. Please retry.';
          setFailures(previous => [...previous, { file, message, retry: !(error instanceof InvalidMediaFile) }]);
        }
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (controller.signal.aborted) setNotice(completed === files ? 'Upload canceled.' : 'Upload canceled. Completed files are still attached.');
        setTransfer(null);
        onBusy(false);
      }
    }
  }

  function remove(file: MediaFile) {
    onChange(files.filter(other => other.id !== file.id));
    if (cover) onPreview?.('');
    setNotice('');
  }

  return (
    <div className={'mf-editor' + (cover ? ' mf-cover' : '')}
      onDragOver={event => { event.preventDefault(); setDragging(!blocked && !full); }}
      onDragLeave={() => setDragging(false)}
      onDrop={event => {
        event.preventDefault();
        setDragging(false);
        void add(Array.from(event.dataTransfer.files));
      }}>
      <input type="file" ref={input} accept={fileAccept(cover)} multiple={!cover} disabled={blocked || full} hidden
        onChange={event => {
          void add(Array.from(event.currentTarget.files || []));
          event.currentTarget.value = '';
        }} />
      <button type="button" className="mf-drop" data-dragging={dragging} disabled={blocked || full} onClick={() => input.current?.click()}>
        <CloudUpload size={21} aria-hidden />
        {cover ? files.length ? 'Replace photo' : 'Upload photo' : full ? 'Album full' : 'Add photos and videos'}
        {!full && <span>or drop {cover ? 'a photo' : 'files'} here</span>}
      </button>
      <span className="me-hint">
        {cover ? 'JPG, PNG, WebP, GIF or AVIF up to 50 MB.' : 'Up to 100 files. Photos up to 50 MB each. MP4, MOV, M4V or WebM videos up to 1 GB each.'}
        {' '}Original quality and metadata are preserved.
      </span>
      {transfer && (
        <div className="mf-transfer">
          <div role="status">
            <span className="mf-name">{transfer.name}</span>
            {transfer.current}/{transfer.count} · {transfer.percent}%
          </div>
          <button type="button" className="mf-action" onClick={() => active.current?.abort()}>Cancel upload</button>
          <progress value={transfer.percent} max="100" aria-label={'Uploading ' + transfer.name} />
        </div>
      )}
      {notice && <span role="status" className="me-hint">{notice}</span>}
      {failures.length > 0 && (
        <div className="mf-failures" role="alert">
          {failures.map((failure, index) => (
            <div key={index}>
              <span><strong>{failure.file.name}</strong> {failure.message}</span>
              {failure.retry && (
                <button className="mf-action" type="button" disabled={blocked || full}
                  onClick={() => add([failure.file], failure)}><RotateCcw size={14} aria-hidden />Retry</button>
              )}
              <button className="mf-action" type="button" aria-label={'Dismiss error for ' + failure.file.name}
                onClick={() => setFailures(previous => previous.filter(item => item !== failure))}><X size={16} aria-hidden /></button>
            </div>
          ))}
        </div>
      )}
      {!!files.length && (
        <>
          {!cover && <strong>{files.length} / {MAX_ALBUM_FILES} files · {sizeLabel(files.reduce((sum, file) => sum + file.size, 0))}</strong>}
          <FileGrid files={files} previews={previews} editing remove={remove} disabled={blocked} />
        </>
      )}
    </div>
  );
}
