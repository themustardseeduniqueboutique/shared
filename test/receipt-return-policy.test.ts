import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GIFT_CARD_TEMPLATE,
  DEFAULT_RECEIPT_TEMPLATE,
  GIFT_CARD_PLACEHOLDERS,
  ORDER_PLACEHOLDERS,
  RECEIPT_PLACEHOLDERS,
  ReceiptTemplateSchema,
  SaleRecordSchema,
  buildReceipt,
  receiptToText,
  renderGiftCardSlip,
  storeInfoFromDetails,
} from '../src/index.js';

const policy = 'Returns and exchanges within 30 days with this receipt. Final sale items cannot be returned.';
const store = { name: 'The Mustard Seed', addressLines: [], footerLines: ['Thank you!'] };
const sale = SaleRecordSchema.parse({
  id: '00000000-0000-4000-8000-000000000011',
  kind: 'sale',
  registerId: 'r1',
  receiptNumber: 'R1-000061',
  staffUserId: 's1',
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
const print = (s: object, extra: object = {}) => receiptToText(buildReceipt(sale, { ...store, ...s }, { template: DEFAULT_RECEIPT_TEMPLATE, ...extra }), 42);

describe('return policy on receipts ({{store.returnPolicy}})', () => {
  it('the standard receipt prints it under the footer, wrapped to the paper', () => {
    const lines = print({ returnPolicy: policy }).split('\n');
    const thanks = lines.findIndex((l) => l.trim() === 'Thank you!');
    expect(thanks).toBeGreaterThan(-1);
    expect(lines[thanks + 1]!.trim()).toMatch(/^Returns and exchanges within 30 days/);
    expect(lines.slice(thanks + 1, thanks + 4).join(' ').replace(/\s+/g, ' ')).toContain('Final sale items cannot be returned.');
    expect(lines.every((l) => l.length <= 42)).toBe(true);
  });

  it('prints nothing (not even a blank line) until a policy is set', () => {
    expect(print({})).toBe(print({ returnPolicy: '' }));
    expect(print({})).not.toContain('Returns');
  });

  it('is on gift receipts too (the person who got the gift is the one returning it)', () => {
    const gift = print({ returnPolicy: policy }, { gift: true });
    expect(gift).toContain('Returns and exchanges within 30 days');
    expect(gift).not.toContain('$35.00');
  });

  it('any text block can use it, and the designer lists it for every printout', () => {
    const template = ReceiptTemplateSchema.parse({ blocks: [{ type: 'text', text: 'Policy: {{store.returnPolicy}}' }, { type: 'discountTotal' }] });
    expect(receiptToText(buildReceipt(sale, { ...store, returnPolicy: 'No returns on sale items.' }, { template }), 42)).toContain('Policy: No returns on sale items.');
    for (const list of [RECEIPT_PLACEHOLDERS, GIFT_CARD_PLACEHOLDERS, ORDER_PLACEHOLDERS]) expect(list.map((p) => p.key)).toContain('store.returnPolicy');
    const slip = renderGiftCardSlip(
      { version: 1, blocks: [{ type: 'text', text: '{{store.returnPolicy}}', showOn: 'always' }] } as unknown as typeof DEFAULT_GIFT_CARD_TEMPLATE,
      { action: 'sold', last4: '1234', amountCents: 5000, balanceCents: 5000, at: '2026-11-30T20:15:00Z' },
      { ...store, returnPolicy: 'Gift cards cannot be returned.' },
    );
    expect(receiptToText(slip, 42)).toContain('Gift cards cannot be returned.');
  });
});

describe('storeInfoFromDetails passes the return policy through', () => {
  const local = { name: 'Register settings', addressLines: ['Old address'], footerLines: ['Thank you!'] };
  it("uses the cloud's policy when an admin has set one", () => {
    expect(storeInfoFromDetails({ name: 'The Mustard Seed', addressLines: [], phone: null, returnPolicy: policy }, local).returnPolicy).toBe(policy);
  });
  it('no policy in the cloud (or none sent): none, unless the register has its own', () => {
    expect(storeInfoFromDetails({ name: 'The Mustard Seed', addressLines: [], phone: null, returnPolicy: null }, local)).not.toHaveProperty('returnPolicy');
    expect(storeInfoFromDetails({ name: 'The Mustard Seed', addressLines: [], phone: null }, local)).not.toHaveProperty('returnPolicy');
    expect(storeInfoFromDetails({ name: 'The Mustard Seed', addressLines: [], phone: null, returnPolicy: '  ' }, { ...local, returnPolicy: 'Own policy' }).returnPolicy).toBe('Own policy');
  });
});
