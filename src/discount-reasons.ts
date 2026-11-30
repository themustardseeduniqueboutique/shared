/**
 * Discount reasons (SELL-05). The register offers these as one-tap chips on the line and order
 * discount dialogs, plus "Other" with typed text; the record keeps the text as the cashier saw it
 * (SaleLine.discountReason, SaleRecord.cartDiscountReason) and the Discounts report groups by it.
 * Optional: a discount without a reason is allowed and reports as "No reason".
 */

export const DISCOUNT_REASON_CHIPS = ['Damaged', 'Price match', 'Staff', 'Loyalty'] as const;
export const DISCOUNT_REASON_OTHER = 'Other';
export const DISCOUNT_REASON_MAX = 60;

/** The reason as it is stored: trimmed, inner spaces collapsed, at most 60 characters; '' = none. */
export function discountReasonText(input: string | null | undefined): string | null {
  const text = String(input ?? '').replace(/\s+/g, ' ').trim().slice(0, DISCOUNT_REASON_MAX).trim();
  return text || null;
}
