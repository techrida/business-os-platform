import { PAYROLL_INPUT_LINE_KINDS } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { lineKindLabel, PAYROLL_LINE_KIND_LABEL } from './payroll-inputs';

describe('payroll input labels', () => {
  it('F1 every line kind has its label, in ledger order', () => {
    expect(Object.keys(PAYROLL_LINE_KIND_LABEL)).toEqual([...PAYROLL_INPUT_LINE_KINDS]);
    expect(Object.values(PAYROLL_LINE_KIND_LABEL)).toEqual([
      'Days in period',
      'Working days',
      'Days present',
      'Paid leave days',
      'Unpaid leave days',
      'Days absent',
      'Late minutes',
      'Overtime minutes',
      'Non-working days worked',
      'Advance recovery',
      'Manual deduction',
      'Manual addition',
      'Earlier-period adjustment',
    ]);
    expect(lineKindLabel('bonus_hours')).toBe('bonus_hours');
    expect(lineKindLabel('present_days')).toBe('Days present');
  });
});
