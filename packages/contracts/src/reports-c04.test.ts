// Unit C04 contracts: the age bands and expiry windows the approvals-waiting and quotations-expiring
// sections share with their exports.
import { describe, expect, it } from 'vitest';

import {
  APPROVAL_AGE_BAND_LABELS,
  ApprovalAgeBandSchema,
  EXPIRY_WINDOW_DAYS,
  EXPIRY_WINDOW_LABELS,
} from './reports';

describe('approval age bands and expiry windows', () => {
  it('bands and windows parse and carry their labels', () => {
    expect(ApprovalAgeBandSchema.parse('h24_72')).toBe('h24_72');
    expect(ApprovalAgeBandSchema.safeParse('x').success).toBe(false);
    expect(EXPIRY_WINDOW_DAYS.d14).toBe(14);
    expect(APPROVAL_AGE_BAND_LABELS).toEqual({
      under_24h: 'Under 24 hours',
      h24_72: '24 to 72 hours',
      over_72h: 'Over 72 hours',
    });
    expect(EXPIRY_WINDOW_LABELS).toEqual({
      d7: 'Next 7 days',
      d14: 'Next 14 days',
      d30: 'Next 30 days',
    });
  });
});
