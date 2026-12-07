import { allocate, mulDivRound, type Cents } from './money.js';
import { GIFT_CARD_VARIANT_ID } from './giftcards.js';
import { ORDER_PAYMENT_VARIANT_ID } from './orders.js';
import { lineSign, originalSaleIdOf, signedTotalCents, soldLines } from './exchange.js';
import { foldCashRounding } from './cash-rounding.js';
// returns.ts imports linePointsCents from here; both only call each other inside functions, so the cycle is safe.
import { lineTaxBreakdown, refundForUnits } from './returns.js';
import type { SaleRecord } from './schemas.js';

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
 *    never a deposit or payment toward a layaway or special order, never the website's shipping or
 *    fee lines (points come off the items, as on the old website and like an order discount there).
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
 *  - Returns: a returned line gives back its units' share of the points to the customer who used
 *    them (`returnedPointsShares`, cumulative like refundForUnits; `pointsToGiveBack` turns the cents
 *    into points, so returning everything gives back exactly the points used). The money refunded is
 *    the items' net and tax, which already leave the points out. A partial refund (a restocking fee,
 *    or less than the items' value, QC Q74) gives back the same fraction of the points as of the
 *    money, never more; the returned line records the share it gives back.
 *  - Older records and imported sales paid with points as a tender (type 'points'). They stay
 *    readable, and their returns refund the old way: as points, through the refund shares
 *    (returns.ts).
 */

/** The website's shipping line (woocommerce-integration.md §2). */
export const WEB_SHIPPING_VARIANT_ID = 'shipping';
/** The website's fee lines are `fee-<name>` (gift wrap, handling; woocommerce-integration.md §2). */
export const WEB_FEE_VARIANT_PREFIX = 'fee-';

/** A website shipping or fee line: a charge, not an item. */
export function isWebChargeLine(line: { variantId: string }): boolean {
  return line.variantId === WEB_SHIPPING_VARIANT_ID || line.variantId.startsWith(WEB_FEE_VARIANT_PREFIX);
}

/** Can this line take a share of a points discount? Items only: not a gift card, a deposit or payment toward an order, or the website's shipping or a fee. */
export function takesPointsDiscount(line: { variantId: string; giftCardCode?: string | null }): boolean {
  return line.variantId !== GIFT_CARD_VARIANT_ID && line.variantId !== ORDER_PAYMENT_VARIANT_ID && !line.giftCardCode && !isWebChargeLine(line);
}

function notItemName(line: { variantId: string }): string {
  if (line.variantId === ORDER_PAYMENT_VARIANT_ID) return 'a deposit';
  if (line.variantId === WEB_SHIPPING_VARIANT_ID) return 'shipping';
  if (isWebChargeLine(line)) return 'a fee';
  return 'a gift card';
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
    if (!takesPointsDiscount(l)) problems.push(`line ${l.lineId}: ${notItemName(l)} can't take a points discount`);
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

/**
 * The sold lines whose points share is not the rule's (QC Q84), with the share the record gives and
 * the rule's: the discount spread by `pointsDiscountShares` over the sold lines, each weighted by its
 * amount after its own discount and the order discount (its net plus its share), in the record's
 * order, as priceCart spreads it. Empty when the record has no points discount or follows the rule.
 * verifyPointsDiscount checks only the total, so a record could put more of the discount on taxed
 * items and less tax would be charged; the register spreads it by the rule exactly, the API refuses
 * another split from a register and flags one from the website that is more than a cent off on a line
 * (WooCommerce rounds on its own).
 */
export function pointsSharesOffRule(sale: Pick<SaleRecord, 'kind' | 'lines' | 'pointsDiscount'>): { lineId: string; sentCents: Cents; ruleCents: Cents }[] {
  const pd = pointsDiscountOf(sale);
  if (!pd) return [];
  const sold = soldLines(sale);
  let rule: Cents[];
  try {
    rule = pointsDiscountShares(pd.cents, sold.map((l) => ({ variantId: l.variantId, giftCardCode: l.giftCardCode, netCents: l.netCents + linePointsCents(l) })));
  } catch {
    // More than the items can take: no split can follow the rule (verifyPointsDiscount says why).
    rule = sold.map(() => 0);
  }
  return sold.flatMap((l, i) => (linePointsCents(l) === rule[i] ? [] : [{ lineId: l.lineId, sentCents: linePointsCents(l), ruleCents: rule[i]! }]));
}

/**
 * The points share each returned line of `sale` gives back (returned line id -> cents), for its lines
 * from `original` (M-22). A line's share is its units' share of the points (refundForUnits,
 * cumulative: `before` = units of each of `original`'s lines returned earlier, every register) times
 * the money refunded on the line over the full refund for those units: a full refund gives back the
 * whole share, a restocking fee or a partial refund the same fraction of the points as of the money
 * (QC Q74), never more. Units whose full refund is $0 (points paid all of it, no tax) give back their
 * whole share. Every line is 0 when the original used no points discount.
 */
export function returnedPointsShares(original: SaleRecord, before: ReadonlyMap<string, number>, sale: Pick<SaleRecord, 'kind' | 'lines' | 'originalSaleId'>): Map<string, Cents> {
  const out = new Map<string, Cents>();
  const pd = pointsDiscountOf(original);
  const sold = new Map(soldLines(original).map((l) => [l.lineId, l]));
  const breakdown = pd ? lineTaxBreakdown(original) : null;
  const used = new Map(before);
  for (const l of sale.lines) {
    if (lineSign(sale, l) > 0 || !l.originalLineId || originalSaleIdOf(sale, l) !== original.id) continue;
    const ol = sold.get(l.originalLineId);
    const prev = ol ? (used.get(ol.lineId) ?? 0) : 0;
    const units = ol ? Math.min(l.quantity, ol.quantity - prev) : 0;
    if (!breakdown || !ol || !linePointsCents(ol) || units <= 0) {
      out.set(l.lineId, 0);
      continue;
    }
    const full = refundForUnits(ol, breakdown.get(ol.lineId) ?? [], units, prev);
    used.set(ol.lineId, prev + units);
    out.set(l.lineId, full.totalCents > 0 ? mulDivRound(full.pointsDiscountCents, Math.min(Math.max(0, l.totalCents), full.totalCents), full.totalCents) : full.pointsDiscountCents);
  }
  return out;
}

/**
 * Points to give back for `nowCents` of `original`'s points discount coming back
 * (returnedPointsShares), when `beforeCents` came back on its earlier returns. Cumulative, so
 * returning everything at full refund, in any number of trips, gives back exactly the points used.
 * They go back to the customer who used them (the original's customer). 0 when the original used no
 * points discount (older records paid with a points tender refund through the refund shares).
 */
export function pointsToGiveBack(original: Pick<SaleRecord, 'pointsDiscount'>, beforeCents: Cents, nowCents: Cents): number {
  const pd = pointsDiscountOf(original);
  if (!pd || !(nowCents > 0)) return 0;
  const b = Math.min(Math.max(0, beforeCents), pd.cents);
  const a = Math.min(b + nowCents, pd.cents);
  return mulDivRound(pd.points, a, pd.cents) - mulDivRound(pd.points, b, pd.cents);
}
