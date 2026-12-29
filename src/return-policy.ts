import type { OrderType } from './orders.js';
import { hasSalePrice, promotionsInPlay, type Promotion, type PromotionLine, type PromotionMoment } from './promotions.js';
import type { SaleLine } from './schemas.js';

/**
 * What the store's return policy leaves out, in one place for the register, the API and the website: final sale and
 * clearance, items marked "No returns" (food), and what was bought on a layaway. The return window (days) and returns
 * without a receipt are apart: they have their own approvals.
 *
 * A manager can approve such a return, or the register refuses it: the store's setting (`excludedReturns`). The server
 * never refuses one: the money has already gone back when it hears of it, so it lists the return for review.
 */
export const EXCLUDED_RETURNS = ['final_sale', 'no_returns', 'layaway'] as const;
export type ExcludedReturn = (typeof EXCLUDED_RETURNS)[number];

/** The approval on a sale's record for `no_returns` and `layaway`. Final sale keeps its own, `return_final_sale`. */
export const EXCLUDED_RETURN_APPROVAL = 'return_not_allowed';

/** For staff, after the item's name: "Truffles 8 oz: the store doesn't take this item back". */
export const EXCLUDED_RETURN_WORDS: Record<ExcludedReturn, string> = {
  final_sale: 'final sale',
  no_returns: "the store doesn't take this item back",
  layaway: 'bought on a layaway',
};

/** Was this line sold as final sale? What the sale recorded; when it recorded nothing, the product's mark now. */
export function soldAsFinalSale(line: Pick<SaleLine, 'finalSale'>, productMark: boolean): boolean {
  return line.finalSale ?? productMark;
}

/**
 * Is an item on clearance at `today` (the moment, or a store day)? One rule for the register, the website's cart and its sale prices: a
 * promotion ticked Clearance lists it and is in play (running that day, and applying by itself or added to this sale, for a
 * customer with these tags). It counts whatever set the price in the end: a storewide sale or a cashier's discount that
 * takes more off, or a tag already at the clearance price or below it. The policy takes no clearance back, so a bigger
 * discount doesn't make it returnable (default, owner may change). Returns the check, so a whole catalog can go through it.
 */
export function clearanceToday(
  promotions: readonly Promotion[],
  opts: { today: PromotionMoment; cashierPromotionIds?: readonly string[]; customerTags?: readonly string[] },
): (item: Pick<PromotionLine, 'variantId' | 'productId'>) => boolean {
  const lists = promotionsInPlay(promotions, opts.today, opts.cashierPromotionIds, opts.customerTags).filter((p) => p.finalSale);
  return (item) => lists.some((p) => hasSalePrice(p, item));
}

/** Is an item being sold final sale? Its product is marked so, or it is on clearance today (`clearanceToday`). */
export function sellsAsFinalSale(productMark: boolean, onClearance: boolean): boolean {
  return productMark || onClearance;
}

/**
 * Does this sold line's item earn points? Not when it was sold as final sale (what the line says; when it says nothing,
 * the product's mark now), nor when the product is marked "No points". The register and the API both ask this, so the
 * receipt's "Points earned" is what the server books.
 */
export function earnsAsSold(line: Pick<SaleLine, 'finalSale'>, product: { finalSale: boolean; noPoints: boolean }): boolean {
  return !product.noPoints && !soldAsFinalSale(line, product.finalSale);
}

/**
 * Why the policy doesn't take this sold item back; empty = it does. `orderType` is the type of the order it was picked
 * up from: null when it wasn't on one, 'unknown' when it was and the type can't be known here (offline). An unknown one
 * counts as a layaway, so a manager looks at it; a special order's items follow the ordinary rules.
 */
export function excludedReturnReasons(o: { finalSale: boolean; noReturns: boolean; orderType: OrderType | 'unknown' | null }): ExcludedReturn[] {
  const out: ExcludedReturn[] = [];
  if (o.finalSale) out.push('final_sale');
  if (o.noReturns) out.push('no_returns');
  if (o.orderType === 'layaway' || o.orderType === 'unknown') out.push('layaway');
  return out;
}
