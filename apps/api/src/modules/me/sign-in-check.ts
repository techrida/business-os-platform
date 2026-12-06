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
  const times = [f.passwordAt, f.passkeyAt, f.identityProviderAt].filter(
    (t): t is number => t !== null,
  );
  return times.length === 0 ? null : Math.max(...times);
}

/**
 * `fresh` when the session belongs to `sub` and its first factor is at or after `notBefore`; `stale` when a
 * first-factor time is present and older. A session of another user, or one with no readable first-factor time, is
 * `rejected` (R-20).
 */
export function judgeSignIn(f: SessionFactors, sub: string, notBefore: number): SignInCheck {
  if (f.userId !== sub) return { result: 'rejected', reason: 'session_user_mismatch' };
  const at = firstFactorAt(f);
  // Rejected, not stale: only `stale` ends a session, so a misread shape refuses sign-ins without deleting anything.
  if (at === null) return { result: 'rejected', reason: 'no_first_factor' };
  return at >= notBefore ? { result: 'fresh' } : { result: 'stale' };
}

const UNKNOWN: SignInCheck = { result: 'unknown', reason: 'identity_server' };
const REFUSED: SignInCheck = { result: 'rejected', reason: 'identity_server_refused' };
/** The host-header route's network and deadline errors (zitadel-admin.client.ts), which are plain Errors. */
const HOST_ROUTE_UNREACHABLE = /^ZITADEL \S+ (unreachable at|timed out after) /;

/** The answer when reading the ZITADEL session threw: `unknown` only for ZITADEL unreachable or 5xx, else `rejected` (R-20). */
export function zitadelFailureCheck(error: unknown): SignInCheck {
  if (error instanceof ZitadelHttpError) return error.status >= 500 ? UNKNOWN : REFUSED;
  // R-51: a missing token is a startup failure in production, never a refusal of each sign-in.
  if (error instanceof ZitadelNotConfiguredError) return UNKNOWN;
  if (!(error instanceof Error)) return REFUSED;
  if (['TypeError', 'TimeoutError', 'AbortError'].includes(error.name)) return UNKNOWN;
  if (HOST_ROUTE_UNREACHABLE.test(error.message)) return UNKNOWN;
  return REFUSED;
}
