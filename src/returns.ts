import { z } from 'zod';
import { allocate, mulDivRound, type Cents } from './money.js';
import type { LineTax } from './pricing.js';
import type { SaleLine, SaleRecord, SaleTender } from './schemas.js';
import type { TenderType } from './tender.js';
import { originalSaleIdOf, returnedLines, soldLines } from './exchange.js';
import { foldCashRounding } from './cash-rounding.js';
import { linePointsCents } from './points-discount.js';

/**
 * Returns: what each returned unit refunds (by tax rate), and which payments a refund goes
 * back to. The register quotes with these and the API checks with them, so they agree.
 *
 * 1. Tax by rate (QC Q7). A returned unit refunds its share of each tax rate that applied to
 *    its line, with cumulative rounding PER RATE, so returning everything (in any number of
 *    trips) gives back exactly each rate's tax and the sales-tax-by-rate report stays right.
 *    Lines carry `taxBreakdown` (written by priceCart since 2026-11-30); for older records
 *    `lineTaxBreakdown` works it out (exact in the common cases, see there).
 * 2. Where a refund goes (owner decision 2026-11-30): each part of a refund goes back to the
 *    payment it came from: card to the same card (by reference), points as points, store credit
 *    to store credit, gift card onto a gift card, cash as cash. `fundingOf` says what paid for a
 *    receipt's items (following exchanges back to the receipts they came from, to the first one)
 *    and `refundShares` splits what comes back now across those payments, cumulatively, so several
 *    partial returns add up to exactly what each payment paid. A part whose payment can't be
 *    traced is its own share, 'untraced', which goes back as cash or into credit only with a
 *    manager's approval, as a card's part does (QC Q169).
 */

type Line = SaleRecord['lines'][number];
const sum = <T>(xs: readonly T[], f: (x: T) => number) => xs.reduce((a, x) => a + f(x), 0);

// ---------------------------------------------------------------- tax by rate

interface RateTotals {
  taxRateId: string;
  taxableCents: number;
  taxCents: number;
}

/** A line's own breakdown when it is present and adds up to its tax. */
function ownBreakdown(l: Line): LineTax[] | null {
  if (!l.taxBreakdown.length) return null;
  return sum(l.taxBreakdown, (t) => t.taxCents) === l.taxCents ? l.taxBreakdown.map((t) => ({ ...t })) : null;
}

/**
 * Per-rate totals of the items SOLD on a record. A sale's tax lines are exactly that. An
 * exchange's tax lines are nets (sold minus returned), so the returned lines' breakdowns are
 * added back; null when a taxed returned line has no breakdown (can't be separated).
 */
function soldSideRates(record: SaleRecord): RateTotals[] | null {
  const rates = new Map<string, RateTotals>(record.taxes.map((t) => [t.taxRateId, { taxRateId: t.taxRateId, taxableCents: t.taxableCents, taxCents: t.taxCents }]));
  if (record.kind === 'exchange') {
    for (const l of returnedLines(record)) {
      const b = ownBreakdown(l);
      if (!b) {
        if (l.taxCents > 0) return null;
        continue;
      }
      for (const t of b) {
        const r = rates.get(t.taxRateId) ?? { taxRateId: t.taxRateId, taxableCents: 0, taxCents: 0 };
        r.taxableCents += l.netCents;
        r.taxCents += t.taxCents;
        rates.set(t.taxRateId, r);
      }
    }
  }
  return [...rates.values()].filter((r) => r.taxCents > 0 || r.taxableCents > 0);
}

/**
 * Each SOLD line's tax by rate on `record` (lineId -> parts that add up to the line's tax).
 * Uses the line's own `taxBreakdown` when present; otherwise:
 *  - one rate on the sold items: all of a line's tax is that rate's (exact);
 *  - several rates: finds which tax classes each rate covered (the only group of classes whose
 *    lines' net adds up to the rate's taxable amount) and spreads the rate's tax over those
 *    lines the way priceCart does (exact whenever the classes can be told apart);
 *  - otherwise in proportion to each rate's tax (approximate; only old multi-class records).
 */
