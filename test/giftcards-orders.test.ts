import { describe, expect, it } from 'vitest';
import { priceCart } from '../src/pricing.js';
import { SaleRecordSchema, catalogSettings, type SaleRecord } from '../src/schemas.js';
import { verifySaleRecord } from '../src/verify.js';
import { buildReceipt, receiptToText } from '../src/receipt.js';
import {
  GIFT_CARD_STATUSES,
  GIFT_CARD_VARIANT_ID,
  GiftCardLookupResponseSchema,
  GiftCardUpdateSchema,
  WebGiftCardIssueResponseSchema,
  WebGiftCardRefundSchema,
  WebSavedGiftCardSchema,
  giftCardOnlineUse,
  generateGiftCardCode,
  isLuhnValid,
  isValidGiftCardCode,
  isValidNewGiftCardCode,
  luhnCheckDigit,
  maskGiftCardCode,
  normalizeGiftCardCode,
} from '../src/giftcards.js';
import {
  ORDER_ITEM_VARIANT_ID,
  ORDER_PAYMENT_VARIANT_ID,
  OrderCancelSchema,
  LatePaymentDecisionSchema,
  OrderDetailSchema,
  OrderFeeChangeSchema,
  OrderGiveSomeBackSchema,
  canGiveSomeBack,
  latePaymentRule,
  LatePickupDecisionSchema,
  dayAfter,
  layawayDateTooLate,
  layawayDepositTooSmall,
  wouldHavePaidOff,
  orderFeeChangeWords,
  availableDeposit,
  cancelKeepsPaid,
  isOverdue,
  orderBalance,
  orderNeedsCustomerRecord,
  orderStatusLabel,
  settledInErplyCents,
  suggestedDeposit,
  OrderItemSchema,
} from '../src/orders.js';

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
    expect(normalizeGiftCardCode('a.b/c_1:2;3')).toBe('ABC123');
    expect(isValidGiftCardCode('ABC123')).toBe(true);
    expect(isValidGiftCardCode('AB12')).toBe(false);
    expect(isValidGiftCardCode('ABC 123')).toBe(false);
  });

  it('accepts the long Erply codes (26 and 50 characters), up to 64', () => {
    expect(isValidGiftCardCode('1'.repeat(26))).toBe(true);
    expect(isValidGiftCardCode('A1'.repeat(25))).toBe(true);
    expect(isValidGiftCardCode('9'.repeat(64))).toBe(true);
    expect(isValidGiftCardCode('9'.repeat(65))).toBe(false);
    expect(isValidGiftCardCode('123456')).toBe(true); // 6-digit Erply card: fine for an existing card
    expect(isValidNewGiftCardCode('123456')).toBe(false); // but never for a new one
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

  it('a sold gift card can be returned only with its receipt', () => {
    const noReceipt = record([gcLine], [{}], [{ giftCardCode: CODE }]);
    noReceipt.kind = 'return';
    noReceipt.tenders[0]!.amountCents = -5000;
    expect(verifySaleRecord(noReceipt)).toContain('line g1: a gift card can only be returned with its receipt');
    const byReceipt = structuredClone(noReceipt);
    byReceipt.lines[0]!.originalLineId = 'orig-line';
    byReceipt.originalSaleId = '7f1d2b1e-6a59-4d55-9a49-6a2a2a1d9b11';
    expect(verifySaleRecord(byReceipt)).toEqual([]);
  });

  it("a card can't pay for its own load", () => {
    const r = record([gcLine], [{ type: 'gift_card', accountId: CODE }], [{ giftCardCode: CODE }]);
    expect(verifySaleRecord(r)).toContain("tender t0: a gift card can't pay for (or be refunded on) its own load");
  });

  it('a gift card is never part of an order', () => {
    const r = record([gcLine], [{}], [{ giftCardCode: CODE, orderId: 'o1' }]);
    expect(verifySaleRecord(r)).toContain("line g1: a gift card can't be part of a layaway or special order");
  });

  it('a gift card tender must carry the card code', () => {
    const line = { lineId: 'l1', variantId: 'v1', quantity: 1, unitPriceCents: 1000, taxClassId: null };
    expect(verifySaleRecord(record([line], [{ type: 'gift_card', accountId: CODE }]))).toEqual([]);
    expect(verifySaleRecord(record([line], [{ type: 'gift_card' }]))).toContain('tender t0: gift card tender needs the card code in accountId');
  });

  it("E-14: a receipt's last 4 only where the API fills in the card: a refund naming its payment, a card coming back with its receipt", () => {
    const line = { lineId: 'l1', variantId: 'v1', quantity: 1, unitPriceCents: 1000, taxClassId: null };
    const masked = maskGiftCardCode(CODE);
    const refund = (t: Partial<SaleRecord['tenders'][number]>) => {
      const r = record([line], [{ type: 'gift_card', ...t }]);
      r.kind = 'return';
      r.lines[0]!.returned = true;
      r.lines[0]!.originalLineId = 'orig-line';
      r.originalSaleId = '7f1d2b1e-6a59-4d55-9a49-6a2a2a1d9b11';
      r.tenders[0]!.amountCents = -1000;
      return r;
    };
    const named = { saleId: '7f1d2b1e-6a59-4d55-9a49-6a2a2a1d9b11', tenderId: 'gc-1' };
    expect(verifySaleRecord(refund({ accountId: masked, originalTender: named }))).toEqual([]);
    expect(verifySaleRecord(refund({ accountId: CODE, originalTender: named }))).toEqual([]);
    // Naming no payment, or paying with it, needs the whole number.
    expect(verifySaleRecord(refund({ accountId: masked }))).toContain('tender t0: gift card tender needs the card code in accountId');
    expect(verifySaleRecord(record([line], [{ type: 'gift_card', accountId: masked, originalTender: named }]))).toContain('tender t0: gift card tender needs the card code in accountId');
    // Only the masked form itself: anything else with a * is not a card.
    expect(verifySaleRecord(refund({ accountId: '***1234', originalTender: named }))).toContain('tender t0: gift card tender needs the card code in accountId');
    expect(verifySaleRecord(refund({ originalTender: named }))).toContain('tender t0: gift card tender needs the card code in accountId');

    // A gift card coming back with its receipt may carry the receipt's last 4; a card sold may not.
    const back = record([gcLine], [{}], [{ giftCardCode: masked }]);
    back.kind = 'return';
    back.tenders[0]!.amountCents = -5000;
    back.lines[0]!.originalLineId = 'orig-line';
    back.originalSaleId = '7f1d2b1e-6a59-4d55-9a49-6a2a2a1d9b11';
    expect(verifySaleRecord(back)).toEqual([]);
    expect(verifySaleRecord(record([gcLine], [{}], [{ giftCardCode: masked }]))).toContain('line g1: gift card line needs a valid giftCardCode');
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

  it('a layaway needs the customer record; a special order can be for a name alone (D61, M-23)', () => {
    expect(orderNeedsCustomerRecord('layaway')).toBe(true);
    expect(orderNeedsCustomerRecord('special_order')).toBe(false);
  });

  it('a special-order item outside the catalog needs its order', () => {
    const item = { lineId: 'i1', variantId: ORDER_ITEM_VARIANT_ID, quantity: 1, unitPriceCents: 3000, taxClassId: null };
    expect(verifySaleRecord(record([item], [{}], [{ orderId: 'o1' }]))).toEqual([]);
    expect(verifySaleRecord(record([item], [{}]))).toContain('line i1: a special-order item needs its orderId');
  });

  it('a deposit refund is a return line without a receipt reference', () => {
    const r = record([dep], [{}], [{ orderId: 'o1' }]);
    r.kind = 'return';
    r.tenders[0]!.amountCents = -2000;
    expect(verifySaleRecord(r)).toEqual([]);
    r.lines[0]!.originalLineId = 'x';
    r.originalSaleId = '7f1d2b1e-6a59-4d55-9a49-6a2a2a1d9b11';
    expect(verifySaleRecord(r)).toContain('line d1: a deposit refund is made from the order, not by returning a receipt line');
  });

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
    // Another share: the caller passes the store's own.
    expect(suggestedDeposit(10_799, 25)).toBe(2_700); // 25% = 27.00 → $27
    expect(suggestedDeposit(50, 25)).toBe(50); // never more than the total
  });

  it('UN-148: a cancelled layaway keeps everything paid by default; what goes back and why are their own fields', () => {
    expect(cancelKeepsPaid('layaway')).toBe(true);
    expect(cancelKeepsPaid('special_order')).toBe(false);
    // As registers from before send it: read as it was, nothing added.
    expect(OrderCancelSchema.parse({ feeCents: 500, reason: 'Changed mind' })).toEqual({ feeCents: 500, reason: 'Changed mind' });
    expect(OrderCancelSchema.parse({ reason: 'Changed mind' })).toEqual({ feeCents: 0, reason: 'Changed mind' });
    expect(OrderCancelSchema.parse({ feeCents: 4000, giveBackCents: 2000, reason: 'Changed mind', feeReason: ' Our mistake ' })).toEqual({ feeCents: 4000, giveBackCents: 2000, reason: 'Changed mind', feeReason: 'Our mistake' });
    expect(OrderCancelSchema.safeParse({ giveBackCents: -1, reason: 'Changed mind' }).success).toBe(false);
    expect(OrderCancelSchema.safeParse({ giveBackCents: 100, reason: 'Changed mind', feeReason: ' ' }).success).toBe(false);
  });

  it('overdue and labels', () => {
    expect(isOverdue({ status: 'open', dueDate: '2026-11-01' }, '2026-11-30')).toBe(true);
    expect(isOverdue({ status: 'picked_up', dueDate: '2026-11-01' }, '2026-11-30')).toBe(false);
    expect(isOverdue({ status: 'open', dueDate: null }, '2026-11-30')).toBe(false);
    expect(orderStatusLabel('special_order', 'ready')).toBe('Arrived');
    expect(orderStatusLabel('layaway', 'ready')).toBe('Paid in full');
  });

  it('Q222: an order Erply settled after the import brought it over says so, and what Erply settled', () => {
    expect(orderStatusLabel('layaway', 'picked_up')).toBe('Picked up');
    expect(orderStatusLabel('layaway', 'picked_up', true)).toBe('Picked up in Erply');
    expect(orderStatusLabel('special_order', 'cancelled')).toBe('Cancelled');
    expect(orderStatusLabel('special_order', 'cancelled', true)).toBe('Cancelled in Erply');
    // An open or ready order isn't settled anywhere: its words don't change.
    expect(orderStatusLabel('layaway', 'open', true)).toBe('Open');
    // Picked up in Erply: the rest of the total ($30.00 less $10.00 paid here). Cancelled there: the deposit.
    const money = { totalCents: 3000, paidCents: 1000, appliedCents: 0, feeCents: 0 };
    expect(settledInErplyCents({ ...money, status: 'picked_up' })).toBe(2000);
    expect(settledInErplyCents({ ...money, status: 'cancelled' })).toBe(1000);
    expect(settledInErplyCents({ ...money, paidCents: 3000, status: 'picked_up' })).toBe(0);
    expect(settledInErplyCents({ ...money, paidCents: 500, feeCents: 200, status: 'cancelled' })).toBe(300);
  });

  it("Q222: the order carries the close and Erply's number, and an api from before Q222 still parses", () => {
    const order = {
      id: 'erply-import-9040',
      number: 'L1001',
      type: 'layaway',
      status: 'picked_up',
      statusLabel: 'Picked up in Erply',
      customerId: null,
      customerName: 'Ann Lee',
      customerPhone: null,
      customerEmail: null,
      itemCount: 1,
      totalCents: 3000,
      paidCents: 1000,
      appliedCents: 0,
      feeCents: 0,
      balanceCents: 0,
      refundDueCents: 0,
      dueDate: null,
      overdue: false,
      notes: null,
      createdAt: '2026-12-21T15:00:00.000Z',
      updatedAt: '2026-12-21T16:00:00.000Z',
      readyAt: null,
      pickedUpAt: '2026-12-16T15:00:00.000Z',
      cancelledAt: null,
      pickupSaleId: null,
      items: [],
      cartDiscount: null,
      cancelReason: null,
      reference: 'Erply PREPAYMENT L-9040',
      payments: [],
    };
    expect(OrderDetailSchema.parse({ ...order, settledInErplyAt: '2026-12-21T16:00:00.000Z', erplyNumber: 'L-9040' })).toMatchObject({
      settledInErplyAt: '2026-12-21T16:00:00.000Z',
      erplyNumber: 'L-9040',
    });
    const old = OrderDetailSchema.parse(order);
    expect(old.settledInErplyAt).toBeUndefined();
    expect(old.erplyNumber).toBeUndefined();
  });

  it('UN-160: an order says why some of a cancelled layaway goes back, and one from an older api, which leaves it out, still parses', () => {
    const at = '2026-12-22T15:00:00.000Z';
    const order = {
      id: 'o1', number: 'L1001', type: 'layaway', status: 'cancelled', statusLabel: 'Cancelled', customerId: null, customerName: 'Pat Test', customerPhone: null, customerEmail: null, itemCount: 1,
      totalCents: 10000, paidCents: 6000, appliedCents: 0, feeCents: 4000, balanceCents: 0, refundDueCents: 2000, dueDate: null, overdue: false, notes: null, createdAt: at, updatedAt: at, readyAt: null,
      pickedUpAt: null, cancelledAt: at, pickupSaleId: null, items: [], cartDiscount: null, cancelReason: 'Changed her mind', reference: null, payments: [],
    };
    expect(OrderDetailSchema.parse({ ...order, feeReason: 'Wrong size sold' })).toMatchObject({ cancelReason: 'Changed her mind', feeReason: 'Wrong size sold' });
    expect(OrderDetailSchema.parse({ ...order, feeReason: null }).feeReason).toBeNull();
    expect(OrderDetailSchema.parse(order).feeReason).toBeUndefined();
  });

  it('RC-11: would a late payment have paid the layaway off, and in time?', () => {
    const o = { type: 'layaway', status: 'cancelled', totalCents: 20000, dueDate: '2026-02-21' } as const;
    const paid = (cents: number, day: string) => ({ cents, day });
    const before = [paid(6000, '2026-01-02')];
    expect(wouldHavePaidOff(o, paid(14000, '2026-02-21'), before)).toBe('in_time'); // the day itself counts
    expect(wouldHavePaidOff(o, paid(14000, '2026-02-22'), before)).toBe('after_date');
    expect(wouldHavePaidOff(o, paid(13999, '2026-02-21'), before)).toBeNull();
    // Two that come in late together: each counts the other.
    for (const [a, b] of [[8000, 6000], [6000, 8000]] as const) expect(wouldHavePaidOff(o, paid(a, '2026-02-20'), [...before, paid(b, '2026-02-21')])).toBe('in_time');
    // One of the two was after the date: together they paid it off, but not in time.
    expect(wouldHavePaidOff(o, paid(8000, '2026-02-20'), [...before, paid(6000, '2026-02-25')])).toBe('after_date');
    // Nothing to say without a date (an Erply layaway), on a special order, or on an order that isn't cancelled.
    expect(wouldHavePaidOff({ ...o, dueDate: null }, paid(14000, '2026-01-03'), before)).toBeNull();
    expect(wouldHavePaidOff({ ...o, type: 'special_order' }, paid(14000, '2026-01-03'), before)).toBeNull();
    expect(wouldHavePaidOff({ ...o, status: 'picked_up' }, paid(14000, '2026-01-03'), before)).toBeNull();
  });

  it("RC-14: a later pay-by date, or a smaller first deposit, than the store's terms (given by whoever asks)", () => {
    expect(dayAfter('2027-01-20', 90)).toBe('2027-04-20'); // past the clock change in March: 90 days, not 91
    const o = { type: 'layaway', madeOn: '2027-01-20' } as const;
    expect(layawayDateTooLate({ ...o, dueDate: '2027-04-20' }, 90)).toBe(false);
    expect(layawayDateTooLate({ ...o, dueDate: '2027-04-21' }, 90)).toBe(true);
    expect(layawayDateTooLate({ ...o, dueDate: null }, 90)).toBe(false);
    expect(layawayDateTooLate({ ...o, type: 'special_order', dueDate: '2028-01-01' }, 90)).toBe(false);
    expect(layawayDepositTooSmall({ type: 'layaway', totalCents: 9999 }, 2500, 25)).toBe(false); // 25% is $24.9975
    expect(layawayDepositTooSmall({ type: 'layaway', totalCents: 9999 }, 2499, 25)).toBe(true);
    expect(layawayDepositTooSmall({ type: 'special_order', totalCents: 9999 }, 0, 25)).toBe(false);
    expect(catalogSettings({ layawayTermsApproval: 0 })).toEqual({ layawayTermsApproval: 0 });
  });

  it('UN-338: a pickup that reached the server after the cancel: the decision, and how the order reads after', () => {
    expect(LatePickupDecisionSchema.parse({ orderId: 'o1', depositCents: 6000, shortCents: 0 })).toEqual({ orderId: 'o1', depositCents: 6000, shortCents: 0 });
    for (const bad of [{ orderId: 'o1', depositCents: 6000 }, { orderId: 'o1', depositCents: -1, shortCents: 0 }]) expect(LatePickupDecisionSchema.safeParse(bad).success).toBe(false);
    expect(orderFeeChangeWords({ kind: 'late_pickup', amountCents: 6000 })).toBe('it was picked up, though it had been cancelled: $60.00 of the deposit went toward the sale');
    expect(orderFeeChangeWords({ kind: 'late_pickup', amountCents: 0 })).toBe('it was picked up, though it had been cancelled');
  });

  it('UN-156: a payment that reached the server after its order was closed: what the store does with it unless a manager says why not, and how the order reads after', () => {
    expect(latePaymentRule({ type: 'layaway', status: 'cancelled' })).toEqual({ choice: 'keep', only: false });
    expect(latePaymentRule({ type: 'special_order', status: 'cancelled' })).toEqual({ choice: 'give_back', only: false });
    for (const type of ['layaway', 'special_order'] as const) expect(latePaymentRule({ type, status: 'picked_up' })).toEqual({ choice: 'give_back', only: true });
    // RC-11: a layaway's last payment made in time goes back first, unless the store's setting says not.
    expect(latePaymentRule({ type: 'layaway', status: 'cancelled' }, { paidOffInTime: true, giveBackInTime: true })).toEqual({ choice: 'give_back', only: false });
    for (const facts of [{ paidOffInTime: true, giveBackInTime: false }, { paidOffInTime: false, giveBackInTime: true }]) expect(latePaymentRule({ type: 'layaway', status: 'cancelled' }, facts)).toEqual({ choice: 'keep', only: false });
    expect(latePaymentRule({ type: 'layaway', status: 'picked_up' }, { paidOffInTime: true, giveBackInTime: true })).toEqual({ choice: 'give_back', only: true });
    expect(LatePaymentDecisionSchema.parse({ orderId: 'o1', choice: 'give_back', amountCents: 2000, reason: ' Paid on time ' })).toEqual({ orderId: 'o1', choice: 'give_back', amountCents: 2000, reason: 'Paid on time' });
    // The amount the manager saw is part of the decision: without it (or with none) there is nothing to check the sale against.
    for (const bad of [{ orderId: 'o1', choice: 'split', amountCents: 2000 }, { orderId: 'o1', amountCents: 2000 }, { orderId: 'o1', choice: 'keep', amountCents: 2000, reason: ' ' }, { orderId: 'o1', choice: 'keep' }, { orderId: 'o1', choice: 'keep', amountCents: 0 }]) expect(LatePaymentDecisionSchema.safeParse(bad).success).toBe(false);
    expect(orderFeeChangeWords({ kind: 'late_put_back', amountCents: 2000 })).toBe('$20.00 paid in time came in after it was cancelled: the layaway was put back with everything paid');
    expect(orderFeeChangeWords({ kind: 'late_all_back', amountCents: 2000 })).toBe('$20.00 paid in time came in after it was cancelled: everything the customer paid goes back');
    expect(orderFeeChangeWords({ kind: 'late_kept', amountCents: 2000 })).toBe('$20.00 came in after it was closed: the store keeps it');
    expect(orderFeeChangeWords({ kind: 'late_given_back', amountCents: 2000 })).toBe('$20.00 came in after it was closed: it goes back to the customer');
    expect(orderFeeChangeWords({ kind: 'given_back', amountCents: 2000 })).toBe('$20.00 of what the store kept goes back to the customer'); // UN-158
    // A kind from a newer api still parses and reads.
    const change = OrderFeeChangeSchema.parse({ at: '2026-12-22T15:00:00.000Z', kind: 'something_new', amountCents: 500, reason: null, by: null });
    expect(orderFeeChangeWords(change)).toBe('$5.00 changed after it was closed');
  });
});

