import { describe, expect, it } from 'vitest';
import {
  LABEL_PRESETS,
  PurchaseOrderInputSchema,
  QuickAddProductSchema,
  StockAdjustInputSchema,
  VendorInputSchema,
  addMarginMeasures,
  countVarianceTotals,
  emptyMarginMeasures,
  expandLabels,
  labelBarcodeValue,
  layoutLabels,
  marginBasisPoints,
  purchaseOrderStatusAfterReceiving,
  sellThroughBasisPoints,
  suggestedOrderQty,
  variantDisplayName,
} from '../src/inventory.js';
import { code128Values } from '../src/code128.js';

const preset = (id: string) => LABEL_PRESETS.find((p) => p.id === id)!;

describe('label presets', () => {
  it('DYMO LabelWriter sizes (DYMO 30336 first: the default), one label per page as the label reads', () => {
    expect(LABEL_PRESETS[0]!.id).toBe('dymo-30336');
    const size = (id: string) => {
      const p = preset(id);
      return [p.group, p.kind, p.paperName, p.labelWidthIn, p.labelHeightIn, p.pageWidthIn, p.pageHeightIn, p.defaultCode];
    };
    expect(size('dymo-30336')).toEqual(['dymo', 'roll', '30336', 2.125, 1, 2.125, 1, 'code128']);
    expect(size('dymo-30252')).toEqual(['dymo', 'roll', '30252', 3.5, 1.125, 3.5, 1.125, 'code128']);
    expect(size('dymo-30332')).toEqual(['dymo', 'roll', '30332', 1, 1, 1, 1, 'qr']);
    expect(size('dymo-30299')).toEqual(['dymo', 'roll', '30299', 2.125, 0.4375, 2.125, 0.4375, 'none']);
    expect(layoutLabels(preset('dymo-30336'), 3).map((p) => p.length)).toEqual([1, 1, 1]);
    expect(new Set(LABEL_PRESETS.map((p) => p.id)).size).toBe(LABEL_PRESETS.length);
  });

  it('the jewelry tag has two 3/8" x 3/4" printable ends inside the label, apart (the tail between)', () => {
    const p = preset('dymo-30299');
    expect(p.layout).toBe('barbell');
    expect(p.areas).toHaveLength(2);
    for (const a of p.areas!) {
      expect([a.widthIn, a.heightIn]).toEqual([0.75, 0.375]);
      expect(a.xIn).toBeGreaterThanOrEqual(0);
      expect(a.yIn).toBeGreaterThanOrEqual(0);
      expect(a.xIn + a.widthIn).toBeLessThanOrEqual(p.labelWidthIn);
      expect(a.yIn + a.heightIn).toBeLessThanOrEqual(p.labelHeightIn);
    }
    const [a, b] = p.areas!;
    expect(b!.xIn - (a!.xIn + a!.widthIn)).toBeCloseTo(0.625); // tail
    expect(LABEL_PRESETS.filter((x) => x.layout === 'barbell').map((x) => x.id)).toEqual(['dymo-30299']);
  });

  it('fit on their page', () => {
    for (const p of LABEL_PRESETS) {
      const right = p.marginLeftIn + (p.columns - 1) * p.pitchXIn + p.labelWidthIn;
      const bottom = p.marginTopIn + (p.rows - 1) * p.pitchYIn + p.labelHeightIn;
      expect(right, p.id).toBeLessThanOrEqual(p.pageWidthIn + 1e-9);
      expect(bottom, p.id).toBeLessThanOrEqual(p.pageHeightIn + 1e-9);
      expect(p.pitchXIn, p.id).toBeGreaterThanOrEqual(p.labelWidthIn - 1e-9);
      expect(p.pitchYIn, p.id).toBeGreaterThanOrEqual(p.labelHeightIn - 1e-9);
    }
  });

  it('Avery 5160 is 3 x 10 on letter, centered', () => {
    const p = preset('avery-5160');
    expect(p.columns * p.rows).toBe(30);
    const right = p.marginLeftIn + (p.columns - 1) * p.pitchXIn + p.labelWidthIn;
    expect(p.pageWidthIn - right).toBeCloseTo(p.marginLeftIn, 6);
  });
});

