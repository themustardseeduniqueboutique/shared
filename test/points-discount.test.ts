import { describe, expect, it } from 'vitest';
import { priceCart, type CartLineInput, type TaxRate } from '../src/pricing.js';
import { SaleRecordSchema, type SaleRecord } from '../src/schemas.js';
import { verifySaleRecord } from '../src/verify.js';
import { combineTotals } from '../src/exchange.js';
import { quoteReturnLines } from '../src/returns.js';
import { buildReceipt, receiptToText } from '../src/receipt.js';
import { DEFAULT_LOYALTY_SETTINGS, loyaltyEligibleCents, pointsForValue, type LoyaltySettings } from '../src/customers.js';
import { receiptPoints } from '../src/loyalty-receipt.js';
import { priceCartWithHolidays, type TaxHoliday } from '../src/tax-holiday.js';
import { GIFT_CARD_VARIANT_ID } from '../src/giftcards.js';
import { ORDER_PAYMENT_VARIANT_ID } from '../src/orders.js';
import {
  maxPointsDiscountCents,
  pointsDiscountRoomCents,
  pointsDiscountShares,
  pointsToGiveBack,
  returnedPointsShareCents,
  takesPointsDiscount,
  unitsReturnedFrom,
  verifyPointsDiscount,
} from '../src/points-discount.js';

// One 8.5% rate on clothing (the plan's example uses "a taxable item").
const TAX: TaxRate = { id: 'tax', name: 'Sales tax', ratePpm: 85_000, taxClassIds: ['clothing'] };
const STATE: TaxRate = { id: 'state', name: 'State', ratePpm: 45_000, taxClassIds: ['clothing', 'accessory'] };
const CITY: TaxRate = { id: 'city', name: 'City', ratePpm: 35_000, taxClassIds: ['clothing'] };
const ON: LoyaltySettings = { ...DEFAULT_LOYALTY_SETTINGS, enabled: true };
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const JANE = 'c-jane';
let seq = 0;
const newId = () => `r${++seq}`;

type Item = CartLineInput & { giftCardCode?: string; orderId?: string };

/** A sale priced with a points discount of `pointsCents`, the way the register records one. */
function sale(n: number, items: Item[], pointsCents: number, opts: { rates?: TaxRate[]; tenders?: (total: number) => object[]; customerId?: string | null; points?: number } = {}): SaleRecord {
  const p = priceCart(items, opts.rates ?? [TAX], null, { pointsDiscountCents: pointsCents });
  const applied = p.totals.pointsDiscountCents;
  const points = opts.points ?? pointsForValue(applied, ON);
  return SaleRecordSchema.parse({
    id: ID(n),
    kind: 'sale',
    registerId: 'reg-1',
    receiptNumber: `R1-${String(n).padStart(6, '0')}`,
    staffUserId: 'u1',
    customerId: opts.customerId === undefined ? JANE : opts.customerId,
    completedAt: '2026-12-07T18:30:00.000Z',
    lines: p.lines.map((l, i) => ({ ...l, sku: l.variantId.toUpperCase(), description: l.variantId, giftCardCode: items[i]!.giftCardCode ?? null, orderId: items[i]!.orderId ?? null })),
    taxes: p.taxes,
    ...p.totals,
    pointsRedeemed: applied ? points : 0,
    pointsDiscount: applied ? { points, cents: applied } : null,
    tenders: (opts.tenders ?? ((t: number) => [{ id: 'cash', type: 'cash', amountCents: t }]))(p.totals.totalCents),
    changeDueCents: 0,
  });
}

function returning(n: number, original: SaleRecord, picks: { originalLineId: string; quantity: number }[], already = new Map<string, number>()): SaleRecord {
  const q = quoteReturnLines(original, picks, already, newId);
  return SaleRecordSchema.parse({
    id: ID(n),
    kind: 'return',
    registerId: 'reg-1',
    receiptNumber: `R1-${String(n).padStart(6, '0')}`,
    staffUserId: 'u1',
    customerId: original.customerId,
    completedAt: '2026-12-08T18:30:00.000Z',
    originalSaleId: original.id,
    lines: q.lines,
    taxes: q.taxes,
    subtotalCents: q.subtotalCents,
    discountTotalCents: q.discountTotalCents,
    taxTotalCents: q.taxTotalCents,
    totalCents: q.totalCents,
    tenders: [{ id: 'cash-back', type: 'cash', amountCents: -q.totalCents }],
    changeDueCents: 0,
  });
}

