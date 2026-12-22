import { z } from 'zod';
import { TaxExemptionSchema } from './tax-exempt.js';
import { LOYALTY_CARD_MAX, LOYALTY_CARD_PATTERN, normalizeLoyaltyCard } from './customer-claim.js';
import { mulDivRound, type Cents } from './money.js';
import type { SaleRecord } from './schemas.js';
import { ORDER_PAYMENT_VARIANT_ID } from './orders.js';
import { isWebChargeLine } from './points-discount.js';
import { putsItemsOnSale, type Promotion } from './promotions.js';

/**
 * Customers, loyalty points and store credit: the contract between the register (pos),
 * the cloud API (api) and the back office.
 *
 * The API is the system of record for customers and balances. The register looks
 * customers up online (a sale still works offline, just without a customer).
 *
 * How balances change. The API applies every effect when a sale syncs, exactly once per
 * sale (re-sending a sale never applies it twice):
 *  - Store credit: tender `store_credit` with accountId = customer id. A positive amount
 *    means the customer spent credit (balance goes down); a negative amount is a refund to
 *    store credit (balance goes up). The register checks the balance online before
 *    accepting the tender.
 *  - Points earned: when a sale with a customerId syncs and loyalty is enabled,
 *    `pointsEarnedFor(loyaltyEligibleCents(sale))`: whole points per $1 of net spend
 *    (after discounts, before tax), not counting gift-card lines, layaway / special order
 *    deposits, the website's shipping and fee lines, sale-priced items (the owner's D126:
 *    `earnsPoints`, `salePricedForPoints`) or what was paid with points. A discount (the cashier's,
 *    an order discount, a coupon, a deal, a price lowered at the register) still earns on the net.
 *  - Layaways and special orders earn once, at pickup, on the items. A deposit or payment line
 *    (ORDER_PAYMENT_VARIANT_ID) is money held for the customer, not a sale: it earns nothing, so a
 *    refunded or cancelled deposit takes nothing back, and a cancellation fee (the part of the
 *    deposit the store keeps) earns nothing either.
 *  - Points reversed: returned lines take back the points their original sale earned, in
 *    proportion to the amount returned (`pointsToReverse`); returning everything takes back
 *    exactly what was earned.
 *  - Points redeemed (M-22, points-discount.ts): points are a DISCOUNT on the items, taken off
 *    before tax: `pointsDiscount { points, cents }` on the record (the sale's customer's points),
 *    each item's share in `pointsDiscountCents`. Returning those items gives their share of the
 *    points back (`pointsToGiveBack`). Older records paid with tender `points` (accountId =
 *    customer id, amount = the value in cents; points used = `sale.pointsRedeemed` when set,
 *    otherwise `pointsForValue(amount)`); a negative points tender gives points back (refund).
 *  - Manual adjustments (manager, reason required) and merges, from the back office.
 */

const cents = z.int().refine(Number.isSafeInteger, 'must be a safe integer');
const id = z.string().min(1).max(64);
const isoDate = z.iso.datetime({ offset: true });
const emailFormat = z.email();

/** Most characters accepted per field (`loyaltyCard` as typed, with spaces or dashes; stored, it is at most LOYALTY_CARD_MAX). */
export const CUSTOMER_LIMITS = { name: 100, email: 254, phone: 40, notes: 2000, tag: 40, tags: 20, loyaltyCard: 40 } as const;

/** Trims text; empty text becomes null. */
function blankToNull(v: string | null | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

/**
 * Digits used to match phone numbers (search, duplicate check). US numbers lose a leading
 * country code 1, so "+1 (918) 555-0101" and "918.555.0101" match.
 */
export function phoneDigits(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let d = phone.replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  return d.length ? d : null;
}

/** "(918) 555-0101" for 10-digit US numbers; anything else is shown as typed. */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return '';
  const d = phoneDigits(phone);
  return d && d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : phone.trim();
}

/** Lower-case, trimmed email for matching (null when empty). */
export function normalizeEmail(email: string | null | undefined): string | null {
  const t = blankToNull(email);
  return t ? t.toLowerCase() : null;
}

export function customerName(c: { firstName: string; lastName: string }): string {
  return `${c.firstName} ${c.lastName}`.trim() || 'Customer';
}

const emailInput = z
  .string()
  .max(CUSTOMER_LIMITS.email)
  .nullish()
  .transform((v) => normalizeEmail(v))
  .refine((v) => v === null || emailFormat.safeParse(v).success, { message: 'Enter a valid email address' });

