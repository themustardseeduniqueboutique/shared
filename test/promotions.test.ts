import { describe, expect, it } from 'vitest';
import {
  CatalogChangesSchema,
  PromotionInputSchema,
  PromotionSchema,
  SaleRecordSchema,
  applyPromotions,
  buildReceipt,
  decidePromotions,
  localDate,
  priceCart,
  promotionDiscountFor,
  promotionForCustomer,
  promotionRunsOn,
  promotionStatus,
  promotionsInPlay,
  receiptToText,
  salePromotionShares,
  verifySaleRecord,
  withPromotions,
  type Promotion,
  type PromotionInput,
  type PromotionLine,
} from '../src/index.js';

const UPDATED = '2026-11-30T12:00:00.000Z';
let seq = 0;
function promo(fields: PromotionInput, id = `p${++seq}`): Promotion {
  return PromotionSchema.parse({ id, updatedAt: UPDATED, ...fields });
}
const line = (l: Partial<PromotionLine> & { lineId: string; variantId: string; unitPriceCents: number }): PromotionLine => ({ quantity: 1, eligible: true, productId: null, ...l });
const RATES = [{ id: 'tax', name: 'Sales tax', ratePpm: 95_000, taxClassIds: ['general'] }];

describe('promotion rules (schema)', () => {
  const ok = (p: PromotionInput) => PromotionInputSchema.safeParse(p).success;
  const why = (p: PromotionInput) => {
    const r = PromotionInputSchema.safeParse(p);
    return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  };

  it('accepts each kind with what it needs', () => {
    expect(ok({ name: 'Holiday 25% off', kind: 'percent_off', percentBasisPoints: 2500, appliesTo: 'everything' })).toBe(true);
    expect(ok({ name: '$10 off jackets', kind: 'amount_off', amountCents: 1000, categoryIds: ['jackets'] })).toBe(true);
    expect(ok({ name: 'Clearance', kind: 'sale_price', salePrices: [{ variantId: 'v1', priceCents: 1999 }] })).toBe(true);
  });

  it('refuses incomplete or contradictory promotions with readable reasons', () => {
    expect(why({ name: 'x', kind: 'percent_off', appliesTo: 'everything' })).toContain('percentBasisPoints: a percent-off promotion needs a percent');
    expect(why({ name: 'x', kind: 'amount_off', appliesTo: 'everything' })).toContain('amountCents: an amount-off promotion needs an amount');
    expect(why({ name: 'x', kind: 'sale_price' })).toContain('salePrices: a sale-price promotion needs at least one item and price');
    expect(why({ name: 'x', kind: 'percent_off', percentBasisPoints: 1000 })).toContain('appliesTo: choose the items it applies to, or "everything"');
    expect(why({ name: 'x', kind: 'percent_off', percentBasisPoints: 1000, appliesTo: 'everything', code: 'SAVE10' })).toContain('code: only cashier promotions have a code');
    expect(why({ name: 'x', kind: 'percent_off', percentBasisPoints: 1000, appliesTo: 'everything', startDate: '2026-12-10', endDate: '2026-12-01' })).toContain('endDate: the last day is before the first day');
    expect(why({ name: 'x', kind: 'sale_price', salePrices: [{ variantId: 'v1', priceCents: 1 }, { variantId: 'v1', priceCents: 2 }] })).toContain('salePrices: item v1 is listed twice');
    expect(why({ name: 'x', kind: 'percent_off', percentBasisPoints: 1000, amountCents: 5, appliesTo: 'everything' })).toContain('amountCents: only amount-off and spend-and-get promotions have an amount');
    expect(ok({ name: 'x', kind: 'percent_off', percentBasisPoints: 10_001, appliesTo: 'everything' })).toBe(false);
    expect(ok({ name: '  ', kind: 'percent_off', percentBasisPoints: 1000, appliesTo: 'everything' })).toBe(false);
    expect(ok({ name: 'x', kind: 'percent_off', percentBasisPoints: 1000, appliesTo: 'everything', startDate: '2026-02-30' })).toBe(false);
  });

  it('normalizes cashier codes to upper case', () => {
    const p = PromotionInputSchema.parse({ name: 'Joy Susan 25% off', kind: 'percent_off', percentBasisPoints: 2500, brandIds: ['joy-susan'], trigger: 'cashier', code: ' joy-25 ' });
    expect(p.code).toBe('JOY-25');
    expect(PromotionInputSchema.safeParse({ name: 'x', kind: 'percent_off', percentBasisPoints: 1, appliesTo: 'everything', trigger: 'cashier', code: 'no spaces' }).success).toBe(false);
  });
});

