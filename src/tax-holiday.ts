import { z } from 'zod';
import { priceCart, type CartLineInput, type Discount, type PricedCart, type TaxRate } from './pricing.js';
import { categoryAncestors, categoryCovers, type CategoryParentOf } from './category-scope.js';

/**
 * Sales tax holidays (feature parity TAX-06): days when some items carry no sales tax. Oklahoma
 * runs one on the first weekend of August (clothing and footwear priced under $100 an item, state
 * and local tax); Erply held it as an inactive "OKLAHOMA TAX FREE 2026" rate that someone switched
 * on and off by hand.
 *
 * Here a manager sets each holiday up once in the back office: its first and last store day
 * (America/Chicago), the price limit per item and the product categories that count. Registers get
 * the list in the catalog pull and apply it offline: on those days a line whose category is listed
 * and whose price per item after discounts (its share of an order discount included, the same base
 * tax is worked out on) is under the limit carries no tax, and records the holiday's id. The limit
 * is per unit, not per line: two $60 shirts on one line both count. Tax is decided when the sale is
 * completed, by its completedAt store day; a return refunds the tax actually charged (none on a
 * holiday item), so does an exchange, and a replacement after the holiday is taxed. The API checks
 * every line that claims a holiday when the sale syncs and flags (never refuses) one that doesn't
 * qualify.
 *
 * The rules change by law and by year: check the state's page (OAC 710:65-13-511, 512) for
 * each holiday, then mark it (`confirmed`).
 */

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const day = z.string().regex(YMD, 'Use a date like 2027-08-06.');
const ID = z.string().min(1).max(64);

export const TaxHolidaySchema = z
  .object({
    id: ID,
    name: z.string().trim().min(1).max(80),
    /** First and last store day it runs (both included). */
    startDate: day,
    endDate: day,
    /** An item counts when its price per unit after discounts is LESS than this ($100 → 10000). */
    maxUnitPriceCents: z.int().min(1).max(100_000_000),
    /** Product categories that count (e.g. clothing, shoes). */
    categoryIds: z.array(ID).min(1).max(500),
    /**
     * G-21 (category-scope.ts): the categories under the listed ones count too, at any depth.
     * Absent or false: only items filed directly in a listed category (holidays from before G-21).
     */
    includeSubcategories: z.boolean().optional(),
    /** Tax rates it takes off; empty = every rate (state and local). */
    taxRateIds: z.array(ID).max(50).default([]),
    /** Someone checked these rules on the state's page for this holiday. */
    confirmed: z.boolean().default(false),
    /** For the office (where the rules came from); never printed. */
    note: z.string().max(300).nullable().default(null),
  })
  .refine((h) => h.startDate <= h.endDate, { message: 'The last day must be on or after the first day.', path: ['endDate'] });
export type TaxHoliday = z.infer<typeof TaxHolidaySchema>;

/** What a manager sends to add or change one (the id comes from the address or the server). */
export const TaxHolidayInputSchema = z
  .object({
    name: z.string().trim().min(1, 'Give it a name.').max(80),
    startDate: day,
    endDate: day,
    maxUnitPriceCents: z.int().min(1, 'Enter the price limit per item.').max(100_000_000),
    categoryIds: z.array(ID).min(1, 'Pick at least one category.').max(500),
    /** Absent = false (as before G-21); the back office sends it, ticked for a new holiday. */
    includeSubcategories: z.boolean().default(false),
    taxRateIds: z.array(ID).max(50).default([]),
    confirmed: z.boolean().default(false),
    note: z
      .string()
      .trim()
      .max(300)
      .nullable()
      .default(null)
      .transform((v) => v || null),
  })
  .refine((h) => h.startDate <= h.endDate, { message: 'The last day must be on or after the first day.', path: ['endDate'] });
export type TaxHolidayInput = z.input<typeof TaxHolidayInputSchema>;

/** The list registers keep from the catalog pull (CatalogChanges `taxHolidays`; absent = unchanged). */
export const TaxHolidayListSchema = z.array(TaxHolidaySchema).max(200);

/** Is the holiday on this store day (YYYY-MM-DD)? */
export function taxHolidayRunsOn(h: Pick<TaxHoliday, 'startDate' | 'endDate'>, storeDay: string): boolean {
  return h.startDate <= storeDay && storeDay <= h.endDate;
}

