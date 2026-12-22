import { z } from 'zod';
import { formatUsd } from './money.js';
import { CARD_OTHER_LABEL, TENDER_TYPES, type TenderType } from './tender.js';
import { SALE_KINDS, type SaleRecord } from './schemas.js';
import { isReturnedLine } from './customers.js';
import { GIFT_CARD_VARIANT_ID } from './giftcards.js';
import { ORDER_PAYMENT_VARIANT_ID } from './orders.js';
import { wrap, type ReceiptLine } from './receipt.js';
import { isVoidRecord } from './voids.js';

/**
 * Cash office: opening and closing the register day ("shift"), cash in / cash out / drops
 * to the safe, and the X (mid-day) and Z (closing) reports.
 *
 * Simpler than Erply (pos/docs/erply-reference.md §3–4):
 *  - one count per register (no per-employee drawers);
 *  - the opening float is pre-filled from the last close's "left in drawer";
 *  - closing shows expected vs counted and the over/short at once; deposit = counted − left;
 *  - counted numbers are never edited afterwards: a manager adds a note instead.
 *
 * The register records each step as a ShiftEvent (UUID = idempotency key, synced like
 * sales). `summarizeShift` computes the X/Z report from the shift's transactions and
 * events. The register and the API both use it, so their numbers can't disagree.
 *
 * Sales in the report are merchandise only. Gift cards sold and layaway / special-order
 * deposits are money held for the customer (liabilities), so they are listed on their own
 * lines; their cash still counts toward the drawer. Exchanges count their returned lines as
 * returns and their sold lines as sales.
 */

const cents = z.int().refine(Number.isSafeInteger, 'must be a safe integer');
const nonNegCents = cents.refine((v) => v >= 0, 'must not be negative');
/** Ceiling for one count or movement ($1,000,000), so a typo can't post billions. */
export const MAX_CASH_CENTS = 100_000_000;
const cashAmount = nonNegCents.refine((v) => v <= MAX_CASH_CENTS, 'is too large');
const id = z.string().min(1).max(64);
const isoDate = z.iso.datetime({ offset: true });

// ---------------------------------------------------------------- denominations

/** US bills and coins, largest first. "$1" counts dollar bills and dollar coins together. */
export const DENOMINATIONS = [
  { key: '10000', cents: 10000, label: '$100' },
  { key: '5000', cents: 5000, label: '$50' },
  { key: '2000', cents: 2000, label: '$20' },
  { key: '1000', cents: 1000, label: '$10' },
  { key: '500', cents: 500, label: '$5' },
  { key: '200', cents: 200, label: '$2' },
  { key: '100', cents: 100, label: '$1' },
  { key: '50', cents: 50, label: '50¢' },
  { key: '25', cents: 25, label: '25¢' },
  { key: '10', cents: 10, label: '10¢' },
  { key: '5', cents: 5, label: '5¢' },
  { key: '1', cents: 1, label: '1¢' },
] as const;
export type DenominationKey = (typeof DENOMINATIONS)[number]['key'];
const DENOMINATION_KEYS = DENOMINATIONS.map((d) => d.key) as [DenominationKey, ...DenominationKey[]];

/** How many of each bill/coin were counted, e.g. { "2000": 5, "25": 12 }. Optional everywhere. */
export const DenominationCountsSchema = z.partialRecord(z.enum(DENOMINATION_KEYS), z.int().min(0).max(100_000));
export type DenominationCounts = z.infer<typeof DenominationCountsSchema>;

export function denominationTotal(counts: DenominationCounts): number {
  let total = 0;
  for (const d of DENOMINATIONS) total += d.cents * (counts[d.key] ?? 0);
  return total;
}

// ---------------------------------------------------------------- cash movements

export const CASH_MOVEMENT_KINDS = ['in', 'out', 'drop'] as const;
export type CashMovementKind = (typeof CASH_MOVEMENT_KINDS)[number];
export const CASH_MOVEMENT_LABELS: Record<CashMovementKind, string> = { in: 'Cash in', out: 'Cash out', drop: 'Drop to safe' };
/** Reasons offered at the register; staff can also type their own. */
export const CASH_MOVEMENT_REASONS: Record<CashMovementKind, readonly string[]> = {
  in: ['Change from the bank', 'Float top-up'],
  out: ['Supplies', 'Pay-out to a vendor', 'Petty cash', 'Bank run for change'],
  drop: ['Too much cash in the drawer', 'Large bills to the safe'],
};

export const CashMovementSchema = z.object({
  id: z.uuid(),
  kind: z.enum(CASH_MOVEMENT_KINDS),
  amountCents: cashAmount.refine((v) => v > 0, 'must be more than zero'),
  reason: z.string().trim().min(1).max(200),
  at: isoDate,
  staffUserId: id,
  /** Manager who approved it (cashiers need one), else null. */
  approvedBy: id.nullable().default(null),
});
export type CashMovement = z.infer<typeof CashMovementSchema>;

// ---------------------------------------------------------------- X / Z report

/** What a sale line is, for the report: goods, a gift card sold/reloaded, or an order deposit/payment. */
export type ShiftLineCategory = 'merchandise' | 'gift_card' | 'deposit';
export function shiftLineCategory(line: { variantId: string; giftCardCode?: string | null }): ShiftLineCategory {
  if (line.giftCardCode || line.variantId === GIFT_CARD_VARIANT_ID) return 'gift_card';
  if (line.variantId === ORDER_PAYMENT_VARIANT_ID) return 'deposit';
  return 'merchandise';
}

