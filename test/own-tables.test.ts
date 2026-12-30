import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { ownTable } from '../src/own-table.js';
import { parseDimensions, parseLength, parseWeight, tenderLabel } from '../src/index.js';

/**
 * UN-871 (UN-865's sweep, in shared; the same kind of bug as UN-613, UN-796, UN-865 and UN-867): a look-up on a plain
 * object by a key from outside answers for the names every object has, so a tender's type named "constructor" was
 * labelled with a function's text, and a weight, length or size typed with "constructor" as its unit was taken as a
 * measure of no number. The tables read by such keys are made with ownTable() (src/own-table.ts) or checked with
 * Object.hasOwn (BRAND_SPELLINGS: UN-867, pinned in sale-search.test.ts); the check below finds a new one, at the top of
 * a module or (UN-872) inside a function. Made-up words only (this repo is public).
 */
const SRC = join(__dirname, '..', 'src');

/**
 * Tables read by a key typed as any text whose keys are still the code's own: why each needs no ownTable. A new table
 * read by any text is a decision (ownTable, Object.hasOwn, or a line here), not a miss.
 */
const KEYS_OF_ITS_OWN: Record<string, string> = {
  'design-check.ts counts': "a source file's path from the app's own walk, ending in one of DESIGN_SOURCE_FILES' extensions: no name an object has does",
  'design-check.ts lowered': "a file with findings today (the app's own walk, as counts): a file only the baseline names is never written",
  'product-list.ts raw': "one of the query's own field lists (TEXT_FIELDS, ID_FIELDS, BOOL_FIELDS: keys of the filter's schema)",
};

/** Names every object has: a plain object's look-up finds Object's own for these. */
const OBJECT_NAMES = ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty'] as const;

