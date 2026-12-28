import { z } from 'zod';

/**
 * Inventory contract: stock levels, the stock movement ledger, vendors, categories,
 * purchase orders and receiving, stock counts, and barcode labels. Used by the API
 * (storage and rules), the back office (screens) and the register (stock look-up and
 * quick add).
 *
 * One store location today. Stock rows carry a location id that defaults to
 * MAIN_LOCATION, so a second location (and transfers) can be added later without
 * reshaping the data.
 *
 * Quantities are whole units. On hand may go below zero: a sale is never blocked because
 * the count says an item is gone (the count is wrong, not the customer). Negative stock
 * shows up in the back office as "needs a count".
 */

const id = z.string().min(1).max(64);
const isoDate = z.iso.datetime({ offset: true });
const cents = z.int().min(0).refine(Number.isSafeInteger, 'must be a safe integer');
const units = z.int().min(-1_000_000).max(1_000_000);
const options = z.record(z.string(), z.string());

export const MAIN_LOCATION = 'main';

// ---------- Movements ----------

/** Why stock changed. Every change to on hand is one ledger row with one of these. */
export const MOVEMENT_REASONS = ['sale', 'return', 'receive', 'adjust', 'count', 'transfer'] as const;
export const MovementReasonSchema = z.enum(MOVEMENT_REASONS);
export type MovementReason = z.infer<typeof MovementReasonSchema>;

/** Reasons a manager picks for a manual adjustment (kept short on purpose). */
export const ADJUST_REASONS = [
  'Initial stock',
  'Received without a PO',
  'Damaged',
  'Lost or stolen',
  'Found',
  'Returned to vendor',
  'Correction',
  'Other',
] as const;
export const AdjustReasonSchema = z.enum(ADJUST_REASONS);
export type AdjustReason = z.infer<typeof AdjustReasonSchema>;

export const StockMovementSchema = z.object({
  id: z.string(),
  variantId: id,
  sku: z.string(),
  name: z.string(),
  options,
  qtyDelta: units,
  onHandAfter: units,
  reason: MovementReasonSchema,
  /** For adjustments: one of ADJUST_REASONS. */
  reasonDetail: z.string().nullable(),
  note: z.string().nullable(),
  /** What caused it: 'sale' (sale/return/exchange id), 'po_receipt', 'stock_count', or null for manual changes. */
  refType: z.string().nullable(),
  refId: z.string().nullable(),
  unitCostCents: cents.nullable(),
  staffUserId: z.string().nullable(),
  staffName: z.string().nullable(),
  registerId: z.string().nullable(),
  createdAt: isoDate,
});
export type StockMovement = z.infer<typeof StockMovementSchema>;

// ---------- Committed stock (X-02 / G-02, K2) ----------

/**
 * Units of an item set aside for customers: in the store and counted in on hand, but not for
 * sale. Nothing moves in stock (counts and reports stay as they are); what can be sold is
 * `availableUnits`, which the website's stock feed sends as `available`. Which orders set units
 * aside: `setAsideKind` (orders.ts).
 */
export const SetAsideSchema = z.object({
  /** On open layaways (still being paid, or paid in full and not picked up). */
  layaways: z.int().min(0),
  /** On special orders that have arrived and wait for the customer. */
  specialOrders: z.int().min(0),
});
export type SetAside = z.infer<typeof SetAsideSchema>;

export function setAsideTotal(s: SetAside | null | undefined): number {
  return s ? s.layaways + s.specialOrders : 0;
}

/** What can be sold: on hand less what is set aside. Below 0 when more is set aside than the count says is there. */
export function availableUnits(onHand: number, s: SetAside | null | undefined): number {
  return onHand - setAsideTotal(s);
}

/** What is set aside, in words: ["1 on layaway", "2 held for special orders"]; empty when nothing is. */
export function setAsideParts(s: SetAside | null | undefined): string[] {
  if (!s) return [];
  const parts: string[] = [];
  if (s.layaways) parts.push(`${s.layaways} on layaway`);
  if (s.specialOrders) parts.push(`${s.specialOrders} held for ${s.specialOrders === 1 ? 'a special order' : 'special orders'}`);
  return parts;
}

/**
 * The item lookup's words when units are set aside: "3 in stock, 1 on layaway", "3 in stock,
 * 2 on layaway, 1 held for a special order" (the glossary's "in stock", U-03). Null when nothing
 * is set aside.
 */
export function setAsideWords(onHand: number, s: SetAside | null | undefined): string | null {
  const parts = setAsideParts(s);
  return parts.length ? [`${onHand} in stock`, ...parts].join(', ') : null;
}

// ---------- Stock levels ----------

