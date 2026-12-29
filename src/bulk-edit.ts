import { z } from 'zod';
import { LABEL_ITEMS_MAX } from './inventory.js';
import { DimensionMmSchema, WeightGramsSchema, formatDimensions, formatWeight } from './website-catalog.js';

/**
 * Bulk edit and bulk price changes (feature parity CAT-05): pick items with a filter, change
 * their price (percent, amount, or a set price, then a rounding rule) and/or their product's
 * category, brand, vendor and flags; preview old against new; apply as one batch that a manager
 * can undo for 30 days. Permanent price changes only: temporary sales are promotions.
 * Money is integer cents.
 */

const id = z.string().min(1).max(64);
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');
const cents = z.int().min(0).max(100_000_000);

/** How far back an applied batch can be undone. */
export const BULK_UNDO_DAYS = 30;
/** Most items one batch may change (a whole-store markdown of the clearance items is ~5,000). */
export const BULK_MAX_ITEMS = 20_000;

export const BULK_STOCK_FILTERS = ['any', 'in_stock', 'out', 'negative', 'low'] as const;
export type BulkStockFilter = (typeof BULK_STOCK_FILTERS)[number];

/**
 * Items by whether they are for sale (X-49, the Products page's Status): `active` = the product and
 * the item are for sale; `archived` = not for sale (the product, or that one item, was taken off
 * sale); `all` = both.
 */
export const PRODUCT_STATUSES = ['active', 'archived', 'all'] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

/**
 * The Products page's "Needs attention" checks (X-49). An item has a problem when it has no barcode
 * (and tracks stock: a service or fee needs none), costs $0.00 (and isn't a price-at-sale item),
 * is on the website with no shipping weight, or has the name an import gives a product that had
 * none ("(no name) <code>"). A filter naming several matches items with ANY of them.
 */
export const PRODUCT_PROBLEMS = ['no_barcode', 'zero_price', 'no_weight', 'no_name'] as const;
export type ProductProblem = (typeof PRODUCT_PROBLEMS)[number];
/** How an imported product with no name is named (api src/cli/erply-map.ts: "(no name) <code>"). */
export const NO_NAME_PREFIX = '(no name)';

/**
 * How much an item matters to the store's sales, as the api's Item grades report works it out: A for the items that
 * together make most of a year's net sales, then B, then C; D for one that sold nothing. An item can have no grade (it
 * is new, or doesn't track stock): then no grade matches it. A filter naming several matches items with ANY of them.
 */
export const ITEM_GRADES = ['A', 'B', 'C', 'D'] as const;
export type ItemGrade = (typeof ITEM_GRADES)[number];

