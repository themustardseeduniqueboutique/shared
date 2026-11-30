import { z } from 'zod';

/**
 * Returns to a vendor (INV-10): damaged, wrong or overstock items going back to the vendor for a
 * credit. Draft (build the list) → Sent (the items leave the store: stock goes out as "Returned to
 * vendor" at the return's cost, shown in the stock history and the profit report) → Credit received
 * (the vendor's credit note number and amount; a difference from the expected credit is shown).
 * Items that don't track stock can't be returned; sending more than is on hand needs a manager to
 * confirm it.
 */

const id = z.string().min(1).max(64);
const cents = z.int().min(0).max(100_000_000_00).refine(Number.isSafeInteger, 'must be a safe integer');

export const VENDOR_RETURN_STATUSES = ['draft', 'sent', 'credited'] as const;
export type VendorReturnStatus = (typeof VENDOR_RETURN_STATUSES)[number];
export const VENDOR_RETURN_STATUS_LABELS: Record<VendorReturnStatus, string> = { draft: 'Draft', sent: 'Sent', credited: 'Credit received' };

/** Why an item goes back (the store's Flax "purchase return" reason codes, simplified). */
export const VENDOR_RETURN_REASONS = ['damaged', 'wrong_item', 'overstock', 'other'] as const;
export type VendorReturnReason = (typeof VENDOR_RETURN_REASONS)[number];
export const VENDOR_RETURN_REASON_LABELS: Record<VendorReturnReason, string> = { damaged: 'Damaged', wrong_item: 'Wrong item', overstock: 'Overstock', other: 'Other' };

/** The stock movement's reason detail when a return is sent (an adjustment out, like ADJUST_REASONS' "Returned to vendor"). */
export const VENDOR_RETURN_MOVEMENT = 'Returned to vendor';

export const VendorReturnLineInputSchema = z
  .object({
    variantId: id,
    quantity: z.int().min(1).max(100_000),
    /** Cost each. Left out: the item's cost (its last delivery's cost when deliveries update costs). */
    unitCostCents: cents.nullable().optional(),
    reason: z.enum(VENDOR_RETURN_REASONS),
    /** What's wrong; required for "Other". */
    note: z.string().trim().max(200).nullable().optional(),
  })
  .refine((l) => l.reason !== 'other' || !!l.note?.trim(), { message: 'Say why for "Other"', path: ['note'] });
export type VendorReturnLineInput = z.infer<typeof VendorReturnLineInputSchema>;

const uniqueItems = (lines: readonly { variantId: string }[] | undefined) => !lines || new Set(lines.map((l) => l.variantId)).size === lines.length;
const UNIQUE = { message: 'Each item can appear only once on a return', path: ['lines'] };

export const VendorReturnInputSchema = z
  .object({
    vendorId: id,
    note: z.string().trim().max(2000).nullable().default(null),
    lines: z.array(VendorReturnLineInputSchema).max(500).default([]),
  })
  .refine((r) => uniqueItems(r.lines), UNIQUE);
export type VendorReturnInput = z.infer<typeof VendorReturnInputSchema>;

/** Editing a draft: the lines replace the current list. */
export const VendorReturnPatchSchema = z
  .object({
    note: z.string().trim().max(2000).nullable().optional(),
    lines: z.array(VendorReturnLineInputSchema).max(500).optional(),
  })
  .refine((r) => uniqueItems(r.lines), UNIQUE);
export type VendorReturnPatch = z.infer<typeof VendorReturnPatchSchema>;

export const VendorReturnSendSchema = z.object({
  /** Send even when a line is more than is on hand (the manager confirmed the count is wrong). */
  confirmOverOnHand: z.boolean().default(false),
});

export const VendorReturnCreditSchema = z.object({
  /** The vendor's credit note (or credit memo) number. */
  creditNoteNumber: z.string().trim().min(1).max(64),
  creditCents: cents,
  note: z.string().trim().max(500).nullable().optional(),
});
export type VendorReturnCredit = z.infer<typeof VendorReturnCreditSchema>;

export interface VendorReturnSummary {
  id: string;
  /** "RV-0001" */
  number: string;
  vendorId: string;
  vendorName: string;
  status: VendorReturnStatus;
  note: string | null;
  createdAt: string;
  createdBy: string | null;
  sentAt: string | null;
  sentBy: string | null;
  lineCount: number;
  units: number;
  /** Quantity × cost each over the lines (what the vendor should credit). */
  expectedCents: number;
  creditNoteNumber: string | null;
  creditCents: number | null;
  creditedAt: string | null;
  creditedBy: string | null;
  /** Credited − expected (null until the credit is received). */
  differenceCents: number | null;
}

export interface VendorReturnLine {
  id: string;
  variantId: string;
  productId: string;
  name: string;
  sku: string;
  barcode: string | null;
  options: Record<string, string>;
  quantity: number;
  unitCostCents: number | null;
  reason: VendorReturnReason;
  note: string | null;
  /** On hand now (drafts: to warn before sending more than is on hand). */
  onHand: number;
  /** The product doesn't track stock (it can't be sent; remove it). */
  nonStock: boolean;
}

export interface VendorReturn extends VendorReturnSummary {
  lines: VendorReturnLine[];
  /** The vendor's details for the return slip. */
  vendor: { name: string; contactName: string | null; phone: string | null; email: string | null };
  creditNote: string | null;
}

/** What the vendor should credit: quantity × cost each (a line without a cost counts as 0). */
export function expectedCreditCents(lines: readonly { quantity: number; unitCostCents: number | null | undefined }[]): number {
  return lines.reduce((a, l) => a + l.quantity * (l.unitCostCents ?? 0), 0);
}

/** Lines asking for more than is on hand (sending them needs a manager's confirmation). */
export function overOnHand<T extends { quantity: number; onHand: number; nonStock?: boolean }>(lines: readonly T[]): T[] {
  return lines.filter((l) => !l.nonStock && l.quantity > l.onHand);
}

/** Dollars as a number (cents / 100), so a spreadsheet can add them up and a negative difference stays a number. */
const dollars = (c: number) => c / 100;

/**
 * The accountant's list of vendor credits: header + one row per credited return, money in dollars
 * (numbers). `dayOf` turns a timestamp into the store's date (default: its UTC date).
 */
export function vendorCreditsCsvRows(returns: readonly VendorReturnSummary[], dayOf: (iso: string) => string = (iso) => iso.slice(0, 10)): (string | number)[][] {
  const rows: (string | number)[][] = [['Credited on', 'Vendor', 'Return', 'Sent on', 'Credit note', 'Expected credit', 'Credited', 'Difference']];
  for (const r of returns) {
    if (r.status !== 'credited' || r.creditCents === null) continue;
    rows.push([
      r.creditedAt ? dayOf(r.creditedAt) : '',
      r.vendorName,
      r.number,
      r.sentAt ? dayOf(r.sentAt) : '',
      r.creditNoteNumber ?? '',
      dollars(r.expectedCents),
      dollars(r.creditCents),
      dollars(r.creditCents - r.expectedCents),
    ]);
  }
  return rows;
}
