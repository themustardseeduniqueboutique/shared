import { z } from 'zod';

/**
 * Online sales by destination state, measured against each state's "economic nexus" threshold
 * (the sales level at which a remote seller must start collecting that state's sales tax).
 *
 * Owner, 2026-11-30: "We also sell online to other states and haven't sold enough to need to
 * collect taxes on their states yet (needs to track this by state)."
 *
 * Web orders carry where they were shipped: the state and ZIP only, never a street address
 * (`ShipToSchema`, on the sale record). The API adds up each state's online sales for the
 * current calendar year, the previous one and the last 12 months, and compares them with that
 * state's threshold. Thresholds are DATA, edited in the back office: every state starts at the
 * common rule ($100,000 of sales or 200 orders, whichever comes first) and is marked "not
 * confirmed" until someone checks it on that state's own tax site. Several states use a different
 * amount, drop the order count, count only taxable sales or use a different period: this file does not try to encode them, because a wrong built-in rule would look authoritative.
 *
 * The store's home state is a setting of the API, not part of this public library.
 */

/** The 50 states and DC (two-letter USPS codes). */
export const US_STATES = [
  ['AL', 'Alabama'], ['AK', 'Alaska'], ['AZ', 'Arizona'], ['AR', 'Arkansas'], ['CA', 'California'],
  ['CO', 'Colorado'], ['CT', 'Connecticut'], ['DE', 'Delaware'], ['DC', 'District of Columbia'], ['FL', 'Florida'],
  ['GA', 'Georgia'], ['HI', 'Hawaii'], ['ID', 'Idaho'], ['IL', 'Illinois'], ['IN', 'Indiana'],
  ['IA', 'Iowa'], ['KS', 'Kansas'], ['KY', 'Kentucky'], ['LA', 'Louisiana'], ['ME', 'Maine'],
  ['MD', 'Maryland'], ['MA', 'Massachusetts'], ['MI', 'Michigan'], ['MN', 'Minnesota'], ['MS', 'Mississippi'],
  ['MO', 'Missouri'], ['MT', 'Montana'], ['NE', 'Nebraska'], ['NV', 'Nevada'], ['NH', 'New Hampshire'],
  ['NJ', 'New Jersey'], ['NM', 'New Mexico'], ['NY', 'New York'], ['NC', 'North Carolina'], ['ND', 'North Dakota'],
  ['OH', 'Ohio'], ['OK', 'Oklahoma'], ['OR', 'Oregon'], ['PA', 'Pennsylvania'], ['RI', 'Rhode Island'],
  ['SC', 'South Carolina'], ['SD', 'South Dakota'], ['TN', 'Tennessee'], ['TX', 'Texas'], ['UT', 'Utah'],
  ['VT', 'Vermont'], ['VA', 'Virginia'], ['WA', 'Washington'], ['WV', 'West Virginia'], ['WI', 'Wisconsin'],
  ['WY', 'Wyoming'],
] as const satisfies readonly (readonly [string, string])[];

export type UsStateCode = (typeof US_STATES)[number][0];
export const US_STATE_CODES = US_STATES.map(([code]) => code) as unknown as readonly [UsStateCode, ...UsStateCode[]];
/** UN-876: a Map, so a code named like an object's own ("constructor", "toString") is unknown, not Object's. */
const STATE_NAMES = new Map<string, string>(US_STATES);

/** "Texas" for "TX"; the code itself when unknown. */
export function stateName(code: string): string {
  return STATE_NAMES.get(code) ?? code;
}

/** Where a web order was shipped: state and ZIP only (no street address is ever stored). */
export const ShipToSchema = z.object({
  state: z.enum(US_STATE_CODES),
  zip: z
    .string()
    .regex(/^\d{5}(-\d{4})?$/, 'must be a 5-digit ZIP (or ZIP+4)')
    .nullable(),
});
export type ShipTo = z.infer<typeof ShipToSchema>;

/** The common rule every state starts with until its own is checked. */
export const DEFAULT_NEXUS_THRESHOLD = { salesCents: 10_000_000, transactions: 200, rule: 'either' } as const;
/** Needs attention warns once a state reaches this share of its threshold (basis points: 8000 = 80 %). */
export const NEXUS_WARN_BASIS_POINTS = 8000;

/**
 * One state's threshold. A null amount or count means that test is not used. `rule` says how the
 * two combine: 'either' = whichever is reached first (most states), 'both' = both are needed.
 */
export const NexusThresholdSchema = z.object({
  state: z.enum(US_STATE_CODES),
  salesCents: z.int().min(0).max(100_000_000_000).nullable(),
  transactions: z.int().min(0).max(1_000_000).nullable(),
  rule: z.enum(['either', 'both']),
  /** True once this state's own rule has been checked. */
  confirmed: z.boolean(),
  note: z.string().trim().max(300).nullable(),
});
export type NexusThreshold = z.infer<typeof NexusThresholdSchema>;

/** Body of `PUT /v1/nexus-thresholds/:state`. */
export const NexusThresholdInputSchema = NexusThresholdSchema.omit({ state: true }).refine((t) => t.salesCents !== null || t.transactions !== null, 'Set a sales amount, an order count, or both.');
export type NexusThresholdInput = z.infer<typeof NexusThresholdInputSchema>;

export function defaultNexusThreshold(state: UsStateCode): NexusThreshold {
  return { state, salesCents: DEFAULT_NEXUS_THRESHOLD.salesCents, transactions: DEFAULT_NEXUS_THRESHOLD.transactions, rule: DEFAULT_NEXUS_THRESHOLD.rule, confirmed: false, note: null };
}

/** Online sales into one state over one period. */
export interface NexusTotals {
  /** Sales before tax (items and shipping, after discounts), refunds subtracted. */
  salesCents: number;
  /** Orders (refunds don't reduce the count). */
  orders: number;
}

export type NexusLevel = 'ok' | 'near' | 'reached';

/**
 * How close one period's totals are to the threshold, in basis points of the threshold (10000 =
 * reached), using whole numbers only. 'either': the larger of the two shares; 'both': the smaller.
 */
export function nexusProgress(totals: NexusTotals, t: Pick<NexusThreshold, 'salesCents' | 'transactions' | 'rule'>): { basisPoints: number; level: NexusLevel } {
  const share = (value: number, limit: number | null) => (limit === null ? null : limit <= 0 ? 10_000 : Math.floor((Math.max(0, value) * 10_000) / limit));
  const parts = [share(totals.salesCents, t.salesCents), share(totals.orders, t.transactions)].filter((x): x is number => x !== null);
  if (!parts.length) return { basisPoints: 0, level: 'ok' };
  const basisPoints = t.rule === 'both' ? Math.min(...parts) : Math.max(...parts);
  return { basisPoints, level: basisPoints >= 10_000 ? 'reached' : basisPoints >= NEXUS_WARN_BASIS_POINTS ? 'near' : 'ok' };
}
