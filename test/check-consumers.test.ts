import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * scripts/check-consumers.mjs swaps each consumer's node_modules/@boutique/shared for this build
 * while the consumer typechecks. Whatever happens, the consumer must end with its own copy back:
 * after a closed terminal (SIGHUP, which used to end the run with the swap left behind) and after a
 * run killed outright (the next run puts the parked copy back first). QC round 6.
 */

const repo = resolve(__dirname, '..');
const script = join(repo, 'scripts', 'check-consumers.mjs');

/** The pretend consumers' folders, removed when the tests end (UN-84: each run left them behind). */
const made: string[] = [];
afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A pretend consumer: its own @boutique/shared copy, and a typecheck that takes `ms`. */
function consumer(ms: number) {
  const dir = mkdtempSync(join(tmpdir(), 'qc-consumer-'));
  made.push(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'pretend', scripts: { typecheck: `node -e "setTimeout(() => {}, ${ms})"` } }));
  const own = join(dir, 'node_modules', '@boutique', 'shared');
  mkdirSync(join(own, 'dist'), { recursive: true });
  writeFileSync(join(own, 'package.json'), '{"name":"@boutique/shared","version":"own"}');
  writeFileSync(join(own, 'dist', 'own.js'), 'export const mine = 1;');
  return { dir, own };
}
const isOwn = (own: string) => existsSync(join(own, 'dist', 'own.js')) && readFileSync(join(own, 'package.json'), 'utf8').includes('"own"');
const parked = (own: string) => existsSync(join(own, '..', '.shared-check-backup'));

beforeAll(() => {
  if (!existsSync(join(repo, 'dist', 'index.js'))) execSync('npm run -s build', { cwd: repo, stdio: 'pipe' });
}, 120_000);

describe('check:consumers always puts the consumer back', () => {
  it('a closed terminal (SIGHUP) in the middle of a typecheck', async () => {
    const { dir, own } = consumer(4000);
    const child = spawn(process.execPath, [script, dir], { cwd: repo, env: { ...process.env, CHECK_CONSUMERS_NO_BUILD: '1' } });
    let out = '';
    child.stdout.on('data', (d) => (out += String(d)));
    await new Promise<void>((ok) => {
      const t = setInterval(() => {
        if (out.includes('Typechecking')) {
          clearInterval(t);
          ok();
        }
      }, 50);
    });
    expect(isOwn(own)).toBe(false); // swapped while it runs
    child.kill('SIGHUP');
    await new Promise((ok) => child.on('exit', ok));
    expect(isOwn(own)).toBe(true);
    expect(parked(own)).toBe(false);
  }, 60_000);

  it('a run killed outright leaves the copy parked; the next run puts it back first', async () => {
    const { dir, own } = consumer(4000);
    const child = spawn(process.execPath, [script, dir], { cwd: repo, env: { ...process.env, CHECK_CONSUMERS_NO_BUILD: '1' } });
    let out = '';
    child.stdout.on('data', (d) => (out += String(d)));
    await new Promise<void>((ok) => {
      const t = setInterval(() => {
        if (out.includes('Typechecking')) {
          clearInterval(t);
          ok();
        }
      }, 50);
    });
    child.kill('SIGKILL');
    await new Promise((ok) => child.on('exit', ok));
    expect(isOwn(own)).toBe(false);
    expect(parked(own)).toBe(true);
    // Next run (a quick typecheck this time): the consumer's own copy is back before anything else, and after.
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'pretend', scripts: { typecheck: 'node -e ""' } }));
    const again = execSync(`"${process.execPath}" "${script}" "${dir}"`, { cwd: repo, env: { ...process.env, CHECK_CONSUMERS_NO_BUILD: '1' }, encoding: 'utf8' });
    expect(again).toContain('Put back ');
    expect(isOwn(own)).toBe(true);
    expect(parked(own)).toBe(false);
  }, 60_000);

  it('copying the build fails (no dist): the consumer gets its own copy back and the run says why', () => {
    const { dir, own } = consumer(0);
    let code = 0;
    let out = '';
    try {
      execSync(`"${process.execPath}" "${script}" "${dir}"`, { cwd: repo, env: { ...process.env, CHECK_CONSUMERS_NO_BUILD: '1', CHECK_CONSUMERS_DIST: join(dir, 'no-such-dist') }, encoding: 'utf8', stdio: 'pipe' });
    } catch (e) {
      code = (e as { status: number }).status;
      out = String((e as { stdout: string }).stdout);
    }
    expect(code).toBe(1);
    expect(out).toContain('the check could not run');
    expect(isOwn(own)).toBe(true);
    expect(parked(own)).toBe(false);
  }, 60_000);

  it('a parked copy, but the consumer was reinstalled since: nothing is touched and the exact commands are printed', () => {
    const { dir, own } = consumer(0);
    // What a killed run leaves, then `npm install` in the consumer (a fresh copy, no swap mark).
    const parkedCopy = join(own, '..', '.shared-check-backup');
    mkdirSync(join(parkedCopy, 'dist'), { recursive: true });
    writeFileSync(join(parkedCopy, 'package.json'), '{"name":"@boutique/shared","version":"old"}');
    let code = 0;
    let err = '';
    try {
      execSync(`"${process.execPath}" "${script}" "${dir}"`, { cwd: repo, env: { ...process.env, CHECK_CONSUMERS_NO_BUILD: '1' }, encoding: 'utf8', stdio: 'pipe' });
    } catch (e) {
      code = (e as { status: number }).status;
      err = String((e as { stderr: string }).stderr);
    }
    expect(code).toBe(2);
    expect(err).toContain(`rm -rf "${parkedCopy}"`);
    expect(isOwn(own)).toBe(true);
    expect(parked(own)).toBe(true);
  }, 60_000);
});
