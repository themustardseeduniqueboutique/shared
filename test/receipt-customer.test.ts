import { describe, expect, it } from 'vitest';
import { DEFAULT_RECEIPT_TEMPLATE, ReceiptTemplateSchema, SaleRecordSchema, buildReceipt, receiptToText, type ReceiptCustomer } from '../src/index.js';

const store = { name: 'The Mustard Seed', addressLines: [] };
const sale = SaleRecordSchema.parse({
  id: '00000000-0000-4000-8000-000000000010',
  kind: 'sale',
  registerId: 'r1',
  receiptNumber: 'R1-000060',
  staffUserId: 's1',
  customerId: 'c1',
  completedAt: '2026-11-30T20:15:00Z',
  lines: [{ lineId: 'l1', variantId: 'v1', sku: 'X', description: 'Scarf', quantity: 1, unitPriceCents: 3500, taxClassId: null, grossCents: 3500, lineDiscountCents: 0, cartDiscountCents: 0, netCents: 3500, taxCents: 0, totalCents: 3500 }],
  taxes: [],
  subtotalCents: 3500,
  discountTotalCents: 0,
  taxTotalCents: 0,
  totalCents: 3500,
  tenders: [{ id: 't1', type: 'cash', amountCents: 3500 }],
  changeDueCents: 0,
});
const jordan: ReceiptCustomer = { name: 'Jordan Smith', pointsEarned: 25, pointsBalance: 1780, storeCreditCents: 1200 };
const print = (customer?: ReceiptCustomer | null, extra: object = {}, template = DEFAULT_RECEIPT_TEMPLATE) => receiptToText(buildReceipt(sale, store, { template, customer, ...extra }), 42);

describe('customer on the sales receipt', () => {
  it('the standard receipt shows the customer, points earned, points balance and store credit left', () => {
    const t = print(jordan);
    expect(t).toContain('Customer: Jordan Smith');
    expect(t).toMatch(/Points earned\s+25/);
    expect(t).toMatch(/Points balance\s+1,780/);
    expect(t).toMatch(/Store credit left\s+\$12\.00/);
  });

  it('a customer who owes the store: what they owe, never store credit left below zero (UN-819)', () => {
    const t = print({ ...jordan, storeCreditCents: -1200 });
    expect(t).toMatch(/You owe now\s+\$12\.00/);
    expect(t).not.toMatch(/Store credit left|-\$/);
    expect(print({ ...jordan, storeCreditCents: 0 })).toMatch(/Store credit left\s+\$0\.00/);
    // A design of the store's own: the words come where the amount would.
    const own = ReceiptTemplateSchema.parse({ blocks: [{ type: 'text', text: 'Credit left: {{customer.credit}}' }, { type: 'text', text: 'Thank you' }, { type: 'discountTotal' }] });
    expect(print({ ...jordan, storeCreditCents: -1200 }, {}, own)).toContain('Credit left: You owe $12.00');
    expect(print(jordan, {}, own)).toContain('Credit left: $12.00');
  });

  it('prints nothing about a customer when none is attached', () => {
    const t = print(null);
    expect(t).not.toContain('Customer');
    expect(t).not.toContain('Points');
    expect(print(undefined)).toBe(t);
  });

  it('loyalty off: the name only; store credit only when it was used', () => {
    const t = print({ name: 'Jordan Smith' });
    expect(t).toContain('Customer: Jordan Smith');
    expect(t).not.toContain('Points');
    expect(t).not.toContain('Store credit');
  });

  it('a return that takes points back says so', () => {
    expect(print({ name: 'Jordan Smith', pointsEarned: -25, pointsBalance: 1755 })).toMatch(/Points taken back\s+25/);
  });

  it('the block can drop the label, the points or the store credit', () => {
    const t = ReceiptTemplateSchema.parse({ blocks: [{ type: 'customer', label: '', showPoints: false, showStoreCredit: false }, { type: 'discountTotal' }] });
    const out = print(jordan, {}, t);
    expect(out.split('\n')[0]).toBe('Jordan Smith');
    expect(out).not.toContain('Points');
    expect(out).not.toContain('Store credit');
  });

  it('a gift receipt shows nothing about the buyer', () => {
    const t = print(jordan, { gift: true });
    expect(t).not.toContain('Jordan');
    expect(t).not.toContain('Points');
  });

  it('customer placeholders work in text blocks', () => {
    const t = ReceiptTemplateSchema.parse({ blocks: [{ type: 'text', text: 'Thanks {{customer.name}}! {{customer.balance}} points.' }, { type: 'discountTotal' }] });
    expect(print(jordan, {}, t)).toContain('Thanks Jordan Smith! 1,780 points.');
  });
});
