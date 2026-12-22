import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOYALTY_SETTINGS,
  ITEM_PRICE_KINDS,
  LoyaltySettingsSchema,
  PromotionSchema,
  SaleLineSchema,
  SaleRecordSchema,
  decidePromotions,
  earnsPoints,
  isPointsItem,
  isSalePromotion,
  loyaltyEligibleCents,
  pointsEarnedFor,
  putsItemsOnSale,
  receiptPoints,
  returnedNetByOriginal,
  salePricedForPoints,
  soldNetCents,
  type Promotion,
  type PromotionInput,
  type SaleLine,
  type SaleRecord,
} from '../src/index.js';

/**
 * UN-147 (the owner's D126, as the coordinator read it on Dec 22): an item sold at a sale price earns no points; a
 * discount still earns on the net after it. A line is sale-priced when the promotion that applied to it runs on its
 * own (automatic), for every customer (no customer tags) and sets the item's own price (Sale prices, Percent off,
 * Amount off each item). Made-up items and promotions.
 */
const ON = { ...DEFAULT_LOYALTY_SETTINGS, enabled: true, pointsPerDollar: 1 };
const UPDATED = '2026-12-01T00:00:00.000Z';
const promo = (id: string, fields: PromotionInput): Promotion => PromotionSchema.parse({ id, updatedAt: UPDATED, ...fields });

const SALE_PRICE = promo('p-sale', { name: 'Clearance', kind: 'sale_price', salePrices: [{ variantId: 'v-coat', priceCents: 3000 }] });
const PERCENT = promo('p-pct', { name: 'Holiday 25%', kind: 'percent_off', percentBasisPoints: 2500, appliesTo: 'everything' });
const AMOUNT = promo('p-amt', { name: '$10 off jackets', kind: 'amount_off', amountCents: 1000, appliesTo: 'everything' });
const BUY_GET = promo('p-bogo', { name: 'Buy 2 get 1', kind: 'buy_get', buyQuantity: 2, getQuantity: 1, percentBasisPoints: 10_000, appliesTo: 'everything' });
const SPEND_GET = promo('p-spend', { name: 'Spend $100 get $10', kind: 'spend_get', thresholdCents: 10_000, amountCents: 1000, appliesTo: 'everything' });
const STAFF = promo('p-staff', { name: 'Staff 20%', kind: 'percent_off', percentBasisPoints: 2000, appliesTo: 'everything', customerTags: ['Staff'] });
const COUPON = promo('p-coupon', { name: 'Coupon 15%', kind: 'percent_off', percentBasisPoints: 1500, appliesTo: 'everything', trigger: 'cashier', code: 'SAVE15' });
const ALL = new Map([SALE_PRICE, PERCENT, AMOUNT, BUY_GET, SPEND_GET, STAFF, COUPON].map((p) => [p.id, p]));
const promotionOf = (id: string) => ALL.get(id);

let seq = 0;
/** A sold line as a register records it: `gross` less its discounts is its net (tax left out). */
function line(fields: Partial<SaleLine> & { grossCents: number }): SaleLine {
  const n = ++seq;
  const disc = (fields.lineDiscountCents ?? 0) + (fields.cartDiscountCents ?? 0) + (fields.pointsDiscountCents ?? 0);
  const net = fields.grossCents - disc;
  return SaleLineSchema.parse({
    lineId: `l${n}`,
    variantId: `v${n}`,
    sku: `SKU${n}`,
    description: `Item ${n}`,
    quantity: 1,
    unitPriceCents: fields.grossCents,
    taxClassId: null,
    lineDiscountCents: 0,
    cartDiscountCents: 0,
    netCents: net,
    taxCents: 0,
    totalCents: net,
    ...fields,
  });
}
function sale(lines: SaleLine[], extra: Partial<SaleRecord> = {}): SaleRecord {
  const total = lines.reduce((a, l) => a + (l.returned ? -l.totalCents : l.totalCents), 0);
  return SaleRecordSchema.parse({
    id: '7b3c5f3e-8d1b-4c39-9a4b-2f4f9c5a1c01',
    kind: 'sale',
    registerId: 'reg-1',
    receiptNumber: 'R1-000147',
    staffUserId: 'u1',
    customerId: 'c-jane',
    completedAt: '2026-12-22T18:30:00.000Z',
    lines,
    taxes: [],
    subtotalCents: total,
    discountTotalCents: 0,
    taxTotalCents: 0,
    totalCents: total,
    tenders: [{ id: 't1', type: 'cash', amountCents: Math.max(0, total) }],
    changeDueCents: 0,
    ...extra,
  });
}
const earned = (s: SaleRecord) => pointsEarnedFor(loyaltyEligibleCents(salePricedForPoints(s, promotionOf)), ON);