export function lineTaxBreakdown(record: SaleRecord): Map<string, LineTax[]> {
  const sold = soldLines(record);
  const out = new Map<string, LineTax[]>();
  const missing: Line[] = [];
  for (const l of sold) {
    const b = ownBreakdown(l);
    if (b) out.set(l.lineId, b);
    else if (l.taxCents === 0) out.set(l.lineId, []);
    else missing.push(l);
  }
  if (!missing.length) return out;

  const rates = soldSideRates(record) ?? [];
  const proportional = () => {
    const weights = rates.map((r) => Math.max(0, r.taxCents));
    for (const l of missing) {
      if (!rates.length || sum(weights, (w) => w) === 0) {
        out.set(l.lineId, [{ taxRateId: 'tax', taxCents: l.taxCents }]);
        continue;
      }
      out.set(
        l.lineId,
        allocate(l.taxCents, weights)
          .map((c, i) => ({ taxRateId: rates[i]!.taxRateId, taxCents: c }))
          .filter((t, i) => weights[i]! > 0 || t.taxCents > 0),
      );
    }
    return out;
  };
  if (rates.length <= 1) {
    for (const l of missing) out.set(l.lineId, [{ taxRateId: rates[0]?.taxRateId ?? 'tax', taxCents: l.taxCents }]);
    return out;
  }

  // Several rates: which tax classes did each one cover?
  const classes = [...new Set(sold.map((l) => l.taxClassId).filter((c): c is string => c !== null))];
  if (classes.length > 10) return proportional();
  const netOf = (subset: Set<string>) => sum(sold, (l) => (l.taxClassId !== null && subset.has(l.taxClassId) ? l.netCents : 0));
  const inferred = new Map<string, LineTax[]>(missing.map((l) => [l.lineId, []]));
  for (const r of rates) {
    const matches: Set<string>[] = [];
    for (let mask = 1; mask < 1 << classes.length; mask++) {
      const subset = new Set(classes.filter((_, i) => mask & (1 << i)));
      if (netOf(subset) === r.taxableCents) matches.push(subset);
    }
    if (matches.length !== 1) return proportional();
    const covered = matches[0]!;
    const weights = sold.map((l) => (l.taxClassId !== null && covered.has(l.taxClassId) ? l.netCents : 0));
    allocate(r.taxCents, weights).forEach((c, i) => {
      const l = sold[i]!;
      if (weights[i]! > 0 || c > 0) inferred.get(l.lineId)?.push({ taxRateId: r.taxRateId, taxCents: c });
    });
  }
  // The rebuilt parts must reproduce every line's recorded tax, or the guess was wrong.
  for (const l of missing) if (sum(inferred.get(l.lineId)!, (t) => t.taxCents) !== l.taxCents) return proportional();
  for (const [id, parts] of inferred) out.set(id, parts);
  return out;
}

export interface UnitsRefund {
  netCents: Cents;
  taxCents: Cents;
  totalCents: Cents;
  lineDiscountCents: Cents;
  cartDiscountCents: Cents;
  /** The units' share of the line's points discount (M-22): those points go back to the customer. */
  pointsDiscountCents: Cents;
  /** Tax refunded per rate (every rate that applied to the line, even at 0). */
  taxes: LineTax[];
}

/**
 * What returning `qty` units of a sold line refunds, when `prevQty` units already came back.
 * Net and each rate's tax use cumulative rounding, so every unit back (in any number of trips)
 * refunds exactly what was paid, rate by rate. With one tax rate this is exactly `refundForLine`.
 *
 * The discounts on those units (line, order and points share) are running totals too
 * (`discountsThrough`): each trip carries the discounts of `prevQty + qty` units less those of
 * `prevQty` units. So returning every unit, in any number of trips, gives back exactly the line's
 * discounts, the points share included (QC Q81: a cut made per trip used to leave points behind);
 * no trip's discount is ever negative; and each trip's discounts plus its net are its units' price.
 */
export function refundForUnits(line: Line, breakdown: readonly LineTax[], qty: number, prevQty = 0): UnitsRefund {
  if (!Number.isInteger(qty) || qty <= 0) throw new RangeError('return quantity must be a positive integer');
  if (!Number.isInteger(prevQty) || prevQty < 0) throw new RangeError('previously returned quantity must be a non-negative integer');
  if (prevQty + qty > line.quantity) throw new RangeError('cannot return more units than were sold');
  const after = prevQty + qty;
  const part = (amount: number) => mulDivRound(amount, after, line.quantity) - mulDivRound(amount, prevQty, line.quantity);
  const netCents = part(line.netCents);
  const taxes = breakdown.map((t) => ({ taxRateId: t.taxRateId, taxCents: part(t.taxCents) }));
  const taxCents = breakdown.length ? sum(taxes, (t) => t.taxCents) : part(line.taxCents);
  const upTo = discountsThrough(line);
  const a = upTo(after);
  const b = upTo(prevQty);
  return {
    netCents,
    taxCents,
    totalCents: netCents + taxCents,
    lineDiscountCents: a.line - b.line,
    cartDiscountCents: a.cart - b.cart,
    pointsDiscountCents: a.points - b.points,
    taxes,
  };
}

