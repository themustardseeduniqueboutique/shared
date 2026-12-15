import { describe, expect, it } from 'vitest';
import { priceCart, refundForLine, type TaxRate } from '../src/pricing.js';
import { SaleRecordSchema, type SaleRecord } from '../src/schemas.js';
import { verifySaleRecord } from '../src/verify.js';
import { combineTotals } from '../src/exchange.js';
import { buildReceipt, receiptToText } from '../src/receipt.js';
import { fundingOf, giftCardShareKey, lineTaxBreakdown, quoteReturnLines, refundForUnits, refundPartsOf, refundShares, shareKeyFor, UNTRACED_SHARE, type FundingPart, type ReturnedFromReceipt } from '../src/returns.js';
import { isMaskedGiftCardCode, maskGiftCardCode } from '../src/giftcards.js';

// Two rates on clothing, one of them (a "clothing" rate) not on accessories.
const STATE: TaxRate = { id: 'state', name: 'State', ratePpm: 45_000, taxClassIds: ['clothing', 'accessory'] };
const CITY: TaxRate = { id: 'city', name: 'City', ratePpm: 35_000, taxClassIds: ['clothing'] };
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let seq = 0;
const newId = () => `r${++seq}`;

type Item = { lineId: string; variantId: string; quantity: number; unitPriceCents: number; taxClassId: string | null; discount?: { kind: 'percent'; basisPoints: number } };

function sale(n: number, items: Item[], tenders: object[] | ((total: number) => object[]), rates: TaxRate[] = [STATE, CITY], cartDiscount: { kind: 'percent'; basisPoints: number } | null = null): SaleRecord {
  const p = priceCart(items, rates, cartDiscount);
  return SaleRecordSchema.parse({
    id: ID(n),
    kind: 'sale',
    registerId: 'reg-1',
    receiptNumber: `R1-${String(n).padStart(6, '0')}`,
    staffUserId: 'u1',
    completedAt: '2026-11-28T18:30:00.000Z',
    lines: p.lines.map((l) => ({ ...l, sku: l.variantId.toUpperCase(), description: l.variantId })),
    taxes: p.taxes,
    ...p.totals,
    tenders: typeof tenders === 'function' ? tenders(p.totals.totalCents) : tenders,
    changeDueCents: 0,
  });
}

const cash = (amountCents: number, id = 'cash') => ({ id, type: 'cash', amountCents });
const card = (amountCents: number, ref: string, id = `card-${ref}`) => ({ id, type: 'card', amountCents, providerId: 'mock', processorRef: ref, last4: '4242' });
const points = (amountCents: number, customer: string) => ({ id: `pts-${customer}`, type: 'points', amountCents, accountId: customer });

/** A return record from a quote (refund in cash), the way the register builds one. */
function returnRecord(n: number, original: SaleRecord, picks: { originalLineId: string; quantity: number; reason?: string }[], already = new Map<string, number>()): SaleRecord {
  const q = quoteReturnLines(original, picks, already, newId);
  return SaleRecordSchema.parse({
    id: ID(n),
    kind: 'return',
    registerId: 'reg-1',
    receiptNumber: `R1-${String(n).padStart(6, '0')}`,
    staffUserId: 'u1',
    completedAt: '2026-11-30T18:30:00.000Z',
    originalSaleId: original.id,
    lines: q.lines,
    taxes: q.taxes,
    subtotalCents: q.subtotalCents,
    discountTotalCents: q.discountTotalCents,
    taxTotalCents: q.taxTotalCents,
    totalCents: q.totalCents,
    tenders: [cash(-q.totalCents)],
    changeDueCents: 0,
  });
}

