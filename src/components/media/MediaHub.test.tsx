import React from 'react';
import { renderToStaticMarkup, renderToReadableStream } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { WELCOME_PANEL_ID, type MediaItem } from '../../lib/media';
import { MediaHub } from './MediaHub';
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
  it('shows the panel first, once, and retains featured posts and company updates', () => {
    const html = renderToStaticMarkup(<MediaHub items={items} commit={commit} />);
    expect(html).toContain('snow.jpg');
    expect(html).toContain('View Message');
    expect(html).toContain('Show Team News');
    expect(html.split('Company Updates')[1]).not.toContain(panel.title);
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
