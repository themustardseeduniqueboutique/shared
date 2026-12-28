import { describe, expect, it } from 'vitest';
import { priceCart, type TaxRate } from '../src/pricing.js';
import { SaleRecordSchema, type SaleRecord } from '../src/schemas.js';
import { DEFAULT_LOYALTY_SETTINGS, pointsToReverse, soldNetCents, type LoyaltySettings } from '../src/customers.js';
import { quoteReturnLines } from '../src/returns.js';
import { combineTotals } from '../src/exchange.js';
import { verifySaleRecord } from '../src/verify.js';
import { OriginalPointsSchema, pointsOrigins, receiptPoints, returnedNetForPoints, storeCreditChange, type OriginalPoints } from '../src/loyalty-receipt.js';

const TAX: TaxRate = { id: 'tax', name: 'Tax', ratePpm: 95_000, taxClassIds: ['clothing'] };
const ON: LoyaltySettings = { ...DEFAULT_LOYALTY_SETTINGS, enabled: true };
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const JANE = 'c-jane';
let seq = 0;
const newId = () => `r${++seq}`;

type Item = { lineId: string; variantId: string; quantity: number; unitPriceCents: number; taxClassId: string | null };
const tender = (type: string, amountCents: number, extra: object = {}) => ({ id: `${type}-${amountCents}-${++seq}`, type, amountCents, ...extra });

function sale(n: number, items: Item[], tenders: (total: number) => object[], extra: Partial<SaleRecord> = {}): SaleRecord {
  const p = priceCart(items, [TAX], null);
  return SaleRecordSchema.parse({
    id: ID(n),
    kind: 'sale',
    registerId: 'reg-1',
    receiptNumber: `R1-${String(n).padStart(6, '0')}`,
    staffUserId: 'u1',
    customerId: JANE,
    completedAt: '2026-11-28T18:30:00.000Z',
    lines: p.lines.map((l) => ({ ...l, sku: l.variantId.toUpperCase(), description: l.variantId })),
    taxes: p.taxes,
    ...p.totals,
    tenders: tenders(p.totals.totalCents),
    changeDueCents: 0,
    ...extra,
  });
}

/** A return (or an exchange, with new items) the way the register builds one. */
function returning(n: number, original: SaleRecord, picks: { originalLineId: string; quantity: number }[], opts: { already?: Map<string, number>; items?: Item[]; customerId?: string | null; tenders?: (total: number) => object[] } = {}): SaleRecord {
  const q = quoteReturnLines(original, picks, opts.already ?? new Map(), newId);
  const sold = opts.items?.length ? priceCart(opts.items, [TAX], null) : null;
  const soldPart = (sold?.lines ?? []).map((l) => ({ ...l, sku: l.variantId.toUpperCase(), description: l.variantId }));
  const { kind, ...totals } = combineTotals({ lines: soldPart, taxes: sold?.taxes ?? [] }, { lines: q.lines, taxes: q.taxes });
  const lines = [...soldPart, ...q.lines];
  const signed = kind === 'return' ? -totals.totalCents : totals.totalCents;
  const rec = SaleRecordSchema.parse({
    id: ID(n),
    kind,
    registerId: 'reg-1',
    receiptNumber: `R1-${String(n).padStart(6, '0')}`,
    staffUserId: 'u1',
    customerId: opts.customerId === undefined ? JANE : opts.customerId,
    completedAt: '2026-11-30T18:30:00.000Z',
    lines,
    ...totals,
    tenders: opts.tenders ? opts.tenders(signed) : signed === 0 ? [] : [tender('cash', signed)],
    changeDueCents: 0,
  });
  expect(verifySaleRecord(rec)).toEqual([]);
  return rec;
}

const dress = (q = 2): Item => ({ lineId: 'l-dress', variantId: 'dress', quantity: q, unitPriceCents: 4800, taxClassId: 'clothing' });
const scarf: Item = { lineId: 'l-scarf', variantId: 'scarf', quantity: 1, unitPriceCents: 2000, taxClassId: 'clothing' };
const clearance: Item = { lineId: 'l-clear', variantId: 'clear', quantity: 1, unitPriceCents: 1000, taxClassId: 'clothing' };

/** What the API's receipt lookup says about a receipt's points (as booked when it synced). */
function pointsOf(original: SaleRecord, earned: number, opts: Partial<OriginalPoints> = {}): OriginalPoints {
  const lines = original.lines.filter((l) => !opts.noPointsVariantIds?.includes(l.variantId)).map((l) => l.lineId);
  return OriginalPointsSchema.parse({
    customerId: JANE,
    earned,
    soldNetCents: original.lines.filter((l) => lines.includes(l.lineId)).reduce((a, l) => a + l.netCents, 0),
    lines,
    reversedNetCents: 0,
    noPointsVariantIds: [],
    ...opts,
  });
}

const base = { customerIds: [JANE], settings: ON, noPointsVariantIds: new Set<string>(), originals: new Map(), unsentReturns: [] };

