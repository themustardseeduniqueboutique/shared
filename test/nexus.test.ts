import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NEXUS_THRESHOLD,
  NexusThresholdInputSchema,
  SaleRecordSchema,
  ShipToSchema,
  US_STATES,
  US_STATE_CODES,
  defaultNexusThreshold,
  nexusProgress,
  stateName,
} from '../src/index.js';

describe('states', () => {
  it('lists the 50 states and DC once each', () => {
    expect(US_STATES).toHaveLength(51);
    expect(new Set(US_STATE_CODES).size).toBe(51);
    expect(stateName('TX')).toBe('Texas');
    expect(stateName('ZZ')).toBe('ZZ');
    // UN-876: a code named like an object's own is unknown too (a plain table gave Object's function, or its prototype).
    for (const code of ['constructor', 'toString', 'valueOf', '__proto__', 'hasOwnProperty']) expect(stateName(code), code).toBe(code);
  });
});

describe('ship-to on a web order', () => {
  it('state + ZIP only, ZIP may be missing', () => {
    expect(ShipToSchema.parse({ state: 'AR', zip: '72701' })).toEqual({ state: 'AR', zip: '72701' });
    expect(ShipToSchema.parse({ state: 'AR', zip: '72701-1234' }).zip).toBe('72701-1234');
    expect(ShipToSchema.parse({ state: 'AR', zip: null }).zip).toBeNull();
    expect(ShipToSchema.safeParse({ state: 'XX', zip: null }).success).toBe(false);
    expect(ShipToSchema.safeParse({ state: 'AR', zip: '7270' }).success).toBe(false);
  });
  it('a street address is not part of the record', () => {
    const r = ShipToSchema.parse({ state: 'AR', zip: '72701', street: '1 Main St' } as never);
    expect(r).toEqual({ state: 'AR', zip: '72701' });
  });
  it('sale records accept it as optional', () => {
    const base = {
      id: '00000000-0000-4000-8000-000000000222', kind: 'sale', registerId: 'web', receiptNumber: 'WEB-1', staffUserId: 's1',
      completedAt: '2026-11-30T20:15:00Z',
      lines: [{ lineId: 'l1', variantId: 'v1', sku: 'X', description: 'X', quantity: 1, unitPriceCents: 100, taxClassId: null, grossCents: 100, lineDiscountCents: 0, cartDiscountCents: 0, netCents: 100, taxCents: 0, totalCents: 100 }],
      taxes: [], subtotalCents: 100, discountTotalCents: 0, taxTotalCents: 0, totalCents: 100,
      tenders: [{ id: 't', type: 'online', amountCents: 100 }], changeDueCents: 0,
    };
    expect(SaleRecordSchema.parse(base).shipTo).toBeUndefined();
    expect(SaleRecordSchema.parse({ ...base, shipTo: { state: 'MO', zip: '64801' } }).shipTo).toEqual({ state: 'MO', zip: '64801' });
  });
});

describe('thresholds', () => {
  it('every state starts at $100,000 or 200 orders, not confirmed', () => {
    expect(defaultNexusThreshold('TX')).toEqual({ state: 'TX', salesCents: 10_000_000, transactions: 200, rule: 'either', confirmed: false, note: null });
    expect(DEFAULT_NEXUS_THRESHOLD.salesCents).toBe(10_000_000);
  });

  it('input needs at least one test', () => {
    expect(NexusThresholdInputSchema.safeParse({ salesCents: null, transactions: null, rule: 'either', confirmed: true, note: null }).success).toBe(false);
    expect(NexusThresholdInputSchema.safeParse({ salesCents: 50_000_000, transactions: null, rule: 'either', confirmed: true, note: 'sales only' }).success).toBe(true);
  });

  it("'either': the larger share counts; 80 % is near, 100 % reached", () => {
    const t = defaultNexusThreshold('AR');
    expect(nexusProgress({ salesCents: 7_999_999, orders: 10 }, t)).toEqual({ basisPoints: 7999, level: 'ok' });
    expect(nexusProgress({ salesCents: 8_000_000, orders: 10 }, t)).toEqual({ basisPoints: 8000, level: 'near' });
    expect(nexusProgress({ salesCents: 1_000, orders: 160 }, t).level).toBe('near');
    expect(nexusProgress({ salesCents: 10_000_000, orders: 0 }, t)).toEqual({ basisPoints: 10_000, level: 'reached' });
    expect(nexusProgress({ salesCents: 0, orders: 200 }, t).level).toBe('reached');
  });

  it("'both': the smaller share counts", () => {
    const t = { salesCents: 10_000_000, transactions: 200, rule: 'both' as const };
    expect(nexusProgress({ salesCents: 20_000_000, orders: 100 }, t)).toEqual({ basisPoints: 5000, level: 'ok' });
    expect(nexusProgress({ salesCents: 20_000_000, orders: 200 }, t).level).toBe('reached');
  });

  it('a test switched off is ignored; refunds never make it negative', () => {
    expect(nexusProgress({ salesCents: 0, orders: 500 }, { salesCents: 10_000_000, transactions: null, rule: 'either' }).level).toBe('ok');
    expect(nexusProgress({ salesCents: -5_000, orders: 0 }, { salesCents: 10_000_000, transactions: null, rule: 'either' }).basisPoints).toBe(0);
    expect(nexusProgress({ salesCents: 100, orders: 1 }, { salesCents: null, transactions: null, rule: 'either' }).level).toBe('ok');
  });
});