describe('UN-158: giving back some of what a cancelled layaway kept', () => {
  it('only a cancelled layaway that kept something, not one Erply settled, and not while some still waits to go back', () => {
    const kept = { type: 'layaway', status: 'cancelled', feeCents: 6000, refundDueCents: 0, settledInErplyAt: null } as const;
    expect(canGiveSomeBack(kept)).toBe(true);
    expect(canGiveSomeBack({ ...kept, settledInErplyAt: undefined })).toBe(true); // an older api leaves it out
    for (const over of [{ type: 'special_order' }, { status: 'open' }, { status: 'picked_up' }, { feeCents: 0 }, { refundDueCents: 1 }, { settledInErplyAt: '2026-12-22T15:00:00.000Z' }] as const) expect(canGiveSomeBack({ ...kept, ...over }), JSON.stringify(over)).toBe(false);
  });
  it('says how much, of what, why, and which decision it is', () => {
    const ask = { requestId: '7e0f3a52-5b1c-4c35-9d0e-1f3a2b4c5d6e', amountCents: 2000, keptCents: 6000, reason: ' Regular customer ' };
    expect(OrderGiveSomeBackSchema.parse(ask)).toEqual({ ...ask, reason: 'Regular customer' });
    for (const bad of [{ requestId: 'x' }, { amountCents: 0 }, { amountCents: 10.5 }, { keptCents: undefined }, { reason: ' ' }, { reason: undefined }]) expect(OrderGiveSomeBackSchema.safeParse({ ...ask, ...bad }).success, JSON.stringify(bad)).toBe(false);
  });
});

