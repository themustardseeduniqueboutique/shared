import { describe, expect, it } from 'vitest';
import {
  PIN_MAX_DIGITS,
  PinChangeSchema,
  RegisterPinChangeRequestSchema,
  isTrivialPin,
  minPinDigits,
  pinProblem,
} from '../src/pins.js';
import { CatalogChangesSchema } from '../src/schemas.js';

describe('register PIN rules (S1-14, D84)', () => {
  it('cashiers need 4 to 8 digits; managers and admins 6 to 8', () => {
    expect([minPinDigits('cashier'), minPinDigits('manager'), minPinDigits('admin'), PIN_MAX_DIGITS]).toEqual([4, 6, 6, 8]);
    expect(pinProblem('4826', 'cashier')).toBeNull();
    expect(pinProblem('48261', 'cashier')).toBeNull();
    expect(pinProblem('482', 'cashier')).toBe('A PIN is 4 to 8 digits.');
    expect(pinProblem('482613754', 'cashier')).toBe('A PIN is 4 to 8 digits.');
    for (const role of ['manager', 'admin'] as const) {
      expect(pinProblem('4826', role), role).toBe('A manager or admin needs a PIN of 6 to 8 digits.');
      expect(pinProblem('48261', role), role).toBe('A manager or admin needs a PIN of 6 to 8 digits.');
      expect(pinProblem('482613', role), role).toBeNull();
      expect(pinProblem('48261375', role), role).toBeNull();
      expect(pinProblem('482613754', role), role).toBe('A manager or admin needs a PIN of 6 to 8 digits.');
    }
    expect(pinProblem('48a6', 'cashier')).toBe('A PIN is 4 to 8 digits.');
    expect(pinProblem(' 4826', 'cashier')).toBe('A PIN is 4 to 8 digits.');
  });

  it('refuses the PINs tried first, with a plain message (QC Q18 and the owner D85 list)', () => {
    // The owner's examples, all one digit, and simple runs.
    for (const p of ['1234', '0000', '1111', '123456', '4321', '654321', '99999999', '12345678', '6789', '7890', '0987']) expect(isTrivialPin(p), p).toBe(true);
    // QC Q18: repeated blocks, doubled pairs, runs in twos, years, keypad lines.
    for (const p of ['1212', '6969', '1010', '123123', '12341234', '1122', '7788', '2468', '1357', '8642', '13579', '1990', '2024', '2580', '0852', '8520', '1004']) {
      expect(isTrivialPin(p), p).toBe(true);
    }
    // Six and eight digits: doubled pairs, blocks, mirrors, keypad lines and dates.
    for (const p of ['112233', '11223344', '121212', '123321', '12344321', '147258', '159753', '789456', '150390', '031590', '900315', '15031990', '03151990', '19900315']) {
      expect(isTrivialPin(p), p).toBe(true);
    }
    expect(pinProblem('123456', 'manager')).toBe('Pick a PIN that is harder to guess (not 1111, 1234, 1212, 2580, a year, a date or similar).');
    expect(pinProblem('1111', 'cashier')).toMatch(/harder to guess/);
  });

  it('keeps PINs that look random, and four-digit rules as QC agreed them', () => {
    for (const p of ['4826', '9013', '0451', '7316', '3847', '5082', '62914', '1823', '482613', '384729', '731642', '739154', '629517', '915283', '48261375']) {
      expect(isTrivialPin(p), p).toBe(false);
    }
    // A four-digit date (March 15) stays allowed: the four-digit list is the one QC agreed (Q18).
    expect(isTrivialPin('0315')).toBe(false);
    // Not a real date: 31 February, month 13.
    expect(isTrivialPin('310299')).toBe(false);
    expect(isTrivialPin('991399')).toBe(false);
  });

  it("a catalog row's pinChange: missing when the PIN is the person's own, and unknown reasons read as the stricter", () => {
    expect(PinChangeSchema.parse(undefined)).toBeUndefined();
    expect(PinChangeSchema.parse('when_online')).toBe('when_online');
    expect(PinChangeSchema.parse('before_use')).toBe('before_use');
    expect(PinChangeSchema.parse('a_newer_reason')).toBe('before_use');
    const row = { id: 's1', name: 'Ann', email: null, role: 'manager', active: true, pinHash: 'x' };
    const pull = (staff: unknown[]) => CatalogChangesSchema.parse({ cursor: '1', products: [], variants: [], taxClasses: [], taxRates: [], staff });
    expect(pull([row]).staff[0]!.pinChange).toBeUndefined();
    expect(pull([{ ...row, pinChange: 'when_online' }]).staff[0]!.pinChange).toBe('when_online');
    // A value a register can't read never stops the catalog.
    expect(pull([{ ...row, pinChange: 7 }]).staff[0]!.pinChange).toBe('before_use');
  });

  it('a PIN change sends digits only', () => {
    expect(RegisterPinChangeRequestSchema.safeParse({ staffId: 's1', pin: '4826', newPin: '482613' }).success).toBe(true);
    expect(RegisterPinChangeRequestSchema.safeParse({ staffId: 's1', pin: '4826', newPin: '48 613' }).success).toBe(false);
    expect(RegisterPinChangeRequestSchema.safeParse({ staffId: 's1', pin: '48', newPin: '482613' }).success).toBe(false);
  });
});
