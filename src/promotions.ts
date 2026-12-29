import { z } from 'zod';
import { allocate, percentOf } from './money.js';
import { categoryCovers } from './category-scope.js';
import { formatDisplayDate, formatDisplayTime } from './display-format.js';

/**
 * Promotions: automatic discounts the store sets up once in the back office, which every
 * register then applies by itself (offline too). Three kinds cover what the store runs in
 * Erply today (campaigns and price lists, see pos `docs/erply-data-inventory.md` §4):
 *
 *   - percent_off  X% off each matching item          ("25% off Holiday Fragrance")
 *   - amount_off   $X off each matching unit           ("$10 off every jacket")
 *   - sale_price   listed items sell for a set price   ("Clearance", "40% Off Fall Fragrance" price list)
 *
 * and two that look at the whole sale (PRO-05 / PRO-06), over the matching items that have no
 * other promotion:
 *
 *   - buy_get      buy N, get M at X% off               ("Buy 2 scarves, get 1 free"): for every
 *                  N + M matching units, the M cheapest of all of them get X% off (100% = free);
 *                  the saving is shared across the matching items in proportion to their price
 *   - spend_get    spend $X, get $Y off                 ("Spend $100, get $10 off"): once what the
 *                  customer pays for the matching items (after the cashier's line and order
 *                  discounts) reaches $X, $Y comes off, shared across them in proportion to their
 *                  price; once per sale
 *
 * A whole-sale saving is shared over the items like an order discount (QC Q49, coordinator
 * 2026-11-30): each item carries its part, so returning some of them refunds exactly what was paid
 * for them, with no claw-back at the return.
 *
 * Matching items: everything in the store, or the selected products / variants / categories /
 * brands, minus excluded products / variants. Dates are store-local calendar days (inclusive).
 *
 * BT-91: the first day can have an hour to start at and the last day an hour to end at (`startTime`, `endTime`, store
 * time). Without them it runs from the first midnight to the last, as before. Whoever prices something passes the
 * moment (a Date) as `today`; a plain day (YYYY-MM-DD) asks "at some time that day?", for checks made afterwards.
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
 * (`manualDiscountCents`). A whole-sale deal (buy N get M, spend X get Y) is weighed the same way as
 * a whole: its saving against the cashier's discounts on all its items together, so it is never
 * kept in part, and a deal and an order discount never share items (owner rule, MASTER §13
 * 2026-11-29: "manual discounts stack; automatic promotions never stack with anything").
 *
 * Money is integer cents. A promotion's discount on a line is computed here once and applied
 * as a fixed line discount, so every register, the API's checks and the receipts agree.
 */

export const PROMOTION_KINDS = ['percent_off', 'amount_off', 'sale_price', 'buy_get', 'spend_get'] as const;
export type PromotionKind = (typeof PROMOTION_KINDS)[number];
export const PROMOTION_TRIGGERS = ['automatic', 'cashier'] as const;
export type PromotionTrigger = (typeof PROMOTION_TRIGGERS)[number];
export const PROMOTION_SCOPES = ['everything', 'selected'] as const;

export const PROMOTION_KIND_LABELS: Record<PromotionKind, string> = {
  percent_off: 'Percent off',
  amount_off: 'Amount off each item',
  sale_price: 'Sale prices',
  buy_get: 'Buy N, get M',
  spend_get: 'Spend $X, get $Y off',
};

/** Kinds worked out over the whole sale rather than item by item (see decidePromotions). */
export const SALE_PROMOTION_KINDS: readonly PromotionKind[] = ['buy_get', 'spend_get'];
export const isSalePromotion = (p: Pick<Promotion, 'kind'>): boolean => p.kind === 'buy_get' || p.kind === 'spend_get';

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

/** An hour of the day, 24 hours: 00:00 to 23:59. */
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a time like 17:00');

