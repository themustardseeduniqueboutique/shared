import { foldCashRounding } from './cash-rounding.js';
import { isReturnedLine } from './customers.js';
import { originalSaleIdOf, soldLines } from './exchange.js';
import { GIFT_CARD_VARIANT_ID } from './giftcards.js';
import { formatUsd } from './money.js';
import { ORDER_PAYMENT_VARIANT_ID } from './orders.js';
import { localDate, STORE_TIME_ZONE } from './promotions.js';
import type { SaleRecord, SaleTender } from './schemas.js';
import { CARD_OTHER_LABEL } from './tender.js';

/**
 * Voiding a sale (feature parity SELL-19): a sale made today is cancelled as a whole.
 *
 * A void is a 'return' record that takes back every item of the sale in full (reason "Voided")
 * and sends every payment back exactly the way it was paid (each card payment to that card, by
 * reference), marked by a manager's approval with action 'void_sale'. Because it is a return, it
 * does everything a full return does: stock goes back, points earned are taken back, points,
 * store credit and gift card payments go back to them, the API's refund-to-original-tender checks
 * apply, and the Z report's cash math stays right (the voided sale and its void net to zero).
 *
 * The register and the API check a void with the same rules (voidSaleProblem and
 * voidRecordProblems), plus what only they can see: nothing returned from the sale before (on any
 * register), no earlier void, and an active manager's approval.
 */

/** The approval action that marks a return as a void. */
export const VOID_SALE_APPROVAL = 'void_sale';
/** The return reason on every line of a void (each returned line needs one). */
export const VOID_RETURN_REASON = 'Voided';

/** Is this record a void (a return that cancels a whole same-day sale)? */
export function isVoidRecord(r: Pick<SaleRecord, 'kind' | 'approvals'>): boolean {
  return r.kind === 'return' && (r.approvals ?? []).some((a) => a.action === VOID_SALE_APPROVAL);
}

/** Who approved a void and why (null when the record is not a void). */
export function voidApproval(r: Pick<SaleRecord, 'kind' | 'approvals'>): SaleRecord['approvals'][number] | null {
  return isVoidRecord(r) ? ((r.approvals ?? []).find((a) => a.action === VOID_SALE_APPROVAL) ?? null) : null;
}

/**
 * Why `sale` can't be voided at `at` (null when it can). Only a plain sale, only on the store day
 * it was made (America/Chicago; the void's own time, so a void made offline and sent later is
 * still checked against the day it was made), and not a sale that sold or reloaded a gift card
 * (the card is out of the store), belongs to a layaway or special order, or was paid online.
 */
export function voidSaleProblem(sale: Pick<SaleRecord, 'kind' | 'completedAt' | 'lines' | 'tenders'>, at: Date | string = new Date(), timeZone: string = STORE_TIME_ZONE): string | null {
  if (sale.kind === 'return') return "A return can't be voided.";
  if (sale.kind !== 'sale') return "An exchange can't be voided. Use Return items instead.";
  const when = at instanceof Date ? at : new Date(at);
  const made = new Date(sale.completedAt);
  if (Number.isNaN(when.getTime()) || Number.isNaN(made.getTime()) || localDate(made, timeZone) !== localDate(when, timeZone)) {
    return 'Only a sale made today can be voided. Use Return items for an older sale.';
  }
  if (sale.lines.some((l) => l.giftCardCode || l.variantId === GIFT_CARD_VARIANT_ID)) {
    return "This sale sold or reloaded a gift card, so it can't be voided. Use Return items instead.";
  }
  if (sale.lines.some((l) => l.orderId || l.variantId === ORDER_PAYMENT_VARIANT_ID) || sale.tenders.some((t) => t.type === 'deposit')) {
    return "This sale is part of a layaway or special order, so it can't be voided. Use Return items, or cancel the order.";
  }
  if (sale.tenders.some((t) => t.type === 'online')) return "A web order can't be voided at the register.";
  return null;
}

/**
 * Where a payment goes back to on a void: a card payment to that card (by reference), points and
 * store credit to the customer's account, a gift card to that card, cash as cash, a check back.
 */
function paymentKey(t: SaleTender, customerId: string | null, refund: boolean): string {
  switch (t.type) {
    case 'card':
      return `card:${(refund ? t.originalProcessorRef : t.processorRef) ?? ''}`;
    case 'points':
    case 'store_credit':
      // No account on the tender means the transaction's customer (shared customers.ts).
      return `${t.type}:${t.accountId ?? customerId ?? ''}`;
    case 'gift_card':
      return `gift_card:${t.accountId ?? ''}`;
    default:
      return t.type;
  }
}

