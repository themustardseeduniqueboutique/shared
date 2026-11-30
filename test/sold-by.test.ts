import { describe, expect, it } from 'vitest';
import { SaleRecordSchema, catalogSettings } from '../src/index.js';

/** SELL-21: who sold a sale, recorded only when the store turns it on. */

const base = {
  id: '00000000-0000-4000-8000-000000000040',
  kind: 'sale',
  registerId: 'r1',
  receiptNumber: 'R1-000080',
  staffUserId: 's-cash',
  completedAt: '2026-11-30T20:15:00Z',
  lines: [{ lineId: 'l1', variantId: 'v1', sku: 'X', description: 'Scarf', quantity: 1, unitPriceCents: 3500, taxClassId: null, grossCents: 3500, lineDiscountCents: 0, cartDiscountCents: 0, netCents: 3500, taxCents: 0, totalCents: 3500 }],
  taxes: [],
  subtotalCents: 3500,
  discountTotalCents: 0,
  taxTotalCents: 0,
  totalCents: 3500,
  tenders: [{ id: 't1', type: 'cash', amountCents: 3500 }],
  changeDueCents: 0,
};

describe('sold by (SELL-21)', () => {
  it('a sale can name who sold it; older records (none) read as the cashier', () => {
    expect(SaleRecordSchema.parse({ ...base, soldBy: 's-mgr' }).soldBy).toBe('s-mgr');
    expect(SaleRecordSchema.parse(base).soldBy).toBeUndefined();
    expect(() => SaleRecordSchema.parse({ ...base, soldBy: '' })).toThrow();
  });

  it('registers get the store setting in the catalog pull (0 / 1; anything else ignored)', () => {
    expect(catalogSettings({ recordSoldBy: 1 })).toEqual({ recordSoldBy: 1 });
    expect(catalogSettings({ recordSoldBy: 0, returnWindowDays: 30 })).toEqual({ recordSoldBy: 0, returnWindowDays: 30 });
    expect(catalogSettings({ recordSoldBy: 2 })).toEqual({});
    expect(catalogSettings({ recordSoldBy: true })).toEqual({});
  });
});
