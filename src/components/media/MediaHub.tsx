'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowRight, ArrowUpRight, CalendarCheck, CalendarDays, CalendarPlus, Check, ChevronRight,
  Clock3, Eye, FolderOpen, Mail, MapPin, Pencil, Phone, Plus, Settings2, Star, Trash2, UsersRound, Video, X,
} from 'lucide-react';
import type { MediaCommand, MediaItem, MediaKind, Reply } from '@/lib/media';
import { isTeamsJoinLink, safeMediaImage, safeMediaLink, WELCOME_PANEL_ID } from '@/lib/media';
import { Calendar, Cover, EventCard, Highlights, icons, names, replies, type OpenItem } from './Highlights';
import { dayKey, display, eventFile, outlookCalendarUrl, shortDate, time } from './dates';
import { MediaGallery } from './MediaFiles';
import { HolidayList } from './HolidayList';
import type { CalendarHoliday } from '../../lib/calendarHolidays';
import { MediaEditor } from './MediaEditor';
import './media.css';

type Props = {
  editor?: boolean;
  items: MediaItem[];
  commit: (command: MediaCommand) => Promise<void>;
  reviewDate?: string;
};
// Meetings share the calendar, RSVP and invitation lifecycle with events.
type Section = MediaKind | 'meeting';
const sectionNames = { ...names, meeting: 'Meeting' };
const sectionIcons = { ...icons, meeting: Video };
const sections: Section[] = ['event', 'meeting', 'announcement', 'resource', 'contact'];
function sectionOf(item: MediaItem): Section {
  return item.kind === 'event' && item.eventType === 'meeting' ? 'meeting' : item.kind;
}
type Panel =
  | { view: 'detail' | 'delete' | 'responses'; item: MediaItem; holidays?: CalendarHoliday[] }
  | { view: 'edit'; item?: MediaItem; kind: Section }
  | { view: 'create' }
  | { view: 'list'; title: string; entries: MediaItem[]; holidays?: CalendarHoliday[]; month?: boolean };
const explanations: Record<Section,string> = {
  event: 'Company events, holidays and training', meeting: 'Microsoft Teams with Outlook invitations',
  announcement: 'Staff news and highlights',
  resource: 'Album, video or shared folder', contact: 'Name, email and phone',
};

function Dialog({ children, title, close, busy }: {
  children: ReactNode; title: string; close: () => void; busy: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const scroller = document.getElementById('app-main-scroll') ?? document.body;
    const previous = scroller.style.overflow;
    scroller.style.overflow = 'hidden';
    return () => { scroller.style.overflow = previous; dialog.close(); };
  }, []);
  return <dialog ref={ref} className="bm-dialog" aria-label={title} aria-modal="true"
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}
    onClick={e => { if (!busy && e.target === ref.current) close(); }}>
    <div className="bm-modal-head bm-between"><h3>{title}</h3>
      <button type="button" className="bm-round" disabled={busy} onClick={close} aria-label="Close"><X /></button>
    </div>
    <div className="bm-scroll">{children}</div>
  </dialog>;
}

const albumLabel = (item: MediaItem) => item.files?.length ?
  item.files.length + (item.files.length === 1 ? ' file' : ' files') : item.category || 'Shared Folder';

function ItemList({ entries, open }: {entries: MediaItem[]; open: OpenItem}) {
  return <div className="bm-list">
    {entries.map(item => {
      const Icon = sectionIcons[sectionOf(item)];
      return <button key={item.id} className="bm-row" onClick={() => open(item)}>
        {item.kind === 'resource' ? <span className="bm-thumb bm-resource-thumb"><Cover item={item}/></span> :
          <span className="bm-symbol"><Icon size={18} /></span>}
        <span className="bm-grow"><b>{item.title}</b><small>{item.kind === 'event' ?
          shortDate(item.start) + ' · ' + time(item.start) + ' PT' + (item.reply ? ' · ' + replies[item.reply] : '') :
          item.files?.length ? albumLabel(item) : item.category || names[item.kind]}</small></span>
        <ChevronRight size={17} />
      </button>;
    })}
  </div>;
}