describe('tax by rate on each line', () => {
  it('priceCart records each line\'s tax per rate, only for the rates that apply', () => {
    const p = priceCart(
      [
        { lineId: 'a', variantId: 'dress', quantity: 1, unitPriceCents: 4999, taxClassId: 'clothing' },
        { lineId: 'b', variantId: 'belt', quantity: 1, unitPriceCents: 1500, taxClassId: 'accessory' },
        { lineId: 'c', variantId: 'card', quantity: 1, unitPriceCents: 2500, taxClassId: null },
      ],
      [STATE, CITY],
    );
    const [a, b, c] = p.lines;
    expect(a!.taxBreakdown.map((t) => t.taxRateId)).toEqual(['state', 'city']);
    expect(b!.taxBreakdown.map((t) => t.taxRateId)).toEqual(['state']);
    expect(c!.taxBreakdown).toEqual([]);
    for (const l of p.lines) expect(l.taxBreakdown.reduce((s, t) => s + t.taxCents, 0)).toBe(l.taxCents);
    for (const t of p.taxes) expect(p.lines.flatMap((l) => l.taxBreakdown).filter((x) => x.taxRateId === t.taxRateId).reduce((s, x) => s + x.taxCents, 0)).toBe(t.taxCents);
  });

  it('works out the breakdown of an older record (no taxBreakdown) exactly when the classes tell the rates apart', () => {
    const s = sale(1, [
      { lineId: 'a', variantId: 'dress', quantity: 2, unitPriceCents: 4999, taxClassId: 'clothing' },
      { lineId: 'b', variantId: 'belt', quantity: 3, unitPriceCents: 1500, taxClassId: 'accessory' },
    ], (t) => [cash(t)]);
    const exact = new Map(s.lines.map((l) => [l.lineId, l.taxBreakdown]));
    const old = structuredClone(s);
    for (const l of old.lines) l.taxBreakdown = [];
    expect(lineTaxBreakdown(old)).toEqual(exact);
  });

  it('one rate: all of a line\'s tax is that rate\'s', () => {
    const s = sale(2, [{ lineId: 'a', variantId: 'dress', quantity: 1, unitPriceCents: 3333, taxClassId: 'clothing' }], (t) => [cash(t)], [STATE]);
    for (const l of s.lines) l.taxBreakdown = [];
    expect(lineTaxBreakdown(s).get('a')).toEqual([{ taxRateId: 'state', taxCents: s.lines[0]!.taxCents }]);
  });

  it('falls back to proportions when the classes cannot be told apart, still adding up per line', () => {
    // Both classes have the same net, so either could be the one the city rate covered.
    const s = sale(3, [
      { lineId: 'a', variantId: 'dress', quantity: 1, unitPriceCents: 2000, taxClassId: 'clothing' },
      { lineId: 'b', variantId: 'belt', quantity: 1, unitPriceCents: 2000, taxClassId: 'accessory' },
    ], (t) => [cash(t)]);
    for (const l of s.lines) l.taxBreakdown = [];
    const b = lineTaxBreakdown(s);
    for (const l of s.lines) expect(b.get(l.lineId)!.reduce((x, t) => x + t.taxCents, 0)).toBe(l.taxCents);
  });
});

