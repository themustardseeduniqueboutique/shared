import { z } from 'zod';

/**
 * Tax-exempt customers and sales.
 *
 * Owner, 2026-11-30: "Yes, some customers are tax exempt." Erply marks them `taxExempt` on the
 * customer (12 customers) and the store's website plugin keeps their certificate as an Erply
 * customer attribute "Tax Cert" = `TYPE-STATE-NUMBER;YYYY/MM/DD` (`parseErplyTaxCert`).
 *
 * The rules (one place, used by the register, the API and the back office):
 *   - A customer is exempt when a manager has recorded a certificate number (with its type,
 *     optional issuing state, optional expiry date and a note such as where the paper copy is).
 *   - Attaching that customer to a sale removes sales tax from the items sold, but only while the
 *     certificate is valid on the day of the sale (`exemptionValidOn`). An expired certificate
 *     charges tax unless a manager approves the exemption anyway.
 *   - A manager may also exempt a single sale by typing a certificate number (a walk-in church
 *     or school buyer): that one-off exemption is on the sale only.
 *   - The sale keeps the certificate (`SaleTaxExemption`), the receipt prints it, and the API
 *     re-checks it when the sale syncs; the exempt-sales report lists every certificate for
 *     the tax return.
 *
 * Items coming back on a receipt always refund exactly the tax that was charged on it (an exempt
 * purchase refunds no tax); items coming back without a receipt are refunded untaxed while the
 * exemption is applied.
 *
 * TX-5 (Oklahoma, looked up Dec 30, 2026: OAC 710:65-7-6, 7-8, 7-15, 7-17; OTC Packet E): each exempt sale keeps the
 * buyer's name and address beside the certificate (`buyer`, for one typed in at the sale; a customer's are on the
 * customer). A resale buyer signs; a church, a school or a tribe signs that it buys with its own money. A tribe's
 * exemption is the tribe's own, not a citizen's shopping. A veteran with a 100% disability gets it on their card.
 */

/** Kinds of exemption the store sees most ("other" covers the rest). */
export const TAX_EXEMPTION_TYPES = ['resale', 'nonprofit', 'government', 'tribal', 'disabled_veteran', 'other'] as const;
export type TaxExemptionType = (typeof TAX_EXEMPTION_TYPES)[number];

export const TAX_EXEMPTION_TYPE_LABELS: Record<TaxExemptionType, string> = {
  resale: 'Resale (sales tax permit)',
  nonprofit: 'Nonprofit or church',
  government: 'Government or school',
  tribal: 'Tribe or tribal office, with its own money',
  disabled_veteran: 'Disabled veteran (100%)',
  other: 'Other',
};

/** TX-5: what the person at the register looks at before the sale goes without tax. Null: nothing more to say. */
export const TAX_EXEMPTION_LOOK_AT: Record<TaxExemptionType, string | null> = {
  resale: "Look at their sales tax permit. It covers things they'll sell in their own shop, not gifts or their own use.",
  nonprofit: "Look at the group's letter or card from the Oklahoma Tax Commission. The group pays with its own money.",
  government: "Look at the office's or school's letter or card. It pays with its own money, not an employee's.",
  tribal: "Look at the tribe's letter or card. This is for the tribe buying for itself. A citizen's own shopping is taxed as usual.",
  disabled_veteran: "Look at their exemption card from the Oklahoma Tax Commission (100% disability, or a surviving spouse). Don't turn it down: the state can fine a store for that.",
  other: null,
};

/**
 * TX-5: the buyer signs the store's copy: that what they buy is for their shop, or that the group, office or tribe pays
 * with its own money. A veteran shows their card instead.
 */
export const exemptionIsSigned = (type: TaxExemptionType): boolean => type !== 'disabled_veteran';

/** Short labels for receipts ("Tax exempt: Resale #12345"). */
export const TAX_EXEMPTION_SHORT_LABELS: Record<TaxExemptionType, string> = {
  resale: 'Resale',
  nonprofit: 'Nonprofit',
  government: 'Government',
  tribal: 'Tribal',
  disabled_veteran: 'Disabled veteran',
  other: 'Exempt',
};

