import { describe, expect, it } from 'vitest';
import {
  DESIGN_SOURCE_FILES,
  baselineGrowth,
  compareDesignBaseline,
  countDesignFindings,
  describeBaselineGrowth,
  describeDesignComparison,
  scanDesignSource,
  type DesignFinding,
} from '../src/index.js';

const texts = (f: DesignFinding[]) => f.map((x) => `${x.line}:${x.kind}:${x.text}`);

describe('design check: CSS (U-01)', () => {
  it('finds hard-coded colours, font sizes and old variable names, with their lines', () => {
    const css = [
      ':root { --bg: var(--color-bg); --old: #123456; }', // 1: an old-style token defined with a literal
      '.a { color: #fff; background: rgba(0, 0, 0, .5); }', // 2
      '.b { border: 1px solid white; font-size: .85rem; }', // 3
      '.c { color: var(--muted); font: 600 .7rem ui-monospace, monospace; }', // 4
      '@media (max-width: 720px) {', // 5
      '  .d { box-shadow: 0 2px 8px hsl(0 0% 0% / .5); font-size: clamp(1rem, 2vw, 2rem); }', // 6
      '}',
    ].join('\n');
    expect(texts(scanDesignSource('a.css', css, { oldVariables: ['muted', 'bg'] }))).toEqual([
      '1:colour:#123456',
      '2:colour:#fff',
      '2:colour:rgba(0, 0, 0, .5)',
      '3:colour:white',
      '3:font-size:font-size: .85rem',
      '4:old-variable:var(--muted)',
      '4:font-size:font: 600 .7rem ui-monospace, monospace',
      '6:colour:hsl(0 0% 0% / .5)',
      '6:font-size:font-size: clamp(1rem, 2vw, 2rem)',
    ]);
  });

  it('passes what comes from the tokens', () => {
    const css = [
      '.a { color: var(--color-text); background: var(--color-surface); font-size: var(--font-size-body); }',
      '.b { font: inherit; font-size: inherit; border: 1px solid transparent; color: currentColor; }',
      '.c { outline: var(--focus-ring); background: color-mix(in srgb, var(--color-accent) 35%, transparent); }',
      '.d { font: var(--font-weight-bold) var(--font-size-small)/1.2 var(--font-family-mono); }',
      '.e { font-size: var(--font-size-amount) !important; color: var(--color-ink-red); }',
      '#root .f:hover { content: "\\2713"; grid-template-areas: "red white"; }',
      '/* a comment with #fff and font-size: 9px */',
      ':root { --control-height: var(--control-height-large); --gap: var(--space-4); --muted: var(--color-text-muted); }',
      '.g { -webkit-tap-highlight-color: transparent; filter: drop-shadow(0 1px 2px var(--color-scrim)); }',
    ].join('\n');
    expect(scanDesignSource('b.css', css, { oldVariables: ['muted'] })).toEqual([]);
  });

  it('does not take a mask or a selector for a colour', () => {
    const css = '.m { mask-image: linear-gradient(to bottom, transparent, #000 2em); }\n#top, .tabs:focus-visible { outline-offset: -4px; }';
    expect(scanDesignSource('d.css', css)).toEqual([]);
  });

  // QC Q85: each of these passed the check before.
  it('reads capitals the same (RGB(, Hsl(, #FFF, WHITE, FONT-SIZE: 12PX)', () => {
    const css = [
      '.a { COLOR: RGB(0, 0, 0); background: Hsl(0 0% 100%); }', // 1
      '.b { Border-Color: #FFF; Color: WHITE; FONT-SIZE: 12PX; }', // 2
      '.c { color: VAR(--Muted); font-size: VAR(--font-size-body); }', // 3: var() in capitals is still a var()
    ].join('\n');
    expect(texts(scanDesignSource('caps.css', css, { oldVariables: ['Muted'] }))).toEqual([
      '1:colour:RGB(0, 0, 0)',
      '1:colour:Hsl(0 0% 100%)',
      '2:colour:#FFF',
      '2:colour:WHITE',
      '2:font-size:font-size: 12PX',
      '3:old-variable:var(--Muted)',
    ]);
  });

  it('reads vendor-prefixed colours, filters, text effects, carets, accents and scrollbars', () => {
    const css = [
      '.a { -webkit-tap-highlight-color: rgba(0,0,0,.2); -webkit-text-fill-color: #fff; }', // 1
      '.b { filter: drop-shadow(0 1px 2px #000); backdrop-filter: blur(4px); }', // 2
      '.c { -webkit-text-stroke: 1px black; text-decoration: underline wavy red; text-emphasis-color: gold; }', // 3
      '.d { caret-color: hotpink; accent-color: #fb5fab; scrollbar-color: #333 #111; column-rule: 1px solid gray; }', // 4
      '.e { stop-color: lime; outline: 2px solid Blue; }', // 5
    ].join('\n');
    expect(texts(scanDesignSource('more.css', css))).toEqual([
      '1:colour:rgba(0,0,0,.2)',
      '1:colour:#fff',
      '2:colour:#000',
      '3:colour:black',
      '3:colour:red',
      '3:colour:gold',
      '4:colour:hotpink',
      '4:colour:#fb5fab',
      '4:colour:#333',
      '4:colour:#111',
      '4:colour:gray',
      '5:colour:lime',
      '5:colour:Blue',
    ]);
  });

  it('flags a design token given a value of its own, and a font-size token that does not exist', () => {
    const css = [
      ':root {',
      '  --font-size-body: 15px;', // 2: a real token, redefined
      '  --control-height: 30px;', // 3
      '  --touch-target: 40px;', // 4
      '  --font-size-tiny: 11px;', // 5: a new token in the family
      '  --space-gap: calc(var(--space-2) * 1.5);', // 6: a literal multiplier is a value of its own
      '}',
      '.x { font-size: var(--font-size-tiny); }', // 8: used through var()
      '.y { font: 600 var(--font-size-tiny)/1.2 var(--font-family-sans); }', // 9
    ].join('\n');
    expect(texts(scanDesignSource('tokens.css', css))).toEqual([
      '2:token:--font-size-body: 15px',
      '3:token:--control-height: 30px',
      '4:token:--touch-target: 40px',
      '5:token:--font-size-tiny: 11px',
      '6:token:--space-gap: calc(var(--space-2) * 1.5)',
      '8:font-size:font-size: var(--font-size-tiny)',
      '9:font-size:font: 600 var(--font-size-tiny)/1.2 var(--font-family-sans)',
    ]);
  });
});

