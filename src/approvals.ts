import { z } from 'zod';

/**
 * Manager approvals the server checks itself (security fix S1-03).
 *
 * At a register a manager approves by typing their PIN, and the register checks it against the PIN
 * hashes it keeps so staff can sign in offline. A record only names who approved, so anyone with a
 * copy of a register's key could name any manager. For the approvals that put money into store
 * credit, a gift card or points, the server makes a proof itself, and the register puts it on the
 * sale's approval (SaleRecord `approvals[].proof`). Since E-23 (owner D96; audit S1-31) a manager gives
 * it on their phone: the register asks (approval requests, below), a manager signed in to the back
 * office taps Approve, and the answer carries the proof. Until then the register sent the manager's
 * PIN (POST /register/approvals, ApprovalCheckRequest); the server now refuses that, as a register's
 * copy of the PIN hashes let a PIN cracked offline get proofs. The server refuses such a sale unless
 * the proof is one it made for that register, that sale, that action and that manager:
 *  - `return_without_receipt`: a return without a receipt whose refund goes into store credit, a
 *    gift card or points (a refund to one of them, or a gift card sold on the same sale);
 *  - `refund_tender_change`: a refund another way than it was paid (refunds go back the way they
 *    were paid, owner 2026-11-30): into store credit, a gift card or points of value that was paid
 *    another way (for example a card-paid item refunded as store credit); and (S1-45) cash for items
 *    paid by card, on the other card machine, by check or with an order's deposit, or cash or card for
 *    items paid with points, store credit or a gift card.
 * A manager re-processing a refused sale in the back office (signed in there) approves it too.
 *
 * A proof also says how much it covers and is good for a limited time (security fix S1-33): the
 * register sends `amountCents` with its request, the most the manager is approving as the screen shows it,
 * and a proof counts only for a sale that needs no more than that and reaches the server within
 * APPROVAL_PROOF_MAX_AGE_MINUTES of the manager's approval. Offline tills don't use proofs, so the time
 * limit costs them nothing.
 */
export const SERVER_CHECKED_APPROVALS = ['return_without_receipt', 'refund_tender_change'] as const;
export type ServerCheckedApproval = (typeof SERVER_CHECKED_APPROVALS)[number];

/**
 * Security fix S1-35: a cashier's cash in, cash out (pay-out) or drop to the safe, and the close of a
 * day, need a manager's approval, and a record only names who gave it, so a made-up pay-out "approved"
 * by a manager could hide the cash from a gift card sold for cash. An online till asks the managers'
 * phones for these too (E-23; before it, the same POST /register/approvals) and puts the proof on the day event
 * (`approvalProof`): `saleId` is then the cash movement's id, or the day's for `close_day`, and
 * `amountCents` the movement's amount (0 for a close, approved before the count). The server books such
 * an event either way (owner D79: an offline till keeps working) and counts the approval as given only
 * with a valid proof; otherwise the day is flagged and the event goes on To review.
 */
export const SERVER_CHECKED_CASH_APPROVALS = ['cash_movement', 'close_day'] as const;
export type ServerCheckedCashApproval = (typeof SERVER_CHECKED_CASH_APPROVALS)[number];
/**
 * Security fix S1-34: payments the server can't see (a card on the terminal, until card batch matching
 * is built; the other card machine; a check) can "pay" for a gift card that a copy of a register's key
 * made up. An online till asks the managers' phones for these too (E-23; before it, the same POST
 * /register/approvals), and the proof goes on the sale's approval (`approvals[].proof`) as for S1-03:
 *  - `card_other_machine` (G-01's approval of a card payment or refund on another card machine): for
 *    the most it can be for when the manager says yes (what is owed, or that share of the refund);
 *  - `gift_card_unchecked_payment` (gift-card-payments.ts): gift cards paid that way, past what a
 *    register may sell like that in a day without a manager's approval the server checked, for the gift
 *    card value those payments pay for.
 * The server books such a sale either way while under that day's amount (owner D79: an offline till
 * keeps working) and lists each one for review; past it, without a proof, it is refused and kept on
 * Needs attention, where a manager re-processing it approves it.
 */
