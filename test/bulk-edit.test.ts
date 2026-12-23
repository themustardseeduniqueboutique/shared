import { describe, expect, it } from 'vitest';
import { BULK_MATCH_ITEMS_MAX, BulkEditChangeSchema, BulkEditFilterSchema, BulkMatchRequestSchema, bulkChangeFields, bulkNewPrice,
  bulkPriceOutcome, describeBulkChange, roundPrice } from '../src/bulk-edit.js';
import { LABEL_ITEMS_MAX, LabelRequestSchema } from '../src/inventory.js';

describe('rounding', () => {
  it('ends in .99: the nearest one, halves go down, never below $0.99', () => {
    expect(roundPrice(3750, 'end99')).toBe(3799); // $37.50 -> $37.99 (49 away vs 51)
    expect(roundPrice(3749, 'end99')).toBe(3699); // exactly between: down
    expect(roundPrice(3700, 'end99')).toBe(3699);
    expect(roundPrice(3799, 'end99')).toBe(3799);
    expect(roundPrice(150, 'end99')).toBe(199);
    expect(roundPrice(49, 'end99')).toBe(99);
    expect(roundPrice(1, 'end99')).toBe(99);
  });

  it('whole dollars: nearest, halves go down, never below $1.00', () => {
    expect(roundPrice(3750, 'whole')).toBe(3700);
    expect(roundPrice(3751, 'whole')).toBe(3800);
    expect(roundPrice(3700, 'whole')).toBe(3700);
    expect(roundPrice(40, 'whole')).toBe(100);
    expect(roundPrice(3751, 'none')).toBe(3751);
  });
});

describe('new price', () => {
  it('percent, amount and set; rounding applies to percent and amount only', () => {
    expect(bulkNewPrice(4800, { mode: 'percent', basisPoints: -2500 }, 'none')).toBe(3600);
    expect(bulkNewPrice(4800, { mode: 'percent', basisPoints: -2500 }, 'end99')).toBe(3599);
    expect(bulkNewPrice(4999, { mode: 'percent', basisPoints: 1000 }, 'whole')).toBe(5500); // 5498.9 -> 5499 -> $55
    expect(bulkNewPrice(4800, { mode: 'amount', cents: -500 }, 'none')).toBe(4300);
    expect(bulkNewPrice(4800, { mode: 'set', cents: 1999 }, 'whole')).toBe(1999);
    expect(bulkNewPrice(400, { mode: 'amount', cents: -500 }, 'end99')).toBeNull(); // would be $0 or less: left out
    expect(bulkNewPrice(100, { mode: 'percent', basisPoints: -9900 }, 'none')).toBe(1);
  });

  it('rounding never moves a price against the change: such items are left out, saying why (QC Q39)', () => {
    // A markdown that rounding would raise: $0.50 −20 % = $0.40 -> ".99" $0.99, whole dollars $1.00.
    expect(bulkPriceOutcome(50, { mode: 'percent', basisPoints: -2000 }, 'end99')).toEqual({ priceCents: null, leftOut: 'rounding_up' });
    expect(bulkPriceOutcome(50, { mode: 'percent', basisPoints: -2000 }, 'whole')).toEqual({ priceCents: null, leftOut: 'rounding_up' });
    expect(bulkPriceOutcome(1070, { mode: 'amount', cents: -10 }, 'whole')).toEqual({ priceCents: null, leftOut: 'rounding_up' }); // $10.60 -> $11.00
    // An increase that rounding would lower: $10.00 +1 % = $10.10 -> ".99" $9.99.
    expect(bulkPriceOutcome(1000, { mode: 'percent', basisPoints: 100 }, 'end99')).toEqual({ priceCents: null, leftOut: 'rounding_down' });
    expect(bulkPriceOutcome(1030, { mode: 'amount', cents: 10 }, 'whole')).toEqual({ priceCents: null, leftOut: 'rounding_down' }); // $10.40 -> $10.00
    expect(bulkNewPrice(1000, { mode: 'percent', basisPoints: 100 }, 'end99')).toBeNull();
    // Rounding the same way as the change (or to the same price) is fine, and so is no rounding.
    expect(bulkPriceOutcome(4800, { mode: 'percent', basisPoints: -1000 }, 'end99')).toEqual({ priceCents: 4299, leftOut: null });
    expect(bulkPriceOutcome(1000, { mode: 'percent', basisPoints: 500 }, 'end99')).toEqual({ priceCents: 1099, leftOut: null });
    expect(bulkPriceOutcome(50, { mode: 'percent', basisPoints: -2000 }, 'none')).toEqual({ priceCents: 40, leftOut: null });
    expect(bulkPriceOutcome(999, { mode: 'percent', basisPoints: -100 }, 'end99')).toEqual({ priceCents: 999, leftOut: null }); // stays $9.99: no change, not "raised"
    expect(bulkPriceOutcome(400, { mode: 'amount', cents: -500 }, 'end99')).toEqual({ priceCents: null, leftOut: 'zero' });
    expect(bulkPriceOutcome(400, { mode: 'set', cents: 999 }, 'end99')).toEqual({ priceCents: 999, leftOut: null }); // a set price is taken as typed
  });
});

