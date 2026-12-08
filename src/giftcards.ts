import { z } from 'zod';
import type { SaleLine, SaleRecord } from './schemas.js';
import { lineSign } from './exchange.js';

/**
 * Gift cards (Erply wiki 2422, simplified): sell or reload a card from the register, pay with
 * it, check its balance. Balances live in the cloud (api), so redeeming needs the internet;
 * that is what stops one card being spent twice on two registers.
 *
 * How a gift card moves through the system:
 *  - SELL / RELOAD: the register adds a cart line with variantId GIFT_CARD_VARIANT_ID and
 *    `giftCardCode`. It is not taxable and cannot be discounted. When the sale syncs, the API
 *    activates the card (first load) or reloads it by the line's net amount.
 *  - REDEEM: a tender `{ type: 'gift_card', amountCents > 0, accountId: code }`. The register
 *    checks the balance online first; the API deducts it when the sale syncs.
 *  - REFUND TO A GIFT CARD (returns, no-receipt returns, exchanges): a tender
 *    `{ type: 'gift_card', amountCents < 0, accountId: code }`; the API creates or reloads the
 *    card by that amount when the transaction syncs.
 *  - Every change is a ledger row (balance after, sale, staff, reason). Sync is idempotent:
 *    a re-sent sale never moves a balance twice.
 */

const cents = z.int().refine(Number.isSafeInteger, 'must be a safe integer');
const nonNegCents = cents.refine((v) => v >= 0, 'must not be negative');
const id = z.string().min(1).max(64);
const isoDate = z.iso.datetime({ offset: true });

/** Pseudo variant id of a "Gift card" cart line (there is no catalog product for it). */
export const GIFT_CARD_VARIANT_ID = 'giftcard';
export const GIFT_CARD_SKU = 'GIFTCARD';
/** Largest amount one sale may load onto a card, a guard against typos ($2,000.00). */
export const GIFT_CARD_MAX_LOAD_CENTS = 200_000;

/**
 * A code is 6-64 letters/digits once normalized. Normalizing uppercases and drops everything
 * else (spaces, dashes, dots...), so a code typed "6006-4912 3456" and the same code scanned
 * from a barcode find the same card. Erply cards are 6 or 8 digits, plus a few of 26 and 50
 * characters (live data 2026-11-30); those short codes are accepted for EXISTING cards only.
 * A NEW card needs at least GIFT_CARD_MIN_NEW_CODE_LENGTH characters so codes can't be guessed.
 */
export const GIFT_CARD_CODE_PATTERN = /^[A-Z0-9]{6,64}$/;
export const GIFT_CARD_MIN_NEW_CODE_LENGTH = 16;

export function normalizeGiftCardCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

export function isValidGiftCardCode(code: string): boolean {
  return GIFT_CARD_CODE_PATTERN.test(code);
}

/** May this code start a NEW card? (Long enough to be unguessable.) */
export function isValidNewGiftCardCode(code: string): boolean {
  return isValidGiftCardCode(code) && code.length >= GIFT_CARD_MIN_NEW_CODE_LENGTH;
}

/** Printed on receipts and screens instead of the full code (the code is the card's value). */
export function maskGiftCardCode(code: string): string {
  return `****${code.slice(-4)}`;
}

/**
 * A number masked by `maskGiftCardCode` ("****1234"; E-14 S1-24: what a store register's receipt lookup
 * shows for a gift card), not a card: a real card's number never holds a `*`. Never load or create a
 * card from it. A record may carry one only where the API fills in the card from its own books (see
 * `verifyGiftCards`).
 */
export function isMaskedGiftCardCode(raw: string): boolean {
  return /^\*{4}[A-Z0-9]{4}$/.test(raw);
}

/** Luhn check digit for a string of digits (the same scheme payment card numbers use). */
export function luhnCheckDigit(digits: string): string {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return String((10 - (sum % 10)) % 10);
}

/** True for an all-digit code whose last digit is a valid Luhn check digit (catches most typos). */
export function isLuhnValid(code: string): boolean {
  return /^\d{2,}$/.test(code) && luhnCheckDigit(code.slice(0, -1)) === code.slice(-1);
}

/**
 * A new random 19-digit code: 18 random digits plus a Luhn check digit (the usual gift card
 * number length; digits only, so it can be typed on a keypad and printed as a barcode). About
 * 60 bits of randomness from the platform's cryptographic source, with rejection sampling so
 * every digit is uniform. Collisions are checked by the API (the code column is unique).
 */
