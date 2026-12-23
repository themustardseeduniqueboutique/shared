import { describe, expect, it } from 'vitest';
import {
  APPROVAL_ACTION_TEXT,
  APPROVAL_ANSWER_WAIT_SECONDS,
  APPROVAL_PROOF_MAX_AGE_MINUTES,
  APPROVAL_REQUEST_STATUSES,
  APPROVAL_REQUEST_WAIT_MINUTES,
  APPROVAL_REQUESTS_HOUR_LIMIT,
  APPROVAL_REQUESTS_WAITING_LIMIT,
  ApprovalAnswerRequestSchema,
  ApprovalCancelRequestSchema,
  ApprovalCheckRequestSchema,
  ApprovalCheckResponseSchema,
  ApprovalCustomerFactsSchema,
  ApprovalListSchema,
  ApprovalOrderFactsSchema,
  ApprovalRequestCreateSchema,
  ApprovalRequestViewSchema,
  DEPOSIT_GIVE_BACK_WAYS,
  ApprovalRequestStateSchema,
  SERVER_CHECKED_ACTIONS,
  SERVER_CHECKED_APPROVALS,
  SERVER_CHECKED_CASH_APPROVALS,
  SERVER_CHECKED_ORDER_APPROVALS,
} from '../src/approvals.js';
import { CASH_APPROVAL_CHECKS, CASH_APPROVAL_CHECK_TEXT, DAY_CLOSING_FLAG_TEXT, ShiftEventSchema } from '../src/cash.js';
import { priceCart } from '../src/pricing.js';
import { SaleRecordSchema } from '../src/schemas.js';

const SALE = '00000000-0000-4000-8000-000000000001';

function record(approvals: unknown[]) {
  const p = priceCart([{ lineId: 'l1', variantId: 'dress', quantity: 1, unitPriceCents: 4000, taxClassId: null }], []);
  return {
    id: SALE,
    kind: 'sale',
    registerId: 'reg-1',
    receiptNumber: 'R1-000001',
    staffUserId: 'cashier-1',
    completedAt: '2026-12-08T15:00:00.000Z',
    lines: p.lines.map((l) => ({ ...l, sku: 'DR-M', description: 'Dress M' })),
    taxes: p.taxes,
    ...p.totals,
    tenders: [{ id: 't1', type: 'cash', amountCents: p.totals.totalCents }],
    changeDueCents: 0,
    approvals,
  };
}

