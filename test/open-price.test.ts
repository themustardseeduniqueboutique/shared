import { describe, expect, it } from 'vitest';
import { OPEN_PRICE_CEILING_CENTS, openPriceDescription, openPriceProblem } from '../src/open-price.js';
import { ProductSchema, SaleLineSchema } from '../src/schemas.js';

describe('open-price items', () => {
  it('takes a price above $0, up to the item max and the ceiling', () => {
    expect(openPriceProblem(2500, null)).toBeNull();
    expect(openPriceProblem(2500, 2500)).toBeNull();
    expect(openPriceProblem(2501, 2500)).toBe('The most this item can be sold for is $25.00.');
    expect(openPriceProblem(0, null)).toBe('Enter a price above $0.00.');
    expect(openPriceProblem(-1, null)).toBe('Enter a price above $0.00.');
    expect(openPriceProblem(12.5, null)).toBe('Enter a price above $0.00.');
    expect(openPriceProblem(OPEN_PRICE_CEILING_CENTS + 1, null)).toBe('The most this item can be sold for is $10,000.00.');
    // A max above the ceiling doesn't lift it.
    expect(openPriceProblem(OPEN_PRICE_CEILING_CENTS + 1, OPEN_PRICE_CEILING_CENTS * 5)).not.toBeNull();
  });

  it('describes the line with what the cashier typed, else the product name', () => {
    expect(openPriceDescription('  Alteration:\n hem  ', 'MISC ITEM')).toBe('Alteration: hem');
    expect(openPriceDescription('', 'MISC ITEM')).toBe('MISC ITEM');
    expect(openPriceDescription(null, 'Gift wrap')).toBe('Gift wrap');
    expect(openPriceDescription('x'.repeat(150), 'MISC ITEM')).toHaveLength(100);
  });

  it('keeps the flag optional on products and lines (older records and APIs still parse)', () => {
    const product = { id: 'p1', name: 'MISC ITEM', description: null, categoryId: null, vendorId: null, taxClassId: 'tc', active: true, updatedAt: '2026-11-30T00:00:00.000Z' };
    expect(ProductSchema.parse(product).openPrice).toBeUndefined();
    expect(ProductSchema.parse({ ...product, openPrice: true, maxPriceCents: 50000 })).toMatchObject({ openPrice: true, maxPriceCents: 50000 });
    expect(ProductSchema.safeParse({ ...product, maxPriceCents: -1 }).success).toBe(false);
    const line = { lineId: 'l1', variantId: 'v1', sku: 'MISC', description: 'Alteration', quantity: 1, unitPriceCents: 2500, taxClassId: 'tc', grossCents: 2500, lineDiscountCents: 0, cartDiscountCents: 0, netCents: 2500, taxCents: 238, totalCents: 2738 };
    expect(SaleLineSchema.parse(line).priceEntered).toBeUndefined();
    expect(SaleLineSchema.parse({ ...line, priceEntered: true }).priceEntered).toBe(true);
  });
});