export const StockLevelSchema = z.object({
  variantId: id,
  productId: id,
  /** Product name. */
  name: z.string(),
  sku: z.string(),
  barcode: z.string().nullable(),
  options,
  priceCents: cents,
  costCents: cents.nullable(),
  categoryId: z.string().nullable(),
  vendorId: z.string().nullable(),
  brandId: z.string().nullable(),
  /** Product is final sale (no returns). */
  finalSale: z.boolean(),
  /** The store doesn't take it back (return-policy.ts). Optional: older APIs don't send it. */
  noReturns: z.boolean().optional(),
  /** Product and variant both for sale. */
  active: z.boolean(),
  onHand: units,
  /** Low-stock alert level: the item is "low" when on hand is at or below this. */
  reorderPoint: z.int().min(0).nullable(),
  /** Suggested quantity to order when low. */
  reorderQty: z.int().min(0).nullable(),
  /** Ordered on open purchase orders but not received yet. */
  onOrder: z.int().min(0),
  /** Last time on hand changed (null = never counted or received). */
  updatedAt: isoDate.nullable(),
  /** Units sold in the last SELL_RATE_DAYS days, returns subtracted (optional: older APIs). */
  soldRecently: z.int().optional(),
  /** Days the stock on hand lasts at that pace; null = nothing sold in that time. See daysOfStockLeft. */
  daysLeft: z.int().min(0).nullable().optional(),
  /** Doesn't track stock (a service or fee): only in lists that ask for such items (`includeUntracked`, e.g. label search); onHand means nothing then. */
  nonStock: z.boolean().optional(),
  /** Units set aside for customers (X-02): on open layaways and arrived special orders. Sent only when there are some (older APIs never send it). */
  setAside: SetAsideSchema.optional(),
});
export type StockLevel = z.infer<typeof StockLevelSchema>;

/** The window the sell rate for "days of stock left" is measured over. */
export const SELL_RATE_DAYS = 30;

/**
 * Days the stock lasts at the recent pace: on hand ÷ (units sold ÷ days), rounded down.
 * 0 when nothing is on hand; null when nothing sold in the window (no pace to go by).
 */
export function daysOfStockLeft(onHand: number, soldInWindow: number, windowDays = SELL_RATE_DAYS): number | null {
  if (onHand <= 0) return 0;
  if (soldInWindow <= 0) return null;
  return Math.floor((onHand * windowDays) / soldInWindow);
}

/** Stock list filters: low = at or below its alert level; out = zero or less; negative = below zero. */
export const STOCK_FILTERS = ['all', 'low', 'out', 'negative', 'in_stock'] as const;
export type StockFilter = (typeof STOCK_FILTERS)[number];

export const StockAdjustItemSchema = z
  .object({
    variantId: id,
    /** add: units came in; remove: units went out; set: on hand becomes exactly `quantity`. */
    mode: z.enum(['add', 'remove', 'set']),
    quantity: z.int().min(0).max(100_000),
  })
  .refine((i) => i.mode === 'set' || i.quantity > 0, { message: 'Quantity must be at least 1', path: ['quantity'] });

export const StockAdjustInputSchema = z
  .object({
    items: z.array(StockAdjustItemSchema).min(1).max(500),
    reason: AdjustReasonSchema,
    note: z.string().trim().max(300).nullable().default(null),
  })
  .refine((a) => a.reason !== 'Other' || !!a.note, { message: 'Add a note when the reason is "Other"', path: ['note'] });
export type StockAdjustInput = z.infer<typeof StockAdjustInputSchema>;

export const ReorderSettingsInputSchema = z.object({
  items: z
    .array(
      z.object({
        variantId: id,
        reorderPoint: z.int().min(0).max(100_000).nullable(),
        reorderQty: z.int().min(0).max(100_000).nullable(),
      }),
    )
    .min(1)
    .max(1000),
});
export type ReorderSettingsInput = z.infer<typeof ReorderSettingsInputSchema>;

// ---------- Categories and vendors ----------

export const CategorySchema = z.object({
  id,
  name: z.string().min(1).max(100),
  active: z.boolean(),
  /** Products in this category (any status). */
  productCount: z.int().min(0),
  /** The category this one sits under; null or absent = a top-level category (Erply's group tree, G-20). */
  parentId: id.nullable().optional(),
});
export type Category = z.infer<typeof CategorySchema>;

export const CategoryInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  active: z.boolean().default(true),
  /** null = top level; absent = unchanged (on an edit) or top level (when created). */
  parentId: id.nullable().optional(),
});
export type CategoryInput = z.infer<typeof CategoryInputSchema>;

// ---------- The category tree (G-20) ----------

/** How deep the tree may go (1 = top level). */
export const CATEGORY_MAX_DEPTH = 6;
/** Between the names of a category's path: "Clothing › Dresses". */
export const CATEGORY_PATH_SEPARATOR = ' › ';

/** Where a category sits: its top-level category, the names from the top down to it, and its depth (1 = top level). */
export interface CategoryPlace {
  topId: string;
  names: string[];
  depth: number;
}

type TreeNode = { id: string; name: string; parentId?: string | null };

/**
 * Where each category sits, following parentId up to the top. A parent that isn't in the list, or a
 * loop (the api refuses one, so it can only come from bad data), ends the walk there.
 */
export function categoryPlaces(categories: readonly TreeNode[]): Map<string, CategoryPlace> {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const out = new Map<string, CategoryPlace>();
  for (const c of categories) {
    const chain: TreeNode[] = [c];
    const seen = new Set([c.id]);
    let cur = c;
    while (cur.parentId && byId.has(cur.parentId) && !seen.has(cur.parentId)) {
      cur = byId.get(cur.parentId)!;
      seen.add(cur.id);
      chain.push(cur);
    }
    chain.reverse();
    out.set(c.id, { topId: chain[0]!.id, names: chain.map((x) => x.name), depth: chain.length });
  }
  return out;
}