/**
 * QC Q213: what returning `qty` units of a sold line refunds when the units returned before them are known only to
 * be some number from `fromPrev` to `toPrev`. A register that can't ask the server counts only its own returns, and
 * another register may have returned more. A share depends on that count (the first units round half up, the last
 * take what is left), so each amount here is the least it can be for any count in the range: the net, and each tax
 * rate's tax on its own. The discounts are those at the count that gives the least net, so the net and discounts
 * still make up the units' price. The API refuses a refund only when it is over the share at its own count, which is
 * one of these, so it never refuses this one. Several returns spread over registers this way never add up to more
 * than was paid. With one count in the range (`fromPrev === toPrev`) this is exactly `refundForUnits`.
 */
export function leastRefundForUnits(line: Line, breakdown: readonly LineTax[], qty: number, fromPrev: number, toPrev: number): UnitsRefund {
  if (!Number.isInteger(toPrev) || toPrev < fromPrev) throw new RangeError('the most units returned before must be a whole number, no fewer than the least');
  const exact = refundForUnits(line, breakdown, qty, fromPrev);
  let least = exact;
  let taxes = exact.taxes;
  let plainTax = exact.taxCents;
  for (let prev = fromPrev + 1; prev <= toPrev; prev++) {
    const r = refundForUnits(line, breakdown, qty, prev);
    if (r.netCents < least.netCents) least = r;
    taxes = taxes.map((t, i) => ({ taxRateId: t.taxRateId, taxCents: Math.min(t.taxCents, r.taxes[i]!.taxCents) }));
    plainTax = Math.min(plainTax, r.taxCents);
  }
  const taxCents = breakdown.length ? sum(taxes, (t) => t.taxCents) : plainTax;
  return { ...least, taxes, taxCents, totalCents: least.netCents + taxCents };
}

// ---------------------------------------------------------------- the last units (UN-107)

/**
 * UN-107: what earlier returns refunded for one sold line, each amount summed over their returned lines (the
 * server's books, every register's records, plus this register's returns it hasn't sent). `taxes` is null when a
 * return's split by tax rate isn't known (an older returned line whose breakdown doesn't add up to its tax).
 * `feeKept` is there when one of them kept a fee.
 */
export interface LineRefunded {
  /** Units returned. */
  qty: number;
  netCents: Cents;
  /** Tax refunded, every rate. */
  taxCents: Cents;
  /** Tax refunded per rate, or null when it isn't known. */
  taxes: LineTax[] | null;
  lineDiscountCents: Cents;
  cartDiscountCents: Cents;
  pointsDiscountCents: Cents;
  /**
   * One of the returns kept a fee (a restocking fee: it refunded less than its units are worth at every count). The
   * fee stays kept: the line's last units take their share by units, not what is left (the api refuses more).
   */
  feeKept?: true;
}

const refundedCents = z.int().min(0).refine(Number.isSafeInteger, 'must be a safe integer');
/** The api's receipt lookup sends one per sold line that items came back from (`refunded`, UN-107). */
export const LineRefundedSchema = z.object({
  qty: z.int().min(0),
  netCents: refundedCents,
  taxCents: refundedCents,
  taxes: z.array(z.object({ taxRateId: z.string().min(1).max(64), taxCents: refundedCents })).max(20).nullable(),
  lineDiscountCents: refundedCents,
  cartDiscountCents: refundedCents,
  pointsDiscountCents: refundedCents,
  feeKept: z.literal(true).optional(),
});

/** Nothing refunded yet (no unit of the line back). */
const NOTHING_REFUNDED: LineRefunded = { qty: 0, netCents: 0, taxCents: 0, taxes: [], lineDiscountCents: 0, cartDiscountCents: 0, pointsDiscountCents: 0 };

/** A returned line's tax by rate, when its breakdown adds up to its tax (no tax at all: none by any rate). */
function returnedLineRates(l: Line): LineTax[] | null {
  if (!l.taxBreakdown.length) return l.taxCents === 0 ? [] : null;
  return ownBreakdown(l);
}

/** `so` (what a sold line refunded so far, or nothing yet) with returned line `l` added. A fee kept stays marked. */
export function addRefunded(so: LineRefunded | undefined, l: Line): LineRefunded {
  const rates = returnedLineRates(l);
  let taxes: LineTax[] | null = so ? so.taxes : [];
  if (taxes && rates) {
    const byRate = new Map(taxes.map((t) => [t.taxRateId, t.taxCents]));
    for (const t of rates) byRate.set(t.taxRateId, (byRate.get(t.taxRateId) ?? 0) + t.taxCents);
    taxes = [...byRate].map(([taxRateId, taxCents]) => ({ taxRateId, taxCents }));
  } else taxes = null;
  return {
    qty: (so?.qty ?? 0) + l.quantity,
    netCents: (so?.netCents ?? 0) + l.netCents,
    taxCents: (so?.taxCents ?? 0) + l.taxCents,
    taxes,
    lineDiscountCents: (so?.lineDiscountCents ?? 0) + l.lineDiscountCents,
    cartDiscountCents: (so?.cartDiscountCents ?? 0) + l.cartDiscountCents,
    pointsDiscountCents: (so?.pointsDiscountCents ?? 0) + linePointsCents(l),
    ...(so?.feeKept ? { feeKept: true as const } : {}),
  };
}

