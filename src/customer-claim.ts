import { z } from 'zod';

/**
 * R-14 (owner D92): the customer of a sale rung up while the register can't reach the server.
 *
 * A register keeps no customer list (D92, X-51), so offline it can't look a customer up. The cashier
 * types the customer's phone number or scans or types their loyalty card, and the sale carries a
 * claim instead of a customer (`customerClaim`, customerId null). The server matches the claim when the
 * sale reaches it: one customer with that phone number, or with that card, gets the sale, its points and
 * its stats; none or several, and the sale goes on To review for a manager.
 *
 * A loyalty card number is kept as letters and digits only, upper case, 4 to 32 of them with at least one
 * digit: spaces and dashes as printed on a card are dropped (normalizeLoyaltyCard). Ten digits can be
 * either a phone number or a card number, so the register offers both (customerClaimsFor) and the
 * cashier picks.
 *
 * This module imports only zod, so schemas.ts and customers.ts can both use it.
 */

/** The most characters a loyalty card number has once spaces and dashes are dropped. */
export const LOYALTY_CARD_MAX = 32;
/** A loyalty card number as stored and matched (after normalizeLoyaltyCard): at least one digit, so a name typed isn't one. */
export const LOYALTY_CARD_PATTERN = /^(?=[A-Z]*\d)[A-Z0-9]{4,32}$/;

/** A card number as typed or scanned, with spaces and dashes dropped and in upper case; null when nothing is left. */
export function normalizeLoyaltyCard(text: string | null | undefined): string | null {
  if (typeof text !== 'string') return null;
  const t = text.replace(/[\s-]/g, '').toUpperCase();
  return t ? t : null;
}

/** The loyalty card number `text` is (normalized), or null when it isn't one. */
export function loyaltyCardNumber(text: unknown): string | null {
  const n = typeof text === 'string' ? normalizeLoyaltyCard(text) : null;
  return n && LOYALTY_CARD_PATTERN.test(n) ? n : null;
}

/**
 * The 10 digits of a US phone number as typed ("(918) 555-0142", "+1 918 555 0142"), or null when it
 * isn't one. Text with anything but digits, spaces, brackets, dots, dashes and a plus is not a phone
 * number (a name, a card number with letters).
 */
export function claimPhoneDigits(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const t = text.trim();
  if (!t || /[^\d\s()+.-]/.test(t)) return null;
  let d = t.replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  return /^\d{10}$/.test(d) ? d : null;
}

/** What a register knew of an offline sale's customer: their phone number (10 digits) or their loyalty card. */
export const SaleCustomerClaimSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('phone'), digits: z.string().regex(/^\d{10}$/) }),
  z.object({ kind: z.literal('card'), number: z.string().regex(LOYALTY_CARD_PATTERN) }),
]);
export type SaleCustomerClaim = z.infer<typeof SaleCustomerClaimSchema>;

/**
 * The claims what the cashier typed or scanned could be: a phone number, a card number, both (ten
 * digits could be either), or none.
 */
export function customerClaimsFor(text: unknown): SaleCustomerClaim[] {
  const claims: SaleCustomerClaim[] = [];
  const digits = claimPhoneDigits(text);
  if (digits) claims.push({ kind: 'phone', digits });
  const number = loyaltyCardNumber(text);
  if (number) claims.push({ kind: 'card', number });
  return claims;
}

/** The claim's last 4 characters (what screens, receipts and To review show of it). */
export function claimLast4(claim: SaleCustomerClaim): string {
  return (claim.kind === 'phone' ? claim.digits : claim.number).slice(-4);
}

/** "phone ending 0142" or "card ending 4821": short, as a receipt's one customer line has room for. */
export function claimLabel(claim: SaleCustomerClaim): string {
  return `${claim.kind === 'phone' ? 'phone' : 'card'} ending ${claimLast4(claim)}`;
}
