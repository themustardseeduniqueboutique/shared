/**
 * The design check (plan U-01, widened after QC Q85): finds colours, font sizes and design tokens
 * written into an app's source instead of taken from the design tokens (`@boutique/shared/tokens.css`,
 * src/design-tokens.ts), and uses of an app's old CSS variable names (kept only as aliases of the
 * tokens).
 *
 * Files: CSS, SCSS, Sass and Less; TypeScript and JavaScript (.ts .tsx .js .jsx .mjs .cjs .mts .cts);
 * HTML and SVG. Case never matters (`RGB(`, `#FFF`, `White`, `FONT-SIZE: 12PX`).
 *  - colour: a hex colour or a colour function anywhere in a colour value, or a named colour there.
 *    Colour values: color, background, border, outline, fill, stroke, any shadow, filter,
 *    text-decoration, text-emphasis, caret, accent, column-rule, scrollbar, stop/flood/lighting colour
 *    (with or without -webkit-/-moz-: `-webkit-tap-highlight-color`, `-webkit-text-fill-color`) and
 *    every custom property. The same keys in a style object (`borderTop`, `textShadow`,
 *    `backgroundImage`, also either side of a ternary), `el.style.x = ...` and `setProperty(...)`;
 *    JSX, HTML and SVG colour attributes; canvas drawing (`fillStyle`, `strokeStyle`, `shadowColor`);
 *    and any string that is exactly a hex colour or a colour function. Masks are skipped (only their
 *    alpha counts).
 *  - font-size: `font-size` or `font` with a literal size, or with a font-size token that doesn't
 *    exist (`var(--font-size-tiny)`); a style object's `fontSize` (a number or a string, either side
 *    of a ternary) or `font`; canvas `ctx.font`.
 *  - token: a design token's name given a value of its own in an app (`--control-height: 30px`,
 *    `--font-size-tiny: 11px`). Tokens are defined only here, in shared.
 *  - old-variable: a use of one of the app's old variable names.
 *
 * The register and the back office each run it over their own source with a baseline of what was
 * there when the design system landed (`design-baseline.json`). The baseline may only shrink: a NEW
 * hard-coded value fails the app's tests, so does a baseline left higher than the code (lower it with
 * `npm run design:check -- --update`), and so does a baseline that allows more than the one on `main`
 * (`baselineGrowth`: a count raised by hand, a new file, a value moved to another file).
 *
 * A literal that must stay (printed paper, a label printer) gets a comment on the same line that names
 * the value and says why: `color: #000; /* design-ok: #000, label printers print only pure black *\/`.
 * Only the values the comment names are skipped, and only on a line of at most 200 characters (a long
 * or minified line could hide anything). Old variable names can't be excused. Plain string scanning,
 * no browser.
 */
import { FONT_SIZES, designTokenNames } from './design-tokens.js';

export type DesignFindingKind = 'colour' | 'font-size' | 'token' | 'old-variable';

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

/** Marks a literal that must stay. The comment names the value and says why (`design-ok: #000, printed on white paper`). */
export const DESIGN_OK_MARK = 'design-ok:';
/** A `design-ok:` comment counts only on a line at most this long. */
export const DESIGN_OK_MAX_LINE = 200;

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

/**
 * A property whose value is (or holds) a colour, after any vendor prefix: color, background, border,
 * outline, fill, stroke, shadow, filter, ... Custom properties and Sass/Less variables count too
 * (`--x: #fff`, `$brand: #fb5fab`).
 */
