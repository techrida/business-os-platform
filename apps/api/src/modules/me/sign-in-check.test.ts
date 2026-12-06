import { describe, expect, it } from 'vitest';

import {
  type SessionFactors,
  ZitadelHttpError,
  ZitadelNotConfiguredError,
} from '../../platform/users/zitadel-admin.client';
import { firstFactorAt, judgeSignIn, zitadelFailureCheck } from './sign-in-check';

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

describe('zitadelFailureCheck (X-C06)', () => {
  const unknown = { result: 'unknown', reason: 'identity_server' };
  const refused = { result: 'rejected', reason: 'identity_server_refused' };
  const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });

  it.each([
    ['503', new ZitadelHttpError('/p', 503, 'x'), unknown],
    ['500', new ZitadelHttpError('/p', 500, 'x'), unknown],
    ['fetch could not connect', new TypeError('fetch failed'), unknown],
    ['the request deadline', timeout, unknown],
    [
      'host-header route unreachable',
      new Error('ZITADEL /p unreachable at http://zitadel:8080: connect ECONNREFUSED'),
      unknown,
    ],
    [
      'host-header route deadline',
      new Error('ZITADEL /p timed out after 10 s at http://zitadel:8080'),
      unknown,
    ],
    ['403', new ZitadelHttpError('/p', 403, 'x'), refused],
    ['404 not_found', new ZitadelHttpError('/p', 404, 'x', 'not_found'), refused],
    ['an unreadable answer', new Error('Unexpected ZITADEL response for GetSession: ...'), refused],
    ['no provisioner token (R-51)', new ZitadelNotConfiguredError(), unknown],
  ] as const)('zitadelFailureCheck %s', (_name, error, expected) => {
    expect(zitadelFailureCheck(error)).toEqual(expected);
  });
});
