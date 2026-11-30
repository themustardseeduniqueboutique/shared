import { formatUsd } from './money.js';

/**
 * Open-price items (feature parity SELL-07): products flagged "price entered at sale" (openPrice)
 * ask the cashier for the price, and an optional description such as "Alteration" or "Gift wrap",
 * instead of using a catalog price. Erply's 57 "$0 MISC ITEM" products and its 26
 * "cashier must enter price" items are imported with the flag.
 *
 * Rules, the same at the register and in the API:
 *  - the price is whole cents, more than $0 (a $0 line is an empty sale), at most the product's
 *    max price when it has one, and never more than OPEN_PRICE_CEILING_CENTS;
 *  - the line keeps the entered price and description (receipts, reports and returns use them),
 *    is marked `priceEntered`, and is taxed by the product's tax class;
 *  - above the store's limit (register setting) a manager approves; every entry is audited.
 */

/** No open-price line above this, whatever the product says ($10,000.00). */
export const OPEN_PRICE_CEILING_CENTS = 1_000_000;
/** Longest description a cashier can give an open-price line. */
export const OPEN_PRICE_DESCRIPTION_MAX = 100;

/** Why `priceCents` can't be entered for an item with `maxPriceCents` (null = it can). */
export function openPriceProblem(priceCents: number, maxPriceCents: number | null | undefined): string | null {
  if (!Number.isSafeInteger(priceCents) || priceCents <= 0) return 'Enter a price above $0.00.';
  const max = Math.min(maxPriceCents ?? OPEN_PRICE_CEILING_CENTS, OPEN_PRICE_CEILING_CENTS);
  if (priceCents > max) return `The most this item can be sold for is ${formatUsd(max)}.`;
  return null;
}

/** The line description: what the cashier typed (trimmed, one line), else the product's name. */
export function openPriceDescription(entered: string | null | undefined, productName: string): string {
  const text = (entered ?? '').replace(/\s+/g, ' ').trim().slice(0, OPEN_PRICE_DESCRIPTION_MAX);
  return text || productName;
}
