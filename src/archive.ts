import { z } from 'zod';

/**
 * Erply's sales history, kept as a read-only archive (api table `legacy_sales`, one row per
 * Erply sales document; `payload` holds an ArchivedReceipt). Used for receipt look-ups at the
 * register and in the back office, customers' past purchases, year-over-year reports, and
 * returns from Erply receipts inside the return window (refunded as store credit, cash or a
 * gift card, never to a card).
 *
 * Contract agreed between the data agent (fills it from Erply) and the checkout agent (returns):
 *  - the row id is uuidV5('erply:' + externalId) in the import namespace, so re-imports keep it
 *    and a returned line can point at it (SaleLine.originalSaleId);
 *  - amounts are integer cents; a CREDITINVOICE (a return in Erply) has negative quantities and
 *    amounts, sales stay positive;
 *  - card payments keep type, last 4 and brand only (never authorization codes, card holders,
 *    reference numbers or full card numbers).
 */

const id = z.string().min(1).max(64);
const cents = z.int().refine(Number.isSafeInteger, 'must be a safe integer');
const isoDate = z.iso.datetime({ offset: true });

/** How a payment on an archived receipt was made (Erply's 7 payment types map onto these). */
export const ARCHIVED_PAYMENT_TYPES = ['cash', 'card', 'gift_card', 'store_credit', 'check', 'paypal', 'other'] as const;
export type ArchivedPaymentType = (typeof ARCHIVED_PAYMENT_TYPES)[number];

/** Erply document types that were sales (items can be returned from them). */
export const ARCHIVE_SALE_TYPES = ['CASHINVOICE', 'INVWAYBILL', 'INVOICE'] as const;

export const ArchivedLineSchema = z.object({
  /** Erply's stableRowID, as text. */
  lineId: id,
  /** Our variant, when the product was imported (null: matched by productExternalId / sku only). */
  variantId: id.nullable(),
  /** Erply productID. */
  productExternalId: z.string().max(64).nullable(),
  /** Erply product code (can be empty on old products). */
  sku: z.string().max(100),
  description: z.string().max(500),
  /** As on the document (Erply amounts can be decimals): positive on a sale, negative on a credit invoice. */
  quantity: z.number().finite().refine((v) => v !== 0, 'quantity must not be zero'),
  /** Erply price: net, before the discount, per unit. */
  unitPriceCents: cents,
  /** price x quantity - net, never negative. */
  discountCents: cents.refine((v) => v >= 0, 'must not be negative'),
  /** rowNetTotal, rowVAT, rowTotal. */
  netCents: cents,
  taxCents: cents,
  totalCents: cents,
  /** From the row's VAT rate (null when unknown). */
  taxRatePpm: z.int().min(0).max(1_000_000).nullable(),
  /** Erply nonRefundable. */
  finalSale: z.boolean(),
  returnReason: z.string().max(200).nullable(),
  /** On a credit invoice: the base document's row it returned (null when Erply doesn't say). */
  originalLineId: z.string().max(64).nullable(),
});
export type ArchivedLine = z.infer<typeof ArchivedLineSchema>;

export const ArchivedPaymentSchema = z.object({
  type: z.enum(ARCHIVED_PAYMENT_TYPES),
  amountCents: cents,
  last4: z.string().regex(/^\d{4}$/).nullable(),
  /** Erply cardType. */
  cardBrand: z.string().max(40).nullable(),
});
export type ArchivedPayment = z.infer<typeof ArchivedPaymentSchema>;

export const ArchivedReceiptSchema = z.object({
  source: z.literal('erply'),
  /** Erply document id. */
  externalId: id,
  /** Erply type: CASHINVOICE (register sale), CREDITINVOICE (return), INVWAYBILL (web order), PREPAYMENT, ORDER, ... */
  docType: z.string().min(1).max(30),
  /** Erply invoiceState; CANCELLED documents can't be returned from and don't count in reports. */
  state: z.string().max(30).nullable(),
  /** The document number printed on the receipt. */
  number: z.string().min(1).max(64),
  soldAt: isoDate,
  registerName: z.string().max(100).nullable(),
  staffName: z.string().max(200).nullable().default(null),
  /** Our customer (through the import's external ids), when the document had one. */
  customerId: id.nullable(),
  customerName: z.string().max(200).nullable(),
  notes: z.string().max(1000).nullable().default(null),
  lines: z.array(ArchivedLineSchema).max(1000),
  payments: z.array(ArchivedPaymentSchema).max(100),
  /** Erply baseDocuments: for a credit invoice, the receipt(s) it returned items from. */
  baseExternalIds: z.array(id).max(100),
  totals: z.object({ netCents: cents, taxCents: cents, totalCents: cents }),
  /** Erply paid (matters for layaways and special orders). */
  paidCents: cents.nullable().default(null),
});
export type ArchivedReceipt = z.infer<typeof ArchivedReceiptSchema>;

/** Can items be returned from this archived document at all? (A sale that wasn't cancelled.) */
export function archiveIsReturnable(r: Pick<ArchivedReceipt, 'docType' | 'state'>): boolean {
  return (ARCHIVE_SALE_TYPES as readonly string[]).includes(r.docType) && (r.state ?? '').toUpperCase() !== 'CANCELLED';
}
