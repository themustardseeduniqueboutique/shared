import { z } from 'zod';
import { formatUsd } from './money.js';
import { ORDER_TYPES, ORDER_TYPE_LABELS } from './orders.js';
import { RasterImageSchema, charsFor, fillPlaceholders, layoutTable, wrap, type Align, type ReceiptLine, type StoreInfo } from './receipt.js';
import { IMAGE_DATA_URL_PATTERN, MAX_IMAGE_DATA_URL_CHARS } from './receipt-image.js';

/**
 * Receipt "documents" next to the sales receipt: the gift card slip and the layaway / special order
 * slip. Each has its own template (blocks, "Print on" choices, placeholders, standard design) and a
 * typed data contract, and renders to the same ReceiptLine[] as the sales receipt, so the register's
 * ESC/POS printing, receiptToText and receiptToHtml all work unchanged.
 *
 * Rules shared by both:
 *  - A line of a text block, or a row of a table, whose placeholders all come out empty is left out
 *    (e.g. "Receipt {{receipt.number}}" on a balance check that has no receipt).
 *  - Any block can be switched off (`hidden`) and stays in the design, ready to switch on.
 *  - Gift cards are like cash. The slip shows ****last4. The whole number prints only when the print
 *    request carries it (`code`), i.e. the person printing asked for it (owner, 2026-11-30: "Having
 *    the option to print the whole number could be useful"); the register decides who may ask and
 *    logs it. Without `code`, {{card.code}} is empty, so its line or barcode is left out. The sales
 *    receipt's gift card payment line is always last 4.
 */

export const RECEIPT_DOCUMENT_KINDS = ['giftCard', 'order'] as const;
export type ReceiptDocumentKind = (typeof RECEIPT_DOCUMENT_KINDS)[number];

const cents = z.int().refine(Number.isSafeInteger, 'must be a safe integer');
const nonNegCents = cents.refine((v) => v >= 0, 'must not be negative');
const isoDate = z.iso.datetime({ offset: true });
/** A calendar day (YYYY-MM-DD) or a full ISO time. */
const dayOrTime = z.union([z.iso.date(), isoDate]);
const align = z.enum(['left', 'center', 'right']).default('left');

// ---------------------------------------------------------------- data contracts (register -> renderer)

export const GIFT_CARD_SLIP_ACTIONS = ['sold', 'reloaded', 'balance'] as const;
export type GiftCardSlipAction = (typeof GIFT_CARD_SLIP_ACTIONS)[number];

/** What the register passes to print a gift card slip. */
export const GiftCardSlipSchema = z.object({
  /** sold = sold or activated; reloaded = money added; balance = balance check (nothing added). */
  action: z.enum(GIFT_CARD_SLIP_ACTIONS),
  /** The last 4 characters of the card number (printed as ****1234). Always given. */
  last4: z.string().regex(/^[A-Za-z0-9]{1,4}$/, 'last4 holds at most the last 4 characters of the card.'),
  /**
   * The WHOLE card number, only when the person printing asked for it. Leave it out otherwise:
   * without it nothing but ****last4 can print.
   */
  code: z.string().regex(/^[A-Za-z0-9]{4,64}$/).optional(),
  /** Added to the card by this transaction (0 for a balance check). */
  amountCents: nonNegCents.default(0),
  /** Balance on the card after this transaction. */
  balanceCents: nonNegCents,
  /** null = the card never expires. */
  expiresAt: dayOrTime.nullable().default(null),
  at: isoDate,
  staffName: z.string().max(100).nullable().default(null),
  registerName: z.string().max(100).nullable().default(null),
  /** The sale that sold or reloaded the card (null for a balance check). */
  receiptNumber: z.string().max(40).nullable().default(null),
}).refine((d) => d.code === undefined || d.code.toUpperCase().endsWith(d.last4.toUpperCase()), { message: 'The whole number must end with last4.', path: ['code'] });
export type GiftCardSlipData = z.input<typeof GiftCardSlipSchema>;

