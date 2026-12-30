import type { SaleTender } from './schemas.js';

/**
 * PAY-11 cash rounding. Built OFF by default; the owner decides whether to use it (the state allows
 * the nearest nickel, tax worked out before: OTC, "End of Penny Production"). Pennies are no longer being minted (2025), and some US shops round cash to the nearest 5¢.
 * When the store turns it on (app setting `cashRoundingCents` = 5, sent to the registers in the
 * catalog pull):
 *  - Only cash is rounded, and only the cash payment that settles the balance. A partial cash
 *    payment is taken as entered. Each cash refund paid out is rounded the same way, so a full
 *    return gives back the cash the customer actually paid. Card, gift card, store credit,
 *    points, checks and the other payments are never rounded.
 *  - The amount goes to the nearest 5¢ by size: 1–2¢ down, 3–4¢ up. So 2.47 → 2.45 and
 *    2.48 → 2.50, and a refund of 2.48 → 2.50. A tie can't happen with whole cents.
 *  - The difference is a 'cash_rounding' tender placed right after the cash tender it rounds.
 *    The record still adds up to its exact total (tax is figured on the exact amounts). The
 *    cash tender holds the real cash, so the drawer, the Z report and over / short need no
 *    change. A positive rounding means the store took in less, or paid out more, than the exact
 *    amount. A negative one means the opposite.
 *
 * Code that compares or splits payments (verify's sign rules, refund shares, voids, the API's
 * refund-to-original-tender check) uses `foldCashRounding`. It adds each rounding back to its
 * cash tender, so the cash counts at its exact value.
 */

export const CASH_ROUNDING_TENDER = 'cash_rounding' as const;

/** The setting's values: 0 = off, 5 = round cash to the nearest 5¢. */
export const CASH_ROUNDING_STEPS = [0, 5] as const;
export type CashRoundingStep = (typeof CASH_ROUNDING_STEPS)[number];

/** The only step in use. Records are checked against it. */
export const CASH_ROUNDING_STEP = 5;

/**
 * `cents` to the nearest multiple of `step`, by size (half up). A refund (negative amount)
 * mirrors a sale. Step 0 leaves it unchanged.
 */
export function roundCashCents(cents: number, step: number = CASH_ROUNDING_STEP): number {
  if (!Number.isSafeInteger(cents)) throw new RangeError('cash amount must be a whole number of cents');
  if (!step) return cents;
  if (!Number.isSafeInteger(step) || step < 0) throw new RangeError('rounding step must be a whole number of cents');
  const size = Math.abs(cents);
  const rest = size % step;
  const rounded = rest * 2 >= step ? size - rest + step : size - rest;
  if (rounded === 0) return 0;
  return cents < 0 ? -rounded : rounded;
}

/**
 * Splits an exact cash amount (positive = taken in, negative = paid out) into the cash that
 * changes hands and the rounding tender's amount. cashCents + roundingCents = exactCents.
 * Step 0 (off): all cash, no rounding.
 */
export function splitCashRounding(exactCents: number, step: number): { cashCents: number; roundingCents: number } {
  const cashCents = roundCashCents(exactCents, step);
  return { cashCents, roundingCents: exactCents - cashCents };
}

/** True when `roundingCents` is what rounding gives for the cash tender it follows (and not 0). */
export function cashRoundingFits(cashCents: number, roundingCents: number, step: number = CASH_ROUNDING_STEP): boolean {
  if (!Number.isSafeInteger(cashCents) || !Number.isSafeInteger(roundingCents) || roundingCents === 0) return false;
  return roundCashCents(cashCents + roundingCents, step) === cashCents;
}

type TenderLike = Pick<SaleTender, 'type' | 'amountCents'>;

/**
 * The payments at their exact values: each rounding tender is added to the cash tender right
 * before it, and dropped. A rounding tender without a cash tender just before it is kept as it
 * is; `cashRoundingProblems` reports it.
 */
export function foldCashRounding<T extends TenderLike>(tenders: readonly T[]): T[] {
  const out: T[] = [];
  tenders.forEach((t, i) => {
    if (t.type === CASH_ROUNDING_TENDER && i > 0 && tenders[i - 1]!.type === 'cash') {
      const cash = out[out.length - 1]!;
      out[out.length - 1] = { ...cash, amountCents: cash.amountCents + t.amountCents };
    } else {
      out.push(t);
    }
  });
  return out;
}

/** The record's net rounding: positive = cash taken in was less, or paid out more, than exact. */
export function cashRoundingCents(tenders: readonly TenderLike[]): number {
  return tenders.reduce((a, t) => (t.type === CASH_ROUNDING_TENDER ? a + t.amountCents : a), 0);
}

/**
 * Checks the rounding tenders on a record (verifySaleRecord runs this). Each one must come right
 * after the cash tender it rounds, and must be what rounding to 5¢ gives for that cash. A rounding
 * tender is never linked to a card, an account or a check.
 */
export function cashRoundingProblems(tenders: readonly SaleTender[]): string[] {
  const problems: string[] = [];
  tenders.forEach((t, i) => {
    if (t.type !== CASH_ROUNDING_TENDER) return;
    const cash = i > 0 ? tenders[i - 1]! : null;
    if (!cash || cash.type !== 'cash') {
      problems.push(`tender ${t.id}: cash rounding must come right after the cash payment it rounds`);
    } else if (!cashRoundingFits(cash.amountCents, t.amountCents)) {
      problems.push(`tender ${t.id}: cash rounding of ${t.amountCents}¢ is not what rounding ${cash.amountCents + t.amountCents}¢ to the nearest 5¢ gives`);
    }
    if (t.providerId || t.processorRef || t.authCode || t.cardBrand || t.last4 || t.accountId || t.originalProcessorRef || t.reference) {
      problems.push(`tender ${t.id}: cash rounding carries no card, account or check details`);
    }
  });
  return problems;
}
