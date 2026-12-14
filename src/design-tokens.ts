/**
 * The design system's tokens (plan U-01, contract K4): the ONE place the register and the back
 * office (and the emails and pages built from them) take colours, type sizes, spacing, corner radii,
 * control sizes, the focus ring and motion from. Owner, 2026-12-07: "Entire system NEEDS to be very
 * modern and very easy to read, understand and use." Black background, white text, pink accent
 * #FB5FAB, big touch-friendly buttons.
 *
 * How the apps use them:
 * - CSS: `import '@boutique/shared/tokens.css'` (built from `designTokensCss()` into
 *   `dist/tokens.css`), then only `var(--color-…)`, `var(--font-size-…)`, `var(--space-…)` and the other
 *   names below. The register sets `<html data-app="register">`, which switches in its bigger type
 *   scale and controls; everything else follows the back office scale.
 * - TypeScript (emails, the Electron window, a canvas): read the same values from these constants.
 *
 * Rules every value here keeps (tested in shared `test/design-tokens.test.ts`):
 * - every text colour pair reaches WCAG AA (4.5:1) on every surface it is used on; borders of
 *   controls and the focus ring reach 3:1 (WCAG 1.4.11);
 * - no text size below the app's minimum (U-02: 16 px back office, 18 px register), and the sale
 *   total / amount to pay is at least 32 px.
 *
 * U-11 (owner D97, 2026-12-14): direction A, "Calm and clear" (pos docs/design/u11-plan.md). Soft
 * dark-grey cards lit from the top, rounder corners, page titles heavier, the amount due bigger, an
 * outline icon beside every label. Colours and corners changed in place; the bigger sizes came in under
 * new names (`--font-size-page`, `--font-size-due`) that each screen takes when it is redone, so an app
 * that moves its shared pin first doesn't shift.
 *
 * This file is public (shared is a public repo): no store data, nothing secret.
 */

/** Colours, by what they are for (never by hue). Hex, so emails and native code can use them too. */
export const COLOR_TOKENS = {
  /** The page behind everything. */
  bg: '#000000',
  /** Cards, the top bar, the sidebar, dialogs. A soft dark grey (U-11 direction A). */
  surface: '#131316',
  /** The top of a card, where its fill starts (`--surface-card` fades from it to `surface`). */
  'surface-lift': '#18181c',
  /** Something on a card: text boxes, inner panels, a row being pointed at. */
  'surface-raised': '#1c1c20',
  /** Ordinary (not main) buttons, pressed and hovered things. */
  'surface-strong': '#27272c',
  /** Lines that only separate (table rows, card edges). Decoration: never the only edge of a control. */
  border: '#2c2c31',
  /** The edge of a control (text box, button, checkbox): at least 3:1 on every surface. */
  'border-strong': '#75757d',
  /** All ordinary text. */
  text: '#ffffff',
  /** Secondary text: hints, labels, "when". Still AA on every surface. */
  'text-muted': '#a8a8b0',
  /**
   * The store's pink, the pink budget (owner D76): the one next step (one filled pink button per
   * screen area; Cash and Card are the one pair), what is selected, links in text, the focus ring.
   * Not second buttons, figures, savings (green), names or headings.
   */
  accent: '#fb5fab',
  /** The pink under a pointer or finger. */
  'accent-hover': '#fd80be',
  /** Text and icons on pink. Black on pink reads far better than white on pink. */
  'on-accent': '#000000',
  /** A pink-tinted surface: notices, the selected row. */
  'accent-soft': '#2a1320',
  /** Done, saved, in balance (one green). */
  success: '#7ee2a0',
  'on-success': '#000000',
  'success-soft': '#10261a',
  /** Something went wrong, money short, "can't be undone" (one red). */
  danger: '#ff7a7a',
  'on-danger': '#000000',
  'danger-soft': '#2c1313',
  /** Needs a look (amber): warnings, "over", training mode. */
  warning: '#ffd166',
  'on-warning': '#000000',
  'warning-soft': '#2b2410',
  /**
   * Paper on screen (receipts, labels, slips) and the ink printed on it. The ink is pure black: a
   * printer prints any grey as a pattern of dots, which blurs small text.
   */
  paper: '#ffffff',
  ink: '#000000',
  /** The counter a receipt preview lies on. */
  'paper-backdrop': '#e9e6e1',
} as const;
export type ColorToken = keyof typeof COLOR_TOKENS;

