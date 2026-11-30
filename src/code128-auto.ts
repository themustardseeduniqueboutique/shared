import { CODE128_PATTERNS, escapeXml } from './code128.js';

/**
 * Code 128 with automatic code-set switching: runs of digits go in code set C (two digits per
 * symbol), everything else in set B. Scanners decode it to the same text as plain set B, but
 * numeric codes come out much shorter: an 18-digit Erply code is 154 modules instead of 253 (with
 * quiet zones), so on a small label each bar can be wider, which scans far more reliably (and
 * matters on 203 dpi thermal label printers, where a bar can't be thinner than one dot).
 *
 * Rules (the usual minimal-length heuristic): start in C when the text starts with 4+ digits (or
 * is an even number of digits); in B, switch to C for a run of 6+ digits, or 4+ digits at the
 * end, after encoding an odd leading digit in B; in C, switch back to B when fewer than 2 digits
 * are left in the run.
 */

const START_B = 104;
const START_C = 105;
const CODE_B = 100; // in set C: switch to B
const CODE_C = 99; // in set B: switch to C
const STOP = 106;

export function code128AutoValues(text: string): number[] {
  for (const ch of text) {
    const c = ch.charCodeAt(0);
    if (c < 32 || c > 126) throw new Error(`Character "${ch}" can't be put in a Code 128 barcode.`);
  }
  const n = text.length;
  const isDigit = (i: number) => i < n && text.charCodeAt(i) >= 48 && text.charCodeAt(i) <= 57;
  const digitRun = (i: number) => {
    let k = 0;
    while (isDigit(i + k)) k++;
    return k;
  };
  const run0 = digitRun(0);
  let set: 'B' | 'C' = run0 >= 4 || (run0 === n && run0 >= 2 && run0 % 2 === 0) ? 'C' : 'B';
  const values = [set === 'C' ? START_C : START_B];
  let i = 0;
  while (i < n) {
    if (set === 'C') {
      if (digitRun(i) >= 2) {
        values.push(Number(text.slice(i, i + 2)));
        i += 2;
      } else {
        values.push(CODE_B);
        set = 'B';
      }
      continue;
    }
    const run = digitRun(i);
    if (run >= 6 || (run >= 4 && i + run === n)) {
      if (run % 2 === 1) {
        values.push(text.charCodeAt(i) - 32);
        i++;
      }
      values.push(CODE_C);
      set = 'C';
      continue;
    }
    values.push(text.charCodeAt(i) - 32);
    i++;
  }
  const checksum = values.reduce((sum, v, k) => sum + v * (k === 0 ? 1 : k), 0) % 103;
  values.push(checksum, STOP);
  return values;
}

/** Module widths (bar, space, bar, ...) for code128AutoValues, quiet zones excluded. */
export function code128AutoModules(text: string): number[] {
  return code128AutoValues(text).flatMap((v) => [...CODE128_PATTERNS[v]!].map(Number));
}

/** SVG for a Code 128 barcode using the shortest code sets (same options as code128Svg). */
export function code128AutoSvg(text: string, opts: { height?: number; moduleWidth?: number; showText?: boolean } = {}): string {
  const h = opts.height ?? 50;
  const m = opts.moduleWidth ?? 2;
  const quiet = 10 * m;
  let x = quiet;
  let bar = true;
  const rects: string[] = [];
  for (const w of code128AutoModules(text)) {
    if (bar) rects.push(`<rect x="${x}" y="0" width="${w * m}" height="${h}"/>`);
    x += w * m;
    bar = !bar;
  }
  const total = x + quiet;
  const textH = opts.showText === false ? 0 : 14;
  const label = opts.showText === false ? '' : `<text x="${total / 2}" y="${h + 12}" font-family="monospace" font-size="12" text-anchor="middle">${escapeXml(text)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="${h + textH}" viewBox="0 0 ${total} ${h + textH}"><rect width="100%" height="100%" fill="#fff"/><g fill="#000">${rects.join('')}</g>${label}</svg>`;
}
