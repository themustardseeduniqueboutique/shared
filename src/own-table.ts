/**
 * UN-871 (UN-865's sweep, in shared): a look-up table that answers for its own entries only. A plain object answers for
 * the names every object has too ("constructor", "toString", "valueOf", "__proto__"), so a key from outside (a record's
 * field, a person's words) named like one found Object's own function or object: a label read a function's text, or a
 * weight typed "12 constructor" was taken as a weight of no number. A table made here has none of them, so a key it
 * doesn't list finds nothing and the reader's own fallback says it. test/own-tables.test.ts finds a table read by any
 * text that isn't made here or checked with Object.hasOwn. Internal: src/index.ts doesn't export it (each app has its own).
 */
export function ownTable<T extends object>(entries: T): T {
  return Object.assign(Object.create(null) as T, entries);
}