describe('UN-147: which promotions put items on sale (putsItemsOnSale)', () => {
  it('automatic, for every customer, and setting the item’s own price: Sale prices, Percent off, Amount off each item', () => {
    expect(ITEM_PRICE_KINDS).toEqual(['sale_price', 'percent_off', 'amount_off']);
    expect([SALE_PRICE, PERCENT, AMOUNT].map(putsItemsOnSale)).toEqual([true, true, true]);
  });

  it('a discount, not a sale price: the whole-sale deals, a promotion for tagged customers, one the cashier adds', () => {
    expect([BUY_GET, SPEND_GET, STAFF, COUPON].map(putsItemsOnSale)).toEqual([false, false, false, false]);
    // Each own-price kind is a discount when tagged or added by the cashier.
    for (const kind of ITEM_PRICE_KINDS) {
      expect(putsItemsOnSale({ kind, trigger: 'automatic', customerTags: ['VIP'] })).toBe(false);
      expect(putsItemsOnSale({ kind, trigger: 'cashier', customerTags: [] })).toBe(false);
    }
    // Not shared's isSalePromotion, which means a whole-sale deal: the two disagree on every kind.
    for (const p of [SALE_PRICE, PERCENT, AMOUNT, BUY_GET, SPEND_GET]) expect(putsItemsOnSale(p)).toBe(!isSalePromotion(p));
  });
});

