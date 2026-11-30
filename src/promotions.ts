import { z } from 'zod';
import { percentOf } from './money.js';

/**
 * Promotions: automatic discounts the store sets up once in the back office, which every
 * register then applies by itself (offline too). Three kinds cover what the store runs in
 * Erply today (campaigns and price lists, see pos `docs/erply-data-inventory.md` §4):
 *
 *   - percent_off  X% off each matching item          ("25% off Holiday Fragrance")
 *   - amount_off   $X off each matching unit           ("$10 off every jacket")
 *   - sale_price   listed items sell for a set price   ("Clearance", "40% Off Fall Fragrance" price list)
 *
 * Matching items: everything in the store, or the selected products / variants / categories /
 * brands, minus excluded products / variants. Dates are store-local calendar days (inclusive).
 *
 * Trigger: 'automatic' promotions apply on their own during their dates; 'cashier' promotions
 * apply only when the cashier adds them to the sale (Erply's POS-triggered "coupons"), by
 * picking them or typing their optional code. Either can be limited to customers with a tag
 * (`customerTags`, CUS-06/07: "Staff 20 %", "VIP 10 %"): it applies only when the sale's customer
 * carries one of them.
 *
 * NEVER STACKS (owner decision 2026-11-29): each item gets at most ONE promotion, the one that
 * saves the customer the most, and an item with a promotion gets no order discount. Manual
 * discounts (a line discount and its share of an order discount) stack with each other but not
 * with a promotion: on a line that has both, whichever saves the customer MORE applies (QC Q33);
 * on a tie the cashier's own discount stays. The caller passes what the manual discounts save
 * (`manualDiscountCents`).
 *
 * Money is integer cents. A promotion's discount on a line is computed here once and applied
 * as a fixed line discount, so every register, the API's checks and the receipts agree.
 */

export const PROMOTION_KINDS = ['percent_off', 'amount_off', 'sale_price'] as const;
export type PromotionKind = (typeof PROMOTION_KINDS)[number];
export const PROMOTION_TRIGGERS = ['automatic', 'cashier'] as const;
export type PromotionTrigger = (typeof PROMOTION_TRIGGERS)[number];
export const PROMOTION_SCOPES = ['everything', 'selected'] as const;

export const PROMOTION_KIND_LABELS: Record<PromotionKind, string> = {
  percent_off: 'Percent off',
  amount_off: 'Amount off each item',
  sale_price: 'Sale prices',
};

/** Large enough for the store's clearance list (4,846 products in Erply), small enough to sync. */
export const MAX_PROMOTION_ITEMS = 20_000;

const id = z.string().min(1).max(64);
const ids = (max = MAX_PROMOTION_ITEMS) => z.array(id).max(max).default([]);
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD')
  .refine((s) => {
    const [y, m, d] = s.split('-').map(Number) as [number, number, number];
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }, 'is not a real date');

const PromotionFields = z.object({
  /** Shown to cashiers and printed on receipts next to the saving, e.g. "Holiday 25% off". */
  name: z.string().trim().min(1, 'needs a name').max(60),
  kind: z.enum(PROMOTION_KINDS),
  /** percent_off: 1–10000 basis points (0.01%–100%). */
  percentBasisPoints: z.int().min(1).max(10_000).nullable().default(null),
  /** amount_off: cents off each unit (never more than the item's price). */
  amountCents: z.int().min(1).max(10_000_000).nullable().default(null),
  /** sale_price: what each listed item sells for. Items priced at or below it are unaffected. */
  salePrices: z
    .array(z.object({ variantId: id, priceCents: z.int().min(0).max(100_000_000) }))
    .max(MAX_PROMOTION_ITEMS)
    .default([]),
  trigger: z.enum(PROMOTION_TRIGGERS).default('automatic'),
  /** Cashier promotions only: a code the cashier can type or scan (letters, digits, dashes). */
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9-]{3,32}$/, 'use 3–32 letters, digits or dashes')
    .nullable()
    .default(null),
  /** First and last day it runs (store time, inclusive). null = no limit. */
  startDate: day.nullable().default(null),
  endDate: day.nullable().default(null),
  /** 'everything' = every item in the store; 'selected' = the listed products/variants/categories/brands. */
  appliesTo: z.enum(PROMOTION_SCOPES).default('selected'),
  productIds: ids(),
  variantIds: ids(),
  categoryIds: ids(1000),
  brandIds: ids(1000),
  excludeProductIds: ids(),
  excludeVariantIds: ids(),
  /** Don't apply to items that already have a sale price (from a sale_price promotion running now). */
  skipItemsOnSale: z.boolean().default(false),
  /**
   * Only for customers tagged with one of these (CUS-06/07: "Staff 20 %", "VIP 10 %"); empty = every
   * sale. Matched without regard to case; a sale with no customer never gets it.
   */
  customerTags: z
    .array(z.string().trim().min(1).max(40))
    .max(20)
    .default([])
    // Drop repeats, ignoring case (keeps the first spelling, like a customer's own tags).
    .transform((tags) => tags.filter((t, i) => tags.findIndex((u) => u.toLowerCase() === t.toLowerCase()) === i)),
  /** Switched off promotions never apply, whatever their dates. */
  active: z.boolean().default(true),
});

