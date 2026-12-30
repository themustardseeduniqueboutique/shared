import { describe, expect, it } from 'vitest';
import {
  CatalogChangesSchema,
  DEFAULT_GIFT_CARD_TEMPLATE,
  DEFAULT_ORDER_TEMPLATE,
  DEFAULT_RECEIPT_TEMPLATE,
  GiftCardSlipSchema,
  GiftCardTemplateSchema,
  OrderSlipSchema,
  OrderTemplateSchema,
  GiftCardBlockSchema,
  OrderBlockSchema,
  RECEIPT_DOCUMENTS,
  ReceiptTemplateSchema,
  SaleRecordSchema,
  buildReceipt,
  fillPlaceholders,
  readDocumentTemplate,
  receiptToHtml,
  receiptToText,
  renderGiftCardSlip,
  renderOrderSlip,
  type GiftCardSlipData,
  type OrderSlipData,
} from '../src/index.js';

const store = { name: 'The Mustard Seed', addressLines: ['123 Main St', 'Tahlequah, OK'], phone: '918-555-0100', footerLines: ['Thank you!'] };
const CODE = '6011234567891234';
const card = (extra: Partial<GiftCardSlipData> = {}): GiftCardSlipData => ({
  action: 'sold',
  last4: '1234',
  amountCents: 5000,
  balanceCents: 5000,
  expiresAt: null,
  at: '2026-11-30T20:15:00Z',
  staffName: 'Casey',
  registerName: 'Front counter',
  receiptNumber: 'R1-000042',
  ...extra,
});
const text = (lines: ReturnType<typeof renderGiftCardSlip>) => receiptToText(lines, 42);

describe('gift card slip', () => {
  it('standard design: header, GIFT CARD, action, masked card, amount, balance, no expiry, who/where, terms', () => {
    const t = text(renderGiftCardSlip(DEFAULT_GIFT_CARD_TEMPLATE, card(), store));
    for (const s of ['The Mustard Seed', '123 Main St', 'Tahlequah, OK', 'GIFT CARD', 'Card sold', '****1234', 'No expiration date', 'Client Advisor: Casey', 'Register: Front counter', 'Receipt R1-000042', 'Treat your gift card like cash', 'Thank you!']) {
      expect(t, s).toContain(s);
    }
    expect(t).toMatch(/Amount added\s+\$50\.00/);
    expect(t).toMatch(/Balance now\s+\$50\.00/);
    expect(t).toContain('Date: 11/30/26 2:15 PM');
  });

  it('shows only ****last4 unless the whole number was asked for', () => {
    const lines = renderGiftCardSlip(DEFAULT_GIFT_CARD_TEMPLATE, card(), store);
    expect(JSON.stringify(lines)).not.toContain(CODE);
    expect(text(lines)).not.toContain('Card number');
    expect(lines.some((l) => l.kind === 'barcode' || l.kind === 'qr')).toBe(false);
    // A text block naming {{card.code}} prints nothing for it when no whole number was given.
    const t = GiftCardTemplateSchema.parse({ blocks: [{ type: 'text', text: 'Code: {{card.code}}' }, { type: 'text', text: 'Mine: {{card.number}}' }] });
    expect(text(renderGiftCardSlip(t, card(), store))).toBe('Mine: ****1234');
  });

  it('prints the whole number (row in the standard design; barcode once switched on) when the print request carries it', () => {
    const full = card({ code: CODE });
    const t = text(renderGiftCardSlip(DEFAULT_GIFT_CARD_TEMPLATE, full, store));
    expect(t).toMatch(new RegExp(`Card number\\s+${CODE}`));
    expect(t).toContain('****1234');
    expect(renderGiftCardSlip(DEFAULT_GIFT_CARD_TEMPLATE, full, store).some((l) => l.kind === 'barcode')).toBe(false);
    const barcodeOn = GiftCardTemplateSchema.parse({ blocks: DEFAULT_GIFT_CARD_TEMPLATE.blocks.map((b) => (b.type === 'barcode' ? { ...b, hidden: false } : b)) });
    expect(renderGiftCardSlip(barcodeOn, full, store)).toContainEqual(expect.objectContaining({ kind: 'barcode', value: CODE }));
    expect(renderGiftCardSlip(barcodeOn, card(), store).some((l) => l.kind === 'barcode')).toBe(false);
  });

  it('checks the whole number belongs with last4, and last4 is never more than 4', () => {
    expect(GiftCardSlipSchema.safeParse({ ...card(), last4: CODE }).success).toBe(false);
    expect(GiftCardSlipSchema.safeParse({ ...card(), last4: '12345' }).success).toBe(false);
    expect(GiftCardSlipSchema.safeParse({ ...card(), code: '6011234567899999' }).success).toBe(false);
    expect(GiftCardSlipSchema.safeParse({ ...card(), code: 'not a code!' }).success).toBe(false);
    expect(GiftCardSlipSchema.safeParse({ ...card(), code: CODE }).success).toBe(true);
  });

  it('a reload shows what was added; a balance check shows no amount and no receipt line', () => {
    const reload = text(renderGiftCardSlip(DEFAULT_GIFT_CARD_TEMPLATE, card({ action: 'reloaded', amountCents: 2500, balanceCents: 4000 }), store));
    expect(reload).toContain('Card reloaded');
    expect(reload).toMatch(/Amount added\s+\$25\.00/);
    expect(reload).toMatch(/Balance now\s+\$40\.00/);
    const check = text(renderGiftCardSlip(DEFAULT_GIFT_CARD_TEMPLATE, card({ action: 'balance', amountCents: 0, balanceCents: 1234, receiptNumber: null }), store));
    expect(check).toContain('Balance check');
    expect(check).not.toContain('Amount added');
    expect(check).not.toMatch(/Receipt\s*$/m);
    expect(check).toMatch(/Balance now\s+\$12\.34/);
  });

  it('says when a card expires', () => {
    expect(text(renderGiftCardSlip(DEFAULT_GIFT_CARD_TEMPLATE, card({ expiresAt: '2027-12-31' }), store))).toContain('Expires 12/31/27');
  });

  it('leaves out lines whose placeholders are all empty (no cashier, no register)', () => {
    const t = text(renderGiftCardSlip(DEFAULT_GIFT_CARD_TEMPLATE, card({ staffName: null, registerName: null }), store));
    expect(t).not.toMatch(/Cashier:|Client Advisor:/);
    expect(t).not.toContain('Register:');
    expect(t).toContain('Date: 11/30/26');
  });

  it('checks the data it is given', () => {
    expect(GiftCardSlipSchema.safeParse({ ...card(), amountCents: -1 }).success).toBe(false);
    expect(GiftCardSlipSchema.safeParse({ ...card(), action: 'stolen' }).success).toBe(false);
    expect(GiftCardSlipSchema.safeParse({ ...card(), last4: '' }).success).toBe(false);
    expect(GiftCardSlipSchema.parse({ action: 'balance', last4: 'C123', balanceCents: 0, at: '2026-11-30T20:15:00Z' })).toMatchObject({ amountCents: 0, expiresAt: null, staffName: null, receiptNumber: null });
  });
});

