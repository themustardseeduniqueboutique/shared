import { describe, expect, it } from 'vitest';
import {
  CustomerSchema,
  DEFAULT_RECEIPT_TEMPLATE,
  ExemptBuyerSchema,
  SaleRecordSchema,
  TAX_EXEMPTION_LOOK_AT,
  TAX_EXEMPTION_TYPES,
  TaxExemptionInputSchema,
  TaxExemptionSchema,
  buildReceipt,
  exemptSaleProblems,
  exemptionIsSigned,
  exemptionValidOn,
  fillPlaceholders,
  parseErplyTaxCert,
  priceCart,
  receiptToText,
  saleExemptionFor,
  sameCertificate,
  taxExemptionLabel,
  verifySaleRecord,
  type TaxExemption,
} from '../src/index.js';

const resale: TaxExemption = { type: 'resale', certificateNumber: 'STS-12345', state: 'OK', expiresOn: '2027-06-30', note: 'Copy in the office binder' };

describe('tax exemption rules', () => {
  it('a certificate is valid through its expiry day and not after; no expiry = always', () => {
    expect(exemptionValidOn(resale, '2027-06-30')).toBe(true);
    expect(exemptionValidOn(resale, '2027-07-01')).toBe(false);
    expect(exemptionValidOn({ expiresOn: null }, '2099-01-01')).toBe(true);
  });

  it('labels name the type, number and state', () => {
    expect(taxExemptionLabel(resale)).toBe('Resale #STS-12345 (OK)');
    expect(taxExemptionLabel({ type: 'other', certificateNumber: '9', state: null })).toBe('Exempt #9');
  });

  it('the sale copies the certificate but not the private note', () => {
    const ex = saleExemptionFor('c1', resale);
    expect(ex).toEqual({ customerId: 'c1', type: 'resale', certificateNumber: 'STS-12345', state: 'OK', expiresOn: '2027-06-30' });
    expect('note' in ex).toBe(false);
  });

  it('the same certificate ignores spaces and case, but not the type or state', () => {
    expect(sameCertificate(resale, { ...resale, certificateNumber: 'sts-123 45' })).toBe(true);
    expect(sameCertificate(resale, { ...resale, type: 'nonprofit' })).toBe(false);
    expect(sameCertificate(resale, { ...resale, state: 'TX' })).toBe(false);
  });

  it('input: blanks become null, the state is upper-cased, bad dates and odd characters are refused', () => {
    const ok = TaxExemptionInputSchema.parse({ type: 'nonprofit', certificateNumber: ' 1234-A ', state: 'ok', expiresOn: '', note: '  ' });
    expect(ok).toEqual({ type: 'nonprofit', certificateNumber: '1234-A', state: 'OK', expiresOn: null, note: null });
    expect(TaxExemptionInputSchema.safeParse({ ...ok, expiresOn: '2027-02-30' }).success).toBe(false);
    expect(TaxExemptionInputSchema.safeParse({ ...ok, certificateNumber: '' }).success).toBe(false);
    expect(TaxExemptionInputSchema.safeParse({ ...ok, certificateNumber: '<script>' }).success).toBe(false);
    expect(TaxExemptionInputSchema.safeParse({ ...ok, state: 'Oklahoma' }).success).toBe(false);
    expect(TaxExemptionInputSchema.safeParse({ ...ok, type: 'friend' }).success).toBe(false);
  });

  it('customers without the field still parse (older API answers), and with it the exemption comes through', () => {
    const base = { id: 'c1', firstName: 'A', lastName: 'B', email: null, phone: null, notes: null, tags: [], marketingOptIn: false, pointsBalance: 0, storeCreditCents: 0, totalSpentCents: 0, visitCount: 0, lastVisitAt: null, createdAt: '2026-11-30T00:00:00Z', updatedAt: '2026-11-30T00:00:00Z' };
    expect(CustomerSchema.parse(base).taxExemption).toBeUndefined();
    expect(CustomerSchema.parse({ ...base, taxExemption: resale }).taxExemption).toEqual(resale);
    expect(TaxExemptionSchema.safeParse(resale).success).toBe(true);
  });
});

describe('Erply "Tax Cert" attribute (website plugin format TYPE-STATE-NUMBER;YYYY/MM/DD)', () => {
  it('reads type, state, number and expiry', () => {
    expect(parseErplyTaxCert('RESALE-OK-123456;2027/06/30')).toEqual({ type: 'resale', certificateNumber: '123456', state: 'OK', expiresOn: '2027-06-30', note: 'Imported from Erply' });
  });
  it('type and expiry are optional; numbers may contain dashes', () => {
    expect(parseErplyTaxCert('OK-123-456')).toMatchObject({ type: 'other', certificateNumber: '123-456', state: 'OK', expiresOn: null });
    expect(parseErplyTaxCert('CHURCH-ok-77')).toMatchObject({ type: 'nonprofit', state: 'OK', certificateNumber: '77' });
    expect(parseErplyTaxCert('A1234567')).toMatchObject({ type: 'other', certificateNumber: 'A1234567', state: null });
  });
  it('blank or unusable values give null; an impossible expiry is dropped', () => {
    expect(parseErplyTaxCert('')).toBeNull();
    expect(parseErplyTaxCert(null)).toBeNull();
    expect(parseErplyTaxCert(';2027/01/01')).toBeNull();
    expect(parseErplyTaxCert('OK-55;2027/02/31')).toMatchObject({ certificateNumber: '55', expiresOn: null });
  });
});