/** Which items: every criterion given must hold (AND). A null id means "none set". */
export const BulkEditFilterSchema = z.object({
  /** Search: every word (up to 8) is in the product's name, or the item's SKU or barcode (X-49; was: name or SKU contains, or barcode equals). */
  q: z.string().trim().max(100).optional(),
  categoryId: id.nullable().optional(),
  brandId: id.nullable().optional(),
  vendorId: id.nullable().optional(),
  /** Product added on or after / on or before (store dates). */
  addedFrom: isoDay.optional(),
  addedTo: isoDay.optional(),
  priceMinCents: cents.optional(),
  priceMaxCents: cents.optional(),
  stock: z.enum(BULK_STOCK_FILTERS).default('any'),
  finalSale: z.boolean().optional(),
  /**
   * On the price list of a "Sale prices" promotion every customer gets, running today (true), or on none (false). With
   * `finalSale` and `noPoints` it finds the items whose marks and prices don't agree (PRODUCT_CLEARANCE_CHECKS).
   */
  onSalePriceList: z.boolean().optional(),
  /** Items not for sale too (default: only items for sale). */
  includeInactive: z.boolean().default(false),
  /** Exactly these items (e.g. picked on the Stock page); the other criteria still apply. */
  variantIds: z.array(id).max(BULK_MAX_ITEMS).optional(),
  /** On the website (true) or not (false) (K3, website-catalog.ts). */
  onWebsite: z.boolean().optional(),
  /** Not shipped to California or New York (true), or shipped everywhere (false) (BT-254). */
  shipRestricted: z.boolean().optional(),
  /** Only products with no shipping weight entered (to fill them in before the website opens, C-17). */
  missingWeight: z.boolean().optional(),
  // X-49 (the Products page's filters). All optional: a filter without them means what it meant before.
  /** With `categoryId`: the categories under it too (G-21). */
  includeSubcategories: z.boolean().optional(),
  /** For sale, archived, or both. When given it wins over `includeInactive`. */
  status: z.enum(PRODUCT_STATUSES).optional(),
  /** Cost of one item from / to (items with no cost entered match neither). */
  costMinCents: cents.optional(),
  costMaxCents: cents.optional(),
  /** Earns no loyalty points (true) or earns them (false). */
  noPoints: z.boolean().optional(),
  /** Not taken back (true: food, for one; return-policy.ts) or ordinary returns (false). */
  noReturns: z.boolean().optional(),
  /** No discounts (true) or discounts allowed (false). */
  noDiscounts: z.boolean().optional(),
  /** Doesn't track stock (true: services, fees) or tracks it (false). */
  nonStock: z.boolean().optional(),
  /** Tax class; null = none. */
  taxClassId: id.nullable().optional(),
  /** Items with any of these problems (PRODUCT_PROBLEMS); empty = no check. */
  problems: z.array(z.enum(PRODUCT_PROBLEMS)).max(PRODUCT_PROBLEMS.length).optional(),
  /** Items with any of these grades by sales (ITEM_GRADES); empty = no check. */
  grades: z.array(z.enum(ITEM_GRADES)).max(ITEM_GRADES.length).optional(),
  /** Exactly these products' items (rows picked on the Products page); the other criteria still apply. */
  productIds: z.array(id).max(BULK_MAX_ITEMS).optional(),
});
export type BulkEditFilter = z.infer<typeof BulkEditFilterSchema>;

/** Rounding after a percent or amount change: to the cent, the nearest price ending in .99, or the nearest whole dollar. */
export const BULK_ROUNDING = ['none', 'end99', 'whole'] as const;
export type BulkRounding = (typeof BULK_ROUNDING)[number];

export const BulkPriceChangeSchema = z.discriminatedUnion('mode', [
  /** −25 % = basisPoints −2500. */
  z.object({ mode: z.literal('percent'), basisPoints: z.int().min(-9900).max(100_000).refine((n) => n !== 0, 'must not be 0') }),
  z.object({ mode: z.literal('amount'), cents: z.int().min(-100_000_000).max(100_000_000).refine((n) => n !== 0, 'must not be 0') }),
  z.object({ mode: z.literal('set'), cents: z.int().min(1).max(100_000_000) }),
]);
export type BulkPriceChange = z.infer<typeof BulkPriceChangeSchema>;

/** What to change. A missing field is left alone; null clears category / brand / vendor. */
export const BulkEditChangeSchema = z
  .object({
    price: BulkPriceChangeSchema.optional(),
    rounding: z.enum(BULK_ROUNDING).default('none'),
    categoryId: id.nullable().optional(),
    brandId: id.nullable().optional(),
    vendorId: id.nullable().optional(),
    finalSale: z.boolean().optional(),
    noPoints: z.boolean().optional(),
    /** The store doesn't take it back (food, for one; return-policy.ts). */
    noReturns: z.boolean().optional(),
    nonStock: z.boolean().optional(),
    /** No discounts at the register (PRO-09). */
    noDiscounts: z.boolean().optional(),
    /** For sale (true) or taken off sale (false). */
    active: z.boolean().optional(),
    /** On the website (true) or off it (false) (K3). */
    onWebsite: z.boolean().optional(),
    /** Not shipped to California or New York (true), or shipped everywhere (false) (BT-254). */
    shipRestricted: z.boolean().optional(),
    /** Shipping weight of one item, whole grams; null clears it. */
    weightGrams: WeightGramsSchema.nullable().optional(),
    /** Packed size, whole millimetres: all three together, or all three null to clear. */
    lengthMm: DimensionMmSchema.nullable().optional(),
    widthMm: DimensionMmSchema.nullable().optional(),
    heightMm: DimensionMmSchema.nullable().optional(),
    /**
     * Tax class (X-49 step 2). Set only, never cleared: a product with no tax class sells untaxed, so
     * a bulk edit that cleared it would stop charging sales tax on every item it matched.
     */
    taxClassId: id.optional(),
  })
  .refine((c) => bulkChangeFields(c).length > 0, 'Choose something to change.')
  .refine(
    (c) => {
      const sides = [c.lengthMm, c.widthMm, c.heightMm];
      return sides.every((v) => v === undefined) || sides.every((v) => v === null) || sides.every((v) => typeof v === 'number');
    },
    { message: 'Give length, width and height together (or clear all three).', path: ['lengthMm'] },
  );
