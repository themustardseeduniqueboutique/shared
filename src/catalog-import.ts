/**
 * Rules for bringing an existing catalog (the store's Erply data) into ours: SKUs, barcodes,
 * opening stock, and the problem report that goes with them. Pure functions with no I/O, so
 * the api importer, its dry run, and any back office preview make the same decisions and
 * print the same report.
 *
 * Measured on the live Erply account (pos `docs/erply-data-inventory.md` §2 and §13): 159
 * non-archived products with a blank code, one code shared by 11 products (a matrix parent and
 * its variations), 6 duplicate barcodes among active items, 38 values that are one product's
 * code and another product's barcode, 427 barcodes holding free text, 809 negative stock rows,
 * one quantity of 99,999,999,999,999, and 2 fractional quantities.
 *
 * Report entries carry the caller's record key (e.g. the Erply productID) and a reason, never
 * the barcode or name itself: some free-text barcode fields could hold anything a person typed.
 */

/** Same limits as the api's `variants.sku` / `variants.barcode` columns. */
export const MAX_SKU_LENGTH = 64;
export const MAX_BARCODE_LENGTH = 64;

/**
 * Above this many units of one item, a quantity is a data error, not stock. A boutique never
 * holds 100,000 of one thing; the live data has one row of 99,999,999,999,999 (a placeholder
 * someone typed). Such rows are imported as 0 and reported, never clamped to a big number,
 * because any clamped value would still be stock that doesn't exist (and would inflate the
 * inventory value report).
 */
export const MAX_IMPORT_ON_HAND = 100_000;

export const IMPORT_ISSUE_KINDS = [
  /** Blank code: the item's own barcode became its SKU. */
  'sku_blank_used_barcode',
  /** Blank code and no usable barcode: a SKU was generated from the fallback (e.g. ERPLY-<productID>). */
  'sku_blank_generated',
  /** Another item already has this code (case, accents and trailing spaces ignored, as the database does). */
  'sku_duplicate',
  /** Longer than 64 characters: generated from the fallback. */
  'sku_too_long',
  /** Control characters or odd whitespace removed from the code. */
  'sku_cleaned',
  /** Not 8, 12, 13 or 14 digits (free text, wrong length): not imported as a barcode. */
  'barcode_invalid',
  /** An earlier item already has this barcode: dropped from this one. */
  'barcode_duplicate',
  /** Equals another active item's SKU (what Erply printed on its labels): dropped, or scans would ring up the wrong item. */
  'barcode_is_other_sku',
  /** Kept, but it equals the SKU of an archived item. Scans find this (active) item. */
  'barcode_matches_inactive_sku',
  /** Kept, but the last digit isn't a valid GTIN check digit (probably mistyped). */
  'barcode_check_digit',
  /** Negative on hand: imported as 0 (count these items). */
  'stock_negative',
  /** Quantity above MAX_IMPORT_ON_HAND (or below its negative): imported as 0. */
  'stock_absurd',
  /** Not a whole number: rounded to the nearest unit. */
  'stock_fractional',
  /** Not a number: imported as 0. */
  'stock_invalid',
] as const;
export type ImportIssueKind = (typeof IMPORT_ISSUE_KINDS)[number];

export interface ImportIssue {
  kind: ImportIssueKind;
  /** The caller's record key (e.g. Erply productID). */
  key: string;
  /** Short reason, e.g. "kept by 1234" or "was -3". Never the barcode, code or name. */
  detail?: string;
}

/** Counts per kind, for the summary line of a report. */
export function countImportIssues(issues: readonly ImportIssue[]): Partial<Record<ImportIssueKind, number>> {
  const out: Partial<Record<ImportIssueKind, number>> = {};
  for (const i of issues) out[i.kind] = (out[i.kind] ?? 0) + 1;
  return out;
}

// ---------- SKUs ----------

/**
 * The identity the database's unique index sees. MySQL/MariaDB's usual collations
 * (utf8mb4_general_ci, utf8mb4_unicode_ci, utf8mb4_0900_ai_ci) compare case-insensitively and
 * mostly ignore accents, and PAD SPACE collations ignore trailing spaces. Two SKUs with the same
 * key would make the import fail on a duplicate-key error, so duplicates are decided on this.
 */
export function skuKey(sku: string): string {
  return sku
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+$/u, '');
}