describe('gift cards online: who may use a card (owner rule, as the website plugin does it)', () => {
  const card = (customerId: string | null, ownerCustomerId: string | null, redeemingCustomerId: string | null) => ({ customerId, ownerCustomerId, redeemingCustomerId });
  it('guests: only cards with some customer on record', () => {
    expect(giftCardOnlineUse(card('c1', null, null), null)).toEqual({ ok: true });
    expect(giftCardOnlineUse(card(null, null, 'c2'), null)).toEqual({ ok: true });
    expect(giftCardOnlineUse(card(null, null, null), null)).toMatchObject({ ok: false, code: 'gift_card_not_verifiable' });
  });
  it('signed in: saved to me; or saved to nobody and I bought it, used it, or nobody bought it', () => {
    expect(giftCardOnlineUse(card('c1', 'me', null), 'me')).toEqual({ ok: true });
    expect(giftCardOnlineUse(card('me', 'c9', null), 'me')).toMatchObject({ ok: false, code: 'gift_card_not_yours' }); // given away
    expect(giftCardOnlineUse(card('me', null, null), 'me')).toEqual({ ok: true });
    expect(giftCardOnlineUse(card('c1', null, 'me'), 'me')).toEqual({ ok: true });
    expect(giftCardOnlineUse(card(null, null, null), 'me')).toEqual({ ok: true }); // staff-issued
    expect(giftCardOnlineUse(card('c1', null, null), 'me')).toMatchObject({ ok: false, message: 'That gift card is not associated with your account.' });
  });
});