/** The categories under `id` (its children, their children, ...), not `id` itself. */
export function categoryDescendants(categories: readonly TreeNode[], id: string): Set<string> {
  const children = new Map<string, string[]>();
  for (const c of categories) if (c.parentId) children.set(c.parentId, [...(children.get(c.parentId) ?? []), c.id]);
  const out = new Set<string>();
  const stack = [...(children.get(id) ?? [])];
  while (stack.length) {
    const next = stack.pop()!;
    if (next === id || out.has(next)) continue;
    out.add(next);
    stack.push(...(children.get(next) ?? []));
  }
  return out;
}

/**
 * Why `id` can't sit under `parentId`, or null when it can: not under itself or one of its own
 * sub-categories (a loop), and the tree no deeper than CATEGORY_MAX_DEPTH.
 */
export function categoryParentProblem(categories: readonly TreeNode[], id: string, parentId: string): string | null {
  if (parentId === id) return 'A category can’t sit under itself.';
  const under = categoryDescendants(categories, id);
  if (under.has(parentId)) return 'A category can’t sit under one of its own sub-categories.';
  const places = categoryPlaces(categories);
  const parentDepth = places.get(parentId)?.depth ?? 1;
  // How many levels this category's own branch takes, counted from it (1 = no sub-categories).
  const myDepth = places.get(id)?.depth ?? 1;
  const branch = Math.max(1, ...[...under].map((d) => (places.get(d)?.depth ?? myDepth) - myDepth + 1));
  if (parentDepth + branch > CATEGORY_MAX_DEPTH) return `Categories go at most ${CATEGORY_MAX_DEPTH} levels deep.`;
  return null;
}

/** Brands (labels such as "Ruby Rd."): promotions can target a brand, and reports group by it. */
export const BrandSchema = z.object({
  id,
  name: z.string().min(1).max(100),
  active: z.boolean(),
  productCount: z.int().min(0),
});
export type Brand = z.infer<typeof BrandSchema>;

export const BrandInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  active: z.boolean().default(true),
});
export type BrandInput = z.infer<typeof BrandInputSchema>;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .default(null)
    .transform((s) => (s ? s : null));

export const VendorSchema = z.object({
  id,
  name: z.string().min(1).max(200),
  contactName: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  accountNumber: z.string().nullable(),
  notes: z.string().nullable(),
  active: z.boolean(),
  productCount: z.int().min(0),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type Vendor = z.infer<typeof VendorSchema>;

export const VendorInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  contactName: optionalText(200),
  email: z
    .union([z.literal(''), z.email().max(254)])
    .nullable()
    .default(null)
    .transform((s) => (s ? s : null)),
  phone: optionalText(40),
  accountNumber: optionalText(64),
  notes: optionalText(2000),
  active: z.boolean().default(true),
});
export type VendorInput = z.infer<typeof VendorInputSchema>;

// ---------- Purchase orders and receiving ----------

/** draft → ordered → partial (some received) → received; draft/ordered may be cancelled. */
export const PO_STATUSES = ['draft', 'ordered', 'partial', 'received', 'cancelled'] as const;
export const PoStatusSchema = z.enum(PO_STATUSES);
export type PoStatus = z.infer<typeof PoStatusSchema>;

export const PurchaseOrderLineInputSchema = z.object({
  variantId: id,
  qtyOrdered: z.int().min(1).max(100_000),
  /** Cost per unit on this order (null = use the item's current cost). */
  unitCostCents: cents.nullable().default(null),
});

export const PurchaseOrderInputSchema = z
  .object({
    vendorId: id.nullable().default(null),
    /** Expected delivery day (YYYY-MM-DD), optional. */
    expectedOn: z.iso.date().nullable().default(null),
    note: z.string().trim().max(2000).nullable().default(null),
    lines: z.array(PurchaseOrderLineInputSchema).max(1000).default([]),
  })
  .refine((po) => new Set(po.lines.map((l) => l.variantId)).size === po.lines.length, {
    message: 'Each item can appear only once on a purchase order',
    path: ['lines'],
  });
export type PurchaseOrderInput = z.infer<typeof PurchaseOrderInputSchema>;

export const PurchaseOrderLineSchema = z.object({
  id,
  variantId: id,
  productId: id,
  name: z.string(),
  sku: z.string(),
  barcode: z.string().nullable(),
  options,
  priceCents: cents,
  qtyOrdered: z.int().min(0),
  qtyReceived: z.int().min(0),
  unitCostCents: cents.nullable(),
});
export type PurchaseOrderLine = z.infer<typeof PurchaseOrderLineSchema>;

export const PurchaseOrderReceiptSchema = z.object({
  id,
  receivedAt: isoDate,
  staffUserId: z.string().nullable(),
  staffName: z.string().nullable(),
  note: z.string().nullable(),
  lines: z.array(z.object({ lineId: id, variantId: id, quantity: z.int(), unitCostCents: cents.nullable() })),
});
export type PurchaseOrderReceipt = z.infer<typeof PurchaseOrderReceiptSchema>;

