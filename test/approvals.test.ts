import { describe, expect, it } from 'vitest';
import { APPROVAL_PROOF_MAX_AGE_MINUTES, ApprovalCheckRequestSchema, ApprovalCheckResponseSchema, SERVER_CHECKED_APPROVALS } from '../src/approvals.js';
import { priceCart } from '../src/pricing.js';
import { SaleRecordSchema } from '../src/schemas.js';

const SALE = '00000000-0000-4000-8000-000000000001';

function record(approvals: unknown[]) {
  const p = priceCart([{ lineId: 'l1', variantId: 'dress', quantity: 1, unitPriceCents: 4000, taxClassId: null }], []);
  return {
    id: SALE,
    kind: 'sale',
    registerId: 'reg-1',
    receiptNumber: 'R1-000001',
    staffUserId: 'cashier-1',
    completedAt: '2026-12-08T15:00:00.000Z',
    lines: p.lines.map((l) => ({ ...l, sku: 'DR-M', description: 'Dress M' })),
    taxes: p.taxes,
    ...p.totals,
    tenders: [{ id: 't1', type: 'cash', amountCents: p.totals.totalCents }],
    changeDueCents: 0,
    approvals,
  };
}

describe('server-checked approvals (S1-03)', () => {
  it('a record keeps the proof on an approval, and an approval without one stays without one', () => {
    const parsed = SaleRecordSchema.parse(
      record([
        { action: 'return_without_receipt', approvedBy: 'manager-1', reason: null, proof: 'v1.1765206000.abc' },
        { action: 'return_after_window', approvedBy: 'manager-1', reason: 'R1-000001 (40 days)' },
      ]),
    );
    expect(parsed.approvals[0]).toEqual({ action: 'return_without_receipt', approvedBy: 'manager-1', reason: null, proof: 'v1.1765206000.abc' });
    expect(parsed.approvals[1]).toEqual({ action: 'return_after_window', approvedBy: 'manager-1', reason: 'R1-000001 (40 days)' });
    expect('proof' in parsed.approvals[1]!).toBe(false);
    expect(SaleRecordSchema.safeParse(record([{ action: 'return_without_receipt', approvedBy: 'manager-1', proof: '' }])).success).toBe(false);
    expect(SaleRecordSchema.safeParse(record([{ action: 'return_without_receipt', approvedBy: 'manager-1', proof: 'x'.repeat(201) }])).success).toBe(false);
  });

  it('the check request takes only the two approvals the server checks, a sale id and a 4 to 8 digit PIN', () => {
    expect(SERVER_CHECKED_APPROVALS).toEqual(['return_without_receipt', 'refund_tender_change']);
    const ok = { saleId: SALE, action: 'refund_tender_change', approverId: 'manager-1', pin: '48213' };
    expect(ApprovalCheckRequestSchema.parse(ok)).toEqual(ok);
    for (const bad of [
      { ...ok, action: 'discount' },
      { ...ok, saleId: 'not-a-uuid' },
      { ...ok, pin: '123' },
      { ...ok, pin: '123456789' },
      { ...ok, pin: '12a4' },
      { ...ok, approverId: '' },
    ]) {
      expect(ApprovalCheckRequestSchema.safeParse(bad).success).toBe(false);
    }
    expect(ApprovalCheckResponseSchema.parse({ action: 'return_without_receipt', approvedBy: 'manager-1', proof: 'v1.1.x', checkedAt: '2026-12-08T15:00:00.000Z' }).proof).toBe('v1.1.x');
  });
  it('S1-33: the request may say how much the approval covers, the answer what the proof covers and until when', () => {
    const ok = { saleId: SALE, action: 'return_without_receipt', approverId: 'manager-1', pin: '48213', amountCents: 4330 };
    expect(ApprovalCheckRequestSchema.parse(ok)).toEqual(ok);
    // Left out by a register from before S1-33: the server reads it as $0.00.
    expect(ApprovalCheckRequestSchema.parse({ ...ok, amountCents: undefined }).amountCents).toBeUndefined();
    for (const amountCents of [-1, 1.5, 100_000_001, '4330']) expect(ApprovalCheckRequestSchema.safeParse({ ...ok, amountCents }).success).toBe(false);
    const answer = { action: 'return_without_receipt', approvedBy: 'manager-1', proof: 'v2.1.4330.x', checkedAt: '2026-12-08T15:00:00.000Z', amountCents: 4330, expiresAt: '2026-12-08T16:00:00.000Z' };
    expect(ApprovalCheckResponseSchema.parse(answer)).toEqual(answer);
    expect(APPROVAL_PROOF_MAX_AGE_MINUTES).toBe(60);
  });
});
