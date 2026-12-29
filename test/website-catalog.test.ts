import { describe, expect, it } from 'vitest';
import {
  BULK_EXTRA_PRODUCT_FIELDS,
  BULK_PRODUCT_FIELDS,
  BulkEditChangeSchema,
  BulkEditFilterSchema,
  ProductSchema,
  bulkChangeFields,
  describeBulkChange,
  dimensionsInputInches,
  formatDimensions,
  formatWeight,
  lengthInputInches,
  lengthToMm,
  parseDimensions,
  parseLength,
  parseWeight,
  weightInputOunces,
  weightToGrams,
} from '../src/index.js';

const grams = (text: string, unit?: 'oz' | 'lb' | 'g' | 'kg') => {
  const r = parseWeight(text, unit);
  if (!r.ok) throw new Error(r.message);
  return r.value;
};

describe('parseWeight', () => {
  it('reads ounces by default and the units people type', () => {
    expect(grams('12')).toBe(340);
    expect(grams('12 oz')).toBe(340);
    expect(grams('12oz')).toBe(340);
    expect(grams('12 ounces')).toBe(340);
    expect(grams('12 oz.')).toBe(340);
    expect(grams('1.5 lb')).toBe(680);
    expect(grams('1.5 lbs')).toBe(680);
    expect(grams('1 lb 4 oz')).toBe(567);
    expect(grams('1lb4oz')).toBe(567);
    expect(grams('1 lb, 4 oz')).toBe(567);
    expect(grams('1 pound and 4 ounces')).toBe(567);
    expect(grams('500 g')).toBe(500);
    expect(grams('0.5 kg')).toBe(500);
    expect(grams('.5 lb')).toBe(227);
    expect(grams('1,250 g')).toBe(1250);
    expect(grams('1,5 lb')).toBe(680);
  });

  it('uses the default unit given for plain numbers', () => {
    expect(grams('2', 'lb')).toBe(907);
    expect(grams('250', 'g')).toBe(250);
    expect(grams('2 oz', 'lb')).toBe(57);
  });

  it('treats blank as not entered and refuses what it cannot read', () => {
    expect(parseWeight('')).toEqual({ ok: true, value: null });
    expect(parseWeight('   ')).toEqual({ ok: true, value: null });
    for (const bad of ['heavy', '12 stone', 'oz', '-3', '1 oz 2 oz', '12 oz 3x']) {
      const r = parseWeight(bad);
      expect(r.ok, bad).toBe(false);
    }
    expect(parseWeight('0').ok).toBe(false);
    expect(parseWeight('0.01 oz').ok).toBe(false); // under a gram
    expect(parseWeight('3000 lb').ok).toBe(false); // over 1,000 kg
  });
});

describe('weight display', () => {
  it('reads as ounces under a pound, pounds and ounces above', () => {
    expect(formatWeight(null)).toBe('');
    expect(formatWeight(340)).toBe('12 oz');
    expect(formatWeight(354)).toBe('12.5 oz');
    expect(formatWeight(567)).toBe('1 lb 4 oz');
    expect(formatWeight(907)).toBe('2 lb');
    expect(formatWeight(452)).toBe('15.9 oz');
    expect(formatWeight(453)).toBe('1 lb'); // 15.98 oz rounds to a pound
    expect(formatWeight(1)).toBe('under 0.1 oz'); // QC Q80: not "0 oz"
    expect(formatWeight(2)).toBe('0.1 oz');
  });

  it('an input box value reads back to the same grams, for every weight', () => {
    for (let g = 1; g <= 20_000; g++) {
      expect(grams(weightInputOunces(g))).toBe(g);
    }
    expect(weightInputOunces(340)).toBe('12');
    expect(weightInputOunces(500)).toBe('17.64');
    expect(weightInputOunces(null)).toBe('');
  });

  it('converts another system\'s weight in a known unit', () => {
    expect(weightToGrams('1.1', 'lb')).toBe(499);
    expect(weightToGrams(1.65, 'lb')).toBe(748);
    expect(weightToGrams('0.000000', 'lb')).toBeNull();
    expect(weightToGrams('', 'kg')).toBeNull();
    expect(weightToGrams('abc', 'kg')).toBeNull();
    expect(weightToGrams('-1', 'kg')).toBeNull();
    expect(weightToGrams('2', 'kg')).toBe(2000);
  });
});

