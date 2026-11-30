import { allocate, mulDivRound } from './money.js';
import type { TaxRate } from './pricing.js';
import { SaleLineSchema, SaleRecordSchema, type SaleLine, type SaleRecord } from './schemas.js';
import { archiveIsReturnable, type ArchivedLine, type ArchivedReceipt } from './archive.js';
import type { ReturnQuote } from './returns.js';

/**
 * Returns from Erply receipts (the read-only archive). Owner/coordinator decision 2026-11-30:
 * inside the return window, refunded as store credit, cash or a gift card (never to a card: the
 * archive keeps no card tokens).
 *
 * A returned line points at the archive row (originalSaleId = legacy_sales.id) and the archived
 * line (originalLineId = Erply's row id). Each unit refunds its exact share of the line's net and
 * tax, with cumulative rounding, so returning everything (in any number of trips) gives back
 * exactly what the line cost. Erply's credit invoices against the receipt count as already
 * returned. The tax refunded is split over today's rates for the item's tax class (by rate), so
 * the sales-tax-by-rate report keeps adding up.
 */

/** Quantities in thousandths, so Erply's decimal amounts divide exactly. */
const MILLI = 1000;
const milli = (q: number) => Math.round(q * MILLI);

/** Units of each archived line already returned: Erply credit invoices against it, plus returns made here. */
export function archiveReturnedSoFar(receipt: ArchivedReceipt, credits: readonly ArchivedReceipt[], ours: ReadonlyMap<string, number> = new Map()): Map<string, number> {
  const sold = receipt.lines.filter((l) => l.quantity > 0);
  const used = new Map<string, number>(sold.map((l) => [l.lineId, 0]));
  const room = (l: ArchivedLine) => milli(l.quantity) - (used.get(l.lineId) ?? 0);
  for (const c of credits) {
    if (c.docType !== 'CREDITINVOICE' || (c.state ?? '').toUpperCase() === 'CANCELLED' || !c.baseExternalIds.includes(receipt.externalId)) continue;
    for (const cl of c.lines) {
      let left = milli(Math.abs(cl.quantity));
      // The row Erply names, else rows of the same product (or code), in order, while they have room.
      const candidates = cl.originalLineId
        ? sold.filter((l) => l.lineId === cl.originalLineId)
        : sold.filter((l) => (cl.productExternalId ? l.productExternalId === cl.productExternalId : !!cl.sku && l.sku === cl.sku));
      for (const l of candidates) {
        if (left <= 0) break;
        const take = Math.min(left, room(l));
        if (take <= 0) continue;
        used.set(l.lineId, (used.get(l.lineId) ?? 0) + take);
        left -= take;
      }
    }
  }
  const out = new Map<string, number>();
  for (const l of sold) {
    const units = (used.get(l.lineId) ?? 0) / MILLI + (ours.get(l.lineId) ?? 0);
    if (units > 0) out.set(l.lineId, units);
  }
  return out;
}

/** Whole units of an archived line that can still come back. */
export function archiveUnitsLeft(line: ArchivedLine, already: number): number {
  return Math.max(0, Math.floor((milli(line.quantity) - milli(already)) / MILLI));
}

/** `value`'s share for units (before, before + now] of `quantity`, rounded cumulatively. */
function share(value: number, quantity: number, before: number, now: number): number {
  const q = milli(quantity);
  const b = Math.min(milli(before), q);
  const a = Math.min(milli(before + now), q);
  return mulDivRound(value, a, q) - mulDivRound(value, b, q);
}

/** Today's tax rates for a tax class (the rates a refund of that item's tax is booked under). */
function ratesFor(rates: readonly TaxRate[], taxClassId: string | null): TaxRate[] {
  return taxClassId ? rates.filter((r) => r.taxClassIds.includes(taxClassId)) : [];
}

export interface ArchivePick {
  originalLineId: string;
  quantity: number;
  reason?: string | null;
  /** The returned line's id (generated when missing). */
  lineId?: string;
}

/**
 * Returned lines for `picks` from an archived receipt (`archiveId` = its legacy_sales id).
 * `already` = units of each line returned before (archiveReturnedSoFar); `taxClassOf` gives the
 * tax class of one of our variants. Throws a readable error when something can't be returned here.
 */
