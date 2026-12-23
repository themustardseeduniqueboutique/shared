import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

/**
 * This repo is public. A security finding's id (S, a number, a dash, a number) belongs in the private repos: here a
 * comment or a test's name says in words what the code does.
 */
const repo = resolve(__dirname, '..');
const FINDING_ID = /\bS\d+-\d+/;

function files(at: string): string[] {
  if (statSync(at).isFile()) return [at];
  return readdirSync(at).flatMap((name) => files(join(at, name)));
}

describe('what a public repo must not name', () => {
  it('no security finding ids in the source, the tests, the scripts or the notes', () => {
    const named = ['src', 'test', 'scripts', 'README.md', 'AGENTS.md', 'CLAUDE.md']
      .flatMap((p) => files(join(repo, p)))
      .flatMap((file) =>
        readFileSync(file, 'utf8')
          .split('\n')
          .flatMap((line, i) => (FINDING_ID.test(line) ? [`${relative(repo, file)}:${i + 1}`] : [])),
      );
    expect(named).toEqual([]);
  });

  it('knows one when it sees one', () => {
    expect(FINDING_ID.test(['S1', '86'].join('-'))).toBe(true);
    expect(FINDING_ID.test('UN-86, D128 and SKU-S1')).toBe(false);
  });
});
