import { describe, expect, it } from 'vitest';
import {
  CustomerInputSchema,
  CustomerMergeSchema,
  DEFAULT_LOYALTY_SETTINGS,
  PointsAdjustmentSchema,
  SaleRecordSchema,
  StoreCreditAdjustmentSchema,
  customerName,
  formatPhone,
  loyaltyEligibleCents,
  maxRedemption,
  phoneDigits,
  pointsEarnedFor,
  pointsForValue,
  pointsToReverse,
  pointsValueCents,
  returnedNetByOriginal,
  soldNetCents,
  type LoyaltySettings,
  earnsPoints,
  ORDER_PAYMENT_VARIANT_ID,
  POINTS_NOT_FOR_ORDER_PAYMENTS,
  paysTowardOrder,
  pointsPaidTowardOrderCents,
  WEB_FEE_VARIANT_PREFIX,
  WEB_SHIPPING_VARIANT_ID,
} from '../src/index.js';

const on: LoyaltySettings = { ...DEFAULT_LOYALTY_SETTINGS, enabled: true };

describe('customer input', () => {
  it('trims, nulls empty text, lower-cases email, de-duplicates tags', () => {
    const c = CustomerInputSchema.parse({
      firstName: '  Jane ',
      email: ' Jane@Example.COM ',
      phone: '  ',
      notes: '',
      tags: ['VIP', 'vip', ' Prefers M '],
    });
    expect(c).toEqual({
      firstName: 'Jane',
      lastName: '',
      email: 'jane@example.com',
      phone: null,
      notes: null,
      tags: ['VIP', 'Prefers M'],
      marketingOptIn: false,
    });
  });

  it('offers by text are only changed when sent (an older register leaves them as they are)', () => {
    expect(CustomerInputSchema.parse({ firstName: 'A' }).marketingTexts).toBeUndefined();
    expect(CustomerInputSchema.parse({ firstName: 'A', marketingTexts: true })).toMatchObject({ marketingOptIn: false, marketingTexts: true });
    expect(CustomerInputSchema.parse({ firstName: 'A', marketingOptIn: true, marketingTexts: false })).toMatchObject({ marketingOptIn: true, marketingTexts: false });
    expect(CustomerInputSchema.safeParse({ firstName: 'A', marketingTexts: 'yes' }).success).toBe(false);
  });

  it('rejects a missing first name, bad email and bad phone', () => {
    expect(CustomerInputSchema.safeParse({ firstName: ' ' }).success).toBe(false);
    expect(CustomerInputSchema.safeParse({ firstName: 'A', email: 'not-an-email' }).success).toBe(false);
    expect(CustomerInputSchema.safeParse({ firstName: 'A', phone: '12' }).success).toBe(false);
    expect(CustomerInputSchema.safeParse({ firstName: 'A', phone: 'call me' }).success).toBe(false);
    expect(CustomerInputSchema.safeParse({ firstName: 'A', phone: '+1 (918) 555-0101' }).success).toBe(true);
  });

  it('matches and formats phone numbers', () => {
    expect(phoneDigits('+1 (918) 555-0101')).toBe('9185550101');
    expect(phoneDigits('918.555.0101')).toBe('9185550101');
    expect(phoneDigits('')).toBeNull();
    expect(formatPhone('9185550101')).toBe('(918) 555-0101');
    expect(formatPhone('+44 20 7946 0958')).toBe('+44 20 7946 0958');
    expect(customerName({ firstName: 'Jane', lastName: '' })).toBe('Jane');
    expect(customerName({ firstName: '', lastName: '' })).toBe('Customer');
  });

  it('validates adjustments and merges', () => {
    expect(PointsAdjustmentSchema.safeParse({ points: 0, reason: 'oops' }).success).toBe(false);
    expect(PointsAdjustmentSchema.safeParse({ points: 50, reason: '' }).success).toBe(false);
    expect(PointsAdjustmentSchema.safeParse({ points: -50, reason: 'Birthday bonus fix' }).success).toBe(true);
    expect(StoreCreditAdjustmentSchema.safeParse({ amountCents: 12.5, reason: 'fix it' }).success).toBe(false);
    expect(StoreCreditAdjustmentSchema.safeParse({ amountCents: 10_000_001, reason: 'too much' }).success).toBe(false);
    expect(StoreCreditAdjustmentSchema.safeParse({ amountCents: -2500, reason: 'Cashed out' }).success).toBe(true);
    expect(CustomerMergeSchema.safeParse({ keepId: 'a', mergeId: 'a' }).success).toBe(false);
  });
});

