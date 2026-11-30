import { describe, expect, it } from 'vitest';
import { priceCart, type TaxRate } from '../src/pricing.js';
import { SaleRecordSchema, type SaleRecord, type SaleTender } from '../src/schemas.js';
import { verifySaleRecord } from '../src/verify.js';
import { buildReceipt, receiptToText } from '../src/receipt.js';
import { quoteReturnLines } from '../src/returns.js';
import { ShiftEventSchema, ZReportSchema, shiftReportLines, summarizeShift, verifyZReport } from '../src/cash.js';
import { GIFT_CARD_VARIANT_ID } from '../src/giftcards.js';
import { ORDER_PAYMENT_VARIANT_ID } from '../src/orders.js';
import { VOID_RETURN_REASON, VOID_SALE_APPROVAL, isVoidRecord, voidApproval, voidRecordProblems, voidSaleProblem } from '../src/voids.js';

const STATE: TaxRate = { id: 'state', name: 'State', ratePpm: 45_000, taxClassIds: ['clothing', 'accessory'] };
const CITY: TaxRate = { id: 'city', name: 'City', ratePpm: 35_000, taxClassIds: ['clothing'] };
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SHIFT = '0b7f4c1e-2d3a-4b5c-8d6e-7f8091a2b3c4';
// 2:30 pm in the store (America/Chicago, CST in late November).
const SOLD_AT = '2026-11-30T20:30:00.000Z';

type Tender = Partial<SaleTender> & { type: SaleTender['type']; amountCents: number };

function sale(tenders: (total: number) => Tender[], opts: { completedAt?: string; customerId?: string | null } = {}): SaleRecord {
  const p = priceCart(
    [
      { lineId: 'dress', variantId: 'dress', quantity: 2, unitPriceCents: 4800, taxClassId: 'clothing' },
      { lineId: 'scarf', variantId: 'scarf', quantity: 1, unitPriceCents: 1999, taxClassId: 'accessory' },
    ],
    [STATE, CITY],
    { kind: 'percent', basisPoints: 1000 },
  );
  return SaleRecordSchema.parse({
    id: ID(1),
    kind: 'sale',
    registerId: 'reg-1',
    receiptNumber: 'R1-000001',
    staffUserId: 'u1',
    customerId: opts.customerId ?? 'cust-1',
    completedAt: opts.completedAt ?? SOLD_AT,
    lines: p.lines.map((l) => ({ ...l, sku: l.variantId.toUpperCase(), description: l.variantId })),
    taxes: p.taxes,
    ...p.totals,
    tenders: tenders(p.totals.totalCents).map((t, i) => ({ id: `t${i}`, ...t })),
    changeDueCents: 0,
    shiftId: SHIFT,
  });
}

const card = (amountCents: number, ref = 'ref-1'): Tender => ({ type: 'card', amountCents, providerId: 'mock', processorRef: ref, cardBrand: 'Visa', last4: '4242' });

/** The refund that mirrors a payment: a card to that card (by reference), everything else the same way. */
function mirror(t: SaleTender, i: number): SaleTender {
  return {
    ...t,
    id: `back-${i}`,
    amountCents: -t.amountCents,
    processorRef: t.type === 'card' ? `refund-${t.processorRef}` : null,
    originalProcessorRef: t.type === 'card' ? t.processorRef : null,
  };
}

