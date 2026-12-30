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
    expect(g.sections.map((s) => s.heading)).toEqual([
      'Sign in',
      'Open the day',
      'Sell',
      'Discounts',
      "The customer's screen",
      'Gift cards',
      "Layaways (training mode can't start one)",
      'Returns and exchanges',
      'Close the day',
    ]);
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

/** A task's steps, as the register's help shows them. */
const steps = (topic: string, task: string) => REGISTER_HELP.find((t) => t.id === topic)!.tasks.find((k) => k.id === task)!.steps;

// What the help says the register does (the guides chat's G-7 to G-10, and UN-421). The register checks the same
// words against its own rules and screens (pos test/help-facts.test.ts).
describe('the help says what the register does', () => {
  it("the first-day guide marks the one step training mode can't practise: starting a layaway (UN-178)", () => {
    const g = buildGuide(STAFF_QUICK_START, REGISTER_HELP);
    const marked = g.sections.filter((s) => /training mode/i.test(s.heading)).map((s) => s.heading);
    expect(marked).toEqual(["Layaways (training mode can't start one)"]);
    expect(steps('layaways', 'layaway')).toContain("Training mode can't start a layaway, as it would be a real one: start your first real one with a manager beside you.");
    // The guide says everyone practises its steps in training mode, and names the three steps in it that training
    // mode refuses (pos service.ts: createOrder, markOrderArrived, emailReceipt).
    expect(g.intro).toMatch(/everyone practises them in training mode/);
    expect(g.intro).toContain("Training mode can't start a layaway, mark an order arrived or email a receipt, as they would change real records");
  });

  it('a wrong PIN: locks of 1, then 5, 15 and 60 minutes, the register-wide pause, and an admin lifting it early (UN-179, D119)', () => {
    expect(steps('login', 'pin-trouble')).toEqual([
      "After 5 wrong PINs in a row your name is locked for a minute, and managers are told. While it is locked you can't sign in, approve or use the time clock.",
      'Another lock within a day lasts longer: 5 minutes, then 15, then an hour. After your right PIN, the next lock is a minute again.',
      'After 15 wrong PINs at one register in 10 minutes, whoever typed them, that register takes no PINs for 5 minutes.',
      "An admin can lift your lockout early in the back office (To review, then Lift lockout) once they know it was you: it ends within a minute while the register is online. The register's 5 minutes end by themselves.",
      'Forgot it? An admin sets a new PIN in the back office (Staff, then PIN), and you choose your own at your next sign-in.',
    ]);
  });

  it('a tax-exempt sale: the certificate on file applies by itself; a manager approves an expired, typed-in or changed one (UN-180)', () => {
    expect(steps('more', 'tax-exempt')).toEqual([
      'Add the customer: their certificate on file makes the sale tax exempt by itself while it is valid. Charge tax on this sale takes it off.',
      'An expired certificate charges tax: tap Manager: exempt this sale anyway, and a manager approves it.',
      "A buyer whose certificate isn't on a customer record: More…, then Tax-exempt sale. Choose the exemption, look at the paper or card it names, then type the certificate number, the issuing state, and the buyer's name and address. A manager approves it. A disabled veteran's card needs no manager, unless your store asks for one.",
      'The receipt names the buyer. A store copy prints too, for the buyer to sign (not for a disabled veteran): keep it with a copy of the certificate.',
      'If the back office changed or removed the certificate meanwhile, a manager approves the exemption when the sale is paid.',
    ]);
    expect(REGISTER_HELP.find((t) => t.id === 'sell')!.manager).toContain(
      "Tax-exempt sales on an expired certificate, a certificate typed in for one sale (a disabled veteran's card only if your store asks for it), or one that differs from the one on file.",
    );
  });

  it("offline, a customer's points count from their phone number or loyalty card (UN-181, D92)", () => {
    expect(steps('customers', 'attach')).toContain(
      "Offline, the search finds no one: type the customer's phone number (all 10 digits) or scan their loyalty card, then tap Use … for this sale. The server finds them when the sale is sent, and they get its points.",
    );
  });

  it('training: every practice card is approved, and a declined card or one not confirmed is practised on purpose (UN-421, UN-177, UN-456)', () => {
    expect(steps('training', 'different')).toEqual([
      'Cards go to the practice card terminal, which charges nobody and approves every card. To practise a declined card: More…, then Practise a declined card. To practise a card payment not confirmed: More…, then Practise a card payment not confirmed.',
      'The cash drawer never opens.',
      'Customers, products, layaways, gift card moves, emailed receipts and register setup are turned off.',
      'Clock in / out still records your real hours.',
    ]);
  });

  it('the card terminal setting names the practice card terminal as Settings shows it, when to choose it (UN-456), and the back office tick its sales need on the test site (Q414)', () => {
    expect(steps('settings', 'terminal')).toEqual([
      'Through the Register Helper on this computer takes real cards.',
      'Practice card terminal (cards are not charged) approves every card and charges nobody. Choose it on the test site only: at the real store, a sale paid on it goes to Needs attention. On the test site, an admin first ticks Book sales paid on the practice card terminal in the back office (Registers), or these sales go to Needs attention there too. Training mode uses it on its own.',
    ]);
  });

  it('one name: no register help says "test terminal", the practice card terminal\'s name before UN-420 (UN-456)', () => {
    expect(JSON.stringify(REGISTER_HELP)).not.toMatch(/test (card )?terminal/i);
  });
});
