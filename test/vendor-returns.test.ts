import { describe, expect, it } from 'vitest';
import {
  VendorReturnCreditSchema,
  VendorReturnInputSchema,
  VendorReturnLineInputSchema,
  VendorReturnPatchSchema,
  VendorReturnSendSchema,
  expectedCreditCents,
  overOnHand,
  vendorCreditsCsvRows,
  type VendorReturnSummary,
} from '../src/vendor-returns.js';

const summary = (over: Partial<VendorReturnSummary>): VendorReturnSummary => ({
  id: 'r1',
  number: 'RV-0001',
  vendorId: 'v1',
  vendorName: 'Sunny Wholesale',
  status: 'credited',
  note: null,
  createdAt: '2026-11-28T15:00:00.000Z',
  createdBy: 'Morgan',
  sentAt: '2026-11-28T16:00:00.000Z',
  sentBy: 'Morgan',
  lineCount: 2,
  units: 3,
  expectedCents: 6200,
  creditNoteNumber: 'CN-881',
  creditCents: 6000,
  creditedAt: '2026-11-30T04:30:00.000Z',
  creditedBy: 'Owner',
  differenceCents: -200,
  ...over,
});

describe('returns to a vendor (INV-10)', () => {
  it('a line needs a quantity and a reason; "Other" needs a note; the cost may be left to the item', () => {
    expect(VendorReturnLineInputSchema.parse({ variantId: 'v', quantity: 2, reason: 'damaged' })).toEqual({ variantId: 'v', quantity: 2, reason: 'damaged' });
    expect(VendorReturnLineInputSchema.safeParse({ variantId: 'v', quantity: 0, reason: 'damaged' }).success).toBe(false);
    expect(VendorReturnLineInputSchema.safeParse({ variantId: 'v', quantity: 1, reason: 'lost' }).success).toBe(false);
    const other = VendorReturnLineInputSchema.safeParse({ variantId: 'v', quantity: 1, reason: 'other', note: '  ' });
    expect(other.success).toBe(false);
    expect(other.error?.issues[0]?.message).toBe('Say why for "Other"');
    expect(VendorReturnLineInputSchema.parse({ variantId: 'v', quantity: 1, reason: 'other', note: ' stained ', unitCostCents: 1250 })).toMatchObject({ note: 'stained', unitCostCents: 1250 });
  });

  it('a return names its vendor and each item once; send and credit take what they need', () => {
    expect(VendorReturnInputSchema.parse({ vendorId: 'v1' })).toEqual({ vendorId: 'v1', note: null, lines: [] });
    const twice = [
      { variantId: 'a', quantity: 1, reason: 'damaged' },
      { variantId: 'a', quantity: 2, reason: 'overstock' },
    ];
    expect(VendorReturnInputSchema.safeParse({ vendorId: 'v1', lines: twice }).success).toBe(false);
    expect(VendorReturnPatchSchema.safeParse({ lines: twice }).success).toBe(false);
    expect(VendorReturnPatchSchema.parse({ note: 'Box 2' })).toEqual({ note: 'Box 2' });
    expect(VendorReturnSendSchema.parse({})).toEqual({ confirmOverOnHand: false });
    expect(VendorReturnCreditSchema.safeParse({ creditNoteNumber: ' ', creditCents: 100 }).success).toBe(false);
    expect(VendorReturnCreditSchema.safeParse({ creditNoteNumber: 'CN-1', creditCents: -1 }).success).toBe(false);
    expect(VendorReturnCreditSchema.parse({ creditNoteNumber: ' CN-1 ', creditCents: 0 })).toEqual({ creditNoteNumber: 'CN-1', creditCents: 0 });
  });

  it('expected credit is quantity × cost each; more than on hand is caught (untracked items aside)', () => {
    expect(
      expectedCreditCents([
        { quantity: 2, unitCostCents: 2000 },
        { quantity: 1, unitCostCents: 2200 },
        { quantity: 3, unitCostCents: null },
      ]),
    ).toBe(6200);
    const lines = [
      { sku: 'A', quantity: 2, onHand: 2 },
      { sku: 'B', quantity: 3, onHand: 1 },
      { sku: 'C', quantity: 1, onHand: -2 },
      { sku: 'S', quantity: 5, onHand: 0, nonStock: true },
    ];
    expect(overOnHand(lines).map((l) => l.sku)).toEqual(['B', 'C']);
  });

  it("lists credits for the accountant in dollars (numbers a spreadsheet can add), with the difference, in the store's dates", () => {
    const rows = vendorCreditsCsvRows([summary({}), summary({ id: 'r2', number: 'RV-0002', status: 'sent', creditCents: null, creditNoteNumber: null, creditedAt: null }), summary({ id: 'r3', number: 'RV-0003', expectedCents: 1999, creditCents: 2500 })]);
    expect(rows).toEqual([
      ['Credited on', 'Vendor', 'Return', 'Sent on', 'Credit note', 'Expected credit', 'Credited', 'Difference'],
      ['2026-11-30', 'Sunny Wholesale', 'RV-0001', '2026-11-28', 'CN-881', 62, 60, -2],
      ['2026-11-30', 'Sunny Wholesale', 'RV-0003', '2026-11-28', 'CN-881', 19.99, 25, 5.01],
    ]);
    // 04:30 UTC is the evening before in the store (Central time).
    const central = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
    expect(vendorCreditsCsvRows([summary({})], central)[1]![0]).toBe('2026-11-29');
  });
});
