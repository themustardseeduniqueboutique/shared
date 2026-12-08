import { describe, expect, it } from 'vitest';
import {
  CatalogChangesSchema,
  CATEGORY_TREE_FEATURE,
  PromotionInputSchema,
  PromotionSchema,
  StockCountInputSchema,
  TaxHolidayInputSchema,
  TaxHolidaySchema,
  applyPromotions,
  catalogCategoryTree,
  categoryAncestors,
  categoryCovers,
  holidayLineProblem,
  lineQualifiesForHoliday,
  parentLookup,
  priceCartWithHolidays,
  promotionMatches,
  withSubcategories,
  type CartLineInput,
  type PromotionLine,
  type TaxRate,
} from '../src/index.js';

/**
 * G-21 (owner D66): "Include the categories under it". A made-up tree:
 *   Clothing > Dresses > Maxi,  Clothing > Tops,  Home (top level).
 * Ticked, a rule on Clothing also reaches Dresses, Maxi and Tops; unticked, only items filed
 * directly in Clothing.
 */
const PARENTS = { dresses: 'clothing', maxi: 'dresses', tops: 'clothing' } as const;
const parentOf = parentLookup(PARENTS);
const UPDATED = '2026-12-08T12:00:00.000Z';

describe('the category tree helpers (G-21)', () => {
  it('lists the categories above one, its parent first', () => {
    expect(categoryAncestors('maxi', parentOf)).toEqual(['dresses', 'clothing']);
    expect(categoryAncestors('tops', parentOf)).toEqual(['clothing']);
    expect(categoryAncestors('clothing', parentOf)).toEqual([]);
    expect(categoryAncestors('unknown', parentOf)).toEqual([]);
    expect(categoryAncestors(null, parentOf)).toEqual([]);
    // A Map of rows works the same (top-level ones carry null).
    expect(categoryAncestors('maxi', parentLookup(new Map([['maxi', 'dresses'], ['dresses', 'clothing'], ['clothing', null]])))).toEqual(['dresses', 'clothing']);
  });

  it('stops at a loop in bad data instead of walking forever', () => {
    const loop = parentLookup({ a: 'b', b: 'c', c: 'a' });
    expect(categoryAncestors('a', loop)).toEqual(['b', 'c']);
    // A record never answers for inherited names.
    expect(categoryAncestors('toString', parentLookup({}))).toEqual([]);
  });

  it('covers a category under a named one only when ticked', () => {
    const maxi = { categoryId: 'maxi', categoryAncestorIds: categoryAncestors('maxi', parentOf) };
    expect(categoryCovers(['clothing'], true, maxi)).toBe(true);
    expect(categoryCovers(new Set(['clothing']), true, maxi)).toBe(true);
    expect(categoryCovers(['clothing'], false, maxi)).toBe(false);
    expect(categoryCovers(['clothing'], undefined, maxi)).toBe(false);
    expect(categoryCovers(['maxi'], false, maxi)).toBe(true);
    expect(categoryCovers(['tops'], true, maxi)).toBe(false);
    // Without the ancestors (not known), only its own category counts.
    expect(categoryCovers(['clothing'], true, { categoryId: 'maxi' })).toBe(false);
    expect(categoryCovers(['clothing'], true, { categoryId: null, categoryAncestorIds: ['clothing'] })).toBe(false);
  });

  it('lists a category with every category under it, for a client that cannot follow the tree', () => {
    expect(withSubcategories(['clothing'], PARENTS)).toEqual(['clothing', 'dresses', 'tops', 'maxi']);
    expect(withSubcategories(['dresses', 'maxi'], PARENTS)).toEqual(['dresses', 'maxi']);
    expect(withSubcategories(['home'], PARENTS)).toEqual(['home']);
    expect(withSubcategories(['a'], new Map([['b', 'a'], ['a', 'b']]))).toEqual(['a', 'b']);
  });

  it('reads the tree from a catalog pull loosely: a bad one is left out, never an error', () => {
    expect(CATEGORY_TREE_FEATURE).toBe('category_tree');
    const changes = CatalogChangesSchema.parse({ cursor: '5', products: [], variants: [], taxClasses: [], taxRates: [], staff: [], categoryTree: { tag: 't1', parents: PARENTS } });
    expect(catalogCategoryTree(changes.categoryTree)).toEqual({ tag: 't1', parents: PARENTS });
    expect(catalogCategoryTree(undefined)).toBeNull();
    expect(catalogCategoryTree({ tag: '', parents: {} })).toBeNull();
    expect(catalogCategoryTree({ tag: 't', parents: { a: 7 } })).toBeNull();
    // A pull with a tree this register can't read still parses.
    expect(CatalogChangesSchema.safeParse({ cursor: '5', products: [], variants: [], taxClasses: [], taxRates: [], staff: [], categoryTree: 'odd' }).success).toBe(true);
  });
});