describe('server-checked approvals (S1-03)', () => {
  it('a record keeps the proof on an approval, and an approval without one stays without one', () => {
    const parsed = SaleRecordSchema.parse(
      record([
        { action: 'return_without_receipt', approvedBy: 'manager-1', reason: null, proof: 'v1.1765206000.abc' },
        { action: 'return_after_window', approvedBy: 'manager-1', reason: 'R1-000001 (40 days)' },
      ]),
    );
    expect(parsed.approvals[0]).toEqual({ action: 'return_without_receipt', approvedBy: 'manager-1', reason: null, proof: 'v1.1765206000.abc' });
    expect(parsed.approvals[1]).toEqual({ action: 'return_after_window', approvedBy: 'manager-1', reason: 'R1-000001 (40 days)' });
    expect('proof' in parsed.approvals[1]!).toBe(false);
    expect(SaleRecordSchema.safeParse(record([{ action: 'return_without_receipt', approvedBy: 'manager-1', proof: '' }])).success).toBe(false);
    expect(SaleRecordSchema.safeParse(record([{ action: 'return_without_receipt', approvedBy: 'manager-1', proof: 'x'.repeat(201) }])).success).toBe(false);
  });

  it('the check request takes only the approvals the server checks, a sale id and a 4 to 8 digit PIN', () => {
    expect(SERVER_CHECKED_APPROVALS).toEqual(['return_without_receipt', 'refund_tender_change']);
    // R-14: a customer added to a sale from an earlier day (customer-claim.test.ts).
    expect(SERVER_CHECKED_ACTIONS).toEqual(['return_without_receipt', 'refund_tender_change', 'cash_movement', 'close_day', 'card_other_machine', 'gift_card_unchecked_payment', 'order_cancel', 'add_customer_later']);
    // S1-43: giving back a layaway's or special order's deposit (its subject is the order).
    expect(SERVER_CHECKED_ORDER_APPROVALS).toEqual(['order_cancel']);
    expect(APPROVAL_ACTION_TEXT.order_cancel).toBe('Give back a layaway or special order deposit');
    expect(ApprovalCheckRequestSchema.safeParse({ ...{ saleId: SALE, approverId: 'manager-1', pin: '48213' }, action: 'order_cancel', amountCents: 100_000 }).success).toBe(true);
    const ok = { saleId: SALE, action: 'refund_tender_change', approverId: 'manager-1', pin: '48213' };
    expect(ApprovalCheckRequestSchema.parse(ok)).toEqual(ok);
    for (const bad of [
      { ...ok, action: 'discount' },
      { ...ok, saleId: 'not-a-uuid' },
      { ...ok, pin: '123' },
      { ...ok, pin: '123456789' },
      { ...ok, pin: '12a4' },
      { ...ok, approverId: '' },
    ]) {
      expect(ApprovalCheckRequestSchema.safeParse(bad).success).toBe(false);
    }
    expect(ApprovalCheckResponseSchema.parse({ action: 'return_without_receipt', approvedBy: 'manager-1', proof: 'v1.1.x', checkedAt: '2026-12-08T15:00:00.000Z' }).proof).toBe('v1.1.x');
  });
  it('S1-33: the request may say how much the approval covers, the answer what the proof covers and until when', () => {
    const ok = { saleId: SALE, action: 'return_without_receipt', approverId: 'manager-1', pin: '48213', amountCents: 4330 };
    expect(ApprovalCheckRequestSchema.parse(ok)).toEqual(ok);
    // Left out by a register from before S1-33: the server reads it as $0.00.
    expect(ApprovalCheckRequestSchema.parse({ ...ok, amountCents: undefined }).amountCents).toBeUndefined();
    for (const amountCents of [-1, 1.5, 100_000_001, '4330']) expect(ApprovalCheckRequestSchema.safeParse({ ...ok, amountCents }).success).toBe(false);
    const answer = { action: 'return_without_receipt', approvedBy: 'manager-1', proof: 'v2.1.4330.x', checkedAt: '2026-12-08T15:00:00.000Z', amountCents: 4330, expiresAt: '2026-12-08T16:00:00.000Z' };
    expect(ApprovalCheckResponseSchema.parse(answer)).toEqual(answer);
    expect(APPROVAL_PROOF_MAX_AGE_MINUTES).toBe(60);
  });

  it("S1-35: a cash movement's or a day close's approval can be checked by the server, and its proof rides on the day event", () => {
    expect(SERVER_CHECKED_CASH_APPROVALS).toEqual(['cash_movement', 'close_day']);
    const ask = { saleId: SALE, action: 'cash_movement', approverId: 'manager-1', pin: '48213', amountCents: 30000 };
    expect(ApprovalCheckRequestSchema.parse(ask)).toEqual(ask);
    expect(ApprovalCheckRequestSchema.parse({ ...ask, action: 'close_day', amountCents: 0 }).action).toBe('close_day');
    expect(ApprovalCheckResponseSchema.parse({ action: 'cash_movement', approvedBy: 'manager-1', proof: 'v2.1.30000.x', checkedAt: '2026-12-08T15:00:00.000Z' }).action).toBe('cash_movement');
    const base = { id: '00000000-0000-4000-8000-000000000002', shiftId: '00000000-0000-4000-8000-000000000003', registerId: 'reg-1', staffUserId: 'cashier-1', at: '2026-12-08T15:00:00.000Z' };
    const out = { ...base, type: 'movement', kind: 'out', amountCents: 30000, reason: 'Supplies', approvedBy: 'manager-1', approvalProof: 'v2.1765206000.30000.abc' };
    expect(ShiftEventSchema.parse(out)).toMatchObject({ approvalProof: 'v2.1765206000.30000.abc' });
    // A register offline, or from before S1-35, sends none.
    const { approvalProof: _p, ...offline } = out;
    expect('approvalProof' in ShiftEventSchema.parse(offline)).toBe(false);
    expect(ShiftEventSchema.safeParse({ ...out, approvalProof: 'x'.repeat(201) }).success).toBe(false);
    // Day closings says how each was checked; only an approval the server checked counts as approved
    // (E-23: a manager's tap on their phone; a PIN is checked at the register only).
    expect(Object.keys(CASH_APPROVAL_CHECK_TEXT)).toEqual([...CASH_APPROVAL_CHECKS]);
    expect(CASH_APPROVAL_CHECK_TEXT.server).toBe('approved on their phone');
    expect(Object.values(CASH_APPROVAL_CHECK_TEXT).filter((t) => t.includes('PIN'))).toEqual(['PIN checked at the register only']);
    expect(CASH_APPROVAL_CHECK_TEXT.till).toBe('PIN checked at the register only');
    expect(DAY_CLOSING_FLAG_TEXT.unapproved_movement).toMatch(/no manager's approval checked by the server \(a PIN checked at the register only, or none\)/);
    expect(DAY_CLOSING_FLAG_TEXT.unapproved_close).toMatch(/approval checked by the server/);
    // S1-39's carry-over: a manager's own cash out or drop needs the approval too, so the warning says so.
    expect(DAY_CLOSING_FLAG_TEXT.unapproved_movement).toMatch(/, or a manager's own cash out or drop to safe, has no manager's approval checked by the server/);
  });

  describe('E-23 (D96): a manager approves on their phone', () => {
    const REQ = '00000000-0000-4000-8000-0000000000aa';
    const ask = { id: REQ, saleId: SALE, action: 'return_without_receipt', amountCents: 2500, staffId: 'cashier-1' };

    it('the register asks with its own id, the sale, the action, the amount and who is signed in; the rest is optional', () => {
      expect(ApprovalRequestCreateSchema.parse(ask)).toEqual(ask);
      const full = {
        ...ask,
        why: '$25.00 from items returned without a receipt goes into store credit.',
        lines: [{ description: 'Dress M', quantity: 1, totalCents: -2500, returned: true }],
        moreLines: 0,
        saleTotalCents: -2500,
      };
      expect(ApprovalRequestCreateSchema.parse(full)).toEqual(full);
      for (const action of SERVER_CHECKED_ACTIONS) expect(ApprovalRequestCreateSchema.safeParse({ ...ask, action }).success).toBe(true);
      for (const bad of [
        { ...ask, id: 'not-a-uuid' },
        { ...ask, saleId: 'not-a-uuid' },
        { ...ask, action: 'discount' },
        { ...ask, amountCents: -1 },
        { ...ask, amountCents: 1.5 },
        { ...ask, amountCents: 100_000_001 },
        { ...ask, staffId: '' },
        { ...ask, why: 'x'.repeat(401) },
        { ...ask, lines: Array.from({ length: 31 }, () => ({ description: 'Dress M', quantity: 1, totalCents: 100 })) },
        { ...ask, lines: [{ description: 'x'.repeat(121), quantity: 1, totalCents: 100 }] },
        { ...ask, pin: undefined, amountCents: undefined },
      ]) {
        expect(ApprovalRequestCreateSchema.safeParse(bad).success).toBe(false);
      }
      // No PIN goes with it: an extra field is dropped, never kept.
      expect('pin' in ApprovalRequestCreateSchema.parse({ ...ask, pin: '48213' })).toBe(false);
    });

    it('the answer: the state, and when approved the same proof POST /register/approvals gave', () => {
      expect(APPROVAL_REQUEST_STATUSES).toEqual(['waiting', 'approved', 'declined', 'cancelled', 'expired']);
      const waiting = { id: REQ, code: 'KX7Q', status: 'waiting', expiresAt: '2026-12-08T15:05:00.000Z' };
      expect(ApprovalRequestStateSchema.parse(waiting)).toEqual(waiting);
      const approval = { action: 'return_without_receipt', approvedBy: 'manager-1', proof: 'v2.1765206000.2500.x', checkedAt: '2026-12-08T15:01:00.000Z', amountCents: 2500, expiresAt: '2026-12-08T16:01:00.000Z' };
      const approved = { ...waiting, status: 'approved', answeredBy: { id: 'manager-1', name: 'Morgan' }, answeredAt: '2026-12-08T15:01:00.000Z', approval };
      expect(ApprovalRequestStateSchema.parse(approved)).toEqual(approved);
      expect(ApprovalRequestStateSchema.safeParse({ ...waiting, status: 'maybe' }).success).toBe(false);
      expect(ApprovalAnswerRequestSchema.parse({ id: REQ, waitSeconds: APPROVAL_ANSWER_WAIT_SECONDS })).toEqual({ id: REQ, waitSeconds: 20 });
      expect(ApprovalAnswerRequestSchema.safeParse({ id: REQ, waitSeconds: 21 }).success).toBe(false);
      expect(ApprovalCancelRequestSchema.safeParse({ id: 'x' }).success).toBe(false);
      expect(ApprovalListSchema.parse({ waiting: [], recent: [], serverTime: '2026-12-08T15:00:00.000Z' }).waiting).toEqual([]);
    });

    it('S1-48: an order cancel says how the deposit goes back, and the manager sees the order as the server has it', () => {
      expect(DEPOSIT_GIVE_BACK_WAYS).toEqual(['cash', 'gift_card', 'store_credit']);
      const cancel = { ...ask, action: 'order_cancel', amountCents: 50_000, givesBackAs: 'cash' };
      expect(ApprovalRequestCreateSchema.parse(cancel)).toEqual(cancel);
      expect(ApprovalRequestCreateSchema.safeParse({ ...cancel, givesBackAs: 'card' }).success).toBe(false);
      const view = {
        id: REQ,
        code: 'KX7Q',
        status: 'waiting',
        action: 'order_cancel',
        amountCents: 50_000,
        registerId: 'reg-1',
        registerName: 'Front register',
        staff: { id: 'cashier-1', name: 'Casey' },
        why: "Ann's layaway: she changed her mind",
        lines: [],
        moreLines: 0,
        saleTotalCents: null,
        createdAt: '2026-12-08T15:00:00.000Z',
        expiresAt: '2026-12-08T15:05:00.000Z',
        answeredBy: null,
        answeredAt: null,
        usedAt: null,
      };
      const order = { number: 'L12', type: 'layaway', customerName: 'Bob Customer', depositHeldCents: 50_000, givesBackCents: 50_000, givesBackAs: 'cash' };
      expect(ApprovalRequestViewSchema.parse({ ...view, order })).toEqual({ ...view, order });
      // A server from before S1-48 leaves it out; an order no longer there is null.
      expect(ApprovalRequestViewSchema.parse(view)).toEqual(view);
      expect(ApprovalRequestViewSchema.parse({ ...view, order: null }).order).toBeNull();
      expect(ApprovalOrderFactsSchema.safeParse({ ...order, givesBackAs: null }).success).toBe(true);
      expect(ApprovalOrderFactsSchema.safeParse({ ...order, type: 'sale' }).success).toBe(false);
      // UN-158: where it stands, what the store keeps and what already goes back (left out by an older server, as above).
      const kept = { ...order, status: 'cancelled', keptCents: 50_000, dueCents: 0 };
      expect(ApprovalRequestViewSchema.parse({ ...view, order: kept }).order).toEqual(kept);
      expect(ApprovalOrderFactsSchema.safeParse({ ...kept, status: 'lost' }).success).toBe(false);
    });

    it("S1-78: adding a customer to an earlier day's sale names the customer, and the manager sees them as the server has them", () => {
      const add = { ...ask, action: 'add_customer_later', amountCents: 5208, customerId: 'cust-1' };
      expect(ApprovalRequestCreateSchema.parse(add)).toEqual(add);
      // A register from before S1-78 names none: shared still reads it (the server refuses it).
      const { customerId: _none, ...older } = add;
      expect(ApprovalRequestCreateSchema.parse(older)).toEqual(older);
      for (const customerId of ['', 'x'.repeat(65), 42, null]) expect(ApprovalRequestCreateSchema.safeParse({ ...add, customerId }).success).toBe(false);
      const view = {
        id: REQ,
        code: 'KX7Q',
        status: 'waiting',
        action: 'add_customer_later',
        amountCents: 5208,
        registerId: 'reg-1',
        registerName: 'Front register',
        staff: { id: 'cashier-1', name: 'Casey' },
        why: null,
        lines: [],
        moreLines: 0,
        saleTotalCents: 5208,
        createdAt: '2026-12-08T15:00:00.000Z',
        expiresAt: '2026-12-08T15:05:00.000Z',
        answeredBy: null,
        answeredAt: null,
        usedAt: null,
      };
      const customer = { id: 'cust-1', name: 'Ann Customer' };
      expect(ApprovalRequestViewSchema.parse({ ...view, customer })).toEqual({ ...view, customer });
      // A request that names none is null (its tap can't be used); a server from before S1-78 leaves it out.
      expect(ApprovalRequestViewSchema.parse({ ...view, customer: null }).customer).toBeNull();
      expect(ApprovalRequestViewSchema.parse(view)).toEqual(view);
      expect(ApprovalCustomerFactsSchema.safeParse({ id: 'cust-1' }).success).toBe(false);
    });

    it('S1-45: a refund another way than it was paid is one approval, named as such (cash for a card as well as store credit)', () => {
      expect(APPROVAL_ACTION_TEXT.refund_tender_change).toBe('Refund another way than it was paid');
    });

    it('every action the server checks has plain words, and the timings are as documented', () => {
      expect(Object.keys(APPROVAL_ACTION_TEXT).sort()).toEqual([...SERVER_CHECKED_ACTIONS].sort());
      for (const words of Object.values(APPROVAL_ACTION_TEXT)) expect(words).toMatch(/^[A-Z][a-z ,]+$/);
      expect([APPROVAL_REQUEST_WAIT_MINUTES, APPROVAL_ANSWER_WAIT_SECONDS, APPROVAL_REQUESTS_WAITING_LIMIT, APPROVAL_REQUESTS_HOUR_LIMIT]).toEqual([5, 20, 3, 30]);
    });
  });
});
