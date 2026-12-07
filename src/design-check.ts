/**
 * The design check (plan U-01): finds colours and font sizes written into an app's source instead of
 * taken from the design tokens (`@boutique/shared/tokens.css`, src/design-tokens.ts), and uses of an
 * app's old CSS variable names (kept only as aliases of the tokens).
 *
 * The register and the back office each run it over their own `src` with a baseline of what was
 * there when the design system landed (`design-baseline.json`). The baseline may only shrink: a NEW
 * hard-coded colour or font size fails the app's tests, and so does a baseline left higher than the
 * code (lower it with `npm run design:check -- --update`).
 *
 * A line that must keep a literal (printed paper, an image mask) says why with a comment containing
 * `design-ok:`; the declaration on that line is then not counted. Plain string scanning, no browser.
 */

export type DesignFindingKind = 'colour' | 'font-size' | 'old-variable';

export interface DesignFinding {
  file: string;
  /** 1-based line of the value. */
  line: number;
  kind: DesignFindingKind;
  /** The value as written, e.g. `#333`, `font-size: .85rem`, `var(--muted)`. */
  text: string;
}

export interface DesignScanOptions {
  /** The app's old CSS variable names (without `--`): a `var(--name)` use is an `old-variable` finding. */
  oldVariables?: readonly string[];
}

/** Marks a line whose literal is deliberate; say why after it (`design-ok: printed on white paper`). */
export const DESIGN_OK_MARK = 'design-ok:';

/** Per file, per kind: how many findings the baseline allows. */
export type DesignBaseline = Record<string, Partial<Record<DesignFindingKind, number>>>;

const NAMED_COLOURS = new Set(
  (
    'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood ' +
    'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray ' +
    'darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen ' +
    'darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue ' +
    'firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew ' +
    'hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan ' +
    'lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray ' +
    'lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue ' +
    'mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred ' +
    'midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid ' +
    'palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple ' +
    'rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue ' +
    'slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white ' +
    'whitesmoke yellow yellowgreen'
  ).split(' '),
);

/** Properties whose value is (or contains) a colour. Custom properties count too: `--x: #fff` is a colour. */
const COLOUR_PROP = /^(?:color|background(?:-[a-z-]+)?|border(?:-[a-z-]+)?|outline(?:-color)?|fill|stroke|[a-z-]*shadow|accent-color|caret-color|column-rule(?:-color)?|text-decoration(?:-color)?|text-emphasis(?:-color)?|stop-color|flood-color|lighting-color|scrollbar-color|--[a-z0-9-]+)$/;
const HEX = /#[0-9a-fA-F]{3,8}(?![\w-])/g;
const COLOUR_FN = /(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/g;
const KEYWORD_SIZE = /^(?:inherit|initial|unset|revert|revert-layer)$/;
const TOKEN_SIZE = /^var\(--font-size-[a-z]+\)$/;
const LENGTH = /(?<![\w-])(?:\d*\.)?\d+(?:px|rem|em|pt|pc|%|vw|vh|vmin|vmax|dvh|svh|lvh|ch|ex|cap|ic|lh|rlh|q|mm|cm|in)(?![\w-])|(?<![\w-])(?:xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|smaller|larger)(?![\w-])/;

interface Raw {
  at: number;
  kind: DesignFindingKind;
  text: string;
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return starts;
}

function lineOf(starts: number[], at: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= at) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

/** Colours in one value of a colour property: hex, colour functions and (unless `named` is false) named colours. */
function colourHits(prop: string, value: string, at: number, out: Raw[], named = true): void {
  if (!COLOUR_PROP.test(prop)) return;
  for (const m of value.matchAll(HEX)) out.push({ at: at + m.index!, kind: 'colour', text: m[0] });
  for (const m of value.matchAll(COLOUR_FN)) {
    const close = value.indexOf(')', m.index!);
    out.push({ at: at + m.index!, kind: 'colour', text: value.slice(m.index!, close < 0 ? undefined : close + 1) });
  }
  if (!named) return;
  // Named colours: not inside var(...) or url(...) (a token name may contain "red" or "white").
  const masked = value.replace(/(?:var|url)\([^)]*\)/g, (s) => ' '.repeat(s.length));
  for (const m of masked.matchAll(/(?<![\w-])[a-zA-Z]+(?![\w-])/g)) {
    if (NAMED_COLOURS.has(m[0].toLowerCase())) out.push({ at: at + m.index!, kind: 'colour', text: m[0] });
  }
}

