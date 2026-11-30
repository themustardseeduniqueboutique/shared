/**
 * Embedded preview pictures on receipt image blocks (QC finding Q12).
 *
 * An image block's optional `dataUrl` is shown in previews and browser printouts (printers use
 * the 1-bit raster instead). It must be an embedded raster picture: never an external URL
 * (tracking, mixed content, CSP) and never SVG (SVG can carry scripts).
 */

/** At most 400,000 characters (about 300 KB of picture); the back office makes ~100 KB at most. */
export const MAX_IMAGE_DATA_URL_CHARS = 400_000;

export const IMAGE_DATA_URL_PATTERN = /^data:image\/(png|jpeg|gif|webp|bmp);base64,[A-Za-z0-9+/=]+$/;

/** True for a PNG/JPEG/GIF/WebP/BMP base64 data URL within the size cap. */
export function isImageDataUrl(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_IMAGE_DATA_URL_CHARS && IMAGE_DATA_URL_PATTERN.test(value);
}
