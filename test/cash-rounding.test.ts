import { describe, expect, it } from 'vitest';
import {
  CatalogSettingsSchema,
  DEFAULT_RECEIPT_TEMPLATE,
  SaleRecordSchema,
  TENDER_TYPES,
  buildReceipt,
  cashRoundingCents,
  cashRoundingFits,
  cashRoundingProblems,
  catalogSettings,
  foldCashRounding,
  fundingOf,
  priceCart,
  quoteReturnLines,
  receiptToText,
  refundShares,
  roundCashCents,
  shareKeyFor,
  shiftReportLines,
  splitCashRounding,
  summarizeShift,
  summarizeTenders,
  tenderLabel,
  verifySaleRecord,
  verifyZReport,
  voidRecordProblems,
  VOID_RETURN_REASON,
  VOID_SALE_APPROVAL,
  type SaleRecord,
  type SaleTender,
} from '../src/index.js';

/**
 * PAY-11 cash rounding to 5¢ (off by default). Only the cash part is rounded, nearest 5¢ by size
 * (2.47 → 2.45, 2.48 → 2.50; refunds mirror sales). The difference is a 'cash_rounding' tender
 * right after the cash tender it rounds; the cash tender is the real cash.
 */

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SHIFT = '0b7f4c1e-2d3a-4b5c-8d6e-7f8091a2b3c4';
type T = Partial<SaleTender> & { type: SaleTender['type']; amountCents: number };
const cash = (amountCents: number): T => ({ type: 'cash', amountCents });
const rounding = (amountCents: number): T => ({ type: 'cash_rounding', amountCents });
const card = (amountCents: number, ref = 'ref-1'): T => ({ type: 'card', amountCents, providerId: 'mock', processorRef: ref, cardBrand: 'Visa', last4: '4242' });
const giftCard = (amountCents: number): T => ({ type: 'gift_card', amountCents, accountId: 'GC1234567890' });

/** A one-item sale for `priceCents` (no tax), paid with `tenders`. */
function sale(n: number, priceCents: number, tenders: T[], opts: { changeDueCents?: number; customerId?: string | null } = {}): SaleRecord {
  const p = priceCart([{ lineId: `l${n}`, variantId: `v${n}`, quantity: 1, unitPriceCents: priceCents, taxClassId: null }], []);
  return SaleRecordSchema.parse({
    id: ID(n),
    kind: 'sale',
    registerId: 'reg-1',
    receiptNumber: `R1-${n}`,
    staffUserId: 'u1',
    customerId: opts.customerId ?? null,
    completedAt: '2026-11-30T20:30:00.000Z',
    lines: p.lines.map((l) => ({ ...l, sku: 'SKU', description: 'Linen dress' })),
    taxes: p.taxes,
    ...p.totals,
    tenders: tenders.map((t, i) => ({ id: `t${n}-${i}`, ...t })),
    changeDueCents: opts.changeDueCents ?? 0,
    shiftId: SHIFT,
  });
}

/** A return of all of `of`, refunded with `tenders` (negative amounts). */
function returnOf(n: number, of: SaleRecord, tenders: T[], approvals: SaleRecord['approvals'] = []): SaleRecord {
  const q = quoteReturnLines(of, of.lines.map((l) => ({ originalLineId: l.lineId, quantity: l.quantity, reason: VOID_RETURN_REASON })), new Map(), () => crypto.randomUUID());
  return SaleRecordSchema.parse({
    id: ID(n),
    kind: 'return',
    registerId: 'reg-1',
    receiptNumber: `R1-${n}`,
    staffUserId: 'u1',
    customerId: of.customerId,
    originalSaleId: of.id,
    completedAt: '2026-11-30T21:00:00.000Z',
    lines: q.lines,
    taxes: q.taxes,
    subtotalCents: q.subtotalCents,
    discountTotalCents: q.discountTotalCents,
    taxTotalCents: q.taxTotalCents,
    totalCents: q.totalCents,
    tenders: tenders.map((t, i) => ({ id: `r${n}-${i}`, ...t })),
    changeDueCents: 0,
    approvals,
    shiftId: SHIFT,
  });
}