function sizeHits(prop: string, value: string, at: number, out: Raw[]): void {
  const v = value.replace(/\s*!important\s*$/i, '').trim();
  // Nothing before a template literal's `${...}`: the value is computed, and may well be a token.
  if (!v) return;
  if (prop === 'font-size') {
    if (!KEYWORD_SIZE.test(v) && !TOKEN_SIZE.test(v)) out.push({ at, kind: 'font-size', text: `font-size: ${v}` });
  } else if (prop === 'font') {
    if (KEYWORD_SIZE.test(v)) return;
    const masked = v.replace(/var\([^)]*\)/g, ' ');
    if (LENGTH.test(masked.split('/')[0]!)) out.push({ at, kind: 'font-size', text: `font: ${v}` });
  }
}

function oldVariableHits(text: string, at: number, names: ReadonlySet<string>, out: Raw[]): void {
  if (!names.size) return;
  for (const m of text.matchAll(/var\(\s*--([a-zA-Z0-9-]+)/g)) if (names.has(m[1]!)) out.push({ at: at + m.index!, kind: 'old-variable', text: `var(--${m[1]})` });
}

/** Declarations (`prop: value`) in a run of CSS text, with the offset of each value. */
function declarations(css: string): { prop: string; value: string; at: number }[] {
  const out: { prop: string; value: string; at: number }[] = [];
  // Each piece between ; { and } is at most one declaration (selectors end in "{", so they never have a value).
  const re = /[^;{}]+/g;
  for (const m of css.matchAll(re)) {
    const piece = m[0];
    const after = css[m.index! + piece.length];
    if (after === '{') continue;
    const colon = piece.indexOf(':');
    if (colon < 0) continue;
    const prop = piece.slice(0, colon).trim().toLowerCase();
    if (!/^(?:--)?[a-z][a-z0-9-]*$/.test(prop)) continue;
    const rawValue = piece.slice(colon + 1);
    const lead = rawValue.length - rawValue.trimStart().length;
    out.push({ prop, value: rawValue.trim(), at: m.index! + colon + 1 + lead });
  }
  return out;
}

/** Replaces each comment with spaces (newlines kept), so offsets still map to lines. */
function blankCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
}

function scanCssText(css: string, base: number, oldVars: ReadonlySet<string>, out: Raw[]): void {
  for (const d of declarations(css)) {
    colourHits(d.prop, d.value, base + d.at, out);
    sizeHits(d.prop, d.value, base + d.at, out);
  }
  oldVariableHits(css, base, oldVars, out);
}

type Region = { kind: 'code' | 'string' | 'comment'; start: number; end: number };

/**
 * Splits TypeScript/TSX source into code, string and comment runs: enough of a lexer for this check
 * (quotes, template literals with `${...}`, comments, regular-expression literals).
 */
