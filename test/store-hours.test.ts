import { describe, expect, it } from 'vitest';
import {
  DAY_CLOSING_FLAG_TEXT,
  STORE_HOURS_MARGIN_MINUTES,
  StoreHoursSchema,
  StoreYearlyClosedDaySchema,
  WEEKDAYS,
  closedDateOn,
  formatDayHours,
  formatTimeOfDay,
  formatYearlyClosedDay,
  registerDayOutsideHours,
  storeHoursWindow,
  storeMinutesFrom,
  weekdayOfDate,
  yearlyClosedDayOn,
  type StoreHoursInput,
  type StoreYearlyClosedDayInput,
} from '../src/index.js';

/**
 * E-14 S1-36 (owner D100): the store's opening hours, and whether a register day is outside them. Made-up
 * hours: closed on Sundays, 10 to 6 on weekdays, 10 to 4 on Saturdays, Friday until 1 AM (a late night),
 * and closed on Christmas Day. Store time is Central (CST is UTC-6, CDT UTC-5).
 */
const input: StoreHoursInput = {
  weekly: [null, { open: '10:00', close: '18:00' }, { open: '10:00', close: '18:00' }, { open: '10:00', close: '18:00' }, { open: '10:00', close: '18:00' }, { open: '10:00', close: '01:00' }, { open: '10:00', close: '16:00' }],
  closedDates: [{ date: '2026-12-25', name: ' Christmas Day ' }, { date: '2026-12-24', name: 'Christmas Eve' }],
};
const hours = StoreHoursSchema.parse(input);

describe('opening hours: what can be saved', () => {
  it('keeps the week, trims the names and sorts the closed dates', () => {
    expect(hours.weekly[0]).toBeNull();
    expect(hours.closedDates).toEqual([
      { date: '2026-12-24', name: 'Christmas Eve' },
      { date: '2026-12-25', name: 'Christmas Day' },
    ]);
    expect(WEEKDAYS[weekdayOfDate('2026-12-13')]).toBe('Sunday');
    expect(WEEKDAYS[weekdayOfDate('2026-12-14')]).toBe('Monday');
  });

  it('refuses a time that is not one, the same open and close, a week with no open day, a date twice or a date that does not exist', () => {
    const bad = (change: Partial<StoreHoursInput>) => StoreHoursSchema.safeParse({ ...input, ...change }).success;
    expect(bad({ weekly: [null, { open: '9:00', close: '18:00' }, null, null, null, null, null] })).toBe(false);
    expect(bad({ weekly: [null, { open: '24:00', close: '18:00' }, null, null, null, null, null] })).toBe(false);
    expect(bad({ weekly: [null, { open: '10:00', close: '10:00' }, null, null, null, null, null] })).toBe(false);
    expect(bad({ weekly: [null, null, null, null, null, null, null] })).toBe(false);
    expect(bad({ weekly: [null, { open: '10:00', close: '18:00' }] })).toBe(false);
    expect(bad({ closedDates: [{ date: '2026-12-25', name: 'a' }, { date: '2026-12-25', name: 'b' }] })).toBe(false);
    expect(bad({ closedDates: [{ date: '2026-02-30', name: 'No such day' }] })).toBe(false);
    expect(bad({ closedDates: [{ date: '2026-12-25', name: 'x'.repeat(61) }] })).toBe(false);
    expect(bad({ weekly: [null, { open: '10:00', close: '18:00' }, null, null, null, null, null], closedDates: [] })).toBe(true);
  });

  it('reads in plain words', () => {
    expect(formatTimeOfDay('09:30')).toBe('9:30 AM');
    expect(formatTimeOfDay('00:00')).toBe('12:00 AM');
    expect(formatTimeOfDay('12:15')).toBe('12:15 PM');
    expect(formatTimeOfDay('18:00')).toBe('6:00 PM');
    expect(formatDayHours(hours.weekly[1]!)).toBe('10:00 AM to 6:00 PM');
    expect(formatDayHours(null)).toBe('closed');
  });
});

