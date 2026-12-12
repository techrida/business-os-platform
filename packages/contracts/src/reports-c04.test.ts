import { expect, it } from 'vitest';
import {
  APPROVAL_AGE_BAND_LABELS,
  ApprovalAgeBandSchema,
  EXPIRY_WINDOW_DAYS,
  EXPIRY_WINDOW_LABELS,
  ExpiryWindowSchema,
} from './reports.js';

it('bands and windows parse and carry their labels', () => {
  expect(ApprovalAgeBandSchema.parse('h24_72')).toBe('h24_72');
  expect(ApprovalAgeBandSchema.safeParse('x').success).toBe(false);
  expect(ExpiryWindowSchema.safeParse('d99').success).toBe(false);
  expect(EXPIRY_WINDOW_DAYS.d14).toBe(14);
  expect(Object.values(APPROVAL_AGE_BAND_LABELS)).toEqual([
    'Under 24 hours',
    '24 to 72 hours',
    'Over 72 hours',
  ]);
  expect(Object.values(EXPIRY_WINDOW_LABELS)).toEqual([
    'Next 7 days',
    'Next 14 days',
    'Next 30 days',
  ]);
});
