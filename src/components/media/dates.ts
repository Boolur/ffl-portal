import type { MediaItem } from '@/lib/media';

const zone = 'America/Los_Angeles';
const pacific = new Intl.DateTimeFormat('sv-SE', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function toPacificInput(iso: string) {
  return iso && Number.isFinite(Date.parse(iso)) ? pacific.format(new Date(iso)).replace(' ', 'T') : '';
}

export function fromPacificInput(value: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return '';
  // Always use Pacific wall time. Reject skipped spring minutes, prefer the
  // first occurrence in the repeated fall hour.
  for (const offset of ['-07:00', '-08:00']) {
    const date = new Date(value + offset);
    if (Number.isFinite(+date) && toPacificInput(date.toISOString()) === value) return date.toISOString();
  }
  return '';
}

export function display(iso: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat('en-US', { ...options, timeZone: zone }).format(new Date(iso));
}
export function dayKey(iso: string) { return toPacificInput(iso).slice(0, 10); }
export function shortDate(iso: string) {
  return display(iso, { weekday: 'short', month: 'short', day: 'numeric' });
}
export function time(iso: string) {
  return display(iso, { hour: 'numeric', minute: '2-digit' });
}

export function eventDays(item: MediaItem, day: string) {
  return dayKey(item.start) <= day && day <= dayKey(new Date(Date.parse(item.end) - 1).toISOString());
}

function escapeText(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/\r\n?|\n/g, '\\n').replace(/[,;]/g, '\\$&');
}

// RFC 5545 uses a 75-octet line limit, including the continuation space.
function fold(line: string) {
  const encoder = new TextEncoder();
  let size = 0;
  let result = '';
  for (const char of line) {
    const bytes = encoder.encode(char).length;
    if (size + bytes > 75) { result += '\r\n '; size = 1; }
    result += char;
    size += bytes;
  }
  return result;
}
export function eventFile(item: MediaItem) {
  const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]|\.\d{3}/g, '');
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//BISU Home Loans//Media & Events//EN',
    'BEGIN:VEVENT', 'UID:' + item.id + '@bisuportal.com',
    'DTSTAMP:' + stamp(item.updatedAt), 'LAST-MODIFIED:' + stamp(item.updatedAt),
    'DTSTART:' + stamp(item.start), 'DTEND:' + stamp(item.end),
    'SUMMARY:' + escapeText(item.title), 'LOCATION:' + escapeText(item.location),
    'DESCRIPTION:' + escapeText([item.description, item.url].filter(Boolean).join('\n\n')),
    'END:VEVENT', 'END:VCALENDAR', '',
  ].map(fold).join('\r\n');
}
