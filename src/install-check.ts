/**
 * Is the installed @boutique/shared the commit this app pins? (M-05, QC Q24)
 *
 * npm has been seen to record a newer pin in node_modules while keeping the older build's files
 * (QC Q24: three times with a loud build failure, once with nothing failing at all). So each app
 * checks before it builds or tests (`boutique-shared-check` as npm's `prebuild` and `pretest`; each
 * app builds at the end of `npm install`, so an install checks too), and the api also checks each
 * time it starts (it answers 503 with the problem until it's fixed): Hostinger starts it from its
 * entry file, so no npm `prestart` would run there.
 *
 * Node only. Imported as `@boutique/shared/install-check`, never from the package's main entry: the
 * back office and the register's screens run in a browser.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** dist/build-stamp.json, written by scripts/write-build-stamp.mjs. */
export interface SharedBuildStamp {
  /** The commit the build was made from; null when the build couldn't tell. */
  commit: string | null;
  /** archive: GitHub's archive of the commit (how npm installs it); git: a checkout or a clone. */
  from: 'archive' | 'git' | 'unknown';
  /** Built from a checkout whose source had changes not committed. */
  uncommittedChanges: boolean;
}

export interface SharedInstallCheck {
  /** False when the installed build isn't the pinned commit, or can't be told apart from another. */
  ok: boolean;
  pinned: string | null;
  installed: string | null;
  /** What is wrong and how to fix it, in plain words; null when nothing is. */
  problem: string | null;
}

/** Set to `warn` to let a mismatch through with a warning: testing against a shared build not pushed yet. */
export const SHARED_INSTALL_CHECK_ENV = 'SHARED_INSTALL_CHECK';

const SHA = /^[0-9a-f]{40}$/;
const short = (sha: string) => sha.slice(0, 7);
const FIX =
  'To fix it, delete the folder node_modules/@boutique/shared and run npm install again. ' +
  'On Hostinger, see "Which shared is installed" in OPERATIONS §2.';

type PackageJson = { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

/** The exact commit a package.json pins `@boutique/shared` to; null for a folder, a tag or a branch. */
export function pinnedSharedCommit(pkg: PackageJson): string | null {
  const spec = pkg.dependencies?.['@boutique/shared'] ?? pkg.devDependencies?.['@boutique/shared'];
  const m = spec?.match(/#([0-9a-f]{40})$/);
  return m?.[1] ?? null;
}

/**
 * Compares the pin in `appDir`'s package.json with the stamp of the build installed beside this
 * file (`stampFile` for tests). An app pinned to a folder, a tag or a branch has nothing exact to
 * compare: ok.
 */
export function checkSharedInstall(
  appDir: string,
  opts: { stampFile?: string; env?: Record<string, string | undefined> } = {},
): SharedInstallCheck {
  const env = opts.env ?? process.env;
  const answer = (problem: string | null, pinned: string | null, installed: string | null): SharedInstallCheck => {
    if (problem && env[SHARED_INSTALL_CHECK_ENV] === 'warn') {
      return { ok: true, pinned, installed, problem: `${problem} (Let through: ${SHARED_INSTALL_CHECK_ENV}=warn.)` };
    }
    return { ok: problem === null, pinned, installed, problem };
  };

  let pkg: PackageJson;
  try {
    pkg = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')) as PackageJson;
  } catch {
    return answer(`Can't read ${join(appDir, 'package.json')}, so can't tell which @boutique/shared this app pins.`, null, null);
  }
  const pinned = pinnedSharedCommit(pkg);
  if (!pinned) return answer(null, null, null);

  let stamp: Partial<SharedBuildStamp>;
  try {
    const file = opts.stampFile ?? fileURLToPath(new URL('./build-stamp.json', import.meta.url));
    stamp = JSON.parse(readFileSync(file, 'utf8')) as Partial<SharedBuildStamp>;
  } catch {
    return answer(`The installed @boutique/shared has no build stamp, so it is older than the commit package.json pins (${short(pinned)}). ${FIX}`, pinned, null);
  }
  const installed = typeof stamp.commit === 'string' && SHA.test(stamp.commit) ? stamp.commit : null;
  if (!installed) {
    return answer(`The installed @boutique/shared can't say which commit it was built from, so it can't be checked against the pin (${short(pinned)}). ${FIX}`, pinned, null);
  }
  if (installed !== pinned) {
    return answer(`The installed @boutique/shared is commit ${short(installed)}, but package.json pins ${short(pinned)}: the install kept another build. ${FIX}`, pinned, installed);
  }
  if (stamp.uncommittedChanges === true) {
    return answer(`The installed @boutique/shared was built from a copy of shared with changes not committed, not from commit ${short(pinned)} as pinned. ${FIX}`, pinned, installed);
  }
  return answer(null, pinned, installed);
}

/**
 * What `boutique-shared-check` prints and how it exits: the problem on stderr and exit 1 when the
 * install is refused; the problem on stderr and exit 0 when SHARED_INSTALL_CHECK=warn lets it
 * through; one line on stdout naming the commit when it matches, so a build or deploy log shows the
 * check ran; nothing when the app pins no exact commit.
 */
export function sharedCheckReport(result: SharedInstallCheck): { exitCode: 0 | 1; out: string | null; err: string | null } {
  if (result.problem) return { exitCode: result.ok ? 0 : 1, out: null, err: `boutique-shared-check: ${result.problem}` };
  if (result.installed) {
    return { exitCode: 0, out: `boutique-shared-check: @boutique/shared ${short(result.installed)} is installed, the commit package.json pins.`, err: null };
  }
  return { exitCode: result.ok ? 0 : 1, out: null, err: null };
}
