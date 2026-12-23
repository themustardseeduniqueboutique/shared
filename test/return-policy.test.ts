import { describe, expect, it } from 'vitest';
import { CatalogSettingsSchema, PromotionInputSchema, SaleLineSchema, catalogSettings, excludedReturnReasons, soldAsFinalSale, sellsAsFinalSale, earnsAsSold, applyPromotions, decidePromotions, PromotionSchema, PRODUCT_CLEARANCE_CHECKS, parseProductQuery, productQueryParams } from '../src/index.js';

describe('what the return policy leaves out', () => {
  const plain = { finalSale: false, noReturns: false, orderType: null } as const;

  it('gives every reason, and none for an ordinary item or a special order', () => {
    expect(excludedReturnReasons(plain)).toEqual([]);
    expect(excludedReturnReasons({ ...plain, orderType: 'special_order' })).toEqual([]);
    expect(excludedReturnReasons({ finalSale: true, noReturns: true, orderType: 'layaway' })).toEqual(['final_sale', 'no_returns', 'layaway']);
    expect(excludedReturnReasons({ ...plain, orderType: 'unknown' })).toEqual(['layaway']);
  });

  it('reads final sale as the item was sold, and the mark now only when the sale did not say', () => {
    expect(soldAsFinalSale({ finalSale: false }, true)).toBe(false);
    expect(soldAsFinalSale({ finalSale: true }, false)).toBe(true);
    expect(soldAsFinalSale({}, true)).toBe(true);
    expect(soldAsFinalSale({}, false)).toBe(false);
  });

  it('keeps finalSale on a sale line, and leaves it out when a register did not send it', () => {
    const line = { lineId: 'l1', variantId: 'v1', sku: 'A', description: 'A', quantity: 1, unitPriceCents: 100, taxClassId: null, grossCents: 100, lineDiscountCents: 0, cartDiscountCents: 0, netCents: 100, taxCents: 0, totalCents: 100 };
    expect(SaleLineSchema.parse({ ...line, finalSale: true }).finalSale).toBe(true);
    expect('finalSale' in SaleLineSchema.parse(line)).toBe(false);
  });
});

describe('a clearance promotion', () => {
  const base = { name: 'Clearance', kind: 'sale_price' as const, salePrices: [{ variantId: 'v1', priceCents: 500 }], finalSale: true };
  it('is a sale-price promotion only', () => {
    expect(PromotionInputSchema.parse(base).finalSale).toBe(true);
    const r = PromotionInputSchema.safeParse({ name: 'Weekend', kind: 'percent_off', percentBasisPoints: 1000, appliesTo: 'everything', finalSale: true });
    expect(r.success).toBe(false);
  });
});

describe('selling at a clearance price', () => {
  const at = { id: 'p1', updatedAt: '2026-12-23T12:00:00.000Z', name: 'Clearance', kind: 'sale_price' as const, salePrices: [{ variantId: 'v1', priceCents: 500 }] };
  const line = { lineId: 'l1', variantId: 'v1', quantity: 1, unitPriceCents: 1000, eligible: true };
  it('the promotion that applies says so; an ordinary sale price does not', () => {
    const run = (finalSale?: boolean) => applyPromotions([line], [PromotionSchema.parse({ ...at, ...(finalSale !== undefined && { finalSale }) })], { today: '2026-12-23' })[0];
    expect(run(true)).toMatchObject({ discountCents: 500, finalSale: true });
    expect(run(false)).not.toHaveProperty('finalSale');
    expect(run()).not.toHaveProperty('finalSale');
    // The cashier's own discount saves more: the clearance price isn't what sets the price.
    expect(applyPromotions([{ ...line, manualDiscountCents: 600 }], [PromotionSchema.parse({ ...at, finalSale: true })], { today: '2026-12-23' })).toEqual([]);
    expect(decidePromotions([{ ...line, manualDiscountCents: 600 }], [PromotionSchema.parse({ ...at, finalSale: true })], { today: '2026-12-23' })[0]).toMatchObject({ applied: 'manual' });
  });

  it('final sale is the product mark or the clearance price; it earns nothing, and neither does No points', () => {
    expect(sellsAsFinalSale(false)).toBe(false);
    expect(sellsAsFinalSale(false, { finalSale: true })).toBe(true);
    expect(sellsAsFinalSale(true, { finalSale: false })).toBe(true);
    expect(earnsAsSold({ finalSale: true }, { finalSale: false, noPoints: false })).toBe(false);
    expect(earnsAsSold({ finalSale: false }, { finalSale: true, noPoints: false })).toBe(true);
    expect(earnsAsSold({}, { finalSale: true, noPoints: false })).toBe(false);
    expect(earnsAsSold({ finalSale: false }, { finalSale: false, noPoints: true })).toBe(false);
  });
});

describe('the lists to go through before clearance is ticked', () => {
  it('are filters the Products page can open by address', () => {
    for (const v of PRODUCT_CLEARANCE_CHECKS) {
      const r = parseProductQuery(productQueryParams(v.filter));
      expect(r.invalid).toEqual([]);
      expect(r.filter).toMatchObject(v.filter);
    }
  });
});

describe('the settings registers get', () => {
  it('takes the two choices, 0 or 1, and leaves out anything else', () => {
    expect(catalogSettings({ excludedReturns: 1, overdueLayawayApproval: 0 })).toEqual({ excludedReturns: 1, overdueLayawayApproval: 0 });
    expect(catalogSettings({ excludedReturns: 2 })).toEqual({});
    expect(Object.keys(CatalogSettingsSchema.shape)).toContain('excludedReturns');
  });
});