/** Trims, removes control characters, and turns tabs / no-break spaces / runs of spaces into one space. */
export function cleanCode(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

export interface SkuInput {
  /** Stable record key, e.g. the Erply productID. Used in the report and for suffixes. */
  key: string;
  /** The preferred SKU (Erply `code`). */
  code: string | null | undefined;
  /** The item's manufacturer barcode (Erply `code2`), used as the SKU when the code is blank. */
  barcode?: string | null;
  /** Active items claim codes and barcodes before archived ones. */
  active: boolean;
  /** SKU to use when nothing better is available, e.g. `ERPLY-<productID>` (made unique if needed). */
  fallback: string;
}

/**
 * Gives every row a SKU that is unique the way the database sees it (`skuKey`).
 *  1. Real codes are claimed first, active items before archived ones, then in input order
 *     (sort the input by Erply productID so the oldest item keeps a shared code, as before).
 *  2. A blank code takes the item's own barcode if that is a valid, unclaimed barcode, else the
 *     fallback. A duplicate code becomes `<code>-<key>`. A code over 64 characters takes the
 *     fallback. Anything still clashing gets `-2`, `-3`, ... until it is unique.
 * `reserved` holds SKUs already in our catalog that imported rows must not take.
 */
export function resolveImportSkus(rows: readonly SkuInput[], reserved: Iterable<string> = []): { skus: Map<string, string>; issues: ImportIssue[] } {
  const skus = new Map<string, string>();
  const issues: ImportIssue[] = [];
  const claimedBy = new Map<string, string>(); // skuKey -> row key ('' = reserved)
  for (const r of reserved) claimedBy.set(skuKey(cleanCode(r)), '');

  const ordered = [...rows].map((r, i) => ({ r, i })).sort((a, b) => Number(b.r.active) - Number(a.r.active) || a.i - b.i);
  const pending: { r: SkuInput; code: string; reason: 'blank' | 'duplicate' | 'too_long'; keptBy?: string }[] = [];

  for (const { r } of ordered) {
    const raw = r.code === null || r.code === undefined ? '' : String(r.code);
    const code = cleanCode(raw);
    if (code && code !== raw.trim()) issues.push({ kind: 'sku_cleaned', key: r.key });
    if (!code) {
      pending.push({ r, code, reason: 'blank' });
      continue;
    }
    if (code.length > MAX_SKU_LENGTH) {
      pending.push({ r, code, reason: 'too_long' });
      continue;
    }
    const k = skuKey(code);
    const holder = claimedBy.get(k);
    if (holder !== undefined) {
      pending.push({ r, code, reason: 'duplicate', keptBy: holder });
      continue;
    }
    claimedBy.set(k, r.key);
    skus.set(r.key, code);
  }

  const free = (s: string) => !!s && s.length <= MAX_SKU_LENGTH && !claimedBy.has(skuKey(s));
  const unique = (base: string): string => {
    const b = cleanCode(base).slice(0, MAX_SKU_LENGTH) || 'SKU';
    if (free(b)) return b;
    for (let n = 2; ; n++) {
      const tail = `-${n}`;
      const candidate = `${b.slice(0, MAX_SKU_LENGTH - tail.length)}${tail}`;
      if (free(candidate)) return candidate;
    }
  };
  const claim = (key: string, sku: string) => {
    claimedBy.set(skuKey(sku), key);
    skus.set(key, sku);
  };

  for (const p of pending) {
    if (p.reason === 'blank') {
      const bc = cleanCode(p.r.barcode);
      if (isImportBarcode(bc) && free(bc)) {
        claim(p.r.key, bc);
        issues.push({ kind: 'sku_blank_used_barcode', key: p.r.key });
      } else {
        claim(p.r.key, unique(p.r.fallback));
        issues.push({ kind: 'sku_blank_generated', key: p.r.key });
      }
    } else if (p.reason === 'too_long') {
      claim(p.r.key, unique(p.r.fallback));
      issues.push({ kind: 'sku_too_long', key: p.r.key });
    } else {
      const suffixed = `${p.code}-${p.r.key}`;
      claim(p.r.key, free(suffixed) ? suffixed : unique(p.r.fallback));
      issues.push({ kind: 'sku_duplicate', key: p.r.key, detail: p.keptBy ? `kept by ${p.keptBy}` : 'already in the catalog' });
    }
  }
  return { skus, issues };
}

// ---------- Barcodes ----------

/** 8, 12, 13 or 14 digits: GTIN-8 / UPC-A / EAN-13 / GTIN-14, what a scanner reads off a tag. */
export function isImportBarcode(s: string): boolean {
  return /^(\d{8}|\d{12,14})$/.test(s);
}

/** GTIN check digit (the last digit) is right. Only meaningful for isImportBarcode values. */
export function gtinCheckDigitOk(code: string): boolean {
  if (!/^\d{8,14}$/.test(code)) return false;
  const digits = [...code].map(Number);
  const check = digits.pop()!;
  let sum = 0;
  // Weights 3,1,3,1... from the digit next to the check digit, leftwards.
  for (let i = digits.length - 1, w = 3; i >= 0; i--, w = w === 3 ? 1 : 3) sum += digits[i]! * w;
  return (10 - (sum % 10)) % 10 === check;
}

export interface BarcodeInput {
  key: string;
  barcode: string | null | undefined;
  active: boolean;
}

/**
 * Decides which barcodes are imported. `skus` is the result of resolveImportSkus (every imported
 * row, with or without a barcode) and `activeByKey` says which of those rows are active; a key
 * missing from it counts as archived. Prefer `resolveImportCodes`, which passes both correctly.
 *  - Blank: none. Not 8/12/13/14 digits: dropped (`barcode_invalid`).
 *  - Equal to ANOTHER active item's SKU: dropped (`barcode_is_other_sku`): the register looks up
 *    barcodes before SKUs, so keeping it would make scans of the other item's Erply label ring up
 *    this one. Equal to an ARCHIVED item's SKU: kept and reported (the register only sells active
 *    items, so the scan finds this one).
 *  - The same barcode on several items: the first (active first, then input order) keeps it.
 *  - A wrong GTIN check digit is kept but reported.
 */
export function resolveImportBarcodes(
  rows: readonly BarcodeInput[],
  skus: ReadonlyMap<string, string>,
  activeByKey: ReadonlyMap<string, boolean>,
): { barcodes: Map<string, string | null>; issues: ImportIssue[] } {
  const barcodes = new Map<string, string | null>();
  const issues: ImportIssue[] = [];
  const active = new Map(activeByKey);
  for (const r of rows) if (!active.has(r.key)) active.set(r.key, r.active);
  const skuOwners = new Map<string, string[]>(); // skuKey -> row keys
  for (const [key, sku] of skus) {
    const k = skuKey(sku);
    skuOwners.set(k, [...(skuOwners.get(k) ?? []), key]);
  }
  const keptBy = new Map<string, string>();
  const ordered = [...rows].map((r, i) => ({ r, i })).sort((a, b) => Number(b.r.active) - Number(a.r.active) || a.i - b.i);
  for (const { r } of ordered) {
    const bc = cleanCode(r.barcode);
    if (!bc) {
      barcodes.set(r.key, null);
      continue;
    }
    if (!isImportBarcode(bc) || bc.length > MAX_BARCODE_LENGTH) {
      barcodes.set(r.key, null);
      issues.push({ kind: 'barcode_invalid', key: r.key, detail: /^\d+$/.test(bc) ? `${bc.length} digits` : 'not all digits' });
      continue;
    }
    const others = (skuOwners.get(skuKey(bc)) ?? []).filter((k) => k !== r.key);
    const activeOther = others.find((k) => active.get(k));
    if (activeOther !== undefined) {
      barcodes.set(r.key, null);
      issues.push({ kind: 'barcode_is_other_sku', key: r.key, detail: `SKU of ${activeOther}` });
      continue;
    }
    const first = keptBy.get(bc);
    if (first !== undefined) {
      barcodes.set(r.key, null);
      issues.push({ kind: 'barcode_duplicate', key: r.key, detail: `kept by ${first}` });
      continue;
    }
    keptBy.set(bc, r.key);
    barcodes.set(r.key, bc);
    if (others.length) issues.push({ kind: 'barcode_matches_inactive_sku', key: r.key, detail: `SKU of archived ${others[0]}` });
    if (!gtinCheckDigitOk(bc)) issues.push({ kind: 'barcode_check_digit', key: r.key });
  }
  return { barcodes, issues };
}

/**
 * SKUs and barcodes for a whole catalog in one call (what an importer should use): SKUs first,
 * then barcodes checked against every row's SKU. Returns one entry per input key.
 */
export function resolveImportCodes(
  rows: readonly (SkuInput & { barcode?: string | null })[],
  reserved: Iterable<string> = [],
): { codes: Map<string, { sku: string; barcode: string | null }>; issues: ImportIssue[] } {
  const s = resolveImportSkus(rows, reserved);
  const b = resolveImportBarcodes(
    rows.map((r) => ({ key: r.key, barcode: r.barcode ?? null, active: r.active })),
    s.skus,
    new Map(rows.map((r) => [r.key, r.active])),
  );
  const codes = new Map<string, { sku: string; barcode: string | null }>();
  for (const r of rows) codes.set(r.key, { sku: s.skus.get(r.key)!, barcode: b.barcodes.get(r.key) ?? null });
  return { codes, issues: [...s.issues, ...b.issues] };
}

// ---------- Opening stock ----------

export type StockImportIssueKind = Extract<ImportIssueKind, `stock_${string}`>;

/**
 * Opening on-hand for one item from the old system's quantity. Missing / blank means 0 (Erply
 * omits zero rows). Absurd (|n| > MAX_IMPORT_ON_HAND) → 0. Negative → 0 (the old system sold
 * items it didn't think it had; count them). Fractions → nearest whole unit.
 */
export function normalizeOpeningStock(raw: unknown): { onHand: number; issue: StockImportIssueKind | null; original: number | null } {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return { onHand: 0, issue: null, original: null };
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : Number.NaN;
  if (!Number.isFinite(n)) return { onHand: 0, issue: 'stock_invalid', original: null };
  if (Math.abs(n) > MAX_IMPORT_ON_HAND) return { onHand: 0, issue: 'stock_absurd', original: n };
  if (n < 0) return { onHand: 0, issue: 'stock_negative', original: n };
  if (!Number.isInteger(n)) return { onHand: Math.round(n), issue: 'stock_fractional', original: n };
  return { onHand: n, issue: null, original: n };
}