export const PurchaseOrderSummarySchema = z.object({
  id,
  /** Human-friendly number, e.g. "PO-0012". */
  number: z.string(),
  vendorId: z.string().nullable(),
  vendorName: z.string().nullable(),
  status: PoStatusSchema,
  expectedOn: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
  orderedAt: isoDate.nullable(),
  receivedAt: isoDate.nullable(),
  createdBy: z.string().nullable(),
  lineCount: z.int().min(0),
  qtyOrdered: z.int().min(0),
  qtyReceived: z.int().min(0),
  /** Sum of ordered quantity × unit cost (lines without a cost count as 0). */
  costCents: cents,
});
export type PurchaseOrderSummary = z.infer<typeof PurchaseOrderSummarySchema>;

export const PurchaseOrderSchema = PurchaseOrderSummarySchema.extend({
  lines: z.array(PurchaseOrderLineSchema),
  receipts: z.array(PurchaseOrderReceiptSchema),
});
export type PurchaseOrder = z.infer<typeof PurchaseOrderSchema>;

export const ReceiveInputSchema = z.object({
  lines: z
    .array(
      z.object({
        lineId: id,
        quantity: z.int().min(0).max(100_000),
        /** Actual cost on the delivery; omit to keep the order's cost. */
        unitCostCents: cents.nullable().optional(),
      }),
    )
    .min(1)
    .max(1000),
  note: z.string().trim().max(300).nullable().default(null),
  /** Also set each item's cost to the delivery cost (default yes). */
  updateCosts: z.boolean().default(true),
});
export type ReceiveInput = z.infer<typeof ReceiveInputSchema>;

/** Status of an ordered PO after a delivery. Receiving more than ordered is allowed (vendors ship extras). */
export function purchaseOrderStatusAfterReceiving(lines: readonly { qtyOrdered: number; qtyReceived: number }[]): 'ordered' | 'partial' | 'received' {
  const anyReceived = lines.some((l) => l.qtyReceived > 0);
  const allReceived = lines.length > 0 && lines.every((l) => l.qtyReceived >= l.qtyOrdered);
  return allReceived ? 'received' : anyReceived ? 'partial' : 'ordered';
}

/** Units to suggest when ordering a low item: its reorder quantity, else enough to get back above the alert level. */
export function suggestedOrderQty(item: { onHand: number; reorderPoint: number | null; reorderQty: number | null; onOrder?: number }): number {
  if (item.reorderQty && item.reorderQty > 0) return item.reorderQty;
  const target = (item.reorderPoint ?? 0) + 1;
  return Math.max(1, target - item.onHand - (item.onOrder ?? 0));
}

// ---------- Stock counts ----------

export const STOCK_COUNT_STATUSES = ['open', 'finalized', 'cancelled'] as const;
export const StockCountStatusSchema = z.enum(STOCK_COUNT_STATUSES);
export type StockCountStatus = z.infer<typeof StockCountStatusSchema>;

export const StockCountInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  /** Limit the count to one category (null = whole store). */
  categoryId: id.nullable().default(null),
  /**
   * G-21 (category-scope.ts): with a category, the categories under it count too, at any depth.
   * Absent = false: only items filed directly in it (as counts made before G-21). The back office
   * ticks it for a new count.
   */
  includeSubcategories: z.boolean().default(false),
  /**
   * Full count: items in scope that were never scanned are set to 0 when the count is
   * finalized. Leave off for a partial count (only scanned items change).
   */
  zeroUncounted: z.boolean().default(false),
  note: z.string().trim().max(1000).nullable().default(null),
});
export type StockCountInput = z.infer<typeof StockCountInputSchema>;

/** One scan (USB scanners type the code and press Enter). Negative quantity undoes scans. */
export const StockCountScanSchema = z.object({
  code: z.string().trim().min(1).max(64),
  quantity: z.int().min(-10_000).max(10_000).default(1),
});
export type StockCountScan = z.infer<typeof StockCountScanSchema>;

export const StockCountSetSchema = z.object({ countedQty: z.int().min(0).max(100_000) });

export const StockCountLineSchema = z.object({
  variantId: id,
  productId: id,
  name: z.string(),
  sku: z.string(),
  barcode: z.string().nullable(),
  options,
  costCents: cents.nullable(),
  countedQty: z.int(),
  /** On hand when this item was first scanned (sales after that are not variance). */
  expectedQty: z.int(),
  /** counted − expected. */
  variance: z.int(),
  updatedAt: isoDate,
});
export type StockCountLine = z.infer<typeof StockCountLineSchema>;

export const StockCountSummarySchema = z.object({
  id,
  number: z.string(),
  name: z.string(),
  status: StockCountStatusSchema,
  categoryId: z.string().nullable(),
  categoryName: z.string().nullable(),
  /** The count covers the categories under its category too (G-21); absent = no. */
  includeSubcategories: z.boolean().optional(),
  zeroUncounted: z.boolean(),
  note: z.string().nullable(),
  createdAt: isoDate,
  createdBy: z.string().nullable(),
  finalizedAt: isoDate.nullable(),
  finalizedBy: z.string().nullable(),
  itemsCounted: z.int().min(0),
  unitsCounted: z.int(),
});
export type StockCountSummary = z.infer<typeof StockCountSummarySchema>;

