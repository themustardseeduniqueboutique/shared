import { describe, expect, it } from 'vitest';
import { CatalogChangesSchema, catalogSettings } from '../src/index.js';

// Store-wide settings in the catalog pull: registers keep the keys they know, ignore anything odd.
describe('catalog settings', () => {
  it('reads the return window; ignores unknown keys and bad values without failing the pull', () => {
    expect(catalogSettings({ returnWindowDays: 14 })).toEqual({ returnWindowDays: 14 });
    expect(catalogSettings({ returnWindowDays: 0, somethingNew: true })).toEqual({ returnWindowDays: 0 });
    expect(catalogSettings({ returnWindowDays: -1 })).toEqual({});
    expect(catalogSettings({ returnWindowDays: 12.5 })).toEqual({});
    expect(catalogSettings({ returnWindowDays: '30' })).toEqual({});
    expect(catalogSettings(undefined)).toEqual({});
    expect(catalogSettings(null)).toEqual({});
    const pull = CatalogChangesSchema.parse({ cursor: '5', products: [], variants: [], taxClasses: [], taxRates: [], staff: [], settings: { returnWindowDays: 'bad', other: 1 } });
    expect(catalogSettings(pull.settings)).toEqual({});
    expect(CatalogChangesSchema.parse({ cursor: '5', products: [], variants: [], taxClasses: [], taxRates: [], staff: [] }).settings).toBeUndefined();
  });
});