const isRealDate = (s: string) => {
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};
const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD')
  .refine(isRealDate, 'is not a real date');
const stateCode = z.string().regex(/^[A-Z]{2}$/, 'must be two capital letters, e.g. OK');
/** Certificate / permit numbers: letters, digits and simple separators, as printed on the paper. */
const certificate = z
  .string()
  .trim()
  .min(1, 'is required')
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9 #./-]*$/, 'may only hold letters, digits, spaces and # . / -');

/** A customer's standing exemption (customer records; output only, see TaxExemptionInputSchema). */
export const TaxExemptionSchema = z.object({
  type: z.enum(TAX_EXEMPTION_TYPES),
  certificateNumber: certificate,
  /** State that issued the certificate (two letters), when known. */
  state: stateCode.nullable(),
  /** Last day the certificate is valid (store time); null = no expiry date. */
  expiresOn: dateOnly.nullable(),
  /** e.g. "Copy in the office binder", the organization's name. Never shown on receipts. */
  note: z.string().trim().max(300).nullable(),
});
export type TaxExemption = z.infer<typeof TaxExemptionSchema>;

const blankToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);

/**
 * Body of `PUT /v1/customers/:id/tax-exemption` (managers): blanks become null, the state is
 * upper-cased. Exemptions are never part of an ordinary customer edit, so a register's customer
 * screen can't make anyone exempt.
 */
export const TaxExemptionInputSchema = z.object({
  type: z.enum(TAX_EXEMPTION_TYPES),
  certificateNumber: certificate,
  state: z.preprocess((v) => (typeof v === 'string' ? blankToNull(v.trim().toUpperCase()) : (v ?? null)), stateCode.nullable()),
  expiresOn: z.preprocess((v) => blankToNull(v) ?? null, dateOnly.nullable()),
  note: z.preprocess((v) => blankToNull(v) ?? null, z.string().trim().max(300).nullable()),
});
export type TaxExemptionInput = z.infer<typeof TaxExemptionInputSchema>;

export const EXEMPT_BUYER_NAME_MAX = 120;
export const EXEMPT_BUYER_ADDRESS_MAX = 200;
/** TX-5: who bought without tax on a certificate typed in at the sale: the name (a group's or a person's) and the address on it. */
export const ExemptBuyerSchema = z.object({
  name: z.string().trim().min(1, 'is required').max(EXEMPT_BUYER_NAME_MAX),
  address: z.string().trim().min(1, 'is required').max(EXEMPT_BUYER_ADDRESS_MAX),
});
export type ExemptBuyer = z.infer<typeof ExemptBuyerSchema>;

/**
 * The exemption a sale was rung up with (on the sale record and the register's draft). The
 * note stays on the customer. `customerId` null = a one-off exemption typed in by a manager.
 */
export const SaleTaxExemptionSchema = z.object({
  customerId: z.string().min(1).max(64).nullable(),
  type: z.enum(TAX_EXEMPTION_TYPES),
  certificateNumber: certificate,
  state: stateCode.nullable(),
  expiresOn: dateOnly.nullable(),
  /** TX-5: only on a one-off exemption, from registers that ask for it. */
  buyer: ExemptBuyerSchema.nullable().optional(),
});
export type SaleTaxExemption = z.infer<typeof SaleTaxExemptionSchema>;

/** Manager approval a register records when it exempts a sale on an expired certificate or a typed-in one. */
export const TAX_EXEMPT_APPROVAL = 'tax_exempt';

/** Is the certificate valid on `day` (YYYY-MM-DD, store time)? The expiry day itself still counts. */
export function exemptionValidOn(ex: Pick<TaxExemption, 'expiresOn'>, day: string): boolean {
  return ex.expiresOn === null || day <= ex.expiresOn;
}

