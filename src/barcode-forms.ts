import { gtinCheckDigitOk } from './catalog-import.js';

/**
 * Q165: one item code in its other barcode forms. Small packages print the 8-digit UPC-E form of a
 * 12-digit UPC-A code, and some scanners send a UPC-A with a 0 in front (its 13-digit EAN-13 form).
 * A code that finds nothing as it was scanned or typed is looked for again in its other forms, by
 * the same rule wherever a code is looked up: the register (both of its stores), the api's searches
 * and the back office.
 *
 * UPC-E is GS1's zero-suppressed UPC-A: number system 0 or 1, six digits and the UPC-A's own check
 * digit. The sixth digit says where the zeros go:
 *
 *   sixth digit 0, 1 or 2:  N d1 d2 d6 0 0 0 0 d3 d4 d5 C
 *   sixth digit 3:          N d1 d2 d3 0 0 0 0 0 d4 d5 C
 *   sixth digit 4:          N d1 d2 d3 d4 0 0 0 0 0 d5 C
 *   sixth digit 5 to 9:     N d1 d2 d3 d4 d5 0 0 0 0 d6 C
 *
 * A code whose check digit is wrong is never turned into another one, so a mistyped number or an
 * 8-digit SKU doesn't find some other item.
 */

/** The 12-digit UPC-A a UPC-E stands for; null when `code` isn't a UPC-E (8 digits, number system 0 or 1, the right check digit). */
export function upcEToUpcA(code: string): string | null {
  const c = code.trim();
  if (!/^[01]\d{7}$/.test(c)) return null;
  const [n, d1, d2, d3, d4, d5, d6, check] = [...c] as [string, string, string, string, string, string, string, string];
  let body: string;
  if (d6 <= '2') body = `${n}${d1}${d2}${d6}0000${d3}${d4}${d5}`;
  else if (d6 === '3') body = `${n}${d1}${d2}${d3}00000${d4}${d5}`;
  else if (d6 === '4') body = `${n}${d1}${d2}${d3}${d4}00000${d5}`;
  else body = `${n}${d1}${d2}${d3}${d4}${d5}0000${d6}`;
  const upcA = `${body}${check}`;
  return gtinCheckDigitOk(upcA) ? upcA : null;
}

/** The 8-digit UPC-E of a 12-digit UPC-A (GS1's first rule that fits); null when it has none. */
export function upcAToUpcE(code: string): string | null {
  const c = code.trim();
  if (!/^[01]\d{11}$/.test(c) || !gtinCheckDigitOk(c)) return null;
  const n = c[0]!;
  const maker = c.slice(1, 6);
  const item = c.slice(6, 11);
  let six: string | null = null;
  if (maker[2]! <= '2' && maker.endsWith('00') && item.startsWith('00')) six = `${maker.slice(0, 2)}${item.slice(2)}${maker[2]}`;
  else if (maker.endsWith('00') && item.startsWith('000')) six = `${maker.slice(0, 3)}${item.slice(3)}3`;
  else if (maker.endsWith('0') && item.startsWith('0000')) six = `${maker.slice(0, 4)}${item[4]}4`;
  else if (item.startsWith('0000') && item[4]! >= '5') six = `${maker}${item[4]}`;
  return six ? `${n}${six}${c[11]}` : null;
}

/**
 * The same item code's other forms, to look for when the code itself finds nothing: for a UPC-E,
 * its UPC-A and that UPC-A with a 0 in front; for a UPC-A, its 13-digit form and its UPC-E; for a
 * 13-digit code starting with 0, the UPC-A without the 0 and its UPC-E. Anything else: none.
 */
export function otherBarcodeForms(code: string): string[] {
  const c = code.trim();
  let upcA: string | null = null;
  if (/^\d{8}$/.test(c)) upcA = upcEToUpcA(c);
  else if (/^\d{12}$/.test(c)) upcA = gtinCheckDigitOk(c) ? c : null;
  else if (/^0\d{12}$/.test(c)) upcA = gtinCheckDigitOk(c) ? c.slice(1) : null;
  if (!upcA) return [];
  const forms = [upcA, `0${upcA}`, upcAToUpcE(upcA)].filter((f): f is string => f !== null && f !== c);
  return [...new Set(forms)];
}

/** Whether an item's barcode is the code that was scanned or typed, as it is or in another form. */
export function barcodeMatches(barcode: string | null | undefined, code: string): boolean {
  if (!barcode) return false;
  const c = code.trim();
  return barcode === c || otherBarcodeForms(c).includes(barcode);
}
