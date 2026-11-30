import { describe, expect, it } from 'vitest';
import { priceCart } from '../src/pricing.js';
import { SaleRecordSchema, type SaleRecord } from '../src/schemas.js';
import { verifySaleRecord } from '../src/verify.js';
import { buildReceipt, receiptToText } from '../src/receipt.js';
import {
  GIFT_CARD_VARIANT_ID,
  generateGiftCardCode,
  isLuhnValid,
  isValidGiftCardCode,
  isValidNewGiftCardCode,
  luhnCheckDigit,
  maskGiftCardCode,
  normalizeGiftCardCode,
} from '../src/giftcards.js';
import { ORDER_PAYMENT_VARIANT_ID, availableDeposit, isOverdue, orderBalance, orderStatusLabel, suggestedDeposit } from '../src/orders.js';

const CODE = '6006491234567890128';

function record(lines: Parameters<typeof priceCart>[0], tenders: Partial<SaleRecord['tenders'][number]>[], extra: Record<string, unknown>[] = []): SaleRecord {
  const priced = priceCart(lines, []);
  return SaleRecordSchema.parse({
    id: '6f1d2b1e-6a59-4d55-9a49-6a2a2a1d9b11',
    kind: 'sale',
    registerId: 'reg-1',
    receiptNumber: 'R1-000001',
    staffUserId: 'u1',
    completedAt: '2026-11-30T18:30:00.000Z',
    lines: priced.lines.map((l, i) => ({ ...l, sku: 'X', description: 'Line', ...(extra[i] ?? {}) })),
    taxes: priced.taxes,
    ...priced.totals,
    tenders: tenders.map((t, i) => ({ id: `t${i}`, type: 'cash', amountCents: priced.totals.totalCents, ...t })),
    changeDueCents: 0,
  });
}

describe('gift card codes', () => {
  it('normalizes typed and scanned codes', () => {
    expect(normalizeGiftCardCode(' 6006-4912 3456 ab ')).toBe('600649123456AB');
    expect(isValidGiftCardCode('ABC123')).toBe(true);
    expect(isValidGiftCardCode('AB12')).toBe(false);
    expect(isValidGiftCardCode('ABC 123')).toBe(false);
  });

  it('requires 16+ characters for a new card (unguessable), accepts short imported codes', () => {
    expect(isValidNewGiftCardCode('1234567890')).toBe(false);
    expect(isValidNewGiftCardCode('1234567890123456')).toBe(true);
  });

  it('generates 19-digit codes with a valid Luhn check digit and no visible pattern', () => {
    const codes = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const c = generateGiftCardCode();
      expect(c).toMatch(/^[1-9]\d{18}$/);
      expect(isLuhnValid(c)).toBe(true);
      expect(isValidNewGiftCardCode(c)).toBe(true);
      codes.add(c);
    }
    expect(codes.size).toBe(500);
  });

  it('Luhn catches a mistyped digit', () => {
    expect(luhnCheckDigit('7992739871')).toBe('3'); // textbook example
    expect(isLuhnValid('79927398713')).toBe(true);
    expect(isLuhnValid('79927398723')).toBe(false);
  });

  it('masks codes for receipts', () => {
    expect(maskGiftCardCode(CODE)).toBe('****0128');
  });
});