const order = (extra: Partial<OrderSlipData> = {}): OrderSlipData => ({
  kind: 'layaway',
  action: 'deposit',
  orderNumber: 'L1001',
  customerName: 'Jordan Smith',
  items: [
    { description: 'Linen Wrap Dress M', sku: 'LWD-M', quantity: 1, totalCents: 7344 },
    { description: 'Leather Belt', sku: 'BELT', quantity: 2, totalCents: 5184 },
  ],
  totalCents: 12528,
  paidCents: 2500,
  paymentCents: 2500,
  balanceDueCents: 10028,
  dueBy: '2026-12-30',
  policy: 'Layaways are held for 30 days. Deposits are not refundable after 30 days.',
  at: '2026-11-30T20:15:00Z',
  staffName: 'Casey',
  registerName: 'Front counter',
  receiptNumber: 'R1-000043',
  ...extra,
});
const otext = (d: OrderSlipData) => receiptToText(renderOrderSlip(DEFAULT_ORDER_TEMPLATE, d, store), 42);

describe('layaway / special order slip', () => {
  it('standard design for a layaway deposit: number, customer, items, total, paid today, paid so far, balance, pay-by, policy', () => {
    const t = otext(order());
    for (const s of ['LAYAWAY', 'Deposit', 'L1001', 'Jordan Smith', 'Linen Wrap Dress M', '2 x Leather Belt', 'Pay the balance by 12/30/26', 'Layaways are held for 30 days', 'Receipt R1-000043']) expect(t, s).toContain(s);
    expect(t).toMatch(/Order total\s+\$125\.28/);
    expect(t).toMatch(/Paid today\s+\$25\.00/);
    expect(t).toMatch(/Paid so far\s+\$25\.00/);
    expect(t).toMatch(/Balance due\s+\$100\.28/);
    expect(t).not.toContain('Expected by');
    expect(t).not.toContain('Refunded');
  });

  it('a special order says when it is expected instead of a pay-by date', () => {
    const t = otext(order({ kind: 'special_order', orderNumber: 'S1002' }));
    expect(t).toContain('SPECIAL ORDER');
    expect(t).toContain('Expected by 12/30/26');
    expect(t).not.toContain('Pay the balance by');
  });

  it('pickup has no balance due or paid today; cancellation shows the refund and fee', () => {
    const done = otext(order({ action: 'completed', paymentCents: 0, paidCents: 12528, balanceDueCents: 0 }));
    expect(done).toContain('Picked up');
    expect(done).not.toContain('Balance due');
    expect(done).not.toContain('Paid today');
    const cancelled = otext(order({ action: 'cancelled', paymentCents: 0, refundCents: 2000, feeCents: 500, paidCents: 0, balanceDueCents: 0 }));
    expect(cancelled).toContain('Cancelled');
    expect(cancelled).toMatch(/Refunded\s+\$20\.00/);
    expect(cancelled).toMatch(/Cancellation fee\s+\$5\.00/);
    const noFee = otext(order({ action: 'cancelled', paymentCents: 0, refundCents: 2500, feeCents: 0, paidCents: 0, balanceDueCents: 0 }));
    expect(noFee).not.toContain('Cancellation fee');
  });

  it('picked up or cancelled: nothing left to wait for or to pay by, in the standard design and a saved one (UN-816)', () => {
    const saved = OrderTemplateSchema.parse({ blocks: [{ type: 'text', text: 'Call us about it before {{order.dueBy}}!' }, { type: 'text', text: 'Order {{order.number}}' }] });
    for (const kind of ['special_order', 'layaway'] as const) {
      for (const action of ['completed', 'cancelled'] as const) {
        const d = order({ kind, action, paymentCents: 0, paidCents: 0, balanceDueCents: 0 });
        expect(otext(d)).not.toMatch(/Expected by|contact you|Pay the balance|12\/30\/26/);
        expect(receiptToText(renderOrderSlip(saved, d, store), 42).trim()).toBe('Order L1001');
      }
      expect(receiptToText(renderOrderSlip(saved, order({ kind }), store), 42)).toContain('before 12/30/26!');
    }
    // The register says what was paid before the pick-up; the rest was paid with it, so all of it is.
    expect(otext(order({ action: 'completed', paymentCents: 0, paidCents: 0, balanceDueCents: 0 }))).toMatch(/Paid so far\s+\$125\.28/);
    expect(otext(order({ action: 'cancelled', paymentCents: 0, paidCents: 0, balanceDueCents: 0 }))).toMatch(/Paid so far\s+\$0\.00/);
  });

  it('UN-385: a long item name goes on under its first line on a layaway slip too, with the price on the first', () => {
    const t = OrderTemplateSchema.parse({ blocks: [{ type: 'orderItems', showPrices: true, showSku: false }] });
    const slip = order({ items: [{ sku: 'A', description: 'Wildflower Embroidered Linen Maxi Dress (Dusty Rose / 2XL)', quantity: 2, totalCents: 9600 }] });
    expect(receiptToText(renderOrderSlip(t, slip, store, { width: 32 }), 32).split('\n').map((l) => l.trimEnd()).filter(Boolean)).toEqual(['2 x Wildflower            $96.00', '  Embroidered Linen Maxi Dress', '  (Dusty Rose / 2XL)']);
  });

  it('leaves out the customer row, the pay-by line and the policy when there are none', () => {
    const t = otext(order({ customerName: null, dueBy: null, policy: null }));
    expect(t).not.toContain('Customer');
    expect(t).not.toContain('Pay the balance by');
    expect(t).toContain('L1001');
  });

  it('can list items without prices, with SKUs', () => {
    const t = OrderTemplateSchema.parse({ blocks: [{ type: 'orderItems', showPrices: false, showSku: true }] });
    const out = receiptToText(renderOrderSlip(t, order(), store), 42);
    expect(out).toContain('Linen Wrap Dress M');
    expect(out).toContain('  LWD-M');
    expect(out).not.toContain('$');
  });

  it('checks the data it is given', () => {
    expect(OrderSlipSchema.safeParse({ ...order(), kind: 'rental' }).success).toBe(false);
    expect(OrderSlipSchema.safeParse({ ...order(), paymentCents: -5 }).success).toBe(false);
    expect(OrderSlipSchema.safeParse({ ...order(), items: [{ description: 'x', quantity: 0, totalCents: 1 }] }).success).toBe(false);
  });
});

