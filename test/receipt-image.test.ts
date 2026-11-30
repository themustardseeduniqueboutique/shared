import { describe, expect, it } from 'vitest';
import { IMAGE_DATA_URL_PATTERN, MAX_IMAGE_DATA_URL_CHARS, ReceiptBlockSchema, isImageDataUrl, receiptToHtml } from '../src/index.js';

// 8 x 1 dots, all black.
const image = { width: 8, height: 1, data: Buffer.from([0xff]).toString('base64') };
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABc3UBGAAAAABJRU5ErkJggg==';
const block = (dataUrl: string) => ReceiptBlockSchema.safeParse({ type: 'image', image, dataUrl });

describe('receipt image preview pictures (QC Q12)', () => {
  it('accepts embedded raster pictures', () => {
    for (const type of ['png', 'jpeg', 'gif', 'webp', 'bmp']) expect(block(`data:image/${type};base64,AAAA`).success, type).toBe(true);
    expect(block(png).success).toBe(true);
    expect(ReceiptBlockSchema.safeParse({ type: 'image', image }).success).toBe(true); // dataUrl is optional
  });

  it('rejects external URLs, SVG, other data types and attribute injection', () => {
    for (const bad of [
      'https://example.com/logo.png',
      '//example.com/logo.png',
      'javascript:alert(1)',
      'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      'data:image/svg+xml;charset=utf-8,%3Csvg%3E',
      'data:text/html;base64,PGgxPmhpPC9oMT4=',
      'data:image/png,rawbytes',
      'data:image/png;base64,AAAA" onerror="alert(1)',
      'data:image/png;base64,AA AA',
      ' data:image/png;base64,AAAA',
      'DATA:IMAGE/PNG;BASE64,AAAA',
    ]) {
      expect(block(bad).success, bad).toBe(false);
      expect(isImageDataUrl(bad), bad).toBe(false);
    }
  });

  it('caps the size', () => {
    const prefix = 'data:image/png;base64,';
    const atLimit = prefix + 'A'.repeat(MAX_IMAGE_DATA_URL_CHARS - prefix.length);
    expect(block(atLimit).success).toBe(true);
    expect(block(atLimit + 'A').success).toBe(false);
    expect(isImageDataUrl(atLimit + 'A')).toBe(false);
    expect(IMAGE_DATA_URL_PATTERN.test(atLimit + 'A')).toBe(true); // the cap is separate from the pattern
  });

  it('previews never use an unsafe picture, falling back to the printed dots', () => {
    const safe = receiptToHtml([{ kind: 'image', image, dataUrl: png }]);
    expect(safe).toContain(png);
    const unsafe = receiptToHtml([{ kind: 'image', image, dataUrl: 'https://example.com/track.png' }]);
    expect(unsafe).not.toContain('example.com');
    expect(unsafe).toContain('data:image/svg+xml');
  });
});
