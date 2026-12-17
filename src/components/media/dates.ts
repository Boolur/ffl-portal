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

export function eventPortalUrl(id: string) {
  return 'https://bisuportal.com/media-event/' + encodeURIComponent(id);
}

export function outlookCalendarUrl(item: MediaItem) {
  const url = new URL('https://outlook.office.com/calendar/deeplink/compose');
  const params = url.searchParams;
  params.set('path', '/calendar/action/compose');
  params.set('rru', 'addevent');
  params.set('subject', item.title);
  params.set('startdt', new Date(item.start).toISOString());
  params.set('enddt', new Date(item.end).toISOString());
  params.set('location', item.location);
  const portal = 'Details and RSVP at ' + eventPortalUrl(item.id);
  params.set('body', [item.description, item.url, portal].filter(Boolean).join('\n\n'));
  // Keep the portal link usable even for a long description or Teams URL.
  const href = () => url.href.replace(/\+/g, '%20');
  if (href().length > 2048) params.set('body', [item.url, portal].filter(Boolean).join('\n\n'));
  if (href().length > 2048) params.set('body', portal);
  if (href().length > 2048) params.delete('location');
  return href();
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
type CalendarEvent = Pick<MediaItem, 'id' | 'title' | 'description' | 'location' | 'start' | 'end' | 'url' | 'updatedAt'>;
type Invitation = { method: 'REQUEST' | 'CANCEL'; sender: string; attendee: string; revision: number };

export function eventFile(item: CalendarEvent, invitation?: Invitation) {
  const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const cancel = invitation?.method === 'CANCEL';
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//BISU Home Loans//Media & Events//EN',
    ...(invitation ? ['METHOD:' + invitation.method] : []),
    'BEGIN:VEVENT', 'UID:' + escapeText(item.id) + '@bisuportal.com',
    'DTSTAMP:' + stamp(item.updatedAt), 'LAST-MODIFIED:' + stamp(item.updatedAt),
    'DTSTART:' + stamp(item.start), 'DTEND:' + stamp(item.end),
    ...(invitation ? [
      'SEQUENCE:' + invitation.revision,
      'ORGANIZER:mailto:' + invitation.sender,
      'ATTENDEE' + (cancel ? '' : ';RSVP=FALSE') + ':mailto:' + invitation.attendee,
      'STATUS:' + (cancel ? 'CANCELLED' : 'CONFIRMED'),
    ] : []),
    'SUMMARY:' + escapeText(item.title), 'LOCATION:' + escapeText(item.location),
    'DESCRIPTION:' + escapeText([item.description, item.url].filter(Boolean).join('\n\n')),
    'END:VEVENT', 'END:VCALENDAR', '',
  ].map(fold).join('\r\n');
}
