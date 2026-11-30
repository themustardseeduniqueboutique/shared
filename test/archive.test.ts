import { describe, expect, it } from 'vitest';
import { archiveIsReturnable, ArchivedReceiptSchema } from '../src/archive.js';

const line = {
  lineId: '901',
  variantId: '7f1c2d9e-0000-4000-8000-000000000001',
  productExternalId: '1234',
  sku: 'LD-S',
  description: 'Linen Dress S',
  quantity: 1,
  unitPriceCents: 4800,
  discountCents: 480,
  netCents: 4320,
  taxCents: 410,
  totalCents: 4730,
  taxRatePpm: 95000,
  finalSale: false,
  returnReason: null,
  originalLineId: null,
};
const receipt = {
  source: 'erply',
  externalId: '55501',
  docType: 'CASHINVOICE',
  state: 'READY',
  number: '10234',
  soldAt: '2026-10-02T15:04:05.000Z',
  registerName: 'REGISTER 1',
  customerId: null,
  customerName: null,
  lines: [line],
  payments: [{ type: 'card', amountCents: 4730, last4: '4242', cardBrand: 'VISA' }],
  baseExternalIds: [],
  totals: { netCents: 4320, taxCents: 410, totalCents: 4730 },
};

describe('Erply archive receipts', () => {
  it('parses a sale and a credit invoice (negative amounts, decimal quantities)', () => {
    const r = ArchivedReceiptSchema.parse(receipt);
    expect(r).toMatchObject({ staffName: null, notes: null, paidCents: null });
    const credit = ArchivedReceiptSchema.parse({
      ...receipt,
      externalId: '55502',
      docType: 'CREDITINVOICE',
      number: '10240',
      lines: [{ ...line, lineId: '950', quantity: -0.5, netCents: -2160, taxCents: -205, totalCents: -2365, discountCents: 240 }],
      payments: [{ type: 'cash', amountCents: -2365, last4: null, cardBrand: null }],
      baseExternalIds: ['55501'],
      totals: { netCents: -2160, taxCents: -205, totalCents: -2365 },
    });
    expect(credit.lines[0]!.quantity).toBe(-0.5);
    expect(archiveIsReturnable(r)).toBe(true);
    expect(archiveIsReturnable(credit)).toBe(false);
  });

  it('keeps card details to last 4 and brand; refuses cancelled documents for returns', () => {
    expect(ArchivedReceiptSchema.safeParse({ ...receipt, payments: [{ type: 'card', amountCents: 4730, last4: '4111111111111111', cardBrand: 'VISA' }] }).success).toBe(false);
    expect(ArchivedReceiptSchema.safeParse({ ...receipt, lines: [{ ...line, quantity: 0 }] }).success).toBe(false);
    expect(ArchivedReceiptSchema.safeParse({ ...receipt, lines: [{ ...line, discountCents: -1 }] }).success).toBe(false);
    expect(archiveIsReturnable({ docType: 'CASHINVOICE', state: 'CANCELLED' })).toBe(false);
    expect(archiveIsReturnable({ docType: 'PREPAYMENT', state: 'READY' })).toBe(false);
    expect(archiveIsReturnable({ docType: 'INVWAYBILL', state: null })).toBe(true);
  });
});
