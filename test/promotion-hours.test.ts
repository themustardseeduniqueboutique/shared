import { describe, expect, it } from 'vitest';
import { PromotionInputSchema, PromotionSchema, applyPromotions, clearanceToday, hasPromotionHours, localDate, nextPromotionChange, promotionEndsAt, promotionRunsOn, promotionStartsAt, promotionStatus, promotionWhen, promotionsInPlay, storeMoment, type Promotion, type PromotionInput } from '../src/index.js';

const promo = (fields: Partial<PromotionInput>, id = 'p1'): Promotion => PromotionSchema.parse({ id, updatedAt: '2026-12-29T12:00:00.000Z', name: 'Evening sale', kind: 'percent_off', percentBasisPoints: 2000, appliesTo: 'everything', ...fields });
const at = (iso: string) => new Date(iso);

describe('BT-91: a promotion that starts and ends at an hour', () => {
  // Friday 5 PM to Sunday 9 PM, store time (UTC-6 in winter).
  const p = promo({ startDate: '2027-01-08', startTime: '17:00', endDate: '2027-01-10', endTime: '21:00' });

  it('runs from the first moment of its start to the last before its end', () => {
    expect(promotionStartsAt(p)!.toISOString()).toBe('2027-01-08T23:00:00.000Z');
    expect(promotionEndsAt(p)!.toISOString()).toBe('2027-01-11T03:00:00.000Z');
    expect(promotionStatus(p, at('2027-01-08T22:59:59.999Z'))).toBe('scheduled');
    expect(promotionStatus(p, at('2027-01-08T23:00:00.000Z'))).toBe('running');
    // The day between runs whole, its early morning too.
    expect(promotionStatus(p, at('2027-01-09T08:00:00.000Z'))).toBe('running');
    expect(promotionStatus(p, at('2027-01-11T02:59:59.999Z'))).toBe('running');
    expect(promotionStatus(p, at('2027-01-11T03:00:00.000Z'))).toBe('ended');
    expect(promotionStatus({ ...p, active: false }, at('2027-01-09T08:00:00.000Z'))).toBe('off');
  });

  it('a store day asks whether it runs at some time that day', () => {
    expect(['2027-01-07', '2027-01-08', '2027-01-10', '2027-01-11'].map((d) => promotionRunsOn(p, d))).toEqual([false, true, true, false]);
  });

  it('prices, clearance and the list in play go by the moment', () => {
    const line = { lineId: 'a', variantId: 'v', quantity: 1, unitPriceCents: 1000, eligible: true };
    const [before, during] = [at('2027-01-08T22:59:00Z'), at('2027-01-08T23:01:00Z')];
    expect(applyPromotions([line], [p], { today: before })).toEqual([]);
    expect(applyPromotions([line], [p], { today: during })).toMatchObject([{ discountCents: 200 }]);
    expect(promotionsInPlay([p], before)).toEqual([]);
    const clearance = promo({ kind: 'sale_price', percentBasisPoints: null, appliesTo: 'selected', salePrices: [{ variantId: 'v', priceCents: 500 }], finalSale: true, startDate: '2027-01-08', startTime: '17:00' });
    expect([before, during].map((today) => clearanceToday([clearance], { today })({ variantId: 'v', productId: 'x' }))).toEqual([false, true]);
  });

  it('without hours it runs as before: from the first midnight to the last', () => {
    const whole = promo({ startDate: '2027-01-08', endDate: '2027-01-10' });
    expect(hasPromotionHours(whole)).toBe(false);
    expect([promotionStartsAt(whole), promotionEndsAt(whole)].map((d) => d!.toISOString())).toEqual(['2027-01-08T06:00:00.000Z', '2027-01-11T06:00:00.000Z']);
    for (const t of ['2027-01-08T05:59:59Z', '2027-01-08T06:00:00Z', '2027-01-11T05:59:59Z', '2027-01-11T06:00:00Z']) expect(promotionRunsOn(whole, at(t))).toBe(promotionRunsOn(whole, localDate(at(t))));
    expect(promotionRunsOn(promo({}), at('2027-01-08T05:59:59Z'))).toBe(true);
  });

  it('only one of the two hours', () => {
    const evening = promo({ startDate: '2027-01-08', endDate: '2027-01-08', startTime: '17:00' });
    expect(promotionEndsAt(evening)!.toISOString()).toBe('2027-01-09T06:00:00.000Z');
    const morning = promo({ endDate: '2027-01-08', endTime: '12:00' });
    expect(promotionStartsAt(morning)).toBeNull();
    expect([promotionRunsOn(morning, at('2027-01-08T17:59:00Z')), promotionRunsOn(morning, at('2027-01-08T18:00:00Z'))]).toEqual([true, false]);
  });

  it('refuses hours that make no sense, in words', () => {
    const why = (f: Partial<PromotionInput>) => {
      const r = PromotionInputSchema.safeParse({ name: 'x', kind: 'percent_off', percentBasisPoints: 1000, appliesTo: 'everything', ...f });
      return r.success ? [] : r.error.issues.map((i) => i.message);
    };
    expect(why({ startTime: '17:00' })).toEqual(['a start time needs a first day']);
    expect(why({ endTime: '17:00' })).toEqual(['an end time needs a last day']);
    expect(why({ endDate: '2027-01-08', endTime: '00:00' })).toEqual(['leave the end time empty to run until midnight']);
    expect(why({ startDate: '2027-01-08', endDate: '2027-01-08', startTime: '17:00', endTime: '17:00' })).toEqual(['the end time is not after the start time']);
    expect(why({ startDate: '2027-01-08', endDate: '2027-01-09', startTime: '17:00', endTime: '09:00' })).toEqual([]);
    expect(why({ startDate: '2027-01-08', startTime: '24:00' })).toEqual(['must be a time like 17:00']);
    expect(why({ startDate: null, endDate: null, startTime: null, endTime: null })).toEqual([]);
  });

  it('a stored promotion from before hours reads as it was, with no new field', () => {
    expect(Object.keys(promo({ startDate: '2027-01-08' }))).not.toContain('startTime');
  });

  it('says when it changes next', () => {
    const whole = promo({ startDate: '2027-01-09' }, 'p2');
    const off = promo({ active: false, startDate: '2027-01-01', startTime: '10:00' }, 'p3');
    expect(nextPromotionChange([p, whole, off], at('2026-12-31T00:00:00Z'))!.toISOString()).toBe('2027-01-08T23:00:00.000Z');
    expect(nextPromotionChange([p, whole], at('2027-01-08T23:00:00Z'))!.toISOString()).toBe('2027-01-09T06:00:00.000Z');
    expect(nextPromotionChange([p, whole], at('2027-01-09T06:00:00Z'))!.toISOString()).toBe('2027-01-11T03:00:00.000Z');
    expect(nextPromotionChange([p, whole], at('2027-01-11T03:00:00Z'))).toBeNull();
  });

  it('says its end in words', () => {
    expect(promotionWhen(p)).toEqual({ starts: 'Jan 8, 2027, 5:00 PM', ends: 'Jan 10, 2027, 9:00 PM' });
    expect(promotionWhen(promo({ endDate: '2027-01-10' }))).toEqual({ starts: null, ends: 'Jan 10, 2027' });
  });
});

