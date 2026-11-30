import { describe, expect, it } from 'vitest';
import { code128Values } from '../src/code128.js';
import { code128AutoModules, code128AutoSvg, code128AutoValues } from '../src/code128-auto.js';

/** Independent decoder: symbol values back to text, checking start, checksum and stop. */
function decode(values: number[]): string {
  const stop = values.at(-1);
  if (stop !== 106) throw new Error('no stop');
  const body = values.slice(0, -2);
  const check = values.at(-2)!;
  const sum = body.reduce((s, v, k) => s + v * (k === 0 ? 1 : k), 0) % 103;
  if (sum !== check) throw new Error(`bad checksum ${check} != ${sum}`);
  let set = body[0] === 105 ? 'C' : body[0] === 104 ? 'B' : 'A';
  let out = '';
  for (const v of body.slice(1)) {
    if (set === 'C') {
      if (v === 100) set = 'B';
      else if (v < 100) out += String(v).padStart(2, '0');
      else throw new Error(`unexpected ${v} in C`);
    } else {
      if (v === 99) set = 'C';
      else if (v < 95) out += String.fromCharCode(v + 32);
      else throw new Error(`unexpected ${v} in B`);
    }
  }
  return out;
}

const samples = ['0001', '370628390089900012', '036000291452', 'LD-S', 'QA-7K2M9P', 'R1-000042', '12345AB', 'A1234567B', 'AB123456', '1', '12', '123', 'X', 'Sz 10 / 2T', '000000000000000001'];

describe('code128 auto (sets B and C)', () => {
  it('always decodes back to the same text with a valid checksum', () => {
    for (const s of samples) expect(decode(code128AutoValues(s)), s).toBe(s);
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let k = 0; k < 500; k++) {
      const len = 1 + Math.floor(rnd() * 24);
      let s = '';
      for (let j = 0; j < len; j++) s += rnd() < 0.6 ? String(Math.floor(rnd() * 10)) : String.fromCharCode(32 + Math.floor(rnd() * 95));
      expect(decode(code128AutoValues(s)), JSON.stringify(s)).toBe(s);
    }
  });

  it('is never longer than plain set B, and much shorter for long numbers', () => {
    for (const s of samples) expect(code128AutoValues(s).length, s).toBeLessThanOrEqual(code128Values(s).length);
    // 18-digit Erply code: start + 9 pairs + check + stop = 12 symbols (set B needs 21).
    expect(code128AutoValues('370628390089900012')).toHaveLength(12);
    expect(code128AutoModules('370628390089900012').reduce((a, b) => a + b, 0)).toBe(11 * 11 + 13);
  });

  it('is identical to set B when there is nothing to compress', () => {
    expect(code128AutoValues('LD-S')).toEqual(code128Values('LD-S'));
    expect(code128AutoValues('1')).toEqual(code128Values('1'));
  });

  it('refuses characters Code 128 set B cannot carry', () => {
    expect(() => code128AutoValues('Café')).toThrow(/can't be put/);
  });

  it('draws an SVG', () => {
    const svg = code128AutoSvg('0001', { height: 30, showText: false });
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).not.toContain('<text');
    expect(code128AutoSvg('<x>')).toContain('&lt;x&gt;');
  });
});
