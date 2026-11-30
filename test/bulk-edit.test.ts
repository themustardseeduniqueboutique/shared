import { describe, expect, it } from 'vitest';
import { BulkEditChangeSchema, BulkEditFilterSchema, bulkChangeFields, bulkNewPrice, describeBulkChange, roundPrice } from '../src/bulk-edit.js';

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
    expect(describeBulkChange(BulkEditChangeSchema.parse({ price: { mode: 'percent', basisPoints: -2500 }, rounding: 'end99', categoryId: 'c1', finalSale: true }), { category: 'Clearance' })).toBe(
      'Price −25 %, ending .99 · category Clearance · final sale',
    );
    expect(describeBulkChange(BulkEditChangeSchema.parse({ price: { mode: 'amount', cents: 500 }, brandId: null }))).toBe('Price +$5.00 · no brand');
    expect(describeBulkChange(BulkEditChangeSchema.parse({ price: { mode: 'set', cents: 1999 }, rounding: 'whole', active: false }))).toBe('Price $19.99 · off sale');
    expect(describeBulkChange(BulkEditChangeSchema.parse({ noDiscounts: true }))).toBe('No discounts');
  });
});
