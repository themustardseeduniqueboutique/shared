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
 * Object.hasOwn (BRAND_SPELLINGS: UN-867, pinned in sale-search.test.ts); the check below finds a new one. Made-up
 * words only (this repo is public).
 */
const SRC = join(__dirname, '..', 'src');

/**
 * Tables read by a key typed as any text whose keys are still the code's own: why each needs no ownTable. A new table
 * read by any text is a decision (ownTable, Object.hasOwn, or a line here), not a miss. None today.
 */
const KEYS_OF_ITS_OWN: Record<string, string> = {};

/** Names every object has: a plain object's look-up finds Object's own for these. */
const OBJECT_NAMES = ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty'] as const;

/* The check: module tables read by text that may be anything. */
interface Table { at: string; open: boolean }
const DECL = /^(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::\s*((?:[^=]|=>)+?))?\s*=\s*(?:\(\s*)?(?:Object\.freeze\(\s*)?\{/gm;
const OPEN_KEY = /Record<\s*string\s*,|\[\s*[\w$]+\s*:\s*string\s*\]/;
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
 * Each place a table made as a plain object (`const NAME... = {` at the top of a module) is read by a key that may be any
 * text: the table's key type is `string` (a `Record<string, …>` or `[k: string]`), or the key is cast (`as`), or it is
 * asked with `in` (which finds Object's own names too). Fine: a check with Object.hasOwn on the line or the three before,
 * or a table made with ownTable() (then it isn't a plain object). By the table (`file NAME`, where it is made), each place.
 */
function plainLookups(files: ReadonlyMap<string, string>, root: string): Map<string, string[]> {
  const tables = new Map<string, Map<string, Table>>();
  const code = new Map([...files].map(([f, src]) => [f, codeOnly(src)]));
  for (const [file, src] of code) {
    const own = new Map<string, Table>();
    for (const m of src.matchAll(DECL)) own.set(m[1]!, { at: `${relative(root, file).split(sep).join('/')} ${m[1]}`, open: OPEN_KEY.test(m[2] ?? '') });
    tables.set(file, own);
  }
  const found = new Map<string, string[]>();
  const add = (at: string, where: string) => found.set(at, [...(found.get(at) ?? []), where]);
  for (const [file, src] of code) {
    const inScope = new Map(tables.get(file));
    for (const m of src.matchAll(IMPORT)) {
      const base = resolve(dirname(file), m[2]!.replace(/\.js$/, ''));
      const from = [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')].find((p) => tables.has(p));
      for (const part of m[1]!.split(',')) {
        const [name, local] = part.replace(/^\s*type\s+/, '').split(/\s+as\s+/).map((x) => x.trim());
        const t = from && name ? tables.get(from)!.get(name) : undefined;
        if (t) inScope.set(local || name!, t);
      }
    }
    const lines = src.split('\n');
    const lineOf = (i: number) => src.slice(0, i).split('\n').length;
    for (const [name, t] of inScope) {
      const guarded = (n: number) => lines.slice(Math.max(0, n - 4), n).join(' ').replace(/\s/g, '').includes(`Object.hasOwn(${name},`);
      for (const m of src.matchAll(new RegExp(`(?<![\\w$.])${esc(name)}\\s*(?:\\?\\.)?\\[\\s*([^\\]]+?)\\s*\\]`, 'g'))) {
        const key = m[1]!;
        if (LITERAL.test(key) || !(t.open || /\sas\s/.test(key)) || guarded(lineOf(m.index))) continue;
        add(t.at, `${relative(root, file).split(sep).join('/')}:${lineOf(m.index)} ${name}[${key}]`);
      }
      for (const m of src.matchAll(new RegExp(`([\\w$.'"\\])]+)\\s+in\\s+${esc(name)}\\b`, 'g'))) {
        const before = src.slice(Math.max(0, m.index - 30), m.index);
        if (LITERAL.test(m[1]!) || /(?:const|let|var)\s*$/.test(before) || guarded(lineOf(m.index))) continue;
        add(t.at, `${relative(root, file).split(sep).join('/')}:${lineOf(m.index)} ${m[1]} in ${name}`);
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

  it('the check finds one: a plain table read by any text, a cast key and `in`, across files too (control)', () => {
    const root = join(SRC, 'made-up');
    const made = new Map([
      [join(root, 'words.ts'), "export const WORDS: Record<string, string> = { a: 'A' };\nconst CLOSED: Record<'a' | 'b', string> = { a: 'A', b: 'B' };\nexport const say = (k: string) => WORDS[k] ?? k;\nexport const closed = (k: string) => CLOSED[k as 'a'];\nexport const known = (k: string) => (k in CLOSED ? 1 : 0);\nexport const fine = (k: string) => (Object.hasOwn(WORDS, k) ? WORDS[k] : k);\nexport const kept = ownTable({ a: 'A' });\nconst WRAPPED: Record<string, number> = ({ a: 1 });\nexport const wrapped = (k: string) => WRAPPED[k];\n"],
      [join(root, 'reader.ts'), "import { WORDS } from './words.js';\nexport const label = (k: string) => WORDS[k];\nfor (const k in WORDS) console.log(k);\n"],
    ]);
    expect([...plainLookups(made, root)]).toEqual([
      ['words.ts WORDS', ['words.ts:3 WORDS[k]', 'reader.ts:2 WORDS[k]']],
      ['words.ts CLOSED', ["words.ts:4 CLOSED[k as 'a']", 'words.ts:5 k in CLOSED']],
      ['words.ts WRAPPED', ['words.ts:9 WRAPPED[k]']],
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