describe('roundCashCents', () => {
  it('rounds to the nearest 5¢ by size: 1–2¢ down, 3–4¢ up; refunds mirror sales', () => {
    const cases: [number, number][] = [
      [247, 245],
      [248, 250],
      [245, 245],
      [250, 250],
      [241, 240],
      [243, 245],
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 5],
      [4, 5],
      [-247, -245],
      [-248, -250],
      [-3, -5],
      [999_999_999, 1_000_000_000],
    ];
    for (const [cents, want] of cases) expect([cents, roundCashCents(cents)]).toEqual([cents, want]);
    // Never "-0" (it would print as "-$0.00").
    expect(Object.is(roundCashCents(-2), 0)).toBe(true);
    expect(Object.is(roundCashCents(-1), 0)).toBe(true);
  });

  it('step 0 (off) changes nothing; odd input is refused', () => {
    expect(roundCashCents(247, 0)).toBe(247);
    expect(() => roundCashCents(2.5)).toThrow(RangeError);
    expect(() => roundCashCents(Number.NaN)).toThrow(RangeError);
    expect(() => roundCashCents(247, -5)).toThrow(RangeError);
  });

  it('splits an exact cash amount into the cash that changes hands and the rounding', () => {
    expect(splitCashRounding(247, 5)).toEqual({ cashCents: 245, roundingCents: 2 });
    expect(splitCashRounding(248, 5)).toEqual({ cashCents: 250, roundingCents: -2 });
    expect(splitCashRounding(-247, 5)).toEqual({ cashCents: -245, roundingCents: -2 });
    expect(splitCashRounding(-248, 5)).toEqual({ cashCents: -250, roundingCents: 2 });
    expect(splitCashRounding(245, 5)).toEqual({ cashCents: 245, roundingCents: 0 });
    expect(splitCashRounding(247, 0)).toEqual({ cashCents: 247, roundingCents: 0 });
    expect(splitCashRounding(2, 5)).toEqual({ cashCents: 0, roundingCents: 2 });
  });

  it('cashRoundingFits: the rounding must be what 5¢ rounding gives for that cash, and not 0', () => {
    expect(cashRoundingFits(245, 2)).toBe(true);
    expect(cashRoundingFits(250, -2)).toBe(true);
    expect(cashRoundingFits(-245, -2)).toBe(true);
    expect(cashRoundingFits(-250, 2)).toBe(true);
    expect(cashRoundingFits(0, 2)).toBe(true);
    expect(cashRoundingFits(245, 0)).toBe(false);
    expect(cashRoundingFits(245, 3)).toBe(false); // 2.48 rounds to 2.50, not 2.45
    expect(cashRoundingFits(246, 1)).toBe(false); // cash that isn't a multiple of 5¢
    expect(cashRoundingFits(245, 5)).toBe(false);
  });
});

describe('the cash_rounding tender', () => {
  it('is a tender type with its own label; the cashier never picks it', () => {
    expect(TENDER_TYPES).toContain('cash_rounding');
    expect(tenderLabel('cash_rounding')).toBe('Cash rounding');
  });

  it('folds into the cash tender right before it (exact amounts); anything else is left alone', () => {
    const ts = [card(100), cash(245), rounding(2), giftCard(50), cash(500), rounding(-2)].map((t, i) => ({ id: `t${i}`, ...t }));
    expect(foldCashRounding(ts).map((t) => [t.type, t.amountCents])).toEqual([
      ['card', 100],
      ['cash', 247],
      ['gift_card', 50],
      ['cash', 498],
    ]);
    // The input is not changed.
    expect(ts[1]!.amountCents).toBe(245);
    // Not right after a cash tender: kept (verify reports it).
    expect(foldCashRounding([card(245), rounding(2)]).map((t) => t.type)).toEqual(['card', 'cash_rounding']);
    expect(foldCashRounding([rounding(2), cash(245)]).map((t) => t.type)).toEqual(['cash_rounding', 'cash']);
    expect(cashRoundingCents(ts)).toBe(0);
    expect(cashRoundingCents([cash(245), rounding(2)])).toBe(2);
  });

  it('summarizeTenders counts the rounding with its cash (a negative rounding on a sale is fine)', () => {
    expect(summarizeTenders(248, [cash(250), rounding(-2)])).toEqual({ paidCents: 248, remainingCents: 0, isFullyPaid: true });
    expect(summarizeTenders(247, [cash(245), rounding(2)])).toEqual({ paidCents: 247, remainingCents: 0, isFullyPaid: true });
    expect(summarizeTenders(-248, [cash(-250), rounding(2)])).toEqual({ paidCents: -248, remainingCents: 0, isFullyPaid: true });
  });
});