describe('loyalty math', () => {
  it('earns whole points per dollar, rounded down, only when enabled', () => {
    expect(pointsEarnedFor(4999, on)).toBe(49);
    expect(pointsEarnedFor(4999, { ...on, pointsPerDollar: 2 })).toBe(99);
    expect(pointsEarnedFor(4999, DEFAULT_LOYALTY_SETTINGS)).toBe(0);
    expect(pointsEarnedFor(-500, on)).toBe(0);
  });

  it('values points down and charges points up', () => {
    // 100 points = $5.00 -> 1 point = 5 cents
    expect(pointsValueCents(250, on)).toBe(1250);
    expect(pointsForValue(1250, on)).toBe(250);
    expect(pointsForValue(1251, on)).toBe(251);
    // 75 points = $5.00 (6.67 cents a point)
    const odd = { ...on, redeemPoints: 75 };
    expect(pointsValueCents(2, odd)).toBe(13);
    expect(pointsForValue(7, odd)).toBe(2);
    for (let v = 1; v < 2000; v += 37) {
      // Points never buy more than they're worth.
      expect(pointsValueCents(pointsForValue(v, odd), odd)).toBeGreaterThanOrEqual(v);
    }
  });

  it('caps a redemption at the balance and the amount due, respecting the minimum', () => {
    expect(maxRedemption(400, 1000, on)).toEqual({ points: 200, valueCents: 1000 });
    expect(maxRedemption(150, 5000, on)).toEqual({ points: 150, valueCents: 750 });
    expect(maxRedemption(99, 5000, on)).toEqual({ points: 0, valueCents: 0 });
    expect(maxRedemption(400, 1000, DEFAULT_LOYALTY_SETTINGS)).toEqual({ points: 0, valueCents: 0 });
    const odd = { ...on, redeemPoints: 75, minRedeemPoints: 0 };
    const r = maxRedemption(10, 100_000, odd);
    expect(r.points).toBeLessThanOrEqual(10);
    expect(r.valueCents).toBe(pointsValueCents(10, odd));
  });

  const line = (over: Partial<Record<string, unknown>>) => ({
    lineId: String(Math.random()),
    variantId: 'v1',
    sku: 'S',
    description: 'Dress',
    quantity: 1,
    unitPriceCents: 5000,
    taxClassId: null,
    grossCents: 5000,
    lineDiscountCents: 0,
    cartDiscountCents: 0,
    netCents: 5000,
    taxCents: 0,
    totalCents: 5000,
    ...over,
  });
  const record = (over: Record<string, unknown>) =>
    SaleRecordSchema.parse({
      id: '7b3c5f3e-8d1b-4c39-9a4b-2f4f9c5a1b01',
      kind: 'sale',
      registerId: 'r1',
      receiptNumber: 'R1-1',
      staffUserId: 'u1',
      completedAt: '2026-11-30T12:00:00.000Z',
      lines: [line({})],
      taxes: [],
      subtotalCents: 5000,
      discountTotalCents: 0,
      taxTotalCents: 0,
      totalCents: 5000,
      tenders: [{ id: 't1', type: 'cash', amountCents: 5000 }],
      changeDueCents: 0,
      ...over,
    });

  it('earns on sold net only: no gift cards, no returned lines, minus points paid', () => {
    const sale = record({
      lines: [line({ netCents: 4000 }), line({ netCents: 2500, giftCardCode: 'GC1' }), line({ netCents: 1000, returned: true })],
      tenders: [
        { id: 't1', type: 'points', amountCents: 500, accountId: 'c1' },
        { id: 't2', type: 'cash', amountCents: 5000 },
      ],
    });
    expect(soldNetCents(sale)).toBe(4000);
    expect(loyaltyEligibleCents(sale)).toBe(3500);
    // An old-style return record: every line is a returned line.
    const ret = record({ kind: 'return', originalSaleId: '7b3c5f3e-8d1b-4c39-9a4b-2f4f9c5a1b02', lines: [line({ originalLineId: 'x' })] });
    expect(soldNetCents(ret)).toBe(0);
    expect(returnedNetByOriginal(ret).get('7b3c5f3e-8d1b-4c39-9a4b-2f4f9c5a1b02')).toBe(5000);
  });

  it('layaway / special order deposits never earn: the items earn once, at pickup (and a refunded deposit takes nothing back)', () => {
    const LOYALTY_ON = { ...DEFAULT_LOYALTY_SETTINGS, enabled: true, pointsPerDollar: 1 };
    // Layla: an $11.00 deposit on a $48.00 dress, then the pickup.
    const deposit = record({ lines: [line({ variantId: ORDER_PAYMENT_VARIANT_ID, sku: 'DEPOSIT', netCents: 1100, totalCents: 1100 })], tenders: [{ id: 't1', type: 'cash', amountCents: 1100 }] });
    expect(earnsPoints(deposit.lines[0]!)).toBe(false);
    expect(soldNetCents(deposit)).toBe(0);
    expect(pointsEarnedFor(loyaltyEligibleCents(deposit), LOYALTY_ON)).toBe(0);
    const pickup = record({
      lines: [line({ netCents: 4800 })],
      tenders: [
        { id: 't1', type: 'deposit', amountCents: 1100, accountId: 'order-1' },
        { id: 't2', type: 'cash', amountCents: 3700 },
      ],
    });
    expect(pointsEarnedFor(loyaltyEligibleCents(pickup), LOYALTY_ON)).toBe(48);
    // A cancelled order's deposit refunded (a return with the deposit line): nothing was earned, nothing comes back.
    const refund = record({ kind: 'return', originalSaleId: '7b3c5f3e-8d1b-4c39-9a4b-2f4f9c5a1b03', lines: [line({ variantId: ORDER_PAYMENT_VARIANT_ID, sku: 'DEPOSIT', netCents: 1100, originalLineId: 'l1' })] });
    expect(returnedNetByOriginal(refund).size).toBe(0);
    // A deposit sold together with an item earns on the item only.
    expect(soldNetCents(record({ lines: [line({ netCents: 2500 }), line({ variantId: ORDER_PAYMENT_VARIANT_ID, sku: 'DEPOSIT', netCents: 1100 })] }))).toBe(2500);
  });

  it("QC Q171: a website order earns on its items only, never on shipping or a fee, and its return takes back exactly that", () => {
    const LOYALTY_ON = { ...DEFAULT_LOYALTY_SETTINGS, enabled: true, pointsPerDollar: 1 };
    // QC's order: a $30.00 scarf with a 10% code ($27.00), $8.00 flat-rate shipping, and a $3.00 gift wrap fee.
    const scarf = line({ lineId: 'scarf', variantId: 'v-scarf', sku: 'SCARF', grossCents: 3000, cartDiscountCents: 300, netCents: 2700, totalCents: 2700 });
    const shipping = line({ lineId: 'ship', variantId: WEB_SHIPPING_VARIANT_ID, sku: 'SHIPPING', description: 'Flat rate', grossCents: 800, netCents: 800, totalCents: 800 });
    const fee = line({ lineId: 'wrap', variantId: `${WEB_FEE_VARIANT_PREFIX}gift-wrap`, sku: 'FEE', description: 'Gift wrap', grossCents: 300, netCents: 300, totalCents: 300 });
    const order = record({ lines: [scarf, shipping, fee], subtotalCents: 4100, discountTotalCents: 300, totalCents: 3800, tenders: [{ id: 't1', type: 'online', amountCents: 3800 }] });
    expect(order.lines.map((l) => earnsPoints(l))).toEqual([true, false, false]);
    expect(soldNetCents(order)).toBe(2700);
    // The checkout said 27; the POS booked 35 before.
    expect(pointsEarnedFor(loyaltyEligibleCents(order), LOYALTY_ON)).toBe(27);
    // The whole order refunded (shipping and the fee too): only the scarf's net takes points back, all 27.
    const back = record({ id: '7b3c5f3e-8d1b-4c39-9a4b-2f4f9c5a1b09', kind: 'return', originalSaleId: order.id, lines: [scarf, shipping, fee].map((l) => ({ ...l, lineId: `r-${l.lineId}`, originalLineId: l.lineId })), subtotalCents: 4100, discountTotalCents: 300, totalCents: 3800, tenders: [{ id: 't1', type: 'online', amountCents: -3800 }] });
    const now = returnedNetByOriginal(back).get(order.id);
    expect(now).toBe(2700);
    expect(pointsToReverse({ earned: 27, originalSoldNetCents: soldNetCents(order), returnedBeforeCents: 0, returnedNowCents: now! })).toBe(27);
    // Shipping refunded on its own takes nothing back.
    const shipBack = record({ id: '7b3c5f3e-8d1b-4c39-9a4b-2f4f9c5a1b0a', kind: 'return', originalSaleId: order.id, lines: [{ ...shipping, lineId: 'r2', originalLineId: 'ship' }], totalCents: 800, tenders: [{ id: 't1', type: 'online', amountCents: -800 }] });
    expect(returnedNetByOriginal(shipBack).size).toBe(0);
  });

  it("points can't pay toward a layaway or special order (deposit or payment); they can at pickup", () => {
    const depositLine = line({ variantId: ORDER_PAYMENT_VARIANT_ID, sku: 'DEPOSIT', netCents: 1100, totalCents: 1100 });
    expect(POINTS_NOT_FOR_ORDER_PAYMENTS).toBe('Points can be used when the order is picked up.');
    expect(paysTowardOrder([{ variantId: ORDER_PAYMENT_VARIANT_ID }])).toBe(true);
    expect(paysTowardOrder([{ variantId: 'v-dress' }])).toBe(false);
    // A deposit paid partly with points: flagged by the amount paid with points.
    const withPoints = record({ lines: [depositLine], tenders: [{ id: 't1', type: 'points', amountCents: 500, accountId: 'c1' }, { id: 't2', type: 'cash', amountCents: 600 }] });
    expect(pointsPaidTowardOrderCents(withPoints)).toBe(500);
    // Within the rule: a deposit paid in cash, and a pickup (the order's items) paid partly with points.
    expect(pointsPaidTowardOrderCents(record({ lines: [depositLine], tenders: [{ id: 't1', type: 'cash', amountCents: 1100 }] }))).toBe(0);
    const pickup = record({ lines: [line({ netCents: 4800 })], tenders: [{ id: 't1', type: 'deposit', amountCents: 1100, accountId: 'order-1' }, { id: 't2', type: 'points', amountCents: 500, accountId: 'c1' }] });
    expect(pointsPaidTowardOrderCents(pickup)).toBe(0);
    // A deposit given back as points (money going back, not paying) is not "paying with points".
    const refund = record({ kind: 'return', originalSaleId: null, lines: [line({ variantId: ORDER_PAYMENT_VARIANT_ID, sku: 'DEPOSIT', netCents: 1100 })], tenders: [{ id: 't1', type: 'points', amountCents: -1100, accountId: 'c1' }] });
    expect(pointsPaidTowardOrderCents(refund)).toBe(0);
  });

  it('reverses points proportionally and exactly over several returns', () => {
    const earned = 97;
    const n = 9700;
    let returned = 0;
    let reversed = 0;
    for (const part of [1234, 3000, 5466]) {
      reversed += pointsToReverse({ earned, originalSoldNetCents: n, returnedBeforeCents: returned, returnedNowCents: part });
      returned += part;
    }
    expect(reversed).toBe(97);
    expect(pointsToReverse({ earned, originalSoldNetCents: n, returnedBeforeCents: n, returnedNowCents: 100 })).toBe(0);
    expect(pointsToReverse({ earned: 0, originalSoldNetCents: n, returnedBeforeCents: 0, returnedNowCents: 100 })).toBe(0);
  });
});
