import { describe, expect, it } from 'vitest';
import {
  CARD_BRAND_CHOICES,
  REGISTER_HELP,
  SALE_SEARCH_LIMIT,
  SaleSearchResultSchema,
  SaleSearchSchema,
  cardBrandKey,
  cardBrandMatches,
  cardBrandSpellings,
  checkHelp,
  saleSearchProblem,
} from '../src/index.js';

/** X-01: "Find a sale" without the receipt (card last 4 and brand, customer, dates, amount, part of the number). */
describe('Find a sale (X-01)', () => {
  it('one key per brand, whatever the terminal, the other machine or Erply called it', () => {
    expect(cardBrandKey('VISA')).toBe('visa');
    expect(cardBrandKey(' Visa ')).toBe('visa');
    for (const b of ['AMEX', 'Amex', 'American Express', 'AMERICAN  EXPRESS', 'AmericanExpress']) expect(cardBrandKey(b), b).toBe('amex');
    for (const b of ['MASTERCARD', 'Mastercard', 'Master Card', 'MC']) expect(cardBrandKey(b), b).toBe('mastercard');
    for (const b of ['DISCOVER', 'Discover', 'DISC']) expect(cardBrandKey(b), b).toBe('discover');
    // Not in the list: itself, lower case (so "JCB" still finds "jcb").
    expect(cardBrandKey('JCB')).toBe('jcb');
    expect(cardBrandKey('')).toBeNull();
    expect(cardBrandKey(null)).toBeNull();
    // Every brand the cashier can pick has a key of its own.
    expect(new Set(CARD_BRAND_CHOICES.map(cardBrandKey)).size).toBe(CARD_BRAND_CHOICES.length);
  });

  it('spellings for the database are lower case and include the one asked for', () => {
    expect(cardBrandSpellings('American Express')).toEqual(['american express', 'amex', 'americanexpress']);
    expect(cardBrandSpellings('MC')).toContain('mastercard');
    expect(cardBrandSpellings('JCB')).toEqual(['jcb']);
    for (const b of CARD_BRAND_CHOICES) {
      const all = cardBrandSpellings(b);
      expect(all).toContain(b.toLowerCase());
      for (const s of all) expect(s).toBe(s.toLowerCase());
    }
  });

  it('a brand named like something every object has is spelled as typed, not looked up (UN-867: it threw)', () => {
    // QC-3's Q600: "constructor" and "__proto__" found Object's own in the spellings table, and spreading them threw.
    expect(cardBrandSpellings('constructor')).toEqual(['constructor']);
    expect(cardBrandSpellings(' __Proto__ ')).toEqual(['__proto__']);
    expect(cardBrandSpellings('toString')).toEqual(['tostring']);
    expect(cardBrandKey('constructor')).toBe('constructor');
  });

  it('a payment of another brand is left out; an unknown brand could be any, so it stays', () => {
    expect(cardBrandMatches('VISA', 'Visa')).toBe(true);
    expect(cardBrandMatches('Amex', 'American Express')).toBe(true);
    expect(cardBrandMatches('Mastercard', 'Visa')).toBe(false);
    expect(cardBrandMatches(null, 'Visa')).toBe(true);
    expect(cardBrandMatches('Visa', undefined)).toBe(true);
  });

  it('says in plain words what stops a search', () => {
    expect(saleSearchProblem({})).toBe("Type at least one: the card's last 4 digits, the customer, a date, the amount or part of the receipt number.");
    expect(saleSearchProblem({ cardBrand: 'Visa' })).toBe("Type the card's last 4 digits too: the brand only narrows them down.");
    expect(saleSearchProblem({ from: '2026-12-08', to: '2026-12-01' })).toBe('The "From" date is after the "To" date.');
    expect(saleSearchProblem({ last4: '4242' })).toBeNull();
    expect(saleSearchProblem({ customer: 'Smith' })).toBeNull();
    expect(saleSearchProblem({ amountCents: 3208 })).toBeNull();
    expect(saleSearchProblem({ from: '2026-12-01' })).toBeNull();
    expect(saleSearchProblem({ to: '2026-12-01' })).toBeNull();
    expect(saleSearchProblem({ receiptNumber: '0123' })).toBeNull();
  });

  it('the request: one detail is enough, the same rules as the register, the newest 25 by default', () => {
    expect(SaleSearchSchema.parse({ last4: '4242', cardBrand: 'Visa' })).toEqual({ last4: '4242', cardBrand: 'Visa', limit: SALE_SEARCH_LIMIT });
    expect(SaleSearchSchema.parse({ customer: '  Smith ' }).customer).toBe('Smith');
    expect(SaleSearchSchema.safeParse({}).success).toBe(false);
    expect(SaleSearchSchema.safeParse({ cardBrand: 'Visa' }).error?.issues[0]?.message).toMatch(/last 4 digits too/);
    expect(SaleSearchSchema.safeParse({ last4: '424' }).success).toBe(false);
    expect(SaleSearchSchema.safeParse({ last4: '42a2' }).success).toBe(false);
    expect(SaleSearchSchema.safeParse({ customer: 'S' }).success).toBe(false);
    expect(SaleSearchSchema.safeParse({ from: '12/01/2026' }).success).toBe(false);
    expect(SaleSearchSchema.safeParse({ amountCents: 0 }).success).toBe(false);
    expect(SaleSearchSchema.safeParse({ amountCents: 12.5 }).success).toBe(false);
    expect(SaleSearchSchema.safeParse({ last4: '4242', limit: 51 }).success).toBe(false);
    // Part of a receipt number, trimmed as the back office's "Find a receipt" trims it; blank is no detail.
    expect(SaleSearchSchema.parse({ receiptNumber: ' R1-0001 ' }).receiptNumber).toBe('R1-0001');
    expect(SaleSearchSchema.safeParse({ receiptNumber: '   ' }).success).toBe(false);
    expect(SaleSearchSchema.safeParse({ receiptNumber: 'x'.repeat(65) }).success).toBe(false);
  });

  it('the answer: each sale with where it came from, its cards and items', () => {
    const sale = {
      source: 'pos',
      id: 'sale-1',
      receiptNumber: 'R1-000123',
      completedAt: '2026-12-07T18:30:00.000Z',
      registerName: 'Front counter',
      customerName: null,
      totalCents: 3208,
      cards: [{ cardBrand: 'Visa', last4: '4242', amountCents: 3208 }],
      items: ['Sweater'],
      itemCount: 1,
      voided: false,
    };
    expect(SaleSearchResultSchema.parse({ sales: [sale], more: false, manyCustomers: false }).sales[0]).toEqual(sale);
    expect(SaleSearchResultSchema.safeParse({ sales: [{ ...sale, source: 'other' }], more: false, manyCustomers: false }).success).toBe(false);
  });

  it("the register's help says how (Returns and exchanges)", () => {
    const task = REGISTER_HELP.find((t) => t.id === 'returns')!.tasks.find((t) => t.id === 'find-sale')!;
    expect(task.title).toBe('Find a sale without the receipt');
    expect(task.steps.join(' ')).toContain('Find a sale');
    expect(task.steps.join(' ')).toContain("last 4 digits");
    expect(task.steps.join(' ')).toContain('part of the receipt number');
    expect(checkHelp(REGISTER_HELP)).toEqual([]);
  });
});
