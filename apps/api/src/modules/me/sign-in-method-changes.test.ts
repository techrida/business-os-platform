// Unit test of how the recorded changes apply on top of ZITADEL's lists (PROD-U34 fix round 1, F2).
import { describe, expect, it } from 'vitest';

import { type SignInMethodChange, withRecentChanges } from './sign-in-method-changes';

const listed = {
  hasPassword: true,
  authenticatorApp: false,
  securityKeys: [],
  passkeys: [],
  otherOneTimeCodes: 0,
};

describe('withRecentChanges', () => {
  it('takes the app change recorded last, whatever its timestamp says', () => {
    const changes = [
      { kind: 'app_removed', seq: 1, at: 2_000 },
      { kind: 'app_verified', seq: 2, at: 1_000 },
    ] as SignInMethodChange[];
    expect(withRecentChanges(listed, changes).authenticatorApp).toBe(true);
    expect(
      withRecentChanges({ ...listed, authenticatorApp: true }, changes.slice(0, 1)),
    ).toMatchObject({ authenticatorApp: false });
  });
});
