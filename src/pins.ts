import { z } from 'zod';
import type { Role } from './roles.js';

/**
 * Register PINs (E-14 S1-14, owner decisions D84 and D85).
 *
 * Staff sign in at a register by tapping their name and typing their PIN, and a manager approves
 * things there with theirs. Registers check PINs against the hashes they keep, so sign-in works
 * offline. The rules for choosing a PIN live here so the API (which enforces them), the back office
 * and the registers (which check first, to say what is wrong before anything is sent) agree:
 *  - cashiers: 4 to 8 digits; managers and admins: 6 to 8 (D84), since their PIN approves refunds,
 *    discounts and voids, and a PIN hash a register keeps can be guessed offline (S1-14, S1-31);
 *  - never an obvious one (isTrivialPin);
 *  - PINs need not be unique: sign-in is a name plus a PIN, and nothing may ever say that a PIN is
 *    someone else's, since that would give it away.
 *
 * A PIN that must be changed (`PinChange`): the person chooses their own at their next sign-in at a
 * register. That needs the server, which keeps the PIN every register learns.
 *  - 'before_use': an admin set or reset it (D85), so someone else knows it. It can't be used at all
 *    until the person has chosen their own: offline, that sign-in waits until the register is back
 *    online (another person signs in meanwhile).
 *  - 'when_online': it was set before these rules, so it may be shorter than its role needs now (D84),
 *    and whoever set it knows it. Offline it still signs in, so a store that is offline when these
 *    rules arrive can still sell; the register asks again at the next sign-in while online.
 * Either way the server checks nothing else with it until the person has chosen a new PIN (since E-23
 * it checks no approval PINs at all: managers approve those on their phone).
 */

/** The longest PIN, for every role. */
export const PIN_MAX_DIGITS = 8;

const MIN_DIGITS: Record<Role, number> = { cashier: 4, manager: 6, admin: 6 };

/** The fewest digits a PIN may have for this role (D84: 6 for managers and admins, 4 for cashiers). */
export function minPinDigits(role: Role): number {
  return MIN_DIGITS[role];
}

/** Keypad lines (phone and computer keypads) and a well-known favourite that the patterns below miss. */
const COMMON_PINS = new Set([
  '2580', '0852', '8520', '0258', '1004',
  // Six digits: columns, rows, corners and diagonals traced on a phone keypad.
  '147258', '258369', '369258', '852741', '741852', '963852', '852963', '147852', '258741', '789456', '654987', '159753', '357159', '159357', '753951', '951753',
]);

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const isDayMonth = (day: number, month: number) => month >= 1 && month <= 12 && day >= 1 && day <= DAYS_IN_MONTH[month - 1]!;
const isYear = (y: string) => /^(19|20)\d\d$/.test(y);

/** A date in the usual ways of writing one: 6 digits (DDMMYY, MMDDYY, YYMMDD) or 8 (DDMMYYYY, MMDDYYYY, YYYYMMDD). */
function isDate(pin: string): boolean {
  const n = (from: number) => Number(pin.slice(from, from + 2));
  if (pin.length === 6) return isDayMonth(n(0), n(2)) || isDayMonth(n(2), n(0)) || isDayMonth(n(4), n(2));
  if (pin.length === 8) {
    if (isYear(pin.slice(4)) && (isDayMonth(n(0), n(2)) || isDayMonth(n(2), n(0)))) return true;
    return isYear(pin.slice(0, 4)) && isDayMonth(n(6), n(4));
  }
  return false;
}

/**
 * The PINs tried first, refused when a PIN is set or changed (existing PINs keep working): one
 * repeated digit (1111, 0000), straight runs (1234, 9876, 123456) and runs in twos (2468, 1357), a
 * repeated block (1212, 6969, 123123), doubled pairs (1122, 112233), years (1900-2099), keypad lines
 * (2580, 147258) and a well-known favourite (QC Q18). Six and eight digits also refuse a PIN that
 * reads the same backwards (123321) and a date (a birthday: 150390, 03151990), which is what someone
 * who knows the person tries next.
 */
export function isTrivialPin(pin: string): boolean {
  if (/^(\d)\1+$/.test(pin)) return true;
  const d = [...pin].map(Number);
  const run = (step: number) => d.every((x, i) => i === 0 || x === (d[i - 1]! + step + 10) % 10);
  if (run(1) || run(-1) || run(2) || run(-2)) return true;
  if (/^(\d{2,4})\1+$/.test(pin)) return true;
  if (/^((\d)\2)+$/.test(pin)) return true;
  if (/^(19|20)\d\d$/.test(pin)) return true;
  if (pin.length >= 6 && pin === [...pin].reverse().join('')) return true;
  if (isDate(pin)) return true;
  return COMMON_PINS.has(pin);
}

/** What is wrong with `pin` as a new PIN for someone with `role`, in a sentence; null when it is fine. */
export function pinProblem(pin: string, role: Role): string | null {
  const min = minPinDigits(role);
  if (!/^\d+$/.test(pin) || pin.length < min || pin.length > PIN_MAX_DIGITS) {
    return min === 4 ? 'A PIN is 4 to 8 digits.' : 'A manager or admin needs a PIN of 6 to 8 digits.';
  }
  if (isTrivialPin(pin)) return 'Pick a PIN that is harder to guess (not 1111, 1234, 1212, 2580, a year, a date or similar).';
  return null;
}

/** Why a PIN must be changed at the next sign-in at a register (see above). */
export const PIN_CHANGES = ['before_use', 'when_online'] as const;
export type PinChange = (typeof PIN_CHANGES)[number];

/**
 * A catalog staff row's `pinChange` (CatalogChanges `staff[]`): missing when the PIN is the person's
 * own. Anything a register doesn't know (a newer server's reason) reads as 'before_use', the stricter.
 */
export const PinChangeSchema = z.enum(PIN_CHANGES).optional().catch('before_use');

const pinDigits = z.string().regex(/^\d{4,8}$/, 'A PIN is 4 to 8 digits.');

/**
 * POST /register/staff/pin (store registers): someone chooses their own PIN at a register, with the
 * one they have now. The server checks the current PIN (wrong ones count toward the register's limit,
 * like a manager's approval) and the new one (pinProblem for their role, and not the same as now),
 * keeps the new one's hash, and stops asking for a change. Neither PIN is ever stored or logged.
 */
export const RegisterPinChangeRequestSchema = z.object({
  staffId: z.string().min(1).max(64),
  /** The PIN they have now. */
  pin: pinDigits,
  /** The one they chose. */
  newPin: pinDigits,
});
export type RegisterPinChangeRequest = z.infer<typeof RegisterPinChangeRequestSchema>;

export const RegisterPinChangeResponseSchema = z.object({
  staffId: z.string(),
  /** The new PIN's hash, which every register gets in its next catalog pull: this register keeps it now. */
  pinHash: z.string(),
});
export type RegisterPinChangeResponse = z.infer<typeof RegisterPinChangeResponseSchema>;
