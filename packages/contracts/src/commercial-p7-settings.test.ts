import { describe, expect, it } from 'vitest';

import { DEFAULT_REMINDER_RULES, ReminderRulesSchema } from './reminders.js';
import { ScheduleByKindSchema } from './sales.js';
import { SETTING_DEFAULTS, SETTINGS, SETTING_KEYS } from './settings.js';

const SIXTY_TWENTY_TWENTY = [
  { label: 'Advance 60%', percent: '60', trigger: 'advance' },
  { label: 'Milestone 20%', percent: '20', trigger: 'milestone' },
  { label: 'Final 20%', percent: '20', trigger: 'uat' },
];

const EXPECTED_DEFAULTS = {
  'receivables.reminders': {
    steps: [
      { offsetDays: -3, createTask: false },
      { offsetDays: 1, createTask: false },
      { offsetDays: 7, createTask: true },
      { offsetDays: 15, createTask: false },
      { offsetDays: 30, createTask: true },
    ],
    sendHour: 10,
    skipSaturday: true,
  },
  'billing.auto_draft_dated': false,
  'sales.default_schedule_by_kind': {
    goods: [{ label: 'Advance 100%', percent: '100', trigger: 'advance' }],
    service: SIXTY_TWENTY_TWENTY,
    mixed: SIXTY_TWENTY_TWENTY,
  },
  'contracts.signing_expiry_days': 14,
  'contracts.signatories': [],
  'outbound.payment_reminders': false,
  'outbound.payment_notices': false,
  'outbound.customer_statement': false,
  'outbound.contract_signing': false,
} as const;

const COMMERCIAL_KEYS = Object.keys(EXPECTED_DEFAULTS) as (keyof typeof EXPECTED_DEFAULTS)[];

const OUTBOUND_SWITCHES = [
  'outbound.payment_reminders',
  'outbound.payment_notices',
  'outbound.customer_statement',
  'outbound.contract_signing',
] as const;

const GUID = '0b9c1d2e-3f4a-4b5c-8d6e-7f8091a2b3c4';

describe('Commercial P7 settings (C00)', () => {
  it('declares the nine Commercial keys with their defaults', () => {
    expect(COMMERCIAL_KEYS).toHaveLength(9);
    for (const key of COMMERCIAL_KEYS) {
      expect(SETTING_KEYS, key).toContain(key);
      expect(SETTING_DEFAULTS[key], key).toEqual(EXPECTED_DEFAULTS[key]);
    }
  });

  it('every Commercial default satisfies its schema', () => {
    for (const key of COMMERCIAL_KEYS) {
      expect(SETTINGS[key].safeParse(SETTING_DEFAULTS[key]).success, key).toBe(true);
    }
  });

  it('the four outbound switches are off by default', () => {
    for (const key of OUTBOUND_SWITCHES) {
      expect(SETTING_DEFAULTS[key], key).toBe(false);
      expect(SETTINGS[key].safeParse('true').success, key).toBe(false);
    }
  });

  it.each([
    [
      'a repeated day',
      {
        ...DEFAULT_REMINDER_RULES,
        steps: [
          { offsetDays: 7, createTask: false },
          { offsetDays: 7, createTask: true },
        ],
      },
    ],
    ['an empty step list', { ...DEFAULT_REMINDER_RULES, steps: [] }],
    [
      'a ninth step',
      {
        ...DEFAULT_REMINDER_RULES,
        steps: Array.from({ length: 9 }, (_, i) => ({ offsetDays: i, createTask: false })),
      },
    ],
    [
      'a day before -60',
      { ...DEFAULT_REMINDER_RULES, steps: [{ offsetDays: -61, createTask: false }] },
    ],
    [
      'a day after 365',
      { ...DEFAULT_REMINDER_RULES, steps: [{ offsetDays: 366, createTask: false }] },
    ],
    ['hour 24', { ...DEFAULT_REMINDER_RULES, sendHour: 24 }],
  ])(
    'reminder rules refuse a repeated day, an empty or a ninth step, a day out of range and hour 24: %s',
    (_name, value) => {
      expect(ReminderRulesSchema.safeParse(value).success).toBe(false);
      expect(ReminderRulesSchema.safeParse(DEFAULT_REMINDER_RULES).success).toBe(true);
    },
  );

  it('the schedule by kind needs goods, service and mixed, each adding up to 100', () => {
    const valid = EXPECTED_DEFAULTS['sales.default_schedule_by_kind'];
    expect(ScheduleByKindSchema.safeParse(valid).success).toBe(true);
    expect(
      ScheduleByKindSchema.safeParse({ goods: valid.goods, service: valid.service }).success,
    ).toBe(false);
    expect(
      ScheduleByKindSchema.safeParse({
        ...valid,
        goods: [{ label: 'Advance 90%', percent: '90', trigger: 'advance' }],
      }).success,
    ).toBe(false);
    expect(ScheduleByKindSchema.safeParse({ ...valid, other: valid.goods }).success).toBe(false);
  });

  it('signing expiry is 1 to 90 days and signatories at most 20 user ids', () => {
    const expiry = SETTINGS['contracts.signing_expiry_days'];
    for (const days of [0, 91, 14.5])
      expect(expiry.safeParse(days).success, String(days)).toBe(false);
    for (const days of [1, 90]) expect(expiry.safeParse(days).success, String(days)).toBe(true);

    const signatories = SETTINGS['contracts.signatories'];
    expect(signatories.safeParse(Array.from({ length: 20 }, () => GUID)).success).toBe(true);
    expect(signatories.safeParse(Array.from({ length: 21 }, () => GUID)).success).toBe(false);
    expect(signatories.safeParse(['not-a-guid']).success).toBe(false);
  });
});
