import { describe, expect, it } from 'vitest';

import { PROFILE_SETTING_DEFAULTS, SETTING_DEFAULTS, SETTINGS, SETTING_KEYS } from './settings.js';

describe('self profile edit setting (PROD-U34)', () => {
  const key = 'users.self_profile_edit';

  it('is a setting key that defaults to on: people change their own picture and name, as before', () => {
    expect(SETTING_KEYS).toContain(key);
    expect(PROFILE_SETTING_DEFAULTS).toEqual({ [key]: true });
    expect(SETTING_DEFAULTS[key]).toBe(true);
  });

  it.each([
    [true, true],
    [false, true],
    ['true', false],
    [1, false],
    [null, false],
  ])('validates %j as %s', (value, ok) => {
    expect(SETTINGS[key].safeParse(value).success).toBe(ok);
  });
});
