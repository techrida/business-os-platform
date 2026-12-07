// Pure rules of the leave module (P7 unit H11, test R2): the BS month check of an accrual period and the shipped types.
import { LEAVE_TYPE_KEYS } from '@bos/contracts';
import { bsMonthOfDay, bsMonthRange } from '@bos/locale';
import { addDays } from '@bos/people-rules';
import { describe, expect, it } from 'vitest';

import { DEFAULT_LEAVE_TYPES, isBsMonth } from './leave.rules';

/** The whole BS month that holds 2026-11-20 (read from the helper, never hard-coded). */
const held = bsMonthOfDay('2026-11-20');
const M = bsMonthRange(held.bsYear, held.bsMonth);

describe('leave rules', () => {
  it('R2 period checks and defaults', () => {
    expect(isBsMonth(M.start, M.end)).toBe(true);
    expect(isBsMonth(M.start, addDays(M.end, -1))).toBe(false);
    expect(DEFAULT_LEAVE_TYPES.map((t) => t.key)).toEqual(LEAVE_TYPE_KEYS);
  });
});
