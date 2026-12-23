import { describe, expect, it } from 'vitest';
import {
  GRID_COLUMNS,
  GRID_COLUMN_LABELS,
  GRID_BLOCK_ROWS,
  GRID_ITEM_COLUMNS,
  GRID_MAX_ITEMS,
  GRID_PRODUCT_COLUMNS,
  GRID_SAVE_MAX_BYTES,
  GridApplySchema,
  GridProductsRequestSchema,
  GridRowsRequestSchema,
  GridSaveSchema,
  describeGridSave,
  gridCodeKey,
  gridColumnWords,
  isGridProductColumn,
} from '../src/index.js';

const product = (over: Record<string, unknown> = {}) => ({ productId: 'p1', shown: { name: 'Linen Dress' }, change: { name: 'Linen Dress, blue' }, ...over });
const item = (over: Record<string, unknown> = {}) => ({ variantId: 'v1', shown: { priceCents: 4000 }, change: { priceCents: 3500 }, ...over });
const issues = (r: { success: boolean; error?: { issues: { message: string }[] } }) => (r.success ? [] : r.error!.issues.map((i) => i.message));

describe('the grid columns (X-49 step 3)', () => {
  it('splits every column into the product\'s or the item\'s, once', () => {
    expect([...GRID_PRODUCT_COLUMNS, ...GRID_ITEM_COLUMNS].sort()).toEqual([...GRID_COLUMNS].sort());
    expect(new Set([...GRID_PRODUCT_COLUMNS, ...GRID_ITEM_COLUMNS]).size).toBe(GRID_COLUMNS.length);
    expect(GRID_COLUMNS.filter(isGridProductColumn)).toEqual([...GRID_PRODUCT_COLUMNS].sort((a, b) => GRID_COLUMNS.indexOf(a) - GRID_COLUMNS.indexOf(b)));
    expect(GRID_COLUMNS.every((c) => GRID_COLUMN_LABELS[c].length > 0)).toBe(true);
  });
});

describe('GridSaveSchema', () => {
  it('takes the changed cells of products and items, trimming text', () => {
    const r = GridSaveSchema.parse({
      products: [product({ change: { name: '  Linen Dress, blue ', taxClassId: 'tc1', weightGrams: null } , shown: { name: 'Linen Dress', taxClassId: null, weightGrams: 300 } })],
      items: [item({ change: { sku: ' LD-1 ', barcode: null, priceCents: 0, costCents: null }, shown: { sku: 'LD1', barcode: '0123', priceCents: 4000, costCents: 1200 } })],
    });
    expect(r.products[0]!.change).toEqual({ name: 'Linen Dress, blue', taxClassId: 'tc1', weightGrams: null });
    expect(r.items[0]!.change).toEqual({ sku: 'LD-1', barcode: null, priceCents: 0, costCents: null });
  });

  it('defaults a missing list to none (a save of items only, or of products only)', () => {
    expect(GridSaveSchema.parse({ items: [item()] }).products).toEqual([]);
    expect(GridSaveSchema.parse({ products: [product()] }).items).toEqual([]);
  });

  it('refuses a save that changes nothing', () => {
    expect(issues(GridSaveSchema.safeParse({}))).toContain('Change a cell first.');
    expect(issues(GridSaveSchema.safeParse({ products: [product({ change: {}, shown: {} })] }))).toContain('An edit changes nothing.');
  });

  it('needs what the grid showed for every changed cell (to catch a change made since)', () => {
    expect(issues(GridSaveSchema.safeParse({ items: [item({ shown: {} })] }))).toContain('Send what the grid showed for priceCents.');
    expect(GridSaveSchema.safeParse({ items: [item({ shown: { priceCents: 4000, sku: 'X' } })] }).success).toBe(true);
  });

  it('refuses a product or an item listed twice', () => {
    expect(issues(GridSaveSchema.safeParse({ products: [product(), product()] }))).toContain('A product is listed twice.');
    expect(issues(GridSaveSchema.safeParse({ items: [item(), item()] }))).toContain('An item is listed twice.');
  });

  it('keeps the rules of editing one product: a name, an SKU, money in cents, a tax class set (never cleared)', () => {
    expect(GridSaveSchema.safeParse({ products: [product({ change: { name: '   ' } })] }).success).toBe(false);
    expect(GridSaveSchema.safeParse({ products: [product({ change: { name: 'x'.repeat(201) } })] }).success).toBe(false);
    expect(GridSaveSchema.safeParse({ items: [item({ change: { sku: ' ' }, shown: { sku: 'A' } })] }).success).toBe(false);
    expect(GridSaveSchema.safeParse({ items: [item({ change: { sku: 'x'.repeat(65) }, shown: { sku: 'A' } })] }).success).toBe(false);
    expect(GridSaveSchema.safeParse({ items: [item({ change: { barcode: '' }, shown: { barcode: null } })] }).success).toBe(false);
    expect(GridSaveSchema.safeParse({ items: [item({ change: { priceCents: -1 } })] }).success).toBe(false);
    expect(GridSaveSchema.safeParse({ items: [item({ change: { priceCents: 12.5 } })] }).success).toBe(false);
    expect(GridSaveSchema.safeParse({ products: [product({ change: { taxClassId: null }, shown: { taxClassId: 'tc1' } })] }).success).toBe(false);
    expect(GridSaveSchema.safeParse({ products: [product({ change: { weightGrams: 0 }, shown: { weightGrams: null } })] }).success).toBe(false);
  });

  it('refuses a column the grid does not have', () => {
    expect(GridSaveSchema.safeParse({ products: [product({ change: { active: false }, shown: { active: true } })] }).success).toBe(false);
    expect(GridSaveSchema.safeParse({ items: [item({ change: { options: {} }, shown: { options: {} } })] }).success).toBe(false);
  });

  it(`saves the whole grid at once: up to ${GRID_MAX_ITEMS} products and ${GRID_MAX_ITEMS} items`, () => {
    const items = (n: number) => Array.from({ length: n }, (_, i) => item({ variantId: `v${i}` }));
    const products = (n: number) => Array.from({ length: n }, (_, i) => product({ productId: `p${i}` }));
    expect(GRID_MAX_ITEMS).toBeGreaterThan(GRID_BLOCK_ROWS);
    expect(GridSaveSchema.safeParse({ items: items(GRID_MAX_ITEMS), products: products(GRID_MAX_ITEMS) }).success).toBe(true);
    expect(GridSaveSchema.safeParse({ items: items(GRID_MAX_ITEMS + 1) }).success).toBe(false);
    expect(GridSaveSchema.safeParse({ products: products(GRID_MAX_ITEMS + 1) }).success).toBe(false);
  });

  it('a save of every price in the biggest grid is well inside what the API reads', () => {
    const items = Array.from({ length: GRID_MAX_ITEMS }, (_, i) => item({ variantId: `variant-${String(i).padStart(30, '0')}` }));
    expect(new TextEncoder().encode(JSON.stringify({ items, token: 'abcdef0123456789abcdef0123456789' })).length).toBeLessThan(GRID_SAVE_MAX_BYTES / 8);
  });

  it('applies with the preview\'s token, and the same checks', () => {
    expect(GridApplySchema.safeParse({ items: [item()] }).success).toBe(false);
    expect(GridApplySchema.parse({ items: [item()], token: 'abcdef0123456789' }).token).toBe('abcdef0123456789');
    expect(issues(GridApplySchema.safeParse({ token: 'abcdef0123456789' }))).toContain('Change a cell first.');
  });
});

