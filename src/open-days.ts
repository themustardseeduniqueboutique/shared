import { dayAfter } from './orders.js';
import { closedDateOn, weekdayOfDate, type StoreHours } from './store-hours.js';

/**
 * CS-9 (default, owner may change): a last day never falls on a day the store is closed, so nobody who kept to the rules
 * is late for it. One rule for the registers, the server and the website, going by the store's opening hours:
 *  - a layaway ("held for up to 60 days") is to be paid by the last open day on or before the 60th, so it never promises
 *    more than the policy does;
 *  - something can come back ("30 days from the purchase date") until the 30th day, or the next open day when the store is
 *    closed on it. UN-520: the days are the store's calendar days, not 24 hours each: what was bought in the evening can
 *    still come back on the evening of its last day.
 * With no hours saved, the days are taken as they are.
 */

/** A store closed longer than this in one go has its days taken as they are. */
const LOOK_DAYS = 31;

/** Is the store open at all on the date `d` ("YYYY-MM-DD")? */
export const openOn = (hours: StoreHours, d: string): boolean => hours.weekly[weekdayOfDate(d)] !== null && !closedDateOn(hours, d);

function openDayFrom(hours: StoreHours | null | undefined, d: string, step: 1 | -1, notBefore?: string): string {
  if (!hours) return d;
  for (let i = 0; i <= LOOK_DAYS; i++) {
    const day = dayAfter(d, i * step);
    if (notBefore !== undefined && day < notBefore) break;
    if (openOn(hours, day)) return day;
  }
  return d;
}

/** The day a layaway made on `madeOn` has to be paid by, with `days` days to pay. Never before the day after it was made. */
export const layawayLastDay = (madeOn: string, days: number, hours?: StoreHours | null): string => openDayFrom(hours, dayAfter(madeOn, days), -1, dayAfter(madeOn, 1));

/** The last day something sold on `soldOn` can come back; null when there is no limit (`windowDays` 0). */
export const returnLastDay = (soldOn: string, windowDays: number, hours?: StoreHours | null): string | null => (windowDays > 0 ? openDayFrom(hours, dayAfter(soldOn, windowDays), 1) : null);

/** The calendar days from one store day to another (0 when it isn't later). */
export const daysBetween = (from: string, to: string): number => Math.max(0, Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000));

/** How many days ago something was sold, when it comes back too late on the store day `today`; null when it is in time. */
export function daysLate(soldOn: string, today: string, windowDays: number, hours?: StoreHours | null): number | null {
  const last = returnLastDay(soldOn, windowDays, hours);
  return last !== null && today > last ? daysBetween(soldOn, today) : null;
}
