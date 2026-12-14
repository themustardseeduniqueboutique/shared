import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  COLOR_TOKENS,
  CONTRAST_PAIRS,
  CONTROL_SIZES,
  FONT_SIZES,
  FONT_WEIGHTS,
  ICON_SIZES,
  ICON_STROKE,
  MIN_AMOUNT_PX,
  RADII,
  MIN_TEXT_PX,
  TOUCH_TARGET_PX,
  contrastRatio,
  cssVar,
  designTokenNames,
  designTokensCss,
  relativeLuminance,
} from '../src/index.js';

describe('design tokens: colours (U-01)', () => {
  it('every colour pair the apps use reaches its WCAG contrast (4.5 text, 3 control edges and focus)', () => {
    const failing = CONTRAST_PAIRS.map((p) => ({ ...p, ratio: contrastRatio(COLOR_TOKENS[p.fg], COLOR_TOKENS[p.bg]) }))
      .filter((p) => p.ratio < p.min)
      .map((p) => `${p.fg} on ${p.bg}: ${p.ratio.toFixed(2)} (needs ${p.min}, ${p.use})`);
    expect(failing).toEqual([]);
  });

  it('keeps the brand: black background, white text, pink #FB5FAB with black text on it', () => {
    expect(COLOR_TOKENS.bg).toBe('#000000');
    expect(COLOR_TOKENS.text).toBe('#ffffff');
    expect(COLOR_TOKENS.accent.toLowerCase()).toBe('#fb5fab');
    expect(COLOR_TOKENS['on-accent']).toBe('#000000');
  });

  it('prints pure black on white: slips, guides and evidence print in the ink colour', () => {
    expect(COLOR_TOKENS.paper).toBe('#ffffff');
    expect(COLOR_TOKENS.ink).toBe('#000000');
  });

  it('checks every text colour on every surface (a new surface or text colour must be listed)', () => {
    const surfaces = ['bg', 'surface', 'surface-lift', 'surface-raised', 'surface-strong'] as const;
    for (const fg of ['text', 'text-muted', 'accent', 'success', 'danger', 'warning'] as const)
      for (const bg of surfaces) expect(CONTRAST_PAIRS.some((p) => p.fg === fg && p.bg === bg && p.min === 4.5), `${fg} on ${bg}`).toBe(true);
  });

  it('measures contrast the WCAG way', () => {
    expect(relativeLuminance('#000')).toBe(0);
    expect(relativeLuminance('#ffffff')).toBe(1);
    expect(contrastRatio('#000000', '#ffffff')).toBe(21);
    expect(contrastRatio('#fff', '#000')).toBe(21);
    // #767676 on white is the well-known 4.54:1 grey.
    expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
    expect(() => relativeLuminance('pink')).toThrow(/Not a #rgb/);
  });

  it('every colour is a plain #rrggbb value (emails and the Electron window use them as they are)', () => {
    for (const [name, hex] of Object.entries(COLOR_TOKENS)) expect(hex, name).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe('design tokens: sizes (U-02, U-04)', () => {
  it('no text size is below the app minimum: 16 px back office, 18 px register', () => {
    expect(MIN_TEXT_PX).toEqual({ backoffice: 16, register: 18 });
    for (const app of ['backoffice', 'register'] as const)
      for (const [name, size] of Object.entries(FONT_SIZES[app])) expect(size, `${app} ${name}`).toBeGreaterThanOrEqual(MIN_TEXT_PX[app]);
  });

  it('the total and the amount to pay are at least 32 px; the scale only grows', () => {
    for (const app of ['backoffice', 'register'] as const) {
      expect(FONT_SIZES[app].amount).toBeGreaterThanOrEqual(MIN_AMOUNT_PX);
      const steps = Object.values(FONT_SIZES[app]);
      expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    }
  });

  it('the register and touch screens get 48 px controls (U-04); big buttons are bigger', () => {
    expect(TOUCH_TARGET_PX).toBe(48);
    for (const k of ['register', 'touch'] as const) {
      expect(CONTROL_SIZES[k]['control-height']).toBeGreaterThanOrEqual(TOUCH_TARGET_PX);
      expect(CONTROL_SIZES[k]['control-height-large']).toBeGreaterThan(CONTROL_SIZES[k]['control-height']);
    }
  });
});

describe('design tokens: CSS (@boutique/shared/tokens.css)', () => {
  const css = designTokensCss();
  const rootBlock = /:root \{([^}]*)\}/.exec(css)![1]!;
  const registerBlock = /:root\[data-app="register"\] \{([^}]*)\}/.exec(css)![1]!;
  const names = (block: string) => [...block.matchAll(/--([a-z0-9-]+):/g)].map((m) => m[1]!);

  it('defines every colour, size, space, radius, focus, motion and layer token once in :root', () => {
    const root = names(rootBlock);
    expect(new Set(root).size).toBe(root.length);
    for (const c of Object.keys(COLOR_TOKENS)) expect(root).toContain(`color-${c}`);
    for (const n of ['font-size-small', 'font-size-body', 'font-size-amount', 'space-4', 'radius-medium', 'control-height', 'touch-target', 'focus-ring', 'duration-fast', 'z-dialog', 'color-scrim', 'font-family-sans'])
      expect(root).toContain(n);
    expect(designTokenNames()).toEqual(expect.arrayContaining(root));
  });

  it('the register block only re-sizes tokens that :root already has', () => {
    const root = new Set(names(rootBlock));
    const reg = names(registerBlock);
    expect(reg.length).toBeGreaterThan(0);
    for (const n of reg) expect(root.has(n), n).toBe(true);
    expect(registerBlock).toContain(`--font-size-body: ${FONT_SIZES.register.body}px;`);
  });

  it('turns motion off when the device asks for reduced motion', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*:root \{[^}]*--duration-fast: 0ms;/);
  });

  it('is published as @boutique/shared/tokens.css, built after tsc, and CSS is kept by bundlers', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { exports: Record<string, unknown>; scripts: Record<string, string>; sideEffects: unknown };
    expect(pkg.exports['./tokens.css']).toBe('./dist/tokens.css');
    expect(pkg.scripts.build).toContain('scripts/build-tokens-css.mjs');
    // "sideEffects: false" would let a bundler drop `import '@boutique/shared/tokens.css'`.
    expect(pkg.sideEffects).toEqual(['*.css']);
  });

  it('cssVar names a token', () => {
    expect(cssVar('color-accent')).toBe('var(--color-accent)');
  });
});

