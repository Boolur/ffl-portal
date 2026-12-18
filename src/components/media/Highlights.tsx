import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowRight, CalendarDays, CalendarCheck, ChevronLeft, ChevronRight, Clock3, FolderOpen,
  MapPin, Megaphone, Pause, Play, Sparkles, UsersRound,
} from 'lucide-react';
import type { MediaEventType, MediaItem, MediaKind, Reply } from '@/lib/media';
import { eventTypes, safeMediaImage, WELCOME_PANEL_ID } from '@/lib/media';
import { Artwork, isTheme } from './Artwork';
import { isBisuPreset } from '../../lib/bisuArtwork';
import { BisuCover } from './BisuCover';
import { calendarHolidays, holidayKinds, holidayName, type CalendarHoliday } from '../../lib/calendarHolidays';
import { display, eventDays, shortDate, time } from './dates';
import './media-visuals.css';

export const names: Record<MediaKind, string> = {
  event: 'Event', announcement: 'Announcement', resource: 'Album', contact: 'Contact',
};
export const icons = { event: CalendarDays, announcement: Megaphone, resource: FolderOpen, contact: UsersRound };
export const replies: Record<Reply,string> = { going: 'Going', maybe: 'Maybe', declined: "Can't Go" };
export type OpenItem = (item: MediaItem) => void;
export function themeFor(item: MediaItem) {
  if (isTheme(item.preset)) return item.preset;
  const words = item.title + ' ' + item.category;
  if (/christmas|xmas/i.test(words)) return 'christmas';
  if (/halloween/i.test(words)) return 'halloween';
  if (/federal holiday|independence day|fourth of july|memorial day|veterans day/i.test(words)) return 'federal';
  if (/awards?|ceremony|recognition/i.test(words)) return 'awards';
  if (/dinner|banquet|luncheon/i.test(words)) return 'dinner';
  if (/gift|white elephant/i.test(words)) return 'gift';
  if (/holiday|new year|thanksgiving/i.test(words) || item.eventType === 'holiday') return 'holiday';
  if (/party|celebrat|happy hour|social/i.test(words)) return 'celebrate';
  if (/camera|photo|headshot|video|portrait/i.test(words)) return 'camera';
  if (/\bteams\b/i.test(words)) return 'teams';
  if (/microsoft/i.test(words)) return 'microsoft';
  if (/meeting|training|workshop|webinar/i.test(words) || item.eventType === 'meeting' || item.eventType === 'training') return 'meeting';
  if (item.eventType === 'social') return 'celebrate';
  return 'city';
}

export function Cover({ item, banner = false, preview = false, fallback = false }: {
  item: MediaItem; banner?: boolean; preview?: boolean; fallback?: boolean;
}) {
  const [failed, setFailed] = useState('');
  const preset = item.preset;
  if (!fallback && isBisuPreset(preset) && failed !== preset) {
    return <BisuCover preset={preset} banner={banner} onError={() => setFailed(preset)} />;
  }
  const localPreview = preview && item.image.startsWith('blob:');
  const image = !fallback && !isTheme(item.preset) && item.image !== failed && (localPreview || safeMediaImage(item.image)) && item.image;
  const theme = themeFor(item);
  return <div aria-hidden="true" className={'bm-cover bm-' + theme + (banner ? ' bm-banner' : '')}>
    {image ?
      // Uploaded covers are authenticated, and links can come from any allowed HTTPS host.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={image} alt="" loading={banner ? 'eager' : 'lazy'} referrerPolicy="no-referrer" onError={() => setFailed(image)} /> :
      <div className="bm-art"><Artwork theme={theme} /></div>}
  </div>;
}