const COLOUR_PROP = /^(?:--|[$@])|(?:^|-)(?:color|background|border|outline|fill|stroke|shadow|filter|column-rule|text-decoration|text-emphasis|caret|accent|scrollbar)(?:-|$)/;
/** A mask's colours are only alpha (`#000` = opaque): not a colour choice. */
const MASK_PROP = /^mask(?:-|$)/;
const HEX = /#[0-9a-f]{3,8}(?![\w-])/gi;
const COLOUR_FN = /(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi;
const EXACT_COLOUR = /^\s*(?:#[0-9a-f]{3,8}|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\([^)]*\))\s*$/i;
const KEYWORD_SIZE = /^(?:inherit|initial|unset|revert|revert-layer)$/i;
const LENGTH = /(?<![\w-])(?:\d*\.)?\d+(?:px|rem|em|pt|pc|%|vw|vh|vmin|vmax|dvh|svh|lvh|ch|ex|cap|ic|lh|rlh|q|mm|cm|in)(?![\w-])|(?<![\w-])(?:xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|smaller|larger)(?![\w-])/i;
/** `var(...)`, with one level of nested brackets (`var(--x, calc(1px + 2px))`). */
const VAR = /var\((?:[^()]|\([^()]*\))*\)/gi;
const FONT_SIZE_NAMES = new Set<string>(Object.keys(FONT_SIZES.backoffice));
const TOKEN_NAMES = new Set(designTokenNames());
/** Names in the token families: one of these defined in an app is a token of its own. */
const TOKEN_FAMILY = /^(?:color|font-size|font-weight|font-family|line-height|space|radius|control-height|touch-target|focus-ring|shadow|duration|easing|z)(?:-|$)/;

interface Raw {
  at: number;
  kind: DesignFindingKind;
  text: string;
  /** What a `design-ok:` comment must name to excuse it (none: it can't be excused). */
  value?: string;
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

const blank = (s: string) => s.replace(/[^\n]/g, ' ');

/** The index of the bracket that closes the one at `open` (-1 if none). */
function closeOf(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

/** `borderTop` -> `border-top`, `WebkitTapHighlightColor` -> `-webkit-tap-highlight-color`. */
function cssName(key: string): string {
  if (key.startsWith('--') || key.includes('-')) return key.toLowerCase();
  return key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).replace(/^(webkit|moz|ms)-/, '-$1-');
}

const unprefixed = (prop: string) => prop.toLowerCase().replace(/^-(?:webkit|moz|ms|o)-/, '');

/** Colours in one value of a property: hex, colour functions and named colours. Returns how many. */
function colourHits(prop: string, value: string, at: number, out: Raw[]): number {
  const p = unprefixed(prop);
  if (MASK_PROP.test(p) || !COLOUR_PROP.test(p)) return 0;
  const before = out.length;
  // Text in quotes and url(...) is not a colour (`content: "#1"`, `fill: url(#shine)`).
  const v = value.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|url\([^)]*\)/gi, blank);
  for (const m of v.matchAll(HEX)) out.push({ at: at + m.index!, kind: 'colour', text: m[0], value: m[0] });
  for (const m of v.matchAll(COLOUR_FN)) {
    const close = closeOf(v, m.index! + m[0].length - 1);
    const text = value.slice(m.index!, close < 0 ? undefined : close + 1);
    out.push({ at: at + m.index!, kind: 'colour', text, value: text });
  }
  // Named colours, outside var(...) (a token name may contain "red" or "white") and not a Sass/Less
  // variable (`$white`, `@ink`).
  const masked = v.replace(VAR, blank);
  for (const m of masked.matchAll(/(?<![\w$@.#-])[a-z]+(?![\w-])/gi)) {
    if (NAMED_COLOURS.has(m[0].toLowerCase())) out.push({ at: at + m.index!, kind: 'colour', text: m[0], value: m[0] });
  }
  return out.length - before;
}

/** `var(--font-size-body)` (or the bare name `font-size-body`, as cssVar() takes it) for a token that exists. */
function isFontSizeToken(v: string): boolean {
  // `var` in any case; the custom property's name exactly (custom property names are case-sensitive).
  const m = /^(?:[vV][aA][rR]\(\s*--font-size-([a-z]+)\s*\)|font-size-([a-z]+))$/.exec(v.trim());
  return !!m && FONT_SIZE_NAMES.has((m[1] ?? m[2])!);
}

/** The first `var(--font-size-x)` in a value whose token doesn't exist. */
function unknownFontSizeToken(v: string): string | undefined {
  for (const m of v.matchAll(/var\(\s*--font-size-([a-zA-Z0-9-]+)\s*\)/gi)) if (!FONT_SIZE_NAMES.has(m[1]!)) return m[0];
  return undefined;
}

function sizeHits(prop: string, value: string, at: number, out: Raw[]): void {
  const p = prop.toLowerCase();
  const v = value.replace(/\s*!important\s*$/i, '').trim();
  // Nothing before a template literal's `${...}`: the value is computed, and may well be a token.
  if (!v) return;
  if (p === 'font-size') {
    if (KEYWORD_SIZE.test(v) || isFontSizeToken(v)) return;
    out.push({ at, kind: 'font-size', text: `font-size: ${v}`, value: LENGTH.exec(v)?.[0] ?? unknownFontSizeToken(v) ?? v });
  } else if (p === 'font') {
    if (KEYWORD_SIZE.test(v)) return;
    const literal = LENGTH.exec(v.replace(VAR, ' ').split('/')[0]!);
    const unknown = unknownFontSizeToken(v);
    if (literal || unknown) out.push({ at, kind: 'font-size', text: `font: ${v}`, value: literal?.[0] ?? unknown });
  }
}

/** A design token's name given a value of its own (`--control-height: 30px`): tokens come only from shared. */
function tokenHits(prop: string, value: string, at: number, out: Raw[]): void {
  if (!prop.startsWith('--')) return;
  const name = prop.slice(2);
  if (!TOKEN_NAMES.has(name) && !TOKEN_FAMILY.test(name)) return;
  // Only other tokens (and calc() over them) is an alias, not a value of its own.
  const rest = value
    .replace(/\s*!important\s*$/i, '')
    .replace(VAR, ' ')
    .replace(/\b(?:calc|min|max|clamp)\b/gi, ' ')
    .replace(/[\s()+*/,-]/g, '');
  if (rest) out.push({ at, kind: 'token', text: `${prop}: ${value.trim()}`, value: prop });
}

function oldVariableHits(text: string, at: number, names: ReadonlySet<string>, out: Raw[]): void {
  if (!names.size) return;
  for (const m of text.matchAll(/var\(\s*--([a-zA-Z0-9-]+)/gi)) if (names.has(m[1]!)) out.push({ at: at + m.index!, kind: 'old-variable', text: `var(--${m[1]})` });
}

/** One declaration's findings (CSS, a style attribute, CSS in a string). */
function declarationHits(prop: string, value: string, at: number, out: Raw[]): void {
  const colours = colourHits(prop, value, at, out);
  sizeHits(prop, value, at, out);
  if (!colours) tokenHits(prop, value, at, out);
}

/**
 * Declarations (`prop: value`) in a run of CSS text, with the offset of each value. `indented`: Sass's
 * indented syntax, where a line ends a declaration.
 */
function declarations(css: string, indented = false): { prop: string; value: string; at: number }[] {
  const out: { prop: string; value: string; at: number }[] = [];
  // Each piece between ; { and } is at most one declaration (selectors end in "{", so they never have a value).
  const re = indented ? /[^;{}\n]+/g : /[^;{}]+/g;
  for (const m of css.matchAll(re)) {
    const piece = m[0];
    const after = css[m.index! + piece.length];
    if (after === '{') continue;
    const colon = piece.indexOf(':');
    if (colon < 0) continue;
    const prop = piece.slice(0, colon).trim().toLowerCase();
    if (!/^(?:--|[$@]|-)?[a-z][a-z0-9-]*$/.test(prop)) continue;
    const rawValue = piece.slice(colon + 1);
    const lead = rawValue.length - rawValue.trimStart().length;
    out.push({ prop, value: rawValue.trim(), at: m.index! + colon + 1 + lead });
  }
  return out;
}

/** Replaces each comment with spaces (newlines kept), so offsets still map to lines. `lineComments`: also `// ...` (SCSS, Less, Sass). */
function blankCssComments(css: string, lineComments = false): string {
  const blocks = css.replace(/\/\*[\s\S]*?\*\//g, blank);
  // A `//` that starts a comment: at a line's start or after a space or ; { } (not the one in `url(https://...)`).
  return lineComments ? blocks.replace(/(^|[\s;{}])(\/\/[^\n]*)/g, (_, pre: string, c: string) => pre + blank(c)) : blocks;
}

function scanCssText(css: string, base: number, oldVars: ReadonlySet<string>, out: Raw[], indented = false): void {
  for (const d of declarations(css, indented)) declarationHits(d.prop, d.value, base + d.at, out);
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
    } else if (c === '/' && next !== '>' && (lastSignificant === '' || /[(,=:[!&|?{};+\-*%~^]/.test(lastSignificant))) {
      // A regular expression literal (not after "<": that is a JSX closing tag; not "/>", a JSX tag's end).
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
    } else if ((c === "'" || c === '"') && !/\w/.test(src[i - 1] ?? '')) {
      // (A quote right after a letter is JSX text, `Don't`: code never puts one there.)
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

/**
 * The style key a string (or number) is the value of, from the code before it: a style object's key
 * (`borderTop: '1px solid red'`, also behind a ternary: `color: on ? 'white' : 'black'`),
 * `el.style.color = ...`, `style.setProperty('color', ...)`, a JSX colour or size attribute, or canvas
 * drawing (`ctx.fillStyle = ...`, `ctx.font = ...`). As a CSS property name, or null.
 */
function styleKeyBefore(before: string): string | null {
  let m = /\.setProperty\(\s*(['"])(--?[\w-]+|[a-zA-Z-]+)\1\s*,\s*$/.exec(before);
  if (m) return m[2]!.toLowerCase();
  m = /\.(fillStyle|strokeStyle|shadowColor)\s*=[^,;{}]*$/.exec(before);
  if (m) return 'color';
  if (/\.font\s*=\s*$/.test(before)) return 'font';
  m = /\.style\.([A-Za-z]+)\s*=[^,;{}]*$/.exec(before);
  if (m) return cssName(m[1]!);
  m = /\b(fill|stroke|color|stopColor|floodColor|lightingColor|bgcolor|fontSize)=\{?[^,;{}=<>]*$/.exec(before);
  if (m) return m[1] === 'fontSize' ? 'font-size' : 'color';
  m = /(?:^|[\s{,(])['"]?([A-Za-z$_][\w$-]*)['"]?\s*:(?!:)[^,;{}]*$/.exec(before);
  return m ? cssName(m[1]!) : null;
}

function scanTsText(src: string, oldVars: ReadonlySet<string>, out: Raw[]): void {
  const regions = tsRegions(src);
  for (const region of regions) {
    if (region.kind === 'comment') continue;
    const text = src.slice(region.start, region.end);
    if (region.kind === 'string') {
      if (EXACT_COLOUR.test(text)) {
        const value = text.trim();
        out.push({ at: region.start + (text.length - text.trimStart().length), kind: 'colour', text: value, value });
        continue;
      }
      const key = styleKeyBefore(src.slice(Math.max(0, region.start - 160), region.start - 1));
      if (key) {
        if (key === 'font-size') {
          const v = text.trim();
          if (v && !KEYWORD_SIZE.test(v) && !isFontSizeToken(v) && /\d|small|medium|large/i.test(v)) out.push({ at: region.start, kind: 'font-size', text: `fontSize: '${v}'`, value: LENGTH.exec(v)?.[0] ?? v });
        } else if (key === 'font') sizeHits('font', text, region.start, out);
        else declarationHits(key, text, region.start, out);
      }
      // CSS written in a string or a template literal (print pages, inline style attributes).
      if (text.includes(':')) for (const d of declarations(blankCssComments(text))) declarationHits(d.prop, d.value, region.start + d.at, out);
      oldVariableHits(text, region.start, oldVars, out);
    } else {
      // A number given as a font size: `fontSize: 14`, `fontSize={14}`, `fontSize: big ? 20 : 14`.
      for (const m of text.matchAll(/(?<![\w$.])(?:\d+(?:\.\d+)?|\.\d+)(?![\w$])/g)) {
        const at = region.start + m.index!;
        const fs = /\bfontSize\s*[:=]\s*\{?([^,;{}]*)$/.exec(src.slice(Math.max(0, at - 160), at));
        if (fs) out.push({ at, kind: 'font-size', text: `fontSize: ${(fs[1]! + m[0]).trim()}`, value: m[0] });
      }
    }
  }
}

/** HTML and SVG: <style> blocks, style="..." attributes, inline <script>s, colour attributes, and any attribute that is exactly a colour. */
function scanHtmlText(src: string, oldVars: ReadonlySet<string>, out: Raw[]): void {
  const text = src.replace(/<!--[\s\S]*?-->/g, blank);
  const covered: [number, number][] = [];
  for (const m of text.matchAll(/(<style\b[^>]*>)([\s\S]*?)<\/style\s*>/gi)) {
    const start = m.index! + m[1]!.length;
    scanCssText(blankCssComments(m[2]!), start, oldVars, out);
    covered.push([start, start + m[2]!.length]);
  }
  for (const m of text.matchAll(/(<script\b([^>]*)>)([\s\S]*?)<\/script\s*>/gi)) {
    const start = m.index! + m[1]!.length;
    covered.push([start, start + m[3]!.length]);
    if (/\bsrc\s*=/i.test(m[2]!)) continue;
    const raw: Raw[] = [];
    scanTsText(m[3]!, oldVars, raw);
    for (const r of raw) out.push({ ...r, at: r.at + start });
  }
  const inside = (at: number) => covered.some(([a, b]) => at >= a && at < b);
  for (const m of text.matchAll(/<([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g)) {
    if (inside(m.index!)) continue;
    const attrsAt = m.index! + 1 + m[1]!.length;
    for (const a of m[2]!.matchAll(/([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const name = a[1]!.toLowerCase();
      const value = a[2] ?? a[3] ?? '';
      const at = attrsAt + a.index! + a[0].length - value.length - 1;
      if (name === 'style') scanCssText(value, at, oldVars, out);
      else if (name === 'font-size') sizeHits('font-size', value, at, out);
      else if (/^(?:fill|stroke|color|bgcolor|stop-color|flood-color|lighting-color)$/.test(name)) colourHits('color', value, at, out);
      else if (EXACT_COLOUR.test(value)) out.push({ at, kind: 'colour', text: value.trim(), value: value.trim() });
    }
  }
}

/**
 * Whether a `design-ok:` comment on this line names the value (whole: `#000` doesn't name `#0000ff`),
 * on a line short enough to see what it excuses.
 */
function excused(line: string, value: string | undefined): boolean {
  const at = line.indexOf(DESIGN_OK_MARK);
  if (at < 0 || value === undefined || line.length > DESIGN_OK_MAX_LINE) return false;
  // Spacing doesn't matter: `rgba(0,0,0,.5)` names `rgba(0, 0, 0, .5)`.
  const tidy = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').replace(/\s*,\s*/g, ',').replace(/\(\s*/g, '(').replace(/\s*\)/g, ')').trim();
  const v = tidy(value);
  const named = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\w#.-])${named}${/[\w-]$/.test(v) ? '(?![\\w-])' : ''}`).test(tidy(line.slice(at + DESIGN_OK_MARK.length)));
}

/** Every hard-coded colour, font size, token value and old variable in one source file. */
export function scanDesignSource(file: string, source: string, options: DesignScanOptions = {}): DesignFinding[] {
  const oldVars = new Set(options.oldVariables ?? []);
  const raw: Raw[] = [];
  if (/\.css$/i.test(file)) scanCssText(blankCssComments(source), 0, oldVars, raw);
  else if (/\.(?:scss|less)$/i.test(file)) scanCssText(blankCssComments(source, true), 0, oldVars, raw);
  else if (/\.sass$/i.test(file)) scanCssText(blankCssComments(source, true), 0, oldVars, raw, true);
  else if (/\.(?:[cm]?[jt]sx?)$/i.test(file)) scanTsText(source, oldVars, raw);
  else if (/\.(?:html?|svg)$/i.test(file)) scanHtmlText(source, oldVars, raw);
  const starts = lineStarts(source);
  const lines = source.split('\n');
  const seen = new Set<string>();
  const findings: DesignFinding[] = [];
  for (const f of raw.sort((a, b) => a.at - b.at)) {
    const line = lineOf(starts, f.at);
    if (excused(lines[line - 1] ?? '', f.value)) continue;
    const key = `${f.at}|${f.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push({ file, line, kind: f.kind, text: f.text });
  }
  return findings;
}

/** The file types scanDesignSource reads (for an app's file walk). */
export const DESIGN_SOURCE_FILES = /\.(?:css|scss|sass|less|[cm]?[jt]sx?|html?|svg)$/i;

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

const KINDS: DesignFindingKind[] = ['colour', 'font-size', 'token', 'old-variable'];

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

export interface DesignBaselineGrowth {
  file: string;
  kind: DesignFindingKind | string;
  /** What the committed baseline (on main) allows. */
  was: number;
  /** What this baseline allows. */
  now: number;
}

/**
 * Where a baseline allows more than the committed one (the baseline on `main`): a count raised by
 * hand, a new file, a value moved to another file. The baseline may only go down, so any of these
 * fails the app's tests. Unknown kinds are compared too.
 */
export function baselineGrowth(current: DesignBaseline, committed: DesignBaseline): DesignBaselineGrowth[] {
  const growth: DesignBaselineGrowth[] = [];
  for (const file of Object.keys(current).sort()) {
    const counts = (current[file] ?? {}) as Record<string, number | undefined>;
    for (const kind of Object.keys(counts).sort()) {
      const now = Number(counts[kind] ?? 0);
      const was = Number(((committed[file] ?? {}) as Record<string, number | undefined>)[kind] ?? 0);
      if (!(now <= was)) growth.push({ file, kind, was, now });
    }
  }
  return growth;
}

/** What to tell the person whose baseline grew (empty when it didn't). */
export function describeBaselineGrowth(growth: readonly DesignBaselineGrowth[], ref = 'origin/main'): string[] {
  return growth.map(
    (g) =>
      `design-baseline.json allows ${g.now} ${g.kind} in ${g.file}, more than the ${g.was} on ${ref}. The baseline may only go down: take the value${g.now - g.was === 1 ? '' : 's'} from the tokens instead (or a "${DESIGN_OK_MARK} <the value> <why>" comment for one that must stay).`,
  );
}

const KIND_WORDS: Record<DesignFindingKind, [string, string]> = {
  colour: ['hard-coded colour', 'a colour token, e.g. var(--color-text-muted) (CSS) or COLOR_TOKENS (TypeScript)'],
  'font-size': ['hard-coded font size', 'a size token that exists, e.g. var(--font-size-body)'],
  token: ['design token given its own value', 'the token as shared defines it (a new token is added in shared src/design-tokens.ts, not in an app)'],
  'old-variable': ['old variable name', 'the token it stands for, e.g. var(--color-text-muted) for var(--muted)'],
};

/** What to tell the person who ran the check (empty when it passes). */
export function describeDesignComparison(c: DesignComparison, update = 'npm run design:check -- --update'): string[] {
  const lines: string[] = [];
  for (const o of c.over) {
    const [what, use] = KIND_WORDS[o.kind];
    lines.push(`${o.file}: ${o.found.length} ${what}${o.found.length === 1 ? '' : 's'}, the baseline allows ${o.allowed}. Use ${use}; a literal that must stay gets a "${DESIGN_OK_MARK} <the value> <why>" comment on its line.`);
    for (const f of o.found) lines.push(`  line ${f.line}: ${f.text}`);
  }
  for (const u of c.under) {
    const [what] = KIND_WORDS[u.kind];
    lines.push(`${u.file}: ${u.count} ${what}${u.count === 1 ? '' : 's'}, fewer than the baseline's ${u.allowed}. Good: lower the baseline so they can't come back: ${update}`);
  }
  return lines;
}
