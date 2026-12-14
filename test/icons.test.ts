import { describe, expect, it } from 'vitest';
import { ICONS, ICON_VIEW_BOX, iconSvg, isIconName, type IconName, type IconShape } from '../src/index.js';

/** U-11 (owner D97): the outline icons both apps draw beside their words (direction A). */
describe('icons (U-11)', () => {
  const names = Object.keys(ICONS) as IconName[];

  it("has every icon of direction A's mock-up, and the ones the screens add", () => {
    const mock = ['seed', 'home', 'receipt', 'users', 'tag', 'chart', 'sliders', 'search', 'camera', 'help', 'alert', 'cash', 'card', 'clock', 'cart', 'bag', 'menu', 'plus', 'x', 'down', 'chev-up', 'right', 'check', 'up', 'filter', 'back', 'return', 'percent', 'pause', 'dots', 'note', 'lock', 'logout', 'refresh', 'barcode'];
    expect(mock).toHaveLength(35);
    expect(names).toEqual(expect.arrayContaining([...mock, 'user', 'gift', 'mail', 'printer', 'box', 'calendar', 'list', 'globe', 'pencil', 'trash']));
    for (const n of names) expect(n).toMatch(/^[a-z]+(-[a-z]+)*$/);
  });

  it('draws each icon inside its 24-unit grid with plain path data', () => {
    expect(ICON_VIEW_BOX).toBe('0 0 24 24');
    for (const name of names) {
      const shapes = ICONS[name] as readonly IconShape[];
      expect(shapes.length, name).toBeGreaterThan(0);
      for (const s of shapes) {
        if ('path' in s) {
          expect(s.path, name).toMatch(/^[MmLlHhVvCcSsQqTtAaZz0-9.,\s-]+$/);
          expect(s.path, name).toMatch(/^M/);
        } else if ('circle' in s) {
          const [cx, cy, r] = s.circle;
          for (const v of [cx - r, cy - r, cx + r, cy + r]) expect(v, name).toBeGreaterThanOrEqual(0), expect(v, name).toBeLessThanOrEqual(24);
        } else {
          const [x, y, w, h] = s.rect;
          for (const v of [x, y, x + w, y + h]) expect(v, name).toBeGreaterThanOrEqual(0), expect(v, name).toBeLessThanOrEqual(24);
        }
      }
    }
  });

  it('gives markup hidden from screen readers, in the text colour, at the token size', () => {
    const svg = iconSvg('lock');
    expect(svg).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
    );
    expect(iconSvg('dots', { size: 16, className: 'icon "x"' })).toContain('<svg class="icon x" ');
    expect(iconSvg('dots')).toContain('<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3.2"/>');
    for (const name of names) expect(iconSvg(name)).not.toMatch(/fill="#|stroke="#|<script|on[a-z]+=/i);
  });

  it('tells an icon name from any other word', () => {
    expect(isIconName('cash')).toBe(true);
    expect(isIconName('toString')).toBe(false);
    expect(isIconName('')).toBe(false);
  });
});