export const SERVER_CHECKED_PAYMENT_APPROVALS = ['card_other_machine', 'gift_card_unchecked_payment'] as const;
export type ServerCheckedPaymentApproval = (typeof SERVER_CHECKED_PAYMENT_APPROVALS)[number];
/**
 * Security fix S1-43: a layaway's or special order's deposit given back at a store register. A deposit
 * can be paid with a payment the server can't check (a card reference, a check: S1-34), and a register
 * gave it back by naming a manager, so a copy of a register's key could turn a made-up deposit into
 * cash, store credit or a gift card. Giving a deposit back now needs a manager's approval on their
 * phone (E-23), the register's PIN approval `order_cancel` made server-checked: `saleId` is the ORDER's
 * id and `amountCents` the deposit money going back (what is left after any fee). One approval covers
 * the order's cancel and giving its deposit back, as the PIN did:
 *  - a register's cancel that leaves deposit money to give back carries the proof (POST
 *    /register/orders/cancel, `approvalProof`), or the server refuses the cancel;
 *  - the sale that gives the money back carries it on its `order_cancel` approval (`approvals[].proof`),
 *    whichever way it goes back (cash, store credit, a gift card, points), or the server refuses the sale
 *    and keeps it on Needs attention, where a manager re-processing it approves it.
 * Both need the server (the register reads the order from it), so there is no offline way (D79).
 */
export const SERVER_CHECKED_ORDER_APPROVALS = ['order_cancel'] as const;
export type ServerCheckedOrderApproval = (typeof SERVER_CHECKED_ORDER_APPROVALS)[number];
/**
 * R-14 (owner D92, D96): a customer added at a register to a finished sale that had none (a sale rung up
 * offline whose phone number or card matched nobody, or a customer who came back with their receipt).
 * The sale's points then go to that customer. The same store day the cashier does it; for a sale from an
 * earlier day a manager approves it on their phone: `saleId` is the sale's id and `amountCents` the
 * sale's total (with tax). It needs the server, so there is no offline way.
 */
export const SERVER_CHECKED_CUSTOMER_APPROVALS = ['add_customer_later'] as const;
export type ServerCheckedCustomerApproval = (typeof SERVER_CHECKED_CUSTOMER_APPROVALS)[number];
/** Every approval the server checks (E-23: a manager approves it on their phone). */
export const SERVER_CHECKED_ACTIONS = [
  ...SERVER_CHECKED_APPROVALS,
  ...SERVER_CHECKED_CASH_APPROVALS,
  ...SERVER_CHECKED_PAYMENT_APPROVALS,
  ...SERVER_CHECKED_ORDER_APPROVALS,
  ...SERVER_CHECKED_CUSTOMER_APPROVALS,
] as const;
export type ServerCheckedAction = (typeof SERVER_CHECKED_ACTIONS)[number];

/** How long a proof counts for: the sale it is on must reach the server within this many minutes of the manager's approval (S1-33). */
export const APPROVAL_PROOF_MAX_AGE_MINUTES = 60;

/**
 * POST /register/approvals: a manager's PIN for one approval on one sale, cash movement or day (store
 * registers only). Retired by E-23: the server answers it with 410 `approvals_moved` and checks no PIN;
 * kept so a register from before E-23 type-checks against this package.
 */
