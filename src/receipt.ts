import { z } from 'zod';
import { cashRoundingCents } from './cash-rounding.js';
import { TAX_EXEMPTION_SHORT_LABELS, taxExemptionLabel } from './tax-exempt.js';
import { formatUsd } from './money.js';
import { formatDisplayDayDate } from './display-format.js';
import { GIFT_CARD_VARIANT_ID } from './giftcards.js';
import { ORDER_PAYMENT_VARIANT_ID } from './orders.js';
import type { SaleRecord } from './schemas.js';
import { isReturnedLine } from './customers.js';
import { returnedLines, soldLines } from './exchange.js';
import { IMAGE_DATA_URL_PATTERN, MAX_IMAGE_DATA_URL_CHARS } from './receipt-image.js';
import { isVoidRecord } from './voids.js';
import { linePointsCents } from './points-discount.js';
import { formatCouponCode, normalizeCouponCode } from './coupons.js';
import { isPracticeCard } from './payments.js';

/**
 * Customizable receipts.
 *
 * A receipt is a TEMPLATE: an ordered list of blocks (text with placeholders, images,
 * tables, the item list, totals, payments, barcodes, QR codes, lines and spacing).
 * The back office edits the template; registers get it with the catalog and render it
 * here, so every printout, preview and reprint uses the same code.
 *
 * Rendering produces device-neutral ReceiptLines. The register turns them into ESC/POS
 * printer commands; receiptToText / receiptToHtml make previews and browser printouts.
 *
 * The "Total discounts" block is required in every template (Erply pain point #1); it
 * prints whenever a discount was given (hidden at $0.00 unless the store turns that off).
 */

// ---------------------------------------------------------------- template schema

const align = z.enum(['left', 'center', 'right']).default('left');
/**
 * Which receipts a block appears on. 'sales' = sales and exchanges (the customer bought
 * something), 'returns' = returns only, 'exchanges' = exchanges only.
 */
const SHOW_ON = z.enum(['always', 'sales', 'returns', 'exchanges', 'reprints', 'originals']);
const showOn = SHOW_ON.default('always');
const base = { showOn, id: z.string().max(40).optional() };

/** The coupon block's standard text (see the 'coupon' block below). */
export const COUPON_BLOCK_TEXT = 'Thank you! Bring this code back for\n{{coupon.offer}}\nUse by {{coupon.expires}}';

export const RasterImageSchema = z.object({
  /** Width in printer dots (80 mm Epson paper is about 512 dots wide; UNVERIFIED per model). */
  width: z.int().min(8).max(576),
  height: z.int().min(1).max(1200),
  /** 1 bit per dot, rows padded to whole bytes, most significant bit = leftmost dot. Base64. */
  data: z.string().max(200_000),
});
export type RasterImage = z.infer<typeof RasterImageSchema>;

