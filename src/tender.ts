import { foldCashRounding } from './cash-rounding.js';
import { assertCents, assertNonNegativeCents, type Cents } from './money.js';

/**
 * 'online' = paid on the website (WooCommerce checkout: card, PayPal, etc.). Only the Online
 * Store register records it; a register can't refund it at the card terminal, so in-store
 * returns of web orders go to store credit, cash or a gift card (or are refunded on the website).
 *
 * 'check' = a paper check (Erply payment type CHECK, 42 in the last 12 months): the check number is
 * the tender's `reference`; no change is given; it goes in the drawer but never counts as cash on
 * the Z report; a refund of a check-paid purchase goes back as cash, store credit or a gift card.
 *
 * 'cash_rounding' = PAY-11 (cash-rounding.ts): the pennies a cash payment or refund was rounded by,
 * right after that cash tender, when the store rounds cash to 5¢ (off by default). Never chosen
 * by the cashier, never money in the drawer; its sign can differ from the transaction's.
 */
export const TENDER_TYPES = ['cash', 'card', 'gift_card', 'store_credit', 'points', 'deposit', 'online', 'check', 'cash_rounding'] as const;
export type TenderType = (typeof TENDER_TYPES)[number];

export interface AppliedTender {
  type: TenderType;
  /** Amount applied to the sale (or refunded, for returns). Never includes change. */
  amountCents: Cents;
}

export interface TenderSummary {
  paidCents: Cents;
  remainingCents: Cents;
  isFullyPaid: boolean;
}

/**
 * For a sale (total >= 0) tenders are positive. For a return (total < 0) tenders are
 * negative (money going back out). Overpayment is not allowed here: cash change is
 * handled by `applyCash` before the tender is recorded. Cash rounding counts with the cash
 * tender it follows (its own sign may differ).
 */
export function summarizeTenders(totalCents: Cents, tenders: readonly AppliedTender[]): TenderSummary {
  assertCents(totalCents, 'total');
  let paid = 0;
  for (const t of foldCashRounding(tenders)) {
    assertCents(t.amountCents, `${t.type} tender`);
    if (totalCents >= 0 ? t.amountCents < 0 : t.amountCents > 0) {
      throw new RangeError(`${t.type} tender has the wrong sign for this transaction`);
    }
    paid += t.amountCents;
  }
  const remaining = totalCents - paid;
  if (totalCents >= 0 ? remaining < 0 : remaining > 0) {
    throw new RangeError('tenders exceed the transaction total');
  }
  return { paidCents: paid, remainingCents: remaining, isFullyPaid: remaining === 0 };
}

/**
 * Customer hands over `tenderedCents` cash against `remainingCents` still due.
 * Returns how much is applied to the sale and how much change to give back.
 */
export function applyCash(remainingCents: Cents, tenderedCents: Cents): { appliedCents: Cents; changeCents: Cents } {
  assertNonNegativeCents(remainingCents, 'remaining');
  assertNonNegativeCents(tenderedCents, 'tendered');
  const applied = Math.min(remainingCents, tenderedCents);
  return { appliedCents: applied, changeCents: tenderedCents - applied };
}