describe('cards the website issues wait for their order; refunds name the order', () => {
  const order = '0b8f3c2e-5d1a-4c7e-9f2b-3a4d5e6f7a8b';
  const refund = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

  it('a card can be pending, and only the API makes it so: a manager sets active or disabled', () => {
    expect(GIFT_CARD_STATUSES).toContain('pending');
    expect(GiftCardUpdateSchema.safeParse({ status: 'pending', reason: 'x' }).success).toBe(false);
    expect(GiftCardUpdateSchema.parse({ status: 'active', reason: 'Order checked' }).status).toBe('active');
    const lookup = { code: '6006491234567890128', found: true, balanceCents: 0, status: 'pending', expiresAt: null, redeemable: false, loadable: false, message: 'Not ready yet' };
    expect(GiftCardLookupResponseSchema.parse(lookup).status).toBe('pending');
  });

  it('a refund onto a card names the order it paid for', () => {
    const body = { saleId: refund, code: '6006491234567890128', amountCents: 1000 };
    expect(WebGiftCardRefundSchema.safeParse(body).success).toBe(false);
    expect(WebGiftCardRefundSchema.safeParse({ ...body, originalSaleId: 'not-an-id' }).success).toBe(false);
    expect(WebGiftCardRefundSchema.parse({ ...body, originalSaleId: order }).originalSaleId).toBe(order);
  });

  it('issued and saved cards say whether they wait for their order (older answers read as not waiting)', () => {
    const issued = { code: '6006491234567890128', last4: '0128', balanceCents: 5000, kind: 'digital', created: true };
    expect(WebGiftCardIssueResponseSchema.parse(issued).waitingForOrder).toBe(false);
    expect(WebGiftCardIssueResponseSchema.parse({ ...issued, waitingForOrder: true }).waitingForOrder).toBe(true);
    const saved = { code: '6006491234567890128', last4: '0128', balanceCents: 0, kind: 'digital', status: 'pending', expiresAt: null, saved: false, transferPending: false };
    expect(WebSavedGiftCardSchema.parse(saved).waitingForOrder).toBe(false);
    expect(WebSavedGiftCardSchema.parse({ ...saved, waitingForOrder: true }).waitingForOrder).toBe(true);
  });
});

describe('order items keep the promotion that priced them', () => {
  const item = { lineId: 'l1', variantId: 'v1', sku: 'S', description: 'Top', quantity: 1, unitPriceCents: 3000, taxClassId: null };

  it('with its name and whether it was final sale; an item from before says nothing', () => {
    const priced = { ...item, discount: { kind: 'amount', cents: 2000 }, promotionId: 'p1', discountLabel: 'Winter clearance', finalSale: true };
    expect(OrderItemSchema.parse(priced)).toEqual({ ...priced, priceReason: null });
    expect(OrderItemSchema.parse(item)).toEqual({ ...item, discount: null, priceReason: null });
  });
});
