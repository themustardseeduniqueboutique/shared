import { describe, expect, it } from 'vitest';
import { priceCart, type TaxRate } from '../src/pricing.js';
import { SaleRecordSchema, type SaleRecord } from '../src/schemas.js';
import { applyCash } from '../src/tender.js';
import { receiptToText } from '../src/receipt.js';
import { GIFT_CARD_VARIANT_ID } from '../src/giftcards.js';
import { ORDER_PAYMENT_VARIANT_ID } from '../src/orders.js';
import {
  CASH_APPROVAL_CHECK_TEXT,
  CASH_OWN_APPROVAL_TEXT,
  DAY_CLOSING_FLAG_TEXT,
  DAY_CLOSING_FLAGS,
  DAY_CLOSING_HEADING,
  DAY_SO_FAR_HEADING,
  DayClosingReceiptSchema,
  DayClosingSchema,
  DenominationCountsSchema,
  ZReportSchema,
  shiftLineCategory,
  ShiftEventSchema,
  denominationTotal,
  shiftReportLines,
  summarizeShift,
  verifyShiftEvent,
  verifyZReport,
  type CashApprovalCheck,
  type ShiftEvent,
  type ShiftEventInput,
} from '../src/cash.js';

const rates: TaxRate[] = [{ id: 'state', name: 'State', ratePpm: 85_000, taxClassIds: ['general'] }];
const SHIFT = '0b7f4c1e-2d3a-4b5c-8d6e-7f8091a2b3c4';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A $48 item at 8.5% tax = $52.08. */
function sale(n: number, tenders: { type: 'cash' | 'card'; amountCents: number }[], changeDueCents = 0): SaleRecord {
  const priced = priceCart([{ lineId: `l${n}`, variantId: 'v1', quantity: 1, unitPriceCents: 4800, taxClassId: 'general' }], rates);
  return SaleRecordSchema.parse({
    id: uuid(n),
    kind: 'sale',
    registerId: 'reg-1',
    receiptNumber: `R1-${n}`,
    staffUserId: 'u1',
    completedAt: '2026-11-30T16:00:00.000Z',
    lines: priced.lines.map((l) => ({ ...l, sku: 'S', description: 'Dress' })),
    taxes: priced.taxes,
    ...priced.totals,
    tenders: tenders.map((t, i) => ({ id: `t${n}-${i}`, ...t, ...(t.type === 'card' ? { providerId: 'mock', processorRef: `ref${n}` } : {}) })),
    changeDueCents,
    shiftId: SHIFT,
  });
}

function cashReturn(n: number, of: SaleRecord): SaleRecord {
  const l = of.lines[0]!;
  return SaleRecordSchema.parse({
    ...of,
    id: uuid(n),
    kind: 'return',
    receiptNumber: `R1-${n}`,
    originalSaleId: of.id,
    lines: [{ ...l, lineId: `r${n}`, originalLineId: l.lineId }],
    tenders: [{ id: `t${n}`, type: 'cash', amountCents: -of.totalCents }],
    changeDueCents: 0,
  });
}

const ev = (e: ShiftEventInput): ShiftEvent => ShiftEventSchema.parse(e);
const base = (n: number, at: string) => ({ id: uuid(100 + n), shiftId: SHIFT, registerId: 'reg-1', staffUserId: 'u1', at });

describe('denominations', () => {
  it('adds up bills and coins in cents', () => {
    expect(denominationTotal({ '10000': 1, '2000': 3, '25': 4, '1': 7 })).toBe(10000 + 6000 + 100 + 7);
    expect(DenominationCountsSchema.safeParse({ '300': 1 }).success).toBe(false);
    expect(DenominationCountsSchema.safeParse({ '500': -1 }).success).toBe(false);
  });
});

