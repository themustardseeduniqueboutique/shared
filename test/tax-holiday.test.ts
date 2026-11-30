import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RECEIPT_TEMPLATE,
  SaleLineSchema,
  SaleRecordSchema,
  TaxHolidayInputSchema,
  TaxHolidaySchema,
  buildReceipt,
  holidayLineProblem,
  lineQualifiesForHoliday,
  priceCart,
  priceCartWithHolidays,
  quoteReturnLines,
  receiptToText,
  taxHolidayRunsOn,
  taxHolidaysOn,
  type CartLineInput,
  type TaxHoliday,
  type TaxRate,
} from '../src/index.js';

/**
 * Sales tax holidays (TAX-06): clothing and shoes under $100 an item carry no tax on the holiday's
 * store days. The limit is per unit after discounts (an order discount's share included); other
 * lines are taxed as usual; the receipt says how many items were tax-free.
 */

const rates: TaxRate[] = [
  { id: 'state', name: 'State', ratePpm: 45_000, taxClassIds: ['general'] },
  { id: 'city', name: 'City', ratePpm: 40_000, taxClassIds: ['general'] },
];
const OK2027: TaxHoliday = TaxHolidaySchema.parse({
  id: 'h-2027',
  name: 'Oklahoma Sales Tax Holiday 2027',
  startDate: '2027-08-06',
  endDate: '2027-08-08',
  maxUnitPriceCents: 10_000,
  categoryIds: ['cat-clothing', 'cat-shoes'],
});
const CATEGORY: Record<string, string> = { shirt: 'cat-clothing', dress: 'cat-clothing', boots: 'cat-shoes', candle: 'cat-gifts' };
const line = (lineId: string, variantId: string, unitPriceCents: number, quantity = 1, extra: Partial<CartLineInput> = {}): CartLineInput => ({ lineId, variantId, quantity, unitPriceCents, taxClassId: 'general', ...extra });
const categoryOf = (l: CartLineInput) => CATEGORY[l.variantId] ?? null;
const onHoliday = { holidays: [OK2027], storeDay: '2027-08-07', categoryOf };

describe('tax holiday rules', () => {
  it('reads a holiday; the last day may not be before the first; input defaults', () => {
    expect(OK2027).toMatchObject({ taxRateIds: [], confirmed: false, note: null });
    expect(TaxHolidaySchema.safeParse({ ...OK2027, endDate: '2027-08-05' }).success).toBe(false);
    const input = TaxHolidayInputSchema.parse({ name: ' OK 2027 ', startDate: '2027-08-06', endDate: '2027-08-08', maxUnitPriceCents: 10_000, categoryIds: ['cat-clothing'], note: '  ' });
    expect(input).toMatchObject({ name: 'OK 2027', taxRateIds: [], confirmed: false, note: null });
    expect(TaxHolidayInputSchema.safeParse({ ...input, categoryIds: [] }).success).toBe(false);
    expect(TaxHolidayInputSchema.safeParse({ ...input, startDate: '8/6/2027' }).success).toBe(false);
  });

  it('runs on its first and last store day, not the days around them', () => {
    expect(['2027-08-05', '2027-08-06', '2027-08-08', '2027-08-09'].map((d) => taxHolidayRunsOn(OK2027, d))).toEqual([false, true, true, false]);
    expect(taxHolidaysOn([OK2027], '2027-08-09')).toEqual([]);
  });

  it('the limit is per unit and strict: two $60 shirts on one line count, $100.00 does not, $99.99 does', () => {
    const q = (categoryId: string | null, netCents: number, quantity = 1) => lineQualifiesForHoliday(OK2027, { categoryId, netCents, quantity });
    expect(q('cat-clothing', 12_000, 2)).toBe(true);
    expect(q('cat-clothing', 10_000)).toBe(false);
    expect(q('cat-clothing', 9_999)).toBe(true);
    expect(q('cat-clothing', 29_997, 3)).toBe(true);
    expect(q('cat-clothing', 29_998, 3)).toBe(true);
    expect(q('cat-clothing', 30_000, 3)).toBe(false);
    expect(q('cat-gifts', 2_000)).toBe(false);
    expect(q(null, 2_000)).toBe(false);
  });
});

