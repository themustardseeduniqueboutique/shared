import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { priceCart } from '../src/pricing.js';
import { SaleRecordSchema, type SaleRecord } from '../src/schemas.js';
import {
  DEFAULT_RECEIPT_TEMPLATE,
  ReceiptTemplateSchema,
  buildReceipt,
  fillPlaceholders,
  layoutTable,
  receiptToText,
  renderReceipt,
  wrap,
  type ReceiptTemplate,
} from '../src/receipt.js';
import { CODE128_PATTERNS, code128Modules, code128Values } from '../src/code128.js';
import { receiptToHtml } from '../src/receipt-html.js';

const store = { name: 'The Mustard Seed', addressLines: ['123 Main St', 'Tahlequah, OK'], phone: '918-555-0100', footerLines: ['Thank you!'] };

function sale(kind: 'sale' | 'return' = 'sale'): SaleRecord {
  const p = priceCart(
    [{ lineId: 'l1', variantId: 'v1', quantity: 2, unitPriceCents: 2400, taxClassId: 'g', discount: { kind: 'percent', basisPoints: 2500 } }],
    [{ id: 't', name: 'State', ratePpm: 45000, taxClassIds: ['g'] }],
  );
  const total = p.totals.totalCents;
  return SaleRecordSchema.parse({
    id: '6f1d2b1e-6a59-4d55-9a49-6a2a2a1d9b11',
    kind,
    registerId: 'r',
    receiptNumber: 'R1-000042',
    staffUserId: 'u',
    originalSaleId: kind === 'return' ? '6f1d2b1e-6a59-4d55-9a49-6a2a2a1d9b12' : null,
    completedAt: '2026-11-30T20:15:00.000Z',
    lines: p.lines.map((l) => ({ ...l, sku: 'LD-S', description: 'Linen Dress (S)', originalLineId: kind === 'return' ? 'x' : null })),
    taxes: p.taxes,
    ...p.totals,
    tenders: [{ id: 't1', type: 'cash', amountCents: kind === 'return' ? -total : total }],
    changeDueCents: 0,
    note: kind === 'return' ? 'Reason: Wrong size' : null,
  });
}

describe('default receipt', () => {
  it('prints the store, items, totals and the discount total', () => {
    const text = receiptToText(buildReceipt(sale(), store, { staffName: 'Casey' }));
    expect(text).toContain('The Mustard Seed');
    expect(text).toContain('Tahlequah, OK');
    expect(text).toMatch(/Receipt R1-000042\s+11\/30\/26 2:15 PM/);
    expect(text).toContain('Client Advisor: Casey');
    expect(text).toMatch(/2 @ \$24\.00/);
    expect(text).toMatch(/Total discounts\s+\$12\.00/);
    expect(text).toContain('||| R1-000042 |||'); // barcode on originals
  });

  it('marks reprints and returns and skips the barcode on reprints', () => {
    const reprint = receiptToText(buildReceipt(sale(), store, { reprint: true }));
    expect(reprint).toContain('*** REPRINT ***');
    expect(reprint).not.toContain('|||');
    const ret = receiptToText(buildReceipt(sale('return'), store));
    expect(ret).toContain('RETURN');
    expect(ret).toMatch(/REFUND TOTAL\s+-\$37\.62/);
    expect(ret).toMatch(/Discounts reversed\s+\$12\.00/);
  });
});