describe('verifySaleRecord with cash rounding', () => {
  it('accepts a sale rounded down or up, with change from the real cash', () => {
    expect(verifySaleRecord(sale(1, 247, [cash(245), rounding(2)], { changeDueCents: 255 }))).toEqual([]);
    expect(verifySaleRecord(sale(2, 248, [cash(250), rounding(-2)]))).toEqual([]);
    // Split: card first, then the cash that settles it is rounded.
    expect(verifySaleRecord(sale(3, 1247, [card(1000), cash(245), rounding(2)]))).toEqual([]);
    // 2¢ left after a gift card: no cash changes hands.
    expect(verifySaleRecord(sale(4, 1002, [giftCard(1000), cash(0), rounding(2)]))).toEqual([]);
  });

  it('accepts a refund rounded either way', () => {
    const s = sale(5, 247, [cash(245), rounding(2)]);
    expect(verifySaleRecord(returnOf(6, s, [cash(-245), rounding(-2)]))).toEqual([]);
    const up = sale(7, 248, [cash(250), rounding(-2)]);
    expect(verifySaleRecord(returnOf(8, up, [cash(-250), rounding(2)]))).toEqual([]);
  });

  it('refuses a rounding that is not right after its cash, or not what rounding gives', () => {
    expect(verifySaleRecord(sale(9, 247, [rounding(2), cash(245)]))).toEqual([expect.stringMatching(/must come right after the cash payment it rounds/)]);
    expect(verifySaleRecord(sale(10, 247, [card(245), rounding(2)]))).toEqual([expect.stringMatching(/must come right after the cash payment it rounds/)]);
    expect(verifySaleRecord(sale(11, 247, [cash(246), rounding(1)]))).toEqual([expect.stringMatching(/not what rounding 247¢ to the nearest 5¢ gives/)]);
    expect(verifySaleRecord(sale(12, 250, [cash(245), rounding(5)]))).toEqual([expect.stringMatching(/not what rounding/)]);
    // A "rounding" can't be a discount in disguise on a card sale either.
    expect(verifySaleRecord(sale(13, 1002, [card(1000, 'ref-9'), rounding(2)]))).toEqual([expect.stringMatching(/right after the cash/)]);
  });

  it('refuses a rounding under the id of the cash it rounds: each payment has its own', () => {
    expect(verifySaleRecord(sale(17, 247, [cash(245), { ...rounding(2), id: 't17-0' }]))).toEqual(['tender t17-0: duplicate id']);
    const back = sale(18, 247, [cash(245), rounding(2)]);
    expect(verifySaleRecord(returnOf(19, back, [cash(-245), { ...rounding(-2), id: 'r19-0' }]))).toEqual(['tender r19-0: duplicate id']);
  });

  it('refuses card, account or check details on a rounding tender', () => {
    expect(verifySaleRecord(sale(14, 247, [cash(245), { ...rounding(2), accountId: 'cust-1' }]))).toEqual([expect.stringMatching(/carries no card, account or check details/)]);
    expect(verifySaleRecord(sale(15, 247, [cash(245), { ...rounding(2), reference: '1001' }]))).toEqual([expect.stringMatching(/carries no card, account or check details/)]);
  });

  it('checks signs on the exact amounts: the folded cash must follow the transaction', () => {
    // Cash 0 with a -2¢ rounding on a sale = taking 2¢ back from the customer: wrong sign.
    const odd = sale(16, 998, [giftCard(1000), cash(0), rounding(-2)]);
    expect(verifySaleRecord(odd)).toEqual([expect.stringMatching(/negative on a sale/)]);
    expect(cashRoundingProblems(odd.tenders)).toEqual([]);
  });
});

describe('refunds and voids work on exact amounts', () => {
  it('fundingOf counts the rounding with its cash, never scaling the card down', () => {
    const s = sale(20, 248, [card(100), cash(150), rounding(-2)]);
    expect(fundingOf(s, () => null).map((p) => [p.tender?.type, p.amountCents])).toEqual([
      ['card', 100],
      ['cash', 148],
    ]);
    const down = sale(21, 247, [cash(245), rounding(2)]);
    expect(fundingOf(down, () => null).map((p) => [p.tender?.type, p.amountCents])).toEqual([['cash', 247]]);
  });

  it('a full return refunds the exact cash share; rounding it pays back what the customer paid', () => {
    for (const [price, tenders, paidCash] of [
      [247, [cash(245), rounding(2)], 245],
      [248, [cash(250), rounding(-2)], 250],
    ] as const) {
      const s = sale(22, price, [...tenders]);
      const shares = refundShares([{ funding: fundingOf(s, () => null), returnedBeforeCents: 0, returnedNowCents: price }]);
      expect(shares).toEqual([expect.objectContaining({ key: 'cash', type: 'cash', amountCents: price })]);
      expect(splitCashRounding(-price, 5).cashCents).toBe(-paidCash);
    }
    expect(shareKeyFor({ id: 'x', type: 'cash_rounding', amountCents: 2, providerId: null, processorRef: null, authCode: null, cardBrand: null, last4: null, accountId: null, originalProcessorRef: null })).toEqual({ key: 'cash', type: 'cash' });
  });

  it('a void gives back exactly what was paid: rounded the same way, or not rounded at all', () => {
    const approvals = [{ action: VOID_SALE_APPROVAL, approvedBy: 'mgr-1', reason: 'Rung up twice' }];
    const up = sale(23, 248, [cash(250), rounding(-2)]);
    expect(voidRecordProblems(returnOf(24, up, [cash(-250), rounding(2)], approvals), up)).toEqual([]);
    expect(voidRecordProblems(returnOf(25, up, [cash(-248)], approvals), up)).toEqual([]);
    const down = sale(26, 247, [cash(245), rounding(2)]);
    expect(voidRecordProblems(returnOf(27, down, [cash(-245), rounding(-2)], approvals), down)).toEqual([]);
    // Short-changing the customer is still caught.
    expect(voidRecordProblems(returnOf(28, down, [cash(-240), { type: 'store_credit', amountCents: -7, accountId: 'cust-1' }], approvals), down)).toContainEqual(expect.stringMatching(/Cash: \$2\.47 was paid, but \$2\.40 goes back that way/));
  });
});

