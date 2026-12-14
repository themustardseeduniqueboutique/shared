import { describe, expect, it } from 'vitest';
import { REGISTER_HELP, STAFF_QUICK_START, buildGuide, checkHelp, type HelpTopic } from '../src/index.js';

/**
 * The glossary's words (pos docs/glossary.md), the ones the register's screens use, so the help says
 * what the screen says: "All sent" and "Send now", not "Synced" and "Sync now"; Day so far and the day
 * closing, not X and Z reports. Erply's own name in brackets after ours ("(Erply calls it the
 * X-report)") is fine: it helps staff who know Erply find the new word. (The register and the back
 * office check their own screens the same way.)
 */
const NOT_WORDS: [RegExp, string][] = [
  [/\btransactions?\b/i, 'receipts (or sales)'],
  [/\bon hand\b/i, 'in stock'],
  [/\bvariants?\b/i, 'item'],
  [/\bmarkdowns?\b/i, 'a lower price or a promotion'],
  [/\b(?:un)?synced\b|\bsync(?:s|ing)?\b/i, 'sent / waiting to send'],
  [/\b[XZ][ -]reports?\b/, 'Day so far / the day closing'],
  [/\bswap(?:s|ped|ping)?\b/i, 'exchange, or replace'],
  [/\b(?:the )?cloud\b/i, 'the server'],
  [/\btills?\b/i, 'register'],
];
const helpTexts = (topics: HelpTopic[]) => topics.flatMap((t) => [t.title, t.purpose, ...t.tasks.flatMap((k) => [k.title, ...k.steps]), ...(t.where ?? []), ...(t.manager ?? [])]);
const ours = (s: string) => s.replace(/\(Erply calls (?:it|them) [^)]*\)/g, '');
const oldWords = (topics: HelpTopic[]) =>
  helpTexts(topics)
    .map(ours)
    .flatMap((s) => NOT_WORDS.filter(([re]) => re.test(s)).map(([re, use]) => `"${s.match(re)![0]}" (use ${use}): ${s.slice(0, 90)}`));

describe('register help', () => {
  it("uses the glossary's words, as the register's screens do (U-03, U-04)", () => {
    expect(oldWords(REGISTER_HELP)).toEqual([]);
    const g = buildGuide(STAFF_QUICK_START, REGISTER_HELP);
    expect([g.title, g.intro, ...g.sections.map((x) => x.heading)].filter((s) => NOT_WORDS.some(([re]) => re.test(s)))).toEqual([]);
  });

  it('the glossary check finds the old words (the control)', () => {
    const old: HelpTopic = {
      id: 'x',
      title: 'Check the top bar',
      purpose: 'The top bar says Synced.',
      tasks: [{ id: 'a', title: 'A', steps: ['Tap Sync now.', 'The Z report prints.', 'The day closing prints (Erply calls it the X-report).'] }],
    };
    expect(oldWords([old])).toEqual([
      '"Synced" (use sent / waiting to send): The top bar says Synced.',
      '"Sync" (use sent / waiting to send): Tap Sync now.',
      '"Z report" (use Day so far / the day closing): The Z report prints.',
    ]);
  });

  it('every topic is complete: 3 to 5 tasks with steps, links that exist, a guide that builds', () => {
    expect(checkHelp(REGISTER_HELP, [STAFF_QUICK_START])).toEqual([]);
  });

  it('covers every register screen and the panels opened from Sell', () => {
    const ids = REGISTER_HELP.map((t) => t.id);
    for (const id of ['setup', 'login', 'sell', 'returns', 'gift-cards', 'layaways', 'customers', 'more', 'receipts', 'day', 'settings']) expect(ids).toContain(id);
  });

  it('the staff quick-start has the first-day steps in order', () => {
    const g = buildGuide(STAFF_QUICK_START, REGISTER_HELP);
    expect(g.title).toBe('Your first day at the register');
    expect(g.sections.map((s) => s.heading)).toEqual(['Sign in', 'Open the day', 'Sell', 'Discounts', "The customer's screen", 'Gift cards', 'Layaways', 'Returns and exchanges', 'Close the day']);
    expect(g.sections.every((s) => s.tasks.length > 0 && s.tasks.every((t) => t.steps.length > 0))).toBe(true);
  });

  it('checkHelp finds what is wrong (a broken guide entry, too many tasks, a missing link)', () => {
    const broken: HelpTopic[] = [
      { id: 'a', title: 'A', purpose: 'p', tasks: [1, 2, 3, 4, 5, 6].map((n) => ({ id: `t${n}`, title: 'T', steps: ['s'] })), related: ['nope'] },
    ];
    const problems = checkHelp(broken, [{ id: 'g', title: 'G', intro: '', sections: [{ heading: 'H', topic: 'a', tasks: ['missing'] }] }]);
    expect(problems).toEqual([
      '"a": has 6 tasks (keep 3 to 5 everyday tasks)',
      '"a": related topic "nope" does not exist',
      'Help guide "g": topic "a" has no task "missing"',
    ]);
  });
});
