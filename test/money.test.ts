import { describe, expect, it } from 'vitest';
import { allocate, assertCents, formatUsd, mulDivRound, parseUsd, percentOf } from '../src/money.js';

describe('money', () => {
  it('rejects non-integer cents', () => {
    expect(() => assertCents(1.5)).toThrow();
    expect(() => assertCents(Number.MAX_SAFE_INTEGER + 1)).toThrow();
    expect(() => assertCents(100)).not.toThrow();
  });

  it('rounds half up (away from zero)', () => {
    expect(mulDivRound(5, 1, 2)).toBe(3);
    expect(mulDivRound(-5, 1, 2)).toBe(-3);
    expect(mulDivRound(4, 1, 3)).toBe(1);
    expect(mulDivRound(100, 2, 3)).toBe(67);
  });

  it('does not lose precision on large intermediates', () => {
    expect(mulDivRound(9_000_000_000_000, 1_000_000, 1_000_000)).toBe(9_000_000_000_000);
  });

  it('percentOf uses basis points', () => {
    expect(percentOf(1999, 1000)).toBe(200); // 10% of 19.99 = 1.999 -> 2.00
    expect(percentOf(1000, 2500)).toBe(250);
  });

  it('allocate always sums to the total', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(-100, [1, 1, 1])).toEqual([-34, -33, -33]);
    expect(allocate(0, [0, 0])).toEqual([0, 0]);
    for (let total = 0; total < 500; total += 7) {
      const parts = allocate(total, [333, 1, 0, 17, 999]);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
      expect(parts[2]).toBe(0);
    }
  });

  it('allocate refuses to spread money over nothing', () => {
    expect(() => allocate(5, [])).toThrow();
    expect(() => allocate(5, [0, 0])).toThrow();
  });

  it('formats and parses USD', () => {
    expect(formatUsd(123456)).toBe('$1,234.56');
    expect(formatUsd(-500)).toBe('-$5.00');
    expect(formatUsd(7)).toBe('$0.07');
    expect(parseUsd('$1,234.56')).toBe(123456);
    expect(parseUsd('12.5')).toBe(1250);
    expect(parseUsd('12')).toBe(1200);
    expect(parseUsd('12.345')).toBeNull();
    expect(parseUsd('abc')).toBeNull();
  });
});
