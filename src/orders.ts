import { z } from 'zod';
import type { SaleRecord } from './schemas.js';
import { lineSign } from './exchange.js';
import type { SetAside } from './inventory.js';
import { formatUsd, percentOf } from './money.js';

/**
 * Layaway and special orders (Erply wiki 1710 layaway prepayment, 1815 cancellation fee;
 * simplified to one "order" with a type).
 *
 *  - LAYAWAY: the customer picks items, pays a deposit, pays the rest over time, and takes the
 *    items home at pickup. Status: open → ready (paid in full) → picked_up, or cancelled.
 *  - SPECIAL ORDER: the store orders an item for a customer, usually with a deposit. Status:
 *    open (ordered) → ready (arrived; staff call the customer) → picked_up, or cancelled.
 *
 * Money rules (deposits are LIABILITIES, not sales):
 *  - A deposit or payment is a register transaction with one line: variantId
 *    ORDER_PAYMENT_VARIANT_ID, `orderId`, not taxable, no discount. It syncs like any sale (so
 *    cash, card and the cash drawer all work as usual); the API adds it to the order and the
 *    daily report lists it under deposits, not sales.
 *  - Pickup is a normal sale of the order's items (revenue and tax are recognized then) paid
 *    first with a `deposit` tender (accountId = order id) for the money already paid.
 *  - Picking up part of an order (G-06, owner D56) leaves the rest on it, open: the deposit pays for
 *    what is taken, up to what that costs, and what is left of it stays for the rest. The order's
 *    items are then those still on it, its total what they come to, and `paidCents` what is held
 *    toward them; what went before is in `pickups`.
 *  - Cancelling a layaway keeps everything paid as the store's fee, unless a manager gives some back
 *    and says why (`cancelKeepsPaid`); cancelling a special order keeps an optional fee. What goes
 *    back is refunded with a return transaction whose line is an ORDER_PAYMENT line (cash, gift card
 *    or store credit).
 */

const cents = z.int().refine(Number.isSafeInteger, 'must be a safe integer');
const nonNegCents = cents.refine((v) => v >= 0, 'must not be negative');
const id = z.string().min(1).max(64);
const isoDate = z.iso.datetime({ offset: true });
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');

/** Pseudo variant id of a deposit/payment line (no catalog product). */
export const ORDER_PAYMENT_VARIANT_ID = 'order-payment';
export const ORDER_PAYMENT_SKU = 'DEPOSIT';
/**
 * Pseudo variant id of an order item that isn't in the catalog (a special order for something
 * the store doesn't stock yet, or an order re-entered by hand at cutover). Sold at pickup at the
 * price agreed on the order; inventory skips it.
 */
export const ORDER_ITEM_VARIANT_ID = 'order-item';
export const ORDER_ITEM_SKU = 'SPECIAL';