describe('the store clock when it changes', () => {
  it('ordinary days, summer and winter', () => {
    expect(storeMoment('2027-07-01', '17:00').toISOString()).toBe('2027-07-01T22:00:00.000Z');
    expect(storeMoment('2027-01-01', '00:00').toISOString()).toBe('2027-01-01T06:00:00.000Z');
  });
  it('March: 2:30 AM is skipped, so it is the moment they change', () => {
    expect(storeMoment('2027-03-14', '01:59').toISOString()).toBe('2027-03-14T07:59:00.000Z');
    expect(storeMoment('2027-03-14', '02:30').toISOString()).toBe('2027-03-14T08:00:00.000Z');
    expect(storeMoment('2027-03-14', '03:00').toISOString()).toBe('2027-03-14T08:00:00.000Z');
    expect(storeMoment('2027-03-14', '17:00').toISOString()).toBe('2027-03-14T22:00:00.000Z');
    expect(storeMoment('2027-03-13', '17:00').toISOString()).toBe('2027-03-13T23:00:00.000Z');
  });
  it('November: 1:30 AM comes twice, and the first counts; a sale never goes on, off and on again', () => {
    expect(storeMoment('2027-11-07', '01:30').toISOString()).toBe('2027-11-07T06:30:00.000Z');
    expect(storeMoment('2027-11-07', '02:00').toISOString()).toBe('2027-11-07T08:00:00.000Z');
    expect(storeMoment('2027-11-07', '17:00').toISOString()).toBe('2027-11-07T23:00:00.000Z');
    const p = promo({ startDate: '2027-11-07', startTime: '01:30' });
    const runs = [0, 20, 40, 60, 80, 100, 120].map((m) => promotionRunsOn(p, new Date(Date.UTC(2027, 10, 7, 6, m))));
    expect(runs).toEqual([false, false, true, true, true, true, true]);
  });
  it('shows the time asked for on every hour of five years, but the skipped ones', () => {
    const shown = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    const odd: string[] = [];
    for (let d = Date.UTC(2026, 0, 1); d < Date.UTC(2031, 0, 1); d += 86_400_000) {
      const day = new Date(d).toISOString().slice(0, 10);
      for (const h of ['00:00', '01:30', '02:30', '03:00', '12:00', '23:59']) if (shown.format(storeMoment(day, h)) !== `${day}, ${h}`) odd.push(`${day} ${h}`);
    }
    expect(odd).toEqual(['2026-03-08 02:30', '2027-03-14 02:30', '2028-03-12 02:30', '2029-03-11 02:30', '2030-03-10 02:30']);
  });
});
