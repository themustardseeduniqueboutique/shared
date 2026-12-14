import { describe, expect, it } from 'vitest';
import {
  COLOR_TOKENS,
  NEW_QUICK_KEY_GROUP_COLOR,
  QUICK_KEY_COLOR_HEX,
  QUICK_KEY_COLORS,
  QUICK_KEY_LIMITS,
  QuickKeyLayoutSchema,
  QuickKeysDocumentSchema,
  readQuickKeyLayout,
} from '../src/index.js';

const key = (id: string, variantId: string, extra: object = {}) => ({ id, variantId, ...extra });
const layout = (groups: object[]) => ({ groups });

describe('quick key layout (SELL-13)', () => {
  it('fills defaults: group colour pink, key label and colour from the item and the group', () => {
    const l = QuickKeyLayoutSchema.parse(layout([{ id: 'g1', name: ' Services ', keys: [key('k1', 'v-wrap', { label: '  ' }), key('k2', 'v-bag', { label: ' Bag ', color: 'teal' })] }]));
    expect(l).toEqual({
      groups: [{ id: 'g1', name: 'Services', color: 'pink', keys: [{ id: 'k1', variantId: 'v-wrap', label: null, color: null }, { id: 'k2', variantId: 'v-bag', label: 'Bag', color: 'teal' }] }],
    });
  });

  it("starts a new group in a colour that is not the store's pink (the pink budget: pink is Cash and Card)", () => {
    expect(NEW_QUICK_KEY_GROUP_COLOR).not.toBe('pink');
    expect(QUICK_KEY_COLOR_HEX[NEW_QUICK_KEY_GROUP_COLOR].toLowerCase()).not.toBe(COLOR_TOKENS.accent.toLowerCase());
  });

  it('refuses what would confuse the register: duplicate ids, names, items in a group, too many', () => {
    const bad = (groups: object[]) => QuickKeyLayoutSchema.safeParse(layout(groups)).success;
    expect(bad([{ id: 'g', name: 'A', keys: [] }, { id: 'g', name: 'B', keys: [] }])).toBe(false);
    expect(bad([{ id: 'g1', name: 'Gifts', keys: [] }, { id: 'g2', name: ' gifts', keys: [] }])).toBe(false);
    expect(bad([{ id: 'g1', name: 'A', keys: [key('k', 'v1')] }, { id: 'g2', name: 'B', keys: [key('k', 'v2')] }])).toBe(false);
    expect(bad([{ id: 'g1', name: 'A', keys: [key('k1', 'v1'), key('k2', 'v1')] }])).toBe(false);
    // The same item in two groups is fine.
    expect(bad([{ id: 'g1', name: 'A', keys: [key('k1', 'v1')] }, { id: 'g2', name: 'B', keys: [key('k2', 'v1')] }])).toBe(true);
    expect(bad([{ id: 'g1', name: 'A', keys: Array.from({ length: QUICK_KEY_LIMITS.keysPerGroup + 1 }, (_, i) => key(`k${i}`, `v${i}`)) }])).toBe(false);
    expect(bad(Array.from({ length: QUICK_KEY_LIMITS.groups + 1 }, (_, i) => ({ id: `g${i}`, name: `G${i}`, keys: [] })))).toBe(false);
    expect(bad([{ id: 'g1', name: '', keys: [] }])).toBe(false);
    expect(bad([{ id: 'g1', name: 'A', keys: [key('k1', 'v1', { color: 'neon' })] }])).toBe(false);
    expect(bad([{ id: 'g1', name: 'A', keys: [key('k1', 'v1', { label: 'x'.repeat(QUICK_KEY_LIMITS.label + 1) })] }])).toBe(false);
  });

  it('is what registers get in the catalog pull, with the time it was saved', () => {
    expect(QuickKeysDocumentSchema.safeParse({ layout: layout([]), updatedAt: '2026-11-30T07:00:00.000Z' }).success).toBe(true);
    expect(QuickKeysDocumentSchema.safeParse({ layout: layout([]) }).success).toBe(false);
  });

  it('a register reads a newer layout leniently: unknown colours fall back, unreadable keys are skipped', () => {
    const read = readQuickKeyLayout({
      groups: [
        { id: 'g1', name: 'Services', color: 'neon', icon: 'scissors', keys: [key('k1', 'v1', { color: 'chartreuse', label: 'Hem' }), { id: 'k2' }, key('k3', 'v3', { color: 'blue' }), key('k1', 'v9')] },
        { id: 'g1', name: 'Again', keys: [] },
        { name: 'No id' },
      ],
    });
    expect(read).toEqual({
      layout: { groups: [{ id: 'g1', name: 'Services', color: 'pink', keys: [{ id: 'k1', variantId: 'v1', label: 'Hem', color: null }, { id: 'k3', variantId: 'v3', label: null, color: 'blue' }] }] },
      skipped: 4,
    });
    expect(readQuickKeyLayout(null)).toBeNull();
    expect(readQuickKeyLayout({ groups: 'nope' })).toBeNull();
  });

  it('every colour has a hex value dark text can sit on', () => {
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    for (const c of QUICK_KEY_COLORS) expect((lum(QUICK_KEY_COLOR_HEX[c]) + 0.05) / 0.05, c).toBeGreaterThan(7);
  });
});