export const ORDER_TYPES = ['layaway', 'special_order'] as const;
export type OrderType = (typeof ORDER_TYPES)[number];
export const ORDER_STATUSES = ['open', 'ready', 'picked_up', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_TYPE_LABELS: Record<OrderType, string> = { layaway: 'Layaway', special_order: 'Special order' };

/**
 * A layaway needs the customer's record, not just a name (D61, Erply's way: "You cannot create a
 * layaway payment for a default POS customer"); the register's New customer makes one. A special
 * order can still be for a name and phone alone.
 */
export function orderNeedsCustomerRecord(type: OrderType): boolean {
  return type === 'layaway';
}

/**
 * UN-148 (owner D62, D128): cancelling a layaway, one past its date too, keeps everything paid as the
 * store's fee. Giving some of it back is an exception a manager makes, with the reason
 * (OrderCancelSchema `giveBackCents`, `feeReason`). Cancelling a special order keeps only the fee
 * typed in, and the rest goes back, as before.
 */
export function cancelKeepsPaid(type: OrderType): boolean {
  return type === 'layaway';
}

/**
 * Words staff see for a status, by order type. Q222: an order Erply picked up or cancelled after the open-order import
 * brought it over (UN-59) says where that happened.
 */
export function orderStatusLabel(type: OrderType, status: OrderStatus, settledInErply = false): string {
  if (status === 'open') return type === 'layaway' ? 'Open' : 'Ordered';
  if (status === 'ready') return type === 'layaway' ? 'Paid in full' : 'Arrived';
  if (status === 'picked_up') return settledInErply ? 'Picked up in Erply' : 'Picked up';
  return settledInErply ? 'Cancelled in Erply' : 'Cancelled';
}

/**
 * Committed stock (X-02 / G-02, K2): which orders set their catalog items aside, and as what. An
 * open layaway (still being paid, or paid in full) holds its items for the customer; a special
 * order holds them once it has arrived (before that they aren't in the store). A picked-up order
 * took its items out of stock with the pickup sale; a cancelled one frees them.
 */
export function setAsideKind(type: OrderType, status: OrderStatus): keyof SetAside | null {
  if (status !== 'open' && status !== 'ready') return null;
  if (type === 'layaway') return 'layaways';
  return status === 'ready' ? 'specialOrders' : null;
}

/** The units each catalog item has set aside on these orders (`setAsideKind`); items not in the catalog (ORDER_ITEM_VARIANT_ID) are never stock. */
export function setAsideByVariant(orders: Iterable<{ type: OrderType; status: OrderStatus; items: readonly { variantId: string; quantity: number }[] }>): Map<string, SetAside> {
  const out = new Map<string, SetAside>();
  for (const o of orders) {
    const kind = setAsideKind(o.type, o.status);
    if (!kind) continue;
    for (const it of o.items) {
      if (it.variantId === ORDER_ITEM_VARIANT_ID) continue;
      const s = out.get(it.variantId) ?? { layaways: 0, specialOrders: 0 };
      s[kind] += it.quantity;
      out.set(it.variantId, s);
    }
  }
  return out;
}

export const DiscountSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('percent'), basisPoints: z.int().min(0).max(10_000), reason: z.string().max(200).optional() }),
  z.object({ kind: z.literal('amount'), cents: nonNegCents, reason: z.string().max(200).optional() }),
]);

/** One item on an order, priced as it was in the cart when the order was created. */
export const OrderItemSchema = z.object({
  lineId: id,
  variantId: id,
  sku: z.string().max(64),
  description: z.string().max(300),
  quantity: z.int().min(1).max(999),
  unitPriceCents: nonNegCents,
  taxClassId: id.nullable(),
  discount: DiscountSchema.nullable().default(null),
  /** Set when the price differs from the catalog (a manager approved it at the register). */
  priceReason: z.string().trim().max(200).nullable().default(null),
  /**
   * The promotion whose price the item has (its money off is in `discount`), and its name on the receipt, as a sale's line
   * keeps them (schemas.ts SaleLine): an order takes the prices the sale showed when it was made, and its pickup sells at
   * them whether or not the promotion still runs. Left out where no promotion set the price, and by older registers.
   */
  promotionId: id.nullable().optional(),
  discountLabel: z.string().max(60).nullable().optional(),
  /**
   * Whether it was final sale at that price (marked so, or a clearance price), for the pickup's line to say (SaleLine
   * `finalSale`). Left out where it doesn't apply or wasn't known, and by older registers: the pickup then goes by the
   * product's mark.
   */
  finalSale: z.boolean().optional(),
});
export type OrderItem = z.infer<typeof OrderItemSchema>;

export const OrderCreateSchema = z.object({
  /** UUID made by the register: creating the same order twice (a retry) returns the first one. */
  id: z.uuid(),
  type: z.enum(ORDER_TYPES),
  customerId: id.nullable().default(null),
  customerName: z.string().trim().min(1).max(200),
  customerPhone: z.string().trim().max(40).nullable().default(null),
  customerEmail: z.string().trim().max(200).nullable().default(null),
  items: z.array(OrderItemSchema).min(1).max(100),
  cartDiscount: DiscountSchema.nullable().default(null),
  dueDate: day.nullable().default(null),
  notes: z.string().max(1000).nullable().default(null),
  staffUserId: id,
  /** RC-14: who approved the layaway's terms (LAYAWAY_TERMS_APPROVAL), when a manager had to. Older registers leave it out. */
  termsApprovedBy: id.nullable().optional(),
});
export type OrderCreate = z.infer<typeof OrderCreateSchema>;

export const ORDER_PAYMENT_KINDS = ['payment', 'refund', 'applied', 'imported'] as const;

