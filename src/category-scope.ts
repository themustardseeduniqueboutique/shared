import { z } from 'zod';

/**
 * "Include the categories under it" (G-21, owner D66). A promotion, a sales tax holiday or a stock
 * count that names a category covers, when it is ticked, the items filed in any category under it
 * too, at any depth: "Clothing" also covers Dresses and Tops filed under it, and Maxi under Dresses.
 * Unticked, only items filed directly in a category it names. New ones start ticked in the back
 * office; ones made before G-21, and the rules Erply's import brings over, are unticked, so their
 * meaning doesn't change.
 *
 * Registers work it out offline from their own copy of the tree (each category's parent), which the
 * catalog pull sends when it changed to a register that asks for CATEGORY_TREE_FEATURE. A client that
 * doesn't ask (a register on an older build, the website) gets each ticked promotion and tax holiday
 * with the categories under it already listed, as they are at that pull.
 */

/** A category's parent (null or undefined: a top-level category, or one this copy doesn't know). */
export type CategoryParentOf = (categoryId: string) => string | null | undefined;

/** Child → parent pairs: the catalog pull's `categoryTree.parents`, or the api's rows. */
export type CategoryParents = Readonly<Record<string, string>> | ReadonlyMap<string, string | null>;

/** A walk up the tree stops after this many steps (deeper than the api allows), so a loop in bad data ends. */
const MAX_WALK = 32;

/** More categories than a store has (Erply's whole group tree fits many times over). */
export const MAX_TREE_CATEGORIES = 10_000;

/**
 * The categories above `categoryId`, its parent first, up to the top level. Empty for a top-level
 * category, an unknown one or none. A loop (bad data) ends the walk.
 */
export function categoryAncestors(categoryId: string | null | undefined, parentOf: CategoryParentOf): string[] {
  const out: string[] = [];
  if (!categoryId) return out;
  const seen = new Set([categoryId]);
  let cur = parentOf(categoryId);
  while (cur && !seen.has(cur) && out.length < MAX_WALK) {
    out.push(cur);
    seen.add(cur);
    cur = parentOf(cur);
  }
  return out;
}

/** `parentOf` for child → parent pairs. */
export function parentLookup(parents: CategoryParents): CategoryParentOf {
  if (parents instanceof Map) return (id) => parents.get(id) ?? null;
  const record = parents as Readonly<Record<string, string>>;
  return (id) => (Object.prototype.hasOwnProperty.call(record, id) ? record[id] : null);
}

/** What a rule looks at on an item: its category and the categories above it (see categoryAncestors). */
export interface CategorizedItem {
  categoryId?: string | null;
  /** The categories above the item's category; absent = not known (then only its own category counts). */
  categoryAncestorIds?: readonly string[] | null;
}

/**
 * Whether a rule naming the categories `named` covers an item: the item's own category is named, or,
 * with `includeSubcategories`, one of the categories above it is.
 */
export function categoryCovers(named: ReadonlySet<string> | readonly string[], includeSubcategories: boolean | null | undefined, item: CategorizedItem): boolean {
  if (!item.categoryId) return false;
  const has = named instanceof Set ? (id: string) => named.has(id) : (id: string) => (named as readonly string[]).includes(id);
  if (has(item.categoryId)) return true;
  return !!includeSubcategories && !!item.categoryAncestorIds?.some(has);
}

/**
 * The named categories and every category under them, at any depth (each once, the named ones
 * first). For a client that can't follow the tree itself, and for the api's own queries.
 */
export function withSubcategories(named: readonly string[], parents: CategoryParents): string[] {
  const children = new Map<string, string[]>();
  const pairs: Iterable<readonly [string, string | null]> = parents instanceof Map ? parents.entries() : Object.entries(parents as Record<string, string>);
  for (const [child, parent] of pairs) if (parent) children.set(parent, [...(children.get(parent) ?? []), child]);
  const out = new Set<string>();
  const queue = [...named];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!;
    if (out.has(id)) continue;
    out.add(id);
    queue.push(...(children.get(id) ?? []));
  }
  return [...out];
}

/** The catalog pull sends the tree to a client that lists this in `features` (see CatalogChanges.categoryTree). */
export const CATEGORY_TREE_FEATURE = 'category_tree';

/**
 * The category tree as registers keep it: each category that sits under another, with its parent
 * (top-level categories aren't listed). `tag` names this version of the tree: the register sends it
 * back on its next pull (`categoryTreeTag`), and the api leaves the tree out while it is unchanged.
 */
export const CategoryTreeSchema = z.object({
  tag: z.string().min(1).max(64),
  parents: z
    .record(z.string().min(1).max(64), z.string().min(1).max(64))
    .refine((p) => Object.keys(p).length <= MAX_TREE_CATEGORIES, 'too many categories'),
});
export type CategoryTree = z.infer<typeof CategoryTreeSchema>;

/**
 * The category tree in a catalog pull (CatalogChanges `categoryTree`), or null when there is none or
 * it can't be read. Read loosely like the pull's other newer parts, so a bad tree never stops the
 * catalog: the register keeps the copy it has.
 */
export function catalogCategoryTree(raw: unknown): CategoryTree | null {
  const r = CategoryTreeSchema.safeParse(raw);
  return r.success ? r.data : null;
}
