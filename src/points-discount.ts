import { allocate, mulDivRound, type Cents } from './money.js';
import { GIFT_CARD_VARIANT_ID } from './giftcards.js';
import { ORDER_PAYMENT_VARIANT_ID } from './orders.js';
import { lineSign, originalSaleIdOf, signedTotalCents, soldLines } from './exchange.js';
import { foldCashRounding } from './cash-rounding.js';
import type { SaleLine, SaleRecord } from './schemas.js';

/**
 * Points as a discount (M-22, contract K1; owner decision D60: points lower the taxed price).
 *
 * When a customer uses loyalty points, the points come off the ITEMS before tax, like a store
 * discount, instead of paying part of the bill. A $20 taxable item with $5 of points is taxed on
 * $15. Gift cards and store credit stay payments and never lower tax.
 *
 * The rule, the same on the register, the website and the API:
 *  - Which lines take a share (`takesPointsDiscount`): the items sold on the transaction, taxable or
 *    tax-exempt, "no points" and "no discounts" items included. Never a gift card sale or reload,
 *    never a deposit or payment toward a layaway or special order.
 *  - How it is spread (`pointsDiscountShares`): in proportion to each line's amount after its own
 *    discount and the order discount, to the cent, by the largest remainder (ties go to the earlier
 *    line), the same `allocate` used for order discounts and tax. priceCart applies it after the
 *    order discount and before tax.
 *  - What the record says: `pointsDiscount { points, cents }`, `pointsRedeemed` = the same points,
 *    and each sold line's share in `pointsDiscountCents` (net = gross - line discount - order
 *    discount - points share). discountTotalCents includes the shares. There is no 'points' tender.
 *  - Points never turn into money. The discount can't be used on a transaction that pays money
 *    back (no negative payment: an exchange that refunds, or a pickup whose deposit is more than
 *    the discounted total), and at the register it can't take the total below what is already
 *    paid, e.g. a layaway's deposit at pickup (`maxPointsDiscountCents`).
 *  - Returns: a returned unit gives back its share of the points to the customer who used them
 *    (`pointsToGiveBack`, cumulative like refundForUnits, so returning everything gives back exactly
 *    the points used). The money refunded is the items' net and tax, which already leave the points
 *    out.
 *  - Older records and imported sales paid with points as a tender (type 'points'). They stay
 *    readable, and their returns refund the old way: as points, through the refund shares
 *    (returns.ts).
 */

/** Can this line take a share of a points discount? Items only: not a gift card, not a deposit or payment toward an order. */
export function takesPointsDiscount(line: { variantId: string; giftCardCode?: string | null }): boolean {
  return line.variantId !== GIFT_CARD_VARIANT_ID && line.variantId !== ORDER_PAYMENT_VARIANT_ID && !line.giftCardCode;
}

/** A line's points share in cents (0 on lines without one, and on records from before M-22). */
export function linePointsCents(line: { pointsDiscountCents?: number | undefined }): Cents {
  return line.pointsDiscountCents ?? 0;
}

/**
 * Each line's share of a `cents` points discount. `netCents` is the line's amount after its own
 * discount and the order discount (before points and tax); lines that can't take points
 * (`takesPointsDiscount`) get 0. Throws when the discount is more than those lines are worth.
 */
export function pointsDiscountShares(cents: Cents, lines: readonly { variantId: string; giftCardCode?: string | null; netCents: Cents }[]): Cents[] {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new RangeError(`points discount must be a non-negative number of cents, got ${cents}`);
  const weights = lines.map((l) => (takesPointsDiscount(l) ? Math.max(0, l.netCents) : 0));
  const room = weights.reduce((a, w) => a + w, 0);
  if (cents > room) throw new RangeError(`points discount ${cents} is more than the items it can apply to are worth (${room})`);
  return allocate(cents, weights);
}

/** What a points discount can come off: the items that take points, after their other discounts (cents). */
export function pointsDiscountRoomCents(lines: readonly { variantId: string; giftCardCode?: string | null; netCents: Cents; pointsDiscountCents?: number | undefined }[]): Cents {
  return lines.reduce((a, l) => a + (takesPointsDiscount(l) ? Math.max(0, l.netCents + linePointsCents(l)) : 0), 0);
}

/**
 * The most a points discount may take off, at most `maxCents`: the largest amount for which the
 * transaction's total, priced with that discount (`totalFor`), stays at or above `floorCents` (what
 * is already paid, so points never come back as money; 0 = nothing paid yet). Totals go down as the
 * discount grows (by the discount plus its tax), so this searches; the answer always meets the floor.
 */