/**
 * UN-107: what the last `qty` units of a sold line refund when the units before them refunded `before`: what is left
 * of each amount, the net, each tax rate's tax and each discount (as `refundForUnits` counts the line's, so the
 * net and discounts still make up the units' price). Each return's share by units is rounded, and a register that
 * couldn't see the other registers' returns refunds the least share (QC Q213), so the shares alone can leave up to a
 * cent per amount behind once every unit is back. This gives it back. Null when `before` doesn't fit the line: not
 * every other unit, an amount over the line's, a tax rate the line doesn't have, its split by rate unknown on a line
 * with more than one rate, or amounts that don't make up the units' price. Null too when an earlier return kept a
 * fee on the line (`feeKept`): the fee stays kept. The share by units is quoted then.
 */
export function refundLeftForUnits(line: Line, breakdown: readonly LineTax[], qty: number, before: LineRefunded): UnitsRefund | null {
  if (before.feeKept) return null;
  if (!Number.isInteger(qty) || qty <= 0 || before.qty + qty !== line.quantity) return null;
  let taxes: LineTax[];
  if (!breakdown.length) taxes = [];
  else if (before.taxes) {
    if (before.taxes.some((t) => t.taxCents !== 0 && !breakdown.some((b) => b.taxRateId === t.taxRateId))) return null;
    taxes = breakdown.map((b) => ({ taxRateId: b.taxRateId, taxCents: b.taxCents - (before.taxes!.find((t) => t.taxRateId === b.taxRateId)?.taxCents ?? 0) }));
  } else if (breakdown.length === 1) taxes = [{ taxRateId: breakdown[0]!.taxRateId, taxCents: breakdown[0]!.taxCents - before.taxCents }];
  else return null;
  const netCents = line.netCents - before.netCents;
  const taxCents = breakdown.length ? sum(taxes, (t) => t.taxCents) : line.taxCents - before.taxCents;
  const all = discountsThrough(line)(line.quantity);
  const lineDiscountCents = all.line - before.lineDiscountCents;
  const cartDiscountCents = all.cart - before.cartDiscountCents;
  const pointsDiscountCents = all.points - before.pointsDiscountCents;
  if ([netCents, taxCents, lineDiscountCents, cartDiscountCents, pointsDiscountCents, ...taxes.map((t) => t.taxCents)].some((c) => c < 0)) return null;
  if (netCents + lineDiscountCents + cartDiscountCents + pointsDiscountCents !== line.unitPriceCents * qty) return null;
  return { netCents, taxCents, totalCents: netCents + taxCents, lineDiscountCents, cartDiscountCents, pointsDiscountCents, taxes };
}

/**
 * A sold line's discounts on its first `k` units, as running totals. `k` units' price less their
 * net (the same rounding as the net refunded) is what their discounts add up to. That is split in
 * two, the points share first and the rest in proportion, then the rest between the line discount
 * and the order discount the same way, each rounded half up. A split in two that way only ever grows
 * as the amount grows, so every part grows with `k` (a later trip never takes a discount back), and
 * all `quantity` units land exactly on the line's own discounts.
 */
function discountsThrough(line: Line): (k: number) => { line: number; cart: number; points: number } {
  const q = line.quantity;
  const all = (k: number) => Math.max(0, line.unitPriceCents * k - mulDivRound(line.netCents, k, q));
  const total = all(q);
  const points = Math.min(Math.max(0, linePointsCents(line)), total);
  const rest = total - points;
  const lineDiscount = Math.min(Math.max(0, line.lineDiscountCents), rest);
  return (k) => {
    const d = all(k);
    const p = total > 0 ? mulDivRound(points, d, total) : 0;
    const others = d - p;
    const l = rest > 0 ? mulDivRound(lineDiscount, others, rest) : 0;
    return { line: l, cart: others - l, points: p };
  };
}

export interface ReturnPick {
  /** The sold line on the original receipt. */
  originalLineId: string;
  quantity: number;
  /** One of the register's return reasons. */
  reason?: string | null;
  /** Id for the new returned line (made up when missing). */
  lineId?: string;
}

