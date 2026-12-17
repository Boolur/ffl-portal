'use client';

import React, { useCallback, useRef, useState } from 'react';
import { Check, Globe2, Star, Trash2 } from 'lucide-react';
import { MediaPresetPicker } from './MediaPresets';
import { MediaAudiencePicker } from './MediaAudiencePicker';
import { MediaFileEditor } from './MediaFiles';
import { useDiscardUnsavedFiles } from './mediaUploads';
import { eventTypes, type MediaAudience, type MediaEventType, type MediaFile, safeMediaImage, validateMediaInput, type MediaInput, type MediaItem, type MediaKind } from '@/lib/media';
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

export function MediaEditor({ item, kind, welcome, onSave, onCancel }: EditorProps) {
  const [preview, setPreview] = useState(welcome && kind === 'announcement' ? item : undefined);
  const [image, setImage] = useState(item?.image.startsWith('/api/media/files?') ? '' : item?.image ?? '');
  const [files, setFiles] = useState<MediaFile[]>(item?.files ?? []);
  const [covers, setCovers] = useState<MediaFile[]>(item?.coverFile ? [item.coverFile] : []);
  const [preset, setPreset] = useState(item?.preset || '');
  const [coverBusy, setCoverBusy] = useState(false);
  const [albumBusy, setAlbumBusy] = useState(false);
  const [branchBusy, setBranchBusy] = useState(false);
  const processing = coverBusy || albumBusy;
  const saved = useDiscardUnsavedFiles([...(item?.files ?? []), ...(item?.coverFile ? [item.coverFile] : [])], [...files, ...covers]);
  const [eventType, setEventType] = useState<MediaEventType>(item?.eventType || 'event');
  const [notify, setNotify] = useState(!!item?.inviteOnPublish && item?.eventType !== 'meeting');
  const invite = eventType === 'meeting' || notify;
  const [audience, setAudience] = useState<MediaAudience>(item?.audience ?? { roles: [], teams: [], branches: [], people: [] });
  const [recipients, setRecipients] = useState<{ ids: string[]; emailIds: string[] }>({ ids: [], emailIds: [] });
  const onRecipients = useCallback((ids: string[], emailIds: string[]) => setRecipients({ ids, emailIds }), []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const endInput = useRef<HTMLInputElement>(null);
  const isEvent = kind === 'event';
  const isContact = kind === 'contact';
  const isResource = kind === 'resource';
  const busy = saving || processing || branchBusy;
  const uploaded = image.startsWith('data:') || image.startsWith('/');
  const imageLabel = preview ? 'Background Image' : isContact ? 'Profile Photo' : 'Cover Image';

  function updatePreview(field: 'title' | 'category' | 'description' | 'url' | 'image', value: string) {
    if (preview) setPreview(previous => previous && { ...previous, [field]: value.trim() });
  }

  function replaceImage(value: string) {
    setImage(value);
    updatePreview('image', value);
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
      kind, published, image: image.trim(), phone: value('phone'), preset, files, coverFile: covers[0] ?? null,
      ...(isEvent && { eventType, audience, recipientIds: recipients.ids, emailIds: recipients.emailIds, inviteOnPublish: invite }),
      featured: !preview && data.has('featured'),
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
    if (isEvent && published && invite && !recipients.emailIds.length) {
      setError('Choose at least one eligible email recipient.');
      return;
    }
    if (isEvent && ((published && invite) || item?.inviteStatus || (item?.published && item.inviteOnPublish))) {
      const action = published && invite
        ? 'Send new or updated Outlook invitations for “' + input.title + '” to up to ' + recipients.emailIds.length + ' people?'
        : published ? 'Update existing Outlook invitations for this event?' : 'Unpublish and cancel existing Outlook invitations?';
      if (!window.confirm(action + ' Removed invitees will receive cancellations.')) return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave(input);
      saved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save. Try again.');
    } finally {
      setSaving(false);
    }
  }

  const relatedLink = (
    <label>{isResource ? 'Shared Link (Optional)' : isEvent ? 'Meeting Or Event Link (Optional)' : 'Related Link (Optional)'}
      <input name="url" type="url" maxLength={2048} defaultValue={item?.url}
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
            <Highlights items={[{ ...preview, preset }]} suspended open={() => {}} preview />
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
            <label>Event Type
              <select value={eventType} onChange={e => setEventType(e.target.value as MediaEventType)}>
                {eventTypes.map(type => <option key={type} value={type}>{type[0].toUpperCase() + type.slice(1)}</option>)}
              </select>
            </label>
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

        {isResource && <div className="me-photo">
          <span>Album Photos &amp; Videos</span>
          <MediaFileEditor files={files} onChange={setFiles} onBusy={setAlbumBusy} disabled={saving} />
        </div>}

        {isContact ? (
          <div className="me-row">
            <label>Email
              <input name="email" type="email" required maxLength={254} defaultValue={item?.email} placeholder="name@bisuhomeloans.com" />
            </label>
            <label>Phone Number (Optional)
              <input name="phone" type="tel" maxLength={40} defaultValue={item?.phone} placeholder="(555) 123-4567" />
            </label>
          </div>
        ) : !preview && relatedLink}

        <label>{isContact ? 'How Can You Help?' : kind === 'announcement' ? 'Message' : 'Description'}
          <textarea name="description" rows={3} maxLength={4000} defaultValue={item?.description}
            onChange={event => updatePreview('description', event.target.value)}
            placeholder={isContact ? 'What should people contact you about?' : isEvent ? 'What should attendees know?' : 'Add details for the team'} />
        </label>

        {!isContact && <fieldset disabled={coverBusy} className="me-presets">
          <MediaPresetPicker value={preset} onChange={value => {
            setPreset(value);
            if (value) { setCovers([]); replaceImage(''); }
          }} />
        </fieldset>}
        <div className="me-photo" role="group" aria-label={imageLabel}>
          <span>{imageLabel}</span>
          <MediaFileEditor files={covers} cover onBusy={setCoverBusy} disabled={saving}
            onChange={next => { setCovers(next); setImage(''); if (next.length) setPreset(''); }}
            onPreview={url => updatePreview('image', url)} />
          {!covers.length && <div className="me-upload">
            {!preview && image && (uploaded || image === item?.image) && safeMediaImage(image) && (
              // Local previews and authenticated cover URLs must be loaded directly by the browser.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={image} alt={imageLabel} referrerPolicy="no-referrer" className={isContact ? 'me-avatar' : ''} />
            )}
            {!uploaded && (
              <input type="url" aria-label="Image URL" disabled={processing} maxLength={2048} value={image}
                onChange={event => { setImage(event.target.value); if (event.target.value) setPreset(''); }}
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
          </div>}
          {preview && <span className="me-hint">Use a wide image with the subject on the right. Remove it to restore the artwork.</span>}
        </div>
        {preview && relatedLink}
        {isEvent && <>
          <MediaAudiencePicker value={audience} onChange={setAudience} onRecipients={onRecipients} onBusy={setBranchBusy} />
          <div>
            <label className="me-feature">
              <input type="checkbox" checked={invite} disabled={eventType === 'meeting'} onChange={e => setNotify(e.target.checked)} />
              Send Outlook invitations with RSVP links on publish
            </label>
            <p className="me-hint">{eventType === 'meeting' ? 'Meetings require recipients and send invitations automatically.' :
              'Choosing Going also requests an Outlook invite.'} Email preferences apply.</p>
          </div>
        </>}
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
            <Check size={16} aria-hidden /> {saving ? 'Saving…' : isEvent && invite ?
              (item?.published ? 'Save & Update Invites' : 'Publish & Invite ' + recipients.emailIds.length) :
              item?.published ? 'Save Changes' : 'Publish'}
          </button>
          {item?.published && draft}
        </div>
      </div>
    </form>
  );
}