const TotalsSchema = z.object({
  /** Transactions with at least one line of this kind (an exchange counts in both). */
  count: z.int().min(0),
  itemCount: z.int().min(0),
  subtotalCents: nonNegCents,
  discountCents: nonNegCents,
  taxCents: nonNegCents,
  totalCents: nonNegCents,
});
export type ShiftTotals = z.infer<typeof TotalsSchema>;

export const ZReportSchema = z.object({
  /** 'x' = mid-day check (the day stays open), 'z' = the closing report. */
  type: z.enum(['x', 'z']),
  shiftId: z.uuid(),
  registerId: id,
  openedAt: isoDate,
  openedBy: id,
  closedAt: isoDate.nullable(),
  closedBy: id.nullable(),
  generatedAt: isoDate,
  transactionCount: z.int().min(0),
  /** Merchandise sold (gift cards and deposits are on their own lines below). */
  sales: TotalsSchema,
  /** Merchandise returned. */
  returns: TotalsSchema,
  /** Gift cards sold or reloaded, and gift card lines refunded. Reports from older registers have none. */
  giftCards: z.object({ count: z.int().min(0), soldCents: nonNegCents, refundedCents: nonNegCents }).default({ count: 0, soldCents: 0, refundedCents: 0 }),
  /** Layaway / special-order deposits and payments taken, and deposits refunded on cancellation. */
  deposits: z.object({ count: z.int().min(0), takenCents: nonNegCents, refundedCents: nonNegCents }).default({ count: 0, takenCents: 0, refundedCents: 0 }),
  /** Sales minus returns. */
  net: z.object({ subtotalCents: cents, discountCents: cents, taxCents: cents, totalCents: cents }),
  /** Per payment type: money in (sales), money out (refunds), and the difference. */
  tenders: z.array(z.object({ type: z.enum(TENDER_TYPES), count: z.int().min(0), inCents: nonNegCents, outCents: nonNegCents, netCents: cents })),
  cash: z.object({
    openingFloatCents: nonNegCents,
    /** Cash taken for sales (change already excluded). */
    salesCents: nonNegCents,
    /** Cash paid back for returns. */
    refundsCents: nonNegCents,
    /** Change handed back (for information; already excluded from salesCents). */
    changeGivenCents: nonNegCents,
    inCents: nonNegCents,
    outCents: nonNegCents,
    dropsCents: nonNegCents,
    /** float + sales − refunds + in − out − drops */
    expectedCents: cents,
    /** Null on an X report (nothing counted yet). */
    countedCents: nonNegCents.nullable(),
    /** counted − expected: positive = over, negative = short. */
    overShortCents: cents.nullable(),
    leftInDrawerCents: nonNegCents.nullable(),
    /** counted − left in drawer: what goes to the bank. */
    depositCents: nonNegCents.nullable(),
  }),
  movements: z.array(CashMovementSchema),
  /**
   * Paper checks in the order taken (refunds negative), so the closer can tick them off; they go
   * to the bank with the deposit and are never part of the cash count. Older reports have none.
   */
  checks: z.array(z.object({ reference: z.string().max(40).nullable(), amountCents: cents, at: isoDate, receiptNumber: z.string().max(40) })).default([]),
  /**
   * "Card (other machine)" payments (G-01) in the order taken (refunds negative), so the closer can
   * match each one to that card machine's batch: the integrated terminal's own sales are checked by
   * reference, these only by amount, time and the card's last 4. Older reports have none.
   */
  otherMachineCards: z
    .array(z.object({ cardBrand: z.string().max(30).nullable(), last4: z.string().max(4).nullable(), amountCents: cents, at: isoDate, receiptNumber: z.string().max(40) }))
    .default([]),
  /** Times the drawer was opened without a sale. */
  noSaleCount: z.int().min(0),
  /** Voided sales (SELL-19): the same number as voids.count (kept for older readers). */
  voidCount: z.int().min(0),
  /**
   * Voids (SELL-19, shared voids.ts): how many and what they refunded (with tax). A void is a return,
   * so it is ALSO counted in returns, tenders and the cash math (the money really went back); this
   * is extra information. Reports from older registers have none.
   */
  voids: z.object({ count: z.int().min(0), totalCents: nonNegCents }).default({ count: 0, totalCents: 0 }),
});
export type ZReport = z.infer<typeof ZReportSchema>;

// ---------------------------------------------------------------- shift events (register -> API)

const eventBase = {
  /** UUID made by the register: the idempotency key for sync. */
  id: z.uuid(),
  shiftId: z.uuid(),
  registerId: id,
  /** Who was logged in at the register. */
  staffUserId: id,
  at: isoDate,
};

export const ShiftOpenEventSchema = z.object({
  ...eventBase,
  type: z.literal('open'),
  /** Cash counted in the drawer at opening. */
  openingFloatCents: cashAmount,
  denominations: DenominationCountsSchema.nullable().default(null),
  /** What the register pre-filled (the last close's "left in drawer"); null on a first day. */
  suggestedFloatCents: nonNegCents.nullable().default(null),
  note: z.string().max(500).nullable().default(null),
});
export type ShiftOpenEvent = z.infer<typeof ShiftOpenEventSchema>;

/**
 * S1-35: the server's proof of the approving manager's approval (E-23: their tap on their phone; before
 * it, a PIN sent to POST /register/approvals; shared approvals.ts), for the movement's id or, on a
 * close, the day's. Left out offline, or by a register from before S1-35: the approval then counts as
 * checked at the register only.
 */