describe('gift card lines and tenders in sale records', () => {
  const gcLine = { lineId: 'g1', variantId: GIFT_CARD_VARIANT_ID, quantity: 1, unitPriceCents: 5000, taxClassId: null };

  it('a gift card sale passes verification', () => {
    expect(verifySaleRecord(record([gcLine], [{}], [{ giftCardCode: CODE }]))).toEqual([]);
  });

  it('needs a code, quantity 1, no tax, no discount', () => {
    expect(verifySaleRecord(record([gcLine], [{}]))).toContain('line g1: gift card line needs a valid giftCardCode');
    expect(verifySaleRecord(record([{ ...gcLine, quantity: 2 }], [{}], [{ giftCardCode: CODE }]))).toContain('line g1: gift card line quantity must be 1');
    expect(verifySaleRecord(record([{ ...gcLine, discount: { kind: 'percent', basisPoints: 1000 } }], [{}], [{ giftCardCode: CODE }]))).toContain(
      'line g1: gift cards cannot be discounted',
    );
    expect(verifySaleRecord(record([{ ...gcLine, taxClassId: 'general' }], [{}], [{ giftCardCode: CODE }]))).toContain('line g1: gift cards are not taxable');
  });

  it('a code on a normal product line is rejected', () => {
    const problems = verifySaleRecord(record([{ lineId: 'l1', variantId: 'v1', quantity: 1, unitPriceCents: 1000, taxClassId: null }], [{}], [{ giftCardCode: CODE }]));
    expect(problems).toContain('line l1: gift card line must use variant "giftcard"');
  });

  it('sold gift cards cannot be returned for money', () => {
    const r = record([gcLine], [{}], [{ giftCardCode: CODE, returned: true, originalLineId: 'x' }]);
    expect(verifySaleRecord(r).some((p) => p.includes('gift cards cannot be returned'))).toBe(true);
  });

  it('a gift card tender must carry the card code', () => {
    const line = { lineId: 'l1', variantId: 'v1', quantity: 1, unitPriceCents: 1000, taxClassId: null };
    expect(verifySaleRecord(record([line], [{ type: 'gift_card', accountId: CODE }]))).toEqual([]);
    expect(verifySaleRecord(record([line], [{ type: 'gift_card' }]))).toContain('tender t0: gift card tender needs the card code in accountId');
  });

  it('prints the gift card tender masked', () => {
    const line = { lineId: 'l1', variantId: 'v1', quantity: 1, unitPriceCents: 1000, taxClassId: null };
    const text = receiptToText(buildReceipt(record([line], [{ type: 'gift_card', accountId: CODE }]), { name: 'S', addressLines: [] }));
    expect(text).toContain('Gift card ****0128');
    expect(text).not.toContain(CODE);
  });
});

describe('orders (layaway / special orders)', () => {
  const dep = { lineId: 'd1', variantId: ORDER_PAYMENT_VARIANT_ID, quantity: 1, unitPriceCents: 2000, taxClassId: null };

  it('a deposit transaction passes verification and needs an orderId', () => {
    expect(verifySaleRecord(record([dep], [{}], [{ orderId: 'o1' }]))).toEqual([]);
    expect(verifySaleRecord(record([dep], [{}]))).toContain('line d1: deposit line needs an orderId');
    expect(verifySaleRecord(record([{ ...dep, taxClassId: 'general' }], [{}], [{ orderId: 'o1' }]))).toContain('line d1: deposits are not taxable');
  });

  it('a deposit tender pays only for its own order items', () => {
    const item = { lineId: 'i1', variantId: 'v1', quantity: 1, unitPriceCents: 3000, taxClassId: null };
    const ok = record([item], [{ type: 'deposit', accountId: 'o1', amountCents: 1000 }, { amountCents: 2000 }], [{ orderId: 'o1' }]);
    expect(verifySaleRecord(ok)).toEqual([]);
    const wrong = record([item], [{ type: 'deposit', accountId: 'o2', amountCents: 1000 }, { amountCents: 2000 }], [{ orderId: 'o1' }]);
    expect(verifySaleRecord(wrong)).toContain('tender t0: a deposit can only pay for that order\'s items');
    const missing = record([item], [{ type: 'deposit', amountCents: 3000 }], [{ orderId: 'o1' }]);
    expect(verifySaleRecord(missing)).toContain('tender t0: deposit tender needs the order id in accountId');
  });

  it('money math', () => {
    const o = { totalCents: 10_000, paidCents: 3_000, appliedCents: 0, feeCents: 0 };
    expect(orderBalance(o)).toBe(7_000);
    expect(availableDeposit(o)).toBe(3_000);
    expect(availableDeposit({ ...o, feeCents: 500 })).toBe(2_500);
    expect(orderBalance({ ...o, paidCents: 12_000 })).toBe(0);
    expect(suggestedDeposit(10_799)).toBe(2_200); // 20% = 21.60 → rounded up to $22
    expect(suggestedDeposit(500)).toBe(100); // 20% of $5 = $1.00
    expect(suggestedDeposit(0)).toBe(0);
  });

  it('overdue and labels', () => {
    expect(isOverdue({ status: 'open', dueDate: '2026-11-01' }, '2026-11-30')).toBe(true);
    expect(isOverdue({ status: 'picked_up', dueDate: '2026-11-01' }, '2026-11-30')).toBe(false);
    expect(isOverdue({ status: 'open', dueDate: null }, '2026-11-30')).toBe(false);
    expect(orderStatusLabel('special_order', 'ready')).toBe('Arrived');
    expect(orderStatusLabel('layaway', 'ready')).toBe('Paid in full');
  });
});
