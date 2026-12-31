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
/**
 * A table made as a plain object: at the top of a module, or (indented) inside a function (UN-872); by `var` too, and
 * `= {} as TYPE` gives its type (UN-876).
 */
const DECL = /^([ \t]*)(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*((?:[^=]|=>)+?))?\s*=\s*(?:\(\s*)?(?:Object\.freeze\(\s*)?\{(?:\s*\}\s*as\s+([^;\n]+))?/gm;
/** UN-876 (QC Q606): a table made by a call: React's state (`const [NAME, set] = useState<TYPE>(`)... */
const STATE = /^([ \t]*)(?:const|let)\s+\[\s*([A-Za-z_$][\w$]*)\s*,[^\]\n]*\]\s*=\s*(?:React\.)?useState<(.+?)>\(/gm;
/** ...or `const NAME: TYPE = call(` (not ownTable, Object.create(null) or Object.freeze), or Object.fromEntries, keyed by any text whatever its type. */
const CALLED = /^([ \t]*)(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*((?:[^=]|=>)+?))?\s*=\s*(?!ownTable\b|Object\.(?:create\(\s*null|freeze\())(?:await\s+)?([A-Za-z_$][\w$.]*)\s*(?:<[^()\n]*>)?\(/gm;
/** A key type that takes any text: `Record<string, …>` (or string | number, or PropertyKey), `[k: string]`, `[k in string]`. */
const OPEN_KEY = /Record<\s*[\w\s|]*\b(?:string|PropertyKey)\b[\w\s|]*,|\[\s*[\w$]+\s*(?::|\s+in)\s*[\w\s|]*\b(?:string|PropertyKey)\b[\w\s|]*\]/;
/** UN-872: a name given to such a type, in one statement at the top of a module (`type Counts = Record<string, number>;`). */
const OPEN_TYPE = /^(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^=]*>)?\s*=\s*([^;]+)/gm;
/** UN-876 (QC Q606): an interface at the top of a module, with a string index on a line of its own, or that extends such a type. */
const OPEN_INTERFACE = /^(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)([^{\n]*)\{([^\n]*\}|[\s\S]*?\n\})/gm;
const INDEX_LINE = /^\s*\[\s*[\w$]+\s*:\s*[\w\s|]*\bstring\b[\w\s|]*\]\s*:/m;
/** UN-876: a property made as an empty plain object (`byType: {}`) in an object literal: its writes are looked for. */
const PROP = /(?:^|[{,])\s*([A-Za-z_$][\w$]*)\s*:\s*\{\s*\}(?:\s*as\s+[^,;}\n]+)?\s*(?=[,}\n])/gm;
/** UN-872 (QC Q605): what follows a look-up that writes it (`=`, `??=`, `+=`, `++` and the like; not `==` or `=>`). */
const WRITE_AFTER = /^\s*(?:\*\*|<<|>>>|>>|\?\?|\|\||&&|[-+*/%&|^])?=(?![=>])|^\s*(?:\+\+|--)/;
const IMPORT = /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"](\.[^'"]+)['"]/g;
const NS_IMPORT = /import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*['"](\.[^'"]+)['"]/g;
const LITERAL = /^(?:(['"])[^'"]*\1|`[^`$]*`|\d+)$/;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A key as a check may name it: without a cast or a `!` after it, and any spaces where it has some. */
const keyPattern = (key: string) =>
  key
    .replace(/\s+as\s+[\s\S]*$/, '')
    .replace(/!$/, '')
    .trim()
    .split(/\s+/)
    .map(esc)
    .join('\\s*');
/**
 * The code of a source, its comments blanked (lines kept), so words in them aren't read as code: a block comment, and
 * `//` to the end of the line when not in quotes. UN-876: a wrapped line of code starting with `*`, and " //" inside
 * quotes, stay code.
 */
const codeOnly = (src: string) => {
  let block = false;
  return src
    .split('\n')
    .map((line) => {
      let out = '';
      let quote = '';
      for (let i = 0; i < line.length; i++) {
        const c = line[i]!;
        // Not a slash a pattern escapes (`/\/*/`, `/\//`).
        const slash = c === '/' && line[i - 1] !== '\\';
        if (block) {
          if (c === '*' && line[i + 1] === '/') {
            block = false;
            i++;
          }
        } else if (quote) {
          out += c;
          if (c === '\\') out += line[++i] ?? '';
          else if (c === quote) quote = '';
        } else if (slash && line[i + 1] === '*') {
          block = true;
          i++;
        } else if (slash && line[i + 1] === '/') break;
        else {
          if (c === "'" || c === '"' || c === '`') quote = c;
          out += c;
        }
      }
      return out;
    })
    .join('\n');
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? sourceFiles(p) : /\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : [];
  });
}

/**
 * Each place a table made as a plain object is read by a key that may be any text: the table's key type takes any text
 * (OPEN_KEY, a name given to such a type, an alias of that name as it is or in Partial, Readonly or Required, or an
 * interface with a string index), or the key is cast (`as`), or it is asked with `in` (which finds Object's own names
 * too). A table is made with `{` (or `{} as TYPE`); UN-876 (QC Q606): or by a call when its type takes any text
 * (`useState<TYPE>(`, `const NAME: TYPE = call(`), or by Object.fromEntries whatever its type. It is read as `T[k]`,
 * `T![k]`, `(T as X)[k]`, `const { [k]: v } = T`,
 * or `ns.T[k]` through a namespace import. Fine: a check with Object.hasOwn of that table and key on the line or the
 * three before, for a read only (UN-872, QC Q605: a write by such a key needs a table that holds any name, as a plain
 * object drops "__proto__"), or a table made with ownTable() (then it isn't a plain object). UN-876: a write by any key
 * but a literal to a property made as an empty plain object (`byType: {}`) in the same file counts too, as `file
 * .NAME`. A table made at the top of a module is looked for in its file and the files that import it; UN-872 (QC
 * Q603): one made inside a function, in its own block (its line, on to the first line not blank indented less than it).
 * By the table (`file NAME`, where it is made), each place.
 *
 * Not looked for (UN-876): a table passed to a function and read through its parameter (the api's merge helpers);
 * reads of property tables, and their writes from another file; a table made otherwise (`= a ?? b`, a call with
 * no type, a default export, a re-export); a check with Object.hasOwn negated, taken as a check (as `if
 * (!Object.hasOwn(T, k)) return …;` is); open types from the shared package (no app types a table with one, and shared's
 * own check reads them); an alias built on an open type otherwise than by its name (`A & B`, say). Nor: a copy made
 * without a type (`const next = { ...cur }`); a class field typed open, or made `{}` and written by any key; a `let`
 * made with ownTable and later given a plain `{}`; a key typed by a name for string (`type K = string; Record<K, n>`);
 * an interface whose string index shares its line with another member.
 */
function plainLookups(files: ReadonlyMap<string, string>, root: string): Map<string, string[]> {
  type Scoped = { name: string; t: Table; from: number; to: number };
  const tables = new Map<string, Map<string, Table>>();
  const inside = new Map<string, Scoped[]>();
  const code = new Map([...files].map(([f, src]) => [f, codeOnly(src)]));
  const named = (file: string) => relative(root, file).split(sep).join('/');
  const fileOf = (file: string, path: string) => {
    const base = resolve(dirname(file), path.replace(/\.js$/, ''));
    return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')].find((p) => code.has(p));
  };
  /** What a file imports from another file here: each name, that file, and the name it has here. */
  const imports = (file: string, src: string) =>
    [...src.matchAll(IMPORT)].flatMap((m) => {
      const from = fileOf(file, m[2]!);
      return (from ? m[1]!.split(',') : []).flatMap((part) => {
        const [name, local] = part.replace(/^\s*type\s+/, '').split(/\s+as\s+/).map((x) => x.trim());
        return from && name ? [{ from, name, local: local || name }] : [];
      });
    });
  const mentions = (text: string, names: Iterable<string>) => [...names].some((n) => new RegExp(`(?<![\\w$])${esc(n)}(?![\\w$])`).test(text));
  // The open types of each file: its own, then (UN-876) an alias or interface built on one here or imported.
  const defs = new Map(
    [...code].map(([file, src]) => [
      file,
      [
        ...[...src.matchAll(OPEN_TYPE)].map((m) => ({ name: m[1]!, def: m[2]!, open: OPEN_KEY.test(m[2]!), alias: true })),
        ...[...src.matchAll(OPEN_INTERFACE)].map((m) => ({ name: m[1]!, def: m[2]!, open: OPEN_KEY.test(m[2]!) || INDEX_LINE.test(m[3]!), alias: false })),
      ],
    ]),
  );
  const openTypes = new Map([...defs].map(([file, ds]) => [file, new Set(ds.filter((d) => d.open).map((d) => d.name))]));
  const openHere = (file: string) => [...openTypes.get(file)!, ...imports(file, code.get(file)!).flatMap((i) => (openTypes.get(i.from)!.has(i.name) ? [i.local] : []))];
  for (let more = true; more; ) {
    more = false;
    for (const [file, ds] of defs) {
      const names = openHere(file);
      const builtOn = (d: { def: string; alias: boolean }) =>
        d.alias ? names.some((n) => new RegExp(`^\\s*(?:(?:Partial|Readonly|Required)\\s*<\\s*)*${esc(n)}\\s*(?:>\\s*)*$`).test(d.def)) : mentions(d.def, names);
      for (const d of ds) {
        if (openTypes.get(file)!.has(d.name) || !builtOn(d)) continue;
        openTypes.get(file)!.add(d.name);
        more = true;
      }
    }
  }
  for (const [file, src] of code) {
    const own = new Map<string, Table>();
    const local: Scoped[] = [];
    const lines = src.split('\n');
    const typeNames = openHere(file);
    const isOpen = (type: string) => OPEN_KEY.test(type) || mentions(type, typeNames);
    const made = [
      ...[...src.matchAll(DECL)].map((m) => ({ m, name: m[2]!, open: isOpen(m[3] ?? '') || isOpen(m[4] ?? '') })),
      ...[...src.matchAll(STATE)].filter((m) => isOpen(m[3]!)).map((m) => ({ m, name: m[2]!, open: true })),
      ...[...src.matchAll(CALLED)].filter((m) => m[4] === 'Object.fromEntries' || isOpen(m[3] ?? '')).map((m) => ({ m, name: m[2]!, open: true })),
    ];
    for (const { m, name, open } of made) {
      const t = { at: `${named(file)} ${name}`, open };
      if (!m[1]) {
        own.set(name, t);
        continue;
      }
      const from = src.slice(0, m.index).split('\n').length;
      let to = from;
      while (to < lines.length && (!lines[to]!.trim() || /^[ \t]*/.exec(lines[to]!)![0].length >= m[1].length)) to++;
      local.push({ name, t, from, to });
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
    for (const m of src.matchAll(NS_IMPORT)) {
      const from = fileOf(file, m[2]!);
      if (from) for (const [name, t] of tables.get(from)!) inScope.set(`${m[1]}.${name}`, t);
    }
    const lines = src.split('\n');
    const lineOf = (i: number) => src.slice(0, i).split('\n').length;
    const writes = (start: number, end: number) => WRITE_AFTER.test(src.slice(end, end + 40)) || /(?:\+\+|--)\s*$/.test(src.slice(Math.max(0, start - 4), start));
    for (const { name, t, from, to } of [...[...inScope].map(([name, t]) => ({ name, t, from: 1, to: lines.length })), ...inside.get(file)!]) {
      const guarded = (n: number, key: string) =>
        new RegExp(`Object\\.hasOwn\\(\\s*${esc(name)}\\s*,\\s*${keyPattern(key)}\\s*(?:as\\s[^)]*)?\\)`).test(lines.slice(Math.max(0, n - 4), n).join(' '));
      const reads = [
        new RegExp(`(?<![\\w$.])(?:\\(\\s*${esc(name)}\\s+as\\s+[^()]+\\)|${esc(name)}\\s*!?)\\s*(?:\\?\\.)?\\[\\s*([^\\]]+?)\\s*\\]`, 'g'),
        new RegExp(`\\{[^{}]*\\[\\s*([^\\]]+?)\\s*\\]\\s*:[^{}]*\\}\\s*=\\s*${esc(name)}(?![\\w$])`, 'g'),
      ];
      for (const [r, re] of reads.entries()) {
        for (const m of src.matchAll(re)) {
          const key = m[1]!;
          const n = lineOf(m.index);
          const write = r === 0 && writes(m.index, m.index + m[0].length);
          if (n < from || n > to || LITERAL.test(key) || !(t.open || /\sas\s/.test(key)) || (!write && guarded(n, key))) continue;
          add(t.at, `${named(file)}:${n} ${name}[${key}]`);
        }
      }
      for (const m of src.matchAll(new RegExp(`([\\w$.'"\\])]+)\\s+in\\s+${esc(name)}\\b`, 'g'))) {
        const before = src.slice(Math.max(0, m.index - 30), m.index);
        const n = lineOf(m.index);
        if (n < from || n > to || LITERAL.test(m[1]!) || /(?:const|let|var)\s*$/.test(before) || guarded(n, m[1]!)) continue;
        add(t.at, `${named(file)}:${n} ${m[1]} in ${name}`);
      }
    }
    for (const p of new Set([...src.matchAll(PROP)].map((m) => m[1]!))) {
      for (const m of src.matchAll(new RegExp(`\\.${esc(p)}\\s*(?:\\?\\.)?\\[\\s*([^\\]]+?)\\s*\\]`, 'g'))) {
        if (!LITERAL.test(m[1]!) && writes(m.index, m.index + m[0].length)) add(`${named(file)} .${p}`, `${named(file)}:${lineOf(m.index)} .${p}[${m[1]}]`);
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

  it('UN-876 (QC Q606 and the audit): it also finds tables made by a call, open types written otherwise, the other ways of reading, and writes to a property made {}', () => {
    const root = join(SRC, 'made-up');
    const made = new Map([
      // QC Q606: React's state and a typed call give a table (ownTable's does not), and Object.fromEntries whatever its type.
      [
        join(root, 'state.tsx'),
        "export function Pick(p: { k: string }) {\n  const [picked, setPicked] = useState<Record<string, string>>({});\n  const [shut, setShut] = useState<Record<'a' | 'b', string>>({ a: 'A', b: 'B' });\n  return [picked[p.k], shut[p.k as 'a'], setPicked, setShut];\n}\n",
      ],
      [
        join(root, 'called.ts'),
        "export function f(k: string) {\n  const loaded: Record<string, number> = load();\n  const own: Record<string, number> = ownTable({});\n  const pairs = Object.fromEntries([['a', 1]]);\n  return [loaded[k], own[k], pairs[k]];\n}\n",
      ],
      // The open types written otherwise (an alias of an alias, string | number, PropertyKey, `in`, an interface's
      // index, `{} as`), `var`, and the reads `T![k]`, `(T as X)[k]`, `{ [k]: v } = T`, on a wrapped line starting with
      // `*`, after " //" in quotes, and checked for another key. A check for the key itself still excuses a read.
      [
        join(root, 'shapes.ts'),
        "type Base = Record<string | number, string>;\ntype Again = Readonly<Base>;\ninterface Lines {\n  total: number;\n  [line: string]: number;\n}\ninterface More extends Base {}\nvar V: Record<PropertyKey, string> = {};\nconst A: Again = {};\nconst S = {} as Record<string, number>;\nconst M: { [k in string]: number } = {};\nconst I: Lines = { total: 0 };\nconst E: More = {};\nexport const read = (k: string) => [V[k], A![k], (S as Record<string, number>)[k], M[k], I[k], E[k]];\nexport const product = (k: string) =>\n  2\n  * S[k];\nexport const said = (k: string) => ' // ' + V[k];\nexport const pick = (k: string) => {\n  const { [k]: v } = A;\n  return v;\n};\nexport const other = (k: string, j: string) => (Object.hasOwn(M, j) ? M[k] : 0);\nexport const same = (k: string) => (Object.hasOwn(E, k) ? E[k] : '');\nexport const spaced = (k: string[]) => (Object.hasOwn(E, k.join(' ')) ? E[k.join(' ')] : '');\n",
      ],
      // A table read through a namespace import.
      [join(root, 'words.ts'), "export const WORDS: Record<string, string> = { a: 'A' };\n"],
      [join(root, 'ns.ts'), "import * as w from './words';\nexport const viaNs = (k: string) => w.WORDS[k];\n"],
      // A write by any key but a literal to a property made {} (`=`, `??=`), not a read of it.
      [
        join(root, 'counts.ts'),
        "export function count(kinds: string[]) {\n  const out = { total: 0, byKind: {} as Record<string, number>, seen: {} };\n  for (const k of kinds) {\n    out.byKind[k] = (out.byKind[k] ?? 0) + 1;\n    out.seen[k] ??= 1;\n    out.seen['x'] = 1;\n  }\n  return out.byKind[kinds[0]!];\n}\n",
      ],
    ]);
    // Not found: shut (made by a call, of a closed type), own (ownTable's), E's reads checked for their own key (one with
    // a space in it), the reads of out.byKind, and the write by a literal.
    expect([...plainLookups(made, root)]).toEqual([
      ['state.tsx picked', ['state.tsx:4 picked[p.k]']],
      ['called.ts loaded', ['called.ts:5 loaded[k]']],
      ['called.ts pairs', ['called.ts:5 pairs[k]']],
      ['shapes.ts V', ['shapes.ts:14 V[k]', 'shapes.ts:18 V[k]']],
      ['shapes.ts A', ['shapes.ts:14 A[k]', 'shapes.ts:20 A[k]']],
      ['shapes.ts S', ['shapes.ts:14 S[k]', 'shapes.ts:17 S[k]']],
      ['shapes.ts M', ['shapes.ts:14 M[k]', 'shapes.ts:23 M[k]']],
      ['shapes.ts I', ['shapes.ts:14 I[k]']],
      ['shapes.ts E', ['shapes.ts:14 E[k]']],
      ['words.ts WORDS', ['ns.ts:2 w.WORDS[k]']],
      ['counts.ts .byKind', ['counts.ts:4 .byKind[k]']],
      ['counts.ts .seen', ['counts.ts:5 .seen[k]']],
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