describe('designs', () => {
  it('standard designs are valid and every block can be switched off', () => {
    expect(GiftCardTemplateSchema.parse(DEFAULT_GIFT_CARD_TEMPLATE)).toEqual(DEFAULT_GIFT_CARD_TEMPLATE);
    expect(OrderTemplateSchema.parse(DEFAULT_ORDER_TEMPLATE)).toEqual(DEFAULT_ORDER_TEMPLATE);
    const allOff = GiftCardTemplateSchema.parse({ blocks: DEFAULT_GIFT_CARD_TEMPLATE.blocks.map((b) => ({ ...b, hidden: true })) });
    expect(renderGiftCardSlip(allOff, card(), store)).toEqual([]);
  });

  it('each document has its own "Print on" choices', () => {
    expect(GiftCardBlockSchema.safeParse({ type: 'rule', showOn: 'loads' }).success).toBe(true);
    expect(GiftCardBlockSchema.safeParse({ type: 'rule', showOn: 'returns' }).success).toBe(false);
    expect(OrderBlockSchema.safeParse({ type: 'rule', showOn: 'specialOrder' }).success).toBe(true);
    expect(OrderBlockSchema.safeParse({ type: 'orderItems' }).success).toBe(true);
    expect(GiftCardBlockSchema.safeParse({ type: 'orderItems' }).success).toBe(false);
  });

  it('reads a design from a newer back office, leaving out blocks this version cannot read', () => {
    const raw = { version: 1, blocks: [{ type: 'text', text: 'Hi' }, { type: 'hologram2099' }, { type: 'rule', showOn: 'leapDaysOnly' }] };
    const r = readDocumentTemplate(GiftCardTemplateSchema, GiftCardBlockSchema, raw);
    expect(r?.skipped).toBe(2);
    expect(r?.template.blocks).toEqual([expect.objectContaining({ type: 'text', text: 'Hi' })]);
    expect(readDocumentTemplate(OrderTemplateSchema, OrderBlockSchema, { blocks: [{ type: 'nope' }] })).toBeNull();
    expect(readDocumentTemplate(OrderTemplateSchema, OrderBlockSchema, 'x')).toBeNull();
    expect(Object.keys(RECEIPT_DOCUMENTS).sort()).toEqual(['giftCard', 'order']);
  });

  it('previews escape what staff type', () => {
    const t = GiftCardTemplateSchema.parse({ blocks: [{ type: 'text', text: '<b>{{card.number}}</b>' }] });
    const html = receiptToHtml(renderGiftCardSlip(t, card(), store));
    expect(html).toContain('&lt;b&gt;****1234&lt;/b&gt;');
  });

  it('the catalog can carry other designs, loosely typed (registers check each one)', () => {
    const page = { cursor: '1', products: [], variants: [], taxClasses: [], taxRates: [], staff: [], receiptDocuments: { giftCard: DEFAULT_GIFT_CARD_TEMPLATE, order: null, futureKind: { blocks: [] } } };
    expect(CatalogChangesSchema.parse(page).receiptDocuments).toMatchObject({ order: null, futureKind: { blocks: [] } });
  });
});

