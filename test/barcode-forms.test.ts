import { describe, expect, it } from 'vitest';
import { barcodeMatches, otherBarcodeForms, upcAToUpcE, upcEToUpcA } from '../src/index.js';

/**
 * Q165: a UPC-E, or a UPC-A's 13-digit form, finds the item that holds its UPC-A (and the other way
 * round). The pairs were worked out by hand from GS1's rule (one for each sixth digit, 0 to 9, which
 * decides where the zeros go), apart from the two textbook ones.
 */
const PAIRS: [upcE: string, upcA: string][] = [
  ['04712000', '047000001200'], // sixth digit 0: N d1 d2 0 0000 d3 d4 d5
  ['03654116', '036100005416'], // 1
  ['12965227', '129200006527'], // 2 (number system 1)
  ['01876333', '018700000633'], // 3: N d1 d2 d3 00000 d4 d5
  ['05287448', '052870000048'], // 4: N d1 d2 d3 d4 00000 d5
  ['06198558', '061985000058'], // 5: N d1 d2 d3 d4 d5 0000 d6
  ['07321665', '073216000065'], // 6
  ['18432770', '184327000070'], // 7 (number system 1)
  ['09543881', '095438000081'], // 8
  ['06054991', '060549000091'], // 9
  ['04252614', '042100005264'], // textbook
  ['01234565', '012345000065'], // textbook: QC's "QC Barcode Candle"
];

describe('UPC-E and UPC-A (Q165)', () => {
  it.each(PAIRS)('%s is the UPC-E of %s, both ways', (upcE, upcA) => {
    expect(upcEToUpcA(upcE)).toBe(upcA);
    expect(upcAToUpcE(upcA)).toBe(upcE);
  });

  it('a UPC-E with a wrong check digit, or another number system, stands for nothing', () => {
    expect(upcEToUpcA('01234566')).toBeNull();
    expect(upcEToUpcA('21234565')).toBeNull(); // number system 2 has no UPC-E
    expect(upcEToUpcA('0123456')).toBeNull();
    expect(upcEToUpcA('0123456a')).toBeNull();
  });

  it('a UPC-A whose zeros are elsewhere has no UPC-E', () => {
    expect(upcAToUpcE('036000291452')).toBeNull(); // the textbook UPC-A on a box of tissues
    expect(upcAToUpcE('012345000041')).toBeNull(); // ends 0000 4, but its maker part doesn't end in 0
    expect(upcAToUpcE('012345000066')).toBeNull(); // check digit wrong
    expect(upcAToUpcE('212345000064')).toBeNull(); // number system 2
  });

  it('where two UPC-Es stand for one UPC-A, both find it, and GS1 order picks the first', () => {
    expect(upcEToUpcA('01204504')).toBe('012000000454'); // sixth digit 0
    expect(upcEToUpcA('01204534')).toBe('012000000454'); // sixth digit 3, the same UPC-A
    expect(upcAToUpcE('012000000454')).toBe('01204504');
    expect(barcodeMatches('012000000454', '01204534')).toBe(true);
  });
});

describe('the other forms a code is looked for in', () => {
  it('a UPC-E: its UPC-A, then that with a 0 in front', () => {
    expect(otherBarcodeForms('01234565')).toEqual(['012345000065', '0012345000065']);
    expect(otherBarcodeForms(' 01234565 ')).toEqual(['012345000065', '0012345000065']);
  });

  it('a 13-digit code starting with 0: the UPC-A without the 0, then its UPC-E', () => {
    expect(otherBarcodeForms('0012345000065')).toEqual(['012345000065', '01234565']);
    expect(otherBarcodeForms('0036000291452')).toEqual(['036000291452']);
  });

  it('a UPC-A: its 13-digit form, then its UPC-E (a catalogue may hold either)', () => {
    expect(otherBarcodeForms('012345000065')).toEqual(['0012345000065', '01234565']);
    expect(otherBarcodeForms('036000291452')).toEqual(['0036000291452']);
  });

  it('nothing for codes that are not these forms or whose check digit is wrong', () => {
    for (const code of ['01234566', '012345000066', '0012345000066', '4006381333931', '12345', 'LD-S', '', '96385074', '1234567890128']) {
      expect(otherBarcodeForms(code), code).toEqual([]);
    }
  });

  it("an item's barcode matches the code in any of its forms, and nothing else", () => {
    expect(barcodeMatches('012345000065', '01234565')).toBe(true);
    expect(barcodeMatches('012345000065', '0012345000065')).toBe(true);
    expect(barcodeMatches('01234565', '012345000065')).toBe(true);
    expect(barcodeMatches('0012345000065', '01234565')).toBe(true);
    expect(barcodeMatches('012345000065', '012345000065')).toBe(true);
    expect(barcodeMatches('012345000065', '01234566')).toBe(false);
    expect(barcodeMatches('042100005264', '01234565')).toBe(false);
    expect(barcodeMatches(null, '01234565')).toBe(false);
    expect(barcodeMatches('', '')).toBe(false);
  });
});