describe('dates and status (store-local days, inclusive)', () => {
  const p = promo({ name: 'Weekend', kind: 'percent_off', percentBasisPoints: 2000, appliesTo: 'everything', startDate: '2026-12-04', endDate: '2026-12-06' });
  it('runs from the first day through the last day', () => {
    expect(['2026-12-03', '2026-12-04', '2026-12-06', '2026-12-07'].map((d) => promotionRunsOn(p, d))).toEqual([false, true, true, false]);
    expect(['2026-12-03', '2026-12-05', '2026-12-07'].map((d) => promotionStatus(p, d))).toEqual(['scheduled', 'running', 'ended']);
  });
  it('switched off never runs; open-ended runs forever', () => {
    expect(promotionStatus({ ...p, active: false }, '2026-12-05')).toBe('off');
    expect(promotionRunsOn({ active: true, startDate: null, endDate: null }, '2099-01-01')).toBe(true);
  });
  it('reads a device date as its local calendar day', () => {
    expect(localDate(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });
});

describe('discount for one line', () => {
  it('percent off rounds half up to the cent and never exceeds the price', () => {
    const p = promo({ name: '15%', kind: 'percent_off', percentBasisPoints: 1500, appliesTo: 'everything' });
    expect(promotionDiscountFor(p, { variantId: 'v', quantity: 1, unitPriceCents: 1999 })).toBe(300); // 299.85 -> 300
    expect(promotionDiscountFor(p, { variantId: 'v', quantity: 3, unitPriceCents: 1999 })).toBe(900); // 5997 * 15% = 899.55
    const all = promo({ name: '100%', kind: 'percent_off', percentBasisPoints: 10_000, appliesTo: 'everything' });
    expect(promotionDiscountFor(all, { variantId: 'v', quantity: 2, unitPriceCents: 500 })).toBe(1000);
  });
  it('amount off is per unit and capped at the line', () => {
    const p = promo({ name: '$10 off', kind: 'amount_off', amountCents: 1000, appliesTo: 'everything' });
    expect(promotionDiscountFor(p, { variantId: 'v', quantity: 2, unitPriceCents: 4800 })).toBe(2000);
    expect(promotionDiscountFor(p, { variantId: 'v', quantity: 2, unitPriceCents: 600 })).toBe(1200);
  });
  it('sale price only lowers a price', () => {
    const p = promo({ name: 'Clearance', kind: 'sale_price', salePrices: [{ variantId: 'v1', priceCents: 2999 }, { variantId: 'v2', priceCents: 5000 }] });
    expect(promotionDiscountFor(p, { variantId: 'v1', quantity: 2, unitPriceCents: 4800 })).toBe(3602);
    expect(promotionDiscountFor(p, { variantId: 'v2', quantity: 1, unitPriceCents: 4800 })).toBe(0);
    expect(promotionDiscountFor(p, { variantId: 'v3', quantity: 1, unitPriceCents: 4800 })).toBe(0);
  });
  it('matches by variant, product, category or brand, minus exclusions', () => {
    const p = promo({ name: 'Mix', kind: 'percent_off', percentBasisPoints: 1000, variantIds: ['v1'], productIds: ['p2'], categoryIds: ['c3'], brandIds: ['b4'], excludeVariantIds: ['v9'], excludeProductIds: ['p8'] });
    const at = (l: Partial<PromotionLine>) => promotionDiscountFor(p, { variantId: 'x', quantity: 1, unitPriceCents: 1000, ...l });
    expect([at({ variantId: 'v1' }), at({ productId: 'p2' }), at({ categoryId: 'c3' }), at({ brandId: 'b4' }), at({ productId: 'p5' })]).toEqual([100, 100, 100, 100, 0]);
    expect([at({ variantId: 'v9', productId: 'p2' }), at({ productId: 'p8', categoryId: 'c3' })]).toEqual([0, 0]);
    const everything = promo({ name: 'All', kind: 'percent_off', percentBasisPoints: 1000, appliesTo: 'everything', excludeProductIds: ['p8'] });
    expect(promotionDiscountFor(everything, { variantId: 'x', productId: 'p8', quantity: 1, unitPriceCents: 1000 })).toBe(0);
    expect(promotionDiscountFor(everything, { variantId: 'x', productId: 'p1', quantity: 1, unitPriceCents: 0 })).toBe(0);
  });
});

describe('applying promotions to a cart (never stacks)', () => {
  const today = '2026-12-05';
  const twenty = promo({ name: '20% off everything', kind: 'percent_off', percentBasisPoints: 2000, appliesTo: 'everything' }, 'b-twenty');
  const thirtyDresses = promo({ name: 'Dresses 30% off', kind: 'percent_off', percentBasisPoints: 3000, categoryIds: ['dresses'] }, 'c-dresses');
  const tenOff = promo({ name: '$10 off', kind: 'amount_off', amountCents: 1000, appliesTo: 'everything' }, 'a-ten');

  it('gives each item only its best promotion', () => {
    const applied = applyPromotions(
      [line({ lineId: 'l1', variantId: 'v1', unitPriceCents: 6000, categoryId: 'dresses' }), line({ lineId: 'l2', variantId: 'v2', unitPriceCents: 4000 }), line({ lineId: 'l3', variantId: 'v3', unitPriceCents: 3000 })],
      [twenty, thirtyDresses, tenOff],
      { today },
    );
    expect(applied).toEqual([
      { lineId: 'l1', promotionId: 'c-dresses', name: 'Dresses 30% off', discountCents: 1800 },
      // 20% of 40.00 = 8.00 < $10 off
      { lineId: 'l2', promotionId: 'a-ten', name: '$10 off', discountCents: 1000 },
      // 20% of 30.00 = 6.00 < $10: $10 again
      { lineId: 'l3', promotionId: 'a-ten', name: '$10 off', discountCents: 1000 },
    ]);
  });

  it('breaks ties the same way on every device (promotion id order)', () => {
    const a = promo({ name: 'A', kind: 'percent_off', percentBasisPoints: 1000, appliesTo: 'everything' }, 'zz');
    const b = promo({ name: 'B', kind: 'amount_off', amountCents: 100, appliesTo: 'everything' }, 'aa');
    const pick = (ps: Promotion[]) => applyPromotions([line({ lineId: 'l', variantId: 'v', unitPriceCents: 1000 })], ps, { today })[0]!.promotionId;
    expect(pick([a, b])).toBe('aa');
    expect(pick([b, a])).toBe('aa');
  });

  it('skips lines that are not eligible (manual discounts, returns, gift cards)', () => {
    expect(applyPromotions([line({ lineId: 'l', variantId: 'v', unitPriceCents: 1000, eligible: false })], [twenty], { today })).toEqual([]);
  });

  it('applies cashier promotions only when the cashier adds them', () => {
    const coupon = promo({ name: 'Joy Susan 25% off', kind: 'percent_off', percentBasisPoints: 2500, brandIds: ['joy'], trigger: 'cashier', code: 'JOY25' }, 'coupon');
    const cart = [line({ lineId: 'l', variantId: 'v', unitPriceCents: 8000, brandId: 'joy' })];
    expect(applyPromotions(cart, [coupon], { today })).toEqual([]);
    expect(applyPromotions(cart, [coupon], { today, cashierPromotionIds: ['coupon'] })).toEqual([{ lineId: 'l', promotionId: 'coupon', name: 'Joy Susan 25% off', discountCents: 2000 }]);
    expect(promotionsInPlay([coupon, twenty], today, ['coupon']).map((p) => p.id)).toEqual(['coupon', 'b-twenty']);
  });

  it('keeps items on sale at their sale price when a promotion skips items on sale, even if it would save more', () => {
    const sale = promo({ name: 'Markdown', kind: 'sale_price', salePrices: [{ variantId: 'v', priceCents: 2400 }] }, 'markdown');
    const everything = promo({ name: '20% off', kind: 'percent_off', percentBasisPoints: 2000, appliesTo: 'everything', skipItemsOnSale: true }, 'all20');
    const cart = [line({ lineId: 'l', variantId: 'v', unitPriceCents: 2600 }), line({ lineId: 'm', variantId: 'w', unitPriceCents: 2600 })];
    expect(applyPromotions(cart, [sale, everything], { today })).toEqual([
      { lineId: 'l', promotionId: 'markdown', name: 'Markdown', discountCents: 200 }, // not 20% (5.20): it's on sale
      { lineId: 'm', promotionId: 'all20', name: '20% off', discountCents: 520 },
    ]);
    // Without the setting, the bigger saving wins.
    const plain = promo({ name: '20% off', kind: 'percent_off', percentBasisPoints: 2000, appliesTo: 'everything' }, 'all20');
    expect(applyPromotions(cart, [sale, plain], { today })[0]).toMatchObject({ promotionId: 'all20', discountCents: 520 });
  });

  it('ignores promotions that are off or outside their dates', () => {
    const off = promo({ name: 'Off', kind: 'percent_off', percentBasisPoints: 9000, appliesTo: 'everything', active: false });
    const later = promo({ name: 'Later', kind: 'percent_off', percentBasisPoints: 9000, appliesTo: 'everything', startDate: '2026-12-24' });
    const cart = [line({ lineId: 'l', variantId: 'v', unitPriceCents: 1000 })];
    expect(applyPromotions(cart, [off, later, twenty], { today })).toEqual([{ lineId: 'l', promotionId: 'b-twenty', name: '20% off everything', discountCents: 200 }]);
  });

  it('models the store’s Erply campaigns: clearance prices, 20% off everything except some products and items on sale', () => {
    // CLEARANCE FINAL SALE price list, Small Business Saturday 20% (cashier-triggered, excludes 84
    // products and discounted items), 25% off Holiday Fragrance (automatic, selected products).
    const clearance = promo({ name: 'Clearance', kind: 'sale_price', salePrices: [{ variantId: 'clear-1', priceCents: 1499 }] }, 'clearance');
    const saturday = promo({ name: 'Small Business Saturday', kind: 'percent_off', percentBasisPoints: 2000, appliesTo: 'everything', excludeProductIds: ['candle'], skipItemsOnSale: true, trigger: 'cashier' }, 'sbs');
    const fragrance = promo({ name: 'Holiday Fragrance 25% off', kind: 'percent_off', percentBasisPoints: 2500, productIds: ['perfume'], endDate: '2026-12-25' }, 'frag');
    const applied = applyPromotions(
      [
        line({ lineId: 'clear', variantId: 'clear-1', productId: 'tee', unitPriceCents: 2600 }),
        line({ lineId: 'candle', variantId: 'candle-1', productId: 'candle', unitPriceCents: 1800 }),
        line({ lineId: 'perfume', variantId: 'perfume-1', productId: 'perfume', unitPriceCents: 6400 }),
        line({ lineId: 'dress', variantId: 'dress-1', productId: 'dress', unitPriceCents: 5000 }),
      ],
      [clearance, saturday, fragrance],
      { today, cashierPromotionIds: ['sbs'] },
    );
    expect(applied).toEqual([
      { lineId: 'clear', promotionId: 'clearance', name: 'Clearance', discountCents: 1101 }, // sale price wins; 20% skipped (on sale)
      { lineId: 'perfume', promotionId: 'frag', name: 'Holiday Fragrance 25% off', discountCents: 1600 }, // 25% beats 20%
      { lineId: 'dress', promotionId: 'sbs', name: 'Small Business Saturday', discountCents: 1000 },
    ]);
  });
});

describe('promotion or manual discounts: whichever saves more (QC Q33)', () => {
  const today = '2026-12-05';
  const p25 = promo({ name: 'Dresses 25% off', kind: 'percent_off', percentBasisPoints: 2500, categoryIds: ['dresses'] }, 'dresses25');
  const dress = (manual: number) => line({ lineId: 'l', variantId: 'v', unitPriceCents: 6000, categoryId: 'dresses', manualDiscountCents: manual });

  it('keeps the promotion when it saves more than the cashier’s discount', () => {
    expect(decidePromotions([dress(600)], [p25], { today })).toEqual([{ lineId: 'l', promotionId: 'dresses25', name: 'Dresses 25% off', promotionCents: 1500, manualCents: 600, applied: 'promotion' }]);
    expect(applyPromotions([dress(600)], [p25], { today })).toEqual([{ lineId: 'l', promotionId: 'dresses25', name: 'Dresses 25% off', discountCents: 1500 }]);
  });

  it('keeps the cashier’s discount when it saves more, or the same', () => {
    expect(decidePromotions([dress(2400)], [p25], { today })[0]).toMatchObject({ promotionCents: 1500, manualCents: 2400, applied: 'manual' });
    expect(decidePromotions([dress(1500)], [p25], { today })[0]).toMatchObject({ applied: 'manual' });
    expect(applyPromotions([dress(2400)], [p25], { today })).toEqual([]);
  });

  it('applies the promotion when there is no manual discount, and decides nothing when no promotion applies', () => {
    expect(decidePromotions([dress(0)], [p25], { today })[0]).toMatchObject({ applied: 'promotion', manualCents: 0 });
    expect(decidePromotions([line({ lineId: 'x', variantId: 'v', unitPriceCents: 6000, manualDiscountCents: 900 })], [p25], { today })).toEqual([]);
  });
});

describe('pricing with promotions', () => {
  const today = '2026-12-05';
  const items = [
    { lineId: 'l1', variantId: 'v1', quantity: 1, unitPriceCents: 6000, taxClassId: 'general' },
    { lineId: 'l2', variantId: 'v2', quantity: 2, unitPriceCents: 2000, taxClassId: 'general' },
  ];
  const holiday = promo({ name: 'Holiday 25% off', kind: 'percent_off', percentBasisPoints: 2500, variantIds: ['v1'] }, 'holiday');
  const applied = applyPromotions(items.map((i) => ({ ...i, eligible: true })), [holiday], { today });
  const lines = withPromotions(items, applied);

  it('turns a promotion into a fixed line discount that skips the order discount', () => {
    expect(lines[0]).toMatchObject({ discount: { kind: 'amount', cents: 1500, reason: 'Holiday 25% off' }, excludeFromCartDiscount: true });
    expect(lines[1]).toEqual(items[1]);
    const priced = priceCart(lines, RATES, { kind: 'percent', basisPoints: 1000 });
    expect(priced.lines.map((l) => [l.lineDiscountCents, l.cartDiscountCents])).toEqual([
      [1500, 0], // promotion only: never stacks with the 10% order discount
      [0, 400], // 10% of 40.00
    ]);
    expect(priced.totals.discountTotalCents).toBe(1900);
  });

  it('caps an amount order discount at what the other lines are worth; nothing when every line is promoted', () => {
    expect(priceCart(lines, RATES, { kind: 'amount', cents: 10_000 }).lines.map((l) => l.cartDiscountCents)).toEqual([0, 4000]);
    const allPromoted = lines.map((l) => ({ ...l, excludeFromCartDiscount: true }));
    const priced = priceCart(allPromoted, RATES, { kind: 'percent', basisPoints: 5000 });
    expect(priced.totals.cartDiscountCents).toBe(0);
  });

  it('builds a sale record the API accepts, and the receipt names the promotion', () => {
    const priced = priceCart(lines, RATES, null);
    const sale = SaleRecordSchema.parse({
      id: '7f2c1d3e-1111-4111-8111-111111111111',
      kind: 'sale',
      registerId: 'r1',
      receiptNumber: 'R1-000001',
      staffUserId: 's1',
      completedAt: '2026-12-05T18:00:00.000Z',
      lines: priced.lines.map((l) => {
        const a = applied.find((x) => x.lineId === l.lineId);
        return { ...l, sku: l.variantId.toUpperCase(), description: l.lineId === 'l1' ? 'Velvet dress' : 'Scarf', promotionId: a?.promotionId ?? null, discountLabel: a?.name ?? null };
      }),
      taxes: priced.taxes,
      subtotalCents: priced.totals.subtotalCents,
      discountTotalCents: priced.totals.discountTotalCents,
      taxTotalCents: priced.totals.taxTotalCents,
      totalCents: priced.totals.totalCents,
      tenders: [{ id: 't1', type: 'cash', amountCents: priced.totals.totalCents }],
      changeDueCents: 0,
    });
    expect(verifySaleRecord(sale)).toEqual([]);
    expect(sale.lines[0]).toMatchObject({ promotionId: 'holiday', discountLabel: 'Holiday 25% off' });
    expect(sale.lines[1]).toMatchObject({ promotionId: null, discountLabel: null });
    const text = receiptToText(buildReceipt(sale, { name: 'Test Store', addressLines: [], footerLines: [] }, { width: 42 }), 42);
    expect(text).toContain('  Holiday 25% off');
    expect(text).toContain('-$15.00');
    // A line discount without a label still says "Discount".
    const plain = { ...sale, lines: sale.lines.map((l) => ({ ...l, discountLabel: null })) };
    expect(receiptToText(buildReceipt(plain, { name: 'Test Store', addressLines: [], footerLines: [] }, { width: 42 }), 42)).toContain('  Discount');
  });
});

describe('catalog pull', () => {
  it('carries promotions, and older servers that send none still parse', () => {
    const base = { cursor: '5', products: [], variants: [], taxClasses: [], taxRates: [], staff: [] };
    expect(CatalogChangesSchema.parse(base).promotions).toEqual([]);
    const p = promo({ name: 'Weekend', kind: 'percent_off', percentBasisPoints: 2000, appliesTo: 'everything' });
    expect(CatalogChangesSchema.parse({ ...base, promotions: [p] }).promotions[0]!.name).toBe('Weekend');
  });
});

describe('promotion days are store days (QC round 3)', () => {
  const withZone = <T>(tz: string, fn: () => T): T => {
    const saved = process.env.TZ;
    process.env.TZ = tz;
    try {
      return fn();
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
  };
  // 05:00 UTC on Nov 30 is 11 PM on Nov 29 in the store (Central), 7 PM on Nov 30 in Kiritimati (UTC+14).
  const at = new Date('2026-11-30T05:00:00Z');

  it('localDate gives the store’s day whatever zone the computer is set to', () => {
    for (const tz of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Europe/London', 'UTC', 'America/Chicago']) {
      withZone(tz, () => expect(localDate(at), tz).toBe('2026-11-29'));
    }
    // The control: the computer's own calendar day does differ there.
    withZone('Pacific/Kiritimati', () => expect(at.getDate()).toBe(30));
    expect(localDate(at, 'Asia/Tokyo')).toBe('2026-11-30');
  });

  it('a promotion ending on the 29th still runs at 11 PM on the 29th, store time, on a PC set to another zone', () => {
    const p = { active: true, startDate: '2026-11-20', endDate: '2026-11-29' };
    withZone('Pacific/Kiritimati', () => {
      expect(promotionRunsOn(p, localDate(at))).toBe(true);
      expect(promotionRunsOn(p, localDate(new Date('2026-11-30T06:00:00Z')))).toBe(false); // midnight in the store
    });
  });
});

describe('promotions for tagged customers (CUS-06 / CUS-07)', () => {
  const staff = PromotionSchema.parse({ id: 'p-staff', updatedAt: '2026-11-30T00:00:00.000Z', name: 'Staff 20%', kind: 'percent_off', percentBasisPoints: 2000, appliesTo: 'everything', customerTags: ['Staff', 'staff', ' Owner '] });
  const line = { lineId: 'l1', variantId: 'v1', quantity: 1, unitPriceCents: 5000, productId: 'p1', categoryId: 'c-dresses', brandId: null, eligible: true };

  it('keeps each tag once (whatever the case) and matches without regard to case', () => {
    expect(staff.customerTags).toEqual(['Staff', 'Owner']);
    expect(promotionForCustomer(staff, ['STAFF'])).toBe(true);
    expect(promotionForCustomer(staff, ['owner'])).toBe(true);
    expect(promotionForCustomer(staff, ['VIP'])).toBe(false);
    expect(promotionForCustomer(staff, [])).toBe(false); // no customer, no staff price
    expect(promotionForCustomer({ customerTags: [] }, [])).toBe(true); // everyone's promotions
  });

  it('applies only when the sale’s customer has the tag, and still never stacks', () => {
    const today = '2026-11-30';
    expect(applyPromotions([line], [staff], { today })).toEqual([]);
    expect(applyPromotions([line], [staff], { today, customerTags: ['staff'] })).toEqual([{ lineId: 'l1', promotionId: 'p-staff', name: 'Staff 20%', discountCents: 1000 }]);
    // A better promotion everyone gets wins over the staff price; they never add up.
    const dresses = PromotionSchema.parse({ id: 'p-dresses', updatedAt: '2026-11-30T00:00:00.000Z', name: 'Dresses 25%', kind: 'percent_off', percentBasisPoints: 2500, categoryIds: ['c-dresses'] });
    expect(applyPromotions([line], [staff, dresses], { today, customerTags: ['staff'] }).map((a) => [a.promotionId, a.discountCents])).toEqual([['p-dresses', 1250]]);
  });
});

describe('buy N get M and spend X get Y (PRO-05 / PRO-06): worked out over the whole sale', () => {
  const today = '2026-11-30';
  const SCARVES = { appliesTo: 'selected' as const, categoryIds: ['c-scarves'] };
  const b2g1 = promo({ name: 'Buy 2 scarves, get 1 free', kind: 'buy_get', buyQuantity: 2, getQuantity: 1, percentBasisPoints: 10_000, ...SCARVES }, 'p-b2g1');
  const spend = promo({ name: 'Spend $100, get $10 off', kind: 'spend_get', thresholdCents: 10_000, amountCents: 1000, appliesTo: 'everything' }, 'p-spend');
  const scarf = (lineId: string, price: number, quantity = 1) => line({ lineId, variantId: `v-${lineId}`, unitPriceCents: price, quantity, categoryId: 'c-scarves' });
  const run = (lines: PromotionLine[], promotions: Promotion[]) => applyPromotions(lines, promotions, { today }).map((a) => [a.lineId, a.promotionId, a.discountCents]);

  it('schema: each needs its numbers, and refuses contradictions', () => {
    expect(PromotionInputSchema.safeParse({ name: 'B2G1', kind: 'buy_get', buyQuantity: 2, getQuantity: 1, percentBasisPoints: 10_000, appliesTo: 'everything' }).success).toBe(true);
    expect(PromotionInputSchema.safeParse({ name: 'Spend', kind: 'spend_get', thresholdCents: 10_000, amountCents: 1000, appliesTo: 'everything' }).success).toBe(true);
    const why = (p: PromotionInput) => {
      const r = PromotionInputSchema.safeParse(p);
      return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    };
    expect(why({ name: 'B', kind: 'buy_get', appliesTo: 'everything' })).toEqual(['buyQuantity: say how many to buy', 'getQuantity: say how many get the discount', 'percentBasisPoints: say what they get off (100% = free)']);
    expect(why({ name: 'S', kind: 'spend_get', appliesTo: 'everything', thresholdCents: 1000, amountCents: 2000 })).toEqual(['amountCents: what comes off is more than the amount to spend']);
    expect(why({ name: 'P', kind: 'percent_off', percentBasisPoints: 1000, appliesTo: 'everything', buyQuantity: 2, thresholdCents: 500 })).toEqual([
      'buyQuantity: only buy-N-get-M promotions have a quantity to buy',
      'thresholdCents: only spend-and-get promotions have an amount to spend',
    ]);
    // Older stored promotions (no new fields) still read.
    expect(PromotionSchema.parse({ id: 'old', updatedAt: UPDATED, name: 'Old', kind: 'percent_off', percentBasisPoints: 1000, appliesTo: 'everything' }).buyQuantity).toBeUndefined();
  });

  it('buy 2 get 1 free: for every 3 matching units the cheapest units’ price comes off, shared over the matching items by price (QC Q49)', () => {
    // 5 scarves: one group of 3, so one unit free: the cheapest ($15), shared over the $110 of scarves.
    expect(run([scarf('a', 3000), scarf('b', 2000, 2), scarf('c', 1500), scarf('d', 2500)], [b2g1])).toEqual([
      ['a', 'p-b2g1', 409],
      ['b', 'p-b2g1', 545],
      ['c', 'p-b2g1', 205],
      ['d', 'p-b2g1', 341],
    ]);
    // 6 scarves: two groups, so the two cheapest units ($40) come off, shared over the $145.
    expect(run([scarf('a', 3000), scarf('b', 2000, 2), scarf('d', 2500, 3)], [b2g1])).toEqual([
      ['a', 'p-b2g1', 828],
      ['b', 'p-b2g1', 1103],
      ['d', 'p-b2g1', 2069],
    ]);
    // QC's example: $30 / $20 / $10, the $10 off is shared, so returning the $30 scarf refunds $25 (not $30).
    expect(run([scarf('a', 3000), scarf('b', 2000), scarf('c', 1000)], [b2g1])).toEqual([
      ['a', 'p-b2g1', 500],
      ['b', 'p-b2g1', 333],
      ['c', 'p-b2g1', 167],
    ]);
    // 2 scarves: no group yet.
    expect(run([scarf('a', 3000), scarf('b', 2000)], [b2g1])).toEqual([]);
    // Non-matching items don't count.
    expect(run([scarf('a', 3000), scarf('b', 2000), line({ lineId: 'x', variantId: 'v-x', unitPriceCents: 500 })], [b2g1])).toEqual([]);
  });

  it('buy 3 get 2 at 50% off: each free unit rounds on its own price, then the saving is shared by price', () => {
    const half = promo({ name: 'Buy 3 get 2 half off', kind: 'buy_get', buyQuantity: 3, getQuantity: 2, percentBasisPoints: 5000, ...SCARVES }, 'p-half');
    // Two $19.99 units at 50% off: $10.00 each (rounded on each unit), $20.00 shared over $139.97.
    const shares = run([scarf('a', 1999), scarf('b', 1999), scarf('c', 1999), scarf('d', 4000, 2)], [half]);
    expect(shares).toEqual([
      ['a', 'p-half', 286],
      ['b', 'p-half', 286],
      ['c', 'p-half', 285],
      ['d', 'p-half', 1143],
    ]);
    expect(shares.reduce((a, s) => a + Number(s[2]), 0)).toBe(2000);
  });

  it('spend $100 get $10: shared by price once the matching items reach $100; nothing below it; once per sale', () => {
    expect(run([line({ lineId: 'a', variantId: 'va', unitPriceCents: 6000 }), line({ lineId: 'b', variantId: 'vb', unitPriceCents: 4000 })], [spend])).toEqual([
      ['a', 'p-spend', 600],
      ['b', 'p-spend', 400],
    ]);
    expect(run([line({ lineId: 'a', variantId: 'va', unitPriceCents: 6000 }), line({ lineId: 'b', variantId: 'vb', unitPriceCents: 3999 })], [spend])).toEqual([]);
    const big = run([line({ lineId: 'a', variantId: 'va', unitPriceCents: 25_000 })], [spend]);
    expect(big).toEqual([['a', 'p-spend', 1000]]);
  });

  it('never stacks: items with their own promotion keep it and don’t count; the sale-wide one that saves more goes first', () => {
    const dresses = promo({ name: 'Dresses 25% off', kind: 'percent_off', percentBasisPoints: 2500, categoryIds: ['c-dresses'] }, 'p-dresses');
    const dress = line({ lineId: 'dress', variantId: 'v-dress', unitPriceCents: 8000, categoryId: 'c-dresses' });
    // The dress keeps its 25%; the $80 dress doesn't count towards "spend $100", so two scarves ($50) don't reach it.
    expect(run([dress, scarf('a', 3000), scarf('b', 2000)], [dresses, spend])).toEqual([['dress', 'p-dresses', 2000]]);
    // Three scarves: buy 2 get 1 ($15 off, shared) beats spend $100 (not reached); the dress keeps its own promotion.
    const shared = [
      ['a', 'p-b2g1', 692],
      ['b', 'p-b2g1', 462],
      ['c', 'p-b2g1', 346],
    ];
    expect(run([dress, scarf('a', 3000), scarf('b', 2000), scarf('c', 1500)], [dresses, spend, b2g1])).toEqual([['dress', 'p-dresses', 2000], ...shared]);
    // Without the dress promotion, spend $100 ($10 over $145) saves less than the free scarf ($15): the scarves
    // take buy 2 get 1 and are used up by it, so the dress alone ($80) doesn't reach $100.
    expect(run([dress, scarf('a', 3000), scarf('b', 2000), scarf('c', 1500)], [spend, b2g1])).toEqual(shared);
  });

  it('a deal is weighed as a whole against the cashier’s discounts on its items, never kept in part (QC Q33, Q49); per-line pricing ignores these kinds', () => {
    // $15 off the cheapest scarf by the cashier saves as much as the whole deal: the discount stays, and
    // no scarf takes the deal (the other two don't keep their parts of it next to the discount).
    const d = decidePromotions([scarf('a', 3000), scarf('b', 2000), { ...scarf('c', 1500), manualDiscountCents: 1500 }], [b2g1], { today });
    expect(d.map((x) => [x.lineId, x.promotionCents, x.manualCents, x.applied, x.saleWide])).toEqual([
      ['a', 692, 0, 'manual', true],
      ['b', 462, 0, 'manual', true],
      ['c', 346, 1500, 'manual', true],
    ]);
    // $5 off it: the deal ($15) saves more than the discounts ($5), so all three take it, the $5 line too.
    const d2 = decidePromotions([scarf('a', 3000), scarf('b', 2000), { ...scarf('c', 1500), manualDiscountCents: 500 }], [b2g1], { today });
    expect(d2.map((x) => [x.lineId, x.applied])).toEqual([
      ['a', 'promotion'],
      ['b', 'promotion'],
      ['c', 'promotion'],
    ]);
    expect(promotionDiscountFor(b2g1, { variantId: 'v', quantity: 3, unitPriceCents: 1000, categoryId: 'c-scarves' })).toBe(0);
    expect(promotionDiscountFor(spend, { variantId: 'v', quantity: 1, unitPriceCents: 50_000 })).toBe(0);
  });

  it('prices into a sale record the API accepts (each line carries its part as a line discount)', () => {
    const cart = [
      { lineId: 'a', variantId: 'v-a', quantity: 2, unitPriceCents: 2000, taxClassId: 'general' },
      { lineId: 'b', variantId: 'v-b', quantity: 1, unitPriceCents: 1500, taxClassId: 'general' },
    ];
    const applied = applyPromotions(
      cart.map((c) => ({ ...c, categoryId: 'c-scarves', eligible: true })),
      [b2g1],
      { today },
    );
    expect(applied).toEqual([
      { lineId: 'a', promotionId: 'p-b2g1', name: 'Buy 2 scarves, get 1 free', discountCents: 1091 },
      { lineId: 'b', promotionId: 'p-b2g1', name: 'Buy 2 scarves, get 1 free', discountCents: 409 },
    ]);
    const priced = priceCart(withPromotions(cart, applied), RATES);
    expect(priced.totals.discountTotalCents).toBe(1500);
    expect(priced.lines.find((l) => l.lineId === 'a')).toMatchObject({ lineDiscountCents: 1091, netCents: 2909 });
    expect(priced.lines.find((l) => l.lineId === 'b')).toMatchObject({ lineDiscountCents: 409, netCents: 1091 });
  });

  it('spend $X counts what the customer pays for the items, after the cashier’s line and order discounts (QC Q50)', () => {
    const a = line({ lineId: 'a', variantId: 'va', unitPriceCents: 6000 });
    // Two $60 items with $30 off one: $90 to pay, below $100, so nothing (before Q50 the other item got $5 off).
    expect(run([a, line({ lineId: 'b', variantId: 'vb', unitPriceCents: 6000, manualDiscountCents: 3000 })], [spend])).toEqual([]);
    // $10 off one: $110 to pay reaches it, but the deal ($10) saves no more than the cashier's discounts on its
    // items ($10): the discount stays, and the deal applies to neither item (never part of it).
    expect(run([a, line({ lineId: 'b', variantId: 'vb', unitPriceCents: 6000, manualDiscountCents: 1000 })], [spend])).toEqual([]);
    // $55 + $50 with $8 off the $50: $97 to pay is below $100, so no deal, although the deal ($10) would save
    // more than the $8 discount (counting prices before the discount, $105, it would have applied).
    expect(run([line({ lineId: 'a', variantId: 'va', unitPriceCents: 5500 }), line({ lineId: 'b', variantId: 'vb', unitPriceCents: 5000, manualDiscountCents: 800 })], [spend])).toEqual([]);
    // $4 off one: $116 to pay; the deal ($10) saves more than the discounts ($4): both take $5.
    expect(run([a, line({ lineId: 'b', variantId: 'vb', unitPriceCents: 6000, manualDiscountCents: 400 })], [spend])).toEqual([
      ['a', 'p-spend', 500],
      ['b', 'p-spend', 500],
    ]);
    // The shares follow price only, so a check that can't see the cashier's discounts (the API's) gets the same ones.
    expect([...salePromotionShares(spend, [{ lineId: 'a', variantId: 'va', quantity: 1, unitPriceCents: 6000 }, { lineId: 'b', variantId: 'vb', quantity: 1, unitPriceCents: 6000 }])]).toEqual([
      ['a', 500],
      ['b', 500],
    ]);
  });
});

describe('"No discounts" items (PRO-09): a set price still applies, discount promotions skip them', () => {
  const today = '2026-11-30';
  // Erply's Clearance price list imports as a sale-price promotion; its items are the "No discounts" ones.
  const clearance = promo({ name: 'Clearance Final Sale', kind: 'sale_price', salePrices: [{ variantId: 'v-scarf', priceCents: 1900 }] }, 'p-clear');
  const twenty = promo({ name: '20% off everything', kind: 'percent_off', percentBasisPoints: 2000, appliesTo: 'everything' }, 'p-20');
  const b2g1 = promo({ name: 'Buy 2 get 1 free', kind: 'buy_get', buyQuantity: 2, getQuantity: 1, percentBasisPoints: 10_000, appliesTo: 'everything' }, 'p-b2g1');
  const scarf = line({ lineId: 'scarf', variantId: 'v-scarf', unitPriceCents: 3200, noDiscounts: true });
  const run = (lines: PromotionLine[], promotions: Promotion[]) => applyPromotions(lines, promotions, { today }).map((a) => [a.lineId, a.promotionId, a.discountCents]);

  it('the scarf sells at its clearance price ($19.00 of $32.00) while marked No discounts', () => {
    expect(run([scarf], [clearance, twenty])).toEqual([['scarf', 'p-clear', 1300]]);
  });
  it('a 20% promotion still skips it (and still applies to other items)', () => {
    const dress = line({ lineId: 'dress', variantId: 'v-dress', unitPriceCents: 5000 });
    expect(run([scarf, dress], [twenty])).toEqual([['dress', 'p-20', 1000]]);
  });
  it('it neither counts towards nor shares in a whole-sale deal', () => {
    const tops = ['a', 'b'].map((id) => line({ lineId: id, variantId: `v-${id}`, unitPriceCents: 2000 }));
    // Two tops and the scarf are three items, but the scarf doesn't count: no group of three.
    expect(run([...tops, { ...scarf, lineId: 'scarf2' }], [b2g1])).toEqual([]);
  });
});

describe('"No discounts" items (PRO-09): a set price still applies, discount promotions skip them', () => {
  const today = '2026-11-30';
  // Erply's Clearance price list imports as a sale-price promotion; its items are the "No discounts" ones.
  const clearance = promo({ name: 'Clearance Final Sale', kind: 'sale_price', salePrices: [{ variantId: 'v-scarf', priceCents: 1900 }] }, 'p-clear');
  const twenty = promo({ name: '20% off everything', kind: 'percent_off', percentBasisPoints: 2000, appliesTo: 'everything' }, 'p-20');
  const b2g1 = promo({ name: 'Buy 2 get 1 free', kind: 'buy_get', buyQuantity: 2, getQuantity: 1, percentBasisPoints: 10_000, appliesTo: 'everything' }, 'p-b2g1');
  const scarf = line({ lineId: 'scarf', variantId: 'v-scarf', unitPriceCents: 3200, noDiscounts: true });
  const run = (lines: PromotionLine[], promotions: Promotion[]) => applyPromotions(lines, promotions, { today }).map((a) => [a.lineId, a.promotionId, a.discountCents]);

  it('the scarf sells at its clearance price ($19.00 of $32.00) while marked No discounts', () => {
    expect(run([scarf], [clearance, twenty])).toEqual([['scarf', 'p-clear', 1300]]);
  });
  it('a 20% promotion still skips it (and still applies to other items)', () => {
    const dress = line({ lineId: 'dress', variantId: 'v-dress', unitPriceCents: 5000 });
    expect(run([scarf, dress], [twenty])).toEqual([['dress', 'p-20', 1000]]);
  });
  it('it neither counts towards nor shares in a whole-sale deal', () => {
    const tops = ['a', 'b'].map((id) => line({ lineId: id, variantId: `v-${id}`, unitPriceCents: 2000 }));
    // Two tops and the scarf are three items, but the scarf doesn't count: no group of three.
    expect(run([...tops, { ...scarf, lineId: 'scarf2' }], [b2g1])).toEqual([]);
  });
});
