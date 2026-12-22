import { describe, expect, it } from 'vitest';
import {
  APPROVAL_ACTION_TEXT,
  ApprovalRequestCreateSchema,
  CustomerInputSchema,
  CustomerSchema,
  SERVER_CHECKED_ACTIONS,
  SaleCustomerClaimSchema,
  SaleRecordSchema,
  SyncSalesResponseSchema,
  claimLabel,
  claimPhoneDigits,
  customerClaimsFor,
  loyaltyCardNumber,
  priceCart,
  type TaxRate,
} from '../src/index.js';

/**
 * R-14 (owner D92): a sale rung up offline can carry the customer's phone number or loyalty card
 * instead of a customer, for the server to match when the sale arrives. Made-up numbers (555) only.
 */

const rates: TaxRate[] = [{ id: 'state', name: 'State', ratePpm: 85_000, taxClassIds: ['general'] }];

function record(extra: Record<string, unknown> = {}) {
  const priced = priceCart([{ lineId: 'l1', variantId: 'v1', quantity: 1, unitPriceCents: 4800, taxClassId: 'general' }], rates);
  return {
    id: '00000000-0000-4000-8000-000000000001',
    kind: 'sale',
    registerId: 'reg-1',
    receiptNumber: 'R1-1',
    staffUserId: 'u1',
    customerId: null,
    completedAt: '2026-12-18T16:00:00.000Z',
    lines: priced.lines.map((l) => ({ ...l, sku: 'S', description: 'Dress' })),
    taxes: priced.taxes,
    ...priced.totals,
    tenders: [{ id: 't1', type: 'cash', amountCents: priced.totals.totalCents }],
    changeDueCents: 0,
    ...extra,
  };
}