export const ReceiptBlockSchema = z.discriminatedUnion('type', [
  z.object({
    ...base,
    type: z.literal('text'),
    /** Free text with {{placeholders}}; new lines start new receipt lines; long lines wrap. */
    text: z.string().max(2000),
    align,
    bold: z.boolean().default(false),
    size: z.enum(['normal', 'large', 'wide', 'tall']).default('normal'),
  }),
  z.object({
    ...base,
    type: z.literal('image'),
    image: RasterImageSchema,
    /** Preview picture only (printers use `image`): an embedded PNG/JPEG/GIF/WebP/BMP, never a URL (QC Q12). */
    dataUrl: z
      .string()
      .max(MAX_IMAGE_DATA_URL_CHARS)
      .regex(IMAGE_DATA_URL_PATTERN, 'The preview picture must be an embedded PNG, JPEG, GIF, WebP or BMP image.')
      .optional(),
    align: align.default('center'),
  }),
  z.object({ ...base, type: z.literal('rule'), char: z.enum(['-', '=', '*', '.', '_']).default('-') }),
  z.object({ ...base, type: z.literal('feed'), lines: z.int().min(1).max(6).default(1) }),
  z.object({
    ...base,
    type: z.literal('items'),
    showSku: z.boolean().default(true),
    showQuantityLine: z.boolean().default(true),
    showLineDiscounts: z.boolean().default(true),
  }),
  z.object({
    ...base,
    type: z.literal('totals'),
    showSubtotal: z.boolean().default(true),
    showOrderDiscount: z.boolean().default(true),
    showTaxLines: z.boolean().default(true),
    totalLabel: z.string().max(30).default('TOTAL'),
    /** Exchanges: label when the customer pays the difference / when the store refunds it. */
    dueLabel: z.string().min(1).max(30).default('AMOUNT DUE'),
    refundLabel: z.string().min(1).max(30).default('REFUND'),
  }),
  z.object({
    ...base,
    type: z.literal('tenders'),
    showAuthCode: z.boolean().default(true),
    showChange: z.boolean().default(true),
    /** Gift card and store credit payments: the balance left afterwards, when the register knows it. */
    showBalanceLeft: z.boolean().default(true),
  }),
  z.object({
    ...base,
    type: z.literal('discountTotal'),
    label: z.string().min(1).max(40).default('Total discounts'),
    returnLabel: z.string().min(1).max(40).default('Discounts reversed'),
    bold: z.boolean().default(true),
    /** Owner decision 2026-11-30: show the line only when a discount was given. */
    hideWhenZero: z.boolean().default(true),
  }),
  z.object({
    ...base,
    type: z.literal('customer'),
    /** Printed before the customer's name ("Customer: Jordan Smith"); empty = the name alone. */
    label: z.string().max(30).default('Customer'),
    /** Points earned on this sale and the balance after it (only when loyalty is on). */
    showPoints: z.boolean().default(true),
    /** Store credit left (only when store credit was used on this sale). */
    showStoreCredit: z.boolean().default(true),
  }),
  z.object({
    ...base,
    type: z.literal('table'),
    /** Column widths in characters (0 = share the remaining width) and alignment. */
    columns: z.array(z.object({ width: z.int().min(0).max(56).default(0), align })).min(1).max(6),
    /** Cells may contain {{placeholders}}. */
    rows: z.array(z.array(z.string().max(200)).max(6)).max(30),
    headerRow: z.boolean().default(false),
  }),
  z.object({
    ...base,
    type: z.literal('barcode'),
    /** CODE128. Default is the receipt number, so returns can scan the receipt. */
    value: z.string().min(1).max(80).default('{{receipt.number}}'),
    height: z.int().min(24).max(200).default(60),
    showText: z.boolean().default(true),
    align: align.default('center'),
  }),
  z.object({ ...base, type: z.literal('qr'), value: z.string().min(1).max(400), size: z.int().min(2).max(10).default(5), align: align.default('center') }),
  z.object({
    ...base,
    /** Sales and exchanges unless the store chooses otherwise. */
    showOn: SHOW_ON.default('sales'),
    /**
     * A bounce-back offer (PRO-07, coupons.ts): a single-use code for a promotion, made by the server
     * when the sale completes and printed on that first receipt only. Prints nothing when the register
     * had no code for it (offline at the sale, an older server), on reprints, gift receipts and voids.
     */
    type: z.literal('coupon'),
    /** The promotion the code is for: one the cashier adds, set to "Single-use codes only" ('' = not chosen yet: prints nothing). */
    promotionId: z.string().max(64).default(''),
    /**
     * Printed above the code. {{coupon.offer}} = the promotion's name, {{coupon.expires}} = the last day
     * to use it, {{coupon.code}} = the code; the receipt's other placeholders work too. A line whose
     * placeholders all come out empty is left out ("Use by {{coupon.expires}}" for a code with no last day).
     */
    text: z.string().max(400).default(COUPON_BLOCK_TEXT),
    /** Days the code works after the sale's day; null = no last day (the promotion's own last day still applies). */
    validDays: z.int().min(1).max(366).nullable().default(30),
    /** Only sales whose total is at least this get a code (0 = every sale). */
    minTotalCents: z.int().min(0).max(100_000_000).default(0),
    /** Also print the code as a barcode (CODE128, no text under it), so the register can scan it back. */
    showBarcode: z.boolean().default(true),
    align: align.default('center'),
  }),
]);
export type ReceiptBlock = z.infer<typeof ReceiptBlockSchema>;
export type ReceiptBlockInput = z.input<typeof ReceiptBlockSchema>;

export const ReceiptTemplateSchema = z
  .object({
    version: z.literal(1).default(1),
    blocks: z.array(ReceiptBlockSchema).min(1).max(80),
  })
  .refine((t) => t.blocks.some((b) => b.type === 'discountTotal' && b.showOn === 'always'), {
    message: 'Every receipt must show the "Total discounts" block.',
    path: ['blocks'],
  });
export type ReceiptTemplate = z.infer<typeof ReceiptTemplateSchema>;

/** The built-in layout (used until the store saves its own). */
export const DEFAULT_RECEIPT_TEMPLATE: ReceiptTemplate = ReceiptTemplateSchema.parse({
  blocks: [
    { type: 'text', text: '{{store.name}}', align: 'center', bold: true, size: 'large' },
    { type: 'text', text: '{{store.address}}', align: 'center' },
    { type: 'text', text: '{{store.phone}}', align: 'center' },
    { type: 'feed', lines: 1 },
    { type: 'text', text: '*** REPRINT ***', align: 'center', bold: true, showOn: 'reprints' },
    { type: 'text', text: 'RETURN', align: 'center', bold: true, size: 'large', showOn: 'returns' },
    { type: 'text', text: 'EXCHANGE', align: 'center', bold: true, size: 'large', showOn: 'exchanges' },
    { type: 'table', columns: [{ width: 0 }, { width: 0, align: 'right' }], rows: [['Receipt {{receipt.number}}', '{{date}} {{time}}']] },
    { type: 'text', text: 'Client Advisor: {{cashier}}' },
    { type: 'rule' },
    { type: 'items' },
    { type: 'rule' },
    { type: 'totals' },
    { type: 'feed', lines: 1 },
    { type: 'tenders' },
    { type: 'rule' },
    { type: 'discountTotal' },
    // Prints only when a customer is attached to the sale.
    { type: 'customer' },
    // The sale note, only when the cashier ticked "Print on receipt" (prints nothing otherwise).
    { type: 'text', text: '{{note}}' },
    { type: 'feed', lines: 1 },
    { type: 'text', text: '{{store.footer}}', align: 'center' },
    // The return policy from Store details (back office); prints nothing until an admin sets one.
    { type: 'text', text: '{{store.returnPolicy}}', align: 'center' },
    { type: 'barcode', showOn: 'originals' },
    { type: 'feed', lines: 2 },
  ],
});

