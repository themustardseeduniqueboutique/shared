import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RECEIPT_TEMPLATE,
  SaleRecordSchema,
  SaleTenderSchema,
  TENDER_TYPES,
  ZReportSchema,
  buildReceipt,
  priceCart,
  receiptToText,
  refundShares,
  shareKeyFor,
  shiftReportLines,
  summarizeShift,
  tenderLabel,
  verifyZReport,
  type SaleRecord,
  type TaxRate,
} from '../src/index.js';

/**
 * Checks as a tender (Erply payment type CHECK, 42 in the last 12 months): the check number is the
 * tender's reference and prints on the receipt; the Z report lists checks for the closer to tick off
 * and never counts them as cash; a refund of a check-paid purchase is its own 'check' share (the
 * register sends it back as cash, store credit or a gift card).
 */

const rates: TaxRate[] = [{ id: 'state', name: 'State', ratePpm: 85_000, taxClassIds: ['general'] }];
const SHIFT = '0b7f4c1e-2d3a-4b5c-8d6e-7f8091a2b3c4';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function sale(n: number, tenders: { type: 'cash' | 'check'; amountCents: number; reference?: string | null }[], at = '2026-11-30T16:00:00.000Z'): SaleRecord {
  const priced = priceCart([{ lineId: `l${n}`, variantId: 'v1', quantity: 1, unitPriceCents: 4800, taxClassId: 'general' }], rates);
  return SaleRecordSchema.parse({
    id: uuid(n),
    kind: 'sale',
    registerId: 'reg-1',
    receiptNumber: `R1-${n}`,
    staffUserId: 'u1',
    completedAt: at,
    lines: priced.lines.map((l) => ({ ...l, sku: 'S', description: 'Dress' })),
    taxes: priced.taxes,
    ...priced.totals,
    tenders: tenders.map((t, i) => ({ id: `t${n}-${i}`, ...t })),
    changeDueCents: 0,
    shiftId: SHIFT,
  });
}

describe('check tender', () => {
  it('is a tender type; the check number is optional and trimmed', () => {
    expect(TENDER_TYPES).toContain('check');
    expect(SaleTenderSchema.parse({ id: 't', type: 'check', amountCents: 5208, reference: ' 1042 ' }).reference).toBe('1042');
    expect(SaleTenderSchema.parse({ id: 't', type: 'check', amountCents: 5208 }).reference).toBeUndefined();
    expect(SaleTenderSchema.safeParse({ id: 't', type: 'check', amountCents: 5208, reference: 'x'.repeat(41) }).success).toBe(false);
    expect(tenderLabel('check')).toBe('Check');
  });

  it('prints "Check #1042" on the receipt (and "Check" without a number)', () => {
    const store = { name: 'Store', addressLines: [] };
    const withNumber = receiptToText(buildReceipt(sale(1, [{ type: 'check', amountCents: 5208, reference: '1042' }]), store, { template: DEFAULT_RECEIPT_TEMPLATE }), 42);
    expect(withNumber).toMatch(/Check #1042\s+\$52\.08/);
    expect(withNumber).not.toMatch(/^Cash\s+\$/m);
    const without = receiptToText(buildReceipt(sale(2, [{ type: 'check', amountCents: 5208 }]), store, { template: DEFAULT_RECEIPT_TEMPLATE }), 42);
    expect(without).toMatch(/^Check\s+\$52\.08/m);
  });

  it('the Z report lists checks in the order taken and never counts them as cash', () => {
    const shift = { id: SHIFT, registerId: 'reg-1', openedAt: '2026-11-30T15:00:00.000Z', openedBy: 'u1', openingFloatCents: 20000 };
    const records = [
      sale(3, [{ type: 'check', amountCents: 5208, reference: '2201' }], '2026-11-30T17:00:00.000Z'),
      sale(4, [{ type: 'cash', amountCents: 5208 }], '2026-11-30T16:30:00.000Z'),
      sale(5, [{ type: 'check', amountCents: 2000 }, { type: 'cash', amountCents: 3208 }], '2026-11-30T16:00:00.000Z'),
    ];
    const z = summarizeShift({ type: 'z', shift, records, events: [], count: { closedAt: '2026-11-30T23:00:00.000Z', closedBy: 'm1', countedCents: 28416, leftInDrawerCents: 20000 } });
    expect(z.cash).toMatchObject({ salesCents: 8416, expectedCents: 28416, overShortCents: 0 });
    expect(z.tenders.find((t) => t.type === 'check')).toEqual({ type: 'check', count: 2, inCents: 7208, outCents: 0, netCents: 7208 });
    expect(z.checks).toEqual([
      { reference: null, amountCents: 2000, at: '2026-11-30T16:00:00.000Z', receiptNumber: 'R1-5' },
      { reference: '2201', amountCents: 5208, at: '2026-11-30T17:00:00.000Z', receiptNumber: 'R1-3' },
    ]);
    expect(verifyZReport(z)).toEqual([]);
    const text = receiptToText(shiftReportLines(z), 42);
    expect(text).toMatch(/Check \(2\)\s+\$72\.08/);
    expect(text).toContain('CHECKS (not in the cash count)');
    expect(text).toMatch(/\(no number\)\s+\$20\.00/);
    expect(text).toMatch(/#2201\s+\$52\.08/);
    expect(text).toMatch(/Checks total\s+\$72\.08/);
    expect(text).toMatch(/= Expected in drawer\s+\$284\.16/);
  });

  it('reports from before checks existed still parse (no checks list)', () => {
    const shift = { id: SHIFT, registerId: 'reg-1', openedAt: '2026-11-30T15:00:00.000Z', openedBy: 'u1', openingFloatCents: 0 };
    const { checks: _drop, ...old } = summarizeShift({ type: 'x', shift, records: [], events: [] });
    expect(ZReportSchema.parse(old).checks).toEqual([]);
  });

  it('a check-paid share of a return is its own share (the register refunds it as cash, credit or a gift card)', () => {
    const t = SaleTenderSchema.parse({ id: 't', type: 'check', amountCents: 5208, reference: '1042' });
    expect(shareKeyFor(t)).toEqual({ key: 'check', type: 'check' });
    const shares = refundShares([{ funding: [{ saleId: uuid(1), tender: t, amountCents: 5208 }], returnedBeforeCents: 0, returnedNowCents: 5208 }]);
    expect(shares).toEqual([expect.objectContaining({ key: 'check', type: 'check', amountCents: 5208 })]);
  });
});
