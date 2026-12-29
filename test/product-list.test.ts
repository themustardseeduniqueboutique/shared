import { describe, expect, it } from 'vitest';
import {
  BulkEditFilterSchema,
  BulkMatchRequestSchema,
  DEFAULT_PRODUCT_SORT,
  NONE_PARAM,
  PRODUCT_BUILT_IN_VIEWS,
  PRODUCT_PROBLEMS,
  PRODUCT_QUERY_FIELDS,
  ProductViewInputSchema,
  parseProductQuery,
  productQueryParams,
  productStatusOf,
  ProductViewFilterSchema,
  type BulkEditFilter,
} from '../src/index.js';

/** X-49: the Products page's filter in its address and in GET /products. */
describe('product list filter', () => {
  it('the new fields are optional: a filter from before X-49 parses as it did', () => {
    expect(BulkEditFilterSchema.parse({})).toEqual({ stock: 'any', includeInactive: false });
    expect(BulkEditFilterSchema.parse({ q: 'linen', categoryId: null })).toEqual({ q: 'linen', categoryId: null, stock: 'any', includeInactive: false });
    const full = BulkEditFilterSchema.parse({
      status: 'archived',
      includeSubcategories: true,
      costMinCents: 100,
      costMaxCents: 5000,
      noPoints: true,
      noDiscounts: false,
      nonStock: false,
      taxClassId: null,
      problems: ['no_barcode', 'zero_price'],
      grades: ['A', 'D'],
      productIds: ['p1'],
    });
    expect(full).toMatchObject({ status: 'archived', taxClassId: null, problems: ['no_barcode', 'zero_price'], grades: ['A', 'D'], productIds: ['p1'] });
    expect(BulkEditFilterSchema.safeParse({ status: 'deleted' }).success).toBe(false);
    expect(BulkEditFilterSchema.safeParse({ problems: ['no_price'] }).success).toBe(false);
    for (const grades of [['E'], ['a'], 'A', ['A', 'B', 'C', 'D', 'A']]) expect(BulkEditFilterSchema.safeParse({ grades }).success, JSON.stringify(grades)).toBe(false);
    expect(BulkEditFilterSchema.safeParse({ costMinCents: -1 }).success).toBe(false);
  });

  it('round trip: every field a page link can carry comes back the same', () => {
    const filter: BulkEditFilter = {
      q: 'linen dress',
      categoryId: 'cat-1',
      includeSubcategories: true,
      brandId: null,
      vendorId: 'v 2/3',
      taxClassId: null,
      addedFrom: '2026-01-01',
      addedTo: '2026-12-31',
      priceMinCents: 1000,
      priceMaxCents: 5000,
      costMinCents: 0,
      costMaxCents: 2500,
      stock: 'low',
      status: 'all',
      finalSale: false,
      onSalePriceList: false,
      noPoints: true,
      noReturns: true,
      noDiscounts: true,
      nonStock: false,
      onWebsite: true,
      shipRestricted: false,
      missingWeight: true,
      includeInactive: false,
      problems: [...PRODUCT_PROBLEMS],
      grades: ['A', 'C'],
    };
    const params = productQueryParams(filter, { by: 'price', dir: 'desc' });
    const back = parseProductQuery(new URLSearchParams(params.toString()));
    expect(back.invalid).toEqual([]);
    expect(back.filter).toEqual(filter);
    expect(back.sort).toEqual({ by: 'price', dir: 'desc' });
    // Every field the address carries is in the list the API documents.
    for (const k of params.keys()) if (k !== 'sort' && k !== 'dir') expect(PRODUCT_QUERY_FIELDS).toContain(k);
  });

  it('leaves defaults out of the address, and "none" is the null of an id', () => {
    expect(productQueryParams({ stock: 'any', includeInactive: false }).toString()).toBe('');
    expect(productQueryParams({}, DEFAULT_PRODUCT_SORT).toString()).toBe('');
    expect(productQueryParams({ categoryId: null, stock: 'out' }).toString()).toBe(`categoryId=${NONE_PARAM}&stock=out`);
    expect(productQueryParams({}, { by: 'name', dir: 'desc' }).toString()).toBe('sort=name&dir=desc');
  });

  it('writes the same filter the same way: status for sale is left out, problems in a fixed order', () => {
    expect(productQueryParams({ status: 'active' }).toString()).toBe('');
    expect(productQueryParams({ status: 'archived' }).toString()).toBe('status=archived');
    // An old link's includeInactive is written as status (it wins when both are given).
    expect(productQueryParams({ includeInactive: true }).toString()).toBe('status=all');
    expect(productQueryParams({ includeInactive: true, status: 'active' }).toString()).toBe('');
    expect(parseProductQuery(new URLSearchParams('includeInactive=true')).filter).toMatchObject({ includeInactive: true });
    expect(productQueryParams({ problems: ['no_name', 'no_barcode'] }).toString()).toBe(productQueryParams({ problems: ['no_barcode', 'no_name'] }).toString());
    expect(productStatusOf({})).toBe('active');
    expect(productStatusOf({ includeInactive: true })).toBe('all');
    expect(productStatusOf({ includeInactive: true, status: 'archived' })).toBe('archived');
  });

  it('grades: in a fixed order, each once; none chosen is no filter; a letter it does not know is refused, never dropped in silence', () => {
    expect(productQueryParams({ grades: ['D', 'A'] }).toString()).toBe('grades=A%2CD');
    expect(productQueryParams({ grades: [] }).toString()).toBe('');
    expect(parseProductQuery({ grades: 'D, A,D' })).toMatchObject({ filter: { grades: ['D', 'A'] }, invalid: [] });
    expect(parseProductQuery(new URLSearchParams('grades=')).filter).toEqual({ stock: 'any', includeInactive: false });
    const bad = parseProductQuery(new URLSearchParams('grades=A,E'));
    expect(bad.invalid).toEqual(['grades']);
    expect(bad.filter.grades).toBeUndefined();
    // A saved view and a bulk edit keep it: without it they would mean every item.
    expect(ProductViewInputSchema.parse({ name: 'Best', filter: { grades: ['A'] } }).filter.grades).toEqual(['A']);
    expect(BulkMatchRequestSchema.parse({ filter: { grades: ['A'] } }).filter.grades).toEqual(['A']);
  });

  it('reads plain objects too (the API gets its query as one), last value wins', () => {
    const r = parseProductQuery({ categoryId: ['a', 'b'], finalSale: '1', priceMaxCents: '999', problems: 'no_name, no_name ,no_weight' });
    expect(r.filter).toMatchObject({ categoryId: 'b', finalSale: true, priceMaxCents: 999, problems: ['no_name', 'no_weight'] });
    expect(r.invalid).toEqual([]);
  });

  it('a bad value is left out and named (the API refuses it; the page ignores it)', () => {
    const r = parseProductQuery(new URLSearchParams('stock=plenty&finalSale=maybe&priceMinCents=12.50&problems=no_price&addedFrom=yesterday&sort=colour&q=ok'));
    expect(r.filter).toEqual({ q: 'ok', stock: 'any', includeInactive: false });
    expect(r.invalid.sort()).toEqual(['addedFrom', 'finalSale', 'priceMinCents', 'problems', 'sort', 'stock']);
    expect(r.sort).toEqual(DEFAULT_PRODUCT_SORT);
    expect(parseProductQuery(new URLSearchParams('dir=up')).invalid).toEqual(['dir']);
    // Unknown parameters and empty values are just ignored.
    expect(parseProductQuery(new URLSearchParams('view=low&limit=50&q=&categoryId=')).invalid).toEqual([]);
  });

  it('the built-in views are valid view filters with distinct names', () => {
    expect(PRODUCT_BUILT_IN_VIEWS.map((v) => v.name)).toEqual(['All', 'Low stock', 'Out of stock', 'Needs a weight', 'Needs attention']);
    for (const v of PRODUCT_BUILT_IN_VIEWS) expect(ProductViewFilterSchema.safeParse(v.filter).success).toBe(true);
    expect(new Set(PRODUCT_BUILT_IN_VIEWS.map((v) => v.key)).size).toBe(PRODUCT_BUILT_IN_VIEWS.length);
  });

  it('a saved view keeps a filter and a sort, never picked rows', () => {
    const v = ProductViewInputSchema.parse({ name: '  Clearance to weigh ', filter: { onWebsite: true, missingWeight: true, productIds: ['x'] } });
    expect(v).toEqual({ name: 'Clearance to weigh', filter: { onWebsite: true, missingWeight: true, stock: 'any', includeInactive: false }, sort: DEFAULT_PRODUCT_SORT });
    expect(ProductViewInputSchema.safeParse({ name: '', filter: {} }).success).toBe(false);
    expect(ProductViewInputSchema.safeParse({ name: 'x'.repeat(61), filter: {} }).success).toBe(false);
  });
});