/** Placeholders available in text, tables, barcodes and QR codes (for the designer's help list). */
export const RECEIPT_PLACEHOLDERS: { key: string; description: string }[] = [
  { key: 'store.name', description: 'Store name' },
  { key: 'store.address', description: 'Store address (several lines)' },
  { key: 'store.phone', description: 'Store phone' },
  { key: 'store.footer', description: 'The last lines of every receipt (Registers in the back office)' },
  { key: 'store.returnPolicy', description: 'Return policy (from Store details in the back office; empty until set)' },
  { key: 'receipt.number', description: 'Receipt number, e.g. R1-000042' },
  { key: 'receipt.type', description: '"Sale", "Return" or "Exchange"' },
  { key: 'date', description: 'Date, e.g. 11/30/26' },
  { key: 'time', description: 'Time, e.g. 2:15 PM' },
  { key: 'cashier', description: 'Client Advisor name' },
  { key: 'register', description: 'Register name' },
  { key: 'items.count', description: 'Number of items' },
  { key: 'totals.subtotal', description: 'Subtotal before discounts' },
  { key: 'totals.discounts', description: 'Total discounts' },
  { key: 'totals.pointsDiscount', description: 'Points discount (loyalty points used)' },
  { key: 'totals.tax', description: 'Total tax' },
  { key: 'totals.total', description: 'Total' },
  { key: 'change', description: 'Cash change given' },
  { key: 'note', description: 'Sale note, when the Client Advisor ticked "Print on receipt" (empty otherwise, and on gift receipts)' },
  { key: 'customer.name', description: 'Customer name (empty when no customer is attached)' },
  { key: 'customer.points', description: 'Points earned on this sale (when loyalty is on)' },
  { key: 'customer.balance', description: 'Points balance after this sale (when loyalty is on)' },
  { key: 'customer.credit', description: 'Store credit left (when store credit was used), or "You owe $12.00"' },
  { key: 'returnBy', description: '"Return by Fri, Jan 29, 2027". Printed over the barcode when the design doesn\'t have it (empty when nothing on the receipt can come back)' },
  { key: 'taxExempt.certificate', description: 'Tax exemption certificate number (empty when tax was charged)' },
  { key: 'taxExempt.type', description: 'Tax exemption type, e.g. "Resale" (empty when tax was charged)' },
];

/** Placeholders only the coupon block's text has (as well as the ones above). */
export const COUPON_PLACEHOLDERS: { key: string; description: string }[] = [
  { key: 'coupon.offer', description: "The promotion's name, e.g. 10% off your next visit" },
  { key: 'coupon.expires', description: 'Last day to use the code, e.g. 12/30/26 (its line is left out when the code has no last day)' },
  { key: 'coupon.code', description: 'The code, e.g. K7QX-M3PA (it also prints big under the text)' },
];

// ---------------------------------------------------------------- render output

export type Align = 'left' | 'center' | 'right';
export type ReceiptLine =
  | { kind: 'text'; text: string; align?: Align; bold?: boolean; size?: 'normal' | 'large' | 'wide' | 'tall'; /** @deprecated use size */ double?: boolean }
  | { kind: 'rule'; char?: string }
  | { kind: 'feed'; lines: number }
  | { kind: 'image'; image: RasterImage; dataUrl?: string; align?: Align }
  | { kind: 'barcode'; value: string; height: number; showText: boolean; align?: Align }
  | { kind: 'qr'; value: string; size: number; align?: Align };

export interface StoreInfo {
  name: string;
  addressLines: string[];
  phone?: string;
  footerLines?: string[];
  /** The return policy from the back office's Store details ({{store.returnPolicy}}); prints nothing when unset. */
  returnPolicy?: string;
}

/**
 * The customer attached to the sale, passed by the register at print time (not part of the sale
 * record). Points values only when loyalty is on; store credit only when it was used on this sale.
 */
export interface ReceiptCustomer {
  name: string;
  /** Loyalty points earned on this sale (negative = taken back on a return). */
  pointsEarned?: number | null;
  /** Points balance after this sale. */
  pointsBalance?: number | null;
  /** Store credit left after this sale; below 0 the customer owes that much. */
  storeCreditCents?: number | null;
}

/**
 * A bounce-back code the server made for this sale (PRO-07), passed by the register at print time;
 * the template's coupon block for the same promotion prints it.
 */
export interface ReceiptCoupon {
  promotionId: string;
  /** The code (8 characters, printed as ABCD-EFGH). */
  code: string;
  /** Last day to use it (YYYY-MM-DD); null = no last day. */
  expiresOn: string | null;
  /** The promotion's name ({{coupon.offer}}). */
  offer: string;
}

