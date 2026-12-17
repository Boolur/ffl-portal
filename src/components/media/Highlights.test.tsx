import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { mediaPresets, type MediaItem } from '../../lib/media';
import { Calendar, Cover } from './Highlights';
import { themeNames } from './Artwork';
import { MediaPresetPicker } from './MediaPresets';

vi.mock('@/lib/media', async () => import('../../lib/media'));

const event: MediaItem = {
  id: 'party', kind: 'event', title: 'Christmas party', description: '', category: '',
  start: '2026-12-18T03:00:00.000Z', end: '2026-12-18T08:00:00.000Z',
  updatedAt: '2026-12-10T12:00:00.000Z', published: true, featured: false,
  image: '', location: '', url: '', email: '', going: 0, reply: null,
};

describe('Calendar', () => {
  it('keeps overlapping items on their Pacific dates and gives each type its own key', () => {
    const meeting = { ...event, id: 'sync', title: 'Sync', eventType: 'meeting' as const, end: '2026-12-18T08:15:00.000Z' };
    const html = renderToStaticMarkup(<Calendar today="2026-12-17" events={[event, meeting]} choose={vi.fn()} />);
    expect(html).toContain('December 2026');
    expect(html).toContain('aria-current="date" aria-label="Thu, Dec 17, Christmas party, Sync"');
    expect(html).toContain('aria-label="Fri, Dec 18, Sync"');
    expect(html).toMatch(/aria-describedby="[^"]+holiday [^"]+meeting"/);
    expect(html).toContain('data-type="meeting">Meeting</span>');
    expect(html).toContain('data-type="holiday">Holiday</span>');
    expect(html).toContain('Pacific Time');
  });

  it('renders full weeks including adjacent months without enabling empty days', () => {
    const html = renderToStaticMarkup(<Calendar today="2026-08-31" events={[]} choose={vi.fn()} />);
    expect(html.match(/disabled=""/g)).toHaveLength(42);
    expect(html).toContain('aria-label="Sun, Jul 26"');
    expect(html).toContain('aria-label="Sat, Sep 5"');
    expect(html).toContain('aria-label="Previous Month"');
    expect(html).toContain('aria-label="Next Month"');
  });
});

describe('Premade Thumbnails', () => {
  it('restricts temporary image URLs to the editor preview', () => {
    const item = { ...event, image: 'blob:https://bisuportal.com/local' };
    expect(renderToStaticMarkup(<Cover item={item} preview />)).toContain(item.image);
    expect(renderToStaticMarkup(<Cover item={item} />)).not.toContain(item.image);
  });

  it('supports every saved preset and resolves all SVG paint references', () => {
    expect(Object.keys(themeNames).sort()).toEqual([...mediaPresets].sort());
    const html = renderToStaticMarkup(<>{mediaPresets.map(preset =>
      <Cover key={preset} item={{ ...event, preset, image: 'https://example.com/photo.jpg' }} />
    )}</>);
    expect(html).not.toContain('<img');
    expect(html.match(/<svg /g)).toHaveLength(mediaPresets.length);
    const ids = Array.from(html.matchAll(/ id="([^"]+)"/g), match => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const match of html.matchAll(/url\(#([^)]+)\)/g)) expect(ids).toContain(match[1]);
  });

  it('shows the chosen illustration in the editor and keeps custom images when the preset is cleared', () => {
    const picker = renderToStaticMarkup(<MediaPresetPicker value="teams" onChange={vi.fn()} />);
    expect(picker).toContain('Microsoft Teams');
    const image = 'https://example.com/photo.jpg';
    expect(renderToStaticMarkup(<Cover item={{ ...event, preset: '', image }} />)).toContain(image);
    expect(renderToStaticMarkup(<Cover item={{ ...event, preset: 'constructor' }} />)).toContain('bm-christmas');
  });
});
