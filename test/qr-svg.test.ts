import { describe, expect, it } from 'vitest';
import qrcode from 'qrcode-generator';
import { qrCodeSvg } from '../src/qr-svg.js';

/** Reads the dark modules back out of the SVG path (runs "M{x} {y}h{w}v1h-{w}z"). */
function darkCells(svg: string): Set<string> {
  const d = /<path fill="#000" d="([^"]*)"/.exec(svg)![1]!;
  const cells = new Set<string>();
  for (const m of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-(\d+)z/g)) {
    const [x, y, w, back] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    expect(back).toBe(w);
    for (let i = 0; i < w; i++) cells.add(`${x + i},${y}`);
  }
  return cells;
}

describe('QR code SVG for labels', () => {
  it('draws exactly the modules of the QR code, inside a quiet zone, scalable', () => {
    for (const value of ['0001', 'LD-S', 'QA-ABC234', '370628390089900012', 'Silk scarf / Rose']) {
      const svg = qrCodeSvg(value);
      const qr = qrcode(0, 'M');
      qr.addData(value);
      qr.make();
      const n = qr.getModuleCount();
      expect(svg).toContain(`viewBox="0 0 ${n + 4} ${n + 4}"`);
      expect(svg.slice(0, svg.indexOf('>'))).not.toContain('width='); // the <svg> is sized by CSS
      const want = new Set<string>();
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) want.add(`${c + 2},${r + 2}`);
      expect(darkCells(svg)).toEqual(want);
    }
  });

  it('short codes stay in the smallest QR version (21 modules), so they print large on a 1" label', () => {
    expect(qrCodeSvg('0001')).toContain('viewBox="0 0 25 25"');
    expect(qrCodeSvg('0001', { quietZone: 4 })).toContain('viewBox="0 0 29 29"');
  });
});