describe('returned tax by rate (QC Q7)', () => {
  const original = () =>
    sale(10, [
      { lineId: 'a', variantId: 'dress', quantity: 3, unitPriceCents: 3333, taxClassId: 'clothing', discount: { kind: 'percent', basisPoints: 1000 } },
      { lineId: 'b', variantId: 'belt', quantity: 1, unitPriceCents: 1500, taxClassId: 'accessory' },
    ], (t) => [cash(t)], [STATE, CITY], { kind: 'percent', basisPoints: 500 });

  it('a belt (accessory) refunds only the state rate, and the tax lines say so', () => {
    const o = original();
    const q = quoteReturnLines(o, [{ originalLineId: 'b', quantity: 1, reason: 'Wrong size' }], new Map(), newId);
    expect(q.taxes.map((t) => t.taxRateId)).toEqual(['state']);
    expect(q.taxes[0]!.taxableCents).toBe(q.lines[0]!.netCents);
    expect(q.lines[0]).toMatchObject({ returned: true, originalSaleId: o.id, originalLineId: 'b', returnReason: 'Wrong size' });
    expect(q.totalCents).toBe(o.lines[1]!.totalCents);
  });

  it('returning every unit over several trips gives back exactly each rate\'s tax', () => {
    const o = original();
    const already = new Map<string, number>();
    const refunded = new Map<string, number>();
    for (const picks of [[{ originalLineId: 'a', quantity: 1 }], [{ originalLineId: 'b', quantity: 1 }, { originalLineId: 'a', quantity: 1 }], [{ originalLineId: 'a', quantity: 1 }]]) {
      const q = quoteReturnLines(o, picks, already, newId);
      for (const t of q.taxes) refunded.set(t.taxRateId, (refunded.get(t.taxRateId) ?? 0) + t.taxCents);
      for (const p of picks) already.set(p.originalLineId, (already.get(p.originalLineId) ?? 0) + p.quantity);
    }
    expect(Object.fromEntries(refunded)).toEqual(Object.fromEntries(o.taxes.map((t) => [t.taxRateId, t.taxCents])));
  });

  it('a return record built from a quote verifies, including the per-rate cross-check', () => {
    const o = original();
    const r = returnRecord(11, o, [{ originalLineId: 'a', quantity: 2 }, { originalLineId: 'b', quantity: 1 }]);
    expect(verifySaleRecord(r)).toEqual([]);
  });

  it('with one rate, per-rate refunds equal refundForLine', () => {
    const o = sale(12, [{ lineId: 'a', variantId: 'dress', quantity: 7, unitPriceCents: 1999, taxClassId: 'clothing' }], (t) => [cash(t)], [STATE]);
    const l = o.lines[0]!;
    for (let prev = 0; prev < 7; prev++) {
      const r = refundForUnits(l, l.taxBreakdown, 1, prev);
      const old = refundForLine(l, 1, prev);
      expect([r.netCents, r.taxCents]).toEqual([old.netCents, old.taxCents]);
    }
  });

  it('refuses more than what is left, items not on the receipt, and returns of returns', () => {
    const o = original();
    expect(() => quoteReturnLines(o, [{ originalLineId: 'a', quantity: 2 }], new Map([['a', 2]]), newId)).toThrow('Only 1 of "dress"');
    expect(() => quoteReturnLines(o, [{ originalLineId: 'b', quantity: 1 }], new Map([['b', 1]]), newId)).toThrow('was already returned');
    expect(() => quoteReturnLines(o, [{ originalLineId: 'zz', quantity: 1 }], new Map(), newId)).toThrow('not on receipt');
    const r = returnRecord(13, o, [{ originalLineId: 'b', quantity: 1 }]);
    expect(() => quoteReturnLines(r, [{ originalLineId: r.lines[0]!.lineId, quantity: 1 }], new Map(), newId)).toThrow('is a return');
    expect(() => quoteReturnLines(o, [], new Map(), newId)).toThrow('Choose at least one item');
  });

  it('verify catches a breakdown that does not add up to the line or the tax lines', () => {
    const o = original();
    const bad = structuredClone(o);
    bad.lines[0]!.taxBreakdown[0]!.taxCents += 1;
    expect(verifySaleRecord(bad)).toContain('line a: tax by rate != line tax');
    const moved = structuredClone(o);
    // Move a cent of tax from one rate to the other on a line: the line still adds up, the rates don't.
    moved.lines[0]!.taxBreakdown[0]!.taxCents += 1;
    moved.lines[0]!.taxBreakdown[1]!.taxCents -= 1;
    expect(verifySaleRecord(moved).some((p) => p.startsWith('tax rate state: lines\' tax'))).toBe(true);
  });

  it('a gift card purchase comes back with its card code (so the API can take the value off the card)', () => {
    const o = SaleRecordSchema.parse({
      ...sale(15, [{ lineId: 'g', variantId: 'giftcard', quantity: 1, unitPriceCents: 2500, taxClassId: null }], [cash(2500)]),
    });
    o.lines[0]!.giftCardCode = 'GIFTCARD00000001';
    const r = returnRecord(16, o, [{ originalLineId: 'g', quantity: 1 }]);
    expect(r.lines[0]).toMatchObject({ variantId: 'giftcard', giftCardCode: 'GIFTCARD00000001', returned: true, totalCents: 2500 });
    expect(verifySaleRecord(r)).toEqual([]);
  });

  it('the receipt prints each returned item\'s reason', () => {
    const o = original();
    const r = returnRecord(14, o, [{ originalLineId: 'b', quantity: 1, reason: 'Defective or damaged' }]);
    expect(receiptToText(buildReceipt(r, { name: 'Store', addressLines: [] }))).toContain('Reason: Defective or damaged');
  });
});