export interface ReturnQuote {
  /** Returned lines (returned: true, positive amounts, pointing at the original). */
  lines: SaleLine[];
  /** Tax refunded per rate (positive). */
  taxes: SaleRecord['taxes'];
  subtotalCents: Cents;
  discountTotalCents: Cents;
  taxTotalCents: Cents;
  totalCents: Cents;
}

export interface QuoteReturnOptions {
  /**
   * QC Q213: `already` is only what this register knows came back (it can't reach the server, so it
   * counts only its own returns). Another register may have returned more of a line, up to what this
   * return leaves, so each line refunds the least its units can be worth for any of those counts
   * (`leastRefundForUnits`). The server then never refuses it. When the counts leave only one (this
   * return takes every unit left), the quote is the exact share, as without this option.
   */
  othersUnknown?: boolean;
  /**
   * UN-107: what earlier returns refunded for each sold line, from the same returns as `already` (the server's
   * `refunded`, plus this register's own it hasn't sent). The last units of a line then take what is left of each
   * amount (`refundLeftForUnits`), so the line refunds exactly what was paid once every unit is back. A line missing
   * here that already had units back, or whose count isn't `already`'s, is quoted by units, as without this.
   */
  refunded?: ReadonlyMap<string, LineRefunded>;
}

/**
 * Quotes returned lines against an original receipt: each picked unit refunds its exact share
 * (net, discounts, and tax rate by rate). `already` = units of each original line returned
 * before (all registers when known). Throws a readable error when a pick can't be returned.
 */
export function quoteReturnLines(original: SaleRecord, picks: readonly ReturnPick[], already: ReadonlyMap<string, number>, newId: () => string = () => globalThis.crypto.randomUUID(), options: QuoteReturnOptions = {}): ReturnQuote {
  if (original.kind === 'return') throw new Error(`Receipt ${original.receiptNumber} is a return; it can't be returned again.`);
  const breakdown = lineTaxBreakdown(original);
  const rateInfo = new Map(original.taxes.map((t) => [t.taxRateId, t]));
  const used = new Map(already);
  // What each line refunded before the pick in hand (UN-107): the given amounts, then this record's own picks. A line
  // not given had nothing back; if `already` says it had, what came back isn't known, and the line is quoted by units.
  const before = new Map(options.refunded ?? []);
  // Units of each line this record has still to return, the pick in hand included (the most others can have
  // returned before it is what that leaves; QC Q213).
  const toCome = new Map<string, number>();
  for (const p of picks) if (p.quantity > 0) toCome.set(p.originalLineId, (toCome.get(p.originalLineId) ?? 0) + p.quantity);
  const lines: SaleLine[] = [];
  for (const pick of picks) {
    if (!pick.quantity || pick.quantity <= 0) continue;
    const ol = soldLines(original).find((l) => l.lineId === pick.originalLineId);
    if (!ol) throw new Error(`That item is not on receipt ${original.receiptNumber}.`);
    const prev = used.get(ol.lineId) ?? 0;
    if (prev + pick.quantity > ol.quantity) {
      const left = Math.max(0, ol.quantity - prev);
      throw new Error(left ? `Only ${left} of "${ol.description}" can still be returned from ${original.receiptNumber}.` : `"${ol.description}" from ${original.receiptNumber} was already returned.`);
    }
    const rest = toCome.get(ol.lineId) ?? pick.quantity;
    toCome.set(ol.lineId, rest - pick.quantity);
    // The line's last units by this register's count and by what came back (refundLeftForUnits checks its count too),
    // so a count that disagrees with `already` is quoted by units.
    const so = options.refunded ? (before.get(ol.lineId) ?? NOTHING_REFUNDED) : null;
    const left = so && prev + pick.quantity === ol.quantity ? refundLeftForUnits(ol, breakdown.get(ol.lineId) ?? [], pick.quantity, so) : null;
    const r =
      left ??
      (options.othersUnknown
        ? leastRefundForUnits(ol, breakdown.get(ol.lineId) ?? [], pick.quantity, prev, Math.max(prev, ol.quantity - rest))
        : refundForUnits(ol, breakdown.get(ol.lineId) ?? [], pick.quantity, prev));
    used.set(ol.lineId, prev + pick.quantity);
    const line: SaleLine = {
      lineId: pick.lineId ?? newId(),
      variantId: ol.variantId,
      sku: ol.sku,
      description: ol.description,
      quantity: pick.quantity,
      unitPriceCents: ol.unitPriceCents,
      taxClassId: ol.taxClassId,
      grossCents: ol.unitPriceCents * pick.quantity,
      lineDiscountCents: r.lineDiscountCents,
      cartDiscountCents: r.cartDiscountCents,
      // Bought with points as a discount (M-22): the units' share comes back as points.
      ...(r.pointsDiscountCents > 0 ? { pointsDiscountCents: r.pointsDiscountCents } : {}),
      netCents: r.netCents,
      taxCents: r.taxCents,
      totalCents: r.totalCents,
      originalLineId: ol.lineId,
      returned: true,
      originalSaleId: original.id,
      // A gift card purchase comes back with its card code, so the API takes the value off that card.
      giftCardCode: ol.giftCardCode,
      originalUnitPriceCents: null,
      orderId: ol.orderId,
      taxBreakdown: r.taxes,
      returnReason: pick.reason?.trim() ? pick.reason.trim().slice(0, 60) : null,
      // Same promotion as when it was bought, so promotion reports net the return out.
      promotionId: ol.promotionId,
      discountLabel: ol.discountLabel,
      // Bought tax-free on a sales tax holiday: it refunds no tax (its breakdown is empty), and the
      // holiday report nets it out (tax-holiday.ts).
      ...(ol.taxHolidayId ? { taxHolidayId: ol.taxHolidayId } : {}),
    };
    lines.push(line);
    if (so) before.set(ol.lineId, addRefunded(so, line));
  }
  if (!lines.length) throw new Error('Choose at least one item to return.');
  return { lines, taxes: taxLinesFor(lines, rateInfo), ...lineTotals(lines) };
}

