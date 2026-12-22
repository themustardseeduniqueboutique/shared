import { describe, expect, it } from 'vitest';
import { priceCart, refundForLine, type Discount, type TaxRate } from '../src/pricing.js';
import { SaleRecordSchema, type SaleRecord } from '../src/schemas.js';
import { verifySaleRecord } from '../src/verify.js';
import { leastRefundForUnits, lineTaxBreakdown, quoteReturnLines, refundForUnits, type ReturnQuote } from '../src/returns.js';

/**
 * QC Q213: a register that can't reach the server counts only its own returns of a receipt. Two registers that
 * each quoted "none returned yet" each gave the first unit's share, together refunded more than was paid, and the
 * server refused the later record whole. Offline, a register now quotes the least share for any count the other
 * registers could have reached (`othersUnknown`); online it keeps the exact share at the server's count.
 */

// Made-up rates: 9.5% on everything in class "a", 5% on class "b", both on class "ab".
const RATE95: TaxRate = { id: 'r95', name: 'Rate 9.5%', ratePpm: 95_000, taxClassIds: ['a', 'ab'] };
const RATE5: TaxRate = { id: 'r5', name: 'Rate 5%', ratePpm: 50_000, taxClassIds: ['b', 'ab'] };
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let seq = 0;
const newId = () => `q${++seq}`;

