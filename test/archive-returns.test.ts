import { describe, expect, it } from 'vitest';
import { ArchivedReceiptSchema, type ArchivedReceipt } from '../src/archive.js';
import { archiveDisplaySale, archiveReturnedSoFar, archiveUnitsLeft, quoteArchiveReturn } from '../src/archive-returns.js';
import type { TaxRate } from '../src/pricing.js';

const ARCHIVE_ID = '0b8c5a52-6a3e-5c1d-9f2a-1d2e3f4a5b6c';
const STATE: TaxRate = { id: 'r-state', name: 'State', ratePpm: 45_000, taxClassIds: ['tc'] };
const CITY: TaxRate = { id: 'r-city', name: 'City', ratePpm: 50_000, taxClassIds: ['tc'] };
const rates = [STATE, CITY];
const taxClassOf = () => 'tc';
let seq = 0;
const newId = () => `n${++seq}`;

const line = (lineId: string, over: object = {}) => ({
  lineId,
  variantId: `v-${lineId}`,
  productExternalId: `p-${lineId}`,
  sku: `SKU-${lineId}`,
  description: `Item ${lineId}`,
  quantity: 3,
  unitPriceCents: 3334,
  discountCents: 0,
  netCents: 10002,
  taxCents: 950,
  totalCents: 10952,
  taxRatePpm: 95000,
  finalSale: false,
  returnReason: null,
  originalLineId: null,
  ...over,
});

function receipt(over: Partial<ArchivedReceipt> = {}): ArchivedReceipt {
  return ArchivedReceiptSchema.parse({
    source: 'erply',
    externalId: '777',
    docType: 'CASHINVOICE',
    state: 'READY',
    number: '10234',
    soldAt: '2026-11-01T15:00:00.000Z',
    registerName: 'REGISTER 1',
    customerId: null,
    customerName: null,
    lines: [line('a'), line('b', { quantity: 1, unitPriceCents: 2000, discountCents: 200, netCents: 1800, taxCents: 171, totalCents: 1971 })],
    payments: [{ type: 'cash', amountCents: 12923, last4: null, cardBrand: null }],
    baseExternalIds: [],
    totals: { netCents: 11802, taxCents: 1121, totalCents: 12923 },
    ...over,
  });
}

const credit = (lines: object[], base = '777', state = 'READY') =>
  ArchivedReceiptSchema.parse({ ...receipt(), externalId: `c${++seq}`, docType: 'CREDITINVOICE', state, number: `C${seq}`, lines, baseExternalIds: [base], payments: [], totals: { netCents: 0, taxCents: 0, totalCents: 0 } });