describe('QC Q184: the practice card terminal', () => {
  const card = (providerId: string, processorRef: string, amountCents: number) => ({ id: 'c1', type: 'card' as const, amountCents, providerId, processorRef, authCode: '100001', cardBrand: 'Visa', last4: '4242', accountId: null, originalProcessorRef: null });
  it('says under its payment that no card was charged (or refunded); a real terminal says nothing more', () => {
    const s = sale();
    const practice = receiptToText(buildReceipt({ ...s, tenders: [card('mock', 'MOCK-1', s.totalCents)] }, store));
    expect(practice).toMatch(/Visa \*\*\*\*4242 +\$\d+\.\d\d\n  Auth 100001\n  Practice card: nothing charged\n/);
    const r = sale('return');
    expect(receiptToText(buildReceipt({ ...r, tenders: [card('mock', 'MOCK-2', -r.totalCents)] }, store))).toContain('  Practice card: nothing refunded');
    // Its reference alone marks it too (a record from before the provider was kept).
    expect(receiptToText(buildReceipt({ ...s, tenders: [card('', 'mock-3', s.totalCents)] }, store))).toContain('Practice card: nothing charged');
    const real = receiptToText(buildReceipt({ ...s, tenders: [card('tsys', '000123456789', s.totalCents)] }, store));
    expect(real).toContain('Visa ****4242');
    expect(real).not.toContain('Practice card');
  });
});

describe('custom templates', () => {
  it('requires the "Total discounts" block', () => {
    expect(() => ReceiptTemplateSchema.parse({ blocks: [{ type: 'items' }] })).toThrow(/Total discounts/);
    expect(() => ReceiptTemplateSchema.parse({ blocks: [{ type: 'discountTotal', showOn: 'returns' }] })).toThrow();
  });

  it('renders text with placeholders, tables, QR codes, images and conditions', () => {
    const t: ReceiptTemplate = ReceiptTemplateSchema.parse({
      blocks: [
        { type: 'image', image: { width: 16, height: 2, data: Buffer.from([0xff, 0x00, 0x0f, 0xf0]).toString('base64') } },
        { type: 'text', text: 'Hi from {{store.name}}!\nItems: {{items.count}}  {{nonsense}}', align: 'center' },
        { type: 'table', headerRow: true, columns: [{ width: 0 }, { width: 8, align: 'right' }], rows: [['Policy', 'Days'], ['Returns', '30'], ['Exchanges', '60']] },
        { type: 'qr', value: 'https://shopthemustardseed.com/r/{{receipt.number}}' },
        { type: 'text', text: 'Thanks for your return', showOn: 'returns' },
        { type: 'discountTotal', label: 'You saved' },
      ],
    });
    const lines = renderReceipt(t, sale(), store, { width: 32 });
    expect(lines[0]).toMatchObject({ kind: 'image' });
    expect(lines[1]).toMatchObject({ kind: 'text', text: 'Hi from The Mustard Seed!', align: 'center' });
    expect(lines[2]).toMatchObject({ text: 'Items: 2' }); // unknown placeholder becomes empty
    expect(lines[3]).toMatchObject({ text: 'Policy                      Days', bold: true });
    expect(lines.find((l) => l.kind === 'qr')).toMatchObject({ value: 'https://shopthemustardseed.com/r/R1-000042' });
    expect(receiptToText(lines, 32)).toMatch(/You saved\s+\$12\.00/);
    expect(receiptToText(lines, 32)).not.toContain('Thanks for your return');
  });

  it('shows the discount total only when a discount was given', () => {
    const noDiscount = { ...sale(), discountTotalCents: 0, lines: sale().lines.map((l) => ({ ...l, lineDiscountCents: 0, cartDiscountCents: 0 })) };
    expect(receiptToText(buildReceipt(noDiscount, store))).not.toContain('Total discounts');
    const always = ReceiptTemplateSchema.parse({ blocks: [{ type: 'discountTotal', hideWhenZero: false }] });
    expect(receiptToText(renderReceipt(always, noDiscount, store))).toMatch(/Total discounts\s+\$0\.00/);
  });

  it('hides text blocks whose placeholders are all empty', () => {
    const lines = buildReceipt(sale(), { name: 'S', addressLines: [] });
    expect(lines.filter((l) => l.kind === 'text' && l.text === '')).toHaveLength(0);
  });
});

