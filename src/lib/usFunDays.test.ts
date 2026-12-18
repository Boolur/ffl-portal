import { describe, expect, it } from 'vitest';
import { usFunDays } from './usFunDays';

describe('U.S. fun days', () => {
  it.each([[2026, 365], [2027, 365], [2028, 366], [2100, 365]])(
    'covers the calendar year %i without duplicate entries, rollovers or gaps',
    (year, total) => {
      const days = usFunDays(year);
      const expected = Array.from({ length: total }, (_, i) =>
        new Date(Date.UTC(year, 0, i + 1)).toISOString().slice(0, 10));
      expect([...new Set(days.map(day => day.date))]).toEqual(expected);
      expect(new Set(days.map(day => day.date + day.name)).size).toBe(days.length);
      expect(days.every(day => day.name.trim().length > 0)).toBe(true);
    },
  );

  it('keeps popular fixed dates and multiple celebrations on one date', () => {
    expect(usFunDays(2027)).toEqual(expect.arrayContaining([
      { date: '2027-02-09', name: 'National Pizza Day' },
      { date: '2027-03-14', name: 'Pi Day' },
      { date: '2027-03-14', name: 'National Potato Chip Day' },
      { date: '2027-04-17', name: 'National Mortgage Loan Officer Day' },
      { date: '2027-05-22', name: 'National Mortgage Processors Day' },
      { date: '2027-07-18', name: 'National Mortgage Brokers Day' },
      { date: '2027-08-26', name: 'National Dog Day' },
      { date: '2027-09-29', name: 'National Coffee Day' },
    ]));
  });

  it.each([
    ['National Clean Off Your Desk Day', '2026-01-12', '2027-01-11'],
    ['National Fun at Work Day', '2026-01-30', '2027-01-29'],
    ['National Donut Day', '2026-06-05', '2027-06-04'],
    ['Take Your Dog to Work Day', '2026-06-26', '2027-06-25'],
    ['National Ice Cream Day', '2026-07-19', '2027-07-18'],
    ['National Taco Day', '2026-10-06', '2027-10-05'],
    ['National Jukebox Day', '2026-11-25', '2027-11-24'],
    ['National Ugly Christmas Sweater Day', '2026-12-18', '2027-12-17'],
  ])('recalculates %s from the weekday rule', (name, first, second) => {
    expect(usFunDays(2026)).toContainEqual({ name, date: first });
    expect(usFunDays(2027)).toContainEqual({ name, date: second });
  });
});
