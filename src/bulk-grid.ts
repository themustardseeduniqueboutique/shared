import { z } from 'zod';
import { BULK_MAX_ITEMS, BulkEditFilterSchema } from './bulk-edit.js';
import { DEFAULT_PRODUCT_SORT, ProductSortSchema } from './product-list.js';
import { WeightGramsSchema } from './website-catalog.js';

/**
 * Edit in a grid (X-49 step 3, owner D73): the products a filter or a selection gives, as a
 * spreadsheet with one row per item, saved as ONE bulk edit batch however many rows changed
 * (preview first; Activity; undo for 30 days, as any bulk edit). A product's columns (name, weight,
 * category, vendor, brand, tax class, website, final sale, points, returns) are the same on every row of that
 * product; an item's columns (SKU, barcode, price, cost) are its own.
 *
 * The grid loads its rows a block at a time as they come into view, keeps every change until it is
 * saved, and sends only the cells that changed, each with the value it showed when it loaded, so the
 * API can refuse a cell somebody else changed since (never overwriting their change).
 */

const id = z.string().min(1).max(64);
const cents = z.int().min(0).max(100_000_000);

/** Rows the grid loads in one request. A product's items are never split between two loads. */
export const GRID_BLOCK_ROWS = 500;
/** Most items one grid opens, and so one save changes (as many as one bulk edit changes). */
export const GRID_MAX_ITEMS = BULK_MAX_ITEMS;
/**
 * Largest preview or save the API reads, in bytes. Above any real save: 20,000 changed prices come
 * to about 2 MB, and every column of 20,000 products and 20,000 items (200-letter names) to about 29 MB.
 */
export const GRID_SAVE_MAX_BYTES = 32 * 1024 * 1024;

/** The grid's columns, in the order they are shown. */
export const GRID_COLUMNS = [
  'name',
  'sku',
  'barcode',
  'priceCents',
  'costCents',
  'weightGrams',
  'categoryId',
  'vendorId',
  'brandId',
  'taxClassId',
  'onWebsite',
  'finalSale',
  'noPoints',
  'noReturns',
] as const;
export type GridColumn = (typeof GRID_COLUMNS)[number];

/** The product's columns: every item of a product shows (and changes) the same value. */
export const GRID_PRODUCT_COLUMNS = ['name', 'weightGrams', 'categoryId', 'vendorId', 'brandId', 'taxClassId', 'onWebsite', 'finalSale', 'noPoints', 'noReturns'] as const;
export type GridProductColumn = (typeof GRID_PRODUCT_COLUMNS)[number];
/** The item's own columns. */
export const GRID_ITEM_COLUMNS = ['sku', 'barcode', 'priceCents', 'costCents'] as const;
export type GridItemColumn = (typeof GRID_ITEM_COLUMNS)[number];

export const isGridProductColumn = (c: GridColumn): c is GridProductColumn => (GRID_PRODUCT_COLUMNS as readonly string[]).includes(c);

/** Column names as staff read them (headers, problems, the preview). */
export const GRID_COLUMN_LABELS: Record<GridColumn, string> = {
  name: 'Name',
  sku: 'SKU',
  barcode: 'Barcode',
  priceCents: 'Price',
  costCents: 'Cost',
  weightGrams: 'Weight',
  categoryId: 'Category',
  vendorId: 'Vendor',
  brandId: 'Brand',
  taxClassId: 'Tax class',
  onWebsite: 'On website',
  finalSale: 'Final sale',
  noPoints: 'No points',
  noReturns: 'No returns',
};

/** A product's values in the grid. */
export interface GridProductValues {
  name: string;
  weightGrams: number | null;
  categoryId: string | null;
  vendorId: string | null;
  brandId: string | null;
  taxClassId: string | null;
  onWebsite: boolean;
  finalSale: boolean;
  noPoints: boolean;
  /** Not taken back (food, for one; return-policy.ts). */
  noReturns: boolean;
}

