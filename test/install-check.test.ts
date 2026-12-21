import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkSharedInstall, pinnedSharedCommit, sharedCheckReport } from '../src/install-check.js';

/**
 * M-05 (QC Q24): the build writes which commit it was made from, and each app compares that with
 * the commit its package.json pins before it starts or builds. Made-up commits and folders only.
 */

const repo = resolve(__dirname, '..');
const stampScript = join(repo, 'scripts', 'write-build-stamp.mjs');
const A = 'a'.repeat(40);
const B = '0123456789abcdef0123456789abcdef01234567';
/** Each made-up folder, removed when the tests end (UN-84: each run left them behind). */
const made: string[] = [];
const tmp = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `shared-m05-${name}-`));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A pretend app folder pinned to `spec`, and a stamp file beside it. */
function app(spec: string | null, stamp?: object | string) {
  const dir = tmp('app');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'pretend', dependencies: spec ? { '@boutique/shared': spec } : {} }));
  const stampFile = join(dir, 'build-stamp.json');
  if (stamp !== undefined) writeFileSync(stampFile, typeof stamp === 'string' ? stamp : JSON.stringify(stamp));
  return { dir, stampFile };
}
const pin = (sha: string) => `github:themustardseeduniqueboutique/shared#${sha}`;
const env = {};

describe('checkSharedInstall: the pinned commit against the installed build', () => {
  it('the same commit, built from GitHub archive: ok', () => {
    const a = app(pin(A), { commit: A, from: 'archive', uncommittedChanges: false });
    expect(checkSharedInstall(a.dir, { stampFile: a.stampFile, env })).toEqual({ ok: true, pinned: A, installed: A, problem: null });
  });

  it('another commit (an install that kept an older build): refused, both commits named and the fix given', () => {
    const a = app(pin(A), { commit: B, from: 'archive', uncommittedChanges: false });
    const r = checkSharedInstall(a.dir, { stampFile: a.stampFile, env });
    expect(r).toMatchObject({ ok: false, pinned: A, installed: B });
    expect(r.problem).toContain('is commit 0123456, but package.json pins aaaaaaa');
    expect(r.problem).toContain('delete the folder node_modules/@boutique/shared and run npm install again');
    expect(r.problem).toContain('"Which shared is installed" in OPERATIONS');
  });

  it('no stamp (a build older than M-05), a stamp that names no commit, or one built with changes not committed: refused', () => {
    const none = app(pin(A));
    expect(checkSharedInstall(none.dir, { stampFile: none.stampFile, env })).toMatchObject({ ok: false, installed: null, problem: expect.stringContaining('no build stamp') });
    for (const stamp of [{ commit: null, from: 'unknown', uncommittedChanges: false }, { commit: 'not-a-commit' }, 'not json']) {
      const a = app(pin(A), stamp);
      expect(checkSharedInstall(a.dir, { stampFile: a.stampFile, env }), JSON.stringify(stamp)).toMatchObject({ ok: false, installed: null });
    }
    const dirty = app(pin(A), { commit: A, from: 'git', uncommittedChanges: true });
    expect(checkSharedInstall(dirty.dir, { stampFile: dirty.stampFile, env })).toMatchObject({ ok: false, installed: A, problem: expect.stringContaining('not committed') });
  });

  it('an app pinned to a folder, a tag or a branch has nothing exact to compare: ok', () => {
    for (const spec of ['file:../shared', 'github:themustardseeduniqueboutique/shared#v0.1.0', 'github:themustardseeduniqueboutique/shared#main', null]) {
      const a = app(spec, { commit: B, from: 'git', uncommittedChanges: false });
      expect(checkSharedInstall(a.dir, { stampFile: a.stampFile, env }), String(spec)).toEqual({ ok: true, pinned: null, installed: null, problem: null });
    }
  });

  it("a package.json that can't be read: refused", () => {
    const dir = tmp('nopkg');
    expect(checkSharedInstall(dir, { stampFile: join(dir, 'x.json'), env })).toMatchObject({ ok: false, problem: expect.stringContaining("Can't read") });
  });

  it('SHARED_INSTALL_CHECK=warn lets a mismatch through, still saying what is wrong', () => {
    const a = app(pin(A), { commit: B, from: 'archive', uncommittedChanges: false });
    const r = checkSharedInstall(a.dir, { stampFile: a.stampFile, env: { SHARED_INSTALL_CHECK: 'warn' } });
    expect(r).toMatchObject({ ok: true, pinned: A, installed: B });
    expect(r.problem).toContain('SHARED_INSTALL_CHECK=warn');
  });

  it('reads the pin from dependencies or devDependencies, exactly 40 hex digits', () => {
    expect(pinnedSharedCommit({ devDependencies: { '@boutique/shared': pin(B) } })).toBe(B);
    expect(pinnedSharedCommit({ dependencies: { '@boutique/shared': pin(A.slice(0, 39)) } })).toBeNull();
    expect(pinnedSharedCommit({ dependencies: { '@boutique/shared': pin(A.toUpperCase()) } })).toBeNull();
  });
});

