import {
  allocate,
  assertNonNegativeCents,
  mulDivRound,
  percentOf,
  PPM,
  BASIS_POINTS,
  type Cents,
} from './money.js';
import { pointsDiscountRoomCents, pointsDiscountShares } from './points-discount.js';

/**
 * Cart pricing. The register runs this offline, and the API runs the same code to
 * check every synced sale, so both sides always agree to the cent.
 *
 * Order of operations:
 *   1. gross = unit price x quantity
 *   2. line discount (percent of gross, or a fixed amount capped at gross)
 *   3. cart discount, spread across lines by their post-line-discount amount (lines marked
 *      `excludeFromCartDiscount`, e.g. items on a promotion, take no share of it)
 *   4. points discount (loyalty points used, M-22), spread across the items by their amount after
 *      steps 2-3; never on gift card or deposit lines (points-discount.ts)
 *   5. tax per rate on the summed taxable base, then spread back onto lines
 *
 * Tax is worked out once per rate on the summed taxable amount, not per line, and half a cent
 * or more rounds up. Oklahoma allows either (OAC 710:65-1-3: the third decimal over 4 rounds
 * up, per item or per invoice; looked up Dec 30, 2026). Rates are always data, never hardcoded.
 */

export type Discount =
  | { kind: 'percent'; basisPoints: number; reason?: string }
  | { kind: 'amount'; cents: Cents; reason?: string };

export interface CartLineInput {
  lineId: string;
  variantId: string;
  quantity: number;
  unitPriceCents: Cents;
  /** null = not taxable. */
  taxClassId: string | null;
  discount?: Discount | null;
  /**
   * True for a line that must not take part in the cart (order) discount, e.g. an item on a
   * promotion (promotions never stack, see promotions.ts). Its share goes to the other lines;
   * an amount discount is capped at what those lines are worth.
   */
  excludeFromCartDiscount?: boolean;
  /** Tax rates that don't apply to this line even though its tax class has them (a tax holiday, tax-holiday.ts). */
  untaxedRateIds?: readonly string[];
}

export interface TaxRate {
  id: string;
  name: string;
  /** Parts per million: 4.5% = 45000. */
  ratePpm: number;
  /** Tax classes this rate applies to. */
  taxClassIds: readonly string[];
}

/** One tax rate's part of a line's tax. */
export interface LineTax {
  taxRateId: string;
  taxCents: Cents;
}

export interface PricedLine {
  lineId: string;
  variantId: string;
  quantity: number;
  unitPriceCents: Cents;
  taxClassId: string | null;
  grossCents: Cents;
  lineDiscountCents: Cents;
  cartDiscountCents: Cents;
  /** The line's share of the points discount (0 when no points were used). */
  pointsDiscountCents: Cents;
  /** gross - line discount - cart discount - points discount */
  netCents: Cents;
  taxCents: Cents;
  /** net + tax */
  totalCents: Cents;
  /**
   * The line's tax by rate, for every rate that applies to it (sums to taxCents). Kept on the
   * sale so a return refunds each rate exactly (see returns.ts).
   */
  taxBreakdown: LineTax[];
}

export interface TaxLine {
  taxRateId: string;
  name: string;
  ratePpm: number;
  taxableCents: Cents;
  taxCents: Cents;
}

export interface CartTotals {
  subtotalCents: Cents;
  lineDiscountCents: Cents;
  cartDiscountCents: Cents;
  /** Loyalty points used as a discount (M-22); 0 when none. */
  pointsDiscountCents: Cents;
  /** Always printed on the receipt (pain point #1). Includes the points discount. */
  discountTotalCents: Cents;
  taxTotalCents: Cents;
  totalCents: Cents;
}

export interface PricedCart {
  lines: PricedLine[];
  taxes: TaxLine[];
  totals: CartTotals;
}

function validateDiscount(d: Discount, label: string): void {
  if (d.kind === 'percent') {
    if (!Number.isInteger(d.basisPoints) || d.basisPoints < 0 || d.basisPoints > BASIS_POINTS) {
      throw new RangeError(`${label}: percent discount must be 0-10000 basis points`);
    }
  } else {
    assertNonNegativeCents(d.cents, `${label} amount`);
  }
}

function discountAmount(base: Cents, d: Discount | null | undefined): Cents {
  if (!d) return 0;
  if (d.kind === 'percent') return percentOf(base, d.basisPoints);
  return Math.min(d.cents, base);
}

export interface PriceCartOptions {
  /**
   * Loyalty points used as a discount, in cents (M-22, points-discount.ts). Capped at what the items
   * that take points are worth after their other discounts; the amount applied is in
   * `totals.pointsDiscountCents`.
   */
  pointsDiscountCents?: Cents | null;
}

