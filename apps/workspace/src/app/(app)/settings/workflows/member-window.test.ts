import { describe, expect, it } from 'vitest';

import { formatInstant } from '../format';
import { memberWindowText } from './member-window';

const FROM = '2026-11-10T03:15:00Z';
const UNTIL = '2026-11-20T03:15:00Z';

describe('memberWindowText', () => {
  it.each([
    { validFrom: null, validTo: null, expected: null },
    { validFrom: FROM, validTo: null, expected: `From ${formatInstant(FROM)}` },
    { validFrom: null, validTo: UNTIL, expected: `Until ${formatInstant(UNTIL)}` },
    {
      validFrom: FROM,
      validTo: UNTIL,
      expected: `From ${formatInstant(FROM)} until ${formatInstant(UNTIL)}`,
    },
  ])('W4 memberWindowText($validFrom, $validTo)', ({ validFrom, validTo, expected }) => {
    expect(memberWindowText({ validFrom, validTo })).toBe(expected);
  });
});
