import { z } from 'zod';
import { BulkEditFilterSchema, ITEM_GRADES, PRODUCT_PROBLEMS, type BulkEditFilter, type ProductStatus } from './bulk-edit.js';
import type { Product, Variant } from './schemas.js';

/**
 * The Products page's list (X-49, owner D73: "Products in backoffice need to be able to be
 * filtered easily and ability for bulk edits"). It filters with the bulk edit filter, so the rows a
 * list shows are the items a bulk edit from it changes; sorts by name, SKU, price, stock or when
 * added; and keeps the filter in the page's address, so a refresh or a shared link shows the same
 * list. Managers save filters as views, shared by the whole store.
 */

export const PRODUCT_SORT_KEYS = ['name', 'sku', 'price', 'stock', 'added'] as const;
export type ProductSortKey = (typeof PRODUCT_SORT_KEYS)[number];
export const PRODUCT_SORT_DIRS = ['asc', 'desc'] as const;
export type ProductSortDir = (typeof PRODUCT_SORT_DIRS)[number];

/**
 * How a list is sorted. A product with several items sorts by its first SKU, its lowest price
 * (highest when high to low) and the stock of its items together, counting the items the filter
 * matches. Ties keep a fixed order, so "Show more" never repeats or skips a product.
 */
export const ProductSortSchema = z.object({
  by: z.enum(PRODUCT_SORT_KEYS).default('name'),
  dir: z.enum(PRODUCT_SORT_DIRS).default('asc'),
});
export type ProductSort = z.infer<typeof ProductSortSchema>;
export const DEFAULT_PRODUCT_SORT: ProductSort = { by: 'name', dir: 'asc' };

/** One item in a list row: the item, with how many are in stock (null: the product doesn't track stock). */
export type ProductListVariant = Variant & {
  onHand: number | null;
  /** The filter matches this item (a change made from the list changes only the items it matches). */
  matched: boolean;
};

/** One row of the list: a product with all its items. */
export type ProductListItem = Product & {
  /** When the product was added. */
  createdAt: string;
  variants: ProductListVariant[];
  /** How many of its items the filter matches (a change made from the list changes only those). */
  matchedItems: number;
};

/** GET /products?withTotal=true: one page, and how many products and items match in all. */
export interface ProductListPage {
  products: ProductListItem[];
  total: number;
  totalItems: number;
}

// ------------------------------------------------------------------------------ The address

/** A category, brand, vendor or tax class of "none" in an address (the filter's null). */
export const NONE_PARAM = 'none';

const ID_FIELDS = ['categoryId', 'brandId', 'vendorId', 'taxClassId'] as const;
const BOOL_FIELDS = ['includeSubcategories', 'finalSale', 'onSalePriceList', 'noPoints', 'noReturns', 'noDiscounts', 'nonStock', 'onWebsite', 'shipRestricted', 'missingWeight', 'includeInactive'] as const;
/** Written to an address (includeInactive is read from old links, and written as status). */
const WRITE_BOOL_FIELDS = BOOL_FIELDS.filter((k) => k !== 'includeInactive');
const CENTS_FIELDS = ['priceMinCents', 'priceMaxCents', 'costMinCents', 'costMaxCents'] as const;
const TEXT_FIELDS = ['q', 'addedFrom', 'addedTo'] as const;
const ENUM_FIELDS = ['stock', 'status'] as const;

/** The filter fields an address can carry (picked rows are never in an address). */
export const PRODUCT_QUERY_FIELDS = [...TEXT_FIELDS, ...ID_FIELDS, ...BOOL_FIELDS, ...CENTS_FIELDS, ...ENUM_FIELDS, 'problems', 'grades'] as const;

/** For sale, archived or both: `status` when given, else from `includeInactive` (default: for sale). */
export function productStatusOf(filter: Pick<Partial<BulkEditFilter>, 'status' | 'includeInactive'>): ProductStatus {
  return filter.status ?? (filter.includeInactive ? 'all' : 'active');
}

/**
 * The filter and sort as address parameters (the Products page's link, and GET /products). Leaves
 * out what is the default anyway (stock "any", for sale only, sorted by name A to Z), and writes
 * the same filter the same way every time (so two links can be compared as text). GET /products
 * lists every product when no status is given (as it did before filters): set `status` for it.
 */
export function productQueryParams(filter: Partial<BulkEditFilter>, sort?: Partial<ProductSort>): URLSearchParams {
  const p = new URLSearchParams();
  for (const k of TEXT_FIELDS) {
    const v = filter[k];
    if (v) p.set(k, v);
  }
  for (const k of ID_FIELDS) {
    const v = filter[k];
    if (v !== undefined) p.set(k, v === null ? NONE_PARAM : v);
  }
  for (const k of WRITE_BOOL_FIELDS) {
    const v = filter[k];
    if (v !== undefined) p.set(k, v ? 'true' : 'false');
  }
  for (const k of CENTS_FIELDS) {
    const v = filter[k];
    if (v !== undefined) p.set(k, String(v));
  }
  if (filter.stock && filter.stock !== 'any') p.set('stock', filter.stock);
  const status = productStatusOf(filter);
  if (status !== 'active') p.set('status', status);
  const problems = PRODUCT_PROBLEMS.filter((k) => filter.problems?.includes(k));
  if (problems.length) p.set('problems', problems.join(','));
  const grades = ITEM_GRADES.filter((k) => filter.grades?.includes(k));
  if (grades.length) p.set('grades', grades.join(','));
  const by = sort?.by ?? DEFAULT_PRODUCT_SORT.by;
  const dir = sort?.dir ?? DEFAULT_PRODUCT_SORT.dir;
  if (by !== DEFAULT_PRODUCT_SORT.by || dir !== DEFAULT_PRODUCT_SORT.dir) {
    p.set('sort', by);
    p.set('dir', dir);
  }
  return p;
}