export const OrderPaymentSchema = z.object({
  id: z.number().int(),
  /**
   * payment = deposit or later payment · refund = deposit given back · applied = used at pickup ·
   * imported = paid before cutover (in Erply), entered when the order was brought over.
   */
  kind: z.enum(ORDER_PAYMENT_KINDS),
  amountCents: cents,
  saleId: z.string().nullable(),
  receiptNumber: z.string().nullable(),
  registerId: z.string().nullable(),
  at: isoDate,
});
export type OrderPayment = z.infer<typeof OrderPaymentSchema>;

/**
 * UN-156: one decision about a closed order's money, made on its own day (the cancel's day is never changed):
 *  - `late_kept`: a payment reached the server after the cancel, and the store keeps it (its fee goes up by it);
 *  - `late_given_back`: a payment reached the server after the order was closed, and it goes back to the customer;
 *  - `given_back` (UN-158): a manager gave back some of what a cancelled layaway kept (its fee goes down by it);
 *  - `late_pickup` (UN-338): a pickup reached the server after the cancel, so the order was picked up after all (the
 *    amount is the deposit it was paid with; the fee the cancel kept is let go).
 *  - `pickup_short` (G-06): a pickup of an order still open used deposit that another pickup had used first.
 * A kind this package doesn't know (a newer api's) still reads: `orderFeeChangeWords` has words for it.
 */
export const OrderFeeChangeSchema = z.object({
  at: isoDate,
  kind: z.string().max(24),
  amountCents: nonNegCents,
  reason: z.string().nullable(),
  /** The manager who decided it, by name; null when the staff record is gone. */
  by: z.string().nullable(),
});
export type OrderFeeChange = z.infer<typeof OrderFeeChangeSchema>;

/** UN-156: a fee change as staff read it on the order ("$20.00 came in after it was closed: the store keeps it"). */
export function orderFeeChangeWords(c: Pick<OrderFeeChange, 'kind' | 'amountCents'>): string {
  const amount = formatUsd(c.amountCents);
  if (c.kind === 'late_kept') return `${amount} came in after it was closed: the store keeps it`;
  if (c.kind === 'late_given_back') return `${amount} came in after it was closed: it goes back to the customer`;
  if (c.kind === 'late_pickup') return `it was picked up, though it had been cancelled${c.amountCents > 0 ? `: ${amount} of the deposit went toward the sale` : ''}`;
  // WP-6: a layaway's last payment made in time.
  if (c.kind === 'late_put_back') return `${amount} paid in time came in after it was cancelled: the layaway was put back with everything paid`;
  if (c.kind === 'late_all_back') return `${amount} paid in time came in after it was cancelled: everything the customer paid goes back`;
  if (c.kind === 'given_back') return `${amount} of what the store kept goes back to the customer`;
  if (c.kind === 'pickup_short') return `a pickup used ${amount} of deposit that wasn't there any more: the store is out that much`;
  return `${amount} changed after it was closed`;
}

/** G-06: one earlier pickup of part of an order that then stayed open (or was cancelled later). */
export const OrderPickupSchema = z.object({
  saleId: z.string(),
  receiptNumber: z.string().nullable(),
  at: isoDate,
  /** The order's deposit used on it. */
  depositCents: nonNegCents,
  items: z.array(z.object({ description: z.string(), sku: z.string(), quantity: z.number().int(), netCents: cents })),
});
export type OrderPickup = z.infer<typeof OrderPickupSchema>;

export const OrderSchema = z.object({
  id: z.string(),
  /** Short number staff say out loud, e.g. "L1001" or "S1002". */
  number: z.string(),
  type: z.enum(ORDER_TYPES),
  status: z.enum(ORDER_STATUSES),
  statusLabel: z.string(),
  customerId: z.string().nullable(),
  customerName: z.string(),
  customerPhone: z.string().nullable(),
  customerEmail: z.string().nullable(),
  itemCount: z.number().int(),
  /** Items' total including tax, estimated with the tax rates at creation (pickup uses current rates). */
  totalCents: cents,
  /** Deposits and payments, minus refunds. */
  paidCents: cents,
  /** Deposit money used to pay for the pickup sale. */
  appliedCents: cents,
  /** Cancellation fee kept by the store, as it stands now (with OrderDetail `feeChanges` in it). */
  feeCents: cents,
  /** Still to pay before (or at) pickup. */
  balanceCents: cents,
  /** Closed orders (cancelled, or picked up for less than was paid): deposit money still to give back. */
  refundDueCents: cents,
  dueDate: day.nullable(),
  overdue: z.boolean(),
  notes: z.string().nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
  readyAt: isoDate.nullable(),
  pickedUpAt: isoDate.nullable(),
  cancelledAt: isoDate.nullable(),
  pickupSaleId: z.string().nullable(),
  /**
   * Q222 (UN-59): when the POS learned that Erply picked up or cancelled this order, which the open-order import had
   * brought over as open; its status and those times are Erply's. Settled in Erply: it owes nothing here either way,
   * and nothing here can pay, refund or change it. Null on every other order. Optional: an api from before Q222
   * leaves it out.
   */
  settledInErplyAt: isoDate.nullable().optional(),
});
export type Order = z.infer<typeof OrderSchema>;

