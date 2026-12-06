// X-C06: is the first factor of the ZITADEL session behind a sign-in recent enough? A one-time code alone moves
// `auth_time`, so the BFF asks the API, which holds the ZITADEL token, when the password (or passkey, or external
// identity provider) itself was last checked.
import type { SignInCheck } from '@bos/contracts';

import {
  type SessionFactors,
  ZitadelHttpError,
  ZitadelNotConfiguredError,
} from '../../platform/users/zitadel-admin.client';

/** The latest first-factor check of the session, epoch seconds, or null when it has none. A one-time code never counts. */
export function firstFactorAt(f: SessionFactors): number | null {
  void f;
  throw new Error('not implemented');
}

/**
 * `fresh` when the session belongs to `sub` and its first factor is at or after `notBefore`; `stale` when a
 * first-factor time is present and older. A session of another user, or one with no readable first-factor time, is
 * `rejected` (R-20).
 */
export function judgeSignIn(f: SessionFactors, sub: string, notBefore: number): SignInCheck {
  void f;
  void sub;
  void notBefore;
  throw new Error('not implemented');
}

/** The answer when reading the ZITADEL session threw: `unknown` only for ZITADEL unreachable or 5xx, else `rejected` (R-20). */
export function zitadelFailureCheck(error: unknown): SignInCheck {
  void error;
  void ZitadelHttpError;
  void ZitadelNotConfiguredError;
  throw new Error('not implemented');
}