export interface ReceiptOptions {
  width?: number;
  staffName?: string;
  /**
   * X-50 (QC Q151): who started the sale, when someone else finished it (the first person was signed out
   * with it open). Printed as "Started by: <name>" under the cashier, wherever the design prints the
   * cashier ({{cashier}} in a text block or a table); nothing when the design doesn't.
   */
  startedByName?: string;
  registerName?: string;
  /** The customer attached to the sale; the Customer block and customer.* placeholders print nothing without it. */
  customer?: ReceiptCustomer | null;
  timeZone?: string;
  reprint?: boolean;
  template?: ReceiptTemplate;
  /**
   * Gift receipt: the items without prices (no totals, payments or discounts, money placeholders
   * blank), headed GIFT RECEIPT. The receipt barcode stays so the gift can be returned.
   */
  gift?: boolean;
  /**
   * Voids (SELL-19, voids.ts). A void's own receipt is headed VOID instead of RETURN (the
   * template's return-only blocks are left out) and `voidOf` names the sale it voided. A voided
   * sale's receipt (reprints) is headed VOIDED when `voided` names its void.
   */
  voidOf?: { receiptNumber: string } | null;
  voided?: { receiptNumber: string } | null;
  /** Bounce-back codes made for this sale (coupon blocks print nothing without theirs). */
  coupons?: readonly ReceiptCoupon[] | null;
  /**
   * CS-9: the last day its items can come back (open-days.ts `returnLastDay`): "Return by Fri, Jan 29, 2027", on a sale's
   * receipt and its gift receipts, over the barcode or where the design has {{returnBy}}. Left out when nothing on it can
   * come back (final sale, gift cards, payments on orders), and on a return or a void. The caller leaves it out for what
   * only it knows of: items the store never takes back, and what was picked up from a layaway.
   */
  returnBy?: string | null;
}

// ---------------------------------------------------------------- helpers

/** Double-width text uses half as many characters per line. */
export function charsFor(width: number, size?: string, double?: boolean): number {
  return size === 'large' || size === 'wide' || double ? Math.floor(width / 2) : width;
}

function twoCol(left: string, right: string, width: number): string {
  const space = width - right.length;
  const l = left.length > space - 1 ? left.slice(0, Math.max(0, space - 1)) : left;
  return l + ' '.repeat(Math.max(1, width - l.length - right.length)) + right;
}

function formatPpm(ppm: number): string {
  return `${(ppm / 10_000).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}%`;
}

/** Word-wraps one line to `width` characters (hard-breaks words longer than a line). */
export function wrap(line: string, width: number): string[] {
  if (line.length <= width) return [line];
  const out: string[] = [];
  let cur = '';
  for (const word of line.split(/(\s+)/)) {
    if ((cur + word).length <= width) {
      cur += word;
      continue;
    }
    if (cur.trim()) out.push(cur.trimEnd());
    cur = word.trimStart();
    while (cur.length > width) {
      out.push(cur.slice(0, width));
      cur = cur.slice(width);
    }
  }
  if (cur.trim()) out.push(cur.trimEnd());
  return out.length ? out : [''];
}

/**
 * An item's name with its amount at the right end of the first line. A name too long for that goes on under it, set in
 * two spaces, for as many lines as it needs: cut off, it lost its end, where a size or color often is.
 */
export function itemLines(name: string, amount: string, width: number): string[] {
  const words = name.trim();
  const room = width - amount.length - 1;
  if (words.length <= room || room < 8) return [twoCol(words, amount, width)];
  const first = wrap(words, room)[0]!;
  return [twoCol(first, amount, width), ...indented(words.slice(first.length).trim(), width)];
}

/** Text on lines of its own, set in two spaces. */
const indented = (text: string, width: number): string[] => wrap(text, width - 2).map((l) => `  ${l}`);

/** An item's name on its own (a gift receipt), continued as itemLines does. */
function nameLines(name: string, width: number): string[] {
  const words = name.trim();
  if (words.length <= width) return [words];
  const first = wrap(words, width)[0]!;
  return [first, ...indented(words.slice(first.length).trim(), width)];
}

function padCell(text: string, width: number, a: Align): string {
  const t = text.length > width ? text.slice(0, width) : text;
  const gap = width - t.length;
  if (a === 'right') return ' '.repeat(gap) + t;
  if (a === 'center') return ' '.repeat(Math.floor(gap / 2)) + t + ' '.repeat(Math.ceil(gap / 2));
  return t + ' '.repeat(gap);
}

/** Lays out table rows in fixed-width columns (one space between columns). */
export function layoutTable(rows: string[][], columns: { width: number; align: Align }[], width: number): string[] {
  const gaps = columns.length - 1;
  const fixed = columns.reduce((a, c) => a + c.width, 0);
  const flex = columns.filter((c) => c.width === 0).length;
  const free = Math.max(0, width - gaps - fixed);
  const widths = columns.map((c, i) => {
    if (c.width) return c.width;
    const share = Math.floor(free / flex);
    // Give leftover characters to the first flexible column.
    const firstFlex = columns.findIndex((x) => x.width === 0);
    return i === firstFlex ? share + (free - share * flex) : share;
  });
  return rows.map((r) => columns.map((c, i) => padCell(r[i] ?? '', widths[i]!, c.align)).join(' ').trimEnd());
}

/** Points discount on the receipt (M-22): on today's items, or on a return the items coming back. */
function pointsDiscountShown(sale: SaleRecord): number {
  return (sale.kind === 'exchange' ? soldLines(sale) : sale.lines).reduce((a, l) => a + linePointsCents(l), 0);
}

/** Discounts on the items sold (what the customer saved today) and on the items returned. */
function discountSplit(sale: SaleRecord): { sold: number; returned: number } {
  const d = (ls: SaleRecord['lines']) => ls.reduce((a, l) => a + l.lineDiscountCents + l.cartDiscountCents + linePointsCents(l), 0);
  return { sold: d(soldLines(sale)), returned: d(returnedLines(sale)) };
}