export function quoteArchiveReturn(
  receipt: ArchivedReceipt,
  archiveId: string,
  picks: readonly ArchivePick[],
  already: ReadonlyMap<string, number>,
  opts: { rates: readonly TaxRate[]; taxClassOf: (variantId: string) => string | null; newId?: () => string },
): ReturnQuote {
  if (!archiveIsReturnable(receipt)) {
    throw new Error(receipt.docType === 'CREDITINVOICE' ? `Erply receipt ${receipt.number} is a return, not a sale.` : `Erply receipt ${receipt.number} can't be returned from (${(receipt.state ?? receipt.docType).toLowerCase()}).`);
  }
  const newId = opts.newId ?? (() => globalThis.crypto.randomUUID());
  const used = new Map(already);
  const lines: SaleLine[] = [];
  const taxes = new Map<string, { taxRateId: string; name: string; ratePpm: number; taxableCents: number; taxCents: number }>();
  for (const pick of picks) {
    if (!pick.quantity || pick.quantity <= 0) continue;
    if (!Number.isInteger(pick.quantity)) throw new Error('Return whole items.');
    const al = receipt.lines.find((l) => l.lineId === pick.originalLineId && l.quantity > 0);
    if (!al) throw new Error(`That item is not on Erply receipt ${receipt.number}.`);
    if (!al.variantId) throw new Error(`"${al.description}" isn't in this store's catalog any more: return it without a receipt (a manager approves).`);
    const before = used.get(al.lineId) ?? 0;
    const left = archiveUnitsLeft(al, before);
    if (pick.quantity > left) throw new Error(left ? `Only ${left} of "${al.description}" can still come back.` : `"${al.description}" has already come back.`);

    const gross = al.unitPriceCents * pick.quantity;
    // Each unit's share of what the line cost, never more than its price before the discount.
    const net = Math.min(share(al.netCents, al.quantity, before, pick.quantity), gross);
    const tax = share(al.taxCents, al.quantity, before, pick.quantity);
    const taxClassId = opts.taxClassOf(al.variantId);
    const rates = ratesFor(opts.rates, taxClassId);
    if (tax > 0 && !rates.length) throw new Error(`"${al.description}" was taxed, but its tax class has no tax rate here. Ask a manager to check its tax class.`);
    const weights = rates.map((r) => r.ratePpm);
    const split = tax > 0 ? (weights.some((w) => w > 0) ? allocate(tax, weights) : allocate(tax, weights.map(() => 1))) : [];
    const breakdown = rates.map((r, i) => ({ taxRateId: r.id, taxCents: split[i] ?? 0 })).filter((b) => b.taxCents > 0);
    for (const b of breakdown) {
      const r = rates.find((x) => x.id === b.taxRateId)!;
      const t = taxes.get(r.id) ?? { taxRateId: r.id, name: r.name, ratePpm: r.ratePpm, taxableCents: 0, taxCents: 0 };
      t.taxableCents += net;
      t.taxCents += b.taxCents;
      taxes.set(r.id, t);
    }
    lines.push(
      SaleLineSchema.parse({
        lineId: pick.lineId ?? newId(),
        variantId: al.variantId,
        sku: al.sku || 'ERPLY',
        description: `${al.description} (Erply receipt ${receipt.number})`.slice(0, 300),
        quantity: pick.quantity,
        unitPriceCents: al.unitPriceCents,
        taxClassId,
        grossCents: gross,
        lineDiscountCents: gross - net,
        cartDiscountCents: 0,
        netCents: net,
        taxCents: tax,
        totalCents: net + tax,
        originalLineId: al.lineId,
        originalSaleId: archiveId,
        returned: true,
        taxBreakdown: breakdown,
        returnReason: pick.reason?.trim().slice(0, 60) || null,
      }),
    );
    used.set(al.lineId, before + pick.quantity);
  }
  const sum = (f: (l: SaleLine) => number) => lines.reduce((a, l) => a + f(l), 0);
  return {
    lines,
    taxes: [...taxes.values()],
    subtotalCents: sum((l) => l.grossCents),
    discountTotalCents: sum((l) => l.lineDiscountCents),
    taxTotalCents: sum((l) => l.taxCents),
    totalCents: sum((l) => l.totalCents),
  };
}

/**
 * The archived receipt as a sale record for the register's return screen (the items it sold,
 * whole units, what each cost). Not a record of ours: it is never stored or synced.
 */
export function archiveDisplaySale(receipt: ArchivedReceipt, archiveId: string, taxClassOf: (variantId: string) => string | null): SaleRecord {
  const lines = receipt.lines
    .filter((l) => l.quantity >= 1)
    .map((l) => {
      const quantity = Math.floor(l.quantity);
      return {
        lineId: l.lineId,
        variantId: l.variantId ?? `erply:${l.productExternalId ?? l.lineId}`.slice(0, 64),
        sku: (l.sku || 'ERPLY').slice(0, 100),
        description: l.description.slice(0, 300) || 'Item',
        quantity,
        unitPriceCents: l.unitPriceCents,
        taxClassId: l.variantId ? taxClassOf(l.variantId) : null,
        grossCents: l.unitPriceCents * quantity,
        lineDiscountCents: Math.max(0, l.unitPriceCents * quantity - share(l.netCents, l.quantity, 0, quantity)),
        cartDiscountCents: 0,
        netCents: share(l.netCents, l.quantity, 0, quantity),
        taxCents: share(l.taxCents, l.quantity, 0, quantity),
        totalCents: share(l.netCents, l.quantity, 0, quantity) + share(l.taxCents, l.quantity, 0, quantity),
      };
    });
  return SaleRecordSchema.parse({
    id: archiveId,
    kind: 'sale',
    registerId: 'erply',
    receiptNumber: receipt.number.slice(0, 40),
    staffUserId: 'erply',
    customerId: receipt.customerId,
    completedAt: receipt.soldAt,
    lines,
    taxes: [],
    subtotalCents: lines.reduce((a, l) => a + l.grossCents, 0),
    discountTotalCents: lines.reduce((a, l) => a + l.lineDiscountCents, 0),
    taxTotalCents: lines.reduce((a, l) => a + l.taxCents, 0),
    totalCents: lines.reduce((a, l) => a + l.totalCents, 0),
    tenders: [],
    changeDueCents: 0,
    note: receipt.registerName ? `Erply, ${receipt.registerName}` : 'Erply',
  });
}
