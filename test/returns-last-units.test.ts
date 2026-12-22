import { describe, expect, it } from 'vitest';
import { priceCart, refundForLine, type Discount, type TaxRate } from '../src/pricing.js';
import { SaleRecordSchema, type SaleRecord } from '../src/schemas.js';
import { verifySaleRecord } from '../src/verify.js';
import { addRefunded, LineRefundedSchema, lineTaxBreakdown, quoteReturnLines, refundForUnits, refundLeftForUnits, type LineRefunded, type ReturnQuote } from '../src/returns.js';

/**
 * UN-107: a line's units come back in several returns, each refunding its share by units, rounded. A register that
 * couldn't see the other registers' returns refunds the least share (QC Q213), so once every unit is back the line
 * could have refunded up to a cent per amount (the net, each tax rate) less than was paid. The last units now take
 * what is left of each amount, from what the earlier returns actually refunded (`refunded`).
 */

// Made-up rates: 9.5% on everything in class "a", 5% on class "b", both on class "ab".
const RATE95: TaxRate = { id: 'r95', name: 'Rate 9.5%', ratePpm: 95_000, taxClassIds: ['a', 'ab'] };
const RATE5: TaxRate = { id: 'r5', name: 'Rate 5%', ratePpm: 50_000, taxClassIds: ['b', 'ab'] };
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let seq = 0;
const newId = () => `q${++seq}`;

function sale(quantity: number, unitPriceCents: number, discount: Discount | null, taxClassId: string, cartDiscount: Discount | null = null, pointsCents = 0): SaleRecord {
  const p = priceCart([{ lineId: 'l1', variantId: 'tee', quantity, unitPriceCents, taxClassId, discount }], [RATE95, RATE5], cartDiscount);
  const lines = p.lines.map((l) => ({ ...l, sku: 'TEE', description: 'Tee' }));
  return SaleRecordSchema.parse({
    id: ID(1),
    kind: 'sale',
    registerId: 'reg-1',
    receiptNumber: 'QA-000107',
    staffUserId: 'u1',
    completedAt: '2026-12-20T18:30:00.000Z',
    // Points spent as a discount (M-22) are part of the line's discounts; made up here by moving some of the
    // order discount to points, which leaves the net and tax as priced.
    lines: pointsCents ? lines.map((l) => ({ ...l, cartDiscountCents: l.cartDiscountCents - pointsCents, pointsDiscountCents: pointsCents })) : lines,
    taxes: p.taxes,
    ...p.totals,
    tenders: [{ id: 'cash', type: 'cash', amountCents: p.totals.totalCents }],
    changeDueCents: 0,
  });
}

/** A return record from a quote, refunded in cash, the way a register builds one. */
function returnRecord(original: SaleRecord, q: ReturnQuote): SaleRecord {
  return SaleRecordSchema.parse({
    id: ID(++seq + 100),
    kind: 'return',
    registerId: 'reg-2',
    receiptNumber: `R2-${String(seq).padStart(6, '0')}`,
    staffUserId: 'u1',
    completedAt: '2026-12-21T18:30:00.000Z',
    originalSaleId: original.id,
    lines: q.lines,
    taxes: q.taxes,
    subtotalCents: q.subtotalCents,
    discountTotalCents: q.discountTotalCents,
    taxTotalCents: q.taxTotalCents,
    totalCents: q.totalCents,
    tenders: [{ id: 'cash', type: 'cash', amountCents: -q.totalCents }],
    changeDueCents: 0,
  });
}

/** What the server has taken back from the line so far, as its books have it. */
interface Server {
  refunded: LineRefunded | undefined;
}
const newServer = (): Server => ({ refunded: undefined });
const count = (s: Server) => s.refunded?.qty ?? 0;

/**
 * The api's check of one returned line (api `src/returns.ts`): a refund over the share at the server's count is
 * refused, except that the last units may take what is left of the line's net and total (not after an earlier
 * return kept a fee: `feeKept`); and the line's refunds may never add up to more than it cost.
 */
function serverRefuses(original: SaleRecord, line: SaleRecord['lines'][number], server: Server): string | null {
  const ol = original.lines[0]!;
  const prev = server.refunded ?? { qty: 0, netCents: 0, taxCents: 0 };
  const breakdown = lineTaxBreakdown(original).get('l1') ?? [];
  const byRate = refundForUnits(ol, breakdown, line.quantity, prev.qty);
  const plain = refundForLine(ol, line.quantity, prev.qty);
  let maxNet = byRate.netCents;
  let maxTotal = Math.max(byRate.totalCents, plain.totalCents);
  if (prev.qty + line.quantity === ol.quantity && !server.refunded?.feeKept) {
    maxNet = Math.max(maxNet, ol.netCents - prev.netCents);
    maxTotal = Math.max(maxTotal, ol.totalCents - (prev.netCents + prev.taxCents));
  }
  if (line.netCents > maxNet || line.totalCents > maxTotal) return `refund ${line.totalCents} is more than the ${maxTotal} paid for these units`;
  if (prev.netCents + prev.taxCents + line.totalCents > ol.totalCents) return `refunds would add up to more than the ${ol.totalCents} it cost`;
  return null;
}