/** Not colours of their own: see-through layers over the page (behind a dialog, shadows). */
export const OVERLAY_TOKENS = {
  scrim: 'rgba(0, 0, 0, 0.7)',
  'shadow-raised': '0 2px 8px rgba(0, 0, 0, 0.5)',
  'shadow-overlay': '0 12px 40px rgba(0, 0, 0, 0.7)',
  /** A card lifted off the page: a faint light top edge and a soft shadow (U-11 direction A). */
  'shadow-card': '0 1px 0 rgba(255, 255, 255, 0.05) inset, 0 12px 32px rgba(0, 0, 0, 0.5)',
} as const;

/**
 * Fills that are more than one colour, as CSS (`--surface-card`): a card's fill, lit from the top,
 * fading from `surface-lift` to `surface` over its first 140 px (U-11 direction A). Text on it is
 * checked against both ends (`surface-lift` and `surface` are in CONTRAST_PAIRS).
 */
export const SURFACE_FILLS = {
  card: 'linear-gradient(180deg, var(--color-surface-lift), var(--color-surface) 140px)',
} as const;

/** Which app a size is for: the register is read from arm's length on a touch screen. */
export type DesignApp = 'backoffice' | 'register';

/**
 * Type sizes in px, by role. `small` is the floor: nothing on a screen is smaller (U-02). Hints and
 * table headings differ from body text by colour and weight, not by being tiny. U-11 direction A:
 * `page` is a page's title (30 px in the back office, set extra bold), `due` the amount to pay and the
 * change to give (40 px on the register).
 */
export const FONT_SIZES = {
  backoffice: { small: 16, body: 16, lead: 18, title: 20, heading: 24, page: 30, amount: 32, due: 32, display: 40 },
  register: { small: 18, body: 18, lead: 20, title: 22, heading: 26, page: 26, amount: 36, due: 40, display: 48 },
} as const satisfies Record<DesignApp, Record<string, number>>;
export type FontSizeToken = keyof (typeof FONT_SIZES)['backoffice'];

/** U-02: no text below these on any screen (px). */
export const MIN_TEXT_PX: Record<DesignApp, number> = { backoffice: 16, register: 18 };
/** U-02: the sale total and the amount to pay are at least this big (px). */
export const MIN_AMOUNT_PX = 32;

/** `extrabold`: page titles (U-11 direction A). */
export const FONT_WEIGHTS = { regular: 400, medium: 500, semibold: 600, bold: 700, extrabold: 800 } as const;
export const LINE_HEIGHTS = { tight: 1.2, body: 1.5 } as const;
/** Page titles sit a little tighter (U-11 direction A). */
export const LETTER_SPACING = { title: '-0.02em' } as const;
/** System fonts: free, already on every register and phone, nothing to download (modern on Windows 11, macOS, Android). */
export const FONT_FAMILIES = {
  sans: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
  mono: "ui-monospace, 'Cascadia Mono', Consolas, 'Liberation Mono', monospace",
} as const;

/** Spacing: `--space-N` is N × 4 px. Use these for every gap, padding and margin. */
export const SPACE = { 1: 4, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24, 8: 32, 10: 40, 12: 48, 16: 64 } as const;
export type SpaceToken = keyof typeof SPACE;

/** Corners (px). U-11 direction A: controls 12, cards and dialogs 18 (`--radius-control`, `--radius-card`). */
export const RADII = { small: 6, medium: 12, large: 18, full: 999 } as const;
/** What each corner is for, as CSS names that point at RADII. */
export const RADIUS_ROLES = { control: 'medium', card: 'large' } as const satisfies Record<string, keyof typeof RADII>;

/**
 * Icons (shared `icons.ts`): outline drawings on a 24-unit grid, drawn this size with this stroke, in the
 * colour of the text beside them (U-11 direction A: an icon beside every label, never instead of it).
 */
export const ICON_SIZES = { size: 20, 'size-small': 16 } as const;
export const ICON_STROKE = 1.75;

/**
 * Control sizes (px). `control-height` is a button's or a text box's height; `control-height-large`
 * the big buttons (pay, "Next customer"). `touch-target` is the smallest thing a finger may have to hit:
 * the register is a touch screen (U-04: 48 px), and so is a tablet using the back office.
 */
export const CONTROL_SIZES = {
  backoffice: { 'control-height': 40, 'control-height-large': 48 },
  register: { 'control-height': 48, 'control-height-large': 64 },
  /** Any app on a touch screen (`pointer: coarse`). */
  touch: { 'control-height': 48, 'control-height-large': 64 },
} as const;
export const TOUCH_TARGET_PX = 48;

