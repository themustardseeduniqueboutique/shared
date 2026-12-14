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

/** How long a proof counts for: the sale it is on must reach the server within this many minutes of the PIN check (S1-33). */
export const APPROVAL_PROOF_MAX_AGE_MINUTES = 60;

/** POST /register/approvals: check a manager's PIN for one approval on one sale (store registers only). */
export const ApprovalCheckRequestSchema = z.object({
  /** The sale the approval is for (the record's id, made by the register). */
  saleId: z.uuid(),
  action: z.enum(SERVER_CHECKED_APPROVALS),
  /** The manager approving (their staff id). */
  approverId: z.string().min(1).max(64),
  /** What the manager typed. Sent once, to this call only; never stored or logged. */
  pin: z.string().regex(/^\d{4,8}$/, 'A PIN is 4 to 8 digits.'),
  /**
   * The most this approval covers (S1-33), as the screen shows it when the manager approves:
   *  - `return_without_receipt`: the value (with tax) of the items coming back without a receipt;
   *  - `refund_tender_change`: the value going into store credit, a gift card or points that the
   *    items coming back weren't paid with (or, before the refund is split, all that comes back).
   * It goes into the proof, and a sale needing more isn't covered by it. Left out: $0.00.
   */
  amountCents: z.number().int().min(0).max(100_000_000).optional(),
});
export type ApprovalCheckRequest = z.infer<typeof ApprovalCheckRequestSchema>;

export const ApprovalCheckResponseSchema = z.object({
  action: z.enum(SERVER_CHECKED_APPROVALS),
  approvedBy: z.string(),
  /** Goes on the sale's approval for this action (`approvals[].proof`). Tied to this register, sale, action and manager. */
  proof: z.string(),
  /** When the server checked the PIN (ISO time). */
  checkedAt: z.string(),
  /** What the proof covers: the request's `amountCents` (S1-33; left out by a server from before it). */
  amountCents: z.number().int().optional(),
  /** Until when the proof counts (ISO time): `checkedAt` plus APPROVAL_PROOF_MAX_AGE_MINUTES. */
  expiresAt: z.string().optional(),
});
export type ApprovalCheckResponse = z.infer<typeof ApprovalCheckResponseSchema>;