describe('opening hours: the window of a store date, an hour either side', () => {
  it('is the opening less an hour to the close plus an hour; a close before the open is the next morning', () => {
    expect(STORE_HOURS_MARGIN_MINUTES).toBe(60);
    expect(storeHoursWindow(hours, '2026-12-14')).toEqual({ from: 9 * 60, to: 19 * 60 }); // Monday 10 to 6
    expect(storeHoursWindow(hours, '2026-12-18')).toEqual({ from: 9 * 60, to: 26 * 60 }); // Friday 10 to 1 AM
    expect(storeHoursWindow(hours, '2026-12-13')).toBeNull(); // Sunday
    expect(storeHoursWindow(hours, '2026-12-25')).toBeNull(); // Christmas Day (a Friday)
  });

  it("counts a moment on the store's clock from the date's midnight, before it and after it, in winter and in summer", () => {
    expect(storeMinutesFrom('2026-12-14', '2026-12-14T15:30:00Z')).toBe(9 * 60 + 30); // 9:30 AM CST
    expect(storeMinutesFrom('2026-12-14', '2026-12-14T05:59:00Z')).toBe(-1); // 11:59 PM the day before
    expect(storeMinutesFrom('2026-12-14', '2026-12-15T07:00:00Z')).toBe(1440 + 60); // 1:00 AM the next day
    expect(storeMinutesFrom('2026-07-06', '2026-07-06T14:30:00Z')).toBe(9 * 60 + 30); // 9:30 AM CDT
    expect(storeMinutesFrom('2026-03-08', '2026-03-08T15:00:00Z')).toBe(10 * 60); // the day the clocks go forward
  });
});

