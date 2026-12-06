import { describe, expect, it } from 'vitest';

import { bsMonthKey, kathmanduMidnight, sumMoney, toNpr } from './expenses.rules';

describe('expenses rules', () => {
  it('R1 FX maths rounds half-up and sums in 2 places', () => {
    expect(toNpr('100.00', '1.600000')).toBe('160.00');
    expect(toNpr('3.33', '132.450000')).toBe('441.06');
    expect(toNpr('0.01', '0.500000')).toBe('0.01');
    expect(sumMoney([])).toBe('0.00');
    expect(sumMoney(['1.10', '2.20'])).toBe('3.30');
    expect(kathmanduMidnight('2026-12-07').toISOString()).toBe('2026-12-06T18:15:00.000Z');
    expect(bsMonthKey('2026-12-07')).toMatch(/^\d{4}-\d{2}$/);
  });
});