describe('layoutLabels', () => {
  it('fills rows left to right and starts new pages', () => {
    const p = preset('avery-5160');
    const pages = layoutLabels(p, 31);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toHaveLength(30);
    expect(pages[0]![1]).toMatchObject({ row: 0, column: 1, xIn: 0.1875 + 2.75, yIn: 0.5 });
    expect(pages[0]![3]).toMatchObject({ row: 1, column: 0, yIn: 1.5 });
    expect(pages[1]![0]).toMatchObject({ index: 30, row: 0, column: 0 });
  });

  it('skips used labels on the first sheet only', () => {
    const pages = layoutLabels(preset('avery-5160'), 3, 29);
    expect(pages[0]).toHaveLength(1);
    expect(pages[0]![0]).toMatchObject({ row: 9, column: 2 });
    expect(pages[1]!.map((x) => x.index)).toEqual([1, 2]);
  });

  it('puts one roll label per page and ignores skip', () => {
    const pages = layoutLabels(preset('thermal-2.25x1.25'), 3, 5);
    expect(pages.map((pg) => pg.length)).toEqual([1, 1, 1]);
    expect(pages[2]![0]).toMatchObject({ xIn: 0, yIn: 0 });
  });

  it('expands quantities', () => {
    expect(expandLabels([{ id: 'a', quantity: 2 }, { id: 'b', quantity: 1 }, { id: 'c', quantity: 0 }]).map((x) => x.id)).toEqual(['a', 'a', 'b']);
  });
});

describe('label barcodes', () => {
  it('uses the barcode, else the SKU, only when Code 128 can encode it', () => {
    expect(labelBarcodeValue({ barcode: '0001234', sku: 'LD-S' })).toBe('0001234');
    expect(labelBarcodeValue({ barcode: null, sku: 'LD-S' })).toBe('LD-S');
    expect(labelBarcodeValue({ barcode: 'é123', sku: 'LD-S' })).toBe('LD-S');
    expect(labelBarcodeValue({ barcode: null, sku: 'Café' })).toBeNull();
    expect(() => code128Values(labelBarcodeValue({ barcode: null, sku: 'LD-S-BLU' })!)).not.toThrow();
  });
});

describe('purchase orders', () => {
  it('works out the status after a delivery', () => {
    expect(purchaseOrderStatusAfterReceiving([{ qtyOrdered: 3, qtyReceived: 0 }])).toBe('ordered');
    expect(purchaseOrderStatusAfterReceiving([{ qtyOrdered: 3, qtyReceived: 1 }, { qtyOrdered: 2, qtyReceived: 2 }])).toBe('partial');
    expect(purchaseOrderStatusAfterReceiving([{ qtyOrdered: 3, qtyReceived: 4 }, { qtyOrdered: 2, qtyReceived: 2 }])).toBe('received');
    expect(purchaseOrderStatusAfterReceiving([])).toBe('ordered');
  });

  it('rejects the same item twice', () => {
    const r = PurchaseOrderInputSchema.safeParse({ lines: [{ variantId: 'v1', qtyOrdered: 1 }, { variantId: 'v1', qtyOrdered: 2 }] });
    expect(r.success).toBe(false);
    expect(PurchaseOrderInputSchema.parse({ vendorId: 'x', lines: [{ variantId: 'v1', qtyOrdered: 1 }] }).lines[0]!.unitCostCents).toBeNull();
  });

  it('suggests order quantities', () => {
    expect(suggestedOrderQty({ onHand: 1, reorderPoint: 2, reorderQty: 6 })).toBe(6);
    expect(suggestedOrderQty({ onHand: 1, reorderPoint: 2, reorderQty: null })).toBe(2);
    expect(suggestedOrderQty({ onHand: -2, reorderPoint: 0, reorderQty: null })).toBe(3);
    expect(suggestedOrderQty({ onHand: 5, reorderPoint: 2, reorderQty: null })).toBe(1);
  });
});

