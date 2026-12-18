// U.S. observances for the calendar, independent of federal holidays and office closures.
// https://www.law.cornell.edu/uscode/text/36/subtitle-I/part-A/chapter-1
// https://www.timeanddate.com/holidays/us/2026 and corresponding annual U.S. calendars
const fixed: [string, string][] = [
  ['01-06', 'Epiphany'],
  ['01-07', 'Orthodox Christmas'],
  ['01-13', 'Stephen Foster Memorial Day'],
  ['01-27', 'International Holocaust Remembrance Day'],
  ['02-01', 'National Freedom Day'],
  ['02-01', 'Black History Month begins'],
  ['02-02', 'Groundhog Day'],
  ['02-14', "Valentine's Day"],
  ['03-01', "Women's History Month begins"],
  ['03-08', "International Women's Day"],
  ['03-09', 'U.S. Hostage and Wrongful Detainee Day'],
  ['03-17', "St. Patrick's Day"],
  ['03-29', 'National Vietnam War Veterans Day'],
  ['03-30', "National Doctors' Day"],
  ['04-01', "April Fools' Day"],
  ['04-06', 'National Tartan Day'],
  ['04-09', 'National Former POW Recognition Day'],
  ['04-13', "Thomas Jefferson's Birthday"],
  ['04-22', 'Earth Day'],
  ['05-01', 'Law Day'],
  ['05-01', 'Loyalty Day'],
  ['05-01', 'Asian American and Pacific Islander Heritage Month begins'],
  ['05-01', 'Jewish American Heritage Month begins'],
  ['05-01', 'Military Appreciation Month begins'],
  ['05-05', 'Cinco de Mayo'],
  ['05-06', 'National Nurses Day'],
  ['05-08', 'Victory in Europe Day'],
  ['05-15', 'Peace Officers Memorial Day'],
  ['05-22', 'National Maritime Day'],
  ['05-25', "National Missing Children's Day"],
  ['06-01', 'Pride Month begins'],
  ['06-01', 'Caribbean American Heritage Month begins'],
  ['06-06', 'D-Day anniversary'],
  ['06-12', 'Loving Day'],
  ['06-14', 'Flag Day'],
  ['06-14', 'U.S. Army Birthday'],
  ['06-20', 'American Eagle Day'],
  ['07-16', 'National Atomic Veterans Day'],
  ['07-27', 'Korean War Veterans Armistice Day'],
  ['08-04', 'U.S. Coast Guard Birthday'],
  ['08-07', 'Purple Heart Day'],
  ['08-19', 'National Aviation Day'],
  ['08-26', "Women's Equality Day"],
  ['09-11', 'Patriot Day'],
  ['09-15', 'Hispanic Heritage Month begins'],
  ['09-17', 'Constitution Day and Citizenship Day'],
  ['09-18', 'U.S. Air Force Birthday'],
  ['09-21', 'International Day of Peace'],
  ['10-01', 'Choose Respect Day'],
  ['10-05', "World Teachers' Day"],
  ['10-06', 'German American Day'],
  ['10-09', 'Leif Erikson Day'],
  ['10-10', 'World Mental Health Day'],
  ['10-13', 'U.S. Navy Birthday'],
  ['10-15', 'White Cane Safety Day'],
  ['10-31', 'Halloween'],
  ['11-01', 'Native American Heritage Month begins'],
  ['11-01', "All Saints' Day"],
  ['11-02', 'Día de los Muertos'],
  ['11-02', "All Souls' Day"],
  ['11-10', 'U.S. Marine Corps Birthday'],
  ['12-06', 'St. Nicholas Day'],
  ['12-07', 'National Pearl Harbor Remembrance Day'],
  ['12-12', 'Our Lady of Guadalupe Day'],
  ['12-13', 'National Guard Birthday'],
  ['12-15', 'Bill of Rights Day'],
  ['12-17', 'Pan American Aviation Day'],
  ['12-17', 'Wright Brothers Day'],
  ['12-24', 'Christmas Eve'],
  ['12-26', 'Kwanzaa begins'],
  ['12-31', "New Year's Eve"],
];