export const ORDER_SLIP_ACTIONS = ['deposit', 'payment', 'completed', 'cancelled', 'part_pickup'] as const;
export type OrderSlipAction = (typeof ORDER_SLIP_ACTIONS)[number];

/** What the register passes to print a layaway / special order slip. */
export const OrderSlipSchema = z.object({
  kind: z.enum(ORDER_TYPES),
  /** deposit = order opened with a deposit; payment = money added; completed = picked up; cancelled = cancelled (and refunded); part_pickup = some items picked up, the rest stays (G-06). */
  action: z.enum(ORDER_SLIP_ACTIONS),
  orderNumber: z.string().min(1).max(40),
  customerName: z.string().max(200).nullable().default(null),
  items: z
    .array(
      z.object({
        description: z.string().max(300),
        sku: z.string().max(64).nullable().default(null),
        quantity: z.int().min(1).max(999),
        /** The line's total including tax (what the customer owes for it). */
        totalCents: cents,
      }),
    )
    .max(200),
  /** G-06, part_pickup only: what was taken now. `items`, the total, what is paid and the balance are then about what is left. */
  pickedUp: z.array(z.object({ description: z.string().max(300), quantity: z.int().min(1).max(999) })).max(200).default([]),
  /** Order total including tax. */
  totalCents: cents,
  /** Paid so far, including this transaction, minus refunds. */
  paidCents: cents,
  /** Paid by this transaction (deposit or payment); 0 otherwise. */
  paymentCents: nonNegCents.default(0),
  /** Given back by this transaction (cancellation); 0 otherwise. */
  refundCents: nonNegCents.default(0),
  /** Cancellation fee the store kept; 0 otherwise. */
  feeCents: nonNegCents.default(0),
  /** Still to pay. */
  balanceDueCents: cents,
  /** Pay-by (layaway) or expected-by (special order) date; null = none. */
  dueBy: dayOrTime.nullable().default(null),
  /** The store's policy text for this kind of order, from register settings. A register fills it on layaways only. */
  policy: z.string().max(1000).nullable().default(null),
  at: isoDate,
  staffName: z.string().max(100).nullable().default(null),
  registerName: z.string().max(100).nullable().default(null),
  receiptNumber: z.string().max(40).nullable().default(null),
});
export type OrderSlipData = z.input<typeof OrderSlipSchema>;

// ---------------------------------------------------------------- template schemas

/** "Print on" choices of the gift card slip ('loads' = sold or reloaded). */
export const GIFT_CARD_SHOW_ON = ['always', 'sold', 'reloaded', 'loads', 'balance'] as const;
/** "Print on" choices of the order slip ('payments' = deposit or payment). */
export const ORDER_SHOW_ON = ['always', 'deposit', 'payment', 'payments', 'completed', 'cancelled', 'layaway', 'specialOrder'] as const;

/** The blocks every document can use, with that document's "Print on" choices. */
function commonBlocks<T extends readonly [string, ...string[]]>(showOnValues: T) {
  const base = {
    showOn: z.enum(showOnValues).default('always' as never),
    id: z.string().max(40).optional(),
    /** Kept in the design but not printed (switch it on in the back office). */
    hidden: z.boolean().default(false),
  };
  return [
    z.object({
      ...base,
      type: z.literal('text'),
      text: z.string().max(2000),
      align,
      bold: z.boolean().default(false),
      size: z.enum(['normal', 'large', 'wide', 'tall']).default('normal'),
    }),
    z.object({
      ...base,
      type: z.literal('image'),
      image: RasterImageSchema,
      dataUrl: z.string().max(MAX_IMAGE_DATA_URL_CHARS).regex(IMAGE_DATA_URL_PATTERN, 'The preview picture must be an embedded PNG, JPEG, GIF, WebP or BMP image.').optional(),
      align: align.default('center'),
    }),
    z.object({ ...base, type: z.literal('rule'), char: z.enum(['-', '=', '*', '.', '_']).default('-') }),
    z.object({ ...base, type: z.literal('feed'), lines: z.int().min(1).max(6).default(1) }),
    z.object({
      ...base,
      type: z.literal('table'),
      columns: z.array(z.object({ width: z.int().min(0).max(56).default(0), align })).min(1).max(6),
      rows: z.array(z.array(z.string().max(200)).max(6)).max(30),
      headerRow: z.boolean().default(false),
    }),
    z.object({
      ...base,
      type: z.literal('barcode'),
      value: z.string().min(1).max(80),
      height: z.int().min(24).max(200).default(60),
      showText: z.boolean().default(true),
      align: align.default('center'),
    }),
    z.object({ ...base, type: z.literal('qr'), value: z.string().min(1).max(400), size: z.int().min(2).max(10).default(5), align: align.default('center') }),
    base,
  ] as const;
}