const approvalProof = z.string().max(200).optional();

export const CashMovementEventSchema = z.object({
  ...eventBase,
  type: z.literal('movement'),
  kind: z.enum(CASH_MOVEMENT_KINDS),
  amountCents: CashMovementSchema.shape.amountCents,
  reason: CashMovementSchema.shape.reason,
  approvedBy: id.nullable().default(null),
  approvalProof,
});
export type CashMovementEvent = z.infer<typeof CashMovementEventSchema>;

export const NoSaleEventSchema = z.object({
  ...eventBase,
  type: z.literal('no_sale'),
  reason: z.string().max(200).default(''),
  approvedBy: id.nullable().default(null),
});
export type NoSaleEvent = z.infer<typeof NoSaleEventSchema>;

export const ShiftCloseEventSchema = z.object({
  ...eventBase,
  type: z.literal('close'),
  countedCashCents: cashAmount,
  denominations: DenominationCountsSchema.nullable().default(null),
  leftInDrawerCents: cashAmount,
  depositCents: nonNegCents,
  expectedCashCents: cents,
  overShortCents: cents,
  /** Manager who approved the close (cashiers need one), else null. */
  approvedBy: id.nullable().default(null),
  approvalProof,
  note: z.string().max(1000).nullable().default(null),
  /** The Z report as the register printed it. */
  report: ZReportSchema,
});
export type ShiftCloseEvent = z.infer<typeof ShiftCloseEventSchema>;

export const ShiftEventSchema = z.discriminatedUnion('type', [ShiftOpenEventSchema, CashMovementEventSchema, NoSaleEventSchema, ShiftCloseEventSchema]);
export type ShiftEvent = z.infer<typeof ShiftEventSchema>;
export type ShiftEventInput = z.input<typeof ShiftEventSchema>;

export const SyncShiftEventsRequestSchema = z.object({ events: z.array(ShiftEventSchema).min(1).max(200) });
export type SyncShiftEventsRequest = z.infer<typeof SyncShiftEventsRequestSchema>;

export const SyncShiftEventsResponseSchema = z.object({
  results: z.array(z.object({ id: z.uuid(), status: z.enum(['created', 'duplicate', 'rejected']), error: z.string().optional() })),
});
export type SyncShiftEventsResponse = z.infer<typeof SyncShiftEventsResponseSchema>;

/** Manager note on a day closing (back office). Notes explain an over/short; numbers are never edited. */
export const ShiftNoteInputSchema = z.object({ note: z.string().trim().max(1000) });

// ---------------------------------------------------------------- day closings (API -> back office)

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');
const staffRef = z.object({ id, name: z.string() });

/**
 * Things a manager should look at on a day closing. Computed by the API from the synced records:
 *  - not_synced: the register counted more transactions for the day than the cloud has received;
 *  - numbers_differ: everything arrived, yet the register's expected cash differs from the cloud's;
 *  - opening_differs: the opening count differs from what the last close left in the drawer;
 *  - unapproved_movement: a cashier's cash in/out/drop (or, E-23 with S1-39's carry-over, a manager's own
 *    cash out or drop) has no manager's approval the server checked
 *    (S1-35: a PIN checked at the register only counts as none);
 *  - unapproved_close: a cashier closed the day without a manager's approval the server checked;
 *  - open_overnight: the day is still open from an earlier date;
 *  - never_closed: a newer day was opened on the same register without closing this one;
 *  - overlaps_another_day (E-14 S1-36): another day of the same register overlaps this one in time (both
 *    are flagged), or this day reached the server after a later day of its register. A register has one
 *    day at a time, so one of them may be made up (a copy of the register's key can open days).
 *  - more_receipts_than_counted (E-14 S1-39): the server has more receipts in this closed day than the
 *    register counted at closing (a register counts every receipt of its day, so one was not sent by it);
 *  - movement_after_close (E-14 S1-39): a cash in, cash out or drop to safe reached the server after the
 *    day's close did (a register sends a day's cash records before its close).
 *  - second_day_on_date (E-14 S1-36, owner D100): another day of the same register opened on the same
 *    store date (both are flagged). A register opens one day a date; a made-up day sent in order into a
 *    gap before or after the real one overlaps nothing, but shares its date.
 *  - outside_opening_hours (E-14 S1-36, owner D100): the day opened, closed, or has a receipt or cash
 *    record outside the store's opening hours (STORE_HOURS_MARGIN_MINUTES either side), or is on a date
 *    the store is closed (store-hours.ts). Only once the hours are set.
 * S1-39: a switched-off staff member's movement or close needs a manager's approval like a cashier's.
 */
export const DAY_CLOSING_FLAGS = [
  'not_synced',
  'numbers_differ',
  'opening_differs',
  'unapproved_movement',
  'unapproved_close',
  'open_overnight',
  'never_closed',
  'overlaps_another_day',
  'more_receipts_than_counted',
  'movement_after_close',
  'second_day_on_date',
  'outside_opening_hours',
] as const;
export type DayClosingFlag = (typeof DAY_CLOSING_FLAGS)[number];

/**
 * S1-35: how a cashier's movement or close was approved, as the server saw it when the event arrived:
 * an approval it checked ('server'; E-23: a manager's tap on their phone), checked for less than the
 * amount or over APPROVAL_PROOF_MAX_AGE_MINUTES before ('server_short', 'server_expired'), a PIN checked
 * at the register only ('till'), from someone who isn't an active manager ('not_a_manager'), or none. Only
 * 'server' counts as approved. The words follow the manager's name ("Morgan: approved on their phone").
 */