describe('points on the receipt (same rules as the API books them)', () => {
  it('a sale earns 1 point per dollar before tax; points paid with neither earn nor count twice', () => {
    const s = sale(1, [dress(2)], (t) => [tender('cash', t)]); // $96.00 net
    expect(receiptPoints({ ...base, sale: s })).toEqual({ earned: 96, takenBack: 0, redeemed: 0, refunded: 0, net: 96, balanceChange: 96 });
    // $10.00 of it paid with 200 points: earns on $86.00, and the 200 points come off the balance.
    const p = sale(2, [dress(2)], (t) => [tender('points', 1000, { accountId: JANE }), tender('cash', t - 1000)], { pointsRedeemed: 200 });
    expect(receiptPoints({ ...base, sale: p })).toMatchObject({ earned: 86, redeemed: 200, net: 86, balanceChange: -114 });
    // Loyalty off: nothing earned.
    expect(receiptPoints({ ...base, settings: DEFAULT_LOYALTY_SETTINGS, sale: s })).toMatchObject({ earned: 0, net: 0 });
  });

  it('"no points" items earn nothing', () => {
    const s = sale(3, [dress(1), clearance], (t) => [tender('cash', t)]);
    expect(receiptPoints({ ...base, noPointsVariantIds: new Set(['clear']), sale: s })!.earned).toBe(48);
  });

  it('a line sold as final sale earns nothing, whatever the product is marked: the same item at its clearance price and at full price', () => {
    const s = sale(30, [dress(1), { ...clearance, lineId: 'l-clear' }, { ...clearance, lineId: 'l-full', unitPriceCents: 3000 }], (t) => [tender('cash', t)]);
    const said = (clear: boolean | undefined, full: boolean | undefined) => ({
      ...s,
      lines: s.lines.map((l) => (l.lineId === 'l-clear' && clear !== undefined ? { ...l, finalSale: clear } : l.lineId === 'l-full' && full !== undefined ? { ...l, finalSale: full } : l)),
    });
    const marked = new Set(['clear']);
    expect(receiptPoints({ ...base, sale: said(true, false) })!.earned).toBe(48 + 30); // a clearance price on an unmarked item
    expect(receiptPoints({ ...base, finalSaleVariantIds: marked, sale: said(true, false) })!.earned).toBe(48 + 30); // the line's word goes first
    expect(receiptPoints({ ...base, finalSaleVariantIds: marked, sale: said(undefined, undefined) })!.earned).toBe(48); // nothing said: the mark
    expect(receiptPoints({ ...base, noPointsVariantIds: marked, sale: said(false, false) })!.earned).toBe(48); // No points stands on its own
  });

  it('a return takes back what a sale with a clearance line earned: the lines that earned', () => {
    const s = sale(31, [{ ...clearance, lineId: 'l-clear' }, { ...clearance, lineId: 'l-full', unitPriceCents: 3000 }], (t) => [tender('cash', t)]);
    const orig = pointsOf(s, 30, { lines: ['l-full'], soldNetCents: 3000 });
    const back = (n: number, id: string) => receiptPoints({ ...base, sale: returning(n, s, [{ originalLineId: id, quantity: 1 }]), originals: new Map([[s.id, orig]]) })!;
    expect(back(32, 'l-clear').takenBack).toBe(0);
    expect(back(33, 'l-full').takenBack).toBe(30);
  });

  it('a return takes back exactly what those items earned, cumulatively over several returns', () => {
    const s = sale(4, [dress(3)], (t) => [tender('cash', t)]); // $144 net, earned 144
    const orig = pointsOf(s, 144);
    const r1 = returning(5, s, [{ originalLineId: 'l-dress', quantity: 1 }]);
    const p1 = receiptPoints({ ...base, sale: r1, originals: new Map([[s.id, orig]]) })!;
    expect(p1).toMatchObject({ earned: 0, takenBack: 48, net: -48, balanceChange: -48 });
    // The second return is rung while the first hasn't reached the server: it counts as before.
    const r2 = returning(6, s, [{ originalLineId: 'l-dress', quantity: 1 }], { already: new Map([['l-dress', 1]]) });
    const p2 = receiptPoints({ ...base, sale: r2, originals: new Map([[s.id, orig]]), unsentReturns: [r1] })!;
    // Once the server has booked the first one, the lookup reports it instead: same answer.
    const booked = { ...orig, reversedNetCents: returnedNetForPoints(r1, s.id, orig) };
    expect(receiptPoints({ ...base, sale: r2, originals: new Map([[s.id, booked]]) })).toEqual(p2);
    const r3 = returning(7, s, [{ originalLineId: 'l-dress', quantity: 1 }], { already: new Map([['l-dress', 2]]) });
    const p3 = receiptPoints({ ...base, sale: r3, originals: new Map([[s.id, orig]]), unsentReturns: [r1, r2] })!;
    expect(p1.takenBack + p2.takenBack + p3.takenBack).toBe(144);
  });

  it('rounds like the API: thirds of an odd total add back up to it', () => {
    const s = sale(8, [{ ...dress(3), unitPriceCents: 3334 }], (t) => [tender('cash', t)]); // $100.02: 100 points
    const earned = 100;
    const orig = pointsOf(s, earned);
    const taken: number[] = [];
    const done: SaleRecord[] = [];
    for (let i = 0; i < 3; i++) {
      const r = returning(9 + i, s, [{ originalLineId: 'l-dress', quantity: 1 }], { already: new Map([['l-dress', i]]) });
      taken.push(receiptPoints({ ...base, sale: r, originals: new Map([[s.id, orig]]), unsentReturns: done })!.takenBack);
      done.push(r);
    }
    expect(taken.reduce((a, b) => a + b, 0)).toBe(earned);
    expect(taken).toEqual([33, 34, 33]);
    expect(taken[0]).toBe(pointsToReverse({ earned, originalSoldNetCents: soldNetCents(s), returnedBeforeCents: 0, returnedNowCents: 3334 }));
  });

  it('an exchange prints what the new items earn minus what the returned ones take back', () => {
    const s = sale(20, [dress(2)], (t) => [tender('cash', t)]);
    const ex = returning(21, s, [{ originalLineId: 'l-dress', quantity: 1 }], { items: [scarf] });
    expect(receiptPoints({ ...base, sale: ex, originals: new Map([[s.id, pointsOf(s, 96)]]) })).toMatchObject({ earned: 20, takenBack: 48, net: -28, balanceChange: -28 });
  });

  it('a refund given back as points adds them to the balance', () => {
    const s = sale(22, [dress(1)], (t) => [tender('cash', t)]);
    const r = returning(23, s, [{ originalLineId: 'l-dress', quantity: 1 }], { tenders: (t) => [tender('points', t, { accountId: JANE })] });
    const p = receiptPoints({ ...base, sale: r, originals: new Map([[s.id, pointsOf(s, 48)]]) })!;
    // $52.56 back as points at 100 points = $5.00: 1,052 points (rounded up, as the API counts them).
    expect(p).toMatchObject({ takenBack: 48, refunded: 1052, net: -48, balanceChange: 1004 });
  });

  it('older points (lines not recorded) count by the items\' "no points" flags', () => {
    const s = sale(24, [dress(1), clearance], (t) => [tender('cash', t)]);
    const orig = pointsOf(s, 48, { lines: null, noPointsVariantIds: ['clear'], soldNetCents: 4800 });
    const r = returning(25, s, [
      { originalLineId: 'l-dress', quantity: 1 },
      { originalLineId: 'l-clear', quantity: 1 },
    ]);
    expect(returnedNetForPoints(r, s.id, orig)).toBe(4800);
    expect(receiptPoints({ ...base, sale: r, originals: new Map([[s.id, orig]]) })!.takenBack).toBe(48);
  });

  it("leaves the numbers out when they can't be known here", () => {
    const s = sale(26, [dress(1)], (t) => [tender('cash', t)]);
    const r = returning(27, s, [{ originalLineId: 'l-dress', quantity: 1 }]);
    expect(pointsOrigins(r)).toEqual([s.id]);
    // Looked up offline (no points in the answer).
    expect(receiptPoints({ ...base, sale: r })).toBeNull();
    expect(receiptPoints({ ...base, sale: r, originals: new Map([[s.id, undefined]]) })).toBeNull();
    // Someone else earned them (a gift return): their balance changes, not this customer's.
    expect(receiptPoints({ ...base, sale: r, originals: new Map([[s.id, { ...pointsOf(s, 48), customerId: 'c-other' }]]) })).toBeNull();
    // No customer on the sale.
    expect(receiptPoints({ ...base, sale: { ...r, customerId: null }, originals: new Map([[s.id, pointsOf(s, 48)]]) })).toBeNull();
    // The receipt earned nothing (no customer then, or loyalty was off): nothing to take back.
    expect(receiptPoints({ ...base, sale: r, originals: new Map([[s.id, null]]) })).toMatchObject({ takenBack: 0, net: 0 });
    // A merged customer: the lookup names the surviving record, which the register knows from the balances call.
    expect(receiptPoints({ ...base, customerIds: ['c-survivor'], sale: r, originals: new Map([[s.id, { ...pointsOf(s, 48), customerId: 'c-survivor' }]]) })!.takenBack).toBe(48);
  });

  it('store credit: spent comes off, a refund onto it adds', () => {
    const s = sale(28, [dress(1)], (t) => [tender('store_credit', 2000, { accountId: JANE }), tender('cash', t - 2000)]);
    expect(storeCreditChange(s, [JANE])).toEqual({ used: true, changeCents: -2000 });
    const r = returning(29, s, [{ originalLineId: 'l-dress', quantity: 1 }], { tenders: (t) => [tender('store_credit', t, { accountId: JANE })] });
    expect(storeCreditChange(r, [JANE])).toEqual({ used: true, changeCents: 5256 });
    expect(storeCreditChange(sale(30, [dress(1)], (t) => [tender('cash', t)]), [JANE])).toEqual({ used: false, changeCents: 0 });
    // Another customer's credit isn't this customer's balance.
    expect(storeCreditChange({ ...s, tenders: [tender('store_credit', 500, { accountId: 'c-other' })] as SaleRecord['tenders'] }, [JANE])).toEqual({ used: false, changeCents: 0 });
  });
});
