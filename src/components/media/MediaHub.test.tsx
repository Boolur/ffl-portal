import React from 'react';
import { renderToStaticMarkup, renderToReadableStream } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { WELCOME_PANEL_ID, type MediaItem } from '../../lib/media';
import { Details, MediaHub } from './MediaHub';
import { PortalMedia } from './PortalMedia';
import { MediaEditor } from './MediaEditor';

vi.mock('@/lib/media', async () => import('../../lib/media'));
const panel: MediaItem = {
  id: WELCOME_PANEL_ID, kind: 'announcement', title: 'Happy Holidays', category: 'BISU',
  description: 'See you at the party!', published: true, featured: false,
  image: 'https://example.org/snow.jpg', location: '', url: '', email: '', start: '', end: '',
  updatedAt: '2026-12-16T16:00:00.000Z', going: 0, reply: null,
};
const news = { ...panel, title: 'Team News', id: 'news', image: '', featured: true };
const items = [news, panel];
const commit = vi.fn();

describe('Welcome Panel', () => {
  it('lets Media check the actual download links without publishing a draft album', () => {
    const album: MediaItem = { ...panel, id: 'album', kind: 'resource', title: 'Draft album', published: false,
      files: [{ id: 'photo', name: 'test.png', mime: 'image/png', size: 1540600, cover: false },
        { id: 'video', name: 'test.webm', mime: 'video/webm', size: 8200000, cover: false }] };
    const admin = renderToStaticMarkup(<MediaHub editor items={[album]} commit={commit}/>);
    expect(admin).toContain('Preview album Draft album');
    const preview = renderToStaticMarkup(<Details item={album} review busy respond={vi.fn()} />);
    expect(preview).toContain('Download all');
    for (const id of ['photo', 'video']) expect(preview).toContain('/api/media/files?id=' + id + '&amp;download=1');
    const staff = renderToStaticMarkup(<MediaHub items={[album]} commit={commit}/>);
    expect(staff).not.toContain('Draft album');
  });

  it('limits the album list and keeps contact numbers visible and callable', () => {
    const contact = { ...panel, id: 'person', kind: 'contact' as const, phone: '(555) 123-4567', email: 'test@example.org' };
    const resources = [1,2,3,4].map(n => ({ ...panel, id: String(n), kind: 'resource' as const, title: 'Album ' + n }));
    const html = renderToStaticMarkup(<MediaHub items={[contact, ...resources]} commit={commit}/>);
    expect(html).toContain('Media Contacts');
    expect(html).toContain(contact.phone);
    expect(html).toContain('See All');
    expect(html).toContain('Album 3');
    expect(html).not.toContain('Album 4');
    const details = renderToStaticMarkup(<Details item={contact} review={false} busy={false} respond={vi.fn()} />);
    expect(details).toContain('tel:5551234567');
  });

  it('offers direct album uploads, premade thumbnails, phone fields and event targeting', () => {
    const render = (kind: MediaItem['kind']) => renderToStaticMarkup(
      <MediaEditor kind={kind} onCancel={vi.fn()} onSave={commit} />);
    expect(render('resource')).toContain('Album Photos');
    expect(render('contact')).toContain('Phone Number');
    const event = render('event');
    expect(event).toContain('Premade Thumbnails');
    expect(event).toContain('Meeting');
    expect(event).toContain('Outlook invitations');
    expect(event).toContain('Event audience');
  });

  it('shows the panel first, retains featured news and removes the duplicate updates panel', () => {
    const html = renderToStaticMarkup(<MediaHub items={items} commit={commit} />);
    expect(html).toContain('snow.jpg');
    expect(html).toContain('View Message');
    expect(html).toContain('Show Team News');
    expect(html).not.toContain('Company Updates');
    expect(html).toContain('All News');
  });

  it('supports hiding the panel even with no other slides', () => {
    const hidden = { ...panel, published: false };
    for (const data of [[hidden], [hidden, news]]) {
      const html = renderToStaticMarkup(<MediaHub items={data} commit={commit} />);
      expect(html).not.toMatch(/Welcome to Announcements|Happy Holidays|snow.jpg/);
      expect(html).toContain('Event Calendar');
    }
    const html = renderToStaticMarkup(<MediaHub items={[hidden]} editor commit={commit} />);
    expect(html).toContain('Edit Welcome Panel');
    expect(html).toContain('Hidden');
    expect(html).not.toContain('Delete Happy Holidays');
  });

  it('previews the editable background and offers to hide or republish', () => {
    const render = (published: boolean) => renderToStaticMarkup(
      <MediaEditor welcome item={{ ...panel, published }} kind="announcement" onCancel={vi.fn()} onSave={commit} />
    );
    expect(render(true)).toContain('Background Image');
    expect(render(true)).toContain('Hide Panel');
    expect(render(false)).toContain('Save Hidden');
    expect(render(false)).not.toContain('Feature In Highlights');
  });

  it('shows cards and calendar before the first feed arrives', () => {
    const html = renderToStaticMarkup(<PortalMedia />);
    expect(html).toContain('Event Calendar');
    expect(html).toContain('Upcoming Events');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain('No upcoming events');
  });

  it('streams the first real highlight without a browser API request', async () => {
    const stream = await renderToReadableStream(<PortalMedia initialFeed={Promise.resolve({ items })} />);
    await stream.allReady;
    const html = await new Response(stream).text();
    expect(html).toContain('Happy Holidays');
    expect(html).not.toContain('Loading announcements');
  });
});