export const CASH_APPROVAL_CHECKS = ['server', 'server_short', 'server_expired', 'till', 'not_a_manager', 'none'] as const;
export type CashApprovalCheck = (typeof CASH_APPROVAL_CHECKS)[number];
export const CASH_APPROVAL_CHECK_TEXT: Record<CashApprovalCheck, string> = {
  server: 'approved on their phone',
  server_short: 'approved on their phone for less than this',
  server_expired: 'approved on their phone over an hour before it arrived',
  till: 'PIN checked at the register only',
  not_a_manager: 'not an active manager',
  none: 'no approval',
};

/**
 * QC Q166: a manager who approved, on their own phone, the request they made themselves at the
 * register (their own cash out, S1-39). The back office's Day closings screen and the printed day
 * closing name it in these words. A PIN at the register, or no approval, isn't a tap on the phone,
 * so those have none here.
 */
export const CASH_OWN_APPROVAL_TEXT: Partial<Record<CashApprovalCheck, string>> = {
  server: 'approved their own request on their phone',
  server_short: 'approved their own request on their phone for less than this',
  server_expired: 'approved their own request on their phone over an hour before it arrived',
};

/**
 * Q257: a receipt of a closed day that reached the server after the day's close. A register sends a day's receipts
 * before its close, so one that came after it was most likely not counted when the day closed (one held back, such
 * as a return waiting for its sale to be sent, was). A void is a return that takes a whole sale back.
 */
export const DayClosingReceiptSchema = z.object({
  saleId: z.string(),
  receiptNumber: z.string(),
  kind: z.enum([...SALE_KINDS, 'void']),
  /** With tax; negative when money went back. */
  totalCents: cents,
  /** When it reached the server. */
  receivedAt: isoDate,
});
export type DayClosingReceipt = z.infer<typeof DayClosingReceiptSchema>;

export const DayClosingSchema = z.object({
  shiftId: z.uuid(),
  registerId: id,
  registerName: z.string(),
  /** Store-time date the day was opened (YYYY-MM-DD). */
  businessDate: day,
  status: z.enum(['open', 'closed']),
  openedAt: isoDate,
  openedBy: staffRef,
  closedAt: isoDate.nullable(),
  closedBy: staffRef.nullable(),
  /** Manager who approved the close for a cashier. */
  approvedBy: staffRef.nullable(),
  /** S1-35: how the close's approval was checked (null while open, or for a close from before S1-35). */
  closeApproval: z.enum(CASH_APPROVAL_CHECKS).nullable().optional(),
  openingFloatCents: nonNegCents,
  /** What the register pre-filled (the previous close's "left in drawer"). */
  suggestedFloatCents: nonNegCents.nullable(),
  /** Expected cash computed by the cloud from the transactions it has received. */
  expectedCents: cents,
  countedCents: nonNegCents.nullable(),
  /** counted − expected (cloud): positive = over, negative = short. */
  overShortCents: cents.nullable(),
  /** What the register showed and printed at closing. */
  registerExpectedCents: cents.nullable(),
  registerOverShortCents: cents.nullable(),
  leftInDrawerCents: nonNegCents.nullable(),
  depositCents: nonNegCents.nullable(),
  cashInCents: nonNegCents,
  cashOutCents: nonNegCents,
  dropsCents: nonNegCents,
  noSaleCount: z.int().min(0),
  /** Voids (SELL-19) in the cloud's report for this day: how many and what they refunded. */
  voids: z.object({ count: z.int().min(0), totalCents: nonNegCents }).default({ count: 0, totalCents: 0 }),
  /** Receipts (sales, returns, exchanges, voids) the server has for this day, and how many the register counted at closing. */
  transactions: z.object({ received: z.int().min(0), atRegister: z.int().min(0).nullable() }),
  /**
   * Q257: this day's receipts that reached the server after its close, in the order they arrived. With
   * `more_receipts_than_counted` they are the receipts to check first. Empty while the day is open, and for a close
   * from before S1-39 (when it reached the server wasn't kept); left out by a server from before Q257.
   */
  receiptsAfterClose: z.array(DayClosingReceiptSchema).optional(),
  netSalesCents: cents,
  closeNote: z.string().nullable(),
  managerNote: z.string().nullable(),
  managerNoteBy: staffRef.nullable(),
  managerNoteAt: isoDate.nullable(),
  flags: z.array(z.enum(DAY_CLOSING_FLAGS)),
});
export type DayClosing = z.infer<typeof DayClosingSchema>;

export const DayClosingMovementSchema = z.object({
  id,
  kind: z.enum([...CASH_MOVEMENT_KINDS, 'no_sale']),
  amountCents: nonNegCents,
  reason: z.string(),
  at: isoDate,
  staff: staffRef,
  approvedBy: staffRef.nullable(),
  /** S1-35: how its approval was checked when it arrived (null for one from before S1-35). */
  approval: z.enum(CASH_APPROVAL_CHECKS).nullable().optional(),
});
export type DayClosingMovement = z.infer<typeof DayClosingMovementSchema>;