export const OrderDetailSchema = OrderSchema.extend({
  items: z.array(OrderItemSchema),
  cartDiscount: DiscountSchema.nullable(),
  cancelReason: z.string().nullable(),
  /**
   * UN-160: why some of a cancelled layaway's money goes back (OrderCancelSchema `feeReason`); null when the store
   * kept it all, and on every other order. Optional: an api from before UN-160 leaves it out.
   */
  feeReason: z.string().nullable().optional(),
  /** Where an order brought over at cutover came from, e.g. "Erply PREPAYMENT 1234". */
  reference: z.string().nullable(),
  /**
   * Q222: Erply's number for an order brought over from Erply, from its reference ("Erply ORDER O-1234" gives
   * "O-1234"), by which staff find it there; its `createdAt` is then the day it was brought over. Null when the
   * reference names no Erply document. Optional: an api from before Q222 leaves it out.
   */
  erplyNumber: z.string().nullable().optional(),
  payments: z.array(OrderPaymentSchema),
  /**
   * BT-316: how much of the money still held for it was paid with a gift card. When money goes back, that part goes back
   * onto a gift card, and first (`giftCardPart`). Left out when there is none, and by an api from before it.
   */
  giftCardHeldCents: cents.optional(),
  /**
   * UN-156: what a manager decided about its money after it was closed, oldest first; `feeCents` has them in it. Left
   * out when there is none, and by an api from before UN-156.
   */
  feeChanges: z.array(OrderFeeChangeSchema).optional(),
  /**
   * G-06: the earlier pickups of part of it, oldest first; empty when there was none. `items`, the total and what is
   * paid are then about what was still on the order. Left out by an api from before G-06, which closes an order at its
   * first pickup: the register offers to keep the rest only when this is here.
   */
  pickups: z.array(OrderPickupSchema).optional(),
});
export type OrderDetail = z.infer<typeof OrderDetailSchema>;

/**
 * BT-316 (the website: "Gift-card value is re-issued to a gift card, not paid out as cash"): of `goesBackCents` of an order's
 * money, the part that goes back onto a gift card because one paid it. It goes first, so a fee the store keeps comes out of
 * the rest, and no gift card value leaves as cash or store credit.
 */
export const giftCardPart = (o: { giftCardHeldCents?: number }, goesBackCents: number): number => Math.max(0, Math.min(goesBackCents, o.giftCardHeldCents ?? 0));

/**
 * An open order brought over at cutover (Erply layaways and special orders still open), entered
 * by hand in the back office or imported. `paidCents` was taken before cutover: it is recorded as
 * an `imported` payment, not a sale (that money is already in the old system's books).
 */
export const OrderOpenSchema = z.object({
  id: z.uuid(),
  type: z.enum(ORDER_TYPES),
  customerId: id.nullable().default(null),
  /** The customer as the old system knows them, e.g. "erply:1234" (see GiftCardImportSchema). */
  customerRef: z.string().trim().min(1).max(100).nullable().default(null),
  /** Required unless the customer is found (then name, phone and email come from the customer). */
  customerName: z.string().trim().min(1).max(200).nullable().default(null),
  customerPhone: z.string().trim().max(40).nullable().default(null),
  customerEmail: z.string().trim().max(200).nullable().default(null),
  items: z.array(OrderItemSchema).min(1).max(100),
  dueDate: day.nullable().default(null),
  notes: z.string().max(1000).nullable().default(null),
  paidCents: nonNegCents,
  /** Special orders: true when the item is already in the store. */
  arrived: z.boolean().default(false),
  reference: z.string().trim().max(100).nullable().default(null),
});
export type OrderOpen = z.infer<typeof OrderOpenSchema>;