export const ApprovalCheckRequestSchema = z.object({
  /** What the approval is for, as the register made its id: the sale, or (S1-35) the cash movement or the day being closed, or (S1-43) the order whose deposit goes back. */
  saleId: z.uuid(),
  action: z.enum(SERVER_CHECKED_ACTIONS),
  /** The manager approving (their staff id). */
  approverId: z.string().min(1).max(64),
  /** What the manager typed. Sent once, to this call only; never stored or logged. */
  pin: z.string().regex(/^\d{4,8}$/, 'A PIN is 4 to 8 digits.'),
  /**
   * The most this approval covers (S1-33), as the screen shows it when the manager approves:
   *  - `return_without_receipt`: the value (with tax) of the items coming back without a receipt;
   *  - `refund_tender_change`: the value going into store credit, a gift card or points that the
   *    items coming back weren't paid with, plus (S1-45) the money going back another way than it was
   *    paid (or, before the refund is split, all that comes back);
   *  - `cash_movement` (S1-35): the cash in, cash out or drop's amount;
   *  - `close_day` (S1-35): $0.00 (the manager approves before the count);
   *  - `card_other_machine` (S1-34): the most the payment (or refund) on the other card machine can be;
   *  - `gift_card_unchecked_payment` (S1-34): the gift card value that a card, the other card machine
   *    or a check pays for on the sale (uncheckedGiftCardCents);
   *  - `order_cancel` (S1-43): the order's deposit money going back (after any fee the store keeps);
   *  - `add_customer_later` (R-14): the sale's total (with tax).
   * It goes into the proof, and a sale (or movement) needing more isn't covered by it. Left out: $0.00.
   */
  amountCents: z.number().int().min(0).max(100_000_000).optional(),
});
export type ApprovalCheckRequest = z.infer<typeof ApprovalCheckRequestSchema>;

export const ApprovalCheckResponseSchema = z.object({
  action: z.enum(SERVER_CHECKED_ACTIONS),
  approvedBy: z.string(),
  /** Goes on the sale's approval for this action (`approvals[].proof`), or on the day event (`approvalProof`, S1-35). Tied to this register, sale (movement, day), action and manager. */
  proof: z.string(),
  /** When the manager approved (E-23: the second of their tap; before it, when the server checked the PIN), as an ISO time. */
  checkedAt: z.string(),
  /** What the proof covers: the request's `amountCents` (S1-33; left out by a server from before it). */
  amountCents: z.number().int().optional(),
  /** Until when the proof counts (ISO time): `checkedAt` plus APPROVAL_PROOF_MAX_AGE_MINUTES. */
  expiresAt: z.string().optional(),
});
export type ApprovalCheckResponse = z.infer<typeof ApprovalCheckResponseSchema>;

// --- E-23: a manager approves on their phone (owner D96, audit S1-31) -------------------------------

/**
 * E-23 (owner D96, 2026-12-14; audit S1-31): a PIN typed at a register stops making the server's
 * proof, because a register keeps the managers' PIN hashes so staff can sign in offline, and a PIN
 * worked out from a copy of them would approve anything. Instead an online register asks
 * (POST /register/approval-requests, ApprovalRequestCreate), a manager signed in to the back office
 * taps Approve or Decline on their phone (Approvals), and the register picks up the answer
 * (POST /register/approval-requests/answer): approved, with the same proof POST /register/approvals
 * gave (ApprovalCheckResponse), for that register, sale (movement, day), action, manager and amount.
 * The register's own offline approvals (D79) stay on the sign-in PIN.
 */
/** A request ends unanswered after this many minutes; the register can ask again. */
export const APPROVAL_REQUEST_WAIT_MINUTES = 5;
/** The longest the server holds a register's call for the answer (it answers as soon as a manager taps). */
export const APPROVAL_ANSWER_WAIT_SECONDS = 20;
/** Requests one register may have waiting at once (a new one for the same sale and action replaces the one waiting). */
export const APPROVAL_REQUESTS_WAITING_LIMIT = 3;
/** Requests one register may make in an hour. */
export const APPROVAL_REQUESTS_HOUR_LIMIT = 30;

/** `waiting`, then once and for good one of the others (`expired`: nobody answered in time). */
export const APPROVAL_REQUEST_STATUSES = ['waiting', 'approved', 'declined', 'cancelled', 'expired'] as const;
export type ApprovalRequestStatus = (typeof APPROVAL_REQUEST_STATUSES)[number];

/** What is being approved, in plain words, as the manager's phone and the register show it. */
export const APPROVAL_ACTION_TEXT: Record<ServerCheckedAction, string> = {
  return_without_receipt: 'Return without a receipt',
  refund_tender_change: 'Refund another way than it was paid',
  cash_movement: 'Cash in or out of the drawer',
  close_day: 'Close the day',
  card_other_machine: 'Card on the other card machine',
  gift_card_unchecked_payment: 'Gift cards paid by card or check',
  order_cancel: 'Give back a layaway or special order deposit',
  add_customer_later: 'Add a customer to a sale from an earlier day',
};