/** Per-rate tax lines for lines that carry breakdowns (names and rates from `rateInfo`). */
export function taxLinesFor(lines: readonly SaleLine[], rateInfo: ReadonlyMap<string, { name: string; ratePpm: number }>): SaleRecord['taxes'] {
  const byRate = new Map<string, { taxableCents: number; taxCents: number }>();
  for (const l of lines) {
    for (const t of l.taxBreakdown) {
      const cur = byRate.get(t.taxRateId) ?? { taxableCents: 0, taxCents: 0 };
      cur.taxableCents += l.netCents;
      cur.taxCents += t.taxCents;
      byRate.set(t.taxRateId, cur);
    }
  }
  return [...byRate]
    .filter(([, v]) => v.taxCents > 0 || v.taxableCents > 0)
    .map(([taxRateId, v]) => ({ taxRateId, name: rateInfo.get(taxRateId)?.name ?? 'Tax', ratePpm: rateInfo.get(taxRateId)?.ratePpm ?? 0, ...v }));
}

function lineTotals(lines: readonly SaleLine[]) {
  return {
    subtotalCents: sum(lines, (l) => l.grossCents),
    discountTotalCents: sum(lines, (l) => l.lineDiscountCents + l.cartDiscountCents + linePointsCents(l)),
    taxTotalCents: sum(lines, (l) => l.taxCents),
    totalCents: sum(lines, (l) => l.totalCents),
  };
}

// ---------------------------------------------------------------- where a refund goes

export interface FundingPart {
  /** The receipt the money was taken on. */
  saleId: string;
  /**
   * The payment (a positive tender), or null when it can't be traced: an exchange took the item
   * back without a receipt, or from a receipt that isn't available (an Erply receipt before the
   * D102 merge, another register's receipt while this one is offline, one the loader stopped
   * before: FUNDING_CHAIN_MAX), or the exchanges come back round to a receipt already in the chain.
   */
  tender: SaleTender | null;
  amountCents: Cents;
}

/**
 * QC Q169: the most receipts a loader (the API's loadFunding, the register's own chain while
 * offline) loads to follow an exchange back. Not a depth: an item exchanged any number of times is
 * followed to the receipt that took its money. It only stops a pathological chain (no real one comes
 * close); what lies past it can't be traced, which asks a manager (refundShares' 'untraced' share).
 */
export const FUNDING_CHAIN_MAX = 500;

/**
 * What paid for the items SOLD on `record` (their total with tax), by payment. A sale: its
 * payments. An exchange: what the customer paid on it, plus the value of the items it took back,
 * which was paid by THOSE items' original receipts (found with `resolve`), followed back to the
 * receipt that took the money however many exchanges came between (QC Q169: it stopped after 4,
 * so a card-paid item exchanged evenly 5 times read as untraced and went back in cash with no
 * manager). Each receipt is worked out once; an exchange that leads back to a receipt already being
 * worked out (a loop no register makes, but a damaged record could) stops there. Parts that can't
 * be traced have `tender: null`. The parts add up to the items' total.
 */