describe('sharedCheckReport: what boutique-shared-check prints and how it exits', () => {
  it('a match: one line naming the commit, exit 0', () => {
    expect(sharedCheckReport({ ok: true, pinned: A, installed: A, problem: null })).toEqual({
      exitCode: 0,
      out: 'boutique-shared-check: @boutique/shared aaaaaaa is installed, the commit package.json pins.',
      err: null,
    });
  });

  it('refused: the problem on stderr, exit 1; let through by SHARED_INSTALL_CHECK=warn: the problem, exit 0', () => {
    const a = app(pin(A), { commit: B, from: 'archive', uncommittedChanges: false });
    const refused = sharedCheckReport(checkSharedInstall(a.dir, { stampFile: a.stampFile, env }));
    expect(refused).toMatchObject({ exitCode: 1, out: null });
    expect(refused.err).toMatch(/^boutique-shared-check: The installed @boutique\/shared is commit 0123456/);
    const warned = sharedCheckReport(checkSharedInstall(a.dir, { stampFile: a.stampFile, env: { SHARED_INSTALL_CHECK: 'warn' } }));
    expect(warned).toMatchObject({ exitCode: 0, out: null, err: expect.stringContaining('Let through') });
  });

  it('no exact pin: nothing printed, exit 0', () => {
    expect(sharedCheckReport({ ok: true, pinned: null, installed: null, problem: null })).toEqual({ exitCode: 0, out: null, err: null });
  });
});

describe('write-build-stamp.mjs: which commit a build was made from', () => {
  const git = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.email=test@example.com', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  const stampOf = (dir: string) => {
    const out = join(dir, 'out', 'build-stamp.json');
    execFileSync(process.execPath, [stampScript, dir, out]);
    return JSON.parse(readFileSync(out, 'utf8'));
  };
  /** A pretend shared folder: build-commit.txt as given, and some source. */
  const folder = (commitFile: string, under?: string) => {
    const dir = under ? join(under, 'shared') : tmp('build');
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'build-commit.txt'), commitFile);
    writeFileSync(join(dir, '.gitattributes'), 'build-commit.txt export-subst\n');
    writeFileSync(join(dir, '.gitignore'), 'out/\n');
    writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(dir, 'package-lock.json'), '{}\n');
    return dir;
  };

  it("from GitHub's archive: build-commit.txt holds the commit", () => {
    expect(stampOf(folder(`${B}\n`))).toEqual({ commit: B, from: 'archive', uncommittedChanges: false });
  });

  it('git archive fills build-commit.txt in (export-subst), so an archive builds a stamp with its own commit', () => {
    const dir = folder('$Format:%H$\n');
    git(dir, 'init', '-q');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'one');
    const head = git(dir, 'rev-parse', 'HEAD');
    const unpacked = tmp('archive');
    execFileSync('sh', ['-c', `git -C "${dir}" archive HEAD | tar -x -C "${unpacked}"`]);
    expect(readFileSync(join(unpacked, 'build-commit.txt'), 'utf8').trim()).toBe(head);
    expect(stampOf(unpacked)).toEqual({ commit: head, from: 'archive', uncommittedChanges: false });
  });

  it("from a checkout (or npm's git clone): HEAD, and whether the source has changes not committed", () => {
    const dir = folder('$Format:%H$\n');
    git(dir, 'init', '-q');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'one');
    const head = git(dir, 'rev-parse', 'HEAD');
    expect(stampOf(dir)).toEqual({ commit: head, from: 'git', uncommittedChanges: false });
    // npm's install rewriting the lock file isn't a source change.
    writeFileSync(join(dir, 'package-lock.json'), '{"lockfileVersion":3}\n');
    expect(stampOf(dir).uncommittedChanges).toBe(false);
    writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 2;\n');
    expect(stampOf(dir)).toEqual({ commit: head, from: 'git', uncommittedChanges: true });
    git(dir, 'checkout', '-q', '--', 'src/a.ts');
    writeFileSync(join(dir, 'src', 'new.ts'), 'export const n = 1;\n');
    expect(stampOf(dir).uncommittedChanges).toBe(true);
  });

  it('a git repository in a folder above never answers for it, and no git at all: commit null', () => {
    const parent = tmp('parent');
    git(parent, 'init', '-q');
    writeFileSync(join(parent, 'home.txt'), 'a home folder kept in git\n');
    git(parent, 'add', '.');
    git(parent, 'commit', '-q', '-m', 'home');
    expect(stampOf(folder('$Format:%H$\n', parent))).toEqual({ commit: null, from: 'unknown', uncommittedChanges: false });
    expect(stampOf(folder('$Format:%H$\n'))).toEqual({ commit: null, from: 'unknown', uncommittedChanges: false });
  });

  it('this repository keeps the placeholder, marked for GitHub to fill in', () => {
    expect(readFileSync(join(repo, 'build-commit.txt'), 'utf8')).toBe('$Format:%H$\n');
    expect(readFileSync(join(repo, '.gitattributes'), 'utf8')).toMatch(/^build-commit\.txt export-subst$/m);
    expect(JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).scripts.build).toMatch(/node scripts\/write-build-stamp\.mjs$/);
  });
});
