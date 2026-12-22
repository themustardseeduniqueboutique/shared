import { describe, expect, it } from 'vitest';
import { priceCart, refundForLine, type TaxRate } from '../src/pricing.js';
import { SaleRecordSchema, type SaleRecord } from '../src/schemas.js';
import { verifySaleRecord } from '../src/verify.js';
import { buildReceipt, receiptToText } from '../src/receipt.js';
import { combineTotals, lineSign, originalSaleIdOf, returnedLines, signedTotalCents, soldLines, transactionKind } from '../src/exchange.js';
import { quoteReturnLines } from '../src/returns.js';

const rates: TaxRate[] = [{ id: 'state', name: 'State', ratePpm: 45_000, taxClassIds: ['general'] }];
const ORIGINAL_ID = '11111111-1111-4111-8111-111111111111';
const store = { name: 'Test Store', addressLines: ['1 Main St'] };

/** The original sale: a $40 dress (20% off) and a $10 scarf, 4.5% tax. */
function original(): SaleRecord {
  const priced = priceCart(
    [
      { lineId: 'o1', variantId: 'dress-m', quantity: 1, unitPriceCents: 4000, taxClassId: 'general', discount: { kind: 'percent', basisPoints: 2000 } },
      { lineId: 'o2', variantId: 'scarf', quantity: 1, unitPriceCents: 1000, taxClassId: 'general' },
    ],
    rates,
  );
  return SaleRecordSchema.parse({
    id: ORIGINAL_ID,
    kind: 'sale',
    registerId: 'reg-1',
    receiptNumber: 'R1-000001',
    staffUserId: 'u1',
    completedAt: '2026-11-28T18:30:00.000Z',
    lines: priced.lines.map((l) => ({ ...l, sku: l.variantId.toUpperCase(), description: l.variantId })),
    taxes: priced.taxes,
    ...priced.totals,
    tenders: [{ id: 'c1', type: 'card', amountCents: priced.totals.totalCents, providerId: 'mock', processorRef: 'REF-1', last4: '4242' }],
    changeDueCents: 0,
  });
}

/** A returned copy of an original line (full quantity, exact refund). */
function returnedLine(ol: SaleRecord['lines'][number]) {
  const r = refundForLine(ol, ol.quantity, 0);
  return { ...ol, lineId: `r-${ol.lineId}`, netCents: r.netCents, taxCents: r.taxCents, totalCents: r.totalCents, returned: true, originalLineId: ol.lineId, originalSaleId: ORIGINAL_ID };
}

/** Exchange: return the dress, buy another item at `newPriceCents`. */
function exchange(newPriceCents: number, tenders: (total: number) => object[]): SaleRecord {
  const o = original();
  const back = returnedLine(o.lines[0]!);
  const sold = priceCart([{ lineId: 'n1', variantId: 'dress-l', quantity: 1, unitPriceCents: newPriceCents, taxClassId: 'general' }], rates);
  const backTaxes = o.taxes.map((t) => ({ ...t, taxableCents: back.netCents, taxCents: back.taxCents }));
  const totals = combineTotals(sold, { lines: [back], taxes: backTaxes });
  return SaleRecordSchema.parse({
    id: '22222222-2222-4222-8222-222222222222',
    kind: totals.kind,
    registerId: 'reg-1',
    receiptNumber: 'R1-000002',
    staffUserId: 'u1',
    completedAt: '2026-11-30T18:30:00.000Z',
    lines: [...sold.lines.map((l) => ({ ...l, sku: 'DRESS-L', description: 'Dress L' })), back],
    taxes: totals.taxes,
    subtotalCents: totals.subtotalCents,
    discountTotalCents: totals.discountTotalCents,
    taxTotalCents: totals.taxTotalCents,
    totalCents: totals.totalCents,
    tenders: tenders(totals.totalCents),
    changeDueCents: 0,
  });
}

const cash = (amountCents: number) => ({ id: 'cash1', type: 'cash', amountCents });