export type BulkEditChange = z.infer<typeof BulkEditChangeSchema>;

export const BULK_PRODUCT_FIELDS = [
  'categoryId',
  'brandId',
  'vendorId',
  'finalSale',
  'noPoints',
  'noReturns',
  'nonStock',
  'noDiscounts',
  'active',
  'onWebsite',
  'weightGrams',
  'lengthMm',
  'widthMm',
  'heightMm',
] as const;
export type BulkProductField = (typeof BULK_PRODUCT_FIELDS)[number];

/**
 * Product fields a change can set that are listed apart from BULK_PRODUCT_FIELDS (X-49 step 2: the
 * tax class; BT-254: not shipped to California or New York). Adding one there would widen BulkProductField, which the api maps exhaustively (a
 * Record of columns), and stop api main building on its next pin move; listed here, a consumer that
 * doesn't know the field yet still builds. bulkChangeFields names them with the others.
 */
export const BULK_EXTRA_PRODUCT_FIELDS = ['taxClassId', 'shipRestricted'] as const;
export type BulkExtraProductField = (typeof BULK_EXTRA_PRODUCT_FIELDS)[number];

/** The fields a change touches ('price' and/or product fields). */
export function bulkChangeFields(
  c: { price?: unknown } & Partial<Record<BulkProductField | BulkExtraProductField, unknown>>,
): ('price' | BulkProductField | BulkExtraProductField)[] {
  return [
    ...(c.price !== undefined ? (['price'] as const) : []),
    ...BULK_PRODUCT_FIELDS.filter((f) => c[f] !== undefined),
    ...BULK_EXTRA_PRODUCT_FIELDS.filter((f) => c[f] !== undefined),
  ];
}

export const BulkEditRequestSchema = z.object({
  filter: BulkEditFilterSchema,
  change: BulkEditChangeSchema,
});
export type BulkEditRequest = z.infer<typeof BulkEditRequestSchema>;

/** Apply = the preview request plus the preview's token (refused if what would change has changed since). */
export const BulkEditApplySchema = BulkEditRequestSchema.extend({ token: z.string().min(8).max(128) });
export type BulkEditApply = z.infer<typeof BulkEditApplySchema>;

/** Most items whose ids a match lists (`items: true`): as many as one print of labels holds. */
export const BULK_MATCH_ITEMS_MAX = LABEL_ITEMS_MAX;

/** POST /bulk-edits/match: what a filter selects; `items: true` also lists the items (X-49: labels for the products a list matches). */
export const BulkMatchRequestSchema = z.object({
  filter: BulkEditFilterSchema,
  items: z.boolean().optional(),
});
export type BulkMatchRequest = z.infer<typeof BulkMatchRequestSchema>;

/** The answer to POST /bulk-edits/match. */
export interface BulkMatchSummary {
  matchedItems: number;
  matchedProducts: number;
  /** The first 50 items. */
  sample: { variantId: string; name: string; sku: string; priceCents: number; onHand: number }[];
  /**
   * Asked for with `items: true`: every matched item with its stock (0 when it doesn't track stock),
   * or null when more than BULK_MATCH_ITEMS_MAX match. Left out when not asked for (and by APIs
   * older than X-49 step 2).
   */
  items?: { variantId: string; onHand: number }[] | null;
}