describe('UN-147: a sale-priced line earns no points; a discount still earns on its net', () => {
  it('a sale earns on its regular-priced and discounted items only', () => {
    const lines = [
      line({ grossCents: 8000, lineDiscountCents: 5000, promotionId: 'p-sale', discountLabel: 'Clearance' }), // $30.00 coat on sale: nothing
      line({ grossCents: 4000, lineDiscountCents: 1000, promotionId: 'p-pct' }), // 25% off for everyone: nothing
      line({ grossCents: 2500, lineDiscountCents: 1000, promotionId: 'p-amt' }), // $10 off for everyone: nothing
      line({ grossCents: 3000, lineDiscountCents: 600, promotionId: 'p-staff' }), // Staff 20%: earns on $24.00
      line({ grossCents: 2000, lineDiscountCents: 300, promotionId: 'p-coupon' }), // a coupon: earns on $17.00
      line({ grossCents: 1500, lineDiscountCents: 500, promotionId: 'p-bogo' }), // a deal's share: earns on $10.00
      line({ grossCents: 5000, lineDiscountCents: 500, discountReason: 'Damaged' }), // the cashier's discount: earns on $45.00
      line({ grossCents: 1200, cartDiscountCents: 200 }), // an order discount's share: earns on $10.00
      line({ grossCents: 900, unitPriceCents: 900, originalUnitPriceCents: 1500, priceReason: 'Price match' }), // a lowered price: earns on $9.00
      line({ grossCents: 4000 }), // full price: earns on $40.00
    ];
    const marked = salePricedForPoints(sale(lines), promotionOf);
    expect(marked.lines.map((l) => l.salePriced ?? false)).toEqual([true, true, true, false, false, false, false, false, false, false]);
    expect(marked.lines.map((l) => earnsPoints(l))).toEqual([false, false, false, true, true, true, true, true, true, true]);
    expect(soldNetCents(marked)).toBe(2400 + 1700 + 1000 + 4500 + 1000 + 900 + 4000);
    expect(earned(sale(lines))).toBe(155);
    // Before UN-147 every item earned: 30 + 30 + 15 more.
    expect(pointsEarnedFor(loyaltyEligibleCents(sale(lines)), ON)).toBe(230);
  });

  it('where a promotion and the cashier’s discount compete, the one that applied decides', () => {
    const coat = { lineId: 'coat', variantId: 'v-coat2', quantity: 1, unitPriceCents: 10_000, eligible: true };
    // Holiday 25% against the cashier's 30%: the cashier's stays, the line has no promotion and earns on $70.00.
    const [kept] = decidePromotions([{ ...coat, manualDiscountCents: 3000 }], [PERCENT], { today: '2026-12-22' });
    expect(kept).toMatchObject({ promotionId: 'p-pct', applied: 'manual' });
    expect(earned(sale([line({ grossCents: 10_000, lineDiscountCents: 3000, discountReason: 'Damaged' })]))).toBe(70);
    // Against the cashier's 10%: the promotion applies, the line is sale-priced and earns nothing.
    const [won] = decidePromotions([{ ...coat, manualDiscountCents: 1000 }], [PERCENT], { today: '2026-12-22' });
    expect(won).toMatchObject({ promotionId: 'p-pct', applied: 'promotion' });
    expect(earned(sale([line({ grossCents: 10_000, lineDiscountCents: 2500, promotionId: won!.promotionId, replacedDiscountCents: 1000 })]))).toBe(0);
  });

  it('a promotion with no record is taken as a discount, and the line still earns', () => {
    expect(earned(sale([line({ grossCents: 4000, lineDiscountCents: 1000, promotionId: 'p-made-up' })]))).toBe(30);
    expect(earned(sale([line({ grossCents: 4000, lineDiscountCents: 1000, promotionId: 'p-sale' })]))).toBe(0);
  });

  it("a line's own flag counts only when the caller keeps it (the website's); a register's flag is never read", () => {
    const flagged = sale([line({ grossCents: 4000, salePriced: true }), line({ grossCents: 3000, lineDiscountCents: 750, promotionId: 'p-pct', salePriced: false })]);
    // Decided from the promotions: the item the register flagged earns; the one it unflagged is on sale.
    expect(salePricedForPoints(flagged, promotionOf).lines.map((l) => l.salePriced ?? false)).toEqual([false, true]);
    expect(earned(flagged)).toBe(40);
    // The website's flag is kept (WooCommerce's own sale price), and the promotions still decide the rest.
    const web = salePricedForPoints(flagged, promotionOf, { keepOwnFlags: true });
    expect(web.lines.map((l) => l.salePriced ?? false)).toEqual([true, true]);
    expect(pointsEarnedFor(loyaltyEligibleCents(web), ON)).toBe(0);
    // The record itself is not changed.
    expect(flagged.lines.map((l) => l.salePriced)).toEqual([true, false]);
  });

  it('a returned line keeps no flag, and what comes back is counted as before (its sale’s earned lines decide)', () => {
    const coat = line({ grossCents: 8000, lineDiscountCents: 5000, promotionId: 'p-sale' });
    const back = { ...coat, lineId: 'r1', returned: true, originalLineId: coat.lineId, originalSaleId: '7b3c5f3e-8d1b-4c39-9a4b-2f4f9c5a1c02', salePriced: true };
    const ret = sale([back], { kind: 'exchange' });
    const marked = salePricedForPoints(ret, promotionOf);
    expect(marked.lines[0]).not.toHaveProperty('salePriced');
    expect(isPointsItem(back)).toBe(true);
    // A flagged returned item counts toward what came back from its sale either way.
    expect(returnedNetByOriginal(ret).get(back.originalSaleId)).toBe(3000);
    expect(returnedNetByOriginal(marked).get(back.originalSaleId)).toBe(3000);
  });

  it('old records and old settings parse as before: no flag, every item earns as it did', () => {
    const before = sale([line({ grossCents: 4000 })]);
    expect(before.lines[0]).not.toHaveProperty('salePriced');
    expect(earnsPoints(before.lines[0]!)).toBe(true);
    expect(LoyaltySettingsSchema.parse({ enabled: true, pointsPerDollar: 1, redeemPoints: 100, redeemValueCents: 500, minRedeemPoints: 100 })).toEqual({ ...ON });
  });
});

describe("UN-147: the register's receipt (receiptPoints) earns by the same rule", () => {
  const base = { customerIds: ['c-jane'], settings: ON, noPointsVariantIds: new Set<string>(), originals: new Map(), unsentReturns: [] };
  const s = sale([line({ grossCents: 8000, lineDiscountCents: 5000, promotionId: 'p-sale' }), line({ grossCents: 5000, lineDiscountCents: 500, discountReason: 'Damaged' })]);

  it("with the register's promotions, the sale-priced item earns nothing, as the server books it", () => {
    expect(receiptPoints({ ...base, sale: s, promotionOf })).toMatchObject({ earned: 45, net: 45 });
    expect(receiptPoints({ ...base, sale: s, promotionOf })!.earned).toBe(earned(s));
  });

  it('an older caller (no promotions given) counts the lines as they are', () => {
    expect(receiptPoints({ ...base, sale: s })).toMatchObject({ earned: 75 });
  });
});
