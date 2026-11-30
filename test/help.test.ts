import { describe, expect, it } from 'vitest';
import { REGISTER_HELP, STAFF_QUICK_START, buildGuide, checkHelp, type HelpTopic } from '../src/index.js';

describe('register help', () => {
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
