import { z } from 'zod';
import { PinChangeSchema } from './pins.js';
import { ProductWebsiteFieldsSchema } from './website-catalog.js';
import { ROLES } from './roles.js';
import { TENDER_TYPES } from './tender.js';
import { ReceiptTemplateSchema } from './receipt.js';
import { PromotionSchema } from './promotions.js';
import { StoreDetailsSchema } from './store-details.js';
import { SaleTaxExemptionSchema } from './tax-exempt.js';
import { ShipToSchema } from './nexus.js';
import { SaleCustomerClaimSchema } from './customer-claim.js';

/**
 * API contract between the register (pos), the cloud API (api), and the back office.
 * Both sides validate with these schemas, so a field added on one side has to be
 * added here first.
 */

const cents = z.int().refine(Number.isSafeInteger, 'must be a safe integer');
const nonNegCents = cents.refine((v) => v >= 0, 'must not be negative');
const id = z.string().min(1).max(64);
const isoDate = z.iso.datetime({ offset: true });

// ---------- Roles and auth ----------

export { ROLES, ROLE_RANK, roleAtLeast, type Role } from './roles.js';
export const RoleSchema = z.enum(ROLES);

export const PasswordLoginSchema = z.object({
  email: z.email(),
  password: z.string().min(1).max(200),
});
export type PasswordLogin = z.infer<typeof PasswordLoginSchema>;

export const PinLoginSchema = z.object({
  pin: z.string().regex(/^\d{4,8}$/, 'PIN must be 4-8 digits'),
});
export type PinLogin = z.infer<typeof PinLoginSchema>;

export const StaffUserSchema = z.object({
  id,
  name: z.string().min(1).max(100),
  email: z.email().nullable(),
  role: RoleSchema,
  active: z.boolean(),
});
export type StaffUser = z.infer<typeof StaffUserSchema>;

export const LoginResponseSchema = z.object({
  token: z.string(),
  expiresAt: isoDate,
  user: StaffUserSchema,
});
export type LoginResponse = z.infer<typeof LoginResponseSchema>;

// ---------- Catalog ----------

export const TaxClassSchema = z.object({
  id,
  name: z.string().min(1).max(100),
});
export type TaxClass = z.infer<typeof TaxClassSchema>;

export const TaxRateSchema = z.object({
  id,
  name: z.string().min(1).max(100),
  ratePpm: z.int().min(0).max(1_000_000),
  taxClassIds: z.array(id),
  active: z.boolean(),
});
export type TaxRateRecord = z.infer<typeof TaxRateSchema>;

export const ProductSchema = z.object({
  id,
  name: z.string().min(1).max(200),
  description: z.string().max(5000).nullable(),
  categoryId: id.nullable(),
  vendorId: id.nullable(),
  taxClassId: id.nullable(),
  active: z.boolean(),
  updatedAt: isoDate,
  /**
   * Optional so registers and APIs built before these existed keep working: a missing value
   * means null / false. See inventory.ts for brands.
   */
  brandId: id.nullable().optional(),
  /** Final sale: the item can't be returned or exchanged (Erply `nonRefundable`, the clearance items). */
  finalSale: z.boolean().optional(),
  /** Earns no loyalty points (Erply `rewardPointsNotAllowed`). */
  noPoints: z.boolean().optional(),
  /**
   * The store doesn't take it back (food, for one): a return needs a manager, as final sale does, but unlike
   * final sale it earns points. See return-policy.ts.
   */
  noReturns: z.boolean().optional(),
  /**
   * The cashier enters the price at the sale (alterations, gift wrap, Erply's "MISC ITEM" and
   * `cashierMustEnterPrice` items). See open-price.ts.
   */
  openPrice: z.boolean().optional(),
  /** The most a cashier may enter for an open-price item (null = no limit). */
  maxPriceCents: nonNegCents.nullable().optional(),
  /**
   * No discounts (Erply `nonDiscountable`): the register refuses a manual discount on it, and an order
   * discount and discount promotions (percent off, amount off, buy N get M, spend X get Y) skip it; a
   * set price (a sale-price promotion, e.g. an Erply price list such as Clearance) still applies, as in
   * Erply. The API flags a synced sale that discounts it anyway (kept, on Needs attention).
   */
  noDiscounts: z.boolean().optional(),
  /**
   * Doesn't track stock (services and fees: alterations, gift wrap, misc items; Erply
   * `nonStockProduct`): selling or returning it never moves stock, and it stays off stock lists,
   * low stock, counts and stock value. Open-price items default to it.
   */
  nonStock: z.boolean().optional(),
  /**
   * On the website, shipping weight and packed size (contract K3, website-catalog.ts): onWebsite,
   * weightGrams (whole grams), lengthMm / widthMm / heightMm (whole millimetres); null = not
   * entered, missing = an API from before K3.
   */
  ...ProductWebsiteFieldsSchema.shape,
});
export type Product = z.infer<typeof ProductSchema>;