export function fundingOf(
  record: SaleRecord,
  resolve: (saleId: string) => SaleRecord | null | undefined,
  /** Ignored (the chain is followed to its first receipt); kept so a caller that still passes a depth builds. */
  _depth?: number,
): FundingPart[] {
  const done = new Map<string, FundingPart[]>();
  const open = new Set<string>();
  const ofId = (id: string): FundingPart[] => {
    // Already being worked out further up this chain: a loop, so it can't be traced.
    if (open.has(id)) return [];
    let parts = done.get(id);
    if (!parts) {
      const rec = resolve(id);
      parts = rec ? of(rec) : [];
      done.set(id, parts);
    }
    return parts;
  };
  const of = (rec: SaleRecord): FundingPart[] => {
    if (rec.kind === 'return') return [];
    const value = sum(soldLines(rec), (l) => l.totalCents);
    if (value <= 0) return [];
    // Cash rounding (PAY-11) counts with its cash tender: the cash part at its exact value.
    const own = foldCashRounding(rec.tenders)
      .filter((t) => t.amountCents > 0)
      .map((t) => ({ saleId: rec.id, tender: t, amountCents: t.amountCents }));
    const ownTotal = Math.min(value, sum(own, (p) => p.amountCents));
    const parts: FundingPart[] = ownTotal === sum(own, (p) => p.amountCents) ? own : scale(own, ownTotal);
    const carried = value - ownTotal;
    if (carried > 0) {
      // The rest was paid for with the value of the items this exchange took back.
      open.add(rec.id);
      const traced: FundingPart[] = [];
      for (const l of returnedLines(rec)) {
        if (l.totalCents <= 0) continue;
        const origId = originalSaleIdOf(rec, l);
        const origParts = origId ? ofId(origId) : [];
        if (!origParts.length) traced.push({ saleId: origId ?? rec.id, tender: null, amountCents: l.totalCents });
        else traced.push(...scale(origParts, l.totalCents));
      }
      open.delete(rec.id);
      if (sum(traced, (p) => p.amountCents) > 0) parts.push(...scale(traced, carried));
      else parts.push({ saleId: rec.id, tender: null, amountCents: carried });
    }
    return mergeParts(parts);
  };
  return of(record);
}

/** Spreads `total` over parts in proportion to their amounts (exact cents). */
function scale(parts: readonly FundingPart[], total: number): FundingPart[] {
  if (!parts.length) return [];
  return allocate(total, parts.map((p) => p.amountCents))
    .map((c, i) => ({ ...parts[i]!, amountCents: c }))
    .filter((p) => p.amountCents > 0);
}

function partKey(p: FundingPart) {
  return `${p.saleId}|${p.tender?.id ?? '-'}`;
}

function mergeParts(parts: readonly FundingPart[]): FundingPart[] {
  const out = new Map<string, FundingPart>();
  for (const p of parts) {
    const cur = out.get(partKey(p));
    if (cur) cur.amountCents += p.amountCents;
    else out.set(partKey(p), { ...p });
  }
  return [...out.values()];
}

/**
 * A share's kind: a payment's type; 'other' for value with no receipt here to trace (items without a
 * receipt, Erply receipts: their own rules); 'untraced' for a receipt's part whose payment can't be
 * traced (QC Q169: like a card's part, it goes back as cash or into credit only with a manager's
 * approval).
 */
export type ShareType = TenderType | 'other' | 'untraced';

/** QC Q169: the share of a receipt's value whose payment can't be traced (refundShares). */
export const UNTRACED_SHARE = { key: 'untraced', type: 'untraced' } as const satisfies { key: string; type: ShareType };

export interface RefundShare {
  /** Payments that refund to the same place share a key (e.g. one card payment, one customer's points). */
  key: string;
  type: ShareType;
  /** The original payment (card brand/last 4/reference, account id); null when not traceable. */
  tender: SaleTender | null;
  /** Receipts this part came from. */
  saleIds: string[];
  amountCents: Cents;
  /** A gift card payment's share: that payment, for the refund to name (`SaleTender.originalTender`, E-14 S1-24). */
  originalTender?: { saleId: string; tenderId: string };
}

/**
 * Where a payment's refund goes, as a grouping key. A gift card payment on a known receipt (`saleId`)
 * is its own share, keyed by that payment (`gift_card:<saleId>:<payment id>`), not by the number: a
 * store register sees only a card's last 4 on another register's receipt (E-14 S1-24), and two cards
 * ending the same way must not merge. A refund onto it names that payment (`originalTender`).
 */
export function shareKeyFor(t: SaleTender | null, saleId?: string | null): { key: string; type: ShareType } {
  if (!t) return { key: 'other', type: 'other' };
  switch (t.type) {
    case 'card':
      return { key: t.processorRef ? `card:${t.processorRef}` : `card:${t.id}`, type: 'card' };
    case 'cash':
    case 'cash_rounding': // normally folded into its cash tender first (foldCashRounding)
      return { key: 'cash', type: 'cash' };
    case 'gift_card':
      return { key: saleId ? giftCardShareKey(saleId, t.id) : `gift_card:${t.accountId ?? ''}`, type: 'gift_card' };
    case 'points':
    case 'store_credit':
      return { key: `${t.type}:${t.accountId ?? ''}`, type: t.type };
    default:
      // Paid online or with a layaway deposit: not refundable to that payment at a register.
      return { key: t.type, type: t.type };
  }
}