const [gText, gImage, gRule, gFeed, gTable, gBarcode, gQr] = commonBlocks(GIFT_CARD_SHOW_ON);
export const GiftCardBlockSchema = z.discriminatedUnion('type', [gText, gImage, gRule, gFeed, gTable, gBarcode, gQr]);
export type GiftCardBlock = z.infer<typeof GiftCardBlockSchema>;
export const GiftCardTemplateSchema = z.object({ version: z.literal(1).default(1), blocks: z.array(GiftCardBlockSchema).min(1).max(80) });
export type GiftCardTemplate = z.infer<typeof GiftCardTemplateSchema>;

const [oText, oImage, oRule, oFeed, oTable, oBarcode, oQr, oBase] = commonBlocks(ORDER_SHOW_ON);
export const OrderBlockSchema = z.discriminatedUnion('type', [
  oText,
  oImage,
  oRule,
  oFeed,
  oTable,
  oBarcode,
  oQr,
  z.object({
    ...oBase,
    type: z.literal('orderItems'),
    showSku: z.boolean().default(false),
    /** Off = items without prices. */
    showPrices: z.boolean().default(true),
  }),
]);
export type OrderBlock = z.infer<typeof OrderBlockSchema>;
export const OrderTemplateSchema = z.object({ version: z.literal(1).default(1), blocks: z.array(OrderBlockSchema).min(1).max(80) });
export type OrderTemplate = z.infer<typeof OrderTemplateSchema>;

// ---------------------------------------------------------------- standard designs

const storeHeader = [
  { type: 'text', text: '{{store.name}}', align: 'center', bold: true, size: 'large' },
  { type: 'text', text: '{{store.address}}', align: 'center' },
  { type: 'text', text: '{{store.phone}}', align: 'center' },
  { type: 'feed', lines: 1 },
] as const;
const twoCols = [{ width: 0 }, { width: 0, align: 'right' }] as const;
const signOff = [
  { type: 'text', text: 'Date: {{date}} {{time}}\nClient Advisor: {{cashier}}\nRegister: {{register}}\nReceipt {{receipt.number}}' },
] as const;

export const DEFAULT_GIFT_CARD_TEMPLATE: GiftCardTemplate = GiftCardTemplateSchema.parse({
  blocks: [
    ...storeHeader,
    { type: 'text', text: 'GIFT CARD', align: 'center', bold: true, size: 'large' },
    { type: 'text', text: '{{action}}', align: 'center', bold: true },
    { type: 'rule' },
    { type: 'table', columns: twoCols, rows: [['Card', '{{card.number}}']] },
    // Print only when the whole number was asked for at the register (the row is left out otherwise).
    { type: 'table', columns: twoCols, rows: [['Card number', '{{card.code}}']] },
    { type: 'barcode', value: '{{card.code}}', showText: false, hidden: true },
    { type: 'table', columns: twoCols, rows: [['Amount added', '{{amount}}']], showOn: 'loads' },
    { type: 'table', columns: twoCols, rows: [['Balance now', '{{balance}}']], headerRow: true },
    { type: 'text', text: '{{expiry}}' },
    { type: 'rule' },
    ...signOff,
    { type: 'feed', lines: 1 },
    { type: 'text', text: 'Treat your gift card like cash: it cannot be replaced if it is lost or stolen.', align: 'center' },
    { type: 'text', text: '{{store.footer}}', align: 'center' },
    { type: 'feed', lines: 2 },
  ],
});

