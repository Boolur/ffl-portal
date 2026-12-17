import { describe, expect, it } from 'vitest';
import type { MediaItem } from '@/lib/media';
import { dayKey, eventDays, eventFile, fromPacificInput, outlookCalendarUrl, toPacificInput } from './dates';

const party: MediaItem = {
  kind: 'event', id: 'holiday-party', title: 'Holiday lunch', description: 'Bring a gift.',
  start: '2026-12-23T20:00:00.000Z', end: '2026-12-23T21:30:00.000Z',
  updatedAt: '2026-12-16T18:23:42.271Z', location: 'Irvine, CA', category: 'Social',
  url: 'https://example.com/lunch', email: '', image: '', published: true,
  featured: true, reply: null, going: 0,
};

describe('Pacific event scheduling', () => {
  it.each([
    ['2026-12-23T12:00', party.start],
    ['2026-06-23T12:00', '2026-06-23T19:00:00.000Z'],
    ['2026-10-31T23:30', '2026-11-01T06:30:00.000Z'],
    ['2026-11-01T01:30', '2026-11-01T08:30:00.000Z'], // first of two 1:30s
    ['2027-01-01T00:00', '2027-01-01T08:00:00.000Z'],
  ])('round-trips %s through UTC', (local, instant) => {
    expect(fromPacificInput(local)).toBe(instant);
    expect(toPacificInput(instant)).toBe(local);
    expect(dayKey(instant)).toBe(local.slice(0, 10));
  });

  it('rejects missing, invalid and skipped wall times', () => {
    for (const value of ['', '2026-02-29T12:00', '2026-03-08T02:30', '2026-01-01T24:00', party.start]) {
      expect(fromPacificInput(value)).toBe('');
    }
    expect(toPacificInput('')).toBe('');
    expect(toPacificInput('invalid')).toBe('');
  });

  it('shows every Pacific day occupied, excluding midnight at the end', () => {
    const overnight = { ...party, end: '2026-12-25T08:00:00.000Z' };
    expect(eventDays(overnight, '2026-12-22')).toBe(false);
    expect(eventDays(overnight, '2026-12-23')).toBe(true);
    expect(eventDays(overnight, '2026-12-24')).toBe(true);
    expect(eventDays(overnight, '2026-12-25')).toBe(false);
  });
});

describe('calendar download', () => {
  it('preserves the full Teams link including query parameters in Outlook and iCalendar', () => {
    const url = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_sample%40thread.v2/0?context=%7B%7D&extra=1';
    const meeting = { ...party, url, eventType: 'meeting' as const, location: 'Microsoft Teams' };
    expect(new URL(outlookCalendarUrl(meeting)).searchParams.get('body')).toContain(url);
    expect(eventFile(meeting).replace(/\r\n /g, '')).toContain(url);
  });

  it('opens a work Outlook draft with UTC instants and safely encoded event details', () => {
    const title = 'Q&A + Giving 🎁 #1 &to=stranger';
    const url = new URL(outlookCalendarUrl({ ...party, title }));
    expect(url.origin + url.pathname).toBe('https://outlook.office.com/calendar/deeplink/compose');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      rru: 'addevent', path: '/calendar/action/compose', subject: title,
      startdt: party.start, enddt: party.end, location: party.location,
      body: 'Bring a gift.\n\nhttps://example.com/lunch\n\nDetails and RSVP at https://bisuportal.com/media-event/holiday-party',
    });
  });

  it('keeps a usable portal link when event details exceed URL limits', () => {
    const url = outlookCalendarUrl({ ...party, description: '🎁'.repeat(1200), url: 'https://example.com/' + 'a'.repeat(2025) });
    expect(url.length).toBeLessThanOrEqual(2048);
    expect(new URL(url).searchParams.get('body')).toBe('Details and RSVP at https://bisuportal.com/media-event/holiday-party');
  });

  it('emits a single UTC event, retaining its UID through edits', () => {
    const lines = eventFile(party).split('\r\n');
    expect(lines[0]).toBe('BEGIN:VCALENDAR');
    expect(lines.filter(line => line === 'BEGIN:VEVENT')).toHaveLength(1);
    expect(lines).toContain('UID:holiday-party@bisuportal.com');
    expect(lines).toContain('DTSTAMP:20261216T182342Z');
    expect(lines).toContain('DTSTART:20261223T200000Z');
    expect(lines).toContain('DTEND:20261223T213000Z');
    expect(lines).toContain('LOCATION:Irvine\\, CA');
    expect(lines).toContain('DESCRIPTION:Bring a gift.\\n\\nhttps://example.com/lunch');
    expect(lines.slice(-3)).toEqual(['END:VEVENT', 'END:VCALENDAR', '']);
    const revised = eventFile({ ...party, title: 'Holiday dinner', updatedAt: party.start });
    expect(revised).toContain('UID:holiday-party@bisuportal.com');
    expect(revised).toContain('LAST-MODIFIED:20261223T200000Z');
  });

  it('escapes punctuation and newlines so user text cannot add calendar fields', () => {
    const text = eventFile({
      ...party, title: 'One; two, three\\four', description: 'Details\r\nEND:VEVENT\nBEGIN:VALARM\rEND:VALARM',
      url: '',
    });
    expect(text).toContain('SUMMARY:One\\; two\\, three\\\\four');
    expect(text).toContain('DESCRIPTION:Details\\nEND:VEVENT\\nBEGIN:VALARM\\nEND:VALARM');
    expect(text.match(/^END:VEVENT$/gm)).toHaveLength(1);
    expect(text).not.toMatch(/^BEGIN:VALARM/m);
  });

  it('folds at UTF-8 byte boundaries and preserves multibyte characters', () => {
    const title = 'Team \u{1F381} \u00E9'.repeat(12);
    const text = eventFile({ ...party, title });
    expect(text).toContain('\r\n ');
    for (const line of text.split('\r\n')) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    expect(text.replace(/\r\n /g, '')).toContain('SUMMARY:' + title);
  });
});