describe('lengths and sizes', () => {
  it('reads one length, inches unless said', () => {
    const mm = (t: string) => {
      const r = parseLength(t);
      if (!r.ok) throw new Error(r.message);
      return r.value;
    };
    expect(mm('10')).toBe(254);
    expect(mm('10 in')).toBe(254);
    expect(mm('10"')).toBe(254);
    expect(mm('10 in.')).toBe(254);
    expect(mm('25 cm')).toBe(250);
    expect(mm('254 mm')).toBe(254);
    expect(parseLength('')).toEqual({ ok: true, value: null });
    expect(parseLength('ten').ok).toBe(false);
    expect(parseLength('10 x 8').ok).toBe(false);
    expect(parseLength('500 in').ok).toBe(false);
  });

  it('reads a size typed in one box', () => {
    expect(parseDimensions('10 x 8 x 4')).toEqual({ ok: true, value: { lengthMm: 254, widthMm: 203, heightMm: 102 } });
    expect(parseDimensions('10 × 8 × 4 in')).toEqual({ ok: true, value: { lengthMm: 254, widthMm: 203, heightMm: 102 } });
    expect(parseDimensions('25 x 20 x 10 cm')).toEqual({ ok: true, value: { lengthMm: 250, widthMm: 200, heightMm: 100 } });
    expect(parseDimensions('10in x 8in x 4in')).toEqual({ ok: true, value: { lengthMm: 254, widthMm: 203, heightMm: 102 } });
    expect(parseDimensions('10 by 8 by 4')).toEqual({ ok: true, value: { lengthMm: 254, widthMm: 203, heightMm: 102 } });
    expect(parseDimensions('')).toEqual({ ok: true, value: null });
    expect(parseDimensions('10 x 8').ok).toBe(false);
    expect(parseDimensions('10 x 8 x big').ok).toBe(false);
    expect(parseDimensions('10 x 0 x 4').ok).toBe(false);
  });

  it('reads a unit written once after the last side, with a dot or comma after it (QC Q80)', () => {
    const cm = { ok: true, value: { lengthMm: 250, widthMm: 200, heightMm: 100 } };
    expect(parseDimensions('25 x 20 x 10 cm.')).toEqual(cm);
    expect(parseDimensions('25 x 20 x 10 cm,')).toEqual(cm);
    expect(parseDimensions('25 x 20 x 10 centimeters.')).toEqual(cm);
    expect(parseDimensions('10 x 8 x 4 in.')).toEqual({ ok: true, value: { lengthMm: 254, widthMm: 203, heightMm: 102 } });
    expect(parseDimensions('10" x 8" x 4"')).toEqual({ ok: true, value: { lengthMm: 254, widthMm: 203, heightMm: 102 } });
    expect(parseDimensions('10 x 8 x 4', 'cm')).toEqual({ ok: true, value: { lengthMm: 100, widthMm: 80, heightMm: 40 } });
  });

  it('never reads the sides of a size in different units unless each names its own', () => {
    const mixed = parseDimensions('25 cm x 20 x 10');
    expect(mixed.ok).toBe(false);
    expect(!mixed.ok && mixed.message).toBe('Give all three sides in one unit, like 10 x 8 x 4 (inches) or 25 x 20 x 10 cm.');
    expect(parseDimensions('10 x 8 cm x 4 in').ok).toBe(false);
    expect(parseDimensions('25cm x 20cm x 4in')).toEqual({ ok: true, value: { lengthMm: 250, widthMm: 200, heightMm: 102 } });
    expect(parseDimensions('10 in x 8 x 4')).toEqual({ ok: true, value: { lengthMm: 254, widthMm: 203, heightMm: 102 } });
    expect(parseDimensions('10 x 8 x 4 bananas').ok).toBe(false);
  });

  it('shows sizes and reads input boxes back exactly', () => {
    expect(formatDimensions({ lengthMm: 254, widthMm: 203, heightMm: 102 })).toBe('10 × 8 × 4 in');
    expect(formatDimensions({ lengthMm: 254, widthMm: null, heightMm: 102 })).toBe('');
    for (let mm = 1; mm <= 3000; mm++) {
      const r = parseLength(lengthInputInches(mm));
      expect(r.ok && r.value).toBe(mm);
    }
    const d = { lengthMm: 250, widthMm: 200, heightMm: 100 };
    expect(parseDimensions(dimensionsInputInches(d))).toEqual({ ok: true, value: d });
    expect(lengthToMm('25', 'cm')).toBe(250);
    expect(lengthToMm('0', 'cm')).toBeNull();
  });
});

