import { describe, expect, it } from 'vitest';
import { usFederalHolidays } from './usFederalHolidays';

describe('U.S. federal holiday calendar', () => {
  it('shows all 11 actual dates in 2026 and the separate observed Independence Day', () => {
    const entries = usFederalHolidays(2026);
    expect(entries.filter(day => !day.observed).map(day => day.date)).toEqual([
      '2026-01-01', '2026-01-19', '2026-02-16', '2026-05-25', '2026-06-19', '2026-07-04',
      '2026-09-07', '2026-10-12', '2026-11-11', '2026-11-26', '2026-12-25',
    ]);
    expect(entries.filter(day => day.observed)).toEqual([
      { name: 'Independence Day', date: '2026-07-03', observed: true },
    ]);
  });

  it('keeps each observed date in its own calendar year across the 2027/2028 boundary', () => {
    const entries = usFederalHolidays(2027);
    expect(entries.filter(day => day.observed).map(day => day.date)).toEqual([
      '2027-06-18', '2027-07-05', '2027-12-24', '2027-12-31',
    ]);
    expect(entries.at(-1)).toEqual({ name: "New Year's Day", date: '2027-12-31', observed: true });
    const leapYear = usFederalHolidays(2028);
    expect(leapYear[0]).toEqual({ name: "New Year's Day", date: '2028-01-01' });
    expect(leapYear.filter(day => day.observed)).toEqual([
      { name: 'Veterans Day', date: '2028-11-10', observed: true },
    ]);
  });

  it('keeps both Veterans Day and its Monday observance in 2029', () => {
    expect(usFederalHolidays(2029).filter(day => day.name === 'Veterans Day')).toEqual([
      { date: '2029-11-11', name: 'Veterans Day' },
      { date: '2029-11-12', name: 'Veterans Day', observed: true },
    ]);
  });

  it('handles Sunday New Year and does not label dates before Juneteenth became federal', () => {
    expect(usFederalHolidays(2023).slice(0, 2)).toEqual([
      { name: "New Year's Day", date: '2023-01-01' },
      { name: "New Year's Day", date: '2023-01-02', observed: true },
    ]);
    expect(usFederalHolidays(2020).some(day => day.name.startsWith('Juneteenth'))).toBe(false);
    expect(usFederalHolidays(2021).filter(day => day.name.startsWith('Juneteenth')).map(day => day.date))
      .toEqual(['2021-06-18', '2021-06-19']);
  });
});