/** The sellable unit: one size/color of a product. Has its own SKU, barcode, and price. */
export const VariantSchema = z.object({
  id,
  productId: id,
  sku: z.string().min(1).max(64),
  barcode: z.string().max(64).nullable(),
  /** e.g. { size: 'M', color: 'Blue' } */
  options: z.record(z.string(), z.string()),
  priceCents: nonNegCents,
  costCents: nonNegCents.nullable(),
  active: z.boolean(),
  updatedAt: isoDate,
});
export type Variant = z.infer<typeof VariantSchema>;

export const CatalogChangesSchema = z.object({
  /** Pass back as `since` on the next pull. */
  cursor: z.string(),
  products: z.array(ProductSchema),
  variants: z.array(VariantSchema),
  taxClasses: z.array(TaxClassSchema),
  taxRates: z.array(TaxRateSchema),
  /**
   * Staff who may log in at the register (PIN hashes are only sent to registers). `pinChange`: the
   * person must choose their own PIN at their next sign-in (pins.ts); missing when it is their own.
   */
  staff: z.array(StaffUserSchema.extend({ pinHash: z.string().nullable(), pinChange: PinChangeSchema })),
  /** The store's receipt design, when it changed since the cursor (null = use the built-in default). */
  receiptTemplate: ReceiptTemplateSchema.nullable().optional(),
  /**
   * Other receipt designs that changed since the cursor, by kind ('giftCard', 'order'; see
   * receipt-documents.ts). null = use the built-in design. Deliberately loose here: the register
   * checks each one on its own (readDocumentTemplate) and ignores kinds it does not know, so a
   * newer design can never stop the catalog.
   */
  receiptDocuments: z.record(z.string(), z.unknown()).optional(),
  /** Promotions changed since the cursor, including switched-off ones (registers keep them all). */
  promotions: z.array(PromotionSchema).default([]),
  /**
   * The store's details (name, address, phone, return policy) when they changed since the cursor;
   * absent = unchanged. Registers print this header, falling back to their own settings
   * (store-details.ts `storeInfoFromDetails`).
   */
  store: StoreDetailsSchema.nullable().optional(),
  /**
   * Store-wide settings registers follow (the back office's app settings), when they changed since
   * the cursor (a full pull sends them all); absent = unchanged. Loose here on purpose: read it with
   * `catalogSettings`, which keeps the keys this register knows and drops anything odd, so a newer
   * setting can never stop the catalog. A register keeps its own value as the fallback.
   */
  settings: z.record(z.string(), z.unknown()).optional(),
  /**
   * The category tree (G-21, category-scope.ts), to a client that asks for CATEGORY_TREE_FEATURE,
   * when it changed since the tree the client said it has (`categoryTreeTag`) or on a first pull;
   * absent = unchanged. Loose here on purpose: read it with `catalogCategoryTree`, so a bad tree can
   * never stop the catalog.
   */
  categoryTree: z.unknown().optional(),
});
export type CatalogChanges = z.infer<typeof CatalogChangesSchema>;

