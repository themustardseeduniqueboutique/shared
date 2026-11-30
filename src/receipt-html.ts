import qrcode from 'qrcode-generator';
import { charsFor, type Align, type RasterImage, type ReceiptLine } from './receipt.js';
import { code128Svg, escapeXml } from './code128.js';
import { isImageDataUrl } from './receipt-image.js';

/**
 * Renders receipt lines as a self-contained HTML fragment that looks like the thermal
 * printout: monospace text in the configured width, real images, barcodes and QR codes.
 * Used for the back office designer preview and the web register's browser printing.
 */

function rasterToSvg(img: RasterImage): string {
  const bytes = typeof atob === 'function' ? Uint8Array.from(atob(img.data), (c) => c.charCodeAt(0)) : Uint8Array.from(Buffer.from(img.data, 'base64'));
  const rowBytes = Math.ceil(img.width / 8);
  const runs: string[] = [];
  for (let y = 0; y < img.height; y++) {
    let start = -1;
    for (let x = 0; x <= img.width; x++) {
      const on = x < img.width && ((bytes[y * rowBytes + (x >> 3)] ?? 0) & (0x80 >> (x & 7))) !== 0;
      if (on && start < 0) start = x;
      if (!on && start >= 0) {
        runs.push(`M${start} ${y}h${x - start}v1h-${x - start}z`);
        start = -1;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${img.width}" height="${img.height}" viewBox="0 0 ${img.width} ${img.height}" shape-rendering="crispEdges"><path fill="#000" d="${runs.join('')}"/></svg>`;
}

function qrSvg(value: string, size: number): string {
  const qr = qrcode(0, 'M');
  qr.addData(value);
  qr.make();
  return qr.createSvgTag({ cellSize: size, margin: 2, scalable: false });
}

const alignCss = (a?: Align) => (a === 'center' ? 'center' : a === 'right' ? 'right' : 'left');

/**
 * @param width characters per line (same as the printer setting)
 * @param dotsPerLine printer dots across the paper, used to scale images (512 ≈ 80 mm)
 */
export function receiptToHtml(lines: readonly ReceiptLine[], width = 42, dotsPerLine = 512): string {
  const px = (dots: number) => `${((dots / dotsPerLine) * 100).toFixed(2)}%`;
  const body = lines
    .map((l) => {
      switch (l.kind) {
        case 'rule':
          return `<div class="r-line">${escapeXml((l.char ?? '-').repeat(width))}</div>`;
        case 'feed':
          return '<div class="r-line">&nbsp;</div>'.repeat(l.lines);
        case 'image': {
          // Only an embedded raster picture is used as-is (QC Q12); anything else falls back to the raster itself.
          const src = isImageDataUrl(l.dataUrl) ? l.dataUrl : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(rasterToSvg(l.image))}`;
          return `<div class="r-block" style="text-align:${alignCss(l.align)}"><img alt="" src="${escapeXml(src)}" style="width:${px(l.image.width)};image-rendering:pixelated"></div>`;
        }
        case 'barcode': {
          let svg: string;
          try {
            svg = code128Svg(l.value, { height: l.height, showText: l.showText });
          } catch {
            svg = `<span>${escapeXml(l.value)}</span>`;
          }
          return `<div class="r-block" style="text-align:${alignCss(l.align)}">${svg}</div>`;
        }
        case 'qr':
          return `<div class="r-block" style="text-align:${alignCss(l.align)}">${qrSvg(l.value, l.size)}</div>`;
        default: {
          const big = charsFor(width, l.size, l.double) !== width;
          const tall = l.size === 'tall' || l.size === 'large' || l.double;
          const style = [
            `text-align:${alignCss(l.align)}`,
            l.bold ? 'font-weight:700' : '',
            big ? 'letter-spacing:0.5ch;font-size:1em' : '',
            tall ? 'transform:scaleY(1.6);transform-origin:top;margin-bottom:0.6em' : '',
          ]
            .filter(Boolean)
            .join(';');
          // Wide text: each character takes two columns, approximated with letter spacing.
          const t = big ? l.text : l.text;
          return `<div class="r-line" style="${style}">${escapeXml(t) || '&nbsp;'}</div>`;
        }
      }
    })
    .join('');
  return `<div class="receipt-paper" style="--chars:${width}">${body}</div>`;
}

/** CSS for receiptToHtml output (embed once per page or print frame). */
export const RECEIPT_HTML_CSS = `
.receipt-paper { background:#fff; color:#000; font:12px/1.3 "Courier New", ui-monospace, monospace; width:calc(var(--chars) * 1ch + 1.5em); padding:0.75em; box-sizing:content-box; }
.receipt-paper .r-line { white-space:pre; min-height:1.3em; }
.receipt-paper .r-block { margin:0.3em 0; }
.receipt-paper .r-block svg, .receipt-paper .r-block img { max-width:100%; height:auto; vertical-align:top; }
`;