const PromotionFields = z.object({
  /** Shown to cashiers and printed on receipts next to the saving, e.g. "Holiday 25% off". */
  name: z.string().trim().min(1, 'needs a name').max(60),
  kind: z.enum(PROMOTION_KINDS),
  /** percent_off: 1–10000 basis points (0.01%–100%). buy_get: what the M units get off (10000 = free). */
  percentBasisPoints: z.int().min(1).max(10_000).nullable().default(null),
  /** amount_off: cents off each unit (never more than the item's price). spend_get: cents off the sale ($Y). */
  amountCents: z.int().min(1).max(10_000_000).nullable().default(null),
  /** buy_get: how many to buy (N) and how many then get the discount (M). Optional: older clients leave them out. */
  buyQuantity: z.int().min(1).max(99).nullable().optional(),
  getQuantity: z.int().min(1).max(99).nullable().optional(),
  /** spend_get: what the customer must pay for the matching items ($X, after the cashier's line and order discounts). */
  thresholdCents: z.int().min(1).max(100_000_000).nullable().optional(),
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
  /**
   * BT-91: the hour it starts on its first day, and ends on its last (HH:MM, 24 hours, store time). It is off from the
   * end time on: "until 9 PM" is over at 9:00. null or absent = from midnight, until midnight. Optional: older clients
   * leave them out (and are sent such a promotion switched off, PROMOTION_HOURS_FEATURE).
   */
  startTime: clockTime.nullable().optional(),
  endTime: clockTime.nullable().optional(),
  /** 'everything' = every item in the store; 'selected' = the listed products/variants/categories/brands. */
  appliesTo: z.enum(PROMOTION_SCOPES).default('selected'),
  productIds: ids(),
  variantIds: ids(),
  categoryIds: ids(1000),
  /**
   * G-21 (category-scope.ts): the categories it names also cover the categories under them, at any
   * depth ("Clothing" covers Dresses filed under it). Absent or false: only items filed directly in a
   * named category, as promotions made before G-21 and Erply's imported rules work. The back office
   * ticks it for new promotions.
   */
  includeSubcategories: z.boolean().optional(),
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
  /**
   * Cashier promotions only (PRO-07, coupons.ts): it can be added only with a single-use code the
   * register checks online, never picked from the list or with a shared code. Optional: older
   * clients leave it out.
   */
  singleUseCodes: z.boolean().optional(),
  /**
   * Sale prices only: a clearance price. The items it lists are final sale (no returns, no points) while the promotion
   * runs, whatever sets their price in the end (return-policy.ts `clearanceToday`); the products' own marks don't change,
   * so they are ordinary items again when it ends.
   * Optional: older clients leave it out.
   */
  finalSale: z.boolean().optional(),
  /** Switched off promotions never apply, whatever their dates. */
  active: z.boolean().default(true),
});

type PromotionFieldsOut = z.infer<typeof PromotionFields>;

