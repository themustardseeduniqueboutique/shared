import { describe, expect, it } from 'vitest';
import {
  CARD_OTHER_APPROVAL,
  CARD_OTHER_LABEL,
  DEFAULT_RECEIPT_TEMPLATE,
  REGISTER_HELP,
  SaleRecordSchema,
  SaleTenderSchema,
  TENDER_TYPES,
  VOID_RETURN_REASON,
  VOID_SALE_APPROVAL,
  ZReportSchema,
  buildReceipt,
  priceCart,
  quoteReturnLines,
  receiptToText,
  refundPartsOf,
  refundShares,
  shareKeyFor,
  shiftReportLines,
  summarizeShift,
  tenderLabel,
  verifySaleRecord,
  verifyZReport,
  voidRecordProblems,
  type SaleRecord,
  type SaleTender,
  type TaxRate,
} from '../src/index.js';

/**
 * G-01 "Card (other machine)": a card payment keyed on a card machine the register doesn't talk to
 * (the terminal on its own when its link is down, or another machine). Recorded with a manager's
 * approval, no terminal reference, card brand and last 4 optional; listed on the day closing to
 * match that machine's batch; refunded as cash or store credit, or on the same machine by hand.
 */

const rates: TaxRate[] = [{ id: 'state', name: 'State', ratePpm: 85_000, taxClassIds: ['general'] }];
const SHIFT = '0b7f4c1e-2d3a-4b5c-8d6e-7f8091a2b3c4';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const APPROVED = [{ action: CARD_OTHER_APPROVAL, approvedBy: 'mgr-1', reason: null }];

type Tender = Partial<SaleTender> & { type: SaleTender['type']; amountCents: number };
const other = (amountCents: number, card: { cardBrand?: string | null; last4?: string | null } = {}): Tender => ({ type: 'card_other', amountCents, cardBrand: card.cardBrand ?? null, last4: card.last4 ?? null });

/** A $48.00 dress, taxed 8.5% ($52.08). */
function sale(n: number, tenders: (total: number) => Tender[], opts: { at?: string; approvals?: SaleRecord['approvals'] } = {}): SaleRecord {
  const priced = priceCart([{ lineId: `l${n}`, variantId: 'v1', quantity: 1, unitPriceCents: 4800, taxClassId: 'general' }], rates);
  return SaleRecordSchema.parse({
    id: uuid(n),
    kind: 'sale',
    registerId: 'reg-1',
    receiptNumber: `R1-${n}`,
    staffUserId: 'u1',
    customerId: 'cust-1',
    completedAt: opts.at ?? '2026-11-30T16:00:00.000Z',
    lines: priced.lines.map((l) => ({ ...l, sku: 'S', description: 'Dress' })),
    taxes: priced.taxes,
    ...priced.totals,
    tenders: tenders(priced.totals.totalCents).map((t, i) => ({ id: `t${n}-${i}`, ...t })),
    changeDueCents: 0,
    approvals: opts.approvals ?? APPROVED,
    shiftId: SHIFT,
  });
}

/** The whole sale back; `tenders` gets the refund due and returns what goes out (amounts positive, made negative here). */
function returnOf(s: SaleRecord, n: number, tenders: (total: number) => Tender[], approvals: SaleRecord['approvals'] = APPROVED, extra: Partial<SaleRecord> = {}): SaleRecord {
  const q = quoteReturnLines(s, s.lines.map((l) => ({ originalLineId: l.lineId, quantity: l.quantity, reason: extra.approvals ? VOID_RETURN_REASON : 'Changed mind' })), new Map(), () => crypto.randomUUID());
  return SaleRecordSchema.parse({
    id: uuid(n),
    kind: 'return',
    registerId: 'reg-1',
    receiptNumber: `R1-${n}`,
    staffUserId: 'u1',
    customerId: s.customerId,
    originalSaleId: s.id,
    completedAt: '2026-11-30T21:00:00.000Z',
    lines: q.lines,
    taxes: q.taxes,
    subtotalCents: q.subtotalCents,
    discountTotalCents: q.discountTotalCents,
    taxTotalCents: q.taxTotalCents,
    totalCents: q.totalCents,
    tenders: tenders(q.totalCents).map((t, i) => ({ id: `r${n}-${i}`, ...t, amountCents: -t.amountCents })),
    changeDueCents: 0,
    approvals,
    shiftId: SHIFT,
    ...extra,
  });
}

