type FederalHoliday = { date: string; name: string; observed?: boolean };

// Nationwide dates and standard Monday–Friday observances, independent of office closures.
// https://www.opm.gov/policy-data-oversight/pay-leave/federal-holidays/
export function usFederalHolidays(year: number): FederalHoliday[] {
  const holidays: FederalHoliday[] = [];
  // Civil dates use UTC throughout so a browser's time zone cannot move them to another day.
  function add(name: string, month: number, day: number) {
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() === year) {
      holidays.push({ date: date.toISOString().slice(0, 10), name });
    }

    const weekday = date.getUTCDay();
    if (weekday !== 0 && weekday !== 6) return;
    date.setUTCDate(date.getUTCDate() + (weekday === 6 ? -1 : 1));
    if (date.getUTCFullYear() === year) {
      holidays.push({ date: date.toISOString().slice(0, 10), name, observed: true });
    }
  }

  function weekdayOnOrAfter(month: number, day: number, weekday: number) {
    const start = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    return day + (weekday - start + 7) % 7;
  }
  const monday = 1, thursday = 4;
  add("New Year's Day", 1, 1);
  if (year >= 1986) add('Martin Luther King Jr. Day', 1, weekdayOnOrAfter(1, 15, monday));
  add("Washington's Birthday", 2, weekdayOnOrAfter(2, 15, monday));
  add('Memorial Day', 5, weekdayOnOrAfter(5, 25, monday));
  if (year >= 2021) add('Juneteenth National Independence Day', 6, 19);
  add('Independence Day', 7, 4);
  add('Labor Day', 9, weekdayOnOrAfter(9, 1, monday));
  add('Columbus Day', 10, weekdayOnOrAfter(10, 8, monday));
  add('Veterans Day', 11, 11);
  add('Thanksgiving Day', 11, weekdayOnOrAfter(11, 22, thursday));
  add('Christmas Day', 12, 25);

  // A Saturday January 1 in the following year is observed on December 31 of this year.
  add("New Year's Day", 13, 1);
  return holidays.sort((a, b) => a.date.localeCompare(b.date));
}
