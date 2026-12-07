import { describe, expect, it } from 'vitest';
import { formatDisplayDate, formatDisplayDateTime, formatDisplayDayDate, formatDisplayTime, formatUsd } from '../src/index.js';

describe('one format for dates, times and money (U-02)', () => {
  // 20:05 UTC on Dec 7 2026 is 2:05 PM in the store (America/Chicago, CST = UTC-6).
  const at = '2026-12-07T20:05:00.000Z';

  it('dates read "Dec 7, 2026" in the store time zone', () => {
    expect(formatDisplayDate(at)).toBe('Dec 7, 2026');
    expect(formatDisplayDate(new Date(at))).toBe('Dec 7, 2026');
    // 03:00 UTC on Dec 8 is still Dec 7 in the store.
    expect(formatDisplayDate('2026-12-08T03:00:00Z')).toBe('Dec 7, 2026');
  });

  it('times read "2:05 PM" with an ordinary space; date and time together "Dec 7, 2026, 2:05 PM"', () => {
    expect(formatDisplayTime(at)).toBe('2:05 PM');
    expect(formatDisplayDateTime(at)).toBe('Dec 7, 2026, 2:05 PM');
    expect(formatDisplayDateTime('2026-07-04T14:30:00Z')).toBe('Jul 4, 2026, 9:30 AM'); // CDT in summer
  });

  it('a calendar day (YYYY-MM-DD) is that day for everyone, and has no time', () => {
    expect(formatDisplayDate('2026-12-07')).toBe('Dec 7, 2026');
    expect(formatDisplayDate('2026-12-07', 'Pacific/Kiritimati')).toBe('Dec 7, 2026');
    expect(formatDisplayDateTime('2026-12-07')).toBe('Dec 7, 2026');
    expect(formatDisplayTime('2026-12-07')).toBe('Dec 7, 2026');
    expect(formatDisplayDayDate('2026-12-07')).toBe('Mon, Dec 7, 2026');
  });

  it('something that is not a date comes back unchanged, never "Invalid Date"', () => {
    expect(formatDisplayDate('soon')).toBe('soon');
    expect(formatDisplayDate('2026-02-30')).toBe('2026-02-30');
    expect(formatDisplayDateTime('')).toBe('');
    expect(formatDisplayTime(new Date(Number.NaN))).toBe('');
  });

  it('money reads "$1,234.50"', () => {
    expect(formatUsd(123450)).toBe('$1,234.50');
    expect(formatUsd(-500)).toBe('-$5.00');
  });
});