describe('sales receipt: gift card balance left', () => {
  it('prints the balance left under a gift card or store credit payment when the tender carries it', () => {
    const sale = SaleRecordSchema.parse({
      id: '00000000-0000-4000-8000-000000000009',
      kind: 'sale',
      registerId: 'r1',
      receiptNumber: 'R1-000050',
      staffUserId: 's1',
      completedAt: '2026-11-30T20:15:00Z',
      lines: [{ lineId: 'l1', variantId: 'v1', sku: 'X', description: 'Scarf', quantity: 1, unitPriceCents: 3500, taxClassId: null, grossCents: 3500, lineDiscountCents: 0, cartDiscountCents: 0, netCents: 3500, taxCents: 0, totalCents: 3500 }],
      taxes: [],
      subtotalCents: 3500,
      discountTotalCents: 0,
      taxTotalCents: 0,
      totalCents: 3500,
      tenders: [
        { id: 't1', type: 'gift_card', amountCents: 2000, accountId: CODE, balanceAfterCents: 1500 },
        { id: 't2', type: 'store_credit', amountCents: 1000, accountId: 'c1', balanceAfterCents: 0 },
        { id: 't3', type: 'cash', amountCents: 500 },
      ],
      changeDueCents: 0,
    });
    const t = receiptToText(buildReceipt(sale, store, { template: DEFAULT_RECEIPT_TEMPLATE }), 42);
    expect(t).toContain('Gift card ****1234');
    expect(t).toContain('  Balance left $15.00');
    expect(t).toContain('  Credit left $0.00');
    expect(t).not.toContain(CODE);
    const off = { ...DEFAULT_RECEIPT_TEMPLATE, blocks: DEFAULT_RECEIPT_TEMPLATE.blocks.map((b) => (b.type === 'tenders' ? { ...b, showBalanceLeft: false } : b)) };
    expect(receiptToText(buildReceipt(sale, store, { template: off }), 42)).not.toContain('Balance left');
    const unknown = { ...sale, tenders: sale.tenders.map((x) => ({ ...x, balanceAfterCents: null })) };
    expect(receiptToText(buildReceipt(unknown, store, { template: DEFAULT_RECEIPT_TEMPLATE }), 42)).not.toContain('left');
  });
});