export function Details({ item, respond, busy, review }: {
  item: MediaItem; respond: (reply: Reply | null) => void; busy: boolean; review: boolean;
}) {
  const event = item.kind === 'event';
  const meeting = sectionOf(item) === 'meeting';
  const teams = meeting && isTeamsJoinLink(item.url);
  const isSampleLink = review && item.url.startsWith('https://example.org/');
  return <>
    {item.kind !== 'contact' && !item.files?.length && <div className="bm-detail-cover"><Cover item={item} /></div>}
    <div className="bm-padding bm-stack">
      <div>
        {item.category && <div className="bm-overline">{item.category}</div>}
        <h2>{item.title}</h2>
      </div>
      {event && <div className="bm-details">
        <div className="bm-line"><CalendarDays />{display(item.start, { dateStyle: 'full' })}</div>
        <div className="bm-line"><Clock3 />{time(item.start)} – {dayKey(item.end) !== dayKey(item.start) && shortDate(item.end) + ', '}{time(item.end)} PT</div>
        <div className="bm-line">{teams ? <Video /> : <MapPin />}{item.location || (teams ? 'Microsoft Teams' : 'Location to follow')}</div>
      </div>}
      {item.description && <p className="bm-description">{item.description}</p>}
      {!!item.files?.length && <MediaGallery files={item.files} />}
      {safeMediaLink(item.url) && (isSampleLink ?
        <p className="bm-note">This sample album has no live link. Media can attach a shared folder or gallery here.</p> :
        <a className={teams ? 'bm-btn bm-teams-link' : 'bm-link'} target="_blank" rel="noreferrer" href={item.url}>
          {teams ? <><Video size={17}/>Join Microsoft Teams</> : meeting ? 'Open Meeting Link' : event ? 'Open Event Link' : 'Open Link'}
          <ArrowUpRight size={16} />
        </a>)}
      {item.email && (review ? <span className="bm-line"><Mail />{item.email}</span> :
        <a className="bm-link" href={'mailto:' + item.email}><Mail size={16}/>{item.email}</a>)}
      {item.phone && <a className="bm-link" href={'tel:' + item.phone.replace(/ (?:ext\.?|x) ?/i, ';ext=').replace(/[() .-]/g, '')}>
        <Phone size={16}/>{item.phone}</a>}
      {event && <>
        <div className="bm-rsvp">
          <div className="bm-between"><h3>Will You Attend?</h3><span className="bm-line"><UsersRound size={16} />{item.going} going</span></div>
          <div className="bm-choices">
            {(Object.keys(replies) as Reply[]).map(r =>
              <button key={r} className="bm-btn" disabled={busy} aria-pressed={item.reply === r}
                onClick={() => respond(r)}>{item.reply === r && <Check size={16} />}{replies[r]}</button>)}
          </div>
          <div className="bm-between" aria-live="polite">
            <small>{review && busy ? 'RSVP is disabled in Staff Preview.' : busy ? 'Saving…' :
              item.reply ? 'Your RSVP is saved' + (review ? ' in this demo.' : '.') : 'Choose a response to RSVP.'}</small>
            {item.reply && <button className="bm-link" disabled={busy} onClick={() => respond(null)}>Clear RSVP</button>}
          </div>
        </div>
        {!review && <small>{meeting ? 'Already have the Outlook invitation? You can join directly from it.' :
          'Going requests an Outlook invitation if email notifications are enabled.'}</small>}
        <div className="bm-calendar-actions">
          <a className="bm-btn bm-primary" href={outlookCalendarUrl(item)} target="_blank" rel="noreferrer">
            <CalendarPlus size={17}/> Add to Outlook</a>
          <a className="bm-link" href={'data:text/calendar;charset=utf-8,' + encodeURIComponent(eventFile(item))}
            download={'BISU-' + dayKey(item.start) + '.ics'}>Download .ics</a>
        </div>
      </>}
    </div>
  </>;
}

