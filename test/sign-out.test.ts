import { describe, expect, it } from 'vitest';
import { SIGN_OUT_DEFAULTS, SIGN_OUT_IDLE_MINUTES, SaleRecordSchema, catalogSettings } from '../src/index.js';

/** X-50 (owner D85): everyone signs in as themselves; registers follow the store's sign-out settings. */

const sale = {
  id: '00000000-0000-4000-8000-000000000050',
  kind: 'sale',
  registerId: 'r1',
  receiptNumber: 'R1-000090',
  staffUserId: 's-riley',
  completedAt: '2026-12-14T15:20:00Z',
  lines: [{ lineId: 'l1', variantId: 'v1', sku: 'X', description: 'Scarf', quantity: 1, unitPriceCents: 3500, taxClassId: null, grossCents: 3500, lineDiscountCents: 0, cartDiscountCents: 0, netCents: 3500, taxCents: 0, totalCents: 3500 }],
  taxes: [],
  subtotalCents: 3500,
  discountTotalCents: 0,
  taxTotalCents: 0,
  totalCents: 3500,
  tenders: [{ id: 't1', type: 'cash', amountCents: 3500 }],
  changeDueCents: 0,
};

describe('sign-out settings (X-50)', () => {
  it('start on: sign out after every sale, and after 2 idle minutes (1 to 15)', () => {
    expect(SIGN_OUT_DEFAULTS).toEqual({ afterSale: 1, idleMinutes: 2 });
    expect(SIGN_OUT_IDLE_MINUTES).toEqual({ min: 1, max: 15 });
  });

  it('registers read both from the catalog pull, each on its own; anything out of range is left out', () => {
    expect(catalogSettings({ signOutAfterSale: 1, signOutIdleMinutes: 2 })).toEqual({ signOutAfterSale: 1, signOutIdleMinutes: 2 });
    expect(catalogSettings({ signOutAfterSale: 0, signOutIdleMinutes: 15 })).toEqual({ signOutAfterSale: 0, signOutIdleMinutes: 15 });
    // Never "don't sign out when idle" (0), never longer than 15 minutes, whole minutes only.
    for (const bad of [0, 16, 120, 2.5, '2', null]) expect(catalogSettings({ signOutIdleMinutes: bad }), String(bad)).toEqual({});
    for (const bad of [2, -1, true, '1']) expect(catalogSettings({ signOutAfterSale: bad }), String(bad)).toEqual({});
    // One bad value never costs the other, or the settings already there.
    expect(catalogSettings({ signOutAfterSale: 1, signOutIdleMinutes: 0, returnWindowDays: 30 })).toEqual({ signOutAfterSale: 1, returnWindowDays: 30 });
  });
});

describe('a sale someone else started (X-50)', () => {
  it('can name who started it; a record without it was started by its cashier', () => {
    expect(SaleRecordSchema.parse({ ...sale, startedBy: 's-casey' }).startedBy).toBe('s-casey');
    expect(SaleRecordSchema.parse({ ...sale, startedBy: null }).startedBy).toBeNull();
    expect(SaleRecordSchema.parse(sale).startedBy).toBeUndefined();
    expect(() => SaleRecordSchema.parse({ ...sale, startedBy: '' })).toThrow();
    expect(() => SaleRecordSchema.parse({ ...sale, startedBy: 'x'.repeat(65) })).toThrow();
  });
});
