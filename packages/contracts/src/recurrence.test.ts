// Recurrence contracts (P7 C21): the recurrence box, and the period statuses kept equal to the schedule line statuses.
// Run with: pnpm --filter @bos/contracts exec vitest run src/recurrence.test.ts
import { describe, expect, it } from 'vitest';

import { RecurrenceInputSchema, RecurrencePeriodSchema } from './recurrence.js';
import { SCHEDULE_LINE_STATUSES } from './sales.js';

const valid = {
  frequency: 'monthly',
  calendar: 'bs',
  billTiming: 'advance',
  periodAmount: '50000.00',
  termPeriods: 12,
  firstPeriodStart: '2026-12-16',
};

describe('recurrence contracts', () => {
  it('K1 a recurrence needs 1 to 60 periods and a positive amount', () => {
    expect(RecurrenceInputSchema.safeParse({ ...valid, termPeriods: 0 }).success).toBe(false);
    expect(RecurrenceInputSchema.safeParse({ ...valid, termPeriods: 61 }).success).toBe(false);
    expect(RecurrenceInputSchema.safeParse({ ...valid, periodAmount: '0' }).success).toBe(false);
    expect(RecurrenceInputSchema.safeParse({ ...valid, periodAmount: '1.234' }).success).toBe(
      false,
    );
    const parsed = RecurrenceInputSchema.parse(valid);
    expect(parsed.renewalMode).toBe('notify');
    expect(parsed.renewalNoticeDays).toBe(30);
  });

  it('K3 period statuses equal the schedule line statuses', () => {
    expect([...RecurrencePeriodSchema.shape.status.options]).toEqual([...SCHEDULE_LINE_STATUSES]);
  });
});