describe('adjustments and counts', () => {
  it('needs a quantity for add/remove and a note for "Other"', () => {
    expect(StockAdjustInputSchema.safeParse({ items: [{ variantId: 'v', mode: 'add', quantity: 0 }], reason: 'Found' }).success).toBe(false);
    expect(StockAdjustInputSchema.safeParse({ items: [{ variantId: 'v', mode: 'set', quantity: 0 }], reason: 'Correction' }).success).toBe(true);
    expect(StockAdjustInputSchema.safeParse({ items: [{ variantId: 'v', mode: 'remove', quantity: 1 }], reason: 'Other' }).success).toBe(false);
    expect(StockAdjustInputSchema.safeParse({ items: [{ variantId: 'v', mode: 'remove', quantity: 1 }], reason: 'Other', note: 'Display' }).success).toBe(true);
    expect(StockAdjustInputSchema.safeParse({ items: [{ variantId: 'v', mode: 'add', quantity: 1 }], reason: 'Because' }).success).toBe(false);
  });

  it('totals count variances at cost, including uncounted items set to zero', () => {
    const t = countVarianceTotals(
      [
        { variance: -2, costCents: 1000 },
        { variance: 1, costCents: 500 },
        { variance: -1, costCents: null },
      ],
      [{ onHand: 3, costCents: 200 }, { onHand: -1, costCents: 999 }],
    );
    expect(t).toEqual({ unitsShort: 6, unitsOver: 1, varianceCostCents: -2000 + 500 - 600 });
  });
});

describe('days of stock left', () => {
  it('on hand over the recent sell rate, rounded down; 0 with nothing on hand; null with no sales', async () => {
    const { daysOfStockLeft } = await import('../src/inventory.js');
    expect(daysOfStockLeft(10, 30)).toBe(10); // 1 a day
    expect(daysOfStockLeft(5, 2)).toBe(75); // 2 in 30 days
    expect(daysOfStockLeft(1, 45)).toBe(0); // sells out today
    expect(daysOfStockLeft(0, 10)).toBe(0);
    expect(daysOfStockLeft(-2, 10)).toBe(0);
    expect(daysOfStockLeft(4, 0)).toBeNull();
    expect(daysOfStockLeft(4, -1)).toBeNull(); // more came back than sold
    expect(daysOfStockLeft(7, 7, 7)).toBe(7);
  });
});

describe('returned damaged, no discounts', () => {
  it('a sale line carries the optional damaged flag; a product the optional noDiscounts flag', async () => {
    const { SaleLineSchema, ProductSchema } = await import('../src/schemas.js');
    const line = { lineId: 'l1', variantId: 'v1', sku: 'LD-S', description: 'Linen Dress (S)', quantity: 1, unitPriceCents: 4800, taxClassId: null, discount: null, grossCents: 4800, lineDiscountCents: 0, cartDiscountCents: 0, netCents: 4800, taxCents: 0, totalCents: 4800 };
    expect(SaleLineSchema.parse({ ...line, returned: true, damaged: true }).damaged).toBe(true);
    expect(SaleLineSchema.parse(line).damaged).toBeUndefined(); // old registers: back to stock
    const base = { id: 'p1', name: 'Gift set', description: null, categoryId: null, vendorId: null, taxClassId: null, active: true, updatedAt: '2026-11-30T00:00:00.000Z' };
    expect(ProductSchema.parse({ ...base, noDiscounts: true }).noDiscounts).toBe(true);
    expect(ProductSchema.parse(base).noDiscounts).toBeUndefined();
  });
});

