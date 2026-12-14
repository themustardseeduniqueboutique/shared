/**
 * The icons both apps draw (plan U-11, owner D97, direction A "Calm and clear"): simple outline drawings
 * on a 24-unit grid, drawn at `--icon-size` (20 px) with a `--icon-stroke` (1.75) line in the colour of
 * the text beside them. An icon sits beside its word, never instead of it, and says nothing to a screen
 * reader (the word does). No icon font, icon set or script from outside: each app draws these as inline
 * SVG (its ui-kit's `Icon`), and `iconSvg` gives the same as markup for pages built as text.
 *
 * Shapes, not markup, so React can draw them without setting HTML. Every icon is the app's own drawing
 * (this file is public: nothing of the store's in it).
 */

import { ICON_SIZES, ICON_STROKE } from './design-tokens.js';

/** One stroke of an icon: a path, a circle (cx, cy, r) or a rounded rectangle (x, y, width, height, rx). */
export type IconShape =
  | { readonly path: string; readonly strokeWidth?: number }
  | { readonly circle: readonly [cx: number, cy: number, r: number] }
  | { readonly rect: readonly [x: number, y: number, width: number, height: number, rx: number] };

/** The grid every icon is drawn on. */
export const ICON_VIEW_BOX = '0 0 24 24';

const p = (d: string, strokeWidth?: number): IconShape => (strokeWidth === undefined ? { path: d } : { path: d, strokeWidth });
const c = (cx: number, cy: number, r: number): IconShape => ({ circle: [cx, cy, r] });
const r = (x: number, y: number, width: number, height: number, rx: number): IconShape => ({ rect: [x, y, width, height, rx] });