export function priceCart(
  lineInputs: readonly CartLineInput[],
  taxRates: readonly TaxRate[],
  cartDiscount?: Discount | null,
  options: PriceCartOptions = {},
): PricedCart {
  const seen = new Set<string>();
  for (const l of lineInputs) {
    if (seen.has(l.lineId)) throw new Error(`duplicate lineId ${l.lineId}`);
    seen.add(l.lineId);
    if (!Number.isSafeInteger(l.quantity) || l.quantity <= 0) {
      throw new RangeError(`line ${l.lineId}: quantity must be a positive integer`);
    }
    assertNonNegativeCents(l.unitPriceCents, `line ${l.lineId} unit price`);
    if (l.discount) validateDiscount(l.discount, `line ${l.lineId}`);
  }
  if (cartDiscount) validateDiscount(cartDiscount, 'cart discount');
  if (options.pointsDiscountCents != null) assertNonNegativeCents(options.pointsDiscountCents, 'points discount');
  for (const r of taxRates) {
    if (!Number.isInteger(r.ratePpm) || r.ratePpm < 0 || r.ratePpm > PPM) {
      throw new RangeError(`tax rate ${r.id}: ratePpm must be 0-1000000`);
    }
  }

  const gross = lineInputs.map((l) => mulDivRound(l.unitPriceCents, l.quantity, 1));
  const lineDisc = lineInputs.map((l, i) => discountAmount(gross[i]!, l.discount));
  const afterLine = gross.map((g, i) => g - lineDisc[i]!);
  const cartBase = afterLine.map((a, i) => (lineInputs[i]!.excludeFromCartDiscount ? 0 : a));
  const cartBaseSum = cartBase.reduce((a, b) => a + b, 0);
  const cartDiscTotal = discountAmount(cartBaseSum, cartDiscount);
  const cartDisc = allocate(cartDiscTotal, cartBase);
  const afterCart = afterLine.map((a, i) => a - cartDisc[i]!);
  const pointsLines = lineInputs.map((l, i) => ({ variantId: l.variantId, netCents: afterCart[i]! }));
  const pointsDisc = options.pointsDiscountCents
    ? pointsDiscountShares(Math.min(options.pointsDiscountCents, pointsDiscountRoomCents(pointsLines)), pointsLines)
    : lineInputs.map(() => 0);
  const net = afterCart.map((a, i) => a - pointsDisc[i]!);

  const lineTax = lineInputs.map(() => 0);
  const breakdown: LineTax[][] = lineInputs.map(() => []);
  const taxes: TaxLine[] = [];
  for (const rate of taxRates) {
    const applies = lineInputs.map(
      (l) => l.taxClassId !== null && rate.taxClassIds.includes(l.taxClassId) && !l.untaxedRateIds?.includes(rate.id),
    );
    const weights = net.map((n, i) => (applies[i] ? n : 0));
    const taxable = weights.reduce((a, b) => a + b, 0);
    if (taxable === 0) continue;
    const tax = mulDivRound(taxable, rate.ratePpm, PPM);
    allocate(tax, weights).forEach((t, i) => {
      lineTax[i] = lineTax[i]! + t;
      if (applies[i]) breakdown[i]!.push({ taxRateId: rate.id, taxCents: t });
    });
    taxes.push({
      taxRateId: rate.id,
      name: rate.name,
      ratePpm: rate.ratePpm,
      taxableCents: taxable,
      taxCents: tax,
    });
  }

  const lines: PricedLine[] = lineInputs.map((l, i) => ({
    lineId: l.lineId,
    variantId: l.variantId,
    quantity: l.quantity,
    unitPriceCents: l.unitPriceCents,
    taxClassId: l.taxClassId,
    grossCents: gross[i]!,
    lineDiscountCents: lineDisc[i]!,
    cartDiscountCents: cartDisc[i]!,
    pointsDiscountCents: pointsDisc[i]!,
    netCents: net[i]!,
    taxCents: lineTax[i]!,
    totalCents: net[i]! + lineTax[i]!,
    taxBreakdown: breakdown[i]!,
  }));

  const sum = (f: (l: PricedLine) => number) => lines.reduce((a, l) => a + f(l), 0);
  const lineDiscountCents = sum((l) => l.lineDiscountCents);
  const cartDiscountCents = sum((l) => l.cartDiscountCents);
  const pointsDiscountCents = sum((l) => l.pointsDiscountCents);
  const taxTotalCents = taxes.reduce((a, t) => a + t.taxCents, 0);
  const subtotalCents = sum((l) => l.grossCents);
  const discountTotalCents = lineDiscountCents + cartDiscountCents + pointsDiscountCents;
  return {
    lines,
    taxes,
    totals: {
      subtotalCents,
      lineDiscountCents,
      cartDiscountCents,
      pointsDiscountCents,
      discountTotalCents,
      taxTotalCents,
      totalCents: subtotalCents - discountTotalCents + taxTotalCents,
    },
  };
}

/**
 * How much to refund when returning `returnQty` units of a sold line, given that
 * `previouslyReturnedQty` units were already returned. Uses cumulative rounding so
 * that returning every unit, in any number of trips, refunds exactly what was paid.
 */
export function refundForLine(
  line: Pick<PricedLine, 'quantity' | 'netCents' | 'taxCents'>,
  returnQty: number,
  previouslyReturnedQty = 0,
): { netCents: Cents; taxCents: Cents; totalCents: Cents } {
  if (!Number.isInteger(returnQty) || returnQty <= 0) {
    throw new RangeError('returnQty must be a positive integer');
  }
  if (!Number.isInteger(previouslyReturnedQty) || previouslyReturnedQty < 0) {
    throw new RangeError('previouslyReturnedQty must be a non-negative integer');
  }
  if (previouslyReturnedQty + returnQty > line.quantity) {
    throw new RangeError('cannot return more units than were sold');
  }
  const upTo = (amount: Cents, q: number) => mulDivRound(amount, q, line.quantity);
  const after = previouslyReturnedQty + returnQty;
  const netCents = upTo(line.netCents, after) - upTo(line.netCents, previouslyReturnedQty);
  const taxCents = upTo(line.taxCents, after) - upTo(line.taxCents, previouslyReturnedQty);
  return { netCents, taxCents, totalCents: netCents + taxCents };
}
