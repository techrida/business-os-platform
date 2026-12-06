import { describe, expect, it } from 'vitest';

import { SETTING_DEFAULTS, SETTINGS, type SettingKey } from './settings.js';

const PEOPLE_KEYS = [
  'people.leave.year_basis',
  'people.attendance.checkin_policy',
  'people.attendance.consent_text',
  'people.retention.checkin_photo',
  'people.retention.checkin_location',
  'people.retention.raw_punches',
  'people.retention.leave_evidence',
  'people.retention.employee_file',
  'people.retention.performance_reviews',
  'people.performance.auto_finalise_days',
  'expense.band.management_npr',
  'expense.band.founder_npr',
  'expense.advance.settlement_days',
  'expense.advance.write_off_enabled',
] as const satisfies readonly SettingKey[];

const EMPTY_KEYS = [
  'people.retention.checkin_photo',
  'people.retention.checkin_location',
  'people.retention.raw_punches',
  'people.retention.leave_evidence',
  'people.retention.employee_file',
  'people.retention.performance_reviews',
  'people.performance.auto_finalise_days',
  'expense.advance.settlement_days',
] as const satisfies readonly SettingKey[];

describe('People settings (P7, H01; card A-20)', () => {
  it('every People key is in SETTINGS with its default', () => {
    for (const key of PEOPLE_KEYS) {
      expect(Object.keys(SETTINGS)).toContain(key);
      expect(Object.keys(SETTING_DEFAULTS)).toContain(key);
    }
  });

  it('each default satisfies its schema', () => {
    for (const key of PEOPLE_KEYS) {
      expect([key, SETTINGS[key].safeParse(SETTING_DEFAULTS[key]).success]).toEqual([key, true]);
    }
  });

  it('every retention period, the auto-finalise days and the settlement days ship empty', () => {
    for (const key of EMPTY_KEYS) expect([key, SETTING_DEFAULTS[key]]).toEqual([key, null]);
  });

  it('write-off ships off', () => {
    expect(SETTING_DEFAULTS['expense.advance.write_off_enabled']).toBe(false);
  });

  it('the bands equal the procurement bands', () => {
    expect(SETTING_DEFAULTS['expense.band.management_npr']).toBe(
      SETTING_DEFAULTS['procurement.band.management_npr'],
    );
    expect(SETTING_DEFAULTS['expense.band.founder_npr']).toBe(
      SETTING_DEFAULTS['procurement.band.founder_npr'],
    );
  });
});
