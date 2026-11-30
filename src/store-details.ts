import { z } from 'zod';
import type { StoreInfo } from './receipt.js';

/**
 * The store's own details, kept once in the cloud (admins edit them in the back office) and sent
 * to every register in the catalog pull, so receipts, dispute evidence and emails all show the
 * same name, address and phone. A register's own settings stay as the fallback (offline, or
 * before an admin has filled these in): see `storeInfoFromDetails`.
 */

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .default(null)
    .transform((s) => (s ? s : null));

export const StoreDetailsInputSchema = z.object({
  /** Printed at the top of receipts. */
  name: z.string().trim().min(1, 'needs a name').max(100),
  /** Street, city / state / ZIP: up to 4 lines. */
  addressLines: z
    .array(z.string().trim().max(120))
    .max(4)
    .default([])
    .transform((lines) => lines.filter(Boolean)),
  phone: text(40),
  email: z
    .email()
    .max(200)
    .nullable()
    .default(null)
    .or(z.literal('').transform(() => null)),
  website: text(200),
  /** The return policy as customers see it (receipts, the website, dispute evidence). */
  returnPolicy: text(5000),
  /** What the store states and signs at the end of a dispute evidence packet. */
  disputeStatement: text(2000),
});
export type StoreDetailsInput = z.input<typeof StoreDetailsInputSchema>;

export const StoreDetailsSchema = StoreDetailsInputSchema.extend({
  updatedAt: z.iso.datetime({ offset: true }),
});
export type StoreDetails = z.infer<typeof StoreDetailsSchema>;

/**
 * The header a receipt prints: the cloud's store details when an admin has set them, else the
 * register's own settings. The footer lines stay the register's (the receipt design decides what
 * prints at the bottom). The return policy ({{store.returnPolicy}}) comes from the cloud's details.
 */
export function storeInfoFromDetails(
  details: (Pick<StoreDetails, 'name' | 'addressLines' | 'phone'> & { returnPolicy?: string | null }) | null | undefined,
  local: StoreInfo,
): StoreInfo {
  if (!details?.name.trim()) return local;
  const returnPolicy = details.returnPolicy?.trim() ? details.returnPolicy : local.returnPolicy;
  return {
    ...local,
    name: details.name,
    addressLines: details.addressLines.length ? [...details.addressLines] : local.addressLines,
    ...(details.phone ? { phone: details.phone } : local.phone ? { phone: local.phone } : {}),
    ...(returnPolicy ? { returnPolicy } : {}),
  };
}

// ---------- Web order delivery / pickup (sent by the website after the order) ----------

/** ship = a carrier; pickup = the customer collects it in the shop (buy online, pick up in store); local_delivery = the store delivers it. */
export const FULFILLMENT_METHODS = ['ship', 'pickup', 'local_delivery'] as const;
export type FulfillmentMethod = (typeof FULFILLMENT_METHODS)[number];

const instant = z.iso.datetime({ offset: true }).nullable().default(null);

/**
 * PUT /v1/register/sales/:id/fulfillment (Online Store key only). The whole current state each
 * time (it replaces what was there), so the website can send it again safely.
 */
export const SaleFulfillmentInputSchema = z
  .object({
    method: z.enum(FULFILLMENT_METHODS),
    /** e.g. "USPS", "UPS". */
    carrier: text(60),
    trackingNumber: text(100),
    shippedAt: instant,
    deliveredAt: instant,
    /** Buy online, pick up in store: when the customer collected it. */
    pickedUpAt: instant,
    /** Who signed for it or collected it, as the website recorded it. */
    receivedBy: text(100),
  })
  .superRefine((f, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (f.method === 'pickup') {
      if (f.carrier || f.trackingNumber || f.shippedAt) issue('method', 'a pickup order has no carrier, tracking number or ship date');
    } else if (f.pickedUpAt) {
      issue('pickedUpAt', 'only pickup orders have a picked-up time');
    }
    if (f.method === 'local_delivery' && f.trackingNumber) issue('trackingNumber', 'a local delivery has no tracking number');
    // Compared as instants: the strings may carry different offsets ("...T15:00:00-06:00" is after "...T20:00:00Z"; QC).
    if (f.shippedAt && f.deliveredAt && Date.parse(f.deliveredAt) < Date.parse(f.shippedAt)) issue('deliveredAt', 'delivered before it was shipped');
  });
export type SaleFulfillmentInput = z.input<typeof SaleFulfillmentInputSchema>;

export const SaleFulfillmentSchema = z.object({
  saleId: z.uuid(),
  method: z.enum(FULFILLMENT_METHODS),
  carrier: z.string().nullable(),
  trackingNumber: z.string().nullable(),
  shippedAt: z.iso.datetime({ offset: true }).nullable(),
  deliveredAt: z.iso.datetime({ offset: true }).nullable(),
  pickedUpAt: z.iso.datetime({ offset: true }).nullable(),
  receivedBy: z.string().nullable(),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type SaleFulfillment = z.infer<typeof SaleFulfillmentSchema>;

export const FULFILLMENT_METHOD_LABELS: Record<FulfillmentMethod, string> = {
  ship: 'Shipped',
  pickup: 'Picked up in store',
  local_delivery: 'Delivered by the store',
};
