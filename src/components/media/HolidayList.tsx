import { useState } from 'react';
import { Flag, Landmark, Sparkles } from 'lucide-react';
import { holidayKinds, holidayName, type CalendarHoliday, type HolidayKind } from '../../lib/calendarHolidays';
import { display } from './dates';

const icons = { federal: Landmark, national: Flag, fun: Sparkles };
const categories = ['all', 'federal', 'national', 'fun'] as const;

export function HolidayList({ entries, month = false }: { entries: CalendarHoliday[]; month?: boolean }) {
  const [filter, setFilter] = useState<HolidayKind | 'all'>('all');
  const filtered = entries.filter(h => filter === 'all' || filter === h.kind);
  if (!entries.length) return null;
  return <section aria-label="Holidays and observances" className="bm-holidays">
    {month && <div className="bm-filters" role="group" aria-label="Holiday categories">
      {categories.map(key => <button key={key} type="button" aria-pressed={filter === key}
        onClick={() => setFilter(key)}>{key === 'all' ? 'All' : holidayKinds[key]}</button>)}
    </div>}
    <p>BISU announces office closures separately.</p>
    <ul>
      {filtered.map(holiday => {
        const Icon = icons[holiday.kind];
        const date = holiday.date + 'T12:00:00Z';
        return <li key={holiday.date + holiday.kind + holiday.name} data-kind={holiday.kind}>
          <time dateTime={holiday.date}>
            <span>{display(date, { month: 'short' })}</span>
            <strong>{Number(holiday.date.slice(-2))}</strong>
          </time>
          <div><b>{holidayName(holiday)}</b><small>{display(date, { weekday: 'long' })}</small></div>
          <span><Icon aria-hidden size={14}/>{holidayKinds[holiday.kind]}</span>
        </li>;
      })}
    </ul>
    {!filtered.length && <p role="status">No {filter} holidays this month.</p>}
  </section>;
}