export function generateGiftCardCode(): string {
  const out: string[] = [];
  const buf = new Uint8Array(32);
  while (out.length < 18) {
    globalThis.crypto.getRandomValues(buf);
    for (const b of buf) {
      if (b < 250 && out.length < 18) out.push(String(b % 10));
    }
  }
  // Never start with 0 (spreadsheets drop leading zeros when balances are exported/imported).
  if (out[0] === '0') out[0] = '9';
  const body = out.join('');
  return body + luhnCheckDigit(body);
}

/**
 * active = can pay and take value · disabled = turned off by a manager (lost, stolen, replaced) ·
 * pending = a digital card the website issued for an order that isn't in the books yet (S1-02): it
 * holds nothing and can't pay or take value until that order arrives, then it is active.
 */
export const GIFT_CARD_STATUSES = ['active', 'disabled', 'pending'] as const;
export type GiftCardStatus = (typeof GIFT_CARD_STATUSES)[number];
/** What a manager can set a card to (a card waits for its web order only when the website issues it). */
export const GIFT_CARD_SETTABLE_STATUSES = ['active', 'disabled'] as const;

/** plastic = a card in the customer's hand (sold at a register); digital = sold on the website and emailed. */
export const GIFT_CARD_KINDS = ['plastic', 'digital'] as const;
export type GiftCardKind = (typeof GIFT_CARD_KINDS)[number];

/** Where a balance movement happened: a store register, the website, the back office, or an import. */
export const GIFT_CARD_CHANNELS = ['store', 'online', 'back_office', 'import'] as const;
export type GiftCardChannel = (typeof GIFT_CARD_CHANNELS)[number];

/**
 * Ledger entry types:
 *  activate = first load from a register sale · reload = later load from a sale ·
 *  redeem = paid for a sale · refund = refund loaded onto the card (return/exchange) ·
 *  unload = a gift card purchase was returned (its value taken back off the card) ·
 *  issue = created in the back office (manager, reason) · adjust = manual correction
 *  (manager, reason) · transfer = balance moved to or from a replacement card (manager) ·
 *  import = balance brought over from Erply.
 */
export const GIFT_CARD_ENTRY_TYPES = ['activate', 'reload', 'redeem', 'refund', 'unload', 'issue', 'adjust', 'transfer', 'import'] as const;
export type GiftCardEntryType = (typeof GIFT_CARD_ENTRY_TYPES)[number];

export const GiftCardSchema = z.object({
  code: z.string(),
  /** Never negative: a payment the card can't cover is refused. */
  balanceCents: nonNegCents,
  status: z.enum(GIFT_CARD_STATUSES),
  kind: z.enum(GIFT_CARD_KINDS),
  /** The customer who bought the card (null = unknown, e.g. issued by staff). */
  customerId: id.nullable(),
  /** The customer whose account the card is saved to (online ownership; transfers move it). */
  ownerCustomerId: id.nullable(),
  /** The last customer who paid with the card. */
  redeemingCustomerId: id.nullable(),
  issuedAt: isoDate,
  expiresAt: isoDate.nullable(),
  lastUsedAt: isoDate.nullable(),
  updatedAt: isoDate,
});
export type GiftCard = z.infer<typeof GiftCardSchema>;

export const GiftCardLedgerEntrySchema = z.object({
  id: z.number().int(),
  type: z.enum(GIFT_CARD_ENTRY_TYPES),
  /** Signed: positive adds value to the card, negative takes value off. */
  amountCents: cents,
  balanceAfterCents: cents,
  saleId: z.string().nullable(),
  receiptNumber: z.string().nullable(),
  registerId: z.string().nullable(),
  staffUserId: z.string().nullable(),
  reason: z.string().nullable(),
  /** null on entries recorded before channels existed. */
  channel: z.enum(GIFT_CARD_CHANNELS).nullable(),
  at: isoDate,
});
export type GiftCardLedgerEntry = z.infer<typeof GiftCardLedgerEntrySchema>;

export const GiftCardDetailSchema = GiftCardSchema.extend({ ledger: z.array(GiftCardLedgerEntrySchema) });
export type GiftCardDetail = z.infer<typeof GiftCardDetailSchema>;

// ---------- register endpoints ----------

