import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { mediaPresets, validateMediaInput, type MediaItem } from '../../lib/media';
import { bisuArtwork, bisuPresets } from '../../lib/bisuArtwork';
import { Calendar, Cover, EventCard, Highlights } from './Highlights';
import { calendarHolidays } from '../../lib/calendarHolidays';
import { HolidayList } from './HolidayList';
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
  it.each([2027, 2028, 2029])('populates every month and every date in %i without staff events', year => {
    const dates = calendarHolidays(year + '-01-01', year + '-12-31');
    const entries = Array.from(dates.values()).flat();
    expect(entries.filter(h => h.kind === 'federal' && !h.observed)).toHaveLength(11);
    expect(entries.some(h => h.kind === 'national' && h.name === 'Lunar New Year')).toBe(true);
    for (let month = 1; month <= 12; month++) {
      const prefix = year + '-' + String(month).padStart(2, '0') + '-';
      const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const html = renderToStaticMarkup(<Calendar today={prefix + '01'} events={[]} choose={vi.fn()} />);
      expect(html).toContain('Browse holidays for ');
      expect(html).not.toContain('disabled=""');
      expect(entries.some(h => h.date.startsWith(prefix) && h.kind === 'national')).toBe(true);
      for (let day = 1; day <= length; day++) {
        const date = prefix + String(day).padStart(2, '0');
        expect(dates.get(date)?.some(h => h.kind === 'fun'), date).toBe(true);
      }
    }
  });

  it('keeps overlapping items on their Pacific dates and gives each type its own key', () => {
    const meeting = { ...event, id: 'sync', title: 'Sync', eventType: 'meeting' as const, end: '2026-12-18T08:15:00.000Z' };
    const html = renderToStaticMarkup(<Calendar today="2026-12-17" events={[event, meeting]} choose={vi.fn()} />);
    expect(html).toContain('December 2026');
    expect(html).toContain('aria-current="date" aria-label="Thu, Dec 17, Christmas party, Sync, ');
    expect(html).toContain('aria-label="Fri, Dec 18, Sync, ');
    expect(html).toMatch(/aria-describedby="[^"]+holiday [^"]+meeting"/);
    expect(html).toContain('data-type="meeting">Meeting</span>');
    expect(html).toContain('data-type="holiday">Holiday</span>');
    expect(html).toContain('Pacific Time');
  });

  it('offers daily observances across all six weeks including adjacent months', () => {
    const html = renderToStaticMarkup(<Calendar today="2026-08-31" events={[]} choose={vi.fn()} />);
    expect(html.match(/class="bm-month-number"/g)).toHaveLength(42);
    expect(html).not.toContain('disabled=""');
    expect(html).toContain('Browse holidays for August 2026');
    expect(html.match(/class="bm-month-marks"/g)!.length).toBeLessThan(42);
    expect(html).toContain('aria-label="Sun, Jul 26, ');
    expect(html).toContain('aria-label="Sat, Sep 5, ');
    expect(html).toContain('aria-label="Previous Month"');
    expect(html).toContain('aria-label="Next Month"');
  });

  it('keeps the observed and actual holidays alongside events without creating invitations', () => {
    const meeting = { ...event, title: 'Office hours', eventType: 'meeting' as const,
      start: '2026-07-03T16:00:00Z', end: '2026-07-03T17:00:00Z' };
    const html = renderToStaticMarkup(<Calendar today="2026-07-03" events={[meeting]} choose={vi.fn()} />);
    expect(html).toContain('Fri, Jul 3, Office hours, Independence Day (observed)');
    expect(html).toContain('Sat, Jul 4, Independence Day, ');
    expect(html).toMatch(/aria-describedby="[^"]+meeting [^"]+holiday"/);
    const dates = calendarHolidays('2027-12-31', '2028-01-01');
    expect(dates.size).toBe(2);
    expect(dates.get('2027-12-31')?.filter(h => h.kind === 'federal')).toHaveLength(1);
    expect(dates.get('2027-12-31')?.[0]).toMatchObject({ name: "New Year's Day", observed: true });
    const list = renderToStaticMarkup(<HolidayList month entries={Array.from(dates.values()).flat()} />);
    for (const label of ['All', 'Federal', 'National', 'Fun']) expect(list).toContain('>' + label + '</button>');
    expect(list).not.toMatch(/Add to Outlook|RSVP|href=/);
  });
});

describe('Highlight navigation', () => {
  it('eagerly mounts only the current and neighboring banner images and hides inactive copy', () => {
    const items: MediaItem[] = ['one', 'two', 'three', 'four'].map(id => ({ ...event, id, title: id,
      image: 'https://example.org/' + id + '.jpg' }));
    items[3] = { ...items[3], image: '', preset: 'bisu-sky' };
    const html = renderToStaticMarkup(<Highlights items={items} open={vi.fn()} suspended />);
    expect(html.match(/loading="eager"/g)).toHaveLength(3);
    expect(html.match(/bm-slide-content" hidden=""/g)).toHaveLength(2);
    expect(html).toContain('one.jpg');
    expect(html).toContain('two.jpg');
    expect(html).toContain('logo-blue.svg');
    expect(html).not.toContain('three.jpg');
    expect(html.match(/bm-hero-copy/g)).toHaveLength(1);
    expect(renderToStaticMarkup(<Cover item={items[0]}/>)).toContain('loading="lazy"');
    expect(renderToStaticMarkup(<Cover item={items[0]} banner fallback />)).toContain('bm-art');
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