describe('a promotion on a parent category (G-21)', () => {
  const clothing = (includeSubcategories?: boolean) =>
    PromotionSchema.parse({ id: `p-${String(includeSubcategories)}`, updatedAt: UPDATED, name: 'Clothing 20%', kind: 'percent_off', percentBasisPoints: 2000, categoryIds: ['clothing'], ...(includeSubcategories !== undefined && { includeSubcategories }) });
  const item = (lineId: string, categoryId: string, withTree = true): PromotionLine => ({
    lineId,
    variantId: `v-${lineId}`,
    quantity: 1,
    unitPriceCents: 5000,
    eligible: true,
    categoryId,
    ...(withTree && { categoryAncestorIds: categoryAncestors(categoryId, parentOf) }),
  });

  it('reaches an item in a category under it only when ticked', () => {
    const lines = [item('maxi-dress', 'maxi'), item('tee', 'tops'), item('scarf', 'clothing'), item('candle', 'home')];
    const ticked = applyPromotions(lines, [clothing(true)], { today: '2026-12-08' });
    expect(ticked.map((a) => [a.lineId, a.discountCents])).toEqual([
      ['maxi-dress', 1000],
      ['tee', 1000],
      ['scarf', 1000],
    ]);
    const unticked = applyPromotions(lines, [clothing(false)], { today: '2026-12-08' });
    expect(unticked.map((a) => a.lineId)).toEqual(['scarf']);
  });

  it('keeps the meaning of a promotion saved before G-21 (no box: unticked)', () => {
    const old = clothing(undefined);
    expect(old.includeSubcategories).toBeUndefined();
    expect(promotionMatches(old, item('maxi-dress', 'maxi'))).toBe(false);
    expect(promotionMatches(old, item('scarf', 'clothing'))).toBe(true);
    // The input leaves it out too unless the back office sends it.
    expect(PromotionInputSchema.parse({ name: 'X', kind: 'percent_off', percentBasisPoints: 100, categoryIds: ['clothing'] }).includeSubcategories).toBeUndefined();
  });

  it('a register without the tree (ancestors unknown) only reaches items filed directly in it', () => {
    expect(promotionMatches(clothing(true), item('maxi-dress', 'maxi', false))).toBe(false);
  });

  it('an excluded product stays excluded under a ticked category', () => {
    const p = PromotionSchema.parse({ id: 'p-x', updatedAt: UPDATED, name: 'Clothing 20%', kind: 'percent_off', percentBasisPoints: 2000, categoryIds: ['clothing'], includeSubcategories: true, excludeProductIds: ['prod-1'] });
    expect(promotionMatches(p, { ...item('maxi-dress', 'maxi'), productId: 'prod-1' })).toBe(false);
  });
});

describe('a tax holiday on a parent category (G-21)', () => {
  const rates: TaxRate[] = [{ id: 'state', name: 'State', ratePpm: 45_000, taxClassIds: ['general'] }];
  const holiday = (includeSubcategories?: boolean) =>
    TaxHolidaySchema.parse({
      id: 'h-1',
      name: 'Back to school',
      startDate: '2027-08-06',
      endDate: '2027-08-08',
      maxUnitPriceCents: 10_000,
      categoryIds: ['clothing'],
      ...(includeSubcategories !== undefined && { includeSubcategories }),
    });
  const CATEGORY: Record<string, string> = { maxi: 'maxi', tee: 'tops', scarf: 'clothing', candle: 'home' };
  const line = (variantId: string): CartLineInput => ({ lineId: `l-${variantId}`, variantId, quantity: 1, unitPriceCents: 5000, taxClassId: 'general' });
  const categoryOf = (l: CartLineInput) => CATEGORY[l.variantId] ?? null;
  const lines = ['maxi', 'tee', 'scarf', 'candle'].map(line);
  const free = (includeSubcategories: boolean | undefined, withTree = true) =>
    [...priceCartWithHolidays(lines, rates, null, { holidays: [holiday(includeSubcategories)], storeDay: '2027-08-07', categoryOf, ...(withTree && { parentOf }) }).holidayByLine.keys()];

  it('takes the tax off an item in a category under it only when ticked', () => {
    expect(free(true)).toEqual(['l-maxi', 'l-tee', 'l-scarf']);
    expect(free(false)).toEqual(['l-scarf']);
    // Saved before G-21: unticked.
    expect(free(undefined)).toEqual(['l-scarf']);
    // A register without the tree: only items filed directly in it.
    expect(free(true, false)).toEqual(['l-scarf']);
  });

  it('the same answer line by line, and the api check at sync agrees', () => {
    const maxi = { categoryId: 'maxi', categoryAncestorIds: categoryAncestors('maxi', parentOf), netCents: 5000, quantity: 1 };
    expect(lineQualifiesForHoliday(holiday(true), maxi)).toBe(true);
    expect(lineQualifiesForHoliday(holiday(false), maxi)).toBe(false);
    expect(holidayLineProblem(holiday(true), { ...maxi, taxCents: 0 }, '2027-08-07')).toBeNull();
    expect(holidayLineProblem(holiday(false), { ...maxi, taxCents: 0 }, '2027-08-07')).toBe(`its category is not one of "Back to school"'s`);
    expect(holidayLineProblem(holiday(true), { categoryId: 'home', categoryAncestorIds: [], netCents: 5000, quantity: 1, taxCents: 0 }, '2027-08-07')).toBe(`its category is not one of "Back to school"'s or under one`);
  });

  it('the input reads as unticked unless the back office sends the box', () => {
    const base = { name: 'X', startDate: '2027-08-06', endDate: '2027-08-08', maxUnitPriceCents: 10_000, categoryIds: ['clothing'] };
    expect(TaxHolidayInputSchema.parse(base).includeSubcategories).toBe(false);
    expect(TaxHolidayInputSchema.parse({ ...base, includeSubcategories: true }).includeSubcategories).toBe(true);
  });
});

describe('a stock count of a parent category (G-21)', () => {
  it('reads as unticked unless the back office sends the box', () => {
    expect(StockCountInputSchema.parse({ name: 'Clothing', categoryId: 'clothing' }).includeSubcategories).toBe(false);
    expect(StockCountInputSchema.parse({ name: 'Clothing', categoryId: 'clothing', includeSubcategories: true }).includeSubcategories).toBe(true);
  });
});