type PromotionFieldsOut = z.infer<typeof PromotionFields>;

/** Rules a promotion must follow (shared by the input and stored shapes). */
function checkPromotion(p: PromotionFieldsOut, ctx: z.RefinementCtx): void {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  if (p.kind === 'percent_off' && p.percentBasisPoints === null) issue('percentBasisPoints', 'a percent-off promotion needs a percent');
  if (p.kind === 'amount_off' && p.amountCents === null) issue('amountCents', 'an amount-off promotion needs an amount');
  if (p.kind === 'sale_price') {
    if (!p.salePrices.length) issue('salePrices', 'a sale-price promotion needs at least one item and price');
    if (p.appliesTo !== 'selected') issue('appliesTo', 'a sale-price promotion applies to the items it lists');
    const seen = new Set<string>();
    for (const s of p.salePrices) {
      if (seen.has(s.variantId)) issue('salePrices', `item ${s.variantId} is listed twice`);
      seen.add(s.variantId);
    }
  } else if (p.appliesTo === 'selected' && !p.productIds.length && !p.variantIds.length && !p.categoryIds.length && !p.brandIds.length) {
    issue('appliesTo', 'choose the items it applies to, or "everything"');
  }
  if (p.kind !== 'percent_off' && p.percentBasisPoints !== null) issue('percentBasisPoints', 'only percent-off promotions have a percent');
  if (p.kind !== 'amount_off' && p.amountCents !== null) issue('amountCents', 'only amount-off promotions have an amount');
  if (p.kind !== 'sale_price' && p.salePrices.length) issue('salePrices', 'only sale-price promotions list prices');
  if (p.code !== null && p.trigger !== 'cashier') issue('code', 'only cashier promotions have a code');
  if (p.startDate && p.endDate && p.endDate < p.startDate) issue('endDate', 'the last day is before the first day');
}

/** What the back office sends to create or replace a promotion. */
export const PromotionInputSchema = PromotionFields.superRefine(checkPromotion);
export type PromotionInput = z.input<typeof PromotionInputSchema>;

/** A stored promotion, as the API returns it and registers receive it in the catalog pull. */
export const PromotionSchema = PromotionFields.extend({
  id,
  updatedAt: z.iso.datetime({ offset: true }),
}).superRefine(checkPromotion);
export type Promotion = z.infer<typeof PromotionSchema>;

export type PromotionStatus = 'running' | 'scheduled' | 'ended' | 'off';

/** Whether a promotion runs on `today` (YYYY-MM-DD, store time). */
export function promotionRunsOn(p: Pick<Promotion, 'active' | 'startDate' | 'endDate'>, today: string): boolean {
  return p.active && (p.startDate === null || p.startDate <= today) && (p.endDate === null || today <= p.endDate);
}

export function promotionStatus(p: Pick<Promotion, 'active' | 'startDate' | 'endDate'>, today: string): PromotionStatus {
  if (!p.active) return 'off';
  if (p.startDate !== null && today < p.startDate) return 'scheduled';
  if (p.endDate !== null && today > p.endDate) return 'ended';
  return 'running';
}