export const DEFAULT_ORDER_TEMPLATE: OrderTemplate = OrderTemplateSchema.parse({
  blocks: [
    ...storeHeader,
    { type: 'text', text: '{{order.heading}}', align: 'center', bold: true, size: 'large' },
    { type: 'text', text: '{{action}}', align: 'center', bold: true },
    { type: 'table', columns: twoCols, rows: [['Order', '{{order.number}}'], ['Customer', '{{customer}}']] },
    { type: 'rule' },
    { type: 'orderItems' },
    { type: 'rule' },
    { type: 'table', columns: twoCols, rows: [['Order total', '{{order.total}}']] },
    { type: 'table', columns: twoCols, rows: [['Paid today', '{{payment}}']], showOn: 'payments' },
    { type: 'table', columns: twoCols, rows: [['Paid so far', '{{order.paid}}']] },
    { type: 'table', columns: twoCols, rows: [['Balance due', '{{order.balance}}']], headerRow: true, showOn: 'payments' },
    { type: 'table', columns: twoCols, rows: [['Refunded', '{{refund}}'], ['Cancellation fee', '{{fee}}']], showOn: 'cancelled' },
    { type: 'text', text: 'Pay the balance by {{order.dueBy}} to take your items home.', showOn: 'layaway' },
    { type: 'text', text: "Expected by {{order.dueBy}}. We'll contact you when it arrives.", showOn: 'specialOrder' },
    { type: 'feed', lines: 1 },
    { type: 'text', text: '{{order.policy}}' },
    { type: 'rule' },
    ...signOff,
    { type: 'feed', lines: 1 },
    { type: 'text', text: '{{store.footer}}', align: 'center' },
    { type: 'feed', lines: 2 },
  ],
});

// ---------------------------------------------------------------- placeholders (for the designer's help list)

const COMMON_PLACEHOLDERS: { key: string; description: string }[] = [
  { key: 'store.name', description: 'Store name' },
  { key: 'store.address', description: 'Store address (several lines)' },
  { key: 'store.phone', description: 'Store phone' },
  { key: 'store.footer', description: 'Footer text from register settings' },
  { key: 'store.returnPolicy', description: 'Return policy (from Store details in the back office; empty until set)' },
  { key: 'action', description: 'What happened, e.g. "Card sold"' },
  { key: 'date', description: 'Date, e.g. 11/30/26' },
  { key: 'time', description: 'Time, e.g. 2:15 PM' },
  { key: 'cashier', description: 'Client Advisor name' },
  { key: 'register', description: 'Register name' },
  { key: 'receipt.number', description: 'Receipt number of the sale (empty when there is none)' },
];

export const GIFT_CARD_PLACEHOLDERS: { key: string; description: string }[] = [
  ...COMMON_PLACEHOLDERS.slice(0, 5),
  { key: 'card.number', description: 'Card number, masked: ****1234' },
  { key: 'card.last4', description: 'Last 4 characters of the card number' },
  { key: 'card.code', description: 'Whole card number: only when asked for at the register (otherwise its line is left out)' },
  { key: 'amount', description: 'Amount added to the card' },
  { key: 'balance', description: 'Balance on the card now' },
  { key: 'expiry', description: '"No expiration date" or "Expires 12/31/27"' },
  ...COMMON_PLACEHOLDERS.slice(5),
];

