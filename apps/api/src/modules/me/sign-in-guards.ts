// The rules for removing one of a person's own sign-in methods (PROD-U34). One place: the DELETE routes refuse with
// them, and GET /v1/me/security reports them as `removable`, so the screen never offers a removal the API refuses.
import type { SignInPolicy } from '../../platform/users/zitadel-admin.client';
import type { SignInMethods } from './sign-in-method-changes';

/** Why a removal is refused: no second step would be left while one is required, or no way to sign in at all. */
export type RemovalRefusal = 'last_second_factor' | 'last_sign_in_method';

/** The second steps left once `without` is gone. */
function secondStepsLeft(
  methods: SignInMethods,
  without: { app: true } | { securityKeyId: string },
): number {
  const app = methods.authenticatorApp && !('app' in without) ? 1 : 0;
  const keys = methods.securityKeys.filter(
    (k) => !('securityKeyId' in without) || k.id !== without.securityKeyId,
  ).length;
  return app + keys + methods.otherOneTimeCodes;
}

export function appRemovalRefusal(
  methods: SignInMethods,
  policy: SignInPolicy,
): RemovalRefusal | null {
  return policy.forceMfa && secondStepsLeft(methods, { app: true }) === 0
    ? 'last_second_factor'
    : null;
}

export function securityKeyRemovalRefusal(
  methods: SignInMethods,
  policy: SignInPolicy,
  keyId: string,
): RemovalRefusal | null {
  return policy.forceMfa && secondStepsLeft(methods, { securityKeyId: keyId }) === 0
    ? 'last_second_factor'
    : null;
}

/** A passkey is a way to sign in on its own, so the rule is "not the last way in", not the second-step one. */
export function passkeyRemovalRefusal(
  methods: SignInMethods,
  passkeyId: string,
): RemovalRefusal | null {
  const otherPasskeys = methods.passkeys.filter((k) => k.id !== passkeyId).length;
  return otherPasskeys === 0 && !methods.hasPassword ? 'last_sign_in_method' : null;
}