const top = (q = 1): Item => ({ lineId: 'l-top', variantId: 'top', quantity: q, unitPriceCents: 2000, taxClassId: 'clothing' });

describe('points discount: the plan test (D60, points lower the taxed price)', () => {
  it('a $20 taxable item with $5 of points is taxed on $15', () => {
    const s = sale(1, [top()], 500);
    const line = s.lines[0]!;
    expect(line).toMatchObject({ grossCents: 2000, pointsDiscountCents: 500, netCents: 1500, taxCents: 128 });
    // 8.5% of $15.00 = $1.275, rounded half up.
    expect(s.taxes).toEqual([{ taxRateId: 'tax', name: 'Sales tax', ratePpm: 85_000, taxableCents: 1500, taxCents: 128 }]);
    expect(s).toMatchObject({ subtotalCents: 2000, discountTotalCents: 500, taxTotalCents: 128, totalCents: 1628, pointsRedeemed: 100, pointsDiscount: { points: 100, cents: 500 } });
    expect(s.tenders.some((t) => t.type === 'points')).toBe(false);
    expect(verifySaleRecord(s)).toEqual([]);
  });

  it('the same sale paid with a points TENDER (before M-22) was taxed on the full $20', () => {
    const p = priceCart([top()], [TAX]);
    expect(p.totals).toMatchObject({ taxTotalCents: 170, totalCents: 2170, pointsDiscountCents: 0 });
  });

  it('points earn nothing: the customer earns on the $15 they paid for', () => {
    const s = sale(2, [top()], 500);
    expect(loyaltyEligibleCents(s)).toBe(1500);
  });
});