describe('what a grid opens', () => {
  it('sorts as the list does unless told (name, A to Z)', () => {
    expect(GridProductsRequestSchema.parse({ filter: {} }).sort).toEqual({ by: 'name', dir: 'asc' });
    expect(GridProductsRequestSchema.parse({ filter: {}, sort: { by: 'price', dir: 'desc' } }).sort).toEqual({ by: 'price', dir: 'desc' });
  });

  it(`loads a block of up to ${GRID_BLOCK_ROWS} products at a time`, () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${i}`);
    expect(GridRowsRequestSchema.safeParse({ filter: {}, productIds: ids(GRID_BLOCK_ROWS) }).success).toBe(true);
    expect(GridRowsRequestSchema.safeParse({ filter: {}, productIds: ids(GRID_BLOCK_ROWS + 1) }).success).toBe(false);
    expect(GridRowsRequestSchema.safeParse({ filter: {}, productIds: [] }).success).toBe(false);
  });
});

describe('gridCodeKey', () => {
  it('compares SKUs and barcodes without spaces round them, case or accents', () => {
    expect(gridCodeKey(' abc-1 ')).toBe(gridCodeKey('ABC-1'));
    expect(gridCodeKey('Café')).toBe(gridCodeKey('CAFE'));
    expect(gridCodeKey('ABC-1')).not.toBe(gridCodeKey('ABC-2'));
    expect(gridCodeKey('AB C')).not.toBe(gridCodeKey('ABC'));
  });
});

describe('describeGridSave', () => {
  it('names the columns in the grid\'s order, then what changed', () => {
    expect(describeGridSave(['categoryId', 'priceCents', 'sku'], 5, 7)).toBe('Edited in a grid: SKU, price and category · 5 products, 7 items');
    expect(describeGridSave(['name'], 1, 0)).toBe('Edited in a grid: name · 1 product');
    expect(describeGridSave(['costCents', 'barcode'], 0, 1)).toBe('Edited in a grid: barcode and cost · 1 item');
    expect(describeGridSave(['onWebsite', 'finalSale', 'noPoints', 'taxClassId'], 1200, 1300)).toBe(
      'Edited in a grid: tax class, on website, final sale and no points · 1,200 products, 1,300 items',
    );
  });

  it('gives the columns alone in words, for the preview before a save', () => {
    expect(gridColumnWords(['weightGrams', 'priceCents', 'finalSale', 'costCents', 'categoryId'])).toBe('price, cost, weight, category and final sale');
    expect(gridColumnWords(['noReturns', 'noPoints'])).toBe('no points and no returns');
    expect(gridColumnWords(['barcode'])).toBe('barcode');
    expect(gridColumnWords([])).toBe('');
  });
});
