import { z } from 'zod';
import { isReturnedLine, loyaltyEligibleCents, pointsEarnedFor, pointsForValue, pointsToReverse, salePricedForPoints, type LoyaltySettings, type PromotionForPoints } from './customers.js';
import type { SaleRecord } from './schemas.js';

/**
 * The loyalty points a transaction moves for the customer on it, worked out on the register the
 * way the API books them when the sale syncs (api `applyCustomerEffects`), so the receipt can print
 * "Points earned" / "Points taken back" and the balance straight away.
 *
 * The API stays the system of record. When something can't be known on the register (a receipt
 * looked up offline, or points that another customer earned), the answer is null and the receipt
 * leaves the numbers out instead of guessing.
 */

const id = z.string().min(1).max(64);

/** The points a receipt earned, as the API's receipt lookup reports them (`points: null` there = it earned none). */
export const OriginalPointsSchema = z.object({
  /** Who earned them (a merged customer's surviving record). */
  customerId: id,
  /** Points the receipt earned. */
  earned: z.int().min(0),
  /** The net they were earned on. */
  soldNetCents: z.int().min(0),
  /** The receipt's lines that earned (null for points booked before the lines were recorded). */
  lines: z.array(id).max(1000).nullable(),
  /** Net of earning lines already returned (returns the API has booked). */
  reversedNetCents: z.int().min(0),
  /** The receipt's items that earn no points now (they decide which lines count when `lines` is null). */
  noPointsVariantIds: z.array(id).max(1000),
});
export type OriginalPoints = z.infer<typeof OriginalPointsSchema>;

type ReturnSale = Pick<SaleRecord, 'kind' | 'lines' | 'originalSaleId'>;

/** The receipts `sale` returns items from (gift cards don't count for points). */
export function pointsOrigins(sale: ReturnSale): string[] {
  const out = new Set<string>();
  for (const l of sale.lines) {
    if (!isReturnedLine(sale, l) || l.giftCardCode) continue;
    const orig = l.originalSaleId ?? sale.originalSaleId;
    if (orig) out.add(orig);
  }
  return [...out];
}

/**
 * Net returned from `originalId` on `sale` that takes points back: the lines that earned (or,
 * when those weren't recorded, lines whose items aren't "no points"), never gift cards.
 */
export function returnedNetForPoints(sale: ReturnSale, originalId: string, p: OriginalPoints): number {
  const earning = p.lines ? new Set(p.lines) : null;
  const noPoints = new Set(p.noPointsVariantIds);
  let net = 0;
  for (const l of sale.lines) {
    if (!isReturnedLine(sale, l) || l.giftCardCode) continue;
    if ((l.originalSaleId ?? sale.originalSaleId) !== originalId) continue;
    if (earning ? !(l.originalLineId && earning.has(l.originalLineId)) : noPoints.has(l.variantId)) continue;
    net += l.netCents;
  }
  return net;
}

export interface ReceiptPointsInput {
  sale: SaleRecord;
  /** Ids the customer on the receipt goes by (sale.customerId, and the surviving id after a merge). */
  customerIds: readonly string[];
  settings: LoyaltySettings;
  /** Items on this sale that earn no points (the register's catalog flags). */
  noPointsVariantIds: ReadonlySet<string>;
  /**
   * UN-147 (the owner's D126): the register's own record of each promotion by id, so an item sold at a
   * sale price earns nothing here as on the server (`salePricedForPoints`; one it has no record of is a
   * discount). Missing (an older caller): the lines' own `salePriced` flags count.
   */
  promotionOf?: (id: string) => PromotionForPoints | null | undefined;
  /** Each receipt this sale returns items from: its points (null = it earned none; missing = not known). */
  originals: ReadonlyMap<string, OriginalPoints | null | undefined>;
  /** This register's returns from the same receipts that the API hasn't booked yet (they sync first). */
  unsentReturns: readonly ReturnSale[];
  /**
   * Points a return gives back because the items were bought with a points discount (M-22,
   * `pointsToGiveBack`), to the customer who used them. Missing = none.
   */
  pointsBack?: readonly { customerId: string; points: number }[];
}