export const OrderImportSchema = z.object({
  dryRun: z.boolean().default(false),
  orders: z.array(OrderOpenSchema).min(1).max(500),
});
export type OrderImport = z.infer<typeof OrderImportSchema>;

export const OrderSearchSchema = z.object({
  text: z.string().trim().max(100).optional(),
  /** 'active' = open or ready (default at the register). */
  status: z.enum([...ORDER_STATUSES, 'active', 'all']).default('active'),
  type: z.enum(ORDER_TYPES).optional(),
  overdue: z.boolean().optional(),
  limit: z.int().min(1).max(200).default(50),
  offset: z.int().min(0).default(0),
});
export type OrderSearch = z.infer<typeof OrderSearchSchema>;

export const OrderCancelSchema = z.object({
  /** Kept by the store; the rest of the deposit is refunded. Not used when `giveBackCents` is sent. */
  feeCents: nonNegCents.default(0),
  reason: z.string().trim().min(2).max(300),
  /**
   * UN-148: what goes back to the customer. The store keeps the rest of what was paid when the server
   * cancels it, so a payment that arrives meanwhile is kept, never given back by itself; 0 keeps
   * everything. A sender also sends `feeCents` as it saw it, for an api from before UN-148.
   */
  giveBackCents: nonNegCents.optional(),
  /** UN-148: why a layaway's fee is less than everything paid (`cancelKeepsPaid`): the api refuses to give any back without it. */
  feeReason: z.string().trim().min(2).max(300).optional(),
});
export type OrderCancel = z.infer<typeof OrderCancelSchema>;

/** UN-156: what happens to a payment that reached the server after its order was closed. */
export const LATE_PAYMENT_CHOICES = ['keep', 'give_back'] as const;
export type LatePaymentChoice = (typeof LATE_PAYMENT_CHOICES)[number];

/** UN-156: a manager's decision on Needs attention about a kept sale's payment toward a closed order. */
export const LatePaymentDecisionSchema = z.object({
  orderId: id,
  choice: z.enum(LATE_PAYMENT_CHOICES),
  /**
   * The payment as the manager's screen showed it. The kept sale can be sent again with other contents: the api refuses
   * the decision when the payment isn't this amount any more, and books it only while it still is.
   */
  amountCents: z.int().min(1),
  /** Why it isn't what the store does by itself (`latePaymentRule`): the api refuses the other choice without it. */
  reason: z.string().trim().min(2).max(300).optional(),
});
export type LatePaymentDecision = z.infer<typeof LatePaymentDecisionSchema>;

/**
 * UN-338: a manager's yes, on Needs attention, to booking a pickup that reached the server after its order was
 * cancelled. The items are gone and the customer paid, so there is nothing to choose, only to check. Both amounts are as
 * the manager's screen showed them: the api refuses when either has changed, then and when it books the sale.
 */
export const LatePickupDecisionSchema = z.object({
  orderId: id,
  /** The order's deposit the sale is paid with. */
  depositCents: nonNegCents,
  /** How much of that had already gone back to the customer (or been used): what the store is out. */
  shortCents: nonNegCents,
});
export type LatePickupDecision = z.infer<typeof LatePickupDecisionSchema>;

/**
 * RC-11: what is known of a late payment on a cancelled layaway besides its order: whether it was taken by the pay-by
 * date and would have paid the layaway off in full then, and whether the store gives such a payment back first (the
 * api's setting `giveBackInTimePayment`).
 */
export interface LatePaymentFacts {
  paidOffInTime: boolean;
  giveBackInTime: boolean;
}

/**
 * UN-156: what the store does with a payment that reached the server after its order was closed, unless a manager says
 * otherwise and why: a cancelled layaway's is kept, as everything else paid on it is (owner D128); a cancelled special
 * order's goes back, as its deposit does; a picked-up order's goes back, since the customer owes nothing more on it, and
 * `only`: there is no fee on a pickup to keep it as.
 *
 * RC-11: a layaway's last payment, made in time, goes back instead: the customer kept to the layaway's terms. Default,
 * owner may change it (`giveBackInTime`). Without `facts` (nobody worked them out) it is as before.
 */