/** CS-9: "Return by Fri, Jan 29, 2027", or '' when nothing sold here can come back. */
function returnByWords(sale: SaleRecord, opts: ReceiptOptions): string {
  if (!opts.returnBy || sale.kind === 'return' || isVoidRecord(sale) || opts.voided) return '';
  const back = soldLines(sale).some((l) => !l.finalSale && !l.giftCardCode && l.variantId !== GIFT_CARD_VARIANT_ID && l.variantId !== ORDER_PAYMENT_VARIANT_ID);
  return back ? `Return by ${formatDisplayDayDate(opts.returnBy)}` : '';
}

function placeholderValues(sale: SaleRecord, store: StoreInfo, opts: ReceiptOptions): Record<string, string> {
  // Returns store positive totals (amounts refunded); exchanges store signed nets.
  const sign = sale.kind === 'return' ? -1 : 1;
  const tz = opts.timeZone ?? 'America/Chicago';
  const at = new Date(sale.completedAt);
  return {
    'store.name': store.name,
    'store.address': store.addressLines.join('\n'),
    'store.phone': store.phone ?? '',
    'store.footer': (store.footerLines ?? []).join('\n'),
    'store.returnPolicy': store.returnPolicy ?? '',
    'receipt.number': sale.receiptNumber,
    'receipt.type': isVoidRecord(sale) ? 'Void' : sale.kind === 'return' ? 'Return' : sale.kind === 'exchange' ? 'Exchange' : 'Sale',
    date: at.toLocaleDateString('en-US', { timeZone: tz, year: '2-digit', month: 'numeric', day: 'numeric' }),
    time: at.toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }),
    cashier: opts.staffName ?? '',
    register: opts.registerName ?? '',
    'items.count': String(sale.lines.reduce((a, l) => a + l.quantity, 0)),
    'totals.subtotal': formatUsd(sale.subtotalCents * sign),
    'totals.discounts': formatUsd(sale.kind === 'exchange' ? discountSplit(sale).sold : sale.discountTotalCents),
    'totals.pointsDiscount': formatUsd(pointsDiscountShown(sale)),
    'totals.tax': formatUsd(sale.taxTotalCents * sign),
    'totals.total': formatUsd(sale.totalCents * sign),
    change: formatUsd(sale.changeDueCents),
    // Only a note the cashier chose to print; otherwise it is for staff (SELL-09).
    note: sale.noteOnReceipt ? (sale.note ?? '') : '',
    'customer.name': opts.customer?.name ?? '',
    'customer.points': opts.customer?.pointsEarned != null ? opts.customer.pointsEarned.toLocaleString('en-US') : '',
    'customer.balance': opts.customer?.pointsBalance != null ? opts.customer.pointsBalance.toLocaleString('en-US') : '',
    'customer.credit': opts.customer?.storeCreditCents != null ? (opts.customer.storeCreditCents < 0 ? `You owe ${formatUsd(-opts.customer.storeCreditCents)}` : formatUsd(opts.customer.storeCreditCents)) : '',
    returnBy: returnByWords(sale, opts),
    'taxExempt.certificate': sale.taxExemption?.certificateNumber ?? '',
    'taxExempt.type': sale.taxExemption ? TAX_EXEMPTION_SHORT_LABELS[sale.taxExemption.type] : '',
  };
}

/** A tender type this version doesn't know by name, e.g. 'house_account' -> "House account" (never "Cash"). */
function tenderTypeLabel(type: string): string {
  const words = type.replace(/_/g, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : 'Payment';
}

/**
 * Replaces {{placeholders}}; unknown ones become empty so a typo never breaks printing. Only the table's own names are
 * values: {{constructor}}, {{toString}} or {{__proto__}} is unknown too, not something every object has.
 */
export function fillPlaceholders(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, key: string) => (Object.hasOwn(values, key) ? values[key] : undefined) ?? '');
}

function visible(block: ReceiptBlock, sale: SaleRecord, reprint: boolean): boolean {
  switch (block.showOn) {
    case 'sales':
      return sale.kind === 'sale' || sale.kind === 'exchange';
    case 'returns':
      // A void is headed VOID (renderReceipt), not by the store's return blocks.
      return sale.kind === 'return' && !isVoidRecord(sale);
    case 'exchanges':
      return sale.kind === 'exchange';
    case 'reprints':
      return reprint;
    case 'originals':
      return !reprint;
    default:
      return true;
  }
}

type CouponBlock = Extract<ReceiptBlock, { type: 'coupon' }>;

/** What a coupon block's minimum is compared with: the sale's total (an exchange: what was bought today). */
function couponBasisCents(sale: SaleRecord): number {
  return sale.kind === 'exchange' ? soldLines(sale).reduce((a, l) => a + l.totalCents, 0) : sale.totalCents;
}

/**
 * The template's coupon blocks that print on this sale's receipt (PRO-07): when the sale completes,
 * the register asks the server for one code for each of their promotions. Only on the first printing
 * (a reprint never prints the code again), never on gift receipts, voids or voided sales, nor below a
 * block's minimum total.
 */
export function receiptCouponBlocks(template: ReceiptTemplate, sale: SaleRecord, opts: Pick<ReceiptOptions, 'reprint' | 'gift' | 'voided'> = {}): CouponBlock[] {
  if (opts.reprint || opts.gift || opts.voided || isVoidRecord(sale)) return [];
  return template.blocks.filter((b): b is CouponBlock => b.type === 'coupon' && !!b.promotionId && visible(b, sale, false) && couponBasisCents(sale) >= b.minTotalCents);
}

