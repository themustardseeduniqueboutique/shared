import type { SaleRecord } from './schemas.js';
import { CASH_ROUNDING_TENDER, cashRoundingProblems, foldCashRounding } from './cash-rounding.js';
import { lineSign, signedTotalCents } from './exchange.js';
import { verifyGiftCards } from './giftcards.js';
import { verifyOrderPayments } from './orders.js';
import { linePointsCents, verifyPointsDiscount } from './points-discount.js';
import { CARD_OTHER_APPROVAL } from './tender.js';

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
    const points = linePointsCents(l);
    if (l.lineDiscountCents + l.cartDiscountCents + points > l.grossCents) problems.push(`${tag}: discounts exceed gross`);
    if (l.netCents !== l.grossCents - l.lineDiscountCents - l.cartDiscountCents - points) problems.push(`${tag}: net is wrong`);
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
  const discounts = sum(sale.lines, (l) => sgn(l) * (l.lineDiscountCents + l.cartDiscountCents + linePointsCents(l)));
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

  // Tax by rate on each line (taxBreakdown): must add up to the line's tax, and, when every taxed
  // line has one, the lines' parts must add up to each tax line (signed on an exchange).
  // Older records have no breakdown; they are checked by the totals above only.
  let everyTaxedLineHasBreakdown = true;
  const byRate = new Map<string, number>();
  for (const l of sale.lines) {
    if (!l.taxBreakdown.length) {
      if (l.taxCents !== 0) everyTaxedLineHasBreakdown = false;
      continue;
    }
    const seenRates = new Set<string>();
    for (const t of l.taxBreakdown) {
      if (seenRates.has(t.taxRateId)) problems.push(`line ${l.lineId}: tax rate ${t.taxRateId} listed twice`);
      seenRates.add(t.taxRateId);
      byRate.set(t.taxRateId, (byRate.get(t.taxRateId) ?? 0) + sgn(l) * t.taxCents);
    }
    if (sum(l.taxBreakdown, (t) => t.taxCents) !== l.taxCents) problems.push(`line ${l.lineId}: tax by rate != line tax`);
  }
  if (everyTaxedLineHasBreakdown && byRate.size) {
    for (const [rateId, cents] of byRate) {
      const line = sale.taxes.find((t) => t.taxRateId === rateId);
      if ((line?.taxCents ?? 0) !== cents) problems.push(`tax rate ${rateId}: lines' tax (${cents}) != tax line (${line?.taxCents ?? 0})`);
    }
    for (const t of sale.taxes) if (!byRate.has(t.taxRateId) && t.taxCents !== 0) problems.push(`tax rate ${t.taxRateId}: no line carries this tax`);
  }

  // Money that moved: positive = customer paid, negative = refunded.
  const expected = signedTotalCents(sale);
  const tendered = sum(sale.tenders, (t) => t.amountCents);
  if (tendered !== expected) problems.push(`tenders (${tendered}) != total (${expected})`);
  // Each payment has its own id, as each line has: the books keep a sale's payments by it (cash roundings too).
  const tenderIds = new Set<string>();
  for (const t of sale.tenders) {
    if (tenderIds.has(t.id)) problems.push(`tender ${t.id}: duplicate id`);
    tenderIds.add(t.id);
  }
  // Cash rounding (PAY-11): each rounding tender rounds the cash tender right before it, and the
  // sign rules apply to the exact amounts (each rounding added back to its cash tender).
  problems.push(...cashRoundingProblems(sale.tenders));
  for (const t of foldCashRounding(sale.tenders)) {
    if (t.type === CASH_ROUNDING_TENDER) continue; // not after a cash tender: reported just above
    if (expected >= 0 && t.amountCents < 0) problems.push(`tender ${t.id}: negative on a ${expected === 0 ? 'transaction with nothing to refund' : sale.kind}`);
    if (expected <= 0 && t.amountCents > 0) problems.push(`tender ${t.id}: positive on a ${expected === 0 ? 'transaction with nothing to pay' : sale.kind}`);
    if (t.type === 'card' && (!t.providerId || !t.processorRef)) {
      problems.push(`tender ${t.id}: card tender needs providerId and processorRef`);
    }
    if (t.originalProcessorRef !== null && (t.type !== 'card' || t.amountCents >= 0)) {
      problems.push(`tender ${t.id}: only card refunds can name an original card payment`);
    }
    // G-01: keyed on a machine the register doesn't talk to, so there is no terminal reference.
    if (t.type === 'card_other' && (t.providerId || t.processorRef || t.accountId)) {
      problems.push(`tender ${t.id}: a card payment on another machine has no terminal reference or account`);
    }
  }
  if (sale.tenders.some((t) => t.type === 'card_other' && t.amountCents !== 0) && !(sale.approvals ?? []).some((a) => a.action === CARD_OTHER_APPROVAL)) {
    problems.push('a card payment or refund on another card machine needs a manager\'s approval on the record');
  }
  if (sale.changeDueCents > 0) {
    if (!sale.tenders.some((t) => t.type === 'cash')) problems.push('change due without a cash tender');
    else if (expected <= 0) problems.push('change due on a refund');
  }
  problems.push(...verifyGiftCards(sale), ...verifyOrderPayments(sale), ...verifyPointsDiscount(sale));
  return problems;
}