export function latePaymentRule(o: { type: OrderType; status: OrderStatus }, facts?: LatePaymentFacts): { choice: LatePaymentChoice; only: boolean } {
  if (o.status !== 'cancelled') return { choice: 'give_back', only: true };
  if (facts?.paidOffInTime && facts.giveBackInTime) return { choice: 'give_back', only: false };
  return { choice: cancelKeepsPaid(o.type) ? 'keep' : 'give_back', only: false };
}

/** One payment toward a layaway: how much, and the store day it was taken (YYYY-MM-DD). */
export interface TakenPayment {
  cents: number;
  day: string;
}

/**
 * RC-11: would this payment have paid the layaway off? 'in_time': by its pay-by date, with every other payment taken by
 * then (`others`: those booked, and those still waiting on Needs attention, so two last payments that arrive together
 * are read alike). 'after_date': it would have, but later than that. Null: it wouldn't have, or the layaway has no
 * pay-by date (one brought over from Erply), so nobody can say what in time was.
 */
export function wouldHavePaidOff(o: { type: OrderType; status: OrderStatus; totalCents: number; dueDate: string | null }, payment: TakenPayment, others: readonly TakenPayment[]): 'in_time' | 'after_date' | null {
  if (!cancelKeepsPaid(o.type) || o.status !== 'cancelled' || !o.dueDate) return null;
  const due = o.dueDate;
  const sum = (ps: readonly TakenPayment[]) => ps.reduce((a, p) => a + p.cents, 0);
  if (payment.day <= due && payment.cents + sum(others.filter((p) => p.day <= due)) >= o.totalCents) return 'in_time';
  return payment.cents + sum(others) >= o.totalCents ? 'after_date' : null;
}

/**
 * UN-158: giving back some of what a cancelled layaway kept (`canGiveSomeBack`), decided after the cancel. The store's
 * fee goes down by `amountCents` on the day it is decided, and the money goes back at a register as any deposit does.
 */
export const OrderGiveSomeBackSchema = z.object({
  /** Made by the sender for this one decision: sent again (a lost answer) it changes nothing more. */
  requestId: z.uuid(),
  amountCents: z.int().min(1).max(10_000_000),
  /** What the store kept on it (`feeCents`) as the sender's screen showed it: the api refuses when it has changed since. */
  keptCents: nonNegCents,
  reason: z.string().trim().min(2).max(300),
});
export type OrderGiveSomeBack = z.infer<typeof OrderGiveSomeBackSchema>;

/**
 * UN-158: may a manager give some of what the store kept back on this order now? Only a cancelled layaway that kept
 * something (owner D128: giving some back is a manager's exception), not one Erply settled, and not while an earlier
 * give-back still waits at a register: that money goes back first, so each is approved, and reviewed, on its own.
 */
export function canGiveSomeBack(o: Pick<Order, 'type' | 'status' | 'feeCents' | 'refundDueCents' | 'settledInErplyAt'>): boolean {
  return cancelKeepsPaid(o.type) && o.status === 'cancelled' && !o.settledInErplyAt && o.feeCents > 0 && o.refundDueCents === 0;
}

export const OrderUpdateSchema = z.object({
  dueDate: day.nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  customerPhone: z.string().trim().max(40).nullable().optional(),
  customerEmail: z.string().trim().max(200).nullable().optional(),
});
export type OrderUpdate = z.infer<typeof OrderUpdateSchema>;

// ---------- money math (integer cents) ----------

export interface OrderMoney {
  totalCents: number;
  paidCents: number;
  appliedCents: number;
  feeCents: number;
}

/** Deposit money that can still pay for the pickup sale. */
export function availableDeposit(o: OrderMoney): number {
  return Math.max(0, o.paidCents - o.appliedCents - o.feeCents);
}

/** What the customer still owes before (or at) pickup. Never negative. */
export function orderBalance(o: OrderMoney): number {
  return Math.max(0, o.totalCents - o.paidCents);
}

/**
 * Q222: what Erply settled on an order it picked up or cancelled after the open-order import brought it over
 * (`settledInErplyAt`, UN-59): at its pickup, the rest of the total (the total less what was paid here); at its
 * cancel, the deposit. Nothing is owed or given back here either way.
 */
export function settledInErplyCents(o: OrderMoney & { status: OrderStatus }): number {
  return o.status === 'cancelled' ? availableDeposit(o) : orderBalance(o);
}

