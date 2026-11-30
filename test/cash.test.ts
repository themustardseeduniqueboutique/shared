import { describe, expect, it } from 'vitest';
import { priceCart, type TaxRate } from '../src/pricing.js';
import { SaleRecordSchema, type SaleRecord } from '../src/schemas.js';
import { applyCash } from '../src/tender.js';
import { receiptToText } from '../src/receipt.js';
import {
  DenominationCountsSchema,
  ShiftEventSchema,
  denominationTotal,
  shiftReportLines,
  summarizeShift,
  verifyShiftEvent,
  verifyZReport,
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

  it('prints a readable Z report', () => {
    const z = summarizeShift({ type: 'z', shift, records: [s1, s2, s3, r1], events, count: { closedAt: '2026-11-30T23:00:00.000Z', closedBy: 'm1', countedCents: 15300, leftInDrawerCents: 10000 } });
    const text = receiptToText(shiftReportLines(z, { width: 42, storeName: 'The Mustard Seed', registerName: 'Front', names: { u1: 'Casey', m1: 'Morgan' } }), 42);
    expect(text).toContain('Z REPORT - DAY CLOSE');
    expect(text).toMatch(/= Expected in drawer\s+\$155\.00/);
    expect(text).toMatch(/SHORT\s+-\$2\.00/);
    expect(text).toMatch(/Deposit\s+\$53\.00/);
    expect(text).toContain('Large bills to the safe (Casey, ok');
    expect(text).toContain('Morgan)');
    expect(text).toMatch(/Opened\s+11\/30\/26 9:00 AM Casey/);
    for (const line of text.split('\n')) expect(line.length).toBeLessThanOrEqual(42);
  });
});
