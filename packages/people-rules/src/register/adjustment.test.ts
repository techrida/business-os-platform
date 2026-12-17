import { describe, expect, it } from 'vitest';

import { priorPeriodDayDelta } from './adjustment.js';

const shift = { fullDayMinutes: 450, halfDayMinutes: 225 };

describe('earlier-period day deltas', () => {
  it('P9 earlier-period day deltas', () => {
    expect(
      priorPeriodDayDelta({
        kind: 'remote_work',
        requestedWorkedMinutes: null,
        shift,
        before: 'absent',
      }),
    ).toBe('1.00');
    expect(
      priorPeriodDayDelta({
        kind: 'missed_punch',
        requestedWorkedMinutes: 450,
        shift,
        before: 'half_day',
      }),
    ).toBe('0.50');
    expect(
      priorPeriodDayDelta({
        kind: 'wrong_time',
        requestedWorkedMinutes: 300,
        shift,
        before: 'present',
      }),
    ).toBe('-0.50');
    expect(
      priorPeriodDayDelta({
        kind: 'missed_punch',
        requestedWorkedMinutes: null,
        shift,
        before: 'absent',
      }),
    ).toBe('0.00');
    expect(
      priorPeriodDayDelta({
        kind: 'on_duty',
        requestedWorkedMinutes: null,
        shift,
        before: 'holiday',
      }),
    ).toBe('0.00');
    expect(
      priorPeriodDayDelta({
        kind: 'missed_punch',
        requestedWorkedMinutes: 100,
        shift: null,
        before: 'absent',
      }),
    ).toBe('1.00');
  });
});
