import { describe, expect, it } from 'vitest';
import { ORDER_ITEM_VARIANT_ID, ORDER_STATUSES, ORDER_TYPES, setAsideByVariant, setAsideKind, type OrderStatus, type OrderType } from '../src/orders.js';
import { SetAsideSchema, StockLevelSchema, StockLookupItemSchema, availableUnits, setAsideParts, setAsideTotal, setAsideWords } from '../src/inventory.js';

/** Committed stock (X-02 / G-02, K2): units on open layaways and arrived special orders are set aside. */
describe('which orders set their items aside', () => {
  it('an open layaway (being paid or paid in full) and an arrived special order; never once picked up or cancelled', () => {
    const table = Object.fromEntries(ORDER_TYPES.map((t) => [t, Object.fromEntries(ORDER_STATUSES.map((s) => [s, setAsideKind(t, s)]))]));
    expect(table).toEqual({
      layaway: { open: 'layaways', ready: 'layaways', picked_up: null, cancelled: null },
      // An ordered special order isn't in the store yet; it holds its items once it has arrived.
      special_order: { open: null, ready: 'specialOrders', picked_up: null, cancelled: null },
    });
  });

  it('adds up each catalog item over the orders that hold it; items not in the catalog are never stock', () => {
    const order = (type: OrderType, status: OrderStatus, items: [string, number][]) => ({ type, status, items: items.map(([variantId, quantity]) => ({ variantId, quantity })) });
    const held = setAsideByVariant([
      order('layaway', 'open', [['dress-s', 1], ['belt', 2]]),
      order('layaway', 'ready', [['dress-s', 1]]),
      order('special_order', 'ready', [['dress-s', 1], [ORDER_ITEM_VARIANT_ID, 1]]),
      order('special_order', 'open', [['dress-m', 1]]),
      order('layaway', 'picked_up', [['dress-m', 4]]),
      order('layaway', 'cancelled', [['belt', 5]]),
    ]);
    expect(Object.fromEntries(held)).toEqual({
      'dress-s': { layaways: 2, specialOrders: 1 },
      belt: { layaways: 2, specialOrders: 0 },
    });
    expect(setAsideByVariant([]).size).toBe(0);
  });
});

describe('what can be sold, and the words for it', () => {
  it('available is on hand less what is set aside, below 0 when more is set aside than is counted', () => {
    expect(setAsideTotal(undefined)).toBe(0);
    expect(setAsideTotal({ layaways: 2, specialOrders: 1 })).toBe(3);
    expect(availableUnits(3, null)).toBe(3);
    expect(availableUnits(3, { layaways: 1, specialOrders: 0 })).toBe(2);
    expect(availableUnits(1, { layaways: 1, specialOrders: 1 })).toBe(-1);
  });

  it('"3 in stock, 1 on layaway" (the glossary\'s words), and nothing when none are set aside', () => {
    expect(setAsideWords(3, { layaways: 1, specialOrders: 0 })).toBe('3 in stock, 1 on layaway');
    expect(setAsideWords(5, { layaways: 2, specialOrders: 1 })).toBe('5 in stock, 2 on layaway, 1 held for a special order');
    expect(setAsideWords(2, { layaways: 0, specialOrders: 2 })).toBe('2 in stock, 2 held for special orders');
    expect(setAsideWords(0, { layaways: 1, specialOrders: 0 })).toBe('0 in stock, 1 on layaway');
    expect(setAsideWords(3, { layaways: 0, specialOrders: 0 })).toBeNull();
    expect(setAsideWords(3, undefined)).toBeNull();
    // The back office shows the parts under its own On hand column.
    expect(setAsideParts({ layaways: 1, specialOrders: 2 })).toEqual(['1 on layaway', '2 held for special orders']);
    expect(setAsideParts({ layaways: 0, specialOrders: 0 })).toEqual([]);
    expect(setAsideParts(null)).toEqual([]);
  });

  it('stock lists and the item lookup carry it optionally (older APIs never send it)', () => {
    const item = { variantId: 'v1', productId: 'p1', name: 'Linen Dress', sku: 'LD-S', barcode: null, options: { Size: 'S' }, priceCents: 4800, onHand: 3, onOrder: 0, active: true, matched: true };
    expect(StockLookupItemSchema.parse(item).setAside).toBeUndefined();
    expect(StockLookupItemSchema.parse({ ...item, setAside: { layaways: 1, specialOrders: 0 } }).setAside).toEqual({ layaways: 1, specialOrders: 0 });
    expect(StockLookupItemSchema.safeParse({ ...item, setAside: { layaways: -1, specialOrders: 0 } }).success).toBe(false);
    expect(SetAsideSchema.safeParse({ layaways: 1 }).success).toBe(false);
    const level = {
      variantId: 'v1', productId: 'p1', name: 'Linen Dress', sku: 'LD-S', barcode: null, options: {}, priceCents: 4800, costCents: null, categoryId: null, vendorId: null,
      brandId: null, finalSale: false, active: true, onHand: 3, reorderPoint: null, reorderQty: null, onOrder: 0, updatedAt: null,
    };
    expect(StockLevelSchema.parse({ ...level, setAside: { layaways: 0, specialOrders: 2 } }).setAside).toEqual({ layaways: 0, specialOrders: 2 });
    expect(StockLevelSchema.parse(level).setAside).toBeUndefined();
  });
});