/** An item's values in the grid. */
export interface GridItemValues {
  sku: string;
  barcode: string | null;
  priceCents: number;
  costCents: number | null;
}

/** New product values: the same rules as editing one product. */
export const GridProductChangeSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    /** Whole grams; null clears it. */
    weightGrams: WeightGramsSchema.nullable(),
    categoryId: id.nullable(),
    vendorId: id.nullable(),
    brandId: id.nullable(),
    /** Set only, never cleared (as in a bulk edit): a product with no tax class sells untaxed. */
    taxClassId: id,
    onWebsite: z.boolean(),
    finalSale: z.boolean(),
    noPoints: z.boolean(),
    noReturns: z.boolean(),
  })
  .partial()
  .strict();
export type GridProductChange = z.infer<typeof GridProductChangeSchema>;

/** New item values: the same rules as editing one item. */
export const GridItemChangeSchema = z
  .object({
    sku: z.string().trim().min(1).max(64),
    /** null = no barcode. */
    barcode: z.string().trim().min(1).max(64).nullable(),
    priceCents: cents,
    costCents: cents.nullable(),
  })
  .partial()
  .strict();
export type GridItemChange = z.infer<typeof GridItemChangeSchema>;

/** What the grid showed for the changed cells when it loaded (any value the catalog may hold). */
const GridProductShownSchema = z
  .object({
    name: z.string().max(200),
    weightGrams: z.int().nullable(),
    categoryId: id.nullable(),
    vendorId: id.nullable(),
    brandId: id.nullable(),
    taxClassId: id.nullable(),
    onWebsite: z.boolean(),
    finalSale: z.boolean(),
    noPoints: z.boolean(),
    noReturns: z.boolean(),
  })
  .partial()
  .strict();
const GridItemShownSchema = z
  .object({ sku: z.string().max(64), barcode: z.string().max(64).nullable(), priceCents: z.int(), costCents: z.int().nullable() })
  .partial()
  .strict();

export const GridProductEditSchema = z.object({ productId: id, shown: GridProductShownSchema, change: GridProductChangeSchema });
export type GridProductEdit = z.infer<typeof GridProductEditSchema>;
export const GridItemEditSchema = z.object({ variantId: id, shown: GridItemShownSchema, change: GridItemChangeSchema });
export type GridItemEdit = z.infer<typeof GridItemEditSchema>;

const GridSaveFields = {
  products: z.array(GridProductEditSchema).max(GRID_MAX_ITEMS).default([]),
  items: z.array(GridItemEditSchema).max(GRID_MAX_ITEMS).default([]),
};

/** Every edit changes something, says what it showed for each changed cell, and names its product or item once. */
function checkGridSave(save: { products: GridProductEdit[]; items: GridItemEdit[] }, ctx: z.RefinementCtx) {
  if (!save.products.length && !save.items.length) ctx.addIssue({ code: 'custom', message: 'Change a cell first.', path: ['products'] });
  const once = (list: string[], path: 'products' | 'items') => {
    if (new Set(list).size !== list.length) ctx.addIssue({ code: 'custom', message: `${path === 'products' ? 'A product' : 'An item'} is listed twice.`, path: [path] });
  };
  once(
    save.products.map((p) => p.productId),
    'products',
  );
  once(
    save.items.map((i) => i.variantId),
    'items',
  );
  const check = (edits: { shown: Record<string, unknown>; change: Record<string, unknown> }[], path: 'products' | 'items') =>
    edits.forEach((e, n) => {
      const fields = Object.keys(e.change);
      if (!fields.length) ctx.addIssue({ code: 'custom', message: 'An edit changes nothing.', path: [path, n, 'change'] });
      for (const f of fields) if (!(f in e.shown)) ctx.addIssue({ code: 'custom', message: `Send what the grid showed for ${f}.`, path: [path, n, 'shown', f] });
    });
  check(save.products, 'products');
  check(save.items, 'items');
}

/** POST /bulk-edits/grid/preview: the grid's changed cells (all of them: one save is one batch). */
export const GridSaveSchema = z.object(GridSaveFields).superRefine(checkGridSave);
export type GridSave = z.infer<typeof GridSaveSchema>;

