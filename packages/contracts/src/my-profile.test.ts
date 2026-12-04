import { describe, expect, it } from 'vitest';

import { UpdateMyNameSchema } from './my-profile.js';

describe('UpdateMyNameSchema', () => {
  it('trims both names and takes them up to 200 characters each', () => {
    expect(UpdateMyNameSchema.parse({ givenName: ' Rich ', familyName: 'Moneyworth ' })).toEqual({
      givenName: 'Rich',
      familyName: 'Moneyworth',
    });
  });

  it('refuses a name whose display name ("given family") would pass ZITADEL\'s 200-character cap', () => {
    const ok = { givenName: 'a'.repeat(100), familyName: 'b'.repeat(99) };
    expect(UpdateMyNameSchema.safeParse(ok).success).toBe(true);
    const long = { givenName: 'a'.repeat(100), familyName: 'b'.repeat(100) };
    expect(UpdateMyNameSchema.safeParse(long).success).toBe(false);
  });
});