/** One line of the sale, so the manager knows which sale it is. */
export const ApprovalRequestLineSchema = z.object({
  description: z.string().max(120),
  quantity: z.number().int().min(-1_000_000).max(1_000_000),
  /** With tax. */
  totalCents: z.number().int().min(-100_000_000).max(100_000_000),
  /** An item coming back. */
  returned: z.boolean().optional(),
});
export type ApprovalRequestLine = z.infer<typeof ApprovalRequestLineSchema>;

/** S1-48: the ways a layaway's or special order's deposit goes back at a register (no card: its card payment is refunded from its receipt). */
export const DEPOSIT_GIVE_BACK_WAYS = ['cash', 'gift_card', 'store_credit'] as const;
export type DepositGiveBackWay = (typeof DEPOSIT_GIVE_BACK_WAYS)[number];

/** S1-48: what the server knows about the order an `order_cancel` request is for (ApprovalRequestView `order`). */
export const ApprovalOrderFactsSchema = z.object({
  /** As staff know it: "L12" (a layaway) or "S3" (a special order). */
  number: z.string(),
  type: z.enum(['layaway', 'special_order']),
  /** The customer as the order names them (the back office's Orders page shows the same). */
  customerName: z.string(),
  /** The deposit money the store holds for it now: paid, less what already went back or toward its items. */
  depositHeldCents: z.number().int(),
  /** What goes back if approved (the request's amount). */
  givesBackCents: z.number().int(),
  /** How, as the register said (null: it didn't say). */
  givesBackAs: z.enum(DEPOSIT_GIVE_BACK_WAYS).nullable(),
  /**
   * UN-158: where the order stands, so the manager can tell money already owed back from money the store kept: approving
   * more than `dueCents` on a cancelled layaway gives back some of `keptCents`. All three are left out by a server from
   * before it.
   */
  status: z.enum(['open', 'ready', 'picked_up', 'cancelled']).optional(),
  /** The fee the store keeps on it now (0 while it is open). */
  keptCents: z.number().int().optional(),
  /** What already has to go back to the customer (0 while it is open). */
  dueCents: z.number().int().optional(),
});
export type ApprovalOrderFacts = z.infer<typeof ApprovalOrderFactsSchema>;

/** POST /register/approval-requests (store registers only): ask a manager to approve one action on one sale, cash movement or day. */
export const ApprovalRequestCreateSchema = z.object({
  /** Made by the register, so a request sent twice is the same request (anything else in it must be the same). */
  id: z.uuid(),
  /** What it is for, as ApprovalCheckRequest's `saleId`: the sale, or the cash movement or the day being closed, or (S1-43) the order. */
  saleId: z.uuid(),
  action: z.enum(SERVER_CHECKED_ACTIONS),
  /** The most the manager approves, as ApprovalCheckRequest's `amountCents` says for each action. */
  amountCents: z.number().int().min(0).max(100_000_000),
  /** Who is signed in at the register (their staff id). */
  staffId: z.string().min(1).max(64),
  /** The register's sentence for what is asked, for example "$25.00 from items returned without a receipt goes into store credit." */
  why: z.string().max(400).optional(),
  /** The sale's lines (a sale's approvals), at most 30; `moreLines` says how many more there are. */
  lines: z.array(ApprovalRequestLineSchema).max(30).optional(),
  moreLines: z.number().int().min(0).max(100_000).optional(),
  /** The sale's total with tax (negative when money goes back). */
  saleTotalCents: z.number().int().min(-100_000_000).max(100_000_000).optional(),
  /**
   * S1-48, `order_cancel` only: how the deposit goes back. The manager's card shows it, and the sale
   * that gives the money back must go that way (the server refuses one that goes another).
   */
  givesBackAs: z.enum(DEPOSIT_GIVE_BACK_WAYS).optional(),
  /**
   * S1-78, `add_customer_later` only: the customer the sale gets (their id, as the register found them). The
   * manager's card shows them, and the tap adds that customer only (the server refuses another). The server
   * refuses a request for it without one (a register from before S1-78 sends none).
   */
  customerId: z.string().min(1).max(64).optional(),
});
export type ApprovalRequestCreate = z.infer<typeof ApprovalRequestCreateSchema>;

