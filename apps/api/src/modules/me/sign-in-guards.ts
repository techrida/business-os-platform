// The rules for removing one of a person's own sign-in methods (PROD-U34). One place: the DELETE routes refuse with
// them, and GET /v1/me/security reports them as `removable`, so the screen never offers a removal the API refuses.
import type { SignInPolicy } from '../../platform/users/zitadel-admin.client';
import type { SignInMethods } from './sign-in-method-changes';

/** Why a removal is refused: no second step would be left while one is required, or no way to sign in at all. */
export type RemovalRefusal = 'last_second_factor' | 'last_sign_in_method';

/**
 * The second steps left once `without` is gone, counting only what the policy accepts now: an authenticator app only
 * while OTP is allowed, a security key only while U2F is allowed. Email and SMS codes count whatever the policy says,
 * because Login V2 at v4.20.8 does: it asks for any configured TOTP, OTP_SMS, OTP_EMAIL or U2F without reading the
 * policy's second factors (apps/login/src/lib/server/mfa-helper.ts:17-22, session.ts:277-282 and :333). Login V2
 * counts an app or key the policy no longer accepts too; not counting them here refuses more, never less.
 */
function secondStepsLeft(
  methods: SignInMethods,
  policy: SignInPolicy,
  without: { app: true } | { securityKeyId: string },
): number {
  const app = methods.authenticatorApp && policy.authenticatorAppAllowed && !('app' in without);
  const keys = policy.securityKeysAllowed
    ? methods.securityKeys.filter(
        (k) => !('securityKeyId' in without) || k.id !== without.securityKeyId,
      ).length
    : 0;
  return (app ? 1 : 0) + keys + methods.otherOneTimeCodes;
}

export function appRemovalRefusal(
  methods: SignInMethods,
  policy: SignInPolicy,
): RemovalRefusal | null {
  return policy.forceMfa && secondStepsLeft(methods, policy, { app: true }) === 0
    ? 'last_second_factor'
    : null;
}

export function securityKeyRemovalRefusal(
  methods: SignInMethods,
  policy: SignInPolicy,
  keyId: string,
): RemovalRefusal | null {
  return policy.forceMfa && secondStepsLeft(methods, policy, { securityKeyId: keyId }) === 0
    ? 'last_second_factor'
    : null;
}

/**
 * A passkey is a way to sign in on its own, so the rule is "not the last way in", not the second-step one. A password
 * is a way back in only while the policy allows password sign-in.
 */
export function passkeyRemovalRefusal(
  methods: SignInMethods,
  policy: SignInPolicy,
  passkeyId: string,
): RemovalRefusal | null {
  const otherPasskeys = methods.passkeys.filter((k) => k.id !== passkeyId).length;
  const password = methods.hasPassword && policy.passwordAllowed;
  return otherPasskeys === 0 && !password ? 'last_sign_in_method' : null;
}
