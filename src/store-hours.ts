import { z } from 'zod';
import { STORE_TIME_ZONE } from './promotions.js';

/**
 * E-14 S1-36 (owner D100, 2026-12-14): the store's opening hours, kept by the api (a manager or an
 * admin sets them in the back office, Settings → Opening hours). Day closings flags a register day
 * opened, used or closed outside them, or on a date the store is closed: a copy of a register's key can
 * send a whole made-up day (a Sunday the store was closed, "selling" gift cards for cash) that overlaps
 * none of the register's real days and shares no date with them. Until the hours are set, nothing is
 * flagged, and the back office says so.
 *
 * Times are the store's own (wall clock, STORE_TIME_ZONE). A close at or before the open is past
 * midnight (a late night ends the next morning).
 */

/**
 * The margin either side of the hours, in minutes: a register day may be opened up to an hour before
 * opening (counting the float before the doors open) and used and closed up to an hour after closing
 * (the last customer, counting the drawer and the bank deposit). Wider would let a made-up day hide in
 * the evening or early morning; narrower would flag a normal late close.
 */
export const STORE_HOURS_MARGIN_MINUTES = 60;

/** Sunday first, as `Date.getUTCDay()` counts them. */
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a time such as 09:30');
const realDate = (s: string) => {
  const d = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD').refine(realDate, 'must be a real date');

/** One day's hours: when the doors open and close (24-hour "HH:MM"). */
export const StoreDayHoursSchema = z.object({ open: time, close: time }).refine((h) => h.open !== h.close, { message: 'opening and closing times must differ' });
export type StoreDayHours = z.infer<typeof StoreDayHoursSchema>;

/** A date the store is closed (a holiday), with a name such as "Christmas Day". */
export const StoreClosedDateSchema = z.object({ date, name: z.string().trim().max(60).default('') });
export type StoreClosedDate = z.infer<typeof StoreClosedDateSchema>;

export const StoreHoursSchema = z
  .object({
    /** Sunday first; null: closed all day. */
    weekly: z.array(StoreDayHoursSchema.nullable()).length(7),
    closedDates: z
      .array(StoreClosedDateSchema)
      .max(200)
      .refine((list) => new Set(list.map((d) => d.date)).size === list.length, 'each closed date only once')
      .transform((list) => [...list].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))),
  })
  .refine((h) => h.weekly.some((d) => d !== null), { message: 'the store needs to be open at least one day a week', path: ['weekly'] });
export type StoreHours = z.infer<typeof StoreHoursSchema>;
export type StoreHoursInput = z.input<typeof StoreHoursSchema>;

/** GET /v1/store-hours: the hours, or null until a manager saves them, and who saved them last. */
export const StoreHoursStateSchema = z.object({
  hours: StoreHoursSchema.nullable(),
  marginMinutes: z.int().min(0),
  updatedAt: z.string().nullable(),
  updatedBy: z.string().nullable(),
});
export type StoreHoursState = z.infer<typeof StoreHoursStateSchema>;

/** Minutes after midnight of "HH:MM". */
export const minutesOfTime = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** "09:30" -> "9:30 AM", "00:00" -> "12:00 AM" (midnight), "12:15" -> "12:15 PM". */
export function formatTimeOfDay(t: string): string {
  const m = minutesOfTime(t);
  const h = Math.floor(m / 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "9:00 AM to 6:00 PM", or "closed". */
export const formatDayHours = (h: StoreDayHours | null): string => (h ? `${formatTimeOfDay(h.open)} to ${formatTimeOfDay(h.close)}` : 'closed');

/** The weekday (0 = Sunday) of a calendar date "YYYY-MM-DD". */
export const weekdayOfDate = (d: string): number => new Date(`${d}T12:00:00Z`).getUTCDay();

/**
 * The store's window on a store date, in minutes from that date's midnight (store time), the margin
 * included: from the opening less the margin to the close plus the margin (a close at or before the
 * open is the next morning). null when the store is closed that date.
 */
export function storeHoursWindow(hours: StoreHours, d: string, margin: number = STORE_HOURS_MARGIN_MINUTES): { from: number; to: number } | null {
  if (hours.closedDates.some((c) => c.date === d)) return null;
  const day = hours.weekly[weekdayOfDate(d)];
  if (!day) return null;
  const open = minutesOfTime(day.open);
  const close = minutesOfTime(day.close) + (minutesOfTime(day.close) <= open ? 1440 : 0);
  return { from: open - margin, to: close + margin };
}

const clocks = new Map<string, Intl.DateTimeFormat>();
function clockIn(timeZone: string): Intl.DateTimeFormat {
  let f = clocks.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    clocks.set(timeZone, f);
  }
  return f;
}

/**
 * Where a moment falls on the store's clock, counted from midnight (store time) of the store date `d`:
 * 0 to 1439 on that date, negative before it, 1440 and over after it. Seconds are dropped.
 */
export function storeMinutesFrom(d: string, at: string | Date, timeZone: string = STORE_TIME_ZONE): number {
  const parts = clockIn(timeZone).formatToParts(new Date(at));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? NaN);
  const local = Date.UTC(get('year'), get('month') - 1, get('day'));
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return Math.round((local - Date.UTC(y, m - 1, day)) / 86_400_000) * 1440 + (get('hour') % 24) * 60 + get('minute');
}

/** Why a register day is outside the hours. */
export type OutsideStoreHours =
  | { kind: 'closed_weekday'; weekday: number }
  | { kind: 'closed_date'; name: string }
  /** Its first and last moment (opening, receipts, cash records, close), and that date's hours. */
  | { kind: 'times'; first: string; last: string; hours: StoreDayHours };

/**
 * Whether a register day of the store date `d` is outside the hours: on a date the store is closed, or
 * with a moment (its opening, its receipts and cash records, its close) outside that date's window.
 * null when it is inside. The window is an interval, so the first and last moment decide.
 */
export function registerDayOutsideHours(
  hours: StoreHours,
  d: string,
  moments: readonly (string | Date)[],
  timeZone: string = STORE_TIME_ZONE,
  margin: number = STORE_HOURS_MARGIN_MINUTES,
): OutsideStoreHours | null {
  const closed = hours.closedDates.find((c) => c.date === d);
  if (closed) return { kind: 'closed_date', name: closed.name };
  const weekday = weekdayOfDate(d);
  const day = hours.weekly[weekday];
  if (!day) return { kind: 'closed_weekday', weekday };
  const window = storeHoursWindow(hours, d, margin)!;
  const times = moments.map((m) => new Date(m)).filter((m) => !Number.isNaN(m.getTime()));
  if (!times.length) return null;
  const first = new Date(Math.min(...times.map((t) => t.getTime())));
  const last = new Date(Math.max(...times.map((t) => t.getTime())));
  if (storeMinutesFrom(d, first, timeZone) < window.from || storeMinutesFrom(d, last, timeZone) > window.to) {
    return { kind: 'times', first: first.toISOString(), last: last.toISOString(), hours: day };
  }
  return null;
}
