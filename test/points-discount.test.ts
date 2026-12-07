import { describe, expect, it } from 'vitest';
import { priceCart, type CartLineInput, type Discount, type TaxRate } from '../src/pricing.js';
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
  pointsSharesOffRule,
  pointsToGiveBack,
  returnedPointsShares,
  takesPointsDiscount,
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
function sale(n: number, items: Item[], pointsCents: number, opts: { rates?: TaxRate[]; tenders?: (total: number) => object[]; customerId?: string | null; points?: number; cartDiscount?: Discount | null } = {}): SaleRecord {
  const p = priceCart(items, opts.rates ?? [TAX], opts.cartDiscount ?? null, { pointsDiscountCents: pointsCents });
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
    // The website's shipping and fee lines are charges, not items: points come off the items only.
    expect(takesPointsDiscount({ variantId: 'shipping' })).toBe(false);
    expect(takesPointsDiscount({ variantId: 'fee-gift-wrap' })).toBe(false);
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
    // A web order's shipping line gets no share either.
    const shipped = sale(13, [top(), { lineId: 'ship', variantId: 'shipping', quantity: 1, unitPriceCents: 800, taxClassId: null }], 500);
    expect(shipped.lines.find((l) => l.lineId === 'ship')!.pointsDiscountCents ?? 0).toBe(0);
    expect(verifyPointsDiscount(shipped)).toEqual([]);
    const onShipping = { ...shipped, lines: shipped.lines.map((l) => (l.lineId === 'ship' ? { ...l, pointsDiscountCents: 100, netCents: 700, totalCents: 700 } : { ...l, pointsDiscountCents: 400, netCents: 1600, totalCents: 1600 + l.taxCents })) };
    expect(verifyPointsDiscount(onShipping)).toContain("line ship: shipping can't take a points discount");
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

/**
 * The same return with `fee` cents less money back on its first line, the way the website records a
 * restocking fee or a partial refund: the net goes down (the tax refunded stays), the difference
 * shows as a discount, and the money paid back follows. The line still says its full points share.
 */
function withFee(r: SaleRecord, fee: number): SaleRecord {
  const [first, ...rest] = r.lines;
  const line = { ...first!, netCents: first!.netCents - fee, cartDiscountCents: first!.cartDiscountCents + fee, totalCents: first!.totalCents - fee };
  return SaleRecordSchema.parse({
    ...r,
    lines: [line, ...rest],
    taxes: r.taxes.map((t) => (t.taxRateId === first!.taxBreakdown[0]?.taxRateId ? { ...t, taxableCents: t.taxableCents - fee } : t)),
    discountTotalCents: r.discountTotalCents + fee,
    totalCents: r.totalCents - fee,
    tenders: [{ id: 'cash-back', type: 'cash', amountCents: -(r.totalCents - fee) }],
  });
}

/** Total of a return's points shares (cents). */
const sharesOf = (m: Map<string, number>) => [...m.values()].reduce((a, c) => a + c, 0);

describe('returns give the points share back', () => {
  // 3 tops at $20 with $3.33 of points (67 points): shares 111 each.
  const original = () => sale(20, [top(3)], 333, { points: 67 });

  it('returned lines carry their share; the money refunded leaves the points out', () => {
    const o = original();
    expect(o.lines[0]).toMatchObject({ pointsDiscountCents: 333, netCents: 5667 });
    const r = returning(21, o, [{ originalLineId: 'l-top', quantity: 1 }]);
    expect(r.lines[0]).toMatchObject({ returned: true, pointsDiscountCents: 111, netCents: 1889, cartDiscountCents: 0, totalCents: 2050 });
    expect(r.discountTotalCents).toBe(111);
    expect(verifySaleRecord(r)).toEqual([]);
    // A full refund: the rule gives the share the register's quote put on the line.
    expect(returnedPointsShares(o, new Map(), r)).toEqual(new Map([[r.lines[0]!.lineId, 111]]));
    // Lines from another receipt are not this receipt's points.
    expect(returnedPointsShares(sale(28, [top()], 500), new Map(), r)).toEqual(new Map());
  });

  it('returning everything in several trips gives back exactly the points used', () => {
    const o = original();
    const r1 = returning(24, o, [{ originalLineId: 'l-top', quantity: 1 }]);
    const r2 = returning(25, o, [{ originalLineId: 'l-top', quantity: 1 }], new Map([['l-top', 1]]));
    const r3 = returning(26, o, [{ originalLineId: 'l-top', quantity: 1 }], new Map([['l-top', 2]]));
    const c1 = sharesOf(returnedPointsShares(o, new Map(), r1));
    const c2 = sharesOf(returnedPointsShares(o, new Map([['l-top', 1]]), r2));
    const c3 = sharesOf(returnedPointsShares(o, new Map([['l-top', 2]]), r3));
    expect([c1, c2, c3]).toEqual([111, 111, 111]);
    // Each line's share is what its quote put on it.
    expect([r1, r2, r3].map((r) => r.lines[0]!.pointsDiscountCents)).toEqual([111, 111, 111]);
    expect([pointsToGiveBack(o, 0, c1), pointsToGiveBack(o, c1, c2), pointsToGiveBack(o, c1 + c2, c3)]).toEqual([22, 23, 22]);
    // All at once: the same.
    const all = returning(27, o, [{ originalLineId: 'l-top', quantity: 3 }]);
    expect(sharesOf(returnedPointsShares(o, new Map(), all))).toBe(333);
    expect(pointsToGiveBack(o, 0, 333)).toBe(67);
    // Nothing more once everything is back.
    expect(pointsToGiveBack(o, 333, 111)).toBe(0);
  });

  it('a sale without a points discount gives nothing back this way (older points tenders refund as before)', () => {
    const o = sale(22, [top()], 0);
    expect(o.pointsDiscount).toBeNull();
    const r = returning(29, o, [{ originalLineId: 'l-top', quantity: 1 }]);
    expect(returnedPointsShares(o, new Map(), r)).toEqual(new Map([[r.lines[0]!.lineId, 0]]));
    expect(pointsToGiveBack(o, 0, 500)).toBe(0);
  });

  it('a partial refund gives back the same fraction of the points as of the money (QC Q74)', () => {
    // $20 top with $5 of points (100 points): net $15.00 + $1.28 tax = $16.28 back in full.
    const o = sale(30, [top()], 500);
    const full = returning(31, o, [{ originalLineId: 'l-top', quantity: 1 }]);
    expect(full.totalCents).toBe(1628);
    expect(sharesOf(returnedPointsShares(o, new Map(), full))).toBe(500);
    // Staff refund half of it ($8.14: the net goes down, the tax refunded stays): half the points.
    const half = withFee(returning(32, o, [{ originalLineId: 'l-top', quantity: 1 }]), 814);
    expect(verifySaleRecord(half)).toEqual([]);
    expect(half.totalCents).toBe(814);
    const halfShare = sharesOf(returnedPointsShares(o, new Map(), half));
    expect([halfShare, pointsToGiveBack(o, 0, halfShare)]).toEqual([250, 50]);
    // Only the tax refunded ($1.28 of $16.28): that fraction of the points.
    const taxOnly = withFee(returning(33, o, [{ originalLineId: 'l-top', quantity: 1 }]), 1500);
    expect(taxOnly.totalCents).toBe(128);
    const taxShare = sharesOf(returnedPointsShares(o, new Map(), taxOnly));
    expect([taxShare, pointsToGiveBack(o, 0, taxShare)]).toEqual([39, 8]);
    // More money on the line than its units cost gives no more than the whole share.
    const over = { ...full, lines: full.lines.map((l) => ({ ...l, totalCents: 99_999 })) };
    expect(sharesOf(returnedPointsShares(o, new Map(), over))).toBe(500);
  });

  it("a restocking fee on one trip keeps only that trip's fraction; the rest comes back in full", () => {
    const o = original();
    // First top back with a 10% fee ($2.05 of $20.50): 90% of its 111 cents of points.
    const fee = withFee(returning(34, o, [{ originalLineId: 'l-top', quantity: 1 }]), 205);
    expect(fee.totalCents).toBe(1845);
    expect(verifySaleRecord(fee)).toEqual([]);
    const c1 = sharesOf(returnedPointsShares(o, new Map(), fee));
    expect([c1, pointsToGiveBack(o, 0, c1)]).toEqual([100, 20]);
    // The other two at full refund: their whole share.
    const rest = returning(35, o, [{ originalLineId: 'l-top', quantity: 2 }], new Map([['l-top', 1]]));
    const c2 = sharesOf(returnedPointsShares(o, new Map([['l-top', 1]]), rest));
    expect([c2, pointsToGiveBack(o, c1, c2)]).toEqual([222, 45]);
    // In all, 65 of the 67 points: the fee kept 10% of one top's points.
    expect(pointsToGiveBack(o, 0, c1 + c2)).toBe(65);
  });

  it('an item paid wholly with points comes back with all its points (no money to measure)', () => {
    const book = { lineId: 'l-book', variantId: 'book', quantity: 1, unitPriceCents: 1000, taxClassId: null };
    const o = sale(36, [book], 1000, { tenders: () => [] });
    expect(o.lines[0]).toMatchObject({ netCents: 0, totalCents: 0, pointsDiscountCents: 1000 });
    const r = returning(37, o, [{ originalLineId: 'l-book', quantity: 1 }]);
    expect(r.totalCents).toBe(0);
    const c = sharesOf(returnedPointsShares(o, new Map(), r));
    expect([c, pointsToGiveBack(o, 0, c)]).toEqual([1000, 200]);
  });

  it('the same original line twice on one return counts its units in order', () => {
    const o = original();
    const a = returning(38, o, [{ originalLineId: 'l-top', quantity: 1 }]);
    const b = returning(39, o, [{ originalLineId: 'l-top', quantity: 2 }], new Map([['l-top', 1]]));
    const both = SaleRecordSchema.parse({ ...a, lines: [...a.lines, ...b.lines], totalCents: a.totalCents + b.totalCents, tenders: [{ id: 'cash-back', type: 'cash', amountCents: -(a.totalCents + b.totalCents) }] });
    expect([...returnedPointsShares(o, new Map(), both).values()]).toEqual([111, 222]);
  });

  /** Returns every unit of `o`, `trips` units at a time per line (in turn), the way staff might; the points given back and the discounts the trips carried. */
  function returnInTrips(o: SaleRecord, trips: (lineId: string, left: number) => number, startId: number) {
    const before = new Map<string, number>();
    const sums = new Map<string, { line: number; cart: number; points: number }>();
    let cents = 0;
    let points = 0;
    let n = startId;
    const shares: number[] = [];
    for (;;) {
      const picks = soldLinesOf(o)
        .map((l) => ({ originalLineId: l.lineId, quantity: Math.min(trips(l.lineId, l.quantity - (before.get(l.lineId) ?? 0)), l.quantity - (before.get(l.lineId) ?? 0)) }))
        .filter((p) => p.quantity > 0);
      if (!picks.length) break;
      const r = returning(n++, o, picks, new Map(before));
      const problems = verifySaleRecord(r);
      if (problems.length) throw new Error(problems.join('; '));
      const c = sharesOf(returnedPointsShares(o, before, r));
      points += pointsToGiveBack(o, cents, c);
      cents += c;
      shares.push(c);
      for (const l of r.lines) {
        const s = sums.get(l.originalLineId!) ?? { line: 0, cart: 0, points: 0 };
        s.line += l.lineDiscountCents;
        s.cart += l.cartDiscountCents;
        s.points += l.pointsDiscountCents ?? 0;
        sums.set(l.originalLineId!, s);
      }
      for (const p of picks) before.set(p.originalLineId, (before.get(p.originalLineId) ?? 0) + p.quantity);
    }
    return { cents, points, shares, sums };
  }
  const soldLinesOf = (o: SaleRecord) => o.lines.filter((l) => !l.returned);
  const discountsOf = (o: SaleRecord) => new Map(soldLinesOf(o).map((l) => [l.lineId, { line: l.lineDiscountCents, cart: l.cartDiscountCents, points: l.pointsDiscountCents ?? 0 }]));

  it('6 tees at $10.00 with 21 points, returned one at a time, give back all 21 points (QC Q81)', () => {
    const tee: Item = { lineId: 'l-tee', variantId: 'tee', quantity: 6, unitPriceCents: 1000, taxClassId: 'clothing' };
    const o = sale(40, [tee], 105, { points: 21 });
    expect(o.lines[0]).toMatchObject({ pointsDiscountCents: 105, netCents: 5895, lineDiscountCents: 0, cartDiscountCents: 0 });
    const one = returnInTrips(o, () => 1, 41);
    // Each tee's net is $9.825: trips alternate $9.83 and $9.82, and the points share 17 and 18 cents.
    expect(one.shares).toEqual([17, 18, 17, 18, 17, 18]);
    expect([one.cents, one.points]).toEqual([105, 21]);
    // No order discount turns up on the returned lines (the sale had none), and no line discount.
    expect(one.sums.get('l-tee')).toEqual({ line: 0, cart: 0, points: 105 });
    // All at once: the same.
    const all = returnInTrips(o, (_, left) => left, 50);
    expect([all.cents, all.points, all.shares]).toEqual([105, 21, [105]]);
  });

  it('with a line discount and an order discount too, every trip adds up to the sale exactly (QC Q81)', () => {
    const dress: Item = { lineId: 'l-dress', variantId: 'dress', quantity: 7, unitPriceCents: 1999, taxClassId: 'clothing', discount: { kind: 'percent', basisPoints: 1500 } };
    const belt: Item = { lineId: 'l-belt', variantId: 'belt', quantity: 3, unitPriceCents: 1250, taxClassId: 'clothing' };
    const o = sale(60, [dress, belt], 777, { points: 156, cartDiscount: { kind: 'percent', basisPoints: 1000 } });
    expect(verifySaleRecord(o)).toEqual([]);
    for (const [size, id] of [[1, 61], [2, 80], [3, 90]] as const) {
      const r = returnInTrips(o, () => size, id);
      expect([r.cents, r.points]).toEqual([777, 156]);
      expect(r.sums).toEqual(discountsOf(o));
    }
  });

  it('random carts, every unit back one at a time or in random trips: exactly the points used, never more (QC Q81)', () => {
    // A fixed seed: the same 400 carts every run.
    let seed = 0x5eed81;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
    let id = 1000;
    for (let cart = 0; cart < 400; cart++) {
      const items: Item[] = Array.from({ length: int(1, 3) }, (_, i) => ({
        lineId: `l${i}`,
        variantId: `v${i}`,
        quantity: int(1, 9),
        unitPriceCents: int(1, 9999),
        taxClassId: rand() < 0.8 ? 'clothing' : null,
        discount: rand() < 0.4 ? { kind: 'percent', basisPoints: int(1, 5000) } : null,
      }));
      const cartDiscount: Discount | null = rand() < 0.4 ? { kind: 'percent', basisPoints: int(1, 3000) } : null;
      const room = priceCart(items, [TAX], cartDiscount).lines.reduce((a, l) => a + l.netCents, 0);
      if (room < 1) continue;
      const cents = int(1, room);
      const o = sale(id++, items, cents, { cartDiscount, points: pointsForValue(cents, ON) });
      const trips = rand() < 0.5 ? () => 1 : (_: string, left: number) => int(1, left);
      const r = returnInTrips(o, trips, (id += 20));
      expect([r.cents, r.points], `cart ${cart}`).toEqual([cents, o.pointsDiscount!.points]);
      expect(r.sums, `cart ${cart}`).toEqual(discountsOf(o));
    }
  });
});

describe('the split follows the rule (QC Q84)', () => {
  const tee: Item = { lineId: 'l-top', variantId: 'top', quantity: 1, unitPriceCents: 2000, taxClassId: 'clothing' };
  const book: Item = { lineId: 'l-book', variantId: 'book', quantity: 1, unitPriceCents: 1000, taxClassId: null };

  it("a register's sale follows it; a record with the discount moved onto the taxed item does not", () => {
    // A $20 taxed top and a $10 untaxed book with $6 of points: the rule puts $4 on the top.
    const s = sale(70, [tee, book], 600);
    expect(s.lines.map((l) => [l.pointsDiscountCents, l.taxCents])).toEqual([
      [400, 136],
      [200, 0],
    ]);
    expect(pointsSharesOffRule(s)).toEqual([]);
    // All $6 on the top (QC's case D): $1.19 of tax instead of $1.36. It adds up, so verify passes...
    const top = s.lines[0]!;
    const bk = s.lines[1]!;
    const moved = SaleRecordSchema.parse({
      ...s,
      lines: [
        { ...top, pointsDiscountCents: 600, netCents: 1400, taxCents: 119, totalCents: 1519, taxBreakdown: [{ taxRateId: 'tax', taxCents: 119 }] },
        { ...bk, pointsDiscountCents: 0, netCents: 1000, totalCents: 1000 },
      ],
      taxes: [{ ...s.taxes[0]!, taxableCents: 1400, taxCents: 119 }],
      taxTotalCents: 119,
      totalCents: 2519,
      tenders: [{ id: 'cash', type: 'cash', amountCents: 2519 }],
    });
    expect(verifySaleRecord(moved)).toEqual([]);
    // ...but the split is not the rule's.
    expect(pointsSharesOffRule(moved)).toEqual([
      { lineId: 'l-top', sentCents: 600, ruleCents: 400 },
      { lineId: 'l-book', sentCents: 0, ruleCents: 200 },
    ]);
  });

  it('weighs each line after its other discounts, skips gift cards, and ignores returned lines', () => {
    const gift: Item = { lineId: 'l-gc', variantId: GIFT_CARD_VARIANT_ID, quantity: 1, unitPriceCents: 2500, taxClassId: null, giftCardCode: 'GC-1', excludeFromCartDiscount: true };
    const s = sale(71, [{ ...tee, discount: { kind: 'percent', basisPoints: 2500 } }, book, gift], 999, { cartDiscount: { kind: 'percent', basisPoints: 1000 } });
    expect(s.lines.map((l) => l.pointsDiscountCents ?? 0)).toEqual([599, 400, 0]);
    expect(pointsSharesOffRule(s)).toEqual([]);
    // No points discount: nothing to check.
    expect(pointsSharesOffRule(sale(72, [tee, book], 0))).toEqual([]);
    // An exchange: only the items sold on it are checked (a returned line carries its own share back).
    const o = sale(73, [tee], 500);
    const back = returning(74, o, [{ originalLineId: 'l-top', quantity: 1 }]).lines[0]!;
    const x = { ...s, kind: 'exchange' as const, lines: [...s.lines, back] };
    expect(pointsSharesOffRule(x)).toEqual([]);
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
