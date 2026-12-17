import { Artwork } from './Artwork';
import { dayKey, display } from './dates';
import './media.css';
import './media-loading.css';

function Bar({ width, height = 12 }: { width: string; height?: number }) {
  return <span className="bm-loading-bar" style={{ width, height }} />;
}

function LoadingHighlight({ compact = false }: { compact?: boolean }) {
  return <div className={compact ? 'bm-hero bm-preview' : 'bm-hero'}>
    <div className="bm-cover bm-banner bm-city">
      <div className="bm-art"><Artwork theme="city" /></div>
    </div>
    <div className="bm-hero-copy">
      {!compact && <span className="bm-kicker">Highlights</span>}
      <Bar width="90%" height={compact ? 18 : 30} />
      <Bar width="64%" height={compact ? 18 : 30} />
      <Bar width="78%" height={compact ? 9 : 13} />
    </div>
  </div>;
}

function LoadingCalendar() {
  // Resolve today in Pacific time before calculating the Sunday-first grid.
  const today = dayKey(new Date().toISOString());
  const [year, month] = today.split('-').map(Number);
  const first = new Date(Date.UTC(year, month - 1, 1, 12));
  const offset = first.getUTCDay();
  const count = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells = Math.ceil((offset + count) / 7) * 7;
  return <div className="bm-box bm-calendar" aria-label="Event Calendar">
    <div className="bm-between">
      <h3>{display(first.toISOString(), { month: 'long', year: 'numeric' })}</h3>
      <Bar width="54px" height={16} />
    </div>
    <div className="bm-days">
      {['Su','Mo','Tu','We','Th','Fr','Sa'].map(day => <span key={day}>{day}</span>)}
      {Array.from({ length: cells }, (_, index) => {
        const day = index - offset + 1;
        const date = new Date(Date.UTC(year, month - 1, day));
        const key = date.toISOString().slice(0, 10);
        return <time key={key} dateTime={key} aria-current={key === today ? 'date' : undefined}
          className={day < 1 || day > count ? 'bm-faint' : undefined}>{date.getUTCDate()}</time>;
      })}
    </div>
    <div className="bm-legend"><span>Today</span><span>Event</span><span>Pacific Time</span></div>
  </div>;
}

function LoadingRow() {
  return <div className="bm-row">
    <div className="bm-thumb bm-loading-bar" />
    <div className="bm-grow">
      <Bar width="38%" height={10} />
      <Bar width="76%" height={15} />
    </div>
  </div>;
}

function LoadingFeed() {
  return <div className="bm-grid">
    <LoadingHighlight />
    <LoadingCalendar />
    <div className="bm-column">
      <section>
        <div className="bm-between bm-subhead"><h3>Upcoming Events</h3></div>
        <div className="bm-cards">
          {[0, 1, 2].map(index => <div className="bm-box bm-event" key={index}>
            <div className="bm-picture bm-loading-bar" />
            <div className="bm-info">
              <Bar width="36%" height={10} />
              <Bar width="92%" height={18} />
              <Bar width="53%" />
              <Bar width="73%" />
            </div>
            <div className="bm-between bm-event-footer"><Bar width="46%" /><Bar width="22%" /></div>
          </div>)}
        </div>
      </section>
    </div>
    <div className="bm-column">
      <section>
        <div className="bm-between bm-subhead"><Bar width="150px" height={17} /></div>
        <div className="bm-box"><LoadingRow /><LoadingRow /></div>
      </section>
    </div>
  </div>;
}

function LoadingConsole() {
  return <>
    <div className="bm-note bm-pilot-note"><Bar width="62%" height={18} /></div>
    <div className="bm-box bm-welcome-admin">
      <div className="bm-welcome-sample"><LoadingHighlight compact /></div>
      <div className="bm-welcome-tools">
        <Bar width="72px" height={15} />
        <h3>Welcome Panel</h3>
        <Bar width="88%" />
        <Bar width="156px" height={36} />
      </div>
    </div>
    <div className="bm-box">
      <div className="bm-between bm-admin-tools"><Bar width="51%" height={18} /><Bar width="90px" height={36} /></div>
      <LoadingRow /><LoadingRow /><LoadingRow /><LoadingRow />
    </div>
  </>;
}

export function MediaLoading({ editor = false }: { editor?: boolean }) {
  return <>
    <span className="sr-only" role="status">{editor ? 'Opening Media & Events' : 'Loading announcements'}</span>
    <section className="bisu-media bm-loading" aria-hidden="true" aria-busy="true">
      <div className="bm-head bm-between">
        <h2>{editor ? 'Media & Events' : 'Announcements'}</h2>
        <Bar width={editor ? '134px' : '116px'} height={38} />
      </div>
      {editor ? <LoadingConsole /> : <LoadingFeed />}
    </section>
  </>;
}