describe('receipt and Z report', () => {
  const store = { name: 'Store', addressLines: [] };

  it('the receipt prints one "Cash rounding" line under the total, signed like its other money', () => {
    const text = receiptToText(buildReceipt(sale(30, 247, [cash(245), rounding(2)], { changeDueCents: 255 }), store, { template: DEFAULT_RECEIPT_TEMPLATE }), 42);
    expect(text).toMatch(/TOTAL\s+\$2\.47[\s\S]*Cash rounding\s+-\$0\.02\n\s*Cash\s+\$2\.45\n\s*Change\s+\$2\.55/);
    const up = receiptToText(buildReceipt(sale(31, 248, [cash(250), rounding(-2)]), store, { template: DEFAULT_RECEIPT_TEMPLATE }), 42);
    expect(up).toMatch(/Cash rounding\s+\$0\.02\n\s*Cash\s+\$2\.50/);
    expect(up).not.toMatch(/cash_rounding|Cash_rounding/);
    // A return: -$2.47 refund, +$0.02 rounding, -$2.45 cash.
    const back = receiptToText(buildReceipt(returnOf(32, sale(33, 247, [cash(245), rounding(2)]), [cash(-245), rounding(-2)]), store, { template: DEFAULT_RECEIPT_TEMPLATE }), 42);
    expect(back).toMatch(/REFUND TOTAL\s+-\$2\.47[\s\S]*Cash rounding\s+\$0\.02\n\s*Cash\s+-\$2\.45/);
    // No rounding: no line.
    expect(receiptToText(buildReceipt(sale(34, 245, [cash(245)]), store, { template: DEFAULT_RECEIPT_TEMPLATE }), 42)).not.toContain('Cash rounding');
  });

  it('the Z report shows a Cash rounding row; the drawer counts only the real cash', () => {
    const shift = { id: SHIFT, registerId: 'reg-1', openedAt: '2026-11-30T15:00:00.000Z', openedBy: 'u1', openingFloatCents: 10000 };
    const s1 = sale(40, 247, [cash(245), rounding(2)], { changeDueCents: 255 });
    const s2 = sale(41, 248, [cash(250), rounding(-2)]);
    const s3 = sale(42, 1243, [card(1000), cash(245), rounding(-2)]);
    const r1 = returnOf(43, s1, [cash(-245), rounding(-2)]);
    const z = summarizeShift({ type: 'z', shift, records: [s1, s2, s3, r1], events: [], count: { closedAt: '2026-11-30T23:00:00.000Z', closedBy: 'm1', countedCents: 10495, leftInDrawerCents: 10000 } });
    expect(z.cash).toMatchObject({ salesCents: 740, refundsCents: 245, expectedCents: 10495, overShortCents: 0, changeGivenCents: 255 });
    expect(z.tenders.find((t) => t.type === 'cash_rounding')).toEqual({ type: 'cash_rounding', count: 4, inCents: 2, outCents: 6, netCents: -4 });
    // Payments still add up to the net: 247 + 248 + 1243 − 247 = 1491.
    expect(z.tenders.reduce((a, t) => a + t.netCents, 0)).toBe(z.net.totalCents);
    expect(verifyZReport(z)).toEqual([]);
    const text = receiptToText(shiftReportLines(z), 42);
    expect(text).toMatch(/Cash rounding \(4\)\s+-\$0\.04\n\s*\(not in the drawer\)/);
    expect(text).toMatch(/= Expected in drawer\s+\$104\.95/);
  });
});

describe('the store setting in the catalog pull', () => {
  it('keeps 0 or 5 and drops anything else (the register keeps rounding off)', () => {
    expect(catalogSettings({ cashRoundingCents: 5 })).toEqual({ cashRoundingCents: 5 });
    expect(catalogSettings({ cashRoundingCents: 0, returnWindowDays: 30 })).toEqual({ cashRoundingCents: 0, returnWindowDays: 30 });
    expect(catalogSettings({ cashRoundingCents: 3 })).toEqual({});
    expect(catalogSettings({ cashRoundingCents: '5' })).toEqual({});
    expect(CatalogSettingsSchema.shape.cashRoundingCents.safeParse(10).success).toBe(false);
  });
});