describe('which lines take a share, and how it is spread', () => {
  const items: Item[] = [
    { lineId: 'a', variantId: 'dress', quantity: 1, unitPriceCents: 1000, taxClassId: 'clothing' },
    { lineId: 'b', variantId: 'candle', quantity: 1, unitPriceCents: 700, taxClassId: null },
    { lineId: 'g', variantId: GIFT_CARD_VARIANT_ID, quantity: 1, unitPriceCents: 2500, taxClassId: null, giftCardCode: 'GC0000000001' },
    { lineId: 'd', variantId: ORDER_PAYMENT_VARIANT_ID, quantity: 1, unitPriceCents: 4000, taxClassId: null, orderId: 'ord-1' },
  ];

  it('items only (taxable and tax-exempt); never gift cards or deposits', () => {
    expect(takesPointsDiscount({ variantId: 'dress' })).toBe(true);
    expect(takesPointsDiscount({ variantId: GIFT_CARD_VARIANT_ID })).toBe(false);
    expect(takesPointsDiscount({ variantId: 'x', giftCardCode: 'GC0000000001' })).toBe(false);
    expect(takesPointsDiscount({ variantId: ORDER_PAYMENT_VARIANT_ID })).toBe(false);
    const p = priceCart(items, [TAX], null, { pointsDiscountCents: 333 });
    expect(p.lines.map((l) => l.pointsDiscountCents)).toEqual([196, 137, 0, 0]);
    expect(p.totals.pointsDiscountCents).toBe(333);
    // Tax only on the taxable item, after its share: 8.5% of $8.04.
    expect(p.lines[0]).toMatchObject({ netCents: 804, taxCents: 68 });
    expect(p.lines[1]).toMatchObject({ netCents: 563, taxCents: 0 });
    expect(p.lines[2]).toMatchObject({ netCents: 2500, pointsDiscountCents: 0 });
  });

  it('spreads by largest remainder, ties to the earlier line, to the cent', () => {
    const three = [1, 2, 3].map((i) => ({ variantId: `v${i}`, netCents: 100 }));
    expect(pointsDiscountShares(100, three)).toEqual([34, 33, 33]);
    expect(pointsDiscountShares(101, three)).toEqual([34, 34, 33]);
    expect(pointsDiscountShares(0, three)).toEqual([0, 0, 0]);
    expect(() => pointsDiscountShares(301, three)).toThrow(/more than the items/);
  });

  it('comes after line and order discounts: shares follow what each item costs then', () => {
    const p = priceCart(
      [
        { lineId: 'a', variantId: 'a', quantity: 1, unitPriceCents: 2000, taxClassId: 'clothing', discount: { kind: 'percent', basisPoints: 5000 } },
        { lineId: 'b', variantId: 'b', quantity: 1, unitPriceCents: 3000, taxClassId: 'clothing' },
      ],
      [TAX],
      { kind: 'amount', cents: 400 },
      { pointsDiscountCents: 1000 },
    );
    // After the line discount: 1000 and 3000; the $4 order discount: 100 and 300; so 900 and 2700.
    expect(p.lines.map((l) => l.cartDiscountCents)).toEqual([100, 300]);
    expect(p.lines.map((l) => l.pointsDiscountCents)).toEqual([250, 750]);
    expect(p.lines.map((l) => l.netCents)).toEqual([650, 1950]);
    expect(p.totals).toMatchObject({ lineDiscountCents: 1000, cartDiscountCents: 400, pointsDiscountCents: 1000, discountTotalCents: 2400 });
    expect(p.totals.totalCents).toBe(p.totals.subtotalCents - p.totals.discountTotalCents + p.totals.taxTotalCents);
  });

  it('is capped at what the items are worth (the applied amount is in the totals)', () => {
    const p = priceCart(items, [TAX], null, { pointsDiscountCents: 99_999 });
    expect(p.totals.pointsDiscountCents).toBe(1700);
    expect(p.lines.map((l) => l.netCents)).toEqual([0, 0, 2500, 4000]);
    expect(pointsDiscountRoomCents(p.lines)).toBe(1700);
  });

  it('several tax rates: each rate is charged on the discounted items', () => {
    const p = priceCart(
      [
        { lineId: 'a', variantId: 'dress', quantity: 1, unitPriceCents: 5000, taxClassId: 'clothing' },
        { lineId: 'b', variantId: 'belt', quantity: 1, unitPriceCents: 3000, taxClassId: 'accessory' },
      ],
      [STATE, CITY],
      null,
      { pointsDiscountCents: 800 },
    );
    expect(p.lines.map((l) => l.netCents)).toEqual([4500, 2700]);
    expect(p.taxes).toEqual([
      { taxRateId: 'state', name: 'State', ratePpm: 45_000, taxableCents: 7200, taxCents: 324 },
      { taxRateId: 'city', name: 'City', ratePpm: 35_000, taxableCents: 4500, taxCents: 158 },
    ]);
  });

  it('a tax holiday counts the points discount toward the price limit', () => {
    const holiday: TaxHoliday = {
      id: 'h1',
      name: 'Back to school',
      startDate: '2026-12-01',
      endDate: '2026-12-31',
      categoryIds: ['cat-clothes'],
      maxUnitPriceCents: 10_000,
      taxRateIds: [],
      confirmed: true,
      note: null,
    };
    const coat: Item = { lineId: 'c', variantId: 'coat', quantity: 1, unitPriceCents: 10_500, taxClassId: 'clothing' };
    const ctx = { holidays: [holiday], storeDay: '2026-12-07', categoryOf: () => 'cat-clothes' };
    expect(priceCartWithHolidays([coat], [TAX], null, ctx).holidayByLine.size).toBe(0);
    const withPoints = priceCartWithHolidays([coat], [TAX], null, { ...ctx, pointsDiscountCents: 1000 });
    expect(withPoints.holidayByLine.get('c')).toBe('h1');
    expect(withPoints.priced.lines[0]).toMatchObject({ pointsDiscountCents: 1000, netCents: 9500, taxCents: 0 });
  });
});