describe('Card (other machine) tender (G-01)', () => {
  it('is a tender type, labelled for staff', () => {
    expect(TENDER_TYPES).toContain('card_other');
    expect(tenderLabel('card_other')).toBe('Card (other machine)');
    expect(CARD_OTHER_LABEL).toBe('Card (other machine)');
    const t = SaleTenderSchema.parse({ id: 't', type: 'card_other', amountCents: 5208, cardBrand: 'Visa', last4: '4242' });
    expect(t).toMatchObject({ type: 'card_other', processorRef: null, providerId: null, accountId: null });
    expect(SaleTenderSchema.safeParse({ id: 't', type: 'card_other', amountCents: 5208, last4: '42' }).success).toBe(false);
  });

  it('a sale paid on the other machine checks out with the manager approval, brand and last 4 optional', () => {
    expect(verifySaleRecord(sale(1, (t) => [other(t, { cardBrand: 'Visa', last4: '4242' })]))).toEqual([]);
    expect(verifySaleRecord(sale(2, (t) => [other(t)]))).toEqual([]);
    expect(verifySaleRecord(sale(3, (t) => [other(2000), { type: 'cash', amountCents: t - 2000 }]))).toEqual([]);
  });

  it('needs the approval on the record, and carries no terminal reference or account', () => {
    expect(verifySaleRecord(sale(4, (t) => [other(t)], { approvals: [] }))).toEqual(["a card payment or refund on another card machine needs a manager's approval on the record"]);
    // Another approval is not this one.
    expect(verifySaleRecord(sale(5, (t) => [other(t)], { approvals: [{ action: 'refund_tender_change', approvedBy: 'mgr-1', reason: null }] }))).toHaveLength(1);
    expect(verifySaleRecord(sale(6, (t) => [{ ...other(t), processorRef: 'ref-1' }]))).toEqual(['tender t6-0: a card payment on another machine has no terminal reference or account']);
    expect(verifySaleRecord(sale(7, (t) => [{ ...other(t), providerId: 'mock' }]))).toHaveLength(1);
    expect(verifySaleRecord(sale(8, (t) => [{ ...other(t), accountId: 'cust-1' }]))).toHaveLength(1);
    expect(verifySaleRecord(sale(9, (t) => [{ ...other(t), originalProcessorRef: 'ref-1' }]))).toEqual(['tender t9-0: only card refunds can name an original card payment']);
    // No other-machine payment, no approval needed.
    expect(verifySaleRecord(sale(10, (t) => [{ type: 'cash', amountCents: t }], { approvals: [] }))).toEqual([]);
  });

  it('a refund on the other machine by hand is a negative card_other tender, with the approval', () => {
    const s = sale(11, (t) => [other(t, { cardBrand: 'Visa', last4: '4242' })]);
    expect(verifySaleRecord(returnOf(s, 12, (t) => [other(t, { cardBrand: 'Visa', last4: '4242' })]))).toEqual([]);
    expect(verifySaleRecord(returnOf(s, 13, (t) => [other(t)], []))).toEqual(["a card payment or refund on another card machine needs a manager's approval on the record"]);
    // Refunded as cash instead: no other-machine tender on the return, so no approval for it.
    expect(verifySaleRecord(returnOf(s, 14, (t) => [{ type: 'cash', amountCents: t }], []))).toEqual([]);
  });

  it('prints like a card on the receipt: brand and last 4, or just "Card"', () => {
    const store = { name: 'Store', addressLines: [] };
    const withCard = receiptToText(buildReceipt(sale(15, (t) => [other(t, { cardBrand: 'Visa', last4: '4242' })]), store, { template: DEFAULT_RECEIPT_TEMPLATE }), 42);
    expect(withCard).toMatch(/Visa \*\*\*\*4242\s+\$52\.08/);
    const plain = receiptToText(buildReceipt(sale(16, (t) => [other(t)]), store, { template: DEFAULT_RECEIPT_TEMPLATE }), 42);
    expect(plain).toMatch(/^Card\s+\$52\.08/m);
  });

  it('the day closing has its own payment line and lists each one, in the order taken, to match the machine’s batch', () => {
    const shift = { id: SHIFT, registerId: 'reg-1', openedAt: '2026-11-30T15:00:00.000Z', openedBy: 'u1', openingFloatCents: 20000 };
    const s1 = sale(20, (t) => [other(t, { cardBrand: 'Visa', last4: '4242' })], { at: '2026-11-30T17:00:00.000Z' });
    const s2 = sale(21, (t) => [other(2000, { last4: '0005' }), { type: 'cash', amountCents: t - 2000 }], { at: '2026-11-30T16:00:00.000Z' });
    const s3 = sale(22, (t) => [{ type: 'card', amountCents: t, providerId: 'mock', processorRef: 'ref-9', cardBrand: 'Visa', last4: '1111' }], { at: '2026-11-30T16:30:00.000Z', approvals: [] });
    const back = returnOf(s1, 23, (t) => [other(t, { cardBrand: 'Visa', last4: '4242' })]);
    const z = summarizeShift({ type: 'z', shift, records: [s1, s2, s3, back], events: [], count: { closedAt: '2026-11-30T23:00:00.000Z', closedBy: 'm1', countedCents: 23208, leftInDrawerCents: 20000 } });
    expect(z.tenders.find((t) => t.type === 'card_other')).toEqual({ type: 'card_other', count: 3, inCents: 7208, outCents: 5208, netCents: 2000 });
    expect(z.tenders.find((t) => t.type === 'card')).toEqual({ type: 'card', count: 1, inCents: 5208, outCents: 0, netCents: 5208 });
    expect(z.otherMachineCards).toEqual([
      { cardBrand: null, last4: '0005', amountCents: 2000, at: '2026-11-30T16:00:00.000Z', receiptNumber: 'R1-21' },
      { cardBrand: 'Visa', last4: '4242', amountCents: 5208, at: '2026-11-30T17:00:00.000Z', receiptNumber: 'R1-20' },
      { cardBrand: 'Visa', last4: '4242', amountCents: -5208, at: '2026-11-30T21:00:00.000Z', receiptNumber: 'R1-23' },
    ]);
    // Not cash: the drawer holds the float and the one cash part only.
    expect(z.cash).toMatchObject({ salesCents: 3208, expectedCents: 23208, overShortCents: 0 });
    expect(verifyZReport(z)).toEqual([]);
    const text = receiptToText(shiftReportLines(z, { timeZone: 'America/Chicago' }), 42);
    expect(text).toMatch(/Card \(other machine\) \(3\)\s+\$20\.00/);
    expect(text).toContain('CARD (OTHER MACHINE): match its batch');
    // (Times in the store's zone; the space before AM/PM can be a narrow no-break space, hence \s.)
    expect(text).toMatch(/10:00\sAM Card \*\*\*\*0005\s+\$20\.00/);
    expect(text).toMatch(/11:00\sAM Visa \*\*\*\*4242\s+\$52\.08/);
    expect(text).toMatch(/3:00\sPM Visa \*\*\*\*4242\s+-\$52\.08/);
    expect(text).toMatch(/Other machine total\s+\$20\.00/);
  });

  it('reports from before G-01 still parse (no list) and print', () => {
    const shift = { id: SHIFT, registerId: 'reg-1', openedAt: '2026-11-30T15:00:00.000Z', openedBy: 'u1', openingFloatCents: 0 };
    const { otherMachineCards: _drop, ...old } = summarizeShift({ type: 'x', shift, records: [], events: [] });
    expect(ZReportSchema.parse(old).otherMachineCards).toEqual([]);
    // Stored before G-01 and printed without parsing again: no section, no crash.
    expect(receiptToText(shiftReportLines(old as never), 42)).not.toContain('OTHER MACHINE');
  });

  it('on a return its share is one "card_other" share; a rounding cent comes off cash, then the terminal\'s card, then it', () => {
    const t = SaleTenderSchema.parse({ id: 't', type: 'card_other', amountCents: 5208, cardBrand: 'Visa', last4: '4242' });
    expect(shareKeyFor(t)).toEqual({ key: 'card_other', type: 'card_other' });
    expect(refundShares([{ funding: [{ saleId: uuid(1), tender: t, amountCents: 5208 }], returnedBeforeCents: 0, returnedNowCents: 2604 }])).toEqual([
      expect.objectContaining({ key: 'card_other', type: 'card_other', amountCents: 2604 }),
    ]);
    const cash = SaleTenderSchema.parse({ id: 'c', type: 'cash', amountCents: 1 });
    const card = SaleTenderSchema.parse({ id: 'k', type: 'card', amountCents: 1, providerId: 'mock', processorRef: 'ref-1' });
    const o = SaleTenderSchema.parse({ id: 'o', type: 'card_other', amountCents: 1 });
    const part = (tender: SaleTender) => ({ saleId: uuid(1), tender, amountCents: 1 });
    // One cent paid each of two ways, one cent back: each part rounds up to 1, so a cent too many,
    // and it comes off cash before either card...
    const back = (funding: ReturnType<typeof part>[]) => refundPartsOf({ funding, returnedBeforeCents: 0, returnedNowCents: 1 }).map((x) => x.part?.tender?.type);
    expect(back([part(o), part(cash)])).toEqual(['card_other']);
    // ...and off the terminal's card before the other machine's (whatever the order paid).
    expect(back([part(o), part(card)])).toEqual(['card_other']);
    expect(back([part(card), part(o)])).toEqual(['card_other']);
    // Money first: never off points (value that must not leave as money) while the card part keeps it.
    const points = SaleTenderSchema.parse({ id: 'p', type: 'points', amountCents: 1, accountId: 'cust-1' });
    expect(back([part(points), part(o)])).toEqual(['points']);
    // A missing cent (three ways, a third back: each part rounds to 0) goes to cash first.
    expect(back([part(o), part(card), part(cash)])).toEqual(['cash']);
  });

  it("the register's help says how to take it, refund it and match it at closing (HELP-01)", () => {
    const steps = (topic: string, task: string) => REGISTER_HELP.find((t) => t.id === topic)!.tasks.find((t) => t.id === task)!.steps.join(' ');
    expect(steps('sell', 'pay')).toMatch(/Card terminal not working: tap Card \(other machine\) and a manager says yes\. Charge the card on the other card machine/);
    expect(steps('returns', 'refund')).toMatch(/tap Refund on the other card machine \(a manager says yes\), refund it on that machine, then tap Refunded/);
    expect(steps('day', 'close')).toMatch(/Card \(other machine\) payments are listed on the day closing/);
  });

  it('a void sends an other-machine payment back on that machine, in full, and says so when it does not', () => {
    const s = sale(30, (t) => [other(t, { cardBrand: 'Visa', last4: '4242' })], { at: '2026-11-30T20:30:00.000Z' });
    const approvals = [{ action: VOID_SALE_APPROVAL, approvedBy: 'mgr-1', reason: 'Rung up twice' }, ...APPROVED];
    const good = returnOf(s, 31, (t) => [other(t, { cardBrand: 'Visa', last4: '4242' })], approvals, { approvals });
    expect(voidRecordProblems(good, s)).toEqual([]);
    expect(verifySaleRecord(good)).toEqual([]);
    const asCash = returnOf(s, 32, (t) => [{ type: 'cash', amountCents: t }], [approvals[0]!], { approvals: [approvals[0]!] });
    expect(voidRecordProblems(asCash, s)).toEqual(['Card (other machine): $52.08 was paid, but $0.00 goes back that way', "Cash: $52.08 goes back, but the sale wasn't paid that way"]);
  });
});
