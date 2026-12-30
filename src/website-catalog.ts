import { z } from 'zod';
import { ownTable } from './own-table.js';

/**
 * Products on the website (contract K3, pos docs/woocommerce-integration.md §11): the "On the
 * website" setting, and the shipping weight and packed size of one item (owner decision D26:
 * the website's shipping rates use weight).
 *
 * Stored and sent in fixed units: whole grams and whole millimetres. The back office shows and
 * takes ounces / pounds and inches (a US store); the website converts to WooCommerce's units.
 * A missing value means "not entered", never zero.
 */

/** 1,000 kg (2,204 lb): anything heavier is a typing mistake for a boutique item. */
export const MAX_WEIGHT_GRAMS = 1_000_000;
/** 10 m (393.7 in) per side. */
export const MAX_DIMENSION_MM = 10_000;

export const GRAMS_PER_OUNCE = 28.349523125;
export const GRAMS_PER_POUND = 453.59237;
export const MM_PER_INCH = 25.4;

export const WeightGramsSchema = z.int().min(1).max(MAX_WEIGHT_GRAMS);
export const DimensionMmSchema = z.int().min(1).max(MAX_DIMENSION_MM);

/** The website fields of a product, as the API takes and sends them (all optional on the wire). */
export const ProductWebsiteFieldsSchema = z.object({
  /** On the website (Erply `displayedInWebshop` at import). Missing = not told: change nothing. */
  onWebsite: z.boolean().optional(),
  /** Shipping weight of one item, whole grams; null = not entered. */
  weightGrams: WeightGramsSchema.nullable().optional(),
  /** Packed size of one item, whole millimetres; null = not entered. */
  lengthMm: DimensionMmSchema.nullable().optional(),
  widthMm: DimensionMmSchema.nullable().optional(),
  heightMm: DimensionMmSchema.nullable().optional(),
});
export type ProductWebsiteFields = z.infer<typeof ProductWebsiteFieldsSchema>;

export const WEIGHT_UNITS = ['oz', 'lb', 'g', 'kg'] as const;
export type WeightUnit = (typeof WEIGHT_UNITS)[number];
export const LENGTH_UNITS = ['in', 'cm', 'mm'] as const;
export type LengthUnit = (typeof LENGTH_UNITS)[number];

const GRAMS_PER: Record<WeightUnit, number> = { oz: GRAMS_PER_OUNCE, lb: GRAMS_PER_POUND, g: 1, kg: 1000 };
const MM_PER: Record<LengthUnit, number> = { in: MM_PER_INCH, cm: 10, mm: 1 };

const WEIGHT_WORDS: Record<string, WeightUnit> = ownTable({
  oz: 'oz',
  ozs: 'oz',
  ounce: 'oz',
  ounces: 'oz',
  lb: 'lb',
  lbs: 'lb',
  pound: 'lb',
  pounds: 'lb',
  '#': 'lb',
  g: 'g',
  gr: 'g',
  gram: 'g',
  grams: 'g',
  kg: 'kg',
  kgs: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
});
const LENGTH_WORDS: Record<string, LengthUnit> = ownTable({
  in: 'in',
  inch: 'in',
  inches: 'in',
  '"': 'in',
  '”': 'in',
  "''": 'in',
  cm: 'cm',
  centimeter: 'cm',
  centimeters: 'cm',
  centimetre: 'cm',
  centimetres: 'cm',
  mm: 'mm',
  millimeter: 'mm',
  millimeters: 'mm',
  millimetre: 'mm',
  millimetres: 'mm',
});

export type MeasureResult = { ok: true; value: number | null } | { ok: false; message: string };

/**
 * A number as typed: "12", "12.5", "1,250" (thousands) or "1,5" (a decimal comma). Null when it
 * isn't one.
 */
