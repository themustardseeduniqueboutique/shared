import { describe, expect, it } from 'vitest';
import {
  COUPON_CODE_ALPHABET,
  CouponCheckRequestSchema,
  CouponIssueRequestSchema,
  SaleRecordSchema,
  couponCodeFromBytes,
  formatCouponCode,
  normalizeCouponCode,
} from '../src/index.js';

describe('single-use coupon codes (PRO-07)', () => {
  it('uses an alphabet without look-alikes (no 0/O, 1/I)', () => {
    expect(COUPON_CODE_ALPHABET).toHaveLength(32);
    for (const c of '01OI') expect(COUPON_CODE_ALPHABET).not.toContain(c);
  });
  it('reads a code without regard to case, spaces or dashes; refuses anything else', () => {
    expect(normalizeCouponCode('abcd-efgh')).toBe('ABCDEFGH');
    expect(normalizeCouponCode(' K7QX M3PA ')).toBe('K7QXM3PA');
    expect(['', 'ABCDEFG', 'ABCDEFGHJ', 'ABCD-EFG0', 'ABCDEFGI', 'ABCD_EFGH', null, undefined].map(normalizeCouponCode)).toEqual([null, null, null, null, null, null, null, null]);
  });
  it('prints as ABCD-EFGH', () => {
    expect(formatCouponCode('K7QXM3PA')).toBe('K7QX-M3PA');
  });
  it('makes codes from random bytes, every character equally likely', () => {
    expect(couponCodeFromBytes(new Uint8Array([0, 1, 31, 32, 63, 255, 128, 129]))).toBe('AB9A99AB');
    const counts = new Map<string, number>();
    for (let b = 0; b < 256; b++) {
      const c = couponCodeFromBytes(new Uint8Array(8).fill(b))[0]!;
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    expect([...counts.values()].every((n) => n === 8)).toBe(true);
    expect(() => couponCodeFromBytes(new Uint8Array(7))).toThrow();
  });
  it('issue and check requests; a sale record may carry the codes it used (optional)', () => {
    expect(CouponIssueRequestSchema.parse({})).toEqual({ count: 1, customerId: null, expiresOn: null, email: false });
    expect(CouponIssueRequestSchema.safeParse({ count: 501 }).success).toBe(false);
    expect(CouponCheckRequestSchema.safeParse({ code: 'ABCD-EFGH', saleId: 'not-a-uuid' }).success).toBe(false);
    const base = {
      id: '11111111-1111-4111-8111-111111111111',
      kind: 'sale',
      registerId: 'r1',
      receiptNumber: 'R1-000001',
      staffUserId: 'u1',
      completedAt: '2026-11-30T12:00:00.000Z',
      lines: [{ lineId: 'l1', variantId: 'v1', sku: 'S', description: 'd', quantity: 1, unitPriceCents: 100, taxClassId: null, grossCents: 100, lineDiscountCents: 0, cartDiscountCents: 0, netCents: 100, taxCents: 0, totalCents: 100 }],
      taxes: [],
      subtotalCents: 100,
      discountTotalCents: 0,
      taxTotalCents: 0,
      totalCents: 100,
      tenders: [{ id: 't1', type: 'cash', amountCents: 100 }],
      changeDueCents: 0,
    };
    expect(SaleRecordSchema.parse(base).couponCodes).toBeUndefined();
    expect(SaleRecordSchema.parse({ ...base, couponCodes: ['ABCDEFGH'] }).couponCodes).toEqual(['ABCDEFGH']);
  });
});

describe('promotions used only with single-use codes', () => {
  it('only cashier promotions, and without a shared code', async () => {
    const { PromotionInputSchema } = await import('../src/index.js');
    const base = { name: 'Next visit 10%', kind: 'percent_off' as const, percentBasisPoints: 1000, appliesTo: 'everything' as const };
    expect(PromotionInputSchema.safeParse({ ...base, trigger: 'cashier', singleUseCodes: true }).success).toBe(true);
    const why = (p: object) => {
      const r = PromotionInputSchema.safeParse(p);
      return r.success ? [] : r.error.issues.map((i) => i.message);
    };
    expect(why({ ...base, singleUseCodes: true })).toEqual(['only promotions the cashier adds can use single-use codes']);
    expect(why({ ...base, trigger: 'cashier', singleUseCodes: true, code: 'SAVE10' })).toEqual(['a promotion used with single-use codes has no shared code']);
    expect(PromotionInputSchema.parse(base).singleUseCodes).toBeUndefined();
  });
});

describe('receipt coupon block: a bounce-back code for the next visit', async () => {
  const { DEFAULT_RECEIPT_TEMPLATE, ReceiptTemplateSchema, ReceiptBlockSchema, buildReceipt, receiptCouponBlocks, receiptToText, CouponReceiptRequestSchema } = await import('../src/index.js');
  const line = (over: object = {}) => ({ lineId: 'l1', variantId: 'v1', sku: 'S', description: 'Scarf', quantity: 1, unitPriceCents: 4000, taxClassId: null, grossCents: 4000, lineDiscountCents: 0, cartDiscountCents: 0, netCents: 4000, taxCents: 0, totalCents: 4000, ...over });
  const sale = SaleRecordSchema.parse({
    id: '11111111-1111-4111-8111-111111111112',
    kind: 'sale',
    registerId: 'r1',
    receiptNumber: 'R1-000002',
    staffUserId: 'u1',
    completedAt: '2026-11-30T18:00:00.000Z',
    lines: [line()],
    taxes: [],
    subtotalCents: 4000,
    discountTotalCents: 0,
    taxTotalCents: 0,
    totalCents: 4000,
    tenders: [{ id: 't1', type: 'cash', amountCents: 4000 }],
    changeDueCents: 0,
  });
  const block = ReceiptBlockSchema.parse({ type: 'coupon', promotionId: 'p-next' });
  const template = ReceiptTemplateSchema.parse({ blocks: [...DEFAULT_RECEIPT_TEMPLATE.blocks, block] });
  const coupon = { promotionId: 'p-next', code: 'K7QXM3PA', expiresOn: '2026-12-30', offer: '10% off your next visit' };
  const text = (opts: object = {}, s = sale, t = template) => receiptToText(buildReceipt(s, { name: 'The Mustard Seed', addressLines: [] }, { template: t, coupons: [coupon], ...opts }), 42);

  it('is off until the store adds it; its defaults: sales and exchanges, 30 days, every sale, with a barcode', () => {
    expect(DEFAULT_RECEIPT_TEMPLATE.blocks.some((b) => b.type === 'coupon')).toBe(false);
    expect(block).toMatchObject({ showOn: 'sales', validDays: 30, minTotalCents: 0, showBarcode: true, align: 'center' });
    // A block whose promotion isn't chosen yet is a valid design that prints nothing and asks for nothing.
    const unchosen = ReceiptBlockSchema.parse({ type: 'coupon' });
    expect(unchosen).toMatchObject({ promotionId: '' });
    const t = ReceiptTemplateSchema.parse({ blocks: [...DEFAULT_RECEIPT_TEMPLATE.blocks, unchosen] });
    expect(receiptCouponBlocks(t, sale)).toEqual([]);
    expect(receiptToText(buildReceipt(sale, { name: 'S', addressLines: [] }, { template: t, coupons: [{ ...coupon, promotionId: '' }] }), 42)).not.toContain('K7QX');
    expect(CouponReceiptRequestSchema.parse({ saleId: sale.id, promotionId: 'p-next' }).validDays).toBe(30);
  });

  it('prints the offer, the last day and the code (big, ABCD-EFGH), then a barcode of the code without text', () => {
    const out = text();
    expect(out).toContain('Thank you! Bring this code back for');
    expect(out).toContain('10% off your next visit');
    expect(out).toContain('Use by 12/30/26');
    expect(out).toContain('K7QX-M3PA');
    const lines = buildReceipt(sale, { name: 'S', addressLines: [] }, { template, coupons: [coupon] });
    const big = lines.findIndex((l) => l.kind === 'text' && l.text === 'K7QX-M3PA');
    expect(lines[big]).toMatchObject({ bold: true, size: 'large', align: 'center' });
    expect(lines[big + 1]).toEqual({ kind: 'barcode', value: 'K7QXM3PA', height: 60, showText: false, align: 'center' });
  });

  it('a code with no last day leaves the "Use by" line out; no barcode when switched off', () => {
    const out = text({ coupons: [{ ...coupon, expiresOn: null }] }, sale, ReceiptTemplateSchema.parse({ blocks: [...DEFAULT_RECEIPT_TEMPLATE.blocks, { ...block, showBarcode: false }] }));
    expect(out).not.toContain('Use by');
    expect(out).toContain('K7QX-M3PA');
    expect(buildReceipt(sale, { name: 'S', addressLines: [] }, { template: ReceiptTemplateSchema.parse({ blocks: [...DEFAULT_RECEIPT_TEMPLATE.blocks, { ...block, showBarcode: false }] }), coupons: [coupon] }).some((l) => l.kind === 'barcode' && l.value === 'K7QXM3PA')).toBe(false);
  });

  it('prints nothing without its code: offline at the sale, another promotion’s code, a code that isn’t one', () => {
    for (const coupons of [undefined, [], [{ ...coupon, promotionId: 'p-other' }], [{ ...coupon, code: 'NOT A CODE' }]]) {
      const out = text({ coupons });
      expect(out).not.toContain('Bring this code back');
      expect(out).not.toContain('K7QX');
    }
  });

  it('only on the first printing: never on reprints, gift receipts, voids or voided sales; nor on returns (unless the store chose so); below the minimum total no code is asked for', () => {
    expect(text({ gift: true })).not.toContain('K7QX');
    expect(text({ reprint: true })).not.toContain('K7QX');
    expect(receiptCouponBlocks(template, sale, { reprint: true })).toEqual([]);
    expect(text({ voided: { receiptNumber: 'R1-000003' } })).not.toContain('K7QX');
    const ret = SaleRecordSchema.parse({ ...sale, id: '11111111-1111-4111-8111-111111111113', kind: 'return', lines: [line({ originalSaleId: sale.id, originalLineId: 'l1' })] });
    expect(text({}, ret)).not.toContain('K7QX');
    expect(receiptCouponBlocks(template, ret)).toEqual([]);
    const always = ReceiptTemplateSchema.parse({ blocks: [...DEFAULT_RECEIPT_TEMPLATE.blocks, { ...block, showOn: 'always' }] });
    expect(receiptCouponBlocks(always, ret)).toHaveLength(1);
    expect(receiptCouponBlocks(template, sale)).toEqual([block]);
    expect(receiptCouponBlocks(template, sale, { gift: true })).toEqual([]);
    const min = ReceiptTemplateSchema.parse({ blocks: [...DEFAULT_RECEIPT_TEMPLATE.blocks, { ...block, minTotalCents: 5000 }] });
    expect(receiptCouponBlocks(min, sale)).toEqual([]);
    expect(text({}, sale, min)).not.toContain('K7QX');
    expect(receiptCouponBlocks(min, SaleRecordSchema.parse({ ...sale, totalCents: 5000 }))).toHaveLength(1);
  });

  it('an older register that can’t read the block leaves it out; the design stays valid ("Total discounts" is still there)', () => {
    const raw = JSON.parse(JSON.stringify(template)) as { blocks: { type: string }[] };
    const older = raw.blocks.filter((b) => b.type !== 'coupon');
    expect(ReceiptTemplateSchema.safeParse({ version: 1, blocks: older }).success).toBe(true);
  });
});