function Management({ items, show }: { items: MediaItem[]; show: (panel: Panel) => void }) {
  const [filter, setFilter] = useState<Section | 'all'>('all');
  const entries = items.filter(item => filter === 'all' || sectionOf(item) === filter);
  return <div className="bm-box">
    <div className="bm-admin-tools bm-between">
      <div className="bm-filters">{(['all', ...sections] as const).map(k => <button key={k}
        aria-pressed={k === filter} onClick={() => setFilter(k)}>{k === 'all' ? 'All Content' : sectionNames[k] + 's'}</button>)}</div>
      <button className="bm-btn bm-primary" onClick={() => show(filter === 'all' ? {view:'create'} : {view:'edit',kind:filter})}>
        <Plus size={17} />{filter === 'all' ? 'Create' : 'New ' + sectionNames[filter]}</button>
    </div>
    {entries.map(item => <div key={item.id} className="bm-row bm-admin-row">
      <div className="bm-thumb"><Cover item={item}/></div>
      <div className="bm-grow">
        <div className="bm-badges"><span>{sectionNames[sectionOf(item)]}</span>
          <span className={item.published ? 'bm-published' : 'bm-draft'}>{item.published ? 'Published' : 'Draft'}</span>
          {item.featured && <Star size={14} fill="currentColor" aria-label="Featured"/>}
        </div>
        <b>{item.title}</b>
        {item.inviteStatus && <small>Outlook · {item.inviteStatus.sent} sent · {item.inviteStatus.pending} pending
          {!!item.inviteStatus.failed && ' · ' + item.inviteStatus.failed + ' need review'}
          {!!item.inviteStatus.skipped && ' · ' + item.inviteStatus.skipped + ' skipped'}</small>}
        {item.start && <small>{display(item.start, {dateStyle:'medium'})} · {time(item.start)} PT</small>}
      </div>
      <div className="bm-pair">
        {item.kind === 'resource' && !!item.files?.length &&
          <button className="bm-btn" aria-label={'Preview album ' + item.title} onClick={() => show({view:'detail',item})}>
            <Eye size={16}/> Preview
          </button>}
        {item.kind === 'event' && <button className="bm-btn" onClick={() => show({view:'responses',item})}>
          <UsersRound size={16}/>{item.responses?.length || 0} RSVPs</button>}
        <button className="bm-round" aria-label={'Edit ' + item.title} title="Edit" onClick={() => show({view:'edit',item,kind:sectionOf(item)})}><Pencil /></button>
        <button className="bm-round" aria-label={'Delete ' + item.title} title="Delete" onClick={() => show({view:'delete',item})}><Trash2 /></button>
      </div>
    </div>)}
    {!entries.length && <div className="bm-empty">{filter === 'meeting' ?
      'Choose New Meeting to schedule a Microsoft Teams call.' : 'No content yet. Create your first post above.'}</div>}
  </div>;
}

