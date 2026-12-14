import { describe, expect, it } from 'vitest';
import {
  ApprovalCheckRequestSchema,
  REGISTER_HELP,
  GIFT_CARD_UNCHECKED_DAY_CAP_CENTS,
  GIFT_CARD_UNCHECKED_PAYMENT,
  GIFT_CARD_VARIANT_ID,
  SERVER_CHECKED_ACTIONS,
  SERVER_CHECKED_PAYMENT_APPROVALS,
  ORDER_PAYMENT_VARIANT_ID,
  REGISTER_HELP as HELP,
  UNCHECKED_PAYMENT_TYPES,
  depositBeyondOrderCents,
  giftCardsLoadedCents,
  otherMachineCents,
  uncheckedGiftCardCents,
  type SaleRecord,
} from '../src/index.js';

/**
 * S1-34: gift cards paid for with payments the server can't check (a card on the terminal, the other
 * card machine, a check) are worked out the same way by the register and the API.
 */

type Line = SaleRecord['lines'][number];
type Tender = SaleRecord['tenders'][number];
const card = (cents: number): Line => ({ variantId: GIFT_CARD_VARIANT_ID, giftCardCode: 'GC-0000-0000-1234', netCents: cents, returned: false }) as Line;
const item = (cents: number): Line => ({ variantId: 'v1', giftCardCode: null, netCents: cents, returned: false }) as Line;
const pay = (type: Tender['type'], amountCents: number): Tender => ({ type, amountCents }) as Tender;
const sale = (lines: Line[], tenders: Tender[], kind: SaleRecord['kind'] = 'sale') => ({ kind, lines, tenders });