const phoneInput = z
  .string()
  .max(CUSTOMER_LIMITS.phone)
  .nullish()
  .transform((v) => blankToNull(v))
  .refine(
    (v) => {
      if (v === null) return true;
      const all = v.replace(/\D/g, '').length;
      return /^[0-9+().\-\s]+$/.test(v) && all >= 7 && all <= 15;
    },
    { message: 'Enter a valid phone number' },
  );

/**
 * R-14 (owner D92): the customer's loyalty card number, as printed or scanned (spaces and dashes are
 * dropped, letters upper-cased: customer-claim.ts). Left out, it stays as it is (a register, the website
 * and the import from before it don't send it); empty or null clears it.
 */
const loyaltyCardInput = z
  .string()
  .max(CUSTOMER_LIMITS.loyaltyCard)
  .nullish()
  .transform((v) => (v === undefined ? undefined : normalizeLoyaltyCard(v)))
  .refine((v) => v == null || LOYALTY_CARD_PATTERN.test(v), { message: 'Enter the card number as printed: 4 to 32 letters or digits, with at least one digit' });

const tagsInput = z
  .array(z.string().trim().min(1).max(CUSTOMER_LIMITS.tag))
  .max(CUSTOMER_LIMITS.tags)
  .default([])
  .transform((tags) => {
    // Drop repeats, ignoring case (keeps the first spelling).
    const seen = new Set<string>();
    return tags.filter((t) => (seen.has(t.toLowerCase()) ? false : (seen.add(t.toLowerCase()), true)));
  });

/** What staff type when creating or editing a customer. Update replaces all of these fields (`marketingTexts` only when it is sent). */
export const CustomerInputSchema = z.object({
  firstName: z.string().trim().min(1, 'First name is required').max(CUSTOMER_LIMITS.name),
  lastName: z.string().trim().max(CUSTOMER_LIMITS.name).default(''),
  email: emailInput,
  phone: phoneInput,
  notes: z.string().max(CUSTOMER_LIMITS.notes).nullish().transform((v) => blankToNull(v)),
  tags: tagsInput,
  /**
   * Offers by email (the store's news). Customers brought over from Erply start signed up (D65,
   * M-23); every marketing email carries an unsubscribe link (the email tool adds it).
   */
  marketingOptIn: z.boolean().default(false),
  /**
   * Offers by text: only with the customer's written consent (D65), recorded with its date. Left
   * out, it stays as it is (an older register, the website and the import don't send it); a new
   * customer without it gets no texts.
   */
  marketingTexts: z.boolean().optional(),
  /** R-14: the loyalty card (loyaltyCardInput: left out, it stays as it is). One card belongs to one customer. */
  loyaltyCard: loyaltyCardInput,
});
/** What callers send (optional fields may be left out). */
export type CustomerInput = z.input<typeof CustomerInputSchema>;
/** After validation: trimmed, empty text as null, email lower-cased, tags de-duplicated. */
export type CustomerFields = z.output<typeof CustomerInputSchema>;

export const CustomerSchema = z.object({
  id,
  firstName: z.string().max(CUSTOMER_LIMITS.name),
  lastName: z.string().max(CUSTOMER_LIMITS.name),
  email: z.string().max(CUSTOMER_LIMITS.email).nullable(),
  phone: z.string().max(CUSTOMER_LIMITS.phone).nullable(),
  notes: z.string().max(CUSTOMER_LIMITS.notes).nullable(),
  tags: z.array(z.string().max(CUSTOMER_LIMITS.tag)),
  /** Offers by email (CustomerInputSchema). */
  marketingOptIn: z.boolean(),
  /** Offers by text, with the customer's written consent. Optional so older readers keep working; missing = no. */
  marketingTexts: z.boolean().optional(),
  /** When the customer agreed to texts; null when they haven't. */
  marketingTextsAt: isoDate.nullable().optional(),
  /** Usually >= 0; can dip below zero when a return takes back points already spent. */
  pointsBalance: z.int(),
  /** Usually >= 0 (spending is checked online first). */
  storeCreditCents: cents,
  /** Lifetime: what the customer paid on sales and exchanges minus refunds, tax included. */
  totalSpentCents: cents,
  /** Number of purchases (sales and exchanges; a return on its own doesn't count). */
  visitCount: z.int().min(0),
  /** Last transaction of any kind. */
  lastVisitAt: isoDate.nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
  /**
   * Standing tax exemption (tax-exempt.ts), set only by a manager through
   * PUT /v1/customers/:id/tax-exemption, never by an ordinary customer edit. Optional so older
   * readers and writers keep working; missing = not exempt.
   */
  taxExemption: TaxExemptionSchema.nullable().optional(),
  /**
   * R-14 (owner D92): the customer's loyalty card number (customer-claim.ts's form), which a register
   * offline can name a sale's customer by. Optional so older readers keep working; missing = no card.
   */
  loyaltyCard: z.string().max(LOYALTY_CARD_MAX).nullable().optional(),
});
export type Customer = z.infer<typeof CustomerSchema>;

