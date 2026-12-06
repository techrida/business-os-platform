import { describe, expect, it } from 'vitest';

import { FINANCE_SETTING_DEFAULTS, SETTING_DEFAULTS, SETTINGS, SETTING_KEYS } from './settings.js';

const settings = SETTINGS as unknown as Record<
  string,
  { safeParse: (value: unknown) => { success: boolean } }
>;
const defaults = SETTING_DEFAULTS as unknown as Record<string, unknown>;
const financeDefaults = FINANCE_SETTING_DEFAULTS as Record<string, unknown>;
const keys = SETTING_KEYS as readonly string[];

describe('Finance settings keys (F00)', () => {
  it.each([
    ['tax.vat_filing_enabled', false],
    ['payables.bank_file_format_confirmed', false],
    ['gl.period_close_target_days', 0],
  ])('declares %s with its default', (key, value) => {
    expect(keys).toContain(key);
    expect(defaults[key]).toBe(value);
    expect(financeDefaults[key]).toBe(value);
    expect(settings[key]?.safeParse(defaults[key]).success).toBe(true);
  });

  it('validates the close target in days', () => {
    const target = settings['gl.period_close_target_days'];
    for (const ok of [0, 60]) expect(target?.safeParse(ok).success, String(ok)).toBe(true);
    for (const bad of [61, -1, 1.5, '5']) {
      expect(target?.safeParse(bad).success, String(bad)).toBe(false);
    }
    for (const key of ['tax.vat_filing_enabled', 'payables.bank_file_format_confirmed']) {
      expect(settings[key]?.safeParse('false').success, key).toBe(false);
    }
  });
});