describe('placeholders are what the document has, never a name every object has (UN-882)', () => {
  // Staff type the designs: {{constructor}} or {{__proto__}} is an unknown name like any typo. It prints nothing, and a
  // line of nothing else is left out. Never "function Object() { [native code] }" or "[object Object]", and never a slip
  // or a receipt that doesn't print.
  const names = ['constructor', 'toString', '__proto__', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', 'toLocaleString'];
  const only = names.map((n) => `{{${n}}}`).join('');
  const odd = /native code|\[object|function/;
  const lines = (t: string) => t.split('\n').map((l) => l.trim());

  it('fills them with nothing', () => {
    expect(fillPlaceholders(`a${only}b`, {})).toBe('ab');
    expect(fillPlaceholders('{{ constructor }}{{cashier}}', { cashier: 'Casey' })).toBe('Casey');
  });

  it('a gift card slip and an order slip print, without those names or a line of only them', () => {
    const columns = [{ width: 0 }, { width: 0 }];
    const gift = GiftCardTemplateSchema.parse({
      blocks: [
        { type: 'text', text: `${only}\nCard {{toString}}{{card.number}}` },
        { type: 'table', columns, rows: [['Kind', '{{valueOf}}'], ['Card', '{{__proto__}}{{card.number}}']] },
      ],
    });
    const g = text(renderGiftCardSlip(gift, card(), store));
    expect(g).not.toMatch(odd);
    expect(lines(g)).toEqual(['Card ****1234', expect.stringMatching(/^Card\s+\*{4}1234$/)]);
    const slip = OrderTemplateSchema.parse({ blocks: [{ type: 'text', text: `${only}\nOrder {{__proto__}}{{order.number}}` }, { type: 'table', columns, rows: [['Kind', '{{constructor}}']] }] });
    expect(lines(receiptToText(renderOrderSlip(slip, order(), store), 42))).toEqual(['Order L1001']);
  });

  it("a receipt's text, its table cells and its coupon block print, without those names or a line of only them", () => {
    const sale = SaleRecordSchema.parse({
      id: '00000000-0000-4000-8000-000000000010',
      kind: 'sale',
      registerId: 'r1',
      receiptNumber: 'R1-000051',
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
    const template = ReceiptTemplateSchema.parse({
      blocks: [
        { type: 'text', text: `Thanks{{constructor}}{{__proto__}}!` },
        { type: 'text', text: only },
        { type: 'table', columns: [{ width: 0 }, { width: 0 }], rows: [['Kind', '{{toString}}']] },
        ...DEFAULT_RECEIPT_TEMPLATE.blocks,
        { type: 'coupon', promotionId: 'p-next', text: `${only}\n{{valueOf}}Back for {{coupon.offer}}` },
      ],
    });
    const coupons = [{ promotionId: 'p-next', code: 'K7QXM3PA', expiresOn: null, offer: '10% off your next visit' }];
    const r = receiptToText(buildReceipt(sale, store, { template, coupons }), 42);
    expect(r).not.toMatch(odd);
    const at = lines(r);
    expect(at.slice(0, 2)).toEqual(['Thanks!', 'Kind']);
    expect(at).toContain('Back for 10% off your next visit');
    expect(at[at.indexOf('Back for 10% off your next visit') + 1]).toBe('K7QX-M3PA');
  });
});