export const CustomerSaleSummarySchema = z.object({
  id: z.string().min(1).max(64),
  receiptNumber: z.string(),
  completedAt: isoDate,
  /** 'sale' | 'return' | 'exchange' (a string, so a new kind doesn't break older clients). */
  kind: z.string().max(20),
  /** Signed: positive = the customer paid, negative = money went back to them. */
  totalCents: cents,
  /** Units on the receipt (sold plus returned). */
  itemCount: z.int().min(0),
  /** Voids (SELL-19; absent from older servers): this sale was voided, or this return is a void. */
  voided: z.boolean().optional(),
  isVoid: z.boolean().optional(),
});
export type CustomerSaleSummary = z.infer<typeof CustomerSaleSummarySchema>;

export const CustomerDetailSchema = CustomerSchema.extend({
  /** Newest first (up to 10 at the register). */
  recentSales: z.array(CustomerSaleSummarySchema),
});
export type CustomerDetail = z.infer<typeof CustomerDetailSchema>;

// ---------- Loyalty settings ----------

export const LoyaltySettingsSchema = z.object({
  enabled: z.boolean(),
  /** Whole points per $1 of eligible spend (net after discounts, before tax, no gift cards). */
  pointsPerDollar: z.int().min(0).max(100),
  /** Redemption rate: `redeemPoints` points are worth `redeemValueCents` (e.g. 100 points = $5.00). */
  redeemPoints: z.int().min(1).max(1_000_000),
  redeemValueCents: z.int().min(1).max(1_000_000),
  /** A customer needs at least this many points before redeeming. */
  minRedeemPoints: z.int().min(0).max(10_000_000),
});
export type LoyaltySettings = z.infer<typeof LoyaltySettingsSchema>;

/** Off until the owner confirms the rules in the back office (suggested rates pre-filled). */
export const DEFAULT_LOYALTY_SETTINGS: LoyaltySettings = {
  enabled: false,
  pointsPerDollar: 1,
  redeemPoints: 100,
  redeemValueCents: 500,
  minRedeemPoints: 100,
};

// ---------- Requests and responses ----------

/** Staff list/search: GET /v1/customers?q=&page=&pageSize=&sort= */
export const CUSTOMER_SORTS = ['name', 'recent', 'spent', 'created'] as const;
export const CustomerListQuerySchema = z.object({
  q: z.string().trim().max(100).default(''),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  sort: z.enum(CUSTOMER_SORTS).default('name'),
});
export const CustomerListResponseSchema = z.object({
  customers: z.array(CustomerSchema),
  total: z.int().min(0),
  page: z.int().min(1),
  pageSize: z.int().min(1),
});
export type CustomerListResponse = z.infer<typeof CustomerListResponseSchema>;

/** Register search: name, phone or email (any part). */
export const CustomerSearchRequestSchema = z.object({
  text: z.string().trim().min(1, 'Type a name, phone or email').max(100),
  limit: z.int().min(1).max(50).default(20),
});
export const CustomerSearchResponseSchema = z.object({ customers: z.array(CustomerSchema) });

export const CustomerIdRequestSchema = z.object({ id });

/**
 * Create / update. The API refuses a likely duplicate (another customer with the same phone
 * or email) with HTTP 409, error "duplicate_customer" and details.duplicates, unless
 * allowDuplicate is true (families often share a phone or email).
 */
