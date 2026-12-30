import { z } from 'zod';

/**
 * "Find a sale" (X-01, the owner's pain point #2): at Return items, a register finds a sale
 * without its receipt, on every register (the website's orders included) and in Erply's sales
 * history, by the card's last 4 digits (and its brand), the customer, the dates, the amount or part
 * of the receipt number. Any one of them is enough; a result opens the normal return screen.
 *
 * Contract between the register and the api: POST /v1/register/sales/search takes a SaleSearch
 * and answers a SaleSearchResult.
 */

/** How many sales a search shows (the newest first). */
export const SALE_SEARCH_LIMIT = 25;

/** The brands a cashier picks from. Any spelling a terminal or Erply used finds the same card (cardBrandKey). */
export const CARD_BRAND_CHOICES = ['Visa', 'Mastercard', 'American Express', 'Discover'] as const;

/** Every spelling of a brand that names the same cards, lower case, one space between words. */
const BRAND_SPELLINGS: Readonly<Record<string, readonly string[]>> = {
  visa: ['visa'],
  mastercard: ['mastercard', 'master card', 'mc'],
  amex: ['american express', 'amex', 'americanexpress'],
  discover: ['discover', 'disc', 'discover card'],
};

const tidy = (brand: string | null | undefined) => (brand ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * One key per card brand whatever the spelling ("AMEX", "American Express" and "Amex" give
 * "amex"); a brand not in the list keys as itself, in lower case. Null when there is no brand.
 */
export function cardBrandKey(brand: string | null | undefined): string | null {
  const t = tidy(brand);
  if (!t) return null;
  for (const [key, spellings] of Object.entries(BRAND_SPELLINGS)) if (spellings.includes(t)) return key;
  return t;
}

/** Every lower-case spelling of the brand's cards, for a database match (at least the brand itself). */
export function cardBrandSpellings(brand: string): string[] {
  const key = cardBrandKey(brand);
  if (!key) return [];
  // UN-867: a brand named like something every object has ("constructor", "__proto__") is no brand's, so it is spelled
  // as typed; the plain look-up found Object's own and threw.
  return [...(Object.hasOwn(BRAND_SPELLINGS, key) ? BRAND_SPELLINGS[key]! : [key])];
}

/**
 * Could a payment's card be the brand searched for? An unknown brand (a card keyed on the other
 * machine with the brand not seen) could be any: it stays in, so a possible match is never hidden.
 */
export function cardBrandMatches(paymentBrand: string | null | undefined, searched: string | null | undefined): boolean {
  const want = cardBrandKey(searched);
  const have = cardBrandKey(paymentBrand);
  return !want || !have || want === have;
}

const storeDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date like 2026-12-07');

export interface SaleSearchInput {
  last4?: string | undefined;
  cardBrand?: string | undefined;
  customer?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  amountCents?: number | undefined;
  receiptNumber?: string | undefined;
}

/** What stops a search, in plain words (null: it can run). The register and the api ask the same. */
export function saleSearchProblem(q: SaleSearchInput): string | null {
  if (q.cardBrand && !q.last4) return "Type the card's last 4 digits too: the brand only narrows them down.";
  if (!q.last4 && !q.customer && !q.amountCents && !q.from && !q.to && !q.receiptNumber) {
    return "Type at least one: the card's last 4 digits, the customer, a date, the amount or part of the receipt number.";
  }
  if (q.from && q.to && q.from > q.to) return 'The "From" date is after the "To" date.';
  return null;
}

export const SaleSearchSchema = z
  .object({
    /** The card's last 4 digits: a card payment, or money back to that card on an exchange. */
    last4: z.string().regex(/^\d{4}$/, "the card's last 4 digits: 4 numbers").optional(),
    /** Narrows last4 to that brand (any spelling). */
    cardBrand: z.string().trim().min(1).max(40).optional(),
    /** Name, phone or email, as the register's customer search reads it. */
    customer: z.string().trim().min(2, 'at least 2 letters or numbers').max(80).optional(),
    /** Store days (Central time), inclusive. */
    from: storeDay.optional(),
    to: storeDay.optional(),
    /** The sale's total, or what one of its payments was (a card statement shows the card's part). */
    amountCents: z.int().min(1).max(100_000_000).optional(),
    /**
     * Part of a receipt number, as typed (% and _ are plain characters there); a whole sale id
     * finds that sale. The back office's "Find a receipt" (U-05) reads the text the same way, so
     * both find the same receipts.
     */
    receiptNumber: z.string().trim().min(1).max(64).optional(),
    limit: z.int().min(1).max(50).default(SALE_SEARCH_LIMIT),
  })
  .superRefine((q, ctx) => {
    const problem = saleSearchProblem(q);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  });
export type SaleSearch = z.infer<typeof SaleSearchSchema>;

export const FoundSaleSchema = z.object({
  /** 'pos': rung on one of our registers (or the website); 'erply': Erply's sales history. */
  source: z.enum(['pos', 'erply']),
  /** Our sale id, or the archived document's id: the return screen opens it with the receipt number. */
  id: z.string().min(1).max(64),
  receiptNumber: z.string().min(1).max(64),
  completedAt: z.iso.datetime({ offset: true }),
  registerName: z.string().nullable(),
  customerName: z.string().nullable(),
  totalCents: z.int(),
  /** Its card payments (brand and last 4 when known); money back to a card on an exchange is negative. */
  cards: z.array(z.object({ cardBrand: z.string().nullable(), last4: z.string().nullable(), amountCents: z.int() })).max(20),
  /** The first items sold on it, and how many units in all. */
  items: z.array(z.string()).max(3),
  itemCount: z.number(),
  /** Voided (SELL-19): everything on it already went back. */
  voided: z.boolean(),
});
export type FoundSale = z.infer<typeof FoundSaleSchema>;

export const SaleSearchResultSchema = z.object({
  sales: z.array(FoundSaleSchema),
  /** More sales match than were sent: more details narrow it down. */
  more: z.boolean(),
  /** So many customers match the text that only the first ones were searched: type more of it. */
  manyCustomers: z.boolean(),
});
export type SaleSearchResult = z.infer<typeof SaleSearchResultSchema>;