describe('X-50 (QC Q151): a sale someone else started', () => {
  const texts = (lines: ReturnType<typeof buildReceipt>) => lines.flatMap((l) => (l.kind === 'text' ? [l.text] : []));

  it('prints "Started by" under the cashier, on the receipt, its reprint and a gift receipt', () => {
    for (const opts of [{}, { reprint: true }, { gift: true }]) {
      const t = texts(buildReceipt(sale(), store, { staffName: 'Casey', startedByName: 'Robin', ...opts }));
      const at = t.indexOf('Client Advisor: Casey');
      expect(at).toBeGreaterThan(-1);
      expect(t[at + 1]).toBe('Started by: Robin');
      expect(t.filter((x) => x.startsWith('Started by'))).toHaveLength(1);
    }
    // The same on the return of such a sale, and in the HTML preview.
    expect(receiptToText(buildReceipt(sale('return'), store, { staffName: 'Casey', startedByName: 'Robin' }))).toMatch(/Client Advisor: Casey\nStarted by: Robin\n/);
    expect(receiptToHtml(buildReceipt(sale(), store, { staffName: 'Casey', startedByName: 'Robin' }))).toContain('Started by: Robin');
  });

  it('prints nothing more when one person rang the whole sale', () => {
    for (const startedByName of [undefined, '', '   ']) {
      const t = texts(buildReceipt(sale(), store, { staffName: 'Casey', startedByName }));
      expect(t).toContain('Client Advisor: Casey');
      expect(t.some((x) => /started/i.test(x))).toBe(false);
    }
  });

  it("follows the store's design: once, under the first block naming the cashier, a table too, and not at all without one", () => {
    const design = (blocks: unknown[]) => ReceiptTemplateSchema.parse({ blocks: [...blocks, { type: 'discountTotal' }] });
    const opts = { staffName: 'Casey', startedByName: '  Robin  ', width: 32 };
    // A text block: same alignment, boldness and size as the cashier's line, and only once.
    const two = renderReceipt(
      design([
        { type: 'text', text: 'Thanks!' },
        { type: 'text', text: 'Served by {{ cashier }}', align: 'center', bold: true },
        { type: 'text', text: 'Ask {{cashier}} about our sale' },
      ]),
      sale(),
      store,
      opts,
    );
    const at = two.findIndex((l) => l.kind === 'text' && l.text === 'Served by Casey');
    expect(two[at + 1]).toEqual({ kind: 'text', text: 'Started by: Robin', align: 'center', bold: true, size: 'normal' });
    expect(texts(two).filter((x) => x.startsWith('Started by'))).toHaveLength(1);
    // A table naming the cashier: under the table.
    const table = renderReceipt(
      design([
        { type: 'table', columns: [{ width: 0 }, { width: 0 }], rows: [['Cashier', '{{cashier}}'], ['Receipt', '{{receipt.number}}']] },
        { type: 'text', text: 'Thank you' },
      ]),
      sale(),
      store,
      opts,
    );
    const tt = texts(table);
    expect(tt.indexOf('Started by: Robin')).toBe(tt.findIndex((x) => x.startsWith('Receipt')) + 1);
    // A design that never names the cashier prints neither.
    expect(texts(renderReceipt(design([{ type: 'text', text: 'Thanks!' }]), sale(), store, opts)).some((x) => /Started by|Casey/.test(x))).toBe(false);
    // A long name wraps at the paper width.
    const long = texts(renderReceipt(design([{ type: 'text', text: 'Client Advisor: {{cashier}}' }]), sale(), store, { ...opts, startedByName: 'Robin Alexandria Montgomery-Whitfield' }));
    const c = long.indexOf('Client Advisor: Casey');
    expect(long.slice(c + 1, c + 3)).toEqual(['Started by: Robin Alexandria', 'Montgomery-Whitfield']);
  });
});