/** Codes this short (Erply's 6- and 8-digit cards) are guessable: registers limit how often they can be checked. */
export const GIFT_CARD_SHORT_CODE_MAX_LENGTH = 8;
export function isShortGiftCardCode(code: string): boolean {
  return code.length <= GIFT_CARD_SHORT_CODE_MAX_LENGTH;
}

export const GiftCardLookupRequestSchema = z.object({
  code: z.string().min(1).max(80),
  /**
   * A manager who approved this check with their PIN at the register (checked there). Needed once a
   * register has made 3 failed or short-code checks within 10 minutes (QC Q31).
   */
  approvedBy: id.nullable().optional(),
});

export const GiftCardLookupResponseSchema = z.object({
  /** Normalized code. */
  code: z.string(),
  found: z.boolean(),
  balanceCents: cents,
  status: z.enum(GIFT_CARD_STATUSES).nullable(),
  expiresAt: isoDate.nullable(),
  /** Can pay for something now (found, active, not expired, balance > 0). */
  redeemable: z.boolean(),
  /** Can take value: an unused code (new card) or an active card. */
  loadable: z.boolean(),
  /** Plain-language status for the cashier, e.g. "Balance $25.00". */
  message: z.string(),
});
export type GiftCardLookup = z.infer<typeof GiftCardLookupResponseSchema>;

// ---------- back office endpoints ----------

export const GiftCardIssueSchema = z.object({
  /** Leave out to generate a random 16-digit code. */
  code: z.string().max(64).optional(),
  amountCents: cents.refine((v) => v > 0 && v <= GIFT_CARD_MAX_LOAD_CENTS * 5, 'must be more than $0 and at most $10,000'),
  reason: z.string().trim().min(2).max(300),
  customerId: id.nullable().optional(),
  expiresAt: isoDate.nullable().optional(),
});
export type GiftCardIssue = z.infer<typeof GiftCardIssueSchema>;

export const GiftCardAdjustSchema = z.object({
  /** Signed: positive adds, negative removes. The balance may not go below zero. */
  amountCents: cents.refine((v) => v !== 0 && Math.abs(v) <= GIFT_CARD_MAX_LOAD_CENTS * 5, 'must be non-zero and at most $10,000'),
  reason: z.string().trim().min(2).max(300),
});
export type GiftCardAdjust = z.infer<typeof GiftCardAdjustSchema>;

export const GiftCardUpdateSchema = z.object({
  status: z.enum(GIFT_CARD_SETTABLE_STATUSES).optional(),
  expiresAt: isoDate.nullable().optional(),
  customerId: id.nullable().optional(),
  /** Required when disabling or re-enabling a card. */
  reason: z.string().trim().max(300).optional(),
});
export type GiftCardUpdate = z.infer<typeof GiftCardUpdateSchema>;

/**
 * Moves a card's whole balance to a replacement card and disables the old one (lost card,
 * damaged card, or swapping a short Erply code for a long unguessable one). Manager only.
 */
export const GiftCardTransferSchema = z.object({
  /** Leave out to generate a new 19-digit code; an existing active card may also receive it. */
  toCode: z.string().max(80).optional(),
  reason: z.string().trim().min(2).max(300),
});
export type GiftCardTransfer = z.infer<typeof GiftCardTransferSchema>;

/** Bring balances over from Erply (CSV in the back office). Idempotent by code: existing cards are skipped. */
export const GiftCardImportSchema = z.object({
  dryRun: z.boolean().default(false),
  /** Also bring over $0 cards, so an old card scanned later shows "Balance $0.00" instead of "unknown". */
  includeEmpty: z.boolean().default(false),
  rows: z
    .array(
      z.object({
        code: z.string().min(1).max(64),
        balanceCents: nonNegCents,
        expiresAt: isoDate.nullable().optional(),
        customerId: id.nullable().optional(),
        /**
         * The buyer as the old system knows them, e.g. "erply:1234": matched to the customer an
         * earlier customer import created (customers.external_ref), following merges. Preferred
         * over customerId for imports (imported customers get new ids).
         */
        customerRef: z.string().trim().min(1).max(100).nullable().optional(),
        /** The last customer who paid with the card, as the old system knows them (Erply redeemingCustomerID). */
        redeemerRef: z.string().trim().min(1).max(100).nullable().optional(),
        /** New cards only: plastic (default) or digital (e.g. Erply's long-code e-gift cards). */
        kind: z.enum(GIFT_CARD_KINDS).optional(),
      }),
    )
    .min(1)
    .max(5000),
});
export type GiftCardImport = z.infer<typeof GiftCardImportSchema>;