export const ICONS = {
  // The store's seed (the brand mark beside the store's name).
  seed: [p('M12 3c4 3.2 6 7 6 10.2a6 6 0 0 1-12 0C6 10 8 6.2 12 3z'), p('M12 9.5v10'), p('M12 14c1.6-.4 2.8-1.5 3.3-3')],
  home: [p('M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6h-5v6H4a1 1 0 0 1-1-1z')],
  receipt: [p('M6 3h12v18l-3-2-3 2-3-2-3 2z'), p('M9 8h6M9 12h6M9 16h4')],
  users: [c(9, 7.5, 3.5), p('M2.5 20c.6-3.6 3.3-6 6.5-6s5.9 2.4 6.5 6'), p('M15.5 4.3a3.5 3.5 0 0 1 0 6.4M18 14.5c1.9.8 3.2 2.8 3.5 5.5')],
  user: [c(12, 8, 4), p('M4 21c.8-4 4-6.5 8-6.5s7.2 2.5 8 6.5')],
  tag: [p('M3 12.2V4a1 1 0 0 1 1-1h8.2a1 1 0 0 1 .7.3l7.8 7.8a1 1 0 0 1 0 1.4l-8.2 8.2a1 1 0 0 1-1.4 0L3.3 12.9a1 1 0 0 1-.3-.7z'), c(7.6, 7.6, 1.4)],
  chart: [p('M4 20v-9M10 20V5M16 20v-6M21 20H3')],
  sliders: [p('M4 7h9M17 7h3M4 17h3M11 17h9'), c(15, 7, 2), c(9, 17, 2)],
  search: [c(11, 11, 6.5), p('M20 20l-4.2-4.2')],
  camera: [p('M4 8h3.2l1.6-2.4a1 1 0 0 1 .8-.4h4.8a1 1 0 0 1 .8.4L16.8 8H20a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z'), c(12, 13.5, 3.5)],
  help: [c(12, 12, 9), p('M9.6 9.3a2.5 2.5 0 1 1 3.4 2.4c-.6.3-1 .8-1 1.5v.3M12 17h.01')],
  alert: [p('M12 3.5 21.5 20h-19z'), p('M12 10v4.5M12 17.5h.01')],
  cash: [r(3, 6, 18, 12, 2), c(12, 12, 2.5), p('M6.5 9.5h.01M17.5 14.5h.01')],
  card: [r(3, 5, 18, 14, 2), p('M3 10h18M7 15h4')],
  clock: [c(12, 12, 9), p('M12 7.5V12l3 2')],
  cart: [p('M3 4h2.2l2.3 11h10.3l2-8H6.6'), p('M9 20h.01M17 20h.01')],
  bag: [p('M5 8h14l-1.2 12.1a1 1 0 0 1-1 .9H7.2a1 1 0 0 1-1-.9z'), p('M9 8V6.5a3 3 0 0 1 6 0V8')],
  box: [p('M3 7.5 12 3l9 4.5v9L12 21l-9-4.5z'), p('M3 7.5 12 12l9-4.5M12 12v9')],
  gift: [r(3, 8, 18, 4, 1), p('M5 12v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8M12 8v13'), p('M12 8C10.6 5.2 7 4.6 7 6.6 7 8 9.5 8 12 8zM12 8c1.4-2.8 5-3.4 5-1.4C17 8 14.5 8 12 8z')],
  calendar: [r(3, 5, 18, 16, 2), p('M3 10h18M8 3v4M16 3v4')],
  list: [p('M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01')],
  mail: [r(3, 5, 18, 14, 2), p('M3.5 6.5 12 13l8.5-6.5')],
  printer: [p('M7 9V3h10v6'), r(3, 9, 18, 8, 2), p('M7 14h10v7H7z')],
  globe: [c(12, 12, 9), p('M3 12h18M12 3c2.4 2.5 3.6 5.5 3.6 9s-1.2 6.5-3.6 9c-2.4-2.5-3.6-5.5-3.6-9S9.6 5.5 12 3z')],
  pencil: [p('M4 20h4L19 9l-4-4L4 16z'), p('M14 6l4 4')],
  trash: [p('M4 7h16M10 11v6M14 11v6'), p('M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13M9 7V4h6v3')],
  menu: [p('M4 7h16M4 12h16M4 17h16')],
  plus: [p('M12 5v14M5 12h14')],
  x: [p('M6 6l12 12M18 6 6 18')],
  down: [p('M6 9l6 6 6-6')],
  'chev-up': [p('M6 15l6-6 6 6')],
  right: [p('M9 6l6 6-6 6')],
  check: [p('M5 12.5l4.5 4.5L19 7.5')],
  // A line going up (sales rising), not an arrow key.
  up: [p('M4 16l6-6 4 4 6-6'), p('M15 8h5v5')],
  filter: [p('M4 5h16l-6 7.5V19l-4-2v-4.5z')],
  // The keypad's delete key.
  back: [p('M9 5h11a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H9l-6-7z'), p('M12.5 9.5l5 5M17.5 9.5l-5 5')],
  return: [p('M9 14 4 9l5-5'), p('M4 9h10.5a5.5 5.5 0 0 1 0 11H11')],
  percent: [p('M19 5 5 19'), c(7, 7, 2.5), c(17, 17, 2.5)],
  pause: [p('M9 5v14M15 5v14')],
  dots: [p('M5 12h.01M12 12h.01M19 12h.01', 3.2)],
  note: [p('M6 3h9l5 5v13H6z'), p('M14 3v6h6M9 13h7M9 17h5')],
  lock: [r(5, 11, 14, 10, 2), p('M8 11V8a4 4 0 0 1 8 0v3')],
  logout: [p('M10 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h5M15 8l4 4-4 4M19 12H9')],
  refresh: [p('M20 11a8 8 0 1 0-2.3 5.7'), p('M20 4v7h-7')],
  barcode: [p('M4 6v12M7 6v12M11 6v12M13.5 6v12M17 6v12M20 6v12')],
} as const satisfies Record<string, readonly IconShape[]>;

export type IconName = keyof typeof ICONS;

/** Whether a name is one of the icons (for names that come from data, such as a menu list). */
export function isIconName(name: string): name is IconName {
  return Object.prototype.hasOwnProperty.call(ICONS, name);
}

const attr = (n: number) => String(n);

/**
 * The icon as SVG markup, for pages built as text (the customer display, printed guides): hidden from
 * screen readers, drawn in the text's colour. `size` in px (default the token's 20).
 */
export function iconSvg(name: IconName, opts: { size?: number; className?: string } = {}): string {
  const size = opts.size ?? ICON_SIZES.size;
  const shapes = (ICONS[name] as readonly IconShape[]).map((s) => {
    if ('path' in s) return `<path d="${s.path}"${s.strokeWidth === undefined ? '' : ` stroke-width="${attr(s.strokeWidth)}"`}/>`;
    if ('circle' in s) return `<circle cx="${attr(s.circle[0])}" cy="${attr(s.circle[1])}" r="${attr(s.circle[2])}"/>`;
    const [x, y, w, h, rx] = s.rect;
    return `<rect x="${attr(x)}" y="${attr(y)}" width="${attr(w)}" height="${attr(h)}" rx="${attr(rx)}"/>`;
  });
  const cls = opts.className ? ` class="${opts.className.replace(/[^a-z0-9 _-]/gi, '')}"` : '';
  return `<svg${cls} xmlns="http://www.w3.org/2000/svg" viewBox="${ICON_VIEW_BOX}" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${ICON_STROKE}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${shapes.join('')}</svg>`;
}