export function maxPointsDiscountCents(maxCents: Cents, floorCents: Cents, totalFor: (cents: Cents) => Cents): Cents {
  if (!(maxCents > 0)) return 0;
  if (totalFor(maxCents) >= floorCents) return maxCents;
  if (totalFor(0) < floorCents) return 0;
  // total(lo) >= floor, total(hi) < floor
  let lo = 0;
  let hi = maxCents;
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (totalFor(mid) >= floorCents) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** The points discount on a record (null = none; records before M-22 have none). */
export function pointsDiscountOf(sale: Pick<SaleRecord, 'pointsDiscount'>): { points: number; cents: Cents } | null {
  const pd = sale.pointsDiscount;
  return pd && pd.cents > 0 && pd.points > 0 ? pd : null;
}

/**
 * Checks a record's points discount (part of verifySaleRecord): shares only on items, the sold
 * items' shares add up to `pointsDiscount.cents`, the same points in `pointsRedeemed`, a customer
 * to take them from, no points tender as well, and no money paid back to the customer (no
 * negative payment, cash rounding folded into its cash).
 */
export function verifyPointsDiscount(sale: SaleRecord): string[] {
  const problems: string[] = [];
  let soldShares = 0;
  for (const l of sale.lines) {
    const c = linePointsCents(l);
    if (c === 0) continue;
    if (!takesPointsDiscount(l)) problems.push(`line ${l.lineId}: ${l.variantId === ORDER_PAYMENT_VARIANT_ID ? 'a deposit' : 'a gift card'} can't take a points discount`);
    if (lineSign(sale, l) > 0) soldShares += c;
  }
  const pd = sale.pointsDiscount ?? null;
  if (!pd) {
    if (soldShares > 0) problems.push(`items carry a points discount (${soldShares}) but the record has no pointsDiscount`);
    return problems;
  }
  if (pd.cents !== soldShares) problems.push(`pointsDiscount.cents (${pd.cents}) != the items' points discount (${soldShares})`);
  if (sale.pointsRedeemed !== pd.points) problems.push(`pointsRedeemed (${sale.pointsRedeemed}) != pointsDiscount.points (${pd.points})`);
  if (!sale.customerId) problems.push('a points discount needs the customer whose points were used');
  if (sale.tenders.some((t) => t.type === 'points' && t.amountCents > 0)) problems.push('points were used as a discount and as a payment: use the discount only');
  // Money back on the same transaction (an exchange that refunds, or a pickup whose deposit is more
  // than the discounted total) would turn the points into money. Old-style points refunds don't count.
  const moneyBack = foldCashRounding(sale.tenders).some((t) => t.amountCents < 0 && t.type !== 'points');
  if (signedTotalCents(sale) < 0 || moneyBack) problems.push("a points discount can't be used when money goes back to the customer (points never come back as money)");
  return problems;
}

/** A sold line's points share for its first `units` units (cumulative, like refundForUnits). */
function shareOfUnits(line: Pick<SaleLine, 'quantity' | 'pointsDiscountCents'>, units: number): Cents {
  const c = linePointsCents(line);
  if (c === 0 || units <= 0) return 0;
  return mulDivRound(c, Math.min(units, line.quantity), line.quantity);
}

/** Points share (cents) of the units of `original`'s sold lines in `unitsByLine` (line id -> units returned). */
export function returnedPointsShareCents(original: Pick<SaleRecord, 'kind' | 'lines'>, unitsByLine: ReadonlyMap<string, number>): Cents {
  let c = 0;
  for (const l of soldLines(original)) c += shareOfUnits(l, unitsByLine.get(l.lineId) ?? 0);
  return c;
}

/** Units of each of `originalId`'s lines that `sale` returns (original line id -> units). */
export function unitsReturnedFrom(sale: Pick<SaleRecord, 'kind' | 'lines' | 'originalSaleId'>, originalId: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of sale.lines) {
    if (lineSign(sale, l) > 0 || !l.originalLineId) continue;
    if (originalSaleIdOf(sale, l) !== originalId) continue;
    out.set(l.originalLineId, (out.get(l.originalLineId) ?? 0) + l.quantity);
  }
  return out;
}

/**
 * Points to give back when units of `original`'s items come back: `before` = units of each of its
 * lines returned earlier, `now` = units returned on this transaction. Cumulative, so returning
 * everything (in any number of trips) gives back exactly the points used. 0 when the original used
 * no points discount (older records paid with a points tender and refund through the refund shares).
 * They go back to the customer who used them (the original's customer).
 */
export function pointsToGiveBack(
  original: Pick<SaleRecord, 'kind' | 'lines' | 'pointsDiscount'>,
  before: ReadonlyMap<string, number>,
  now: ReadonlyMap<string, number>,
): number {
  const pd = pointsDiscountOf(original);
  if (!pd) return 0;
  const after = new Map(before);
  for (const [lineId, units] of now) after.set(lineId, (after.get(lineId) ?? 0) + units);
  const b = Math.min(returnedPointsShareCents(original, before), pd.cents);
  const a = Math.min(returnedPointsShareCents(original, after), pd.cents);
  if (a <= b) return 0;
  return mulDivRound(pd.points, a, pd.cents) - mulDivRound(pd.points, b, pd.cents);
}
