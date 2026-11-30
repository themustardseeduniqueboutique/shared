import { describe, expect, it } from 'vitest';
import {
  MAX_IMPORT_ON_HAND,
  cleanCode,
  countImportIssues,
  gtinCheckDigitOk,
  isImportBarcode,
  normalizeOpeningStock,
  resolveImportBarcodes,
  resolveImportCodes,
  resolveImportSkus,
  skuKey,
  type SkuInput,
} from '../src/catalog-import.js';

const row = (key: string, code: string | null, extra: Partial<SkuInput> = {}): SkuInput => ({ key, code, active: true, fallback: `ERPLY-${key}`, ...extra });

describe('skuKey (what the database unique index compares)', () => {
  it('ignores case, accents and trailing spaces, but not inner spaces', () => {
    expect(skuKey('Café-1')).toBe(skuKey('CAFE-1'));
    expect(skuKey('ABC  ')).toBe(skuKey('abc'));
    expect(skuKey('AB C')).not.toBe(skuKey('ABC'));
  });

  it('cleans control characters and odd whitespace', () => {
    expect(cleanCode(' A\tB  C\u0007 ')).toBe('A B C');
    expect(cleanCode(null)).toBe('');
    expect(cleanCode(12345)).toBe('12345');
  });
});

describe('resolveImportSkus', () => {
  it('keeps unique codes as they are', () => {
    const { skus, issues } = resolveImportSkus([row('1', '370628390089900001'), row('2', '012345678905'), row('3', 'LD-S')]);
    expect([...skus.values()]).toEqual(['370628390089900001', '012345678905', 'LD-S']);
    expect(issues).toEqual([]);
  });

  it('fills blank codes from the barcode, else the fallback', () => {
    const { skus, issues } = resolveImportSkus([row('1', ''), row('2', null, { barcode: '036000291452' }), row('3', '  ', { barcode: 'free text' })]);
    expect(Object.fromEntries(skus)).toEqual({ '1': 'ERPLY-1', '2': '036000291452', '3': 'ERPLY-3' });
    expect(issues.map((i) => [i.key, i.kind])).toEqual([
      ['1', 'sku_blank_generated'],
      ['2', 'sku_blank_used_barcode'],
      ['3', 'sku_blank_generated'],
    ]);
  });

  it('a shared code stays with the first item; the rest get <code>-<key>', () => {
    // A matrix parent's 10 variations share its code in the live data.
    const rows = ['101', '102', '103'].map((k) => row(k, 'MX-100'));
    const { skus, issues } = resolveImportSkus(rows);
    expect(Object.fromEntries(skus)).toEqual({ '101': 'MX-100', '102': 'MX-100-102', '103': 'MX-100-103' });
    expect(issues).toEqual([
      { kind: 'sku_duplicate', key: '102', detail: 'kept by 101' },
      { kind: 'sku_duplicate', key: '103', detail: 'kept by 101' },
    ]);
  });

  it('treats codes the database would see as equal as duplicates (case, accents)', () => {
    const { skus, issues } = resolveImportSkus([row('1', 'abc-1'), row('2', 'ABC-1'), row('3', 'Crème'), row('4', 'CREME')]);
    expect(skus.get('2')).toBe('ABC-1-2');
    expect(skus.get('4')).toBe('CREME-4');
    expect(issues.filter((i) => i.kind === 'sku_duplicate')).toHaveLength(2);
    const keys = [...skus.values()].map(skuKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('gives active items the code before archived ones', () => {
    const { skus } = resolveImportSkus([row('1', 'X1', { active: false }), row('2', 'X1')]);
    expect(skus.get('2')).toBe('X1');
    expect(skus.get('1')).toBe('X1-1');
  });

  it('real codes win over derived ones, so a blank code never steals a later code', () => {
    const { skus } = resolveImportSkus([row('1', '', { barcode: '036000291452' }), row('2', '036000291452')]);
    expect(skus.get('2')).toBe('036000291452');
    expect(skus.get('1')).toBe('ERPLY-1');
  });

  it('never produces a clash, even when suffixes and fallbacks are taken', () => {
    const { skus, issues } = resolveImportSkus(
      [row('1', 'A'), row('2', 'A', { fallback: 'ERPLY-2' }), row('3', 'A-2'), row('4', ''), row('5', 'x'.repeat(65), { fallback: 'ERPLY-4' })],
      ['ERPLY-4', 'a-2-x'],
    );
    const values = [...skus.values()];
    expect(new Set(values.map(skuKey)).size).toBe(5);
    expect(values.every((v) => v.length <= 64)).toBe(true);
    expect(skus.get('4')).toBe('ERPLY-4-2'); // ERPLY-4 is reserved (already in the catalog)
    expect(skus.get('5')).toBe('ERPLY-4-3');
    expect(issues.find((i) => i.key === '5')!.kind).toBe('sku_too_long');
    // Row 2's suffixed form "A-2" is row 3's real code, so it falls back.
    expect(skus.get('2')).toBe('ERPLY-2');
  });

  it('reports cleaned codes', () => {
    const { skus, issues } = resolveImportSkus([row('1', 'AB\tCD')]);
    expect(skus.get('1')).toBe('AB CD');
    expect(issues).toEqual([{ kind: 'sku_cleaned', key: '1' }]);
  });
});

describe('barcodes', () => {
  it('validates GTIN shape and check digits', () => {
    expect(isImportBarcode('036000291452')).toBe(true);
    expect(isImportBarcode('12345678')).toBe(true);
    expect(isImportBarcode('1234567890')).toBe(false);
    expect(isImportBarcode('ABC12345')).toBe(false);
    expect(gtinCheckDigitOk('036000291452')).toBe(true);
    expect(gtinCheckDigitOk('4006381333931')).toBe(true);
    expect(gtinCheckDigitOk('96385074')).toBe(true);
    expect(gtinCheckDigitOk('036000291453')).toBe(false);
  });

  it('drops free text, duplicates, and barcodes that are another active item\'s SKU', () => {
    const skuRows = [row('1', 'S1'), row('2', 'S2'), row('3', 'S3'), row('4', '036000291452'), row('5', '4006381333931', { active: false }), row('6', 'S6')];
    const { skus } = resolveImportSkus(skuRows);
    const { barcodes, issues } = resolveImportBarcodes(
      [
        { key: '1', barcode: 'see notes', active: true },
        { key: '2', barcode: '96385074', active: true },
        { key: '3', barcode: '96385074', active: true },
        { key: '6', barcode: '036000291452', active: true },
        { key: '2b', barcode: '', active: true },
        { key: '7', barcode: '4006381333931', active: true },
        { key: '8', barcode: '036000291453', active: true },
      ],
      skus,
      new Map(skuRows.map((r) => [r.key, r.active])),
    );
    expect(Object.fromEntries(barcodes)).toEqual({ '1': null, '2': '96385074', '3': null, '6': null, '2b': null, '7': '4006381333931', '8': '036000291453' });
    expect(issues).toEqual([
      { kind: 'barcode_invalid', key: '1', detail: 'not all digits' },
      { kind: 'barcode_duplicate', key: '3', detail: 'kept by 2' },
      { kind: 'barcode_is_other_sku', key: '6', detail: 'SKU of 4' },
      { kind: 'barcode_matches_inactive_sku', key: '7', detail: 'SKU of archived 5' },
      { kind: 'barcode_check_digit', key: '8' },
    ]);
  });

  it('an active item keeps a shared barcode over an archived one; a barcode equal to its own SKU is fine', () => {
    const { skus } = resolveImportSkus([row('1', '', { barcode: '036000291452' }), row('2', 'S2')]);
    const { barcodes, issues } = resolveImportBarcodes(
      [
        { key: '2', barcode: '96385074', active: false },
        { key: '1', barcode: '036000291452', active: true },
        { key: '3', barcode: '96385074', active: true },
      ],
      skus,
      new Map([['1', true], ['2', false]]),
    );
    expect(barcodes.get('1')).toBe('036000291452');
    expect(barcodes.get('3')).toBe('96385074');
    expect(barcodes.get('2')).toBeNull();
    expect(countImportIssues(issues)).toEqual({ barcode_duplicate: 1 });
  });
});

describe('resolveImportCodes', () => {
  it('resolves a catalog in one call with one report', () => {
    const { codes, issues } = resolveImportCodes([
      { key: '10', code: 'MX', barcode: null, active: true, fallback: 'ERPLY-10' },
      { key: '11', code: 'MX', barcode: '036000291452', active: true, fallback: 'ERPLY-11' },
      { key: '12', code: '', barcode: 'MX', active: true, fallback: 'ERPLY-12' },
      { key: '13', code: 'P13', barcode: 'MX', active: true, fallback: 'ERPLY-13' },
    ]);
    expect(Object.fromEntries(codes)).toEqual({
      '10': { sku: 'MX', barcode: null },
      '11': { sku: 'MX-11', barcode: '036000291452' },
      '12': { sku: 'ERPLY-12', barcode: null },
      '13': { sku: 'P13', barcode: null },
    });
    expect(countImportIssues(issues)).toEqual({ sku_duplicate: 1, sku_blank_generated: 1, barcode_invalid: 2 });
  });
});

describe('normalizeOpeningStock', () => {
  it('imports negative, absurd and invalid quantities as 0 and says why', () => {
    expect(normalizeOpeningStock(-3)).toEqual({ onHand: 0, issue: 'stock_negative', original: -3 });
    expect(normalizeOpeningStock('99999999999999.99')).toEqual({ onHand: 0, issue: 'stock_absurd', original: 99999999999999.99 });
    expect(normalizeOpeningStock(-(MAX_IMPORT_ON_HAND + 1)).issue).toBe('stock_absurd');
    expect(normalizeOpeningStock('abc')).toEqual({ onHand: 0, issue: 'stock_invalid', original: null });
    expect(normalizeOpeningStock(Number.NaN).issue).toBe('stock_invalid');
    expect(normalizeOpeningStock({}).issue).toBe('stock_invalid');
  });

  it('rounds fractions, keeps whole numbers, and treats missing as 0', () => {
    expect(normalizeOpeningStock(2.6)).toEqual({ onHand: 3, issue: 'stock_fractional', original: 2.6 });
    expect(normalizeOpeningStock(' 7 ')).toEqual({ onHand: 7, issue: null, original: 7 });
    expect(normalizeOpeningStock(MAX_IMPORT_ON_HAND)).toEqual({ onHand: MAX_IMPORT_ON_HAND, issue: null, original: MAX_IMPORT_ON_HAND });
    expect(normalizeOpeningStock(undefined)).toEqual({ onHand: 0, issue: null, original: null });
    expect(normalizeOpeningStock('')).toEqual({ onHand: 0, issue: null, original: null });
  });
});
