import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { SETTING_DEFAULTS, SETTINGS, SETTING_KEYS } from './settings.js';

const settings = SETTINGS as unknown as Record<string, z.ZodType>;
const defaults = SETTING_DEFAULTS as unknown as Record<string, unknown>;

describe('Platform settings (X-P10)', () => {
  it('declares the five keys with their defaults', () => {
    const expected: readonly (readonly [string, unknown])[] = [
      ['alerts.discord_webhook', ''],
      ['alerts.bot_name', 'Business OS'],
      ['alerts.muted_rules', []],
      ['documents.scan_enabled', true],
      ['documents.upload_budget_mb_per_day', 2048],
    ];
    for (const [key, value] of expected) {
      expect(SETTING_KEYS as readonly string[], key).toContain(key);
      expect(defaults[key], key).toEqual(value);
      expect(settings[key]?.safeParse(defaults[key]).success, key).toBe(true);
    }
  });

  it.each([
    ['alerts.discord_webhook', 'x'.repeat(2000), true],
    ['alerts.discord_webhook', 'x'.repeat(2001), false],
    ['alerts.bot_name', '', false],
    ['alerts.bot_name', 'x'.repeat(81), false],
    ['alerts.muted_rules', ['outbox.dead'], true],
    ['alerts.muted_rules', ['no.such_rule'], false],
    ['documents.scan_enabled', 'yes', false],
    ['documents.upload_budget_mb_per_day', 0, false],
    ['documents.upload_budget_mb_per_day', 102401, false],
    ['documents.upload_budget_mb_per_day', 1.5, false],
    ['documents.upload_budget_mb_per_day', 102400, true],
  ] as const)('validates %s = %j as %s', (key, value, ok) => {
    expect(settings[key]?.safeParse(value).success).toBe(ok);
  });
});

describe('Same-person approvals', () => {
  it('defaults to blocking and accepts only booleans', () => {
    const key = 'approvals.enforce_same_person_block';
    expect(SETTING_DEFAULTS[key]).toBe(true);
    expect(SETTINGS[key].parse(false)).toBe(false);
    expect(SETTINGS[key].safeParse('false').success).toBe(false);
  });
});
