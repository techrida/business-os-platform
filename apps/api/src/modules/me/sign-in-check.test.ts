import { describe, expect, it } from 'vitest';

import type { SessionFactors } from '../../platform/users/zitadel-admin.client';
import { firstFactorAt, judgeSignIn } from './sign-in-check';

const none: SessionFactors = {
  userId: 'u',
  passwordAt: null,
  passkeyAt: null,
  identityProviderAt: null,
};

describe('judgeSignIn (X-C06)', () => {
  it.each([
    ['password at notBefore is fresh', { passwordAt: 1000 }, { result: 'fresh' }],
    ['password a second early is stale', { passwordAt: 999 }, { result: 'stale' }],
    ['the latest first factor counts', { passwordAt: 10, passkeyAt: 1001 }, { result: 'fresh' }],
    ['an identity provider counts', { identityProviderAt: 1200 }, { result: 'fresh' }],
    ['no first factor is rejected', {}, { result: 'rejected', reason: 'no_first_factor' }],
    [
      "another user's session is rejected, not stale",
      { userId: 'other', passwordAt: 2000 },
      { result: 'rejected', reason: 'session_user_mismatch' },
    ],
    [
      'a session without a user is rejected',
      { userId: null, passwordAt: 2000 },
      { result: 'rejected', reason: 'session_user_mismatch' },
    ],
  ] as const)('judgeSignIn %s', (_name, patch, expected) => {
    expect(judgeSignIn({ ...none, ...patch }, 'u', 1000)).toEqual(expected);
  });

  it('firstFactorAt of no factor is null', () => {
    expect(firstFactorAt(none)).toBeNull();
  });
});
