import { describe, expect, it } from 'vitest';
import { DEFAULT_RECEIPT_TEMPLATE, ReceiptTemplateSchema, SaleRecordSchema, buildReceipt, receiptToHtml, receiptToText } from '../src/index.js';

/**
 * SELL-09: one sale note, and the cashier chooses whether it prints on the receipt. A note that
 * isn't ticked "Print on receipt" stays for staff (Receipts, back office); a printed one shows on the
 * customer's receipt but never on a gift receipt.
 */

const store = { name: 'The Mustard Seed', addressLines: [] };
const base = {
  id: '00000000-0000-4000-8000-000000000020',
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
};
const NOTE = 'Alterations ready Friday after 2 PM';
const print = (fields: object, opts: object = {}) => receiptToText(buildReceipt(SaleRecordSchema.parse({ ...base, ...fields }), store, { template: DEFAULT_RECEIPT_TEMPLATE, ...opts }), 42);

describe('sale note on the receipt (SELL-09)', () => {
  it('prints only when the cashier ticked "Print on receipt"', () => {
    const plain = print({});
    expect(print({ note: NOTE })).toBe(plain); // a staff note: not on the receipt
    expect(print({ note: NOTE, noteOnReceipt: false })).toBe(plain);
    const printed = print({ note: NOTE, noteOnReceipt: true });
    expect(printed).toContain(NOTE);
    // Exactly one line more than the plain receipt, after the totals.
    expect(printed.split('\n').length).toBe(plain.split('\n').length + 1);
    expect(printed.indexOf(NOTE)).toBeGreaterThan(printed.indexOf('TOTAL'));
    // Ticked with no note text: nothing extra.
    expect(print({ note: null, noteOnReceipt: true })).toBe(plain);
  });

  it('wraps a long printed note and keeps its line breaks', () => {
    const long = `Gift for Sarah\n${'Happy birthday from all of us at the shop, see you soon! '.repeat(2).trim()}`;
    const t = print({ note: long, noteOnReceipt: true });
    expect(t).toContain('Gift for Sarah');
    expect(t.split('\n').every((l) => l.length <= 42)).toBe(true);
  });

  it('never prints on a gift receipt', () => {
    expect(print({ note: NOTE, noteOnReceipt: true }, { gift: true })).not.toContain(NOTE);
  });

  it("a store's own design prints it through {{note}} the same way", () => {
    const custom = ReceiptTemplateSchema.parse({ blocks: [{ type: 'items' }, { type: 'discountTotal' }, { type: 'text', text: 'Note: {{note}}' }] });
    const own = (fields: object) => receiptToText(buildReceipt(SaleRecordSchema.parse({ ...base, ...fields }), store, { template: custom }), 42);
    expect(own({ note: NOTE, noteOnReceipt: true })).toContain(`Note: ${NOTE}`);
    expect(own({ note: NOTE })).not.toContain(NOTE);
  });

  it('HTML receipts escape the note', () => {
    const html = receiptToHtml(buildReceipt(SaleRecordSchema.parse({ ...base, note: '<b>pick up</b> & pay', noteOnReceipt: true }), store, { template: DEFAULT_RECEIPT_TEMPLATE }));
    expect(html).toContain('&lt;b&gt;pick up&lt;/b&gt; &amp; pay');
    expect(html).not.toContain('<b>pick up</b>');
  });

  it('records from older registers (no flag) still read, as staff notes', () => {
    const old = SaleRecordSchema.parse({ ...base, note: NOTE });
    expect(old.noteOnReceipt).toBeUndefined();
    expect(SaleRecordSchema.parse({ ...base, note: NOTE, noteOnReceipt: true }).noteOnReceipt).toBe(true);
  });
});