export const GiftCardImportResultSchema = z.object({
  dryRun: z.boolean(),
  created: z.number().int(),
  totalCents: z.number().int(),
  /** Cards brought over before whose old-system balance changed: the change was applied. */
  updated: z.number().int(),
  changeCents: z.number().int(),
  skipped: z.array(z.object({ row: z.number().int(), code: z.string(), reason: z.string() })),
  errors: z.array(z.object({ row: z.number().int(), code: z.string(), message: z.string() })),
  /** Imported, but something to look at (e.g. a customerRef that matched no customer: no customer linked). */
  warnings: z.array(z.object({ row: z.number().int(), code: z.string(), message: z.string() })),
});
export type GiftCardImportResult = z.infer<typeof GiftCardImportResultSchema>;

/**
 * Move a card's whole balance to a new card at the register (retire a short-code plastic card onto a
 * new long-number card): the old card is zeroed and closed. A manager does it, or approves it.
 */
export const RegisterGiftCardTransferSchema = z.object({
  fromCode: z.string().min(1).max(80),
  /** The new card's code (16+ characters), or an existing active card. */
  toCode: z.string().min(1).max(80),
  staffUserId: id,
  approvedBy: id.nullable().optional(),
  reason: z.string().trim().min(2).max(300).default('Moved to a new card'),
});
export type RegisterGiftCardTransfer = z.infer<typeof RegisterGiftCardTransferSchema>;

export const RegisterGiftCardTransferResponseSchema = z.object({
  /** last 4 only (the codes are like cash). */
  fromLast4: z.string(),
  toLast4: z.string(),
  movedCents: nonNegCents,
  balanceCents: nonNegCents,
});

// ---------- the website (Online Store register key) ----------
//
// Digital cards are sold and redeemed on the website. Each call is keyed by the UUID of the sale
// record the website will push for that order (POST /v1/register/sales), so a retry never moves
// money twice and the pushed order doesn't apply it again. See pos docs/woocommerce-integration.md.

/** A web order sold a digital card (one per order line): the API makes the code and returns it. */
export const WebGiftCardIssueSchema = z.object({
  saleId: z.uuid(),
  /** The gift card line of that sale record (its lineId). */
  lineId: id,
  amountCents: cents.refine((v) => v > 0 && v <= GIFT_CARD_MAX_LOAD_CENTS, 'must be more than $0 and at most $2,000'),
  /** The buyer, when known: a customer id, or their ref in the old system ("erply:1234"). */
  customerId: id.nullable().optional(),
  customerRef: z.string().trim().min(1).max(100).nullable().optional(),
});
export type WebGiftCardIssue = z.infer<typeof WebGiftCardIssueSchema>;

export const WebGiftCardIssueResponseSchema = z.object({
  /** The whole code, for the website to email. The same code comes back on a retry for this sale and line. */
  code: z.string(),
  last4: z.string(),
  /** What the card holds once its order is in the books (the amount issued). */
  balanceCents: nonNegCents,
  kind: z.enum(GIFT_CARD_KINDS),
  /** false when this sale line had already been issued (a retry). */
  created: z.boolean(),
  /**
   * S1-02: true until the order is in the books. The card can't pay yet; it becomes active when the
   * pushed order's gift card line names it for this amount, so email the number after the push.
   */
  waitingForOrder: z.boolean().default(false),
});

/**
 * Pay part of a web order with a card, at checkout (the balance is taken at once, never below
 * zero). `customerId` is the signed-in shopper's customer id, or null for a guest; ownership rules
 * apply (see giftCardOnlineUse).
 */
export const WebGiftCardRedeemSchema = z.object({
  saleId: z.uuid(),
  code: z.string().min(1).max(80),
  amountCents: cents.refine((v) => v > 0, 'must be more than $0'),
  customerId: id.nullable().default(null),
});
export type WebGiftCardRedeem = z.infer<typeof WebGiftCardRedeemSchema>;

/** Give back what a checkout took from a card when the order didn't go through. */
export const WebGiftCardReleaseSchema = z.object({ saleId: z.uuid(), code: z.string().min(1).max(80) });
export type WebGiftCardRelease = z.infer<typeof WebGiftCardReleaseSchema>;

/**
 * A web order refunded onto the card it was paid with (saleId = the refund's return record). S1-02:
 * `originalSaleId` is the order's sale (as on the return record): it must be in the books, and the
 * card gets back at most what it paid on that order, less what was refunded to it before.
 */