export const StockCountSchema = StockCountSummarySchema.extend({
  lines: z.array(StockCountLineSchema),
  /** Items in scope with stock that nobody scanned yet (set to 0 on finalize when zeroUncounted). */
  uncounted: z.array(
    z.object({ variantId: id, name: z.string(), sku: z.string(), options, onHand: z.int(), costCents: cents.nullable() }),
  ),
  totals: z.object({
    unitsShort: z.int().min(0),
    unitsOver: z.int().min(0),
    /** Net variance at cost (negative = shrinkage), items without a cost count as 0. */
    varianceCostCents: z.int(),
  }),
});
export type StockCount = z.infer<typeof StockCountSchema>;

/** Totals for a count's review screen. */
export function countVarianceTotals(
  lines: readonly { variance: number; costCents: number | null }[],
  uncountedToZero: readonly { onHand: number; costCents: number | null }[] = [],
): { unitsShort: number; unitsOver: number; varianceCostCents: number } {
  let unitsShort = 0;
  let unitsOver = 0;
  let varianceCostCents = 0;
  const add = (variance: number, cost: number | null) => {
    if (variance < 0) unitsShort += -variance;
    else unitsOver += variance;
    varianceCostCents += variance * (cost ?? 0);
  };
  for (const l of lines) add(l.variance, l.costCents);
  for (const u of uncountedToZero) if (u.onHand > 0) add(-u.onHand, u.costCents);
  return { unitsShort, unitsOver, varianceCostCents };
}

// ---------- Register: stock look-up and quick add ----------

export const StockLookupRequestSchema = z.object({ code: z.string().trim().min(1).max(100) });

export const StockLookupItemSchema = z.object({
  variantId: id,
  productId: id,
  name: z.string(),
  sku: z.string(),
  barcode: z.string().nullable(),
  options,
  priceCents: cents,
  onHand: units,
  onOrder: z.int().min(0),
  active: z.boolean(),
  /** True for the item whose barcode/SKU was scanned; its other sizes/colors come with it. */
  matched: z.boolean(),
  /** Final sale (no returns). Optional: older APIs don't send it. */
  finalSale: z.boolean().optional(),
  /** The store doesn't take it back (return-policy.ts). Optional: older APIs don't send it. */
  noReturns: z.boolean().optional(),
  /** Doesn't track stock (a service or fee): show "not tracked" instead of on hand. */
  nonStock: z.boolean().optional(),
  /** Units set aside for customers (X-02): show `setAsideWords`, and `availableUnits` as what can be sold. Sent only when there are some (older APIs never send it). */
  setAside: SetAsideSchema.optional(),
});
export type StockLookupItem = z.infer<typeof StockLookupItemSchema>;

export const StockLookupResponseSchema = z.object({ items: z.array(StockLookupItemSchema) });

export const QuickAddProductSchema = z.object({
  /** Who is logged in at the register. The API checks this person is an active manager or admin. */
  staffUserId: id,
  name: z.string().trim().min(1).max(200),
  priceCents: cents,
  /** Leave empty to have one made up (e.g. "QA-7K2M9P"). */
  sku: z
    .string()
    .trim()
    .max(64)
    .nullable()
    .default(null)
    .transform((s) => (s ? s : null)),
  barcode: z
    .string()
    .trim()
    .max(64)
    .nullable()
    .default(null)
    .transform((s) => (s ? s : null)),
  /** e.g. { size: 'M', color: 'Blue' } */
  options: z.record(z.string().trim().min(1).max(30), z.string().trim().min(1).max(60)).default({}),
  taxClassId: id.nullable().default(null),
  categoryId: id.nullable().default(null),
  vendorId: id.nullable().default(null),
  costCents: cents.nullable().default(null),
  /** Units on the shelf now (recorded as an "Initial stock" adjustment). */
  onHand: z.int().min(0).max(100_000).default(0),
});
export type QuickAddProductInput = z.input<typeof QuickAddProductSchema>;

export const QuickAddProductResponseSchema = z.object({
  productId: id,
  variantId: id,
  name: z.string(),
  sku: z.string(),
  barcode: z.string().nullable(),
  options,
  priceCents: cents,
  taxClassId: z.string().nullable(),
});
export type QuickAddProductResult = z.infer<typeof QuickAddProductResponseSchema>;

// ---------- Reports ----------

export interface InventoryValueReport {
  units: number;
  costCents: number;
  retailCents: number;
  /** In-stock items with no cost entered (their value at cost counts as 0). */
  itemsMissingCost: number;
  byCategory: { categoryId: string | null; name: string; units: number; costCents: number; retailCents: number }[];
  /** The same added up under each top-level category (a sub-category counts in the category it sits under; G-20). */
  byTopCategory?: { categoryId: string | null; name: string; units: number; costCents: number; retailCents: number }[];
}

export interface DeadStockRow {
  variantId: string;
  name: string;
  sku: string;
  options: Record<string, string>;
  onHand: number;
  costCents: number | null;
  valueCents: number;
  /** Last sale of this item (null = never sold since records began). */
  lastSoldAt: string | null;
}

