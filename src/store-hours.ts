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

/** January first, as months are numbered (1 to 12). */
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;
/** The most days each month can have (February 29: only in a leap year). */
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;
/** Which of a month's weekdays: the first to the fifth, or -1 for the last. */
export const YEARLY_NTHS = [1, 2, 3, 4, 5, -1] as const;
export type YearlyNth = (typeof YEARLY_NTHS)[number];

const yearlyName = z.string().trim().min(1, 'Name the day, for example “Christmas Day”.').max(60);
const month = z.int().min(1).max(12);

/**
 * M-29 (owner D108): a day the store is closed every year, with its name. Either a date (New Year's Day,
 * January 1; Christmas Day, December 25) or a weekday of a month (Labor Day, the first Monday of
 * September; Thanksgiving, the fourth Thursday of November; `nth` -1 is the last one, as Memorial Day).
 * Day closings' check (D100) uses them exactly like the one-off closed dates. A day that falls on a Sunday
 * stays on that Sunday: nothing moves to a Monday unless a manager adds that date.
 */
export const StoreYearlyClosedDaySchema = z.discriminatedUnion('kind', [
  z
    .object({ kind: z.literal('date'), name: yearlyName, month, day: z.int().min(1).max(31) })
    .refine((d) => d.day <= MONTH_DAYS[d.month - 1]!, { message: 'that month has no such day', path: ['day'] }),
  z.object({
    kind: z.literal('weekday'),
    name: yearlyName,
    month,
    /** 0 = Sunday, as WEEKDAYS. */
    weekday: z.int().min(0).max(6),
    nth: z.literal(YEARLY_NTHS),
  }),
]);
export type StoreYearlyClosedDay = z.infer<typeof StoreYearlyClosedDaySchema>;
export type StoreYearlyClosedDayInput = z.input<typeof StoreYearlyClosedDaySchema>;

/** What makes two yearly days the same day (their names aside). */
const yearlyKey = (d: StoreYearlyClosedDay) => (d.kind === 'date' ? `date:${d.month}:${d.day}` : `weekday:${d.month}:${d.weekday}:${d.nth}`);

export const StoreHoursSchema = z
  .object({
    /** Sunday first; null: closed all day. */
    weekly: z.array(StoreDayHoursSchema.nullable()).length(7),
    closedDates: z
      .array(StoreClosedDateSchema)
      .max(200)
      .refine((list) => new Set(list.map((d) => d.date)).size === list.length, 'each closed date only once')
      .transform((list) => [...list].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))),
    /** M-29: the days closed every year. Missing (hours saved before M-29, an older back office): none. */
    yearlyClosed: z
      .array(StoreYearlyClosedDaySchema)
      .max(50)
      .default([])
      .refine((list) => new Set(list.map(yearlyKey)).size === list.length, 'each yearly day only once'),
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

/** M-29: the yearly closed day that falls on the calendar date `d` ("YYYY-MM-DD"), or null. */
export function yearlyClosedDayOn(list: readonly StoreYearlyClosedDay[], d: string): StoreYearlyClosedDay | null {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  const weekday = weekdayOfDate(d);
  const monthDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
  for (const rule of list) {
    if (rule.month !== m) continue;
    if (rule.kind === 'date' && rule.day === day) return rule;
    if (rule.kind === 'weekday' && rule.weekday === weekday && (rule.nth === -1 ? day + 7 > monthDays : Math.ceil(day / 7) === rule.nth)) return rule;
  }
  return null;
}

/** Why the store is closed on the date `d`: a one-off closed date first, then a day closed every year (M-29). */
export function closedDateOn(hours: StoreHours, d: string): { name: string } | null {
  // `?? []`: hours read from an api before M-29 have no yearly list.
  return hours.closedDates.find((c) => c.date === d) ?? yearlyClosedDayOn(hours.yearlyClosed ?? [], d);
}

const NTH_WORDS: Record<YearlyNth, string> = { 1: 'first', 2: 'second', 3: 'third', 4: 'fourth', 5: 'fifth', [-1]: 'last' };

/** "January 1", "the first Monday of September", "the last Monday of May". */
export function formatYearlyClosedDay(d: StoreYearlyClosedDay): string {
  return d.kind === 'date' ? `${MONTHS[d.month - 1]} ${d.day}` : `the ${NTH_WORDS[d.nth]} ${WEEKDAYS[d.weekday]} of ${MONTHS[d.month - 1]}`;
}

/**
 * The store's window on a store date, in minutes from that date's midnight (store time), the margin
 * included: from the opening less the margin to the close plus the margin (a close at or before the
 * open is the next morning). null when the store is closed that date.
 */
export function storeHoursWindow(hours: StoreHours, d: string, margin: number = STORE_HOURS_MARGIN_MINUTES): { from: number; to: number } | null {
  if (closedDateOn(hours, d)) return null;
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
 * with a moment (its opening, its receipts and cash records, its close) outside that date's window. A day
 * closed every year (M-29) counts as a closed date.
 * null when it is inside. The window is an interval, so the first and last moment decide.
 */
export function registerDayOutsideHours(
  hours: StoreHours,
  d: string,
  moments: readonly (string | Date)[],
  timeZone: string = STORE_TIME_ZONE,
  margin: number = STORE_HOURS_MARGIN_MINUTES,
): OutsideStoreHours | null {
  const closed = closedDateOn(hours, d);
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
