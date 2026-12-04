import { describe, expect, it } from 'vitest';

import { AddKeyLinkSchema, UpdateMyNameSchema } from './my-profile.js';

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

describe('AddKeyLinkSchema', () => {
  it('takes only an https address', () => {
    const page = 'https://auth.bos.test/ui/v2/login/passkey/set?loginName=a%40b.test';
    expect(AddKeyLinkSchema.safeParse({ url: page }).success).toBe(true);
    for (const url of [
      'http://auth.bos.test/ui/v2/login/passkey/set',
      'javascript:alert(1)',
      'data:text/html,hi',
      'ftp://auth.bos.test/x',
    ]) {
      expect(AddKeyLinkSchema.safeParse({ url }).success, url).toBe(false);
    }
  });
});
