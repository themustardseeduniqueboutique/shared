import { describe, expect, it } from 'vitest';
import { priceCart, type TaxRate } from '../src/pricing.js';
import { SaleRecordSchema } from '../src/schemas.js';
import { verifySaleRecord } from '../src/verify.js';
import { buildReceipt, receiptToText } from '../src/receipt.js';
import { REGISTER_KINDS, REGISTER_KIND_LABELS, WEBSITE_STAFF_ID } from '../src/registers.js';

// A WooCommerce order as the website would send it with the Online Store register's key:
// tax comes from the shipping address (here a made-up 8.25 % destination rate, not the
// store's 9.5 %), shipping is its own line, and the payment is 'online'.
const destination: TaxRate[] = [{ id: 'wc-12', name: 'TX Sales Tax', ratePpm: 82_500, taxClassIds: ['general'] }];

function webOrder() {
  const priced = priceCart(
    [
      { lineId: 'l1', variantId: 'v1', quantity: 1, unitPriceCents: 4800, taxClassId: 'general' },
      { lineId: 'ship', variantId: 'shipping', quantity: 1, unitPriceCents: 795, taxClassId: 'general' },
    ],
    destination,
  );
  return SaleRecordSchema.parse({
    id: '0b6f3c2e-5f0d-4f7e-9d5e-2c1f3a4b5c6d',
    kind: 'sale',
    registerId: 'reg-online',
    receiptNumber: 'WEB-10234',
    staffUserId: WEBSITE_STAFF_ID,
    completedAt: '2026-11-29T18:30:00.000Z',
    lines: priced.lines.map((l) => ({ ...l, sku: l.variantId === 'shipping' ? 'SHIPPING' : 'LD-M', description: l.variantId === 'shipping' ? 'Shipping (USPS)' : 'Linen dress M' })),
    taxes: priced.taxes,
    ...priced.totals,
    tenders: [{ id: 't1', type: 'online', amountCents: priced.totals.totalCents }],
    changeDueCents: 0,
  });
}

describe('online store orders', () => {
  it('a web order with destination tax, a shipping line and an online payment passes verification', () => {
    expect(verifySaleRecord(webOrder())).toEqual([]);
  });

  it('prints the online payment as "Paid online"', () => {
    const text = receiptToText(buildReceipt(webOrder(), { name: 'The Mustard Seed', addressLines: [] }, { width: 42 }));
    expect(text).toContain('Paid online');
    expect(text).not.toMatch(/^Cash\s+\$/m);
  });

  it('has two register kinds with labels', () => {
    expect(REGISTER_KINDS).toEqual(['store', 'online']);
    expect(REGISTER_KIND_LABELS.online).toBe('Online store (website)');
  });
});