export const CustomerSaveRequestSchema = z.object({
  customer: CustomerInputSchema,
  allowDuplicate: z.boolean().default(false),
});
export const CustomerUpdateRequestSchema = CustomerSaveRequestSchema.extend({ id });
export const CustomerDuplicatesRequestSchema = z.object({
  phone: z.string().max(CUSTOMER_LIMITS.phone).nullish(),
  email: z.string().max(CUSTOMER_LIMITS.email).nullish(),
  /** Leave this customer out (when editing). */
  excludeId: id.nullish(),
});
export const CustomerDuplicatesResponseSchema = z.object({ duplicates: z.array(CustomerSchema) });

/** What the register needs before taking store credit or points as payment. */
export const CustomerBalancesSchema = z.object({
  customerId: id,
  pointsBalance: z.int(),
  storeCreditCents: cents,
  loyalty: LoyaltySettingsSchema,
});
export type CustomerBalances = z.infer<typeof CustomerBalancesSchema>;

// ---------- Ledgers ----------

export const POINTS_REASONS = ['earned', 'reversed', 'redeemed', 'refunded', 'adjusted', 'merged', 'imported'] as const;
export type PointsReason = (typeof POINTS_REASONS)[number];
export const STORE_CREDIT_REASONS = ['issued', 'spent', 'adjusted', 'merged', 'imported'] as const;
export type StoreCreditReason = (typeof STORE_CREDIT_REASONS)[number];

const ledgerBase = {
  id: z.string().min(1).max(64),
  customerId: id,
  note: z.string().nullable(),
  saleId: z.string().nullable(),
  receiptNumber: z.string().nullable(),
  staffUserId: z.string().nullable(),
  staffName: z.string().nullable(),
  createdAt: isoDate,
};

export const PointsLedgerEntrySchema = z.object({
  ...ledgerBase,
  /** Signed: + added, - taken away. */
  points: z.int(),
  balanceAfter: z.int(),
  reason: z.enum(POINTS_REASONS),
});
export type PointsLedgerEntry = z.infer<typeof PointsLedgerEntrySchema>;

export const StoreCreditLedgerEntrySchema = z.object({
  ...ledgerBase,
  /** Signed: + credit added, - credit used. */
  amountCents: cents,
  balanceAfterCents: cents,
  reason: z.enum(STORE_CREDIT_REASONS),
});
export type StoreCreditLedgerEntry = z.infer<typeof StoreCreditLedgerEntrySchema>;

const reasonText = z.string().trim().min(3, 'Please give a reason').max(500);

/** Manager: add (+) or remove (-) points. */
export const PointsAdjustmentSchema = z.object({
  points: z
    .int()
    .min(-10_000_000)
    .max(10_000_000)
    .refine((v) => v !== 0, 'Enter a number of points other than 0'),
  reason: reasonText,
});
export type PointsAdjustment = z.infer<typeof PointsAdjustmentSchema>;

/** Manager: add (+) or remove (-) store credit, up to $100,000 at a time. */
export const StoreCreditAdjustmentSchema = z.object({
  amountCents: cents.refine((v) => v !== 0 && Math.abs(v) <= 10_000_000, 'Enter an amount other than $0 (up to $100,000)'),
  reason: reasonText,
});
export type StoreCreditAdjustment = z.infer<typeof StoreCreditAdjustmentSchema>;

/** Admin: fold `mergeId` into `keepId` (balances, history and stats move; `mergeId` is retired). */
export const CustomerMergeSchema = z
  .object({ keepId: id, mergeId: id })
  .refine((v) => v.keepId !== v.mergeId, 'Choose two different customers');
export type CustomerMerge = z.infer<typeof CustomerMergeSchema>;

// ---------- Loyalty math (shared so the register and the API always agree) ----------

function assertCount(n: number, label: string) {
  if (!Number.isSafeInteger(n)) throw new RangeError(`${label} must be an integer, got ${n}`);
}

/** floor(a * b / c) for non-negative integers, exact. */
function floorMulDiv(a: number, b: number, c: number): number {
  return Number((BigInt(a) * BigInt(b)) / BigInt(c));
}

/** ceil(a * b / c) for non-negative integers, exact. */
function ceilMulDiv(a: number, b: number, c: number): number {
  const p = BigInt(a) * BigInt(b);
  const d = BigInt(c);
  return Number((p + d - 1n) / d);
}

/** Points earned on `eligibleCents` of spend (whole points, rounded down). */
export function pointsEarnedFor(eligibleCents: Cents, s: LoyaltySettings): number {
  assertCount(eligibleCents, 'eligible spend');
  if (!s.enabled || s.pointsPerDollar <= 0 || eligibleCents <= 0) return 0;
  return floorMulDiv(eligibleCents, s.pointsPerDollar, 100);
}

