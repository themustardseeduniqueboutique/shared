import qrcode from 'qrcode-generator';

/**
 * A QR code as a scalable SVG for labels: the viewBox is in modules (quiet zone included),
 * black squares on white, sized with CSS. Error correction M (survives about 15 % damage).
 * The register's scan box reads whatever a 2D scanner types, so a QR code holding an item's
 * barcode or SKU finds the item like the 1D barcode does (a laser 1D scanner can't read it).
 */
export function qrCodeSvg(value: string, opts: { quietZone?: number } = {}): string {
  const quiet = opts.quietZone ?? 2;
  const qr = qrcode(0, 'M');
  qr.addData(value);
  qr.make();
  const n = qr.getModuleCount();
  const size = n + quiet * 2;
  let d = '';
  for (let row = 0; row < n; row++) {
    let col = 0;
    while (col < n) {
      if (!qr.isDark(row, col)) {
        col++;
        continue;
      }
      const start = col;
      while (col < n && qr.isDark(row, col)) col++;
      d += `M${start + quiet} ${row + quiet}h${col - start}v1h-${col - start}z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path fill="#000" d="${d}"/></svg>`;
}
