/**
 * Money is always an integer number of cents. Never use floating point for money.
 *
 * Every function here throws on non-integer or unsafe input instead of rounding silently,
 * so a bug shows up as an error rather than as a wrong receipt.
 */

export type Cents = number;

export function assertCents(value: number, label = 'amount'): asserts value is Cents {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be an integer number of cents, got ${value}`);
  }
}

export function assertNonNegativeCents(value: number, label = 'amount'): asserts value is Cents {
  assertCents(value, label);
  if (value < 0) throw new RangeError(`${label} must not be negative, got ${value}`);
}

/**
 * Computes round_half_up(value * numerator / denominator) using BigInt, so large
 * intermediate products cannot lose precision. Works for negative values too
 * (half rounds away from zero).
 */
export function mulDivRound(value: number, numerator: number, denominator: number): number {
  assertCents(value, 'value');
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || denominator <= 0) {
    throw new RangeError(`invalid ratio ${numerator}/${denominator}`);
  }
  const product = BigInt(value) * BigInt(numerator);
  const d = BigInt(denominator);
  const negative = product < 0n;
  const abs = negative ? -product : product;
  let q = abs / d;
  const r = abs % d;
  if (r * 2n >= d) q += 1n;
  const result = Number(negative ? -q : q);
  assertCents(result, 'result');
  return result;
}

/** Basis points: 1 bp = 0.01%. 10000 bp = 100%. Used for percentage discounts. */
export const BASIS_POINTS = 10_000;

/** Parts per million: used for tax rates so rates like 8.917% (89170 ppm) are exact. */
export const PPM = 1_000_000;

export function percentOf(cents: Cents, basisPoints: number): Cents {
  return mulDivRound(cents, basisPoints, BASIS_POINTS);
}

/**
 * Splits `total` across `weights` proportionally, using the largest-remainder method, so
 * the parts are integers and always add up to exactly `total`. Ties go to the earlier index.
 * Used to spread a cart discount or tax across lines.
 */
export function allocate(total: Cents, weights: readonly number[]): Cents[] {
  assertCents(total, 'total');
  if (weights.length === 0) {
    if (total !== 0) throw new RangeError('cannot allocate a non-zero total across no weights');
    return [];
  }
  weights.forEach((w, i) => assertNonNegativeCents(w, `weight[${i}]`));
  const weightSum = weights.reduce((a, b) => a + b, 0);
  if (weightSum === 0) {
    if (total !== 0) throw new RangeError('cannot allocate a non-zero total across zero weights');
    return weights.map(() => 0);
  }
  const sign = total < 0 ? -1n : 1n;
  const absTotal = BigInt(Math.abs(total));
  const sum = BigInt(weightSum);
  const parts = weights.map((w) => (absTotal * BigInt(w)) / sum);
  const remainders = weights.map((w, i) => ({ i, r: (absTotal * BigInt(w)) % sum }));
  let leftover = absTotal - parts.reduce((a, b) => a + b, 0n);
  remainders.sort((a, b) => (b.r > a.r ? 1 : b.r < a.r ? -1 : a.i - b.i));
  for (const { i } of remainders) {
    if (leftover === 0n) break;
    parts[i] = (parts[i] as bigint) + 1n;
    leftover -= 1n;
  }
  return parts.map((p) => Number(p * sign));
}

/** Formats cents as US dollars, e.g. 123456 -> "$1,234.56", -500 -> "-$5.00". */
export function formatUsd(cents: Cents): string {
  assertCents(cents);
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100).toLocaleString('en-US');
  const rem = String(abs % 100).padStart(2, '0');
  return `${negative ? '-' : ''}$${dollars}.${rem}`;
}

/** Parses a user-typed dollar string ("12", "12.5", "$1,234.56") into cents. Returns null if invalid. */
export function parseUsd(input: string): Cents | null {
  const cleaned = input.trim().replace(/[$,\s]/g, '');
  const match = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const [, minus, whole, frac = ''] = match;
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents)) return null;
  return minus ? -cents : cents;
}