/** The focus ring: thick, pink, set off from the control so it shows on a pink button too. */
export const FOCUS_RING = { width: 3, offset: 2 } as const;

/** Motion: short and quiet. All zero when the device asks for reduced motion. */
export const MOTION = { 'duration-fast': 120, 'duration-medium': 200, 'duration-slow': 300 } as const;
export const EASING = { standard: 'cubic-bezier(0.2, 0, 0, 1)' } as const;

/** Stacking order of things that float over the page. */
export const Z_INDEX = { sticky: 20, topbar: 30, scrim: 35, drawer: 40, dialog: 50, toast: 60 } as const;

/** Layout widths (px) for media queries (CSS variables can't be used in a media query). */
export const BREAKPOINTS = { phone: 640, tablet: 960, desktop: 1200 } as const;

/** `var(--color-accent)` and friends, for inline styles that must name a token. */
export function cssVar(name: string): string {
  return `var(--${name})`;
}

// --------------------------------------------------------------------------- contrast

function channel(hex2: string): number {
  const c = parseInt(hex2, 16) / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of a `#rgb` or `#rrggbb` colour. */
export function relativeLuminance(hex: string): number {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`Not a #rgb or #rrggbb colour: ${hex}`);
  const h = m[1]!.length === 3 ? m[1]!.replace(/./g, (c) => c + c) : m[1]!;
  return 0.2126 * channel(h.slice(0, 2)) + 0.7152 * channel(h.slice(2, 4)) + 0.0722 * channel(h.slice(4, 6));
}

/** WCAG contrast ratio between two colours (1 to 21). */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * Every pairing the apps use, with the contrast it must reach: 4.5 for text (WCAG AA), 3 for the edge
 * of a control, the focus ring and a selected fill (WCAG 1.4.11). Using a colour on a surface not
 * listed here means adding the pair (and the test checks it).
 */
export const CONTRAST_PAIRS: { fg: ColorToken; bg: ColorToken; min: 4.5 | 3; use: string }[] = [
  ...(['bg', 'surface', 'surface-lift', 'surface-raised', 'surface-strong'] as const).flatMap((bg) => [
    { fg: 'text' as const, bg, min: 4.5 as const, use: 'text' },
    { fg: 'text-muted' as const, bg, min: 4.5 as const, use: 'secondary text' },
    { fg: 'accent' as const, bg, min: 4.5 as const, use: 'links, pink text' },
    { fg: 'success' as const, bg, min: 4.5 as const, use: 'success text' },
    { fg: 'danger' as const, bg, min: 4.5 as const, use: 'error text' },
    { fg: 'warning' as const, bg, min: 4.5 as const, use: 'warning text' },
  ]),
  ...(['bg', 'surface', 'surface-lift', 'surface-raised'] as const).flatMap((bg) => [
    { fg: 'border-strong' as const, bg, min: 3 as const, use: 'edge of a control' },
    { fg: 'accent' as const, bg, min: 3 as const, use: 'focus ring, selected fill' },
  ]),
  { fg: 'on-accent', bg: 'accent', min: 4.5, use: 'text on a pink button' },
  { fg: 'on-accent', bg: 'accent-hover', min: 4.5, use: 'text on a pink button under the pointer' },
  { fg: 'on-success', bg: 'success', min: 4.5, use: 'text on green' },
  { fg: 'on-danger', bg: 'danger', min: 4.5, use: 'text on a red button' },
  { fg: 'on-warning', bg: 'warning', min: 4.5, use: 'text on amber (training bar)' },
  { fg: 'text', bg: 'accent-soft', min: 4.5, use: 'notice text' },
  { fg: 'text-muted', bg: 'accent-soft', min: 4.5, use: 'secondary text in a notice' },
  { fg: 'accent', bg: 'accent-soft', min: 4.5, use: 'pink text in a notice, selected row' },
  { fg: 'text', bg: 'success-soft', min: 4.5, use: 'success notice text' },
  { fg: 'success', bg: 'success-soft', min: 4.5, use: 'success notice heading' },
  { fg: 'text', bg: 'danger-soft', min: 4.5, use: 'error notice text' },
  { fg: 'danger', bg: 'danger-soft', min: 4.5, use: 'error notice heading' },
  { fg: 'text', bg: 'warning-soft', min: 4.5, use: 'warning notice text' },
  { fg: 'warning', bg: 'warning-soft', min: 4.5, use: 'warning notice heading' },
  { fg: 'ink', bg: 'paper', min: 4.5, use: 'receipts and labels on screen' },
];

