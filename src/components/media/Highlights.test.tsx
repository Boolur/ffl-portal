import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { mediaPresets, validateMediaInput, type MediaItem } from '../../lib/media';
import { bisuArtwork, bisuPresets } from '../../lib/bisuArtwork';
import { Calendar, Cover, EventCard, Highlights } from './Highlights';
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
    const themes = Object.keys(themeNames);
    expect([...themes, ...bisuPresets].sort()).toEqual([...mediaPresets].sort());
    const html = renderToStaticMarkup(<>{themes.map(preset =>
      <Cover key={preset} item={{ ...event, preset, image: 'https://example.com/photo.jpg' }} />
    )}</>);
    expect(html).not.toContain('<img');
    expect(html.match(/<svg /g)).toHaveLength(themes.length);
    const ids = Array.from(html.matchAll(/ id="([^"]+)"/g), match => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const match of html.matchAll(/url\(#([^)]+)\)/g)) expect(ids).toContain(match[1]);
  });

  it('only permits bundled BISU artwork keys and one cover at a time', () => {
    expect(new Set(bisuPresets.map(key => bisuArtwork[key].src)).size).toBe(6);
    for (const preset of ['constructor', '__proto__', '../logo.svg', 'bisu-unknown', '/media/bisu/logo-blue.svg']) {
      expect(validateMediaInput({ ...event, preset })).toBe('Choose a thumbnail.');
      expect(renderToStaticMarkup(<Cover item={{ ...event, preset }} />)).toContain('bm-christmas');
    }
    expect(validateMediaInput({ ...event, preset: 'bisu-sky', image: 'https://example.com/image.png' }))
      .toBe('Choose only one cover.');
    expect(validateMediaInput({ ...event, image: 'https://example.com/image.svg' }))
      .toBe('Choose an image or use an HTTPS image link.');
  });

  it.each(bisuPresets)('uses the same %s file for saved thumbnails, cards and banners', preset => {
    const { label, src } = bisuArtwork[preset];
    const item = { ...event, preset };
    expect(validateMediaInput(item)).toBeNull();
    expect(src).toMatch(/^\/media\/bisu\/[a-z-]+\.(svg|png)$/);
    const file = readFileSync('public' + src);
    if (src.endsWith('.svg')) {
      const svg = file.toString();
      expect(svg.trim()).toMatch(/^<svg\s[\s\S]*<\/svg>$/);
      expect(svg).not.toMatch(/<(script|foreignObject|image)\b|\b(?:on\w+|href)\s*=/i);
    } else {
      expect(file.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    }
    const picker = renderToStaticMarkup(<MediaPresetPicker value={preset} onChange={vi.fn()} />);
    expect(picker).toContain(label);
    const card = renderToStaticMarkup(<EventCard item={item} open={vi.fn()} />);
    expect(card).toContain('src="' + src + '"');
    for (const preview of [false, true]) {
      const banner = renderToStaticMarkup(<Highlights items={[item]} open={vi.fn()} suspended preview={preview} />);
      expect(banner).toContain('bm-banner');
      expect(banner).toContain('src="' + src + '"');
      expect(banner).toContain(item.title);
    }
  });

  it('shows the chosen illustration in the editor and keeps custom images when the preset is cleared', () => {
    const picker = renderToStaticMarkup(<MediaPresetPicker value="teams" onChange={vi.fn()} />);
    expect(picker).toContain('Microsoft Teams');
    const image = 'https://example.com/photo.jpg';
    expect(renderToStaticMarkup(<Cover item={{ ...event, preset: '', image }} />)).toContain(image);
    expect(renderToStaticMarkup(<Cover item={{ ...event, preset: 'constructor' }} />)).toContain('bm-christmas');
  });
});