describe('pricing with a tax holiday', () => {
  it('takes the tax off qualifying lines only; the others are taxed as usual', () => {
    const lines = [line('l-shirts', 'shirt', 6_000, 2), line('l-dress', 'dress', 12_000), line('l-candle', 'candle', 2_000)];
    const { priced, holidayByLine } = priceCartWithHolidays(lines, rates, null, onHoliday);
    expect([...holidayByLine]).toEqual([['l-shirts', 'h-2027']]);
    const byId = new Map(priced.lines.map((l) => [l.lineId, l]));
    expect(byId.get('l-shirts')).toMatchObject({ netCents: 12_000, taxCents: 0, taxBreakdown: [] });
    // $140 taxed at 8.5 %.
    expect(byId.get('l-dress')!.taxCents + byId.get('l-candle')!.taxCents).toBe(1_190);
    expect(priced.taxes.map((t) => [t.taxRateId, t.taxableCents])).toEqual([
      ['state', 14_000],
      ['city', 14_000],
    ]);
    expect(priced.totals.totalCents).toBe(12_000 + 14_000 + 1_190);
  });

  it('"after discounts" includes the line\'s share of an order discount', () => {
    // A $110 dress with 10 % off the order is $99: tax-free. A $105 dress with $5 off is $100.00: taxed.
    const cart = priceCartWithHolidays([line('a', 'dress', 11_000)], rates, { kind: 'percent', basisPoints: 1_000 }, onHoliday);
    expect(cart.priced.lines[0]).toMatchObject({ netCents: 9_900, taxCents: 0 });
    const lineOff = priceCartWithHolidays([line('b', 'dress', 10_500, 1, { discount: { kind: 'amount', cents: 500 } })], rates, null, onHoliday);
    expect(lineOff.priced.lines[0]).toMatchObject({ netCents: 10_000, taxCents: 850 });
    expect(lineOff.holidayByLine.size).toBe(0);
  });

  it('outside the holiday, or with no rates (a tax-exempt sale), it is plain priceCart', () => {
    const lines = [line('l-shirts', 'shirt', 6_000, 2)];
    expect(priceCartWithHolidays(lines, rates, null, { ...onHoliday, storeDay: '2027-08-09' })).toEqual({ priced: priceCart(lines, rates), holidayByLine: new Map() });
    expect(priceCartWithHolidays(lines, [], null, onHoliday).holidayByLine.size).toBe(0);
  });

  it('a holiday that takes off only some rates leaves the others', () => {
    const stateOnly = { ...OK2027, taxRateIds: ['state'] };
    const { priced } = priceCartWithHolidays([line('l', 'shirt', 6_000)], rates, null, { ...onHoliday, holidays: [stateOnly] });
    expect(priced.lines[0]!.taxBreakdown).toEqual([{ taxRateId: 'city', taxCents: 240 }]);
  });

  it('the API check says why a line does not qualify', () => {
    const ok = { categoryId: 'cat-clothing', netCents: 6_000, quantity: 1, taxCents: 0 };
    expect(holidayLineProblem(OK2027, ok, '2027-08-07')).toBeNull();
    expect(holidayLineProblem(OK2027, ok, '2027-08-09')).toContain('runs 2027-08-06 to 2027-08-08, not on 2027-08-09');
    expect(holidayLineProblem(OK2027, { ...ok, categoryId: 'cat-gifts' }, '2027-08-07')).toContain('category');
    expect(holidayLineProblem(OK2027, { ...ok, netCents: 10_000 }, '2027-08-07')).toContain('at least the limit');
    expect(holidayLineProblem(null, ok, '2027-08-07')).toContain('does not exist');
  });
});

describe('returns of holiday items', () => {
  it('refund the tax actually charged ($0), even after the holiday, and keep the holiday for the report', () => {
    const { priced, holidayByLine } = priceCartWithHolidays([line('l-shirts', 'shirt', 6_000, 2), line('l-candle', 'candle', 2_000)], rates, null, onHoliday);
    const sale = SaleRecordSchema.parse({
      id: '00000000-0000-4000-8000-000000000002',
      kind: 'sale',
      registerId: 'reg-1',
      receiptNumber: 'R1-000002',
      staffUserId: 'u1',
      completedAt: '2027-08-07T16:00:00.000Z',
      lines: priced.lines.map((l) => ({ ...l, sku: l.variantId, description: l.variantId, taxHolidayId: holidayByLine.get(l.lineId) ?? null })),
      taxes: priced.taxes,
      ...priced.totals,
      tenders: [{ id: 't', type: 'cash', amountCents: priced.totals.totalCents }],
      changeDueCents: 0,
    });
    const back = quoteReturnLines(sale, [{ originalLineId: 'l-shirts', quantity: 1 }, { originalLineId: 'l-candle', quantity: 1 }], new Map());
    const shirt = back.lines.find((l) => l.originalLineId === 'l-shirts')!;
    const candle = back.lines.find((l) => l.originalLineId === 'l-candle')!;
    expect(shirt).toMatchObject({ netCents: 6_000, taxCents: 0, taxHolidayId: 'h-2027' });
    expect(candle.taxCents).toBe(170);
    expect('taxHolidayId' in candle).toBe(false);
  });
});

describe('records and receipts', () => {
  it('a line may name its holiday (missing = none)', () => {
    const base = { lineId: 'l', variantId: 'v', sku: 'S', description: 'Shirt', quantity: 2, unitPriceCents: 6_000, taxClassId: 'general', grossCents: 12_000, lineDiscountCents: 0, cartDiscountCents: 0, netCents: 12_000, taxCents: 0, totalCents: 12_000 };
    expect(SaleLineSchema.parse({ ...base, taxHolidayId: 'h-2027' }).taxHolidayId).toBe('h-2027');
    expect(SaleLineSchema.parse(base).taxHolidayId).toBeUndefined();
  });

  it('the receipt says how many items were tax-free', () => {
    const lines = [line('l-shirts', 'shirt', 6_000, 2), line('l-candle', 'candle', 2_000)];
    const { priced, holidayByLine } = priceCartWithHolidays(lines, rates, null, onHoliday);
    const sale = SaleRecordSchema.parse({
      id: '00000000-0000-4000-8000-000000000001',
      kind: 'sale',
      registerId: 'reg-1',
      receiptNumber: 'R1-000001',
      staffUserId: 'u1',
      completedAt: '2027-08-07T16:00:00.000Z',
      lines: priced.lines.map((l) => ({ ...l, sku: l.variantId, description: l.variantId, taxHolidayId: holidayByLine.get(l.lineId) ?? null })),
      taxes: priced.taxes,
      ...priced.totals,
      tenders: [{ id: 't', type: 'cash', amountCents: priced.totals.totalCents }],
      changeDueCents: 0,
    });
    const text = receiptToText(buildReceipt(sale, { name: 'Store', addressLines: [] }, { template: DEFAULT_RECEIPT_TEMPLATE }), 42);
    expect(text).toContain('Tax-free (sales tax holiday): 2 items');
    expect(text).toMatch(/State 4\.5%\s+\$0\.90/);
  });
});