/** A void the way the register builds it: every sold line back in full, every payment back the way it came. */
function voidOf(s: SaleRecord, opts: { completedAt?: string; tenders?: SaleTender[]; picks?: { originalLineId: string; quantity: number }[]; approvals?: SaleRecord['approvals'] } = {}): SaleRecord {
  const q = quoteReturnLines(s, opts.picks ?? s.lines.map((l) => ({ originalLineId: l.lineId, quantity: l.quantity, reason: VOID_RETURN_REASON })), new Map(), () => crypto.randomUUID());
  return SaleRecordSchema.parse({
    id: ID(2),
    kind: 'return',
    registerId: 'reg-1',
    receiptNumber: 'R1-000002',
    staffUserId: 'u1',
    customerId: s.customerId,
    originalSaleId: s.id,
    completedAt: opts.completedAt ?? '2026-11-30T21:00:00.000Z',
    lines: q.lines,
    taxes: q.taxes,
    subtotalCents: q.subtotalCents,
    discountTotalCents: q.discountTotalCents,
    taxTotalCents: q.taxTotalCents,
    totalCents: q.totalCents,
    tenders: opts.tenders ?? s.tenders.map(mirror),
    changeDueCents: 0,
    approvals: opts.approvals ?? [{ action: VOID_SALE_APPROVAL, approvedBy: 'mgr-1', reason: 'Rung up twice' }],
    shiftId: SHIFT,
  });
}

describe('isVoidRecord', () => {
  it('is a return with a void_sale approval, nothing else', () => {
    const s = sale((t) => [{ type: 'cash', amountCents: t }]);
    const v = voidOf(s);
    expect(isVoidRecord(v)).toBe(true);
    expect(voidApproval(v)).toEqual({ action: 'void_sale', approvedBy: 'mgr-1', reason: 'Rung up twice' });
    expect(isVoidRecord({ ...v, approvals: [{ action: 'refund_tender_change', approvedBy: 'mgr-1', reason: null }] })).toBe(false);
    expect(isVoidRecord({ ...s, approvals: [{ action: VOID_SALE_APPROVAL, approvedBy: 'mgr-1', reason: null }] })).toBe(false);
    expect(voidApproval(s)).toBeNull();
  });
});