/** What `points` are worth in cents (rounded down). */
export function pointsValueCents(points: number, s: LoyaltySettings): Cents {
  assertCount(points, 'points');
  if (points <= 0) return 0;
  return floorMulDiv(points, s.redeemValueCents, s.redeemPoints);
}

/** Points needed to pay `valueCents` (rounded up, so points never buy more than they're worth). */
export function pointsForValue(valueCents: Cents, s: LoyaltySettings): number {
  assertCount(valueCents, 'value');
  if (valueCents <= 0) return 0;
  return ceilMulDiv(valueCents, s.redeemPoints, s.redeemValueCents);
}

/**
 * The most a customer with `balance` points can pay toward `dueCents` right now.
 * Zero when loyalty is off or the balance is under the redemption minimum.
 */
export function maxRedemption(balance: number, dueCents: Cents, s: LoyaltySettings): { points: number; valueCents: Cents } {
  assertCount(balance, 'balance');
  assertCount(dueCents, 'amount due');
  const none = { points: 0, valueCents: 0 };
  if (!s.enabled || dueCents <= 0 || balance <= 0 || balance < s.minRedeemPoints) return none;
  const valueAll = pointsValueCents(balance, s);
  if (valueAll <= 0) return none;
  if (valueAll <= dueCents) return { points: pointsForValue(valueAll, s), valueCents: valueAll };
  return { points: pointsForValue(dueCents, s), valueCents: dueCents };
}

type LoyaltySale = Pick<SaleRecord, 'kind' | 'lines' | 'tenders'>;

/** Is this line an item coming back from the customer? (Old-style return records don't set `returned`.) */
export function isReturnedLine(sale: Pick<SaleRecord, 'kind'>, line: SaleRecord['lines'][number]): boolean {
  return line.returned || sale.kind === 'return';
}

/**
 * Is this line an item for points (and can its return take points back)? Items only: not a gift card
 * (money, not an item), not a layaway / special order deposit (held for the customer; the items earn
 * at pickup), and not the website's shipping or a fee line (QC Q171: charges, not items. The
 * website's "You'll earn" line counts the items only, as the points discount does, so the POS keeps
 * that promise, and a return takes back exactly what the items earned). A returned line is counted by
 * this, never by its own `salePriced` flag: what it takes back follows what its sale earned.
 */
export function isPointsItem(line: Pick<SaleRecord['lines'][number], 'giftCardCode' | 'variantId'>): boolean {
  return !line.giftCardCode && line.variantId !== ORDER_PAYMENT_VARIANT_ID && !isWebChargeLine(line);
}

/**
 * Can this sold line earn points? An item (`isPointsItem`) not sold at a sale price (UN-147, the
 * owner's D126: `salePriced`, which `salePricedForPoints` decides from the promotions). A discount
 * still earns on the net after it: the cashier's line or order discount, a coupon, a whole-sale deal,
 * a promotion for tagged customers, a price lowered at the register.
 */
export function earnsPoints(line: Pick<SaleRecord['lines'][number], 'giftCardCode' | 'variantId' | 'salePriced'>): boolean {
  return isPointsItem(line) && line.salePriced !== true;
}

/** What `salePricedForPoints` needs to know of a promotion (the caller's own record of it). */
export type PromotionForPoints = Pick<Promotion, 'kind' | 'trigger' | 'customerTags'>;

/**
 * UN-147 (the owner's D126): `sale` with each sold line's `salePriced` decided by the promotion that
 * applied to it (its `promotionId`; where a promotion and the cashier's discount competed, the one
 * that applied: promotions.ts `putsItemsOnSale`), to work out the points it earns. `promotionOf(id)` is
 * the caller's own record of a promotion: the server's (never a register's flag), or a register's own
 * list for its receipt. A promotion it has no record of (undefined or null) is taken as a discount, so
 * the line still earns: the server never deletes a promotion, so only a faulty or altered register
 * names one it doesn't have (its promotion check lists that line for the owner), and such a line earns
 * what a cashier's discount of the same size would. A line's own flag counts only with
 * `keepOwnFlags` (the website's: it may mark an item WooCommerce sold at its own sale price). A
 * returned line's flag is dropped: what a return takes back follows the lines its sale earned on.
 */