describe('S1-34: gift card value paid with payments the server cannot check', () => {
  it('counts a card, the other card machine and a check, never cash, gift cards, store credit or points', () => {
    expect([...UNCHECKED_PAYMENT_TYPES]).toEqual(['card', 'card_other', 'check']);
    for (const type of ['card', 'card_other', 'check'] as const) expect(uncheckedGiftCardCents(sale([card(5000)], [pay(type, 5000)]))).toBe(5000);
    for (const type of ['cash', 'gift_card', 'store_credit', 'points'] as const) expect(uncheckedGiftCardCents(sale([card(5000)], [pay(type, 5000)]))).toBe(0);
  });

  it('counts those payments toward the gift cards first, as far as they go', () => {
    // A $50 card and a $50 sweater, paid $50 cash and $50 by card: the card's $50 counts.
    expect(uncheckedGiftCardCents(sale([card(5000), item(5000)], [pay('cash', 5000), pay('card', 5000)]))).toBe(5000);
    // Paid $100 by card: only the card's $50 (the sweater's $50 is an ordinary card sale).
    expect(uncheckedGiftCardCents(sale([card(5000), item(5000)], [pay('card', 10000)]))).toBe(5000);
    // Paid $80 cash and $20 by check: $20.
    expect(uncheckedGiftCardCents(sale([card(5000), item(5000)], [pay('cash', 8000), pay('check', 2000)]))).toBe(2000);
    // Two cards and a top-up, all by card: all of it.
    expect(uncheckedGiftCardCents(sale([card(2500), card(2500), card(10000)], [pay('card', 15000)]))).toBe(15000);
    // No gift card on the sale: nothing, whatever paid for it.
    expect(uncheckedGiftCardCents(sale([item(9000)], [pay('card', 9000)]))).toBe(0);
  });

  it('leaves out returned gift card lines, a return and refunds', () => {
    expect(giftCardsLoadedCents(sale([{ ...card(5000), returned: true }], []))).toBe(0);
    expect(giftCardsLoadedCents(sale([card(5000)], [], 'return'))).toBe(0);
    expect(uncheckedGiftCardCents(sale([card(5000), { ...item(9000), returned: true }], [pay('card', -4000)], 'exchange'))).toBe(0);
  });

  it("leaves out the other machine's payments when its approval was checked by the server", () => {
    const s = sale([card(5000), card(3000)], [pay('card_other', 6000), pay('check', 2000)]);
    expect(uncheckedGiftCardCents(s)).toBe(8000);
    expect(uncheckedGiftCardCents(s, { otherMachineChecked: true })).toBe(2000);
    expect(otherMachineCents(s)).toBe(6000);
    expect(otherMachineCents(sale([], [pay('card_other', -2500)]))).toBe(2500);
  });

  it('the server checks both approvals, with the amount they cover', () => {
    expect([...SERVER_CHECKED_PAYMENT_APPROVALS]).toEqual(['card_other_machine', GIFT_CARD_UNCHECKED_PAYMENT]);
    for (const action of SERVER_CHECKED_PAYMENT_APPROVALS) {
      expect(SERVER_CHECKED_ACTIONS).toContain(action);
      expect(ApprovalCheckRequestSchema.safeParse({ saleId: '00000000-0000-4000-8000-000000000001', action, approverId: 'm1', pin: '482613', amountCents: 5000 }).success).toBe(true);
    }
    expect(GIFT_CARD_UNCHECKED_DAY_CAP_CENTS).toBe(20_000);
  });

  describe("S1-43: a layaway's or special order's deposit used beyond its own items", () => {
    const pickup = (cents: number, orderId: string, extra: Partial<Line> = {}): Line => ({ variantId: 'v1', giftCardCode: null, netCents: cents, totalCents: cents, returned: false, orderId, ...extra }) as Line;
    const deposit = (amountCents: number, accountId: string | null): Tender => ({ type: 'deposit', amountCents, accountId }) as Tender;

    it("counts deposit money beyond the order's own items toward the gift cards, like a card or check", () => {
      // A $10 layaway picked up with $1,000 of deposit, the other $990 put on a gift card: all $990.
      const s = sale([pickup(1000, 'o1'), card(99000)], [deposit(100000, 'o1')]);
      expect(depositBeyondOrderCents(s)).toBe(99000);
      expect(uncheckedGiftCardCents(s)).toBe(99000);
      // Within the order's items: nothing, and a card paying the gift card still counts.
      expect(depositBeyondOrderCents(sale([pickup(5000, 'o1'), card(2000)], [deposit(5000, 'o1'), pay('card', 2000)]))).toBe(0);
      expect(uncheckedGiftCardCents(sale([pickup(5000, 'o1'), card(2000)], [deposit(5000, 'o1'), pay('card', 2000)]))).toBe(2000);
      // Paid in cash on top of a deposit within its items: nothing.
      expect(uncheckedGiftCardCents(sale([pickup(5000, 'o1'), card(2000)], [deposit(5000, 'o1'), pay('cash', 2000)]))).toBe(0);
    });

    it("counts only that order's own items picked up, not another order's, a deposit line or items coming back", () => {
      // Order o2's items don't cover o1's deposit.
      expect(depositBeyondOrderCents(sale([pickup(3000, 'o2'), card(3000)], [deposit(3000, 'o1')]))).toBe(3000);
      // Two deposits from the same order add up against its items.
      expect(depositBeyondOrderCents(sale([pickup(4000, 'o1'), card(2000)], [deposit(3000, 'o1'), deposit(3000, 'o1')]))).toBe(2000);
      // A deposit line (paying more onto the order) and a returned item are not the order's items picked up.
      expect(depositBeyondOrderCents(sale([pickup(2000, 'o1', { variantId: ORDER_PAYMENT_VARIANT_ID }), pickup(1000, 'o1', { returned: true }), card(3000)], [deposit(3000, 'o1')]))).toBe(3000);
      // A deposit naming no order counts in full.
      expect(depositBeyondOrderCents(sale([pickup(3000, 'o1'), card(3000)], [deposit(3000, null)]))).toBe(3000);
      // No deposit, or a gift card's own lines: nothing.
      expect(depositBeyondOrderCents(sale([card(3000)], [pay('card', 3000)]))).toBe(0);
    });

    it("the register's help says giving a deposit back needs a manager's approval on their phone", () => {
      const steps = HELP.find((t) => t.id === 'layaways')!.tasks.find((t) => t.id === 'cancel')!.steps.join(' ');
      expect(steps).toContain('When deposit money goes back, a manager approves it on their phone, so the internet must be on.');
    });
  });

  it("the register's help says when selling a gift card needs a manager's approval on their phone (E-23)", () => {
    const steps = REGISTER_HELP.find((t) => t.id === 'gift-cards')!.tasks.find((t) => t.id === 'sell')!.steps.join(' ');
    expect(steps).toContain('Paid by card, on the other card machine or by check: past $200.00 of gift cards a day at this register, a manager approves the sale on their phone.');
    expect(steps).not.toContain('with their PIN');
  });
});