export function MediaHub({ items, editor = false, commit, reviewDate }: Props) {
  const [manage, setManage] = useState(editor);
  const [panel, setPanel] = useState<Panel>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => reviewDate || new Date().toISOString());
  useEffect(() => {
    if (reviewDate) return;
    const timer = window.setInterval(() => setNow(new Date().toISOString()), 30000);
    return () => window.clearInterval(timer);
  }, [reviewDate]);
  const welcome = items.find(i => i.id === WELCOME_PANEL_ID);
  const posts = items.filter(i => i.id !== WELCOME_PANEL_ID);
  const active = posts.filter(i => i.published && (i.kind !== 'event' || Date.parse(i.end) > Date.parse(now)));
  const schedule = active.filter(i => i.kind === 'event').sort((a,b) => Date.parse(a.start) - Date.parse(b.start));
  const meetings = schedule.filter(i => sectionOf(i) === 'meeting');
  const events = schedule.filter(i => sectionOf(i) === 'event');
  const news = active.filter(i => i.kind === 'announcement');
  const featured = active.filter(i => i.featured && (i.kind === 'announcement' || i.kind === 'event'));
  const highlights = (featured.length ? featured : news.length ? news : events).slice(0,6);
  const slides = welcome?.published ? [welcome, ...highlights] : highlights;
  const links = active.filter(i => i.kind === 'resource');
  const contacts = active.filter(i => i.kind === 'contact');
  const mine = schedule.filter(i => i.reply === 'going' || i.reply === 'maybe');
  function show(next?: Panel) { setError(''); setPanel(next); }
  const open = (item: MediaItem) => show({view:'detail',item});
  const list = (title: string, entries: MediaItem[]) => show({view:'list',title,entries});
  const close = () => show();
  async function save(command: MediaCommand) {
    setBusy(true);
    setError('');
    try {
      await commit(command);
      if (command.action !== 'rsvp') close();
    } catch (e) {
      if (command.action === 'save') throw e;
      setError(e instanceof Error ? e.message : 'Please try again.');
    } finally { setBusy(false); }
  }
  const selected = panel && 'item' in panel ? items.find(i => i.id === panel.item?.id) : undefined;
  return <section className="bisu-media" aria-label="BISU Media And Events">
    <div className="bm-head bm-between">
      <h2>{manage ? 'Media & Events' : 'Announcements'}</h2>
      <div className="bm-pair">
      {!manage && news.length > 0 && <button className="bm-link" onClick={() => list('Announcements',news)}>All News <ArrowRight size={15}/></button>}
      {editor ? <button className="bm-btn" onClick={() => setManage(!manage)}>
        {manage ? <><Eye size={16}/> Staff Preview</> : <><Settings2 size={16}/> Manage Content</>}
      </button> : <button className="bm-btn" onClick={() => list('My Schedule',mine)}>
        <CalendarCheck size={16}/> My Schedule{mine.length ? ' (' + mine.length + ')' : ''}</button>}
      </div>
    </div>
    {editor && !reviewDate && <p className="bm-note bm-pilot-note">
      <b>Publishing</b> · Meetings go to selected invitees. Events are visible to all staff unless you select an audience. Only Media can see drafts.
    </p>}
    {manage && editor ? <>
      {welcome && <section className="bm-box bm-welcome-admin">
        <div className="bm-welcome-sample">
          <Highlights items={[welcome]} open={open} suspended preview />
        </div>
        <div className="bm-welcome-tools">
          <div className="bm-badges"><span className={welcome.published ? 'bm-published' : 'bm-draft'}>
            {welcome.published ? 'Published' : 'Hidden'}
          </span></div>
          <h3>Welcome Panel</h3>
          <p>{welcome.published ? 'This message appears first in Announcements.' : 'Publish this panel to show it first in Announcements.'}</p>
          <button className="bm-btn" onClick={() => show({view:'edit', item:welcome, kind:'announcement'})}>
            <Pencil size={15} /> Edit Welcome Panel
          </button>
        </div>
      </section>}
      <Management items={posts} show={show}/>
    </> :
      <div className={'bm-grid' + (slides.length ? '' : ' bm-no-slides')}>
        <Highlights items={slides} open={open} suspended={!!panel}/>
        <Calendar events={schedule} today={dayKey(now)}
          browse={(month, holidays) => show({ view: 'list', title: month + ' Holidays', entries: [], holidays, month: true })}
          choose={(date, matching, holidays) => matching.length === 1
            ? show({ view: 'detail', item: matching[0], holidays })
            : show({ view: 'list', title: display(date, { dateStyle: 'full' }), entries: matching, holidays })}/>
        <div className="bm-column bm-schedule">
          {!!meetings.length && <section>
            <div className="bm-between bm-subhead"><h3>Upcoming Meetings</h3>
              {meetings.length > 3 && <button className="bm-link" onClick={() => list('Upcoming Meetings',meetings)}>See All <ArrowRight size={15}/></button>}
            </div>
            <div className="bm-box">{meetings.slice(0,3).map(item =>
              <div key={item.id} className="bm-meeting">
                <button className="bm-row" onClick={() => open(item)}>
                  <span className="bm-thumb"><Cover item={item} /></span>
                  <span className="bm-grow"><b>{item.title}</b>
                    <small>{shortDate(item.start)} · {time(item.start)} PT · {item.reply ? replies[item.reply] : 'RSVP'}</small>
                  </span>
                  <ChevronRight size={16} />
                </button>
                {isTeamsJoinLink(item.url) && <a className="bm-btn bm-teams-link" target="_blank" rel="noreferrer"
                  href={item.url} aria-label={'Join Teams for ' + item.title}><Video size={16} /> Join Teams</a>}
              </div>)}</div>
          </section>}
          {(!!events.length || !meetings.length) && <section>
            <div className="bm-between bm-subhead"><h3>Upcoming Events</h3>
              {!!events.length && <button className="bm-link" onClick={() => list('Upcoming Events',events)}>See All <ArrowRight size={15}/></button>}
            </div>
            {events.length ? <div className="bm-cards">{events.slice(0,4).map(i => <EventCard key={i.id} item={i} open={open}/>)}</div> :
              <div className="bm-box bm-empty">No upcoming events.</div>}
          </section>}
        </div>
        <div className="bm-column">
          {!!links.length && <section>
            <div className="bm-between bm-subhead"><h3>Media & Content</h3>
              <button className="bm-link" onClick={() => list('Media & Content',links)}>See All <ArrowRight size={15}/></button>
            </div>
            <div className="bm-box">{links.slice(0,3).map(i => <button className="bm-row bm-resource" key={i.id} onClick={() => open(i)}>
              <div className="bm-thumb bm-resource-thumb"><Cover item={i}/></div>
              <span className="bm-grow"><b>{i.title}</b><small><FolderOpen size={14}/>{albumLabel(i)}</small></span>
              <ChevronRight size={17} />
            </button>)}</div>
          </section>}
          {!!contacts.length && <section>
            <div className="bm-between bm-subhead"><h3>Media Contacts</h3>
              {contacts.length > 3 && <button className="bm-link" onClick={() => list('Media Contacts',contacts)}>See All <ArrowRight size={15}/></button>}
            </div>
            <div className="bm-box">{contacts.slice(0,3).map(i => <button className="bm-row" key={i.id} onClick={() => open(i)}>
              <span className="bm-avatar">{safeMediaImage(i.image) ?
                // eslint-disable-next-line @next/next/no-img-element
                <img referrerPolicy="no-referrer" src={i.image} alt="" /> : i.title.split(/\s+/).slice(0,2).map(w => w[0]).join('')}</span>
              <span className="bm-grow"><b>{i.title}</b><small>{i.category || 'Media Contact'}</small>
                {i.phone && <small><Phone size={13}/>{i.phone}</small>}</span>
              <span className="bm-symbol"><Mail size={17}/></span>
            </button>)}</div>
          </section>}
        </div>
      </div>}
    {panel && <Dialog key={panel.view} close={close} busy={busy} title={
      panel.view === 'edit' ? (panel.item?.id === WELCOME_PANEL_ID ? 'Edit Welcome Panel' : (panel.item ? 'Edit ' : 'New ') + sectionNames[panel.kind]) :
      panel.view === 'detail' ? (panel.item.id === WELCOME_PANEL_ID ? 'Welcome Message' : sectionNames[sectionOf(panel.item)] + ' Details') :
      panel.view === 'list' ? panel.title : panel.view === 'create' ? 'Create Content' :
      panel.view === 'responses' ? sectionNames[sectionOf(panel.item)] + ' Responses' : 'Delete Post?'}>
      {panel.view === 'list' && (panel.entries.length ? <ItemList entries={panel.entries} open={open}/> :
        !panel.holidays?.length && <p className="bm-empty">Meetings and events you mark Going or Maybe will appear here.</p>)}
      {panel.view === 'detail' && selected && <Details item={selected} respond={reply => save({action:'rsvp',id:selected.id,reply})} busy={busy || (editor && !reviewDate)} review={!!reviewDate || editor}/>}
      {(panel.view === 'list' || panel.view === 'detail') && panel.holidays &&
        <HolidayList entries={panel.holidays} month={panel.view === 'list' && panel.month}/>}
      {editor && panel.view === 'create' && sections.map(kind => {
        const Icon = sectionIcons[kind];
        return <button className="bm-row" key={kind} onClick={() => show({view:'edit',kind})}>
          <span className="bm-symbol"><Icon size={18}/></span>
          <span className="bm-grow"><b>{sectionNames[kind]}</b><small>{explanations[kind]}</small></span>
          <ChevronRight size={17} />
        </button>;
      })}
      {editor && panel.view === 'edit' && <MediaEditor item={panel.item} kind={panel.kind === 'meeting' ? 'event' : panel.kind}
        meeting={panel.kind === 'meeting'} onCancel={close} welcome={panel.item?.id === WELCOME_PANEL_ID}
        onSave={(input, teamsRequestId) => save({action:'save',id:panel.item?.id,updatedAt:panel.item?.updatedAt,input,teamsRequestId})}/>}
      {editor && panel.view === 'responses' && <div className="bm-padding bm-stack">
        <h3>{panel.item.title}</h3>
        {panel.item.responses?.length ? panel.item.responses.map((r,i) =>
          <div className="bm-between" key={i}><span>{r.name}</span><b>{replies[r.reply]}</b></div>) : <p>No responses yet.</p>}
      </div>}
      {editor && panel.view === 'delete' && <div className="bm-padding bm-stack">
        <p>Delete &ldquo;{panel.item.title}&rdquo;{panel.item.kind === 'event' && ' and its RSVPs'}? This cannot be undone.</p>
        {panel.item.kind === 'event' && panel.item.inviteStatus && <p>Existing invitations will be canceled.</p>}
        {!!panel.item.files?.length && <p>This removes {albumLabel(panel.item)} from the album.</p>}
        <div className="bm-pair"><button className="bm-btn" disabled={busy} onClick={close}>Cancel</button>
          <button className="bm-btn bm-danger" disabled={busy} onClick={() => save({action:'delete', id:panel.item.id, updatedAt:panel.item.updatedAt})}>Delete</button></div>
      </div>}
      {error && <p role="alert" className="bm-error">{error}</p>}
    </Dialog>}
  </section>;
}
