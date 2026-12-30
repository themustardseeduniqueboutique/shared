import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ORDER_TEMPLATE,
  OrderDetailSchema,
  OrderItemSchema,
  SaleLineSchema,
  orderItemOffCents,
  partPickupWords,
  priceCart,
  receiptToText,
  renderOrderSlip,
  splitOrderItems,
  takeFromOrderItem,
  type OrderItem,
} from '../src/index.js';

/** G-06 (owner D56): picking up part of an order. Made-up items only. */
const item = (over: Partial<OrderItem> = {}): OrderItem => OrderItemSchema.parse({ lineId: 'i1', variantId: 'v1', sku: 'MUG', description: 'Mug', quantity: 3, unitPriceCents: 1000, taxClassId: 'general', ...over });
const net = (i: OrderItem) => priceCart([{ lineId: 'x', variantId: 'v', quantity: i.quantity, unitPriceCents: i.unitPriceCents, taxClassId: null, discount: i.discount }], []).lines[0]!.netCents;

describe('G-06: some units of an order’s item', () => {
  it('the money off is shared to the cent, and keeps its reason, promotion and final sale mark', () => {
    const whole = item({ discount: { kind: 'amount', cents: 1000, reason: 'Regular' }, promotionId: 'p1', discountLabel: 'Markdowns', finalSale: true });
    const { taken, left } = takeFromOrderItem(whole, 1);
    expect(taken).toMatchObject({ quantity: 1, discount: { kind: 'amount', cents: 333, reason: 'Regular' }, promotionId: 'p1', discountLabel: 'Markdowns', finalSale: true });
    expect(left).toMatchObject({ lineId: 'i1', quantity: 2, discount: { kind: 'amount', cents: 667, reason: 'Regular' }, promotionId: 'p1', finalSale: true });
  });

  it('in any number of pickups it comes to exactly what was agreed (percent and amount, 2,000 made-up items)', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 2000; round++) {
      const quantity = 1 + rnd(9);
      const unitPriceCents = rnd(5000);
      const discount = [null, { kind: 'percent' as const, basisPoints: rnd(10_001) }, { kind: 'amount' as const, cents: rnd(quantity * unitPriceCents + 500) }][rnd(3)]!;
      const whole = item({ quantity, unitPriceCents, discount });
      let rest: OrderItem | null = whole;
      let sum = 0;
      while (rest) {
        const s = takeFromOrderItem(rest, 1 + rnd(rest.quantity));
        expect(net(s.taken)).toBeGreaterThanOrEqual(0);
        sum += net(s.taken);
        rest = s.left;
      }
      expect(sum).toBe(net(whole));
      expect(orderItemOffCents(whole)).toBe(quantity * unitPriceCents - net(whole));
    }
  });

  it('what was really taken off (the server knows) leaves the remainder, never more than the units left are worth', () => {
    expect(takeFromOrderItem(item({ discount: { kind: 'amount', cents: 1000 } }), 1, 0).left!.discount).toEqual({ kind: 'amount', cents: 1000 });
    expect(takeFromOrderItem(item({ quantity: 2, discount: { kind: 'amount', cents: 1900 } }), 1, 0).left!.discount).toEqual({ kind: 'amount', cents: 1000 });
  });

  it('refuses a choice the item can’t give', () => {
    for (const n of [0, 4, 1.5, -1]) expect(() => takeFromOrderItem(item(), n)).toThrow('between 1 and 3');
    expect(() => splitOrderItems([item()], { i1: 4 })).toThrow('between 1 and 3');
    // UN-872: an item whose id is a name every object has is left out unless it was chosen.
    for (const lineId of ['constructor', 'toString', '__proto__']) expect(splitOrderItems([{ ...item(), lineId }], {}), lineId).toEqual({ now: [], left: [{ ...item(), lineId }] });
  });
});

describe('G-06: what the cashier reads', () => {
  const items = [item({ lineId: 'a', description: 'Dress', quantity: 1 }), item({ lineId: 'b', description: 'Belt', quantity: 1 }), item({ lineId: 'c', description: 'Silk Scarf', quantity: 1 })];
  it('says how many go and what stays', () => {
    expect(partPickupWords(items, { a: 1, b: 1 })).toBe('2 of 3 items now. Silk Scarf stays on the order.');
    expect(partPickupWords(items, { a: 1 })).toBe('1 of 3 items now. Belt and Silk Scarf stay on the order.');
    expect(partPickupWords([item({ quantity: 5 })], { i1: 2 })).toBe('2 of 5 items now. 3 × Mug stay on the order.');
    expect(partPickupWords(items, { a: 1, b: 1, c: 1 })).toBe('All 3 items go now.');
    expect(partPickupWords(items, {})).toBe('Choose what goes now.');
    expect(partPickupWords(items, { a: 1, b: 1 }, 'given_back')).toBe("2 of 3 items now. Silk Scarf isn't sold, and the order ends.");
    expect(partPickupWords([...items, item({ lineId: 'd', quantity: 1 }), item({ lineId: 'e', quantity: 1 })], { a: 1 })).toBe('1 of 5 items now. 4 items stay on the order.');
  });
});

describe('G-06: records and slips', () => {
  it('an older register’s sale line and an older api’s order still read, without the new fields', () => {
    const line = SaleLineSchema.parse({ lineId: 'l', variantId: 'v', sku: 's', description: 'd', quantity: 1, unitPriceCents: 1, taxClassId: null, grossCents: 1, lineDiscountCents: 0, cartDiscountCents: 0, netCents: 1, taxCents: 0, totalCents: 1 });
    expect(line).not.toHaveProperty('orderRestStays');
    expect(line).not.toHaveProperty('orderItemId');
    expect(OrderDetailSchema.shape.pickups.safeParse(undefined).success).toBe(true);
  });

  it('the slip of a part pickup lists what went and what is left, with the balance, on the store’s own design', () => {
    const text = receiptToText(
      renderOrderSlip(
        DEFAULT_ORDER_TEMPLATE,
        { kind: 'special_order', action: 'part_pickup', orderNumber: 'S1002', customerName: 'Pat Test', pickedUp: [{ description: 'Dress', quantity: 1 }, { description: 'Mug', quantity: 2 }], items: [{ description: 'Silk Scarf', quantity: 1, totalCents: 2190 }], totalCents: 2190, paidCents: 500, balanceDueCents: 1690, at: '2026-12-24T18:00:00Z', receiptNumber: 'R1-000050' },
        { name: 'Test Store', addressLines: [] } as never,
      ),
      42,
    );
    expect(text).toContain('Part picked up');
    expect(text.indexOf('Picked up now:')).toBeLessThan(text.indexOf('Dress'));
    expect(text).toContain('2 x Mug');
    expect(text.indexOf('Still on the order:')).toBeLessThan(text.indexOf('Silk Scarf'));
    expect(text).toMatch(/Balance due\s+\$16\.90/);
    expect(text).not.toContain('Paid today');
  });

  it('every other slip is as it was', () => {
    const text = receiptToText(renderOrderSlip(DEFAULT_ORDER_TEMPLATE, { kind: 'layaway', action: 'completed', orderNumber: 'L1001', items: [{ description: 'Dress', quantity: 1, totalCents: 100 }], totalCents: 100, paidCents: 100, balanceDueCents: 0, at: '2026-12-24T18:00:00Z' }, { name: 'Test Store', addressLines: [] } as never), 42);
    expect(text).not.toContain('Still on the order');
    expect(text).not.toContain('Balance due');
  });
});