function readNumber(s: string): number | null {
  let t = s.trim();
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, '');
  else if (/^\d+,\d+$/.test(t)) t = t.replace(',', '.');
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Splits "1 lb 4 oz" / "1lb4oz" / "12" into [number, unit word] pairs. */
function pairs(text: string): [string, string][] | null {
  // "oz." / "lbs." / "in.": abbreviation dots are dropped; "and", ";" and "+" join parts.
  const t = text
    .trim()
    .toLowerCase()
    .replace(/([a-z])\.(?=\s|$)/g, '$1')
    .replace(/\s+and\s+/g, ' ')
    .replace(/[;+]/g, ' ');
  const out: [string, string][] = [];
  const re = /([0-9][0-9.,]*|\.[0-9]+)\s*([a-z#"”']*)\s*,?\s*/gy;
  let i = 0;
  while (i < t.length) {
    re.lastIndex = i;
    const m = re.exec(t);
    if (!m || m[0].length === 0) return null;
    out.push([m[1]!, m[2] ?? '']);
    i = re.lastIndex;
  }
  return out.length ? out : null;
}

/**
 * Reads a weight as a person types it: "12" (in `defaultUnit`, ounces unless said), "12 oz",
 * "1.5 lb", "1 lb 4 oz", "500 g", "0.5 kg". Blank = not entered (value null). Answers whole grams,
 * or a message saying what is wrong.
 */
export function parseWeight(text: string, defaultUnit: WeightUnit = 'oz'): MeasureResult {
  if (!text.trim()) return { ok: true, value: null };
  const parts = pairs(text);
  if (!parts) return { ok: false, message: `"${text.trim().slice(0, 30)}" is not a weight. Type it like 12 oz, 1.5 lb or 1 lb 4 oz.` };
  let grams = 0;
  const seen = new Set<WeightUnit>();
  for (const [num, word] of parts) {
    const n = readNumber(num);
    const unit = word ? WEIGHT_WORDS[word] : defaultUnit;
    if (n === null || !unit) return { ok: false, message: `"${text.trim().slice(0, 30)}" is not a weight. Type it like 12 oz, 1.5 lb or 1 lb 4 oz.` };
    if (seen.has(unit)) return { ok: false, message: `"${text.trim().slice(0, 30)}" gives ${unit} twice.` };
    seen.add(unit);
    grams += n * GRAMS_PER[unit];
  }
  const value = Math.round(grams);
  if (value < 1) return { ok: false, message: 'Enter a weight above 0 (at least 1 gram, about 0.04 oz).' };
  if (value > MAX_WEIGHT_GRAMS) return { ok: false, message: 'That weight is too heavy (most is 2,204 lb).' };
  return { ok: true, value };
}

/**
 * Reads one length: "10" (in `defaultUnit`, inches unless said), "10 in", "10\"", "25 cm", "254 mm".
 * Blank = not entered (value null). Answers whole millimetres.
 */
export function parseLength(text: string, defaultUnit: LengthUnit = 'in'): MeasureResult {
  if (!text.trim()) return { ok: true, value: null };
  const parts = pairs(text);
  const bad = { ok: false as const, message: `"${text.trim().slice(0, 30)}" is not a length. Type it like 10, 10.5 in or 25 cm.` };
  if (!parts || parts.length !== 1) return bad;
  const [num, word] = parts[0]!;
  const n = readNumber(num);
  const unit = word ? LENGTH_WORDS[word] : defaultUnit;
  if (n === null || !unit) return bad;
  const value = Math.round(n * MM_PER[unit]);
  if (value < 1) return { ok: false, message: 'Enter a length above 0 (at least 1 mm).' };
  if (value > MAX_DIMENSION_MM) return { ok: false, message: 'That length is too long (most is 393 in).' };
  return { ok: true, value };
}

export interface Dimensions {
  lengthMm: number;
  widthMm: number;
  heightMm: number;
}
export type DimensionsResult = { ok: true; value: Dimensions | null } | { ok: false; message: string };

/** The unit a side names itself ('' when none), read exactly as parseLength reads it ("cm." is cm). */
function unitWordOf(side: string): string {
  const p = pairs(side);
  return p && p.length === 1 ? p[0]![1] : '';
}

/**
 * Reads a packed size typed in one box: "10 x 8 x 4" (inches unless said), "10 × 8 × 4 in",
 * "25 x 20 x 10 cm", "10in x 8in x 4in". Length, width, height in that order; all three or none.
 * A unit written once, after the last side, is for all three; sides never end up in different
 * units unless each one names its own (QC Q80).
 */
export function parseDimensions(text: string, defaultUnit: LengthUnit = 'in'): DimensionsResult {
  const t = text.trim();
  if (!t) return { ok: true, value: null };
  const bad = { ok: false as const, message: `"${t.slice(0, 40)}" is not a size. Type length × width × height, like 10 x 8 x 4 (inches) or 25 x 20 x 10 cm.` };
  const sides = t.split(/\s*(?:x|×|\*|by)\s*/i).filter((s) => s.length);
  if (sides.length !== 3) return bad;
  const words = sides.map(unitWordOf);
  const last = words[2]!;
  const shared = last && LENGTH_WORDS[last] && !words[0] && !words[1] ? LENGTH_WORDS[last] : defaultUnit;
  const out: number[] = [];
  for (const side of sides) {
    const r = parseLength(side, shared);
    if (!r.ok) return { ok: false, message: r.message };
    if (r.value === null) return bad;
    out.push(r.value);
  }
  const units = new Set(words.map((w) => (w ? LENGTH_WORDS[w] : shared)));
  if (units.size > 1 && words.some((w) => !w)) {
    return { ok: false, message: 'Give all three sides in one unit, like 10 x 8 x 4 (inches) or 25 x 20 x 10 cm.' };
  }
  return { ok: true, value: { lengthMm: out[0]!, widthMm: out[1]!, heightMm: out[2]! } };
}

const trim0 = (s: string) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);

/**
 * Grams in ounces for an input box: one decimal when that reads back to the same grams, else two
 * (two always do: 0.01 oz is under half a gram), so opening and saving a form never moves a weight.
 */
export function weightInputOunces(grams: number | null | undefined): string {
  if (grams === null || grams === undefined) return '';
  const oz = grams / GRAMS_PER_OUNCE;
  const one = trim0(oz.toFixed(1));
  return Math.round(Number(one) * GRAMS_PER_OUNCE) === grams ? one : trim0(oz.toFixed(2));
}

/** Millimetres in inches for an input box, read back exactly (see weightInputOunces). */
export function lengthInputInches(mm: number | null | undefined): string {
  if (mm === null || mm === undefined) return '';
  const inches = mm / MM_PER_INCH;
  const one = trim0(inches.toFixed(1));
  return Math.round(Number(one) * MM_PER_INCH) === mm ? one : trim0(inches.toFixed(2));
}

/** "10 x 8 x 4" (inches) for an input box; '' when not entered. */
export function dimensionsInputInches(d: { lengthMm?: number | null; widthMm?: number | null; heightMm?: number | null }): string {
  if (!d.lengthMm || !d.widthMm || !d.heightMm) return '';
  return `${lengthInputInches(d.lengthMm)} x ${lengthInputInches(d.widthMm)} x ${lengthInputInches(d.heightMm)}`;
}

/** A weight to read: "12 oz", "12.5 oz", "1 lb 4 oz", "2 lb", "under 0.1 oz"; '' when not entered. */
export function formatWeight(grams: number | null | undefined): string {
  if (grams === null || grams === undefined) return '';
  const tenths = Math.round((grams / GRAMS_PER_OUNCE) * 10);
  if (grams > 0 && tenths === 0) return 'under 0.1 oz';
  if (tenths < 160) return `${trim0((tenths / 10).toFixed(1))} oz`;
  const lb = Math.floor(tenths / 160);
  const oz = (tenths - lb * 160) / 10;
  return oz ? `${lb} lb ${trim0(oz.toFixed(1))} oz` : `${lb} lb`;
}

/** A size to read: "10 × 8 × 4 in"; '' when not all three are entered. */
export function formatDimensions(d: { lengthMm?: number | null; widthMm?: number | null; heightMm?: number | null }): string {
  if (!d.lengthMm || !d.widthMm || !d.heightMm) return '';
  const inch = (mm: number) => trim0((mm / MM_PER_INCH).toFixed(1));
  return `${inch(d.lengthMm)} × ${inch(d.widthMm)} × ${inch(d.heightMm)} in`;
}

/**
 * A weight from another system in a known unit (e.g. Erply's netWeight / grossWeight, or a CSV
 * column of pounds) as whole grams; null for blank, zero, negative or not a number.
 */
export function weightToGrams(value: unknown, unit: WeightUnit): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value.trim()) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  const grams = Math.round(n * GRAMS_PER[unit]);
  return grams >= 1 && grams <= MAX_WEIGHT_GRAMS ? grams : null;
}

/** A length from another system in a known unit as whole millimetres; null for blank, zero or not a number. */
export function lengthToMm(value: unknown, unit: LengthUnit): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value.trim()) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  const mm = Math.round(n * MM_PER[unit]);
  return mm >= 1 && mm <= MAX_DIMENSION_MM ? mm : null;
}