describe('products and bulk edit (K3)', () => {
  const product = { id: 'p1', name: 'Candle', description: null, categoryId: null, vendorId: null, taxClassId: null, active: true, updatedAt: '2026-12-07T00:00:00.000Z' };

  it('a product from an API before K3 still parses; the new fields are checked when sent', () => {
    expect(ProductSchema.safeParse(product).success).toBe(true);
    expect(ProductSchema.safeParse({ ...product, onWebsite: true, weightGrams: 340, lengthMm: 254, widthMm: 203, heightMm: 102 }).success).toBe(true);
    expect(ProductSchema.safeParse({ ...product, weightGrams: null, lengthMm: null }).success).toBe(true);
    expect(ProductSchema.safeParse({ ...product, weightGrams: 0 }).success).toBe(false);
    expect(ProductSchema.safeParse({ ...product, weightGrams: 12.5 }).success).toBe(false);
    expect(ProductSchema.safeParse({ ...product, lengthMm: 20_000 }).success).toBe(false);
  });

  it('bulk edit takes the website fields, size all together', () => {
    for (const f of ['onWebsite', 'weightGrams', 'lengthMm', 'widthMm', 'heightMm']) expect(BULK_PRODUCT_FIELDS).toContain(f);
    expect(BulkEditChangeSchema.safeParse({ onWebsite: true }).success).toBe(true);
    // BT-254: not shipped to California or New York, for many at once.
    expect(BULK_EXTRA_PRODUCT_FIELDS).toContain('shipRestricted');
    expect(bulkChangeFields(BulkEditChangeSchema.parse({ shipRestricted: true }))).toEqual(['shipRestricted']);
    expect(describeBulkChange(BulkEditChangeSchema.parse({ shipRestricted: true }))).toBe('Not shipped to California or New York');
    expect(describeBulkChange(BulkEditChangeSchema.parse({ shipRestricted: false }))).toBe('Ships to every state');
    expect(BulkEditFilterSchema.parse({ shipRestricted: false })).toMatchObject({ shipRestricted: false });
    expect(BulkEditChangeSchema.safeParse({ weightGrams: 340 }).success).toBe(true);
    expect(BulkEditChangeSchema.safeParse({ weightGrams: null }).success).toBe(true);
    expect(BulkEditChangeSchema.safeParse({ lengthMm: 254, widthMm: 203, heightMm: 102 }).success).toBe(true);
    expect(BulkEditChangeSchema.safeParse({ lengthMm: null, widthMm: null, heightMm: null }).success).toBe(true);
    expect(BulkEditChangeSchema.safeParse({ lengthMm: 254 }).success).toBe(false);
    expect(BulkEditChangeSchema.safeParse({ lengthMm: 254, widthMm: null, heightMm: 102 }).success).toBe(false);
    expect(BulkEditFilterSchema.parse({ onWebsite: true, missingWeight: true })).toMatchObject({ onWebsite: true, missingWeight: true });
  });

  it('describes website changes in plain words', () => {
    expect(describeBulkChange(BulkEditChangeSchema.parse({ onWebsite: true, weightGrams: 567 }))).toBe('On the website · weight 1 lb 4 oz');
    expect(describeBulkChange(BulkEditChangeSchema.parse({ onWebsite: false }))).toBe('Off the website');
    expect(describeBulkChange(BulkEditChangeSchema.parse({ weightGrams: null, lengthMm: null, widthMm: null, heightMm: null }))).toBe('No weight · no size');
    expect(describeBulkChange(BulkEditChangeSchema.parse({ lengthMm: 254, widthMm: 203, heightMm: 102 }))).toBe('Size 10 × 8 × 4 in');
  });
});
