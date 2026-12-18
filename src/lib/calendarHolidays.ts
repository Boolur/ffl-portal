import { usFederalHolidays } from './usFederalHolidays';
import { usNationalDays } from './usNationalDays';
import { usFunDays } from './usFunDays';

export type HolidayKind = 'federal' | 'national' | 'fun';
export const holidayKinds = { federal: 'Federal', national: 'National', fun: 'Fun' };
export type CalendarHoliday = { date: string; name: string; kind: HolidayKind; observed?: boolean };

export function holidayName(holiday: CalendarHoliday) {
  return holiday.name + (holiday.observed ? ' (observed)' : '');
}

// Keys are all-day civil dates. They never enter the timed event, RSVP or Outlook flows.
export function calendarHolidays(from: string, to: string) {
  const calendar = new Map<string, CalendarHoliday[]>();
  const seen = new Set<string>();
  function add(kind: HolidayKind, days: Omit<CalendarHoliday, 'kind'>[]) {
    for (const day of days) {
      if (day.date < from || day.date > to) continue;
      const id = day.date + day.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (seen.has(id)) continue;
      seen.add(id);
      const entries = calendar.get(day.date) ?? [];
      entries.push({ ...day, kind });
      calendar.set(day.date, entries);
    }
  }
  // Include the neighboring year when the first or last week straddles January 1.
  for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year++) {
    add('federal', usFederalHolidays(year));
    add('national', usNationalDays(year));
    add('fun', usFunDays(year));
  }
  return calendar;
}