export interface SellThroughRow {
  productId: string;
  name: string;
  /** Units sold in the period (sold items of exchanges included). */
  sold: number;
  /** Units returned in the period. */
  returned: number;
  /** Units received in the period. */
  received: number;
  onHand: number;
  /** (sold − returned) ÷ (sold − returned + on hand now), in basis points (10000 = 100%). Null when nothing to sell. */
  sellThroughBp: number | null;
}

/** Sell-through in basis points: units sold ÷ (units sold + units still on hand). */
export function sellThroughBasisPoints(sold: number, onHand: number): number | null {
  const denominator = sold + Math.max(0, onHand);
  return denominator > 0 ? Math.round((Math.max(0, sold) * 10_000) / denominator) : null;
}

/**
 * Cost of goods and gross margin (GET /v1/reports/margin, managers and admins: it shows costs).
 * Built from the stock ledger: every sale movement records the item's unit cost when the sale
 * syncs, and a return takes back the cost its sale recorded, so later cost changes never
 * rewrite past margins. Integer cents throughout.
 */
export interface MarginMeasures {
  unitsSold: number;
  unitsReturned: number;
  /** Net sales of these items: after discounts, returns subtracted, before tax. */
  netSalesCents: number;
  /** The part of net sales whose items have a cost; margin is worked out on this part only. */
  costedNetSalesCents: number;
  /** Net sales of items with no cost entered: left out of cost of goods and margin (shown, never hidden). */
  uncostedNetSalesCents: number;
  /** Cost of goods sold, returns subtracted. */
  cogsCents: number;
  /** costedNetSalesCents − cogsCents. */
  grossProfitCents: number;
  /** Gross margin in basis points of costed net sales (10000 = 100%); null when that is zero or less. */
  marginBp: number | null;
}

export interface MarginRow extends MarginMeasures {
  /** Category / brand / vendor id, or the variant id for items; null = not set. */
  id: string | null;
  name: string;
  /** Items only. */
  sku?: string;
}

export interface MarginDay {
  date: string;
  netSalesCents: number;
  costedNetSalesCents: number;
  cogsCents: number;
  grossProfitCents: number;
  marginBp: number | null;
}

/** Stock that came in or went out other than by selling, at cost (deliveries, adjustments, counts). */
export interface StockChangeAtCost {
  reason: MovementReason;
  /** Adjustment reason (ADJUST_REASONS) or null. */
  detail: string | null;
  unitsIn: number;
  unitsOut: number;
  costInCents: number;
  costOutCents: number;
  /** Units moved with no cost known (left out of the cost columns). */
  uncostedUnits: number;
}

export interface MarginReport {
  from: string;
  to: string;
  totals: MarginMeasures & {
    /** Shipping, fees and special-order items that aren't catalog products: sales with no stock or cost. */
    otherNetSalesCents: number;
    /** Lines costed at today's cost because their sale synced before costs were recorded with it. */
    estimatedCostLines: number;
  };
  byCategory: MarginRow[];
  /** The same added up under each top-level category (G-20). */
  byTopCategory?: MarginRow[];
  byBrand: MarginRow[];
  byVendor: MarginRow[];
  /** The best sellers by net sales (the CSV lists every item). */
  topItems: MarginRow[];
  /** Items sold in the period (topItems may be fewer). */
  itemCount: number;
  /** Items that sold for less than they cost in the period, largest loss first. */
  belowCost: MarginRow[];
  byDay: MarginDay[];
  stockChanges: StockChangeAtCost[];
}

/** Gross margin in basis points: profit ÷ sales. Null when sales are zero or negative (returns only). */
export function marginBasisPoints(profitCents: number, salesCents: number): number | null {
  return salesCents > 0 ? Math.round((profitCents * 10_000) / salesCents) : null;
}

export function emptyMarginMeasures(): MarginMeasures {
  return { unitsSold: 0, unitsReturned: 0, netSalesCents: 0, costedNetSalesCents: 0, uncostedNetSalesCents: 0, cogsCents: 0, grossProfitCents: 0, marginBp: null };
}

/** Adds `b` into `a` (in place) and works out gross profit and margin again. Returns `a`. */
export function addMarginMeasures(a: MarginMeasures, b: Omit<MarginMeasures, 'grossProfitCents' | 'marginBp'>): MarginMeasures {
  a.unitsSold += b.unitsSold;
  a.unitsReturned += b.unitsReturned;
  a.netSalesCents += b.netSalesCents;
  a.costedNetSalesCents += b.costedNetSalesCents;
  a.uncostedNetSalesCents += b.uncostedNetSalesCents;
  a.cogsCents += b.cogsCents;
  a.grossProfitCents = a.costedNetSalesCents - a.cogsCents;
  a.marginBp = marginBasisPoints(a.grossProfitCents, a.costedNetSalesCents);
  return a;
}

// ---------- Labels ----------

/** Most items one label request (one print) holds, and most labels of one item. */
export const LABEL_ITEMS_MAX = 1000;

export const LabelRequestSchema = z.object({
  items: z.array(z.object({ variantId: id, quantity: z.int().min(1).max(LABEL_ITEMS_MAX) })).min(1).max(LABEL_ITEMS_MAX),
});
export type LabelRequest = z.infer<typeof LabelRequestSchema>;

