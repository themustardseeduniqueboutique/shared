import { z } from 'zod';

/**
 * Quick keys (SELL-13): a grid of favourite items on the register's sell screen, mostly things
 * without a barcode (gift wrap, alterations, bags). A manager arranges them in the back office in
 * groups (tabs on the register), each with a colour; registers get the layout in the catalog pull
 * and show it offline. A key points at a variant: the register prices it from its own catalog, so
 * a price change never needs the layout saved again.
 */

export const QUICK_KEY_COLORS = ['pink', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'gray'] as const;
export type QuickKeyColor = (typeof QUICK_KEY_COLORS)[number];
/** A group's colour when the saved one is missing or unknown (a newer back office's colour). */
export const DEFAULT_QUICK_KEY_COLOR: QuickKeyColor = 'pink';
/**
 * A new group's colour: not the store's pink, which marks the one next step (Cash and Card), so new
 * tiles don't look like the pay buttons (the pink budget, owner D76). The manager can pick any colour.
 */
export const NEW_QUICK_KEY_GROUP_COLOR: QuickKeyColor = 'blue';

/** Tile colours. Tiles use black text: every one of these has at least 7:1 contrast with black (WCAG AAA). */
export const QUICK_KEY_COLOR_HEX: Record<QuickKeyColor, string> = {
  pink: '#fb5fab',
  orange: '#ffa94d',
  yellow: '#ffd43b',
  green: '#69db7c',
  teal: '#38d9a9',
  blue: '#74c0fc',
  purple: '#b197fc',
  gray: '#ced4da',
};

export const QUICK_KEY_COLOR_LABELS: Record<QuickKeyColor, string> = {
  pink: 'Pink',
  orange: 'Orange',
  yellow: 'Yellow',
  green: 'Green',
  teal: 'Teal',
  blue: 'Blue',
  purple: 'Purple',
  gray: 'Gray',
};

/** At most 8 groups of 24 keys: a 6 × 4 grid per tab fits a register screen with big tiles. */
export const QUICK_KEY_LIMITS = { groups: 8, keysPerGroup: 24, groupName: 24, label: 30 } as const;

const id = z.string().trim().min(1).max(64);
/** An empty label means "use the item's name". */
const label = z
  .string()
  .trim()
  .max(QUICK_KEY_LIMITS.label)
  .nullable()
  .default(null)
  .transform((v) => v || null);

export const QuickKeySchema = z.object({
  id,
  variantId: id,
  /** Shown on the tile instead of the item's name (e.g. "Gift wrap"); null = the item's name. */
  label,
  /** null = the group's colour. */
  color: z.enum(QUICK_KEY_COLORS).nullable().default(null),
});
export type QuickKey = z.infer<typeof QuickKeySchema>;

export const QuickKeyGroupSchema = z.object({
  id,
  name: z.string().trim().min(1).max(QUICK_KEY_LIMITS.groupName),
  color: z.enum(QUICK_KEY_COLORS).default(DEFAULT_QUICK_KEY_COLOR),
  keys: z.array(QuickKeySchema).max(QUICK_KEY_LIMITS.keysPerGroup),
});
export type QuickKeyGroup = z.infer<typeof QuickKeyGroupSchema>;

/** Problems that make a layout confusing at the register (checked wherever a layout is saved). */
export function quickKeyLayoutProblems(groups: readonly { id: string; name: string; keys: readonly { id: string; variantId: string }[] }[]): { path: (string | number)[]; message: string }[] {
  const out: { path: (string | number)[]; message: string }[] = [];
  const groupIds = new Set<string>();
  const names = new Set<string>();
  const keyIds = new Set<string>();
  groups.forEach((g, gi) => {
    if (groupIds.has(g.id)) out.push({ path: ['groups', gi, 'id'], message: 'two groups have the same id' });
    groupIds.add(g.id);
    const name = g.name.trim().toLowerCase();
    if (names.has(name)) out.push({ path: ['groups', gi, 'name'], message: `two groups are called "${g.name.trim()}"` });
    names.add(name);
    const variants = new Set<string>();
    g.keys.forEach((k, ki) => {
      if (keyIds.has(k.id)) out.push({ path: ['groups', gi, 'keys', ki, 'id'], message: 'two keys have the same id' });
      keyIds.add(k.id);
      if (variants.has(k.variantId)) out.push({ path: ['groups', gi, 'keys', ki, 'variantId'], message: `the same item is twice in "${g.name.trim()}"` });
      variants.add(k.variantId);
    });
  });
  return out;
}

export const QuickKeyLayoutSchema = z
  .object({ groups: z.array(QuickKeyGroupSchema).max(QUICK_KEY_LIMITS.groups) })
  .superRefine((layout, ctx) => {
    for (const p of quickKeyLayoutProblems(layout.groups)) ctx.addIssue({ code: 'custom', path: p.path, message: p.message });
  });
export type QuickKeyLayout = z.infer<typeof QuickKeyLayoutSchema>;

/** The layout as registers receive it in the catalog pull (`quickKeys`; null = none set up). */
export const QuickKeysDocumentSchema = z.object({
  layout: QuickKeyLayoutSchema,
  updatedAt: z.iso.datetime({ offset: true }),
});
export type QuickKeysDocument = z.infer<typeof QuickKeysDocumentSchema>;

const knownColor = (v: unknown): QuickKeyColor | null => ((QUICK_KEY_COLORS as readonly unknown[]).includes(v) ? (v as QuickKeyColor) : null);

/**
 * Reads a layout a register received, leniently: a newer back office may add colours or fields
 * this version doesn't know. Unknown colours fall back (a key to its group's, a group to pink),
 * keys and groups that can't be read are left out, and limits are applied. null = not a layout.
 */
export function readQuickKeyLayout(raw: unknown): { layout: QuickKeyLayout; skipped: number } | null {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { groups?: unknown }).groups)) return null;
  let skipped = 0;
  const groups: QuickKeyGroup[] = [];
  const keyIds = new Set<string>();
  for (const g of (raw as { groups: unknown[] }).groups) {
    const head = z.object({ id, name: z.string().trim().min(1), keys: z.array(z.unknown()).default([]) }).safeParse(g);
    if (!head.success || groups.length >= QUICK_KEY_LIMITS.groups || groups.some((x) => x.id === head.data.id)) {
      skipped++;
      continue;
    }
    const keys: QuickKey[] = [];
    const variants = new Set<string>();
    for (const k of head.data.keys) {
      const key = z.object({ id, variantId: id, label: z.unknown().optional() }).safeParse(k);
      if (!key.success || keys.length >= QUICK_KEY_LIMITS.keysPerGroup || keyIds.has(key.data.id) || variants.has(key.data.variantId)) {
        skipped++;
        continue;
      }
      const text = typeof key.data.label === 'string' ? key.data.label.trim().slice(0, QUICK_KEY_LIMITS.label) : '';
      keys.push({ id: key.data.id, variantId: key.data.variantId, label: text || null, color: knownColor((k as { color?: unknown }).color) });
      keyIds.add(key.data.id);
      variants.add(key.data.variantId);
    }
    groups.push({ id: head.data.id, name: head.data.name.slice(0, QUICK_KEY_LIMITS.groupName), color: knownColor((g as { color?: unknown }).color) ?? DEFAULT_QUICK_KEY_COLOR, keys });
  }
  return { layout: { groups }, skipped };
}