const PLACEHOLDER = /\{\{\s*([\w.]+)\s*\}\}/g;
/** True when the text has placeholders and every one of them is empty (such a line is left out); as fillPlaceholders, only own names. */
function placeholdersAllEmpty(text: string, values: Record<string, string>): boolean {
  const keys = [...text.matchAll(PLACEHOLDER)].map((m) => m[1]!);
  return keys.length > 0 && keys.every((k) => !Object.hasOwn(values, k) || !(values[k] ?? '').trim());
}

/** "2027-01-31" -> "1/31/27" (like {{date}}). */
function shortDay(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? day : d.toLocaleDateString('en-US', { timeZone: 'UTC', year: '2-digit', month: 'numeric', day: 'numeric' });
}

// ---------------------------------------------------------------- render

export function renderReceipt(template: ReceiptTemplate, sale: SaleRecord, store: StoreInfo, opts: ReceiptOptions = {}): ReceiptLine[] {
  const width = opts.width ?? 42;
  const reprint = !!opts.reprint;
  const sign = sale.kind === 'return' ? -1 : 1;
  const money = (c: number) => formatUsd(c * sign);
  const gift = !!opts.gift;
  const values = placeholderValues(sale, store, opts);
  // A gift receipt must not show any price, including through custom text/table placeholders.
  // Nor the sale note: it was written for the buyer (a balance due, a pick-up day), not for the person receiving the gift.
  if (gift) for (const k of ['totals.subtotal', 'totals.discounts', 'totals.pointsDiscount', 'totals.tax', 'totals.total', 'change', 'customer.name', 'customer.points', 'customer.balance', 'customer.credit', 'note']) values[k] = '';
  const out: ReceiptLine[] = [];
  const text = (t: string, extra: Partial<Extract<ReceiptLine, { kind: 'text' }>> = {}) => out.push({ kind: 'text', text: t, ...extra });
  // X-50 (QC Q151): once, under the first block that prints the cashier.
  let startedBy = opts.startedByName?.trim() ? `Started by: ${opts.startedByName.trim()}` : null;
  const namesCashier = (s: string) => /\{\{\s*cashier\s*\}\}/.test(s);
  const startedByUnder = (chars: number, extra: Partial<Extract<ReceiptLine, { kind: 'text' }>> = {}) => {
    if (!startedBy) return;
    for (const l of wrap(startedBy, chars)) text(l, extra);
    startedBy = null;
  };
  if (gift) text('GIFT RECEIPT', { align: 'center', bold: true, size: 'large' });
  if (isVoidRecord(sale)) {
    text('VOID', { align: 'center', bold: true, size: 'large' });
    text(opts.voidOf ? `Sale ${opts.voidOf.receiptNumber} voided` : 'Sale voided', { align: 'center' });
  } else if (opts.voided) {
    text('*** VOIDED ***', { align: 'center', bold: true, size: 'large' });
    text(`Voided on receipt ${opts.voided.receiptNumber}`, { align: 'center' });
  }

  // CS-9: over the barcode, once, unless the design says where; with no barcode, at the end.
  let returnBy = template.blocks.some((b) => JSON.stringify(b).replace(/\s/g, '').includes('{{returnBy}}')) ? '' : values.returnBy!;
  const sayReturnBy = () => {
    if (returnBy) text(returnBy, { align: 'center', bold: true });
    returnBy = '';
  };

  for (const block of template.blocks) {
    if (block.type === 'barcode') sayReturnBy();
    if (!visible(block, sale, reprint)) continue;
    // A gift receipt is for the person receiving the gift: no prices, and nothing about the buyer's account.
    if (gift && (block.type === 'totals' || block.type === 'tenders' || block.type === 'discountTotal' || block.type === 'customer')) continue;
    switch (block.type) {
      case 'text': {
        const filled = fillPlaceholders(block.text, values);
        // A block made only of empty placeholders (e.g. no phone set) prints nothing.
        if (!filled.trim()) break;
        const chars = charsFor(width, block.size);
        for (const raw of filled.split('\n')) for (const l of wrap(raw.trimEnd(), chars)) text(l, { align: block.align, bold: block.bold, size: block.size });
        if (namesCashier(block.text)) startedByUnder(chars, { align: block.align, bold: block.bold, size: block.size });
        break;
      }
      case 'image':
        out.push({ kind: 'image', image: block.image, dataUrl: block.dataUrl, align: block.align });
        break;
      case 'rule': {
        // On a gift receipt, skipped money blocks would leave two rules with nothing between them.
        const last = [...out].reverse().find((l) => l.kind !== 'feed');
        if (gift && last?.kind === 'rule') {
          while (out.length && out[out.length - 1]!.kind === 'feed') out.pop();
          break;
        }
        out.push({ kind: 'rule', char: block.char });
        break;
      }
      case 'feed':
        out.push({ kind: 'feed', lines: block.lines });
        break;
      case 'items': {
        if (gift) {
          // What the gift is, never what it cost. (An exchange's returned items aren't part of the gift.)
          for (const l of sale.kind === 'exchange' ? soldLines(sale) : sale.lines) {
            for (const t of nameLines(l.quantity > 1 ? `${l.quantity} x ${l.description}` : l.description, width)) text(t);
            if (block.showSku) text(`  ${l.sku}`);
            // Who gets the gift may bring it back: say here that it can't be returned (default, owner may change).
            if (l.finalSale && !isReturnedLine(sale, l)) text('  Final sale');
          }
          break;
        }
        const item = (l: SaleRecord['lines'][number], s: 1 | -1) => {
          const m = (c: number) => formatUsd(c * s);
          for (const t of itemLines(l.description, m(l.grossCents), width)) text(t);
          if (block.showQuantityLine && l.quantity > 1) text(`  ${l.quantity} @ ${formatUsd(l.unitPriceCents)}`);
          // A promotion's name (or another label) says why; long labels are cut to fit the line.
          if (block.showLineDiscounts && l.lineDiscountCents > 0) text(twoCol(`  ${l.discountLabel?.trim() || 'Discount'}`, m(-l.lineDiscountCents), width));
          if (block.showSku) text(`  ${l.sku}`);
          // Sold as final sale (return-policy.ts): always printed, whatever the design, so the customer has it in writing.
          if (l.finalSale && !isReturnedLine(sale, l)) text('  Final sale');
          if (s < 0 && l.returnReason) for (const r of wrap(`  Reason: ${l.returnReason}`, width)) text(r);
        };
        if (sale.kind === 'exchange') {
          // Two sections: what the customer takes home, then what came back (negative).
          text('Purchased', { bold: true });
          for (const l of soldLines(sale)) item(l, 1);
          text('Returned', { bold: true });
          for (const l of returnedLines(sale)) item(l, -1);
        } else {
          for (const l of sale.lines) item(l, sign);
        }
        break;
      }
      case 'totals': {
        if (block.showSubtotal) text(twoCol('Subtotal', money(sale.subtotalCents), width));
        // Exchanges show the order discount on today's purchases (returned lines are net already).
        const cart = (sale.kind === 'exchange' ? soldLines(sale) : sale.lines).reduce((a, l) => a + l.cartDiscountCents, 0);
        if (block.showOrderDiscount && cart > 0) text(twoCol('Order discount', money(-cart), width));
        // Always printed: loyalty points used as a discount (M-22), with how many points.
        const points = pointsDiscountShown(sale);
        if (points > 0) {
          const used = sale.kind !== 'return' && sale.pointsDiscount ? ` (${sale.pointsDiscount.points.toLocaleString('en-US')} pts)` : '';
          text(twoCol(`Points discount${used}`, money(-points), width));
        }
        // A rate an even exchange kept at $0 on both sides (combineTotals) isn't printed: nothing was charged or refunded at it.
        if (block.showTaxLines) for (const t of sale.taxes) if (t.taxCents !== 0 || t.taxableCents !== 0) text(twoCol(`${t.name} ${formatPpm(t.ratePpm)}`, money(t.taxCents), width));
        // Always printed: the certificate is the store's record of why no tax was charged.
        if (sale.taxExemption) text(`Tax exempt: ${taxExemptionLabel(sale.taxExemption)}`);
        // TX-5: an exempt sale names its buyer (not on a gift receipt, which has no totals).
        if (sale.taxExemption?.buyer) for (const words of [`Bought by: ${sale.taxExemption.buyer.name}`, sale.taxExemption.buyer.address]) for (const l of wrap(words, width)) text(l);
        // Items that carried no tax because of a sales tax holiday (tax-holiday.ts).
        const holidayItems = sale.lines.filter((l) => l.taxHolidayId).reduce((a, l) => a + l.quantity, 0);
        if (holidayItems) text(`Tax-free (sales tax holiday): ${holidayItems} item${holidayItems === 1 ? '' : 's'}`);
        const label =
          sale.kind === 'return'
            ? `REFUND ${block.totalLabel}`.trim()
            : sale.kind === 'exchange'
              ? sale.totalCents >= 0
                ? block.dueLabel
                : block.refundLabel
              : block.totalLabel;
        text(twoCol(label, money(sale.totalCents), width), { bold: true });
        break;
      }
      case 'tenders': {
        // PAY-11: cash rounded to 5¢ prints once, first, as the change to the total (signed like
        // the receipt's other money: -$0.02 when a sale's cash was rounded down).
        const rounding = cashRoundingCents(sale.tenders);
        if (rounding) text(twoCol('Cash rounding', formatUsd(-rounding), width));
        for (const t of sale.tenders) {
          if (t.type === 'cash_rounding') continue;
          const label =
            t.type === 'card' || t.type === 'card_other' ? `${t.cardBrand ?? 'Card'}${t.last4 ? ` ****${t.last4}` : ''}` : t.type === 'gift_card' ? `Gift card${t.accountId ? ` ****${t.accountId.slice(-4)}` : ''}` : t.type === 'store_credit' ? 'Store credit' : t.type === 'points' ? 'Points' : t.type === 'deposit' ? 'Deposit applied' : t.type === 'online' ? 'Paid online' : t.type === 'check' ? `Check${t.reference ? ` #${t.reference}` : ''}` : t.type === 'cash' ? 'Cash' : tenderTypeLabel(t.type);
          text(twoCol(label, formatUsd(t.amountCents), width));
          if (block.showAuthCode && t.type === 'card' && t.authCode) text(`  Auth ${t.authCode}`);
          // QC Q184: the practice card terminal charges nobody, and the receipt says so whatever the template.
          if (isPracticeCard(t)) text(t.amountCents < 0 ? '  Practice card: nothing refunded' : '  Practice card: nothing charged');
          if (block.showBalanceLeft && t.balanceAfterCents != null && (t.type === 'gift_card' || t.type === 'store_credit')) {
            text(`  ${t.type === 'gift_card' ? 'Balance left' : 'Credit left'} ${formatUsd(t.balanceAfterCents)}`);
          }
        }
        if (!sale.tenders.length) text('No payment due');
        if (block.showChange && sale.changeDueCents > 0) text(twoCol('Change', formatUsd(sale.changeDueCents), width));
        break;
      }
      case 'customer': {
        const c = opts.customer;
        if (!c?.name) break;
        text(block.label.trim() ? `${block.label.trim()}: ${c.name}` : c.name);
        if (block.showPoints && c.pointsEarned != null) {
          text(twoCol(c.pointsEarned < 0 ? 'Points taken back' : 'Points earned', Math.abs(c.pointsEarned).toLocaleString('en-US'), width));
        }
        if (block.showPoints && c.pointsBalance != null) text(twoCol('Points balance', c.pointsBalance.toLocaleString('en-US'), width));
        // UN-819: below zero it is what the customer owes the store, never "Store credit left -$12.00".
        if (block.showStoreCredit && c.storeCreditCents != null) text(twoCol(c.storeCreditCents < 0 ? 'You owe now' : 'Store credit left', formatUsd(Math.abs(c.storeCreditCents)), width));
        break;
      }
      case 'discountTotal': {
        // Printed whenever a discount was given (and, if the store chooses, even when zero).
        // Exchanges: the discount on today's purchases, plus discounts taken back on returned items.
        if (sale.kind === 'exchange') {
          const d = discountSplit(sale);
          if (!(block.hideWhenZero && d.sold === 0)) text(twoCol(block.label, formatUsd(d.sold), width), { bold: block.bold });
          if (d.returned > 0) text(twoCol(block.returnLabel, formatUsd(d.returned), width), { bold: block.bold });
          break;
        }
        if (block.hideWhenZero && sale.discountTotalCents === 0) break;
        text(twoCol(sale.kind === 'return' ? block.returnLabel : block.label, formatUsd(sale.discountTotalCents), width), { bold: block.bold });
        break;
      }
      case 'table': {
        const rows = block.rows.map((r) => r.map((c) => fillPlaceholders(c, values)));
        const lines = layoutTable(rows, block.columns, width);
        lines.forEach((l, i) => text(l, { bold: block.headerRow && i === 0 }));
        if (block.rows.some((r) => r.some(namesCashier))) startedByUnder(width);
        break;
      }
      case 'barcode': {
        const value = fillPlaceholders(block.value, values).replace(/[^\x20-\x7e]/g, '');
        if (value) out.push({ kind: 'barcode', value, height: block.height, showText: block.showText, align: block.align });
        break;
      }
      case 'qr': {
        const value = fillPlaceholders(block.value, values);
        if (value) out.push({ kind: 'qr', value, size: block.size, align: block.align });
        break;
      }
      case 'coupon': {
        if (!receiptCouponBlocks({ version: 1, blocks: [block] }, sale, opts).length) break;
        const coupon = opts.coupons?.find((c) => c.promotionId === block.promotionId);
        const code = normalizeCouponCode(coupon?.code);
        if (!coupon || !code) break;
        const own = { ...values, 'coupon.offer': coupon.offer, 'coupon.code': formatCouponCode(code), 'coupon.expires': coupon.expiresOn ? shortDay(coupon.expiresOn) : '' };
        for (const raw of block.text.split('\n')) {
          if (placeholdersAllEmpty(raw, own)) continue;
          for (const part of fillPlaceholders(raw, own).split('\n')) for (const l of wrap(part.trimEnd(), width)) text(l, { align: block.align });
        }
        text(formatCouponCode(code), { align: block.align, bold: true, size: 'large' });
        // The code is printed big just above, so the barcode carries no text of its own.
        if (block.showBarcode) out.push({ kind: 'barcode', value: code, height: 60, showText: false, align: block.align });
        break;
      }
    }
  }
  sayReturnBy();
  return out;
}