export const LabelItemSchema = z.object({
  variantId: id,
  name: z.string(),
  sku: z.string(),
  /** What the barcode encodes (the variant barcode, else the SKU); null if neither fits Code 128. */
  barcodeValue: z.string().nullable(),
  options,
  priceCents: cents,
  quantity: z.int().min(1),
  /** The product's brand, for labels that show it (older APIs leave it out). */
  brand: z.string().nullable().optional(),
});
export type LabelItem = z.infer<typeof LabelItemSchema>;

/** Code 128 subset B covers printable ASCII (space to ~). */
const CODE128_PRINTABLE = /^[\x20-\x7e]{1,48}$/;

/** The value to put in a label's barcode: the item's barcode when it has one, else its SKU. The register's scan box finds either. */
export function labelBarcodeValue(v: { barcode: string | null; sku: string }): string | null {
  if (v.barcode && CODE128_PRINTABLE.test(v.barcode)) return v.barcode;
  return CODE128_PRINTABLE.test(v.sku) ? v.sku : null;
}

/**
 * Label stock. Sheet sizes follow Avery's published templates for US Letter (UNVERIFIED by
 * a test print here: print one page on plain paper and hold it over a sheet first; the
 * back office has nudge offsets). Roll labels (DYMO LabelWriter and other label printers)
 * print one label per page through the printer's driver: the page is the label as it reads,
 * and the driver's paper size is set to that label (DYMO: the paper named by its number).
 * DYMO sizes are DYMO's published ones; not yet test-printed on the store's printer.
 */
export interface LabelPreset {
  id: string;
  name: string;
  kind: 'sheet' | 'roll';
  /** Picker group: DYMO LabelWriter rolls, other label printers, or sheets for an office printer. */
  group: 'dymo' | 'label-printer' | 'sheet';
  /** The paper size to choose in the print dialog / printer driver (roll labels). */
  paperName?: string;
  /**
   * 'stack': name, size/color, code, price top to bottom (default).
   * 'barbell': a jewelry tag with two small printable ends (`areas`): side A price and
   * size/color, side B item name and code as text; the tail between them wraps the item.
   */
  layout?: 'stack' | 'barbell';
  /** Barbell tags: the printable ends inside the label (side A, side B), from its top left corner. */
  areas?: readonly { xIn: number; yIn: number; widthIn: number; heightIn: number }[];
  /** Code printed unless staff choose another: Code 128 barcode, QR code (tiny squares), or none. */
  defaultCode?: LabelCodeType;
  pageWidthIn: number;
  pageHeightIn: number;
  labelWidthIn: number;
  labelHeightIn: number;
  columns: number;
  rows: number;
  marginTopIn: number;
  marginLeftIn: number;
  /** Left edge to left edge of neighbouring labels. */
  pitchXIn: number;
  /** Top edge to top edge of neighbouring rows. */
  pitchYIn: number;
}

/** What a label carries for scanning. */
export const LABEL_CODE_TYPES = ['code128', 'qr', 'none'] as const;
export type LabelCodeType = (typeof LABEL_CODE_TYPES)[number];

/** A roll label: one label per page, the page being the label as it reads. */
const roll = (p: Omit<LabelPreset, 'kind' | 'pageWidthIn' | 'pageHeightIn' | 'columns' | 'rows' | 'marginTopIn' | 'marginLeftIn' | 'pitchXIn' | 'pitchYIn'>): LabelPreset => ({
  kind: 'roll',
  pageWidthIn: p.labelWidthIn,
  pageHeightIn: p.labelHeightIn,
  columns: 1,
  rows: 1,
  marginTopIn: 0,
  marginLeftIn: 0,
  pitchXIn: p.labelWidthIn,
  pitchYIn: p.labelHeightIn,
  ...p,
});