/** The holidays on this store day. */
export function taxHolidaysOn(holidays: readonly TaxHoliday[], storeDay: string): TaxHoliday[] {
  return holidays.filter((h) => taxHolidayRunsOn(h, storeDay));
}

/** A line as a holiday sees it: its category (and, for holidays that include the categories under theirs, the ones above it). */
export interface HolidayLine {
  categoryId: string | null;
  /** The categories above the line's category (categoryAncestors); absent = unknown, only its own counts. */
  categoryAncestorIds?: readonly string[] | null;
  netCents: number;
  quantity: number;
}

/**
 * Does a line qualify on its own terms: a listed category (or, with includeSubcategories, a category
 * under one) and a price per unit after discounts under the limit? (`netCents` is the line's net for
 * `quantity` units; compared as net < limit x quantity, so no rounding of the unit price.)
 */
export function lineQualifiesForHoliday(h: Pick<TaxHoliday, 'categoryIds' | 'includeSubcategories' | 'maxUnitPriceCents'>, line: HolidayLine): boolean {
  if (!categoryCovers(h.categoryIds, h.includeSubcategories, line)) return false;
  if (!(line.quantity > 0)) return false;
  return line.netCents < h.maxUnitPriceCents * line.quantity;
}

/** Why a line that claims a holiday doesn't qualify (the API's check at sync), or null when it does. */
export function holidayLineProblem(
  h: TaxHoliday | null | undefined,
  line: HolidayLine & { taxCents: number },
  storeDay: string,
): string | null {
  if (!h) return 'the tax holiday it names does not exist';
  if (!taxHolidayRunsOn(h, storeDay)) return `"${h.name}" runs ${h.startDate} to ${h.endDate}, not on ${storeDay}`;
  if (!categoryCovers(h.categoryIds, h.includeSubcategories, line)) return h.includeSubcategories ? `its category is not one of "${h.name}"'s or under one` : `its category is not one of "${h.name}"'s`;
  if (!(line.netCents < h.maxUnitPriceCents * line.quantity)) return `it costs ${line.quantity > 1 ? 'per item ' : ''}at least the limit of "${h.name}"`;
  return null;
}

export interface HolidayPricedCart {
  priced: PricedCart;
  /** Lines that carry no tax because of a holiday: line id -> holiday id. */
  holidayByLine: Map<string, string>;
}

/**
 * priceCart with the day's tax holidays: lines that qualify carry none of the holiday's rates.
 * `categoryOf` gives a line's product category (null for gift cards, deposits, unknown items), and
 * `parentOf` each category's parent (the register's copy of the tree; without it, a holiday that
 * includes the categories under its own only reaches items filed directly in them). Discounts don't
 * depend on tax, so the nets of the first pricing decide which lines qualify.
 */
export function priceCartWithHolidays<L extends CartLineInput>(
  lineInputs: readonly L[],
  taxRates: readonly TaxRate[],
  cartDiscount: Discount | null | undefined,
  ctx: { holidays: readonly TaxHoliday[]; storeDay: string; categoryOf: (line: L) => string | null; parentOf?: CategoryParentOf | null; pointsDiscountCents?: number | null },
): HolidayPricedCart {
  // A points discount (M-22) lowers the price like a store discount, so it counts toward the limit.
  const options = { pointsDiscountCents: ctx.pointsDiscountCents ?? null };
  const first = priceCart(lineInputs, taxRates, cartDiscount, options);
  const running = taxHolidaysOn(ctx.holidays, ctx.storeDay);
  const holidayByLine = new Map<string, string>();
  if (!running.length || !taxRates.length) return { priced: first, holidayByLine };
  const allRates = taxRates.map((r) => r.id);
  const inputs = lineInputs.map((l, i) => {
    const net = first.lines[i]!;
    const categoryId = ctx.categoryOf(l);
    const categoryAncestorIds = ctx.parentOf ? categoryAncestors(categoryId, ctx.parentOf) : null;
    const h = running.find((x) => lineQualifiesForHoliday(x, { categoryId, categoryAncestorIds, netCents: net.netCents, quantity: l.quantity }));
    if (!h) return l;
    holidayByLine.set(l.lineId, h.id);
    return { ...l, untaxedRateIds: h.taxRateIds.length ? h.taxRateIds : allRates };
  });
  if (!holidayByLine.size) return { priced: first, holidayByLine };
  return { priced: priceCart(inputs, taxRates, cartDiscount, options), holidayByLine };
}