export const DayClosingDetailSchema = DayClosingSchema.extend({
  /** The cloud's report from the synced records: a Z report once closed, an X report while open. */
  report: ZReportSchema,
  /** The Z report exactly as the register printed it (null while the day is open). */
  registerReport: ZReportSchema.nullable(),
  movements: z.array(DayClosingMovementSchema),
  openingDenominations: DenominationCountsSchema.nullable(),
  closingDenominations: DenominationCountsSchema.nullable(),
  /** Staff names by id, for printing the report. */
  names: z.record(z.string(), z.string()),
});
export type DayClosingDetail = z.infer<typeof DayClosingDetailSchema>;

export const DAY_CLOSING_FLAG_TEXT: Record<DayClosingFlag, string> = {
  not_synced: "Some of this day's receipts haven't reached the server yet. Check the register is on and connected: the numbers update once it sends them.",
  numbers_differ: "The register's expected cash differs from the server's. Compare the day closing the register printed with the one on Day closings.",
  opening_differs: 'The opening count was different from what the last close left in the drawer.',
  unapproved_movement:
    "A cash in, cash out or drop to safe by a cashier, or by someone switched off, or a manager's own cash out or drop to safe, has no manager's approval checked by the server (a PIN checked at the register only, or none). Ask the staff member and the manager named what it was for, and check its slip against the receipt or the safe.",
  unapproved_close: "A cashier, or someone switched off, closed this day without a manager's approval checked by the server (a PIN checked at the register only, or none).",
  open_overnight: 'This day is still open from an earlier date. Close it at the register.',
  never_closed: 'A newer day was opened on this register without closing this one.',
  overlaps_another_day:
    'This register had another day open at the same time, or this day reached the server after a later one. A register has one day at a time, so one of them may not be real: compare the two days, and check every gift card sold for cash in them (To review names them).',
  more_receipts_than_counted:
    "The server has more receipts for this day than the register counted when it closed. A register counts every receipt of its day, so one it didn't count may not be from it: compare the receipts with the day closing the register printed, and check the ones it didn't count.",
  movement_after_close:
    'A cash in, cash out or drop to safe reached the server after this day closed. A register sends its cash records before the close, so this one may not be from it: ask the staff member named what it was for, and check the count against the bank deposit.',
  second_day_on_date:
    "This register had another day on the same date. A register opens one day a date, so one of them may not be real, even if its cash balances: compare its days with the printed day closings and the bank deposit, and check every gift card sold for cash in them (To review names them). If a day was closed and opened again on purpose, say so in the manager note.",
  outside_opening_hours:
    "This day was opened, used or closed outside the store's opening hours (from an hour before opening to an hour after closing), or on a date the store is closed. Registers are used in opening hours, so this day may not be real, even if its cash balances: compare it with the printed day closing and the bank deposit, and check every gift card sold for cash in it.",
};

// ---------------------------------------------------------------- math

export interface ShiftSummaryInput {
  type: 'x' | 'z';
  shift: { id: string; registerId: string; openedAt: string; openedBy: string; openingFloatCents: number };
  /** Every transaction recorded in this shift (sales, returns, exchanges). */
  records: readonly SaleRecord[];
  /** The shift's events; movements and no-sales are counted, open/close are ignored. */
  events: readonly ShiftEvent[];
  /** The closing count (Z report), or null/undefined for an X report. */
  count?: { closedAt: string; closedBy: string; countedCents: number; leftInDrawerCents: number } | null;
  generatedAt?: string;
}

const emptyTotals = (): ShiftTotals => ({ count: 0, itemCount: 0, subtotalCents: 0, discountCents: 0, taxCents: 0, totalCents: 0 });

/**
 * The X/Z report for a shift. Pure integer arithmetic over the records and events, so the
 * register (from its local journal) and the API (from synced rows) get the same numbers.
 */
