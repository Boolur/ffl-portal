import { describe, expect, it } from 'vitest';
import { usNationalDays } from './usNationalDays';

function names(date: string) {
  return usNationalDays(Number(date.slice(0, 4))).filter(day => day.date === date).map(day => day.name);
}

describe('U.S. national and cultural observances', () => {
  it.each([
    ['2026-02-14', "Valentine's Day"],
    ['2026-04-03', 'Good Friday'],
    ['2026-04-05', 'Easter Sunday'],
    ['2026-05-10', "Mother's Day"],
    ['2026-06-14', 'Flag Day'],
    ['2026-06-21', "Father's Day"],
    ['2026-09-11', 'Patriot Day'],
    ['2026-09-13', 'National Grandparents Day'],
    ['2026-09-17', 'Constitution Day and Citizenship Day'],
    ['2026-10-31', 'Halloween'],
    ['2026-11-03', 'Election Day'],
    ['2026-11-30', 'Cyber Monday'],
    ['2026-12-01', 'Giving Tuesday'],
    ['2026-12-24', 'Christmas Eve'],
    ['2026-12-31', "New Year's Eve"],
    ['2027-03-28', 'Easter Sunday'],
    ['2027-04-21', 'Administrative Professionals Day'],
    ['2027-10-15', "Boss's Day"],
    ['2028-02-29', 'Mardi Gras'],
    ['2028-05-09', 'Teacher Appreciation Day'],
    ['2028-12-03', 'First Sunday of Advent'],
    ['2032-11-02', 'Election Day'],
    ['2033-11-08', 'Election Day'],
    ['2038-04-25', 'Easter Sunday'],
  ])('places %s correctly for %s', (date, name) => {
    expect(names(date)).toContain(name);
  });

  it('retains distinct observances on the same day without adding federal holidays', () => {
    expect(names('2026-11-27')).toEqual(expect.arrayContaining(['Black Friday', 'Native American Heritage Day']));
    expect(names('2026-02-17')).toEqual(expect.arrayContaining(['Mardi Gras', 'Lunar New Year']));
    expect(names('2026-12-25')).toEqual([]);
    expect(names('2026-11-26')).toEqual([]);
    expect(names('2026-07-04')).toEqual([]);
  });

  it('uses first daytime dates and handles a second Ramadan start in one calendar year', () => {
    expect(names('2026-03-20')).toEqual(expect.arrayContaining(['Eid al-Fitr (estimated)', 'Nowruz (Pacific time)']));
    expect(names('2026-04-02')).toContain('Passover (first day)');
    expect(names('2026-09-12')).toContain('Rosh Hashanah');
    expect(names('2026-09-21')).toContain('Yom Kippur');
    expect(names('2026-11-08')).toContain('Diwali');
    expect(names('2026-12-05')).toContain('Hanukkah (first day)');
    expect(names('2027-03-23')).toContain('Purim');
    expect(names('2027-06-11')).toContain('Shavuot');
    expect(names('2028-10-05')).toContain('Sukkot (first day)');
    expect(usNationalDays(2030).filter(day => day.name.startsWith('Ramadan')).map(day => day.date))
      .toEqual(['2030-01-05', '2030-12-26']);
  });

  it('returns sorted civil day keys with no duplicate names per date', () => {
    for (let year = 2024; year <= 2040; year++) {
      const days = usNationalDays(year);
      const dates = days.map(day => day.date);
      expect(days.length).toBeGreaterThan(90);
      expect(dates).toEqual([...dates].sort());
      expect(new Set(days.map(day => day.date + day.name)).size).toBe(days.length);
      for (const date of dates) {
        expect(date.startsWith(year + '-')).toBe(true);
        expect(new Date(date + 'T00:00:00Z').toISOString().slice(0, 10)).toBe(date);
      }
    }
    expect(usNationalDays(Number.NaN)).toEqual([]);
  });
});
