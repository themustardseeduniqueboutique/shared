/**
 * Code 128 (subset B) encoder for on-screen and browser-printed barcodes. Thermal
 * printers draw their own barcodes from the value (ESC/POS GS k), so this is only for
 * previews and the browser-print fallback. The pattern table is checked against an
 * independent implementation in the tests.
 */

/** Bar/space module widths for symbol values 0-106 (106 = stop, 7 elements). */
export const CODE128_PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

const START_B = 104;
const STOP = 106;

/** Symbol values for `text` in subset B, including start, checksum and stop. */
export function code128Values(text: string): number[] {
  const values = [START_B];
  for (const ch of text) {
    const c = ch.charCodeAt(0);
    if (c < 32 || c > 126) throw new Error(`Character "${ch}" can't be put in a Code 128 barcode.`);
    values.push(c - 32);
  }
  const checksum = values.reduce((sum, v, i) => sum + v * (i === 0 ? 1 : i), 0) % 103;
  values.push(checksum, STOP);
  return values;
}

/** Module widths, alternating bar/space starting with a bar, including quiet zones excluded. */
export function code128Modules(text: string): number[] {
  return code128Values(text).flatMap((v) => [...CODE128_PATTERNS[v]!].map(Number));
}

/** SVG for a Code 128 barcode. */
export function code128Svg(text: string, opts: { height?: number; moduleWidth?: number; showText?: boolean } = {}): string {
  const h = opts.height ?? 50;
  const m = opts.moduleWidth ?? 2;
  const quiet = 10 * m;
  let x = quiet;
  let bar = true;
  const rects: string[] = [];
  for (const w of code128Modules(text)) {
    if (bar) rects.push(`<rect x="${x}" y="0" width="${w * m}" height="${h}"/>`);
    x += w * m;
    bar = !bar;
  }
  const total = x + quiet;
  const textH = opts.showText === false ? 0 : 14;
  const label = opts.showText === false ? '' : `<text x="${total / 2}" y="${h + 12}" font-family="monospace" font-size="12" text-anchor="middle">${escapeXml(text)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="${h + textH}" viewBox="0 0 ${total} ${h + textH}"><rect width="100%" height="100%" fill="#fff"/><g fill="#000">${rects.join('')}</g>${label}</svg>`;
}

export function escapeXml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
