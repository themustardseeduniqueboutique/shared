import { z } from 'zod';

/**
 * Single-use coupons (PRO-07): one-time codes for a promotion, e.g. "10% off your next visit",
 * handed out on a printed sheet, emailed to a customer, or printed on a receipt as a bounce-back
 * offer. A code adds its promotion to one sale, priced by the same never-stack engine as any
 * promotion (promotions.ts); the API keeps every code and marks it used when the sale syncs.
 *
 * Codes are checked online: the register asks the API, which reserves the code for that sale, so
 * one code can't be spent twice at two registers. A register can't take a single-use code offline
 * (it says so). Unknown codes count toward the register's hourly guessing cap (the same one as gift
 * cards: 20 an hour). Returning a sale that used a code does NOT give the code back; a manager can
 * issue a new one in the back office.
 *
 * Codes are 8 characters from an alphabet without look-alikes (no 0/O, 1/I), shown as ABCD-EFGH and
 * read without regard to case, spaces or dashes.
 */

/** 32 characters: A–Z without I and O, digits 2–9. */
export const COUPON_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const COUPON_CODE_LENGTH = 8;
const CODE_RE = new RegExp(`^[${COUPON_CODE_ALPHABET}]{${COUPON_CODE_LENGTH}}$`);

/** "abcd-efgh" / "ABCD EFGH" -> "ABCDEFGH"; null when it can't be a coupon code. */
export function normalizeCouponCode(text: string | null | undefined): string | null {
  const code = String(text ?? '')
    .toUpperCase()
    .replace(/[\s-]/g, '');
  return CODE_RE.test(code) ? code : null;
}

/** "ABCDEFGH" -> "ABCD-EFGH" (how codes are printed and shown). */
export function formatCouponCode(code: string): string {
  return code.length === COUPON_CODE_LENGTH ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/**
 * A code from random bytes (at least COUPON_CODE_LENGTH of them; the API passes crypto
 * randomBytes). 256 is a multiple of 32, so every character is equally likely.
 */
export function couponCodeFromBytes(bytes: Uint8Array): string {
  if (bytes.length < COUPON_CODE_LENGTH) throw new RangeError(`need ${COUPON_CODE_LENGTH} random bytes`);
  let code = '';
  for (let i = 0; i < COUPON_CODE_LENGTH; i++) code += COUPON_CODE_ALPHABET[bytes[i]! % COUPON_CODE_ALPHABET.length];
  return code;
}

export const COUPON_STATUSES = ['available', 'reserved', 'used', 'void'] as const;
export type CouponStatus = (typeof COUPON_STATUSES)[number];
/** How a code was handed out. */
export const COUPON_SOURCES = ['sheet', 'customer', 'receipt', 'reissue'] as const;
export type CouponSource = (typeof COUPON_SOURCES)[number];

const id = z.string().min(1).max(64);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-01-31.');

/** One code as the back office sees it. */
export const CouponSchema = z.object({
  code: z.string().length(COUPON_CODE_LENGTH),
  promotionId: id,
  promotionName: z.string().max(60).nullable().default(null),
  /** Issued to this customer (only they can use it); null = anyone. */
  customerId: id.nullable().default(null),
  /** Last store day it can be used; null = no expiry. */
  expiresOn: day.nullable().default(null),
  status: z.enum(COUPON_STATUSES),
  source: z.enum(COUPON_SOURCES),
  issuedAt: z.string(),
  /** The sale it was used on, when used. */
  usedSaleId: z.string().nullable().default(null),
  usedAt: z.string().nullable().default(null),
  /** The code this one replaces (a manager re-issued it, e.g. after a return). */
  reissuedFrom: z.string().nullable().default(null),
});
export type Coupon = z.infer<typeof CouponSchema>;

/** Back office: make codes for a promotion (a sheet of codes, or one for a customer). */
export const CouponIssueRequestSchema = z.object({
  count: z.int().min(1, 'Make at least one code.').max(500, 'Up to 500 codes at a time.').default(1),
  customerId: id.nullable().default(null),
  expiresOn: day.nullable().default(null),
  /** Email the code to the customer (customerId required; the customer needs an email address). */
  email: z.boolean().default(false),
});
export type CouponIssueRequest = z.input<typeof CouponIssueRequestSchema>;

/** Register: check a code and hold it for this sale. */
export const CouponCheckRequestSchema = z.object({
  code: z.string().min(1).max(32),
  saleId: z.uuid(),
  /** The customer on the sale (a code issued to a customer works only for them). */
  customerId: id.nullable().optional(),
});
export const CouponCheckResponseSchema = z.object({
  code: z.string().length(COUPON_CODE_LENGTH),
  promotionId: id,
  promotionName: z.string(),
  expiresOn: day.nullable(),
  customerId: id.nullable(),
});
export type CouponCheckResponse = z.infer<typeof CouponCheckResponseSchema>;

/** Register: let go of a code taken off the sale. */
export const CouponReleaseRequestSchema = z.object({ code: z.string().min(1).max(32), saleId: z.uuid() });

/**
 * Register: a bounce-back code for the receipt of a sale that just completed (the receipt's coupon
 * block, receipt.ts). One code per sale and promotion: asking again (a retry) returns the same code.
 */
export const CouponReceiptRequestSchema = z.object({
  saleId: z.uuid(),
  promotionId: id,
  /** Days the code works after today; null = no last day (the promotion's own last day still applies). */
  validDays: z.int().min(1).max(366).nullable().default(30),
});
export type CouponReceiptRequest = z.input<typeof CouponReceiptRequestSchema>;
export const CouponReceiptResponseSchema = z.object({
  code: z.string().length(COUPON_CODE_LENGTH),
  promotionId: id,
  promotionName: z.string(),
  expiresOn: day.nullable(),
});
export type CouponReceiptResponse = z.infer<typeof CouponReceiptResponseSchema>;

/** Most single-use codes one sale can carry. */
export const MAX_SALE_COUPONS = 5;

/**
 * Catalog pull feature (POST /v1/register/catalog, `features`): the client asks the server for a
 * promotion's single-use codes. A client that does not say so (an older register) gets promotions
 * set to "Single-use codes only" switched off, so they can't be added without a code.
 */
export const SINGLE_USE_COUPONS_FEATURE = 'single_use_coupons';