// First daytime dates, including for observances that start at sundown the night before.
// Years outside the verified table still receive all fixed and rule-based days.
// U.S. dates from the annual calendars above. Nowruz uses the Pacific spring equinox.
// https://www.timeanddate.com/calendar/seasons.html?n=137
// Holi and Diwali through 2031, Pacific dates cross-checked with Pujadeep
// https://pujadeep.com/festivals/holi/dates/ and https://pujadeep.com/festivals/diwali/dates/
type CulturalDates = [
  lunarNewYear: string, holi: string, nowruz: string, passover: string,
  orthodoxEaster: string, diwali: string, hanukkah: string,
];
const cultural: Partial<Record<number, CulturalDates>> = {
  2024: ['02-10', '03-25', '03-19', '04-23', '05-05', '10-31', '12-26'],
  2025: ['01-29', '03-14', '03-20', '04-13', '04-20', '10-20', '12-15'],
  2026: ['02-17', '03-03', '03-20', '04-02', '04-12', '11-08', '12-05'],
  2027: ['02-06', '03-22', '03-20', '04-22', '05-02', '10-28', '12-25'],
  2028: ['01-26', '03-11', '03-19', '04-11', '04-16', '10-17', '12-13'],
  2029: ['02-13', '02-28', '03-20', '03-31', '04-08', '11-05', '12-02'],
  2030: ['02-03', '03-19', '03-20', '04-18', '04-28', '10-25', '12-21'],
  2031: ['01-23', '03-09', '03-20', '04-08', '04-13', '11-13', '12-10'],
};

// https://fiqhcouncil.org/calendar/ (Ramadan 1, Shawwal 1 and Dhu al-Hijjah 10).
// Local moon sightings may differ. A solar year can include two Ramadan starts.
const islamic: Partial<Record<number, [ramadan: string, fitr: string, adha: string, secondRamadan?: string]>> = {
  2024: ['03-11', '04-10', '06-16'],
  2025: ['03-01', '03-30', '06-06'],
  2026: ['02-18', '03-20', '05-27'],
  2027: ['02-08', '03-09', '05-16'],
  2028: ['01-28', '02-26', '05-05'],
  2029: ['01-16', '02-14', '04-24'],
  2030: ['01-05', '02-04', '04-13', '12-26'],
  2031: ['12-15', '01-24', '04-02'],
};

// Gregorian computus, adapted from https://aa.usno.navy.mil/faq/easter
// The result is a March day number. UTC normalizes March 32 to April 1.
function easterInMarch(year: number) {
  const century = Math.floor(year / 100);
  const cycle = year % 19;
  const correction = Math.trunc((century - 17) / 25);
  let moon = (century - Math.floor(century / 4) - Math.floor((century - correction) / 3) + 19 * cycle + 15) % 30;
  if (moon === 29 || (moon === 28 && cycle > 10)) moon--;
  const weekday = (year + Math.floor(year / 4) + moon + 2 - century + Math.floor(century / 4)) % 7;
  return 28 + moon - weekday;
}