function tsRegions(src: string): Region[] {
  const regions: Region[] = [];
  let i = 0;
  let codeStart = 0;
  const templateDepth: number[] = [];
  let braceDepth = 0;
  let lastSignificant = '';
  const pushCode = (end: number) => {
    if (end > codeStart) regions.push({ kind: 'code', start: codeStart, end });
  };
  const readTemplate = (from: number): number => {
    // From just after a backtick (or a closing "}" of `${`): to the closing backtick or the next "${".
    let j = from;
    while (j < src.length) {
      const c = src[j];
      if (c === '\\') j += 2;
      else if (c === '`') {
        regions.push({ kind: 'string', start: from, end: j });
        return j + 1;
      } else if (c === '$' && src[j + 1] === '{') {
        regions.push({ kind: 'string', start: from, end: j });
        templateDepth.push(braceDepth);
        braceDepth++;
        return j + 2;
      } else j++;
    }
    regions.push({ kind: 'string', start: from, end: src.length });
    return src.length;
  };
  while (i < src.length) {
    const c = src[i]!;
    const next = src[i + 1];
    if (c === '/' && next === '/') {
      pushCode(i);
      const end = src.indexOf('\n', i);
      const stop = end < 0 ? src.length : end;
      regions.push({ kind: 'comment', start: i, end: stop });
      i = codeStart = stop;
    } else if (c === '/' && next === '*') {
      pushCode(i);
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      regions.push({ kind: 'comment', start: i, end: stop });
      i = codeStart = stop;
    } else if (c === '/' && (lastSignificant === '' || /[(,=:[!&|?{};+\-*%~^]/.test(lastSignificant))) {
      // A regular expression literal (not after "<": that is a JSX closing tag).
      let j = i + 1;
      let inClass = false;
      while (j < src.length && src[j] !== '\n') {
        if (src[j] === '\\') j += 2;
        else {
          if (src[j] === '[') inClass = true;
          else if (src[j] === ']') inClass = false;
          else if (src[j] === '/' && !inClass) break;
          j++;
        }
      }
      i = j + 1;
      lastSignificant = '/';
    } else if (c === "'" || c === '"') {
      pushCode(i);
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      regions.push({ kind: 'string', start: i + 1, end: Math.min(j, src.length) });
      i = codeStart = j + 1;
      lastSignificant = c;
    } else if (c === '`') {
      pushCode(i);
      i = codeStart = readTemplate(i + 1);
      lastSignificant = '`';
    } else if (c === '}' && templateDepth.length && braceDepth - 1 === templateDepth[templateDepth.length - 1]) {
      pushCode(i);
      templateDepth.pop();
      braceDepth--;
      i = codeStart = readTemplate(i + 1);
      lastSignificant = '`';
    } else {
      if (c === '{') braceDepth++;
      else if (c === '}') braceDepth--;
      if (!/\s/.test(c)) lastSignificant = /[\w$)\].]/.test(c) ? 'a' : c;
      i++;
    }
  }
  pushCode(src.length);
  return regions;
}