export function Highlights({ items, open, suspended, preview = false }: {
  items: MediaItem[]; open: OpenItem; suspended: boolean; preview?: boolean;
}) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const [reduced, setReduced] = useState(true);
  const count = items.length;
  const current = count ? index % count : 0;
  const target = items[current];
  const [shown, setShown] = useState({ id: target?.id, fallback: false });
  const pending = useRef<HTMLSpanElement>(null);
  const item = items.find(slide => slide.id === shown.id) ?? target;
  const waiting = !!target && shown.id !== target.id;
  // Keep the same DOM image for preloading and display, even for authenticated
  // images with no-store responses. A later click cancels the earlier handoff.
  useEffect(() => {
    if (!waiting) return;
    const image = pending.current?.querySelector('img');
    let cancelled = false;
    const finish = (fallback: boolean) => {
      if (cancelled) return;
      cancelled = true;
      window.clearTimeout(timeout);
      setShown({ id: target.id, fallback });
    };
    const timeout = window.setTimeout(() => finish(true), 6000);
    const ready = image ? image.decode() : Promise.resolve();
    ready.then(() => finish(false), () => finish(true));
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [waiting, target?.id, target?.image, target?.preset]);
  useEffect(() => {
    if (preview) return;
    const query = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [preview]);
  useEffect(() => {
    if (count < 2 || waiting || reduced || paused || hover || focused || suspended) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setIndex(i => (i + 1) % count);
    }, 9000);
    return () => window.clearInterval(timer);
  }, [count, waiting, reduced, paused, hover, focused, suspended]);
  if (!item) return null;
  const Icon = icons[item.kind];
  const event = item.kind === 'event';
  const welcome = item.id === WELCOME_PANEL_ID;
  const meeting = event && item.eventType === 'meeting';
  const label = welcome ? item.category : meeting ? 'Featured Meeting' : event ? 'Featured Event' : 'Announcement';
  const copy = <span className="bm-hero-copy">
    {label && <span className="bm-kicker"><Icon size={16} /><span>{label}</span></span>}
    <strong className="bm-cut">{item.title || 'Your Headline'}</strong>
    {event ? <span className="bm-meta"><span><CalendarDays />{shortDate(item.start)}</span><span><Clock3 />{time(item.start)} PT</span></span>
      : item.description && <span className="bm-cut bm-lede">{item.description}</span>}
    <span className="bm-action">{meeting ? 'View Meeting' : event ? 'View Event' : welcome ? 'View Message' : 'Read Announcement'} <ArrowRight size={16} /></span>
  </span>;
  if (preview) return <div className="bm-hero bm-preview" aria-label="Welcome Panel Preview">
    <span className="bm-slide-content"><Cover item={item} banner preview />{copy}</span>
  </div>;
  const previous = (current + count - 1) % count;
  const next = (current + 1) % count;
  return <section className="bm-hero" aria-label="Highlights" aria-roledescription="carousel"
    onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
    onFocus={() => setFocused(true)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}>
    <button className="bm-slide" type="button" aria-busy={waiting} onClick={() => open(item)}>
      {items.map((slide, i) => {
        const active = slide === item;
        if (!active && i !== current && i !== previous && i !== next) return null;
        return <span className="bm-slide-content" key={slide.id} hidden={!active}
          ref={waiting && i === current ? pending : null}>
          <Cover item={slide} banner fallback={active && slide.id === shown.id && shown.fallback} />
          {active && copy}
        </span>;
      })}
    </button>
    {count > 1 && <div className="bm-controls">
      <div className="bm-dots">
        {items.map((slide, i) => <button key={slide.id} type="button" aria-label={'Show ' + slide.title}
          aria-current={item === slide} aria-busy={waiting && i === current} onClick={() => setIndex(i)} />)}
        {!reduced && <button className="bm-pause" type="button" onClick={() => setPaused(!paused)} aria-label={paused ? 'Play Highlights' : 'Pause Highlights'}>
          {paused ? <Play size={13} /> : <Pause size={13} />}</button>}
      </div>
      <div className="bm-pair">
        <button type="button" className="bm-round" aria-label="Previous Highlight" onClick={() => setIndex(previous)}><ChevronLeft /></button>
        <button type="button" className="bm-round" aria-label="Next Highlight" onClick={() => setIndex(next)}><ChevronRight /></button>
      </div>
    </div>}
  </section>;
}

const eventNames: Record<MediaEventType, string> = {
  event: 'Event', meeting: 'Meeting', holiday: 'Holiday', training: 'Training', social: 'Social',
};

// Events published before the category selector still have their original text.
function calendarType(item: MediaItem): MediaEventType {
  if (item.eventType) return item.eventType;
  if (/training|workshop|webinar/i.test(item.title + ' ' + item.category)) return 'training';
  switch (themeFor(item)) {
    case 'teams': case 'microsoft': case 'meeting': return 'meeting';
    case 'christmas': case 'halloween': case 'holiday': case 'federal': return 'holiday';
    case 'dinner': case 'awards': case 'celebrate': return 'social';
    default: return 'event';
  }
}