export function summarizeShift(input: ShiftSummaryInput): ZReport {
  const sales = emptyTotals();
  const returns = emptyTotals();
  const tenders = new Map<TenderType, { type: TenderType; count: number; inCents: number; outCents: number; netCents: number }>();
  let changeGiven = 0;

  const giftCards = { count: 0, soldCents: 0, refundedCents: 0 };
  const deposits = { count: 0, takenCents: 0, refundedCents: 0 };
  const voids = { count: 0, totalCents: 0 };
  for (const r of input.records) {
    // A void stays in the sums below like any return; it is also counted on its own.
    if (isVoidRecord(r)) {
      voids.count++;
      voids.totalCents += r.totalCents;
    }
    let sold = false;
    let ret = false;
    for (const l of r.lines) {
      const back = isReturnedLine(r, l);
      const category = shiftLineCategory(l);
      if (category === 'gift_card') {
        if (back) giftCards.refundedCents += l.totalCents;
        else {
          giftCards.count++;
          giftCards.soldCents += l.totalCents;
        }
        continue;
      }
      if (category === 'deposit') {
        if (back) deposits.refundedCents += l.totalCents;
        else {
          deposits.count++;
          deposits.takenCents += l.totalCents;
        }
        continue;
      }
      const t = back ? returns : sales;
      if (back) ret = true;
      else sold = true;
      t.itemCount += l.quantity;
      t.subtotalCents += l.grossCents;
      t.discountCents += l.lineDiscountCents + l.cartDiscountCents + (l.pointsDiscountCents ?? 0);
      t.taxCents += l.taxCents;
      t.totalCents += l.totalCents;
    }
    if (sold) sales.count++;
    if (ret) returns.count++;
    for (const tn of r.tenders) {
      const row = tenders.get(tn.type) ?? { type: tn.type, count: 0, inCents: 0, outCents: 0, netCents: 0 };
      row.count++;
      if (tn.amountCents >= 0) row.inCents += tn.amountCents;
      else row.outCents -= tn.amountCents;
      row.netCents += tn.amountCents;
      tenders.set(tn.type, row);
    }
    changeGiven += r.changeDueCents;
  }

  const movements: CashMovement[] = input.events
    .filter((e): e is CashMovementEvent => e.type === 'movement')
    .map((e) => ({ id: e.id, kind: e.kind, amountCents: e.amountCents, reason: e.reason, at: e.at, staffUserId: e.staffUserId, approvedBy: e.approvedBy }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const moved = (k: CashMovementKind) => movements.filter((m) => m.kind === k).reduce((a, m) => a + m.amountCents, 0);
  const cashTender = tenders.get('cash');
  const cashSales = cashTender?.inCents ?? 0;
  const cashRefunds = cashTender?.outCents ?? 0;
  const inCents = moved('in');
  const outCents = moved('out');
  const dropsCents = moved('drop');
  const expected = input.shift.openingFloatCents + cashSales - cashRefunds + inCents - outCents - dropsCents;
  const count = input.count ?? null;

  return {
    type: input.type,
    shiftId: input.shift.id,
    registerId: input.shift.registerId,
    openedAt: input.shift.openedAt,
    openedBy: input.shift.openedBy,
    closedAt: count?.closedAt ?? null,
    closedBy: count?.closedBy ?? null,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    transactionCount: input.records.length,
    sales,
    returns,
    giftCards,
    deposits,
    net: {
      subtotalCents: sales.subtotalCents - returns.subtotalCents,
      discountCents: sales.discountCents - returns.discountCents,
      taxCents: sales.taxCents - returns.taxCents,
      totalCents: sales.totalCents - returns.totalCents,
    },
    tenders: TENDER_TYPES.filter((t) => tenders.has(t)).map((t) => tenders.get(t)!),
    cash: {
      openingFloatCents: input.shift.openingFloatCents,
      salesCents: cashSales,
      refundsCents: cashRefunds,
      changeGivenCents: changeGiven,
      inCents,
      outCents,
      dropsCents,
      expectedCents: expected,
      countedCents: count ? count.countedCents : null,
      overShortCents: count ? count.countedCents - expected : null,
      leftInDrawerCents: count ? count.leftInDrawerCents : null,
      depositCents: count ? count.countedCents - count.leftInDrawerCents : null,
    },
    movements,
    checks: input.records
      .flatMap((r) => r.tenders.filter((t) => t.type === 'check' && t.amountCents !== 0).map((t) => ({ reference: t.reference?.trim() || null, amountCents: t.amountCents, at: r.completedAt, receiptNumber: r.receiptNumber })))
      .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)),
    otherMachineCards: input.records
      .flatMap((r) =>
        r.tenders
          .filter((t) => t.type === 'card_other' && t.amountCents !== 0)
          .map((t) => ({ cardBrand: t.cardBrand?.trim() || null, last4: t.last4 ?? null, amountCents: t.amountCents, at: r.completedAt, receiptNumber: r.receiptNumber })),
      )
      .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)),
    noSaleCount: input.events.filter((e) => e.type === 'no_sale').length,
    voidCount: voids.count,
    voids,
  };
}

/** Checks that a report adds up (arithmetic only). An empty list means it is consistent. */
export function verifyZReport(r: ZReport): string[] {
  const p: string[] = [];
  const c = r.cash;
  const moved = (k: CashMovementKind) => r.movements.filter((m) => m.kind === k).reduce((a, m) => a + m.amountCents, 0);
  if (c.inCents !== moved('in') || c.outCents !== moved('out') || c.dropsCents !== moved('drop')) p.push('cash movements do not match the list');
  if (c.expectedCents !== c.openingFloatCents + c.salesCents - c.refundsCents + c.inCents - c.outCents - c.dropsCents) p.push('expected cash is wrong');
  const cash = r.tenders.find((t) => t.type === 'cash');
  if ((cash?.inCents ?? 0) !== c.salesCents || (cash?.outCents ?? 0) !== c.refundsCents) p.push('cash sales/refunds do not match the cash payments');
  for (const t of r.tenders) if (t.netCents !== t.inCents - t.outCents) p.push(`${t.type} payments do not add up`);
  if (r.net.totalCents !== r.sales.totalCents - r.returns.totalCents) p.push('net total is wrong');
  if (r.voidCount !== r.voids.count) p.push('void count does not match the voids');
  if (r.voids.totalCents > r.returns.totalCents + r.giftCards.refundedCents + r.deposits.refundedCents) p.push('voids are more than everything returned');
  if (r.type === 'z') {
    if (c.countedCents === null || c.leftInDrawerCents === null || c.overShortCents === null || c.depositCents === null) p.push('a Z report needs the closing count');
    else {
      if (c.overShortCents !== c.countedCents - c.expectedCents) p.push('over/short is wrong');
      if (c.leftInDrawerCents > c.countedCents) p.push('left in drawer is more than was counted');
      if (c.depositCents !== c.countedCents - c.leftInDrawerCents) p.push('deposit is wrong');
    }
  }
  return p;
}

/**
 * Checks a shift event the way the API does before storing it (arithmetic and consistency,
 * not policy). An empty list means it is consistent.
 */
