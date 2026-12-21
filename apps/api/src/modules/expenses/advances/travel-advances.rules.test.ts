import {
  ADVANCE_LEDGER_ENTRY_KINDS as DB_ENTRY_KINDS,
  ADVANCE_LEDGER_SOURCE_TYPES as DB_SOURCE_TYPES,
  TRAVEL_ADVANCE_STATUSES as DB_STATUSES,
} from '@bos/db';
import {
  ADVANCE_LEDGER_ENTRY_KINDS,
  ADVANCE_LEDGER_SOURCE_TYPES,
  TRAVEL_ADVANCE_STATUSES,
} from '@bos/contracts';
import { agingBucket } from '@bos/money-rules';
import { describe, expect, it } from 'vitest';

import { shiftDay } from '../../../platform/settings/money.service';
import {
  advanceFactsOf,
  appliedAmount,
  daysBetweenIso,
  isOverdue,
  overdueNoticeDue,
} from './travel-advances.rules';

describe('travel advance rules', () => {
  it('the db and contracts advance arrays are equal', () => {
    expect(DB_STATUSES).toEqual(TRAVEL_ADVANCE_STATUSES);
    expect(DB_ENTRY_KINDS).toEqual(ADVANCE_LEDGER_ENTRY_KINDS);
    expect(DB_SOURCE_TYPES).toEqual(ADVANCE_LEDGER_SOURCE_TYPES);
  });

  it('dates, applied amounts, overdue rules, facts and aging', () => {
    expect(shiftDay('2026-12-07', 30)).toBe('2027-01-06');
    expect(daysBetweenIso('2026-12-01', '2026-12-09')).toBe(8);

    expect(appliedAmount('7000.00', '5000.00')).toBe('5000.00');
    expect(appliedAmount('5000.00', '5000.00')).toBe('5000.00');
    expect(appliedAmount('3000.00', '5000.00')).toBe('3000.00');
    expect(appliedAmount('100.00', '0.00')).toBe('0.00');

    expect(isOverdue('2026-12-06', '1.00', '2026-12-07')).toBe(true);
    expect(isOverdue('2026-12-07', '1.00', '2026-12-07')).toBe(false);
    expect(isOverdue('2026-12-01', '0.00', '2026-12-07')).toBe(false);

    expect(overdueNoticeDue('2026-12-01', '2026-12-02')).toBe(true);
    expect(overdueNoticeDue('2026-12-01', '2026-12-03')).toBe(false);
    expect(overdueNoticeDue('2026-12-01', '2026-12-09')).toBe(true);
    expect(overdueNoticeDue('2026-12-01', '2026-12-16')).toBe(true);

    expect(
      advanceFactsOf({
        amountNpr: '100000.00',
        lineManagerUserId: '11111111-1111-4111-8111-111111111111',
        thresholds: { managementNpr: '100000', founderNpr: '1000000' },
      }),
    ).toEqual({
      lineManagerUserId: '11111111-1111-4111-8111-111111111111',
      amountNpr: '100000.00',
      band: 'none',
      overPolicy: false,
    });
    expect(
      advanceFactsOf({
        amountNpr: '100000.01',
        lineManagerUserId: null,
        thresholds: { managementNpr: '100000', founderNpr: '1000000' },
      }).band,
    ).toBe('management');

    expect(agingBucket('2026-11-21', '2026-12-07')).toBe('16-30');
    expect(agingBucket('2026-11-21', '2027-01-06')).toBe('31-60');
  });
});