// --------------------------------------------------------------------------- CSS

const px = (n: number) => `${n}px`;

function block(selector: string, vars: Record<string, string>): string {
  return `${selector} {\n${Object.entries(vars)
    .map(([k, v]) => `  --${k}: ${v};`)
    .join('\n')}\n}\n`;
}

function sizeVars(app: DesignApp): Record<string, string> {
  return {
    ...Object.fromEntries(Object.entries(FONT_SIZES[app]).map(([k, v]) => [`font-size-${k}`, px(v)])),
    ...Object.fromEntries(Object.entries(CONTROL_SIZES[app]).map(([k, v]) => [k, px(v)])),
  };
}

/**
 * The tokens as CSS custom properties: `:root` holds everything (with the back office's type scale
 * and controls), `:root[data-app="register"]` the register's bigger ones, plus touch screens and
 * reduced motion. Published as `@boutique/shared/tokens.css`.
 */
export function designTokensCss(): string {
  const base: Record<string, string> = {
    ...Object.fromEntries(Object.entries(COLOR_TOKENS).map(([k, v]) => [`color-${k}`, v])),
    'color-scrim': OVERLAY_TOKENS.scrim,
    ...sizeVars('backoffice'),
    'touch-target': px(TOUCH_TARGET_PX),
    ...Object.fromEntries(Object.entries(FONT_WEIGHTS).map(([k, v]) => [`font-weight-${k}`, String(v)])),
    ...Object.fromEntries(Object.entries(LINE_HEIGHTS).map(([k, v]) => [`line-height-${k}`, String(v)])),
    'font-family-sans': FONT_FAMILIES.sans,
    'font-family-mono': FONT_FAMILIES.mono,
    ...Object.fromEntries(Object.entries(SPACE).map(([k, v]) => [`space-${k}`, px(v)])),
    ...Object.fromEntries(Object.entries(RADII).map(([k, v]) => [`radius-${k}`, px(v)])),
    'focus-ring-width': px(FOCUS_RING.width),
    'focus-ring-offset': px(FOCUS_RING.offset),
    'focus-ring-color': 'var(--color-accent)',
    'focus-ring': 'var(--focus-ring-width) solid var(--focus-ring-color)',
    'shadow-raised': OVERLAY_TOKENS['shadow-raised'],
    'shadow-overlay': OVERLAY_TOKENS['shadow-overlay'],
    'shadow-card': OVERLAY_TOKENS['shadow-card'],
    ...Object.fromEntries(Object.entries(SURFACE_FILLS).map(([k, v]) => [`surface-${k}`, v])),
    ...Object.fromEntries(Object.entries(RADIUS_ROLES).map(([k, v]) => [`radius-${k}`, `var(--radius-${v})`])),
    ...Object.fromEntries(Object.entries(LETTER_SPACING).map(([k, v]) => [`letter-spacing-${k}`, v])),
    ...Object.fromEntries(Object.entries(ICON_SIZES).map(([k, v]) => [`icon-${k}`, px(v)])),
    'icon-stroke': String(ICON_STROKE),
    ...Object.fromEntries(Object.entries(MOTION).map(([k, v]) => [k, `${v}ms`])),
    'easing-standard': EASING.standard,
    ...Object.fromEntries(Object.entries(Z_INDEX).map(([k, v]) => [`z-${k}`, String(v)])),
  };
  const reducedMotion = Object.fromEntries(Object.keys(MOTION).map((k) => [k, '0ms']));
  return [
    '/* @boutique/shared design tokens (U-01). Generated from src/design-tokens.ts: change them there. */\n',
    block(':root', base),
    block(':root[data-app="register"]', sizeVars('register')),
    `@media (pointer: coarse) {\n${block(':root', { ...Object.fromEntries(Object.entries(CONTROL_SIZES.touch).map(([k, v]) => [k, px(v)])) }).replace(/^/gm, '  ').trimEnd()}\n}\n`,
    `@media (prefers-reduced-motion: reduce) {\n${block(':root', reducedMotion).replace(/^/gm, '  ').trimEnd()}\n}\n`,
  ].join('\n');
}

/** Every custom property name the tokens define (without the leading `--`). */
export function designTokenNames(): string[] {
  return [...new Set([...designTokensCss().matchAll(/--([a-z0-9-]+):/g)].map((m) => m[1]!))];
}