/** Rules a promotion must follow (shared by the input and stored shapes). */
function checkPromotion(p: PromotionFieldsOut, ctx: z.RefinementCtx): void {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  if (p.kind === 'percent_off' && p.percentBasisPoints === null) issue('percentBasisPoints', 'a percent-off promotion needs a percent');
  if (p.kind === 'amount_off' && p.amountCents === null) issue('amountCents', 'an amount-off promotion needs an amount');
  if (p.kind === 'buy_get') {
    if (!p.buyQuantity) issue('buyQuantity', 'say how many to buy');
    if (!p.getQuantity) issue('getQuantity', 'say how many get the discount');
    if (p.percentBasisPoints === null) issue('percentBasisPoints', 'say what they get off (100% = free)');
  } else {
    if (p.buyQuantity != null) issue('buyQuantity', 'only buy-N-get-M promotions have a quantity to buy');
    if (p.getQuantity != null) issue('getQuantity', 'only buy-N-get-M promotions have a quantity to get');
  }
  if (p.kind === 'spend_get') {
    if (!p.thresholdCents) issue('thresholdCents', 'say how much the sale must reach');
    if (p.amountCents === null) issue('amountCents', 'say how much comes off');
    if (p.thresholdCents && p.amountCents !== null && p.amountCents > p.thresholdCents) issue('amountCents', 'what comes off is more than the amount to spend');
  } else if (p.thresholdCents != null) {
    issue('thresholdCents', 'only spend-and-get promotions have an amount to spend');
  }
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
  if (p.kind !== 'percent_off' && p.kind !== 'buy_get' && p.percentBasisPoints !== null) issue('percentBasisPoints', 'only percent-off and buy-N-get-M promotions have a percent');
  if (p.kind !== 'amount_off' && p.kind !== 'spend_get' && p.amountCents !== null) issue('amountCents', 'only amount-off and spend-and-get promotions have an amount');
  if (p.kind !== 'sale_price' && p.salePrices.length) issue('salePrices', 'only sale-price promotions list prices');
  if (p.finalSale && p.kind !== 'sale_price') issue('finalSale', 'only sale-price promotions can be clearance (final sale)');
  if (p.code !== null && p.trigger !== 'cashier') issue('code', 'only cashier promotions have a code');
  if (p.singleUseCodes && p.trigger !== 'cashier') issue('singleUseCodes', 'only promotions the cashier adds can use single-use codes');
  if (p.singleUseCodes && p.code !== null) issue('code', 'a promotion used with single-use codes has no shared code');
  if (p.startDate && p.endDate && p.endDate < p.startDate) issue('endDate', 'the last day is before the first day');
  if (p.startTime && !p.startDate) issue('startTime', 'a start time needs a first day');
  if (p.endTime && !p.endDate) issue('endTime', 'an end time needs a last day');
  if (p.endTime === '00:00') issue('endTime', 'leave the end time empty to run until midnight');
  else if (p.startDate && p.startDate === p.endDate && p.endTime && p.endTime <= (p.startTime ?? '00:00')) issue('endTime', 'the end time is not after the start time');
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

/**
 * When something is priced: the moment (a Date), or a store day (YYYY-MM-DD) for "at some time that day" (BT-91). The two
 * differ only for a promotion with hours, on its first and last day.
 */
export type PromotionMoment = string | Date;

type PromotionDays = Pick<Promotion, 'active' | 'startDate' | 'endDate'> & Partial<Pick<Promotion, 'startTime' | 'endTime'>>;

/** Whether it starts or ends at an hour instead of at midnight (BT-91). */
export const hasPromotionHours = (p: Partial<Pick<Promotion, 'startTime' | 'endTime'>>): boolean => !!p.startTime || !!p.endTime;

/** The moment it starts: its first day's start time, or that day's midnight. null = no first day. */
export function promotionStartsAt(p: Pick<Promotion, 'startDate'> & Partial<Pick<Promotion, 'startTime'>>): Date | null {
  return !p.startDate ? null : storeMoment(p.startDate, p.startTime ?? '00:00');
}

/** The first moment it is over: its last day's end time, or the midnight after that day. null = no last day. */
export function promotionEndsAt(p: Pick<Promotion, 'endDate'> & Partial<Pick<Promotion, 'endTime'>>): Date | null {
  if (!p.endDate) return null;
  return p.endTime ? storeMoment(p.endDate, p.endTime) : storeMoment(dayAfter(p.endDate), '00:00');
}

/** Its first and last day in words, each with its hour when it has one ("Jan 8, 2027, 5:00 PM"); null = open-ended. */
export function promotionWhen(p: Pick<Promotion, 'startDate' | 'endDate'> & Partial<Pick<Promotion, 'startTime' | 'endTime'>>): { starts: string | null; ends: string | null } {
  const words = (day: string | null, time: string | null | undefined) => (day === null ? null : time ? `${formatDisplayDate(day)}, ${formatDisplayTime(storeMoment(day, time))}` : formatDisplayDate(day));
  return { starts: words(p.startDate, p.startTime), ends: words(p.endDate, p.endTime) };
}

/** Whether a promotion runs at a moment (a Date), or at some time on a store day (YYYY-MM-DD). */
export function promotionRunsOn(p: PromotionDays, at: PromotionMoment): boolean {
  return promotionStatus(p, at) === 'running';
}

export function promotionStatus(p: PromotionDays, at: PromotionMoment): PromotionStatus {
  if (!p.active) return 'off';
  const today = typeof at === 'string' ? at : localDate(at);
  if (p.startDate !== null && today < p.startDate) return 'scheduled';
  if (p.endDate !== null && today > p.endDate) return 'ended';
  if (typeof at === 'string') return 'running';
  if (p.startTime && at < promotionStartsAt(p)!) return 'scheduled';
  if (p.endTime && at >= promotionEndsAt(p)!) return 'ended';
  return 'running';
}

/**
 * The next moment after `after` that one of these promotions starts or ends by itself, or null when none will: for whoever
 * keeps prices ready (the website) or has to look again (a register's open sale). Switched off ones never count.
 */
export function nextPromotionChange(promotions: readonly PromotionDays[], after: Date): Date | null {
  let next: Date | null = null;
  for (const p of promotions) {
    if (!p.active) continue;
    for (const at of [promotionStartsAt(p), promotionEndsAt(p)]) if (at && at > after && (!next || at < next)) next = at;
  }
  return next;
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

const dayAfter = (day: string): string => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
};

const storeClock = new Intl.DateTimeFormat('en-CA', { timeZone: STORE_TIME_ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

/**
 * The moment the store's clock shows `time` (HH:MM) on `day` (YYYY-MM-DD). When the clocks go back an hour comes twice: the
 * first one counts. When they go forward an hour is skipped: a time in it is the moment they change (2:30 AM is 3:00 AM).
 */
export function storeMoment(day: string, time: string): Date {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  const asked = Date.UTC(y, m - 1, d, hh, mm);
  /** What the store's clock shows at an instant, as if it were UTC. */
  const shown = (at: number) => {
    const parts = storeClock.formatToParts(at);
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  };
  // The clock's distance from UTC a day before and a day after: they differ only around a change.
  const before = asked - (shown(asked - 86_400_000) - (asked - 86_400_000));
  const after = asked - (shown(asked + 86_400_000) - (asked + 86_400_000));
  // The earlier of the instants that show that time.
  const [first, second] = before <= after ? [before, after] : [after, before];
  if (shown(first) === asked) return new Date(first);
  if (shown(second) === asked) return new Date(second);
  // Skipped: the moment the clocks change is the last whole minute step between the two.
  let [lo, hi] = [first, second];
  while (hi - lo > 60_000) {
    const mid = lo + Math.floor((hi - lo) / 120_000) * 60_000;
    if (shown(mid) < asked) lo = mid;
    else hi = mid;
  }
  return new Date(hi);
}

/** A cart line as the promotion engine sees it. */
export interface PromotionLine {
  lineId: string;
  variantId: string;
  quantity: number;
  unitPriceCents: number;
  productId?: string | null;
  categoryId?: string | null;
  /**
   * The categories above the item's category (categoryAncestors, from the register's copy of the
   * tree), for promotions that include the categories under the ones they name. Absent = unknown:
   * only the item's own category counts.
   */
  categoryAncestorIds?: readonly string[] | null;
  brandId?: string | null;
  /**
   * False for lines that can't take a promotion: a price change on the line, returned items, gift
   * cards, deposits, custom items. The caller decides.
   */
  eligible: boolean;
  /**
   * The item is marked "No discounts" (PRO-09): only a set price (a sale_price promotion, which is
   * how Erply price lists import, e.g. Clearance) applies to it; discount promotions (percent off,
   * amount off, buy N get M, spend X get Y) skip it, as manual discounts do. In Erply,
   * non-discountable blocks discounts, never the item's price-list price (coordinator, 2026-11-30).
   */
  noDiscounts?: boolean;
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
  /**
   * A whole-sale promotion (buy_get / spend_get): it applies to all the lines it shares over or to
   * none of them, whichever saves more than the cashier's discounts on those lines together.
   */
  saleWide?: boolean;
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
  // buy_get / spend_get depend on the whole sale: see salePromotionShares.
  if (isSalePromotion(p)) return 0;
  const ix = indexOf(p);
  if (ix.excludeVariants.has(line.variantId) || (line.productId && ix.excludeProducts.has(line.productId))) return 0;
  const gross = line.unitPriceCents * line.quantity;
  if (!Number.isSafeInteger(gross) || gross <= 0) return 0;
  if (p.kind === 'sale_price') {
    const price = ix.prices.get(line.variantId);
    return price !== undefined && price < line.unitPriceCents ? (line.unitPriceCents - price) * line.quantity : 0;
  }
  if (!promotionMatches(p, line)) return 0;
  if (p.kind === 'percent_off') return Math.min(percentOf(gross, p.percentBasisPoints ?? 0), gross);
  if (p.kind === 'amount_off') return Math.min((p.amountCents ?? 0) * line.quantity, gross);
  return 0;
}

/** Whether a "Sale prices" promotion lists this item and doesn't leave it out, at any price. Ignores dates and the trigger. */
export function hasSalePrice(p: Promotion, item: Pick<PromotionLine, 'variantId' | 'productId'>): boolean {
  const ix = indexOf(p);
  return ix.prices.has(item.variantId) && !ix.excludeVariants.has(item.variantId) && !(item.productId && ix.excludeProducts.has(item.productId));
}

/** Whether a line is one of the items `p` lists (or everything), and not excluded. Ignores sale prices. */
export function promotionMatches(p: Promotion, line: Pick<PromotionLine, 'variantId' | 'productId' | 'categoryId' | 'categoryAncestorIds' | 'brandId'>): boolean {
  const ix = indexOf(p);
  if (ix.excludeVariants.has(line.variantId) || (line.productId && ix.excludeProducts.has(line.productId))) return false;
  return (
    p.appliesTo === 'everything' ||
    ix.variants.has(line.variantId) ||
    (!!line.productId && ix.products.has(line.productId)) ||
    categoryCovers(ix.categories, p.includeSubcategories, line) ||
    (!!line.brandId && ix.brands.has(line.brandId))
  );
}

/**
 * What a buy_get or spend_get promotion takes off each of `lines` (line id -> cents; lines it
 * takes nothing off are left out), given that these are the items it can use: the caller passes
 * the sale's eligible lines that have no other promotion. Lines that don't match are ignored.
 *  - buy_get: units = every matching unit; for each full group of N + M units, M units get the
 *    percent off, always the cheapest units of the sale, each unit's saving rounded on its own
 *    price. That saving is then shared over every matching line in proportion to its price ×
 *    quantity (QC Q49), so a line's part is what a return of it gives back.
 *  - spend_get: when what the customer pays for the matching lines (price × quantity less each
 *    line's `manualDiscountCents`, QC Q50) reaches the threshold, the amount comes off (never more
 *    than their price), shared in proportion to each line's price × quantity.
 * Shares follow price × quantity only, so a check that can't see the cashier's discounts (the
 * API's) works out the same shares; those discounts only decide whether spend_get applies.
 */
export function salePromotionShares(p: Promotion, lines: readonly Omit<PromotionLine, 'eligible'>[]): Map<string, number> {
  const out = new Map<string, number>();
  const usable = lines.filter((l) => l.quantity > 0 && l.unitPriceCents > 0 && Number.isSafeInteger(l.unitPriceCents * l.quantity) && promotionMatches(p, l));
  if (!usable.length) return out;
  const gross = usable.map((l) => l.unitPriceCents * l.quantity);
  const share = (total: number) => {
    const parts = allocate(total, gross);
    usable.forEach((l, k) => parts[k]! > 0 && out.set(l.lineId, parts[k]!));
  };
  if (p.kind === 'buy_get') {
    const n = p.buyQuantity ?? 0;
    const m = p.getQuantity ?? 0;
    if (n < 1 || m < 1) return out;
    const units = usable.reduce((a, l) => a + l.quantity, 0);
    let left = Math.floor(units / (n + m)) * m;
    let total = 0;
    const cheapestFirst = [...usable].sort((a, b) => a.unitPriceCents - b.unitPriceCents || (a.lineId < b.lineId ? -1 : a.lineId > b.lineId ? 1 : 0));
    for (const l of cheapestFirst) {
      if (left <= 0) break;
      const k = Math.min(l.quantity, left);
      left -= k;
      total += Math.min(k * percentOf(l.unitPriceCents, p.percentBasisPoints ?? 0), l.unitPriceCents * l.quantity);
    }
    if (total > 0) share(total);
    return out;
  }
  if (p.kind === 'spend_get') {
    const price = gross.reduce((a, b) => a + b, 0);
    // What the customer pays for them after the cashier's discounts (each capped at the line's price).
    const paid = usable.reduce((a, l, k) => a + gross[k]! - Math.min(Math.max(0, l.manualDiscountCents ?? 0), gross[k]!), 0);
    if (!p.thresholdCents || paid < p.thresholdCents) return out;
    share(Math.min(p.amountCents ?? 0, price));
  }
  return out;
}

/** The promotions in play at a moment (or on a store day): automatic ones running, plus the cashier ones added to this sale. */
export function promotionsInPlay(promotions: readonly Promotion[], today: PromotionMoment, cashierPromotionIds: readonly string[] = [], customerTags: readonly string[] = []): Promotion[] {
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

/**
 * Catalog pull feature: the client prices buy N get M and spend $X get $Y (PRO-05/06). A client that
 * does not say so (a register on a build from before them, QC Q53) gets each of them as a
 * switched-off percent-off stand-in it can read, so it never refuses a catalog page over a kind it
 * doesn't know, and never half-applies a deal it can't price.
 */
export const SALE_PROMOTIONS_FEATURE = 'sale_promotions';

/**
 * Catalog pull feature: the client starts and ends a promotion at its hours (`startTime`, `endTime`; BT-91). A client that
 * does not say so gets one with hours switched off: it would run it from midnight, and past its end.
 */
export const PROMOTION_HOURS_FEATURE = 'promotion_hours';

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
 * A whole-sale promotion is compared as a whole: its saving over all its lines against their manual
 * discounts together (so a deal is never kept in part next to the cashier's discounts).
 */
export function decidePromotions(
  lines: readonly PromotionLine[],
  promotions: readonly Promotion[],
  opts: { today: PromotionMoment; cashierPromotionIds?: readonly string[]; customerTags?: readonly string[] },
): PromotionDecision[] {
  const inPlay = promotionsInPlay(promotions, opts.today, opts.cashierPromotionIds, opts.customerTags).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (!inPlay.length) return [];
  const salePromos = inPlay.filter((p) => p.kind === 'sale_price');
  const best = new Map<string, { p: Promotion; cents: number }>();
  for (const line of lines) {
    if (!line.eligible) continue;
    const onSale = salePromos.some((p) => promotionDiscountFor(p, line) > 0);
    let top: { p: Promotion; cents: number } | null = null;
    for (const p of inPlay) {
      if (p.skipItemsOnSale && onSale && p.kind !== 'sale_price') continue;
      if (line.noDiscounts && p.kind !== 'sale_price') continue;
      const cents = promotionDiscountFor(p, line);
      if (cents > 0 && (!top || cents > top.cents)) top = { p, cents };
    }
    if (top) best.set(line.lineId, top);
  }
  // buy_get / spend_get (PRO-05/06) use the items that took no other promotion: each item still
  // gets one promotion at most. The one that saves the most goes first (ties: id order), then the
  // next one over the items left, and so on. Items that only count towards one (the "buy" units)
  // are used up by it too, but keep no promotion of their own.
  // "No discounts" items (PRO-09) neither count towards nor share in a whole-sale deal.
  let free = lines.filter((l) => l.eligible && !l.noDiscounts && !best.has(l.lineId));
  let left = inPlay.filter(isSalePromotion);
  /** Whole-sale promotions chosen, and whether each saves more than the cashier's discounts on its lines. */
  const dealWins = new Map<string, boolean>();
  while (free.length && left.length) {
    let top: { p: Promotion; shares: Map<string, number>; total: number } | null = null;
    for (const p of left) {
      const shares = salePromotionShares(p, free);
      const total = [...shares.values()].reduce((a, b) => a + b, 0);
      if (total > 0 && (!top || total > top.total)) top = { p, shares, total };
    }
    if (!top) break;
    const chosen = top;
    for (const [lineId, cents] of chosen.shares) best.set(lineId, { p: chosen.p, cents });
    free = free.filter((l) => !promotionMatches(chosen.p, l));
    left = left.filter((p) => p !== chosen.p);
    // The deal against the cashier's discounts on the lines it shares over, together.
    const manual = lines.filter((l) => chosen.shares.has(l.lineId)).reduce((a, l) => a + Math.max(0, l.manualDiscountCents ?? 0), 0);
    dealWins.set(chosen.p.id, chosen.total > manual);
  }
  const out: PromotionDecision[] = [];
  for (const line of lines) {
    const b = best.get(line.lineId);
    if (!b) continue;
    const manual = Math.max(0, line.manualDiscountCents ?? 0);
    const deal = dealWins.get(b.p.id);
    const wins = deal === undefined ? b.cents > manual : deal;
    out.push({ lineId: line.lineId, promotionId: b.p.id, name: b.p.name, promotionCents: b.cents, manualCents: manual, applied: wins ? 'promotion' : 'manual', ...(deal === undefined ? {} : { saleWide: true }) });
  }
  return out;
}

/** The promotions that apply (see decidePromotions): one per line at most. */
export function applyPromotions(
  lines: readonly PromotionLine[],
  promotions: readonly Promotion[],
  opts: { today: PromotionMoment; cashierPromotionIds?: readonly string[]; customerTags?: readonly string[] },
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