describe('returns from Erply receipts', () => {
  it('each unit refunds its exact share; all three trips add up to what the line cost', () => {
    const r = receipt();
    const got = [0, 1, 2].map((before) => quoteArchiveReturn(r, ARCHIVE_ID, [{ originalLineId: 'a', quantity: 1 }], new Map([['a', before]]), { rates, taxClassOf, newId }));
    expect(got.map((q) => q.lines[0]!.netCents)).toEqual([3334, 3334, 3334]);
    expect(got.map((q) => q.lines[0]!.taxCents)).toEqual([317, 316, 317]);
    expect(got.reduce((a, q) => a + q.totalCents, 0)).toBe(10952);
    const l = got[0]!.lines[0]!;
    expect(l).toMatchObject({ returned: true, originalSaleId: ARCHIVE_ID, originalLineId: 'a', variantId: 'v-a', description: 'Item a (Erply receipt 10234)', taxClassId: 'tc' });
    // The tax is booked under today's rates for the class, split by rate.
    expect(l.taxBreakdown).toEqual([
      { taxRateId: 'r-state', taxCents: 150 },
      { taxRateId: 'r-city', taxCents: 167 },
    ]);
    expect(got[0]!.taxes.map((t) => [t.taxRateId, t.taxableCents, t.taxCents])).toEqual([
      ['r-state', 3334, 150],
      ['r-city', 3334, 167],
    ]);
  });

  it('a discounted line refunds what was paid, never more than the price before the discount', () => {
    const q = quoteArchiveReturn(receipt(), ARCHIVE_ID, [{ originalLineId: 'b', quantity: 1, reason: ' Wrong size ' }], new Map(), { rates, taxClassOf, newId });
    expect(q.lines[0]).toMatchObject({ grossCents: 2000, lineDiscountCents: 200, netCents: 1800, taxCents: 171, totalCents: 1971, returnReason: 'Wrong size' });
    expect(q).toMatchObject({ subtotalCents: 2000, discountTotalCents: 200, taxTotalCents: 171, totalCents: 1971 });
  });

  it('counts Erply credit invoices as already returned (matched by product, capped by quantity)', () => {
    const r = receipt();
    const c1 = credit([line('x', { productExternalId: 'p-a', quantity: -2, netCents: -6668, taxCents: -633, totalCents: -7301 })]);
    const cancelled = credit([line('y', { productExternalId: 'p-b', quantity: -1 })], '777', 'CANCELLED');
    const other = credit([line('z', { productExternalId: 'p-b', quantity: -1 })], '999');
    const back = archiveReturnedSoFar(r, [c1, cancelled, other], new Map([['b', 1]]));
    expect(Object.fromEntries(back)).toEqual({ a: 2, b: 1 });
    expect(archiveUnitsLeft(r.lines[0]!, back.get('a')!)).toBe(1);
    expect(() => quoteArchiveReturn(r, ARCHIVE_ID, [{ originalLineId: 'a', quantity: 2 }], back, { rates, taxClassOf })).toThrow('Only 1 of "Item a" can still come back.');
    expect(() => quoteArchiveReturn(r, ARCHIVE_ID, [{ originalLineId: 'b', quantity: 1 }], back, { rates, taxClassOf })).toThrow('"Item b" has already come back.');
    // A credit for more than was sold doesn't spill onto another product.
    const big = credit([line('w', { productExternalId: 'p-a', quantity: -9 })]);
    expect(Object.fromEntries(archiveReturnedSoFar(r, [big]))).toEqual({ a: 3 });
    // Named rows win over product matching; decimal amounts round down to whole units left.
    const named = credit([line('v', { productExternalId: 'p-zzz', originalLineId: 'b', quantity: -0.5 })]);
    const half = archiveReturnedSoFar(r, [named]);
    expect(half.get('b')).toBe(0.5);
    expect(archiveUnitsLeft(r.lines[1]!, 0.5)).toBe(0);
  });

  it("refuses what can't come back here", () => {
    const opts = { rates, taxClassOf };
    expect(() => quoteArchiveReturn(receipt({ state: 'CANCELLED' }), ARCHIVE_ID, [{ originalLineId: 'a', quantity: 1 }], new Map(), opts)).toThrow("can't be returned from (cancelled)");
    expect(() => quoteArchiveReturn(receipt({ docType: 'CREDITINVOICE' }), ARCHIVE_ID, [{ originalLineId: 'a', quantity: 1 }], new Map(), opts)).toThrow('is a return, not a sale');
    expect(() => quoteArchiveReturn(receipt(), ARCHIVE_ID, [{ originalLineId: 'nope', quantity: 1 }], new Map(), opts)).toThrow('not on Erply receipt 10234');
    const unmapped = receipt({ lines: [line('a', { variantId: null })] });
    expect(() => quoteArchiveReturn(unmapped, ARCHIVE_ID, [{ originalLineId: 'a', quantity: 1 }], new Map(), opts)).toThrow("isn't in this store's catalog");
    expect(() => quoteArchiveReturn(receipt(), ARCHIVE_ID, [{ originalLineId: 'a', quantity: 1 }], new Map(), { rates: [], taxClassOf })).toThrow('no tax rate here');
    expect(() => quoteArchiveReturn(receipt(), ARCHIVE_ID, [{ originalLineId: 'a', quantity: 1.5 }], new Map(), opts)).toThrow('Return whole items.');
    // Untaxed lines need no rate.
    const untaxed = receipt({ lines: [line('a', { taxCents: 0, totalCents: 10002 })] });
    expect(quoteArchiveReturn(untaxed, ARCHIVE_ID, [{ originalLineId: 'a', quantity: 1 }], new Map(), { rates: [], taxClassOf }).lines[0]!.taxBreakdown).toEqual([]);
  });

  it('shows the receipt on the return screen as whole units of what it sold', () => {
    const s = archiveDisplaySale(receipt({ customerId: 'c-1' }), ARCHIVE_ID, taxClassOf);
    expect(s).toMatchObject({ id: ARCHIVE_ID, receiptNumber: '10234', customerId: 'c-1', completedAt: '2026-11-01T15:00:00.000Z', note: 'Erply, REGISTER 1' });
    expect(s.lines.map((l) => [l.lineId, l.quantity, l.totalCents])).toEqual([
      ['a', 3, 10952],
      ['b', 1, 1971],
    ]);
  });
});
