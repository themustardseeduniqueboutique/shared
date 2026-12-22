import type { SaleKind, SaleLine, SaleRecord } from './schemas.js';

/**
 * Sales, returns and exchanges in one record format.
 *
 * One transaction can hold SOLD lines (items going out) and RETURNED lines (items coming
 * back, `returned: true`). Line amounts are always positive; a returned line reduces the
 * total. The record's kind says what it holds:
 *
 *   - 'sale'     only sold lines. Totals >= 0; tenders >= 0 (customer pays).
 *   - 'return'   only returned lines. Totals >= 0 and mean "amount refunded"; tenders <= 0.
 *                Older registers wrote return lines with `returned: false`: every line of a
 *                'return' record counts as returned, whatever its flag says.
 *   - 'exchange' both. subtotal / discounts / tax / total (and each tax line) are SIGNED
 *                nets: sold minus returned. total > 0 = the customer pays the difference,
 *                total < 0 = the store refunds it. Tenders sum to the signed total and all
 *                share its sign. An even swap has total 0 and no tenders.
 *
 * Returned lines point at what they return: `originalLineId` + `originalSaleId` (one
 * transaction may return items from several receipts). A returned line with neither is a
 * no-receipt return (manager-approved at the register; refunded to cash, store credit or a
 * gift card, never a card). Legacy 'return' records carry the original sale only on the
 * record (`SaleRecord.originalSaleId`), not on each line.
 *
 * Use these helpers (and `isReturnedLine` in customers.ts) instead of checking `kind`
 * directly, so all three kinds are handled.
 */

/** Same rule as `isReturnedLine` (customers.ts), for any line-like object. */
function returnedFlag(sale: { kind: SaleKind }, line: { returned?: boolean }): boolean {
  return sale.kind === 'return' || line.returned === true;
}

/** +1 for a sold line, -1 for a returned line (for adding up money and units). */
export function lineSign(sale: { kind: SaleKind }, line: { returned?: boolean }): 1 | -1 {
  return returnedFlag(sale, line) ? -1 : 1;
}

/** The sale this returned line came from (line field, or the record's for legacy returns). */
export function originalSaleIdOf(sale: Pick<SaleRecord, 'kind' | 'originalSaleId'>, line: Pick<SaleLine, 'returned' | 'originalSaleId' | 'originalLineId'>): string | null {
  if (!returnedFlag(sale, line) || line.originalLineId === null) return null;
  return line.originalSaleId ?? sale.originalSaleId;
}

/**
 * Money that changed hands, signed: positive = the customer paid the store, negative =
 * the store refunded the customer. Equals the sum of the tenders.
 */
export function signedTotalCents(sale: Pick<SaleRecord, 'kind' | 'totalCents'>): number {
  return sale.kind === 'return' ? -sale.totalCents : sale.totalCents;
}

export function soldLines<L extends { returned?: boolean }>(sale: { kind: SaleKind; lines: readonly L[] }): L[] {
  return sale.lines.filter((l) => !returnedFlag(sale, l));
}

export function returnedLines<L extends { returned?: boolean }>(sale: { kind: SaleKind; lines: readonly L[] }): L[] {
  return sale.lines.filter((l) => returnedFlag(sale, l));
}

/** The kind a transaction gets from what it holds. */
export function transactionKind(hasSold: boolean, hasReturned: boolean): SaleKind {
  if (hasSold && hasReturned) return 'exchange';
  return hasReturned ? 'return' : 'sale';
}

export interface LineAmounts {
  grossCents: number;
  lineDiscountCents: number;
  cartDiscountCents: number;
  /** Points discount share (M-22); missing = 0. */
  pointsDiscountCents?: number | undefined;
  netCents: number;
  taxCents: number;
  totalCents: number;
}

export interface TaxAmounts {
  taxRateId: string;
  name: string;
  ratePpm: number;
  taxableCents: number;
  taxCents: number;
}

export interface CombinedTotals {
  kind: SaleKind;
  subtotalCents: number;
  discountTotalCents: number;
  taxTotalCents: number;
  totalCents: number;
  taxes: TaxAmounts[];
}

const sumOf = (lines: readonly LineAmounts[], f: (l: LineAmounts) => number) => lines.reduce((a, l) => a + f(l), 0);

/**
 * Record totals for a transaction made of sold lines (priced with `priceCart`) and returned
 * lines (quoted from their original sales), following the rules at the top of this file.
 * Tax lines are netted per tax rate; the sold side's name and rate win when both have one.
 * A rate either side was taxed at keeps its line even when the two sides cancel ($0 taxable,
 * $0 tax): a later return of what an even exchange bought takes its rate's name from it.
 */
export function combineTotals(
  sold: { lines: readonly LineAmounts[]; taxes: readonly TaxAmounts[] },
  returned: { lines: readonly LineAmounts[]; taxes: readonly TaxAmounts[] },
): CombinedTotals {
  const kind = transactionKind(sold.lines.length > 0, returned.lines.length > 0);
  const side = (s: { lines: readonly LineAmounts[] }) => ({
    subtotal: sumOf(s.lines, (l) => l.grossCents),
    discounts: sumOf(s.lines, (l) => l.lineDiscountCents + l.cartDiscountCents + (l.pointsDiscountCents ?? 0)),
    tax: sumOf(s.lines, (l) => l.taxCents),
    total: sumOf(s.lines, (l) => l.totalCents),
  });
  const a = side(sold);
  const b = side(returned);
  if (kind !== 'exchange') {
    const only = kind === 'sale' ? { t: a, taxes: sold.taxes } : { t: b, taxes: returned.taxes };
    return {
      kind,
      subtotalCents: only.t.subtotal,
      discountTotalCents: only.t.discounts,
      taxTotalCents: only.t.tax,
      totalCents: only.t.total,
      taxes: mergeTaxes(only.taxes, []),
    };
  }
  return {
    kind,
    subtotalCents: a.subtotal - b.subtotal,
    discountTotalCents: a.discounts - b.discounts,
    taxTotalCents: a.tax - b.tax,
    totalCents: a.total - b.total,
    taxes: mergeTaxes(sold.taxes, returned.taxes),
  };
}

/**
 * Adds up tax lines per rate (plus side minus minus side). A rate that nets to nothing stays when
 * a side was taxed at it: an exchange of a $17.89 tee for another keeps the rate's $0 line, so the
 * record still says which rate, by what name, its lines were taxed at. Without it, a later return
 * of the new tee was quoted under "Tax" at 0% (quoteReturnLines takes names from the record's
 * tax lines). Only a line that was $0 on both sides already is dropped.
 */
function mergeTaxes(plus: readonly TaxAmounts[], minus: readonly TaxAmounts[]): TaxAmounts[] {
  const out = new Map<string, TaxAmounts>();
  const taxedAt = new Set<string>();
  const add = (t: TaxAmounts, sign: 1 | -1) => {
    if (t.taxableCents !== 0 || t.taxCents !== 0) taxedAt.add(t.taxRateId);
    const cur = out.get(t.taxRateId);
    if (cur) {
      cur.taxableCents += sign * t.taxableCents;
      cur.taxCents += sign * t.taxCents;
    } else {
      out.set(t.taxRateId, { taxRateId: t.taxRateId, name: t.name, ratePpm: t.ratePpm, taxableCents: sign * t.taxableCents, taxCents: sign * t.taxCents });
    }
  };
  plus.forEach((t) => add(t, 1));
  minus.forEach((t) => add(t, -1));
  return [...out.values()].filter((t) => t.taxCents !== 0 || t.taxableCents !== 0 || taxedAt.has(t.taxRateId));
}