/** The share key of a gift card payment (`shareKeyFor`), and of a refund that names it (`originalTender`). */
export function giftCardShareKey(saleId: string, tenderId: string): string {
  return `gift_card:${saleId}:${tenderId}`;
}

export interface ReturnedFromReceipt {
  /** fundingOf(the receipt). */
  funding: readonly FundingPart[];
  /** Value (with tax) already refunded for items from this receipt, before this transaction. */
  returnedBeforeCents: number;
  /** Value (with tax) of the items from this receipt coming back on this transaction. */
  returnedNowCents: number;
}

/**
 * Splits what comes back now across the payments that paid for it. Each receipt's payments get
 * their share cumulatively (after minus before), so several partial returns of one receipt add
 * up to exactly what each payment paid. A receipt's value whose payment can't be traced (a part
 * with no payment, or more back than the receipt's items were worth) goes to the 'untraced' share
 * (QC Q169); no-receipt returns and Erply receipts (`noReceiptCents`, their own rules) to the
 * 'other' share. Shares add up to everything coming back.
 */
export function refundShares(receipts: readonly ReturnedFromReceipt[], noReceiptCents = 0): RefundShare[] {
  const groups = new Map<string, RefundShare>();
  const add = (t: SaleTender | null, saleId: string | null, cents: number, share: { key: string; type: ShareType } = shareKeyFor(t, t ? saleId : null)) => {
    if (cents <= 0) return;
    const { key, type } = share;
    const g = groups.get(key) ?? { key, type, tender: t, saleIds: [], amountCents: 0, ...(type === 'gift_card' && t && saleId ? { originalTender: { saleId, tenderId: t.id } } : {}) };
    g.amountCents += cents;
    if (saleId && !g.saleIds.includes(saleId)) g.saleIds.push(saleId);
    groups.set(key, g);
  };
  for (const r of receipts) {
    for (const x of refundPartsOf(r)) {
      const t = x.part?.tender ?? null;
      const saleId = x.part ? x.part.saleId : (r.funding[0]?.saleId ?? null);
      if (t) add(t, saleId, x.cents);
      else add(null, saleId, x.cents, UNTRACED_SHARE);
    }
  }
  add(null, null, noReceiptCents);
  return [...groups.values()];
}

/**
 * One receipt's part of `refundShares`, payment by payment: what comes back now from `r` for each
 * part of its funding (its cumulative share, rounding settled the same way), plus `part: null` for
 * value that can't be traced to its payments (more back than the receipt's items were worth).
 * The API uses it to tell the planned points share of a refund from money given back as points.
 */
export function refundPartsOf(r: ReturnedFromReceipt): { part: FundingPart | null; cents: Cents }[] {
  const now = r.returnedNowCents;
  if (now <= 0) return [];
  const value = sum(r.funding, (p) => p.amountCents);
  const before = Math.min(value, Math.max(0, r.returnedBeforeCents));
  const after = Math.min(value, before + now);
  // More back than the receipt's items were worth can't be traced to its payments.
  const out: { part: FundingPart | null; cents: Cents }[] = [{ part: null, cents: now - (after - before) }];
  if (after === before || value <= 0) return out.filter((x) => x.cents > 0);
  const parts = r.funding.map((p) => ({ p, cents: mulDivRound(p.amountCents, after, value) - mulDivRound(p.amountCents, before, value) }));
  // Each part is rounded on its own, so the parts can miss the total by a cent or two. A missing
  // cent goes to a points/store credit/gift card part first (value that must not leave as
  // money); an extra cent comes off cash first, then card (either kind). So rounding never pays out more
  // cash or card than the payments allow (the API checks this).
  let diff = after - before - sum(parts, (x) => x.cents);
  const rank = (x: (typeof parts)[number]) => {
    const t = shareKeyFor(x.p.tender).type;
    const order: ShareType[] = diff > 0 ? ['points', 'store_credit', 'gift_card', 'cash', 'card', 'card_other'] : ['cash', 'card', 'card_other'];
    const i = order.indexOf(t);
    return i < 0 ? order.length : i;
  };
  const order = [...parts].sort((a, b) => rank(a) - rank(b) || b.cents - a.cents);
  for (const x of order) {
    if (diff === 0) break;
    const step = diff > 0 ? diff : -Math.min(-diff, x.cents);
    x.cents += step;
    diff -= step;
  }
  for (const x of parts) out.push({ part: x.p, cents: x.cents });
  return out.filter((x) => x.cents > 0);
}
