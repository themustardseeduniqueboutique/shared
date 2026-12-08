import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  COLOR_TOKENS,
  CONTRAST_PAIRS,
  CONTROL_SIZES,
  FONT_SIZES,
  MIN_AMOUNT_PX,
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
    const surfaces = ['bg', 'surface', 'surface-raised', 'surface-strong'] as const;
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