/** U-11 (owner D97): direction A, "Calm and clear" (pos docs/design/u11-plan.md and the mock-up's defaults). */
describe('design tokens: direction A (U-11)', () => {
  const css = designTokensCss();
  const rootBlock = /:root \{([^}]*)\}/.exec(css)![1]!;
  const registerBlock = /:root\[data-app="register"\] \{([^}]*)\}/.exec(css)![1]!;

  it('soft dark-grey surfaces lit from the top, a faint edge, a lifted card', () => {
    expect(COLOR_TOKENS).toMatchObject({ surface: '#131316', 'surface-lift': '#18181c', 'surface-raised': '#1c1c20', 'surface-strong': '#27272c', border: '#2c2c31', 'border-strong': '#75757d', 'text-muted': '#a8a8b0' });
    expect(rootBlock).toContain('--surface-card: linear-gradient(180deg, var(--color-surface-lift), var(--color-surface) 140px);');
    expect(rootBlock).toContain('--shadow-card: 0 1px 0 rgba(255, 255, 255, 0.05) inset, 0 12px 32px rgba(0, 0, 0, 0.5);');
    // Both ends of the card's fill are checked surfaces for every text colour.
    for (const bg of ['surface', 'surface-lift'] as const) expect(CONTRAST_PAIRS.filter((x) => x.bg === bg && x.min === 4.5).map((x) => x.fg)).toEqual(expect.arrayContaining(['text', 'text-muted', 'accent']));
  });

  it('rounder corners: controls 12 px, cards and dialogs 18 px, named for what they are for', () => {
    expect(RADII).toMatchObject({ medium: 12, large: 18 });
    expect(rootBlock).toContain('--radius-control: var(--radius-medium);');
    expect(rootBlock).toContain('--radius-card: var(--radius-large);');
  });

  it("today's type sizes, with the amount due at 40 px on the register and page titles 30 px and extra bold in the back office", () => {
    expect(FONT_SIZES.register).toMatchObject({ small: 18, body: 18, lead: 20, title: 22, heading: 26, page: 26, amount: 36, due: 40 });
    expect(FONT_SIZES.backoffice).toMatchObject({ small: 16, body: 16, lead: 18, title: 20, heading: 24, page: 30, amount: 32 });
    expect(FONT_SIZES.backoffice.due).toBeGreaterThanOrEqual(MIN_AMOUNT_PX);
    expect(FONT_WEIGHTS.extrabold).toBe(800);
    expect(rootBlock).toContain('--font-size-page: 30px;');
    expect(registerBlock).toContain('--font-size-due: 40px;');
    expect(rootBlock).toContain('--letter-spacing-title: -0.02em;');
    expect(rootBlock).toContain('--font-weight-extrabold: 800;');
  });

  it('an icon beside every label: 20 px (16 small) with a 1.75 line', () => {
    expect(ICON_SIZES).toEqual({ size: 20, 'size-small': 16 });
    expect(ICON_STROKE).toBe(1.75);
    expect(rootBlock).toContain('--icon-size: 20px;');
    expect(rootBlock).toContain('--icon-size-small: 16px;');
    expect(rootBlock).toContain('--icon-stroke: 1.75;');
  });

  it("the sizes that would move a layout are new names, so the old ones keep today's values", () => {
    expect(FONT_SIZES.register.amount).toBe(36);
    expect(FONT_SIZES.backoffice.heading).toBe(24);
    expect(FONT_SIZES.register.display).toBe(48);
  });
});