describe('where a refund goes', () => {
  it('a sale is paid for by its payments', () => {
    const s = sale(20, [{ lineId: 'a', variantId: 'dress', quantity: 2, unitPriceCents: 5000, taxClassId: null }], [card(6000, 'REF-1'), cash(4000)]);
    expect(fundingOf(s, () => null).map((p) => [p.tender?.type, p.amountCents])).toEqual([
      ['card', 6000],
      ['cash', 4000],
    ]);
  });

  it('several partial returns give each payment back exactly what it paid', () => {
    const s = sale(21, [{ lineId: 'a', variantId: 'dress', quantity: 3, unitPriceCents: 3333, taxClassId: null }], [card(5000, 'REF-2'), points(1999, 'cust-1'), cash(3000)]);
    const funding = fundingOf(s, () => null);
    const got = new Map<string, number>();
    let before = 0;
    for (const now of [3333, 3333, 3333]) {
      for (const sh of refundShares([{ funding, returnedBeforeCents: before, returnedNowCents: now }])) got.set(sh.key, (got.get(sh.key) ?? 0) + sh.amountCents);
      before += now;
    }
    expect(Object.fromEntries(got)).toEqual({ 'card:REF-2': 5000, 'points:cust-1': 1999, cash: 3000 });
  });

  it('rounding never puts more on cash than the exact share (a missing cent goes to points first)', () => {
    const funding: FundingPart[] = [
      { saleId: ID(1), tender: SaleRecordSchema.shape.tenders.element.parse(points(1001, 'c1')), amountCents: 1001 },
      { saleId: ID(1), tender: SaleRecordSchema.shape.tenders.element.parse(cash(999)), amountCents: 999 },
    ];
    const shares = refundShares([{ funding, returnedBeforeCents: 0, returnedNowCents: 1000 }]);
    const byKey = Object.fromEntries(shares.map((s) => [s.key, s.amountCents]));
    expect(byKey.cash).toBeLessThanOrEqual(Math.ceil((1000 * 999) / 2000));
    expect(byKey['points:c1']! + byKey.cash!).toBe(1000);
  });

  it('an exchange is paid for by its own payment plus the returned items\' original payments', () => {
    const s = sale(22, [{ lineId: 'a', variantId: 'dress', quantity: 1, unitPriceCents: 5000, taxClassId: null }], [card(5000, 'REF-3')]);
    // Exchange: dress back ($50, paid by card), new coat $80, customer pays $30 cash.
    const back = quoteReturnLines(s, [{ originalLineId: 'a', quantity: 1 }], new Map(), newId);
    const sold = priceCart([{ lineId: 'n', variantId: 'coat', quantity: 1, unitPriceCents: 8000, taxClassId: null }], []);
    const t = combineTotals(sold, back);
    const x = SaleRecordSchema.parse({
      ...s,
      id: ID(23),
      kind: t.kind,
      receiptNumber: 'R1-000023',
      lines: [...sold.lines.map((l) => ({ ...l, sku: 'COAT', description: 'coat' })), ...back.lines],
      taxes: t.taxes,
      subtotalCents: t.subtotalCents,
      discountTotalCents: t.discountTotalCents,
      taxTotalCents: t.taxTotalCents,
      totalCents: t.totalCents,
      tenders: [cash(3000)],
    });
    expect(verifySaleRecord(x)).toEqual([]);
    const f = fundingOf(x, (id) => (id === s.id ? s : null));
    expect(f.map((p) => [p.saleId, p.tender?.type, p.amountCents])).toEqual([
      [x.id, 'cash', 3000],
      [s.id, 'card', 5000],
    ]);
    // Without the original, the carried part can't be traced.
    expect(fundingOf(x, () => null).find((p) => p.tender === null)?.amountCents).toBe(5000);
  });

  it("refundPartsOf is refundShares one payment at a time: same cents, rounding settled the same way (the API's points-back trace)", () => {
    const pay = (t: object, saleId = ID(1)) => {
      const tender = SaleRecordSchema.shape.tenders.element.parse(t);
      return { saleId, tender, amountCents: tender.amountCents };
    };
    // 400 random receipts and trips: grouped by key, the parts are exactly refundShares' shares.
    let seed = 0x5eed82;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    for (let i = 0; i < 400; i++) {
      const funding: FundingPart[] = [pay(points(1 + rnd(3000), 'c1')), pay(cash(1 + rnd(5000))), pay(card(1 + rnd(5000), 'REF-9')), pay(points(1 + rnd(900), 'c2'), ID(2))];
      const value = funding.reduce((a, p) => a + p.amountCents, 0);
      const r: ReturnedFromReceipt = { funding, returnedBeforeCents: rnd(value), returnedNowCents: 1 + rnd(value) };
      const grouped = new Map<string, number>();
      for (const x of refundPartsOf(r)) {
        const key = x.part?.tender?.type === 'points' ? `points:${x.part.tender.accountId}` : (x.part?.tender?.type ?? 'untraced');
        const k = key === 'card' ? 'card:REF-9' : key;
        grouped.set(k, (grouped.get(k) ?? 0) + x.cents);
      }
      expect(Object.fromEntries(grouped)).toEqual(Object.fromEntries(refundShares([r]).map((sh) => [sh.key, sh.amountCents])));
    }
    // More back than the receipt was worth: the extra is the untraced part.
    const f: FundingPart[] = [pay(points(500, 'c1')), pay(cash(1500))];
    expect(refundPartsOf({ funding: f, returnedBeforeCents: 1500, returnedNowCents: 800 }).map((x) => [x.part?.tender?.type ?? null, x.cents])).toEqual([
      [null, 300],
      ['points', 125],
      ['cash', 375],
    ]);
    expect(refundPartsOf({ funding: f, returnedBeforeCents: 0, returnedNowCents: 0 })).toEqual([]);
  });

  it('E-14 S1-24: each gift card payment is its own share, named by its payment, so two cards ending the same way never merge', () => {
    // What a store register sees on another register's receipt: only each card's last 4.
    const gc = (amountCents: number, id: string, accountId: string) => ({ id, type: 'gift_card', amountCents, accountId });
    const s = sale(25, [{ lineId: 'a', variantId: 'dress', quantity: 1, unitPriceCents: 6000, taxClassId: null }], [gc(2500, 'gc-a', '****1234'), gc(3500, 'gc-b', '****1234')]);
    const shares = refundShares([{ funding: fundingOf(s, () => null), returnedBeforeCents: 0, returnedNowCents: 6000 }]);
    expect(shares.map((sh) => [sh.key, sh.amountCents, sh.originalTender])).toEqual([
      [giftCardShareKey(s.id, 'gc-a'), 2500, { saleId: s.id, tenderId: 'gc-a' }],
      [giftCardShareKey(s.id, 'gc-b'), 3500, { saleId: s.id, tenderId: 'gc-b' }],
    ]);
    expect(giftCardShareKey(s.id, 'gc-a')).toBe(`gift_card:${s.id}:gc-a`);
    // The same card on two receipts in one return: two shares, each naming its own payment.
    const t = sale(26, [{ lineId: 'a', variantId: 'belt', quantity: 1, unitPriceCents: 1000, taxClassId: null }], [gc(1000, 'gc-a', '****1234')]);
    const two = refundShares([
      { funding: fundingOf(s, () => null), returnedBeforeCents: 0, returnedNowCents: 2500 },
      { funding: fundingOf(t, () => null), returnedBeforeCents: 0, returnedNowCents: 1000 },
    ]);
    expect(two.map((sh) => sh.originalTender)).toEqual([
      { saleId: s.id, tenderId: 'gc-a' },
      { saleId: s.id, tenderId: 'gc-b' },
      { saleId: t.id, tenderId: 'gc-a' },
    ]);
    // Without a receipt (a payment on its own) it groups by the number, as before; other kinds unchanged.
    const lone = SaleRecordSchema.shape.tenders.element.parse(gc(100, 'gc-x', 'GC12345678'));
    expect(shareKeyFor(lone)).toEqual({ key: 'gift_card:GC12345678', type: 'gift_card' });
    expect(shareKeyFor(SaleRecordSchema.shape.tenders.element.parse(points(100, 'c1')), s.id)).toEqual({ key: 'points:c1', type: 'points' });
  });

  it('E-14 S1-24: a refund tender can name the payment it goes back to, and a masked number is never a card', () => {
    const t = SaleRecordSchema.shape.tenders.element.parse({ id: 'r1', type: 'gift_card', amountCents: -2500, accountId: '****1234', originalTender: { saleId: ID(25), tenderId: 'gc-a' } });
    expect(t.originalTender).toEqual({ saleId: ID(25), tenderId: 'gc-a' });
    expect(SaleRecordSchema.shape.tenders.element.parse({ id: 'r2', type: 'cash', amountCents: -100 }).originalTender).toBeUndefined();
    expect(isMaskedGiftCardCode('****1234')).toBe(true);
    expect(isMaskedGiftCardCode(maskGiftCardCode('GC00001111222233334444'))).toBe(true);
    expect(isMaskedGiftCardCode('GC00001111222233334444')).toBe(false);
    expect(isMaskedGiftCardCode('6111-2222-3333-4444')).toBe(false);
  });

  it('no-receipt returns and untraceable value go to the "other" share', () => {
    const shares = refundShares([], 2500);
    expect(shares).toEqual([{ key: 'other', type: 'other', tender: null, saleIds: [], amountCents: 2500 }]);
  });

  it('records carry manager approvals (default none)', () => {
    const s = sale(24, [{ lineId: 'a', variantId: 'dress', quantity: 1, unitPriceCents: 100, taxClassId: null }], [cash(100)]);
    expect(s.approvals).toEqual([]);
    const withApproval = SaleRecordSchema.parse({ ...s, approvals: [{ action: 'refund_tender_change', approvedBy: 'mgr-1' }] });
    expect(withApproval.approvals[0]).toEqual({ action: 'refund_tender_change', approvedBy: 'mgr-1', reason: null });
  });
});