describe('summarizeShift', () => {
  const s1 = sale(1, [{ type: 'cash', amountCents: 5208 }], 4792); // paid with $100
  const s2 = sale(2, [{ type: 'card', amountCents: 5208 }]);
  const s3 = sale(3, [
    { type: 'cash', amountCents: 2000 },
    { type: 'card', amountCents: 3208 },
  ]);
  const r1 = cashReturn(4, s1);
  const events = [
    ev({ ...base(1, '2026-11-30T15:00:00.000Z'), type: 'open', openingFloatCents: 20000 }),
    ev({ ...base(2, '2026-11-30T17:00:00.000Z'), type: 'movement', kind: 'out', amountCents: 1500, reason: 'Supplies' }),
    ev({ ...base(3, '2026-11-30T17:30:00.000Z'), type: 'movement', kind: 'in', amountCents: 5000, reason: 'Change from the bank' }),
    ev({ ...base(4, '2026-11-30T18:00:00.000Z'), type: 'movement', kind: 'drop', amountCents: 10000, reason: 'Large bills to the safe', approvedBy: 'm1' }),
    ev({ ...base(5, '2026-11-30T18:10:00.000Z'), type: 'no_sale', reason: 'change for a customer' }),
  ];
  const shift = { id: SHIFT, registerId: 'reg-1', openedAt: '2026-11-30T15:00:00.000Z', openedBy: 'u1', openingFloatCents: 20000 };

  it('computes expected cash: float + cash sales − cash refunds + in − out − drops', () => {
    const x = summarizeShift({ type: 'x', shift, records: [s1, s2, s3, r1], events });
    // 200.00 + (52.08 + 20.00) − 52.08 + 50.00 − 15.00 − 100.00 = 155.00
    expect(x.cash).toMatchObject({ salesCents: 7208, refundsCents: 5208, inCents: 5000, outCents: 1500, dropsCents: 10000, expectedCents: 15500, changeGivenCents: 4792 });
    expect(x.cash.countedCents).toBeNull();
    expect(x.sales).toMatchObject({ count: 3, itemCount: 3, subtotalCents: 14400, taxCents: 1224, totalCents: 15624 });
    expect(x.returns).toMatchObject({ count: 1, itemCount: 1, totalCents: 5208 });
    expect(x.net.totalCents).toBe(15624 - 5208);
    expect(x.transactionCount).toBe(4);
    expect(x.noSaleCount).toBe(1);
    expect(x.tenders).toEqual([
      { type: 'cash', count: 3, inCents: 7208, outCents: 5208, netCents: 2000 },
      { type: 'card', count: 2, inCents: 8416, outCents: 0, netCents: 8416 },
    ]);
    expect(x.movements.map((m) => m.kind)).toEqual(['out', 'in', 'drop']);
    expect(verifyZReport(x)).toEqual([]);
  });

  it('closes with over/short and deposit', () => {
    const z = summarizeShift({ type: 'z', shift, records: [s1, s2, s3, r1], events, count: { closedAt: '2026-11-30T23:00:00.000Z', closedBy: 'm1', countedCents: 15300, leftInDrawerCents: 10000 } });
    expect(z.cash).toMatchObject({ expectedCents: 15500, countedCents: 15300, overShortCents: -200, leftInDrawerCents: 10000, depositCents: 5300 });
    expect(verifyZReport(z)).toEqual([]);
    const close = ev({
      ...base(9, '2026-11-30T23:00:00.000Z'),
      type: 'close',
      countedCashCents: 15300,
      leftInDrawerCents: 10000,
      depositCents: 5300,
      expectedCashCents: 15500,
      overShortCents: -200,
      denominations: { '5000': 2, '2000': 2, '1000': 1, '100': 3 },
      report: z,
    });
    expect(verifyShiftEvent(close)).toEqual([]);
    // Tampering is caught.
    expect(verifyShiftEvent({ ...close, depositCents: 6000 } as ShiftEvent)).toContain('deposit != counted − left in drawer');
    expect(verifyShiftEvent({ ...close, overShortCents: 0 } as ShiftEvent)).toContain('over/short != counted − expected');
    expect(verifyShiftEvent({ ...close, leftInDrawerCents: 20000, depositCents: -4700 } as ShiftEvent)).toContain('left in drawer is more than was counted');
    expect(verifyShiftEvent({ ...close, denominations: { '5000': 1 } } as ShiftEvent)).toContain('bill/coin count does not add up to the counted cash');
    const badReport = { ...z, cash: { ...z.cash, expectedCents: 1 } };
    expect(verifyShiftEvent({ ...close, report: badReport } as ShiftEvent).some((p) => p.startsWith('report'))).toBe(true);
  });

  it('counts exchange lines flagged returned as returns', () => {
    const ex = sale(5, [{ type: 'cash', amountCents: 0 }]);
    const back = { ...ex.lines[0]!, lineId: 'back', returned: true, originalLineId: 'l1', originalSaleId: s1.id };
    const exchange = { ...ex, lines: [ex.lines[0]!, back] };
    const x = summarizeShift({ type: 'x', shift, records: [exchange], events: [] });
    expect(x.sales.count).toBe(1);
    expect(x.returns.count).toBe(1);
    expect(x.net.totalCents).toBe(0);
  });

  it('rejects open counts that do not match their bills/coins and bad amounts', () => {
    expect(verifyShiftEvent(ev({ ...base(1, '2026-11-30T15:00:00.000Z'), type: 'open', openingFloatCents: 20000, denominations: { '2000': 9 } }))).toHaveLength(1);
    expect(ShiftEventSchema.safeParse({ ...base(2, '2026-11-30T15:00:00.000Z'), type: 'movement', kind: 'out', amountCents: 0, reason: 'x' }).success).toBe(false);
    expect(ShiftEventSchema.safeParse({ ...base(2, '2026-11-30T15:00:00.000Z'), type: 'movement', kind: 'out', amountCents: 100, reason: '  ' }).success).toBe(false);
    expect(ShiftEventSchema.safeParse({ ...base(2, '2026-11-30T15:00:00.000Z'), type: 'open', openingFloatCents: 1.5 }).success).toBe(false);
  });

  it('lists gift cards sold and order deposits apart from sales, but counts their cash', () => {
    const base0 = sale(6, [{ type: 'cash', amountCents: 2500 + 1000 }]);
    const line = base0.lines[0]!;
    const gift = { ...line, lineId: 'g1', variantId: GIFT_CARD_VARIANT_ID, sku: 'GIFTCARD', description: 'Gift card', quantity: 1, unitPriceCents: 2500, taxClassId: null, grossCents: 2500, lineDiscountCents: 0, cartDiscountCents: 0, netCents: 2500, taxCents: 0, totalCents: 2500, giftCardCode: 'ABCDEF123456' };
    const dep = { ...line, lineId: 'd1', variantId: ORDER_PAYMENT_VARIANT_ID, sku: 'DEPOSIT', description: 'Layaway deposit', quantity: 1, unitPriceCents: 1000, taxClassId: null, grossCents: 1000, lineDiscountCents: 0, cartDiscountCents: 0, netCents: 1000, taxCents: 0, totalCents: 1000, orderId: 'o1' };
    const mixed = { ...base0, lines: [gift, dep], taxes: [], subtotalCents: 3500, taxTotalCents: 0, totalCents: 3500 };
    const cancel = { ...cashReturn(7, s1), lines: [{ ...dep, lineId: 'd2', originalLineId: 'd1' }], tenders: [{ ...cashReturn(7, s1).tenders[0]!, amountCents: -400 }] };
    expect(shiftLineCategory(gift)).toBe('gift_card');
    expect(shiftLineCategory(dep)).toBe('deposit');
    expect(shiftLineCategory(line)).toBe('merchandise');
    const x = summarizeShift({ type: 'x', shift, records: [s1, mixed, cancel], events: [] });
    expect(x.sales).toMatchObject({ count: 1, totalCents: 5208 });
    expect(x.returns.count).toBe(0);
    expect(x.giftCards).toEqual({ count: 1, soldCents: 2500, refundedCents: 0 });
    expect(x.deposits).toEqual({ count: 1, takenCents: 1000, refundedCents: 1000 });
    expect(x.net.totalCents).toBe(5208);
    // Cash: float 200 + 52.08 + 35.00 − 4.00 = 283.08
    expect(x.cash.expectedCents).toBe(20000 + 5208 + 3500 - 400);
    expect(verifyZReport(x)).toEqual([]);
    const text = receiptToText(shiftReportLines(x), 42);
    expect(text).toMatch(/Gift cards sold \(1\)\s+\$25\.00/);
    expect(text).toMatch(/Deposits taken \(1\)\s+\$10\.00/);
    expect(text).toContain('(gift cards and deposits are not sales)');
    expect(text).toContain('DAY SO FAR - THE DAY STAYS OPEN');
  });

  it("heads the day slips with the glossary's words, never X or Z report", () => {
    const x = summarizeShift({ type: 'x', shift, records: [s1], events });
    const z = summarizeShift({ type: 'z', shift, records: [s1], events, count: { closedAt: '2026-11-30T23:00:00.000Z', closedBy: 'm1', countedCents: 15300, leftInDrawerCents: 10000 } });
    for (const [r, heading] of [[x, DAY_SO_FAR_HEADING], [z, DAY_CLOSING_HEADING]] as const) {
      const text = receiptToText(shiftReportLines(r, { width: 32, storeName: 'The Mustard Seed' }), 32);
      expect(text.split('\n')[1]?.trim()).toBe(heading);
      expect(text).not.toMatch(/\b[XZ] REPORT\b/i);
      expect(heading.length).toBeLessThanOrEqual(32);
      // The count of records is "Receipts" (a sale, return, exchange or void each has one), as in the glossary.
      expect(text).toMatch(/^Receipts\s+1$/m);
      expect(text).not.toMatch(/transaction/i);
    }
  });

  it("words the day closing warnings in the glossary's terms: receipts, the server, drop to safe, register", () => {
    for (const [flag, text] of Object.entries({ ...DAY_CLOSING_FLAG_TEXT, ...CASH_APPROVAL_CHECK_TEXT, ...Object.fromEntries(Object.entries(CASH_OWN_APPROVAL_TEXT).map(([k, v]) => [`own_${k}`, v])) })) {
      expect(text, flag).not.toMatch(/transaction|cloud|\bsync|cash in\/out|\btills?\b/i);
      expect(text, flag).not.toMatch(/\bdrop\b(?! to safe)/i);
    }
    expect(DAY_CLOSING_FLAG_TEXT.not_synced).toMatch(/receipts haven't reached the server/);
    expect(DAY_CLOSING_FLAG_TEXT.unapproved_movement).toContain('drop to safe');
  });

  it('has words for every flag, an overlapping or late day included (S1-36)', () => {
    expect(Object.keys(DAY_CLOSING_FLAG_TEXT).sort()).toEqual([...DAY_CLOSING_FLAGS].sort());
    expect(DAY_CLOSING_FLAG_TEXT.overlaps_another_day).toMatch(/another day open at the same time/);
    expect(DAY_CLOSING_FLAG_TEXT.overlaps_another_day).toMatch(/gift card sold for cash/);
  });

  it('has words for S1-39: more receipts than the register counted, a cash record after the close, someone switched off', () => {
    expect(DAY_CLOSING_FLAGS).toEqual(expect.arrayContaining(['more_receipts_than_counted', 'movement_after_close']));
    expect(DAY_CLOSING_FLAG_TEXT.more_receipts_than_counted).toMatch(/more receipts for this day than the register counted when it closed/);
    expect(DAY_CLOSING_FLAG_TEXT.movement_after_close).toMatch(/^A cash in, cash out or drop to safe reached the server after this day closed\./);
    expect(DAY_CLOSING_FLAG_TEXT.unapproved_movement).toMatch(/by a cashier, or by someone switched off,/);
    expect(DAY_CLOSING_FLAG_TEXT.unapproved_close).toMatch(/^A cashier, or someone switched off, closed this day/);
  });

  it("Q257: \"numbers differ\" claims no count of receipts, and \"more receipts\" points at the ones the register didn't count, whatever they are", () => {
    expect(DAY_CLOSING_FLAG_TEXT.numbers_differ).toBe("The register's expected cash differs from the server's. Compare the day closing the register printed with the one on Day closings.");
    expect(DAY_CLOSING_FLAG_TEXT.more_receipts_than_counted).toMatch(/compare the receipts with the day closing the register printed, and check the ones it didn't count\.$/);
    expect(DAY_CLOSING_FLAG_TEXT.more_receipts_than_counted).not.toMatch(/gift card/);
    // The receipts that reached the server after the close, which Day closings names: any kind, a void too.
    const late = { saleId: 's-2', receiptNumber: 'P1-000124', kind: 'void', totalCents: -500, receivedAt: '2026-12-22T22:10:00.000Z' };
    expect(DayClosingReceiptSchema.parse(late)).toEqual(late);
    for (const kind of ['sale', 'return', 'exchange']) expect(DayClosingReceiptSchema.safeParse({ ...late, kind }).success).toBe(true);
    expect(DayClosingReceiptSchema.safeParse({ ...late, kind: 'gift_card' }).success).toBe(false);
    const day = {
      shiftId: '00000000-0000-4000-8000-000000000001',
      registerId: 'reg-1',
      registerName: 'Front register',
      businessDate: '2026-12-22',
      status: 'closed',
      openedAt: '2026-12-22T15:00:00.000Z',
      openedBy: { id: 'm1', name: 'Morgan' },
      closedAt: '2026-12-22T22:00:00.000Z',
      closedBy: { id: 'm1', name: 'Morgan' },
      approvedBy: null,
      openingFloatCents: 10000,
      suggestedFloatCents: null,
      expectedCents: 10000,
      countedCents: 10500,
      overShortCents: 500,
      registerExpectedCents: 10500,
      registerOverShortCents: 0,
      leftInDrawerCents: 10000,
      depositCents: 500,
      cashInCents: 0,
      cashOutCents: 0,
      dropsCents: 0,
      noSaleCount: 0,
      voids: { count: 1, totalCents: 500 },
      transactions: { received: 2, atRegister: 1 },
      netSalesCents: 0,
      closeNote: null,
      managerNote: null,
      managerNoteBy: null,
      managerNoteAt: null,
      flags: ['more_receipts_than_counted'],
    };
    expect(DayClosingSchema.parse({ ...day, receiptsAfterClose: [late] }).receiptsAfterClose).toEqual([late]);
    // A server from before Q257 leaves it out.
    expect(DayClosingSchema.parse(day).receiptsAfterClose).toBeUndefined();
  });

  it('accepts Z reports from registers that predate gift card and deposit lines', () => {
    const z = summarizeShift({ type: 'z', shift, records: [s1], events, count: { closedAt: '2026-11-30T23:00:00.000Z', closedBy: 'm1', countedCents: 15300, leftInDrawerCents: 10000 } });
    const { giftCards: _g, deposits: _d, ...older } = z;
    const parsed = ZReportSchema.parse(older);
    expect(parsed.giftCards).toEqual({ count: 0, soldCents: 0, refundedCents: 0 });
    expect(parsed.deposits).toEqual({ count: 0, takenCents: 0, refundedCents: 0 });
    expect(verifyZReport(parsed)).toEqual([]);
  });

  it("prints each cash drawer line's sign once: in its words, the amount as it is (QC Q154)", () => {
    // QC's day: three cash outs of $20.00, $15.00 and $10.00 printed "- Cash out -$45.00".
    const outs = [2000, 1500, 1000].map((amountCents, i) =>
      ev({ ...base(10 + i, `2026-11-30T19:0${i}:00.000Z`), type: 'movement', kind: 'out', amountCents, reason: 'Supplies' }),
    );
    const z = summarizeShift({ type: 'z', shift, records: [s1, s3, r1], events: [events[0]!, ...outs, events[3]!], count: { closedAt: '2026-11-30T23:00:00.000Z', closedBy: 'm1', countedCents: 15300, leftInDrawerCents: 10000 } });
    expect(z.cash).toMatchObject({ refundsCents: 5208, outCents: 4500, dropsCents: 10000 });
    const lines = receiptToText(shiftReportLines(z, { width: 42 }), 42).split('\n');
    const drawer = lines.slice(lines.indexOf('CASH DRAWER'), lines.findIndex((l) => l.includes('= Expected in drawer')) + 1);
    expect(drawer).toEqual([
      'CASH DRAWER',
      expect.stringMatching(/^ {2}Opening float {2,}\$200\.00$/),
      expect.stringMatching(/^ {2}\+ Cash sales {2,}\$72\.08$/),
      expect.stringMatching(/^ {2}- Cash refunds {2,}\$52\.08$/),
      expect.stringMatching(/^ {2}\+ Cash in {2,}\$0\.00$/),
      expect.stringMatching(/^ {2}- Cash out {2,}\$45\.00$/),
      expect.stringMatching(/^ {2}- Drops to safe {2,}\$100\.00$/),
      expect.stringMatching(/^ {2}= Expected in drawer {2,}\$75\.00$/),
    ]);
    // Read as a sum, the lines give what the drawer should hold.
    expect(20000 + 7208 - 5208 + 0 - 4500 - 10000).toBe(z.cash.expectedCents);
    for (const l of drawer) expect(l, 'no line carries two signs').not.toMatch(/^\s*[-+=].*\s-\$/);
  });

  it('prints a readable Z report', () => {
    const z = summarizeShift({ type: 'z', shift, records: [s1, s2, s3, r1], events, count: { closedAt: '2026-11-30T23:00:00.000Z', closedBy: 'm1', countedCents: 15300, leftInDrawerCents: 10000 } });
    const text = receiptToText(shiftReportLines(z, { width: 42, storeName: 'The Mustard Seed', registerName: 'Front', names: { u1: 'Casey', m1: 'Morgan' } }), 42);
    expect(text).toContain('DAY CLOSING - FINAL TOTALS');
    expect(text).toMatch(/= Expected in drawer\s+\$155\.00/);
    expect(text).toMatch(/SHORT\s+-\$2\.00/);
    expect(text).toMatch(/Deposit\s+\$53\.00/);
    expect(text).toContain('Large bills to the safe (Casey, ok');
    expect(text).toContain('Morgan)');
    expect(text).toMatch(/Opened\s+11\/30\/26 9:00 AM Casey/);
    for (const line of text.split('\n')) expect(line.length).toBeLessThanOrEqual(42);
  });

  it("marks a manager's own request approved on their phone on the printed day closing, as Day closings does (QC Q166)", () => {
    // Morgan's own pay-out, approved on Morgan's own phone (S1-39), and Casey's drop that Morgan approved.
    const own = ev({ ...base(20, '2026-11-30T19:00:00.000Z'), staffUserId: 'm1', type: 'movement', kind: 'out', amountCents: 2500, reason: 'Pay-out to a vendor', approvedBy: 'm1' });
    const drop = events[3]!;
    const z = summarizeShift({ type: 'z', shift, records: [s1], events: [events[0]!, own, drop], count: { closedAt: '2026-11-30T23:00:00.000Z', closedBy: 'm1', countedCents: 10000, leftInDrawerCents: 10000 } });
    const names = { u1: 'Casey Cashier', m1: 'Morgan Manager' };
    // The wrapped lines read as one text again (wrap breaks at spaces).
    const read = (approvals?: Record<string, CashApprovalCheck | null>) => {
      const text = receiptToText(shiftReportLines(z, { width: 42, names, ...(approvals && { approvals }) }), 42);
      for (const line of text.split('\n')) expect(line.length).toBeLessThanOrEqual(42);
      return text.split('\n').map((l) => l.trim()).join(' ');
    };

    // The back office's print knows how the server checked each approval: the screen's own words.
    const printed = read({ [own.id]: 'server', [drop.id]: 'server' });
    expect(printed).toContain('Pay-out to a vendor (Morgan Manager, approved their own request on their phone)');
    expect(printed).not.toContain('Morgan Manager, ok Morgan Manager');
    // Someone else's approval reads as before.
    expect(printed).toContain('Large bills to the safe (Casey Cashier, ok Morgan Manager)');
    expect(read({ [own.id]: 'server_short' })).toContain(`(Morgan Manager, ${CASH_OWN_APPROVAL_TEXT.server_short})`);
    expect(read({ [own.id]: 'server_expired' })).toContain(`(Morgan Manager, ${CASH_OWN_APPROVAL_TEXT.server_expired})`);

    // One place holds the words, for the screen and the print alike.
    expect(CASH_OWN_APPROVAL_TEXT).toEqual({
      server: 'approved their own request on their phone',
      server_short: 'approved their own request on their phone for less than this',
      server_expired: 'approved their own request on their phone over an hour before it arrived',
    });

    // A register's own slip doesn't know how the server checked it, and a PIN isn't a tap on the
    // phone: still marked as the person's own, never as if a second person had looked.
    for (const text of [read(), read({ [own.id]: 'till' }), read({ [own.id]: null })]) {
      expect(text).toContain('Pay-out to a vendor (Morgan Manager, approved their own request)');
      expect(text).not.toContain('Morgan Manager, ok Morgan Manager');
      expect(text).toContain('Large bills to the safe (Casey Cashier, ok Morgan Manager)');
    }
  });
});
