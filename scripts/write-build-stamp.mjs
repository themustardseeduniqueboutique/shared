#!/usr/bin/env node
/**
 * Writes dist/build-stamp.json: the commit of shared this build was made from (M-05, QC Q24). The
 * api, the back office and the register compare it with the commit their package.json pins
 * (`@boutique/shared/install-check`), so an install that kept an older build is caught before it
 * runs, instead of quietly running old code. Runs last in `npm run build` (and so in `prepare`).
 *
 * Where the commit comes from, in order:
 *  1. build-commit.txt. GitHub fills it in when it makes the archive of a commit (.gitattributes:
 *     export-subst), and that archive is what npm installs a `github:` dependency from.
 *  2. The git repository of this very folder: a checkout, or npm's fallback (a git clone). Only when
 *     git says this folder is the top of that repository: a repository in a folder above (a home
 *     folder kept in git) must never answer for it.
 *  3. Neither: commit null. The apps refuse such a build, since they can't tell which one it is.
 * `uncommittedChanges` is true when 2. found changes to what the build reads (src, scripts, package
 * and tsconfig files). No time is written: the same commit builds the same files.
 *
 * Usage: node scripts/write-build-stamp.mjs [folder] [out-file]   (both default to this package)
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url)));
const out = resolve(process.argv[3] ?? join(root, 'dist', 'build-stamp.json'));
const SHA = /^[0-9a-f]{40}$/;
const BUILD_INPUTS = ['src', 'scripts', 'package.json', 'tsconfig.json', 'tsconfig.build.json'];

function fromArchive() {
  const file = join(root, 'build-commit.txt');
  if (!existsSync(file)) return null;
  const text = readFileSync(file, 'utf8').trim();
  return SHA.test(text) ? text : null;
}

function git(args) {
  // Only this folder decides: a GIT_DIR or GIT_WORK_TREE set around the build would point git elsewhere.
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_CEILING_DIRECTORIES']) delete env[k];
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env }).trim();
}

function fromGit() {
  try {
    if (realpathSync(git(['rev-parse', '--show-toplevel'])) !== realpathSync(root)) return null;
    const commit = git(['rev-parse', 'HEAD']);
    if (!SHA.test(commit)) return null;
    const inputs = BUILD_INPUTS.filter((p) => existsSync(join(root, p)));
    const changed = git(['status', '--porcelain', '--', ...inputs]) !== '';
    return { commit, uncommittedChanges: changed };
  } catch {
    return null; // git isn't installed, or this folder isn't in a repository
  }
}

const archived = fromArchive();
const viaGit = archived ? null : fromGit();
const stamp = archived
  ? { commit: archived, from: 'archive', uncommittedChanges: false }
  : viaGit
    ? { commit: viaGit.commit, from: 'git', uncommittedChanges: viaGit.uncommittedChanges }
    : { commit: null, from: 'unknown', uncommittedChanges: false };
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(stamp, null, 2)}\n`);