export function salePricedForPoints<T extends Pick<SaleRecord, 'kind' | 'lines'>>(
  sale: T,
  promotionOf: (id: string) => PromotionForPoints | null | undefined,
  opts: { keepOwnFlags?: boolean } = {},
): T {
  const lines = sale.lines.map((l) => {
    const { salePriced: own, ...line } = l;
    if (isReturnedLine(sale, l)) return line;
    const p = l.promotionId ? promotionOf(l.promotionId) : null;
    return (opts.keepOwnFlags === true && own === true) || (!!p && putsItemsOnSale(p)) ? { ...line, salePriced: true } : line;
  });
  return { ...sale, lines: lines as T['lines'] };
}

/**
 * Store rule (2026-11-30): points can't pay a layaway or special order deposit (or a payment toward
 * one); they can be used when the order is picked up. The register doesn't offer the Points
 * payment while the sale holds a deposit line and shows this; the API flags (never refuses) a
 * synced one, see pointsPaidTowardOrderCents.
 */
export const POINTS_NOT_FOR_ORDER_PAYMENTS = 'Points can be used when the order is picked up.';

/** Does this sale (or cart) pay toward a layaway or special order (a deposit or payment line)? */
export function paysTowardOrder(lines: readonly { variantId: string }[]): boolean {
  return lines.some((l) => l.variantId === ORDER_PAYMENT_VARIANT_ID);
}

/**
 * Cents paid with points on a transaction that pays toward an order (0 = the rule held). Points given
 * back (a negative points payment, e.g. a deposit refunded as points) aren't paying with points.
 */
export function pointsPaidTowardOrderCents(sale: Pick<SaleRecord, 'lines' | 'tenders'>): Cents {
  if (!paysTowardOrder(sale.lines)) return 0;
  return sale.tenders.filter((t) => t.type === 'points' && t.amountCents > 0).reduce((a, t) => a + t.amountCents, 0);
}

/** Net of the lines sold on this transaction that earn points (no gift cards, deposits, shipping, fees or sale-priced items). */
export function soldNetCents(sale: Pick<SaleRecord, 'kind' | 'lines'>): Cents {
  return sale.lines.filter((l) => !isReturnedLine(sale, l) && earnsPoints(l)).reduce((a, l) => a + l.netCents, 0);
}

/** Spend that earns points: sold net (no gift cards or deposits, before tax) minus what was paid with points. */
export function loyaltyEligibleCents(sale: LoyaltySale): Cents {
  const paidWithPoints = sale.tenders.filter((t) => t.type === 'points' && t.amountCents > 0).reduce((a, t) => a + t.amountCents, 0);
  return Math.max(0, soldNetCents(sale) - paidWithPoints);
}

/**
 * Net of the items returned on this transaction, per original sale (gift cards, deposits, shipping
 * and fees excluded: they never earned; `isPointsItem`). A sale-priced item is counted here: which
 * lines take points back is decided per original by the lines it earned on (the API's earned row),
 * never by a returned line's own flag. `fallbackOriginalId` is the record's own originalSaleId
 * (old-style returns).
 */
export function returnedNetByOriginal(sale: LoyaltySale & Pick<SaleRecord, 'originalSaleId'>): Map<string, Cents> {
  const out = new Map<string, Cents>();
  for (const l of sale.lines) {
    if (!isReturnedLine(sale, l) || !isPointsItem(l)) continue;
    const orig = l.originalSaleId ?? sale.originalSaleId;
    if (!orig) continue;
    out.set(orig, (out.get(orig) ?? 0) + l.netCents);
  }
  return out;
}

/**
 * Points to take back for a return, computed cumulatively so several partial returns add up
 * to exactly what the original sale earned:
 * round(earned x after / soldNet) - round(earned x before / soldNet).
 */
export function pointsToReverse(input: {
  /** Points the original sale earned. */
  earned: number;
  /** soldNetCents() of the original sale. */
  originalSoldNetCents: Cents;
  /** Net already returned from that sale before this transaction. */
  returnedBeforeCents: Cents;
  /** Net returned from that sale on this transaction. */
  returnedNowCents: Cents;
}): number {
  const { earned, originalSoldNetCents: n } = input;
  if (earned <= 0 || n <= 0 || input.returnedNowCents <= 0) return 0;
  const before = Math.min(Math.max(0, input.returnedBeforeCents), n);
  const after = Math.min(before + input.returnedNowCents, n);
  return mulDivRound(earned, after, n) - mulDivRound(earned, before, n);
}