/** "Resale #12345 (OK)" for screens and receipts. */
export function taxExemptionLabel(ex: Pick<TaxExemption, 'type' | 'certificateNumber' | 'state'>): string {
  return `${TAX_EXEMPTION_SHORT_LABELS[ex.type]} #${ex.certificateNumber}${ex.state ? ` (${ex.state})` : ''}`;
}

/** The exemption to put on a sale for this customer's certificate. */
export function saleExemptionFor(customerId: string | null, ex: TaxExemption | SaleTaxExemption): SaleTaxExemption {
  return { customerId, type: ex.type, certificateNumber: ex.certificateNumber.trim(), state: ex.state, expiresOn: ex.expiresOn };
}

/** Same certificate (number compared without spaces or case; type and state must match). */
export function sameCertificate(a: Pick<TaxExemption, 'type' | 'certificateNumber' | 'state'>, b: Pick<TaxExemption, 'type' | 'certificateNumber' | 'state'>): boolean {
  const norm = (s: string) => s.replace(/\s+/g, '').toUpperCase();
  return a.type === b.type && norm(a.certificateNumber) === norm(b.certificateNumber) && (a.state ?? null) === (b.state ?? null);
}

/**
 * The numbers an exempt sale must have: no tax on any item SOLD (returned items refund what they
 * were charged, so they may carry tax). Returns problems in plain words (empty = fine).
 */
export function exemptSaleProblems(sale: { kind: string; lines: readonly { lineId: string; returned?: boolean; taxCents: number }[] }): string[] {
  const problems: string[] = [];
  for (const l of sale.lines) {
    const returned = sale.kind === 'return' || l.returned === true;
    if (!returned && l.taxCents !== 0) problems.push(`line ${l.lineId} was charged tax on a tax-exempt sale`);
  }
  return problems;
}

/**
 * Erply / website plugin "Tax Cert" attribute: `TYPE-STATE-NUMBER;YYYY/MM/DD`, where the type and
 * the expiry are optional (`OK-123456`, `RESALE-OK-123456;2027/06/30`). Returns null when there is
 * no usable certificate number. Unknown types become "other".
 */
export function parseErplyTaxCert(value: string | null | undefined): TaxExemption | null {
  const raw = (value ?? '').trim();
  if (!raw) return null;
  const [certPart = '', expiryPart = ''] = raw.split(';').map((s) => s.trim());
  let type: TaxExemptionType = 'other';
  let state: string | null = null;
  let number = certPart;
  const full = /^([A-Za-z][A-Za-z _]*?)-([A-Za-z]{2})-(.+)$/.exec(certPart);
  const short = /^([A-Za-z]{2})-(.+)$/.exec(certPart);
  if (full && !/^[A-Za-z]{2}$/.test(full[1]!)) {
    type = erplyType(full[1]!);
    state = full[2]!.toUpperCase();
    number = full[3]!;
  } else if (short) {
    state = short[1]!.toUpperCase();
    number = short[2]!;
  }
  const expiry = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(expiryPart);
  const expiresOn = expiry ? `${expiry[1]}-${expiry[2]!.padStart(2, '0')}-${expiry[3]!.padStart(2, '0')}` : null;
  const parsed = TaxExemptionSchema.safeParse({ type, certificateNumber: number.trim(), state, expiresOn: expiresOn && isRealDate(expiresOn) ? expiresOn : null, note: 'Imported from Erply' });
  return parsed.success ? parsed.data : null;
}

function erplyType(text: string): TaxExemptionType {
  const t = text.toUpperCase().replace(/[^A-Z]/g, '');
  if (t.includes('RESALE') || t.includes('RESELL') || t.includes('WHOLESALE')) return 'resale';
  if (t.includes('NONPROFIT') || t.includes('CHURCH') || t.includes('CHARIT') || t.includes('RELIGIO')) return 'nonprofit';
  if (t.includes('GOV') || t.includes('SCHOOL') || t.includes('MUNICIPAL') || t.includes('STATE')) return 'government';
  if (t.includes('TRIB') || t.includes('NATION')) return 'tribal';
  if (t.includes('VET')) return 'disabled_veteran';
  return 'other';
}
