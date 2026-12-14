import { describe, expect, it } from 'vitest';
import {
  DAY_CLOSING_FLAG_TEXT,
  STORE_HOURS_MARGIN_MINUTES,
  StoreHoursSchema,
  WEEKDAYS,
  formatDayHours,
  formatTimeOfDay,
  registerDayOutsideHours,
  storeHoursWindow,
  storeMinutesFrom,
  weekdayOfDate,
  type StoreHoursInput,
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