/**
 * X-50 (owner D85, 2026-12-14): everyone signs in as themselves. A store's registers sign the cashier
 * out after every sale and after a few minutes nobody touches them; an admin sets both in the back
 * office (api app settings signOutAfterSale and signOutIdleMinutes) and a register only follows them.
 * A register uses these until its first catalog pull brings the store's own.
 */
export const SIGN_OUT_DEFAULTS = { afterSale: 1, idleMinutes: 2 } as const;
/** The idle minutes an admin can choose (X-50): at least 1, at most 15. */
export const SIGN_OUT_IDLE_MINUTES = { min: 1, max: 15 } as const;

/** The store-wide settings a register understands (see CatalogChanges.settings). */
export const CatalogSettingsSchema = z.object({
  /** Days a receipt can be returned within; 0 = no limit. */
  returnWindowDays: z.int().min(0).max(999),
  /** What the register does with a return the policy excludes (return-policy.ts): 0 = a manager can approve it (the default), 1 = it refuses. */
  excludedReturns: z.int().min(0).max(1),
  /** 1 = a payment or pickup on a layaway past its pay-by date needs a manager (the default); 0 = it doesn't. */
  overdueLayawayApproval: z.int().min(0).max(1),
  /** 1 = a layaway made with a smaller first deposit or a later pay-by date than the store's terms needs a manager (the default); 0 = it doesn't. */
  layawayTermsApproval: z.int().min(0).max(1),
  /** PAY-11 (cash-rounding.ts): 0 = cash is exact (the default), 5 = cash rounds to the nearest 5¢. */
  cashRoundingCents: z.literal([0, 5]),
  /** 1 = the register records who sold each sale ("Sold by", SELL-21); 0 = off (the default). */
  recordSoldBy: z.int().min(0).max(1),
  /** X-50: 1 = the register signs the cashier out after every sale (the default, SIGN_OUT_DEFAULTS); 0 = off. */
  signOutAfterSale: z.int().min(0).max(1),
  /** X-50: the register signs out after this many minutes nobody touches it (SIGN_OUT_IDLE_MINUTES; 2 to start with). */
  signOutIdleMinutes: z.int().min(SIGN_OUT_IDLE_MINUTES.min).max(SIGN_OUT_IDLE_MINUTES.max),
});
export type CatalogSettings = Partial<z.infer<typeof CatalogSettingsSchema>>;

/** The known, valid store-wide settings in a catalog pull (each key on its own; anything odd is left out). */
export function catalogSettings(raw: unknown): CatalogSettings {
  if (!raw || typeof raw !== 'object') return {};
  const out: CatalogSettings = {};
  const shape = CatalogSettingsSchema.shape;
  for (const key of Object.keys(shape) as (keyof typeof shape)[]) {
    const v = shape[key].safeParse((raw as Record<string, unknown>)[key]);
    if (v.success) (out as Record<string, unknown>)[key] = v.data;
  }
  return out;
}

// ---------- Sales (register -> API) ----------