function keyLabel(key: string, tenders: readonly SaleTender[]): string {
  const [type, account] = key.split(/:(.*)/s) as [string, string | undefined];
  switch (type) {
    case 'card': {
      const t = tenders.find((x) => x.type === 'card' && (x.processorRef === account || x.originalProcessorRef === account));
      return `${t?.cardBrand ?? 'Card'}${t?.last4 ? ` ****${t.last4}` : ''}`;
    }
    case 'gift_card':
      return `Gift card${account ? ` ****${account.slice(-4)}` : ''}`;
    case 'store_credit':
      return 'Store credit';
    case 'points':
      return 'Points';
    case 'cash':
      return 'Cash';
    case 'check':
      return 'Check';
    case 'card_other':
      return CARD_OTHER_LABEL;
    case 'cash_rounding':
      return 'Cash rounding';
    default:
      return type.replace(/_/g, ' ');
  }
}

function addUp(tenders: readonly SaleTender[], customerId: string | null, refund: boolean): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of tenders) {
    if (refund ? t.amountCents >= 0 : t.amountCents <= 0) continue;
    const k = paymentKey(t, customerId, refund);
    out.set(k, (out.get(k) ?? 0) + Math.abs(t.amountCents));
  }
  return out;
}

/**
 * Checks a void against the sale it voids (the register before saving, the API at sync). A void:
 *  - names the sale and was made on the sale's store day (voidSaleProblem at the void's own time);
 *  - keeps the sale's customer (points and store credit go back to them);
 *  - takes back every sold line in full at exactly what it cost (so totals and tax match the sale);
 *  - sends every payment back exactly the way it was paid, in full (see paymentKey).
 * Returns problems (empty = fine). Not checked here: nothing was returned from the sale before,
 * no earlier void, the manager's approval (the caller knows those).
 */
export function voidRecordProblems(v: SaleRecord, sale: SaleRecord, timeZone: string = STORE_TIME_ZONE): string[] {
  if (!isVoidRecord(v)) return ['not a void (a return with a void_sale approval)'];
  const problems: string[] = [];
  if (v.originalSaleId !== sale.id) problems.push(`a void must name the sale it voids (receipt ${sale.receiptNumber})`);
  const why = voidSaleProblem(sale, v.completedAt, timeZone);
  if (why) problems.push(`receipt ${sale.receiptNumber}: ${why}`);
  if ((v.customerId ?? null) !== (sale.customerId ?? null)) problems.push("a void keeps the sale's customer");

  const back = new Map<string, { quantity: number; netCents: number; taxCents: number; totalCents: number }>();
  for (const l of v.lines) {
    if (!isReturnedLine(v, l) || originalSaleIdOf(v, l) !== sale.id || !l.originalLineId) {
      problems.push(`line ${l.lineId}: not an item from receipt ${sale.receiptNumber}`);
      continue;
    }
    const b = back.get(l.originalLineId) ?? { quantity: 0, netCents: 0, taxCents: 0, totalCents: 0 };
    back.set(l.originalLineId, { quantity: b.quantity + l.quantity, netCents: b.netCents + l.netCents, taxCents: b.taxCents + l.taxCents, totalCents: b.totalCents + l.totalCents });
  }
  for (const ol of soldLines(sale)) {
    const b = back.get(ol.lineId);
    back.delete(ol.lineId);
    if (!b || b.quantity !== ol.quantity) {
      problems.push(`"${ol.description}": a void takes back all ${ol.quantity}, not ${b?.quantity ?? 0}`);
    } else if (b.netCents !== ol.netCents || b.taxCents !== ol.taxCents || b.totalCents !== ol.totalCents) {
      problems.push(`"${ol.description}": a void refunds exactly the ${formatUsd(ol.totalCents)} it cost, not ${formatUsd(b.totalCents)}`);
    }
  }
  for (const id of back.keys()) problems.push(`line ${id} is not a sold line on receipt ${sale.receiptNumber}`);
  if (v.totalCents !== sale.totalCents || v.taxTotalCents !== sale.taxTotalCents) {
    problems.push(`a void refunds the sale's ${formatUsd(sale.totalCents)} (tax ${formatUsd(sale.taxTotalCents)}), not ${formatUsd(v.totalCents)} (tax ${formatUsd(v.taxTotalCents)})`);
  }

  // Cash rounding (PAY-11) counts with its cash tender, so a void that rounds its cash the same
  // way as the sale (or doesn't round at all) gives back exactly what was paid.
  const paid = addUp(foldCashRounding(sale.tenders), sale.customerId, false);
  const refunded = addUp(foldCashRounding(v.tenders), v.customerId, true);
  for (const [k, cents] of paid) {
    const out = refunded.get(k) ?? 0;
    if (out !== cents) problems.push(`${keyLabel(k, sale.tenders)}: ${formatUsd(cents)} was paid, but ${formatUsd(out)} goes back that way`);
  }
  for (const [k, cents] of refunded) {
    if (!paid.has(k)) problems.push(`${keyLabel(k, v.tenders)}: ${formatUsd(cents)} goes back, but the sale wasn't paid that way`);
  }
  if (foldCashRounding(v.tenders).some((t) => t.amountCents > 0)) problems.push('a void only pays money back');
  return problems;
}
