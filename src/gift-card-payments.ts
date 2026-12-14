import { GIFT_CARD_VARIANT_ID } from './giftcards.js';
import type { SaleRecord } from './schemas.js';
import type { TenderType } from './tender.js';

/**
 * Security fix S1-34: gift cards paid for with payments the server can't check.
 *
 * The server sees cash (the day's count), gift cards, store credit, points and deposits in its own
 * books. It can't see:
 *  - a card payment on the card terminal: to the server its reference is any text until card batch
 *    matching is built (ACC-03, plan H-04);
 *  - a card payment on another card machine (G-01): only a manager's approval stands behind it;
 *  - a check: only its number, when the cashier typed one.
 * So a copy of a register's key could "sell" a gift card for any of these and spend it in the shop.
 * For a store register's sale that puts value on a gift card (sold or topped up):
 *  - the API lists it for review with each payment's reference, to match against the card batch, the
 *    other machine's batch or the bank deposit;
 *  - past GIFT_CARD_UNCHECKED_DAY_CAP_CENTS of such value in a store day at one register, it needs a
 *    manager's approval the server checked (`gift_card_unchecked_payment`, approvals.ts; E-23: on their phone), or the API
 *    refuses it onto Needs attention, where a manager re-processing it approves it. A payment on the
 *    other machine whose own approval (`card_other_machine`) the server checked counts as approved.
 * The register works out the same before it saves the sale, and asks a manager then.
 */

/** The approval (and the review item) for gift card value paid with payments the server can't check. */
export const GIFT_CARD_UNCHECKED_PAYMENT = 'gift_card_unchecked_payment';

/** Payments the server can't check (see above). */
export const UNCHECKED_PAYMENT_TYPES = ['card', 'card_other', 'check'] as const satisfies readonly TenderType[];

/**
 * Gift card value one store register may sell in a store day for payments the server can't check,
 * without a manager's approval the server checked ($200). Past it, each such sale needs that approval.
 */
export const GIFT_CARD_UNCHECKED_DAY_CAP_CENTS = 20_000;

type GiftCardSale = Pick<SaleRecord, 'kind' | 'lines' | 'tenders'>;

/** Gift card value the sale puts on cards, sold or topped up: each gift card line's net (what goes on the card). */
export function giftCardsLoadedCents(sale: GiftCardSale): number {
  let cents = 0;
  for (const l of sale.lines) {
    if (l.variantId !== GIFT_CARD_VARIANT_ID || !l.giftCardCode || l.netCents <= 0) continue;
    if (l.returned || sale.kind === 'return') continue;
    cents += l.netCents;
  }
  return cents;
}

/** What the sale took on another card machine, or gave back there (G-01): the size of its card_other payments. */
export function otherMachineCents(sale: Pick<SaleRecord, 'tenders'>): number {
  return Math.abs(sale.tenders.filter((t) => t.type === 'card_other').reduce((a, t) => a + t.amountCents, 0));
}

/**
 * The gift card value on `sale` that payments the server can't check pay for. Those payments count
 * toward its gift cards first, as far as they go, so cash or other items on the same sale can't hide
 * a card's value. `otherMachineChecked`: the other machine's approval was checked by the server, so
 * what it took counts as approved and is left out.
 */
export function uncheckedGiftCardCents(sale: GiftCardSale, opts: { otherMachineChecked?: boolean } = {}): number {
  const loaded = giftCardsLoadedCents(sale);
  if (loaded <= 0) return 0;
  let paid = 0;
  for (const t of sale.tenders) {
    if (t.amountCents <= 0 || !(UNCHECKED_PAYMENT_TYPES as readonly string[]).includes(t.type)) continue;
    if (t.type === 'card_other' && opts.otherMachineChecked) continue;
    paid += t.amountCents;
  }
  return Math.min(loaded, paid);
}