export const SaleLineSchema = z.object({
  lineId: id,
  variantId: id,
  /** Copied at sale time so history survives product edits. */
  sku: z.string().max(64),
  description: z.string().max(300),
  quantity: z.int().min(1),
  unitPriceCents: nonNegCents,
  taxClassId: id.nullable(),
  grossCents: nonNegCents,
  lineDiscountCents: nonNegCents,
  cartDiscountCents: nonNegCents,
  netCents: nonNegCents,
  taxCents: nonNegCents,
  totalCents: nonNegCents,
  /** For return lines: the sale line being returned. */
  originalLineId: id.nullable().default(null),
  /**
   * Exchange support (sale and return in one transaction): true when this line is an item
   * coming BACK from the customer. Amounts stay positive; the line reduces the total.
   */
  returned: z.boolean().default(false),
  /** For returned lines: the sale the item was originally bought on (one exchange can return items from several receipts). */
  originalSaleId: z.uuid().nullable().default(null),
  /** Set when this line sells or reloads a gift card (the card's code). */
  giftCardCode: z.string().max(64).nullable().default(null),
  /** Catalog price before a price override (null = not overridden), for receipts and reports. */
  originalUnitPriceCents: nonNegCents.nullable().default(null),
  /** Layaway / special order this line belongs to, when applicable. */
  orderId: id.nullable().default(null),
  /**
   * G-06: which of that order's items this line hands over (OrderItem `lineId`). Two items typed in by hand at one price
   * are told apart only by it. Left out by older registers.
   */
  orderItemId: id.nullable().optional(),
  /**
   * G-06 (owner D56): true on an order's items when what is not picked up stays on the order, which stays open for it.
   * Left out (an older register, or the cashier ended the order): the pickup closes the order, and what is left of its
   * deposit goes back.
   */
  orderRestStays: z.boolean().optional(),
  /**
   * The line's tax by rate (sums to taxCents), for every rate that applied to it. Registers
   * write it (from priceCart) so a later return refunds each rate exactly; records without it
   * are handled by returns.ts `lineTaxBreakdown`.
   */
  taxBreakdown: z.array(z.object({ taxRateId: id, taxCents: nonNegCents })).max(20).default([]),
  /** Returned lines: why the item came back (one of the register's return reasons). */
  returnReason: z.string().max(60).nullable().default(null),
  /** The promotion that set this line's discount (null = none, or a manual discount). See promotions.ts. */
  promotionId: id.nullable().default(null),
  /**
   * On a line that took a promotion: what the cashier's discounts on it would have saved (its own
   * discount plus its share of the order discount, as the register weighed them against the
   * promotion, `manualDiscountCents`). The server counts a spend $X threshold after them (QC Q60).
   * Optional: older registers leave it out.
   */
  replacedDiscountCents: nonNegCents.optional(),
  /** What the line discount is called on the receipt, e.g. the promotion's name (null = "Discount"). */
  discountLabel: z.string().max(60).nullable().default(null),
  /**
   * Why the cashier gave this line its own discount (SELL-05): the reason chip as shown
   * ("Damaged", "Price match", "Staff", "Loyalty") or the text typed for "Other". Only on sold lines
   * with a manual line discount (lineDiscountCents > 0, promotionId null); missing = no reason.
   */
  discountReason: z.string().trim().max(60).nullable().optional(),
  /** Sold lines with a price override (unitPriceCents below/above originalUnitPriceCents): the cashier's reason. */
  priceReason: z.string().trim().max(60).nullable().optional(),
  /** The cashier entered this line's price (an open-price item; see open-price.ts). */
  priceEntered: z.boolean().optional(),
  /**
   * Returned lines: the item came back damaged and doesn't go back on the shelf (the API writes it
   * off as "Damaged (return)"). Missing or false = back to stock, as registers did before.
   */
  damaged: z.boolean().optional(),
  /**
   * Sold lines: whether the item was final sale when it was sold (its product's mark, or a clearance price,
   * promotions.ts `finalSale`), whatever the product is marked later. Missing = the register didn't say (older
   * registers, the website before this): read the product's mark as it is now. return-policy.ts `soldAsFinalSale`.
   */
  finalSale: z.boolean().optional(),
  /** The sales tax holiday that took this line's tax off (tax-holiday.ts); missing = none. */
  taxHolidayId: id.nullable().optional(),
  /**
   * The line's share of the points discount (M-22, contract K1, points-discount.ts): loyalty points
   * the customer used come off the items before tax, like a discount. net = gross - line discount -
   * cart discount - this. Missing = 0 (records before M-22, gift cards, deposits). Returned lines
   * carry the share of the units coming back; those points go back to the customer.
   */
  pointsDiscountCents: nonNegCents.optional(),
});
export type SaleLine = z.infer<typeof SaleLineSchema>;

export const SaleTaxSchema = z.object({
  taxRateId: id,
  name: z.string().max(100),
  ratePpm: z.int().min(0).max(1_000_000),
  /** >= 0 on sales and returns; a signed net (sold minus returned) on exchanges. */
  taxableCents: cents,
  taxCents: cents,
});

