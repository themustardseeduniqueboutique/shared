import { z } from 'zod';

/**
 * Manager approvals the server checks itself (security fix S1-03).
 *
 * At a register a manager approves by typing their PIN, and the register checks it against the PIN
 * hashes it keeps so staff can sign in offline. A record only names who approved, so anyone with a
 * copy of a register's key could name any manager. For the approvals that put money into store
 * credit, a gift card or points, the server checks the PIN too: a register that is online sends the
 * PIN once (POST /register/approvals, ApprovalCheckRequest) and puts the proof it gets back on the
 * sale's approval (SaleRecord `approvals[].proof`). The server refuses such a sale unless the proof
 * is one it made for that register, that sale, that action and that manager:
 *  - `return_without_receipt`: a return without a receipt whose refund goes into store credit, a
 *    gift card or points (a refund to one of them, or a gift card sold on the same sale);
 *  - `refund_tender_change`: a refund into store credit, a gift card or points of value that was
 *    paid another way (for example a card-paid item refunded as store credit).
 * A manager re-processing a refused sale in the back office (signed in there) approves it too.
 *
 * A proof also says how much it covers and is good for a limited time (security fix S1-33): the
 * register sends `amountCents` with the PIN, the most the manager is approving as the screen shows it,
 * and a proof counts only for a sale that needs no more than that and reaches the server within
 * APPROVAL_PROOF_MAX_AGE_MINUTES of the PIN check. Offline tills don't use proofs, so the time limit
 * costs them nothing.
 */
export const SERVER_CHECKED_APPROVALS = ['return_without_receipt', 'refund_tender_change'] as const;
export type ServerCheckedApproval = (typeof SERVER_CHECKED_APPROVALS)[number];

/**
 * Security fix S1-35: a cashier's cash in, cash out (pay-out) or drop to the safe, and the close of a
 * day, need a manager's approval, and a record only names who gave it, so a made-up pay-out "approved"
 * by a manager could hide the cash from a gift card sold for cash. An online till asks the server to
 * check these PINs too (the same POST /register/approvals) and puts the proof on the day event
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
 * made up. An online till asks the server to check these PINs too (the same POST /register/approvals),
 * and the proof goes on the sale's approval (`approvals[].proof`) as for S1-03:
 *  - `card_other_machine` (G-01's approval of a card payment or refund on another card machine): for
 *    the most it can be for when the manager says yes (what is owed, or that share of the refund);
 *  - `gift_card_unchecked_payment` (gift-card-payments.ts): gift cards paid that way, past what a
 *    register may sell like that in a day without a manager's PIN the server checked, for the gift
 *    card value those payments pay for.
 * The server books such a sale either way while under that day's amount (owner D79: an offline till
 * keeps working) and lists each one for review; past it, without a proof, it is refused and kept on
 * Needs attention, where a manager re-processing it approves it.
 */
export const SERVER_CHECKED_PAYMENT_APPROVALS = ['card_other_machine', 'gift_card_unchecked_payment'] as const;
export type ServerCheckedPaymentApproval = (typeof SERVER_CHECKED_PAYMENT_APPROVALS)[number];
/** Every approval the server can check a PIN for. */
export const SERVER_CHECKED_ACTIONS = [...SERVER_CHECKED_APPROVALS, ...SERVER_CHECKED_CASH_APPROVALS, ...SERVER_CHECKED_PAYMENT_APPROVALS] as const;
export type ServerCheckedAction = (typeof SERVER_CHECKED_ACTIONS)[number];

/** How long a proof counts for: the sale it is on must reach the server within this many minutes of the PIN check (S1-33). */
export const APPROVAL_PROOF_MAX_AGE_MINUTES = 60;

/** POST /register/approvals: check a manager's PIN for one approval on one sale, cash movement or day (store registers only). */
export const ApprovalCheckRequestSchema = z.object({
  /** What the approval is for, as the register made its id: the sale, or (S1-35) the cash movement or the day being closed. */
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
   *    items coming back weren't paid with (or, before the refund is split, all that comes back);
   *  - `cash_movement` (S1-35): the cash in, cash out or drop's amount;
   *  - `close_day` (S1-35): $0.00 (the manager approves before the count);
   *  - `card_other_machine` (S1-34): the most the payment (or refund) on the other card machine can be;
   *  - `gift_card_unchecked_payment` (S1-34): the gift card value that a card, the other card machine
   *    or a check pays for on the sale (uncheckedGiftCardCents).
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
  /** When the server checked the PIN (ISO time). */
  checkedAt: z.string(),
  /** What the proof covers: the request's `amountCents` (S1-33; left out by a server from before it). */
  amountCents: z.number().int().optional(),
  /** Until when the proof counts (ISO time): `checkedAt` plus APPROVAL_PROOF_MAX_AGE_MINUTES. */
  expiresAt: z.string().optional(),
});
export type ApprovalCheckResponse = z.infer<typeof ApprovalCheckResponseSchema>;