/** A device's local calendar date (registers are in the store, so this is store time). */
/**
 * The store's time zone. Store days (promotion dates, tax-exemption expiry, timesheet days) follow
 * it whatever time zone the register PC or the server is set to (QC round 3: a PC set to another
 * zone started and stopped promotions at the wrong time). The API's STORE_TIME_ZONE is the same.
 */
export const STORE_TIME_ZONE = 'America/Chicago';

const storeDayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: STORE_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

/** The store's calendar day (YYYY-MM-DD) at an instant (default now), in STORE_TIME_ZONE, never the computer's zone. */
export function localDate(at: Date = new Date(), timeZone: string = STORE_TIME_ZONE): string {
  const f = timeZone === STORE_TIME_ZONE ? storeDayFormat : new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const parts = f.formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** A cart line as the promotion engine sees it. */
export interface PromotionLine {
  lineId: string;
  variantId: string;
  quantity: number;
  unitPriceCents: number;
  productId?: string | null;
  categoryId?: string | null;
  brandId?: string | null;
  /**
   * False for lines that can't take a promotion: a price change on the line, returned items, gift
   * cards, deposits, custom items. The caller decides.
   */
  eligible: boolean;
  /**
   * What discounts given at the register already save on this line (its line discount plus its
   * share of an order discount). A promotion applies only if it saves more. Default 0.
   */
  manualDiscountCents?: number;
}

/** What happened on one line that a promotion could apply to. */
export interface PromotionDecision {
  lineId: string;
  promotionId: string;
  name: string;
  /** What the best promotion would save on this line. */
  promotionCents: number;
  /** What the register's manual discounts save on this line. */
  manualCents: number;
  /** 'promotion' = the promotion applies; 'manual' = the cashier's discounts save at least as much and stay. */
  applied: 'promotion' | 'manual';
}

export interface AppliedPromotion {
  lineId: string;
  promotionId: string;
  /** The promotion's name, printed on the receipt as the line discount's label. */
  name: string;
  discountCents: number;
}

interface PromotionIndex {
  variants: Set<string>;
  products: Set<string>;
  categories: Set<string>;
  brands: Set<string>;
  excludeVariants: Set<string>;
  excludeProducts: Set<string>;
  prices: Map<string, number>;
}

const indexes = new WeakMap<object, PromotionIndex>();
function indexOf(p: Promotion): PromotionIndex {
  let ix = indexes.get(p);
  if (!ix) {
    ix = {
      variants: new Set(p.variantIds),
      products: new Set(p.productIds),
      categories: new Set(p.categoryIds),
      brands: new Set(p.brandIds),
      excludeVariants: new Set(p.excludeVariantIds),
      excludeProducts: new Set(p.excludeProductIds),
      prices: new Map(p.salePrices.map((s) => [s.variantId, s.priceCents])),
    };
    indexes.set(p, ix);
  }
  return ix;
}

/**
 * How much `p` takes off this line (0 if it doesn't apply). Ignores dates and the trigger:
 * callers decide which promotions are in play (see `applyPromotions`).
 */
export function promotionDiscountFor(p: Promotion, line: Omit<PromotionLine, 'eligible' | 'lineId'>): number {
  const ix = indexOf(p);
  if (ix.excludeVariants.has(line.variantId) || (line.productId && ix.excludeProducts.has(line.productId))) return 0;
  const gross = line.unitPriceCents * line.quantity;
  if (!Number.isSafeInteger(gross) || gross <= 0) return 0;
  if (p.kind === 'sale_price') {
    const price = ix.prices.get(line.variantId);
    return price !== undefined && price < line.unitPriceCents ? (line.unitPriceCents - price) * line.quantity : 0;
  }
  const matches =
    p.appliesTo === 'everything' ||
    ix.variants.has(line.variantId) ||
    (!!line.productId && ix.products.has(line.productId)) ||
    (!!line.categoryId && ix.categories.has(line.categoryId)) ||
    (!!line.brandId && ix.brands.has(line.brandId));
  if (!matches) return 0;
  if (p.kind === 'percent_off') return Math.min(percentOf(gross, p.percentBasisPoints ?? 0), gross);
  return Math.min((p.amountCents ?? 0) * line.quantity, gross);
}

/** The promotions in play on `today`: automatic ones running, plus the cashier ones added to this sale. */
export function promotionsInPlay(promotions: readonly Promotion[], today: string, cashierPromotionIds: readonly string[] = [], customerTags: readonly string[] = []): Promotion[] {
  const chosen = new Set(cashierPromotionIds);
  return promotions.filter((p) => promotionRunsOn(p, today) && (p.trigger === 'automatic' || chosen.has(p.id)) && promotionForCustomer(p, customerTags));
}

/**
 * Catalog pull feature (POST /v1/register/catalog, `features`): the client checks a promotion's
 * `customerTags` itself. A client that does not say so (an older register, or a website that
 * cannot tell who the customer is) gets promotions for tagged customers switched off, so a staff
 * discount never applies to everyone.
 */
export const CUSTOMER_TAGS_FEATURE = 'customer_tags';

/** Whether a promotion limited to tagged customers (customerTags) applies to a customer with these tags. */
export function promotionForCustomer(p: Pick<Promotion, 'customerTags'>, customerTags: readonly string[]): boolean {
  const wanted = p.customerTags ?? [];
  if (!wanted.length) return true;
  const have = new Set(customerTags.map((t) => t.trim().toLowerCase()));
  return wanted.some((t) => have.has(t.trim().toLowerCase()));
}

/**
 * For each eligible line a promotion applies to: its best promotion (never more than one; ties
 * go to the promotion whose id sorts first, so every device makes the same choice), compared with
 * what the line's manual discounts save. The promotion applies only if it saves strictly more.
 */
export function decidePromotions(
  lines: readonly PromotionLine[],
  promotions: readonly Promotion[],
  opts: { today: string; cashierPromotionIds?: readonly string[]; customerTags?: readonly string[] },
): PromotionDecision[] {
  const inPlay = promotionsInPlay(promotions, opts.today, opts.cashierPromotionIds, opts.customerTags).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (!inPlay.length) return [];
  const salePromos = inPlay.filter((p) => p.kind === 'sale_price');
  const out: PromotionDecision[] = [];
  for (const line of lines) {
    if (!line.eligible) continue;
    const onSale = salePromos.some((p) => promotionDiscountFor(p, line) > 0);
    let best: { p: Promotion; cents: number } | null = null;
    for (const p of inPlay) {
      if (p.skipItemsOnSale && onSale && p.kind !== 'sale_price') continue;
      const cents = promotionDiscountFor(p, line);
      if (cents > 0 && (!best || cents > best.cents)) best = { p, cents };
    }
    if (!best) continue;
    const manual = Math.max(0, line.manualDiscountCents ?? 0);
    out.push({ lineId: line.lineId, promotionId: best.p.id, name: best.p.name, promotionCents: best.cents, manualCents: manual, applied: best.cents > manual ? 'promotion' : 'manual' });
  }
  return out;
}

/** The promotions that apply (see decidePromotions): one per line at most. */
export function applyPromotions(
  lines: readonly PromotionLine[],
  promotions: readonly Promotion[],
  opts: { today: string; cashierPromotionIds?: readonly string[]; customerTags?: readonly string[] },
): AppliedPromotion[] {
  return decidePromotions(lines, promotions, opts)
    .filter((d) => d.applied === 'promotion')
    .map((d) => ({ lineId: d.lineId, promotionId: d.promotionId, name: d.name, discountCents: d.promotionCents }));
}

/**
 * Puts applied promotions onto cart lines for `priceCart`: each promoted line gets its
 * promotion's saving as a fixed line discount (replacing a smaller manual line discount) and
 * takes no share of an order discount. Lines without a promotion are returned unchanged.
 */
export function withPromotions<L extends { lineId: string }>(
  lines: readonly L[],
  applied: readonly AppliedPromotion[],
): (L & { discount?: { kind: 'amount'; cents: number; reason?: string } | null; excludeFromCartDiscount?: boolean })[] {
  const byLine = new Map(applied.map((a) => [a.lineId, a]));
  return lines.map((l) => {
    const a = byLine.get(l.lineId);
    return a ? { ...l, discount: { kind: 'amount' as const, cents: a.discountCents, reason: a.name }, excludeFromCartDiscount: true } : l;
  });
}