export const WebGiftCardRefundSchema = z.object({
  saleId: z.uuid(),
  originalSaleId: z.uuid(),
  code: z.string().min(1).max(80),
  amountCents: cents.refine((v) => v > 0 && v <= GIFT_CARD_MAX_LOAD_CENTS * 5, 'must be more than $0'),
});
export type WebGiftCardRefund = z.infer<typeof WebGiftCardRefundSchema>;

// ---------- online ownership (owner's rule 2026-11-30, as the store's website plugin does it) ----------

export type OnlineUseRefusal = 'gift_card_not_yours' | 'gift_card_not_verifiable';

/**
 * May this shopper use (or save, or transfer) the card on the website? Registers in the shop don't
 * ask: whoever holds the card can spend it there.
 *  - A signed-in customer: the card is saved to their account; or it isn't saved to anyone and they
 *    bought it, paid with it before, or nobody is recorded as its buyer (e.g. issued by staff).
 *  - A guest: the card has some customer on record (buyer, owner or last user). A card with no
 *    customer at all can't be checked, so it's refused online.
 */
export function giftCardOnlineUse(
  card: { customerId: string | null; ownerCustomerId: string | null; redeemingCustomerId: string | null },
  shopperCustomerId: string | null,
): { ok: true } | { ok: false; code: OnlineUseRefusal; message: string } {
  if (!shopperCustomerId) {
    if (card.customerId || card.ownerCustomerId || card.redeemingCustomerId) return { ok: true };
    return { ok: false, code: 'gift_card_not_verifiable', message: 'This gift card can’t be used online. Please contact the store.' };
  }
  const mine = card.ownerCustomerId
    ? card.ownerCustomerId === shopperCustomerId
    : card.customerId === shopperCustomerId || card.redeemingCustomerId === shopperCustomerId || card.customerId === null;
  return mine ? { ok: true } : { ok: false, code: 'gift_card_not_yours', message: 'That gift card is not associated with your account.' };
}

/** My Account: the shopper's saved cards (saved to them, or bought by them and saved to nobody). */
export const WebSavedGiftCardsRequestSchema = z.object({ customerId: id });
export const WebSavedGiftCardSchema = z.object({
  code: z.string(),
  last4: z.string(),
  balanceCents: nonNegCents,
  kind: z.enum(GIFT_CARD_KINDS),
  status: z.enum(GIFT_CARD_STATUSES),
  expiresAt: isoDate.nullable(),
  /** true = saved to this account; false = bought by them and not saved to anyone yet. */
  saved: z.boolean(),
  /** A transfer to someone else is waiting for them to accept. */
  transferPending: z.boolean(),
  /** S1-02: issued for a web order that isn't in the books yet: it can't be used yet (show "Not ready yet", not a balance). */
  waitingForOrder: z.boolean().default(false),
});
export const WebSavedGiftCardsResponseSchema = z.object({ cards: z.array(WebSavedGiftCardSchema) });

/** Save a card to the shopper's account (same rules as using it), or remove it (owner only). */
export const WebSaveGiftCardSchema = z.object({ customerId: id, code: z.string().min(1).max(80) });

/** How long a transfer's accept link works (the website plugin's emails say 24 hours). */
export const GIFT_CARD_TRANSFER_HOURS = 24;
export const GIFT_CARD_TRANSFER_STATUSES = ['pending', 'accepted', 'cancelled', 'expired'] as const;

/**
 * The owner gives the card to someone else: a pending transfer with a one-time token the website
 * emails as an accept link. Only the card's owner (or its buyer, when it's saved to nobody) can start one.
 */
export const WebGiftCardTransferStartSchema = z.object({
  customerId: id,
  code: z.string().min(1).max(80),
  toEmail: z.email().max(200),
  toName: z.string().trim().max(200).nullable().default(null),
});
export const WebGiftCardTransferStartResponseSchema = z.object({
  transferId: z.string(),
  /** Shown only here: put it in the accept link. The API keeps only its hash. */
  token: z.string(),
  expiresAt: isoDate,
  last4: z.string(),
  balanceCents: nonNegCents,
});
/** The recipient accepts (signed in with the account the email was sent to). */
export const WebGiftCardTransferAcceptSchema = z.object({
  token: z.string().min(20).max(200),
  customerId: id,
  /** The signed-in account's email: must be the address the transfer was sent to. */
  email: z.email().max(200),
});
export const WebGiftCardTransferCancelSchema = z.object({ transferId: z.string().min(1).max(64), customerId: id });