export function verifyShiftEvent(e: ShiftEvent): string[] {
  const p: string[] = [];
  if (e.type === 'open' && e.denominations && denominationTotal(e.denominations) !== e.openingFloatCents) p.push('bill/coin count does not add up to the opening float');
  if (e.type === 'close') {
    if (e.leftInDrawerCents > e.countedCashCents) p.push('left in drawer is more than was counted');
    if (e.depositCents !== e.countedCashCents - e.leftInDrawerCents) p.push('deposit != counted − left in drawer');
    if (e.overShortCents !== e.countedCashCents - e.expectedCashCents) p.push('over/short != counted − expected');
    if (e.denominations && denominationTotal(e.denominations) !== e.countedCashCents) p.push('bill/coin count does not add up to the counted cash');
    const r = e.report;
    if (r.type !== 'z' || r.shiftId !== e.shiftId || r.registerId !== e.registerId) p.push('report is not the Z report of this shift');
    if (r.cash.expectedCents !== e.expectedCashCents || r.cash.countedCents !== e.countedCashCents || r.cash.leftInDrawerCents !== e.leftInDrawerCents) {
      p.push('report numbers differ from the close');
    }
    p.push(...verifyZReport(r).map((x) => `report: ${x}`));
  }
  return p;
}

// ---------------------------------------------------------------- printing

export interface ShiftReportOptions {
  /** Characters per line (same as the receipt width setting). */
  width?: number;
  storeName?: string;
  registerName?: string;
  /** Staff names by id; unknown ids print as-is. */
  names?: Record<string, string>;
  timeZone?: string;
  reprint?: boolean;
  /**
   * How the server checked each cash in / out's approval, by its id. The back office's Day closings
   * passes the day's; a register doesn't know them. QC Q166: a manager's own request approved on their
   * phone then prints in the Day closings screen's words (CASH_OWN_APPROVAL_TEXT).
   */
  approvals?: Record<string, CashApprovalCheck | null | undefined>;
}

const TENDER_LABELS: Record<string, string> = { cash: 'Cash', card: 'Card', card_other: CARD_OTHER_LABEL, gift_card: 'Gift card', store_credit: 'Store credit', points: 'Points', deposit: 'Deposit applied', online: 'Paid online', check: 'Check', cash_rounding: 'Cash rounding' };
export const tenderLabel = (type: string) => TENDER_LABELS[type] ?? type.replace(/_/g, ' ');

/** The day slip's headings (the register's screens: "Day so far (the day stays open)", "Day closed: the final totals"). Each fits a 32-character receipt. */
export const DAY_SO_FAR_HEADING = 'DAY SO FAR - THE DAY STAYS OPEN';
export const DAY_CLOSING_HEADING = 'DAY CLOSING - FINAL TOTALS';

function cols(left: string, right: string, width: number): string {
  const room = width - right.length - 1;
  const l = left.length > room ? left.slice(0, Math.max(0, room)) : left;
  return l + ' '.repeat(Math.max(1, width - l.length - right.length)) + right;
}

/**
 * The printed day slip as receipt lines, for the receipt printer and on-screen/HTML previews: "Day so
 * far" while the day is open (type 'x', the old X report) and the "day closing" once it is closed
 * (type 'z', the old Z report). The headings use the glossary's words (pos docs/glossary.md).
 */