describe('design check: "design-ok:" names the value it excuses (QC Q85)', () => {
  it('skips only the value the comment names', () => {
    const css = [
      '.a { color: #000; } /* design-ok: #000, label printers print only pure black */', // 1: skipped
      '.b { color: #000; background: #fff; } /* design-ok: #000 on the label */', // 2: #fff is not named
      '.c { color: #000; } /* design-ok: label ink */', // 3: names no value
      '.d { color: #0000ff; } /* design-ok: #000 */', // 4: #000 is not #0000ff
      '.e { font-size: 10.5pt; } /* design-ok: 10.5pt, the printed page */', // 5: skipped
      '.f { box-shadow: 0 0 2px rgba(0, 0, 0, .5); } /* design-ok: rgba(0,0,0,.5) paper shadow */', // 6: skipped, spacing aside
      '.g { color: #000; }', // 7
      '.h { color: var(--muted); } /* design-ok: var(--muted) */', // 8: an old variable is never excused
    ].join('\n');
    expect(texts(scanDesignSource('ok.css', css, { oldVariables: ['muted'] }))).toEqual([
      '2:colour:#fff',
      '3:colour:#000',
      '4:colour:#0000ff',
      '7:colour:#000',
      '8:old-variable:var(--muted)',
    ]);
  });

  it('does not count on a long (or minified) line', () => {
    const long = `.a { color: #000; } ${'.b { padding: 0; } '.repeat(10)}/* design-ok: #000 printed */`;
    expect(long.length).toBeGreaterThan(200);
    expect(texts(scanDesignSource('min.css', long))).toEqual(['1:colour:#000']);
  });

  it('works in TypeScript comments too', () => {
    const tsx = ["const group = { name: 'Favourites', color: 'pink' }; // design-ok: pink, the colour staff chose", "const b = { color: 'pink' }; // design-ok: red"].join('\n');
    expect(texts(scanDesignSource('ok.tsx', tsx))).toEqual(['2:colour:pink']);
  });
});