// One taxable item ($50.00 at 9.5 %), priced with and without the rate.
const rate = { id: 'tr1', name: 'Sales tax', ratePpm: 95_000, taxClassIds: ['std'] };
function saleRecord(exempt: boolean) {
  const priced = priceCart([{ lineId: 'l1', variantId: 'v1', quantity: 1, unitPriceCents: 5000, taxClassId: 'std' }], exempt ? [] : [rate]);
  const l = priced.lines[0]!;
  return SaleRecordSchema.parse({
    id: '00000000-0000-4000-8000-000000000111',
    kind: 'sale',
    registerId: 'r1',
    receiptNumber: 'R1-000111',
    staffUserId: 's1',
    customerId: 'c1',
    completedAt: '2026-11-30T20:15:00Z',
    lines: [{ ...l, sku: 'DRESS', description: 'Dress' }],
    taxes: priced.taxes,
    subtotalCents: priced.totals.subtotalCents,
    discountTotalCents: priced.totals.discountTotalCents,
    taxTotalCents: priced.totals.taxTotalCents,
    totalCents: priced.totals.totalCents,
    tenders: [{ id: 't1', type: 'cash', amountCents: priced.totals.totalCents }],
    changeDueCents: 0,
    ...(exempt ? { taxExemption: saleExemptionFor('c1', resale) } : {}),
  });
}

describe('an exempt sale record', () => {
  it('is a valid record with no tax, and the exempt-sale check passes', () => {
    const s = saleRecord(true);
    expect(s.taxTotalCents).toBe(0);
    expect(s.totalCents).toBe(5000);
    expect(verifySaleRecord(s)).toEqual([]);
    expect(exemptSaleProblems(s)).toEqual([]);
  });

  it('flags tax charged on a sold item of an exempt sale, but not on returned items', () => {
    const taxed = saleRecord(false);
    expect(taxed.taxTotalCents).toBe(475);
    expect(exemptSaleProblems(taxed)).toEqual(['line l1 was charged tax on a tax-exempt sale']);
    expect(exemptSaleProblems({ kind: 'exchange', lines: [{ lineId: 'r', returned: true, taxCents: 475 }] })).toEqual([]);
    expect(exemptSaleProblems({ kind: 'return', lines: [{ lineId: 'r', taxCents: 475 }] })).toEqual([]);
  });

  it('TX-5: a one-off names its buyer on the record and the receipt, a gift receipt does not', () => {
    const buyer = { name: 'First Street Chapel', address: '12 Main St, Springfield, OK 70000, the white building behind the school' };
    const s = SaleRecordSchema.parse({ ...saleRecord(true), taxExemption: { ...saleExemptionFor(null, resale), buyer } });
    expect(s.taxExemption?.buyer).toEqual(buyer);
    const opts = { template: DEFAULT_RECEIPT_TEMPLATE, width: 32 };
    const lines = receiptToText(buildReceipt(s, { name: 'Store', addressLines: [] }, opts), 32).split('\n');
    const at = lines.findIndex((l) => l.includes('Bought by: First Street Chapel'));
    expect(at).toBeGreaterThan(0);
    expect(lines.slice(at + 1, at + 4).map((l) => l.trim()).join(' ')).toBe(buyer.address);
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(32);
    expect(receiptToText(buildReceipt(s, { name: 'Store', addressLines: [] }, { ...opts, gift: true }), 32)).not.toContain('Chapel');
    // A blank name or address isn't one.
    expect(ExemptBuyerSchema.safeParse({ name: ' ', address: 'x' }).success).toBe(false);
    // From before TX-5, or a customer's own certificate: none.
    expect(saleRecord(true).taxExemption?.buyer).toBeUndefined();
  });

  it('TX-5: a veteran shows the card, everyone else signs; each kind but Other says what to look at', () => {
    expect(TAX_EXEMPTION_TYPES.filter((t) => !exemptionIsSigned(t))).toEqual(['disabled_veteran']);
    expect(TAX_EXEMPTION_TYPES.filter((t) => TAX_EXEMPTION_LOOK_AT[t] === null)).toEqual(['other']);
  });

  it('records without the field (older registers) still parse', () => {
    expect(saleRecord(false).taxExemption).toBeUndefined();
  });

  it('the receipt prints the certificate under the tax lines; placeholders fill in', () => {
    const s = saleRecord(true);
    const text = receiptToText(buildReceipt(s, { name: 'Store', addressLines: [] }, { template: DEFAULT_RECEIPT_TEMPLATE }), 42);
    expect(text).toContain('Tax exempt: Resale #STS-12345 (OK)');
    expect(text).not.toContain('office binder');
    const plain = receiptToText(buildReceipt(saleRecord(false), { name: 'Store', addressLines: [] }, { template: DEFAULT_RECEIPT_TEMPLATE }), 42);
    expect(plain).not.toContain('Tax exempt');
    const tpl = { blocks: [{ type: 'text', text: 'Cert {{taxExempt.certificate}} / {{taxExempt.type}}' }] };
    expect(receiptToText(buildReceipt(s, { name: 'Store', addressLines: [] }, { template: tpl as never }), 42)).toContain('Cert STS-12345 / Resale');
    expect(fillPlaceholders('{{taxExempt.certificate}}', {})).toBe('');
  });

  it('a tender type the receipt does not know is never printed as "Cash"', () => {
    const s = saleRecord(true);
    const odd = { ...s, tenders: [{ ...s.tenders[0]!, type: 'house_account' as never }] };
    const text = receiptToText(buildReceipt(odd, { name: 'Store', addressLines: [] }, { template: DEFAULT_RECEIPT_TEMPLATE }), 42);
    expect(text).toContain('House account');
    expect(text).not.toMatch(/^Cash\b/m);
  });
});