const take = (server: Server, line: SaleRecord['lines'][number]) => {
  server.refunded = addRefunded(server.refunded, line);
};
const pick = (quantity: number) => [{ originalLineId: 'l1', quantity }];
const refundedMap = (s: Server) => new Map(s.refunded ? [['l1', s.refunded]] : []);
const alreadyMap = (s: Server) => new Map(count(s) ? [['l1', count(s)]] : []);
const rateTax = (r: LineRefunded | undefined, rate: string) => r?.taxes?.find((t) => t.taxRateId === rate)?.taxCents ?? 0;

describe('UN-107: the last units of a line take what is left of each amount', () => {
  it("QC's sale: one tee back offline (the least share), then the last one online: $50.18 back in all, the net and tax exact", () => {
    const original = sale(2, 2347, { kind: 'amount', cents: 111 }, 'a');
    expect(original.totalCents).toBe(5018);
    const server = newServer();
    // Till A, offline, takes one tee back: the least share for any count ($25.08), and sends it.
    const a = quoteReturnLines(original, pick(1), new Map(), newId, { othersUnknown: true });
    expect(a.totalCents).toBe(2508);
    expect(serverRefuses(original, a.lines[0]!, server)).toBeNull();
    take(server, a.lines[0]!);
    // Till B, online, takes the last tee back. By units it would be the second unit's share, $25.08 again, and a cent
    // of net and a cent of tax would never come back (the control).
    const byUnits = quoteReturnLines(original, pick(1), alreadyMap(server), newId);
    expect([byUnits.lines[0]!.netCents, byUnits.lines[0]!.taxCents, byUnits.totalCents]).toEqual([2291, 217, 2508]);
    // From what came back before: what is left, $25.10.
    const b = quoteReturnLines(original, pick(1), alreadyMap(server), newId, { refunded: refundedMap(server) });
    expect([b.lines[0]!.netCents, b.lines[0]!.taxCents, b.totalCents]).toEqual([2292, 218, 2510]);
    expect(b.taxes).toEqual([{ taxRateId: 'r95', name: 'Rate 9.5%', ratePpm: 95_000, taxableCents: 2292, taxCents: 218 }]);
    expect(serverRefuses(original, b.lines[0]!, server)).toBeNull();
    take(server, b.lines[0]!);
    const ol = original.lines[0]!;
    expect(server.refunded).toEqual({
      qty: 2,
      netCents: ol.netCents,
      taxCents: ol.taxCents,
      taxes: [{ taxRateId: 'r95', taxCents: ol.taxCents }],
      lineDiscountCents: ol.lineDiscountCents,
      cartDiscountCents: ol.cartDiscountCents,
      pointsDiscountCents: 0,
    });
    // B's record is a sound record: its net and discounts make up the tee's price.
    expect(verifySaleRecord(returnRecord(original, b))).toEqual([]);
    // The server before this change refused B's: over the second unit's share (the control for the api's half).
    const old = refundForUnits(ol, lineTaxBreakdown(original).get('l1')!, 1, 1);
    expect(b.lines[0]!.netCents).toBeGreaterThan(old.netCents);
  });

  it('takes each tax rate and each discount on its own, the points share included', () => {
    // 3 at $19.99, 3 cents off the line, 10% off the order, both rates; 25 cents of the order discount paid in points.
    const original = sale(3, 1999, { kind: 'amount', cents: 3 }, 'ab', { kind: 'percent', basisPoints: 1000 }, 25);
    const ol = original.lines[0]!;
    const breakdown = lineTaxBreakdown(original).get('l1')!;
    expect(breakdown).toHaveLength(2);
    const server = newServer();
    // Two units back one at a time, each offline (the least share), then the last.
    for (let i = 0; i < 2; i++) {
      const q = quoteReturnLines(original, pick(1), alreadyMap(server), newId, { othersUnknown: true });
      expect(serverRefuses(original, q.lines[0]!, server)).toBeNull();
      take(server, q.lines[0]!);
    }
    const before = server.refunded!;
    const last = quoteReturnLines(original, pick(1), alreadyMap(server), newId, { refunded: refundedMap(server) }).lines[0]!;
    expect(last.netCents).toBe(ol.netCents - before.netCents);
    for (const rate of ['r95', 'r5']) expect(last.taxBreakdown.find((t) => t.taxRateId === rate)!.taxCents).toBe(breakdown.find((t) => t.taxRateId === rate)!.taxCents - rateTax(before, rate));
    expect(last.lineDiscountCents).toBe(ol.lineDiscountCents - before.lineDiscountCents);
    expect(last.cartDiscountCents).toBe(ol.cartDiscountCents - before.cartDiscountCents);
    expect(last.pointsDiscountCents).toBe(25 - before.pointsDiscountCents);
    expect(serverRefuses(original, last, server)).toBeNull();
    take(server, last);
    expect(server.refunded).toMatchObject({ qty: 3, netCents: ol.netCents, taxCents: ol.taxCents, lineDiscountCents: ol.lineDiscountCents, cartDiscountCents: ol.cartDiscountCents, pointsDiscountCents: 25 });
    for (const t of breakdown) expect(rateTax(server.refunded, t.taxRateId)).toBe(t.taxCents);
  });

  it('two picks from the line on one record: the last of them takes what is left after the first', () => {
    const original = sale(3, 2347, { kind: 'amount', cents: 111 }, 'ab');
    const ol = original.lines[0]!;
    const server = newServer();
    const first = quoteReturnLines(original, pick(1), new Map(), newId, { othersUnknown: true });
    take(server, first.lines[0]!);
    const both = quoteReturnLines(original, [...pick(1), ...pick(1)], alreadyMap(server), newId, { refunded: refundedMap(server) });
    for (const l of both.lines) {
      expect(serverRefuses(original, l, server)).toBeNull();
      take(server, l);
    }
    expect(server.refunded).toMatchObject({ qty: 3, netCents: ol.netCents, taxCents: ol.taxCents });
  });

  it("is the share by units when what came back before isn't known, doesn't match the count, or doesn't fit the line", () => {
    const original = sale(2, 2347, { kind: 'amount', cents: 111 }, 'ab');
    const ol = original.lines[0]!;
    const breakdown = lineTaxBreakdown(original).get('l1')!;
    const first = quoteReturnLines(original, pick(1), new Map(), newId, { othersUnknown: true }).lines[0]!;
    const before = addRefunded(undefined, first);
    const share = refundForUnits(ol, breakdown, 1, 1);
    const strip = (q: ReturnQuote) => q.lines.map(({ lineId: _, ...l }) => l);
    const byUnits = strip(quoteReturnLines(original, pick(1), new Map([['l1', 1]]), newId));
    expect(byUnits[0]!.netCents).toBe(share.netCents);
    // Nothing given (an older server): by units.
    expect(strip(quoteReturnLines(original, pick(1), new Map([['l1', 1]]), newId, { refunded: new Map() }))).toEqual(byUnits);
    // A count that isn't the one returned: by units.
    expect(strip(quoteReturnLines(original, pick(1), new Map([['l1', 1]]), newId, { refunded: new Map([['l1', { ...before, qty: 0 }]]) }))).toEqual(byUnits);
    // What came back names more units than the count returned (they disagree): by units, not what is left.
    const threeOfThem = sale(3, 2347, { kind: 'amount', cents: 111 }, 'ab');
    const twoBack = [1, 2].reduce<LineRefunded | undefined>((so, n) => addRefunded(so, quoteReturnLines(threeOfThem, pick(1), new Map(n > 1 ? [['l1', 1]] : []), newId).lines[0]!), undefined)!;
    expect(twoBack.qty).toBe(2);
    expect(strip(quoteReturnLines(threeOfThem, pick(1), new Map([['l1', 1]]), newId, { refunded: new Map([['l1', twoBack]]) }))).toEqual(strip(quoteReturnLines(threeOfThem, pick(1), new Map([['l1', 1]]), newId)));
    // Not the last units: the share (and the least share offline), whatever came back before.
    const three = sale(3, 2347, { kind: 'amount', cents: 111 }, 'ab');
    const firstOfThree = addRefunded(undefined, quoteReturnLines(three, pick(1), new Map(), newId).lines[0]!);
    expect(strip(quoteReturnLines(three, pick(1), new Map([['l1', 1]]), newId, { refunded: new Map([['l1', firstOfThree]]) }))).toEqual(strip(quoteReturnLines(three, pick(1), new Map([['l1', 1]]), newId)));
    // What is left, worked out directly, and the cases that don't fit the line.
    expect(refundLeftForUnits(ol, breakdown, 1, before)).toMatchObject({ netCents: ol.netCents - before.netCents });
    expect(refundLeftForUnits(ol, breakdown, 1, { ...before, qty: 0 })).toBeNull();
    expect(refundLeftForUnits(ol, breakdown, 1, { ...before, netCents: ol.netCents + 1 })).toBeNull();
    expect(refundLeftForUnits(ol, breakdown, 1, { ...before, taxes: [...before.taxes!, { taxRateId: 'other', taxCents: 1 }] })).toBeNull();
    expect(refundLeftForUnits(ol, breakdown, 1, { ...before, pointsDiscountCents: 1 })).toBeNull();
    // An amount left below nothing, though the amounts still make up the price (a discount's cents moved to the net).
    const lineLeft = ol.lineDiscountCents - before.lineDiscountCents;
    expect(refundLeftForUnits(ol, breakdown, 1, { ...before, lineDiscountCents: before.lineDiscountCents + lineLeft + 1, netCents: before.netCents - lineLeft - 1 })).toBeNull();
    // Amounts that don't make up the units' price (a cent moved from the net to nowhere): not what is left.
    expect(refundLeftForUnits(ol, breakdown, 1, { ...before, netCents: before.netCents - 1 })).toBeNull();
    // Split by rate not known: a line with two rates can't take what is left; one with one rate can (all its tax is that rate's).
    expect(refundLeftForUnits(ol, breakdown, 1, { ...before, taxes: null })).toBeNull();
    const oneRate = sale(2, 2347, { kind: 'amount', cents: 111 }, 'a');
    const oneBreakdown = lineTaxBreakdown(oneRate).get('l1')!;
    const oneBefore = addRefunded(undefined, quoteReturnLines(oneRate, pick(1), new Map(), newId, { othersUnknown: true }).lines[0]!);
    expect(refundLeftForUnits(oneRate.lines[0]!, oneBreakdown, 1, { ...oneBefore, taxes: null })).toEqual(refundLeftForUnits(oneRate.lines[0]!, oneBreakdown, 1, oneBefore));
  });

  it('adds up what came back: a line whose split by rate is unknown makes the sum unknown by rate, and the schema reads the api answer', () => {
    const original = sale(2, 2347, { kind: 'amount', cents: 111 }, 'ab');
    const l = quoteReturnLines(original, pick(1), new Map(), newId).lines[0]!;
    const one = addRefunded(undefined, l);
    expect(one).toEqual({ qty: 1, netCents: l.netCents, taxCents: l.taxCents, taxes: l.taxBreakdown, lineDiscountCents: l.lineDiscountCents, cartDiscountCents: l.cartDiscountCents, pointsDiscountCents: 0 });
    expect(addRefunded(one, l).taxes).toEqual(l.taxBreakdown.map((t) => ({ ...t, taxCents: 2 * t.taxCents })));
    // A returned line whose breakdown doesn't add up to its tax (an older record): unknown by rate from then on.
    const odd = { ...l, taxBreakdown: [] };
    expect(addRefunded(one, odd).taxes).toBeNull();
    expect(addRefunded(addRefunded(undefined, odd), l).taxes).toBeNull();
    // No tax at all: known (nothing by any rate).
    expect(addRefunded(undefined, { ...l, taxCents: 0, totalCents: l.netCents, taxBreakdown: [] }).taxes).toEqual([]);
    expect(LineRefundedSchema.parse(one)).toEqual(one);
    expect(LineRefundedSchema.parse({ ...one, taxes: null }).taxes).toBeNull();
    expect(LineRefundedSchema.safeParse({ ...one, qty: -1 }).success).toBe(false);
  });

  it('a fee an earlier return kept stays kept: the last units are quoted by their share, and the mark is read and kept', () => {
    // A website return kept $1.00 of a tee's refund (a restocking fee). The api marks the line (`feeKept`): the fee
    // stays kept, and the line's last units take their share by units, not what is left.
    const original = sale(2, 2347, { kind: 'amount', cents: 111 }, 'a', { kind: 'amount', cents: 500 });
    const ol = original.lines[0]!;
    const breakdown = lineTaxBreakdown(original).get('l1')!;
    const first = quoteReturnLines(original, pick(1), new Map(), newId).lines[0]!;
    const fee = { ...first, netCents: first.netCents - 100, cartDiscountCents: first.cartDiscountCents + 100, totalCents: first.totalCents - 100 };
    const before = addRefunded(undefined, fee);
    const marked: LineRefunded = { ...before, feeKept: true };
    const strip = (q: ReturnQuote) => q.lines.map(({ lineId: _, ...l }) => l);
    const byUnits = strip(quoteReturnLines(original, pick(1), new Map([['l1', 1]]), newId));
    // Unmarked, what is left still fits the line (its order discount covers the fee): it would give the $1.00 back.
    const left = refundLeftForUnits(ol, breakdown, 1, before)!;
    expect(left.netCents).toBe(ol.netCents - fee.netCents);
    expect(left.netCents - byUnits[0]!.netCents).toBe(100);
    // Marked: the share by units.
    expect(refundLeftForUnits(ol, breakdown, 1, marked)).toBeNull();
    const quoted = quoteReturnLines(original, pick(1), new Map([['l1', 1]]), newId, { refunded: new Map([['l1', marked]]) });
    expect(strip(quoted)).toEqual(byUnits);
    // The server takes the share and refuses what is left: the fee stays kept.
    const server: Server = { refunded: marked };
    expect(serverRefuses(original, quoted.lines[0]!, server)).toBeNull();
    const all = quoteReturnLines(original, pick(1), new Map([['l1', 1]]), newId, { refunded: new Map([['l1', before]]) });
    expect(all.lines[0]!.netCents).toBe(left.netCents);
    expect(serverRefuses(original, all.lines[0]!, server)).toMatch(/is more than/);
    // The schema reads the mark (only `true` is sent) and an answer without it; adding a return keeps it.
    expect(LineRefundedSchema.parse(marked)).toEqual(marked);
    expect(LineRefundedSchema.parse(before)).not.toHaveProperty('feeKept');
    expect(LineRefundedSchema.safeParse({ ...before, feeKept: false }).success).toBe(false);
    expect(addRefunded(marked, quoted.lines[0]!).feeKept).toBe(true);
    expect(addRefunded(before, quoted.lines[0]!)).not.toHaveProperty('feeKept');
  });

  it('every way the units of a line come back, offline and online: the last return takes what is left, and the server takes it', () => {
    const failures: string[] = [];
    let cases = 0;
    for (const quantity of [2, 3, 4])
      for (const unitPriceCents of [2347, 1999, 1001])
        for (const discount of [null, { kind: 'amount', cents: 111 } as const, { kind: 'amount', cents: 3 } as const])
          for (const taxClassId of ['a', 'b', 'ab'])
          for (const [cart, points] of [[null, 0], [{ kind: 'percent', basisPoints: 1000 } as const, 7]] as const) {
            const original = sale(quantity, unitPriceCents, discount, taxClassId, cart, points);
            const ol = original.lines[0]!;
            const breakdown = lineTaxBreakdown(original).get('l1') ?? [];
            // The units before the last return come back one at a time, each offline or online (a bit each).
            for (let lastQty = 1; lastQty < quantity; lastQty++)
              for (let mask = 0; mask < 1 << (quantity - lastQty); mask++) {
                cases++;
                const server = newServer();
                for (let i = 0; i < quantity - lastQty; i++) {
                  const offline = (mask >> i) & 1;
                  const q = quoteReturnLines(original, pick(1), offline ? new Map() : alreadyMap(server), newId, offline ? { othersUnknown: true } : {});
                  const no = serverRefuses(original, q.lines[0]!, server);
                  if (no) failures.push(`before the last: ${no}`);
                  take(server, q.lines[0]!);
                }
                const last = quoteReturnLines(original, pick(lastQty), alreadyMap(server), newId, { refunded: refundedMap(server) });
                const no = serverRefuses(original, last.lines[0]!, server);
                take(server, last.lines[0]!);
                const r = server.refunded!;
                const exact =
                  r.netCents === ol.netCents &&
                  r.taxCents === ol.taxCents &&
                  breakdown.every((t) => rateTax(r, t.taxRateId) === t.taxCents) &&
                  r.lineDiscountCents === ol.lineDiscountCents &&
                  r.cartDiscountCents === ol.cartDiscountCents &&
                  r.pointsDiscountCents === points;
                const sound = verifySaleRecord(returnRecord(original, last)).length === 0;
                if ((no || !exact || !sound) && failures.length < 5) failures.push(`${quantity} x ${unitPriceCents}, ${JSON.stringify(discount)}, ${JSON.stringify(cart)}, class ${taxClassId}, last ${lastQty}, mask ${mask}: ${no ?? (exact ? 'not a sound record' : `not exact: ${JSON.stringify(r)}`)}`);
              }
          }
    expect(failures).toEqual([]);
    // 54 sales for each quantity; 2, 6 and 14 ways for the units before the last return of 2, 3 and 4 units.
    expect(cases).toBe(54 * (2 + 6 + 14));
  });
});