describe('design check: TypeScript and TSX', () => {
  it('finds colour strings, style-object colours and sizes, JSX colour attributes and CSS in template literals', () => {
    const tsx = [
      "const w = new BrowserWindow({ backgroundColor: '#000000' });", // 1
      "const s = <div style={{ background: '#fff', fontSize: 12, padding: 4 }} />;", // 2
      "const t = <p style={{ fontSize: '0.85rem', border: '1px solid #ccc' }}>Hi</p>;", // 3
      'const svg = <path fill="#fb5fab" stroke="red" />;', // 4
      'const css = `', // 5
      '  .lbl { color: #111; font-size: 9pt; }', // 6
      '  .x { color: ${ink}; font-size: ${size}px; }', // 7: computed, not judged
      '`;',
      "const v = 'var(--muted)';", // 9
    ].join('\n');
    expect(texts(scanDesignSource('a.tsx', tsx, { oldVariables: ['muted'] }))).toEqual([
      '1:colour:#000000',
      '2:colour:#fff',
      '2:font-size:fontSize: 12',
      "3:font-size:fontSize: '0.85rem'",
      '3:colour:#ccc',
      '4:colour:#fb5fab',
      '4:colour:red',
      '6:colour:#111',
      '6:font-size:font-size: 9pt',
      '9:old-variable:var(--muted)',
    ]);
  });

  it('passes token use, routes, receipt numbers, comments, regular expressions and words that are not colours', () => {
    const ts = [
      '// The brand pink is #FB5FAB: tokens only.',
      "/* style={{ color: '#fff' }} */",
      "const route = '#/customers';",
      'const label = `Receipt #${n}`;',
      "const note = 'Check #1234 paid';",
      "const re = /['\"#fff]/;",
      "const a = <span style={{ color: 'var(--color-accent)', fontSize: 'var(--font-size-small)' }}>Don't stop</span>;",
      'const win = new BrowserWindow({ backgroundColor: COLOR_TOKENS.bg });',
      'const size = { fontSize: size };',
      "const html = `<p>${a}</p>`; const q = x < 2 ? '</b>' : '';",
      "const group = { name: 'Red dress', tone: 'accent', label: 'White', keys: [] };",
      "ctx.font = `${FONT_SIZES.register.body}px ${family}`; ctx.fillStyle = COLOR_TOKENS.ink;",
      "const b = <b style={{ fontSize: big ? 'var(--font-size-lead)' : 'var(--font-size-body)', color: on ? 'inherit' : 'currentColor' }} />;",
    ].join('\n');
    expect(scanDesignSource('b.tsx', ts, { oldVariables: ['muted'] })).toEqual([]);
  });

  // QC Q85: each of these passed the check before.
  it('finds named colours, ternaries, the font shorthand and every colour key in a style object', () => {
    const tsx = [
      "const a = <b style={{ color: 'white', background: on ? 'black' : 'Red' }} />;", // 1
      'const b = <i style={{ fontSize: big ? 20 : 14 }} />;', // 2
      "const c = <i style={{ fontSize: big ? '20px' : '14px' }} />;", // 3
      "const d = { font: '600 12px system-ui', textShadow: '0 1px 2px black' };", // 4
      "const e = { borderTop: '1px solid #333', backgroundImage: 'linear-gradient(#fff, rgb(0 0 0))' };", // 5
      "el.style.borderTop = '2px solid Navy';", // 6
      "el.style.setProperty('--accent', 'HotPink');", // 7
      "const f = <circle fill={dark ? 'black' : 'white'} />;", // 8
      "const g = <text fontSize={18} />; const h = <text fontSize=\"11px\" />;", // 9
      "const i = { WebkitTapHighlightColor: 'rgba(0,0,0,0)', outlineColor: 'gold' };", // 10
    ].join('\n');
    expect(texts(scanDesignSource('c.tsx', tsx))).toEqual([
      '1:colour:white',
      '1:colour:black',
      '1:colour:Red',
      '2:font-size:fontSize: big ? 20',
      '2:font-size:fontSize: big ? 20 : 14',
      "3:font-size:fontSize: '20px'",
      "3:font-size:fontSize: '14px'",
      '4:font-size:font: 600 12px system-ui',
      '4:colour:black',
      '5:colour:#333',
      '5:colour:#fff',
      '5:colour:rgb(0 0 0)',
      '6:colour:Navy',
      '7:colour:HotPink',
      '8:colour:black',
      '8:colour:white',
      '9:font-size:fontSize: 18',
      "9:font-size:fontSize: '11px'",
      '10:colour:rgba(0,0,0,0)',
      '10:colour:gold',
    ]);
  });

  it("reads past JSX text's apostrophes and a tag's \"/>\" (the lexer doesn't take them for a string or a regular expression)", () => {
    const tsx = [
      "const a = <p>Don't stop <b style={{ color: 'red' }}>now</b></p>;", // 1
      "const b = <i style={{ gap: 1 }} />; const c = { color: 'white' };", // 2
    ].join('\n');
    expect(texts(scanDesignSource('d.tsx', tsx))).toEqual(['1:colour:red', '2:colour:white']);
  });

  it('finds canvas drawing colours and fonts', () => {
    const ts = [
      "ctx.font = '12px sans-serif';", // 1
      "ctx.fillStyle = 'black';", // 2
      "ctx.strokeStyle = '#333';", // 3
      "ctx.shadowColor = 'RGBA(0, 0, 0, .5)';", // 4
      "ctx.fillStyle = selected ? 'hotpink' : COLOR_TOKENS.ink;", // 5
    ].join('\n');
    expect(texts(scanDesignSource('draw.ts', ts))).toEqual([
      '1:font-size:font: 12px sans-serif',
      '2:colour:black',
      '3:colour:#333',
      '4:colour:RGBA(0, 0, 0, .5)',
      '5:colour:hotpink',
    ]);
  });
});