describe('SaleRecord.customerClaim', () => {
  it('keeps a phone or card claim on the record', () => {
    expect(SaleRecordSchema.parse(record({ customerClaim: { kind: 'phone', digits: '9185550142' } })).customerClaim).toEqual({ kind: 'phone', digits: '9185550142' });
    expect(SaleRecordSchema.parse(record({ customerClaim: { kind: 'card', number: 'MS00421187' } })).customerClaim).toEqual({ kind: 'card', number: 'MS00421187' });
  });

  it('is optional: older records read as before', () => {
    const r = SaleRecordSchema.parse(record());
    expect('customerClaim' in r).toBe(false);
    expect(SaleRecordSchema.parse(record({ customerClaim: null })).customerClaim).toBeNull();
  });

  it('takes 10 digits for a phone and a card number as stored (letters upper case, a digit, nothing else)', () => {
    for (const bad of [
      { kind: 'phone', digits: '918555014' },
      { kind: 'phone', digits: '(918) 555-0142' },
      { kind: 'card', number: 'ms00421187' },
      { kind: 'card', number: 'MS-0042' },
      { kind: 'card', number: 'JANE' },
      { kind: 'card', number: '123' },
      { kind: 'card', number: '1'.repeat(33) },
      { kind: 'card', digits: '9185550142' },
      { kind: 'email', digits: '9185550142' },
    ]) {
      expect(SaleCustomerClaimSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(SaleCustomerClaimSchema.safeParse({ kind: 'card', number: '1'.repeat(32) }).success).toBe(true);
  });

  it("a claim the server can't read is dropped, and the sale still reads (it can't be stuck over it)", () => {
    for (const bad of [{ kind: 'phone', digits: '12' }, { kind: 'card', number: 'jane' }, 'phone 0142', 42, []]) {
      const r = SaleRecordSchema.safeParse(record({ customerClaim: bad }));
      expect(r.success, JSON.stringify(bad)).toBe(true);
      expect(r.success && r.data.customerClaim, JSON.stringify(bad)).toBeNull();
    }
    const left = SaleRecordSchema.parse(record({ customerClaim: undefined }));
    expect(left.customerClaim).toBeUndefined();
  });
});

describe('what the cashier typed or scanned', () => {
  it('a phone number written any usual way is a phone claim, with or without the leading 1', () => {
    for (const typed of ['(918) 555-0142', '918.555.0142', '+1 918 555 0142', '1-918-555-0142']) {
      expect(claimPhoneDigits(typed), typed).toBe('9185550142');
    }
    expect(claimPhoneDigits('918-555-014')).toBeNull();
    expect(claimPhoneDigits('Jane 918 555 0142')).toBeNull();
    expect(claimPhoneDigits(42)).toBeNull();
  });

  it('a card number drops spaces and dashes and is upper-cased; a name is not one', () => {
    expect(loyaltyCardNumber(' ms-0042 1187 ')).toBe('MS00421187');
    expect(loyaltyCardNumber('Jane')).toBeNull();
    expect(loyaltyCardNumber('42')).toBeNull();
    expect(loyaltyCardNumber('MS/0042')).toBeNull();
  });

  it('ten digits could be either, so both are offered; anything else is one or none', () => {
    expect(customerClaimsFor('918-555-0142')).toEqual([
      { kind: 'phone', digits: '9185550142' },
      { kind: 'card', number: '9185550142' },
    ]);
    expect(customerClaimsFor('(918) 555-0142')).toEqual([{ kind: 'phone', digits: '9185550142' }]);
    expect(customerClaimsFor('MS 0042 1187')).toEqual([{ kind: 'card', number: 'MS00421187' }]);
    expect(customerClaimsFor('Jane Doe')).toEqual([]);
    expect(customerClaimsFor('')).toEqual([]);
  });

  it('a claim is shown by its last 4', () => {
    expect(claimLabel({ kind: 'phone', digits: '9185550142' })).toBe('phone ending 0142');
    expect(claimLabel({ kind: 'card', number: 'MS00421187' })).toBe('card ending 1187');
  });
});

describe("a customer's loyalty card", () => {
  const input = (extra: Record<string, unknown>) => CustomerInputSchema.safeParse({ firstName: 'Pat', ...extra });

  it('left out, it stays as it is; empty or null clears it; typed, it is kept as stored', () => {
    expect(input({}).data?.loyaltyCard).toBeUndefined();
    expect(input({ loyaltyCard: '' }).data?.loyaltyCard).toBeNull();
    expect(input({ loyaltyCard: '  ' }).data?.loyaltyCard).toBeNull();
    expect(input({ loyaltyCard: null }).data?.loyaltyCard).toBeNull();
    expect(input({ loyaltyCard: ' ms-0042 1187 ' }).data?.loyaltyCard).toBe('MS00421187');
  });

  it('refuses what is not a card number, in words', () => {
    for (const bad of ['MS', 'MS/0042', 'JANE', '1'.repeat(33)]) {
      const r = input({ loyaltyCard: bad });
      expect(r.success, bad).toBe(false);
      expect(r.error?.issues[0]?.message, bad).toMatch(/card number as printed/);
    }
  });

  it('is optional on a customer: older servers send none', () => {
    const c = {
      id: 'c1',
      firstName: 'Pat',
      lastName: 'Card',
      email: null,
      phone: null,
      notes: null,
      tags: [],
      marketingOptIn: false,
      pointsBalance: 0,
      storeCreditCents: 0,
      totalSpentCents: 0,
      visitCount: 0,
      lastVisitAt: null,
      createdAt: '2026-12-18T16:00:00.000Z',
      updatedAt: '2026-12-18T16:00:00.000Z',
    };
    expect(CustomerSchema.parse(c).loyaltyCard).toBeUndefined();
    expect(CustomerSchema.parse({ ...c, loyaltyCard: 'MS00421187' }).loyaltyCard).toBe('MS00421187');
    expect(CustomerSchema.parse({ ...c, loyaltyCard: null }).loyaltyCard).toBeNull();
  });
});

describe('adding a customer to an earlier sale is approved on a phone', () => {
  it('is a server-checked approval with words for the phone', () => {
    expect(SERVER_CHECKED_ACTIONS).toContain('add_customer_later');
    expect(APPROVAL_ACTION_TEXT.add_customer_later).toBe('Add a customer to a sale from an earlier day');
    const ask = ApprovalRequestCreateSchema.safeParse({
      id: '00000000-0000-4000-8000-000000000002',
      saleId: '00000000-0000-4000-8000-000000000001',
      action: 'add_customer_later',
      amountCents: 5208,
      staffId: 'u1',
    });
    expect(ask.success).toBe(true);
  });
});

describe("UN-77: the sync answer can say a sale's customer claim was kept", () => {
  const id = '00000000-0000-4000-8000-000000000001';
  it('reads true or false per sale, and an answer without it the same as before', () => {
    const kept = SyncSalesResponseSchema.parse({ results: [{ id, status: 'created', customerClaimKept: true }, { id, status: 'rejected', error: 'x', customerClaimKept: false }] });
    expect(kept.results.map((r) => r.customerClaimKept)).toEqual([true, false]);
    // An api from before UN-77: nothing new, and the result reads exactly as it did.
    const before = { results: [{ id, status: 'duplicate' }] };
    expect(SyncSalesResponseSchema.parse(before)).toEqual(before);
    expect('customerClaimKept' in SyncSalesResponseSchema.parse(before).results[0]!).toBe(false);
  });

  it('refuses anything but true or false', () => {
    for (const bad of ['yes', 1, null]) expect(SyncSalesResponseSchema.safeParse({ results: [{ id, status: 'created', customerClaimKept: bad }] }).success).toBe(false);
  });
});
