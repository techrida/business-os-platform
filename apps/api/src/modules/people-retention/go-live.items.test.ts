import { describe, expect, it } from 'vitest';

import {
  GO_LIVE_ITEM_KEYS,
  GO_LIVE_ITEMS,
  goLiveItems,
  goLiveReady,
} from './go-live.items';
import type { GoLiveItemKey } from './go-live.items';

const EXPECTED_KEYS = [
  'retention.checkin_photo',
  'retention.checkin_location',
  'retention.raw_punches',
  'retention.leave_evidence',
  'retention.employee_file',
  'retention.performance_reviews',
  'calendar.weekend_rule',
  'calendar.holidays_published',
  'leave.year_basis',
  'leave.year_open',
  'leave.types_active',
  'leave.private_types',
  'leave.rules_confirmed',
  'attendance.shift',
  'attendance.checkin_policy',
  'attendance.consent_text',
  'expense.categories',
  'expense.bands',
  'expense.advance_settlement_days',
  'performance.template',
  'documents.types',
] as const;

describe('People go-live checklist rows (H27 G1)', () => {
  it('keeps the 21 rows in ledger order and calculates states and readiness', () => {
    expect(GO_LIVE_ITEM_KEYS).toEqual(EXPECTED_KEYS);

    const empty = goLiveItems(new Map());
    expect(empty.map((item) => item.key)).toEqual(EXPECTED_KEYS);
    expect(empty).toHaveLength(21);
    expect(empty.map((item) => item.state)).toEqual(GO_LIVE_ITEMS.map((item) => item.otherwise));
    expect(goLiveReady(empty)).toBe(false);

    const passed = new Map<GoLiveItemKey, boolean>(EXPECTED_KEYS.map((key) => [key, true]));
    const allOk = goLiveItems(passed);
    expect(allOk.every((item) => item.state === 'ok')).toBe(true);
    expect(goLiveReady(allOk)).toBe(true);

    for (const key of [
      'attendance.consent_text',
      'expense.advance_settlement_days',
      'performance.template',
      'documents.types',
    ] as const) {
      passed.set(key, false);
    }
    const onlyOptionalRowsFail = goLiveItems(passed);
    expect(goLiveReady(onlyOptionalRowsFail)).toBe(true);

    passed.set('leave.rules_confirmed', false);
    expect(goLiveReady(goLiveItems(passed))).toBe(false);
  });
});
