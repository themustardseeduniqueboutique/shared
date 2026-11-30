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
 * typecheck runs, then put back exactly (also on Ctrl-C, kill, or a closed terminal). The original is
 * parked beside it (node_modules/@boutique/.shared-check-backup: same disk, so moving it back is a
 * rename); if a run is killed outright (SIGKILL, a crash), the next run puts it back before anything
 * else. Consumers are checked as they are checked out: run it with them on a clean main (or on the
 * branch you will push together with shared), and not while their own tests or builds are running.
 *
 * CHECK_CONSUMERS_NO_BUILD=1 skips building shared (tests; dist must already be built), and
 * CHECK_CONSUMERS_DIST points at another dist (tests).
 */
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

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

/** Where a consumer's own copy waits while the check runs (beside it: same disk, so a plain rename). */
const backupOf = (target) => join(target, '..', '.shared-check-backup');
/** Written into every swapped copy first, so a later run knows the copy there is ours, not a reinstall. */
const SWAP_MARK = '.check-consumers-swap';
const distDir = process.env.CHECK_CONSUMERS_DIST ?? join(here, 'dist');

// A run killed outright (SIGKILL, a crash) left a consumer's own copy parked. Put it back first when
// what sits in its place is our swapped copy (or nothing); if the consumer was reinstalled since,
// touch nothing and say exactly what to do.
let stranded = false;
for (const dir of consumers) {
  const target = join(dir, 'node_modules', '@boutique', 'shared');
  const backup = backupOf(target);
  if (!existsSync(backup)) continue;
  if (!existsSync(target) || existsSync(join(target, SWAP_MARK))) {
    rmSync(target, { recursive: true, force: true });
    renameSync(backup, target);
    console.log(`Put back ${basename(dir)}'s own @boutique/shared (an interrupted run had left the checked build in its place).`);
  } else {
    stranded = true;
    console.error(`${basename(dir)}: a copy of @boutique/shared parked by an interrupted run is at ${backup},`);
    console.error(`but ${target} has been reinstalled since. If ${basename(dir)} builds, remove the parked copy:`);
    console.error(`  rm -rf "${backup}"`);
    console.error(`or put the parked copy back instead:  rm -rf "${target}" && mv "${backup}" "${target}"`);
  }
}
if (stranded) process.exit(2);

if (process.env.CHECK_CONSUMERS_NO_BUILD !== '1') {
  console.log(`Building shared (${here})...`);
  const built = run('npm run -s build', here);
  if (!built.ok) {
    console.error(built.out);
    console.error('shared itself does not build; fix that first.');
    process.exit(1);
  }
}

let pending = null; // { target, backup } while a consumer has the swapped copy
function restore() {
  if (!pending) return;
  const { target, backup } = pending;
  rmSync(target, { recursive: true, force: true });
  renameSync(backup, target);
  pending = null;
}
// A listener also stops the default "end at once" for SIGHUP (a closed terminal), which left the swap behind.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restore(); process.exit(130); });

const results = [];
for (const dir of consumers) {
  const name = basename(dir);
  const target = join(dir, 'node_modules', '@boutique', 'shared');
  if (!existsSync(join(dir, 'package.json')) || !existsSync(target)) {
    results.push({ name, status: 'skipped', detail: `no ${existsSync(dir) ? 'node_modules/@boutique/shared (run npm install there)' : 'checkout'} at ${dir}` });
    continue;
  }
  const backup = backupOf(target);
  renameSync(target, backup);
  pending = { target, backup };
  try {
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, SWAP_MARK), 'Swapped in by shared scripts/check-consumers.mjs; the next run puts the own copy back.\n');
    cpSync(distDir, join(target, 'dist'), { recursive: true });
    cpSync(join(here, 'package.json'), join(target, 'package.json'));
    process.stdout.write(`Typechecking ${name} against this shared... `);
    const r = run('npm run -s typecheck', dir);
    console.log(r.ok ? 'ok' : 'FAILS');
    results.push({ name, status: r.ok ? 'ok' : 'fails', detail: r.ok ? '' : r.out.trim().split('\n').slice(0, 40).join('\n') });
  } catch (err) {
    // Copying the build failed (disk full, no dist...): the consumer gets its own copy back below.
    results.push({ name, status: 'fails', detail: `the check could not run: ${err instanceof Error ? err.message : String(err)}` });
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