export const GiftCardTransferRecordSchema = z.object({
  id: z.string(),
  last4: z.string(),
  status: z.enum(GIFT_CARD_TRANSFER_STATUSES),
  fromCustomerId: z.string().nullable(),
  toEmail: z.string(),
  toName: z.string().nullable(),
  balanceCents: nonNegCents,
  createdAt: isoDate,
  expiresAt: isoDate,
  acceptedAt: isoDate.nullable(),
  acceptedByCustomerId: z.string().nullable(),
  cancelledAt: isoDate.nullable(),
});
export type GiftCardTransferRecord = z.infer<typeof GiftCardTransferRecordSchema>;

/** Redeem / release / refund answer: never the whole code. */
export const WebGiftCardMovementResponseSchema = z.object({
  last4: z.string(),
  /** What this call moved (0 when it was a retry of one already done). */
  amountCents: cents,
  balanceCents: nonNegCents,
  /** false for a retry of a call already done. */
  applied: z.boolean(),
});

// ---------- rules shared by register and API ----------

export function isGiftCardLine(line: Pick<SaleLine, 'variantId' | 'giftCardCode'>): boolean {
  return line.variantId === GIFT_CARD_VARIANT_ID || line.giftCardCode !== null;
}

/**
 * Arithmetic and shape checks for gift card lines and tenders (part of verifySaleRecord).
 * A gift card line sells stored value: not taxable, never discounted, one card per line.
 * Returning a gift card purchase is allowed only with the receipt (the returned line names the
 * original sale line); the API takes the value back off the card and refuses the return if the
 * card no longer holds it. A card can't pay for, or receive a refund on, its own load.
 *
 * E-14 S1-24: a store register sees a gift card on a receipt it looked up by its last 4 only. Two
 * places may carry that masked number, because the API fills in the card from its own books before it
 * checks or stores the record (and checks it again then): a refund onto a gift card that names the
 * payment it goes back to (`originalTender`), and a gift card purchase coming back with its receipt
 * (the receipt line names the card). A payment, a card sold or loaded, or any other refund needs the
 * whole number.
 */
export function verifyGiftCards(sale: Pick<SaleRecord, 'kind' | 'lines' | 'tenders'>): string[] {
  const problems: string[] = [];
  const loaded = new Set<string>();
  for (const l of sale.lines) {
    if (!isGiftCardLine(l)) continue;
    const tag = `line ${l.lineId}`;
    if (l.variantId !== GIFT_CARD_VARIANT_ID) problems.push(`${tag}: gift card line must use variant "${GIFT_CARD_VARIANT_ID}"`);
    const backWithReceipt = lineSign(sale, l) < 0 && l.originalLineId !== null;
    if (l.giftCardCode && backWithReceipt && isMaskedGiftCardCode(l.giftCardCode)) {
      // The receipt's last 4: the API fills in the card the receipt line sold.
    } else if (!l.giftCardCode || !isValidGiftCardCode(l.giftCardCode)) problems.push(`${tag}: gift card line needs a valid giftCardCode`);
    else loaded.add(l.giftCardCode);
    if (l.quantity !== 1) problems.push(`${tag}: gift card line quantity must be 1`);
    if (l.taxCents !== 0 || l.taxClassId !== null) problems.push(`${tag}: gift cards are not taxable`);
    if (l.lineDiscountCents !== 0 || l.cartDiscountCents !== 0) problems.push(`${tag}: gift cards cannot be discounted`);
    if (l.orderId !== null) problems.push(`${tag}: a gift card can't be part of a layaway or special order`);
    if (lineSign(sale, l) < 0 && l.originalLineId === null) problems.push(`${tag}: a gift card can only be returned with its receipt`);
  }
  for (const t of sale.tenders) {
    if (t.type !== 'gift_card') continue;
    if (t.accountId && t.amountCents < 0 && t.originalTender && isMaskedGiftCardCode(t.accountId)) continue; // the API fills in the card on that payment
    if (!t.accountId || !isValidGiftCardCode(t.accountId)) problems.push(`tender ${t.id}: gift card tender needs the card code in accountId`);
    else if (loaded.has(t.accountId)) problems.push(`tender ${t.id}: a gift card can't pay for (or be refunded on) its own load`);
  }
  return problems;
}