describe('voidSaleProblem', () => {
  const s = sale((t) => [{ type: 'cash', amountCents: t }]);

  it('allows a plain sale on the store day it was made', () => {
    expect(voidSaleProblem(s, '2026-11-30T21:00:00.000Z')).toBeNull();
    // 11:59 pm in the store is still the same day although it is already Dec 1 in UTC.
    expect(voidSaleProblem(s, '2026-12-01T05:59:00.000Z')).toBeNull();
  });

  it('refuses another store day, by the store clock and not UTC', () => {
    expect(voidSaleProblem(s, '2026-12-01T06:01:00.000Z')).toMatch(/Only a sale made today/);
    // Sold 11:30 pm Nov 29 in the store (Nov 30 in UTC); 12:30 am is the next store day.
    const late = sale((t) => [{ type: 'cash', amountCents: t }], { completedAt: '2026-11-30T05:30:00.000Z' });
    expect(voidSaleProblem(late, '2026-11-30T06:30:00.000Z')).toMatch(/Only a sale made today/);
    expect(voidSaleProblem(s, 'not a date')).toMatch(/Only a sale made today/);
  });

  it('refuses returns, exchanges, gift cards, layaways and web orders', () => {
    expect(voidSaleProblem({ ...s, kind: 'return' }, SOLD_AT)).toMatch(/A return can't be voided/);
    expect(voidSaleProblem({ ...s, kind: 'exchange' }, SOLD_AT)).toMatch(/An exchange can't be voided/);
    expect(voidSaleProblem({ ...s, lines: [{ ...s.lines[0]!, variantId: GIFT_CARD_VARIANT_ID, giftCardCode: 'GC123456789' }] }, SOLD_AT)).toMatch(/gift card/);
    expect(voidSaleProblem({ ...s, lines: [{ ...s.lines[0]!, variantId: ORDER_PAYMENT_VARIANT_ID, orderId: 'order-1' }] }, SOLD_AT)).toMatch(/layaway or special order/);
    expect(voidSaleProblem({ ...s, tenders: [{ ...s.tenders[0]!, type: 'deposit', accountId: 'order-1' }] }, SOLD_AT)).toMatch(/layaway or special order/);
    expect(voidSaleProblem({ ...s, tenders: [{ ...s.tenders[0]!, type: 'online' }] }, SOLD_AT)).toMatch(/web order/);
  });
});

describe('voidRecordProblems', () => {
  // Card, cash, points and a check: every kind of payment a register sale can have.
  const s = sale((t) => [card(t - 3000), { type: 'cash', amountCents: 1000 }, { type: 'points', amountCents: 500, accountId: 'cust-1' }, { type: 'check', amountCents: 1500, reference: '1234' }]);

  it('accepts a void that takes everything back and pays every payment back the way it came', () => {
    const v = voidOf(s);
    expect(verifySaleRecord(v)).toEqual([]);
    expect(v.totalCents).toBe(s.totalCents);
    expect(v.taxTotalCents).toBe(s.taxTotalCents);
    expect(voidRecordProblems(v, s)).toEqual([]);
  });

  it('treats points with no account as the customer’s', () => {
    const anon = sale((t) => [{ type: 'cash', amountCents: t - 500 }, { type: 'points', amountCents: 500 }]);
    const v = voidOf(anon, { tenders: [mirror(anon.tenders[0]!, 0), { ...mirror(anon.tenders[1]!, 1), accountId: 'cust-1' }] });
    expect(voidRecordProblems(v, anon)).toEqual([]);
  });

  it('refuses a void on another store day (its own time, however late it is sent)', () => {
    expect(voidRecordProblems(voidOf(s, { completedAt: '2026-12-01T15:00:00.000Z' }), s).join()).toMatch(/Only a sale made today/);
  });

  it('refuses part of the sale, an item twice, or a line from elsewhere', () => {
    const part = voidOf(s, { picks: [{ originalLineId: 'dress', quantity: 1 }, { originalLineId: 'scarf', quantity: 1 }] });
    expect(voidRecordProblems(part, s).join()).toMatch(/"dress": a void takes back all 2, not 1/);
    const missing = voidOf(s, { picks: [{ originalLineId: 'dress', quantity: 2 }] });
    expect(voidRecordProblems(missing, s).join()).toMatch(/"scarf": a void takes back all 1, not 0/);
    const v = voidOf(s);
    const stray = { ...v, lines: [...v.lines, { ...v.lines[0]!, lineId: 'x', originalSaleId: ID(9) }] };
    expect(voidRecordProblems(stray, s).join()).toMatch(/line x: not an item from receipt R1-000001/);
  });

  it('refuses a refund that goes back another way than it was paid', () => {
    const v = voidOf(s);
    // The card's part paid out as cash instead.
    const asCash = v.tenders.map((t) => (t.type === 'card' ? { ...t, type: 'cash' as const, processorRef: null, providerId: null, originalProcessorRef: null } : t));
    const problems = voidRecordProblems({ ...v, tenders: asCash }, s).join('; ');
    expect(problems).toMatch(/Visa \*\*\*\*4242: \$\d+\.\d\d was paid, but \$0\.00 goes back that way/);
    expect(problems).toMatch(/Cash: \$10\.00 was paid, but \$\d+\.\d\d goes back that way/);
    // Points to somebody else's account.
    const other = v.tenders.map((t) => (t.type === 'points' ? { ...t, accountId: 'cust-2' } : t));
    expect(voidRecordProblems({ ...v, tenders: other }, s).join()).toMatch(/Points: \$5\.00 goes back, but the sale wasn't paid that way/);
    // A card refund to a different card payment.
    const wrongCard = v.tenders.map((t) => (t.type === 'card' ? { ...t, originalProcessorRef: 'ref-9' } : t));
    expect(voidRecordProblems({ ...v, tenders: wrongCard }, s).join()).toMatch(/goes back, but the sale wasn't paid that way/);
  });

  it('refuses a record that is not a void of this sale', () => {
    const v = voidOf(s);
    expect(voidRecordProblems({ ...v, approvals: [] }, s)).toEqual(['not a void (a return with a void_sale approval)']);
    expect(voidRecordProblems({ ...v, originalSaleId: ID(9) }, s).join()).toMatch(/a void must name the sale it voids/);
    expect(voidRecordProblems({ ...v, customerId: 'cust-2' }, s).join()).toMatch(/keeps the sale's customer/);
    expect(voidRecordProblems(v, { ...s, kind: 'exchange' }).join()).toMatch(/An exchange can't be voided/);
  });
});

describe('receipts', () => {
  const s = sale((t) => [card(t)]);
  const v = voidOf(s);
  const store = { name: 'The Mustard Seed', addressLines: [] };

  it('heads a void VOID (not RETURN) and names the sale it voided', () => {
    const text = receiptToText(buildReceipt(v, store, { voidOf: { receiptNumber: s.receiptNumber } }));
    expect(text).toContain('VOID');
    expect(text).toContain('Sale R1-000001 voided');
    expect(text).not.toContain('RETURN');
    expect(receiptToText(buildReceipt(v, store))).toContain('Sale voided');
  });

  it('heads a voided sale VOIDED when its void is known', () => {
    const text = receiptToText(buildReceipt(s, store, { reprint: true, voided: { receiptNumber: v.receiptNumber } }));
    expect(text).toContain('*** VOIDED ***');
    expect(text).toContain('Voided on receipt R1-000002');
    expect(receiptToText(buildReceipt(s, store))).not.toContain('VOID');
  });

  it('still heads an ordinary return RETURN', () => {
    expect(receiptToText(buildReceipt({ ...v, approvals: [] }, store))).toContain('RETURN');
  });
});

describe('Z report', () => {
  const s = sale((t) => [{ type: 'cash', amountCents: t }]);
  const v = voidOf(s);
  const open = ShiftEventSchema.parse({ id: ID(50), shiftId: SHIFT, registerId: 'reg-1', staffUserId: 'u1', at: '2026-11-30T15:00:00.000Z', type: 'open', openingFloatCents: 10000 });
  const shift = { id: SHIFT, registerId: 'reg-1', openedAt: '2026-11-30T15:00:00.000Z', openedBy: 'u1', openingFloatCents: 10000 };

  it('counts voids and their value, and keeps them in returns and the cash math', () => {
    const r = summarizeShift({ type: 'x', shift, records: [s, v], events: [open], generatedAt: '2026-11-30T22:00:00.000Z' });
    expect(r.voids).toEqual({ count: 1, totalCents: s.totalCents });
    expect(r.voidCount).toBe(1);
    expect(r.returns.totalCents).toBe(s.totalCents);
    expect(r.net.totalCents).toBe(0);
    expect(r.cash.expectedCents).toBe(10000);
    expect(verifyZReport(r)).toEqual([]);
    const text = receiptToText(shiftReportLines(r));
    expect(text).toMatch(/ {2}Voids \(1\) +-\$\d+\.\d\d/);
    expect(text).toMatch(/Voids +1 \(\$\d+\.\d\d\)/);
  });

  it('an ordinary return is not a void', () => {
    const r = summarizeShift({ type: 'x', shift, records: [s, { ...v, approvals: [] }], events: [open] });
    expect(r.voids).toEqual({ count: 0, totalCents: 0 });
    expect(receiptToText(shiftReportLines(r))).toMatch(/Voids +0/);
  });

  it('reads reports from registers that had no voids yet, and catches a count that does not match', () => {
    const r = summarizeShift({ type: 'x', shift, records: [s], events: [open] });
    const { voids: _gone, ...older } = r;
    const parsed = ZReportSchema.parse(older);
    expect(parsed.voids).toEqual({ count: 0, totalCents: 0 });
    expect(verifyZReport(parsed)).toEqual([]);
    expect(verifyZReport({ ...parsed, voidCount: 2 })).toContain('void count does not match the voids');
  });
});