describe('items that do not track stock', () => {
  it('the product and stock look-up schemas carry the optional nonStock flag (missing = tracked)', async () => {
    const { ProductSchema } = await import('../src/schemas.js');
    const { StockLookupItemSchema } = await import('../src/inventory.js');
    const base = { id: 'p1', name: 'Alterations', description: null, categoryId: null, vendorId: null, taxClassId: null, active: true, updatedAt: '2026-11-30T00:00:00.000Z' };
    expect(ProductSchema.parse({ ...base, nonStock: true }).nonStock).toBe(true);
    expect(ProductSchema.parse(base).nonStock).toBeUndefined();
    const item = { variantId: 'v1', productId: 'p1', name: 'Alterations', sku: 'ALT', barcode: null, options: {}, priceCents: 1500, onHand: 0, onOrder: 0, active: true, matched: true };
    expect(StockLookupItemSchema.parse({ ...item, nonStock: true }).nonStock).toBe(true);
    expect(StockLookupItemSchema.parse(item).nonStock).toBeUndefined();
  });
});

describe('gross margin', () => {
  it('is profit over the sales that have a cost, in basis points, and null when there is nothing to divide', () => {
    expect(marginBasisPoints(2500, 10000)).toBe(2500);
    expect(marginBasisPoints(1, 3)).toBe(3333);
    expect(marginBasisPoints(-500, 1000)).toBe(-5000);
    expect(marginBasisPoints(100, 0)).toBeNull();
    expect(marginBasisPoints(100, -400)).toBeNull();
  });

  it('adds figures and works out profit and margin on the costed part only', () => {
    const total = emptyMarginMeasures();
    // 2 sold for $40 (cost $15 each); 1 of them back ($20, cost $15); $10 of an item with no cost.
    addMarginMeasures(total, { unitsSold: 2, unitsReturned: 1, netSalesCents: 2000, costedNetSalesCents: 2000, uncostedNetSalesCents: 0, cogsCents: 1500 });
    addMarginMeasures(total, { unitsSold: 1, unitsReturned: 0, netSalesCents: 1000, costedNetSalesCents: 0, uncostedNetSalesCents: 1000, cogsCents: 0 });
    expect(total).toEqual({
      unitsSold: 3,
      unitsReturned: 1,
      netSalesCents: 3000,
      costedNetSalesCents: 2000,
      uncostedNetSalesCents: 1000,
      cogsCents: 1500,
      grossProfitCents: 500,
      marginBp: 2500,
    });
    expect(emptyMarginMeasures().marginBp).toBeNull();
  });
});

describe('misc', () => {
  it('sell-through', () => {
    expect(sellThroughBasisPoints(3, 1)).toBe(7500);
    expect(sellThroughBasisPoints(0, 0)).toBeNull();
    expect(sellThroughBasisPoints(2, -5)).toBe(10000);
  });

  it('vendor input turns empty strings into nulls and checks emails', () => {
    const v = VendorInputSchema.parse({ name: ' Acme ', email: '', phone: ' ', notes: null });
    expect(v).toMatchObject({ name: 'Acme', email: null, phone: null, notes: null, contactName: null, active: true });
    expect(VendorInputSchema.safeParse({ name: 'X', email: 'nope' }).success).toBe(false);
  });

  it('quick add defaults', () => {
    const q = QuickAddProductSchema.parse({ staffUserId: 'u1', name: 'Scarf', priceCents: 1800, sku: '' });
    expect(q).toMatchObject({ sku: null, barcode: null, onHand: 0, options: {}, taxClassId: null });
    expect(QuickAddProductSchema.safeParse({ staffUserId: 'u1', name: 'Scarf', priceCents: -1 }).success).toBe(false);
  });

  it('display names match the register', () => {
    expect(variantDisplayName('Linen Dress', { size: 'M', color: 'Blue' })).toBe('Linen Dress (M / Blue)');
    expect(variantDisplayName('Tote', {})).toBe('Tote');
  });
});