describe('opening hours: a register day outside them', () => {
  const monday = '2026-12-14';
  const at = (local: string) => new Date(`${local}-06:00`).toISOString(); // CST

  it('a day inside the hours, and one opened an hour early and closed an hour late, is not', () => {
    expect(registerDayOutsideHours(hours, monday, [at('2026-12-14T09:40'), at('2026-12-14T10:15'), at('2026-12-14T18:20')])).toBeNull();
    expect(registerDayOutsideHours(hours, monday, [at('2026-12-14T09:00'), at('2026-12-14T19:00')])).toBeNull();
    expect(registerDayOutsideHours(hours, monday, [])).toBeNull();
  });

  it('opened before the margin, a receipt after it, or a close past it, is', () => {
    expect(registerDayOutsideHours(hours, monday, [at('2026-12-14T08:59'), at('2026-12-14T18:00')])).toEqual({
      kind: 'times',
      first: at('2026-12-14T08:59'),
      last: at('2026-12-14T18:00'),
      hours: { open: '10:00', close: '18:00' },
    });
    expect(registerDayOutsideHours(hours, monday, [at('2026-12-14T09:30'), at('2026-12-14T19:01'), at('2026-12-14T18:30')])).toMatchObject({ kind: 'times', last: at('2026-12-14T19:01') });
    expect(registerDayOutsideHours(hours, monday, [at('2026-12-14T09:30'), at('2026-12-15T02:00')])).toMatchObject({ kind: 'times' });
  });

  it('a Friday late night until 1 AM is inside until 2 AM', () => {
    expect(registerDayOutsideHours(hours, '2026-12-18', [at('2026-12-18T09:30'), at('2026-12-19T01:55')])).toBeNull();
    expect(registerDayOutsideHours(hours, '2026-12-18', [at('2026-12-18T09:30'), at('2026-12-19T02:05')])).toMatchObject({ kind: 'times' });
  });

  it('any day on a closed weekday or a closed date is, whatever its times', () => {
    expect(registerDayOutsideHours(hours, '2026-12-13', [at('2026-12-13T12:00')])).toEqual({ kind: 'closed_weekday', weekday: 0 });
    expect(registerDayOutsideHours(hours, '2026-12-25', [at('2026-12-25T12:00')])).toEqual({ kind: 'closed_date', name: 'Christmas Day' });
    expect(registerDayOutsideHours(hours, '2026-12-13', [])).toEqual({ kind: 'closed_weekday', weekday: 0 });
  });

  it('has words on Day closings, as do days of one register on one date', () => {
    expect(DAY_CLOSING_FLAG_TEXT.outside_opening_hours).toMatch(/^This day was opened, used or closed outside the store's opening hours \(from an hour before opening to an hour after closing\), or on a date the store is closed\./);
    expect(DAY_CLOSING_FLAG_TEXT.second_day_on_date).toMatch(/^This register had another day on the same date\. A register opens one day a date/);
    expect(DAY_CLOSING_FLAG_TEXT.second_day_on_date).toContain('say so in the manager note');
  });
});

describe('M-29 (owner D108): days closed every year', () => {
  /** Made-up: the five days the website lists, and a last Monday of May. */
  const yearly: StoreYearlyClosedDayInput[] = [
    { kind: 'date', name: " New Year's Day ", month: 1, day: 1 },
    { kind: 'date', name: 'Independence Day', month: 7, day: 4 },
    { kind: 'weekday', name: 'Labor Day', month: 9, weekday: 1, nth: 1 },
    { kind: 'weekday', name: 'Thanksgiving', month: 11, weekday: 4, nth: 4 },
    { kind: 'date', name: 'Christmas Day', month: 12, day: 25 },
    { kind: 'weekday', name: 'Memorial Day', month: 5, weekday: 1, nth: -1 },
  ];
  const withYearly = StoreHoursSchema.parse({ ...input, closedDates: [], yearlyClosed: yearly });
  const on = (d: string) => yearlyClosedDayOn(withYearly.yearlyClosed, d)?.name ?? null;

  it('saves a date or a weekday of a month, each named; hours saved before have none', () => {
    expect(hours.yearlyClosed).toEqual([]);
    expect(withYearly.yearlyClosed[0]).toEqual({ kind: 'date', name: "New Year's Day", month: 1, day: 1 });
    expect(withYearly.yearlyClosed[3]).toEqual({ kind: 'weekday', name: 'Thanksgiving', month: 11, weekday: 4, nth: 4 });
    expect(StoreYearlyClosedDaySchema.safeParse({ kind: 'date', name: 'Leap day', month: 2, day: 29 }).success).toBe(true);
  });

  it('refuses a day a month never has, a month or weekday that is not one, which-one outside first to fifth or last, no name, a long name, the same day twice, or more than 50', () => {
    const one = (d: object) => StoreYearlyClosedDaySchema.safeParse(d).success;
    expect(one({ kind: 'date', name: 'x', month: 2, day: 30 })).toBe(false);
    expect(one({ kind: 'date', name: 'x', month: 4, day: 31 })).toBe(false);
    expect(one({ kind: 'date', name: 'x', month: 13, day: 1 })).toBe(false);
    expect(one({ kind: 'date', name: 'x', month: 1, day: 0 })).toBe(false);
    expect(one({ kind: 'date', name: 'x', month: 1, day: 1.5 })).toBe(false);
    expect(one({ kind: 'weekday', name: 'x', month: 9, weekday: 7, nth: 1 })).toBe(false);
    for (const nth of [0, 6, -2, 1.5]) expect(one({ kind: 'weekday', name: 'x', month: 9, weekday: 1, nth })).toBe(false);
    expect(one({ kind: 'weekday', name: 'x', month: 9, weekday: 1, day: 1 })).toBe(false);
    expect(one({ kind: 'easter', name: 'x', month: 4 })).toBe(false);
    expect(one({ kind: 'date', name: '   ', month: 1, day: 1 })).toBe(false);
    expect(one({ kind: 'date', name: 'x'.repeat(61), month: 1, day: 1 })).toBe(false);
    const hoursWith = (list: StoreYearlyClosedDayInput[]) => StoreHoursSchema.safeParse({ ...input, yearlyClosed: list }).success;
    expect(hoursWith([{ kind: 'date', name: 'A', month: 12, day: 25 }, { kind: 'date', name: 'B', month: 12, day: 25 }])).toBe(false);
    expect(hoursWith([{ kind: 'weekday', name: 'A', month: 9, weekday: 1, nth: 1 }, { kind: 'weekday', name: 'B', month: 9, weekday: 1, nth: 1 }])).toBe(false);
    // The same month and number as a date and as a weekday rule are different days.
    expect(hoursWith([{ kind: 'date', name: 'A', month: 9, day: 1 }, { kind: 'weekday', name: 'B', month: 9, weekday: 1, nth: 1 }])).toBe(true);
    const many = Array.from({ length: 51 }, (_, i): StoreYearlyClosedDayInput => ({ kind: 'date', name: `Day ${i}`, month: (i % 12) + 1, day: Math.floor(i / 12) + 1 }));
    expect(hoursWith(many.slice(0, 50))).toBe(true);
    expect(hoursWith(many)).toBe(false);
  });

  it('falls on its date every year; one that falls on a Sunday stays on the Sunday, nothing moves to the Monday', () => {
    expect(on('2027-01-01')).toBe("New Year's Day");
    expect(on('2026-12-25')).toBe('Christmas Day');
    expect(on('2022-12-25')).toBe('Christmas Day'); // a Sunday
    expect(WEEKDAYS[weekdayOfDate('2022-12-25')]).toBe('Sunday');
    expect(on('2022-12-26')).toBeNull(); // the Monday after: open
    expect(on('2027-07-04')).toBe('Independence Day'); // a Sunday
    expect(on('2027-07-05')).toBeNull();
    expect(on('2026-12-24')).toBeNull();
    expect(on('2026-01-25')).toBeNull(); // the 25th of another month
  });

  it('a weekday rule: the first Monday of September, the fourth Thursday of November, the last Monday of May', () => {
    expect(on('2025-09-01')).toBe('Labor Day'); // September 1 is a Monday
    expect(on('2026-09-07')).toBe('Labor Day');
    expect(on('2027-09-06')).toBe('Labor Day');
    expect(on('2025-09-08')).toBeNull(); // the second Monday
    expect(on('2026-11-26')).toBe('Thanksgiving');
    expect(on('2027-11-25')).toBe('Thanksgiving');
    expect(on('2024-11-28')).toBe('Thanksgiving');
    expect(on('2026-11-19')).toBeNull(); // the third Thursday
    expect(on('2026-11-27')).toBeNull(); // the Friday after
    expect(on('2026-05-25')).toBe('Memorial Day'); // the fourth Monday, and the last
    expect(on('2027-05-31')).toBe('Memorial Day'); // the fifth Monday
    expect(on('2027-05-24')).toBeNull(); // a fourth Monday that isn't the last
  });

  it('a fifth weekday or February 29 falls only in the years that have one', () => {
    const fifth = [{ kind: 'weekday', name: 'Fifth Monday', month: 2, weekday: 1, nth: 5 }, { kind: 'date', name: 'Leap day', month: 2, day: 29 }] as const;
    const list = fifth.map((d) => StoreYearlyClosedDaySchema.parse(d));
    // Every real date from February 1 to March 1.
    const febs = (year: number) => Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(year, 1, i + 1)).toISOString().slice(0, 10)).filter((d, i, all) => all.indexOf(d) === i && d <= `${year}-03-01`);
    expect(febs(2027).filter((d) => yearlyClosedDayOn(list, d))).toEqual([]); // 2027: no February 29; four Mondays
    expect(febs(2028).filter((d) => yearlyClosedDayOn(list, d))).toEqual(['2028-02-29']); // 2028: a Tuesday
    expect(yearlyClosedDayOn(list, '2044-02-29')?.name).toBe('Fifth Monday'); // a Monday: the fifth comes first in the list
  });

  it("Day closings' check treats them as closed dates: no window, a register day on one is flagged by its name; a one-off closed date's name comes first", () => {
    const thursday = '2026-11-26';
    const at = (local: string) => new Date(`${local}-06:00`).toISOString(); // CST
    expect(storeHoursWindow(hours, thursday)).toEqual({ from: 9 * 60, to: 19 * 60 });
    expect(storeHoursWindow(withYearly, thursday)).toBeNull();
    expect(storeHoursWindow(withYearly, '2026-11-27')).toEqual({ from: 9 * 60, to: 26 * 60 });
    expect(registerDayOutsideHours(withYearly, thursday, [at('2026-11-26T12:00')])).toEqual({ kind: 'closed_date', name: 'Thanksgiving' });
    expect(registerDayOutsideHours(withYearly, thursday, [])).toEqual({ kind: 'closed_date', name: 'Thanksgiving' });
    expect(registerDayOutsideHours(withYearly, '2026-11-27', [at('2026-11-27T12:00')])).toBeNull();
    const both = StoreHoursSchema.parse({ ...input, closedDates: [{ date: thursday, name: 'Closed for the parade' }], yearlyClosed: yearly });
    expect(closedDateOn(both, thursday)).toEqual({ date: thursday, name: 'Closed for the parade' });
    expect(registerDayOutsideHours(both, thursday, [at('2026-11-26T12:00')])).toEqual({ kind: 'closed_date', name: 'Closed for the parade' });
    expect(closedDateOn(both, '2026-12-25')).toMatchObject({ name: 'Christmas Day' });
    expect(closedDateOn(both, '2026-12-23')).toBeNull();
  });

  it('reads in plain words', () => {
    expect(withYearly.yearlyClosed.map(formatYearlyClosedDay)).toEqual([
      'January 1',
      'July 4',
      'the first Monday of September',
      'the fourth Thursday of November',
      'December 25',
      'the last Monday of May',
    ]);
    expect(formatYearlyClosedDay(StoreYearlyClosedDaySchema.parse({ kind: 'weekday', name: 'x', month: 3, weekday: 6, nth: 5 }))).toBe('the fifth Saturday of March');
  });
});