function sale(quantity: number, unitPriceCents: number, discount: Discount | null, taxClassId: string, cartDiscount: Discount | null = null): SaleRecord {
  const p = priceCart([{ lineId: 'l1', variantId: 'tee', quantity, unitPriceCents, taxClassId, discount }], [RATE95, RATE5], cartDiscount);
  return SaleRecordSchema.parse({
    id: ID(1),
    kind: 'sale',
    registerId: 'reg-1',
    receiptNumber: 'QA-000013',
    staffUserId: 'u1',
    completedAt: '2026-12-20T18:30:00.000Z',
    lines: p.lines.map((l) => ({ ...l, sku: 'TEE', description: 'Tee' })),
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

/** What the server has taken back from the line so far (its count and the money). */
interface Server {
  count: number;
  net: number;
  total: number;
  tax: Map<string, number>;
}

/**
 * The api's check of one returned line, as api `src/returns.ts` makes it (per line, with its own count): a refund
 * over the share at that count, or one that takes the line's refunds over what it cost, is refused.
 */
function serverRefuses(original: SaleRecord, line: SaleRecord['lines'][number], server: Server, breakdown = lineTaxBreakdown(original).get('l1') ?? []): string | null {
  const ol = original.lines[0]!;
  const byRate = refundForUnits(ol, breakdown, line.quantity, server.count);
  const plain = refundForLine(ol, line.quantity, server.count);
  const maxTotal = Math.max(byRate.totalCents, plain.totalCents);
  if (line.netCents > byRate.netCents || line.totalCents > maxTotal) return `refund ${line.totalCents} is more than the ${maxTotal} paid for these units`;
  if (server.total + line.totalCents > ol.totalCents) return `refunds would add up to more than the ${ol.totalCents} it cost`;
  return null;
}

function take(server: Server, line: SaleRecord['lines'][number]) {
  server.count += line.quantity;
  server.net += line.netCents;
  server.total += line.totalCents;
  for (const t of line.taxBreakdown) server.tax.set(t.taxRateId, (server.tax.get(t.taxRateId) ?? 0) + t.taxCents);
}

const newServer = (): Server => ({ count: 0, net: 0, total: 0, tax: new Map() });
const pick = (quantity: number) => [{ originalLineId: 'l1', quantity }];
/** Every way to split `units` into `parts` returns of at least one unit each, in order. */
const compositions = (units: number, parts: number): number[][] =>
  parts === 0 ? (units === 0 ? [[]] : []) : Array.from({ length: units }, (_, i) => i + 1).flatMap((k) => compositions(units - k, parts - 1).map((rest) => [k, ...rest]));

describe('QC Q213: a register that cannot see what other registers returned quotes the least share', () => {
  it("QC's repro: 2 tees at $23.47, $1.11 off the line, 9.5% tax ($50.18), one back at each of two tills", () => {
    const original = sale(2, 2347, { kind: 'amount', cents: 111 }, 'a');
    expect(original.totalCents).toBe(5018);
    // Till A can't reach the server: it knows of no return, and another till may have taken the other tee back.
    const a = quoteReturnLines(original, pick(1), new Map(), newId, { othersUnknown: true });
    expect([a.lines[0]!.netCents, a.lines[0]!.taxCents, a.totalCents]).toEqual([2291, 217, 2508]);
    // Till B is online and sees none returned yet: the first unit's exact share, as before.
    const b = quoteReturnLines(original, pick(1), new Map(), newId);
    expect(b.totalCents).toBe(2510);
    // B's return reaches the server first, then A's (QC's order): neither is refused, and $50.18 comes back in all.
    const server = newServer();
    for (const q of [b, a]) {
      expect(serverRefuses(original, q.lines[0]!, server)).toBeNull();
      take(server, q.lines[0]!);
    }
    expect(server.total).toBe(original.totalCents);
    // Before this fix, A quoted like B and the server refused it: the repro, kept as the control.
    const before = newServer();
    take(before, b.lines[0]!);
    expect(serverRefuses(original, b.lines[0]!, before)).toBe('refund 2510 is more than the 2508 paid for these units');
    // A's record is a sound record (its discounts and net still make up the units' price).
    expect(verifySaleRecord(returnRecord(original, a))).toEqual([]);
  });

  it('quotes the exact share when the counts leave only one: every unit left comes back', () => {
    const original = sale(3, 1999, { kind: 'amount', cents: 1 }, 'ab');
    const strip = (q: ReturnQuote) => ({ ...q, lines: q.lines.map(({ lineId: _, ...l }) => l) });
    // All three at once, and the last two after this register's own first one.
    for (const [qty, own] of [
      [3, 0],
      [2, 1],
      [1, 2],
    ] as const) {
      const already = new Map(own ? [['l1', own]] : []);
      expect(strip(quoteReturnLines(original, pick(qty), already, newId, { othersUnknown: true }))).toEqual(strip(quoteReturnLines(original, pick(qty), already, newId)));
    }
    // Two picks from the line on one record that between them take every unit left: each is exact too.
    const twoPicks = [...pick(1), ...pick(2)];
    expect(strip(quoteReturnLines(original, twoPicks, new Map(), newId, { othersUnknown: true }))).toEqual(strip(quoteReturnLines(original, twoPicks, new Map(), newId)));
    // With others unknown it is never more than the exact share, and here it is less.
    const exactFirst = quoteReturnLines(original, pick(1), new Map(), newId);
    const least = quoteReturnLines(original, pick(1), new Map(), newId, { othersUnknown: true });
    expect(least.totalCents).toBeLessThan(exactFirst.totalCents);
  });

  it('takes the least of each amount on its own: the net, and each tax rate', () => {
    // 3 at $19.99 with 3 cents off, both rates: the net is least at one count and the 9.5% rate's tax at another.
    const original = sale(3, 1999, { kind: 'amount', cents: 3 }, 'ab');
    const ol = original.lines[0]!;
    const breakdown = lineTaxBreakdown(original).get('l1')!;
    const each = [0, 1, 2].map((prev) => refundForUnits(ol, breakdown, 1, prev));
    const least = leastRefundForUnits(ol, breakdown, 1, 0, 2);
    expect(least.netCents).toBe(Math.min(...each.map((r) => r.netCents)));
    for (const t of least.taxes) expect(t.taxCents).toBe(Math.min(...each.map((r) => r.taxes.find((x) => x.taxRateId === t.taxRateId)!.taxCents)));
    const atLeastNet = each.find((r) => r.netCents === least.netCents)!;
    expect(atLeastNet.taxes).not.toEqual(least.taxes); // the case tells "each on its own" from "all at one count"
    expect(least.taxCents).toBe(least.taxes.reduce((s, t) => s + t.taxCents, 0));
    expect(least.totalCents).toBe(least.netCents + least.taxCents);
    expect(least.netCents + least.lineDiscountCents + least.cartDiscountCents + least.pointsDiscountCents).toBe(ol.unitPriceCents);
    // A line known only by its tax (no breakdown by rate): the least of that.
    const plain = [0, 1, 2].map((prev) => refundForUnits(ol, [], 1, prev).taxCents);
    expect(new Set(plain).size).toBeGreaterThan(1);
    expect(leastRefundForUnits(ol, [], 1, 0, 2)).toMatchObject({ taxes: [], taxCents: Math.min(...plain) });
    // One count: exactly refundForUnits. A range that runs backwards is refused.
    expect(leastRefundForUnits(ol, breakdown, 1, 1, 1)).toEqual(refundForUnits(ol, breakdown, 1, 1));
    expect(() => leastRefundForUnits(ol, breakdown, 1, 2, 1)).toThrow(RangeError);
  });

  it('picks from one line on one record: each is quoted for the counts it could follow, and the server takes them all', () => {
    const failures: string[] = [];
    let records = 0;
    for (const quantity of [2, 3, 4])
      for (const unitPriceCents of [2347, 1999, 1001])
        for (const discount of [null, { kind: 'amount', cents: 111 } as const, { kind: 'amount', cents: 3 } as const])
          for (const taxClassId of ['a', 'b', 'ab']) {
            const original = sale(quantity, unitPriceCents, discount, taxClassId);
            const breakdown = lineTaxBreakdown(original).get('l1') ?? [];
            for (const parts of [2, 3])
              for (let units = parts; units <= quantity; units++)
                for (const qtys of compositions(units, parts))
                  // This register's own earlier returns (it knows them), then whatever other registers took back.
                  for (let own = 0; own + units <= quantity; own++) {
                    const q = quoteReturnLines(original, qtys.flatMap(pick), new Map(own ? [['l1', own]] : []), newId, { othersUnknown: true });
                    for (let others = 0; own + others + units <= quantity; others++) {
                      records++;
                      const server = newServer();
                      for (let i = 0; i < own + others; i++) take(server, quoteReturnLines(original, pick(1), new Map([['l1', server.count]]), newId).lines[0]!);
                      for (const l of q.lines) {
                        const no = serverRefuses(original, l, server, breakdown);
                        if (no) {
                          if (failures.length < 5) failures.push(`${quantity} x ${unitPriceCents}, ${JSON.stringify(discount)}, class ${taxClassId}: picks ${qtys} after own ${own}, others ${others}: ${no}`);
                          break;
                        }
                        take(server, l);
                      }
                    }
                  }
          }
    expect(failures).toEqual([]);
    expect(records).toBe(756); // 28 per sale (picks, own and others' counts) over 27 sales
  });

  it('never refunds more than was paid, and the server never refuses an offline quote, in every order (2 to 3 registers)', () => {
    type Line = SaleRecord['lines'][number];
    type Reg = { qty: number; online: boolean };
    const failures: string[] = [];
    let orders = 0;
    let offlineArrivals = 0;
    let lessThanExact = 0;
    for (const quantity of [2, 3, 4])
      for (const unitPriceCents of [2347, 1999, 1001])
        for (const discount of [null, { kind: 'amount', cents: 111 } as const, { kind: 'amount', cents: 1 } as const])
          for (const taxClassId of ['a', 'b', 'ab'])
            for (const cartDiscount of [null, { kind: 'percent', basisPoints: 1000 } as const]) {
              const original = sale(quantity, unitPriceCents, discount, taxClassId, cartDiscount);
              const ol = original.lines[0]!;
              const breakdown = lineTaxBreakdown(original).get('l1') ?? [];
              const paidTax = new Map(breakdown.map((t) => [t.taxRateId, t.taxCents]));
              // A register's quote: online, the exact share at the server's count; offline, the least.
              const memo = new Map<string, Line>();
              const quote = (qty: number, online: boolean, count: number): Line => {
                const key = `${qty}:${online ? count : 'off'}`;
                let line = memo.get(key);
                if (!line) {
                  line = (online ? quoteReturnLines(original, pick(qty), new Map([['l1', count]]), newId) : quoteReturnLines(original, pick(qty), new Map(), newId, { othersUnknown: true })).lines[0]!;
                  memo.set(key, line);
                }
                return line;
              };
              const exactAt = (qty: number, count: number) => quote(qty, true, count);
              const label = `${quantity} x ${unitPriceCents}, ${JSON.stringify(discount)}, class ${taxClassId}, order ${JSON.stringify(cartDiscount)}`;
              for (const parts of [2, 3])
                for (let units = parts; units <= quantity; units++)
                  for (const qtys of compositions(units, parts))
                    for (let mask = 0; mask < 1 << parts; mask++) {
                      const regs: Reg[] = qtys.map((qty, i) => ({ qty, online: !!(mask & (1 << i)) }));
                      const arrive = (server: Server, line: Line, what: string): Server | null => {
                        const no = serverRefuses(original, line, server, breakdown);
                        if (no) {
                          if (failures.length < 5) failures.push(`${label}; ${JSON.stringify(regs)}: ${what} ${line.quantity} after ${server.count}: ${no}`);
                          return null;
                        }
                        const s = { ...server, tax: new Map(server.tax) };
                        take(s, line);
                        return s;
                      };
                      // Every order: a register not yet served rings its return up (online, it reaches the server
                      // at once); an offline one already rung up reaches the server whenever it gets back online.
                      const walk = (server: Server, rung: (Line | undefined)[], waiting: number[]) => {
                        const left = regs.map((_, i) => i).filter((i) => rung[i] === undefined);
                        if (!left.length && !waiting.length) {
                          orders++;
                          const overTax = [...server.tax].filter(([rate, cents]) => cents > (paidTax.get(rate) ?? 0));
                          if (server.count !== units || server.net > ol.netCents || server.total > ol.totalCents || overTax.length)
                            if (failures.length < 5) failures.push(`${label}; ${JSON.stringify(regs)}: refunded ${server.total} of ${ol.totalCents} (net ${server.net} of ${ol.netCents}, tax over ${JSON.stringify(overTax)})`);
                          return;
                        }
                        for (const i of left) {
                          const reg = regs[i]!;
                          const line = quote(reg.qty, reg.online, server.count);
                          const next = [...rung];
                          next[i] = line;
                          if (!reg.online) walk(server, next, [...waiting, i]);
                          else {
                            const s = arrive(server, line, 'online');
                            if (s) walk(s, next, waiting);
                          }
                        }
                        for (const i of waiting) {
                          const line = rung[i]!;
                          offlineArrivals++;
                          if (line.totalCents < exactAt(line.quantity, server.count).totalCents) lessThanExact++;
                          const s = arrive(server, line, 'offline');
                          if (s) walk(s, rung, waiting.filter((w) => w !== i));
                        }
                      };
                      walk(newServer(), regs.map(() => undefined), []);
                    }
            }
    expect(failures).toEqual([]);
    // Every order was walked (67,500: 1,250 per sale over 54 sales), and the minimum does bite somewhere.
    expect(orders).toBe(67_500);
    expect(offlineArrivals).toBeGreaterThan(50_000);
    expect(lessThanExact).toBeGreaterThan(0);
  }, 60_000);
});
