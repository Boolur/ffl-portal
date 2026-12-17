'use client';

import React, { useRef, useState } from 'react';
import { Check, Globe2, ImagePlus, Star, Trash2 } from 'lucide-react';
import { safeMediaImage, validateMediaInput, type MediaInput, type MediaItem, type MediaKind } from '@/lib/media';
import { fromPacificInput, toPacificInput } from './dates';
import { Highlights } from './Highlights';
import './media-editor.css';

type EditorProps = {
  item?: MediaItem;
  kind: MediaKind;
  welcome?: boolean;
  onSave: (input: MediaInput) => Promise<void>;
  onCancel: () => void;
};

// Re-encode local photos to remove metadata and keep the upload within the API limit.
async function preparePhoto(file: File, portrait: boolean) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    throw new Error('Choose a JPG, PNG or WebP image.');
  }
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error('This image could not be opened. Try another file.');
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot resize photos. Use an image link instead.');
    for (const limit of portrait ? [640, 480] : [1600, 1200, 900, 640]) {
      const scale = Math.min(1, limit / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const photo = canvas.toDataURL('image/jpeg', 0.85);
      if (photo.length < 450 * 1024 && safeMediaImage(photo)) return photo;
    }
    throw new Error('Choose a smaller image or use an image link.');
  } finally {
    bitmap.close();
  }
}

