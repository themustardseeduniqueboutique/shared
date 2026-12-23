import { describe, expect, it } from 'vitest';
import { priceCart, type TaxRate } from '../src/pricing.js';
import { SaleRecordSchema, type SaleRecord } from '../src/schemas.js';
import { verifySaleRecord } from '../src/verify.js';
import { buildReceipt, receiptToText } from '../src/receipt.js';
import { applyCash, summarizeTenders } from '../src/tender.js';

const rates: TaxRate[] = [{ id: 'state', name: 'State', ratePpm: 45_000, taxClassIds: ['general'] }];

function makeSale(): SaleRecord {
  const priced = priceCart(
    [
      { lineId: 'l1', variantId: 'v1', quantity: 1, unitPriceCents: 4800, taxClassId: 'general', discount: { kind: 'percent', basisPoints: 2500 } },
      { lineId: 'l2', variantId: 'v2', quantity: 2, unitPriceCents: 1200, taxClassId: 'general' },
    ],
    rates,
  );
  const cash = applyCash(priced.totals.totalCents, 10000);
  return SaleRecordSchema.parse({
    id: '6f1d2b1e-6a59-4d55-9a49-6a2a2a1d9b11',
    kind: 'sale',
    registerId: 'reg-1',
    receiptNumber: 'R1-000001',
    staffUserId: 'u1',
    completedAt: '2026-11-29T18:30:00.000Z',
    lines: priced.lines.map((l) => ({
      ...l,
      sku: `SKU-${l.variantId}`,
      description: `Item ${l.variantId}`,
    })),
    taxes: priced.taxes,
    ...priced.totals,
    tenders: [{ id: 't1', type: 'cash', amountCents: cash.appliedCents }],
    changeDueCents: cash.changeCents,
  });
}

describe('sale record', () => {
  it('a priced sale passes verification', () => {
    expect(verifySaleRecord(makeSale())).toEqual([]);
  });

  it('catches tampered numbers', () => {
    const s = makeSale();
    s.lines[0]!.netCents += 1;
    s.totalCents += 5;
    const problems = verifySaleRecord(s);
    expect(problems).toContain('line l1: net is wrong');
    expect(problems.some((p) => p.startsWith('total'))).toBe(true);
  });

  it('requires a processor reference on card tenders', () => {
    const s = makeSale();
    s.tenders = [{ ...s.tenders[0]!, type: 'card' }];
    s.changeDueCents = 0;
    expect(verifySaleRecord(s)).toContain('tender t1: card tender needs providerId and processorRef');
  });

  it('refuses two payments under one id, as it refuses two lines under one id', () => {
    const s = makeSale();
    const paid = s.tenders[0]!;
    // The cash paid in two parts, both under the first part's id.
    s.tenders = [{ ...paid, amountCents: 1000 }, { ...paid, amountCents: paid.amountCents - 1000 }];
    expect(verifySaleRecord(s)).toEqual(['tender t1: duplicate id']);
    // Two more under it, after a payment of its own: each named.
    s.tenders = [s.tenders[0]!, { ...paid, id: 't2', amountCents: 500 }, { ...paid, amountCents: paid.amountCents - 2000 }, { ...paid, amountCents: 500 }];
    expect(verifySaleRecord(s)).toEqual(['tender t1: duplicate id', 'tender t1: duplicate id']);
    // Each under its own id: nothing to say.
    s.tenders = s.tenders.map((t, i) => ({ ...t, id: `t${i + 1}` }));
    expect(verifySaleRecord(s)).toEqual([]);
    const lines = makeSale();
    lines.lines[1] = { ...lines.lines[1]!, lineId: 'l1' };
    expect(verifySaleRecord(lines)).toContain('line l1: duplicate lineId');
  });

  it('the receipt always shows total discounts', () => {
    const text = receiptToText(buildReceipt(makeSale(), { name: 'Test Store', addressLines: ['1 Main St'] }));
    expect(text).toMatch(/Total discounts\s+\$12\.00/);
    expect(text).toMatch(/TOTAL\s+\$62\.70/);
    expect(text).toMatch(/Change\s+\$37\.30/);
  });
});

describe('tenders', () => {
  it('tracks split payment', () => {
    expect(summarizeTenders(5000, [{ type: 'gift_card', amountCents: 2000 }])).toEqual({
      paidCents: 2000,
      remainingCents: 3000,
      isFullyPaid: false,
    });
    expect(() => summarizeTenders(5000, [{ type: 'cash', amountCents: 6000 }])).toThrow();
    expect(summarizeTenders(-1000, [{ type: 'card', amountCents: -1000 }]).isFullyPaid).toBe(true);
  });

  it('gives change only for cash over the amount due', () => {
    expect(applyCash(1999, 2000)).toEqual({ appliedCents: 1999, changeCents: 1 });
    expect(applyCash(1999, 1000)).toEqual({ appliedCents: 1000, changeCents: 0 });
  });
});