const EXACT_COLOUR = /^\s*(?:#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\([^)]*\))\s*$/;
const STYLE_COLOUR_KEY = /\b(color|background|backgroundColor|borderColor|border|outline|outlineColor|fill|stroke|boxShadow|accentColor|caretColor)\s*:\s*$/;
const JSX_COLOUR_ATTR = /\b(?:fill|stroke|color|stopColor|floodColor)=\{?\s*$/;

function scanTsText(src: string, oldVars: ReadonlySet<string>, out: Raw[]): void {
  const regions = tsRegions(src);
  for (let r = 0; r < regions.length; r++) {
    const region = regions[r]!;
    if (region.kind === 'comment') continue;
    const text = src.slice(region.start, region.end);
    if (region.kind === 'string') {
      if (EXACT_COLOUR.test(text)) {
        out.push({ at: region.start + (text.length - text.trimStart().length), kind: 'colour', text: text.trim() });
        continue;
      }
      // Code just before the string: a style object's colour key, or a JSX colour attribute.
      const before = src.slice(Math.max(0, region.start - 40), region.start - 1);
      const key = STYLE_COLOUR_KEY.exec(before);
      // A style object's `color: 'pink'` may be data (a quick key's colour name): only hex and functions count there.
      if (key) colourHits('color', text, region.start, out, false);
      else if (JSX_COLOUR_ATTR.test(before)) colourHits('fill', text, region.start, out);
      if (/\bfontSize\s*:\s*$/.test(before) && !TOKEN_SIZE.test(text.trim())) out.push({ at: region.start, kind: 'font-size', text: `fontSize: '${text.trim()}'` });
      // CSS written in a string or a template literal (print pages, inline style attributes).
      if (text.includes(':')) {
        for (const d of declarations(blankCssComments(text))) {
          colourHits(d.prop, d.value, region.start + d.at, out);
          sizeHits(d.prop, d.value, region.start + d.at, out);
        }
      }
      oldVariableHits(text, region.start, oldVars, out);
    } else {
      // A number given as a font size (`fontSize: 14`).
      for (const m of text.matchAll(/\bfontSize\s*:\s*(\d[\d.]*)/g)) out.push({ at: region.start + m.index!, kind: 'font-size', text: `fontSize: ${m[1]}` });
    }
  }
}

/** Every hard-coded colour, font size and old variable in one source file (CSS, TS or TSX). */
export function scanDesignSource(file: string, source: string, options: DesignScanOptions = {}): DesignFinding[] {
  const oldVars = new Set(options.oldVariables ?? []);
  const raw: Raw[] = [];
  if (/\.css$/i.test(file)) scanCssText(blankCssComments(source), 0, oldVars, raw);
  else if (/\.(?:[cm]?[jt]sx?)$/i.test(file)) scanTsText(source, oldVars, raw);
  const starts = lineStarts(source);
  const lines = source.split('\n');
  const seen = new Set<string>();
  const findings: DesignFinding[] = [];
  for (const f of raw.sort((a, b) => a.at - b.at)) {
    const line = lineOf(starts, f.at);
    if (lines[line - 1]?.includes(DESIGN_OK_MARK)) continue;
    const key = `${f.at}|${f.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push({ file, line, kind: f.kind, text: f.text });
  }
  return findings;
}

/** Counts per file and kind, in the baseline's shape. */
export function countDesignFindings(findings: readonly DesignFinding[]): DesignBaseline {
  const counts: DesignBaseline = {};
  for (const f of findings) {
    const c = (counts[f.file] ??= {});
    c[f.kind] = (c[f.kind] ?? 0) + 1;
  }
  return counts;
}

export interface DesignComparison {
  /** Files with more of a kind than the baseline allows: the change added a hard-coded value. */
  over: { file: string; kind: DesignFindingKind; allowed: number; found: DesignFinding[] }[];
  /** Files with fewer than the baseline says: lower the baseline (`--update`) so they can't come back. */
  under: { file: string; kind: DesignFindingKind; allowed: number; count: number }[];
  /** The baseline lowered to today's counts (never raised). */
  lowered: DesignBaseline;
}

const KINDS: DesignFindingKind[] = ['colour', 'font-size', 'old-variable'];

/** Compares today's findings with the baseline. */
export function compareDesignBaseline(findings: readonly DesignFinding[], baseline: DesignBaseline): DesignComparison {
  const counts = countDesignFindings(findings);
  const over: DesignComparison['over'] = [];
  const under: DesignComparison['under'] = [];
  const lowered: DesignBaseline = {};
  const files = [...new Set([...Object.keys(counts), ...Object.keys(baseline)])].sort();
  for (const file of files) {
    for (const kind of KINDS) {
      const count = counts[file]?.[kind] ?? 0;
      const allowed = baseline[file]?.[kind] ?? 0;
      if (count > allowed) over.push({ file, kind, allowed, found: findings.filter((f) => f.file === file && f.kind === kind) });
      else if (count < allowed) under.push({ file, kind, allowed, count });
      const keep = Math.min(count, allowed);
      if (keep > 0) (lowered[file] ??= {})[kind] = keep;
    }
  }
  return { over, under, lowered };
}

const KIND_WORDS: Record<DesignFindingKind, [string, string]> = {
  colour: ['hard-coded colour', 'a colour token, e.g. var(--color-text-muted) (CSS) or COLOR_TOKENS (TypeScript)'],
  'font-size': ['hard-coded font size', 'a size token, e.g. var(--font-size-body)'],
  'old-variable': ['old variable name', 'the token it stands for, e.g. var(--color-text-muted) for var(--muted)'],
};

/** What to tell the person who ran the check (empty when it passes). */
export function describeDesignComparison(c: DesignComparison, update = 'npm run design:check -- --update'): string[] {
  const lines: string[] = [];
  for (const o of c.over) {
    const [what, use] = KIND_WORDS[o.kind];
    lines.push(`${o.file}: ${o.found.length} ${what}${o.found.length === 1 ? '' : 's'}, the baseline allows ${o.allowed}. Use ${use}; a literal that must stay gets a "${DESIGN_OK_MARK} <why>" comment on its line.`);
    for (const f of o.found) lines.push(`  line ${f.line}: ${f.text}`);
  }
  for (const u of c.under) {
    const [what] = KIND_WORDS[u.kind];
    lines.push(`${u.file}: ${u.count} ${what}${u.count === 1 ? '' : 's'}, fewer than the baseline's ${u.allowed}. Good: lower the baseline so they can't come back: ${update}`);
  }
  return lines;
}
