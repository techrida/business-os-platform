import type { AdjustmentInput } from './types.js';

/** The change in present days an approved earlier-period correction makes, as a 2-decimal string (may be negative or '0.00'). */
export function priorPeriodDayDelta(input: AdjustmentInput): string {
  void input;
  throw new Error('not implemented');
}