/**
 * Rounds a price: 'end99' to the nearest price ending in .99, 'whole' to the nearest dollar.
 * A price exactly between two goes down (the customer's way). Never below $0.99 / $1.00.
 */
export function roundPrice(priceCents: number, rule: BulkRounding): number {
  if (rule === 'none') return priceCents;
  if (rule === 'whole') {
    const down = Math.floor(priceCents / 100) * 100;
    const up = down + 100;
    const pick = priceCents - down <= up - priceCents ? down : up;
    return Math.max(100, pick);
  }
  // end99: candidates below and above (…98.99 / …99.99 style).
  const above = Math.floor(priceCents / 100) * 100 + 99;
  const below = above - 100;
  if (priceCents === above) return above;
  const pick = below >= 99 && priceCents - below <= above - priceCents ? below : above;
  return Math.max(99, pick);
}

/** Why an item is left out of a price change: it would cost $0.00 or less, or rounding would move its price against the change. */
export type BulkLeftOut = 'zero' | 'rounding_up' | 'rounding_down';

/**
 * The new price for a change (QC Q39). Percent and amount changes are rounded by `rule`; a set
 * price is taken as typed. An item is left out (priceCents null) when the new price would be $0.00
 * or less, or when rounding would move the price the other way: a markdown must never raise a
 * price (e.g. $0.50 −20 % with ".99" would be $0.99: 'rounding_up') and an increase must never
 * lower one ($10.00 +1 % with ".99" would be $9.99: 'rounding_down').
 */
export function bulkPriceOutcome(priceCents: number, change: BulkPriceChange, rule: BulkRounding): { priceCents: number | null; leftOut: BulkLeftOut | null } {
  if (change.mode === 'set') return { priceCents: change.cents, leftOut: null };
  const next = change.mode === 'percent' ? Math.round((priceCents * (10_000 + change.basisPoints)) / 10_000) : priceCents + change.cents;
  if (next <= 0) return { priceCents: null, leftOut: 'zero' };
  const rounded = roundPrice(next, rule);
  const down = change.mode === 'percent' ? change.basisPoints < 0 : change.cents < 0;
  if (down && rounded > priceCents) return { priceCents: null, leftOut: 'rounding_up' };
  if (!down && rounded < priceCents) return { priceCents: null, leftOut: 'rounding_down' };
  return { priceCents: rounded, leftOut: null };
}

/** The new price for a change, or null when the item is left out (see bulkPriceOutcome for why). */
export function bulkNewPrice(priceCents: number, change: BulkPriceChange, rule: BulkRounding): number | null {
  return bulkPriceOutcome(priceCents, change, rule).priceCents;
}

/** One item whose price would change (or is left out: priceAfter null). */
export interface BulkPriceRow {
  variantId: string;
  productId: string;
  name: string;
  sku: string;
  options: Record<string, string>;
  onHand: number;
  costCents: number | null;
  priceBefore: number;
  priceAfter: number | null;
  /** The new price is below the item's cost. */
  belowCost: boolean;
  /** Why it is left out (priceAfter null): $0.00 or less, or rounding against the change (QC Q39). Missing from older APIs. */
  leftOut?: BulkLeftOut | null;
}

export type BulkProductValues = Partial<{
  categoryId: string | null;
  brandId: string | null;
  vendorId: string | null;
  finalSale: boolean;
  noPoints: boolean;
  noReturns: boolean;
  nonStock: boolean;
  noDiscounts: boolean;
  active: boolean;
  onWebsite: boolean;
  weightGrams: number | null;
  lengthMm: number | null;
  widthMm: number | null;
  heightMm: number | null;
}>;

/** A product's values in a preview row: BulkProductValues and the extra fields (the tax class, X-49). */
export type BulkProductRowValues = BulkProductValues & Partial<{ taxClassId: string | null; shipRestricted: boolean }>;