describe('the record check (verifySaleRecord)', () => {
  const ok = () => sale(10, [top(2)], 700);

  it('accepts a points discount that adds up', () => {
    expect(verifySaleRecord(ok())).toEqual([]);
  });

  it('refuses shares that do not match pointsDiscount, or points without a customer', () => {
    expect(verifySaleRecord({ ...ok(), pointsDiscount: { points: 140, cents: 600 } })).toContain("pointsDiscount.cents (600) != the items' points discount (700)");
    expect(verifySaleRecord({ ...ok(), pointsRedeemed: 7 })).toContain('pointsRedeemed (7) != pointsDiscount.points (140)');
    expect(verifySaleRecord({ ...ok(), customerId: null })).toContain('a points discount needs the customer whose points were used');
    expect(verifySaleRecord({ ...ok(), pointsDiscount: null, pointsRedeemed: 0 })).toContain('items carry a points discount (700) but the record has no pointsDiscount');
  });

  it('refuses a line whose net leaves out its points share', () => {
    const s = ok();
    const bad = { ...s, lines: s.lines.map((l) => ({ ...l, pointsDiscountCents: 0 })) };
    expect(verifySaleRecord(bad)).toEqual(expect.arrayContaining(['line l-top: net is wrong', 'discount total != sum of line discounts']));
  });

  it('refuses points on a gift card or deposit, and points as both discount and payment', () => {
    const s = sale(11, [top(), { lineId: 'g', variantId: GIFT_CARD_VARIANT_ID, quantity: 1, unitPriceCents: 2500, taxClassId: null, giftCardCode: 'GC0000000001' }], 500);
    const moved = { ...s, lines: s.lines.map((l) => (l.lineId === 'g' ? { ...l, pointsDiscountCents: 100, netCents: 2400, totalCents: 2400 } : { ...l, pointsDiscountCents: 400, netCents: 1600, totalCents: 1600 + l.taxCents })) };
    expect(verifyPointsDiscount(moved)).toContain("line g: a gift card can't take a points discount");
    const both = { ...ok(), tenders: [{ ...ok().tenders[0]!, amountCents: ok().totalCents - 100 }, { id: 'p', type: 'points' as const, amountCents: 100, providerId: null, processorRef: null, authCode: null, cardBrand: null, last4: null, accountId: JANE, originalProcessorRef: null }] };
    expect(verifySaleRecord(both)).toContain('points were used as a discount and as a payment: use the discount only');
  });

  it('refuses a points discount on an exchange that gives money back', () => {
    const original = sale(12, [{ lineId: 'l-coat', variantId: 'coat', quantity: 1, unitPriceCents: 9000, taxClassId: 'clothing' }], 0);
    const back = quoteReturnLines(original, [{ originalLineId: 'l-coat', quantity: 1 }], new Map(), newId);
    const bought = priceCart([top()], [TAX], null, { pointsDiscountCents: 500 });
    const totals = combineTotals({ lines: bought.lines, taxes: bought.taxes }, { lines: back.lines, taxes: back.taxes });
    expect(totals.totalCents).toBeLessThan(0);
    const exchange = SaleRecordSchema.parse({
      ...original,
      id: ID(13),
      kind: 'exchange',
      receiptNumber: 'R1-000013',
      lines: [...bought.lines.map((l) => ({ ...l, sku: 'TOP', description: 'top' })), ...back.lines],
      taxes: totals.taxes,
      subtotalCents: totals.subtotalCents,
      discountTotalCents: totals.discountTotalCents,
      taxTotalCents: totals.taxTotalCents,
      totalCents: totals.totalCents,
      pointsRedeemed: 100,
      pointsDiscount: { points: 100, cents: 500 },
      tenders: [{ id: 'cash-back', type: 'cash', amountCents: totals.totalCents }],
    });
    expect(verifySaleRecord(exchange)).toEqual(["a points discount can't be used when money goes back to the customer (points never come back as money)"]);
  });

  it('refuses money paid back on the same transaction (a deposit worth more than the discounted total); cash rounding is not money back', () => {
    const msg = "a points discount can't be used when money goes back to the customer (points never come back as money)";
    // Paid $5 more than the total (a deposit worth more than the discounted total) and $5 given back
    // in cash. (A sale refuses any negative payment anyway; an exchange may have one.)
    const over = sale(14, [top()], 500, { tenders: (t) => [{ id: 'dep', type: 'card', amountCents: t + 500, providerId: 'p', processorRef: 'x' }, { id: 'cash-back', type: 'cash', amountCents: -500 }] });
    expect(verifyPointsDiscount(over)).toEqual([msg]);
    expect(verifySaleRecord(over)).toContain(msg);
    // Cash rounded up to the nickel: the rounding tender is negative but folds into the cash.
    const rounded = sale(15, [top()], 500, { tenders: (t) => [{ id: 'cash', type: 'cash', amountCents: t + 3 }, { id: 'round', type: 'cash_rounding', amountCents: -3 }] });
    expect(verifyPointsDiscount(rounded)).toEqual([]);
  });
});

