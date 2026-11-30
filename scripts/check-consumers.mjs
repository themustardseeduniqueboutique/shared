#!/usr/bin/env node
/**
 * Does THIS shared checkout break the apps that use it?
 *
 * Builds shared, then typechecks each consumer (../api, ../pos, ../backoffice by default) against
 * this build instead of the version it pins. Run it before pushing shared:
 *
 *   npm run check:consumers                  # siblings ../api ../pos ../backoffice
 *   npm run check:consumers -- ../api        # just one
 *
 * Why: a shared change that adds a required field or a new member to a union/list/Record that a
 * consumer handles exhaustively stops that consumer building as soon as anyone moves its pin, and
 * blocks every agent whose own work needs the newer shared (it happened twice on 2026-11-30:
 * e7b2556 and f1990fa). The briefing rule is "a shared change must never stop api, pos or backoffice
 * building against shared main"; this is that rule as a command.
 *
 * Each consumer's own node_modules/@boutique/shared is swapped for this build only while its
 * typecheck runs, then put back exactly (also on Ctrl-C). Consumers are checked as they are checked
 * out: run it with them on a clean main (or on the branch you will push together with shared).
 */
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const here = resolve(new URL('..', import.meta.url).pathname);
const args = process.argv.slice(2);
const consumers = (args.length ? args : ['../api', '../pos', '../backoffice']).map((p) => resolve(here, p));

function run(cmd, cwd) {
  try {
    return { ok: true, out: execSync(cmd, { cwd, stdio: 'pipe', encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }) };
  } catch (e) {
    return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

console.log(`Building shared (${here})...`);
const built = run('npm run -s build', here);
if (!built.ok) {
  console.error(built.out);
  console.error('shared itself does not build; fix that first.');
  process.exit(1);
}

let pending = null; // { target, backup } while a consumer has the swapped copy
function restore() {
  if (!pending) return;
  const { target, backup } = pending;
  rmSync(target, { recursive: true, force: true });
  renameSync(backup, target);
  rmSync(dirname(backup), { recursive: true, force: true }); // the now-empty temp folder
  pending = null;
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { restore(); process.exit(130); });

const results = [];
for (const dir of consumers) {
  const name = basename(dir);
  const target = join(dir, 'node_modules', '@boutique', 'shared');
  if (!existsSync(join(dir, 'package.json')) || !existsSync(target)) {
    results.push({ name, status: 'skipped', detail: `no ${existsSync(dir) ? 'node_modules/@boutique/shared (run npm install there)' : 'checkout'} at ${dir}` });
    continue;
  }
  const backup = join(mkdtempSync(join(tmpdir(), 'shared-check-')), 'shared');
  renameSync(target, backup);
  pending = { target, backup };
  try {
    cpSync(join(here, 'dist'), join(target, 'dist'), { recursive: true });
    cpSync(join(here, 'package.json'), join(target, 'package.json'));
    process.stdout.write(`Typechecking ${name} against this shared... `);
    const r = run('npm run -s typecheck', dir);
    console.log(r.ok ? 'ok' : 'FAILS');
    results.push({ name, status: r.ok ? 'ok' : 'fails', detail: r.ok ? '' : r.out.trim().split('\n').slice(0, 40).join('\n') });
  } finally {
    restore();
  }
}

console.log('');
for (const r of results) {
  console.log(`${r.status === 'ok' ? 'ok     ' : r.status === 'fails' ? 'FAILS  ' : 'skipped'} ${r.name}${r.status === 'skipped' ? ` (${r.detail})` : ''}`);
  if (r.status === 'fails') console.log(r.detail.replace(/^/gm, '    '));
}
const failed = results.filter((r) => r.status === 'fails');
if (failed.length) {
  console.log(`\nThis shared breaks ${failed.map((r) => r.name).join(', ')}. Make the change backward compatible (optional field,`);
  console.log('or hold the union/list addition) or push it together with the consumer change: see the briefing.');
  process.exit(1);
}
if (results.every((r) => r.status === 'skipped')) {
  console.log('\nNo consumer checked out next to shared: nothing was verified.');
  process.exit(2);
}
