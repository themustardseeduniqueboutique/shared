import type { SaleRecord } from './schemas.js';
import { lineSign, signedTotalCents } from './exchange.js';
import { verifyGiftCards } from './giftcards.js';
import { verifyOrderPayments } from './orders.js';

/**
 * Checks that a sale, return or exchange record adds up. The API runs this on every synced
 * record and rejects any that don't, so a register bug can't put bad numbers in the books.
 *
 * This checks arithmetic and the record's internal consistency, not policy (it doesn't
 * re-decide whether a discount was allowed) and not other records (the API separately
 * checks returned lines against their original sales).
 * Returns a list of problems; an empty list means the record is consistent.
 *
 * Record rules (see exchange.ts): sold lines and returned lines; 'exchange' totals are
 * signed nets (sold minus returned); tenders add up to the signed total and share its sign.
 */
export function verifySaleRecord(sale: SaleRecord): string[] {
  const problems: string[] = [];
  const lineIds = new Set<string>();
  let soldCount = 0;
  let returnedCount = 0;

  for (const l of sale.lines) {
    const tag = `line ${l.lineId}`;
    if (lineIds.has(l.lineId)) problems.push(`${tag}: duplicate lineId`);
    lineIds.add(l.lineId);
    if (l.grossCents !== l.unitPriceCents * l.quantity) problems.push(`${tag}: gross != unit price x quantity`);
    if (l.lineDiscountCents + l.cartDiscountCents > l.grossCents) problems.push(`${tag}: discounts exceed gross`);
    if (l.netCents !== l.grossCents - l.lineDiscountCents - l.cartDiscountCents) problems.push(`${tag}: net is wrong`);
    if (l.totalCents !== l.netCents + l.taxCents) problems.push(`${tag}: total != net + tax`);

    const returned = lineSign(sale, l) < 0;
    if (returned) returnedCount += 1;
    else soldCount += 1;
    if (sale.kind === 'sale' && l.returned) problems.push(`${tag}: returned line on a sale (use kind "exchange")`);
    if (!returned && (l.originalLineId !== null || l.originalSaleId !== null)) problems.push(`${tag}: sold line points at an original sale`);
    if (returned) {
      // Either both references (a return by receipt) or neither (a no-receipt return).
      // Legacy 'return' records name the original sale on the record instead of each line.
      if (l.originalLineId === null && l.originalSaleId !== null) problems.push(`${tag}: returned line names a sale but not the sale line`);
      const originalSale = l.originalSaleId ?? (sale.kind === 'return' ? sale.originalSaleId : null);
      if (l.originalLineId !== null && originalSale === null) problems.push(`${tag}: returned line has no original sale`);
    }
  }
  if (sale.kind === 'exchange' && (!soldCount || !returnedCount)) {
    problems.push('an exchange needs at least one sold and one returned line');
  }

  const sum = <T>(xs: readonly T[], f: (x: T) => number) => xs.reduce((a, x) => a + f(x), 0);
  const sgn = (l: SaleRecord['lines'][number]) => (sale.kind === 'exchange' ? lineSign(sale, l) : 1);
  const subtotal = sum(sale.lines, (l) => sgn(l) * l.grossCents);
  const discounts = sum(sale.lines, (l) => sgn(l) * (l.lineDiscountCents + l.cartDiscountCents));
  const lineTax = sum(sale.lines, (l) => sgn(l) * l.taxCents);
  const taxLines = sum(sale.taxes, (t) => t.taxCents);

  if (sale.subtotalCents !== subtotal) problems.push('subtotal != sum of line gross');
  if (sale.discountTotalCents !== discounts) problems.push('discount total != sum of line discounts');
  if (sale.taxTotalCents !== lineTax) problems.push('tax total != sum of line tax');
  if (sale.taxTotalCents !== taxLines) problems.push('tax total != sum of tax lines');
  if (sale.totalCents !== subtotal - discounts + lineTax) problems.push('total != subtotal - discounts + tax');
  if (sale.kind !== 'exchange') {
    if ([sale.subtotalCents, sale.discountTotalCents, sale.taxTotalCents, sale.totalCents].some((v) => v < 0)) {
      problems.push(`negative totals are only allowed on an exchange`);
    }
    if (sale.taxes.some((t) => t.taxCents < 0 || t.taxableCents < 0)) problems.push('negative tax lines are only allowed on an exchange');
  }
  const rateIds = new Set<string>();
  for (const t of sale.taxes) {
    if (rateIds.has(t.taxRateId)) problems.push(`tax rate ${t.taxRateId} listed twice`);
    rateIds.add(t.taxRateId);
  }

  // Money that moved: positive = customer paid, negative = refunded.
  const expected = signedTotalCents(sale);
  const tendered = sum(sale.tenders, (t) => t.amountCents);
  if (tendered !== expected) problems.push(`tenders (${tendered}) != total (${expected})`);
  for (const t of sale.tenders) {
    if (expected >= 0 && t.amountCents < 0) problems.push(`tender ${t.id}: negative on a ${expected === 0 ? 'transaction with nothing to refund' : sale.kind}`);
    if (expected <= 0 && t.amountCents > 0) problems.push(`tender ${t.id}: positive on a ${expected === 0 ? 'transaction with nothing to pay' : sale.kind}`);
    if (t.type === 'card' && (!t.providerId || !t.processorRef)) {
      problems.push(`tender ${t.id}: card tender needs providerId and processorRef`);
    }
    if (t.originalProcessorRef !== null && (t.type !== 'card' || t.amountCents >= 0)) {
      problems.push(`tender ${t.id}: only card refunds can name an original card payment`);
    }
  }
  if (sale.changeDueCents > 0) {
    if (!sale.tenders.some((t) => t.type === 'cash')) problems.push('change due without a cash tender');
    else if (expected <= 0) problems.push('change due on a refund');
  }
  problems.push(...verifyGiftCards(sale), ...verifyOrderPayments(sale));
  return problems;
}
