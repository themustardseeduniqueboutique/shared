import { describe, expect, it } from 'vitest';
import { CatalogSettingsSchema, PromotionInputSchema, SaleLineSchema, catalogSettings, excludedReturnReasons, soldAsFinalSale, sellsAsFinalSale, earnsAsSold, applyPromotions, clearanceToday, PromotionSchema, PRODUCT_CLEARANCE_CHECKS, parseProductQuery, productQueryParams } from '../src/index.js';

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
  const at = { id: 'p1', updatedAt: '2026-12-23T12:00:00.000Z', name: 'Clearance', kind: 'sale_price' as const, salePrices: [{ variantId: 'v1', priceCents: 500 }], finalSale: true };
  const promo = (over: object = {}) => PromotionSchema.parse({ ...at, ...over });
  const v1 = { variantId: 'v1', productId: 'pr1' };
  const on = (p: object = {}, opts: object = {}, item = v1) => clearanceToday([promo(p)], { today: '2026-12-23', ...opts })(item);

  it('an item a ticked promotion lists is on clearance, whatever sets its price; an ordinary sale price is not', () => {
    expect(on()).toBe(true);
    expect(on({ finalSale: false })).toBe(false);
    expect(on({ finalSale: undefined })).toBe(false);
    expect(on({}, {}, { variantId: 'v2', productId: 'pr1' })).toBe(false);
    // The storewide sale takes more off and sets the price: the item is on clearance all the same.
    const all = PromotionSchema.parse({ id: 'p0', updatedAt: at.updatedAt, name: '60% off everything', kind: 'percent_off', percentBasisPoints: 6000, appliesTo: 'everything' });
    const line = { lineId: 'l1', ...v1, quantity: 1, unitPriceCents: 1000, eligible: true };
    expect(applyPromotions([line], [all, promo()], { today: '2026-12-23' })).toEqual([{ lineId: 'l1', promotionId: 'p0', name: '60% off everything', discountCents: 600 }]);
    expect(clearanceToday([all, promo()], { today: '2026-12-23' })(v1)).toBe(true);
  });

  it('only while it runs, for whom it runs, and not for an item it leaves out', () => {
    const dates = { startDate: '2026-12-20', endDate: '2026-12-23' };
    expect([on(dates), on(dates, { today: '2026-12-24' }), on(dates, { today: '2026-12-19' }), on({ active: false })]).toEqual([true, false, false, false]);
    expect([on({ customerTags: ['Staff'] }), on({ customerTags: ['Staff'] }, { customerTags: ['staff'] })]).toEqual([false, true]);
    expect([on({ trigger: 'cashier' }), on({ trigger: 'cashier' }, { cashierPromotionIds: ['p1'] })]).toEqual([false, true]);
    expect([on({ excludeVariantIds: ['v1'] }), on({ excludeProductIds: ['pr1'] })]).toEqual([false, false]);
  });

  it('final sale is the product mark or clearance; it earns nothing, and neither does No points', () => {
    expect([sellsAsFinalSale(false, false), sellsAsFinalSale(false, true), sellsAsFinalSale(true, false)]).toEqual([false, true, true]);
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
