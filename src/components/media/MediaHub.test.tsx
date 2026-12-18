import React from 'react';
import { renderToStaticMarkup, renderToReadableStream } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { WELCOME_PANEL_ID, type MediaItem } from '../../lib/media';
import { Details, MediaHub } from './MediaHub';
import { PortalMedia } from './PortalMedia';
import { MediaEditor } from './MediaEditor';
import { TeamsConnection } from './TeamsConnection';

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
    expect(html.match(/bm-resource-thumb/g)).toHaveLength(3);
    const album = renderToStaticMarkup(<Details item={resources[0]} review={false} busy={false} respond={vi.fn()} />);
    expect(album).not.toContain('bm-resource-thumb');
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
    expect(event).toContain('BISU Assets');
    expect(event).not.toContain('value="meeting"');
    expect(event).toContain('Outlook invitations');
    expect(event).toContain('Event audience');
    expect(event).not.toContain('/api/media/teams');
  });

  it('uses a shorter Teams form for both new and existing meetings', () => {
    const url = 'https://teams.microsoft.com/meet/123456789?p=sample';
    const existing = { ...panel, kind: 'event' as const, eventType: 'meeting' as const, url };
    for (const item of [undefined, { ...existing, url: '', published: false }, existing]) {
      const html = renderToStaticMarkup(<MediaEditor kind="event" meeting={!item} item={item} onCancel={vi.fn()} onSave={commit} />);
      expect(html).toContain('Meeting title');
      if (item?.url) {
        expect(html).toContain('Microsoft Teams join link');
        expect(html).toContain(url);
        expect(html).not.toContain('/api/media/teams');
      } else {
        expect(html).not.toContain('name="url"');
        expect(html).toContain('Use an existing Teams link');
        expect(html).toContain('action="/api/media/teams"');
        expect(html).toContain('method="post"');
        expect(html).toContain('target="_blank"');
        expect(html).toContain('Save Draft');
        expect(html.indexOf('</form>')).toBeLessThan(html.indexOf('class="media-editor"'));
      }
      expect(html).toContain('Agenda (optional)');
      expect(html).toContain('Invitees');
      expect(html).toContain('Outlook invitations');
      expect(html).toContain(item?.published ? 'Save &amp; Update Invites' : 'Publish &amp; Invite');
      expect(html).not.toMatch(/Event Type|Location|Category|Cover Image|Feature In Highlights|Premade Thumbnails|type="checkbox"/);
    }
  });

  it('offers one-time Teams sign-in only to authorized editors and explains link creation', () => {
    const setup = { organizer: 'host@example.org', configured: true, connected: false, canConnect: true };
    const render = (status: typeof setup | null, manual = false) => renderToStaticMarkup(
      <TeamsConnection status={status} formId="connect" existing={false} manual={manual} onManual={vi.fn()} />);
    const admin = render(setup);
    expect(admin).toContain('Connect Microsoft Teams');
    expect(admin).toContain('form="connect"');
    expect(admin).toContain(setup.organizer);
    for (const status of [{ ...setup, canConnect: false }, { ...setup, configured: false }, null]) {
      expect(render(status)).not.toContain('Connect Microsoft Teams');
      expect(render(status)).toContain('Use an existing Teams link');
    }
    const connected = render({ ...setup, connected: true });
    expect(connected).toContain('Publishing creates a Teams link');
    expect(connected).toContain(setup.organizer);
    expect(connected).not.toContain('Connect Microsoft Teams');
    expect(render(setup, true)).toContain('Back to automatic links');
  });

  it('splits meetings from events and keeps both on the calendar and personal schedule', () => {
    const call: MediaItem = { ...panel, id: 'sync', kind: 'event', eventType: 'meeting', title: 'Staff sync',
      start: '2026-12-18T17:00:00Z', end: '2026-12-18T18:00:00Z', image: '', reply: 'going',
      url: 'https://teams.microsoft.com/meet/123456789?p=sample' };
    const event: MediaItem = { ...call, id: 'training', title: 'Teams training', eventType: 'training', reply: 'maybe' };
    const data = [call, event, { ...call, id: 'draft', title: 'Hidden draft', published: false }];
    const render = (editor: boolean) => renderToStaticMarkup(
      <MediaHub items={data} editor={editor} reviewDate="2026-12-17T17:00:00Z" commit={commit} />);
    const editor = render(true);
    expect(editor).toContain('>Meetings</button>');
    expect(editor).toContain('>Events</button>');
    expect(editor).toContain('>Meeting</span>');
    expect(editor).toContain('Hidden draft');
    const html = render(false);
    expect(html).not.toContain('Hidden draft');
    expect(html).toContain('Staff sync, Teams training');
    expect(html).toContain('My Schedule (2)');
    const [meetings, events] = html.split('Upcoming Meetings</h3>')[1].split('Upcoming Events</h3>');
    expect(meetings).toContain('Join Teams for Staff sync');
    expect(meetings).not.toContain('Teams training');
    expect(events).toContain('Teams training');
    expect(events).not.toContain('Staff sync');
    const details = (url: string) => renderToStaticMarkup(
      <Details item={{ ...call, url }} review={false} busy={false} respond={vi.fn()} />);
    expect(details(call.url)).toContain('Join Microsoft Teams');
    expect(details('https://example.org/other')).toContain('Open Meeting Link');
    expect(details('')).not.toContain('Join Microsoft Teams');
  });

  it.each([1, 2, 3, 4, 5])('reserves up to four upcoming event cards in date order for %i events', count => {
    const events: MediaItem[] = Array.from({ length: count }, (_, i) => ({
      ...panel, id: 'event-' + i, kind: 'event', title: 'Team event ' + i,
      start: `2026-12-${18 + i}T17:00:00Z`, end: `2026-12-${18 + i}T18:00:00Z`,
    }));
    const html = renderToStaticMarkup(<MediaHub items={[panel, ...events.reverse()]} commit={commit}
      reviewDate="2026-12-17T17:00:00Z" />);
    const section = html.split('Upcoming Events</h3>')[1].split('</section>')[0];
    expect(section).toContain('See All');
    expect(section.match(/Team event \d/g)).toEqual(
      Array.from({ length: Math.min(count, 4) }, (_, index) => 'Team event ' + index)
    );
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
    expect(html.match(/class="bm-box bm-event"/g)).toHaveLength(4);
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