describe('exchange records', () => {
  it('customer pays the difference: positive signed total, positive tenders', () => {
    const x = exchange(5000, (t) => [cash(t)]);
    expect(x.kind).toBe('exchange');
    // Dress back: 3200 net + 144 tax = 3344. New: 5000 + 225 = 5225. Difference 1881.
    expect(x.totalCents).toBe(5225 - 3344);
    expect(signedTotalCents(x)).toBe(1881);
    expect(verifySaleRecord(x)).toEqual([]);
    expect(x.subtotalCents).toBe(5000 - 4000);
    expect(x.discountTotalCents).toBe(0 - 800);
    expect(x.taxes).toEqual([{ taxRateId: 'state', name: 'State', ratePpm: 45_000, taxableCents: 5000 - 3200, taxCents: 225 - 144 }]);
  });

  it('store refunds the difference: negative signed total, negative tenders (card by reference)', () => {
    const x = exchange(2000, (t) => [{ id: 'cr', type: 'card', amountCents: t, providerId: 'mock', processorRef: 'REF-9', originalProcessorRef: 'REF-1' }]);
    expect(x.totalCents).toBe(2090 - 3344);
    expect(verifySaleRecord(x)).toEqual([]);
  });

  it('even swap: total 0 and no tenders', () => {
    const x = exchange(3200, () => []);
    // 3200 + 144 tax both ways.
    expect(x.totalCents).toBe(0);
    expect(verifySaleRecord(x)).toEqual([]);
    const text = receiptToText(buildReceipt(x, store));
    expect(text).toContain('No payment due');
  });

  it("an even swap keeps its rate's $0 tax line, so a later return of what it bought is taxed under the rate's name", () => {
    const x = exchange(3200, () => []);
    expect(x.taxes).toEqual([{ taxRateId: 'state', name: 'State', ratePpm: 45_000, taxableCents: 0, taxCents: 0 }]);
    expect(verifySaleRecord(x)).toEqual([]);
    // The receipt prints no tax line for it, as before: nothing was charged or refunded at the rate.
    const text = receiptToText(buildReceipt(x, store));
    expect(text).not.toContain('State');
    expect(text).toContain('No payment due');
    const back = quoteReturnLines(x, [{ originalLineId: 'n1', quantity: 1 }], new Map());
    expect(back.taxes).toEqual([{ taxRateId: 'state', name: 'State', ratePpm: 45_000, taxableCents: 3200, taxCents: 144 }]);
    // The record as combineTotals made it before (the line dropped): the return was quoted under "Tax" at 0%.
    const before = quoteReturnLines({ ...x, taxes: [] }, [{ originalLineId: 'n1', quantity: 1 }], new Map());
    expect(before.taxes).toEqual([{ taxRateId: 'state', name: 'Tax', ratePpm: 0, taxableCents: 3200, taxCents: 144 }]);
  });

  it('a rate neither side was taxed at gets no line; a sale keeps a 0% rate it was taxed at', () => {
    const tee = { grossCents: 1000, lineDiscountCents: 0, cartDiscountCents: 0, netCents: 1000, taxCents: 0, totalCents: 1000 };
    const zero = { taxRateId: 'zero', name: 'Zero rate', ratePpm: 0, taxableCents: 1000, taxCents: 0 };
    const none = { taxRateId: 'none', name: 'None', ratePpm: 10_000, taxableCents: 0, taxCents: 0 };
    expect(combineTotals({ lines: [tee], taxes: [zero, none] }, { lines: [tee], taxes: [zero] }).taxes).toEqual([{ ...zero, taxableCents: 0 }]);
    expect(combineTotals({ lines: [tee], taxes: [zero, none] }, { lines: [], taxes: [] }).taxes).toEqual([zero]);
  });

  it('rejects tenders with the wrong sign or a wrong sum', () => {
    const pays = exchange(5000, (t) => [cash(t + 500), cash(-500)]);
    expect(verifySaleRecord(pays)).toContain('tender cash1: negative on a exchange');
    const refund = exchange(2000, (t) => [cash(t - 100)]);
    expect(verifySaleRecord(refund).some((p) => p.startsWith('tenders ('))).toBe(true);
    const swap = exchange(3200, () => [cash(100), { ...cash(-100), id: 'c2' }]);
    expect(verifySaleRecord(swap).length).toBeGreaterThan(0);
  });

  it('rejects change on a refund and card refunds without a card', () => {
    const x = exchange(2000, (t) => [cash(t)]);
    x.changeDueCents = 100;
    expect(verifySaleRecord(x)).toContain('change due on a refund');
    const y = exchange(2000, (t) => [{ ...cash(t), originalProcessorRef: 'REF-1' }]);
    expect(verifySaleRecord(y)).toContain('tender cash1: only card refunds can name an original card payment');
  });

  it('an exchange needs both sold and returned lines; a sale cannot carry returned lines', () => {
    const x = exchange(5000, (t) => [cash(t)]);
    const asSale = { ...x, kind: 'sale' as const };
    expect(verifySaleRecord(asSale)).toContain(`line r-o1: returned line on a sale (use kind "exchange")`);
    const onlyReturned = { ...x, lines: x.lines.filter((l) => l.returned) };
    expect(verifySaleRecord(onlyReturned)).toContain('an exchange needs at least one sold and one returned line');
  });

  it('returned lines need both references or neither (no-receipt)', () => {
    const x = exchange(5000, (t) => [cash(t)]);
    const half = structuredClone(x);
    half.lines[1]!.originalLineId = null;
    expect(verifySaleRecord(half)).toContain('line r-o1: returned line names a sale but not the sale line');
    const noReceipt = structuredClone(x);
    noReceipt.lines[1]!.originalLineId = null;
    noReceipt.lines[1]!.originalSaleId = null;
    expect(verifySaleRecord(noReceipt)).toEqual([]);
    const sold = structuredClone(x);
    sold.lines[0]!.originalSaleId = ORIGINAL_ID;
    expect(verifySaleRecord(sold)).toContain('line n1: sold line points at an original sale');
  });

  it('negative totals only on exchanges', () => {
    const o = original();
    const bad = { ...o, totalCents: -1, subtotalCents: o.subtotalCents - o.totalCents - 1 };
    expect(verifySaleRecord(bad)).toContain('negative totals are only allowed on an exchange');
  });

  it('legacy return records (returned=false, original on the record) still verify', () => {
    const o = original();
    const ol = o.lines[1]!;
    const ret = SaleRecordSchema.parse({
      ...o,
      id: '33333333-3333-4333-8333-333333333333',
      kind: 'return',
      receiptNumber: 'R1-000003',
      originalSaleId: ORIGINAL_ID,
      lines: [{ ...ol, lineId: 'x1', originalLineId: ol.lineId }],
      taxes: o.taxes.map((t) => ({ ...t, taxableCents: ol.netCents, taxCents: ol.taxCents })),
      subtotalCents: ol.grossCents,
      discountTotalCents: ol.lineDiscountCents + ol.cartDiscountCents,
      taxTotalCents: ol.taxCents,
      totalCents: ol.totalCents,
      tenders: [cash(-ol.totalCents)],
    });
    expect(verifySaleRecord(ret)).toEqual([]);
    expect(signedTotalCents(ret)).toBe(-ol.totalCents);
    expect(lineSign(ret, ret.lines[0]!)).toBe(-1);
    expect(originalSaleIdOf(ret, ret.lines[0]!)).toBe(ORIGINAL_ID);
    expect(returnedLines(ret)).toHaveLength(1);
    expect(soldLines(ret)).toHaveLength(0);
    // A return line without its original line (and no record-level original) is a no-receipt return.
    const noReceipt = { ...ret, originalSaleId: null, lines: [{ ...ret.lines[0]!, originalLineId: null }] };
    expect(verifySaleRecord(noReceipt)).toEqual([]);
  });

  it('kind follows what the transaction holds', () => {
    expect(transactionKind(true, false)).toBe('sale');
    expect(transactionKind(false, true)).toBe('return');
    expect(transactionKind(true, true)).toBe('exchange');
  });

  it('a returned gift card line is rejected', () => {
    const x = exchange(5000, (t) => [cash(t)]);
    x.lines[1]!.giftCardCode = 'GC-1';
    // Not a real gift card line (product variant, malformed code): refused. Gift card returns by
    // receipt are covered in giftcards-orders.test.ts.
    expect(verifySaleRecord(x).some((p) => p.startsWith('line r-o1: gift card'))).toBe(true);
  });
});

describe('exchange receipts', () => {
  it('prints purchased and returned sections, the amount due and the discount split', () => {
    const x = exchange(5000, (t) => [cash(t)]);
    const text = receiptToText(buildReceipt(x, store));
    expect(text).toContain('EXCHANGE');
    expect(text).not.toContain('RETURN\n');
    expect(text).toMatch(/Purchased[\s\S]*Dress L[\s\S]*Returned[\s\S]*dress-m\s+-\$40\.00/);
    expect(text).toMatch(/AMOUNT DUE\s+\$18\.81/);
    // Nothing discounted today; the returned dress had $8.00 off.
    expect(text).not.toMatch(/Total discounts/);
    expect(text).toMatch(/Discounts reversed\s+\$8\.00/);
  });

  it('labels a refund due', () => {
    const x = exchange(2000, (t) => [{ id: 'cr', type: 'card', amountCents: t, providerId: 'mock', processorRef: 'REF-9', last4: '4242', originalProcessorRef: 'REF-1' }]);
    const text = receiptToText(buildReceipt(x, store));
    expect(text).toMatch(/REFUND\s+-\$12\.54/);
    expect(text).toMatch(/\*\*\*\*4242\s+-\$12\.54/);
  });
});