/** One product whose category, brand, vendor, tax class or flags would change. */
export interface BulkProductRow {
  productId: string;
  name: string;
  before: BulkProductRowValues;
  after: BulkProductRowValues;
}

export interface BulkEditPreview {
  /** Items and products the filter matched. */
  matchedItems: number;
  matchedProducts: number;
  /** Items whose price changes (first 1000 shown; `rows` totals count them all). */
  priceRows: BulkPriceRow[];
  productRows: BulkProductRow[];
  totals: {
    itemsChanging: number;
    productsChanging: number;
    /** Items left out because the new price would be $0.00 or less. */
    itemsRefused: number;
    /** Items left out because rounding would raise a markdown's price or lower an increase's (QC Q39; all of them, not only the rows shown). Missing from older APIs. */
    itemsLeftOutRounding?: number;
    itemsBelowCost: number;
    /** On-hand value at price of the items changing, before and after. */
    retailBeforeCents: number;
    retailAfterCents: number;
  };
  /** Rows were cut to the first 1000 for the screen (apply still changes them all). */
  truncated: boolean;
  /** Send back with apply; refused if what would change is different by then. */
  token: string;
}

export interface BulkEditBatch {
  id: string;
  number: number;
  kind: string;
  description: string;
  itemCount: number;
  createdAt: string;
  createdBy: string | null;
  undoneAt: string | null;
  undoneBy: string | null;
  /** Until when it can be undone (null once undone). */
  undoUntil: string | null;
  undoResult: { restored: number; skipped: { entity: 'variant' | 'product'; id: string; name: string; reason: string }[] } | null;
}

/** "−25 %, ending .99 · category Clearance · final sale" from a change. */
export function describeBulkChange(c: BulkEditChange, names: { category?: string | null; brand?: string | null; vendor?: string | null; taxClass?: string | null } = {}): string {
  const parts: string[] = [];
  const usd = (n: number) => `${n < 0 ? '−' : ''}$${(Math.abs(n) / 100).toFixed(2)}`;
  if (c.price) {
    const p = c.price;
    const base = p.mode === 'set' ? `price ${usd(p.cents)}` : p.mode === 'percent' ? `price ${p.basisPoints > 0 ? '+' : '−'}${Math.abs(p.basisPoints) / 100} %` : `price ${p.cents > 0 ? '+' : ''}${usd(p.cents)}`;
    parts.push(base + (p.mode !== 'set' && c.rounding !== 'none' ? (c.rounding === 'end99' ? ', ending .99' : ', whole dollars') : ''));
  }
  const ref = (v: string | null | undefined, label: string, name: string | null | undefined) => {
    if (v === undefined) return;
    parts.push(v === null ? `no ${label}` : `${label} ${name ?? v}`);
  };
  ref(c.categoryId, 'category', names.category);
  ref(c.brandId, 'brand', names.brand);
  ref(c.vendorId, 'vendor', names.vendor);
  ref(c.taxClassId, 'tax class', names.taxClass);
  const flag = (v: boolean | undefined, on: string, off: string) => v !== undefined && parts.push(v ? on : off);
  flag(c.finalSale, 'final sale', 'not final sale');
  flag(c.noPoints, 'no points', 'earns points');
  flag(c.noReturns, 'no returns', 'returns allowed');
  flag(c.nonStock, "doesn't track stock", 'tracks stock');
  flag(c.noDiscounts, 'no discounts', 'discounts allowed');
  flag(c.active, 'for sale', 'off sale');
  flag(c.onWebsite, 'on the website', 'off the website');
  flag(c.shipRestricted, 'not shipped to California or New York', 'ships to every state');
  if (c.weightGrams !== undefined) parts.push(c.weightGrams === null ? 'no weight' : `weight ${formatWeight(c.weightGrams)}`);
  if (c.lengthMm !== undefined) parts.push(c.lengthMm === null ? 'no size' : `size ${formatDimensions(c)}`);
  const text = parts.join(' · ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
