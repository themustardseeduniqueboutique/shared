import { describe, expect, it } from 'vitest';
import { CatalogChangesSchema, SaleFulfillmentInputSchema, StoreDetailsInputSchema, storeInfoFromDetails } from '../src/index.js';

describe('store details', () => {
  it('trims, drops empty lines and empty optional fields', () => {
    const d = StoreDetailsInputSchema.parse({ name: ' The Mustard Seed ', addressLines: ['123 Main St', '', ' Tahlequah, OK 74464 '], phone: '', email: '', website: ' https://shopthemustardseed.com ' });
    expect(d).toEqual({
      name: 'The Mustard Seed',
      addressLines: ['123 Main St', 'Tahlequah, OK 74464'],
      phone: null,
      email: null,
      website: 'https://shopthemustardseed.com',
      returnPolicy: null,
      disputeStatement: null,
    });
    expect(StoreDetailsInputSchema.safeParse({ name: '' }).success).toBe(false);
    expect(StoreDetailsInputSchema.safeParse({ name: 'x', email: 'not an email' }).success).toBe(false);
    expect(StoreDetailsInputSchema.safeParse({ name: 'x', addressLines: ['a', 'b', 'c', 'd', 'e'] }).success).toBe(false);
  });

  it('receipts print the cloud header when set, else the register’s own', () => {
    const local = { name: 'Register name', addressLines: ['Local street'], phone: '111', footerLines: ['Thanks!'] };
    expect(storeInfoFromDetails(null, local)).toBe(local);
    expect(storeInfoFromDetails({ name: '  ', addressLines: [], phone: null }, local)).toBe(local);
    expect(storeInfoFromDetails({ name: 'The Mustard Seed', addressLines: ['123 Main St'], phone: '(918) 555-0100' }, local)).toEqual({
      name: 'The Mustard Seed',
      addressLines: ['123 Main St'],
      phone: '(918) 555-0100',
      footerLines: ['Thanks!'],
    });
    // Fields the admin left empty keep the register's.
    expect(storeInfoFromDetails({ name: 'The Mustard Seed', addressLines: [], phone: null }, local)).toEqual({ ...local, name: 'The Mustard Seed' });
  });

  it('is optional in the catalog pull (older APIs send none)', () => {
    const base = { cursor: '1', products: [], variants: [], taxClasses: [], taxRates: [], staff: [] };
    expect(CatalogChangesSchema.parse(base).store).toBeUndefined();
    const withStore = CatalogChangesSchema.parse({ ...base, store: { ...StoreDetailsInputSchema.parse({ name: 'The Mustard Seed' }), updatedAt: '2026-11-30T12:00:00.000Z' } });
    expect(withStore.store?.name).toBe('The Mustard Seed');
  });
});

describe('web order delivery / pickup', () => {
  it('accepts shipped, delivered and picked-up states', () => {
    expect(SaleFulfillmentInputSchema.parse({ method: 'ship', carrier: 'USPS', trackingNumber: '9400 1000', shippedAt: '2026-11-28T15:00:00Z', deliveredAt: '2026-11-30T18:00:00Z' })).toMatchObject({ method: 'ship', carrier: 'USPS', pickedUpAt: null, receivedBy: null });
    expect(SaleFulfillmentInputSchema.parse({ method: 'pickup', pickedUpAt: '2026-11-30T18:00:00Z', receivedBy: 'Jane D.' }).pickedUpAt).toBe('2026-11-30T18:00:00Z');
    expect(SaleFulfillmentInputSchema.parse({ method: 'local_delivery', deliveredAt: '2026-11-30T18:00:00Z' }).method).toBe('local_delivery');
  });
  it('refuses states that contradict the method or each other', () => {
    expect(SaleFulfillmentInputSchema.safeParse({ method: 'pickup', trackingNumber: '1Z' }).success).toBe(false);
    expect(SaleFulfillmentInputSchema.safeParse({ method: 'ship', pickedUpAt: '2026-11-30T18:00:00Z' }).success).toBe(false);
    expect(SaleFulfillmentInputSchema.safeParse({ method: 'local_delivery', trackingNumber: '1Z' }).success).toBe(false);
    expect(SaleFulfillmentInputSchema.safeParse({ method: 'ship', shippedAt: '2026-11-30T18:00:00Z', deliveredAt: '2026-11-29T18:00:00Z' }).success).toBe(false);
    expect(SaleFulfillmentInputSchema.safeParse({ method: 'drone' }).success).toBe(false);
  });
  it('compares times as instants, whatever offset each one is written with (QC)', () => {
    // Delivered 21:00 UTC, shipped 20:00 UTC: fine, though "15:00" sorts before "20:00" as text.
    expect(SaleFulfillmentInputSchema.safeParse({ method: 'ship', shippedAt: '2026-11-30T20:00:00Z', deliveredAt: '2026-11-30T15:00:00-06:00' }).success).toBe(true);
    // Delivered 15:00 UTC, shipped 16:00 UTC (10:00 in Chicago): refused, though "15:00" sorts after "10:00".
    expect(SaleFulfillmentInputSchema.safeParse({ method: 'ship', shippedAt: '2026-11-30T10:00:00-06:00', deliveredAt: '2026-11-30T15:00:00Z' }).success).toBe(false);
  });
});
