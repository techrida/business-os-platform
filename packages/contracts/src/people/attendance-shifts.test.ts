// C1: the shift bodies refuse bad times, empty weekdays and extra keys (P7 unit H19).
import { describe, expect, it } from 'vitest';

import {
  CreateShiftAssignmentBodySchema,
  CreateShiftBodySchema,
} from './attendance-shifts.js';

const day = (name: string) => ({
  name,
  startTime: '09:00',
  endTime: '17:00',
  breakMinutes: 30,
  graceInMinutes: 10,
  graceOutMinutes: 10,
  fullDayMinutes: 450,
  halfDayMinutes: 225,
  overtimeAfterMinutes: null,
});

describe('shift contracts', () => {
  it('C1 shift bodies refuse bad times, empty weekdays and extra keys', () => {
    const bad = [
      { ...day('A'), startTime: '24:00' },
      { ...day('A'), startTime: '9:00' },
      { ...day('A'), breakMinutes: -1 },
      { ...day('A'), breakMinutes: 1.5 },
      { ...day('A'), extra: true },
    ];
    for (const body of bad) {
      expect(CreateShiftBodySchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
    expect(CreateShiftBodySchema.safeParse(day('A')).success).toBe(true);

    const shiftId = '4f1d3c8e-0b8a-4a2e-9d5b-6c7a1e2f3a4b';
    const base = { shiftId, effectiveFrom: '2026-12-07' };
    for (const weekdays of [[], [0], [8]]) {
      expect(CreateShiftAssignmentBodySchema.safeParse({ ...base, weekdays }).success).toBe(false);
    }
    expect(CreateShiftAssignmentBodySchema.safeParse({ ...base, weekdays: [7, 1] }).success).toBe(
      true,
    );
  });
});
