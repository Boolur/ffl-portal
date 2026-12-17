import { useEffect, useState } from 'react';
import {
  ArrowRight, CalendarDays, ChevronLeft, ChevronRight, Clock3, FolderOpen,
  MapPin, Megaphone, Pause, Play, UsersRound,
} from 'lucide-react';
import type { MediaItem, MediaKind, Reply } from '@/lib/media';
import { safeMediaImage } from '@/lib/media';
import { Artwork } from './Artwork';
import { dayKey, display, eventDays, shortDate, time } from './dates';

export const names: Record<MediaKind, string> = {
  event: 'Event', announcement: 'Announcement', resource: 'Media Link', contact: 'Contact',
};
export const icons = { event: CalendarDays, announcement: Megaphone, resource: FolderOpen, contact: UsersRound };
export const replies: Record<Reply,string> = { going: 'Going', maybe: 'Maybe', declined: "Can't Go" };
export type OpenItem = (item: MediaItem) => void;
export function themeFor(item: MediaItem) {
  const words = item.title + ' ' + item.category;
  if (/gift|white elephant/i.test(words)) return 'gift';
  if (/party|celebrat|happy hour|holiday|social/i.test(words)) return 'celebrate';
  if (/camera|photo|headshot|video|portrait/i.test(words)) return 'camera';
  return 'city';
}

export function Cover({ item, banner = false }: { item: MediaItem; banner?: boolean }) {
  const [failed, setFailed] = useState('');
  const image = item.image !== failed && safeMediaImage(item.image) && item.image;
  const theme = themeFor(item);
  return <div aria-hidden="true" className={'bm-cover bm-' + theme + (banner ? ' bm-banner' : '')}>
    {image ?
      // Uploaded covers are authenticated, and links can come from any allowed HTTPS host.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(image)} /> :
      <div className="bm-art"><Artwork theme={theme} /></div>}
  </div>;
}

export function Highlights({ items, open, suspended }: { items: MediaItem[]; open: OpenItem; suspended: boolean }) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const [reduced, setReduced] = useState(true);
  const count = items.length;
  const current = index % count;
  const item = items[current];
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (count < 2 || reduced || paused || hover || focused || suspended) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setIndex(i => (i + 1) % count);
    }, 9000);
    return () => window.clearInterval(timer);
  }, [count, reduced, paused, hover, focused, suspended]);
  if (!item) return <section className="bm-hero" aria-label="Highlights">
    <div className="bm-cover bm-banner bm-city" aria-hidden="true">
      <div className="bm-art"><Artwork theme="city" /></div>
    </div>
    <div className="bm-hero-copy">
      <span className="bm-kicker"><Megaphone size={16} />BISU Home Loans</span>
      <strong>Welcome to Announcements</strong>
      <span className="bm-lede">Company updates and upcoming events will appear here as the Media team publishes them.</span>
    </div>
  </section>;
  const Icon = icons[item.kind];
  const event = item.kind === 'event';
  return <section className="bm-hero" aria-label="Highlights" aria-roledescription="carousel"
    onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
    onFocus={() => setFocused(true)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}>
    <button className="bm-slide" type="button" onClick={() => open(item)}>
      <span key={item.id} className="bm-slide-content">
        <Cover item={item} banner />
        <span className="bm-hero-copy">
          <span className="bm-kicker"><Icon size={16} />{event ? 'Featured Event' : 'Announcement'}</span>
          <strong className="bm-cut">{item.title}</strong>
          {event ? <span className="bm-meta"><span><CalendarDays />{shortDate(item.start)}</span><span><Clock3 />{time(item.start)} PT</span></span>
            : <span className="bm-cut bm-lede">{item.description}</span>}
          <span className="bm-action">{event ? 'View Event' : 'Read Announcement'} <ArrowRight size={16} /></span>
        </span>
      </span>
    </button>
    {count > 1 && <div className="bm-controls">
      <div className="bm-dots">
        {items.map((slide, i) => <button key={slide.id} type="button" aria-label={'Show ' + slide.title} aria-current={current === i} onClick={() => setIndex(i)} />)}
        {!reduced && <button className="bm-pause" type="button" onClick={() => setPaused(!paused)} aria-label={paused ? 'Play Highlights' : 'Pause Highlights'}>
          {paused ? <Play size={13} /> : <Pause size={13} />}</button>}
      </div>
      <div className="bm-pair">
        <button type="button" className="bm-round" aria-label="Previous Highlight" onClick={() => setIndex((current + count - 1) % count)}><ChevronLeft /></button>
        <button type="button" className="bm-round" aria-label="Next Highlight" onClick={() => setIndex((current + 1) % count)}><ChevronRight /></button>
      </div>
    </div>}
  </section>;
}

export function Calendar({ events, today, choose }: {
  events: MediaItem[]; today: string; choose: (day: string, matches: MediaItem[]) => void;
}) {
  const [offset, setOffset] = useState(0);
  const [y,m] = today.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + offset, 1, 12));
  const firstDay = first.getUTCDay();
  const count = new Date(Date.UTC(y,m + offset,0)).getUTCDate();
  const days = Array.from({ length: Math.ceil((firstDay + count) / 7) * 7 }, (_, i) => {
    const day = i - firstDay + 1;
    const date = new Date(Date.UTC(y, m - 1 + offset, day, 12)).toISOString();
    const key = dayKey(date);
    return { date, key, outside: day < 1 || day > count, matches: events.filter(e => eventDays(e,key)) };
  });
  return <section className="bm-box bm-calendar" aria-label="Event Calendar">
    <div className="bm-between">
      <h3 aria-live="polite">{display(first.toISOString(), { month: 'long', year: 'numeric' })}</h3>
      <div className="bm-pair">
        {offset !== 0 && <button className="bm-link" onClick={() => setOffset(0)}>Today</button>}
        <button className="bm-round" aria-label="Previous Month" onClick={() => setOffset(offset - 1)}><ChevronLeft /></button>
        <button className="bm-round" aria-label="Next Month" onClick={() => setOffset(offset + 1)}><ChevronRight /></button>
      </div>
    </div>
    <div className="bm-days">
      {['Su','Mo','Tu','We','Th','Fr','Sa'].map(d => <span key={d}>{d}</span>)}
      {days.map(({date,key,outside,matches}) => <button type="button" key={key}
        className={outside ? 'bm-faint' : ''} aria-current={today === key ? 'date' : undefined}
        aria-label={shortDate(date) + (matches.length ? ', ' + matches.map(i => i.title).join(', ') : '')}
        disabled={!matches.length} onClick={() => choose(date, matches)}>
        <span>{Number(key.slice(-2))}</span>
      </button>)}
    </div>
    <div className="bm-legend"><span>Today</span><span>Event</span><span>Pacific Time</span></div>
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