describe('a long item name', () => {
  const LONG = 'Wildflower Embroidered Linen Blend Maxi Dress with Pockets (Dusty Rose / 2XL)';
  const named = (description: string, quantity = 1): SaleRecord => {
    const s = sale();
    return { ...s, lines: s.lines.map((l) => ({ ...l, description, quantity })) };
  };
  const itemsOnly: ReceiptTemplate = { version: 1, blocks: [{ type: 'items', showQuantityLine: true, showLineDiscounts: true, showSku: true }, { type: 'discountTotal', label: 'Total discounts', returnLabel: 'Discounts taken back', hideWhenZero: false, bold: false }] } as unknown as ReceiptTemplate;
  const linesAt = (s: SaleRecord, width: number, opts = {}) => renderReceipt(itemsOnly, s, store, { width, ...opts }).map((l) => (l.kind === 'text' ? l.text : ''));

  it('goes on under the first line, so its size prints; the amount stays at the right of the first', () => {
    expect(linesAt(named(LONG), 42).slice(0, 3)).toEqual([
      'Wildflower Embroidered Linen Blend  $48.00',
      '  Maxi Dress with Pockets (Dusty Rose /',
      '  2XL)',
    ]);
    expect(linesAt(named(LONG), 32).slice(0, 4)).toEqual(['Wildflower Embroidered    $48.00', '  Linen Blend Maxi Dress with', '  Pockets (Dusty Rose / 2XL)', '  Discount               -$12.00']);
    // One that needs exactly one more.
    expect(linesAt(named('Embroidered Linen Blend Maxi Dress (2XL)'), 42).slice(0, 2)).toEqual(['Embroidered Linen Blend Maxi Dress  $48.00', '  (2XL)']);
  });

  it.each([32, 42, 48, 56])('at %i columns nothing is wider than the paper and no word is lost', (width) => {
    for (const name of [LONG, 'Linen Dress (S)', 'X'.repeat(90), 'Tee '.repeat(20).trim(), `${'A'.repeat(width - 7)}`]) {
      const lines = linesAt(named(name), width);
      for (const l of lines) expect(l.length, l).toBeLessThanOrEqual(width);
      const item = lines.slice(0, lines.indexOf('  LD-S'));
      expect(item[0]).toMatch(/\$48\.00$/);
      expect(item.map((l) => l.replace(/ +\$48\.00$/, '').trim()).join('').replace(/-\$.*|\s|Discount/g, '')).toBe(name.replace(/\s/g, ''));
    }
  });

  it('a name that fits is one line, as before', () => {
    expect(linesAt(named('Linen Dress (S)'), 42)[0]).toBe('Linen Dress (S)                     $48.00');
    expect(linesAt(named('Linen Dress (S)'), 42)[1]).toMatch(/Discount/);
  });

  it('a return, an exchange and a gift receipt go on the same way', () => {
    const back = { ...sale('return'), lines: sale('return').lines.map((l) => ({ ...l, description: LONG })) };
    expect(linesAt(back, 32).slice(0, 3)).toEqual(['Wildflower Embroidered   -$48.00', '  Linen Blend Maxi Dress with', '  Pockets (Dusty Rose / 2XL)']);
    expect(linesAt(named(LONG, 2), 32, { gift: true }).slice(1, 5)).toEqual(['2 x Wildflower Embroidered Linen', '  Blend Maxi Dress with Pockets', '  (Dusty Rose / 2XL)', '  LD-S']);
  });

  it('the printer, the browser and an emailed receipt get the same lines', () => {
    const lines = renderReceipt(itemsOnly, named(LONG), store, { width: 32 });
    const text = receiptToText(lines, 32).split('\n').map((l) => l.trimEnd());
    const html = [...receiptToHtml(lines, 32).matchAll(/<div class="r-line"[^>]*>([^<]*)<\/div>/g)].map((m) => m[1]!.replace(/&#x27;|&#39;/g, "'").trimEnd());
    for (const l of lines) if (l.kind === 'text') {
      expect(text).toContain(l.text.trimEnd());
      expect(html).toContain(l.text.trimEnd());
    }
  });
});

describe('layout helpers', () => {
  it('wraps long lines at word boundaries', () => {
    expect(wrap('Returns accepted within thirty days with receipt', 20)).toEqual(['Returns accepted', 'within thirty days', 'with receipt']);
    expect(wrap('x'.repeat(25), 10)).toEqual(['xxxxxxxxxx', 'xxxxxxxxxx', 'xxxxx']);
  });
  it('lays out table columns to the paper width', () => {
    expect(layoutTable([['a', 'b', 'c']], [{ width: 0, align: 'left' }, { width: 5, align: 'center' }, { width: 0, align: 'right' }], 21)).toEqual(['a         b         c']);
  });
  it('fills placeholders', () => {
    expect(fillPlaceholders('{{ a }}-{{b}}', { a: '1' })).toBe('1-');
  });
});

describe('Code 128', () => {
  const ref = JSON.parse(readFileSync(new URL('./fixtures/code128-reference.json', import.meta.url), 'utf8')) as { codes: string[]; sample: { text: string; bits: string } };
  const toBits = (widths: string) => [...widths].map((w, i) => (i % 2 === 0 ? '1' : '0').repeat(Number(w))).join('');

  it('matches an independent Code 128 table (python-barcode)', () => {
    const mine = CODE128_PATTERNS.map(toBits);
    expect(mine.slice(0, 106)).toEqual(ref.codes.slice(0, 106));
    // python-barcode keeps the final 2-module termination bar separate from STOP.
    expect(mine[106]).toBe(`${ref.codes[106]}11`);
  });

  it('adds start B, a mod-103 checksum and stop', () => {
    const v = code128Values('AB');
    expect(v[0]).toBe(104);
    expect(v.slice(1, 3)).toEqual([33, 34]);
    expect(v[3]).toBe((104 + 33 * 1 + 34 * 2) % 103);
    expect(v.at(-1)).toBe(106);
    expect(code128Modules('AB').reduce((a, b) => a + b, 0)).toBe(11 * 4 + 13);
  });
});

describe('HTML preview', () => {
  it('renders text, barcode, QR and image', () => {
    const t = ReceiptTemplateSchema.parse({
      blocks: [
        { type: 'image', image: { width: 8, height: 1, data: Buffer.from([0xaa]).toString('base64') } },
        { type: 'text', text: '<b>{{store.name}}</b>' },
        { type: 'qr', value: 'hello' },
        { type: 'discountTotal' },
        { type: 'barcode' },
      ],
    });
    const html = receiptToHtml(renderReceipt(t, sale(), store));
    expect(html).toContain('&lt;b&gt;The Mustard Seed&lt;/b&gt;'); // escaped
    expect(html.match(/<svg/g)?.length).toBeGreaterThanOrEqual(2); // barcode + QR
    expect(html).toContain('data:image/svg+xml');
  });

  it('the default template is valid', () => {
    expect(DEFAULT_RECEIPT_TEMPLATE.blocks.length).toBeGreaterThan(5);
  });
});

describe('gift receipts', () => {
  it('lists the items without any price, keeps the barcode for returns', async () => {
    const { buildReceipt: build, receiptToText: toText } = await import('../src/receipt.js');
    const { priceCart } = await import('../src/pricing.js');
    const { SaleRecordSchema } = await import('../src/schemas.js');
    const priced = priceCart(
      [
        { lineId: 'l1', variantId: 'v1', quantity: 2, unitPriceCents: 2400, taxClassId: 'general' },
        { lineId: 'l2', variantId: 'v2', quantity: 1, unitPriceCents: 5800, taxClassId: 'general', discount: { kind: 'percent', basisPoints: 1000 } },
      ],
      [{ id: 'state', name: 'Sales tax', ratePpm: 95_000, taxClassIds: ['general'] }],
    );
    const sale = SaleRecordSchema.parse({
      id: '9f1d2b1e-6a59-4d55-9a49-6a2a2a1d9b11',
      kind: 'sale',
      registerId: 'reg-1',
      receiptNumber: 'R1-000777',
      staffUserId: 'u1',
      completedAt: '2026-11-29T18:30:00.000Z',
      lines: priced.lines.map((l) => ({ ...l, sku: `SKU-${l.variantId}`, description: l.variantId === 'v1' ? 'Silk scarf' : 'Linen dress' })),
      taxes: priced.taxes,
      ...priced.totals,
      tenders: [{ id: 't1', type: 'cash', amountCents: priced.totals.totalCents }],
      changeDueCents: 0,
    });
    const lines = build(sale, { name: 'The Mustard Seed', addressLines: ['Tahlequah, OK'] }, { width: 42, gift: true });
    const text = toText(lines, 42);
    expect(text).toContain('GIFT RECEIPT');
    expect(text).toContain('2 x Silk scarf');
    expect(text).toContain('Linen dress');
    expect(text).not.toMatch(/\$|TOTAL|Subtotal|^Cash\s|discount/im);
    expect(text).not.toMatch(/-{10}\n\s*\n?-{10}/); // no empty section where the totals were
    expect(lines.some((l) => l.kind === 'barcode')).toBe(true);
    // Sold as final sale: said under the item, on the receipt and on the gift receipt, within the slip's width; never on a returned line.
    const final = { ...sale, lines: sale.lines.map((l) => (l.lineId === 'l1' ? { ...l, finalSale: true } : { ...l, finalSale: false })) };
    for (const gift of [false, true]) {
      const printed = toText(build(final, { name: 'The Mustard Seed', addressLines: [] }, { width: 32, gift }), 32).split('\n');
      expect(printed.filter((x) => x === '  Final sale')).toHaveLength(1);
      expect(printed.indexOf('  Final sale')).toBeLessThan(printed.findIndex((x) => x.startsWith('Linen dress')));
      expect(Math.max(...printed.map((x) => x.length))).toBeLessThanOrEqual(32);
      expect(text).not.toContain('Final sale');
    }
    const back = { ...final, kind: 'return' as const, lines: final.lines.map((l) => ({ ...l, returned: true })) };
    expect(toText(build(back, { name: 'The Mustard Seed', addressLines: [] }, { width: 32 }), 32)).not.toContain('Final sale');
    // The normal receipt still has its prices.
    expect(toText(build(sale, { name: 'The Mustard Seed', addressLines: [] }, { width: 42 }), 42)).toMatch(/\$/);
  });
});

describe('CS-9: the last day items can come back', () => {
  const print = (s: SaleRecord, opts: object = {}) => receiptToText(buildReceipt(s, store, { returnBy: '2027-01-29', ...opts }), 42);
  const line = 'Return by Fri, Jan 29, 2027';

  it('is on a sale and its gift receipt, over the barcode, on a reprint too; never twice', () => {
    for (const opts of [{}, { gift: true }]) {
      const lines = buildReceipt(sale(), store, { returnBy: '2027-01-29', ...opts });
      const at = lines.findIndex((l) => l.kind === 'text' && l.text === line);
      expect(lines[at + 1]).toMatchObject({ kind: 'barcode' });
    }
    expect(print(sale(), { reprint: true }).split(line)).toHaveLength(2);
  });

  it('a design can say where, and one with no barcode has it at the end', () => {
    const own = ReceiptTemplateSchema.parse({ blocks: [{ type: 'text', text: 'Items: {{ returnBy }}.' }, { type: 'items' }, { type: 'discountTotal' }, { type: 'barcode' }] });
    const text = print(sale(), { template: own });
    expect(text).toContain(`Items: ${line}.`);
    expect(text.split('Return by')).toHaveLength(2);
    expect(print(sale(), { template: ReceiptTemplateSchema.parse({ blocks: [{ type: 'discountTotal' }, { type: 'items' }] }) }).trimEnd().endsWith(line)).toBe(true);
  });

  it('is not there when nothing can come back: a return, a void, final sale, a gift card, a payment on an order, no limit', () => {
    const only = (over: object): SaleRecord => ({ ...sale(), lines: sale().lines.map((l) => ({ ...l, ...over })) });
    const none = [print(sale('return')), print(sale(), { voided: { receiptNumber: 'R1-000043' } }), print(only({ finalSale: true })), print(only({ variantId: 'giftcard', giftCardCode: '6006491234567890' })), print(only({ variantId: 'order-payment', orderId: 'o1' })), print(sale(), { returnBy: null })];
    for (const text of none) expect(text).not.toContain('Return by');
  });
});
