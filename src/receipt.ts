import { formatUsd } from './money.js';
import type { SaleRecord } from './schemas.js';

/**
 * Receipt layout as plain text lines. The register turns these into ESC/POS bytes;
 * the back office can show the same lines for reprints. Keeping layout here means
 * every receipt, wherever it's printed, shows the discount total.
 *
 * Column width depends on the printer and font. 42 is a common default for 80mm
 * paper, but the TM-T88V / TM-H6000IV setting is UNVERIFIED until Spike B.
 */

export interface StoreInfo {
  name: string;
  addressLines: string[];
  phone?: string;
  footerLines?: string[];
}

export type ReceiptLine =
  | { kind: 'text'; text: string; align?: 'left' | 'center' | 'right'; bold?: boolean; double?: boolean }
  | { kind: 'rule' }
  | { kind: 'feed'; lines: number };

export interface ReceiptOptions {
  width?: number;
  staffName?: string;
  timeZone?: string;
  reprint?: boolean;
}

function twoCol(left: string, right: string, width: number): string {
  const space = width - right.length;
  const l = left.length > space - 1 ? left.slice(0, Math.max(0, space - 1)) : left;
  return l + ' '.repeat(Math.max(1, width - l.length - right.length)) + right;
}

function formatPpm(ppm: number): string {
  return `${(ppm / 10_000).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}%`;
}

export function buildReceipt(sale: SaleRecord, store: StoreInfo, opts: ReceiptOptions = {}): ReceiptLine[] {
  const width = opts.width ?? 42;
  const sign = sale.kind === 'return' ? -1 : 1;
  const money = (c: number) => formatUsd(c * sign);
  const out: ReceiptLine[] = [];
  const text = (t: string, extra: Partial<Extract<ReceiptLine, { kind: 'text' }>> = {}) =>
    out.push({ kind: 'text', text: t, ...extra });

  text(store.name, { align: 'center', bold: true, double: true });
  for (const a of store.addressLines) text(a, { align: 'center' });
  if (store.phone) text(store.phone, { align: 'center' });
  out.push({ kind: 'feed', lines: 1 });

  if (opts.reprint) text('*** REPRINT ***', { align: 'center', bold: true });
  if (sale.kind === 'return') text('RETURN', { align: 'center', bold: true, double: true });

  const when = new Date(sale.completedAt).toLocaleString('en-US', {
    timeZone: opts.timeZone ?? 'America/Chicago',
    dateStyle: 'short',
    timeStyle: 'short',
  });
  text(twoCol(`Receipt ${sale.receiptNumber}`, when, width));
  if (opts.staffName) text(`Cashier: ${opts.staffName}`);
  out.push({ kind: 'rule' });

  for (const l of sale.lines) {
    const qty = l.quantity > 1 ? `${l.quantity} @ ${formatUsd(l.unitPriceCents)}` : '';
    text(twoCol(l.description, money(l.grossCents), width));
    if (qty) text(`  ${qty}`);
    if (l.lineDiscountCents > 0) text(twoCol('  Discount', money(-l.lineDiscountCents), width));
    text(`  ${l.sku}`);
  }
  out.push({ kind: 'rule' });

  text(twoCol('Subtotal', money(sale.subtotalCents), width));
  const cartDiscount = sale.lines.reduce((a, l) => a + l.cartDiscountCents, 0);
  if (cartDiscount > 0) text(twoCol('Order discount', money(-cartDiscount), width));
  for (const t of sale.taxes) text(twoCol(`${t.name} ${formatPpm(t.ratePpm)}`, money(t.taxCents), width));
  text(twoCol(sale.kind === 'return' ? 'REFUND TOTAL' : 'TOTAL', money(sale.totalCents), width), { bold: true });
  out.push({ kind: 'feed', lines: 1 });

  for (const t of sale.tenders) {
    const label =
      t.type === 'card'
        ? `${t.cardBrand ?? 'Card'}${t.last4 ? ` ****${t.last4}` : ''}`
        : t.type === 'gift_card'
          ? 'Gift card'
          : t.type === 'store_credit'
            ? 'Store credit'
            : 'Cash';
    text(twoCol(label, formatUsd(t.amountCents), width));
    if (t.type === 'card' && t.authCode) text(`  Auth ${t.authCode}`);
  }
  if (sale.changeDueCents > 0) text(twoCol('Change', formatUsd(sale.changeDueCents), width));

  // Pain point #1: always show total discounts, even when zero, so staff and customers can rely on it.
  out.push({ kind: 'rule' });
  text(twoCol(sale.kind === 'return' ? 'Discounts reversed' : 'Total discounts', formatUsd(sale.discountTotalCents), width), {
    bold: true,
  });
  out.push({ kind: 'feed', lines: 1 });

  for (const f of store.footerLines ?? []) text(f, { align: 'center' });
  out.push({ kind: 'feed', lines: 3 });
  return out;
}

/** Renders receipt lines as plain text (for previews, tests, and the back office). */
export function receiptToText(lines: readonly ReceiptLine[], width = 42): string {
  return lines
    .flatMap((l) => {
      if (l.kind === 'rule') return ['-'.repeat(width)];
      if (l.kind === 'feed') return Array<string>(l.lines).fill('');
      const t = l.text.slice(0, width);
      if (l.align === 'center') return [' '.repeat(Math.floor((width - t.length) / 2)) + t];
      if (l.align === 'right') return [t.padStart(width)];
      return [t];
    })
    .join('\n');
}