describe('design check: every source file type (QC Q85)', () => {
  it('scans JavaScript the same as TypeScript (.js .jsx .mjs .cjs)', () => {
    for (const file of ['a.js', 'b.jsx', 'c.mjs', 'd.cjs', 'e.mts', 'f.cts']) {
      expect(texts(scanDesignSource(file, "const s = { color: 'white', fontSize: 11 };")), file).toEqual(['1:colour:white', '1:font-size:fontSize: 11']);
    }
  });

  it('scans SCSS and Less (variables, // comments) and indented Sass', () => {
    const scss = ['// a comment with #fff and font-size: 9px', '$brand: #fb5fab;', '.a { color: $white; background: darken(#000, 5%); }', '.b { background: url(https://example.com/#fff); font-size: 12px; }'].join('\n');
    expect(texts(scanDesignSource('a.scss', scss))).toEqual(['2:colour:#fb5fab', '3:colour:#000', '4:font-size:font-size: 12px']);
    const less = ['@ink: #111;', '@media (max-width: 600px) { .a { color: @ink; border: 1px solid Silver; } }'].join('\n');
    expect(texts(scanDesignSource('b.less', less))).toEqual(['1:colour:#111', '2:colour:Silver']);
    const sass = ['.a', '  color: #fff', '  font-size: 12px', '  border: 1px solid var(--color-border)'].join('\n');
    expect(texts(scanDesignSource('c.sass', sass))).toEqual(['2:colour:#fff', '3:font-size:font-size: 12px']);
  });

  it('scans HTML and SVG: style blocks and attributes, inline scripts, colour attributes; not comments or script sources', () => {
    const html = [
      '<!-- <p style="color: red"> -->', // 1: a comment
      '<style>.a { color: #fff; } .b { font-size: var(--font-size-body); }</style>', // 2
      '<p style="font-size: 12px; color: var(--color-text)">Hi</p>', // 3
      '<svg><path fill="black" stroke="#000"/><text font-size="10">1</text></svg>', // 4
      "<script>document.body.style.color = 'white';</script>", // 5
      '<script src="app.js"></script><a href="#top" data-tone="#abc">Top</a>', // 6
    ].join('\n');
    expect(texts(scanDesignSource('index.html', html))).toEqual([
      '2:colour:#fff',
      '3:font-size:font-size: 12px',
      '4:colour:black',
      '4:colour:#000',
      '4:font-size:font-size: 10',
      '5:colour:white',
      '6:colour:#abc',
    ]);
    expect(texts(scanDesignSource('icon.svg', '<svg><circle fill="#FB5FAB" r="4"/><path stroke="currentColor"/></svg>'))).toEqual(['1:colour:#FB5FAB']);
  });

  it('names every file type the apps walk', () => {
    for (const f of ['a.css', 'a.scss', 'a.sass', 'a.less', 'a.ts', 'a.tsx', 'a.js', 'a.jsx', 'a.mjs', 'a.cjs', 'a.mts', 'a.cts', 'a.html', 'a.htm', 'a.svg', 'A.CSS']) {
      expect(DESIGN_SOURCE_FILES.test(f), f).toBe(true);
    }
    for (const f of ['a.json', 'a.md', 'a.png', 'a.txt', 'a.woff2']) expect(DESIGN_SOURCE_FILES.test(f), f).toBe(false);
  });
});