export function MediaEditor({ item, kind, welcome, onSave, onCancel }: EditorProps) {
  const [preview, setPreview] = useState(welcome && kind === 'announcement' ? item : undefined);
  const [image, setImage] = useState(item?.image ?? '');
  const [processing, setProcessing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const endInput = useRef<HTMLInputElement>(null);
  const isEvent = kind === 'event';
  const isContact = kind === 'contact';
  const isResource = kind === 'resource';
  const busy = saving || processing;
  const uploaded = image.startsWith('data:') || image.startsWith('/');
  const imageLabel = preview ? 'Background Image' : isContact ? 'Profile Photo' : 'Cover Image';

  function updatePreview(field: 'title' | 'category' | 'description' | 'url' | 'image', value: string) {
    if (preview) setPreview(previous => previous && { ...previous, [field]: value.trim() });
  }

  function replaceImage(value: string) {
    setImage(value);
    updatePreview('image', value);
  }

  async function upload(file: File) {
    setError('');
    setProcessing(true);
    try {
      replaceImage(await preparePhoto(file, isContact));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to prepare this photo.');
    } finally {
      setProcessing(false);
    }
  }

  function suggestEnd(start: string) {
    const end = endInput.current;
    const instant = fromPacificInput(start);
    if (!end || !instant || (end.value && end.value > start)) return;
    end.value = toPacificInput(new Date(Date.parse(instant) + 3_600_000).toISOString());
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const button = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const published = button ? button.value === 'publish' : Boolean(item?.published);
    const data = new FormData(event.currentTarget);
    const value = (field: string) => String(data.get(field) ?? '').trim();
    const input: MediaInput = {
      kind, published, image: image.trim(), featured: !preview && data.has('featured'),
      title: value('title'), category: value('category'), description: value('description'),
      location: value('location'), url: value('url'), email: value('email'),
      start: value('start') && fromPacificInput(value('start')),
      end: value('end') && fromPacificInput(value('end')),
    };
    if ((value('start') && !input.start) || (value('end') && !input.end)) {
      setError('This time does not exist in Pacific time. Check the daylight saving change.');
      return;
    }
    const problem = validateMediaInput(input);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave(input);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save. Try again.');
    } finally {
      setSaving(false);
    }
  }

  const relatedLink = (
    <label>{isResource ? 'Resource Link' : isEvent ? 'Meeting Or Event Link (Optional)' : 'Related Link (Optional)'}
      <input name="url" type="url" required={isResource} maxLength={2048} defaultValue={item?.url}
        onChange={event => updatePreview('url', event.target.value)} placeholder="https://" />
    </label>
  );
  const draft = (
    <button type="submit" value="draft" formNoValidate disabled={busy} className="me-secondary">
      {preview ? (item?.published ? 'Hide Panel' : 'Save Hidden') : (item?.published ? 'Unpublish' : 'Save Draft')}
    </button>
  );

  return (
    <form className="media-editor" onSubmit={submit} onInput={() => setError('')} aria-busy={busy}>
      <fieldset className="me-body" disabled={saving}>
        {preview && (
          <div className="me-preview">
            <Highlights items={[preview]} suspended open={() => {}} preview />
          </div>
        )}
        <div className="me-row me-title">
          <label>{preview ? 'Headline' : isContact ? 'Full Name' : 'Title'}
            <input name="title" required maxLength={120} defaultValue={item?.title}
              onChange={event => updatePreview('title', event.target.value)}
              placeholder={preview ? 'Welcome to Announcements' : isContact ? 'First and last name' : isEvent ? 'Event name' : 'Enter a title'} />
          </label>
          <label>{preview ? 'Label (Optional)' : isContact ? 'Job Title' : 'Category'}
            <input name="category" maxLength={60} defaultValue={item?.category}
              onChange={event => updatePreview('category', event.target.value)}
              placeholder={preview ? 'BISU Home Loans' : isContact ? 'PR Specialist' : isEvent ? 'Team social' : isResource ? 'Photo album' : 'Company news'} />
          </label>
        </div>

        {isEvent && (
          <>
            <div className="me-dates">
              <div className="me-row">
                <label>Starts
                  <input name="start" type="datetime-local" required defaultValue={item?.start ? toPacificInput(item.start) : ''}
                    onChange={event => suggestEnd(event.currentTarget.value)} />
                </label>
                <label>Ends
                  <input name="end" type="datetime-local" required ref={endInput} defaultValue={item?.end ? toPacificInput(item.end) : ''} />
                </label>
              </div>
              <span><Globe2 size={13} aria-hidden /> Pacific Time</span>
            </div>
            <label>Location
              <input name="location" maxLength={300} defaultValue={item?.location} placeholder="Venue, address or online" />
            </label>
          </>
        )}

        {isContact ? (
          <label>Email
            <input name="email" type="email" required maxLength={254} defaultValue={item?.email} placeholder="name@bisuhomeloans.com" />
          </label>
        ) : !preview && relatedLink}

        <label>{isContact ? 'How Can You Help?' : kind === 'announcement' ? 'Message' : 'Description'}
          <textarea name="description" rows={3} maxLength={4000} defaultValue={item?.description}
            onChange={event => updatePreview('description', event.target.value)}
            placeholder={isContact ? 'What should people contact you about?' : isEvent ? 'What should attendees know?' : 'Add details for the team'} />
        </label>

        <div className="me-photo" role="group" aria-label={imageLabel}>
          <span>{imageLabel}</span>
          <div className="me-upload">
            {!preview && image && (uploaded || image === item?.image) && safeMediaImage(image) && (
              // Local previews and authenticated cover URLs must be loaded directly by the browser.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={image} alt={imageLabel} referrerPolicy="no-referrer" className={isContact ? 'me-avatar' : ''} />
            )}
            <input type="file" hidden ref={fileInput} accept="image/jpeg,image/png,image/webp" aria-label={imageLabel}
              onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void upload(file);
              }} />
            <button type="button" className="me-upload-btn" disabled={busy} onClick={() => fileInput.current?.click()}>
              <ImagePlus size={17} aria-hidden /> {processing ? 'Resizing…' : image ? 'Replace' : 'Upload Image'}
            </button>
            {!uploaded && (
              <input type="url" aria-label="Image URL" disabled={processing} maxLength={2048} value={image}
                onChange={event => setImage(event.target.value)}
                onBlur={() => {
                  // Do not request a remote image while someone is still typing its URL.
                  if (preview) updatePreview('image', safeMediaImage(image.trim()) ? image : '');
                }}
                placeholder="Or paste an HTTPS image link" />
            )}
            {(uploaded || (preview && image)) && (
              <button type="button" disabled={busy} className="me-remove" onClick={() => replaceImage('')}>
                <Trash2 size={15} aria-hidden /> Remove
              </button>
            )}
          </div>
          {preview && <span className="me-hint">Use a wide image with the subject on the right. Remove it to restore the artwork.</span>}
        </div>
        {preview && relatedLink}
        {!preview && (isEvent || kind === 'announcement') && (
          <label className="me-feature">
            <input type="checkbox" name="featured" defaultChecked={item?.featured} />
            <Star size={16} aria-hidden /> Feature In Highlights
          </label>
        )}
      </fieldset>
      <div className="me-footer">
        {error && <p role="alert">{error}</p>}
        {preview && !error && <div className="me-hint">
          {item?.published ? 'Hide Panel saves your edits and removes this slide from Highlights.'
            : 'Only Media can see this panel until you publish it.'}
        </div>}
        <div className="me-actions">
          <button type="button" disabled={saving} onClick={onCancel}>Cancel</button>
          {!item?.published && draft}
          <button type="submit" value="publish" disabled={busy} className="me-primary">
            <Check size={16} aria-hidden /> {saving ? 'Saving…' : item?.published ? 'Save Changes' : 'Publish'}
          </button>
          {item?.published && draft}
        </div>
      </div>
    </form>
  );
}