export interface ReceiptPoints {
  /** Earned on what was bought. */
  earned: number;
  /** Taken back for the items returned. */
  takenBack: number;
  /** Spent: used as a points discount, or (older records) paying with points. */
  redeemed: number;
  /** Given back as points (a refund to points, or the points discount of items returned). */
  refunded: number;
  /** earned - takenBack: what the receipt prints (negative = "Points taken back"). */
  net: number;
  /** What the customer's balance changes by: net - redeemed + refunded. */
  balanceChange: number;
}

/**
 * Points for the receipt's customer, or null when they can't be known here: a receipt this sale
 * returns from was looked up without its points, or its points belong to someone else.
 */
export function receiptPoints(input: ReceiptPointsInput): ReceiptPoints | null {
  const { sale, settings } = input;
  const mine = new Set(input.customerIds.filter(Boolean));
  if (!sale.customerId) return null;
  mine.add(sale.customerId);

  const priced = input.promotionOf ? salePricedForPoints(sale, input.promotionOf) : sale;
  const forPoints = { ...priced, lines: priced.lines.filter((l) => !input.noPointsVariantIds.has(l.variantId)) };
  const earned = pointsEarnedFor(loyaltyEligibleCents(forPoints), settings);

  let takenBack = 0;
  for (const origId of pointsOrigins(sale)) {
    if (!input.originals.has(origId)) return null;
    const p = input.originals.get(origId);
    if (p === undefined) return null;
    if (p === null) continue;
    if (!mine.has(p.customerId)) return null;
    const now = returnedNetForPoints(sale, origId, p);
    if (now <= 0) continue;
    const unsent = input.unsentReturns.filter((r) => r !== sale).reduce((a, r) => a + returnedNetForPoints(r, origId, p), 0);
    takenBack += pointsToReverse({
      earned: p.earned,
      originalSoldNetCents: p.soldNetCents,
      returnedBeforeCents: p.reversedNetCents + unsent,
      returnedNowCents: now,
    });
  }

  // Points paid with (+) or given back (-) for this customer. The API uses the register's own
  // count when exactly one points payment was taken (pointsRedeemed), otherwise the value rule.
  const pointTenders = sale.tenders.filter((t) => t.type === 'points' && t.amountCents !== 0);
  const positive = pointTenders.filter((t) => t.amountCents > 0).length;
  let redeemed = 0;
  let refunded = 0;
  for (const t of pointTenders) {
    if (!mine.has(t.accountId ?? sale.customerId)) continue;
    const pts = t.amountCents > 0 && sale.pointsRedeemed > 0 && positive === 1 ? sale.pointsRedeemed : pointsForValue(Math.abs(t.amountCents), settings);
    if (t.amountCents > 0) redeemed += pts;
    else refunded += pts;
  }
  // Points used as a discount (M-22) come from the customer on the sale; a return gives back the
  // points discount of the items coming back, to whoever used them.
  if (sale.pointsDiscount && sale.pointsDiscount.points > 0) redeemed += sale.pointsDiscount.points;
  for (const b of input.pointsBack ?? []) if (b.points > 0 && mine.has(b.customerId)) refunded += b.points;
  const net = earned - takenBack;
  return { earned, takenBack, redeemed, refunded, net, balanceChange: net - redeemed + refunded };
}

/** Store credit this transaction moves for the customer: spent (-) or added by a refund (+). */
export function storeCreditChange(sale: Pick<SaleRecord, 'customerId' | 'tenders'>, customerIds: readonly string[]): { used: boolean; changeCents: number } {
  const mine = new Set([...customerIds, sale.customerId].filter((x): x is string => !!x));
  let changeCents = 0;
  let used = false;
  for (const t of sale.tenders) {
    if (t.type !== 'store_credit' || t.amountCents === 0) continue;
    if (!mine.has(t.accountId ?? sale.customerId ?? '')) continue;
    used = true;
    changeCents -= t.amountCents;
  }
  return { used, changeCents };
}