export const ORDER_PLACEHOLDERS: { key: string; description: string }[] = [
  ...COMMON_PLACEHOLDERS.slice(0, 5),
  { key: 'order.heading', description: '"LAYAWAY" or "SPECIAL ORDER"' },
  { key: 'order.type', description: '"Layaway" or "Special order"' },
  { key: 'order.number', description: 'Order number, e.g. L1001' },
  { key: 'customer', description: 'Customer name' },
  { key: 'items.count', description: 'Number of items' },
  { key: 'order.total', description: 'Order total' },
  { key: 'payment', description: 'Paid today (empty when nothing was paid)' },
  { key: 'order.paid', description: 'Paid so far' },
  { key: 'order.balance', description: 'Balance due' },
  { key: 'refund', description: 'Given back on cancellation (empty when nothing)' },
  { key: 'fee', description: 'Cancellation fee kept (empty when none)' },
  { key: 'order.dueBy', description: 'Pay-by or expected-by date (empty once it is picked up or cancelled)' },
  { key: 'order.policy', description: 'Layaway policy from register settings (empty on special orders)' },
  ...COMMON_PLACEHOLDERS.slice(5),
];

export const GIFT_CARD_ACTION_LABELS: Record<GiftCardSlipAction, string> = { sold: 'Card sold', reloaded: 'Card reloaded', balance: 'Balance check' };
export const ORDER_ACTION_LABELS: Record<OrderSlipAction, string> = { deposit: 'Deposit', payment: 'Payment', completed: 'Picked up', cancelled: 'Cancelled', part_pickup: 'Part picked up' };

// ---------------------------------------------------------------- rendering

export interface DocumentRenderOptions {
  /** Characters per line (register setting). */
  width?: number;
  timeZone?: string;
}