type QueryInput = URLSearchParams | Record<string, unknown>;
const read = (q: QueryInput, k: string): string | undefined => {
  const v = q instanceof URLSearchParams ? q.get(k) : q[k];
  if (v === undefined || v === null) return undefined;
  return Array.isArray(v) ? (v.length ? String(v[v.length - 1]) : undefined) : String(v);
};

/**
 * Reads a filter and sort back from address parameters. A value that isn't valid is left out and
 * its parameter named in `invalid` (the API refuses such a request; the page just ignores it, so an
 * old or mistyped link still opens). Parameters it doesn't know are ignored.
 */
export function parseProductQuery(q: QueryInput): { filter: BulkEditFilter; sort: ProductSort; invalid: string[] } {
  const shape = BulkEditFilterSchema.shape;
  const raw: Record<string, unknown> = {};
  const invalid: string[] = [];
  const take = (k: keyof typeof shape, value: unknown) => {
    const r = shape[k].safeParse(value);
    if (r.success) raw[k] = r.data;
    else invalid.push(k);
  };
  for (const k of TEXT_FIELDS) {
    const v = read(q, k);
    if (v !== undefined && v.trim() !== '') take(k, v);
  }
  for (const k of ID_FIELDS) {
    const v = read(q, k);
    if (v !== undefined && v !== '') take(k, v === NONE_PARAM ? null : v);
  }
  for (const k of BOOL_FIELDS) {
    const v = read(q, k);
    if (v === undefined || v === '') continue;
    if (v === 'true' || v === '1') raw[k] = true;
    else if (v === 'false' || v === '0') raw[k] = false;
    else invalid.push(k);
  }
  for (const k of CENTS_FIELDS) {
    const v = read(q, k);
    if (v === undefined || v === '') continue;
    if (/^\d{1,9}$/.test(v)) take(k, Number(v));
    else invalid.push(k);
  }
  for (const k of ENUM_FIELDS) {
    const v = read(q, k);
    if (v !== undefined && v !== '') take(k, v);
  }
  for (const k of ['problems', 'grades'] as const) {
    const v = read(q, k);
    if (v !== undefined && v !== '') take(k, [...new Set(v.split(',').map((s) => s.trim()).filter(Boolean))]);
  }
  const filter = BulkEditFilterSchema.parse(raw);
  const by = read(q, 'sort');
  const dir = read(q, 'dir');
  const s = ProductSortSchema.safeParse({ by: by || undefined, dir: dir || undefined });
  if (!s.success) invalid.push(by && !(PRODUCT_SORT_KEYS as readonly string[]).includes(by) ? 'sort' : 'dir');
  return { filter, sort: s.success ? s.data : { ...DEFAULT_PRODUCT_SORT }, invalid };
}

// ------------------------------------------------------------------------------ Saved views

/** Views a store can save (tabs on the Products page). */
export const PRODUCT_VIEWS_MAX = 50;

/** What a view keeps: the filter (never picked rows) and the sort. */
export const ProductViewFilterSchema = BulkEditFilterSchema.omit({ variantIds: true, productIds: true });
export type ProductViewFilter = z.infer<typeof ProductViewFilterSchema>;

export const ProductViewInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  filter: ProductViewFilterSchema,
  sort: ProductSortSchema.default(DEFAULT_PRODUCT_SORT),
});
export type ProductViewInput = z.infer<typeof ProductViewInputSchema>;

/** A view every store has: the first tabs on the Products page (a saved view can't take one of their names). */
export interface BuiltInProductView {
  key: string;
  name: string;
  filter: Partial<ProductViewFilter>;
}

export const PRODUCT_BUILT_IN_VIEWS: readonly BuiltInProductView[] = [
  { key: 'all', name: 'All', filter: {} },
  { key: 'low-stock', name: 'Low stock', filter: { stock: 'low' } },
  { key: 'out-of-stock', name: 'Out of stock', filter: { stock: 'out' } },
  /** On the website with no shipping weight (the website needs one to charge shipping). */
  { key: 'needs-weight', name: 'Needs a weight', filter: { onWebsite: true, missingWeight: true } },
  { key: 'needs-attention', name: 'Needs attention', filter: { problems: [...PRODUCT_PROBLEMS] } },
];

/**
 * Three lists to go through before clearance prices are ticked Final Sale: items whose price, Final sale mark and No
 * points mark don't agree. Links to the Products list; nothing changes by looking.
 */
export const PRODUCT_CLEARANCE_CHECKS: readonly BuiltInProductView[] = [
  { key: 'on-list-not-final', name: 'On a sale price list, not Final sale', filter: { onSalePriceList: true, finalSale: false } },
  { key: 'final-not-on-list', name: 'Final sale, not on a sale price list', filter: { onSalePriceList: false, finalSale: true } },
  { key: 'no-points-neither', name: 'No points, but neither of those', filter: { onSalePriceList: false, finalSale: false, noPoints: true } },
];

/** A saved view: every manager sees the same ones. */
export interface ProductView {
  id: string;
  name: string;
  filter: ProductViewFilter;
  sort: ProductSort;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}