/** POST /register/approval-requests/answer: the request's state, waiting up to `waitSeconds` while nobody has answered. */
export const ApprovalAnswerRequestSchema = z.object({
  id: z.uuid(),
  waitSeconds: z.number().int().min(0).max(APPROVAL_ANSWER_WAIT_SECONDS).optional(),
});
export type ApprovalAnswerRequest = z.infer<typeof ApprovalAnswerRequestSchema>;

/** POST /register/approval-requests/cancel. */
export const ApprovalCancelRequestSchema = z.object({ id: z.uuid() });
export type ApprovalCancelRequest = z.infer<typeof ApprovalCancelRequestSchema>;

const person = z.object({ id: z.string(), name: z.string() });

/** What the register gets back about its request. */
export const ApprovalRequestStateSchema = z.object({
  id: z.string(),
  /** 4 characters, shown on the register and on the manager's phone. */
  code: z.string(),
  status: z.enum(APPROVAL_REQUEST_STATUSES),
  /** When it ends unanswered (ISO time). */
  expiresAt: z.string(),
  /** The manager who approved or declined it. */
  answeredBy: person.nullable().optional(),
  answeredAt: z.string().nullable().optional(),
  /** Approved: the proof for the sale (`approvals[].proof`) or the day event (`approvalProof`). */
  approval: ApprovalCheckResponseSchema.optional(),
});
export type ApprovalRequestState = z.infer<typeof ApprovalRequestStateSchema>;

/** S1-78: the customer an `add_customer_later` request names, as the server has them (ApprovalRequestView `customer`). */
export const ApprovalCustomerFactsSchema = z.object({
  /** Their id now: one merged into another customer since the request is shown as the customer kept. */
  id: z.string(),
  name: z.string(),
});
export type ApprovalCustomerFacts = z.infer<typeof ApprovalCustomerFactsSchema>;

/** A request as the back office's Approvals page shows it (GET /approvals). */
export const ApprovalRequestViewSchema = z.object({
  id: z.string(),
  code: z.string(),
  status: z.enum(APPROVAL_REQUEST_STATUSES),
  action: z.enum(SERVER_CHECKED_ACTIONS),
  amountCents: z.number().int(),
  registerId: z.string(),
  registerName: z.string(),
  /** Who was signed in at the register, as the register said; null when they are no longer on the staff list. */
  staff: person.nullable(),
  why: z.string().nullable(),
  lines: z.array(ApprovalRequestLineSchema),
  moreLines: z.number().int(),
  saleTotalCents: z.number().int().nullable(),
  createdAt: z.string(),
  expiresAt: z.string(),
  answeredBy: person.nullable(),
  answeredAt: z.string().nullable(),
  /** When a sale or day record carrying the proof was booked with it. */
  usedAt: z.string().nullable(),
  /**
   * S1-48, `order_cancel`: the order as the server has it, so the manager sees which order and whose
   * deposit they approve (the register's own words can say anything). Null when the order is gone;
   * left out by a server from before it.
   */
  order: ApprovalOrderFactsSchema.nullable().optional(),
  /**
   * S1-78, `add_customer_later`: the customer the sale gets, as the server has them, so the manager sees who
   * they approve. Null when the request names none (a register from before S1-78: its tap can't be used);
   * left out by a server from before it.
   */
  customer: ApprovalCustomerFactsSchema.nullable().optional(),
});
export type ApprovalRequestView = z.infer<typeof ApprovalRequestViewSchema>;

/** GET /approvals: the requests waiting (oldest first) and those answered in the last 12 hours (newest first). */
export const ApprovalListSchema = z.object({
  waiting: z.array(ApprovalRequestViewSchema),
  recent: z.array(ApprovalRequestViewSchema),
  /** The server's clock, so the page counts how long each has waited without trusting the phone's. */
  serverTime: z.string(),
});
export type ApprovalList = z.infer<typeof ApprovalListSchema>;