describe('design check: the baseline only shrinks', () => {
  const found = (file: string, kind: DesignFinding['kind'], n: number): DesignFinding[] => Array.from({ length: n }, (_, i) => ({ file, line: i + 1, kind, text: `#${i}` }));

  it('counts per file and kind', () => {
    expect(countDesignFindings([...found('a.css', 'colour', 2), ...found('a.css', 'font-size', 1), ...found('b.tsx', 'colour', 1)])).toEqual({
      'a.css': { colour: 2, 'font-size': 1 },
      'b.tsx': { colour: 1 },
    });
  });

  it('fails on a file with more than its baseline (a new hard-coded value), listing every one', () => {
    const c = compareDesignBaseline([...found('a.css', 'colour', 3), ...found('new.tsx', 'font-size', 1), ...found('t.css', 'token', 1)], { 'a.css': { colour: 2 } });
    expect(c.over.map((o) => [o.file, o.kind, o.allowed, o.found.length])).toEqual([
      ['a.css', 'colour', 2, 3],
      ['new.tsx', 'font-size', 0, 1],
      ['t.css', 'token', 0, 1],
    ]);
    const words = describeDesignComparison(c);
    expect(words[0]).toMatch(/^a\.css: 3 hard-coded colours, the baseline allows 2\. Use a colour token.*"design-ok: <the value> <why>"/);
    expect(words).toContain('  line 1: #0');
    expect(words.join('\n')).toMatch(/new\.tsx: 1 hard-coded font size, the baseline allows 0\. Use a size token/);
    expect(words.join('\n')).toMatch(/t\.css: 1 design token given its own value, the baseline allows 0\. Use the token as shared defines it/);
  });

  it('asks to lower a baseline the code has gone below, and never raises one', () => {
    const c = compareDesignBaseline(found('a.css', 'colour', 1), { 'a.css': { colour: 4, 'font-size': 2 }, 'gone.css': { colour: 1 } });
    expect(c.over).toEqual([]);
    expect(c.under.map((u) => [u.file, u.kind, u.allowed, u.count])).toEqual([
      ['a.css', 'colour', 4, 1],
      ['a.css', 'font-size', 2, 0],
      ['gone.css', 'colour', 1, 0],
    ]);
    expect(c.lowered).toEqual({ 'a.css': { colour: 1 } });
    expect(describeDesignComparison(c)[0]).toMatch(/fewer than the baseline's 4\. Good: lower the baseline .*npm run design:check -- --update/);
    // Over the baseline: the lowered baseline keeps the old allowance (an update never raises it).
    expect(compareDesignBaseline(found('a.css', 'colour', 5), { 'a.css': { colour: 2 } }).lowered).toEqual({ 'a.css': { colour: 2 } });
  });

  it('passes when the code matches the baseline exactly', () => {
    const c = compareDesignBaseline(found('a.css', 'colour', 2), { 'a.css': { colour: 2 } });
    expect(describeDesignComparison(c)).toEqual([]);
  });

  // QC Q85: a hand edit could raise the baseline and the check still passed.
  it('baselineGrowth: anything the committed baseline (main) does not allow is growth', () => {
    const main = { 'a.css': { colour: 2 }, 'b.tsx': { 'font-size': 1 } };
    expect(baselineGrowth(main, main)).toEqual([]);
    expect(baselineGrowth({ 'a.css': { colour: 1 } }, main)).toEqual([]); // lowered, and a file gone: fine
    expect(baselineGrowth({}, main)).toEqual([]);
    // A count raised by hand.
    expect(baselineGrowth({ 'a.css': { colour: 3 }, 'b.tsx': { 'font-size': 1 } }, main)).toEqual([{ file: 'a.css', kind: 'colour', was: 2, now: 3 }]);
    // A new file, and a new kind in a known file.
    expect(baselineGrowth({ ...main, 'c.css': { colour: 1 } }, main)).toEqual([{ file: 'c.css', kind: 'colour', was: 0, now: 1 }]);
    expect(baselineGrowth({ ...main, 'a.css': { colour: 2, 'old-variable': 4 } }, main)).toEqual([{ file: 'a.css', kind: 'old-variable', was: 0, now: 4 }]);
    // A value moved from one file to another: the same total, but the other file grew.
    expect(baselineGrowth({ 'a.css': { colour: 1 }, 'b.tsx': { 'font-size': 1, colour: 1 } }, main)).toEqual([{ file: 'b.tsx', kind: 'colour', was: 0, now: 1 }]);
    // Anything that isn't a number is growth too.
    expect(baselineGrowth({ 'a.css': { colour: 'lots' as unknown as number } }, main)).toHaveLength(1);
    expect(baselineGrowth({ 'a.css': { colour: 2, 'made-up': 1 } as never }, main)).toEqual([{ file: 'a.css', kind: 'made-up', was: 0, now: 1 }]);
  });

  it('describes growth with the ref it was compared with', () => {
    const words = describeBaselineGrowth([{ file: 'a.css', kind: 'colour', was: 2, now: 3 }], 'origin/main');
    expect(words).toEqual([
      'design-baseline.json allows 3 colour in a.css, more than the 2 on origin/main. The baseline may only go down: take the value from the tokens instead (or a "design-ok: <the value> <why>" comment for one that must stay).',
    ]);
    expect(describeBaselineGrowth([])).toEqual([]);
  });
});