export const SaleTenderSchema = z.object({
  id,
  type: z.enum(TENDER_TYPES),
  /** Positive for a sale, negative for a refund. Excludes cash change. */
  amountCents: cents,
  /** Card tenders only. Never card numbers. */
  providerId: z.string().max(40).nullable().default(null),
  processorRef: z.string().max(100).nullable().default(null),
  authCode: z.string().max(20).nullable().default(null),
  cardBrand: z.string().max(30).nullable().default(null),
  last4: z.string().regex(/^\d{4}$/).nullable().default(null),
  /** Gift card / store credit account, when applicable. */
  accountId: id.nullable().default(null),
  /**
   * Card refunds by reference: the processorRef of the original card payment this refund
   * goes back to, so refunds can never exceed what was charged on that card.
   */
  originalProcessorRef: z.string().max(100).nullable().default(null),
  /** Gift card / store credit: the balance left on the account after this tender, for the receipt ("Balance left $15.00"). */
  // Optional (no default) so existing code that builds tenders needs no change.
  balanceAfterCents: z.int().min(0).nullable().optional(),
  /** Checks: the check number (printed on the receipt as "Check #1234"). Optional, like balanceAfterCents. */
  reference: z.string().trim().max(40).nullable().optional(),
  /**
   * A refund onto the gift card that paid for the items coming back (E-14): the payment it goes
   * back to, by its receipt's sale id and the payment's id, instead of the card's number. A store
   * register sees only the last 4 of a gift card on a receipt it looks up (`accountId` then holds
   * that masked number, for the receipt); the API finds the card on that payment and refuses the
   * refund if it can't. Optional, like balanceAfterCents.
   */
  originalTender: z.object({ saleId: id, tenderId: id }).nullable().optional(),
});
export type SaleTender = z.infer<typeof SaleTenderSchema>;

/** See exchange.ts for what each kind holds and how its totals are signed. */
export const SALE_KINDS = ['sale', 'return', 'exchange'] as const;
export type SaleKind = (typeof SALE_KINDS)[number];