/**
 * Suggested first deposit: `percent` of the total (default 20%), rounded UP to whole dollars,
 * never more than the total. Erply has a "default layaway prepayment percent" setting (wiki 1710).
 */
export function suggestedDeposit(totalCents: number, percent = 20): number {
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) return 0;
  const raw = Math.ceil((totalCents * percent) / 100);
  return Math.min(totalCents, Math.ceil(raw / 100) * 100);
}

/** The approval on a sale's record for a payment or pickup on a layaway past its pay-by date (RC-12). */
export const OVERDUE_LAYAWAY_APPROVAL = 'overdue_layaway';
/** The approval for a layaway made on other terms than the store's: a smaller first deposit, or a later pay-by date (RC-14). */
export const LAYAWAY_TERMS_APPROVAL = 'layaway_terms';

/** `days` days after a store day (YYYY-MM-DD). By the calendar, so a clock change in between never adds or drops one. */
export function dayAfter(day: string, days: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** RC-14: does a layaway made on `madeOn` have longer to pay than the store gives (`days`)? */
export const layawayDateTooLate = (o: { type: OrderType; dueDate: string | null; madeOn: string }, days: number): boolean => o.type === 'layaway' && o.dueDate !== null && o.dueDate > dayAfter(o.madeOn, days);

/** RC-14: is a layaway's first deposit less than the store's share (`percent`) of its total? */
export const layawayDepositTooSmall = (o: { type: OrderType; totalCents: number }, depositCents: number, percent: number): boolean => o.type === 'layaway' && depositCents * 100 < o.totalCents * percent;

/** What an item's discount takes off all of its units (as priceCart). */
export function orderItemOffCents(i: Pick<OrderItem, 'quantity' | 'unitPriceCents' | 'discount'>): number {
  const gross = i.quantity * i.unitPriceCents;
  if (!i.discount) return 0;
  return i.discount.kind === 'percent' ? percentOf(gross, i.discount.basisPoints) : Math.min(i.discount.cents, gross);
}

/** `quantity` units of an order's item with `offCents` off them in all; its promotion, reasons and final sale mark stay. */
const unitsOf = (i: OrderItem, quantity: number, offCents: number): OrderItem => ({
  ...i,
  quantity,
  discount: offCents > 0 ? { kind: 'amount', cents: Math.min(offCents, quantity * i.unitPriceCents), ...(i.discount?.reason && { reason: i.discount.reason }) } : null,
});

/**
 * G-06: `quantity` units of an order's item, to pick up now, and what stays. The money off is shared by unit to the cent:
 * those taken get their share rounded down, the rest keeps the remainder, so in however many pickups the item goes, it
 * comes to what was agreed. `offCents`: what was really taken off the units taken, when that is known (the server reads
 * it from the sale's line). All of them: the item as it is, and nothing stays.
 */
export function takeFromOrderItem(i: OrderItem, quantity: number, offCents?: number): { taken: OrderItem; left: OrderItem | null } {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > i.quantity) throw new RangeError(`between 1 and ${i.quantity} units can be taken`);
  if (quantity === i.quantity) return { taken: i, left: null };
  const off = orderItemOffCents(i);
  const taken = offCents ?? Math.floor((off * quantity) / i.quantity);
  return { taken: unitsOf(i, quantity, taken), left: unitsOf(i, i.quantity - quantity, Math.max(0, off - taken)) };
}

/** G-06: what the cashier chose to hand over: units by the order's item (`lineId`). An item left out, or 0, stays. */
export type OrderPicks = Readonly<Record<string, number>>;

/** G-06: an order's items as chosen: those picked up now, and those left. Throws on a choice the order can't give. */
export function splitOrderItems(items: readonly OrderItem[], picks: OrderPicks): { now: OrderItem[]; left: OrderItem[] } {
  const now: OrderItem[] = [];
  const left: OrderItem[] = [];
  for (const i of items) {
    // UN-872: its own entry only: a line's id is any text here, and a plain object answers for "constructor" too.
    const n = Object.hasOwn(picks, i.lineId) ? (picks[i.lineId] ?? 0) : 0;
    if (n === 0) left.push(i);
    else {
      const s = takeFromOrderItem(i, n);
      now.push(s.taken);
      if (s.left) left.push(s.left);
    }
  }
  return { now, left };
}