describe('QC Q169: an exchange is followed back to the receipt that took the money, however many came between', () => {
  /** A $100.00 coat (no tax) paid by card. */
  const coatSale = (n: number) => sale(n, [{ lineId: 'a', variantId: 'coat', quantity: 1, unitPriceCents: 10000, taxClassId: null }], [card(10000, `REF-Q169-${n}`)], []);
  /** An even exchange: `prev`'s coat (its line `lineId`) comes back and the same coat goes out, nothing paid. */
  function evenExchange(n: number, prev: SaleRecord, lineId: string, back = quoteReturnLines(prev, [{ originalLineId: lineId, quantity: 1 }], new Map(), newId)): SaleRecord {
    const sold = priceCart([{ lineId: `x${n}`, variantId: 'coat', quantity: 1, unitPriceCents: 10000, taxClassId: null }], []);
    const t = combineTotals(sold, back);
    const x = SaleRecordSchema.parse({
      ...prev,
      id: ID(n),
      kind: t.kind,
      receiptNumber: `R1-${String(n).padStart(6, '0')}`,
      lines: [...sold.lines.map((l) => ({ ...l, sku: 'COAT', description: 'coat' })), ...back.lines],
      taxes: t.taxes,
      subtotalCents: t.subtotalCents,
      discountTotalCents: t.discountTotalCents,
      taxTotalCents: t.taxTotalCents,
      totalCents: t.totalCents,
      tenders: [],
    });
    expect(verifySaleRecord(x)).toEqual([]);
    return x;
  }
  /** The card sale and `n` even exchanges of its coat, each from the one before; the last is what the customer holds. */
  function chain(start: number, n: number) {
    const paid = coatSale(start);
    const records = [paid];
    for (let i = 1; i <= n; i++) records.push(evenExchange(start + i, records[i - 1]!, i === 1 ? 'a' : `x${start + i - 1}`));
    const byId = new Map(records.map((r) => [r.id, r]));
    return { paid, last: records[records.length - 1]!, byId, resolve: (id: string) => byId.get(id) ?? null };
  }
  const parts = (f: readonly FundingPart[]) => f.map((p) => [p.saleId, p.tender?.type ?? null, p.amountCents]);

  it("QC's table: 1, 4, 5 and 6 even exchanges, and 20, all trace the coat to the card that paid for it", () => {
    for (const [i, n] of [1, 4, 5, 6, 20].entries()) {
      const { paid, last, resolve } = chain(1000 + i * 100, n);
      expect(parts(fundingOf(last, resolve)), `${n} exchanges`).toEqual([[paid.id, 'card', 10000]]);
      // Returned for cash: all of it is the card's share, none of it free for cash.
      const shares = refundShares([{ funding: fundingOf(last, resolve), returnedBeforeCents: 0, returnedNowCents: 10000 }]);
      expect(shares.map((sh) => [sh.key, sh.type, sh.amountCents]), `${n} exchanges`).toEqual([[`card:REF-Q169-${1000 + i * 100}`, 'card', 10000]]);
    }
  });

  it('a broken chain: the link that is missing (and only it) is untraced, its own share apart from no-receipt value', () => {
    const { byId, last } = chain(2000, 6);
    // The third exchange isn't available (another register's receipt, offline): the coat can't be traced past it.
    const third = ID(2003);
    const f = fundingOf(last, (id) => (id === third ? null : (byId.get(id) ?? null)));
    expect(parts(f)).toEqual([[third, null, 10000]]);
    const shares = refundShares([{ funding: f, returnedBeforeCents: 0, returnedNowCents: 10000 }], 2500);
    expect(shares.map((sh) => [sh.key, sh.type, sh.tender, sh.saleIds, sh.amountCents])).toEqual([
      [UNTRACED_SHARE.key, 'untraced', null, [third], 10000],
      // Items without a receipt (or an Erply receipt) keep the 'other' share and their own rules.
      ['other', 'other', null, [], 2500],
    ]);
    // An item exchanged from one returned without a receipt: untraced too.
    const noReceipt = quoteReturnLines(coatSale(2100), [{ originalLineId: 'a', quantity: 1 }], new Map(), newId);
    const loose = evenExchange(2101, coatSale(2100), 'a', { ...noReceipt, lines: noReceipt.lines.map((l) => ({ ...l, originalSaleId: null, originalLineId: null })) });
    expect(parts(fundingOf(loose, () => null))).toEqual([[loose.id, null, 10000]]);
    expect(refundShares([{ funding: fundingOf(loose, () => null), returnedBeforeCents: 0, returnedNowCents: 10000 }]).map((sh) => sh.type)).toEqual(['untraced']);
  });

  it('a loop (exchanges that lead back round to a receipt in the chain) stops, untraced, without running forever', () => {
    const { paid, byId } = chain(3000, 3);
    // A damaged record: the card sale now reads as an exchange taking back the third exchange's coat.
    const third = byId.get(ID(3003))!;
    const looped = evenExchange(3000, third, 'x3003');
    byId.set(paid.id, looped);
    let calls = 0;
    const f = fundingOf(third, (id) => {
      calls++;
      return byId.get(id) ?? null;
    });
    // Third -> second -> first -> the "sale" -> third again: the loop is the untraced part.
    expect(parts(f)).toEqual([[third.id, null, 10000]]);
    expect(calls).toBeLessThan(10);
    expect(refundShares([{ funding: f, returnedBeforeCents: 0, returnedNowCents: 10000 }]).map((sh) => [sh.type, sh.amountCents])).toEqual([['untraced', 10000]]);
  });

  it('each receipt is worked out once, so a chain that branches and joins again stays quick', () => {
    // Every exchange takes back two coats from the one before (both bought on it) and sells two: 16 levels
    // of that is 65,536 paths, but 17 receipts, each looked up once.
    const two = (n: number) => sale(n, [{ lineId: 'a', variantId: 'coat', quantity: 2, unitPriceCents: 10000, taxClassId: null }], [card(20000, 'REF-TWO')], []);
    const records: SaleRecord[] = [two(4000)];
    for (let i = 1; i <= 16; i++) {
      const prev = records[i - 1]!;
      const line = prev.lines.find((l) => !l.returned)!;
      const back = quoteReturnLines(prev, [{ originalLineId: line.lineId, quantity: 2 }], new Map(), newId);
      // Split into two returned lines of one coat each (two picks of the same line).
      const half = quoteReturnLines(prev, [{ originalLineId: line.lineId, quantity: 1 }], new Map(), newId);
      const other = quoteReturnLines(prev, [{ originalLineId: line.lineId, quantity: 1 }], new Map([[line.lineId, 1]]), newId);
      expect(half.totalCents + other.totalCents).toBe(back.totalCents);
      const sold = priceCart([{ lineId: `y${i}`, variantId: 'coat', quantity: 2, unitPriceCents: 10000, taxClassId: null }], []);
      const t = combineTotals(sold, back);
      records.push(
        SaleRecordSchema.parse({
          ...prev,
          id: ID(4000 + i),
          kind: t.kind,
          receiptNumber: `R1-${String(4000 + i).padStart(6, '0')}`,
          lines: [...sold.lines.map((l) => ({ ...l, sku: 'COAT', description: 'coat' })), ...half.lines, ...other.lines],
          taxes: t.taxes,
          subtotalCents: t.subtotalCents,
          discountTotalCents: t.discountTotalCents,
          taxTotalCents: t.taxTotalCents,
          totalCents: t.totalCents,
          tenders: [],
        }),
      );
    }
    const byId = new Map(records.map((r) => [r.id, r]));
    let calls = 0;
    const f = fundingOf(records[16]!, (id) => {
      calls++;
      return byId.get(id) ?? null;
    });
    expect(parts(f)).toEqual([[records[0]!.id, 'card', 20000]]);
    expect(calls).toBe(16);
  });
});