/** POST /bulk-edits/grid: the same, with the preview's token (refused if what would change has changed since). */
export const GridApplySchema = z.object({ ...GridSaveFields, token: z.string().min(8).max(128) }).superRefine(checkGridSave);
export type GridApply = z.infer<typeof GridApplySchema>;

/** POST /bulk-edits/grid/products: which products a grid opens (a filter, narrowed to ticked products or not), in the list's order. */
export const GridProductsRequestSchema = z.object({
  filter: BulkEditFilterSchema,
  sort: ProductSortSchema.default(DEFAULT_PRODUCT_SORT),
});
export type GridProductsRequest = z.infer<typeof GridProductsRequestSchema>;

/**
 * The answer: the products in order with how many of their items the filter matches (the grid's
 * rows), kept by the grid while it is open, so a save that moves a product in the list's order (or
 * out of the filter) never makes the next block skip or repeat one.
 */
export interface GridProducts {
  products: { id: string; items: number }[];
  /** Rows in all. */
  items: number;
}

/** POST /bulk-edits/grid/rows: one block's products (the ids in order, from GridProducts). */
export const GridRowsRequestSchema = z.object({
  filter: BulkEditFilterSchema,
  productIds: z.array(id).min(1).max(GRID_BLOCK_ROWS),
});
export type GridRowsRequest = z.infer<typeof GridRowsRequestSchema>;

/** Why a cell can't be saved, found against the catalog as it is now. */
export const GRID_PROBLEMS = [
  'changed_since',
  'gone',
  'sku_taken',
  'sku_repeated',
  'barcode_taken',
  'barcode_repeated',
  'unknown_category',
  'unknown_vendor',
  'unknown_brand',
  'unknown_tax_class',
] as const;
export type GridProblemCode = (typeof GRID_PROBLEMS)[number];

export interface GridProblem {
  entity: 'product' | 'item';
  /** The product's or the item's id. */
  id: string;
  column: GridColumn;
  problem: GridProblemCode;
  /** What happened and what to do, in words. */
  message: string;
}

/** The answer to a preview. */
export interface GridPreview {
  /** Cells that can't be saved as they are; nothing is saved until there are none. */
  problems: GridProblem[];
  totals: {
    /** Products and items that change. */
    products: number;
    items: number;
    /** Cells that change (a product's cell counts once, however many rows show it). */
    cells: number;
    /** Items whose price changes. */
    prices: number;
    /** Items that would sell below their cost after the save. */
    belowCost: number;
    /** Cells that already hold the new value (somebody made the same change): left alone. */
    alreadySet: number;
    /** The columns whose cells change, in the grid's order (an API from before 2026-12-14 leaves it out). */
    columns?: GridColumn[];
  };
  /** Send back with the save; empty while there are problems. */
  token: string;
}

/**
 * The key two SKUs or barcodes are compared by: trimmed, without case or accents (the catalog's
 * text comparison ignores both, so "abc-1" and "ABC-1" are the same SKU).
 */
export function gridCodeKey(code: string): string {
  return code.trim().normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

/** "SKU, price and category": the columns in the grid's order, in words ('' for none). */
export function gridColumnWords(columns: readonly GridColumn[]): string {
  const words = GRID_COLUMNS.filter((c) => columns.includes(c)).map((c) => (c === 'sku' ? 'SKU' : GRID_COLUMN_LABELS[c].toLowerCase()));
  return words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** "Edited in a grid: price, SKU and category · 5 products, 7 items" (the batch's description in Activity). */
export function describeGridSave(columns: readonly GridColumn[], products: number, items: number): string {
  const list = gridColumnWords(columns) || 'nothing';
  const count = (n: number, one: string) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;
  const parts = [products ? count(products, 'product') : '', items ? count(items, 'item') : ''].filter(Boolean);
  return `Edited in a grid: ${list} · ${parts.join(', ')}`.slice(0, 300);
}