/** First = the default: DYMO 30336 is what the store prints on today (its old label page's default). */
export const LABEL_PRESETS: readonly LabelPreset[] = [
  roll({
    id: 'dymo-30336',
    name: 'DYMO 30336 (1" × 2⅛", small multipurpose)',
    group: 'dymo',
    paperName: '30336',
    labelWidthIn: 2.125,
    labelHeightIn: 1,
    defaultCode: 'code128',
  }),
  roll({
    id: 'dymo-30252',
    name: 'DYMO 30252 (1⅛" × 3½", address)',
    group: 'dymo',
    paperName: '30252',
    labelWidthIn: 3.5,
    labelHeightIn: 1.125,
    defaultCode: 'code128',
  }),
  roll({
    // Too narrow for a readable Code 128 of a long SKU: QR by default (the store's old page did the same).
    id: 'dymo-30332',
    name: 'DYMO 30332 (1" × 1", square)',
    group: 'dymo',
    paperName: '30332',
    labelWidthIn: 1,
    labelHeightIn: 1,
    defaultCode: 'qr',
  }),
  roll({
    // Barbell jewelry tag: 7/16" × 2-1/8" overall, a 3/8" × 3/4" printable end on each side of
    // the tail (DYMO's published sizes; the ends' exact position is UNVERIFIED by a test print:
    // use the nudge offsets if the print is off the ends).
    id: 'dymo-30299',
    name: 'DYMO 30299 (jewelry tag, two ⅜" × ¾" sides)',
    group: 'dymo',
    paperName: '30299',
    labelWidthIn: 2.125,
    labelHeightIn: 0.4375,
    layout: 'barbell',
    areas: [
      { xIn: 0, yIn: 0.03125, widthIn: 0.75, heightIn: 0.375 },
      { xIn: 1.375, yIn: 0.03125, widthIn: 0.75, heightIn: 0.375 },
    ],
    defaultCode: 'none',
  }),
  {
    id: 'thermal-2.25x1.25',
    name: 'Thermal label printer 2.25" × 1.25"',
    kind: 'roll',
    group: 'label-printer',
    pageWidthIn: 2.25,
    pageHeightIn: 1.25,
    labelWidthIn: 2.25,
    labelHeightIn: 1.25,
    columns: 1,
    rows: 1,
    marginTopIn: 0,
    marginLeftIn: 0,
    pitchXIn: 2.25,
    pitchYIn: 1.25,
  },
  {
    id: 'thermal-2x1',
    name: 'Thermal label printer 2" × 1"',
    kind: 'roll',
    group: 'label-printer',
    pageWidthIn: 2,
    pageHeightIn: 1,
    labelWidthIn: 2,
    labelHeightIn: 1,
    columns: 1,
    rows: 1,
    marginTopIn: 0,
    marginLeftIn: 0,
    pitchXIn: 2,
    pitchYIn: 1,
  },
  {
    id: 'avery-5160',
    name: 'Avery 5160 / 8160 (30 per sheet, 1" × 2⅝")',
    kind: 'sheet',
    group: 'sheet',
    pageWidthIn: 8.5,
    pageHeightIn: 11,
    labelWidthIn: 2.625,
    labelHeightIn: 1,
    columns: 3,
    rows: 10,
    marginTopIn: 0.5,
    marginLeftIn: 0.1875,
    pitchXIn: 2.75,
    pitchYIn: 1,
  },
  {
    id: 'avery-5195',
    name: 'Avery 5195 / 8195 (60 per sheet, ⅔" × 1¾")',
    kind: 'sheet',
    group: 'sheet',
    pageWidthIn: 8.5,
    pageHeightIn: 11,
    labelWidthIn: 1.75,
    labelHeightIn: 2 / 3,
    columns: 4,
    rows: 15,
    marginTopIn: 0.5,
    marginLeftIn: 0.28125,
    pitchXIn: 2.0625,
    pitchYIn: 2 / 3,
  },
  {
    id: 'avery-5167',
    name: 'Avery 5167 / 8167 (80 per sheet, ½" × 1¾")',
    kind: 'sheet',
    group: 'sheet',
    pageWidthIn: 8.5,
    pageHeightIn: 11,
    labelWidthIn: 1.75,
    labelHeightIn: 0.5,
    columns: 4,
    rows: 20,
    marginTopIn: 0.5,
    marginLeftIn: 0.28125,
    pitchXIn: 2.0625,
    pitchYIn: 0.5,
  },
  {
    id: 'avery-5163',
    name: 'Avery 5163 / 8163 (10 per sheet, 2" × 4")',
    kind: 'sheet',
    group: 'sheet',
    pageWidthIn: 8.5,
    pageHeightIn: 11,
    labelWidthIn: 4,
    labelHeightIn: 2,
    columns: 2,
    rows: 5,
    marginTopIn: 0.5,
    marginLeftIn: 0.15625,
    pitchXIn: 4.1875,
    pitchYIn: 2,
  },
];

export interface LabelPosition {
  /** Index into the expanded label list. */
  index: number;
  row: number;
  column: number;
  /** Top-left corner on the page, in inches. */
  xIn: number;
  yIn: number;
}

/**
 * Places `count` labels on pages. `skip` leaves the first labels of the first sheet empty
 * so a partly used sheet can be fed again (ignored for roll labels).
 */
export function layoutLabels(preset: LabelPreset, count: number, skip = 0): LabelPosition[][] {
  const perPage = Math.max(1, preset.columns * preset.rows);
  const offset = preset.kind === 'roll' ? 0 : Math.max(0, Math.min(Math.floor(skip) || 0, perPage - 1));
  const pages: LabelPosition[][] = [];
  for (let index = 0; index < count; index++) {
    const slot = index + offset;
    const page = Math.floor(slot / perPage);
    const within = slot % perPage;
    const row = Math.floor(within / preset.columns);
    const column = within % preset.columns;
    (pages[page] ??= []).push({
      index,
      row,
      column,
      xIn: preset.marginLeftIn + column * preset.pitchXIn,
      yIn: preset.marginTopIn + row * preset.pitchYIn,
    });
  }
  return pages;
}

/** One entry per physical label (an item with quantity 3 appears 3 times). */
export function expandLabels<T extends { quantity: number }>(items: readonly T[]): T[] {
  return items.flatMap((i) => Array.from({ length: Math.max(0, Math.floor(i.quantity)) }, () => i));
}

/** "Linen Dress" + { size: 'M', color: 'Blue' } → "Linen Dress (M / Blue)", the register's naming. */
export function variantDisplayName(name: string, opts: Record<string, string>): string {
  const o = Object.values(opts).filter(Boolean).join(' / ');
  return o ? `${name} (${o})` : name;
}
