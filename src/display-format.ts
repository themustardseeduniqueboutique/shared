import { STORE_TIME_ZONE } from './promotions.js';

/**
 * One way to show dates and times on every screen (plan U-02): "Dec 7, 2026", "2:05 PM",
 * "Dec 7, 2026, 2:05 PM". Money is `formatUsd` ("$1,234.50"). Times are the store's (America/Chicago),
 * so a register, a phone and an email all say the same thing.
 *
 * A date without a time ("2026-12-07", e.g. a due-by date or a birthday) is a calendar day: it is
 * shown as that day wherever the viewer is. Something that isn't a date comes back unchanged rather
 * than as "Invalid Date".
 */

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const cache = new Map<string, Intl.DateTimeFormat>();

function formatter(kind: 'date' | 'time' | 'dateTime' | 'weekday', timeZone: string): Intl.DateTimeFormat {
  const key = `${kind}|${timeZone}`;
  let f = cache.get(key);
  if (!f) {
    const date = { month: 'short', day: 'numeric', year: 'numeric' } as const;
    const time = { hour: 'numeric', minute: '2-digit' } as const;
    const options: Intl.DateTimeFormatOptions =
      kind === 'date' ? date : kind === 'time' ? time : kind === 'dateTime' ? { ...date, ...time } : { weekday: 'short', ...date };
    f = new Intl.DateTimeFormat('en-US', { ...options, timeZone });
    cache.set(key, f);
  }
  return f;
}

/** Newer ICU puts a narrow no-break space before AM/PM: keep an ordinary space (copy, paste, search). */
const tidy = (s: string) => s.replace(/[  ]/g, ' ');

function parse(value: string | Date): { at: Date; dateOnly: boolean } | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : { at: value, dateOnly: false };
  const s = value.trim();
  if (DATE_ONLY.test(s)) {
    const at = new Date(`${s}T12:00:00Z`);
    return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== s ? null : { at, dateOnly: true };
  }
  const at = new Date(s);
  return s && !Number.isNaN(at.getTime()) ? { at, dateOnly: false } : null;
}

/** What a value that isn't a date shows as: the text as typed, or nothing for a broken Date. */
const shown = (value: string | Date) => (value instanceof Date ? '' : String(value));

/** "Dec 7, 2026". */
export function formatDisplayDate(value: string | Date, timeZone: string = STORE_TIME_ZONE): string {
  const p = parse(value);
  if (!p) return shown(value);
  return tidy(formatter('date', p.dateOnly ? 'UTC' : timeZone).format(p.at));
}

/** "Mon, Dec 7, 2026" (a day people plan around: a due date, a pick-up day). */
export function formatDisplayDayDate(value: string | Date, timeZone: string = STORE_TIME_ZONE): string {
  const p = parse(value);
  if (!p) return shown(value);
  return tidy(formatter('weekday', p.dateOnly ? 'UTC' : timeZone).format(p.at));
}

/** "2:05 PM". A date without a time has none: it comes back as its date. */
export function formatDisplayTime(value: string | Date, timeZone: string = STORE_TIME_ZONE): string {
  const p = parse(value);
  if (!p) return shown(value);
  if (p.dateOnly) return formatDisplayDate(value, timeZone);
  return tidy(formatter('time', timeZone).format(p.at));
}

/** "Dec 7, 2026, 2:05 PM". */
export function formatDisplayDateTime(value: string | Date, timeZone: string = STORE_TIME_ZONE): string {
  const p = parse(value);
  if (!p) return shown(value);
  if (p.dateOnly) return formatDisplayDate(value, timeZone);
  return tidy(formatter('dateTime', timeZone).format(p.at));
}