export const SaleRecordSchema = z.object({
  /** UUID made by the register. Doubles as the idempotency key for sync. */
  id: z.uuid(),
  /** 'sale' (items out), 'return' (items back), 'exchange' (both in one transaction). */
  kind: z.enum(SALE_KINDS),
  registerId: id,
  receiptNumber: z.string().min(1).max(40),
  staffUserId: id,
  /**
   * Who sold it, when the store records it (SELL-21, store setting recordSoldBy): a staff user id,
   * picked at the register (it defaults to the cashier). Missing = the cashier (staffUserId). The
   * "Sales by staff" report credits sold items to it and nets returns back to the original seller.
   */
  soldBy: id.nullable().optional(),
  /**
   * X-50 (owner D85): who started this sale, when someone else finished it. The register signed them
   * out while it was open (after idle minutes, or Lock register) and the next person to sign in carried
   * on with it. Missing = the cashier (staffUserId) started it too.
   */
  startedBy: id.nullable().optional(),
  customerId: id.nullable().default(null),
  originalSaleId: z.uuid().nullable().default(null),
  completedAt: isoDate,
  lines: z.array(SaleLineSchema).min(1),
  taxes: z.array(SaleTaxSchema),
  /**
   * Sale: all >= 0. Return: all >= 0 (the total is the amount refunded; tenders are negative).
   * Exchange: SIGNED nets, sold minus returned (total > 0 = customer pays, < 0 = refund).
   * `verifySaleRecord` enforces these rules; `signedTotalCents()` gives the money moved.
   */
  subtotalCents: cents,
  discountTotalCents: cents,
  taxTotalCents: cents,
  totalCents: cents,
  /** Sum to the signed total. Empty only when nothing is owed either way (e.g. an even swap). */
  tenders: z.array(SaleTenderSchema),
  changeDueCents: nonNegCents,
  note: z.string().max(1000).nullable().default(null),
  /**
   * The cashier ticked "Print on receipt" for the note (SELL-09): it prints through the receipt's
   * {{note}} placeholder. Missing or false = a note for staff only (receipts, back office).
   */
  noteOnReceipt: z.boolean().optional(),
  /** Why the order discount was given (SELL-05), like SaleLine.discountReason; it covers every line's cartDiscountCents. */
  cartDiscountReason: z.string().trim().max(60).nullable().optional(),
  /**
   * Single-use coupon codes (PRO-07, coupons.ts) this sale used, normalized (8 characters, no dash).
   * Each added its promotion; the API marks them used. Optional: older records have none.
   */
  couponCodes: z.array(z.string().max(16)).max(5).optional(),
  /** The register day/shift (cash office) this transaction belongs to. */
  shiftId: id.nullable().default(null),
  /**
   * Loyalty points the customer redeemed on this transaction: pointsDiscount.points when points were
   * used as a discount (it must match), or the points of an older record's points tender.
   */
  pointsRedeemed: z.int().min(0).default(0),
  /**
   * Points used as a discount (M-22, contract K1, points-discount.ts): how many points, and the cents
   * they took off, spread over the sold items' pointsDiscountCents before tax. Missing or null = none.
   * Records before M-22 (and imported sales) paid with a 'points' tender instead; those stay readable.
   */
  pointsDiscount: z.object({ points: z.int().min(1), cents: z.int().min(1).refine(Number.isSafeInteger, 'must be a safe integer') }).nullable().optional(),
  /**
   * Manager approvals the API needs to see on the record itself, e.g. `refund_tender_change`
   * when a refund goes to a different kind of tender than the items were paid with.
   */
  approvals: z
    .array(
      z.object({
        action: z.string().max(40),
        approvedBy: id,
        reason: z.string().max(300).nullable().default(null),
        /**
         * The server's proof (approvals.ts) of this manager's approval for this sale and action
         * (E-23: from their tap on their phone). Missing when only the register checked a PIN.
         */
        proof: z.string().min(1).max(200).optional(),
      }),
    )
    .max(20)
    .default([]),
  /**
   * Tax-exempt sale: the certificate it was rung up with (tax-exempt.ts). Items sold carry no tax.
   * Optional (no default) so code that builds records needs no change.
   */
  taxExemption: SaleTaxExemptionSchema.nullable().optional(),
  /** Web orders: where the order was shipped, state and ZIP only (nexus.ts, the sales-by-state report). */
  shipTo: ShipToSchema.nullable().optional(),
  /**
   * R-14 (owner D92): a sale rung up while the register couldn't reach the server, with the customer's
   * phone number or loyalty card instead of a customer (customerId null; customer-claim.ts). The server
   * matches it when the sale arrives and keeps it out of the stored sale. Optional (no default), so code
   * that builds records needs no change. A claim that can't be read is dropped (null) rather than
   * refusing the sale: a sale the server can't read can't be booked or re-processed, so it would be
   * stuck for good over a customer it could be given later.
   */
  customerClaim: SaleCustomerClaimSchema.nullable().optional().catch(null),
});
export type SaleRecord = z.infer<typeof SaleRecordSchema>;
export type SaleApproval = SaleRecord['approvals'][number];

export const SyncSalesRequestSchema = z.object({
  sales: z.array(SaleRecordSchema).min(1).max(200),
});
export type SyncSalesRequest = z.infer<typeof SyncSalesRequestSchema>;

export const SyncSalesResponseSchema = z.object({
  results: z.array(
    z.object({
      id: z.uuid(),
      status: z.enum(['created', 'duplicate', 'rejected']),
      error: z.string().optional(),
      /**
       * UN-77: true when the server kept the sale's customer claim (R-14: a phone number or loyalty card named
       * offline), whether it found the customer, put it on To review, or holds it with a refused sale. Optional: an
       * api from before UN-77 leaves it out, and a register from before UN-77 never reads it (a register's copy of
       * the number goes by the register's own rule).
       */
      customerClaimKept: z.boolean().optional(),
    }),
  ),
});
export type SyncSalesResponse = z.infer<typeof SyncSalesResponseSchema>;

export const ApiErrorSchema = z.object({
  error: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;