/** The standard receipt (the store's saved template, or the built-in default). */
export function buildReceipt(sale: SaleRecord, store: StoreInfo, opts: ReceiptOptions = {}): ReceiptLine[] {
  return renderReceipt(opts.template ?? DEFAULT_RECEIPT_TEMPLATE, sale, store, opts);
}

/** Plain-text preview (images, barcodes and QR codes appear as labelled placeholders). */
export function receiptToText(lines: readonly ReceiptLine[], width = 42): string {
  const place = (t: string, a?: Align, w = width) => {
    const s = t.slice(0, w);
    if (a === 'center') return ' '.repeat(Math.floor((w - s.length) / 2)) + s;
    if (a === 'right') return s.padStart(w);
    return s;
  };
  return lines
    .flatMap((l) => {
      switch (l.kind) {
        case 'rule':
          return [(l.char ?? '-').repeat(width)];
        case 'feed':
          return Array<string>(l.lines).fill('');
        case 'image':
          return [place(`[image ${l.image.width}x${l.image.height}]`, l.align ?? 'center')];
        case 'barcode':
          return [place(`||| ${l.value} |||`, l.align ?? 'center')];
        case 'qr':
          return [place(`[QR: ${l.value.slice(0, width - 6)}]`, l.align ?? 'center')];
        default: {
          const chars = charsFor(width, l.size, l.double);
          // Double-width text is shown centered in the full width for previews.
          return [place(l.text, l.align, chars === width ? width : width)];
        }
      }
    })
    .join('\n');
}
