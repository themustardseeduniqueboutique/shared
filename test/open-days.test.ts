import { describe, expect, it } from 'vitest';
import { StoreHoursSchema, daysBetween, daysLate, layawayLastDay, openOn, returnLastDay, type StoreHours } from '../src/index.js';

/** CS-9, UN-520: last days, by the store's calendar and opening hours. Closed on Sundays, one Tuesday in January, and on New Year's Day. */
const day = { open: '10:00', close: '18:00' };
const hours: StoreHours = StoreHoursSchema.parse({ weekly: [null, day, day, day, day, day, day], closedDates: [{ date: '2027-02-02', name: 'Stock take' }], yearlyClosed: [{ kind: 'date', month: 1, day: 1, name: "New Year's Day" }] });

describe('a layaway’s last day', () => {
  it('is the last open day on or before the 60th', () => {
    expect(layawayLastDay('2026-12-30', 60, hours)).toBe('2027-02-27'); // day 60 is Sunday, Feb 28
    expect(layawayLastDay('2026-12-29', 60, hours)).toBe('2027-02-27'); // a Saturday
    expect(layawayLastDay('2026-12-04', 60, hours)).toBe('2027-02-01'); // day 60 is the closed Tuesday
    expect(layawayLastDay('2026-12-30', 60, null)).toBe('2027-02-28'); // no hours saved
  });
  it('is never before the day after it was made, however few days the store gives', () => {
    expect(layawayLastDay('2027-01-02', 1, hours)).toBe('2027-01-03'); // Saturday, one day to pay: the Sunday stays
  });
});

describe('the last day something can come back', () => {
  it('is the 30th day, or the next open day; no limit has none', () => {
    expect(returnLastDay('2026-12-30', 30, hours)).toBe('2027-01-29');
    expect(returnLastDay('2027-01-01', 30, hours)).toBe('2027-02-01'); // Sunday, Jan 31
    expect(returnLastDay('2027-01-03', 30, hours)).toBe('2027-02-03'); // the closed Tuesday
    expect(returnLastDay('2027-01-01', 30, null)).toBe('2027-01-31');
    expect(returnLastDay('2027-01-01', 0, hours)).toBeNull();
  });
  it('counts days on the calendar, not hours: late is the day after it', () => {
    expect(daysLate('2027-01-01', '2027-02-01', 30, hours)).toBeNull();
    expect(daysLate('2027-01-01', '2027-02-02', 30, hours)).toBe(32);
    expect(daysLate('2027-01-01', '2028-02-02', 0, hours)).toBeNull();
    // Over the clock change in March too.
    expect([daysBetween('2027-03-01', '2027-03-31'), daysBetween('2027-03-31', '2027-03-01')]).toEqual([30, 0]);
  });
  it('a store with no open day in sight has its days taken as they are', () => {
    const shut = StoreHoursSchema.parse({ weekly: [day, null, null, null, null, null, null], closedDates: Array.from({ length: 20 }, (_, i) => ({ date: new Date(Date.UTC(2027, 0, 3 + i * 7)).toISOString().slice(0, 10), name: '' })) });
    expect(openOn(shut, '2027-01-10')).toBe(false);
    expect(returnLastDay('2027-01-04', 7, shut)).toBe('2027-01-11');
  });
});