const dateIn = (iso: string, tz: string) => new Date(iso).toLocaleDateString('en-US', { timeZone: tz, year: '2-digit', month: 'numeric', day: 'numeric' });
const timeIn = (iso: string, tz: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
/** A plain day (YYYY-MM-DD) is shown as that day; a full time in the store's time zone. */
const dayLabel = (v: string, tz: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', year: '2-digit', month: 'numeric', day: 'numeric' }) : dateIn(v, tz);

function commonValues(store: StoreInfo, d: { at: string; staffName: string | null; registerName: string | null; receiptNumber: string | null }, tz: string) {
  return {
    'store.name': store.name,
    'store.address': store.addressLines.join('\n'),
    'store.phone': store.phone ?? '',
    'store.footer': (store.footerLines ?? []).join('\n'),
    'store.returnPolicy': store.returnPolicy ?? '',
    date: dateIn(d.at, tz),
    time: timeIn(d.at, tz),
    cashier: d.staffName ?? '',
    register: d.registerName ?? '',
    'receipt.number': d.receiptNumber ?? '',
  };
}

const PLACEHOLDER = /\{\{\s*([\w.]+)\s*\}\}/g;
/** True when the text has placeholders and every one of them is empty (such a line is left out). */
function allPlaceholdersEmpty(text: string, values: Record<string, string>): boolean {
  const keys = [...text.matchAll(PLACEHOLDER)].map((m) => m[1]!);
  return keys.length > 0 && keys.every((k) => !(values[k] ?? '').trim());
}

type CommonBlock = Extract<GiftCardBlock | OrderBlock, { type: 'text' | 'image' | 'rule' | 'feed' | 'table' | 'barcode' | 'qr' }>;

/** Renders the blocks every document shares. */
function renderCommon(block: CommonBlock, values: Record<string, string>, width: number, out: ReceiptLine[]): void {
  switch (block.type) {
    case 'text': {
      const chars = charsFor(width, block.size);
      for (const raw of block.text.split('\n')) {
        if (allPlaceholdersEmpty(raw, values)) continue;
        // A value can hold several lines (the store address).
        for (const part of fillPlaceholders(raw, values).split('\n')) {
          for (const l of wrap(part.trimEnd(), chars)) out.push({ kind: 'text', text: l, align: block.align, bold: block.bold, size: block.size });
        }
      }
      break;
    }
    case 'image':
      out.push({ kind: 'image', image: block.image, dataUrl: block.dataUrl, align: block.align });
      break;
    case 'rule':
      out.push({ kind: 'rule', char: block.char });
      break;
    case 'feed':
      out.push({ kind: 'feed', lines: block.lines });
      break;
    case 'table': {
      const rows = block.rows.filter((r) => !allPlaceholdersEmpty(r.join(' '), values));
      const lines = layoutTable(
        rows.map((r) => r.map((c) => fillPlaceholders(c, values))),
        block.columns,
        width,
      );
      const headerKept = block.headerRow && rows[0] === block.rows[0];
      lines.forEach((l, i) => out.push({ kind: 'text', text: l, bold: headerKept && i === 0 }));
      break;
    }
    case 'barcode': {
      const value = fillPlaceholders(block.value, values).replace(/[^\x20-\x7e]/g, '');
      if (value) out.push({ kind: 'barcode', value, height: block.height, showText: block.showText, align: block.align });
      break;
    }
    case 'qr': {
      const value = fillPlaceholders(block.value, values);
      if (value) out.push({ kind: 'qr', value, size: block.size, align: block.align as Align });
      break;
    }
  }
}

function giftCardVisible(showOn: (typeof GIFT_CARD_SHOW_ON)[number], action: GiftCardSlipAction): boolean {
  if (showOn === 'always') return true;
  if (showOn === 'loads') return action === 'sold' || action === 'reloaded';
  return showOn === action;
}

/** The gift card slip for a card sold, reloaded, or checked. */
export function renderGiftCardSlip(template: GiftCardTemplate, input: GiftCardSlipData, store: StoreInfo, opts: DocumentRenderOptions = {}): ReceiptLine[] {
  const d = GiftCardSlipSchema.parse(input);
  const tz = opts.timeZone ?? 'America/Chicago';
  const width = opts.width ?? 42;
  const last4 = d.last4;
  const values: Record<string, string> = {
    ...commonValues(store, d, tz),
    action: GIFT_CARD_ACTION_LABELS[d.action],
    'card.number': `****${last4}`,
    'card.last4': last4,
    'card.code': d.code ?? '',
    amount: formatUsd(d.amountCents),
    balance: formatUsd(d.balanceCents),
    expiry: d.expiresAt ? `Expires ${dayLabel(d.expiresAt, tz)}` : 'No expiration date',
  };
  const out: ReceiptLine[] = [];
  for (const block of template.blocks) {
    if (block.hidden || !giftCardVisible(block.showOn, d.action)) continue;
    renderCommon(block, values, width, out);
  }
  return out;
}

function orderVisible(showOn: (typeof ORDER_SHOW_ON)[number], d: z.infer<typeof OrderSlipSchema>): boolean {
  switch (showOn) {
    case 'always':
      return true;
    case 'payments':
      // G-06: the balance still to pay prints after a part pickup too.
      return d.action === 'deposit' || d.action === 'payment' || d.action === 'part_pickup';
    case 'layaway':
      return d.kind === 'layaway';
    case 'specialOrder':
      return d.kind === 'special_order';
    default:
      return showOn === d.action;
  }
}

/** The layaway / special order slip for a deposit, payment, pickup or cancellation. */
export function renderOrderSlip(template: OrderTemplate, input: OrderSlipData, store: StoreInfo, opts: DocumentRenderOptions = {}): ReceiptLine[] {
  const d = OrderSlipSchema.parse(input);
  const tz = opts.timeZone ?? 'America/Chicago';
  const width = opts.width ?? 42;
  const ifAny = (c: number) => (c ? formatUsd(c) : '');
  // UN-816: handed over or called off, there is nothing left to wait for or to pay by, so a line with the date prints
  // nothing (saved designs too), and an order that was picked up with nothing left to pay has been paid in full.
  const over = d.action === 'completed' || d.action === 'cancelled';
  const values: Record<string, string> = {
    ...commonValues(store, d, tz),
    action: ORDER_ACTION_LABELS[d.action],
    'order.heading': ORDER_TYPE_LABELS[d.kind].toUpperCase(),
    'order.type': ORDER_TYPE_LABELS[d.kind],
    'order.number': d.orderNumber,
    customer: d.customerName ?? '',
    'items.count': String(d.items.reduce((a, i) => a + i.quantity, 0)),
    'order.total': formatUsd(d.totalCents),
    payment: ifAny(d.paymentCents),
    'order.paid': formatUsd(d.action === 'completed' && d.balanceDueCents === 0 ? d.totalCents : d.paidCents),
    'order.balance': formatUsd(d.balanceDueCents),
    refund: ifAny(d.refundCents),
    fee: ifAny(d.feeCents),
    'order.dueBy': d.dueBy && !over ? dayLabel(d.dueBy, tz) : '',
    'order.policy': d.policy ?? '',
  };
  const out: ReceiptLine[] = [];
  const twoCol = (left: string, right: string) => {
    const space = width - right.length;
    const l = left.length > space - 1 ? left.slice(0, Math.max(0, space - 1)) : left;
    return l + ' '.repeat(Math.max(1, width - l.length - right.length)) + right;
  };
  for (const block of template.blocks) {
    if (block.hidden || !orderVisible(block.showOn, d)) continue;
    if (block.type === 'orderItems') {
      if (d.action === 'part_pickup') {
        // Said by the items themselves, so every store's own design says it.
        out.push({ kind: 'text', text: 'Picked up now:', bold: true });
        for (const p of d.pickedUp) for (const l of wrap(p.quantity > 1 ? `${p.quantity} x ${p.description}` : p.description, width)) out.push({ kind: 'text', text: l });
        out.push({ kind: 'text', text: 'Still on the order:', bold: true });
      }
      for (const item of d.items) {
        const label = item.quantity > 1 ? `${item.quantity} x ${item.description}` : item.description;
        if (block.showPrices) out.push({ kind: 'text', text: twoCol(label, formatUsd(item.totalCents)) });
        else for (const l of wrap(label, width)) out.push({ kind: 'text', text: l });
        if (block.showSku && item.sku) out.push({ kind: 'text', text: `  ${item.sku}` });
      }
      continue;
    }
    renderCommon(block, values, width, out);
  }
  return out;
}

// ---------------------------------------------------------------- reading a design tolerantly

/**
 * Reads a stored design with a schema, leaving out blocks this version cannot read (a design made
 * by a newer back office). null when what remains is not a valid design.
 */
export function readDocumentTemplate<T extends { blocks: unknown[] }>(
  templateSchema: z.ZodType<T>,
  blockSchema: z.ZodType<unknown>,
  raw: unknown,
): { template: T; skipped: number } | null {
  const strict = templateSchema.safeParse(raw);
  if (strict.success) return { template: strict.data, skipped: 0 };
  const blocks = (raw as { blocks?: unknown } | null)?.blocks;
  if (!Array.isArray(blocks)) return null;
  const readable = blocks.flatMap((b) => {
    const r = blockSchema.safeParse(b);
    return r.success ? [r.data] : [];
  });
  const partial = templateSchema.safeParse({ version: 1, blocks: readable });
  return partial.success ? { template: partial.data, skipped: blocks.length - readable.length } : null;
}

/** Schema, block schema and standard design for each document kind. */
export const RECEIPT_DOCUMENTS = {
  giftCard: { templateSchema: GiftCardTemplateSchema, blockSchema: GiftCardBlockSchema, standard: DEFAULT_GIFT_CARD_TEMPLATE, placeholders: GIFT_CARD_PLACEHOLDERS },
  order: { templateSchema: OrderTemplateSchema, blockSchema: OrderBlockSchema, standard: DEFAULT_ORDER_TEMPLATE, placeholders: ORDER_PLACEHOLDERS },
} as const;