/** A cent or so either way: tax is rounded once a sale, so an order picked up in parts can come to a little more or less than in one. */
export const PART_ROUNDING_CENTS = 5;

/**
 * G-06: what the rest of an order comes to after a pickup of part of it: `restCents` is what its items come to at today's
 * tax, `heldCents` what is held toward them. A layaway paid in full stays so: it isn't shown as owing (or being owed) the
 * cent that rounding its tax twice makes; the last pickup's own sale settles that.
 */
export function restOfOrderCents(o: { type: OrderType; status: OrderStatus }, restCents: number, heldCents: number): number {
  return o.type === 'layaway' && o.status === 'ready' && Math.abs(restCents - heldCents) <= PART_ROUNDING_CENTS ? heldCents : restCents;
}

const unitsIn = (items: readonly { quantity: number }[]) => items.reduce((a, i) => a + i.quantity, 0);

/** G-06: the items by name: "Silk Scarf", "Silk Scarf and 2 × Mug", or "5 items" when there are many. */
export function itemNames(items: readonly { description: string; quantity: number }[]): string {
  if (items.length > 3) return `${unitsIn(items)} items`;
  const names = items.map((i) => (i.quantity > 1 ? `${i.quantity} × ${i.description}` : i.description));
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');
}

/** G-06: what a pickup does with an order's items: "2 of 3 items now. Silk Scarf stays on the order." */
export function partPickupWords(items: readonly OrderItem[], picks: OrderPicks, rest: 'stays' | 'given_back' = 'stays'): string {
  const { now, left } = splitOrderItems(items, picks);
  const all = unitsIn(items);
  if (!now.length) return 'Choose what goes now.';
  if (!left.length) return all === 1 ? 'The item goes now.' : `All ${all} items go now.`;
  const one = unitsIn(left) === 1;
  const n = `${unitsIn(now)} of ${all} items now.`;
  return rest === 'stays' ? `${n} ${itemNames(left)} ${one ? 'stays' : 'stay'} on the order.` : `${n} ${itemNames(left)} ${one ? "isn't" : "aren't"} sold, and the order ends.`;
}

/** Is this a past-due open order (store-local date YYYY-MM-DD)? */
export function isOverdue(o: { status: OrderStatus; dueDate: string | null }, today: string): boolean {
  return (o.status === 'open' || o.status === 'ready') && o.dueDate !== null && o.dueDate < today;
}

/**
 * Shape checks for deposit lines and deposit tenders (part of verifySaleRecord).
 * A deposit line moves money onto an order: not taxable, never discounted, one per line.
 */
export function verifyOrderPayments(sale: Pick<SaleRecord, 'kind' | 'lines' | 'tenders'>): string[] {
  const problems: string[] = [];
  for (const l of sale.lines) {
    const tag = `line ${l.lineId}`;
    if (l.variantId === ORDER_ITEM_VARIANT_ID && !l.orderId) problems.push(`${tag}: a special-order item needs its orderId`);
    if (l.variantId !== ORDER_PAYMENT_VARIANT_ID) continue;
    if (!l.orderId) problems.push(`${tag}: deposit line needs an orderId`);
    if (l.quantity !== 1) problems.push(`${tag}: deposit line quantity must be 1`);
    if (l.taxCents !== 0 || l.taxClassId !== null) problems.push(`${tag}: deposits are not taxable`);
    if (l.lineDiscountCents !== 0 || l.cartDiscountCents !== 0) problems.push(`${tag}: deposits cannot be discounted`);
    if (lineSign(sale, l) < 0 && l.originalLineId !== null) problems.push(`${tag}: a deposit refund is made from the order, not by returning a receipt line`);
  }
  for (const t of sale.tenders) {
    if (t.type !== 'deposit') continue;
    if (!t.accountId) problems.push(`tender ${t.id}: deposit tender needs the order id in accountId`);
    if (t.amountCents < 0) problems.push(`tender ${t.id}: deposit tender cannot be negative (refund deposits with a return)`);
    if (!sale.lines.some((l) => l.orderId === t.accountId && l.variantId !== ORDER_PAYMENT_VARIANT_ID && lineSign(sale, l) > 0)) {
      problems.push(`tender ${t.id}: a deposit can only pay for that order's items`);
    }
  }
  return problems;
}
