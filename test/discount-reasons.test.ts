import { describe, expect, it } from 'vitest';
import { DISCOUNT_REASON_CHIPS, SaleRecordSchema, discountReasonText } from '../src/index.js';

/** SELL-05: reasons on manual discounts and price overrides, optional, as the cashier saw them. */

const base = {
  id: '00000000-0000-4000-8000-000000000030',
  kind: 'sale',
  registerId: 'r1',
  receiptNumber: 'R1-000070',
  staffUserId: 's1',
  completedAt: '2026-11-30T20:15:00Z',
  taxes: [],
  subtotalCents: 3500,
  discountTotalCents: 700,
  taxTotalCents: 0,
  totalCents: 2800,
  tenders: [{ id: 't1', type: 'cash', amountCents: 2800 }],
  changeDueCents: 0,
};
const line = { lineId: 'l1', variantId: 'v1', sku: 'X', description: 'Scarf', quantity: 1, unitPriceCents: 3500, taxClassId: null, grossCents: 3500, lineDiscountCents: 700, cartDiscountCents: 0, netCents: 2800, taxCents: 0, totalCents: 2800 };

describe('discount reasons (SELL-05)', () => {
  it('the chips the register offers', () => {
    expect([...DISCOUNT_REASON_CHIPS]).toEqual(['Damaged', 'Price match', 'Staff', 'Loyalty']);
  });

  it('stores the text trimmed, spaces collapsed, at most 60 characters', () => {
    expect(discountReasonText('  Price   match ')).toBe('Price match');
    expect(discountReasonText('')).toBeNull();
    expect(discountReasonText('   ')).toBeNull();
    expect(discountReasonText(null)).toBeNull();
    expect(discountReasonText('x'.repeat(80))).toHaveLength(60);
  });

  it('records carry the line and order reasons; older records (none) still read', () => {
    const r = SaleRecordSchema.parse({ ...base, cartDiscountReason: ' Loyalty ', lines: [{ ...line, discountReason: 'Damaged', priceReason: ' Tag shows $35 ' }] });
    expect(r.cartDiscountReason).toBe('Loyalty');
    expect(r.lines[0]!.discountReason).toBe('Damaged');
    expect(r.lines[0]!.priceReason).toBe('Tag shows $35');
    const old = SaleRecordSchema.parse({ ...base, lines: [line] });
    expect(old.cartDiscountReason).toBeUndefined();
    expect(old.lines[0]!.discountReason).toBeUndefined();
    expect(() => SaleRecordSchema.parse({ ...base, lines: [{ ...line, discountReason: 'x'.repeat(61) }] })).toThrow();
  });
});
