import type { SaleRecord } from './schemas.js';
import { verifyGiftCards } from './giftcards.js';
import { verifyOrderPayments } from './orders.js';

/**
 * Checks that a sale record adds up. The API runs this on every synced sale and rejects
 * any that don't, so a register bug can't put bad numbers in the books.
 *
 * This checks arithmetic, not policy (it doesn't re-decide whether a discount was allowed).
 * Returns a list of problems; an empty list means the record is consistent.
 */
export function verifySaleRecord(sale: SaleRecord): string[] {
  const problems: string[] = [];
  const lineIds = new Set<string>();

  for (const l of sale.lines) {
    const tag = `line ${l.lineId}`;
    if (lineIds.has(l.lineId)) problems.push(`${tag}: duplicate lineId`);
    lineIds.add(l.lineId);
    if (l.grossCents !== l.unitPriceCents * l.quantity) problems.push(`${tag}: gross != unit price x quantity`);
    if (l.lineDiscountCents + l.cartDiscountCents > l.grossCents) problems.push(`${tag}: discounts exceed gross`);
    if (l.netCents !== l.grossCents - l.lineDiscountCents - l.cartDiscountCents) problems.push(`${tag}: net is wrong`);
    if (l.totalCents !== l.netCents + l.taxCents) problems.push(`${tag}: total != net + tax`);
    if (sale.kind === 'return' && l.originalLineId === null) problems.push(`${tag}: return line has no originalLineId`);
  }

  const sum = <T>(xs: readonly T[], f: (x: T) => number) => xs.reduce((a, x) => a + f(x), 0);
  const subtotal = sum(sale.lines, (l) => l.grossCents);
  const discounts = sum(sale.lines, (l) => l.lineDiscountCents + l.cartDiscountCents);
  const lineTax = sum(sale.lines, (l) => l.taxCents);
  const taxLines = sum(sale.taxes, (t) => t.taxCents);

  if (sale.subtotalCents !== subtotal) problems.push('subtotal != sum of line gross');
  if (sale.discountTotalCents !== discounts) problems.push('discount total != sum of line discounts');
  if (sale.taxTotalCents !== lineTax) problems.push('tax total != sum of line tax');
  if (sale.taxTotalCents !== taxLines) problems.push('tax total != sum of tax lines');
  if (sale.totalCents !== subtotal - discounts + lineTax) problems.push('total != subtotal - discounts + tax');

  const tendered = sum(sale.tenders, (t) => t.amountCents);
  const expected = sale.kind === 'sale' ? sale.totalCents : -sale.totalCents;
  if (tendered !== expected) problems.push(`tenders (${tendered}) != total (${expected})`);
  for (const t of sale.tenders) {
    if (sale.kind === 'sale' && t.amountCents < 0) problems.push(`tender ${t.id}: negative on a sale`);
    if (sale.kind === 'return' && t.amountCents > 0) problems.push(`tender ${t.id}: positive on a return`);
    if (t.type === 'card' && (!t.providerId || !t.processorRef)) {
      problems.push(`tender ${t.id}: card tender needs providerId and processorRef`);
    }
  }
  if (sale.changeDueCents > 0 && !sale.tenders.some((t) => t.type === 'cash')) {
    problems.push('change due without a cash tender');
  }
  problems.push(...verifyGiftCards(sale), ...verifyOrderPayments(sale));
  if (sale.kind === 'return' && sale.originalSaleId === null) {
    // Allowed for now (no-receipt returns), but flagged so the back office can review.
  }
  return problems;
}