describe('request schemas', () => {
  it('a change must change something; null clears a reference; rounding defaults to none', () => {
    expect(BulkEditChangeSchema.safeParse({}).success).toBe(false);
    expect(BulkEditChangeSchema.safeParse({ rounding: 'end99' }).success).toBe(false);
    const c = BulkEditChangeSchema.parse({ categoryId: null, finalSale: true });
    expect(c).toEqual({ categoryId: null, finalSale: true, rounding: 'none' });
    expect(bulkChangeFields(c)).toEqual(['categoryId', 'finalSale']);
    expect(BulkEditChangeSchema.safeParse({ price: { mode: 'percent', basisPoints: 0 } }).success).toBe(false);
    expect(BulkEditChangeSchema.safeParse({ price: { mode: 'percent', basisPoints: -10000 } }).success).toBe(false);
    expect(BulkEditChangeSchema.safeParse({ price: { mode: 'set', cents: 0 } }).success).toBe(false);
  });

  it('filter defaults: items for sale, any stock', () => {
    expect(BulkEditFilterSchema.parse({})).toEqual({ stock: 'any', includeInactive: false });
    expect(BulkEditFilterSchema.safeParse({ addedFrom: '2026/01/01' }).success).toBe(false);
  });

  it('describes a change in words', () => {
    expect(describeBulkChange(BulkEditChangeSchema.parse({ noReturns: true }))).toBe('No returns');
    expect(describeBulkChange(BulkEditChangeSchema.parse({ noReturns: false }))).toBe('Returns allowed');
    expect(bulkChangeFields(BulkEditChangeSchema.parse({ noReturns: true }))).toEqual(['noReturns']);
    expect(describeBulkChange(BulkEditChangeSchema.parse({ price: { mode: 'percent', basisPoints: -2500 }, rounding: 'end99', categoryId: 'c1', finalSale: true }), { category: 'Clearance' })).toBe(
      'Price −25 %, ending .99 · category Clearance · final sale',
    );
    expect(describeBulkChange(BulkEditChangeSchema.parse({ price: { mode: 'amount', cents: 500 }, brandId: null }))).toBe('Price +$5.00 · no brand');
    expect(describeBulkChange(BulkEditChangeSchema.parse({ price: { mode: 'set', cents: 1999 }, rounding: 'whole', active: false }))).toBe('Price $19.99 · off sale');
    expect(describeBulkChange(BulkEditChangeSchema.parse({ noDiscounts: true }))).toBe('No discounts');
    expect(describeBulkChange(BulkEditChangeSchema.parse({ taxClassId: 't1', vendorId: 'v1' }), { taxClass: 'Clothing', vendor: 'Sunny' })).toBe('Vendor Sunny · tax class Clothing');
  });

  it('the tax class (X-49 step 2): set on its own or with the rest, never cleared (no tax class sells untaxed)', () => {
    const c = BulkEditChangeSchema.parse({ taxClassId: 't1' });
    expect(c).toEqual({ taxClassId: 't1', rounding: 'none' });
    expect(bulkChangeFields(c)).toEqual(['taxClassId']);
    expect(bulkChangeFields(BulkEditChangeSchema.parse({ price: { mode: 'set', cents: 500 }, taxClassId: 't1', finalSale: true }))).toEqual(['price', 'finalSale', 'taxClassId']);
    expect(BulkEditChangeSchema.safeParse({ taxClassId: null }).success).toBe(false);
    expect(BulkEditChangeSchema.safeParse({ taxClassId: '' }).success).toBe(false);
  });
});

describe('a match that lists its items (X-49 step 2: labels for what a list matches)', () => {
  it('asks for the items only when told to, and lists at most what one print of labels holds', () => {
    expect(BulkMatchRequestSchema.parse({ filter: {} })).toEqual({ filter: BulkEditFilterSchema.parse({}) });
    expect(BulkMatchRequestSchema.parse({ filter: { q: 'dress' }, items: true }).items).toBe(true);
    expect(BulkMatchRequestSchema.safeParse({ filter: {}, items: 'yes' }).success).toBe(false);
    expect(BULK_MATCH_ITEMS_MAX).toBe(LABEL_ITEMS_MAX);
    expect(LABEL_ITEMS_MAX).toBe(1000); // one print, as before the limit had a name
    const one = { variantId: 'v1', quantity: 1 };
    expect(LabelRequestSchema.safeParse({ items: Array.from({ length: LABEL_ITEMS_MAX }, () => one) }).success).toBe(true);
    expect(LabelRequestSchema.safeParse({ items: Array.from({ length: LABEL_ITEMS_MAX + 1 }, () => one) }).success).toBe(false);
    expect(LabelRequestSchema.safeParse({ items: [{ variantId: 'v1', quantity: LABEL_ITEMS_MAX + 1 }] }).success).toBe(false);
  });
});