export function Calendar({ events, today, choose, browse }: {
  events: MediaItem[];
  today: string;
  choose: (day: string, matches: MediaItem[], holidays: CalendarHoliday[]) => void;
  browse?: (month: string, holidays: CalendarHoliday[]) => void;
}) {
  const [offset, setOffset] = useState(0);
  const [pointed, point] = useState('');
  const [focused, focus] = useState('');
  const legendId = useId();
  const [y, m] = today.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + offset, 1, 12));
  const month = display(first.toISOString(), { month: 'long', year: 'numeric' });
  const firstDay = first.getUTCDay();
  const count = new Date(Date.UTC(y, m + offset, 0)).getUTCDate();
  const cells = Math.ceil((firstDay + count) / 7) * 7;
  const firstCell = first.getTime() - firstDay * 86400000;
  const { days, monthHolidays } = useMemo(() => {
    // Noon UTC on these calendar dates is always the same day in Pacific time.
    const iso = (index: number) => new Date(firstCell + index * 86400000).toISOString();
    const byDate = calendarHolidays(iso(0).slice(0, 10), iso(cells - 1).slice(0, 10));
    const days = Array.from({ length: cells }, (_, i) => {
      const date = iso(i);
      const key = date.slice(0, 10);
      const holidays = byDate.get(key) ?? [];
      const matches = events.filter(e => eventDays(e, key));
      const types = new Set(matches.map(calendarType));
      // Daily fun observances get an inline preview. Reserve grid markers for
      // company activities and federal or national dates so busy weeks stand out.
      if (holidays.some(h => h.kind !== 'fun')) types.add('holiday');
      return { date, key, outside: i < firstDay || i >= firstDay + count, matches, types: [...types], holidays };
    });
    return { days, monthHolidays: days.flatMap(day => day.outside ? [] : day.holidays) };
  }, [cells, firstCell, firstDay, count, events]);
  const visibleTypes = new Set(days.flatMap(day => day.types));
  const resting = monthHolidays.find(h => h.date === today)
    ?? monthHolidays.find(h => h.kind !== 'fun') ?? monthHolidays[0];
  const spotlight = days.find(day => day.key === (pointed || focused))?.holidays[0] ?? resting;

  return <section className="bm-box bm-calendar bm-month" aria-label="Event Calendar">
    <div className="bm-month-head">
      <h3 aria-live="polite">{month}</h3>
      <div className="bm-month-nav">
        {offset !== 0 && <button type="button" className="bm-month-reset" aria-label="Today" title="Today" onClick={() => setOffset(0)}>
          <CalendarCheck size={17} /><span>Today</span>
        </button>}
        <button type="button" aria-label="Previous Month" onClick={() => setOffset(offset - 1)}><ChevronLeft size={18} /></button>
        <button type="button" aria-label="Next Month" onClick={() => setOffset(offset + 1)}><ChevronRight size={18} /></button>
      </div>
    </div>
    <div className="bm-month-grid" onMouseLeave={() => point('')}>
      {['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(d => <span key={d}>{d}</span>)}
      {days.map(({ date, key, outside, matches, types, holidays }, index) => {
        const labels = [...matches.map(i => i.title), ...holidays.map(holidayName)];
        const details = [
          ...matches.map(item => eventNames[calendarType(item)] + ' · ' + item.title),
          ...holidays.map(h => holidayKinds[h.kind] + ' · ' + holidayName(h)),
        ];
        return <button type="button" key={key} data-outside={outside || undefined}
          data-observance={!matches.length && holidays[0]?.kind === 'national' || undefined}
          data-type={types[0]} aria-current={today === key ? 'date' : undefined}
          aria-label={[shortDate(date), ...new Set(labels)].join(', ')}
          title={details.join('\n') || undefined} aria-describedby={types.map(type => legendId + type).join(' ') || undefined}
          disabled={!labels.length} onClick={() => choose(date, matches, holidays)}
          onMouseEnter={() => point(key)} onFocus={() => focus(key)} onBlur={() => focus('')}
          tabIndex={key === (focused || (offset === 0 ? today : days[firstDay].key)) ? 0 : -1}
          onKeyDown={event => {
            const move: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
            if (!Object.hasOwn(move, event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
            event.preventDefault();
            point('');
            event.currentTarget.parentElement?.querySelectorAll('button')[index + move[event.key]]?.focus();
          }}>
          <span className="bm-month-number">{Number(key.slice(-2))}</span>
          {types.length > 0 && <span className="bm-month-marks" aria-hidden="true">
            {types.map(type => <i key={type} data-type={type} />)}
            {matches.length > 1 && types.length === 1 && <i data-type={types[0]} />}
          </span>}
        </button>;
      })}
    </div>
    <div className="bm-month-key">
      <span>Today</span>
      {eventTypes.filter(type => visibleTypes.has(type)).map(type =>
        <span key={type} id={legendId + type} data-type={type}>{eventNames[type]}</span>)}
      <span><Clock3 size={13} />Pacific Time</span>
    </div>
    {spotlight && <button type="button" className="bm-holiday-strip" onClick={() => browse?.(month, monthHolidays)}
      aria-label={'Browse holidays for ' + month} aria-haspopup="dialog">
      <Sparkles size={16} aria-hidden />
      <span><b>{spotlight.date === today ? 'Today' : display(spotlight.date + 'T12:00:00Z', { month: 'short', day: 'numeric' })}</b>
        {' · '}{holidayName(spotlight)}</span>
      <strong>Holidays <ChevronRight size={14} aria-hidden /></strong>
    </button>}
  </section>;
}

export function EventCard({ item, open }: { item: MediaItem; open: OpenItem }) {
  return <button type="button" className="bm-box bm-event" onClick={() => open(item)}>
    <div className="bm-picture"><Cover item={item} />
      <div className="bm-date">{display(item.start, {month:'short'})}<b>{display(item.start, {day:'numeric'})}</b></div>
    </div>
    <div className="bm-info">
      <div className="bm-overline">{item.category || 'Company Event'}</div>
      <strong className="bm-cut">{item.title}</strong>
      <div className="bm-line"><Clock3 size={15} />{display(item.start, { weekday:'short' })}, {time(item.start)} PT</div>
      <div className="bm-line"><MapPin size={15} /><span>{item.location || 'Location to follow'}</span></div>
    </div>
    <div className="bm-between bm-event-footer">
      <span>{item.going ? item.going + ' going' : 'Open for RSVPs'}</span>
      <span className="bm-link">{item.reply ? replies[item.reply] : 'RSVP'} <ArrowRight size={14} /></span>
    </div>
  </button>;
}