export function usNationalDays(year: number): { date: string; name: string }[] {
  if (!Number.isInteger(year) || year < 1583 || year > 9999) return [];
  const days = fixed.map(([date, name]) => ({ date: year + '-' + date, name }));
  // UTC is only used for civil-date arithmetic, never as an event timestamp.
  const date = (month: number, day: number) => new Date(Date.UTC(year, month - 1, day));
  function add(month: number, day: number, name: string) {
    days.push({ date: date(month, day).toISOString().slice(0, 10), name });
  }
  function weekday(month: number, day: number, occurrence = 1) {
    return 1 + (day + 7 - date(month, 1).getUTCDay()) % 7 + 7 * (occurrence - 1);
  }
  function last(month: number, day: number) {
    const end = date(month + 1, 0);
    return end.getUTCDate() - (end.getUTCDay() + 7 - day) % 7;
  }

  add(2, weekday(2, 5), 'National Wear Red Day');
  add(3, weekday(3, 5), 'Employee Appreciation Day');
  add(3, weekday(3, 0, 2), 'Daylight saving time begins');
  // Wednesday of the last full Sunday–Saturday week in April.
  add(4, last(4, 6) - 3, 'Administrative Professionals Day');
  add(4, weekday(4, 4, 4), 'Take Our Daughters and Sons to Work Day');
  add(4, last(4, 5), 'National Arbor Day'); // https://www.arborday.org/celebrate/globe
  add(5, weekday(5, 4), 'National Day of Prayer');
  add(5, weekday(5, 0) + 2, 'Teacher Appreciation Day');
  add(5, weekday(5, 0, 2) - 2, 'Military Spouse Appreciation Day');
  add(5, weekday(5, 0, 2), "Mother's Day");
  add(5, weekday(5, 5, 3), 'National Defense Transportation Day');
  add(5, weekday(5, 6, 3), 'Armed Forces Day');
  add(6, weekday(6, 0, 3), "Father's Day");
  add(7, weekday(7, 0, 4), "Parents' Day");
  const laborDay = weekday(9, 1);
  add(9, laborDay + 5, 'Carl Garner Federal Lands Cleanup Day');
  add(9, laborDay + 6, 'National Grandparents Day');
  add(9, weekday(9, 5, 3), 'National POW/MIA Recognition Day');
  add(9, last(9, 0), "Gold Star Mother's Day");
  add(10, weekday(10, 1), 'Child Health Day');
  add(10, weekday(10, 1, 2), "Indigenous Peoples' Day");
  const bossDay = date(10, 16).getUTCDay();
  add(10, bossDay === 6 ? 15 : bossDay === 0 ? 17 : 16, "Boss's Day");

  add(11, weekday(11, 0), 'Daylight saving time ends');
  // Also marks the usual state/local election date in odd years.
  add(11, weekday(11, 1) + 1, 'Election Day'); // https://www.law.cornell.edu/uscode/text/2/7
  const thanksgiving = weekday(11, 4, 4);
  add(11, thanksgiving + 1, 'Native American Heritage Day');
  add(11, thanksgiving + 1, 'Black Friday');
  add(11, thanksgiving + 2, 'Small Business Saturday');
  add(11, thanksgiving + 4, 'Cyber Monday');
  add(11, thanksgiving + 5, 'Giving Tuesday');

  const easter = easterInMarch(year);
  add(3, easter - 47, 'Mardi Gras');
  add(3, easter - 46, 'Ash Wednesday');
  add(3, easter - 7, 'Palm Sunday');
  add(3, easter - 3, 'Maundy Thursday');
  add(3, easter - 2, 'Good Friday');
  add(3, easter - 1, 'Holy Saturday');
  add(3, easter, 'Easter Sunday');
  add(3, easter + 1, 'Easter Monday');
  add(3, easter + 39, 'Ascension Day');
  add(3, easter + 49, 'Pentecost');
  add(12, 3 - date(12, 3).getUTCDay(), 'First Sunday of Advent');

  const festivals = cultural[year];
  if (festivals) {
    const [lunarNewYear, holi, nowruz, passover, orthodoxEaster, diwali, hanukkah] = festivals;
    days.push(
      { date: year + '-' + lunarNewYear, name: 'Lunar New Year' },
      { date: year + '-' + holi, name: 'Holi' },
      { date: year + '-' + nowruz, name: 'Nowruz (Pacific time)' },
      { date: year + '-' + orthodoxEaster, name: 'Orthodox Easter' },
      { date: year + '-' + diwali, name: 'Diwali' },
      { date: year + '-' + hanukkah, name: 'Hanukkah (first day)' },
    );
    // These Hebrew dates have fixed intervals from 15 Nisan, even in leap years.
    const [month, day] = passover.split('-').map(Number);
    add(month, day - 30, 'Purim');
    add(month, day, 'Passover (first day)');
    add(month, day + 50, 'Shavuot');
    add(month, day + 163, 'Rosh Hashanah');
    add(month, day + 172, 'Yom Kippur');
    add(month, day + 177, 'Sukkot (first day)');
  }

  const lunar = islamic[year];
  if (lunar) {
    const [ramadan, fitr, adha, secondRamadan] = lunar;
    days.push(
      { date: year + '-' + ramadan, name: 'Ramadan begins (estimated)' },
      { date: year + '-' + fitr, name: 'Eid al-Fitr (estimated)' },
      { date: year + '-' + adha, name: 'Eid al-Adha (estimated)' },
    );
    if (secondRamadan) days.push({ date: year + '-' + secondRamadan, name: 'Ramadan begins (estimated)' });
  }
  return days.sort((a, b) => a.date.localeCompare(b.date));
}
