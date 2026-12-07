import { describe, expect, it } from 'vitest';
import { compareDesignBaseline, countDesignFindings, describeDesignComparison, scanDesignSource, type DesignFinding } from '../src/index.js';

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
    ].join('\n');
    expect(scanDesignSource('b.css', css, { oldVariables: ['muted'] })).toEqual([]);
  });

  it('skips a line marked "design-ok:" (only that line)', () => {
    const css = ['.mask { color: #000; } /* design-ok: mask alpha */', '.x { color: #000; }'].join('\n');
    expect(texts(scanDesignSource('c.css', css))).toEqual(['2:colour:#000']);
  });

  it('does not take a mask or a selector for a colour', () => {
    const css = '.m { mask-image: linear-gradient(to bottom, transparent, #000 2em); }\n#top, .tabs:focus-visible { outline-offset: -4px; }';
    expect(scanDesignSource('d.css', css)).toEqual([]);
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

  it('passes token use, routes, receipt numbers, comments and regular expressions', () => {
    const ts = [
      "// The brand pink is #FB5FAB: tokens only.",
      "/* style={{ color: '#fff' }} */",
      "const route = '#/customers';",
      "const label = `Receipt #${n}`;",
      "const note = 'Check #1234 paid';",
      "const re = /['\"#fff]/;",
      "const a = <span style={{ color: 'var(--color-accent)', fontSize: 'var(--font-size-small)' }}>Don't stop</span>;",
      "const win = new BrowserWindow({ backgroundColor: COLOR_TOKENS.bg });",
      "const size = { fontSize: size };",
      "const html = `<p>${a}</p>`; const q = x < 2 ? '</b>' : '';",
      "const group = { name: 'Favourites', color: 'pink', keys: [] };",
    ].join('\n');
    expect(scanDesignSource('b.tsx', ts, { oldVariables: ['muted'] })).toEqual([]);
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
    const c = compareDesignBaseline([...found('a.css', 'colour', 3), ...found('new.tsx', 'font-size', 1)], { 'a.css': { colour: 2 } });
    expect(c.over.map((o) => [o.file, o.kind, o.allowed, o.found.length])).toEqual([
      ['a.css', 'colour', 2, 3],
      ['new.tsx', 'font-size', 0, 1],
    ]);
    const words = describeDesignComparison(c);
    expect(words[0]).toMatch(/^a\.css: 3 hard-coded colours, the baseline allows 2\. Use a colour token/);
    expect(words).toContain('  line 1: #0');
    expect(words.join('\n')).toMatch(/new\.tsx: 1 hard-coded font size, the baseline allows 0\. Use a size token/);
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
});
