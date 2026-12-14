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
 */
export const SERVER_CHECKED_APPROVALS = ['return_without_receipt', 'refund_tender_change'] as const;
export type ServerCheckedApproval = (typeof SERVER_CHECKED_APPROVALS)[number];

/** POST /register/approvals: check a manager's PIN for one approval on one sale (store registers only). */
export const ApprovalCheckRequestSchema = z.object({
  /** The sale the approval is for (the record's id, made by the register). */
  saleId: z.uuid(),
  action: z.enum(SERVER_CHECKED_APPROVALS),
  /** The manager approving (their staff id). */
  approverId: z.string().min(1).max(64),
  /** What the manager typed. Sent once, to this call only; never stored or logged. */
  pin: z.string().regex(/^\d{4,8}$/, 'A PIN is 4 to 8 digits.'),
});
export type ApprovalCheckRequest = z.infer<typeof ApprovalCheckRequestSchema>;

export const ApprovalCheckResponseSchema = z.object({
  action: z.enum(SERVER_CHECKED_APPROVALS),
  approvedBy: z.string(),
  /** Goes on the sale's approval for this action (`approvals[].proof`). Tied to this register, sale, action and manager. */
  proof: z.string(),
  /** When the server checked the PIN (ISO time). */
  checkedAt: z.string(),
});
export type ApprovalCheckResponse = z.infer<typeof ApprovalCheckResponseSchema>;
