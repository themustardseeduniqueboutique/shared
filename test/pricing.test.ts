import { describe, expect, it } from 'vitest';
import { priceCart, refundForLine, type CartLineInput, type TaxRate } from '../src/pricing.js';

// Example rates for tests only. Real rates come from the database; never hardcode them.
const rates: TaxRate[] = [
  { id: 'state', name: 'State', ratePpm: 45_000, taxClassIds: ['general'] },
  { id: 'city', name: 'City', ratePpm: 40_000, taxClassIds: ['general'] },
];

const line = (id: string, price: number, qty = 1, extra: Partial<CartLineInput> = {}): CartLineInput => ({
  lineId: id,
  variantId: `v-${id}`,
  quantity: qty,
  unitPriceCents: price,
  taxClassId: 'general',
  ...extra,
});

describe('priceCart', () => {
  it('prices a simple cart', () => {
    const r = priceCart([line('a', 2000), line('b', 1500, 2)], rates);
    expect(r.totals.subtotalCents).toBe(5000);
    expect(r.taxes.map((t) => t.taxCents)).toEqual([225, 200]);
    expect(r.totals.taxTotalCents).toBe(425);
    expect(r.totals.totalCents).toBe(5425);
    expect(r.totals.discountTotalCents).toBe(0);
  });

  it('applies line and cart discounts and reports the discount total', () => {
    const r = priceCart(
      [line('a', 3000, 1, { discount: { kind: 'percent', basisPoints: 2000 } }), line('b', 1000)],
      rates,
      { kind: 'amount', cents: 500 },
    );
    expect(r.totals.lineDiscountCents).toBe(600);
    expect(r.totals.cartDiscountCents).toBe(500);
    expect(r.totals.discountTotalCents).toBe(1100);
    // cart discount spread 2400:1000
    expect(r.lines.map((l) => l.cartDiscountCents)).toEqual([353, 147]);
    expect(r.totals.totalCents).toBe(4000 - 1100 + r.totals.taxTotalCents);
  });

  it('caps fixed discounts at the amount being discounted', () => {
    const r = priceCart([line('a', 500, 1, { discount: { kind: 'amount', cents: 900 } })], rates);
    expect(r.lines[0]!.netCents).toBe(0);
    expect(r.totals.totalCents).toBe(0);
  });

  it('skips tax on non-taxable lines', () => {
    const r = priceCart([line('a', 1000, 1, { taxClassId: null }), line('b', 1000)], rates);
    expect(r.lines[0]!.taxCents).toBe(0);
    expect(r.lines[1]!.taxCents).toBe(85);
  });

  it('line taxes always add up to the tax total', () => {
    for (let p = 1; p < 300; p += 13) {
      const r = priceCart([line('a', p), line('b', p * 3 + 1), line('c', 99, 3)], rates, {
        kind: 'percent',
        basisPoints: 1500,
      });
      const lineTax = r.lines.reduce((a, l) => a + l.taxCents, 0);
      expect(lineTax).toBe(r.totals.taxTotalCents);
      const lineTotals = r.lines.reduce((a, l) => a + l.totalCents, 0);
      expect(lineTotals).toBe(r.totals.totalCents);
    }
  });

  it('rejects bad input', () => {
    expect(() => priceCart([line('a', 100, 0)], rates)).toThrow();
    expect(() => priceCart([line('a', 10.5)], rates)).toThrow();
    expect(() => priceCart([line('a', 100), line('a', 100)], rates)).toThrow();
    expect(() => priceCart([line('a', 100, 1, { discount: { kind: 'percent', basisPoints: 10001 } })], rates)).toThrow();
  });
});

describe('refundForLine', () => {
  it('refunds exactly what was paid when every unit comes back, in any order', () => {
    const r = priceCart([line('a', 1000, 3)], rates, { kind: 'amount', cents: 100 });
    const l = r.lines[0]!;
    const first = refundForLine(l, 1, 0);
    const second = refundForLine(l, 2, 1);
    expect(first.totalCents + second.totalCents).toBe(l.totalCents);
    expect(first.netCents + second.netCents).toBe(l.netCents);
  });

  it('will not refund more units than were sold', () => {
    const l = { quantity: 2, netCents: 1000, taxCents: 85 };
    expect(() => refundForLine(l, 3)).toThrow();
    expect(() => refundForLine(l, 1, 2)).toThrow();
  });
});