export function shiftReportLines(r: ZReport, opts: ShiftReportOptions = {}): ReceiptLine[] {
  const w = opts.width ?? 42;
  const tz = opts.timeZone ?? 'America/Chicago';
  const name = (staffId: string | null) => (staffId ? (opts.names?.[staffId] ?? staffId) : '');
  const when = (iso: string) => {
    const d = new Date(iso);
    return `${d.toLocaleDateString('en-US', { timeZone: tz, year: '2-digit', month: 'numeric', day: 'numeric' })} ${d.toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' })}`;
  };
  const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
  const out: ReceiptLine[] = [];
  const text = (t: string, extra: Partial<Extract<ReceiptLine, { kind: 'text' }>> = {}) => out.push({ kind: 'text', text: t, ...extra });
  const row = (l: string, v: string, bold = false) => text(cols(l, v, w), bold ? { bold: true } : {});
  const rule = () => out.push({ kind: 'rule' });
  const c = r.cash;
  // Who approved a cash in / out. QC Q166: when the person who asked also approved it, the slip says so,
  // never "ok" and their own name as if a second person had looked. In the Day closings screen's words
  // when the server's check is known (a tap on their own phone); a register's own slip doesn't know it.
  const approvalNote = (m: CashMovement) => {
    if (!m.approvedBy) return '';
    if (m.approvedBy !== m.staffUserId) return `, ok ${name(m.approvedBy)}`;
    const check = opts.approvals?.[m.id];
    return `, ${(check && CASH_OWN_APPROVAL_TEXT[check]) || 'approved their own request'}`;
  };

  if (opts.storeName) text(opts.storeName, { align: 'center', bold: true });
  text(r.type === 'z' ? DAY_CLOSING_HEADING : DAY_SO_FAR_HEADING, { align: 'center', bold: true });
  if (opts.reprint) text('*** REPRINT ***', { align: 'center' });
  if (opts.registerName) row('Register', opts.registerName);
  row('Opened', `${when(r.openedAt)} ${name(r.openedBy)}`.trim());
  if (r.closedAt) row('Closed', `${when(r.closedAt)} ${name(r.closedBy)}`.trim());
  else row('Printed', when(r.generatedAt));
  rule();
  row(`Sales (${r.sales.count})`, formatUsd(r.sales.totalCents), true);
  row('  Before discounts', formatUsd(r.sales.subtotalCents));
  row('  Discounts', formatUsd(-r.sales.discountCents));
  row('  Tax', formatUsd(r.sales.taxCents));
  row(`Returns (${r.returns.count})`, formatUsd(-r.returns.totalCents), true);
  if (r.returns.count) row('  Tax refunded', formatUsd(-r.returns.taxCents));
  if (r.voids.count) row(`  Voids (${r.voids.count})`, formatUsd(-r.voids.totalCents));
  row('NET SALES', formatUsd(r.net.totalCents), true);
  if (r.giftCards.count || r.giftCards.refundedCents) {
    row(`Gift cards sold (${r.giftCards.count})`, formatUsd(r.giftCards.soldCents));
    if (r.giftCards.refundedCents) row('  Gift cards refunded', formatUsd(-r.giftCards.refundedCents));
  }
  if (r.deposits.count || r.deposits.refundedCents) {
    row(`Deposits taken (${r.deposits.count})`, formatUsd(r.deposits.takenCents));
    if (r.deposits.refundedCents) row('  Deposits refunded', formatUsd(-r.deposits.refundedCents));
  }
  if (r.giftCards.count || r.giftCards.refundedCents || r.deposits.count || r.deposits.refundedCents) text('  (gift cards and deposits are not sales)');
  row('  Net discounts', formatUsd(r.net.discountCents));
  row('  Net tax', formatUsd(r.net.taxCents));
  row('Receipts', String(r.transactionCount));
  row('Items sold / returned', `${r.sales.itemCount} / ${r.returns.itemCount}`);
  rule();
  text('PAYMENTS', { bold: true });
  if (!r.tenders.length) text('  None');
  for (const t of r.tenders) {
    row(`  ${tenderLabel(t.type)} (${t.count})`, formatUsd(t.netCents));
    // PAY-11: what cash totals were rounded by (cash to 5¢); the cash row above is the real cash.
    if (t.type === 'cash_rounding') text('    (not in the drawer)');
    else if (t.outCents) row('    refunded', formatUsd(-t.outCents));
  }
  if (r.checks.length) {
    // Paper checks to tick off; they go to the bank with the deposit, not in the cash count.
    rule();
    text('CHECKS (not in the cash count)', { bold: true });
    for (const k of r.checks) row(`  ${time(k.at)} ${k.reference ? `#${k.reference}` : '(no number)'}`, formatUsd(k.amountCents));
    row('  Checks total', formatUsd(r.checks.reduce((a, k) => a + k.amountCents, 0)), true);
  }
  // G-01: keyed on a card machine the register doesn't talk to; tick each off on that machine's batch.
  // (A report stored before G-01 and not parsed again has no list.)
  const otherCards = r.otherMachineCards ?? [];
  if (otherCards.length) {
    rule();
    text('CARD (OTHER MACHINE): match its batch', { bold: true });
    for (const k of otherCards) row(`  ${time(k.at)} ${k.cardBrand ?? 'Card'}${k.last4 ? ` ****${k.last4}` : ''}`, formatUsd(k.amountCents));
    row('  Other machine total', formatUsd(otherCards.reduce((a, k) => a + k.amountCents, 0)), true);
  }
  rule();
  text('CASH DRAWER', { bold: true });
  // The sum reads down the left: each line's sign is in its words, so the amounts print as they are
  // ("- Cash out  $45.00", never "- Cash out  -$45.00", which reads as adding it back: QC Q154).
  row('  Opening float', formatUsd(c.openingFloatCents));
  row('  + Cash sales', formatUsd(c.salesCents));
  row('  - Cash refunds', formatUsd(c.refundsCents));
  row('  + Cash in', formatUsd(c.inCents));
  row('  - Cash out', formatUsd(c.outCents));
  row('  - Drops to safe', formatUsd(c.dropsCents));
  row('  = Expected in drawer', formatUsd(c.expectedCents), true);
  if (c.countedCents !== null) {
    row('  Counted', formatUsd(c.countedCents), true);
    const os = c.overShortCents ?? 0;
    row(os === 0 ? '  Over/short' : os > 0 ? '  OVER' : '  SHORT', formatUsd(os), true);
    row('  Left in drawer', formatUsd(c.leftInDrawerCents ?? 0));
    row('  Deposit', formatUsd(c.depositCents ?? 0), true);
  }
  row('  Change given (info)', formatUsd(c.changeGivenCents));
  if (r.movements.length) {
    rule();
    text('CASH IN / OUT', { bold: true });
    for (const m of r.movements) {
      const sign = m.kind === 'in' ? 1 : -1;
      row(`  ${time(m.at)} ${CASH_MOVEMENT_LABELS[m.kind]}`, formatUsd(sign * m.amountCents));
      for (const l of wrap(`${m.reason} (${name(m.staffUserId)}${approvalNote(m)})`, w - 4)) text(`    ${l}`);
    }
  }
  rule();
  row('No-sale drawer opens', String(r.noSaleCount));
  row('Voids', r.voids.count ? `${r.voids.count} (${formatUsd(r.voids.totalCents)})` : '0');
  if (r.type === 'z') {
    out.push({ kind: 'feed', lines: 1 });
    text('Counted by: ______________________');
    out.push({ kind: 'feed', lines: 1 });
    text('Manager:    ______________________');
  }
  out.push({ kind: 'feed', lines: 2 });
  return out;
}