describe('returns give the points share back', () => {
  // 3 tops at $20 with $3.33 of points (67 points): shares 111 each.
  const original = () => sale(20, [top(3)], 333, { points: 67 });

  it('returned lines carry their share; the money refunded leaves the points out', () => {
    const o = original();
    expect(o.lines[0]).toMatchObject({ pointsDiscountCents: 333, netCents: 5667 });
    const r = returning(21, o, [{ originalLineId: 'l-top', quantity: 1 }]);
    expect(r.lines[0]).toMatchObject({ returned: true, pointsDiscountCents: 111, netCents: 1889, cartDiscountCents: 0 });
    expect(r.discountTotalCents).toBe(111);
    expect(verifySaleRecord(r)).toEqual([]);
    expect(unitsReturnedFrom(r, o.id)).toEqual(new Map([['l-top', 1]]));
  });

  it('returning everything in several trips gives back exactly the points used', () => {
    const o = original();
    const first = pointsToGiveBack(o, new Map(), new Map([['l-top', 1]]));
    const second = pointsToGiveBack(o, new Map([['l-top', 1]]), new Map([['l-top', 1]]));
    const third = pointsToGiveBack(o, new Map([['l-top', 2]]), new Map([['l-top', 1]]));
    expect([first, second, third]).toEqual([22, 23, 22]);
    expect(first + second + third).toBe(67);
    expect(pointsToGiveBack(o, new Map(), new Map([['l-top', 3]]))).toBe(67);
    expect(returnedPointsShareCents(o, new Map([['l-top', 3]]))).toBe(333);
    // Nothing more once everything is back.
    expect(pointsToGiveBack(o, new Map([['l-top', 3]]), new Map([['l-top', 1]]))).toBe(0);
  });

  it('a sale without a points discount gives nothing back this way (older points tenders refund as before)', () => {
    const o = sale(22, [top()], 0);
    expect(o.pointsDiscount).toBeNull();
    expect(pointsToGiveBack(o, new Map(), new Map([['l-top', 1]]))).toBe(0);
  });

  it('the units returned decide the share, whatever the returned line says', () => {
    const o = original();
    const r = returning(23, o, [{ originalLineId: 'l-top', quantity: 2 }]);
    expect(r.lines[0]!.pointsDiscountCents).toBe(222);
    expect(pointsToGiveBack(o, new Map(), unitsReturnedFrom(r, o.id))).toBe(45);
  });
});

describe('the register helpers', () => {
  it('maxPointsDiscountCents keeps the total at or above what is already paid', () => {
    const items = [top(), { lineId: 'b', variantId: 'belt', quantity: 1, unitPriceCents: 1000, taxClassId: 'clothing' }];
    const totalFor = (c: number) => priceCart(items, [TAX], null, { pointsDiscountCents: c }).totals.totalCents;
    expect(totalFor(0)).toBe(3255);
    // Nothing paid yet: all of it (up to the points' worth).
    expect(maxPointsDiscountCents(3000, 0, totalFor)).toBe(3000);
    expect(maxPointsDiscountCents(1000, 0, totalFor)).toBe(1000);
    // $20 already paid by card: points can take the rest down to $20.00 and no further.
    const d = maxPointsDiscountCents(3000, 2000, totalFor);
    expect(totalFor(d)).toBeGreaterThanOrEqual(2000);
    expect(totalFor(d + 1)).toBeLessThan(2000);
    expect(d).toBe(1157);
    // Already paid in full: no points.
    expect(maxPointsDiscountCents(3000, 3255, totalFor)).toBe(0);
    expect(maxPointsDiscountCents(0, 0, totalFor)).toBe(0);
  });
});

describe('receipts', () => {
  it('print "Points discount" with the points used, inside Total discounts', () => {
    const s = sale(30, [top()], 500);
    const text = receiptToText(buildReceipt(s, { name: 'The Mustard Seed', addressLines: [] }));
    expect(text).toMatch(/Points discount \(100 pts\)\s+-\$5\.00/);
    expect(text).toMatch(/Total discounts\s+\$5\.00/);
    expect(text).not.toMatch(/^Points\s+-?\$/m);
  });

  it('a return shows the points discount coming back', () => {
    const o = sale(31, [top(2)], 1000);
    const r = returning(32, o, [{ originalLineId: 'l-top', quantity: 1 }]);
    const text = receiptToText(buildReceipt(r, { name: 'The Mustard Seed', addressLines: [] }));
    expect(text).toMatch(/Points discount\s+\$5\.00/);
  });

  it('the customer block counts the points used and the points given back', () => {
    const s = sale(33, [top()], 500);
    const base = { customerIds: [JANE], settings: ON, noPointsVariantIds: new Set<string>(), originals: new Map(), unsentReturns: [] };
    expect(receiptPoints({ ...base, sale: s })).toEqual({ earned: 15, takenBack: 0, redeemed: 100, refunded: 0, net: 15, balanceChange: -85 });
    const r = returning(34, s, [{ originalLineId: 'l-top', quantity: 1 }]);
    const back = receiptPoints({
      ...base,
      sale: r,
      originals: new Map([[s.id, { customerId: JANE, earned: 15, soldNetCents: 1500, lines: ['l-top'], reversedNetCents: 0, noPointsVariantIds: [] }]]),
      pointsBack: [{ customerId: JANE, points: 100 }],
    });
    expect(back).toEqual({ earned: 0, takenBack: 15, redeemed: 0, refunded: 100, net: -15, balanceChange: 85 });
  });
});