/* The check: tables read by text that may be anything, at the top of a module or inside a function (UN-872). */
interface Table { at: string; open: boolean }
/** A table made as a plain object: at the top of a module, or (indented) inside a function (UN-872). */
const DECL = /^([ \t]*)(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::\s*((?:[^=]|=>)+?))?\s*=\s*(?:\(\s*)?(?:Object\.freeze\(\s*)?\{/gm;
const OPEN_KEY = /Record<\s*string\s*,|\[\s*[\w$]+\s*:\s*string\s*\]/;
/** UN-872: a name given to such a type, in one statement at the top of a module (`type Counts = Record<string, number>;`). */
const OPEN_TYPE = /^(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^=]*>)?\s*=\s*([^;]+)/gm;
/** UN-872 (QC Q605): what follows a look-up that writes it (`=`, `??=`, `+=`, `++` and the like; not `==` or `=>`). */
const WRITE_AFTER = /^\s*(?:\*\*|<<|>>>|>>|\?\?|\|\||&&|[-+*/%&|^])?=(?![=>])|^\s*(?:\+\+|--)/;
const IMPORT = /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"](\.[^'"]+)['"]/g;
const LITERAL = /^(?:(['"])[^'"]*\1|`[^`$]*`|\d+)$/;
const esc = (s: string) => s.replace(/[$]/g, '\\$');
/** The code of a source, its comments blanked (lines kept), so words in them aren't read as code. */
const codeOnly = (src: string) =>
  src
    .split('\n')
    .map((l) => (/^\s*(?:\*|\/\*|\/\/)/.test(l) ? '' : l.replace(/\/\*.*?\*\//g, '').replace(/(^|\s)\/\/.*$/, '')))
    .join('\n');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? sourceFiles(p) : /\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : [];
  });
}

/**
 * Each place a table made as a plain object (`const NAME... = {`) is read by a key that may be any text: the table's key
 * type is `string` (a `Record<string, …>` or `[k: string]`), or the key is cast (`as`), or it is asked with `in` (which
 * finds Object's own names too). Fine: a check with Object.hasOwn on the line or the three before, for a read only (UN-872,
 * QC Q605: a write by such a key needs a table that holds any name, as a plain object drops "__proto__"), or a table made
 * with ownTable() (then it isn't a plain object). A table made at the top of a module is looked for in its file and the files
 * that import it; UN-872 (QC Q603): one made inside a function, in its own block (its line, on to the first line not
 * blank indented less than it). UN-872: a table typed by a name given to such a type (`type`, in its file or imported)
 * is read so too. By the table (`file NAME`, where it is made), each place.
 */
function plainLookups(files: ReadonlyMap<string, string>, root: string): Map<string, string[]> {
  type Scoped = { name: string; t: Table; from: number; to: number };
  const tables = new Map<string, Map<string, Table>>();
  const inside = new Map<string, Scoped[]>();
  const code = new Map([...files].map(([f, src]) => [f, codeOnly(src)]));
  const named = (file: string) => relative(root, file).split(sep).join('/');
  /** What a file imports from another file here: each name, that file, and the name it has here. */
  const imports = (file: string, src: string) =>
    [...src.matchAll(IMPORT)].flatMap((m) => {
      const base = resolve(dirname(file), m[2]!.replace(/\.js$/, ''));
      const from = [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')].find((p) => code.has(p));
      return (from ? m[1]!.split(',') : []).flatMap((part) => {
        const [name, local] = part.replace(/^\s*type\s+/, '').split(/\s+as\s+/).map((x) => x.trim());
        return from && name ? [{ from, name, local: local || name }] : [];
      });
    });
  const openTypes = new Map([...code].map(([file, src]) => [file, new Set([...src.matchAll(OPEN_TYPE)].filter((m) => OPEN_KEY.test(m[2]!)).map((m) => m[1]!))]));
  for (const [file, src] of code) {
    const own = new Map<string, Table>();
    const local: Scoped[] = [];
    const lines = src.split('\n');
    const typeNames = [...openTypes.get(file)!, ...imports(file, src).flatMap((i) => (openTypes.get(i.from)!.has(i.name) ? [i.local] : []))];
    const isOpen = (type: string) => OPEN_KEY.test(type) || typeNames.some((n) => new RegExp(`(?<![\\w$])${esc(n)}(?![\\w$])`).test(type));
    for (const m of src.matchAll(DECL)) {
      const t = { at: `${named(file)} ${m[2]}`, open: isOpen(m[3] ?? '') };
      if (!m[1]) {
        own.set(m[2]!, t);
        continue;
      }
      const from = src.slice(0, m.index).split('\n').length;
      let to = from;
      while (to < lines.length && (!lines[to]!.trim() || /^[ \t]*/.exec(lines[to]!)![0].length >= m[1].length)) to++;
      local.push({ name: m[2]!, t, from, to });
    }
    tables.set(file, own);
    inside.set(file, local);
  }
  const found = new Map<string, string[]>();
  const add = (at: string, where: string) => found.set(at, [...new Set([...(found.get(at) ?? []), where])]);
  for (const [file, src] of code) {
    const inScope = new Map(tables.get(file));
    for (const i of imports(file, src)) {
      const t = tables.get(i.from)!.get(i.name);
      if (t) inScope.set(i.local, t);
    }
    const lines = src.split('\n');
    const lineOf = (i: number) => src.slice(0, i).split('\n').length;
    for (const { name, t, from, to } of [...[...inScope].map(([name, t]) => ({ name, t, from: 1, to: lines.length })), ...inside.get(file)!]) {
      const guarded = (n: number) => lines.slice(Math.max(0, n - 4), n).join(' ').replace(/\s/g, '').includes(`Object.hasOwn(${name},`);
      for (const m of src.matchAll(new RegExp(`(?<![\\w$.])${esc(name)}\\s*(?:\\?\\.)?\\[\\s*([^\\]]+?)\\s*\\]`, 'g'))) {
        const key = m[1]!;
        const n = lineOf(m.index);
        const end = m.index + m[0].length;
        const write = WRITE_AFTER.test(src.slice(end, end + 40)) || /(?:\+\+|--)\s*$/.test(src.slice(Math.max(0, m.index - 4), m.index));
        if (n < from || n > to || LITERAL.test(key) || !(t.open || /\sas\s/.test(key)) || (!write && guarded(n))) continue;
        add(t.at, `${named(file)}:${n} ${name}[${key}]`);
      }
      for (const m of src.matchAll(new RegExp(`([\\w$.'"\\])]+)\\s+in\\s+${esc(name)}\\b`, 'g'))) {
        const before = src.slice(Math.max(0, m.index - 30), m.index);
        const n = lineOf(m.index);
        if (n < from || n > to || LITERAL.test(m[1]!) || /(?:const|let|var)\s*$/.test(before) || guarded(n)) continue;
        add(t.at, `${named(file)}:${n} ${m[1]} in ${name}`);
      }
    }
  }
  return found;
}

describe('UN-871: a table read by outside text answers for its own entries only', () => {
  const files = new Map(sourceFiles(SRC).map((f) => [f, readFileSync(f, 'utf8')]));
  const found = plainLookups(files, SRC);

  it('every table in src read by a key that may be any text is made with ownTable or checked with Object.hasOwn', () => {
    const left = [...found].filter(([at]) => !Object.hasOwn(KEYS_OF_ITS_OWN, at)).flatMap(([, where]) => where);
    expect(left, 'make the table with ownTable() (src/own-table.ts), check the key with Object.hasOwn, or list it in KEYS_OF_ITS_OWN with why').toEqual([]);
  });

  it('each line of KEYS_OF_ITS_OWN is still a table read so (a table made with ownTable since, or gone, comes off the list)', () => {
    expect(Object.keys(KEYS_OF_ITS_OWN).filter((at) => !found.has(at))).toEqual([]);
  });

  it('the check finds one: a plain table read by any text, a cast key and `in`, across files too, and one made inside a function, in its own block only, one typed by a name for such a type, and a write Object.hasOwn does not excuse (control)', () => {
    const root = join(SRC, 'made-up');
    const made = new Map([
      [join(root, 'words.ts'), "export const WORDS: Record<string, string> = { a: 'A' };\nconst CLOSED: Record<'a' | 'b', string> = { a: 'A', b: 'B' };\nexport const say = (k: string) => WORDS[k] ?? k;\nexport const closed = (k: string) => CLOSED[k as 'a'];\nexport const known = (k: string) => (k in CLOSED ? 1 : 0);\nexport const fine = (k: string) => (Object.hasOwn(WORDS, k) ? WORDS[k] : k);\nexport const kept = ownTable({ a: 'A' });\nconst WRAPPED: Record<string, number> = ({ a: 1 });\nexport const wrapped = (k: string) => WRAPPED[k];\n"],
      [join(root, 'reader.ts'), "import { WORDS } from './words.js';\nexport const label = (k: string) => WORDS[k];\nfor (const k in WORDS) console.log(k);\n"],
      // UN-872 (QC Q603): a table made inside a function and read there; the same name read between the two functions (not
      // that table), and checked with Object.hasOwn in the second.
      [
        join(root, 'inside.ts'),
        "export function one(k: string) {\n  const LOCAL: Record<string, string> = { a: 'A' };\n  return k in LOCAL ? LOCAL[k] : k;\n}\nexport const between = (k: string) => LOCAL[k];\nexport function two(k: string) {\n  const LOCAL: Record<string, string> = { b: 'B' };\n  return Object.hasOwn(LOCAL, k) ? LOCAL[k] : k;\n}\n",
      ],
      // UN-872: tables typed by a name given to an open table type, in another file or this one; one given to a closed
      // type is not open.
      [join(root, 'types.ts'), "export type Counts = Record<string, number>;\nexport type Closed = Record<'a' | 'b', number>;\n"],
      [
        join(root, 'typed.ts'),
        "import { type Counts, type Closed as Shut } from './types';\ntype Lines = { [line: string]: number };\nconst C: Counts = {};\nconst D: Shut = { a: 1, b: 2 };\nconst L: Partial<Lines> = {};\nexport const c = (k: string) => C[k];\nexport const d = (k: 'a' | 'b') => D[k];\nexport const l = (k: string) => L[k];\n",
      ],
      // UN-872 (QC Q605): Object.hasOwn excuses the reads, not the writes (a plain object drops "__proto__").
      [
        join(root, 'writes.ts'),
        "const SEEN: Record<string, number> = {};\nexport const count = (k: string) => {\n  SEEN[k] = (Object.hasOwn(SEEN, k) ? SEEN[k]! : 0) + 1;\n  return Object.hasOwn(SEEN, k) ? SEEN[k] : 0;\n};\nexport const bump = (k: string) => {\n  if (Object.hasOwn(SEEN, k)) SEEN[k]++;\n};\nexport const same = (k: string) => Object.hasOwn(SEEN, k) && SEEN[k] === 1;\nexport const start = (k: string) => Object.hasOwn(SEEN, k) || (SEEN[k] ??= 0);\n",
      ],
    ]);
    expect([...plainLookups(made, root)]).toEqual([
      ['words.ts WORDS', ['words.ts:3 WORDS[k]', 'reader.ts:2 WORDS[k]']],
      ['words.ts CLOSED', ["words.ts:4 CLOSED[k as 'a']", 'words.ts:5 k in CLOSED']],
      ['words.ts WRAPPED', ['words.ts:9 WRAPPED[k]']],
      ['inside.ts LOCAL', ['inside.ts:3 LOCAL[k]', 'inside.ts:3 k in LOCAL']],
      ['typed.ts C', ['typed.ts:6 C[k]']],
      ['typed.ts L', ['typed.ts:8 L[k]']],
      ['writes.ts SEEN', ['writes.ts:3 SEEN[k]', 'writes.ts:7 SEEN[k]', 'writes.ts:10 SEEN[k]']],
    ]);
  });

  it('ownTable keeps the entries and answers for nothing else', () => {
    const t = ownTable({ cash: 'Cash', card: 'Card' });
    expect(Object.entries(t)).toEqual([['cash', 'Cash'], ['card', 'Card']]);
    for (const name of OBJECT_NAMES) expect((t as Record<string, unknown>)[name], name).toBeUndefined();
  });
});

describe('UN-871: each place', () => {
  it("a tender's label: a type named so is said as it came (TENDER_LABELS; it said a function's text or [object Object])", () => {
    expect(tenderLabel('gift_card')).toBe('Gift card');
    expect(tenderLabel('made_up_kind')).toBe('made up kind');
    for (const name of OBJECT_NAMES) expect(tenderLabel(name), name).toBe(name.replace(/_/g, ' '));
  });

  it('a weight, a length or a size whose unit is typed "constructor" is refused, not taken as a measure of no number (WEIGHT_WORDS, LENGTH_WORDS)', () => {
    // Units are read in small letters with no "_", so "constructor" is the one such name a person can type here.
    expect(parseWeight('12 oz').ok).toBe(true);
    expect(parseWeight('12 constructor')).toEqual({ ok: false, message: '"12 constructor" is not a weight. Type it like 12 oz, 1.5 lb or 1 lb 4 oz.' });
    expect(parseWeight('1 lb 4 Constructor').ok).toBe(false);
    expect(parseLength('10 in').ok).toBe(true);
    expect(parseLength('10 constructor')).toEqual({ ok: false, message: '"10 constructor" is not a length. Type it like 10, 10.5 in or 25 cm.' });
    expect(parseDimensions('10 x 8 x 4 cm').ok).toBe(true);
    expect(parseDimensions('10 x 8 x 4 constructor')).toEqual({ ok: false, message: '"4 constructor" is not a length. Type it like 10, 10.5 in or 25 cm.' });
    expect(parseDimensions('10 constructor x 8 x 4').ok).toBe(false);
  });
});
